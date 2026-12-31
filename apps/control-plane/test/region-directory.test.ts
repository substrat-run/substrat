import { env } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { credentialInsert, masterBinding } from '../src/region-credentials.js';
import { base64url, EncryptJWT, jwtDecrypt } from 'jose';
import { fleetHealthKey, fleetConfigureKey, type Scope, fleetDirectory, fleetDirectoryKey, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import worker from '../src/worker.js';
import { ulid } from '@substrat-run/kernel';
import { pollRegion } from '../src/region-health.js';
import { regionalConfig } from '../src/region-configure.js';
import { publishRegionDirectories } from '../src/region-directory.js';
import { regionNodeDifference, regionRunsOf } from '../src/region-support.js';

declare const __REGION_DDL__: string;

let fixture: Awaited<ReturnType<typeof registry>>;
beforeAll(async () => { fixture = await registry(); });

async function registry() {
  const db = env.AUTH_DB;
  const actor = platformActorId.parse(ulid());
  const west = tenantId.parse(ulid());
  const east = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  const secrets: Record<string, string> = {};
  await db.batch(__REGION_DDL__.split(';').filter(sql => sql.trim()).map(sql => db.prepare(sql)));
  for (const [region, tenant] of [['west', west], ['east', east]] as const) {
    const ref = 'REGION_' + region.toUpperCase() + '_PLATFORM_SECRET';
    secrets[ref] = crypto.randomUUID();
    await db.batch([
      db.prepare(`INSERT INTO fleet_regions (id, provider, zone, bucket, bucket_region, endpoint,
        base_domain, bucket_key_ref, platform_secret_ref, added_by) VALUES (?, 'test', 'eu', ?, 'eu', 'https://storage.example.test', ?, ?, ?, ?)`)
        .bind(region, region, region + '.example.test', region + '_KEY', ref, actor),
      db.prepare('INSERT INTO fleet_tenant_regions (tenant_id, region_id, added_by) VALUES (?, ?, ?)').bind(tenant, region, actor),
      db.prepare("INSERT INTO fleet_app_placements (tenant_id, vertical_slug, added_by) VALUES (?, 'todo', ?)").bind(tenant, actor),
    ]);
  }
  // West uses an envelope, east retains its legacy binding. Give west a
  // different legacy value so accidental fallback fails authentication.
  const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const westKey = random();
  secrets[masterBinding] = JSON.stringify({ version: 1, key: random() });
  await db.batch(await credentialInsert(db, secrets, {
    id: 'west', endpoint: 'https://storage.example.test', bucket: 'west', bucketRegion: 'eu',
    baseDomain: 'west.example.test', provider: 'test', zone: 'eu', nodes: [],
    credentials: { keyId: random(), secret: random(), publicKey: random(), platformSecret: westKey },
  }));
  return { db, actor, west, east, scope, secrets, westKey };
}

it('refreshes both regions on the three-minute cron with one access summary and no individual reads', async () => {
  const { actor, secrets } = fixture;
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }));
  try {
    await worker.scheduled({ cron: '*/3 * * * *' } as ScheduledController, { ...env, ...secrets } as never);
    expect(send).toHaveBeenCalledTimes(4); // a health probe and a directory for each region
    expect(await host.admin.accessLog(actor, { method: 'listHostnames' })).toHaveLength(0);
    expect(await host.admin.accessLog(actor, { method: 'summarizedReads' })).toHaveLength(1);
  } finally {
    send.mockRestore();
  }
});

