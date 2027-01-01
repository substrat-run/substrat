/**
 * An erasure at a master reaches every dependent (K-63, #3624).
 *
 * A dependent, an app that takes its people from another app of the tenant (its master), keeps a
 * row per login (the issuer's `sub`, bound to the person's principal) and a row of the roles it
 * seated for the person. Those rows are the dependent's DOOR's, not module code's, so no module
 * erasure reaches them: the platform does. When the master's scope erases a subject, the platform
 * asks the door of every dependent scope of the tenant to remove that person's rows.
 *
 * The person's id at the master IS their principal at a dependent (K-63), and the master erases
 * them under that id, so the subject id erased is the principal asked about.
 *
 * **Delivery is durable and retried, and an outcome is never guessed.** Every dependent is held as
 * owed BEFORE the master's erasure runs (`holdDependents`), so nothing that fails afterwards can
 * leave one unrecorded. Each is then asked once, inline, and its outcome goes on the erasure's receipt. One that did not answer is
 * `outstanding`: it is kept in the platform's ledger (`_substrat_dependent_erasures`, one row per
 * erased subject and dependent scope still owed) and asked again by the scheduled pass, later each
 * time and at least daily, until it answers. A row leaves the ledger only when the door answered.
 * The ledger holds only what is owed, so it does not grow with erasures that landed.
 *
 * Every attempt, inline or retried, writes an `eraseAtDependents` admin row with its outcomes, so
 * the log shows when an outstanding dependent was finally reached.
 */
