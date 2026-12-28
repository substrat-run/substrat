/**
 * A tenant's kill-switch records and its owed work, as the units both stores run: the one directory
 * (`ControlPlaneDO`) and, for a tenant whose directory reads are cut over (K-68 step 3e,
 * `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The thirteenth family:
 * - the position each schedule (`_substrat_system_switches`, #1674) and peer (`_substrat_peer_switches`,
 *   #2029) was last switched to on each scope, and the subjects owed a re-assert (`_substrat_switch_owed`,
 *   #2045), by the kernel's own rules (`system-switch-record.ts`);
 * - the erasures owed to a master's dependents (`_substrat_dependent_erasures`, K-63, #3624).
 *
 * A switch call's record, its owed mark and the scope's cleared receipt are one transaction in whichever
 * store holds them (#2045). The scopes are the object's before this family is (the ninth), so there they
 * always are.
 */
import {
  clearSwitchOwed,
  DEPENDENT_ERASURE_CLAIM_SQL,
  DEPENDENT_ERASURE_HOLD_SQL,
  DEPENDENT_ERASURE_OWE_SQL,
  DEPENDENT_ERASURE_SETTLE_SQL,
  forgetSwitchesOf,
  listSystemSwitchRecords,
  markSwitchOwed,
  nextDependentErasureAt,
  recordSwitchedOff,
  recordSwitchedOn,
  recordWriteSuperseded,
  restoreSwitchRecord,
  scopesSwitchedOffFor,
  SWITCH_KINDS,
  switchesOwedOf,
  switchesTableOf,
  switchRecordsOf,
  switchedOffByOf,
  switchRecordStatesOf,
  type SwitchKind,
  type SwitchRecordPrior,
  type SwitchRecordWrite,
  type SwitchSql,
  type SystemSwitchRecordFilter,
  type SystemSwitchRecordRow,
} from '@substrat-run/kernel';
import type { DependentErasure } from '@substrat-run/contracts';

export const SWITCH_OWED = '_substrat_switch_owed';
export const DEPENDENT_ERASURES = '_substrat_dependent_erasures';

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface SwitchAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL, its admin log, and the keys it wrote. */
export interface SwitchStore {
  sql: SqlStorage;
  admin(entry: SwitchAdminEntry): void;
  touched?(table: string, key: readonly string[]): void;
}

const switchSqlOf = (sql: SqlStorage): SwitchSql => ({
  all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
  run: (q, ...params) => {
    sql.exec(q, ...params);
  },
});

/** One subject's switch on one scope, as a call names it. */
export interface SwitchSubject {
  kind: SwitchKind;
  tenantId: string;
  scopeId: string;
  key: string;
}

const touchedRecord = (store: SwitchStore, s: SwitchSubject): void => store.touched?.(switchesTableOf(s.kind), [s.tenantId, s.scopeId, s.key]);
const touchedOwed = (store: SwitchStore, s: SwitchSubject): void => store.touched?.(SWITCH_OWED, [s.tenantId, s.scopeId, s.kind, s.key]);
const owes = (store: SwitchStore, s: SwitchSubject): boolean =>
  store.sql.exec(`SELECT 1 FROM ${SWITCH_OWED} WHERE tenant_id = ? AND scope_id = ? AND kind = ? AND subject = ?`, s.tenantId, s.scopeId, s.kind, s.key).toArray().length > 0;

// -- the kill switches' record (#1674, #2029) -----------------------------------

/**
 * #2045 (Codex r3): a switch call's record write is also its write-ahead intent: the record, the
 * subject's owed mark under this call's id, and the scope's reconcile receipt cleared
 * (`clearReceipt`), so the sweep reconciles it and its re-assert settles the mark. A write a newer
 * call's row refuses writes nothing at all. Answers the row as it was.
 */
export function writeSwitchIntentIn(store: SwitchStore, row: SwitchRecordWrite, to: 'on' | 'off', clearReceipt: (scopeId: string) => void): SwitchRecordPrior {
  const db = switchSqlOf(store.sql);
  const prior = to === 'on' ? recordSwitchedOn(db, row) : recordSwitchedOff(db, row);
  if (recordWriteSuperseded(prior, row)) return prior;
  touchedRecord(store, row);
  markSwitchOwed(db, row.kind, row.tenantId, row.scopeId, row.key, row.operationId);
  touchedOwed(store, row);
  clearReceipt(row.scopeId);
  return prior;
}