it('publishes only placed apps to their own region, rechecking rebound names and withdrawing inactive routes', async () => {
  const { db, actor, west, east, scope, secrets } = fixture;
  let active = true;
  let behind = false;
  const admin = {
    manifestOf: async () => '{"declaredEvents":[]}',
    listHostnames: async (_actor: string, filter: { tenantId: string; verticalSlug: string }) =>
      (filter.tenantId === west ? ['west', 'rebound', 'unplaced', 'pinned'] : ['east']).map(hostname => ({ hostname, scopeId: scope })),
    readRegionRoute: async (hostname: string) => {
      if (behind && hostname === 'rebound') throw new Error('catch-up failed');
      return active ? { release: 'current', target: {
        tenantId: ['east', 'rebound'].includes(hostname) ? east : west, scopeId: scope,
        verticalSlug: hostname === 'unplaced' ? 'shop' : 'todo', surface: 'app', region: hostname === 'pinned' ? 'eu' : null,
        primary: true, hostnames: [hostname, 'rebound', 'unplaced', 'pinned'], deploymentRef: 'serving', servingHeldUntil: '2030-01-01T00:00:00.000Z',
      } } : undefined;
    },
  } as unknown as Parameters<typeof publishRegionDirectories>[1];
  const sent = new Map<string, string>();
  const modes = new Set<string | undefined>();
  const publish = () => publishRegionDirectories(db, admin, actor, secrets, async (url, init) => {
    if (String(url).endsWith('/internal/region-directory')) modes.add(init?.redirect);
    sent.set(String(url), String(init?.body));
    return new Response(null, { status: 204 });
  });
  const read = async (id: string) => {
    const token = sent.get('https://control.' + id + '.example.test/internal/region-directory')!;
    const key = await fleetDirectoryKey(id, id === 'west' ? fixture.westKey : secrets['REGION_' + id.toUpperCase() + '_PLATFORM_SECRET']!);
    return fleetDirectory.parse((await jwtDecrypt(token, key, { audience: id })).payload.directory).entries;
  };
  await publish();
  expect([...modes]).toEqual(['manual']);
  for (const [id, tenant] of [['west', west], ['east', east]] as const) {
    expect(await read(id)).toMatchObject([{ hostname: id, release: 'current', target: {
      tenantId: tenant, hostnames: [id], verticalSlug: 'todo', deploymentRef: 'serving', servingHeldUntil: '2030-01-01T00:00:00.000Z',
    } }]);
  }
  // The second read fails after collecting west. Replace the old snapshot
  // even though we cannot confirm whether that installation is still active.
  behind = true;
  await publish();
  expect(await read('west')).toEqual([]);
  expect(await read('east')).toMatchObject([{ hostname: 'east' }]);
  behind = false;
  active = false;
  await publish();
  expect(await read('east')).toEqual([]);
});

it('holds back a release that uses what regions do not support yet, scope by scope: the release serving stays, staff are told why, and nothing is recorded until the region answers', async () => {
  const { db, actor, west, scope, secrets } = fixture;
  const other = scopeId.parse(ulid());
  const ok = '{"declaredEvents":[]}';
  const manifests: Record<string, string | null> = { r1: ok, r2: JSON.stringify({ declaredEvents: [], schedules: [{ id: 'nightly' }] }), r3: null, r4: ok, a1: ok };
  // Each scope of the app routes to its own release.
  const routes: Record<string, string> = { west: 'r1', second: 'a1' };
  let failing = false;
  let gone = false;
  let existing: string[] = [scope, other];
  let scopesFail = false;
  const admin = {
    manifestOf: async (_vertical: string, id: string) => { if (failing) throw new Error('registry unavailable'); return manifests[id] ?? null; },
    listHostnames: async (_actor: string, filter: { tenantId: string }) => filter.tenantId !== west ? [] : [{ hostname: 'west', scopeId: scope }, ...(gone ? [] : [{ hostname: 'second', scopeId: other }])],
    listScopes: async () => { if (scopesFail) throw new Error('directory unavailable'); return existing.map(id => ({ id })); },
    readRegionRoute: async (hostname: string) => ({ release: routes[hostname]!, target: {
      tenantId: west, scopeId: hostname === 'west' ? scope : other, verticalSlug: 'todo', surface: 'app', region: null, primary: true, hostnames: [hostname], deploymentRef: 'serving',
    } }),
  } as unknown as Parameters<typeof publishRegionDirectories>[1];
  const sent: string[] = [];
  let status = 204;
  const publish = () => publishRegionDirectories(db, admin, actor, secrets, async (url, init) => {
    if (!String(url).includes('west') || !String(url).includes('region-directory')) return new Response(null, { status: 204 });
    if (status === 204) sent.push(String(init?.body));
    return new Response(null, { status });
  });
  const served = async () => {
    const key = await fleetDirectoryKey('west', fixture.westKey);
    return Object.fromEntries(fleetDirectory.parse((await jwtDecrypt(sent.at(-1)!, key, { audience: 'west' })).payload.directory).entries.map(e => [e.hostname, e.release]));
  };
  const rows = async () => Object.fromEntries((await db.prepare('SELECT scope_id, serving_release s, held_release h, held_reasons r, held_at t FROM fleet_region_releases WHERE tenant_id = ?').bind(west)
    .all<{ scope_id: string; s: string | null; h: string | null; r: string | null; t: string | null }>()).results.map(r => [r.scope_id === scope ? 'west' : 'second', r]));
  const reset = async () => {
    await db.prepare('DELETE FROM fleet_region_releases').run();
  };
  await reset();

  await publish();
  expect(await served()).toEqual({ west: 'r1', second: 'a1' });
  expect(await rows()).toMatchObject({ west: { s: 'r1', h: null }, second: { s: 'a1', h: null } });
  // One scope's promote to a release declaring schedules: ITS release stays, the other scope is untouched and keeps its own.
  routes.west = 'r2';
  await publish();
  expect(await served()).toEqual({ west: 'r1', second: 'a1' });
  const held = (await rows()).west!;
  expect(held).toMatchObject({ s: 'r1', h: 'r2' });
  expect(JSON.parse(held.r!)).toEqual([expect.stringContaining('schedules')]);
  // The reverse: the other scope moves to an unsupported release while the first is supported again.
  routes.west = 'r4';
  routes.second = 'r2';
  await publish();
  expect(await served()).toEqual({ west: 'r4', second: 'a1' });
  expect(await rows()).toMatchObject({ west: { s: 'r4', h: null, t: null }, second: { s: 'a1', h: 'r2' } });
  // Held again by the next pass: the same release keeps its first time. No manifest at all is a refusal too.
  const first = (await rows()).second!.t;
  await publish();
  expect((await rows()).second!.t).toBe(first);
  routes.second = 'r3';
  await publish();
  expect(JSON.parse((await rows()).second!.r!)).toEqual(['the release’s manifest cannot be read']);
  // A send the region did not answer 204 for records nothing: r4 -> r1 is supported, and not counted as served.
  routes.west = 'r1';
  status = 503;
  await publish();
  expect((await rows()).west).toMatchObject({ s: 'r4' });
  status = 204;
  await publish();
  expect((await rows()).west).toMatchObject({ s: 'r1' });
  // A read that fails is not a verdict: the pass sends nothing and records nothing, and names the release.
  failing = true;
  routes.west = 'r2';
  const before = sent.length;
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await publish();
  expect(sent.length).toBe(before);
  expect(log).toHaveBeenCalledWith(expect.stringContaining('"release":"r2"'));
  log.mockRestore();
  failing = false;
  expect((await rows()).west).toMatchObject({ s: 'r1', h: null });
  // A scope with no name left (or names not active for a pass) keeps its row while the scope exists; the row goes with the scope, and a directory
  // that cannot answer deletes nothing.
  routes.west = 'r1';
  gone = true;
  await publish();
  expect(Object.keys(await rows()).sort()).toEqual(['second', 'west']);
  existing = [scope];
  scopesFail = true;
  await publish();
  expect(Object.keys(await rows()).sort()).toEqual(['second', 'west']);
  scopesFail = false;
  await publish();
  expect(Object.keys(await rows())).toEqual(['west']);
  gone = false;
  existing = [scope, other];

  // A scope that never served is left out when its first release is unsupported.
  await reset();
  routes.west = 'r2';
  routes.second = 'a1';
  await publish();
  expect(await served()).toEqual({ second: 'a1' });
  expect(await rows()).toMatchObject({ west: { s: null, h: 'r2' } });
  await reset();
});

