/**
 * A subject erasure that cannot finish when it is asked for is owed by the platform, and finished
 * later on its own (#37).
 *
 * The erasure route holds the erasure as owed BEFORE anything is erased, so a worker that stops half
 * way leaves it for the scheduled pass rather than unrecorded. Then it tries once. An erasure that
 * lands settles the row, and the route answers with the receipt. One refused for a reason that passes
 * (the scope's transition claim held, a copy move in flight, a deployment or store out of reach) is
 * kept, with its next try, and the route answers `202` with the row. One refused for a real no
 * (invalid input, an unknown scope, a forbidden call) settles the row, and the route answers the
 * refusal. A second request for the same person and scope while one is owed answers the same row,
 * and tries at once.
 *
 * A row whose only step left is the mark in the sign-in records says so in its reason
 * (`owedForTheMarkAlone`): its retry asks for that step first, and runs the whole erasure once more when it
 * is taken, since the person could sign in until then. A hold means all of the erasure, so a hold that
 * finds such a row makes it a whole one again.
 *
 * The ledger is the dependents' (`dependent-erasure.ts`): the same statements, the same ladder (15
 * minutes, doubling, at most a day, never given up), a bounded batch per scheduled pass. It is a
 * table of its own (`_substrat_owed_erasures`) because the dependents' key is (tenant, subject,
 * scope), and a person erased at a scope that is also owed a dependent erasure for them would share
 * it. It holds only what is owed, so it does not grow with erasures that landed.
 *
 * A row names the person by the opaque subject id alone. When the request named sign-ins, it keeps
 * the store actor ids the route derived from them with the platform's key (keyed ids), never the
 * issuer or the `sub`, so a retry asks the stores about the same actors. Where it named none, the row
 * keeps those the erasure has found so far, apart from any that were named: they are never all there are.
 */
import { nextDependentErasureAt, OWED_ERASURE_ERROR_MAX, owedLedgerSql, type OwedLedger } from './dependent-erasure.js';

/** When an erasure owed after `attempts` tries is next tried: the dependents' ladder. */
export const nextOwedErasureAt = nextDependentErasureAt;

/** The ledger table, in the directory (both adapters run {@link OWED_ERASURES_DDL}). */
export const OWED_ERASURES_TABLE = '_substrat_owed_erasures';

/** The ledger: one row per (tenant, scope, erased subject) still owed an erasure. */
export const OWED_ERASURES_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_owed_erasures (
    tenant_id  TEXT NOT NULL,
    scope_id   TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    actors     TEXT,
    attempts   INTEGER NOT NULL,
    next_at    TEXT NOT NULL,
    last_error TEXT NOT NULL,
    first_at   TEXT NOT NULL,
    PRIMARY KEY (tenant_id, scope_id, subject_id)
  );
  CREATE INDEX IF NOT EXISTS _substrat_owed_erasures_due ON _substrat_owed_erasures (next_at);
