import { expect, it, vi } from 'vitest';
import { routeKvKey } from '@substrat-run/adapter-cloudflare/routing';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { FLEET_DIRECTORY_TTL_MS, fleetDirectoryKey, fleetConfigureKey, fleetHealthKey } from '@substrat-run/contracts';
import region, { AppSupervisor, DirectoryPublisher, RateLimitDO, RegionalIssuer } from '../src/region.js';

vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class {
    constructor(readonly ctx: ExecutionContext, readonly env: unknown) {}
  },
  DurableObject: class {
    constructor(readonly ctx: DurableObjectState, readonly env: unknown) {}
  },
}));

it('counts and refuses requests synchronously without touching durable storage', () => {
  const ctx = {
    get storage(): never {
      throw new Error('Rate-limit windows must stay in memory');
    },
  } as unknown as DurableObjectState;
  const counter = new RateLimitDO(ctx, {});
  const policy = { limit: 1, period: 60 };
  expect(counter.take(policy)).toEqual({ success: true });
  expect(counter.take(policy)).toEqual({ success: false });
});

it('pins the supervisor and code to the installation and keeps the scope database on upgrade', async () => {
  const tenant = '01JZ0000000000000000000001';
  const scope = '01JZ0000000000000000000002';
  const host = 'region.example.com';
  const install = { team: 'demo', release: 'r1', deploymentRef: 'serving' };
  const rows = new Map<string, unknown>([
    [routeKvKey(host), {
      v: 1, tenant_id: tenant, scope_id: scope, vertical_slug: 'todo', surface: 'app',
      region: null, primary: true, scope_hostnames: [host],
      dispatch: { kind: 'version', ref: 'serving', outbound_json: null, calls_json: null, scope_stores_json: null },
    }],
    [`install/${JSON.stringify([tenant, 'todo', scope])}`, install],
  ]);
  const abort = vi.fn();
  const facets = {
    abort,
    get(name: string, start: () => void) {
      expect(name).toBe(JSON.stringify([tenant, scope]));
      start();
      return { fetch: (req: Request) => Response.json(Object.fromEntries(req.headers)) };
    },
  };
  const load = vi.fn((_id: string, _code: () => Promise<WorkerLoaderWorkerCode>) => ({
    getDurableObjectClass: () => ({}),
  }));
  let delayed: Request | undefined;
  const getByName = vi.fn(() => ({
    fetch(request: Request) {
      delayed ??= request.clone();
      return supervisor.fetch(request);
    },
  }));
  const env = {
    ROUTES: { get: (key: string) => rows.get(key) },
    APPS: { getByName },
    LOADER: { get: load },
    RELEASES: { get: (key: string) => key },
    ROUTER_SECRET: 'not-for-a-facet',
  } as unknown as Parameters<typeof region.fetch>[1];
  const supervisor = new AppSupervisor({ facets } as unknown as DurableObjectState, env);
  const call = () => region.fetch(new Request(`https://${host}/`, {
    headers: { 'x-substrat-placement': 'spoof', 'x-substrat-tenant': 'spoof' },
  }), env, {} as ExecutionContext);
  const headers = await (await call()).json();
  expect(headers).toHaveProperty('x-substrat-tenant', tenant);
  expect(headers).not.toHaveProperty('x-substrat-placement');
  expect(headers).not.toHaveProperty('x-substrat-router');
  expect(getByName).toHaveBeenCalledWith(JSON.stringify(['demo', 'todo']));
  install.release = 'r2';
  const upgraded = await call();
  expect(upgraded.status).toBe(200);
  await upgraded.text();
  // A second r1 request was routed before the upgrade but reaches the supervisor after r2 finished.
  expect((await supervisor.fetch(delayed!)).status).toBe(503);
  expect(abort).toHaveBeenCalledTimes(1);
  expect(abort).toHaveBeenCalledWith(JSON.stringify([tenant, scope]), expect.any(Error));
  expect(load.mock.calls.map(([id]) => id)).toEqual(['r1', 'r2'].map((r) => JSON.stringify(['demo', 'todo', tenant, r])));
  const code = await load.mock.calls[1]![1]();
  expect(code.modules[code.mainModule]).toBe(JSON.stringify(['todo', 'r2']));
  // The region says what it does not offer in one plain value, and binds none of it: an app that asks
  // whether a binding is there and degrades keeps finding it absent (#4648).
  expect(code.env).toEqual({ SUBSTRAT_REGION_UNAVAILABLE: 'ai,files,mail,telemetry' });
  for (const name of ['AI', 'EMAIL', 'SUBSTRAT_SCOPE_WORK', 'SUBSTRAT_BROKER_TELEMETRY']) expect(code.env).not.toHaveProperty(name);
  expect(code.globalOutbound).toBeNull();
});

