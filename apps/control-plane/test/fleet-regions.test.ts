import { base64url } from 'jose';
import { fleetRegionRoutes } from '../src/fleet-regions.js';
import { masterBinding, regionCredential } from '../src/region-credentials.js';
import { SELF, env } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type FleetRegistry } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { mintSession, type OidcEnv } from '@substrat-run/oidc-rp';

declare const __REGION_DDL__: string;
const actor = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const id = scopeId.parse(ulid());
const email = 'regional-staff@example.test';
const endpoint = 'https://storage.example.test';
const region = (key: string) => ({
  id: key, provider: 'example', zone: 'eu-1', bucket: 'fleet-' + key, bucketRegion: 'eu',
  endpoint, baseDomain: key + '.example.test', nodes: ['node-a', 'node-b'],
});
const placement = { regionId: 'west', tenantId: tenant, scopeId: id, vertical: 'acme/crm' };
const pinned = { ...placement, scopeId: scopeId.parse(ulid()), vertical: 'acme/pinned' };
const second = { ...placement, regionId: 'south', scopeId: scopeId.parse(ulid()), vertical: 'acme/shop' };
let headers: Record<string, string>;
const request = (path = '', body?: unknown, auth = headers) => SELF.fetch('https://cp.test/api/regions' + path, {
  headers: { ...auth, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
});

beforeAll(async () => {
  const db = env.AUTH_DB;
  await db.exec('CREATE TABLE IF NOT EXISTS staff_actor (email TEXT PRIMARY KEY, actor TEXT NOT NULL, name TEXT, added_at TEXT NOT NULL, added_by TEXT, revoked_at TEXT)');
  await db.prepare('INSERT INTO staff_actor (email, actor, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)').bind(email, actor).run();
  await db.batch(__REGION_DDL__.split(';').filter(sql => sql.trim()).map(sql => db.prepare(sql)));
  const token = await mintSession({ SESSION_SECRET: env.SESSION_SECRET } as OidcEnv, { id: ulid(), email, emailVerified: true });
  headers = { authorization: 'Bearer ' + token };
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  await host.admin.createTenant(actor, { id: tenant, slug: 'region-team', name: 'Team' });
  for (const { scopeId, vertical } of [placement, second, pinned]) {
    await host.provisionScope(actor, { tenantId: tenant, scopeId, vertical, jurisdiction: scopeId === pinned.scopeId ? 'us' : 'global' });
    await host.admin.activateScope(actor, tenant, scopeId);
  }
});

it('requires a rostered person even for a service or dev actor', async () => {
  expect((await request('', undefined, {})).status).toBe(401);
  expect((await request('', region('east'), { [SERVICE_TOKEN_HEADER]: 'test-service-token' })).status).toBe(401);
  expect((await request('/placements', placement, { [DEV_ACTOR_HEADER]: actor })).status).toBe(401);
  expect((await request('/west/health', undefined, {})).status).toBe(401);
  expect((await request('/west/deploy', {}, { [SERVICE_TOKEN_HEADER]: 'test-service-token' })).status).toBe(401);
  expect((await request('/west/pause', {}, { [SERVICE_TOKEN_HEADER]: 'test-service-token' })).status).toBe(401);
  expect((await request('/west/resume', {}, { [DEV_ACTOR_HEADER]: actor })).status).toBe(401);
});

it('rejects credentials in either the registration or the storage URL', async () => {
  const withUser = endpoint.replace('://', `://${actor}@`);
  for (const extra of [{ platformSecret: 'value' }, { endpoint: withUser }, { endpoint: endpoint + '?signature=x' }]) {
    expect((await request('', { ...region('private'), ...extra })).status).toBe(400);
  }
});

it('records nodes and derived secret references, preserving the original registration on conflict', async () => {
  const input = region('north');
  expect((await request('', input)).status).toBe(201);
  expect((await request('', { ...input, nodes: ['replacement'] })).status).toBe(409);
  const health = await request('/north/health');
  expect(health.headers.get('cache-control')).toBe('no-store');
  expect(await health.json()).toEqual({ state: 'unconfigured' });
  const { regions } = await (await request()).json<FleetRegistry>();
  expect(regions.find(r => r.id === input.id)).toEqual({
    ...input, status: 'registered', deployment: null, report: null, bucketKeyRef: 'REGION_NORTH_BUCKET_KEY', platformSecretRef: 'REGION_NORTH_PLATFORM_SECRET',
  });
});

it('only places an installed app and keeps the first region pin under competing writes', async () => {
  for (const key of ['west', 'south']) expect((await request('', region(key))).status).toBe(201);
  expect((await request('/placements', pinned)).status).toBe(409);
  expect((await request('/placements', { ...placement, vertical: 'other' })).status).toBe(404);
  expect((await request('/placements', { ...placement, regionId: 'unknown' })).status).toBe(409);
  const replies = await Promise.all([placement, second].map(input => request('/placements', input)));
  expect(replies.map(r => r.status).sort()).toEqual([201, 409]);
  const { placements } = await (await request()).json<FleetRegistry>();
  const [winner, other] = replies[0]!.ok ? [placement, second] : [second, placement];
  expect(placements).toEqual([{ tenantId: tenant, vertical: winner.vertical, regionId: winner.regionId }]);
  expect((await request('/placements', { ...other, regionId: winner.regionId })).status).toBe(201);
  expect(await env.AUTH_DB.prepare('SELECT added_by FROM fleet_app_placements WHERE tenant_id = ?').bind(tenant).first('added_by')).toBe(actor);
});

it('shows only public deployment fields to staff and keeps credentials out of responses and logs', async () => {
  const db = env.AUTH_DB;
  const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const credentials = { keyId: random(), secret: random(), platformSecret: random(), publicKey: random(), fleetPrefix: 'regions/test' };
  const input = { ...region('sealed'), credentials };
  const master = { version: 1, key: random() };
  const bindings = { [masterBinding]: JSON.stringify(master), PLATFORM_DRAIN_KICK: undefined };
  const app = fleetRegionRoutes({ db, bindings, staff: async () => actor, scope: async () => undefined, releaseOf: async () => undefined, manifestOf: async () => null, activeScopes: async () => [], recordPause: async () => {} });
  const register = () => app.request('/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  const read = () => db.prepare('SELECT * FROM fleet_region_credentials WHERE region_id = ?')
    .bind(input.id).first<{ wrapped_key: string; ciphertext: string; key_version: number }>();
  const logs = ['log', 'error', 'warn', 'info', 'debug'].map(name =>
    vi.spyOn(console, name as 'log').mockImplementation(() => {}));
  try {
    expect((await request('', input, {})).status).toBe(401);
    expect((await request('', input)).status).toBe(503); // No master in the default Worker.
    expect(await read()).toBeNull();
    const created = await register();
    expect(created.status).toBe(201);
    const conflict = await register();
    expect(conflict.status).toBe(409);
    const root = { ...region('root'), credentials: { ...credentials, fleetPrefix: undefined, publicKey: random() } };
    expect((await app.request('/', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(root),
    })).status).toBe(201);
    // Another region with the deploy key 'sealed' holds: refused, in the words a provisioning run uses.
    const shared = await app.request('/', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...region('shared'), credentials }),
    });
    expect(shared.status).toBe(409);
    expect(await shared.json()).toMatchObject({ detail: 'region sealed already holds this deploy public key: each region needs its own' });
    expect(await db.prepare('SELECT id FROM fleet_regions WHERE id = ?').bind('shared').first()).toBeNull();
    const listed = await app.request('/');
    expect(listed.headers.get('cache-control')).toBe('no-store');
    const row = (await read())!;
    const deploy = await app.request('/sealed/deploy', {
      method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'content-length': '2' },
    });
    expect(deploy.status).toBe(400); // Reached signature validation with the decrypted credential.
    const responses = await Promise.all([created, conflict, listed, deploy].map(r => r.text()));
    const observed = JSON.stringify([responses, logs.map(log => log.mock.calls)]);
    for (const value of [credentials.keyId, credentials.secret, credentials.platformSecret, master.key, row.wrapped_key, row.ciphertext]) {
      expect(observed.includes(value)).toBe(false);
    }
    expect(JSON.stringify(row).includes(credentials.secret)).toBe(false);
    const { regions } = JSON.parse(responses[2]!) as FleetRegistry;
    const stored = regions.find(r => r.id === input.id)!;
    expect(stored.deployment).toEqual({ fleetPrefix: credentials.fleetPrefix, publicKey: credentials.publicKey });
    expect(regions.find(r => r.id === root.id)?.deployment).toEqual({ fleetPrefix: null, publicKey: root.credentials.publicKey });
    expect(stored.encrypted).toBe(true);
    const platform = () => regionCredential(db, bindings, input.id, 'platform', stored.platformSecretRef);
    expect(await platform()).toBe(credentials.platformSecret);
    const auth = await regionCredential(db, bindings, input.id, 'bucket', stored.bucketKeyRef);
    expect(JSON.parse(auth!)).toEqual({ endpoint, bucket: input.bucket, bucketRegion: input.bucketRegion,
      keyId: credentials.keyId, secret: credentials.secret, publicKey: credentials.publicKey, fleetPrefix: credentials.fleetPrefix });

    // A bad master must not select a working legacy key or send a probe.
    Reflect.set(bindings, stored.platformSecretRef, random());
    bindings[masterBinding] = JSON.stringify({ version: 1, key: random() });
    await expect(platform()).rejects.toThrow('Regional credentials unavailable');
    expect(await (await app.request('/sealed/health')).json()).toEqual({ state: 'unconfigured' });
    expect(await read()).toEqual(row);

    const next = { version: 2, key: random() };
    bindings[masterBinding] = JSON.stringify({ ...next, previous: master });
    expect(await platform()).toBe(credentials.platformSecret);
    const rotated = (await read())!;
    expect(rotated.key_version).toBe(2);
    expect(rotated.wrapped_key).not.toBe(row.wrapped_key);
    expect(rotated.ciphertext).toBe(row.ciphertext);
    bindings[masterBinding] = JSON.stringify(next);
    expect(await platform()).toBe(credentials.platformSecret);
    await db.prepare("UPDATE fleet_regions SET base_domain = 'other.example.test' WHERE id = ?").bind(input.id).run();
    await expect(platform()).rejects.toThrow('Regional credentials unavailable');
    // The root registration still uses the previous version. Listing must
    // decrypt it without rotating it, while isolating the tampered row.
    bindings[masterBinding] = JSON.stringify({ ...next, previous: master });
    const mixed = await (await app.request('/')).json<FleetRegistry>();
    expect(mixed.regions.find(r => r.id === input.id)?.deployment).toBeNull();
    expect(mixed.regions.find(r => r.id === root.id)?.deployment).toEqual({ fleetPrefix: null, publicKey: root.credentials.publicKey });
    expect(await db.prepare('SELECT key_version FROM fleet_region_credentials WHERE region_id = ?')
      .bind(root.id).first('key_version')).toBe(1);
  } finally {
    logs.forEach(log => log.mockRestore());
  }
});

