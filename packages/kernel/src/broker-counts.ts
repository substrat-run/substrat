/**
 * #3474 (rfc/broker-and-tenant-isolation.md §9.2, K-70): the delivery broker's EXACT counts, kept per
 * UTC day in its own SQLite and shipped to the lake. Analytics Engine samples at volume, which is
 * enough for trends and alarms (`broker-telemetry.ts`) and not for billing. These are counted in the
 * same transaction as the decision they count, so a count is a fact about the store, never an
 * estimate.
 *
 * **What is counted**, per (day, tenant, scope, channel, receiver, outcome): a message `received`
 * (once, at its first acceptance; a duplicate handoff counts nothing; receiver `''`), and per
 * receiver a delivery `delivered`, an attempt `retried` (a failure the broker will try again; a
 * slow-down spends nothing and counts nothing), a delivery gone `dead`, a dead letter `resent` or
 * `discarded` by a person, and one `expired` unresent. Never content: ids, the channel and the
 * receiver's name.
 *
 * **Shipped, then bounded (K-70).** A row is shipped when its count moves past what the lake has: it
 * carries its whole count, so the lake keeps a key's latest version (`BrokerLakeRow`, the directory's
 * outbox shape, dataset `broker_count_days`). What was shipped is recorded as the count shipped, not
 * as "shipped": a count that moved while the ship was in flight goes again. The first unshipped
 * change starts a `BROKER_COUNT_SHIP_MS` window. Later increases cannot postpone that alarm. When
 * a successful ship leaves an increase made in flight, its next window starts at the ship's start.
 * A day is dropped once the lake has all of it and it is older than `BROKER_COUNT_KEEP_DAYS` (the
 * current and the previous billing period, as the directory keeps meter days); a day never shipped,
 * because no lake was ever bound, is dropped at `BROKER_COUNT_MAX_DAYS`, so an unbound broker is
 * bounded too.
 *
 * Its table is step 5 of `broker-schema.ts`.
 */
import { PRODUCTION_ENVIRONMENT } from '@substrat-run/contracts';
import type { BrokerMessageKind, BrokerSql } from './delivery-broker.js';

/** What happened, as a count names it. */
export type BrokerCountOutcome = 'received' | 'delivered' | 'retried' | 'dead' | 'resent' | 'discarded' | 'expired';

export const BROKER_COUNT_OUTCOMES: readonly BrokerCountOutcome[] = ['received', 'delivered', 'retried', 'dead', 'resent', 'discarded', 'expired'];

/**
 * The Pipelines stream binding a broker ships its counts through, on the app's script. No binding, no
 * ship: the counts are kept, bounded by `BROKER_COUNT_MAX_DAYS`, and the lake has none of them.
 */
export const BROKER_LAKE_BINDING = 'SUBSTRAT_BROKER_LAKE';

/** Time to gather changes to one count before its ship is due. */
export const BROKER_COUNT_SHIP_MS = 5 * 60_000;
/** Days kept once the lake has them all: the current and the previous billing period. */
export const BROKER_COUNT_KEEP_DAYS = 62;
/** Days kept whatever the lake has: the bound of a broker that never had a lake to ship to. */
export const BROKER_COUNT_MAX_DAYS = 400;
/** Rows one ship carries; a larger backlog follows in the next. */
export const BROKER_COUNT_SHIP_BATCH = 500;

/** One count to add. `receiver` is `''` for what is not about a receiver (`received`). */
export interface BrokerCount {
  tenantId: string;
  scopeId: string;
  channel: BrokerMessageKind;
  receiver: string;
  outcome: BrokerCountOutcome;
  n: number;
}

/** One day's count, as the store keeps it. */
export interface BrokerCountDay extends BrokerCount {
  /** The UTC day, `YYYY-MM-DD`. */
  day: string;
  /** How much of `n` the lake has. */
  shipped: number;
}

