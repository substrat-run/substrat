import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, type CloudflareUsageDay } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { foldCostAnomalies, type CostAnomalyDay } from '../src/cost-anomalies.js';

/**
 * The cost anomaly panel's fold and route (#3316): a Durable Object class's rows read and written per
 * day, against the day before and against a ceiling. The shape the 2026-12-19 incident had: one class
 * going from nothing to billions of rows read, with every other class steady.
 */

const day = (d: string, rows: [string | null, 'do_rows_read' | 'do_rows_written' | 'dispatch_scripts', number][], extra: Partial<CostAnomalyDay> = {}): CostAnomalyDay => ({
  day: d,
  read: true,
  truncated: false,
  error: null,
  rows: rows.map(([objectClass, dimension, q]) => ({ script: objectClass === null ? 'dispatch-namespace' : `script-${objectClass}`, objectClass, dimension, quantity: String(q) })),
  ...extra,
});
const fold = (days: CostAnomalyDay[]) => foldCostAnomalies({ since: days[0]!.day, until: days.at(-1)!.day, readAt: '2026-12-21T00:00:00.000Z', days });
const flagsOf = (r: ReturnType<typeof fold>) => r.rows.filter((x) => x.flags.length).map((x) => `${x.day} ${x.objectClass} ${x.dimension} ${x.flags.join('+')}`);

describe('foldCostAnomalies', () => {
  it('flags a class that goes from almost nothing to billions of rows read, and only that class', () => {
    const r = fold([
      day('2026-12-18', [['TenantDirectoryDO', 'do_rows_read', 40_000], ['ScopeDO', 'do_rows_read', 5_300_000_000 / 3], ['ScopeDO', 'do_rows_written', 9_000_000]]),
      day('2026-12-19', [['TenantDirectoryDO', 'do_rows_read', 14_000_000_000], ['ScopeDO', 'do_rows_read', 1_700_000_000], ['ScopeDO', 'do_rows_written', 9_500_000]]),
      day('2026-12-20', [['TenantDirectoryDO', 'do_rows_read', 58_800_000_000], ['ScopeDO', 'do_rows_read', 1_700_000_000], ['ScopeDO', 'do_rows_written', 9_500_000]]),
    ]);
    expect(flagsOf(r)).toEqual([
      '2026-12-19 TenantDirectoryDO do_rows_read ratio+absolute',
      '2026-12-20 TenantDirectoryDO do_rows_read ratio+absolute',
    ]);
    expect(r.rows.find((x) => x.day === '2026-12-19' && x.objectClass === 'TenantDirectoryDO')).toMatchObject({ previous: 40_000, ratio: 350_000 });
  });

  it('holds the ratio to a floor, flags a class new over the floor, and flags the ceiling whatever the day before did', () => {
    const r = fold([
      day('2026-12-01', [['A', 'do_rows_read', 10], ['B', 'do_rows_written', 100_000_000], ['D', 'do_rows_read', 3_000_000_000]]),
      // A: 10 -> 5000 is 500x, but 5000 rows is nothing. B: 100M -> 120M is steady. C: nothing before, 2M written. D: 3G -> 3G steady, over ceiling both days.
      day('2026-12-02', [['A', 'do_rows_read', 5_000], ['B', 'do_rows_written', 120_000_000], ['C', 'do_rows_written', 2_000_000], ['D', 'do_rows_read', 3_000_000_000]]),
    ]);
    expect(flagsOf(r)).toEqual([
      '2026-12-01 D do_rows_read absolute',
      '2026-12-01 B do_rows_written absolute',
      '2026-12-02 D do_rows_read absolute',
      '2026-12-02 B do_rows_written absolute',
      '2026-12-02 C do_rows_written new',
    ]);
  });

  it('prices a class, a script and the day, flags a jump in dollars, and counts the dispatch scripts into a fee', () => {
    // 20 G rows read is $20 at $0.001 a million: a class and a script over the $20 ceiling, and the day
    // at 3x its $4 before. A quiet class and its script stay out.
    const r = fold([
      day('2026-12-18', [['Quiet', 'do_rows_read', 1_000_000_000], ['Loud', 'do_rows_read', 3_000_000_000], [null, 'dispatch_scripts', 1_200]]),
      day('2026-12-19', [['Quiet', 'do_rows_read', 1_000_000_000], ['Loud', 'do_rows_read', 20_000_000_000], [null, 'dispatch_scripts', 1_500]]),
    ]);
    expect(r.totals).toEqual([{ day: '2026-12-18', costUsd: '4' }, { day: '2026-12-19', costUsd: '21' }]);
    expect(r.jumps.map((j) => `${j.day} ${j.subject} ${j.name ?? '-'} ${j.costUsd} ${j.flags.join('+')}`)).toEqual([
      // Dearest first. The day in total went from $4 to $21: over 3x, under its $60 ceiling.
      '2026-12-19 total - 21 ratio',
      '2026-12-19 script script-Loud 20 ratio+absolute',
      '2026-12-19 class Loud 20 ratio+absolute',
    ]);
    // 200 and 500 scripts over the 1 000 included, $0.02 each a month, over December's 31 days.
    expect(r.scripts.map((x) => `${x.day} ${x.count} ${Number(x.feeUsd).toFixed(4)}`)).toEqual(['2026-12-18 1200 0.1290', '2026-12-19 1500 0.3226']);
  });

  it('compares nothing with a day that hit the row cap, and still holds the ceiling', () => {
    const r = fold([
      day('2026-12-01', [['A', 'do_rows_read', 1_000_000]], { truncated: true }),
      day('2026-12-02', [['A', 'do_rows_read', 3_000_000_000]]),
    ]);
    expect(r.rows.find((x) => x.day === '2026-12-02')).toMatchObject({ previous: null, ratio: null, flags: ['absolute'] });
    expect(r.jumps.every((j) => j.previousUsd === null && j.ratio === null)).toBe(true);
  });

  it('has no ratio against an unread day, ignores an unread day\'s rows, and marks a truncated read', () => {
    const r = fold([
      day('2026-12-01', [['A', 'do_rows_read', 1_000]], { read: false, error: 'boom' }),
      day('2026-12-02', [['A', 'do_rows_read', 900_000_000]], { truncated: true }),
    ]);
    expect(r.rows).toEqual([{ day: '2026-12-02', objectClass: 'A', dimension: 'do_rows_read', quantity: 900_000_000, previous: null, ratio: null, flags: [] }]);
    expect(r.truncated).toBe(true);
    expect(r.days[0]).toMatchObject({ read: false, error: 'boom' });
  });
});

