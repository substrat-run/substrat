import { DatabaseSync } from 'node:sqlite';
import { beforeEach, expect, it, vi } from 'vitest';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { fleetHealthKey, fleetRegionBuild } from '@substrat-run/contracts';
import region from '../src/region.js';
import { REGION_BUILD_KEEP_MS, RegionBuilds, regionBuild, resetRegionBuild } from '../src/region-build.js';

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
  expect(builds.summary()).toEqual({ nodes: 1, runs: ['schedules'], registered: ['a'], held: [] });
  builds.register('b', '1.0', []);
  expect(builds.summary()).toEqual({ nodes: 2, runs: [], registered: ['a', 'b'], held: [{ node: 'b', version: '1.0', runs: [] }] });
  // The old node comes back on the new build: its record is overwritten, not added, and nothing holds the region back.
  builds.register('b', '2.0', ['schedules']);
  expect(builds.summary()).toEqual({ nodes: 2, runs: ['schedules'], registered: ['a', 'b'], held: [] });
  // A node removed from the region no longer counts.
  builds.register('c', '1.0', []);
  builds.forget('c');
  expect(builds.summary().runs).toEqual(['schedules']);
});

it('a node that cannot say who it is, or reach the record, says it runs nothing; an answer is kept for a minute', async () => {
  expect(await regionBuild({})).toMatchObject({ runs: [], nodes: 0 });
  expect(await regionBuild({ REGION_NODE_ID: 'a' })).toMatchObject({ runs: [], nodes: 0 });
  const register = vi.fn();
  const summary = vi.fn().mockResolvedValue({ nodes: 2, runs: ['schedules'], registered: ['a', 'b'], held: [] });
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
  const broken = { REGION_NODE_ID: 'a', BUILDS: { getByName: () => ({ register, summary: async () => { throw new Error('unreachable'); } }) } } as never;
  expect(await regionBuild(broken)).toMatchObject({ runs: [], nodes: 0 });
});

it('the health answer carries the build claim, which the control plane parses', async () => {
  const secret = crypto.randomUUID();
  const key = await fleetHealthKey('west', secret);
  const summary = vi.fn().mockResolvedValue({ nodes: 2, runs: [], registered: ['a', 'b'], held: [{ node: 'b', version: '1.0', runs: [] }] });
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
