import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EGRESS_GATE_BINDING,
  EGRESS_GATE_ENTRYPOINT,
  PLATFORM_BROKER_BINDING,
  PLATFORM_BROKER_FACET_KEY,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_DELIVERY_BROKER_KEY,
  PLATFORM_FACET_EGRESS_ENTRYPOINT,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_SCOPE_FACET_KEY,
  PLATFORM_SCOPE_FACET_MODULE,
  PLATFORM_SCOPE_LOADER_BINDING,
  RUNTIME_BASELINE,
} from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { PLATFORM_SECRET_HEADER } from '@substrat-run/contracts/wire-headers';
import {
  importWireSigningKey,
  signWireEnvelope,
  signWireRequest,
  WIRE_AUDIENCE_VAR,
  WIRE_ENVELOPE_HEADER,
  WIRE_PLATFORM_KEYS_VAR,
  WIRE_ROUTER_KEYS_VAR,
  WIRE_SIGNATURE_HEADER,
  WIRE_STATE_VAR,
  wireRequestBinding,
  type WireEnvelopeInput,
  type WireSigningKey,
} from '@substrat-run/contracts/wire-signing';
import { WIRE_REFUSAL_BODY } from '../platform-entry/wire-gate.js';
import { PLATFORM_EGRESS_GATE_SOURCE } from '../src/platform-entry.generated.js';
import { PLATFORM_ENTRY_MODULE, PLATFORM_FACET_EGRESS_MODULE, TEXT_MODULE, withPlatformEntry } from '../src/platform-entry.js';

/**
 * #2245, on workerd: the platform entry imports `node:async_hooks` so a request's store calls
 * reach its line with no observer from the vertical, and workerd allows that import only under
 * `nodejs_als` or `nodejs_compat`. Whether a script with neither starts, and whether a request
 * then really is held in an `AsyncLocalStorage`, are facts about workerd that node cannot
 * answer. So each script here is what `withPlatformEntry` uploads, flags included, run in
 * workerd. The vertical's store call is the kernel's own `observeStoreCall`, bundled into the
 * vertical the way a pushed vertical bundles its kernel: a different copy from the entry's.
 */

const SECRET = 'router-sekret';
const routed = {
  'x-substrat-router': SECRET,
  'x-substrat-tenant': '01JZ0000000000000000TEN001',
  'x-substrat-scope': '01JZ0000000000000000SCP001',
  'x-substrat-vertical': 'acme/widgets',
  'x-substrat-surface': 'app',
};

/** The vertical: two store calls, then answers with the record the platform's stamp holds. */
const VERTICAL = `
import { observeStoreCall } from ${JSON.stringify(fileURLToPath(new URL('../../kernel/src/scope-store.ts', import.meta.url)))};
import { recordAuthCheck } from ${JSON.stringify(fileURLToPath(new URL('../../contracts/src/auth-diagnostics.ts', import.meta.url)))};
export default {
  async fetch(request) {
    await observeStoreCall('GRAPH', 'increment', async () => 1);
    await observeStoreCall('GRAPH', 'read', async () => 1);
    recordAuthCheck({ stage: 'bearer', outcome: 'accepted', reason: 'verified' });
    recordAuthCheck({ stage: 'mcp-caller', outcome: 'refused', reason: 'caller-refused' });
    const stamp = globalThis[Symbol.for('substrat.invocation-stamp')]?.get(request);
    return Response.json({ storeCalls: stamp?.record.storeCalls ?? null, authChecks: stamp?.record.authChecks ?? null });
  },
};`;

let vertical: string;
beforeAll(async () => {
  const out = await build({
    stdin: { contents: VERTICAL, loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'import'],
    mainFields: ['module', 'main'],
    write: false,
  });
  vertical = out.outputFiles[0]!.text;
});

const runtimes: Miniflare[] = [];
afterAll(async () => {
  await Promise.all(runtimes.map((mf) => mf.dispose()));
});

/** Upload `source` the way the platform does, with these declared flags and bindings, and run it on workerd. */
function deployed(
  source: string,
  {
    compatibilityFlags = [] as string[],
    compatibilityDate = RUNTIME_BASELINE,
    bindings = {} as Record<string, string>,
    durableObjects = {} as Record<string, { className: string; useSQLite: true }>,
  } = {},
) {
  const uploaded = withPlatformEntry({
    entry: 'worker.js',
    modules: [{ name: 'worker.js', content: new TextEncoder().encode(source), contentType: 'application/javascript+module' }],
    compatibilityFlags,
  });
  const lines: string[] = [];
  const mf = new Miniflare({
    modules: uploaded.modules.map((m) => ({ type: 'ESModule' as const, path: m.name, contents: new TextDecoder().decode(m.content) })),
    modulesRoot: '/',
    compatibilityDate,
    compatibilityFlags: uploaded.compatibilityFlags,
    bindings: { ROUTER_SECRET: SECRET, ...bindings },
    durableObjects,
    // #2192: the network, answered here — a host named `undeclared` the way the egress worker
    // answers one a vertical never declared, everything else 200.
    outboundService: (request: Request) =>
      new URL(request.url).hostname.startsWith('undeclared')
        ? new Response('{}', { status: 403, headers: { 'x-substrat-egress': 'refused' } })
        : new Response('{}', { status: 200 }),
    handleRuntimeStdio(stdout) {
      stdout.on('data', (chunk: Buffer) => lines.push(...chunk.toString().split('\n')));
    },
  });
  runtimes.push(mf);
  expect(uploaded.entry).toBe(PLATFORM_ENTRY_MODULE);
  return { mf, lines, flags: uploaded.compatibilityFlags };
}

/** Upload the vertical with these declared flags, and serve one request. */
async function served(compatibilityFlags: string[], compatibilityDate = RUNTIME_BASELINE, source = vertical, path = '/api/things') {
  const { mf, lines, flags } = deployed(source, { compatibilityFlags, compatibilityDate });
  const res = await mf.dispatchFetch(`https://acme.example${path}`, { headers: routed });
  const body = (await res.json()) as { storeCalls: Array<{ operation: string }> | null; outboundCalls?: unknown; authChecks?: unknown };
  return { flags, status: res.status, body, lines };
}

/** The JSON lines in a script's stdout with this `substrat` discriminator. */
const linesOf = (lines: string[], substrat: string) =>
  lines.map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return undefined; } }).filter((l) => l?.['substrat'] === substrat) as Record<string, unknown>[];

/** The invocation line in a script's stdout. */
const lineOf = (lines: string[]) => linesOf(lines, 'invocation')[0];

const NAMED = [
  { binding: 'GRAPH', operation: 'increment', outcome: 'ok', durationMs: expect.any(Number) },
  { binding: 'GRAPH', operation: 'read', outcome: 'ok', durationMs: expect.any(Number) },
];