it('records by the pass that started last: two passes answered 204 that land in reverse order leave the newer one, and an old pass does not delete a newer row', async () => {
  const { db, actor, west, scope, secrets } = fixture;
  await db.prepare('DELETE FROM fleet_region_releases').run();
  let route = 'r4';
  let listed = true;
  const admin = {
    manifestOf: async () => '{"declaredEvents":[]}',
    listHostnames: async (_actor: string, filter: { tenantId: string }) => filter.tenantId === west && listed ? [{ hostname: 'west', scopeId: scope }] : [],
    listScopes: async () => listed ? [{ id: scope }] : [],
    readRegionRoute: async () => ({ release: route, target: { tenantId: west, scopeId: scope, verticalSlug: 'todo', surface: 'app', region: null, primary: true, hostnames: ['west'], deploymentRef: 'serving' } }),
  } as unknown as Parameters<typeof publishRegionDirectories>[1];
  const row = async () => db.prepare('SELECT serving_release s FROM fleet_region_releases WHERE tenant_id = ?').bind(west).first<{ s: string }>();
  // A pass that reads `route`, is held at the region until `gate` opens, and then is answered 204.
  const pass = (gate: Promise<void> | null) => publishRegionDirectories(db, admin, actor, secrets, async (url) => {
    if (gate && String(url).includes('west')) await gate;
    return new Response(null, { status: 204 });
  });
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const older = pass(gate); // reads r4 first
  await new Promise((r) => setTimeout(r, 20));
  route = 'r5';
  await pass(null); // starts later, lands first
  expect(await row()).toEqual({ s: 'r5' });
  open();
  await older; // lands last, with the older release
  expect(await row()).toEqual({ s: 'r5' });
  // The same for the delete of a scope the directory no longer lists: the older pass saw it gone, the newer one wrote it.
  listed = false;
  let open2!: () => void;
  const gate2 = new Promise<void>((r) => { open2 = r; });
  const olderGone = pass(gate2); // reads no scope
  await new Promise((r) => setTimeout(r, 20));
  listed = true;
  await pass(null);
  open2();
  await olderGone;
  expect(await row()).toEqual({ s: 'r5' });
  await db.prepare('DELETE FROM fleet_region_releases').run();
});

