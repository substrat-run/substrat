import type { TenantDueCoverageReport } from './tenant-due-coverage.js';
import type { TenantDueNudgeReport } from './tenant-due-nudge.js';

/**
 * K-69's safety net (#3540): the evidence the reserve's retirement waits on, kept where a week of
 * log retention cannot lose it.
 *
 * The `*\/15` pass's handoff checks are the reserve. Where the index is bound each handoff site
 * logs a coverage reading (did the index hold what the check rescued, `tenant-due-coverage.ts`) and
 * the nudge logs what it re-checked (`tenant-due-nudge.ts`). Those lines live as long as Workers Logs
 * keeps them. Retiring the reserve wants weeks of them side by side, so the pass also records each
 * reading here, in the index object's own storage:
 *
 * - a per-day tally for each source (a handoff site, or {@link TENANT_DUE_EVIDENCE_NUDGE}), where a
 *   record adds to what the day already holds;
 * - the tenants each source names: a rescue the index did not cover (`late`, `missed`, `unread`), or a
 *   re-check the nudge could not make (`failed`), one row per (day, source, tenant), at most
 *   {@link TENANT_DUE_EVIDENCE_NAMED_PER_DAY} a day per source, the rest counted as `namedDropped`.
 *
 * Rows older than {@link TENANT_DUE_EVIDENCE_DAYS} go on the next record. `evidence` reads a range of
 * UTC days back. Recording and reading are all this does: nothing here wakes, arms or runs anything,
 * and the reserve is retired by a person reading this, not by it.
 */

/** The source a nudge run records under. A handoff site records under its own name. */
export const TENANT_DUE_EVIDENCE_NUDGE = 'nudge';
/** How many UTC days of evidence the index keeps. */
export const TENANT_DUE_EVIDENCE_DAYS = 90;
/** The most tenants kept named per (day, source); the rest are counted under `namedDropped`. */
export const TENANT_DUE_EVIDENCE_NAMED_PER_DAY = 100;
/** The most counts and named tenants one record carries. */
export const TENANT_DUE_EVIDENCE_RECORD_MAX = 20;
/** The most named rows one read returns. */
export const TENANT_DUE_EVIDENCE_NAMED_READ = 500;
/** The coverage verdicts a handoff site's tally carries, summed across sites as `reserve`. */
const RESERVE_KEYS = ['reports', 'tenants', 'rescued', 'covered', 'late', 'missed', 'unread', 'unheld'] as const;

export interface TenantDueEvidenceNamed {
  tenantId: string;
  /** `late`, `missed` or `unread` for a handoff site; `failed` for the nudge. */
  verdict: string;
  /** When the rescued row was due (epoch ms); null for a nudge failure. */
  dueAt: number | null;
  /** What the index held for the tenant before the handoff, as the coverage reading names it. */
  indexedAt: number | null | 'absent' | 'unread';
}

export interface TenantDueEvidenceEntry {
  /** Epoch ms the reading was taken at; its UTC day is the row it adds to. */
  at: number;
  source: string;
  counts: Record<string, number>;
  named?: TenantDueEvidenceNamed[];
}

export interface TenantDueEvidenceRecorded {
  /** Named tenants written or updated. */
  named: number;
  /** Named tenants the day's cap turned away. */
  dropped: number;
}

export interface TenantDueEvidenceQuery {
  /** First UTC day, `YYYY-MM-DD`. */
  since: string;
  /** Last UTC day, inclusive; default `since`. */
  until?: string;
}

export interface TenantDueEvidenceNamedRow extends TenantDueEvidenceNamed {
  day: string;
  source: string;
  /** Epoch ms of the first and the latest reading that named the tenant that day. */
  firstAt: number;
  lastAt: number;
  /** How many readings named it that day. */
  times: number;
}

export interface TenantDueEvidence {
  since: string;
  until: string;
  /** One entry per (day, source) that recorded anything, in day then source order. */
  days: { day: string; source: string; counts: Record<string, number> }[];
  /** Each source's counts summed over the range. */
  totals: Record<string, Record<string, number>>;
  /** The coverage verdicts summed over every handoff site: what the reserve rescued, and whether the index held it. */
  reserve: Record<(typeof RESERVE_KEYS)[number], number>;
  named: TenantDueEvidenceNamedRow[];
  /** True when more named rows matched than {@link TENANT_DUE_EVIDENCE_NAMED_READ}. */
  namedTruncated: boolean;
}