/** #2045: the scope confirmed a move of this subject under `fence` (`clearSwitchOwed`). */
export function clearSwitchOwedIn(store: SwitchStore, s: SwitchSubject, fence: string): void {
  if (!owes(store, s)) return;
  clearSwitchOwed(switchSqlOf(store.sql), s.kind, s.tenantId, s.scopeId, s.key, fence);
  touchedOwed(store, s);
}

/** Put a row back as the call's record write found it; with `clearOwed`, the call's own mark goes too. */
export function restoreSwitchRecordIn(store: SwitchStore, call: SwitchSubject & { operationId: string }, prior: SwitchRecordPrior, clearOwed: boolean): void {
  restoreSwitchRecord(switchSqlOf(store.sql), call, prior);
  touchedRecord(store, call);
  if (clearOwed) clearSwitchOwedIn(store, call, call.operationId);
}

/** Forget one scope's switch records and owed marks: its row is reaped or removed. */
export function forgetSwitchesIn(store: Pick<SwitchStore, 'sql' | 'touched'>, scopeId: string): void {
  if (store.touched) {
    for (const kind of SWITCH_KINDS) {
      const subject = kind === 'system' ? 'module_id' : 'vertical';
      const rows = store.sql.exec(`SELECT tenant_id, ${subject} AS subject FROM ${switchesTableOf(kind)} WHERE scope_id = ?`, scopeId).toArray();
      for (const r of rows) store.touched(switchesTableOf(kind), [String(r['tenant_id']), scopeId, String(r['subject'])]);
    }
    for (const r of store.sql.exec(`SELECT tenant_id, kind, subject FROM ${SWITCH_OWED} WHERE scope_id = ?`, scopeId).toArray()) {
      store.touched(SWITCH_OWED, [String(r['tenant_id']), scopeId, String(r['kind']), String(r['subject'])]);
    }
  }
  forgetSwitchesOf(switchSqlOf(store.sql), scopeId);
}

// -- the erasures owed to a master's dependents (K-63, #3624) ---------------------

/** What an erasure did at a master's dependents: an `erased` one leaves the ledger, another is kept with its next try. */
export function recordDependentErasuresIn(store: SwitchStore, tenantId: string, subjectId: string, outcomes: readonly DependentErasure[], at: string): void {
  for (const o of outcomes) {
    if (o.outcome === 'erased') {
      store.sql.exec(DEPENDENT_ERASURE_SETTLE_SQL, tenantId, subjectId, o.scopeId);
    } else {
      store.sql.exec(DEPENDENT_ERASURE_OWE_SQL, tenantId, subjectId, o.scopeId, o.vertical, o.attempts, nextDependentErasureAt(at, o.attempts), o.error, at);
    }
    store.touched?.(DEPENDENT_ERASURES, [tenantId, subjectId, o.scopeId]);
  }
}

/** Hold each dependent as owed, before the master's erasure runs. A row already owed is kept. */
export function holdDependentErasuresIn(store: SwitchStore, tenantId: string, subjectId: string, dependents: readonly { vertical: string; scopeId: string }[], now: string): void {
  for (const d of dependents) {
    store.sql.exec(DEPENDENT_ERASURE_HOLD_SQL, tenantId, subjectId, d.scopeId, d.vertical, nextDependentErasureAt(now, 1), now);
    store.touched?.(DEPENDENT_ERASURES, [tenantId, subjectId, d.scopeId]);
  }
}

/**
 * Claim a due owed dependent erasure for one try (K-69): its next try moves to `until` and its attempts on by
 * one, only while it still holds the `next_at` the starter read. Run where the tenant's ledger is written, so
 * the copy the due read came from follows it.
 */