it('keeps the release active until the last response chunk is delivered', async () => {
  const install = { team: 'demo', release: 'r1', deploymentRef: 'serving' };
  const env = { ROUTES: { get: () => install }, RELEASES: { get: (key: string) => key } } as unknown as Parameters<typeof region.fetch>[1];
  const abort = vi.fn();
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const facet = { fetch: () => new Response(install.release === 'r1' ? stream.readable : null) };
  const ctx = { facets: { abort, get: () => facet } } as unknown as DurableObjectState;
  const supervisor = new AppSupervisor(ctx, env);
  const call = () => supervisor.fetch(new Request('https://region.example.com/', {
    headers: { 'x-substrat-placement': JSON.stringify({ ...install, app: 'todo', tenant: 'a', scope: 's' }) },
  }));

  const body = (await call()).text();
  await writer.write(new TextEncoder().encode('first'));
  install.release = 'r2';
  expect((await call()).status).toBe(503);
  expect(abort).not.toHaveBeenCalled();
  await writer.write(new TextEncoder().encode('last'));
  await writer.close();
  expect(await body).toBe('firstlast');
  expect((await call()).status).toBe(200);
  expect(abort).toHaveBeenCalledTimes(1);
});

it('refuses a delayed ref still installed for another scope, including on cold start', async () => {
  const a = { team: 'demo', deploymentRef: 'A', release: 'r1' };
  const b = { team: 'demo', deploymentRef: 'B', release: 'r2' };
  const rows = new Map([
    ['install/["tenant","todo","other"]', a],
    ['install/["tenant","todo","moved"]', b],
  ]);
  const env = { ROUTES: { get: (key: string) => rows.get(key) }, RELEASES: { get: (key: string) => key } } as unknown as Parameters<typeof region.fetch>[1];
  const abort = vi.fn();
  const get = vi.fn(() => ({ fetch: () => new Response(null) }));
  const ctx = { facets: { get, abort } } as unknown as DurableObjectState;
  const supervisor = new AppSupervisor(ctx, env);
  const call = (install: typeof a) => supervisor.fetch(new Request('https://region.example.com/', {
    headers: { 'x-substrat-placement': JSON.stringify({ ...install, tenant: 'tenant', app: 'todo', scope: 'moved' }) },
  }));

  expect((await call({ ...a, release: b.release })).status).toBe(503);
  expect((await call(b)).status).toBe(200);
  expect((await call(a)).status).toBe(503);
  expect(abort).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledTimes(1);
});