it('does not place an app whose release uses what regions do not support yet, and says which', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const { admin } = host;
  const team = tenantId.parse(ulid());
  await admin.createTenant(actor, { id: team, slug: 'region-held', name: 'Held' });
  const install = async (vertical: string, manifestJson: string | null) => {
    const versionId = ulid();
    const ref = `${vertical}-serving`;
    const scope = scopeId.parse(ulid());
    await admin.registerVertical(actor, { slug: vertical, name: vertical, source: 'cli' });
    await admin.publishVersion(actor, {
      id: versionId, verticalSlug: vertical, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref, manifestJson,
    } as never);
    await admin.setVerticalServing(actor, vertical, { versionId, ref, doClasses: [], migrationTag: 'v1' });
    await host.provisionScope(actor, { tenantId: team, scopeId: scope, vertical });
    await admin.activateScope(actor, team, scope);
    const hostname = `${vertical}-${scope.toLowerCase()}.region.example.test`;
    await admin.bindHostname(actor, { hostname, tenantId: team, scopeId: scope, surface: 'app', region: null, canonical: true });
    await admin.setHostnameStatus(actor, hostname, 'active');
    return { regionId: 'west', tenantId: team, scopeId: scope, vertical };
  };
  const scheduled = await install('region-scheduled', JSON.stringify({ declaredEvents: [], schedules: [{ id: 'nightly' }] }));
  const refused = await request('/placements', scheduled);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ detail: expect.stringContaining('Not supported in regions yet: it declares schedules') });
  expect(await env.AUTH_DB.prepare('SELECT 1 FROM fleet_app_placements WHERE tenant_id = ?').bind(team).first()).toBeNull();
  // No manifest is a refusal, never a pass.
  expect((await request('/placements', await install('region-bare', null))).status).toBe(409);
  const plain = await install('region-plain', '{"declaredEvents":[]}');
  expect((await request('/placements', plain)).status).toBe(201);
  // Where the region said, within the quarter hour, that its build runs schedules, the same release is placed.
  const answer = (at: number) => env.AUTH_DB.prepare(`INSERT INTO fleet_region_status (region_id, build, answered_at) VALUES ('west', ?, ?)
    ON CONFLICT (region_id) DO UPDATE SET build = excluded.build, answered_at = excluded.answered_at`)
    .bind(JSON.stringify({ version: '2.0', runs: ['schedules'], runsBy: { schedules: ['n1'] }, nodes: 1, registered: ['n1'], held: [] }), new Date(at).toISOString()).run();
  await env.AUTH_DB.batch([env.AUTH_DB.prepare("DELETE FROM fleet_region_nodes WHERE region_id = 'west'"), env.AUTH_DB.prepare("INSERT INTO fleet_region_nodes (region_id, node_id) VALUES ('west', 'n1')")]);
  await answer(Date.now() - 20 * 60_000);
  expect((await request('/placements', scheduled)).status).toBe(409);
  await answer(Date.now());
  expect((await request('/placements', scheduled)).status).toBe(201);
});

