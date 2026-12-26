/**
 * Whose reads the control plane's access rows record (platform-access-pairs.ts), on the metered control
 * plane (`METERED_CP`, a recorder for its dataset and a 40 ms window): one point per (who, method) per
 * window, whose counts sum to the access rows the window wrote, and in which no id ever appears.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ACCESS_LOG_METHODS, platformActorId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { ACCESS_PAIRS_MAX, AccessPairs, accessActorCode } from '../src/platform-access-pairs.js';
import { CloudflareScopeHost } from './test-host.js';
import { PLATFORM_OBJECT_POINTS } from './worker.js';

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
const g = globalThis as unknown as Record<symbol, unknown>;
const points = () => (g[PLATFORM_OBJECT_POINTS] ?? []) as Point[];
const plane = () => env.METERED_CP.get(env.METERED_CP.idFromName('control-plane'));
const lastAccessId = () =>
  runInDurableObject(plane(), (_i, state) => (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
/** Rows per table in the metered directory, by counting them. */
const rowsPerTable = () =>
  runInDurableObject(plane(), (_i, state) =>
    Object.fromEntries(
      (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' ORDER BY name`).toArray() as { name: string }[]).map(({ name }) => [
        name,
        (state.storage.sql.exec(`SELECT count(*) AS n FROM "${name}"`).one() as { n: number }).n,
      ]),
    ) as Record<string, number>);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

it('names a platform actor by its code, any other platform actor `other`, and everyone else `person`', () => {
  expect(accessActorCode('01JZ00000000000000000000SW')).toBe('SW');
  expect(accessActorCode('01JZ000000000000000000BDR1')).toBe('BDR1');
  expect(accessActorCode('01JZ00000000000000000000RA')).toBe('reconcile');
  expect(accessActorCode('01JZ00000000000000000000RW')).toBe('reconcile');
  expect(accessActorCode('01JZ000000000000000000DASH')).toBe('other');
  expect(accessActorCode(ulid())).toBe('person');
  expect(accessActorCode('01JZ0000000000000000000__proto__'.slice(0, 26))).toBe('person');
  // Below Analytics Engine's 250 data points per invocation, with room for the method meter's point.
  expect(ACCESS_PAIRS_MAX).toBe(200);
});

it("writes points per (who, method) and window, summing to the window's access rows, with no id in any", async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.METERED_CP });
  const sweep = platformActorId.parse('01JZ00000000000000000000SW');
  const relay = platformActorId.parse('01JZ00000000000000000000CR');
  const unlisted = platformActorId.parse('01JZ00000000000000000000ZZ');
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const objectId = env.METERED_CP.idFromName('control-plane').toString();

  // Let any earlier window close; the first read below writes it, and starts the window this test counts.
  await sleep(60);
  const from = await lastAccessId();
  await host.admin.getTenant(sweep, t);
  const since = points().length;
  await host.admin.getTenant(sweep, t);
  await host.admin.getTenant(relay, t);
  await host.admin.getTenant(staff, t);
  await host.admin.getTenant(unlisted, t);
  // A summary's row is an access row too, under the actor it summarizes.
  await host.admin.summarizeAccess!(sweep);
  await host.admin.getTenant(sweep, t);
  await host.admin.flushAccessSummary!(sweep);
  await sleep(60);
  const to = await lastAccessId();
  // The first row of the next window writes this one, and adds no row of its own: per table, only its access row.
  const before = await rowsPerTable();
  await host.admin.getTenant(sweep, t);
  const after = await rowsPerTable();
  expect(Object.fromEntries(Object.keys(after).filter((k) => after[k] !== before[k]).map((k) => [k, after[k]! - (before[k] ?? 0)]))).toEqual({ _substrat_access_log: 1 });

  const written = await runInDurableObject(plane(), (_i, state) =>
    (state.storage.sql.exec('SELECT count(*) AS n FROM _substrat_access_log WHERE id > ? AND id <= ?', from, to).one() as { n: number }).n);
  const pairs = points().slice(since).filter((p) => p.blobs[2] === objectId && p.blobs[5] === 'access');
  // The reads can span more than one short window: a pair's count is the sum of its points.
  const counted: Record<string, number> = {};
  for (const p of pairs) counted[`${p.blobs[7]} ${p.blobs[6]}`] = (counted[`${p.blobs[7]} ${p.blobs[6]}`] ?? 0) + p.doubles[3]!;
  expect(counted).toEqual({ 'SW getTenant': 2, 'CR getTenant': 1, 'person getTenant': 1, 'other getTenant': 1, 'SW summarizedReads': 1 });
  // The sums equal the access rows the window wrote.
  expect(pairs.reduce((n, p) => n + p.doubles[3]!, 0)).toBe(written);
  // No id, tenant or person reaches a point: the blobs are the class, the object, the kind, the origin, the method and the code.
  const text = JSON.stringify(pairs);
  for (const id of [staff, t, sweep, relay, unlisted]) expect(text).not.toContain(id);
  expect(pairs.every((p) => p.indexes[0] === '' && p.blobs[1] === '' && p.blobs[3] === '' && p.doubles.slice(0, 3).every((d) => d === 0))).toBe(true);
});