export function claimDependentErasureIn(store: SwitchStore, tenantId: string, subjectId: string, scopeId: string, readNextAt: string, until: string): boolean {
  const claimed = store.sql.exec(DEPENDENT_ERASURE_CLAIM_SQL, until, tenantId, subjectId, scopeId, readNextAt).toArray().length > 0;
  if (claimed) store.touched?.(DEPENDENT_ERASURES, [tenantId, subjectId, scopeId]);
  return claimed;
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/** One unit of the thirteenth family, as the directory hands it to a cut-over tenant's object. */
export type SwitchOp =
  | { kind: 'intent'; row: SwitchRecordWrite; to: 'on' | 'off' }
  | { kind: 'restore'; call: SwitchSubject & { operationId: string }; prior: SwitchRecordPrior; clearOwed: boolean }
  | { kind: 'clearOwed'; subject: SwitchSubject; fence: string }
  | { kind: 'erasures'; subjectId: string; outcomes: DependentErasure[]; audit: SwitchAdminEntry & { at: string } }
  | { kind: 'holdErasures'; subjectId: string; dependents: { vertical: string; scopeId: string }[]; now: string }
  | { kind: 'claimErasure'; subjectId: string; scopeId: string; readNextAt: string; until: string };

/** `claimed` answers a `claimErasure`; an object that predates it answers none. */
export type SwitchOpResult = { prior: SwitchRecordPrior; claimed?: boolean };

const sameTenant = (tenantId: string, named: string): void => {
  if (named !== tenantId) throw new Error(`a switch of ${named} is not ${tenantId}'s`);
};

/** Run one op in the caller's transaction. */
export function runSwitchOp(store: SwitchStore, tenantId: string, op: SwitchOp, clearReceipt: (scopeId: string) => void): SwitchOpResult {
  switch (op.kind) {
    case 'intent':
      sameTenant(tenantId, op.row.tenantId);
      return { prior: writeSwitchIntentIn(store, op.row, op.to, clearReceipt) };
    case 'restore':
      sameTenant(tenantId, op.call.tenantId);
      restoreSwitchRecordIn(store, op.call, op.prior, op.clearOwed);
      return { prior: null };
    case 'clearOwed':
      sameTenant(tenantId, op.subject.tenantId);
      clearSwitchOwedIn(store, op.subject, op.fence);
      return { prior: null };
    case 'erasures':
      recordDependentErasuresIn(store, tenantId, op.subjectId, op.outcomes, op.audit.at);
      store.admin(op.audit);
      return { prior: null };
    case 'holdErasures':
      holdDependentErasuresIn(store, tenantId, op.subjectId, op.dependents, op.now);
      return { prior: null };
    case 'claimErasure':
      return { prior: null, claimed: claimDependentErasureIn(store, tenantId, op.subjectId, op.scopeId, op.readNextAt, op.until) };
    default:
      throw new Error(`unknown switch op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads, as the directory asks a cut-over tenant's object. */
export type SwitchRead =
  | { kind: 'records'; switchKind: SwitchKind; scopeId: string }
  | { kind: 'switchedOffBy'; switchKind: SwitchKind; scopeId: string }
  | { kind: 'states'; switchKind: SwitchKind; scopeId: string }
  | { kind: 'owed'; switchKind: SwitchKind; scopeId: string }
  | { kind: 'list'; filter: SystemSwitchRecordFilter }
  | { kind: 'switchedOffFor'; moduleId: string };

export type SwitchReadResult =
  | [string, 'on' | 'off'][]
  | [string, { actor: string; reason: string; at: string }][]
  | [string, { position: 'on' | 'off'; fence: string }][]
  | [string, string][]
  | SystemSwitchRecordRow[]
  | string[];

export function runSwitchRead(sql: SqlStorage, tenantId: string, q: SwitchRead): SwitchReadResult {
  const db = switchSqlOf(sql);
  switch (q.kind) {
    case 'records':
      return [...switchRecordsOf(db, q.switchKind, tenantId, q.scopeId)];
    case 'switchedOffBy':
      return [...switchedOffByOf(db, q.switchKind, tenantId, q.scopeId)];
    case 'states':
      return [...switchRecordStatesOf(db, q.switchKind, tenantId, q.scopeId)];
    case 'owed':
      return [...switchesOwedOf(db, q.switchKind, tenantId, q.scopeId)];
    case 'list':
      return listSystemSwitchRecords(db, { ...q.filter, tenantId: tenantId as SystemSwitchRecordFilter['tenantId'] });
    case 'switchedOffFor':
      return scopesSwitchedOffFor(db, tenantId, q.moduleId);
    default:
      throw new Error(`unknown switch read ${(q as { kind: string }).kind}`);
  }
}