/** The tables, created where the index object's own table is. Additive: an index without them gains them. */
export const TENANT_DUE_EVIDENCE_DDL = [
  `CREATE TABLE IF NOT EXISTS tenant_due_evidence (
     day TEXT NOT NULL, source TEXT NOT NULL, key TEXT NOT NULL, value INTEGER NOT NULL,
     PRIMARY KEY (day, source, key))`,
  `CREATE TABLE IF NOT EXISTS tenant_due_evidence_named (
     day TEXT NOT NULL, source TEXT NOT NULL, tenant_id TEXT NOT NULL, verdict TEXT NOT NULL,
     due_at INTEGER, indexed_at TEXT NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, times INTEGER NOT NULL,
     PRIMARY KEY (day, source, tenant_id))`,
] as const;

const SOURCE = /^[a-z][a-z0-9-]{0,31}$/;
const KEY = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const isAt = (n: unknown): n is number => Number.isSafeInteger(n);

function refuse(why: string, value: unknown): never {
  throw new Error(`not a tenant due evidence record (${why}): ${JSON.stringify(value)}`.slice(0, 500));
}

function checkEntry(entry: TenantDueEvidenceEntry): void {
  if (!isAt(entry.at) || entry.at < 0) refuse('at', entry.at);
  if (!SOURCE.test(entry.source)) refuse('source', entry.source);
  const counts = Object.entries(entry.counts ?? {});
  if (counts.length > TENANT_DUE_EVIDENCE_RECORD_MAX) refuse('too many counts', counts.length);
  for (const [key, value] of counts) if (!KEY.test(key) || !isCount(value)) refuse('count', { [key]: value });
  const named = entry.named ?? [];
  if (named.length > TENANT_DUE_EVIDENCE_RECORD_MAX) refuse('too many named', named.length);
  for (const n of named) {
    const indexedOk = n.indexedAt === null || n.indexedAt === 'absent' || n.indexedAt === 'unread' || isAt(n.indexedAt);
    if (typeof n.tenantId !== 'string' || !n.tenantId || n.tenantId.length > 64 || !KEY.test(n.verdict)
      || !(n.dueAt === null || isAt(n.dueAt)) || !indexedOk) refuse('named', n);
  }
}

/** Add one reading to its day, name its tenants up to the day's cap, and drop what is past retention. */
export function recordTenantDueEvidence(sql: SqlStorage, entry: TenantDueEvidenceEntry): TenantDueEvidenceRecorded {
  checkEntry(entry);
  const day = dayOf(entry.at);
  const add = (key: string, value: number) => {
    if (value > 0) {
      sql.exec(
        `INSERT INTO tenant_due_evidence (day, source, key, value) VALUES (?, ?, ?, ?)
         ON CONFLICT (day, source, key) DO UPDATE SET value = value + excluded.value`,
        day, entry.source, key, value,
      );
    }
  };
  for (const [key, value] of Object.entries(entry.counts)) add(key, value);

  let named = 0;
  let dropped = 0;
  for (const n of entry.named ?? []) {
    const held = sql.exec<{ n: number }>(
      `SELECT COUNT(*) AS n FROM tenant_due_evidence_named WHERE day = ? AND source = ? AND tenant_id = ?`,
      day, entry.source, n.tenantId,
    ).one().n > 0;
    if (!held) {
      const today = sql.exec<{ n: number }>(
        `SELECT COUNT(*) AS n FROM tenant_due_evidence_named WHERE day = ? AND source = ?`, day, entry.source,
      ).one().n;
      if (today >= TENANT_DUE_EVIDENCE_NAMED_PER_DAY) {
        dropped += 1;
        continue;
      }
    }
    // The latest reading's verdict stands: a tenant `unread` at 06:00 and `missed` at 06:15 reads `missed`.
    sql.exec(
      `INSERT INTO tenant_due_evidence_named (day, source, tenant_id, verdict, due_at, indexed_at, first_at, last_at, times)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT (day, source, tenant_id) DO UPDATE SET verdict = excluded.verdict, due_at = excluded.due_at,
         indexed_at = excluded.indexed_at, last_at = excluded.last_at, times = times + 1`,
      day, entry.source, n.tenantId, n.verdict, n.dueAt, JSON.stringify(n.indexedAt), entry.at, entry.at,
    );
    named += 1;
  }
  add('namedDropped', dropped);

  const oldest = dayOf(entry.at - (TENANT_DUE_EVIDENCE_DAYS - 1) * DAY_MS);
  sql.exec(`DELETE FROM tenant_due_evidence WHERE day < ?`, oldest);
  sql.exec(`DELETE FROM tenant_due_evidence_named WHERE day < ?`, oldest);
  return { named, dropped };
}

