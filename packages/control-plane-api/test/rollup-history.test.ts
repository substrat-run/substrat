// K-70: the day-keyed rollups read across the directory's window, held to the directory's own answer.
// The days are written through the SQLite adapter with capture on, its outbox is shipped into a lake
// that `node:sqlite` serves (so the compiled SQL runs as SQL), and the host's answers are kept as the
// oracle. Then the days are really pruned, and the same questions must get the same answers.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId, type CloudflareUsageDay, type TenantId } from '@substrat-run/contracts';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { UNSAFE_allowAllChecker, directoryLakeWindowStart, ulid, type DirectoryLakeDataset, type HostAdmin } from '@substrat-run/kernel';
import type { DirectoryHistoryDeps, DirectoryLakeReadsSetting } from '../src/directory-lake-reads.js';
import { DirectoryLakeShortDayError, rollupReads } from '../src/rollup-history.js';

const staff = platformActorId.parse(ulid());
const T1 = tenantId.parse(ulid());
const T2 = tenantId.parse(ulid());
const S1 = scopeId.parse(ulid());
const S2 = scopeId.parse(ulid());
const DAY = 86_400_000;
const DATASETS = ['request_days', 'cost_days', 'meter_days'] as const satisfies readonly DirectoryLakeDataset[];

/** Today at noon, so no day moves under the test. The window starts 35 days back; the days sit around it. */
const NOW = Date.parse(`${new Date().toISOString().slice(0, 10)}T12:00:00.000Z`);
const dayAt = (ago: number): string => new Date(NOW - ago * DAY).toISOString().slice(0, 10);
const OLD = dayAt(90);
const OLD2 = dayAt(89);
/** A day with two objects whose scopes are recorded only after it was read. */
const LATE = dayAt(80);
const RECENT = dayAt(2);

let host: SqliteScopeHost;
let dir: string;
let db: DatabaseSync;
let lake: { query(sql: string): Promise<readonly Record<string, unknown>[]> };
let queries: string[];
let before: Record<string, unknown>;

const served = (requests: number) => ({ requests, class2xx: requests, class3xx: 0, class4xx: 0, class5xx: 0, rateLimited: 0, sampled: false });
const usage = (day: string, scripts: Record<string, number>): CloudflareUsageDay => ({
  day, doInvocations: [], doObjects: [], namespaces: [],
  workers: Object.entries(scripts).map(([script, cpuTimeUs]) => ({ script, cpuTimeUs })),
});

