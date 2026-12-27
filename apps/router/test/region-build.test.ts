import { DatabaseSync } from 'node:sqlite';
import { beforeEach, expect, it, vi } from 'vitest';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { fleetHealthKey, fleetRegionBuild } from '@substrat-run/contracts';
import region from '../src/region.js';
import { REGION_BUILD_KEEP_MS, RegionBuilds, clipped, regionBuild, resetRegionBuild } from '../src/region-build.js';

vi.mock('cloudflare:workers', () => ({
  WorkerEntrypoint: class { constructor(readonly ctx: ExecutionContext, readonly env: unknown) {} },
  DurableObject: class { constructor(readonly ctx: DurableObjectState, readonly env: unknown) {} },
}));

/** The cluster-wide record, over a real SQLite database as a Durable Object's `ctx.storage.sql` is. */
const records = () => {
  const db = new DatabaseSync(':memory:');
  const storage = { sql: { exec: (sql: string, ...args: unknown[]) => ({ toArray: () => db.prepare(sql).all(...(args as never[])) as Record<string, unknown>[], run: db.prepare(sql).run(...(args as never[])) }) } };
  return new RegionBuilds({ storage } as unknown as DurableObjectState, {});
};

beforeEach(() => resetRegionBuild());

it('the region runs what every node runs: a node that runs less holds it back, and is named', () => {
  const builds = records();
  builds.register('a', '2.0', ['schedules']);
  expect(builds.summary()).toEqual({ nodes: 1, runs: ['schedules'], runsBy: { schedules: ['a'] }, registered: ['a'], held: [] });
  builds.register('b', '1.0', []);
  expect(builds.summary()).toEqual({ nodes: 2, runs: [], runsBy: { schedules: ['a'] }, registered: ['a', 'b'], held: [{ node: 'b', version: '1.0', runs: [] }] });
  // The old node comes back on the new build: its record is overwritten, not added, and nothing holds the region back.
  builds.register('b', '2.0', ['schedules']);
  expect(builds.summary()).toEqual({ nodes: 2, runs: ['schedules'], runsBy: { schedules: ['a', 'b'] }, registered: ['a', 'b'], held: [] });
  // A node removed from the region no longer counts.
  builds.register('c', '1.0', []);
  builds.forget('c');
  expect(builds.summary().runs).toEqual(['schedules']);
});

it('a node that cannot say who it is, or reach the record, says it runs nothing; an answer is kept for a minute', async () => {
  expect(await regionBuild({})).toMatchObject({ runs: [], nodes: 0 });
  expect(await regionBuild({ REGION_NODE_ID: 'a' })).toMatchObject({ runs: [], nodes: 0 });
  const register = vi.fn();
  const summary = vi.fn().mockResolvedValue({ nodes: 2, runs: ['schedules'], runsBy: { schedules: ['a', 'b'] }, registered: ['a', 'b'], held: [] });
  const env = { REGION_NODE_ID: 'a', BUILDS: { getByName: () => ({ register, summary }) } } as never;
  expect(await regionBuild(env)).toMatchObject({ nodes: 2 });
  expect(await regionBuild(env)).toMatchObject({ nodes: 2 });
  expect(register).toHaveBeenCalledTimes(1);
  expect(summary).toHaveBeenCalledTimes(1);
  const now = Date.now();
  const later = vi.spyOn(Date, 'now').mockReturnValue(now + REGION_BUILD_KEEP_MS + 1);
  await regionBuild(env);
  later.mockRestore();
  expect(summary).toHaveBeenCalledTimes(2);
  resetRegionBuild();
  // A node that needs the region's addresses and lacks them registers nothing, so the region is credited with nothing from it.
  const lacking = vi.fn();
  const incomplete = { REGION_NODE_ID: 'a', REGION_CLUSTER_ADDRESSES: null, REGION_NODE_COUNT: '2', BUILDS: { getByName: () => ({ register: lacking, summary }) } } as never;
  await regionBuild(incomplete);
  expect(lacking).not.toHaveBeenCalled();
  resetRegionBuild();
  const complete = { REGION_NODE_ID: 'a', REGION_CLUSTER_ADDRESSES: '10.0.0.1,203.0.113.5,203.0.113.6', REGION_NODE_COUNT: '2', BUILDS: { getByName: () => ({ register: lacking, summary }) } } as never;
  await regionBuild(complete);
  expect(lacking).toHaveBeenCalledTimes(1);
  resetRegionBuild();
  const broken = { REGION_NODE_ID: 'a', BUILDS: { getByName: () => ({ register, summary: async () => { throw new Error('unreachable'); } }) } } as never;
  expect(await regionBuild(broken)).toMatchObject({ runs: [], nodes: 0 });
});

