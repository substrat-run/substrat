import {
  meterDay,
  meterDayTake,
  type Instant,
  type MeterDay,
  type MeterDayGrant,
  type MeterDayTake,
  type MeterScopeCounts,
  type ScopeStatus,
  type TenantId,
  type TenantStatus,
} from '@substrat-run/contracts';
import type { RedactionSql } from './subject-redaction.js';
import { assertRowLimit, boundedRetentionDelete } from './retention.js';
import { billingRollupHorizon, pruneBillingDays, pushDayWindow } from './billing-retention.js';
import {
  countScope,
  emptyScopeCounts,
  foldMeterReading,
  isLive,
  skuOrder,
  type MeterEntitlementInput,
  type MeterScopeInput,
  type MeterTenantInput,
} from './meters.js';

/**
 * The daily meter snapshot (#2501), as statements both adapters run against their directory: the
 * SQLite host over better-sqlite3, the hosted one inside ControlPlaneDO. Written once so the two
 * cannot keep different histories of the same fleet.
 *
 * Meters 1 and 2 (`readMeters`) are recomputed on every read and store nothing, so a past day's
 * reading is gone once the directory moves on. This keeps one row per (UTC day, tenant): the
 * tenant's reading as the first scheduled pass of the day found it, folded by `foldMeterReading`
 * so the billable rule is the one `/meters` applies. Beside the tenant's scope counts it holds the
 * same counts split by vertical, and every grant the tenant held with whether it was live at the
 * snapshot's instant: an expiry is decided lazily from `expires_at` and leaves no trace of its
 * own, so the day it lapsed is only known if someone looked that day.
 *
 * `_substrat_meter_day_takes` keeps one row per day a pass tried: when, whether the snapshot was
 * taken, and why the last attempt failed. A day with no rows and a record was taken over no
 * tenant; a day with no record had no pass. A failed attempt carries the run of identical failures
 * it belongs to (`failing_since`, `failing_count`), handed on from the attempt before it.
 *
 * The nested lists are JSON, parsed by `meterDay` on the way in and on the way out.
 *
 * `_substrat_meter_days_woken` is the same reading taken the K-69 way (owner decision 2026-12-21): by
 * the tenant's own due-work object on its first wake of a UTC day (`recordWokenMeterDayRows`), one
 * tenant at a time, while the pass still takes the fleet's. The two run side by side for a billing
 * period and are compared (`compareMeterDayRows`) before the pass's is removed. Same columns, so the
 * comparison is row for row; it is not shipped to the lake and is dropped with the pass's path.
 */
export const METER_DAYS_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_meter_days (
    day TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    read_at TEXT NOT NULL,
    status TEXT NOT NULL,
    billable INTEGER NOT NULL,
    scopes TEXT NOT NULL,
    verticals TEXT NOT NULL,
    entitlements TEXT NOT NULL,
    PRIMARY KEY (day, tenant_id)
  );
  CREATE INDEX IF NOT EXISTS _substrat_meter_days_tenant ON _substrat_meter_days (tenant_id, day);
  CREATE TABLE IF NOT EXISTS _substrat_meter_day_takes (
    day TEXT PRIMARY KEY,
    attempted_at TEXT NOT NULL,
    taken_at TEXT,
    tenant_count INTEGER,
    error TEXT,
    failing_since TEXT,
    failing_count INTEGER
  );
  CREATE TABLE IF NOT EXISTS _substrat_meter_days_woken (
    day TEXT NOT NULL,
    tenant_id TEXT NOT NULL,
    read_at TEXT NOT NULL,
    status TEXT NOT NULL,
    billable INTEGER NOT NULL,
    scopes TEXT NOT NULL,
    verticals TEXT NOT NULL,
    entitlements TEXT NOT NULL,
    PRIMARY KEY (day, tenant_id)
  );