`;

/** The ledger as the shared statements take it: keyed by tenant, scope and subject; the actors beside. */
export const OWED_ERASURES_LEDGER: OwedLedger = {
  table: OWED_ERASURES_TABLE,
  key: ['tenant_id', 'scope_id', 'subject_id'],
  carried: ['actors'],
};

/** The ledger's statements (`owedLedgerSql`): owe, hold, settle, due, dueOf, row and claim. */
export const OWED_ERASURE_SQL = owedLedgerSql(OWED_ERASURES_LEDGER);

/** What a tenant is owed, oldest first: tenant. */
export const OWED_ERASURE_LIST_SQL = `SELECT tenant_id, scope_id, subject_id, attempts, next_at, last_error, first_at
  FROM ${OWED_ERASURES_TABLE} WHERE tenant_id = ? ORDER BY first_at, scope_id, subject_id`;

/**
 * The subjects owed an erasure at a scope, a page (and one more) after `cursor`: scope, tenant,
 * cursor. A load owes erasures for them as for a tombstone (`listShreddedSubjects` with `owed` answers both):
 * an owed erasure may have redacted the scope and not yet shredded the key, so it has no tombstone.
 */
export const OWED_ERASURE_SUBJECTS_SQL = `SELECT subject_id FROM ${OWED_ERASURES_TABLE}
  WHERE scope_id = ? AND tenant_id = ? AND subject_id > ? ORDER BY subject_id LIMIT 101`;

/**
 * How long an erasure may stay owed before staff are told: well inside the month an answer to a
 * data subject is due in. The scheduled pass files one ops failure when an owed erasure crosses it.
 */
export const OWED_ERASURE_ALERT_MS = 7 * 24 * 60 * 60_000;

/** How the reason of a row begins where only the sign-in mark is left to take; the scripts follow. */
export const ERASE_MARK_OWED_REASON = '502: the sign-in records are not marked erased yet in';

/**
 * Whether an owed erasure's row waits for nothing but that mark: everything else of it has landed. Nothing else
 * runs again while a script does not take it, and such a row holds no automatic removal back, since the removal is
 * what clears their records or names them.
 */
export const owedForTheMarkAlone = (reason: string): boolean => reason.startsWith(ERASE_MARK_OWED_REASON);

/** A hold of a row that waits for the mark alone: it is owed whole again, with the reason a new hold has. */
const OWED_ERASURE_WHOLE_SQL = `UPDATE ${OWED_ERASURES_TABLE} SET last_error = 'not asked yet'
  WHERE tenant_id = ? AND scope_id = ? AND subject_id = ?`;

/** One try at an owed erasure, as the host records it. */
export type OwedErasureAttempt = (
  /** Every copy answered: the row settles. */
  | { outcome: 'done' }
  /** A real no, or nothing left to erase: the row settles, with the reason. */
  | { outcome: 'refused'; reason: string }
  /**
   * Refused for a reason that passes: the row is kept, with its next try. With `deferredTo` it was not tried at all,
   * only put off until then (K-63: a dependent's own data whose people door is still owed is due with that door's
   * next try): the try is not counted, and the row is due at `deferredTo` rather than a rung on.
   */
  | {
      outcome: 'owed'; reason: string;
      /** Those the request named, or null. Those found so far are kept whatever a try says. */
      actors: readonly string[] | null;
      /** Those this try found, kept beside the ones the row has. */
      found?: readonly string[];
      deferredTo?: string;
    }
) & {
  /** The try was claimed first (`claimOwedErasureIn`), which counted it already: the record does not count it again. */
  claimed?: boolean;
  /**
   * The try asked for the sign-in mark alone. It records nothing over a row that is no longer owed for that alone:
   * a hold came in while it asked, and the whole erasure is owed.
   */
  markOnly?: boolean;
};

/** An owed erasure as the scheduled pass retries it: the row, with the actors the request named. */
export interface DueOwedErasure {
  tenantId: string;
  scopeId: string;
  subjectId: string;
  actors: string[] | null;
  /** The store actors found so far by an erasure that named none; absent while there are none. Never all there are. */
  found?: string[];
  attempts: number;
  firstAt: string;
  nextAt: string;
  reason: string;
}

/** A ledger row as the statements read it. */
export interface OwedErasureRow {
  tenant_id: string;
  scope_id: string;
  subject_id: string;
  actors?: string | null;
  attempts: number;
  next_at: string;
  last_error: string;
  first_at: string;
}

/** A row as the pass retries it. */
export function dueOwedErasureOf(r: OwedErasureRow): DueOwedErasure {
  return { ...owedErasureOf(r), ...actorsOf(r.actors ?? null) };
}

/** A row as staff read it: no actors. */
export function owedErasureOf(r: OwedErasureRow): Omit<DueOwedErasure, 'actors' | 'found'> {
  return {
    tenantId: r.tenant_id,
    scopeId: r.scope_id,
    subjectId: r.subject_id,
    attempts: Number(r.attempts),
    firstAt: r.first_at,
    nextAt: r.next_at,
    reason: r.last_error,
  };
}

/**
 * The actors column: a JSON array of keyed ids, or null when the request named no sign-in. An empty
 * array is kept as one: sign-ins were named and gave no actor, so a retry does not look for the
 * person's own sign-ins instead. With any found so far it is an object that keeps the two apart; a
 * kernel from before reads that as no sign-in named, and looks for the person's own.
 */
export function actorsColumn(actors: readonly string[] | null | undefined, found: readonly string[] = []): string | null {
  if (found.length > 0) return JSON.stringify({ ...(actors ? { named: [...actors] } : {}), found: [...new Set(found)] });
  return actors ? JSON.stringify([...actors]) : null;
}

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((a) => typeof a === 'string');

function actorsOf(column: string | null): { actors: string[] | null; found?: string[] } {
  if (column === null) return { actors: null };
  const parsed: unknown = JSON.parse(column);
  if (strings(parsed)) return { actors: parsed };
  const { named, found } = (parsed ?? {}) as { named?: unknown; found?: unknown };
  return { actors: strings(named) ? named : null, ...(strings(found) ? { found } : {}) };
}

const OWED_ERASURE_ACTORS_SQL = `UPDATE ${OWED_ERASURES_TABLE} SET actors = ? WHERE tenant_id = ? AND scope_id = ? AND subject_id = ?`;

/** The two calls the ledger's writes make, over whichever store holds it. */
export interface OwedErasureSql {
  one(sql: string, ...params: (string | number | null)[]): OwedErasureRow | undefined;
  run(sql: string, ...params: (string | number | null)[]): void;
}

/** The erasure a row is keyed by. */
export interface OwedErasureKey {
  tenantId: string;
  scopeId: string;
  subjectId: string;
}

/**
 * Hold an erasure as owed before anything is erased, and answer the row as it stands: a new one due
 * a first rung on (so the pass does not try it while the request still is), or the one already owed,
 * with its attempts, first ask and next try kept. A hold means all of the erasure: one that waited for
 * the sign-in mark alone is owed whole again. `found` are store actors the erasure has found, kept
 * with those the row has: the answer names them all, another try's too.
 */
export function holdOwedErasureIn(
  sql: OwedErasureSql, key: OwedErasureKey, actors: readonly string[] | null, now: string, found: readonly string[] = [],
): DueOwedErasure {
  const k = [key.tenantId, key.scopeId, key.subjectId] as const;
  sql.run(OWED_ERASURE_SQL.hold, ...k, actorsColumn(actors, found), nextOwedErasureAt(now, 1), now);
  const kept = actorsOf(sql.one(OWED_ERASURE_SQL.row, ...k)!.actors ?? null);
  if (found.some((a) => !kept.found?.includes(a))) sql.run(OWED_ERASURE_ACTORS_SQL, actorsColumn(kept.actors, [...(kept.found ?? []), ...found]), ...k);
  if (owedForTheMarkAlone(sql.one(OWED_ERASURE_SQL.row, ...k)!.last_error)) sql.run(OWED_ERASURE_WHOLE_SQL, ...k);
  return dueOwedErasureOf(sql.one(OWED_ERASURE_SQL.row, ...k)!);
}

/**
 * Record one try. `done` and `refused` settle the row; `owed` keeps it, one attempt on, with its next
 * try from the ladder. Answers the row as it stands after (null once settled), and the admin row's
 * `after` when the try is worth one: every try still owed, and a settle of a row tried before. A
 * first try that lands writes none here: the erasure's own receipt is its row.
 */
export function recordOwedErasureIn(
  sql: OwedErasureSql,
  key: OwedErasureKey,
  attempt: OwedErasureAttempt,
  now: string,
): { owed: DueOwedErasure | null; audit: Record<string, unknown> | null } {
  const k = [key.tenantId, key.scopeId, key.subjectId] as const;
  const before = sql.one(OWED_ERASURE_SQL.row, ...k);
  if (attempt.markOnly && before && !owedForTheMarkAlone(before.last_error)) return { owed: dueOwedErasureOf(before), audit: null };
  // The tries before this one: a claim counted this one already.
  const prior = Math.max(0, Number(before?.attempts ?? 0) - (attempt.claimed && before ? 1 : 0));
  const deferredTo = attempt.outcome === 'owed' ? attempt.deferredTo : undefined;
  const attempts = deferredTo === undefined ? prior + 1 : prior;
  if (attempt.outcome !== 'owed') {
    sql.run(OWED_ERASURE_SQL.settle, ...k);
    // A landing on the first try is the erasure's own admin row alone. A settle without erasing (the scope
    // gone) always leaves one, so the status read never answers an earlier erasure's receipt for it.
    if (!before || (attempt.outcome === 'done' && prior === 0)) return { owed: null, audit: null };
    return {
      owed: null,
      audit: { subjectId: key.subjectId, outcome: attempt.outcome, attempts, ...(attempt.outcome === 'refused' ? { reason: attempt.reason } : {}) },
    };
  }
  // A claimed try whose row has gone was settled by someone else meanwhile (the request's own try, which claims nothing):
  // there is nothing left to owe, and writing the row again would owe an erasure that has landed. Recorded as nothing.
  // The two tries may both have run; an erasure is idempotent, so that costs a second redaction and nothing else.
  if (attempt.claimed && !before) return { owed: null, audit: null };
  const reason = attempt.reason.slice(0, OWED_ERASURE_ERROR_MAX) || 'the erasure did not finish';
  const nextAt = deferredTo ?? nextOwedErasureAt(now, attempts);
  const found = [...(actorsOf(before?.actors ?? null).found ?? []), ...(attempt.found ?? [])];
  sql.run(OWED_ERASURE_SQL.owe, ...k, actorsColumn(attempt.actors, found), attempts, nextAt, reason, before?.first_at ?? now);
  const owed = dueOwedErasureOf(sql.one(OWED_ERASURE_SQL.row, ...k)!);
  return { owed, audit: { subjectId: key.subjectId, outcome: 'owed', attempts, nextAt, reason } };
}

/**
 * Claim a due row for one try, so two starters at once (the scheduled pass and the tenant's alarm)
 * try it once between them: the try is counted and `next_at` moves to the rung it would leave the row
 * on, only while the row still holds the `next_at` the starter read. True when this starter has it.
 * A starter that stops after the claim leaves the row as a failed try would: one attempt on, due at
 * that rung, so neither the count nor the time of its last try (`next_at` less the rung, which the
 * one-week alert reads) is lost. The try records itself with `claimed` (`recordOwedErasureIn`), which
 * settles the row or sets the same rung again without counting it twice.
 */
export function claimOwedErasureIn(sql: OwedErasureSql, key: OwedErasureKey, readNextAt: string, until: string): boolean {
  return sql.one(OWED_ERASURE_SQL.claim, until, key.tenantId, key.scopeId, key.subjectId, readNextAt) !== undefined;
}

/** Where a claim leaves a row read with `attempts` tries: the rung its next try would. */
export function owedErasureClaimUntil(now: string, attempts: number): string {
  return nextOwedErasureAt(now, attempts + 1);
}