/** Ship what the directory queued, as captured `agoMs` ago, and acknowledge it as the pass does. */
async function ship(agoMs = 0): Promise<void> {
  const insert = db.prepare(`INSERT INTO kernel.directory VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const rows = await host.admin.directoryOutbox!(staff, 10_000);
  for (const r of rows) {
    insert.run(r.seq, r.dataset, r.rowKey, r.tenantId, r.scopeId, r.at, r.kind, r.actor, new Date(Date.parse(r.capturedAt) - agoMs).toISOString(), r.row);
  }
  if (rows.length > 0) await host.admin.ackDirectoryOutbox!(staff, rows[rows.length - 1]!.seq!, 'test');
}

/** `LATE` read while nobody knows whose its two objects are, then both recorded: one row was `unmapped`, one a `copy` that already named its tenant. */
async function lateScopes(): Promise<void> {
  const [unmapped, copy] = ['a'.repeat(64), 'b'.repeat(64)] as [string, string];
  await host.admin.recordCostDay!(staff, {
    day: LATE, attemptedAt: new Date().toISOString(),
    usage: {
      ...usage(LATE, { 'crm@acme': 6 }),
      namespaces: [{ id: 'n1', script: 'crm@acme', class: 'ScopeDO' }],
      doObjects: [unmapped, copy].map((objectId, i) => ({ namespaceId: 'n1', objectId, rowsRead: 100 + i, rowsWritten: 10 + i, storageWriteUnits: 3 + i, duration: 1 + i })),
    },
  });
  const directory = new DatabaseSync(join(dir, '_directory.sqlite'));
  directory.prepare(`UPDATE _substrat_cost_days SET attribution = 'copy', tenant_id = ? WHERE object_id = ?`).run(T1, copy);
  directory.prepare(`UPDATE _substrat_cost_days SET attribution = 'unmapped' WHERE object_id = ?`).run(unmapped);
  directory.close();
  await ship();
  for (const [objectId, scope] of [[unmapped, S1], [copy, S2]] as const) {
    await host.admin.recordScopeObject!(staff, {
      scopeId: scope, tenantId: T1, script: 'crm@acme', vertical: 'acme/crm', kind: 'live', versionId: null, previewTag: null, objectId,
      attemptedAt: new Date().toISOString(),
    });
  }
}

const deps = (mode: DirectoryLakeReadsSetting, extra: Partial<DirectoryHistoryDeps> = {}): DirectoryHistoryDeps =>
  ({ admin: host.admin, actor: staff, lake, mode, nowMs: NOW, ...extra });

/** Every question the routes ask, across the window, of `reads`. */
const answers = async (reads: Pick<HostAdmin, 'listRequestDays' | 'listCostDays' | 'sumCostDays' | 'listMeterDays'>): Promise<Record<string, unknown>> => {
  const since = OLD;
  const until = dayAt(0);
  return {
    requests: await reads.listRequestDays!(staff, { since, until }),
    requestsOfOneVertical: await reads.listRequestDays!(staff, { since, until, tenantId: T1, vertical: 'acme/crm' }),
    requestPage: await reads.listRequestDays!(staff, { since, until, limit: 4 }),
    closedWindow: await reads.listRequestDays!(staff, { since, until: OLD }),
    costs: await reads.listCostDays!(staff, { since, until }),
    costsByAttribution: await reads.listCostDays!(staff, { since, until, attribution: 'unmapped' }),
    sum: await reads.sumCostDays!(staff, { since, until }),
    lateCosts: await reads.listCostDays!(staff, { since: LATE, until: LATE }),
    lateSum: await reads.sumCostDays!(staff, { since: LATE, until: LATE }),
    lateSumOfOneTenant: await reads.sumCostDays!(staff, { since: LATE, until: LATE, tenantId: T1 }),
    sumOfOldDays: await reads.sumCostDays!(staff, { since, until: OLD2 }),
    meters: await reads.listMeterDays!(staff, { since, until }),
    metersOfOneTenant: await reads.listMeterDays!(staff, { since, until, tenantId: T2 }),
  };
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'substrat-rollup-history-'));
  host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  for (const [id, slug] of [[T1, 'acme'], [T2, 'tenant-a']] as [TenantId, string][]) {
    await host.admin.createTenant(staff, { id, slug, name: slug });
  }
  await host.admin.setDirectoryLakeCapture!(staff, [...DATASETS]);
  db = new DatabaseSync(':memory:');
  db.exec(`ATTACH ':memory:' AS kernel;
    CREATE TABLE kernel.directory (seq INTEGER, dataset TEXT, row_key TEXT, tenant_id TEXT, scope_id TEXT, at TEXT,
      kind TEXT, actor TEXT, captured_at TEXT, row TEXT)`);
  queries = [];
  lake = { query: async (sql) => (queries.push(sql), db.prepare(sql).all() as Record<string, unknown>[]) };

  const counts = (n: number) => [
    { tenantId: T1, vertical: 'acme/crm', scopeId: S1, ...served(n) },
    { tenantId: T1, vertical: null, scopeId: S1, ...served(2) },
    { tenantId: T2, vertical: 'acme/shop', scopeId: S2, ...served(5) },
  ];
  // The old day is read twice, two hours apart: the first read held a tenant and a script the second does not.
  const first = new Date(Date.now() - 2 * 3_600_000).toISOString();
  await host.admin.recordRequestDay!(staff, { day: OLD, attemptedAt: first, counts: [...counts(40), { tenantId: T2, vertical: 'gone', scopeId: S1, ...served(9) }] });
  await host.admin.recordCostDay!(staff, { day: OLD, attemptedAt: first, usage: usage(OLD, { 'crm@acme': 3, gone: 7 }) });
  await ship(2 * 3_600_000);
  for (const day of [OLD, OLD2, RECENT]) {
    const attemptedAt = new Date().toISOString();
    await host.admin.recordRequestDay!(staff, { day, attemptedAt, counts: counts(41) });
    await host.admin.recordCostDay!(staff, { day, attemptedAt, usage: usage(day, { 'crm@acme': 4, 'shop@acme': 11 }) });
    await host.admin.recordMeterDay!(staff, { at: `${day}T00:10:00.000Z` });
  }
  await lateScopes();
  await ship();
  before = await answers(host.admin);
  for (const dataset of DATASETS) {
    await host.admin.advanceDirectoryLakeBackfill!(staff, dataset, { after: 0, next: null, done: true });
    const pruned = await host.admin.pruneDirectoryLakeWindow!(staff, dataset, directoryLakeWindowStart(dataset, NOW), 100);
    expect(pruned).toMatchObject({ refused: null });
    expect(pruned.pruned).toBeGreaterThan(0);
  }
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the rollups across the window (K-70)', () => {
  it('answers every question after the prune as the directory did before it, a day read twice included', async () => {
    expect((before['requests'] as unknown[]).length).toBe(9);
    expect((before['costs'] as unknown[]).length).toBe(15);
    expect((before['lateCosts'] as { attribution: string }[]).filter((c) => c.attribution === 'scope')).toHaveLength(8);
    expect(await answers(rollupReads(deps('on'), 2))).toEqual(before);
    // Without the lake the same questions lose the old days, so the answers above are the lake's.
    expect(await answers(rollupReads(deps('off')))).not.toEqual(before);
  });

  it('asks the lake nothing for a window the directory holds', async () => {
    queries.length = 0;
    await rollupReads(deps('on')).sumCostDays!(staff, { since: RECENT, until: RECENT });
    await rollupReads(deps('on')).listRequestDays!(staff, { since: RECENT });
    expect(queries).toEqual([]);
  });

  it('refuses a platform-wide sum when the lake is short a row of a day', async () => {
    const short = { query: async (sql: string) => (await lake.query(sql)).filter((r) => !String(r['row_key']).includes('shop@acme')) };
    await expect(rollupReads(deps('on', { lake: short })).sumCostDays!(staff, { since: OLD, until: OLD2 })).rejects.toThrow(DirectoryLakeShortDayError);
  });

  it('judges no scope idle over days whose request rows have left', async () => {
    // Three days back from here are exactly the two old days, both read and both pruned: not a window without traffic.
    const taken = await host.admin.recordStaleScopes!(staff, { at: `${dayAt(87)}T00:10:00.000Z`, idleAfterDays: 3 });
    expect(taken).toMatchObject({ taken: true, idleJudged: false });
  });

  it('compare answers from the directory and reports a day the lake reads differently', async () => {
    // The directory still holding the old days is what compare runs against, so the cut is moved past them.
    const reported: Record<string, unknown>[] = [];
    const later = deps({ request_days: 'compare', cost_days: 'compare' }, { nowMs: NOW + 40 * DAY, report: (l) => reported.push(l) });
    const window = { since: RECENT, until: RECENT };
    await rollupReads(later).sumCostDays!(staff, window);
    await rollupReads(later).listRequestDays!(staff, window);
    expect(reported).toEqual([]);
    const changed = { query: async (sql: string) => (await lake.query(sql)).map((r) => ({ ...r, row: String(r['row']).replace('"requests":41', '"requests":42').replace('"quantity":"4"', '"quantity":"5"') })) };
    const reads = rollupReads({ ...later, lake: changed });
    expect(await reads.listRequestDays!(staff, window)).toEqual(await host.admin.listRequestDays!(staff, window));
    expect(await reads.sumCostDays!(staff, window)).toEqual(await host.admin.sumCostDays!(staff, window));
    expect(reported).toEqual([expect.objectContaining({ compare: 'request_days', directory: 3, lake: 3 }), expect.objectContaining({ compare: 'cost_days', sum: true })]);
  });
});

describe('a day counted from the catalog before its analytics were read (#4948)', () => {
  it('keeps the count in the lake as part of the read that completes the day', async () => {
    const day = dayAt(70);
    const counted = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await host.admin.recordCostDay!(staff, { day, attemptedAt: counted, catalogOnly: true, usage: { ...usage(day, {}), catalogScripts: [{ script: 'crm@acme' }] } });
    await ship(2 * 3_600_000);
    await host.admin.recordCostDay!(staff, { day, attemptedAt: new Date().toISOString(), usage: usage(day, { 'crm@acme': 4 }) });
    await ship();
    const window = { since: day, until: day };
    const held = await host.admin.sumCostDays!(staff, window);
    expect(held.totals.map((r) => r.dimension).sort()).toEqual(['wfp_catalog_script_days', 'worker_cpu_us']);
    await host.admin.pruneDirectoryLakeWindow!(staff, 'cost_days', directoryLakeWindowStart('cost_days', NOW), 100);
    expect(await rollupReads(deps('on')).sumCostDays!(staff, window)).toEqual(held);
  });
});

describe('meter days keep their billing periods', () => {
  it.each([
    ['2026-03-01T00:30:00.000Z', '2026-02-01T00:00:00.000Z'],
    ['2026-01-31T12:00:00.000Z', '2025-12-01T00:00:00.000Z'],
  ])('at %s the window starts %s', (now, start) => {
    expect(directoryLakeWindowStart('meter_days', Date.parse(now))).toBe(start);
    expect(directoryLakeWindowStart('request_days', Date.parse(now))).toBe(new Date(Date.parse(now) - 35 * DAY).toISOString());
  });
});
