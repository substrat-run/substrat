/**
 * The sweep record's runs of failed connector sweeps, one row per connection, read in one statement
 * (`HostAdmin.listConnectorSweepStreaks`). Both scope hosts execute the text below, so which sweeps
 * count as failed is said once.
 *
 * A connection's run is what failed since its newest OK: each `failed` row, and each sweep the pass
 * died in (#3324). That is an attempt row written for one (it carries the reason), or, among the
 * attempt rows an older control plane noted before every sweep, one no outcome followed before the
 * next one.
 */
import { substratError } from '@substrat-run/contracts';

/**
 * The most connections one read judges. A longer list is refused; a caller with more cuts to this
 * many and says that it did.
 */
export const CONNECTOR_SWEEP_STREAK_MAX = 500;

export function assertSweepStreakBound(connections: number): void {
  if (connections <= CONNECTOR_SWEEP_STREAK_MAX) return;
  throw substratError('validation_failed', `at most ${CONNECTOR_SWEEP_STREAK_MAX} connections per read, got ${connections}`);
}

/** One connection's run of failed sweeps since its newest success. */
export interface ConnectorSweepStreak {
  /** The connection's id, the sweep record's unit. */
  unit: string;
  /** Failed sweeps in the run; at least one. */
  failures: number;
  /** The oldest of them on record. */
  since: string;
  lastAttemptAt: string;
  /** Its newest OK on record, or null when the record holds none. */
  lastSuccessAt: string | null;
  /** The error of the newest sweep that recorded an outcome, null when every one of them died first. */
  reason: string | null;
}

export interface ConnectorSweepStreakQuery {
  connections: readonly { id: string; tenantId: string }[];
  /** A connection with an OK at or after this is not read any further, and is not answered for. */
  succeededSince: string;
}

/** A row of {@link connectorSweepStreaksStatement}. */
export interface ConnectorSweepStreakRow {
  unit: string;
  failures: number;
  since: string;
  last_attempt_at: string;
  last_success_at: string | null;
  reason: string | null;
}

/** An attempt row kept somewhere other than the table the statement reads. */
export interface ConnectorSweepAttemptRow {
  id: string;
  unit: string;
  error: string | null;
  at: string;
}

/**
 * The attempt rows of `units`. A tenant whose ledger has moved to its own object has its outcome
 * rows there and its attempt rows, which carry no tenant, still in the directory: the directory
 * reads them with this and hands them to {@link connectorSweepStreaksStatement}.
 */
export function connectorSweepAttemptsStatement(units: readonly string[]): { sql: string; params: string[] } {
  return {
    sql: `SELECT a.id, a.unit, a.error, a.at FROM json_each(?) w JOIN _substrat_sweep_runs a
    ON a.kind = 'connector-attempt' AND a.unit = w.value`,
    params: [JSON.stringify(units)],
  };
}

/**
 * `CROSS JOIN` holds the planner to going connection by connection through the unit index.
 *
 * Answers for a connection that has a failed sweep since its newest OK and is still being attempted:
 * one whose newest outcome is a skip (paused, held at the allowance, nothing to poll) counts only
 * once a sweep has started since.
 *
 * `attempted` judges that first, from the newest row and the attempt rows, so a connection skipped on
 * every pass costs those and none of its history. One that succeeded since `succeededSince` costs two
 * index probes. Any other costs the sweep rows the record still holds for it.
 */
export function connectorSweepStreaksStatement(
  units: readonly string[],
  succeededSince: string,
  carried: readonly ConnectorSweepAttemptRow[] = [],
): { sql: string; params: string[] } {
  const newest = (outcome: string) => `SELECT o.id FROM _substrat_sweep_runs o
      WHERE o.kind = 'connector' AND o.unit = w.unit${outcome} ORDER BY o.id DESC LIMIT 1`;
  const newer = (row: string) => `(${row}.at > newest.at OR (${row}.at = newest.at AND ${row}.id > newest.id))`;
  return {
    sql: `WITH listed AS (
    SELECT value AS unit FROM json_each(?)
  ),
  carried AS MATERIALIZED (
    SELECT json_extract(value, '$.unit') AS unit, json_extract(value, '$.error') AS error,
      json_extract(value, '$.at') AS at, json_extract(value, '$.id') AS id
    FROM json_each(?)
  ),
  attempted AS MATERIALIZED (
    SELECT w.unit FROM listed w
    LEFT JOIN _substrat_sweep_runs newest ON newest.id = (${newest('')})
    WHERE newest.id IS NULL OR newest.outcome IN ('ok', 'failed')
      OR EXISTS (SELECT 1 FROM _substrat_sweep_runs t WHERE t.kind = 'connector-attempt' AND t.unit = w.unit AND ${newer('t')})
      OR EXISTS (SELECT 1 FROM carried c WHERE c.unit = w.unit AND ${newer('c')})
  ),
  wanted AS MATERIALIZED (
    SELECT w.unit, ok.at AS ok_at, ok.id AS ok_id
    FROM attempted w LEFT JOIN _substrat_sweep_runs ok ON ok.id = (${newest(" AND o.outcome = 'ok'")})
    WHERE ok.at IS NULL OR ok.at < ?
  ),
  candidate AS (
    SELECT r.unit, r.kind, r.outcome, r.error, r.at, r.id FROM wanted w CROSS JOIN _substrat_sweep_runs r
      ON r.kind = 'connector' AND r.unit = w.unit
    UNION ALL
    SELECT a.unit, 'connector-attempt', 'started', a.error, a.at, a.id FROM wanted w CROSS JOIN _substrat_sweep_runs a
      ON a.kind = 'connector-attempt' AND a.unit = w.unit
    UNION ALL
    SELECT unit, 'connector-attempt', 'started', error, at, id FROM carried
  ),
  after_ok AS (
    SELECT c.unit, c.kind, c.outcome, c.error, c.at, c.id, w.ok_at,
      LAG(c.kind) OVER (PARTITION BY c.unit ORDER BY c.at DESC, c.id DESC) AS newer_kind
    FROM candidate c JOIN wanted w ON w.unit = c.unit
    WHERE w.ok_at IS NULL OR c.at > w.ok_at OR (c.at = w.ok_at AND c.id > w.ok_id)
  ),
  failure AS (
    SELECT * FROM after_ok WHERE CASE kind
      WHEN 'connector' THEN outcome = 'failed'
      ELSE error IS NOT NULL OR newer_kind IS NULL OR newer_kind = 'connector-attempt'
    END
  ),
  ranked AS (
    SELECT unit, kind, error, at, ok_at,
      ROW_NUMBER() OVER (PARTITION BY unit ORDER BY kind = 'connector' DESC, at DESC, id DESC) AS outcome_rank
    FROM failure
  )
  SELECT unit, COUNT(*) AS failures, MIN(at) AS since, MAX(at) AS last_attempt_at, MAX(ok_at) AS last_success_at,
    MAX(CASE WHEN outcome_rank = 1 AND kind = 'connector' THEN error END) AS reason
  FROM ranked
  GROUP BY unit`,
    params: [JSON.stringify(units), JSON.stringify(carried), succeededSince],
  };
}

export function connectorSweepStreakOf(r: ConnectorSweepStreakRow): ConnectorSweepStreak {
  return {
    unit: r.unit,
    failures: r.failures,
    since: r.since,
    lastAttemptAt: r.last_attempt_at,
    lastSuccessAt: r.last_success_at,
    reason: r.reason,
  };
}
