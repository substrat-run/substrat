import { env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CompactSign, exportJWK, generateKeyPair } from 'jose';
import { deployRegion } from '../src/region-deploy.js';

const region = {
  id: 'west', provider: 'example', zone: 'eu', nodes: [], status: 'registered', baseDomain: 'west.example.test',
  endpoint: 'https://storage.example.test', bucket: 'fleet-west', bucketRegion: 'eu-1',
  bucketKeyRef: 'REGION_WEST_BUCKET_KEY', platformSecretRef: 'REGION_WEST_PLATFORM_SECRET',
};
const version = '0123456789abcdef';
const source = 'export default {}';
const previous = 'fedcba9876543210';
const bindings = {
  PLATFORM_DRAIN_KICK: Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace,
  [region.bucketKeyRef]: '',
};
let key: CryptoKey;

beforeAll(async () => {
  const keys = await generateKeyPair('EdDSA');
  key = keys.privateKey;
  bindings[region.bucketKeyRef] = JSON.stringify({
    endpoint: region.endpoint, bucket: region.bucket, bucketRegion: region.bucketRegion,
    publicKey: (await exportJWK(keys.publicKey)).x, keyId: 'fixture', secret: crypto.randomUUID(),
  });
});

async function request(from: string | null, code = source, next = version) {
  const bytes = new TextEncoder();
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.encode(source))),
    n => n.toString(16).padStart(2, '0')).join('');
  const manifest = { version: next, script_name: 'substrat-region', main_module: 'index.js', modules: [{ name: 'index.js', sha256 }],
    raw_metadata: { bindings: [{ name: 'REGION_ID', text: 'west' }] },
  };
  const proof = await new CompactSign(bytes.encode(JSON.stringify({ regionId: 'west', previous: from, manifest })))
    .setProtectedHeader({ alg: 'EdDSA', typ: 'substrat-region-v1' }).sign(key);
  const body = JSON.stringify({ proof, source: code });
  return new Request('https://cp.test/api/regions/west/deploy', {
    method: 'POST', headers: { 'content-length': String(body.length) }, body,
  });
}

it('rejects altered code, wrong fleet and mismatched bucket credentials before sending anything', async () => {
  let sent = false;
  const send = async () => { sent = true; return new Response(); };
  expect((await deployRegion(region, bindings, await request(null, 'changed'), send)).status).toBe(400);
  expect((await deployRegion({ ...region, id: 'east' }, bindings, await request(null), send)).status).toBe(400);
  expect((await deployRegion({ ...region, bucket: 'elsewhere' }, bindings, await request(null), send)).status).toBe(503);
  expect(sent).toBe(false);
});

it('signs the module and manifest before creating either pointer and stops on a failed upload', async () => {
  const puts: { path: string; match: string | null; body: string }[] = [];
  let fail = true;
  const send: typeof fetch = async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(init?.redirect).toBe('manual');
    expect(headers.get('authorization')).toContain('/eu-1/s3/aws4_request');
    expect(String(url)).toMatch(/^https:\/\/storage\.example\.test\/fleet-west\/deploy\//);
    puts.push({ path: new URL(String(url)).pathname, match: headers.get('if-none-match'), body: String(init?.body) });
    return new Response(null, { status: fail && puts.length === 2 ? 500 : 200 });
  };
  expect((await deployRegion(region, bindings, await request(null), send)).status).toBe(502);
  expect(puts).toHaveLength(2);
  fail = false;
  puts.length = 0;
  expect((await deployRegion(region, bindings, await request(null), send)).status).toBe(200);
  const prefix = 'deploy/substrat-region/' + version;
  expect(puts.map(p => p.path)).toEqual([
    '/fleet-west/' + prefix + '/index.js', '/fleet-west/' + prefix + '/manifest.json',
    '/fleet-west/deploy/substrat-region/current.json', '/fleet-west/deploy/current.json',
  ]);
  expect(puts.slice(2).map(p => p.match)).toEqual(['*', '*']);
  expect(JSON.parse(puts[3]!.body)).toEqual({ script_name: 'substrat-region', version, prefix, rollout: { percent: 100 } });
});