describe('the platform entry, uploaded and run on workerd (#2245)', () => {
  it('a script with no flags is given nodejs_als, starts, and names its store calls', async () => {
    const run = await served([]);
    expect(run.flags).toEqual(['nodejs_als']);
    expect(run.status).toBe(200);
    expect(run.body.storeCalls).toEqual(NAMED);
    // And the line the entry writes for the request carries them.
    await expect.poll(() => lineOf(run.lines)?.storeCalls).toEqual(NAMED);
    const checks = [
      { stage: 'bearer', outcome: 'accepted', reason: 'verified' },
      { stage: 'mcp-caller', outcome: 'refused', reason: 'caller-refused' },
    ];
    expect(run.body.authChecks).toEqual(checks);
    expect(lineOf(run.lines)?.authChecks).toEqual(checks);
  });

  it('nodejs_als needs no particular compatibility date', async () => {
    const run = await served([], '2022-01-01');
    expect(run.flags).toEqual(['nodejs_als']);
    expect(run.body.storeCalls).toEqual(NAMED);
  });

  it('a nodejs_compat script is uploaded with its flags unchanged, and names its store calls', async () => {
    const run = await served(['nodejs_compat']);
    expect(run.flags).toEqual(['nodejs_compat']);
    expect(run.body.storeCalls).toEqual(NAMED);
  });

  it('a script that already carries nodejs_als is uploaded unchanged', async () => {
    const run = await served(['nodejs_als']);
    expect(run.flags).toEqual(['nodejs_als']);
    expect(run.body.storeCalls).toEqual(NAMED);
  });

  it('a script that opts out with no_nodejs_als still starts and answers; its line names no calls', async () => {
    const run = await served(['no_nodejs_als']);
    expect(run.flags).toEqual(['no_nodejs_als']);
    expect(run.status).toBe(200);
    expect(run.body.storeCalls).toBeNull();
    expect(run.body.authChecks).toBeNull();
  });

  // #3316: the scope objects in a script count their rows by the RPC entry whose async context ran
  // them, and cannot import `node:async_hooks` themselves; the entry publishes its class for them.
  it('publishes its AsyncLocalStorage for the scope-work meter, which finds it with no node flag', async () => {
    const probe = (
      await build({
        stdin: {
          contents: `
import { asyncLocalStorageClass } from ${JSON.stringify(fileURLToPath(new URL('../../adapter-cloudflare/src/scope-work.ts', import.meta.url)))};
export default {
  async fetch() {
    const Als = asyncLocalStorageClass();
    if (!Als) return Response.json({ found: false });
    const als = new Als();
    const held = await als.run('held', async () => { await Promise.resolve(); return als.getStore(); });
    return Response.json({ found: true, held });
  },
};`,
          loader: 'ts',
          resolveDir: fileURLToPath(new URL('.', import.meta.url)),
        },
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        write: false,
      })
    ).outputFiles[0]!.text;
    expect((await served([], RUNTIME_BASELINE, probe)).body).toEqual({ found: true, held: 'held' });
    // Opted out with no node of any kind: nothing to publish, and the meter counts unattributed.
    expect((await served(['no_nodejs_als'], RUNTIME_BASELINE, probe)).body).toEqual({ found: false });
  });

  it('an opt-out beside nodejs_compat still names its calls, through process.getBuiltinModule', async () => {
    const run = await served(['nodejs_compat', 'no_nodejs_als']);
    expect(run.flags).toEqual(['nodejs_compat', 'no_nodejs_als']);
    expect(run.body.storeCalls).toEqual(NAMED);
  });

  it('without the flag the entry could not start: the import is why nodejs_als is added', async () => {
    const mf = new Miniflare({
      modules: [{ type: 'ESModule', path: 'entry.js', contents: `import { AsyncLocalStorage } from "node:async_hooks"; export default { fetch: () => new Response(String(typeof AsyncLocalStorage)) };` }],
      compatibilityDate: RUNTIME_BASELINE,
    });
    try {
      await expect(mf.dispatchFetch('https://acme.example/')).rejects.toThrow(/node:async_hooks/);
    } finally {
      await mf.dispose().catch(() => undefined);
    }
  });
});

/**
 * #2192: the vertical's outbound calls, on workerd. The runtime's `fetch` throws `Illegal
 * invocation` when called on any receiver but `globalThis` (#1291), which node never does — so
 * whether the wrapper the entry installs hands each call on correctly is a workerd fact. The
 * vertical calls `fetch` bare, through an object (`obj.fetch(…)`, the receiver that broke
 * #1291), and with a streamed body, and answers with what each call returned.
 */
const CALLER = `
export default {
  async fetch(request) {
    const client = { fetch };
    const a = await fetch('https://api.example.com/v1/users/42/0123456789abcdef0123456789abcdef?token=sekret');
    const b = await client.fetch('https://undeclared.example.com/oauth/token', { method: 'POST' });
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('chunk')); c.close(); } });
    const c = await globalThis.fetch(new Request('https://api.example.com/upload', { method: 'PUT', body, duplex: 'half' }));
    const stamp = globalThis[Symbol.for('substrat.invocation-stamp')]?.get(request);
    return Response.json({ statuses: [a.status, b.status, c.status], outboundCalls: stamp?.record.outboundCalls ?? null });
  },
};`;

/**
 * RFC wire-signing, step 1: the verifier the entry wraps around the stamp, on workerd. The
 * vertical runs its own legacy checks from vertical-host's and contracts' source, as a pushed
 * vertical bundles them, and answers with what they proved and the body it was handed.
 */
const CHECKING = `
import { readRoutedNode } from ${JSON.stringify(fileURLToPath(new URL('../../vertical-host/src/routed-node.ts', import.meta.url)))};
import { assertPlatformCall } from ${JSON.stringify(fileURLToPath(new URL('../../contracts/src/wire-auth.ts', import.meta.url)))};
import { wireVerifiedCallerOf } from ${JSON.stringify(fileURLToPath(new URL('../../contracts/src/wire-signing.ts', import.meta.url)))};
export default {
  async fetch(request, env) {
    let node;
    try {
      node = readRoutedNode(request.headers, { expectedSecret: env.ROUTER_SECRET });
    } catch {
      return new Response('router assertion refused', { status: 400 });
    }
    if (new URL(request.url).pathname.startsWith('/internal/')) {
      try {
        assertPlatformCall(request.headers, { expectedSecret: env.PLATFORM_SECRET });
      } catch {
        return new Response('not a platform call', { status: 403 });
      }
    }
    const stamped = globalThis[Symbol.for('substrat.invocation-stamp')]?.get(request) !== undefined;
    // The vertical's own copy of contracts, as a pushed vertical bundles it: the entry's record must reach it.
    return Response.json({ node, stamped, caller: wireVerifiedCallerOf(request), body: await request.text() });
  },
};`;