`;

/**
 * How long one snapshot may take before the pass counts the attempt failed. A directory transaction
 * over the fleet answers in well under a second. The deadline decides what the pass reports, not
 * when the directory finishes: on the hosted directory the snapshot is one synchronous transaction
 * in the directory's Durable Object, and the failure record written after the deadline waits behind
 * it, so the pass is held until it ends. A snapshot that commits late still stands; its attempt has
 * then been reported as failed once, and the next pass finds the day taken.
 */
export const METER_SNAPSHOT_TIMEOUT_MS = 30_000;

/** How many day rows one `pruneMeterDays` call deletes, by default. */
export const METER_DAYS_PRUNE_BATCH = 500;

/** The most rows one `listMeterDays` call returns, and its default. */
export const METER_DAYS_LIMIT_MAX = 10_000;
export const METER_DAYS_LIMIT_DEFAULT = 1_000;

/**
 * One attempt at a day's snapshot. The day is always the UTC day of `at`: a snapshot is a reading
 * taken during its day, never one written for a day after it. Without `error` the directory takes
 * the snapshot; with it, the attempt failed and only the failure is recorded, naming the run of
 * identical failures it extends (absent, it starts one).
 */
export type MeterDayTakeInput =
  | { at: string }
  | { at: string; error: string; failingSince?: string; failingCount?: number };

/** What one attempt did: the day, whether this call took its snapshot, and the tenant rows it wrote. */
export interface MeterDayTakeResult {
  day: string;
  taken: boolean;
  tenants: number;
}

/** Filter for `listMeterDays`: inclusive UTC days, at most `limit` rows, ordered by (day, tenant). */
export interface MeterDayFilter {
  tenantId?: TenantId;
  since?: string;
  until?: string;
  limit?: number;
}

/** Filter for `listMeterDayTakes`: inclusive UTC days. */
export interface MeterDayTakeFilter {
  since?: string;
  until?: string;
}

/**
 * The day's rows, one per tenant that is not reaped, folded at `readAt`. A reaped tenant is a
 * tombstone: it holds no scope and bills nothing, and a row per day for every one of them would
 * grow the table with nothing in it.
 */
export function meterDayRowsAt(
  readAt: Instant,
  input: { tenants: MeterTenantInput[]; scopes: (MeterScopeInput & { vertical: string | null })[]; entitlements: MeterEntitlementInput[] },
): MeterDay[] {
  const tenants = input.tenants.filter((t) => t.status !== 'reaped');
  const reading = foldMeterReading({ readAt, tenants, scopes: input.scopes, entitlements: input.entitlements });

  // Each scope counted by vertical with the fold's own rule (`countScope`), so a vertical's counts
  // follow the billable rule the tenant's do, and sum to them.
  const status = new Map(tenants.map((t) => [t.tenantId, t.status]));
  const verticals = new Map<TenantId, Map<string | null, MeterScopeCounts>>();
  for (const s of input.scopes) {
    const tenantStatus = status.get(s.tenantId);
    if (tenantStatus === undefined) continue; // not a tenant this day meters
    const byVertical = verticals.get(s.tenantId) ?? new Map<string | null, MeterScopeCounts>();
    verticals.set(s.tenantId, byVertical);
    const counts = byVertical.get(s.vertical) ?? emptyScopeCounts();
    byVertical.set(s.vertical, counts);
    countScope(counts, s, tenantStatus);
  }

  // Parsed with the row below, which is where `expiresAt` is held to an instant.
  const grants = new Map<TenantId, (Omit<MeterDayGrant, 'expiresAt'> & { expiresAt: string | null })[]>();
  for (const g of input.entitlements) {
    const list = grants.get(g.tenantId) ?? [];
    grants.set(g.tenantId, list);
    list.push({ entitlementKey: g.entitlementKey, plan: g.plan, expiresAt: g.expiresAt, live: isLive(g, readAt) });
  }

  return reading.perTenant.map((t) =>
    meterDay.parse({
      day: readAt.slice(0, 10),
      tenantId: t.tenantId,
      readAt,
      status: t.status,
      billable: t.billable,
      scopes: t.scopes,
      // Null first: a vertical is a non-empty slug, so it sorts after the empty string.
      verticals: [...(verticals.get(t.tenantId) ?? [])]
        .map(([vertical, counts]) => ({ vertical, ...counts }))
        .sort((a, b) => ((a.vertical ?? '') < (b.vertical ?? '') ? -1 : 1)),
      entitlements: (grants.get(t.tenantId) ?? []).sort(skuOrder),
    }),
  );
}

/**
 * Record one attempt at the snapshot of the UTC day of `input.at`, in the caller's transaction.
 *
 * Without an error, it takes the snapshot unless the day already has one: it reads the tenants,
 * their scopes and their grants, folds them (`meterDayRowsAt`), writes the day's rows and marks
 * the day taken. Every row is parsed before anything is written, so a row that does not parse
 * refuses the whole day. A day already taken is left as it is, so the first pass of the day is
 * the one whose reading stands.
 *
 * With an error, it records only the attempt and its run. It never overwrites a day already taken:
 * a snapshot that committed after its caller stopped waiting still stands.
 *
 * `elsewhere`, when given, is a subquery of the tenant ids whose rows another store takes (the hosted
 * directory's cut-over tenants, K-68 step 3e): they are not read or written here, and `tenants` counts
 * the rows this call wrote. Each of them takes its own with {@link recordPassMeterDayRow}.
 */
export function recordMeterDayRows(sql: RedactionSql, input: MeterDayTakeInput, elsewhere?: string): MeterDayTakeResult {
  const readAt = new Date(input.at).toISOString() as Instant;
  const day = readAt.slice(0, 10);
  if ('error' in input) {
    const since = new Date(input.failingSince ?? readAt).toISOString();
    const count = input.failingCount ?? 1;
    if (!(Number.isInteger(count) && count >= 1)) {
      throw new Error(`failingCount must be a whole number, at least one, got ${String(count)}`);
    }
    sql(
      `INSERT INTO _substrat_meter_day_takes
         (day, attempted_at, taken_at, tenant_count, error, failing_since, failing_count)
       VALUES (?, ?, NULL, NULL, ?, ?, ?)
       ON CONFLICT (day) DO UPDATE SET
         attempted_at = excluded.attempted_at, error = excluded.error,
         failing_since = excluded.failing_since, failing_count = excluded.failing_count
       WHERE _substrat_meter_day_takes.taken_at IS NULL`,
      [day, readAt, input.error || 'the snapshot failed', since, count],
    );
    return { day, taken: false, tenants: 0 };
  }
  const prior = sql('SELECT taken_at FROM _substrat_meter_day_takes WHERE day = ?', [day]) as { taken_at: string | null }[];
  if (prior[0]?.taken_at) return { day, taken: false, tenants: 0 };

  // The three projections `readMeters` folds, read whole: which rows count is the fold's to say.
  const here = elsewhere === undefined ? '' : ` WHERE tenant_id NOT IN (${elsewhere})`;
  const tenants = (sql(`SELECT tenant_id, slug, status FROM tenants${here}`, []) as {
    tenant_id: string;
    slug: string;
    status: string;
  }[]).map((r) => ({ tenantId: r.tenant_id as TenantId, slug: r.slug, status: r.status as TenantStatus }));
  const scopes = (sql(`SELECT tenant_id, status, archived_from_status, vertical FROM scopes${here}`, []) as {
    tenant_id: string;
    status: string;
    archived_from_status: string | null;
    vertical: string | null;
  }[]).map((r) => ({
    tenantId: r.tenant_id as TenantId,
    status: r.status as ScopeStatus,
    archivedFromStatus: r.archived_from_status as ScopeStatus | null,
    vertical: r.vertical,
  }));
  const entitlements = (sql(`SELECT tenant_id, entitlement_key, plan, expires_at FROM _substrat_entitlements${here}`, []) as {
    tenant_id: string;
    entitlement_key: string;
    plan: string | null;
    expires_at: string | null;
  }[]).map((r) => ({
    tenantId: r.tenant_id as TenantId,
    entitlementKey: r.entitlement_key,
    plan: r.plan,
    expiresAt: r.expires_at,
  }));
  // Every row is parsed here, before the first write: a row that does not parse refuses the day.
  const rows = meterDayRowsAt(readAt, { tenants, scopes, entitlements });

  // A day is written only in the transaction that marks it taken, so an untaken day holds no rows.
  for (const r of rows) {
    sql(
      `INSERT INTO _substrat_meter_days (day, tenant_id, read_at, status, billable, scopes, verticals, entitlements)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        r.day,
        r.tenantId,
        r.readAt,
        r.status,
        r.billable ? 1 : 0,
        JSON.stringify(r.scopes),
        JSON.stringify(r.verticals),
        JSON.stringify(r.entitlements),
      ],
    );
  }
  sql(
    `INSERT INTO _substrat_meter_day_takes
       (day, attempted_at, taken_at, tenant_count, error, failing_since, failing_count)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL)
     ON CONFLICT (day) DO UPDATE SET
       attempted_at = excluded.attempted_at, taken_at = excluded.taken_at, tenant_count = excluded.tenant_count,
       error = NULL, failing_since = NULL, failing_count = NULL`,
    [day, readAt, readAt, rows.length],
  );
  return { day, taken: true, tenants: rows.length };
}