it('pauses a region only when staff name the live scopes placed there, logs each way once, and takes no placement while paused', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const team = tenantId.parse(ulid());
  await host.admin.createTenant(actor, { id: team, slug: 'region-paused', name: 'Paused' });
  const install = async (vertical: string, { kind, jurisdiction = 'global' }: { kind?: 'preview'; jurisdiction?: 'global' | 'us' } = {}) => {
    const scope = scopeId.parse(ulid());
    await host.provisionScope(actor, { tenantId: team, scopeId: scope, vertical, jurisdiction, ...(kind ? { kind } : {}) });
    await host.admin.activateScope(actor, team, scope);
    return { regionId: 'halted', tenantId: team, scopeId: scope, vertical };
  };
  const app = await install('acme/desk');
  // Placed with the app, and not live scopes of the region: a preview, and a scope pinned to a jurisdiction.
  await install('acme/desk', { kind: 'preview' });
  await install('acme/desk', { jurisdiction: 'us' });
  const other = await install('acme/till');
  expect((await request('', region('halted'))).status).toBe(201);
  expect((await request('/placements', app)).status).toBe(201);
  const status = async () => (await (await request()).json<FleetRegistry>()).regions.find(r => r.id === 'halted')!.status;
  const rows = async () => (await host.admin.auditLog(actor, { action: ['pauseRegion', 'resumeRegion'] }))
    .map(row => [row.action, row.actor, row.after]);

  for (const body of [{}, { acknowledgeScopes: 2 }]) {
    const refused = await request('/halted/pause', body);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ detail: expect.stringContaining('placed in this region: 1.') });
  }
  expect(await status()).toBe('registered');
  expect(await rows()).toEqual([]);

  expect((await request('/halted/pause', { acknowledgeScopes: 1 })).status).toBe(200);
  expect((await request('/halted/pause', {})).status).toBe(200); // Already paused: nothing to acknowledge or log.
  expect(await status()).toBe('paused');
  const placed = await request('/placements', other);
  expect(placed.status).toBe(409);
  expect(await placed.json()).toMatchObject({ detail: expect.stringContaining('paused') });

  const resumed = await request('/halted/resume', {});
  expect(resumed.status).toBe(200);
  expect(await resumed.json()).toMatchObject({ notice: expect.stringContaining('next three-minute pass') });
  expect((await request('/halted/resume', {})).status).toBe(200);
  expect(await status()).toBe('registered');
  const logged = await rows();
  expect(logged).toHaveLength(2);
  expect(logged).toEqual(expect.arrayContaining([
    ['pauseRegion', actor, { regionId: 'halted', placedScopes: 1 }], ['resumeRegion', actor, { regionId: 'halted' }],
  ]));
  expect((await request('/unknown/pause', {})).status).toBe(404);
  expect((await request('/unknown/resume', {})).status).toBe(404);
});