it('a scope a check skips for one pass, or whose names are not active, keeps its row, so a promote to an unsupported release still leaves its release serving', async () => {
  const { db, actor, west, scope, secrets } = fixture;
  await db.prepare('DELETE FROM fleet_region_releases').run();
  let route = 'r1';
  let ref: string | null = 'serving';
  let unnamed = false;
  const admin = {
    manifestOf: async (_v: string, id: string) => id === 'r2' ? JSON.stringify({ declaredEvents: [], schedules: [{ id: 'nightly' }] }) : '{"declaredEvents":[]}',
    listHostnames: async (_actor: string, filter: { tenantId: string }) => filter.tenantId === west && !unnamed ? [{ hostname: 'west', scopeId: scope }] : [],
    listScopes: async () => [{ id: scope }],
    readRegionRoute: async () => ({ release: route, target: { tenantId: west, scopeId: scope, verticalSlug: 'todo', surface: 'app', region: null, primary: true, hostnames: ['west'], deploymentRef: ref } }),
  } as unknown as Parameters<typeof publishRegionDirectories>[1];
  const pass = () => publishRegionDirectories(db, admin, actor, secrets, async () => new Response(null, { status: 204 }));
  const row = () => db.prepare('SELECT serving_release s, held_release h FROM fleet_region_releases WHERE tenant_id = ?').bind(west).first();
  await pass();
  expect(await row()).toEqual({ s: 'r1', h: null });
  ref = null; // one pass in which the route check skips the scope
  await pass();
  expect(await row()).toEqual({ s: 'r1', h: null });
  ref = 'serving';
  route = 'r2'; // promoted to a release regions do not support yet
  await pass();
  expect(await row()).toEqual({ s: 'r1', h: 'r2' });
  // No name listed for a pass (pending, verifying, failed, or none left): the scope exists, so the row stays, and an unsupported release still leaves r1 serving.
  route = 'r1';
  await pass();
  unnamed = true;
  await pass();
  expect(await row()).toEqual({ s: 'r1', h: null });
  unnamed = false;
  route = 'r2';
  await pass();
  expect(await row()).toEqual({ s: 'r1', h: 'r2' });
  await db.prepare('DELETE FROM fleet_region_releases').run();
});

