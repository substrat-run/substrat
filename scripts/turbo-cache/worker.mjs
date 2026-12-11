/**
 * Turborepo's remote cache, on R2. Deployed by `node scripts/turbo-cache.mjs setup` as the worker
 * `substrat-turbo-cache`; not a workspace member and not part of the platform.
 *
 * Turborepo speaks a small HTTP API (https://turborepo.com/docs/core-concepts/remote-caching):
 *
 *   GET  /v8/artifacts/status        is caching enabled
 *   HEAD /v8/artifacts/:hash         does an artifact exist
 *   GET  /v8/artifacts/:hash         download it (with the signature tag it was stored with)
 *   PUT  /v8/artifacts/:hash         upload it
 *   POST /v8/artifacts               which of these hashes exist
 *   POST /v8/artifacts/events        cache hit/miss events (accepted and dropped)
 *
 * Two bearer tokens, and the difference between them is the point: TURBO_WRITE_TOKEN is the only
 * token that may PUT; TURBO_READ_TOKEN may only read. A client given the read token cannot put an
 * artifact in front of everyone else, whatever its TURBO_CACHE says. Artifacts are signed by the
 * client (turbo.json `remoteCache.signature`) and stored with that tag; this worker never sees the
 * signing key and does not judge the tag.
 *
 * Objects are keyed `<team>/<hash>`. Expiry is the bucket's lifecycle rule, not this code.
 */

const HASH = /^[A-Za-z0-9]{1,128}$/;
const TEAM = /^[A-Za-z0-9_-]{1,64}$/;

export default {
  /** @param {Request} request @param {{ CACHE: R2Bucket, TURBO_WRITE_TOKEN?: string, TURBO_READ_TOKEN?: string }} env */
  async fetch(request, env) {
    return handle(request, env);
  },
};

export async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  if (!path.startsWith('/v8/artifacts')) return json(404, error('not_found', 'not found'));

  const access = await accessOf(request.headers.get('authorization'), env);
  if (!access) return json(401, error('unauthorized', 'missing or unknown token'));

  if (path === '/v8/artifacts/status' && request.method === 'GET') return json(200, { status: 'enabled' });
  if (path === '/v8/artifacts/events' && request.method === 'POST') return new Response(null, { status: 200 });

  const team = url.searchParams.get('slug') ?? url.searchParams.get('teamId');
  if (!team || !TEAM.test(team)) return json(400, error('bad_request', 'a team (slug or teamId) is required'));

  if (path === '/v8/artifacts' && request.method === 'POST') {
    const body = await request.json().catch(() => null);
    const hashes = Array.isArray(body?.hashes) ? body.hashes.filter((h) => typeof h === 'string' && HASH.test(h)) : null;
    if (!hashes || hashes.length > 1000) return json(400, error('bad_request', 'hashes: up to 1000 artifact hashes'));
    const found = {};
    for (const hash of hashes) {
      const head = await env.CACHE.head(`${team}/${hash}`);
      found[hash] = head
        ? { size: head.size, taskDurationMs: Number(head.customMetadata?.duration ?? 0), tag: head.customMetadata?.tag }
        : null;
    }
    return json(200, found);
  }

  const m = /^\/v8\/artifacts\/([^/]+)$/.exec(path);
  if (!m || !HASH.test(m[1])) return json(404, error('not_found', 'not found'));
  const key = `${team}/${m[1]}`;

  switch (request.method) {
    case 'HEAD': {
      const head = await env.CACHE.head(key);
      return new Response(null, { status: head ? 200 : 404, headers: head ? artifactHeaders(head) : {} });
    }
    case 'GET': {
      const object = await env.CACHE.get(key);
      if (!object) return json(404, error('not_found', 'artifact not found'));
      return new Response(object.body, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream', ...artifactHeaders(object) },
      });
    }
    case 'PUT': {
      if (access !== 'write') return json(403, error('forbidden', 'this token may read the cache, not write to it'));
      if (!request.body) return json(400, error('bad_request', 'an artifact body is required'));
      const customMetadata = {};
      const tag = request.headers.get('x-artifact-tag');
      const duration = request.headers.get('x-artifact-duration');
      if (tag) customMetadata.tag = tag;
      if (duration && /^\d{1,12}$/.test(duration)) customMetadata.duration = duration;
      await env.CACHE.put(key, request.body, { customMetadata });
      return json(202, { urls: [key] });
    }
    default:
      return json(405, error('method_not_allowed', 'method not allowed'));
  }
}

function artifactHeaders(object) {
  const headers = {};
  if (object.customMetadata?.tag) headers['x-artifact-tag'] = object.customMetadata.tag;
  if (object.customMetadata?.duration) headers['x-artifact-duration'] = object.customMetadata.duration;
  return headers;
}

/** 'write', 'read', or null. A token is compared by its SHA-256, in constant time. */
async function accessOf(authorization, env) {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
  if (!m) return null;
  const given = await digest(m[1]);
  if (env.TURBO_WRITE_TOKEN && equal(given, await digest(env.TURBO_WRITE_TOKEN))) return 'write';
  if (env.TURBO_READ_TOKEN && equal(given, await digest(env.TURBO_READ_TOKEN))) return 'read';
  return null;
}

async function digest(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

function equal(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length && i < b.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** The body Turborepo parses a refusal as (Vercel's API error): a code and a message it prints. */
function error(code, message) {
  return { error: { code, message } };
}

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