/** The UTC days `since`..`until` (inclusive) as the index holds them. */
export function readTenantDueEvidence(sql: SqlStorage, query: TenantDueEvidenceQuery): TenantDueEvidence {
  const since = query.since;
  const until = query.until ?? since;
  for (const day of [since, until]) {
    if (!DAY.test(day) || dayOf(Date.parse(`${day}T00:00:00.000Z`) || 0) !== day) refuse('day', day);
  }
  if (since > until) refuse('`since` is after `until`', { since, until });
  if ((Date.parse(until) - Date.parse(since)) / DAY_MS >= TENANT_DUE_EVIDENCE_DAYS) {
    refuse(`at most ${TENANT_DUE_EVIDENCE_DAYS} days a read`, { since, until });
  }

  const days: TenantDueEvidence['days'] = [];
  const totals: TenantDueEvidence['totals'] = {};
  const reserve = Object.fromEntries(RESERVE_KEYS.map((k) => [k, 0])) as TenantDueEvidence['reserve'];
  for (const r of sql.exec<{ day: string; source: string; key: string; value: number }>(
    `SELECT day, source, key, value FROM tenant_due_evidence WHERE day >= ? AND day <= ? ORDER BY day, source, key`,
    since, until,
  )) {
    let row = days.at(-1);
    if (!row || row.day !== r.day || row.source !== r.source) days.push((row = { day: r.day, source: r.source, counts: {} }));
    row.counts[r.key] = r.value;
    const total = (totals[r.source] ??= {});
    total[r.key] = (total[r.key] ?? 0) + r.value;
    if (r.source !== TENANT_DUE_EVIDENCE_NUDGE && (RESERVE_KEYS as readonly string[]).includes(r.key)) {
      reserve[r.key as (typeof RESERVE_KEYS)[number]] += r.value;
    }
  }

  const rows = sql.exec<{
    day: string; source: string; tenant_id: string; verdict: string; due_at: number | null; indexed_at: string;
    first_at: number; last_at: number; times: number;
  }>(
    `SELECT day, source, tenant_id, verdict, due_at, indexed_at, first_at, last_at, times FROM tenant_due_evidence_named
     WHERE day >= ? AND day <= ? ORDER BY day, source, tenant_id LIMIT ?`,
    since, until, TENANT_DUE_EVIDENCE_NAMED_READ + 1,
  ).toArray();
  const named = rows.slice(0, TENANT_DUE_EVIDENCE_NAMED_READ).map((r) => ({
    day: r.day, source: r.source, tenantId: r.tenant_id, verdict: r.verdict, dueAt: r.due_at,
    indexedAt: JSON.parse(r.indexed_at) as TenantDueEvidenceNamed['indexedAt'],
    firstAt: r.first_at, lastAt: r.last_at, times: r.times,
  }));
  return { since, until, days, totals, reserve, named, namedTruncated: rows.length > TENANT_DUE_EVIDENCE_NAMED_READ };
}

/** A handoff site's coverage reading, as one evidence record. */
export function coverageEvidence(site: string, at: number, report: TenantDueCoverageReport): TenantDueEvidenceEntry {
  const { named, unheldNamed: _unheldNamed, ...counts } = report;
  return {
    at, source: site,
    counts: { reports: 1, ...counts },
    named: named.slice(0, TENANT_DUE_EVIDENCE_RECORD_MAX).map(({ tenantId, verdict, dueAt, indexedAt }) => ({ tenantId, verdict, dueAt, indexedAt })),
  };
}

/** A nudge run's report, as one evidence record: its tallies, and the tenants it could not re-check. */
export function nudgeEvidence(at: number, report: TenantDueNudgeReport): TenantDueEvidenceEntry {
  const { failedTenantIds, truncated, ...counts } = report;
  return {
    at, source: TENANT_DUE_EVIDENCE_NUDGE,
    counts: { reports: 1, truncatedRuns: truncated ? 1 : 0, ...counts },
    named: failedTenantIds.slice(0, TENANT_DUE_EVIDENCE_RECORD_MAX).map((tenantId) => ({ tenantId, verdict: 'failed', dueAt: null, indexedAt: null })),
  };
}