it('judges a release by what the region says its build runs: a region that says nothing, or said it long ago, runs nothing, and what is served is never taken away', async () => {
  const { db, actor, west, scope, secrets, westKey } = fixture;
  await db.prepare('DELETE FROM fleet_region_releases').run();
  await db.prepare('DELETE FROM fleet_region_status').run();
  await db.prepare("INSERT OR IGNORE INTO fleet_region_nodes (region_id, node_id) VALUES ('west', 'a'), ('west', 'b')").run();
  let route = 'r1';
  const manifests: Record<string, string> = { r1: '{"declaredEvents":[]}', r2: JSON.stringify({ declaredEvents: [], schedules: [{ id: 'nightly' }] }), r3: JSON.stringify({ declaredEvents: [], schedules: [{ id: 'nightly' }] }) };
  const admin = {
    manifestOf: async (_v: string, id: string) => manifests[id] ?? null,
    listHostnames: async (_actor: string, filter: { tenantId: string }) => filter.tenantId === west ? [{ hostname: 'west', scopeId: scope }] : [],
    listScopes: async () => [{ id: scope }],
    readRegionRoute: async () => ({ release: route, target: { tenantId: west, scopeId: scope, verticalSlug: 'todo', surface: 'app', region: null, primary: true, hostnames: ['west'], deploymentRef: 'serving' } }),
  } as unknown as Parameters<typeof publishRegionDirectories>[1];
  // What the region says when probed: a build claim, none (an old region), or nothing at all (unreachable).
  let says: { runs: string[] } | 'old' | 'down' = 'old';
  let served: Record<string, string> = {};
  const send = async (url: RequestInfo | URL, init?: RequestInit) => {
    const target = String(url);
    if (!target.includes('west.example.test')) return new Response(null, { status: 204 });
    if (target.includes('region-health')) {
      if (says === 'down') return new Response(null, { status: 503 });
      const key = await fleetHealthKey('west', westKey);
      const { payload } = await jwtDecrypt(String(init?.body), key, { audience: 'west', subject: 'probe' });
      const claims = says === 'old' ? { state: 'ready' } : { state: 'ready', build: { version: '2.0', runs: says.runs, runsBy: Object.fromEntries(says.runs.map(n => [n, ['a', 'b']])), nodes: 2, registered: ['a', 'b'], held: [] } };
      return new Response(await new EncryptJWT(claims).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).setAudience('west').setSubject('health').setJti(String(payload.jti)).setIssuedAt().setExpirationTime('30s').encrypt(key));
    }
    const { payload } = await jwtDecrypt(String(init?.body), await fleetDirectoryKey('west', westKey), { audience: 'west' });
    served = Object.fromEntries(fleetDirectory.parse(payload.directory).entries.map(e => [e.hostname, e.release]));
    return new Response(null, { status: 204 });
  };
  const pass = () => publishRegionDirectories(db, admin, actor, secrets, send as typeof fetch);
  const status = () => db.prepare('SELECT build, answered_at a, accepted_pass_at p FROM fleet_region_status WHERE region_id = ?').bind('west').first<{ build: string | null; a: string | null; p: string | null }>();
  const row = () => db.prepare('SELECT serving_release s, held_release h FROM fleet_region_releases WHERE tenant_id = ?').bind(west).first();

  await pass();
  expect(served).toEqual({ west: 'r1' });
  expect(await status()).toMatchObject({ build: null, a: expect.any(String), p: expect.any(String) });
  // An old region (no build claim) runs nothing: a release with schedules is held and r1 keeps serving.
  route = 'r2';
  await pass();
  expect(served).toEqual({ west: 'r1' });
  expect(await row()).toEqual({ s: 'r1', h: 'r2' });
  // The region says it now runs schedules (its build was upgraded): the held release goes out on the next pass.
  says = { runs: ['schedules'] };
  await pass();
  expect(served).toEqual({ west: 'r2' });
  expect(await row()).toEqual({ s: 'r2', h: null });
  expect(JSON.parse((await status())!.build!)).toMatchObject({ runs: ['schedules'], nodes: 2 });
  // Silent for more than a quarter hour counts as running nothing, for a NEW release only: r2 stays served, r3 is held.
  says = 'down';
  await db.prepare("UPDATE fleet_region_status SET answered_at = ? WHERE region_id = 'west'").bind(new Date(Date.now() - 16 * 60_000).toISOString()).run();
  route = 'r3';
  await pass();
  expect(served).toEqual({ west: 'r2' });
  expect(await row()).toEqual({ s: 'r2', h: 'r3' });
  // Silent for less than that, the last answer still stands.
  await db.prepare("UPDATE fleet_region_status SET answered_at = ? WHERE region_id = 'west'").bind(new Date(Date.now() - 60_000).toISOString()).run();
  await pass();
  expect(served).toEqual({ west: 'r3' });
  await db.prepare('DELETE FROM fleet_region_releases').run();
  await db.prepare('DELETE FROM fleet_region_status').run();
});

it('credits a region with a name only when every node expected for it says it runs it', async () => {
  const { db } = fixture;
  await db.prepare('DELETE FROM fleet_region_status').run();
  await db.prepare("DELETE FROM fleet_region_nodes WHERE region_id = 'west'").run();
  await db.prepare("INSERT INTO fleet_region_nodes (region_id, node_id) VALUES ('west', 'a'), ('west', 'b')").run();
  const say = (runsBy: Record<string, string[]>, registered = [...new Set(Object.values(runsBy).flat())]) => db.prepare(`INSERT INTO fleet_region_status (region_id, build, answered_at) VALUES ('west', ?, ?)
    ON CONFLICT (region_id) DO UPDATE SET build = excluded.build, answered_at = excluded.answered_at`)
    .bind(JSON.stringify({ version: '2.0', runs: [], runsBy, nodes: registered.length, registered, held: [] }), new Date().toISOString()).run();
  // Two expected and one says it runs the name: the other could be an old build or have had no request yet.
  await say({ schedules: ['a'] });
  expect(await regionRunsOf(db, 'west')).toEqual([]);
  await say({ schedules: ['a', 'b'] });
  expect(await regionRunsOf(db, 'west')).toEqual(['schedules']);
  // One replaced by a new id: the one expected is missing.
  await say({ schedules: ['a', 'c'] });
  expect(await regionRunsOf(db, 'west')).toEqual([]);
  expect(regionNodeDifference(['a', 'b'], ['a', 'c'])).toEqual({ missing: ['b'], unexpected: ['c'] });
  // A node recorded but not expected that runs the name never helps; one that lacks it takes it away (a live older server not listed yet could host a release that needs it).
  await say({ schedules: ['a', 'b', 'c'] }, ['a', 'b', 'c']);
  expect(await regionRunsOf(db, 'west')).toEqual(['schedules']);
  await say({ schedules: ['a', 'b'] }, ['a', 'b', 'c']);
  expect(await regionRunsOf(db, 'west')).toEqual([]);
  expect(regionNodeDifference(['a', 'b'], ['a', 'b', 'c'])).toEqual({ missing: [], unexpected: ['c'] });
  // Forgotten, it holds nothing back.
  await say({ schedules: ['a', 'b'] }, ['a', 'b']);
  expect(await regionRunsOf(db, 'west')).toEqual(['schedules']);
  // Who runs what, but nobody registered: a clipped claim cannot be judged.
  await say({ schedules: ['a', 'b'] }, []);
  expect(await regionRunsOf(db, 'west')).toEqual([]);
  // A region that expects no nodes cannot be checked.
  await db.prepare("DELETE FROM fleet_region_nodes WHERE region_id = 'west'").run();
  await say({ schedules: ['a', 'b'] });
  expect(await regionRunsOf(db, 'west')).toEqual([]);
  await db.prepare('DELETE FROM fleet_region_status').run();
});