describe('/meters/cost-anomalies (#3316)', () => {
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const namespaces = [{ id: 'ns-dir', script: 'substrat-control-plane', class: 'TenantDirectoryDO' }];
  const usage = (d: string, rowsRead: number): CloudflareUsageDay => ({
    day: d,
    workers: [{ script: 'substrat-router', cpuTimeUs: 99 }],
    doInvocations: [],
    doObjects: [{ namespaceId: 'ns-dir', objectId: 'a'.repeat(64), rowsRead, rowsWritten: 7, storageWriteUnits: 0, duration: 0 }],
    namespaces,
  });
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-cost-anomalies-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves a class-day flagged against the day before, only rows read and written, staff only', async () => {
    const load = (u: CloudflareUsageDay) => app.request('/meters/cloudflare-costs/days', { method: 'POST', headers: asStaff, body: JSON.stringify(u) });
    expect((await load(usage('2026-08-24', 40_000))).status).toBe(201);
    expect((await load(usage('2026-08-25', 58_000_000_000))).status).toBe(201);

    const res = await app.request('/meters/cost-anomalies?days=3&until=2026-08-25', { headers: asStaff });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { since: string; days: { day: string; read: boolean }[]; rows: Record<string, unknown>[]; thresholds: { ratio: number } };
    expect(body.since).toBe('2026-08-23');
    expect(body.thresholds.ratio).toBe(3);
    expect(body.days.map((d) => `${d.day} ${d.read}`)).toEqual(['2026-08-23 false', '2026-08-24 true', '2026-08-25 true']);
    expect(body.rows.filter((r) => (r.flags as string[]).length)).toEqual([
      { day: '2026-08-25', objectClass: 'TenantDirectoryDO', dimension: 'do_rows_read', quantity: 58_000_000_000, previous: 40_000, ratio: 1_450_000, flags: ['ratio', 'absolute'] },
    ]);
    // The router's CPU row is another dimension: it is not read at all.
    expect(body.rows.every((r) => r.dimension === 'do_rows_read' || r.dimension === 'do_rows_written')).toBe(true);

    expect((await app.request('/meters/cost-anomalies?days=3&until=2026-08-25')).status).toBe(401);
    expect((await app.request('/meters/cost-anomalies?days=1', { headers: asStaff })).status).toBe(400);
    expect((await app.request('/meters/cost-anomalies?until=2099-01-01', { headers: asStaff })).status).toBe(400);
  });
});