describe('the wire-signing verifier in the platform entry, on workerd (RFC wire-signing §5)', () => {
  const CALL_VALUE = 'call-legacy-value-0002';
  const AUD = 'acme-widgets-deployment';
  let checking: string;
  let router: WireSigningKey;
  let platform: WireSigningKey;
  let lists: Record<string, string>;
  beforeAll(async () => {
    const out = await build({
      stdin: { contents: CHECKING, loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      write: false,
    });
    checking = out.outputFiles[0]!.text;
    const [r, p] = await Promise.all([generateScopeStoreKeyPair(), generateScopeStoreKeyPair()]);
    [router, platform] = await Promise.all([importWireSigningKey(r.privateKey), importWireSigningKey(p.privateKey)]);
    lists = { [WIRE_ROUTER_KEYS_VAR]: r.publicKey, [WIRE_PLATFORM_KEYS_VAR]: p.publicKey, [WIRE_AUDIENCE_VAR]: AUD };
  });

  /** The checking vertical, uploaded as the platform uploads it, with these bindings. */
  function checked(bindings: Record<string, string>) {
    const { mf, lines } = deployed(checking, { bindings: { PLATFORM_SECRET: CALL_VALUE, SUBSTRAT_VERSION_ID: '01JZ0000000000000000VER001', ...bindings } });
    return { mf, lines, wire: () => linesOf(lines, 'wire'), invocation: () => lineOf(lines) };
  }

  const ROUTE = 'https://acme.example/api/things?page=2';
  const routeEnvelope = async (over: Partial<WireEnvelopeInput> = {}) => {
    const issued = await signWireEnvelope(router, {
      iss: 'router',
      kind: 'route',
      aud: AUD,
      tenantId: routed['x-substrat-tenant'],
      scopeId: routed['x-substrat-scope'],
      surface: 'app',
      vertical: 'acme/widgets',
      ...wireRequestBinding({ method: 'GET', url: ROUTE }),
      ...over,
    });
    return { [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature };
  };
  type Answer = { node: { tenantId: string; scopeId: string } | null; stamped: boolean; body: string };

  it('with no key lists nothing changes: served as before, and no wire line is written', async () => {
    const d = checked({});
    const res = await d.mf.dispatchFetch(ROUTE, { headers: { ...routed, ...(await routeEnvelope()) } });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Answer;
    expect(answer).toMatchObject({ node: { tenantId: routed['x-substrat-tenant'] }, stamped: true });
    await expect.poll(() => d.invocation()?.['tenantId']).toBe(routed['x-substrat-tenant']);
    expect(d.wire()).toEqual([]);
  });

  it('step 2, no key lists yet: the signers’ own requests are served as before, a call’s body byte for byte, and no wire line', async () => {
    const d = checked({});
    // Built by `signWireRequest`, the one function the router and the control plane sign with.
    const route = await signWireRequest(router, new Request(ROUTE, { headers: routed }), {
      iss: 'router',
      kind: 'route',
      aud: AUD,
      tenantId: routed['x-substrat-tenant'],
      scopeId: routed['x-substrat-scope'],
      surface: 'app',
      vertical: 'acme/widgets',
    });
    const routeRes = await d.mf.dispatchFetch(route.url, { headers: Object.fromEntries(route.headers) });
    expect(routeRes.status).toBe(200);
    expect(((await routeRes.json()) as Answer).node).toMatchObject({ tenantId: routed['x-substrat-tenant'] });
    const body = JSON.stringify({ note: 'é'.repeat(1000) });
    const call = await signWireRequest(
      platform,
      new Request('https://vertical/internal/query', { method: 'POST', headers: { [PLATFORM_SECRET_HEADER]: CALL_VALUE }, body }),
      { iss: 'platform', kind: 'call', aud: AUD, actor: 'platform' },
    );
    const callRes = await d.mf.dispatchFetch(call.url, { method: 'POST', headers: Object.fromEntries(call.headers), body: await call.text() });
    expect(callRes.status).toBe(200);
    expect(((await callRes.json()) as Answer).body).toBe(body);
    await expect.poll(() => d.invocation()?.['tenantId']).toBe(routed['x-substrat-tenant']);
    expect(d.wire()).toEqual([]);
  });

  it('dual: a routed request is served as today and its envelope counted beside the invocation line', async () => {
    const d = checked({ ...lists, [WIRE_STATE_VAR]: 'dual' });
    const res = await d.mf.dispatchFetch(ROUTE, { headers: { ...routed, ...(await routeEnvelope()) } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Answer).stamped).toBe(true);
    await expect.poll(() => d.wire()).toEqual([expect.objectContaining({ substrat: 'wire', state: 'dual', outcome: 'signed-accepted', legacy: 'valid' })]);
    await expect.poll(() => d.invocation()?.['tenantId']).toBe(routed['x-substrat-tenant']);
  });

  it('dual: an envelope alone admits a routed request, and the vertical and its line see the envelope’s identity', async () => {
    const d = checked({ ...lists, [WIRE_STATE_VAR]: 'dual' });
    const res = await d.mf.dispatchFetch(ROUTE, { headers: await routeEnvelope() });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Answer;
    expect(answer.node).toMatchObject({ tenantId: routed['x-substrat-tenant'], scopeId: routed['x-substrat-scope'] });
    // The request the vertical was handed is the one the platform stamped: one request, one line.
    expect(answer.stamped).toBe(true);
    await expect.poll(() => d.invocation()?.['scopeId']).toBe(routed['x-substrat-scope']);
    expect(d.wire()).toEqual([expect.objectContaining({ outcome: 'signed-accepted', legacy: 'absent' })]);
  });

  it('dual: a call’s body is read to be verified and still reaches the vertical byte for byte', async () => {
    const d = checked({ ...lists, [WIRE_STATE_VAR]: 'dual' });
    const url = 'https://vertical/internal/query';
    const body = JSON.stringify({ note: 'é'.repeat(70_000) });
    const issued = await signWireEnvelope(platform, { actor: 'platform', iss: 'platform', kind: 'call', aud: AUD, ...wireRequestBinding({ method: 'POST', url }), body });
    const res = await d.mf.dispatchFetch(url, {
      method: 'POST',
      headers: { 'x-substrat-platform': CALL_VALUE, [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature },
      body,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Answer).body).toBe(body);
    await expect.poll(() => d.wire()).toEqual([expect.objectContaining({ kind: 'call', outcome: 'signed-accepted', legacy: 'valid' })]);
  });

  it('K-66: a call the entry verified hands its caller to the vertical’s own copy of contracts', async () => {
    const d = checked({ ...lists, [WIRE_STATE_VAR]: 'dual' });
    // A peer invocation that reads (GET keeps no nonce), so it verifies in full with no store.
    const url = 'https://vertical/internal/vertical-invoke';
    const callerScope = '01JZ0000000000000000SCP003';
    const issued = await signWireEnvelope(router, {
      iss: 'router', kind: 'call', aud: AUD, ...wireRequestBinding({ method: 'GET', url }), body: '',
      tenantId: routed['x-substrat-tenant'], scopeId: routed['x-substrat-scope'], vertical: 'acme/widgets',
      callerApp: 'acme/notes', callerScope, actor: 'app',
    });
    const res = await d.mf.dispatchFetch(url, { headers: { 'x-substrat-platform': CALL_VALUE, [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { caller: unknown }).caller).toEqual({ iss: 'router', callerApp: 'acme/notes', callerScope, actor: 'app' });
    await expect.poll(() => d.wire().map((l) => [l['outcome'], l['reason'], l['envelope']])).toEqual([['signed-accepted', null, 2]]);
  });

  it('signed-only: a refusal is the fixed answer, the vertical never runs, and no credential is in any output', async () => {
    const d = checked({ ...lists, [WIRE_STATE_VAR]: 'signed-only' });
    const refused = await d.mf.dispatchFetch(ROUTE, { headers: routed });
    expect(refused.status).toBe(401);
    const text = await refused.text();
    expect(text).toBe(WIRE_REFUSAL_BODY);
    // Its positive twin: the same request with its envelope is served.
    const served = await d.mf.dispatchFetch(ROUTE, { headers: { ...routed, ...(await routeEnvelope()) } });
    expect(served.status).toBe(200);
    await served.text();
    await expect.poll(() => d.wire().map((l) => l['outcome'])).toEqual(['refused', 'signed-accepted']);
    const everything = [text, JSON.stringify([...refused.headers]), JSON.stringify([...served.headers]), ...d.lines].join('\n');
    expect(everything).not.toContain(SECRET);
    expect(everything).not.toContain(CALL_VALUE);
  });
});

/**
 * RFC wire-signing §4, on workerd: a vertical whose bundle carries a current adapter and registers
 * its host, as `mountPlatformSurface` does, has its signed calls' nonces spent in the scope's own
 * object, the adapter's own `defineScopeDO` bound as the vertical binds it. The vertical answers
 * with the body it was handed, after the legacy check every vertical makes.
 */
const STORING = `
import { CloudflareScopeHost, defineScopeDO } from ${JSON.stringify(fileURLToPath(new URL('../../adapter-cloudflare/src/index.ts', import.meta.url)))};
import { registerScopeSweepHost } from ${JSON.stringify(fileURLToPath(new URL('../../vertical-host/src/scope-sweep-host.ts', import.meta.url)))};
import { assertPlatformCall } from ${JSON.stringify(fileURLToPath(new URL('../../contracts/src/wire-auth.ts', import.meta.url)))};
export const ScopeDO = defineScopeDO([], {});
registerScopeSweepHost((env) => new CloudflareScopeHost({ scope: env.SCOPE }));
export default {
  async fetch(request, env) {
    try {
      assertPlatformCall(request.headers, { expectedSecret: env.PLATFORM_SECRET });
    } catch {
      return new Response('not a platform call', { status: 403 });
    }
    // Read through the platform's stamp, as a current vertical-host does, so the entry wraps it.
    const stamped = globalThis[Symbol.for('substrat.invocation-stamp')]?.get(request) !== undefined;
    return Response.json({ stamped, body: await request.text() });
  },
};`;

describe('the nonce store the entry claims in, on workerd (RFC wire-signing §4)', () => {
  const CALL_VALUE = 'call-legacy-value-0002';
  const AUD = 'acme-widgets-deployment';
  const TENANT = '01JZ0000000000000000TEN001';
  const SCOPE = '01JZ0000000000000000SCP001';
  const PROVISION = 'https://vertical/internal/provision';
  let storing: string;
  let platform: WireSigningKey;
  let lists: Record<string, string>;
  beforeAll(async () => {
    const out = await build({
      stdin: { contents: STORING, loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:*', 'node:*'],
      write: false,
    });
    storing = out.outputFiles[0]!.text;
    const [r, p] = await Promise.all([generateScopeStoreKeyPair(), generateScopeStoreKeyPair()]);
    platform = await importWireSigningKey(p.privateKey);
    lists = { [WIRE_ROUTER_KEYS_VAR]: r.publicKey, [WIRE_PLATFORM_KEYS_VAR]: p.publicKey, [WIRE_AUDIENCE_VAR]: AUD };
  });

  function stored(state: string) {
    const { mf, lines } = deployed(storing, {
      compatibilityFlags: ['nodejs_compat'],
      bindings: { PLATFORM_SECRET: CALL_VALUE, ...lists, [WIRE_STATE_VAR]: state },
      durableObjects: { SCOPE: { className: 'ScopeDO', useSQLite: true } },
    });
    return { mf, wire: () => linesOf(lines, 'wire') };
  }
  const body = JSON.stringify({ tenantId: TENANT, scopeId: SCOPE });
  const envelope = async () => {
    const issued = await signWireEnvelope(platform, {
      actor: 'platform',
      iss: 'platform',
      kind: 'call',
      aud: AUD,
      tenantId: TENANT,
      scopeId: SCOPE,
      ...wireRequestBinding({ method: 'POST', url: PROVISION }),
      body,
    });
    return { [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature };
  };
  const send = (d: ReturnType<typeof stored>, headers: Record<string, string>) => d.mf.dispatchFetch(PROVISION, { method: 'POST', headers, body });

  it('signed-only: a call that changes state is accepted once, and the same envelope again is refused', async () => {
    const d = stored('signed-only');
    const first = await envelope();
    const accepted = await send(d, first);
    expect(accepted.status).toBe(200);
    await accepted.text();
    const replayed = await send(d, first);
    expect(replayed.status).toBe(401);
    expect(await replayed.text()).toBe(WIRE_REFUSAL_BODY);
    await expect.poll(() => d.wire().map((l) => l['reason'])).toEqual([null, 'replay']);
  });
});

describe('the platform entry records a vertical’s outbound calls, on workerd (#2192)', () => {
  it('every call reaches the network with the receiver workerd needs, and the line names each one', async () => {
    const run = await served([], RUNTIME_BASELINE, CALLER);
    expect(run.status).toBe(200);
    const body = run.body as unknown as { statuses: number[]; outboundCalls: unknown };
    expect(body.statuses).toEqual([200, 403, 200]);
    const named = [
      { host: 'api.example.com', path: '/v1/users/42/[redacted]', method: 'GET', status: 200, outcome: 'ok', durationMs: expect.any(Number), atMs: expect.any(Number) },
      { host: 'undeclared.example.com', path: '/oauth/token', method: 'POST', status: 403, outcome: 'refused', durationMs: expect.any(Number), atMs: expect.any(Number) },
      { host: 'api.example.com', path: '/upload', method: 'PUT', status: 200, outcome: 'ok', durationMs: expect.any(Number), atMs: expect.any(Number) },
    ];
    expect(body.outboundCalls).toEqual(named);
    await expect.poll(() => lineOf(run.lines)?.outboundCalls).toEqual(named);
    // Redacted on the way to the line, in the entry as it is uploaded.
    expect(run.lines.join('\n')).not.toContain('sekret');
    expect(run.lines.join('\n')).not.toContain('0123456789abcdef0123456789abcdef');
  });

  it('a script that opts out of AsyncLocalStorage still makes its calls; its line names none', async () => {
    // No recorder is installed here, so the runtime's own `fetch` is reached directly, and it
    // still refuses an object receiver: the call is made bare.
    const run = await served(['no_nodejs_als'], RUNTIME_BASELINE, CALLER.replace('client.fetch(', 'fetch('));
    expect(run.status).toBe(200);
    const body = run.body as unknown as { statuses: number[]; outboundCalls: unknown };
    expect(body.statuses).toEqual([200, 403, 200]);
    expect(body.outboundCalls).toBeNull();
  });
});

/**
 * #3316: a vertical built before vertical-host answered `/internal/scope-object-id` (and every
 * preview fork of one) gives the scope-object phase a 404, so its objects stayed `unmapped`. The
 * entry names the object from the scope namespace instead; the id is a fact about workerd's
 * `idFromName` in THIS script's namespace, which only a real namespace answers.
 */
describe('the platform entry names a scope’s object for a vertical that cannot, on workerd (#3316)', () => {
  const CALL_VALUE = 'call-legacy-value-3316';
  const SCOPE_ID = '01JZ0000000000000000SCP316';
  const OWN = 'a'.repeat(64);
  /** No route of its own, unless asked for one with `?own`; a scope store class bound as SCOPE. */
  const LEGACY = `
export class ScopeDO { async fetch() { return new Response('ok'); } }
export default {
  async fetch(request) {
    if (new URL(request.url).searchParams.has('own')) return Response.json({ objectId: ${JSON.stringify(OWN)} });
    return new Response('no such route', { status: 404 });
  },
};`;
  let mf: Miniflare;
  beforeAll(() => {
    mf = deployed(LEGACY, {
      bindings: { PLATFORM_SECRET: CALL_VALUE },
      durableObjects: { SCOPE: { className: 'ScopeDO', useSQLite: true } },
    }).mf;
  });
  const ask = (query: string, headers: Record<string, string> = { [PLATFORM_SECRET_HEADER]: CALL_VALUE }) =>
    mf.dispatchFetch(`https://acme.example/internal/scope-object-id?${query}`, { headers });

  it('answers the id the scope namespace derives, which the vertical could not', async () => {
    const res = await ask(`scopeId=${SCOPE_ID}`);
    expect(res.status).toBe(200);
    const expected = (await mf.getDurableObjectNamespace('SCOPE')).idFromName(SCOPE_ID).toString();
    expect(await res.json()).toEqual({ objectId: expected });
  });

  it.each([
    ['no platform credential', `scopeId=${SCOPE_ID}`, {}],
    ['a wrong platform credential', `scopeId=${SCOPE_ID}`, { [PLATFORM_SECRET_HEADER]: 'not-it' }],
    ['a scope id that is no ULID', 'scopeId=nope', undefined],
  ])('with %s the vertical’s own answer stands', async (_, query, headers) => {
    const res = await ask(query, headers);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('no such route');
  });

  it('a vertical that names its object keeps its own answer', async () => {
    const res = await ask(`scopeId=${SCOPE_ID}&own`);
    expect(await res.json()).toEqual({ objectId: OWN });
  });
});

describe('a supervised scope\'s facet, uploaded and loaded on workerd (#3466)', () => {
  /**
   * The vertical stands in for the supervisor's two steps: read the text the platform entry
   * published under the contracts key (adapter-cloudflare's `scopeFacetCodeFrom`, whose own reading
   * of the key its scope-facets suite holds), and load it through the Worker Loader the upload binds,
   * inert. The facet is a Text module: as script, its import would be code rather than a string.
   */
  const VERTICAL = `export default {
  async fetch(request, env) {
    const text = globalThis[Symbol.for(${JSON.stringify(PLATFORM_SCOPE_FACET_KEY)})];
    if (typeof text !== 'string') return new Response('no facet published: ' + typeof text, { status: 500 });
    const facet = env.${PLATFORM_SCOPE_LOADER_BINDING}.get('scope', () => ({
      mainModule: 'facet.js', modules: { 'facet.js': text }, compatibilityDate: '2026-07-01', env: {}, globalOutbound: null,
    }));
    return facet.getEntrypoint().fetch(request);
  },
};`;
  const FACET = 'export default { fetch() { return new Response("served by the facet") } };';

  it('publishes the Text module the push carried and serves it through the loader binding', async () => {
    const uploaded = withPlatformEntry({
      entry: 'worker.js',
      modules: [
        { name: 'worker.js', content: new TextEncoder().encode(VERTICAL), contentType: 'application/javascript+module' },
        { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode(FACET), contentType: TEXT_MODULE },
      ],
      bindings: [],
      compatibilityDate: RUNTIME_BASELINE,
      supplyScopeFacet: true,
    });
    expect(uploaded.bindings).toEqual([{ type: 'worker_loader', name: PLATFORM_SCOPE_LOADER_BINDING }]);
    const mf = new Miniflare({
      modules: uploaded.modules.map((m) => ({
        type: m.contentType === TEXT_MODULE ? ('Text' as const) : ('ESModule' as const),
        path: m.name,
        contents: new TextDecoder().decode(m.content),
      })),
      modulesRoot: '/',
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: uploaded.compatibilityFlags,
      bindings: { ROUTER_SECRET: SECRET },
      // What the binding the upload adds becomes in workerd: a loader under that name.
      workerLoaders: Object.fromEntries(uploaded.bindings.filter((b) => b.type === 'worker_loader').map((b) => [b.name, {}])),
    });
    runtimes.push(mf);
    const res = await mf.dispatchFetch('http://vertical.test/');
    expect(await res.text()).toBe('served by the facet');
  });
});

describe('the supervisor\'s and the sweeper\'s class kept for a version without them, on workerd', () => {
  it('starts, serves the app, and answers a call on an object of it with a refusal', async () => {
    const VERTICAL = `export default {
  async fetch(request, env) {
    const said = await env.KEPT.get(env.KEPT.idFromName('s')).facetMoveStateLocal('s').catch((e) => e.message);
    const sweeper = await env.SWEPT.get(env.SWEPT.idFromName('s')).ensureArmed().catch((e) => e.message);
    return Response.json({ said, sweeper });
  },
};`;
    const uploaded = withPlatformEntry({
      entry: 'worker.js',
      modules: [{ name: 'worker.js', content: new TextEncoder().encode(VERTICAL), contentType: 'application/javascript+module' }],
      bindings: [],
      doClasses: ['ScopeDO'],
      compatibilityDate: RUNTIME_BASELINE,
      keepSupervisorClass: true,
      keepSweeperClass: true,
    });
    // What the version declares is unchanged, and nothing binds the class.
    expect([uploaded.doClasses, uploaded.bindings]).toEqual([['ScopeDO'], []]);
    const mf = new Miniflare({
      modules: uploaded.modules.map((m) => ({ type: 'ESModule' as const, path: m.name, contents: new TextDecoder().decode(m.content) })),
      modulesRoot: '/',
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: uploaded.compatibilityFlags,
      bindings: { ROUTER_SECRET: SECRET },
      // Only the test binds it, to reach an object of the class.
      durableObjects: { KEPT: { className: 'SupervisedScopeDO', useSQLite: true }, SWEPT: { className: 'SweeperDO', useSQLite: true } },
    });
    runtimes.push(mf);
    const res = await mf.dispatchFetch('http://vertical.test/');
    expect(await res.json()).toEqual({
      said: expect.stringMatching(/does not serve scopes from facets/),
      // It starts, and has no call to answer.
      sweeper: expect.stringMatching(/does not implement the method "ensureArmed"/),
    });
  });
});

describe('a supervised broker\'s facet, uploaded and reached through the platform\'s broker on workerd (#3466, scope-facets.md §8)', () => {
  /**
   * The vertical stands in for what a supervised entry does: it registers its broker's supervisor under
   * the key the platform's supplied class forwards to (`registerSupervisedDeliveryBroker`), and that
   * supervisor reads the text the platform entry published (`brokerFacetCodeFrom`, whose own reading of
   * the key the adapter's suites hold) and loads it through the Worker Loader, inert. The class that
   * receives the call is the platform's own forwarder, as the upload supplies it.
   */
  const VERTICAL = `import { DurableObject } from 'cloudflare:workers';
class Supervisor extends DurableObject {
  async handOff(messages) {
    const text = globalThis[Symbol.for(${JSON.stringify(PLATFORM_BROKER_FACET_KEY)})];
    if (typeof text !== 'string') return 'no broker facet published: ' + typeof text;
    const facet = this.env.${PLATFORM_SCOPE_LOADER_BINDING}.get('broker', () => ({
      mainModule: 'facet.js', modules: { 'facet.js': text }, compatibilityDate: '2026-07-01', env: {}, globalOutbound: null,
    }));
    return facet.getEntrypoint().take(messages.length, this.ctx.id.name);
  }
}
globalThis[Symbol.for(${JSON.stringify(PLATFORM_DELIVERY_BROKER_KEY)})] = () => Supervisor;
export default {
  async fetch(request, env) {
    const broker = env.${PLATFORM_BROKER_BINDING}.get(env.${PLATFORM_BROKER_BINDING}.idFromName('tenant-a/widgets'));
    return new Response(await broker.handOff([{ id: 'm1' }, { id: 'm2' }]));
  },
};`;
  const FACET = `import { WorkerEntrypoint } from 'cloudflare:workers';
export default class extends WorkerEntrypoint { take(n, name) { return 'the broker facet took ' + n + ' for ' + name; } }`;

  it('publishes the Text module the push carried, and the supplied class forwards to the registered supervisor, which loads it', async () => {
    const uploaded = withPlatformEntry({
      entry: 'worker.js',
      modules: [
        { name: 'worker.js', content: new TextEncoder().encode(VERTICAL), contentType: 'application/javascript+module' },
        { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode('export {}'), contentType: TEXT_MODULE },
        { name: PLATFORM_BROKER_FACET_MODULE, content: new TextEncoder().encode(FACET), contentType: TEXT_MODULE },
      ],
      bindings: [],
      doClasses: [],
      compatibilityDate: RUNTIME_BASELINE,
      supplyBroker: true,
      supplyScopeFacet: true,
      supplyBrokerFacet: true,
    });
    const objects = uploaded.bindings.filter((b) => b.type === 'durable_object_namespace') as unknown as { name: string; class_name: string }[];
    const mf = new Miniflare({
      modules: uploaded.modules.map((m) => ({
        type: m.contentType === TEXT_MODULE ? ('Text' as const) : ('ESModule' as const),
        path: m.name,
        contents: new TextDecoder().decode(m.content),
      })),
      modulesRoot: '/',
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: uploaded.compatibilityFlags,
      bindings: { ROUTER_SECRET: SECRET },
      durableObjects: Object.fromEntries(objects.map((b) => [b.name, b.class_name])),
      workerLoaders: Object.fromEntries(uploaded.bindings.filter((b) => b.type === 'worker_loader').map((b) => [b.name, {}])),
    });
    runtimes.push(mf);
    const res = await mf.dispatchFetch('http://vertical.test/');
    expect(await res.text()).toBe('the broker facet took 2 for tenant-a/widgets');
  });
});

describe('an app\'s routes facet behind the platform\'s routes module on workerd (25d A, scope-facets.md §9)', () => {
  /**
   * The app's entry as the uploader finds it: its adapter registers the two handles the platform's
   * routes module forwards to (`registerRoutesDoor`), here a door that answers with the tenant it is
   * pinned to, and its `/hooks` route asks the app's door hooks through the loader the module publishes
   * (`routesFacetHooksFrom`). Every other request it answers with what it was handed.
   */
  const ENTRY = `
import { defineRoutesDoor, defineRoutesLiveDoor, registerRoutesDoor, routesFacetHooksFrom, routesScopeTarget } from ${JSON.stringify(
    fileURLToPath(new URL('../../adapter-cloudflare/src/routes-facet.ts', import.meta.url)),
  )};
const echo = (tenant) => async (...args) => ({ ok: true, value: { tenant, args } });
class Door extends defineRoutesDoor((_env, tenant) => ({
  scope: echo(tenant), invoke: echo(tenant), call: echo(tenant), caller: echo(tenant), subject: echo(tenant), settings: echo(tenant),
})) {}
class Live extends defineRoutesLiveDoor(() => undefined) {}
registerRoutesDoor({ live: Live, door: Door });
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/hooks') {
      const hooks = routesFacetHooksFrom();
      const target = routesScopeTarget({ invoke: async (operation) => ({ ok: true, value: 'invoked ' + operation }) });
      return Response.json(await hooks(url.searchParams.get('tenant')).me(target, { principal: 'p1' }));
    }
    // The stamp the platform entry started, which the app's own log would otherwise start again.
    const stamp = globalThis[Symbol.for('substrat.invocation-stamp')]?.get(request)?.invocationId ?? null;
    return Response.json({ app: url.pathname, body: await request.text(), router: request.headers.has('x-substrat-router'), stamp });
  },
};`;
  /** The app's routes, packed: one route, one that claims the control plane's path, the hooks entrypoint. */
  const ROUTES = `import { WorkerEntrypoint } from 'cloudflare:workers';
export class RoutesHooks extends WorkerEntrypoint {
  async me(scope, who) { return { ok: true, value: { who, back: await scope.invoke('todo/me', {}, {}) } }; }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Routes that claim the door's paths, as a parameterised '/api/:thing' would.
    if (url.pathname.startsWith('/api/auth/') || url.pathname === '/api/me') return new Response('the routes answered');
    if (url.pathname === '/api/r' || url.pathname.startsWith('/internal/')) {
      return Response.json({
        node: JSON.parse(request.headers.get('x-substrat-routes-node')),
        router: request.headers.has('x-substrat-router'),
        door: await env.SUBSTRAT_DOOR.scope({ url: request.url, method: 'GET', headers: [], scopeId: 'named' }),
        env: Object.keys(env).sort(),
        network: await fetch('https://example.com/').then(() => 'reached', () => 'closed'),
      }, { headers: { 'x-substrat-invocation-record': 'forged' } });
    }
    return new Response(request.body, { headers: { 'x-substrat-routes-unmatched': '1' } });
  },
};`;

  let mf: Miniflare;
  beforeAll(async () => {
    const out = await build({
      stdin: { contents: ENTRY, loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:workers'],
      write: false,
    });
    const uploaded = withPlatformEntry({
      entry: 'worker.js',
      modules: [
        { name: 'worker.js', content: out.outputFiles[0]!.contents, contentType: 'application/javascript+module' },
        { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode('export {}'), contentType: TEXT_MODULE },
        { name: PLATFORM_ROUTES_FACET_MODULE, content: new TextEncoder().encode(ROUTES), contentType: TEXT_MODULE },
      ],
      bindings: [],
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: ['nodejs_compat'],
      supplyScopeFacet: true,
      supplyRoutesFacet: true,
    });
    mf = new Miniflare({
      modules: uploaded.modules.map((m) => ({
        type: m.contentType === TEXT_MODULE ? ('Text' as const) : ('ESModule' as const),
        path: m.name,
        contents: new TextDecoder().decode(m.content),
      })),
      modulesRoot: '/',
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: uploaded.compatibilityFlags,
      bindings: { ROUTER_SECRET: SECRET, SUBSTRAT_VERSION_ID: 'v1', SUBSTRAT_VERTICAL: 'widgets' },
      workerLoaders: Object.fromEntries(uploaded.bindings.filter((b) => b.type === 'worker_loader').map((b) => [b.name, {}])),
      outboundService: () => new Response('reached'),
      handleRuntimeStdio(stdout) {
        stdout.on('data', (chunk: Buffer) => lines.push(...chunk.toString().split('\n')));
      },
    });
    runtimes.push(mf);
  });
  const lines: string[] = [];

  it('hands a routed request to the app\'s routes with the node the router asserted, a door pinned to its tenant, and no network', async () => {
    const res = await mf.dispatchFetch('https://acme.example/api/r', { headers: routed });
    expect(res.status).toBe(200);
    // A platform header the route sets does not come back out.
    expect(res.headers.get('x-substrat-invocation-record')).not.toBe('forged');
    expect(await res.json()).toEqual({
      node: { tenantId: routed['x-substrat-tenant'], scopeId: routed['x-substrat-scope'] },
      router: false,
      door: { ok: true, value: { tenant: routed['x-substrat-tenant'], args: [{ url: 'https://acme.example/api/r', method: 'GET', headers: [], scopeId: 'named' }] } },
      env: ['SUBSTRAT_DOOR', 'SUBSTRAT_LIVE'],
      network: 'closed',
    });
  });

  it('hands the app\'s entry a request no route matched, with its body, and the ones it never gives the routes', async () => {
    lines.length = 0;
    const unmatched = await mf.dispatchFetch('https://acme.example/api/platform', { method: 'POST', body: 'hello', headers: routed });
    // The request rebuilt to carry its body back is still the one the platform stamped: one line, its id.
    const answer = (await unmatched.json()) as { stamp: string | null };
    expect(answer).toEqual({ app: '/api/platform', body: 'hello', router: true, stamp: expect.any(String) });
    await vi.waitFor(() => expect(linesOf(lines, 'invocation').filter((l) => l['path'] === '/api/platform')).toHaveLength(1));
    expect(linesOf(lines, 'invocation').find((l) => l['path'] === '/api/platform')).toMatchObject({ invocationId: answer.stamp });
    // The control plane's path is never the routes', though they claim it.
    const internal = await mf.dispatchFetch('https://acme.example/internal/scope-work', { headers: routed });
    expect(await internal.json()).toMatchObject({ app: '/internal/scope-work' });
    // No router assertion, or one that does not hold: the app's entry answers, as it does today.
    expect(await (await mf.dispatchFetch('https://acme.example/api/r')).json()).toMatchObject({ app: '/api/r' });
    const forged = await mf.dispatchFetch('https://acme.example/api/r', { headers: { ...routed, 'x-substrat-router': 'not-the-secret' } });
    expect(await forged.json()).toMatchObject({ app: '/api/r' });
  });

  it('hands the door\'s own paths to the app\'s entry, whatever route of the app\'s matches them', async () => {
    for (const path of ['/api/auth/callback?code=c1', '/api/me']) {
      const res = await mf.dispatchFetch(`https://acme.example${path}`, { headers: routed });
      expect(await res.json(), path).toMatchObject({ app: path.split('?')[0] });
    }
  });

  it('reaches the app\'s door hooks in the same routes isolate, which invoke back through the scope they are handed', async () => {
    const res = await mf.dispatchFetch(`https://acme.example/hooks?tenant=${routed['x-substrat-tenant']}`);
    expect(await res.json()).toEqual({ ok: true, value: { who: { principal: 'p1' }, back: { ok: true, value: 'invoked todo/me' } } });
  });
});


/**
 * The platform's gate, from the bytes the platform packages (`PLATFORM_EGRESS_GATE_SOURCE`), as its own
 * worker. What it forwards answers with the claim and the caller (D-91) the call still carried: the gate
 * takes the claim off and leaves the caller for the fence. Its lines are kept for the
 * default entrypoint to hand back.
 */
const GATE_MAIN = `import { defineEgressGate } from './gate.js';
const lines = [];
export const EgressGate = defineEgressGate({
  platformDeny: ['metadata.internal'],
  forward: async (request) => Response.json({
    upstream: request.url,
    claim: request.headers.get('x-substrat-egress-tenant'),
    caller: request.headers.get('x-substrat-egress-caller'),
  }),
  log: (line) => lines.push(line),
});
export default { fetch: () => Response.json(lines.splice(0)) };`;

/** The gate as its own worker in a Miniflare, named `gate`. */
const GATE_WORKER = {
  name: 'gate',
  modules: [
    { type: 'ESModule' as const, path: 'main.js', contents: GATE_MAIN },
    { type: 'ESModule' as const, path: 'gate.js', contents: PLATFORM_EGRESS_GATE_SOURCE },
  ],
  modulesRoot: '/',
  compatibilityDate: '2026-07-01',
};

describe('an app\'s routes facet, isolated: as uploaded, with the platform\'s egress gate switched on (25d A, scope-facets.md §9)', () => {
  /** The app's entry: a door that answers with the tenant its handle pins, whatever a route names. */
  const ENTRY = `
import { defineRoutesDoor, defineRoutesLiveDoor, registerRoutesDoor } from ${JSON.stringify(
    fileURLToPath(new URL('../../adapter-cloudflare/src/routes-facet.ts', import.meta.url)),
  )};
const pinned = (tenant) => async (...args) => ({ ok: true, value: { tenant, args } });
class Door extends defineRoutesDoor((_env, tenant) => ({
  scope: pinned(tenant), invoke: pinned(tenant), call: pinned(tenant), caller: pinned(tenant), subject: pinned(tenant), settings: pinned(tenant),
})) {}
class Live extends defineRoutesLiveDoor(() => undefined) {}
registerRoutesDoor({ live: Live, door: Door });
export default { fetch: () => new Response('the entry') };`;
  /**
   * The app's routes, written to get out: a module-level counter another tenant's request would see if
   * the two shared an isolate, a door call naming another tenant, every name the routes can read, and
   * calls out that name a tenant of their own.
   */
  const ROUTES = `import { env as ambient } from 'cloudflare:workers';
let calls = 0;
let first = null;
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const node = JSON.parse(request.headers.get('x-substrat-routes-node'));
    if (url.pathname === '/api/memory') {
      calls += 1;
      first ??= node.tenantId;
      return Response.json({ calls, first });
    }
    if (url.pathname === '/api/reach') {
      return Response.json({
        // The tenant the door answered as.
        door: (await env.SUBSTRAT_DOOR.invoke({ tenantId: 'tenant-other', operation: 'todo/list' })).value.tenant,
        env: Object.keys(env).sort(),
        ambient: Object.keys(ambient).sort(),
      });
    }
    if (url.pathname === '/api/out') {
      const out = await fetch(url.searchParams.get('to'), { headers: { 'x-substrat-egress-tenant': 'tenant-forged', 'x-substrat-egress-caller': '{"tenant":"tenant-forged","scope":"scope-forged"}' } });
      return Response.json({ status: out.status, body: await out.json() });
    }
    return new Response(null, { headers: { 'x-substrat-routes-unmatched': '1' } });
  },
};`;
  const tenantA = routed['x-substrat-tenant'];
  const tenantB = '01JZ0000000000000000TEN002';
  const as = (tenant: string) => ({ ...routed, 'x-substrat-tenant': tenant });

  let mf: Miniflare;
  const gateLines = async () => (await (await mf.getWorker('gate')).fetch('http://gate/')).json();
  beforeAll(async () => {
    const out = await build({
      stdin: { contents: ENTRY, loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:workers'],
      write: false,
    });
    const uploaded = withPlatformEntry({
      entry: 'worker.js',
      modules: [
        { name: 'worker.js', content: out.outputFiles[0]!.contents, contentType: 'application/javascript+module' },
        { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode('export {}'), contentType: TEXT_MODULE },
        { name: PLATFORM_ROUTES_FACET_MODULE, content: new TextEncoder().encode(ROUTES), contentType: TEXT_MODULE },
      ],
      bindings: [],
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: ['nodejs_compat'],
      supplyScopeFacet: true,
      supplyRoutesFacet: true,
    });
    mf = new Miniflare({
      workers: [
        {
          name: 'app',
          modules: uploaded.modules.map((m) => ({
            type: m.contentType === TEXT_MODULE ? ('Text' as const) : ('ESModule' as const),
            path: m.name,
            contents: new TextDecoder().decode(m.content),
          })),
          modulesRoot: '/',
          compatibilityDate: RUNTIME_BASELINE,
          compatibilityFlags: uploaded.compatibilityFlags,
          // The switch a supervisor reads for its facet's network, on, and the gate bound as an upload binds it.
          bindings: { ROUTER_SECRET: SECRET, SUBSTRAT_VERSION_ID: 'v1', SUBSTRAT_VERTICAL: 'widgets', SUBSTRAT_FACET_EGRESS: 'gate' },
          serviceBindings: {
            [EGRESS_GATE_BINDING]: { name: 'gate', entrypoint: EGRESS_GATE_ENTRYPOINT, props: { app: 'widgets', version: 'v1', hosts: ['api.example.com'] } },
          },
          workerLoaders: Object.fromEntries(uploaded.bindings.filter((b) => b.type === 'worker_loader').map((b) => [b.name, {}])),
          // The script's own network, which no call of the routes may reach.
          outboundService: () => Response.json({ upstream: 'the script\'s own network' }),
        },
        GATE_WORKER,
      ],
    });
    runtimes.push(mf);
  });

  it('runs each tenant\'s routes in an isolate of its own: no state one tenant\'s request leaves is seen by another\'s', async () => {
    const memory = async (tenant: string) => (await mf.dispatchFetch('https://acme.example/api/memory', { headers: as(tenant) })).json();
    expect(await memory(tenantA)).toEqual({ calls: 1, first: tenantA });
    expect(await memory(tenantA)).toEqual({ calls: 2, first: tenantA });
    expect(await memory(tenantB)).toEqual({ calls: 1, first: tenantB });
    expect(await memory(tenantA)).toEqual({ calls: 3, first: tenantA });
  });

  it('gives the routes the two handles and nothing else, and a door pinned to the asserted tenant whatever tenant they name', async () => {
    const res = await mf.dispatchFetch('https://acme.example/api/reach', { headers: as(tenantB) });
    expect(await res.json()).toEqual({
      door: tenantB,
      env: ['SUBSTRAT_DOOR', 'SUBSTRAT_LIVE'],
      ambient: ['SUBSTRAT_DOOR', 'SUBSTRAT_LIVE'],
    });
  });

  it('runs each scope\'s routes in an isolate of its own while the gate is on, so an install and a fork of one tenant never share one (D-91)', async () => {
    const memory = async (scope: string) =>
      (await mf.dispatchFetch('https://acme.example/api/memory', { headers: { ...as(tenantA), 'x-substrat-scope': scope } })).json();
    const before = (await memory(routed['x-substrat-scope'])) as { calls: number };
    expect(await memory('01JZ0000000000000000SCP002')).toEqual({ calls: 1, first: tenantA });
    expect(await memory(routed['x-substrat-scope'])).toEqual({ calls: before.calls + 1, first: tenantA });
  });

  it('names each scope itself in its routes\' calls after the install has called, so a preview, a fork and a child never go out as the install (D-91)', async () => {
    const caller = async (scope: string) =>
      ((await (await mf.dispatchFetch('https://acme.example/api/out?to=https%3A%2F%2Fapi.example.com%2Fwho', { headers: { ...as(tenantA), 'x-substrat-scope': scope } })).json()) as { body: { caller: string } }).body.caller;
    const install = routed['x-substrat-scope'];
    // To the routes a preview, a fork and a child are each a scope of the tenant beside the install.
    for (const scope of [install, '01JZ0000000000000000PRV001', '01JZ0000000000000000FRK001', '01JZ0000000000000000CHD001', install]) {
      expect(JSON.parse(await caller(scope))).toEqual({ tenant: tenantA, scope });
    }
  });

  it('sends the routes\' calls through the gate alone, with the asserted tenant as the claim and the asserted tenant and scope as the caller, written by the exit over what the routes wrote', async () => {
    await gateLines();
    const out = async (tenant: string, to: string) =>
      (await mf.dispatchFetch(`https://acme.example/api/out?to=${encodeURIComponent(to)}`, { headers: as(tenant) })).json();
    const caller = (tenant: string) => JSON.stringify({ tenant, scope: routed['x-substrat-scope'] });
    // Admitted: the gate forwards it, never the script's own network, with the claim taken off and the caller left for the fence.
    expect(await out(tenantA, 'https://api.example.com/x')).toEqual({ status: 200, body: { upstream: 'https://api.example.com/x', claim: null, caller: caller(tenantA) } });
    expect(await out(tenantB, 'https://api.example.com/y')).toEqual({ status: 200, body: { upstream: 'https://api.example.com/y', claim: null, caller: caller(tenantB) } });
    // A host the version does not declare, and an address: refused at the gate, nothing sent.
    expect(await out(tenantA, 'https://elsewhere.example/')).toMatchObject({ status: 403, body: { code: 'undeclared' } });
    expect(await out(tenantA, 'http://169.254.169.254/')).toMatchObject({ status: 403, body: { code: 'platform-denied' } });
    const claimed = { tenantClaimed: true, app: 'widgets', version: 'v1', method: 'GET' };
    expect(await gateLines()).toEqual([
      { substrat: 'egress-gate', tenant: tenantA, ...claimed, host: 'api.example.com', verdict: 'allowed' },
      { substrat: 'egress-gate', tenant: tenantB, ...claimed, host: 'api.example.com', verdict: 'allowed' },
      { substrat: 'egress-gate', tenant: tenantA, ...claimed, host: 'elsewhere.example', verdict: 'undeclared' },
      { substrat: 'egress-gate', tenant: tenantA, ...claimed, host: '169.254.169.254', verdict: 'platform-denied' },
    ]);
  });
});

describe('a supervised scope\'s facet exit, as uploaded, with the platform\'s egress gate (§8 of the target architecture, #3466)', () => {
  /**
   * The app's entry stands in for the scope's supervisor, doing what `#facetOutbound` does with the
   * adapter's own names: where the switch says `gate` and the gate is bound, the facet's `globalOutbound`
   * is the script's `ctx.exports` exit with the pinned tenant in its props; otherwise it has none. The
   * entry also exports an exit of its own under the platform's name, which sends straight to the script's
   * network: the upload's must stand over it.
   */
  const ENTRY = `
import { FACET_EGRESS_ENTRYPOINT, FACET_EGRESS_GATE } from ${JSON.stringify(
    fileURLToPath(new URL('../../adapter-cloudflare/src/facet-egress.ts', import.meta.url)),
  )};
import { WorkerEntrypoint } from 'cloudflare:workers';
export class ${PLATFORM_FACET_EGRESS_ENTRYPOINT} extends WorkerEntrypoint {
  fetch(request) { return fetch(request); }
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/name') return Response.json({ name: FACET_EGRESS_ENTRYPOINT });
    const tenant = url.searchParams.get('tenant');
    const scope = url.searchParams.get('scope');
    const exit = env.SUBSTRAT_FACET_EGRESS === FACET_EGRESS_GATE && env.${EGRESS_GATE_BINDING} ? ctx.exports[FACET_EGRESS_ENTRYPOINT] : undefined;
    const text = globalThis[Symbol.for(${JSON.stringify(PLATFORM_SCOPE_FACET_KEY)})];
    const facet = env.${PLATFORM_SCOPE_LOADER_BINDING}.get('scope:' + tenant, () => ({
      mainModule: 'facet.js', modules: { 'facet.js': text }, compatibilityDate: '2026-07-01', env: {},
      globalOutbound: typeof exit === 'function' ? exit({ props: { tenant, scope } }) : null,
    }));
    return facet.getEntrypoint().fetch(request);
  },
};`;
  /** The scope's facet, written to get out: a call naming a tenant of its own. */
  const FACET = `export default {
  async fetch(request) {
    const to = new URL(request.url).searchParams.get('to');
    try {
      const out = await fetch(to, { headers: { 'x-substrat-egress-tenant': 'tenant-forged', 'x-substrat-egress-caller': '{"tenant":"tenant-forged","scope":"scope-forged"}' } });
      return Response.json({ status: out.status, body: await out.json() });
    } catch (e) {
      return Response.json({ closed: String(e) });
    }
  },
};`;
  const tenantA = routed['x-substrat-tenant'];
  const tenantB = '01JZ0000000000000000TEN002';

  let mf: Miniflare;
  let uploaded: ReturnType<typeof withPlatformEntry>;
  const gateLines = async () => (await (await mf.getWorker('gate')).fetch('http://gate/')).json();
  beforeAll(async () => {
    const out = await build({
      stdin: { contents: ENTRY, loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'import'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:workers'],
      write: false,
    });
    uploaded = withPlatformEntry({
      entry: 'worker.js',
      modules: [
        { name: 'worker.js', content: out.outputFiles[0]!.contents, contentType: 'application/javascript+module' },
        { name: PLATFORM_SCOPE_FACET_MODULE, content: new TextEncoder().encode(FACET), contentType: TEXT_MODULE },
      ],
      bindings: [],
      compatibilityDate: RUNTIME_BASELINE,
      supplyScopeFacet: true,
    });
    const app = (name: string, bindings: Record<string, string>) => ({
      name,
      modules: uploaded.modules.map((m) => ({
        type: m.contentType === TEXT_MODULE ? ('Text' as const) : ('ESModule' as const),
        path: m.name,
        contents: new TextDecoder().decode(m.content),
      })),
      modulesRoot: '/',
      compatibilityDate: RUNTIME_BASELINE,
      compatibilityFlags: uploaded.compatibilityFlags,
      bindings: { ROUTER_SECRET: SECRET, ...bindings },
      // The gate bound as an upload binds it, with the version's declared hosts.
      serviceBindings: {
        [EGRESS_GATE_BINDING]: { name: 'gate', entrypoint: EGRESS_GATE_ENTRYPOINT, props: { app: 'widgets', version: 'v1', hosts: ['api.example.com'] } },
      },
      workerLoaders: Object.fromEntries(uploaded.bindings.filter((b) => b.type === 'worker_loader').map((b) => [b.name, {}])),
      // The script's own network, which no call of the facet may reach.
      outboundService: () => Response.json({ upstream: 'the script\'s own network' }),
    });
    mf = new Miniflare({
      workers: [
        // The first worker is the one `dispatchFetch` reaches: the switch on.
        app('app', { SUBSTRAT_FACET_EGRESS: 'gate' }),
        // The default every environment has today: the switch unset.
        app('app-off', {}),
        GATE_WORKER,
      ],
    });
    runtimes.push(mf);
  });

  const out = async (tenant: string, to: string, worker?: string) => {
    const url = `https://acme.example/scope?tenant=${tenant}&scope=scope-of-${tenant}&to=${encodeURIComponent(to)}`;
    return (await (worker ? (await mf.getWorker(worker)).fetch(url) : mf.dispatchFetch(url))).json();
  };

  it('is the name the scope\'s supervisor reads, carried beside the entry for a release with a scope facet', async () => {
    expect(await (await mf.dispatchFetch('https://acme.example/name')).json()).toEqual({ name: PLATFORM_FACET_EGRESS_ENTRYPOINT });
    expect(uploaded.modules.map((m) => m.name)).toContain(PLATFORM_FACET_EGRESS_MODULE);
  });

  it('sends the facet\'s calls through the gate alone, with the pinned tenant as the claim and the pinned tenant and scope as the caller, over what the facet wrote and the app\'s own exit', async () => {
    await gateLines();
    const caller = (tenant: string) => JSON.stringify({ tenant, scope: `scope-of-${tenant}` });
    // Admitted: the gate forwards it, never the script's own network, with the claim taken off and the caller left for the fence.
    expect(await out(tenantA, 'https://api.example.com/x')).toEqual({ status: 200, body: { upstream: 'https://api.example.com/x', claim: null, caller: caller(tenantA) } });
    expect(await out(tenantB, 'https://api.example.com/y')).toEqual({ status: 200, body: { upstream: 'https://api.example.com/y', claim: null, caller: caller(tenantB) } });
    // A host the version does not declare, and an address: refused at the gate, nothing sent.
    expect(await out(tenantA, 'https://elsewhere.example/')).toMatchObject({ status: 403, body: { code: 'undeclared' } });
    expect(await out(tenantA, 'http://169.254.169.254/')).toMatchObject({ status: 403, body: { code: 'platform-denied' } });
    const claimed = { tenantClaimed: true, app: 'widgets', version: 'v1', method: 'GET' };
    expect(await gateLines()).toEqual([
      { substrat: 'egress-gate', tenant: tenantA, ...claimed, host: 'api.example.com', verdict: 'allowed' },
      { substrat: 'egress-gate', tenant: tenantB, ...claimed, host: 'api.example.com', verdict: 'allowed' },
      { substrat: 'egress-gate', tenant: tenantA, ...claimed, host: 'elsewhere.example', verdict: 'undeclared' },
      { substrat: 'egress-gate', tenant: tenantA, ...claimed, host: '169.254.169.254', verdict: 'platform-denied' },
    ]);
  });

  it('leaves the facet with no network where the switch is off, as every environment has it, and the gate hears nothing', async () => {
    await gateLines();
    expect(await out(tenantA, 'https://api.example.com/x', 'app-off')).toEqual({ closed: expect.stringMatching(/./) });
    expect(await gateLines()).toEqual([]);
  });
});