it('encrypts configuration for the placed app only and never falls back when its key is missing', async () => {
  const { db, west, scope, secrets } = fixture;
  const app = { id: scope, tenantId: west, vertical: 'todo', status: 'active', jurisdiction: 'global' } as Scope;
  const input = { tenantId: west, scopeId: scope, entries: [{ key: 'substrat:auth', value: crypto.randomUUID() }] };
  expect(await regionalConfig(db, { ...app, vertical: 'shop' }, secrets)).toBeUndefined();
  const unavailable = await regionalConfig(db, app, {});
  await expect(unavailable!.configureInstance(input)).rejects.toMatchObject({ status: 503 });
  const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 }));
  const placed = await regionalConfig(db, app, secrets, send);
  expect(await placed!.configureInstance(input)).toEqual({ enforces: [] });
  // A region cannot say what its issuer enforces (#4395): a question is answered as naming nothing, unsent.
  expect(await placed!.configureInstance({ ...input, entries: [] })).toEqual({ enforces: [] });
  expect(send).toHaveBeenCalledTimes(1);
  const [url, init] = send.mock.calls[0]!;
  expect(url).toBe('https://control.west.example.test/internal/configure');
  expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
  const key = await fleetConfigureKey('west', fixture.westKey);
  expect((await jwtDecrypt(String(init!.body), key, { audience: 'west' })).payload.config).toMatchObject({
    ...input, vertical: 'todo', deliveryId: expect.any(String),
  });
  for (const [status, message] of [[503, 'configuration unavailable'], [400, 'invalid configuration'], [501, 'does not support live configuration']] as const) {
    // The 503 row is a redirect's: any status a region has no business answering reads as unavailable.
    send.mockResolvedValueOnce(new Response(input.entries[0]!.value, { status: status === 503 ? 302 : status }));
    await expect(placed!.configureInstance(input)).rejects.toMatchObject({ status, message: expect.stringContaining(message) });
  }
  send.mockRejectedValueOnce(new Error('offline'));
  await expect(placed!.configureInstance(input)).rejects.toMatchObject({ status: 503, message: 'Regional configuration unavailable.' });
  // An address that makes no request: nothing is sent, and it is not told as a region that cannot be reached. The tenant
  // moves to east for it, whose credential (unlike west's) is not tied to its address.
  const moved = (region: string, domain: string) => db.batch([
    db.prepare('UPDATE fleet_tenant_regions SET region_id = ? WHERE tenant_id = ?').bind(region, west),
    db.prepare("UPDATE fleet_regions SET base_domain = ? WHERE id = 'east'").bind(domain),
  ]);
  await moved('east', 'not a host');
  send.mockClear();
  await expect((await regionalConfig(db, app, secrets, send))!.configureInstance(input))
    .rejects.toMatchObject({ status: 503, message: 'Regional configuration not sent.' });
  expect(send).not.toHaveBeenCalled();
  await moved('west', 'east.example.test');
});

it('reads a node that lacks the region\'s addresses as incomplete, and a state it does not know as unreachable (what a control plane built before reads of incomplete)', async () => {
  const region = { id: 'west', baseDomain: 'west.example.test', platformSecretRef: 'REGION_WEST_PLATFORM_SECRET' };
  const key = await fleetHealthKey('west', fixture.secrets[region.platformSecretRef]!);
  const poll = (state: string) => pollRegion(region, fixture.secrets, async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { payload } = await jwtDecrypt(String(init?.body), key, { subject: 'probe', audience: 'west' });
    return new Response(await new EncryptJWT({ state }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience('west').setSubject('health').setJti(payload.jti!).setIssuedAt().setExpirationTime('30s').encrypt(key));
  });
  expect(await poll('incomplete')).toBe('incomplete');
  // The enum an older control plane parses with has no such state: `parse` throws and the poll's catch answers unreachable.
  expect(await poll('a-state-no-control-plane-knows')).toBe('unreachable');
});