it('the health answer carries the build claim, which the control plane parses', async () => {
  const secret = crypto.randomUUID();
  const key = await fleetHealthKey('west', secret);
  const summary = vi.fn().mockResolvedValue({ nodes: 2, runs: [], runsBy: {}, registered: ['a', 'b'], held: [{ node: 'b', version: '1.0', runs: [] }] });
  const env = {
    REGION_ID: 'west', REGION_PLATFORM_SECRET: secret, REGION_NODE_ID: 'a',
    ROUTES: { get: async () => ({ regionId: 'west', startedAt: Date.now(), entries: [] }) },
    BUILDS: { getByName: () => ({ register: vi.fn(), summary }) },
  } as unknown as Parameters<typeof region.fetch>[1];
  const body = await new EncryptJWT().setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience('west').setSubject('probe').setJti('c').setIssuedAt().setExpirationTime('30s').encrypt(key);
  const response = await region.fetch(new Request('https://control.example.test/internal/region-health', { method: 'POST', body, headers: { 'content-length': String(body.length) } }), env, { waitUntil: () => {} } as unknown as ExecutionContext);
  const { payload } = await jwtDecrypt(await response.text(), key, { subject: 'health', audience: 'west' });
  expect(fleetRegionBuild.parse(payload.build)).toMatchObject({ nodes: 2, held: [{ node: 'b' }] });
  expect(payload.state).toBe('ready');
});

it('a node that lacks one name but has another of equal count still holds the region back, and a claim too big for the control plane is clipped, never sent whole', () => {
  const builds = records();
  builds.register('a', '2.0', ['schedules']);
  builds.register('b', '2.0', ['events']);
  expect(builds.summary()).toMatchObject({ runs: [], runsBy: { events: ['b'], schedules: ['a'] }, held: [{ node: 'a' }, { node: 'b' }] });
  const claim = { version: 'v'.repeat(64), runs: [], runsBy: {}, nodes: 64, registered: Array.from({ length: 64 }, (_, i) => `node-${'x'.repeat(50)}${i}`), held: [] };
  const out = clipped(claim);
  expect(JSON.stringify(out).length).toBeLessThanOrEqual(2500);
  expect(out.runsBy).toEqual({});
  // Registered is never dropped while runsBy is kept.
  const wide = { ...claim, runsBy: { schedules: claim.registered.slice(0, 20) }, registered: claim.registered.slice(0, 20), held: [] };
  const cut = clipped({ ...wide, held: Array.from({ length: 3 }, () => ({ node: 'n'.repeat(64), version: 'v'.repeat(64), runs: Array.from({ length: 16 }, (_, i) => `name-${i}`.padEnd(60, 'x')) })) });
  expect(cut.registered.length > 0 || Object.keys(cut.runsBy).length === 0).toBe(true);
  // A claim that fits is passed on as it is.
  const small = { version: '1', runs: ['schedules'], runsBy: { schedules: ['a'] }, nodes: 1, registered: ['a'], held: [] };
  expect(clipped(small)).toEqual(small);
  // A version over the schema's length is reported as unknown, never cut: a cut label could name another build.
  expect(clipped({ ...small, version: 'v'.repeat(65), registered: Array.from({ length: 64 }, (_, i) => `node-${'x'.repeat(50)}${i}`), nodes: 64 }).version).toBe('unknown');
});