it('leaves a region as it was when the pause cannot be logged', async () => {
  expect((await request('', region('unlogged'))).status).toBe(201);
  const app = fleetRegionRoutes({
    db: env.AUTH_DB, bindings: {}, staff: async () => actor, scope: async () => undefined, releaseOf: async () => undefined,
    manifestOf: async () => null, activeScopes: async () => [], recordPause: async () => { throw new Error('log unavailable'); },
  });
  const paused = await app.request('/unlogged/pause', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect(paused.status).toBe(500);
  expect(await env.AUTH_DB.prepare("SELECT status FROM fleet_regions WHERE id = 'unlogged'").first('status')).toBe('registered');
});

// The route's own check is passed, and the pause lands before the rows are written.
it.each([
  ['pins no tenant', 'late-new', false],
  ['adds no app to a tenant already pinned', 'late-pinned', true],
])('a placement that a pause overtakes %s', async (_name, key, alreadyPinned) => {
  const db = env.AUTH_DB;
  const team = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  expect((await request('', region(key))).status).toBe(201);
  if (alreadyPinned) await db.prepare('INSERT INTO fleet_tenant_regions (tenant_id, region_id, added_by) VALUES (?, ?, ?)').bind(team, key, actor).run();
  const app = fleetRegionRoutes({
    db, bindings: {}, staff: async () => actor, manifestOf: async () => null, activeScopes: async () => [], recordPause: async () => {},
    scope: async () => ({ vertical: 'acme/late', status: 'active', kind: '', jurisdiction: 'global' }) as never,
    releaseOf: async () => {
      await db.prepare("UPDATE fleet_regions SET status = 'paused' WHERE id = ?").bind(key).run();
      return undefined;
    },
  });
  const placed = await app.request('/placements', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ regionId: key, tenantId: team, scopeId: scope, vertical: 'acme/late' }),
  });
  expect(placed.status).toBe(409);
  const count = (table: string) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?`).bind(team).first<number>('n');
  expect(await count('fleet_app_placements')).toBe(0);
  expect(await count('fleet_tenant_regions')).toBe(alreadyPinned ? 1 : 0);
});