it('accepts only a verified health reply to this poll and isolates failures', async () => {
  const region = { id: 'west', baseDomain: 'west.example.test', platformSecretRef: 'REGION_WEST_PLATFORM_SECRET' };
  const key = await fleetHealthKey('west', fixture.secrets[region.platformSecretRef]!);
  let reply = '';
  const send = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { payload } = await jwtDecrypt(String(init?.body), key, { subject: 'probe', audience: 'west' });
    reply = await new EncryptJWT({ state: 'ready' }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .setAudience('west').setSubject('health').setJti(payload.jti!).setIssuedAt().setExpirationTime('30s').encrypt(key);
    return new Response(reply);
  });
  const poll = () => pollRegion(region, fixture.secrets, send);
  expect(await poll()).toBe('ready');
  expect(send).toHaveBeenCalledWith('https://control.west.example.test/internal/region-health',
    expect.objectContaining({ method: 'POST', redirect: 'manual' }));
  send.mockResolvedValueOnce(new Response(reply)).mockRejectedValueOnce(new Error('offline'));
  expect(await poll()).toBe('unreachable');
  expect(await poll()).toBe('unreachable');
  // A redirect is not an answer, whatever body it carries.
  send.mockImplementationOnce(async (url, init) => new Response((await send(url, init)).body, { status: 302 }));
  expect(await poll()).toBe('unreachable');
  send.mockClear();
  await expect(pollRegion({ ...region, baseDomain: 'not a host' }, fixture.secrets, send)).rejects.toThrow('not sent');
  expect(send).not.toHaveBeenCalled();
});

it('names why a publication failed as a class, and nothing the other side or the store said', async () => {
  const { db, secrets, actor } = fixture;
  // No placement is read, so each case fails at the step it names.
  await db.prepare('DELETE FROM fleet_region_releases').run();
  const admin = {
    manifestOf: async () => null, listHostnames: async () => [], listScopes: async () => [], readRegionRoute: async () => undefined,
  } as never;
  const said = 'connect to https://control.west.example.test failed: provider text';
  const causeOf = async (send: typeof fetch, bindings: object = secrets, directory = admin) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await publishRegionDirectories(db, directory, actor, bindings, send);
    const lines = log.mock.calls.filter(line => line[0] === 'Region directory publication failed');
    log.mockRestore();
    expect(JSON.stringify(lines)).not.toContain('example.test');
    return Object.fromEntries(lines.map(line => [line[1], line[2]]));
  };
  const answers = (put: () => Promise<Response>) => (async (url: string | URL | Request) =>
    String(url).includes('health') ? new Response(null, { status: 503 }) : put()) as typeof fetch;
  expect(await causeOf(answers(async () => { throw new TypeError(said); }))).toEqual({ west: 'unreachable', east: 'unreachable' });
  expect(await causeOf(answers(async () => { throw new DOMException(said, 'TimeoutError'); }))).toEqual({ west: 'timed out', east: 'timed out' });
  expect(await causeOf(answers(async () => new Response(said, { status: 403 })))).toEqual({
    west: 'refused with status 403', east: 'refused with status 403',
  });
  expect(await causeOf(answers(async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.test' } })))).toEqual({
    west: 'refused with status 302', east: 'refused with status 302',
  });
  // East's credential is not tied to its address, so the address alone can be made unusable.
  await db.prepare("UPDATE fleet_regions SET base_domain = 'not a host' WHERE id = 'east'").run();
  expect(await causeOf(answers(async () => new Response(null, { status: 204 })))).toEqual({ east: 'not sent' });
  await db.prepare("UPDATE fleet_regions SET base_domain = 'east.example.test' WHERE id = 'east'").run();
  const accepts = answers(async () => new Response(null, { status: 204 }));
  const unreadable = new Proxy(db, {
    get: (target, key) => key === 'prepare'
      ? (sql: string) => sql.includes('fleet_region_credentials') ? { bind: () => ({ first: async () => { throw new Error(said); } }) } : target.prepare(sql)
      : Reflect.get(target, key).bind(target),
  });
  const unstored = vi.spyOn(console, 'error').mockImplementation(() => {});
  await publishRegionDirectories(unreadable, admin, actor, secrets, accepts);
  expect(unstored.mock.calls.map(line => [line[1], line[2]])).toEqual([['east', 'credential store unavailable'], ['west', 'credential store unavailable']]);
  unstored.mockRestore();
  // West's sealed credential cannot be opened under another master; east keeps its own binding and is sent.
  const other = { ...secrets, [masterBinding]: JSON.stringify({ version: 1, key: base64url.encode(crypto.getRandomValues(new Uint8Array(32))) }) };
  expect(await causeOf(accepts, other)).toEqual({ west: 'no usable credential' });
  const unread = { ...(admin as object), listHostnames: () => { throw new Error(said); } } as never;
  expect(await causeOf(accepts, secrets, unread)).toEqual({ west: 'not built', east: 'not built' });
  // West's one placed app, under the names and releases a case gives it.
  const placed = (names: Record<string, string>) => ({
    ...(admin as object),
    manifestOf: async () => '{"declaredEvents":[]}',
    listHostnames: async (_a: string, filter: { tenantId: string }) =>
      filter.tenantId === fixture.west ? Object.keys(names).map(hostname => ({ hostname, scopeId: fixture.scope })) : [],
    readRegionRoute: async (hostname: string) => ({ release: names[hostname], target: {
      tenantId: fixture.west, scopeId: fixture.scope, verticalSlug: 'todo', region: null, deploymentRef: 'd', primary: true, hostnames: [],
    } }),
  }) as never;
  expect(await causeOf(accepts, secrets, placed({ one: 'r1', two: 'r2' }))).toEqual({ west: 'inconsistent' });
  expect(await causeOf(accepts, secrets, placed({ ['a'.repeat(600_000)]: 'r1', ['b'.repeat(600_000)]: 'r1' }))).toEqual({ west: 'too large' });
  const unwritable = new Proxy(db, {
    get: (target, key) => key === 'batch' ? async () => { throw new Error(said); } : Reflect.get(target, key).bind(target),
  });
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  await publishRegionDirectories(unwritable, placed({ one: 'r1' }), actor, secrets, accepts);
  expect(log.mock.calls).toContainEqual(['Region directory publication failed', 'west', 'not recorded']);
  log.mockRestore();
  await db.prepare('DELETE FROM fleet_region_releases').run();
});