/** The UTC day of an epoch-ms instant. */
export const utcDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** Add counts for the day of `now`. Run inside the transaction that made the decision counted. */
export function addBrokerCounts(sql: BrokerSql, counts: readonly BrokerCount[], now: number): void {
  const day = utcDay(now);
  for (const c of counts) {
    if (c.n <= 0) continue;
    sql.run(
      `INSERT INTO broker_count_days (day, tenant_id, scope_id, channel, receiver, outcome, n, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (day, tenant_id, scope_id, channel, receiver, outcome)
       DO UPDATE SET updated_at = CASE WHEN n = shipped_n THEN excluded.updated_at ELSE updated_at END,
                     n = n + excluded.n`,
      day, c.tenantId, c.scopeId, c.channel, c.receiver, c.outcome, c.n, now,
    );
  }
}

interface CountRow {
  day: string; tenant_id: string; scope_id: string; channel: BrokerMessageKind; receiver: string;
  outcome: BrokerCountOutcome; n: number; shipped_n: number;
}

const dayOf = (r: CountRow): BrokerCountDay => ({
  day: r.day,
  tenantId: r.tenant_id,
  scopeId: r.scope_id,
  channel: r.channel,
  receiver: r.receiver,
  outcome: r.outcome,
  n: Number(r.n),
  shipped: Number(r.shipped_n),
});

/**
 * Counts another copy of this store made (#3466): the higher of the two stands, of what was counted and of what was
 * shipped, so the next increase passes what the lake has. The same rows again change nothing.
 */
export function carryBrokerCounts(sql: BrokerSql, rows: readonly BrokerCountDay[], now: number): void {
  for (const r of rows) {
    sql.run(
      `INSERT INTO broker_count_days (day, tenant_id, scope_id, channel, receiver, outcome, n, shipped_n, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (day, tenant_id, scope_id, channel, receiver, outcome)
       DO UPDATE SET n = MAX(n, excluded.n), shipped_n = MAX(shipped_n, excluded.shipped_n)`,
      r.day, r.tenantId, r.scopeId, r.channel, r.receiver, r.outcome, r.n, r.shipped, now,
    );
  }
}

/** The counts on or after `since` (a UTC day), oldest first: what a billing read or a test asks. */
export function readBrokerCounts(sql: BrokerSql, since = '0000-00-00'): BrokerCountDay[] {
  return sql
    .all<CountRow>(
      `SELECT day, tenant_id, scope_id, channel, receiver, outcome, n, shipped_n FROM broker_count_days
        WHERE day >= ? ORDER BY day, tenant_id, scope_id, channel, receiver, outcome`,
      since,
    )
    .map(dayOf);
}

/** The rows the lake does not have all of yet, oldest change first. */
export function unshippedBrokerCounts(sql: BrokerSql, limit = BROKER_COUNT_SHIP_BATCH): BrokerCountDay[] {
  return sql
    .all<CountRow>(
      `SELECT day, tenant_id, scope_id, channel, receiver, outcome, n, shipped_n FROM broker_count_days
        WHERE n > shipped_n ORDER BY updated_at LIMIT ?`,
      limit,
    )
    .map(dayOf);
}

/** Record each acknowledgement. If the count moved in flight, start another window at this ship. */
export function markBrokerCountsShipped(sql: BrokerSql, rows: readonly BrokerCountDay[], startedAt: number): void {
  sql.transaction(() => {
    for (const r of rows) {
      sql.run(
        `UPDATE broker_count_days SET shipped_n = ?,
                updated_at = CASE WHEN n > ? THEN MAX(updated_at, ?) ELSE updated_at END
          WHERE day = ? AND tenant_id = ? AND scope_id = ? AND channel = ? AND receiver = ? AND outcome = ?
            AND shipped_n < ?`,
        r.n, r.n, startedAt, r.day, r.tenantId, r.scopeId, r.channel, r.receiver, r.outcome, r.n,
      );
    }
  });
}