/** A meter-day row as the directory stores it, and as the lake's copy of it reads. */
export interface MeterDayRow {
  day: string;
  tenant_id: string;
  read_at: string;
  status: string;
  billable: number;
  scopes: string;
  verticals: string;
  entitlements: string;
}

/** Read stored snapshots — see `MeterDayFilter`. Every row is parsed on the way out. */
export function listMeterDayRows(sql: RedactionSql, filter: MeterDayFilter = {}): MeterDay[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.tenantId !== undefined) {
    where.push('tenant_id = ?');
    params.push(filter.tenantId);
  }
  pushDayWindow(filter, where, params);
  const limit = Math.min(assertRowLimit('limit', filter.limit ?? METER_DAYS_LIMIT_DEFAULT), METER_DAYS_LIMIT_MAX);
  params.push(limit);
  const rows = sql(
    `SELECT day, tenant_id, read_at, status, billable, scopes, verticals, entitlements
       FROM _substrat_meter_days
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY day, tenant_id LIMIT ?`,
    params,
  ) as MeterDayRow[];
  return rows.map(meterDayOfRow);
}

export const meterDayOfRow = (r: MeterDayRow): MeterDay =>
  meterDay.parse({
    day: r.day,
    tenantId: r.tenant_id,
    readAt: r.read_at,
    status: r.status,
    billable: r.billable === 1,
    scopes: JSON.parse(r.scopes),
    verticals: JSON.parse(r.verticals),
    entitlements: JSON.parse(r.entitlements),
  });