import { personErasure, substratError, type DependentErasure, type OwedDependentErasure, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';

/** The ledger table, in the directory (both adapters run {@link DEPENDENT_ERASURES_DDL}). */
export const DEPENDENT_ERASURES_TABLE = '_substrat_dependent_erasures';

/** The ledger: one row per (tenant, erased subject, dependent scope) still owed an erasure. */
export const DEPENDENT_ERASURES_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_dependent_erasures (
    tenant_id  TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    scope_id   TEXT NOT NULL,
    vertical   TEXT NOT NULL,
    attempts   INTEGER NOT NULL,
    next_at    TEXT NOT NULL,
    last_error TEXT NOT NULL,
    first_at   TEXT NOT NULL,
    PRIMARY KEY (tenant_id, subject_id, scope_id)
  );
  CREATE INDEX IF NOT EXISTS _substrat_dependent_erasures_due ON _substrat_dependent_erasures (next_at);
`;

/**
 * A ledger of owed erasures: a table of rows keyed by `key`, each carrying `carried` beside the
 * columns every ledger has (`attempts`, `next_at`, `last_error`, `first_at`), with an index on
 * `next_at`. The dependents' ledger is one; the subject erasures the platform owes
 * (`owed-erasure.ts`) are the other. Both are written, retried and settled by the same statements.
 */
export interface OwedLedger {
  table: string;
  key: readonly string[];
  carried: readonly string[];
}

/** The statements of one ledger, each taking its parameters in the order the comment names. */
export interface OwedLedgerSql {
  /** Keep (or move on) an owed erasure: key, carried, attempts, next_at, last_error, first_at. */
  owe: string;
  /**
   * Hold an erasure as owed before anything is erased, so it is found by the scheduled pass whatever
   * happens after: key, carried, next_at, first_at. Zero attempts. A row already owed keeps its
   * attempts and its next try.
   */
  hold: string;
  /** Settle an owed erasure that answered: key. */
  settle: string;
  /** The owed erasures due at `now`, oldest due first: now, limit. */
  due: string;
  /**
   * One tenant's owed erasures due at `now`, oldest due first: tenant, now, limit. Read on the key's
   * tenant prefix, so it needs no index of its own. With a `now` far ahead it answers the earliest.
   */
  dueOf: string;
  /** One owed erasure: key. */
  row: string;
  /**
   * Claim a due row for one try: count the try (`attempts + 1`) and move its `next_at` to that try's
   * rung, only while it still holds the `next_at` the starter read. Answers the row when claimed,
   * nothing when another starter (or a request's own try) moved it first: until, key, next_at read.
   * The try's own record must know it was claimed, or it counts the try twice.
   */
  claim: string;
}

/** The statements of `ledger`. */
export function owedLedgerSql(ledger: OwedLedger): OwedLedgerSql {
  const columns = [...ledger.key, ...ledger.carried, 'attempts', 'next_at', 'last_error', 'first_at'];
  const keyList = ledger.key.join(', ');
  const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
  const fields = ledger.key.length + ledger.carried.length;
  const keyed = ledger.key.map((k) => `${k} = ?`).join(' AND ');
  return {
    owe: `INSERT INTO ${ledger.table}
  (${columns.join(', ')}) VALUES (${marks(columns.length)})
  ON CONFLICT (${keyList}) DO UPDATE SET
    ${[...ledger.carried, 'attempts', 'next_at', 'last_error'].map((c) => `${c} = excluded.${c}`).join(', ')}`,
    hold: `INSERT INTO ${ledger.table}
  (${columns.join(', ')}) VALUES (${marks(fields)}, 0, ?, 'not asked yet', ?)
  ON CONFLICT (${keyList}) DO NOTHING`,
    settle: `DELETE FROM ${ledger.table} WHERE ${keyed}`,
    due: `SELECT ${columns.join(', ')}
  FROM ${ledger.table} WHERE next_at <= ? ORDER BY next_at, ${keyList} LIMIT ?`,
    dueOf: `SELECT ${columns.join(', ')}
  FROM ${ledger.table} WHERE tenant_id = ? AND next_at <= ? ORDER BY next_at, ${keyList} LIMIT ?`,
    row: `SELECT ${columns.join(', ')} FROM ${ledger.table} WHERE ${keyed}`,
    claim: `UPDATE ${ledger.table} SET next_at = ?, attempts = attempts + 1 WHERE ${keyed} AND next_at = ? RETURNING ${keyList}`,
  };
}

/** The dependents' ledger: tenant, erased subject, dependent scope; the dependent's app beside it. */
export const DEPENDENT_ERASURES_LEDGER: OwedLedger = {
  table: DEPENDENT_ERASURES_TABLE,
  key: ['tenant_id', 'subject_id', 'scope_id'],
  carried: ['vertical'],
};
const DEPENDENT_SQL = owedLedgerSql(DEPENDENT_ERASURES_LEDGER);

/** Keep (or move on) an owed erasure: tenant, subject, scope, vertical, attempts, next_at, last_error, first_at. */
export const DEPENDENT_ERASURE_OWE_SQL = DEPENDENT_SQL.owe;

/**
 * Hold an erasure as owed before anything is erased, so it is found by the scheduled pass whatever
 * happens after: tenant, subject, scope, vertical, next_at, first_at (now). Zero attempts. A row
 * already owed keeps its attempts and its next try. `next_at` is the first retry's rung
 * (`nextDependentErasureAt(now, 1)`), not now: the request asks the door itself straight after, and a
 * row due at once would let the pass or the tenant's alarm claim it and ask the same door beside it.
 */
export const DEPENDENT_ERASURE_HOLD_SQL = DEPENDENT_SQL.hold;

/** Settle an owed erasure the door answered: tenant, subject, scope. */
export const DEPENDENT_ERASURE_SETTLE_SQL = DEPENDENT_SQL.settle;

/** The owed erasures due at `now`, oldest due first: now, limit. */
export const DEPENDENT_ERASURE_DUE_SQL = DEPENDENT_SQL.due;

/**
 * One tenant's owed erasures due at `now`, oldest due first: tenant, now, limit. With a `now` far ahead it
 * answers the tenant's earliest (its alarm's `erasures` item, K-69).
 */
export const DEPENDENT_ERASURE_DUE_OF_SQL = DEPENDENT_SQL.dueOf;

/**
 * Claim a due row for one try, so two starters at once (the scheduled pass and the tenant's alarm) ask its
 * door once: until, tenant, subject, scope, next_at read. Answers the key when claimed. The try's own record
 * writes its attempts from the count read (`reachDependents`), so the claim's `attempts + 1` and the record
 * agree, and the try is counted once.
 */
export const DEPENDENT_ERASURE_CLAIM_SQL = DEPENDENT_SQL.claim;

/** The dependents a tenant is owed, oldest first: tenant. */
export const DEPENDENT_ERASURE_LIST_SQL = `SELECT tenant_id, subject_id, scope_id, vertical, attempts, next_at, last_error, first_at
  FROM ${DEPENDENT_ERASURES_TABLE} WHERE tenant_id = ? ORDER BY first_at, subject_id, scope_id`;

/** The first retry, and how the wait grows: doubled per attempt, from the scheduled pass's own period. */
export const DEPENDENT_ERASURE_RETRY_MS = 15 * 60_000;
/** The longest wait between two attempts. An owed erasure is never given up on. */
export const DEPENDENT_ERASURE_RETRY_MAX_MS = 24 * 60 * 60_000;
/** How many owed erasures one scheduled pass asks about, at most. */
export const DEPENDENT_ERASURE_PASS_MAX = 50;
/** An error's reason is kept to this many characters on a receipt and in the ledger. */
export const OWED_ERASURE_ERROR_MAX = 300;
const ERROR_MAX = OWED_ERASURE_ERROR_MAX;

/** When an erasure owed after `attempts` tries is next asked about. */
export function nextDependentErasureAt(now: string, attempts: number): string {
  const wait = Math.min(DEPENDENT_ERASURE_RETRY_MS * 2 ** Math.max(attempts - 1, 0), DEPENDENT_ERASURE_RETRY_MAX_MS);
  return new Date(Date.parse(now) + wait).toISOString();
}

/** Where a claim leaves a row read with `attempts` tries: the rung its next try would. */
export function dependentErasureClaimUntil(now: string, attempts: number): string {
  return nextDependentErasureAt(now, attempts + 1);
}

/** A dependent scope: an app of the tenant that takes its people from the erased person's master. */
export interface DependentScope {
  vertical: string;
  scopeId: ScopeId;
  /** The app it takes its people from, when it is further down the chain than the erased app's own dependents. */
  via?: string;
}

/**
 * Ask one dependent scope's door to remove a person's login and seat rows, and answer what it
 * removed (`personErasure`). A throw, or an answer that is not one, is the dependent not reached.
 */
export type ErasePersonAt = (dependent: DependentScope, principal: string) => Promise<unknown>;

const reasonOf = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  return (text || 'the dependent did not answer').slice(0, ERROR_MAX);
};

/**
 * Hold each dependent as owed, BEFORE the master's erasure runs. Whatever fails after this (the
 * master's erasure, a door, the write of the outcomes, the worker itself), the scheduled pass finds
 * every dependent due and asks it. Refuses (`unavailable`) on a host without the ledger, before
 * anything is erased, so no dependent can be left owed with no record of it.
 */
export async function holdDependents(input: {
  admin: Pick<HostAdmin, 'holdDependentErasures'>;
  actor: PlatformActorId;
  tenantId: TenantId;
  subjectId: string;
  dependents: readonly DependentScope[];
}): Promise<void> {
  if (input.dependents.length === 0) return;
  if (!input.admin.holdDependentErasures) {
    throw substratError('unavailable', 'this host cannot keep an erasure owed to a dependent, so nothing was erased');
  }
  await input.admin.holdDependentErasures(input.actor, input.tenantId, input.subjectId, input.dependents);
}

/**
 * Ask each dependent to erase the subject, record the outcomes in the ledger and the admin log, and
 * answer them for the receipt. `attempts` on a dependent is the tries it already had (a retry's);
 * absent, this is its first.
 *
 * Refuses (`unavailable`), after asking, when the host cannot keep what is owed: an outcome that is
 * not kept could be reported as done by nobody and retried by nobody.
 */
export async function reachDependents(input: {
  admin: Pick<HostAdmin, 'recordDependentErasures'>;
  actor: PlatformActorId;
  tenantId: TenantId;
  subjectId: string;
  dependents: readonly (DependentScope & { attempts?: number })[];
  erase: ErasePersonAt;
}): Promise<DependentErasure[]> {
  if (input.dependents.length === 0) return [];
  const outcomes: DependentErasure[] = [];
  for (const dependent of input.dependents) {
    const attempts = (dependent.attempts ?? 0) + 1;
    const at = { vertical: dependent.vertical, scopeId: dependent.scopeId, ...(dependent.via === undefined ? {} : { via: dependent.via }) };
    try {
      const removed = personErasure.parse(await input.erase(at, input.subjectId));
      outcomes.push({
        ...at,
        outcome: 'erased',
        logins: removed.logins,
        seats: removed.seats,
        ...(removed.profiles === undefined ? {} : { profiles: removed.profiles }),
        attempts,
      });
    } catch (error) {
      outcomes.push({ ...at, outcome: 'outstanding', attempts, error: reasonOf(error) });
    }
  }
  if (!input.admin.recordDependentErasures) {
    throw substratError('unavailable', 'this host cannot keep an erasure owed to a dependent, so none is reported');
  }
  await input.admin.recordDependentErasures(input.actor, input.tenantId, input.subjectId, outcomes);
  return outcomes;
}

/**
 * The scheduled pass's half, and the tenant alarm's (K-69): ask again about the owed erasures due now, at most
 * `limit` (or the rows `due` the caller read, one tenant's for its alarm), grouped by erased subject so each
 * group is one admin row. Answers how many were reached and how many are still owed. A host without the
 * ledger has nothing owed.
 *
 * Two starters run it, so each row is claimed before its door is asked (`claimDependentErasure`): a row
 * another starter, or a request's own try, has moved since it was read is left to that one and counted
 * nowhere. A host without claims asks it unclaimed, as before. A claim that throws leaves that row for a
 * later run; the rest are still asked, and one door that is down holds up no other (`reachDependents`).
 */
export async function retryOwedDependentErasures(input: {
  admin: Pick<HostAdmin, 'recordDependentErasures' | 'dueDependentErasures' | 'claimDependentErasure'>;
  actor: PlatformActorId;
  now: string;
  limit?: number;
  due?: readonly OwedDependentErasure[];
  erase: (owed: OwedDependentErasure, principal: string) => Promise<unknown>;
}): Promise<{ erased: number; outstanding: number }> {
  const tally = { erased: 0, outstanding: 0 };
  if (!input.due && !input.admin.dueDependentErasures) return tally;
  const due = input.due ?? await input.admin.dueDependentErasures!(input.actor, input.now, input.limit ?? DEPENDENT_ERASURE_PASS_MAX);
  const claim = input.admin.claimDependentErasure;
  const groups = new Map<string, OwedDependentErasure[]>();
  for (const owed of due) {
    if (claim && owed.nextAt !== undefined) {
      try {
        const mine = await claim(input.actor, owed.tenantId, owed.subjectId, owed.scopeId, owed.nextAt, dependentErasureClaimUntil(input.now, owed.attempts));
        if (!mine) continue;
      } catch {
        // Not claimed and not asked: the row keeps its next try, so a later run asks it. Counted as still owed.
        tally.outstanding += 1;
        continue;
      }
    }
    const key = `${owed.tenantId}\u0000${owed.subjectId}`;
    groups.set(key, [...(groups.get(key) ?? []), owed]);
  }
  for (const owed of groups.values()) {
    const byScope = new Map(owed.map((o) => [o.scopeId as string, o]));
    const outcomes = await reachDependents({
      admin: input.admin,
      actor: input.actor,
      tenantId: owed[0]!.tenantId,
      subjectId: owed[0]!.subjectId,
      dependents: owed.map((o) => ({ vertical: o.vertical, scopeId: o.scopeId, attempts: o.attempts })),
      erase: (dependent, principal) => input.erase(byScope.get(dependent.scopeId)!, principal),
    });
    for (const o of outcomes) tally[o.outcome] += 1;
  }
  return tally;
}