it('writes nothing until a window ends, then one point per pair, and folds every pair past the cap into over', () => {
  const written: Point[] = [];
  let now = 0;
  const pairs = new AccessPairs({ writeDataPoint: (p) => void written.push(p as Point) }, { className: 'ControlPlaneDO', objectId: 'o' }, 1_000, () => now);
  const SW = '01JZ00000000000000000000SW';
  const CR = '01JZ00000000000000000000CR';
  for (let i = 0; i < 3; i++) pairs.note(SW, 'getScopeRecord');
  pairs.note(CR, 'listConnections');
  // A method outside the access log's list is `other`, never itself.
  pairs.note(ulid(), 'notAnAccessLogMethod');
  expect(written).toEqual([]);
  const flush = (at: number) => {
    written.length = 0;
    now = at;
    pairs.note(SW, 'getScopeRecord'); // the next window's first row, which writes this one
    return written.map((p) => [p.blobs[7], p.blobs[6], p.doubles[3]] as const);
  };
  expect(flush(1_000)).toEqual([['SW', 'getScopeRecord', 3], ['CR', 'listConnections', 1], ['person', 'other', 1]]);

  // Real pairs, more of them than the cap: two whos times every method.
  const distinct = [SW, CR].flatMap((a) => ACCESS_LOG_METHODS.map((m) => [a, m] as const)).filter(([a, m]) => !(a === SW && m === 'getScopeRecord'));
  expect(distinct.length).toBeGreaterThan(ACCESS_PAIRS_MAX);
  const sum = (ps: readonly (readonly [string | undefined, string | undefined, number | undefined])[]) => ps.reduce((n, p) => n + p[2]!, 0);

  // At the cap: the window holds SW getScopeRecord and 198 more, 199 pairs, each its own point, no over.
  for (const [a, m] of distinct.slice(0, ACCESS_PAIRS_MAX - 2)) pairs.note(a, m);
  let out = flush(2_000);
  expect(out).toHaveLength(ACCESS_PAIRS_MAX - 1);
  expect(out.some(([who]) => who === 'over')).toBe(false);
  expect(sum(out)).toBe(ACCESS_PAIRS_MAX - 1);

  // Past it: the same 199, then ten more pairs twice each and one kept pair again. The ten fold into one
  // over/over point, so the window writes ACCESS_PAIRS_MAX points and its counts still sum to its rows.
  for (const [a, m] of distinct.slice(0, ACCESS_PAIRS_MAX - 2)) pairs.note(a, m);
  for (const [a, m] of distinct.slice(ACCESS_PAIRS_MAX - 2, ACCESS_PAIRS_MAX + 8)) for (let i = 0; i < 2; i++) pairs.note(a, m);
  pairs.note(CR, ACCESS_LOG_METHODS[0]!);
  out = flush(3_000);
  expect(out).toHaveLength(ACCESS_PAIRS_MAX);
  expect(out.filter(([who]) => who === 'over')).toEqual([['over', 'over', 20]]);
  expect(sum(out)).toBe(1 + (ACCESS_PAIRS_MAX - 2) + 20 + 1);
});
