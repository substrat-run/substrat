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
    expect(send).toHaveBeenCalledTimes(2);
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
    manifestOf: async () => '{}',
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
  const publish = () => publishRegionDirectories(db, admin, actor, secrets, async (url, init) => {
    sent.set(String(url), String(init?.body));
    return new Response(null, { status: 204 });
  });
  const read = async (id: string) => {
    const token = sent.get('https://control.' + id + '.example.test/internal/region-directory')!;
    const key = await fleetDirectoryKey(id, id === 'west' ? fixture.westKey : secrets['REGION_' + id.toUpperCase() + '_PLATFORM_SECRET']!);
    return fleetDirectory.parse((await jwtDecrypt(token, key, { audience: id })).payload.directory).entries;
  };
  await publish();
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

it('holds back a release that uses what regions do not support yet: the one serving stays, staff are told why, and a read that fails sends nothing', async () => {
  const { db, actor, west, scope, secrets } = fixture;
  const manifests: Record<string, string | null> = { r1: '{}', r2: JSON.stringify({ schedules: [{ id: 'nightly' }] }), r3: null, r4: '{ "schedules": [] }' };
  let release = 'r1';
  let failing = false;
  const admin = {
    manifestOf: async (_vertical: string, id: string) => { if (failing) throw new Error('registry unavailable'); return manifests[id] ?? null; },
    listHostnames: async (_actor: string, filter: { tenantId: string }) => filter.tenantId === west ? [{ hostname: 'west', scopeId: scope }] : [],
    readRegionRoute: async () => ({ release, target: {
      tenantId: west, scopeId: scope, verticalSlug: 'todo', surface: 'app', region: null, primary: true, hostnames: ['west'], deploymentRef: 'serving',
    } }),
  } as unknown as Parameters<typeof publishRegionDirectories>[1];
  const sent: string[] = [];
  const publish = () => publishRegionDirectories(db, admin, actor, secrets, async (url, init) => { if (String(url).includes('west')) sent.push(String(init?.body)); return new Response(null, { status: 204 }); });
  const served = async () => {
    const key = await fleetDirectoryKey('west', fixture.westKey);
    return fleetDirectory.parse((await jwtDecrypt(sent.at(-1)!, key, { audience: 'west' })).payload.directory).entries.map(e => e.release);
  };
  const row = () => db.prepare("SELECT serving_release s, held_release h, held_reasons r, held_at t FROM fleet_app_placements WHERE tenant_id = ?").bind(west)
    .first<{ s: string | null; h: string | null; r: string | null; t: string | null }>();
  await db.prepare('UPDATE fleet_app_placements SET serving_release = NULL, held_release = NULL, held_reasons = NULL, held_at = NULL').run();

  await publish();
  expect(await served()).toEqual(['r1']);
  expect(await row()).toMatchObject({ s: 'r1', h: null });
  // A promote to a release declaring schedules: the region keeps r1, and the placement says what is held and why.
  release = 'r2';
  await publish();
  expect(await served()).toEqual(['r1']);
  const held = await row();
  expect(held).toMatchObject({ s: 'r1', h: 'r2' });
  expect(JSON.parse(held!.r!)).toEqual([expect.stringContaining('schedules')]);
  // Held again by the next pass: the same release keeps its first time.
  await publish();
  expect((await row())!.t).toBe(held!.t);
  // No manifest at all is a refusal too, never a pass.
  release = 'r3';
  await publish();
  expect(await served()).toEqual(['r1']);
  expect(JSON.parse((await row())!.r!)).toEqual(['the release’s manifest cannot be read']);
  // A read that fails is not a verdict: the pass sends nothing and records nothing.
  failing = true;
  const before = sent.length;
  await publish();
  expect(sent.length).toBe(before);
  expect(await row()).toMatchObject({ s: 'r1', h: 'r3' });
  failing = false;
  // A supported release goes out and clears the hold.
  release = 'r4';
  await publish();
  expect(await served()).toEqual(['r4']);
  expect(await row()).toMatchObject({ s: 'r4', h: null, r: null, t: null });
  // With nothing serving yet there is nothing to keep: the name is left out.
  await db.prepare('UPDATE fleet_app_placements SET serving_release = NULL WHERE tenant_id = ?').bind(west).run();
  release = 'r2';
  await publish();
  expect(await served()).toEqual([]);
  expect(await row()).toMatchObject({ s: null, h: 'r2' });
  await db.prepare('UPDATE fleet_app_placements SET serving_release = NULL, held_release = NULL, held_reasons = NULL, held_at = NULL').run();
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
  expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
  const key = await fleetConfigureKey('west', fixture.westKey);
  expect((await jwtDecrypt(String(init!.body), key, { audience: 'west' })).payload.config).toMatchObject({
    ...input, vertical: 'todo', deliveryId: expect.any(String),
  });
  for (const [status, message] of [[400, 'invalid configuration'], [501, 'does not support live configuration']] as const) {
    send.mockResolvedValueOnce(new Response(input.entries[0]!.value, { status }));
    await expect(placed!.configureInstance(input)).rejects.toMatchObject({ status, message: expect.stringContaining(message) });
  }
  send.mockRejectedValueOnce(new Error('offline'));
  await expect(placed!.configureInstance(input)).rejects.toMatchObject({ status: 503 });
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
    expect.objectContaining({ method: 'POST', redirect: 'error' }));
  send.mockResolvedValueOnce(new Response(reply)).mockRejectedValueOnce(new Error('offline'));
  expect(await poll()).toBe('unreachable');
  expect(await poll()).toBe('unreachable');
});