/** The record of each day a pass tried to snapshot, in day order — see `MeterDayTakeFilter`. */
export function listMeterDayTakeRows(sql: RedactionSql, filter: MeterDayTakeFilter = {}): MeterDayTake[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  pushDayWindow(filter, where, params);
  const rows = sql(
    `SELECT day, attempted_at, taken_at, tenant_count, error, failing_since, failing_count
       FROM _substrat_meter_day_takes
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY day`,
    params,
  ) as {
    day: string;
    attempted_at: string;
    taken_at: string | null;
    tenant_count: number | null;
    error: string | null;
    failing_since: string | null;
    failing_count: number | null;
  }[];
  return rows.map((r) =>
    meterDayTake.parse({
      day: r.day,
      attemptedAt: r.attempted_at,
      takenAt: r.taken_at,
      tenants: r.tenant_count,
      error: r.error,
      failingSince: r.failing_since,
      failingCount: r.failing_count,
    }),
  );
}

/**
 * Delete at most `limit` snapshot rows older than a retention of `months`, oldest first, then the
 * records of the days that are gone (`pruneBillingDays`). `months` null deletes nothing
 * (`BILLING_ROLLUP_RETENTION_MONTHS`). A record outlives a day still being pruned, so that day stays
 * marked taken. Returns how many snapshot rows went.
 */