it('accepts only fresh publications for this region and never falls back to cached or manual routes', async () => {
  const secret = crypto.randomUUID();
  const host = 'managed.example.test';
  const tenantId = '01JZ0000000000000000000001';
  const scopeId = '01JZ0000000000000000000002';
  const rows = new Map<string, string>();
  const env = {
    REGION_ID: 'west', REGION_PLATFORM_SECRET: secret,
    ROUTES: {
      get: (key: string) => JSON.parse(rows.get(key) ?? 'null'),
      put: (key: string, value: string) => rows.set(key, value),
    },
    RELEASES: { get: (key: string) => key },
    APPS: { getByName: () => ({ fetch: (req: Request) => new Response(req.headers.get('x-substrat-placement')) }) },
    DIRECTORY: { getByName: () => writer },
  } as unknown as Parameters<typeof region.fetch>[1];
  const writer = new DirectoryPublisher({ blockConcurrencyWhile: (run: () => void) => run() } as unknown as DurableObjectState, env);
  // A two-minute build must still have its full 90-second delivery window.
  const startedAt = Date.now() - 120_000;
  const target = { tenantId, scopeId, verticalSlug: 'todo', deploymentRef: 'stable', region: null, surface: 'app' };
  const publish = async (id: string, at: number, withdraw = false, issuedAt = Math.floor(Date.now() / 1000)) => {
    const directory = { regionId: id, startedAt: at, entries: withdraw ? [] : [{ hostname: host, target, release: 'r2' }] };
    const body = await new EncryptJWT({ directory }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience(id).setIssuedAt(issuedAt).setExpirationTime('90s').encrypt(await fleetDirectoryKey(id, secret));
    return region.fetch(new Request('https://control.example.test/internal/region-directory', {
      method: 'PUT', body, headers: { 'content-length': String(body.length) },
    }), env, {} as ExecutionContext);
  };
  const read = () => region.fetch(new Request('https://' + host), env, {} as ExecutionContext);
  rows.set(routeKvKey(host), JSON.stringify({
    v: 1, tenant_id: tenantId, scope_id: scopeId, vertical_slug: 'todo', surface: 'app',
    region: null, primary: true, scope_hostnames: [host],
    dispatch: { kind: 'version', ref: 'old', outbound_json: null, calls_json: null, scope_stores_json: null },
  }));
  expect((await read()).status).toBe(404);
  expect((await publish('east', startedAt)).status).toBe(403);
  expect((await publish('west', startedAt, false, Math.floor(Date.now() / 1000) - 91)).status).toBe(403);
  expect((await publish('west', Date.now() - FLEET_DIRECTORY_TTL_MS)).status).toBe(409);
  expect((await publish('west', startedAt)).status).toBe(204);
  expect((await publish('west', startedAt)).status).toBe(409);
  expect(await (await read()).json()).toMatchObject({ team: tenantId, release: 'r2', deploymentRef: 'stable' });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(startedAt + FLEET_DIRECTORY_TTL_MS);
  try {
    expect((await read()).status).toBe(404);
  } finally {
    clock.mockRestore();
  }
  expect((await publish('west', startedAt + 1, true)).status).toBe(204);
  expect((await publish('west', startedAt)).status).toBe(409);
  expect((await read()).status).toBe(404);
});

function managedRegion(secret: string) {
  return { REGION_ID: 'west', REGION_PLATFORM_SECRET: secret };
}

it('confines configuration and private OIDC calls to the published installation and rejects replays', async () => {
  const secret = crypto.randomUUID();
  const target = { tenantId: 'team', scopeId: 'issuer', primary: true, verticalSlug: 'auth-server', region: null, surface: 'app', deploymentRef: 'ref' };
  const entry = { hostname: 'auth.example.test', target, release: 'r1' };
  const fetch = vi.fn((_request: Request) => Response.json({ applied: 1 }));
  const storage = new Map<string, unknown>();
  const env = {
    ...managedRegion(secret),
    ROUTES: { get: () => ({ regionId: 'west', startedAt: Date.now(), entries: [entry] }) },
    RELEASES: { get: (key: string) => key },
    APPS: { getByName: () => supervisor },
  } as unknown as Parameters<typeof region.fetch>[1];
  const supervisor = new AppSupervisor({
    storage: { get: storage.get.bind(storage), put: storage.set.bind(storage) },
    facets: { get: () => ({ fetch }) }, blockConcurrencyWhile: (run: () => void) => run(),
  } as unknown as DurableObjectState, env);
  const config = { tenantId: 'team', scopeId: 'issuer', vertical: 'auth-server', deliveryId: crypto.randomUUID(), sentAt: Date.now() - 100,
    entries: [{ key: 'substrat:resources:app', value: '[]' }] };
  const key = await fleetConfigureKey('west', secret);
  const sign = () => new EncryptJWT({ config }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience('west').setIssuedAt(Math.floor(config.sentAt / 1000)).setExpirationTime('30s')
    .encrypt(key);
  const body = await sign();
  const deliver = (token: string) => region.fetch(new Request('https://control.example.test/internal/configure', {
    method: 'POST', body: token, headers: { 'content-length': String(token.length), 'x-substrat-platform': 'spoof' },
  }), env, {} as ExecutionContext);
  expect((await deliver('spoof')).status).toBe(403);
  target.tenantId = 'other';
  expect((await deliver(body)).status).toBe(404);
  target.tenantId = 'team';
  expect((await deliver(body)).status).toBe(204);
  expect((await deliver(body)).status).toBe(409);
  expect(fetch).toHaveBeenCalledTimes(1);
  const forwarded = fetch.mock.calls[0]![0];
  expect([null, 'spoof', secret]).not.toContain(forwarded.headers.get('x-substrat-platform'));
  expect(await forwarded.json()).toEqual({ tenantId: 'team', scopeId: 'issuer', entries: config.entries });

  config.deliveryId = crypto.randomUUID();
  config.entries[0]!.key = 'substrat:resources:another';
  const other = await sign();
  expect((await deliver(other)).status).toBe(204);
  expect((await deliver(body)).status).toBe(409);
  expect((await deliver(other)).status).toBe(409);

  for (const status of [400, 501]) {
    fetch.mockReturnValueOnce(new Response(secret, { status }));
    config.sentAt++;
    const refusal = await deliver(await sign());
    expect(refusal.status).toBe(status);
    expect(await refusal.text()).not.toContain(secret);
  }
  expect((await deliver(other)).status).toBe(409);

  // A 200 app shell or broken acknowledgement must not record a delivered sign-in.
  for (const invalid of ['<html>app</html>', '{"applied":', null]) {
    fetch.mockReturnValueOnce(new Response(invalid));
    config.sentAt++;
    expect((await deliver(await sign())).status).toBe(503);
  }

  const issuer = new RegionalIssuer({ props: { tenant: 'team' } } as ExecutionContext<{ tenant: string }>, env);
  const read = (path: string) => issuer.fetch(new Request('https://auth.example.test' + path));
  expect((await read('/api/setup-state')).status).toBe(403);
  expect((await read('/api/auth/jwks')).status).toBe(200);
  target.tenantId = 'other';
  expect((await read('/api/auth/jwks')).status).toBe(403);
});

it('authenticates health probes and reports the same directory expiry used by routing', async () => {
  const secret = crypto.randomUUID();
  const key = await fleetHealthKey('west', secret);
  const get = vi.fn();
  const env = { REGION_ID: 'west', REGION_PLATFORM_SECRET: secret, ROUTES: { get } } as unknown as Parameters<typeof region.fetch>[1];
  const probe = async (id: string) => {
    const body = await new EncryptJWT().setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience(id).setSubject('probe').setJti('challenge').setIssuedAt().setExpirationTime('30s').encrypt(key);
    return region.fetch(new Request('https://control.example.test/internal/region-health', {
      method: 'POST', body, headers: { 'content-length': String(body.length) },
    }), env, {} as ExecutionContext);
  };
  expect((await probe('east')).status).toBe(403);
  expect(get).not.toHaveBeenCalled();
  const snapshot = { regionId: 'west', startedAt: Date.now(), entries: [] };
  get.mockResolvedValueOnce(null).mockResolvedValueOnce(snapshot)
    .mockResolvedValueOnce({ ...snapshot, startedAt: Date.now() - FLEET_DIRECTORY_TTL_MS });
  for (const state of ['missing', 'ready', 'expired']) {
    const response = await probe('west');
    const { payload } = await jwtDecrypt(await response.text(), key, { subject: 'health', audience: 'west' });
    expect(payload).toMatchObject({ jti: 'challenge', state });
    expect(payload).not.toHaveProperty('entries');
  }
});

it('answers incomplete, never ready, from a node that needs the region\'s addresses and lacks them; the directory\'s own states come first', async () => {
  const secret = crypto.randomUUID();
  const key = await fleetHealthKey('west', secret);
  const snapshot = { regionId: 'west', startedAt: Date.now(), entries: [] };
  const stateOf = async (extra: Record<string, unknown>, stored: unknown = snapshot) => {
    const env = { REGION_ID: 'west', REGION_PLATFORM_SECRET: secret, ROUTES: { get: async () => stored }, ...extra } as unknown as Parameters<typeof region.fetch>[1];
    const body = await new EncryptJWT().setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience('west').setSubject('probe').setJti('c').setIssuedAt().setExpirationTime('30s').encrypt(key);
    const response = await region.fetch(new Request('https://control.example.test/internal/region-health', { method: 'POST', body, headers: { 'content-length': String(body.length) } }), env, {} as ExecutionContext);
    return (await jwtDecrypt(await response.text(), key, { subject: 'health', audience: 'west' })).payload.state;
  };
  const four = '10.0.0.1,10.0.0.2,203.0.113.5,203.0.113.6';
  // Not a node of a cluster (the list is not bound, egress off): nothing to know.
  expect(await stateOf({})).toBe('ready');
  // Bound by the node's config and left unset (workerd gives null), or short: two of four public addresses is not enough.
  expect(await stateOf({ REGION_CLUSTER_ADDRESSES: null, REGION_NODE_COUNT: '2' })).toBe('incomplete');
  expect(await stateOf({ REGION_CLUSTER_ADDRESSES: '10.0.0.1,10.0.0.2,203.0.113.5', REGION_NODE_COUNT: '2' })).toBe('incomplete');
  expect(await stateOf({ REGION_EGRESS: 'on' })).toBe('incomplete');
  expect(await stateOf({ REGION_CLUSTER_ADDRESSES: four, REGION_NODE_COUNT: '2' })).toBe('ready');
  expect(await stateOf({ REGION_CLUSTER_ADDRESSES: null, REGION_NODE_COUNT: '2' }, null)).toBe('missing');
  // The addresses are there, egress is on, and the network answers where it should refuse (a connect that is not "not allowed"):
  // the node is not ready, and the state names it. A network that refuses every one is ready.
  const net = (refuses: boolean) => ({ fetch: async () => { throw new Error(refuses ? 'Connection to the host is not allowed' : 'connect failed'); } });
  const egress = { REGION_EGRESS: 'on', REGION_CLUSTER_ADDRESSES: four, REGION_NODE_COUNT: '2' };
  expect(await stateOf({ ...egress, EGRESS_NET: net(false) })).toBe('egress-closed');
  expect(await stateOf({ ...egress, EGRESS_NET: net(true) })).toBe('ready');
  expect(await stateOf(egress)).toBe('egress-closed'); // egress on, no network bound: no outbound at all
});

it('only stages the regional seat for its own installation and local issuer', async () => {
  const secret = crypto.randomUUID();
  const issuer = 'https://issuer.example.test';
  const tenantId = 'team', scopeId = 'app';
  const staged = { tenantId, scopeId: 'other', issuer, owner: 'seat', ownerEmail: 'owner@example.test', entitlements: [] };
  const shared = { tenantId, primary: true, region: null, surface: 'app', deploymentRef: 'ref' };
  const entries = [
    { hostname: 'meridian.example.test', release: 'r1', target: { ...shared, scopeId, verticalSlug: 'meridian' } },
    { hostname: 'issuer.example.test', release: 'r1', target: { ...shared, scopeId: 'issuer', verticalSlug: 'auth-server' } },
  ];
  const fetch = vi.fn((_request: Request) => Response.json({ applied: 1 }));
  const env = {
    ...managedRegion(secret),
    ROUTES: { get: (key: string) => key === 'adopt/team/app' ? staged : { regionId: 'west', startedAt: Date.now(), entries } },
    APPS: { getByName: () => ({ fetch }) },
  } as unknown as Parameters<typeof region.fetch>[1];
  async function deliver() {
    const config = { tenantId, scopeId, vertical: 'meridian', deliveryId: crypto.randomUUID(), sentAt: Date.now(),
      entries: [{ key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer }) }] };
    const body = await new EncryptJWT({ config }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience('west').setIssuedAt(Math.floor(config.sentAt / 1000)).setExpirationTime('30s')
      .encrypt(await fleetConfigureKey('west', secret));
    return region.fetch(new Request('https://control.example.test/internal/configure', {
      method: 'POST', body, headers: { 'content-length': String(body.length) },
    }), env, {} as ExecutionContext);
  }
  expect((await deliver()).status).toBe(409);
  staged.scopeId = scopeId;
  entries[1]!.target.tenantId = 'other';
  expect((await deliver()).status).toBe(409);
  expect(fetch).not.toHaveBeenCalled();
  entries[1]!.target.tenantId = tenantId;
  expect((await deliver()).status).toBe(204);
  expect(await fetch.mock.calls[0]![0].json()).toMatchObject({ adoption: { owner: staged.owner, ownerEmail: staged.ownerEmail } });
});

it('waits, with Retry-After, when the directory owner does not answer: a request and the health probe both', async () => {
  const secret = crypto.randomUUID();
  const env = {
    REGION_ID: 'west', REGION_PLATFORM_SECRET: secret,
    REGION_DIRECTORY_RETRY_MS: '0',
    DIRECTORY: { getByName: () => ({ read: async () => { throw new Error('owner unreachable'); } }) },
  } as unknown as Parameters<typeof region.fetch>[1];
  const asked = await region.fetch(new Request('https://app.example.test/'), env, {} as ExecutionContext);
  expect([asked.status, asked.headers.get('retry-after')]).toEqual([503, '1']);

  const probe = await new EncryptJWT({}).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setAudience('west').setSubject('probe')
    .setJti('n1').setIssuedAt().setExpirationTime('30s').encrypt(await fleetHealthKey('west', secret));
  const health = await region.fetch(new Request('https://control.example.test/internal/region-health', { method: 'POST', body: probe, headers: { 'content-length': String(probe.length) } }), env, {} as ExecutionContext);
  expect([health.status, health.headers.get('retry-after')]).toEqual([503, '1']);
});

it('retries only its own directory read while the owner moves, and dispatches an app call at most once', async () => {
  const target = { tenantId: 'team', scopeId: 'scope', primary: true, verticalSlug: 'todo', region: null, surface: 'app', deploymentRef: 'ref' };
  const snapshot = { regionId: 'west', startedAt: Date.now(), entries: [{ hostname: 'app.example.test', target, release: 'r1' }] };
  let failures = 2;
  let reads = 0;
  const appFetch = vi.fn(async (_request: Request): Promise<Response> => new Response('ok'));
  const env = {
    ...managedRegion(crypto.randomUUID() + crypto.randomUUID()),
    DIRECTORY: { getByName: () => ({ read: async () => { reads++; if (failures-- > 0) throw new Error('owner moving'); return snapshot; } }) },
    APPS: { getByName: () => ({ fetch: appFetch }) },
  } as unknown as Parameters<typeof region.fetch>[1];
  const ask = () => region.fetch(new Request('https://app.example.test/'), env, {} as ExecutionContext);

  const served = await ask();
  expect([served.status, await served.text()]).toEqual([200, 'ok']);
  expect(reads).toBe(3); // two failed reads retried, the third answered
  expect(appFetch).toHaveBeenCalledTimes(1);

  // A request with a body reaches the app whole after the retried reads: the body is not read before them.
  // workerd's identity stream, which node lacks, is an ordinary transform here.
  vi.stubGlobal('IdentityTransformStream', TransformStream);
  failures = 2;
  const posted = await region.fetch(new Request('https://app.example.test/', { method: 'POST', body: 'payload-body' }), env, { waitUntil: () => undefined } as unknown as ExecutionContext);
  expect(posted.status).toBe(200);
  expect(await appFetch.mock.calls.at(-1)![0].text()).toBe('payload-body');
  vi.unstubAllGlobals();
  expect(appFetch).toHaveBeenCalledTimes(2);

  // A failure after dispatch is the app's: the call is not made a second time.
  appFetch.mockRejectedValueOnce(new Error('node gone'));
  const lost = await ask().catch((e: unknown) => e);
  expect(lost instanceof Response ? lost.status : 'threw').not.toBe(200);
  expect(appFetch).toHaveBeenCalledTimes(3);

  // An owner that stays away costs the budget and no more: 503 with Retry-After, the app never called.
  failures = Infinity;
  const gone = await region.fetch(new Request('https://app.example.test/'), { ...env, REGION_DIRECTORY_RETRY_MS: '120' } as never, {} as ExecutionContext);
  expect([gone.status, gone.headers.get('retry-after')]).toEqual([503, '1']);
  expect(appFetch).toHaveBeenCalledTimes(3);
});