/** When the next ship is due: `BROKER_COUNT_SHIP_MS` after the oldest unshipped change, or null with none. */
export function nextBrokerCountShipAt(sql: BrokerSql): number | null {
  const row = sql.all<{ at: number | null }>('SELECT MIN(updated_at) AS at FROM broker_count_days WHERE n > shipped_n')[0];
  return row?.at == null ? null : Number(row.at) + BROKER_COUNT_SHIP_MS;
}

/** Drop the days the bounds say are kept long enough. Run in the store's prune. */
export function pruneBrokerCounts(sql: BrokerSql, now: number): void {
  const day = (days: number) => utcDay(now - days * 86_400_000);
  sql.run('DELETE FROM broker_count_days WHERE day < ? AND n = shipped_n', day(BROKER_COUNT_KEEP_DAYS));
  sql.run('DELETE FROM broker_count_days WHERE day < ?', day(BROKER_COUNT_MAX_DAYS));
}

/**
 * One count as the lake gets it: the directory outbox's row shape (`DirectoryLakeRow`), dataset
 * `broker_count_days`, keyed by (day, tenant, app, scope, channel, receiver, outcome). A key's latest
 * version (the greatest `count`) is its count.
 */
export interface BrokerLakeRow {
  dataset: 'broker_count_days';
  rowKey: string;
  tenantId: string;
  scopeId: string;
  /** The UTC day counted. */
  at: string;
  /** The outcome counted. */
  kind: BrokerCountOutcome;
  actor: null;
  capturedAt: string;
  /** The count, a JSON object text: `{ day, tenant_id, app, scope_id, channel, receiver, outcome, n }`, and a named environment's `environment` (#3639). */
  row: string;
}

/**
 * Where a broker's counts go: a Pipelines stream on the Durable Object, a recorder in a test. Like
 * `DirectoryLakeSink`, `ship` MUST be durable before it resolves: a resolved ship is what marks the
 * counts shipped, and lets a day be dropped.
 */
export interface BrokerLakeSink {
  ship(rows: BrokerLakeRow[]): Promise<void>;
}

/**
 * The lake rows for some counts of one app's broker. A named environment's broker (#3639) adds its
 * environment to the key and the row; production's rows are what they were, byte for byte, so a key
 * the lake already holds keeps its meaning.
 */
export function brokerLakeRows(rows: readonly BrokerCountDay[], app: string, capturedAt: string, environment?: string): BrokerLakeRow[] {
  const named = environment && environment !== PRODUCTION_ENVIRONMENT ? environment : null;
  return rows.map((r) => ({
    dataset: 'broker_count_days',
    rowKey: JSON.stringify(
      named === null
        ? [r.day, r.tenantId, app, r.scopeId, r.channel, r.receiver, r.outcome]
        : [r.day, r.tenantId, app, named, r.scopeId, r.channel, r.receiver, r.outcome],
    ),
    tenantId: r.tenantId,
    scopeId: r.scopeId,
    at: r.day,
    kind: r.outcome,
    actor: null,
    capturedAt,
    row: JSON.stringify({
      day: r.day, tenant_id: r.tenantId, app, ...(named === null ? {} : { environment: named }), scope_id: r.scopeId, channel: r.channel,
      receiver: r.receiver, outcome: r.outcome, n: r.n,
    }),
  }));
}

/**
 * Ship one batch of what the lake does not have, and mark it. A sink that throws marks nothing: the
 * rows go again at the next ship. Returns how many rows went.
 */
export async function shipBrokerCounts(
  sql: BrokerSql,
  sink: BrokerLakeSink,
  app: string,
  now: number,
  environment?: string,
): Promise<number> {
  const rows = unshippedBrokerCounts(sql);
  if (rows.length === 0) return 0;
  await sink.ship(brokerLakeRows(rows, app, new Date(now).toISOString(), environment));
  markBrokerCountsShipped(sql, rows, now);
  return rows.length;
}