export function pruneMeterDayRows(
  sql: RedactionSql,
  nowMs: number,
  limit: number,
  months: number | null,
  only?: (table: string) => string | undefined,
): number {
  const pruned = pruneBillingDays(sql, { rows: '_substrat_meter_days', records: '_substrat_meter_day_takes' }, nowMs, limit, months, only?.('_substrat_meter_days'));
  // The woken copy (K-69 dual run) ages out on the same horizon, in the same batch size. It has no
  // record table, and the pass's records are the pass's to prune, so only its rows go.
  const horizon = billingRollupHorizon(nowMs, months);
  if (horizon !== null) {
    sql(boundedRetentionDelete('_substrat_meter_days_woken', 'day', only?.('_substrat_meter_days_woken')), [horizon, assertRowLimit('limit', limit)]);
  }
  return pruned;
}

/**
 * One tenant's rows of both tables older than a retention of `months`, at most `limit` of each: a
 * store that holds one tenant's days and none of the pass's records (the hosted tenant's directory
 * object, K-68 step 3e). Returns how many snapshot rows went, as {@link pruneMeterDayRows} does.
 */
export function pruneTenantMeterDayRows(sql: RedactionSql, tenantId: TenantId, nowMs: number, limit: number, months: number | null): number {
  const capped = assertRowLimit('limit', limit);
  const horizon = billingRollupHorizon(nowMs, months);
  if (horizon === null) return 0;
  const pruned = sql(boundedRetentionDelete('_substrat_meter_days', 'day', 'tenant_id = ?'), [horizon, tenantId, capped]).length;
  sql(boundedRetentionDelete('_substrat_meter_days_woken', 'day', 'tenant_id = ?'), [horizon, tenantId, capped]);
  return pruned;
}

/** What one first-wake reading did: the UTC day, and whether this call wrote the tenant's row of it. */
export interface WokenMeterDayResult {
  day: string;
  /** False when the day already had the tenant's row, or the tenant is reaped or unknown. */
  recorded: boolean;
}

/**
 * One tenant's reading of the UTC day of `at`, taken on its due-work object's first wake of that day
 * (K-69, owner decision 2026-12-21), in the caller's transaction. It reads the same three projections
 * the pass's snapshot does, narrowed to the tenant, and folds them with the same rule
 * (`meterDayRowsAt`), so a tenant both took on the same instant would read the same. The first wake of
 * the day stands: a later one writes nothing. A reaped or unknown tenant has no row, as in the pass's.
 */
export function recordWokenMeterDayRows(sql: RedactionSql, input: { tenantId: TenantId; at: string }): WokenMeterDayResult {
  return recordTenantReading(sql, '_substrat_meter_days_woken', input);
}

/**
 * One tenant's row of the pass's snapshot (`_substrat_meter_days`) for the UTC day of `at`, read and
 * folded as {@link recordMeterDayRows} reads and folds the fleet's, in the caller's transaction: for a
 * store that holds that tenant's rows and not the pass's records (the hosted tenant's directory object,
 * K-68 step 3e), asked by the pass that left the tenant out (`elsewhere`). The first row of the day
 * stands; a reaped or unknown tenant has none.
 */
export function recordPassMeterDayRow(sql: RedactionSql, input: { tenantId: TenantId; at: string }): WokenMeterDayResult {
  return recordTenantReading(sql, '_substrat_meter_days', input);
}