it('takes a redirect from storage as a failure and asks nowhere else', async () => {
  const asked: string[] = [];
  const send: typeof fetch = async (url) => {
    asked.push(String(url));
    return new Response(null, { status: 307, headers: { location: 'https://elsewhere.example.test' } });
  };
  expect((await deployRegion(region, bindings, await request(null), send)).status).toBe(502);
  expect(asked).toEqual([expect.stringMatching(/^https:\/\/storage\.example\.test\//)]);
});

it('says a storage request it cannot build was not sent', async () => {
  // A trailing space passes the endpoint's own parse and makes no URL once the object's path follows it.
  const endpoint = region.endpoint + ' ';
  const auth = JSON.parse(bindings[region.bucketKeyRef] as string);
  let asked = false;
  const response = await deployRegion({ ...region, endpoint }, { ...bindings, [region.bucketKeyRef]: JSON.stringify({ ...auth, endpoint }) },
    await request(null), async () => { asked = true; return new Response(); });
  expect(response.status).toBe(500);
  expect(await response.json()).toMatchObject({ detail: expect.stringContaining('not sent') });
  expect(asked).toBe(false);
});

it('compares the signed predecessor and refuses a concurrent fleet pointer update', async () => {
  const matched: string[] = [];
  const send: typeof fetch = async (url, init) => {
    if (init?.method === 'GET') return Response.json({
      script_name: 'substrat-region', version: previous, prefix: 'deploy/substrat-region/' + previous,
    }, { headers: { etag: '"original"' } });
    if (String(url).endsWith('/current.json')) matched.push(new Headers(init?.headers).get('if-match')!);
    return new Response(null, { status: String(url).endsWith('/deploy/current.json') ? 412 : 200 });
  };
  expect((await deployRegion(region, bindings, await request(version), send)).status).toBe(409);
  expect(matched).toEqual([]);
  expect((await deployRegion(region, bindings, await request(previous), send)).status).toBe(409);
  expect(matched).toEqual(['"original"', '"original"']);
});

it('keeps A → B retryable when B → C follows an interrupted fleet write', async () => {
  const named = '/fleet-west/deploy/substrat-region/current.json';
  const fleet = '/fleet-west/deploy/current.json';
  const pointers = new Map([[named, previous], [fleet, previous]]);
  let interrupt = true;
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const current = pointers.get(path);
    if (!current) return new Response(null);
    const etag = JSON.stringify(current);
    if (init?.method === 'GET') return Response.json({
      script_name: 'substrat-region', version: current, prefix: 'deploy/substrat-region/' + current,
    }, { headers: { etag } });
    if (new Headers(init?.headers).get('if-match') !== etag) return new Response(null, { status: 412 });
    if (path === fleet && interrupt) {
      interrupt = false;
      return new Response(null, { status: 500 });
    }
    pointers.set(path, JSON.parse(String(init?.body)).version);
    return new Response(null);
  };
  const publish = async (from: string, to: string) =>
    (await deployRegion(region, bindings, await request(from, source, to), send)).status;
  expect(await publish(previous, version)).toBe(502);
  expect([pointers.get(named), pointers.get(fleet)]).toEqual([version, previous]);
  expect(await publish(version, 'cccccccccccccccc')).toBe(409);
  expect([pointers.get(named), pointers.get(fleet)]).toEqual([version, previous]);
  expect(await publish(previous, version)).toBe(200);
  expect([pointers.get(named), pointers.get(fleet)]).toEqual([version, version]);
});

it('excludes concurrent publishers before the first read and releases the claim after an interrupted rollback', async () => {
  const rollback = await request(version, source, previous);
  let named = version;
  let fleet = version;
  let interrupted = false;
  let competingReads = 0;
  let competingStatus = 0;
  const send: typeof fetch = async (url, init) => {
    const authoritative = String(url).endsWith('/deploy/current.json');
    if (init?.method === 'GET') {
      const current = authoritative ? fleet : named;
      if (!competingStatus) {
        competingStatus = (await deployRegion(region, bindings, await request(version, source, 'cccccccccccccccc'), async () => {
          competingReads++;
          return new Response(null, { status: 500 });
        })).status;
      }
      return Response.json({ script_name: 'substrat-region', version: current, prefix: 'deploy/substrat-region/' + current },
        { headers: { etag: JSON.stringify(current) } });
    }
    if (authoritative && !interrupted) {
      interrupted = true;
      return new Response(null, { status: 500 });
    }
    if (authoritative) fleet = JSON.parse(String(init?.body)).version;
    else if (String(url).endsWith('/current.json')) named = JSON.parse(String(init?.body)).version;
    return new Response(null);
  };
  expect((await deployRegion(region, bindings, rollback.clone(), send)).status).toBe(502);
  expect([competingStatus, competingReads]).toEqual([409, 0]);
  expect([named, fleet]).toEqual([previous, version]);
  expect((await deployRegion(region, bindings, rollback, send)).status).toBe(200);
  expect([named, fleet]).toEqual([previous, previous]);
});

it('confines reads and writes to the credential’s fleet prefix and keeps pointers relative', async () => {
  const withPrefix = (fleetPrefix: string) => ({
    ...bindings, [region.bucketKeyRef]: JSON.stringify({ ...JSON.parse(String(bindings[region.bucketKeyRef])), fleetPrefix }),
  });
  const pointers = new Map<string, string>();
  const send: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    expect(path).toMatch(/^\/fleet-west\/regions\/west\/deploy\//);
    if (init?.method === 'GET') return new Response(pointers.get(path), { headers: { etag: '"etag"' } });
    if (path.endsWith('/current.json')) {
      expect(JSON.parse(String(init?.body)).prefix).toMatch(/^deploy\/substrat-region\//);
      pointers.set(path, String(init?.body));
    }
    return new Response(null);
  };
  expect((await deployRegion(region, withPrefix('west/../other'), await request(null), send)).status).toBe(503);
  const local = withPrefix('regions/west');
  expect((await deployRegion(region, local, await request(null), send)).status).toBe(200);
  expect((await deployRegion(region, local, await request(version, source, previous), send)).status).toBe(200);
  expect(pointers.size).toBe(2);
});