it('asks a paused region nothing and sends it nothing, without an error, and sends again on the pass after it is resumed', async () => {
  const { db, secrets, actor } = fixture;
  const admin = {
    manifestOf: async () => null, listHostnames: async () => [], listScopes: async () => [], readRegionRoute: async () => undefined,
  } as never;
  const asked: string[] = [];
  const send = (async (url: string | URL | Request) => {
    asked.push(new URL(String(url)).hostname.split('.')[1]!);
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const sealed = () => db.prepare("SELECT key_version, wrapped_key, ciphertext FROM fleet_region_credentials WHERE region_id = 'west'")
    .first<{ key_version: number; wrapped_key: string; ciphertext: string }>();
  const before = (await sealed())!;
  const next = { version: 2, key: base64url.encode(crypto.getRandomValues(new Uint8Array(32))), previous: JSON.parse(secrets[masterBinding]!) };
  const rotated = { ...secrets, [masterBinding]: JSON.stringify(next) };
  const logs = (['error', 'warn'] as const).map(name => vi.spyOn(console, name).mockImplementation(() => {}));
  try {
    await db.prepare("UPDATE fleet_regions SET status = 'paused' WHERE id = 'west'").run();
    await publishRegionDirectories(db, admin, actor, rotated, send);
    expect(asked).toEqual(['east', 'east']); // its health poll and its directory; nothing for west
    expect(logs.flatMap(log => log.mock.calls)).toEqual([]);
    // A master key is still rotated past a paused region.
    expect((await sealed())!.key_version).toBe(2);
    await db.prepare("UPDATE fleet_regions SET status = 'registered' WHERE id = 'west'").run();
    asked.length = 0;
    await publishRegionDirectories(db, admin, actor, rotated, send);
    expect(asked.filter(region => region === 'west')).toEqual(['west', 'west']);
    // Both paused while the pass is building east's directory, after it asked east's health: east's is not sent, and
    // west, whose turn has not come, is asked nothing.
    const pausing = { ...(admin as object), listHostnames: async (_a: string, filter: { tenantId: string }) => {
      if (filter.tenantId === fixture.east) await db.prepare("UPDATE fleet_regions SET status = 'paused'").run();
      return [];
    } } as never;
    asked.length = 0;
    await publishRegionDirectories(db, pausing, actor, rotated, send);
    expect(asked).toEqual(['east']);
  } finally {
    logs.forEach(log => log.mockRestore());
    await db.batch([
      db.prepare("UPDATE fleet_regions SET status = 'registered'"),
      db.prepare("UPDATE fleet_region_credentials SET key_version = ?, wrapped_key = ?, ciphertext = ? WHERE region_id = 'west'")
        .bind(before.key_version, before.wrapped_key, before.ciphertext),
    ]);
  }
});