function recordTenantReading(
  sql: RedactionSql,
  table: '_substrat_meter_days' | '_substrat_meter_days_woken',
  input: { tenantId: TenantId; at: string },
): WokenMeterDayResult {
  const readAt = new Date(input.at).toISOString() as Instant;
  const day = readAt.slice(0, 10);
  if ((sql(`SELECT 1 AS x FROM ${table} WHERE day = ? AND tenant_id = ?`, [day, input.tenantId]) as unknown[]).length) {
    return { day, recorded: false };
  }
  const t = [input.tenantId];
  const tenants = (sql('SELECT tenant_id, slug, status FROM tenants WHERE tenant_id = ?', t) as {
    tenant_id: string;
    slug: string;
    status: string;
  }[]).map((r) => ({ tenantId: r.tenant_id as TenantId, slug: r.slug, status: r.status as TenantStatus }));
  const scopes = (sql('SELECT tenant_id, status, archived_from_status, vertical FROM scopes WHERE tenant_id = ?', t) as {
    tenant_id: string;
    status: string;
    archived_from_status: string | null;
    vertical: string | null;
  }[]).map((r) => ({
    tenantId: r.tenant_id as TenantId,
    status: r.status as ScopeStatus,
    archivedFromStatus: r.archived_from_status as ScopeStatus | null,
    vertical: r.vertical,
  }));
  const entitlements = (sql('SELECT tenant_id, entitlement_key, plan, expires_at FROM _substrat_entitlements WHERE tenant_id = ?', t) as {
    tenant_id: string;
    entitlement_key: string;
    plan: string | null;
    expires_at: string | null;
  }[]).map((r) => ({ tenantId: r.tenant_id as TenantId, entitlementKey: r.entitlement_key, plan: r.plan, expiresAt: r.expires_at }));
  const [row] = meterDayRowsAt(readAt, { tenants, scopes, entitlements });
  if (!row) return { day, recorded: false };
  sql(
    `INSERT INTO ${table} (day, tenant_id, read_at, status, billable, scopes, verticals, entitlements)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.day,
      row.tenantId,
      row.readAt,
      row.status,
      row.billable ? 1 : 0,
      JSON.stringify(row.scopes),
      JSON.stringify(row.verticals),
      JSON.stringify(row.entitlements),
    ],
  );
  return { day, recorded: true };
}

/** One side's sums over a day (or the window): what a bill would be read from. */
export interface MeterDaySums {
  /** Tenant rows. */
  tenants: number;
  /** Rows whose tenant was billable. */
  billable: number;
  /** Effective-active scopes, the billable count. */
  activeScopes: number;
  /** Every scope row counted. */
  totalScopes: number;
  /** Grants live at the reading. */
  liveGrants: number;
}

/** One UTC day of the dual run: the pass's sums, the first wakes' sums, and how their tenants line up. */
export interface MeterDayComparison {
  day: string;
  pass: MeterDaySums;
  woken: MeterDaySums;
  /** Tenants with a row on both sides. */
  both: number;
  /** Of those, the ones whose billable flag, scope counts or live grants differ. */
  differing: number;
  /** Tenants the pass read and no wake did: K-69 reads a day with no wake as no usage. */
  passOnly: number;
  /** Tenants a wake read and the pass did not (one created after the pass, say). */
  wokenOnly: number;
}

/** The dual run over a window of UTC days: one entry per day either side holds, and the window's totals. */
export interface MeterDayComparisonReading {
  since: string;
  until: string;
  days: MeterDayComparison[];
  totals: Omit<MeterDayComparison, 'day'>;
}

/** The longest window `compareMeterDayRows` reads: a billing period and the one before it. */
export const METER_DAY_COMPARE_MAX_DAYS = 62;

const emptySums = (): MeterDaySums => ({ tenants: 0, billable: 0, activeScopes: 0, totalScopes: 0, liveGrants: 0 });
const addSums = (into: MeterDaySums, from: MeterDaySums): void => {
  into.tenants += from.tenants;
  into.billable += from.billable;
  into.activeScopes += from.activeScopes;
  into.totalScopes += from.totalScopes;
  into.liveGrants += from.liveGrants;
};

/**
 * Compare the pass's snapshot with the first wakes' over `since`..`until` (inclusive UTC days, at most
 * {@link METER_DAY_COMPARE_MAX_DAYS}): the sums the owner reads before the pass's path is removed, and,
 * per day, how many tenants each side read and how many read differently. Summed in SQL from the stored
 * JSON, so the window is read without one row crossing into the caller. A tenant read on both sides at
 * different instants of the day may differ for a real reason (a scope archived between them), so
 * `differing` is a count to explain, not an error.
 */
export function compareMeterDayRows(sql: RedactionSql, window: { since: string; until: string }): MeterDayComparisonReading {
  const { since, until } = window;
  const span = (Date.parse(`${until}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 86_400_000;
  if (!(span >= 0)) throw new Error(`since ${since} is after until ${until}, or not a UTC day`);
  if (span + 1 > METER_DAY_COMPARE_MAX_DAYS) throw new Error(`a comparison reads at most ${METER_DAY_COMPARE_MAX_DAYS} days`);
  const live = (table: string) => `(SELECT COUNT(*) FROM json_each(${table}.entitlements) g WHERE json_extract(g.value, '$.live') = 1)`;
  const sumsOf = (table: string) =>
    sql(
      `SELECT day, COUNT(*) AS tenants, SUM(billable) AS billable,
              SUM(json_extract(scopes, '$.active')) AS active_scopes, SUM(json_extract(scopes, '$.total')) AS total_scopes,
              SUM(${live(table)}) AS live_grants
         FROM ${table} WHERE day >= ? AND day <= ? GROUP BY day`,
      [since, until],
    ) as { day: string; tenants: number; billable: number; active_scopes: number; total_scopes: number; live_grants: number }[];
  const lineUp = sql(
    `SELECT day, SUM(side = 3) AS both_sides, SUM(side = 1) AS pass_only, SUM(side = 2) AS woken_only, SUM(differs) AS differing
       FROM (
         SELECT p.day AS day, 3 AS side,
                (p.billable != w.billable OR p.scopes != w.scopes
                 OR ${live('p')} != ${live('w')}) AS differs
           FROM _substrat_meter_days p JOIN _substrat_meter_days_woken w ON w.day = p.day AND w.tenant_id = p.tenant_id
          WHERE p.day >= ? AND p.day <= ?
         UNION ALL
         SELECT p.day, 1, 0 FROM _substrat_meter_days p
          WHERE p.day >= ? AND p.day <= ?
            AND NOT EXISTS (SELECT 1 FROM _substrat_meter_days_woken w WHERE w.day = p.day AND w.tenant_id = p.tenant_id)
         UNION ALL
         SELECT w.day, 2, 0 FROM _substrat_meter_days_woken w
          WHERE w.day >= ? AND w.day <= ?
            AND NOT EXISTS (SELECT 1 FROM _substrat_meter_days p WHERE p.day = w.day AND p.tenant_id = w.tenant_id)
       ) GROUP BY day`,
    [since, until, since, until, since, until],
  ) as { day: string; both_sides: number; pass_only: number; woken_only: number; differing: number }[];

  const byDay = new Map<string, MeterDayComparison>();
  const entry = (day: string): MeterDayComparison => {
    let e = byDay.get(day);
    if (!e) byDay.set(day, (e = { day, pass: emptySums(), woken: emptySums(), both: 0, differing: 0, passOnly: 0, wokenOnly: 0 }));
    return e;
  };
  const toSums = (r: { tenants: number; billable: number; active_scopes: number; total_scopes: number; live_grants: number }): MeterDaySums => ({
    tenants: Number(r.tenants),
    billable: Number(r.billable ?? 0),
    activeScopes: Number(r.active_scopes ?? 0),
    totalScopes: Number(r.total_scopes ?? 0),
    liveGrants: Number(r.live_grants ?? 0),
  });
  for (const r of sumsOf('_substrat_meter_days')) entry(r.day).pass = toSums(r);
  for (const r of sumsOf('_substrat_meter_days_woken')) entry(r.day).woken = toSums(r);
  for (const r of lineUp) {
    const e = entry(r.day);
    e.both = Number(r.both_sides ?? 0);
    e.passOnly = Number(r.pass_only ?? 0);
    e.wokenOnly = Number(r.woken_only ?? 0);
    e.differing = Number(r.differing ?? 0);
  }
  const days = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  const totals: Omit<MeterDayComparison, 'day'> = { pass: emptySums(), woken: emptySums(), both: 0, differing: 0, passOnly: 0, wokenOnly: 0 };
  for (const d of days) {
    addSums(totals.pass, d.pass);
    addSums(totals.woken, d.woken);
    totals.both += d.both;
    totals.differing += d.differing;
    totals.passOnly += d.passOnly;
    totals.wokenOnly += d.wokenOnly;
  }
  return { since, until, days, totals };
}
