/**
 * The row before each provision receipt, as a record of its own (K-70, #3540). The parity reading
 * (`control-plane-api`'s `readReconcileParity`) splits the batched pass's receipts by why the pass wrote
 * them, judged from the row before each on its install: the previous receipt (`markScopeProvisioned`,
 * whose `versionId` is what the install's receipt named until then) or a kill switch's row. It read that
 * row from the admin log, newest first before the receipt, with no `since`; with a window on, a receipt
 * whose previous row is older than the window would read as the install's first.
 *
 * Two records keep it:
 * - `scope_reconcile_marks`, one row per scope: its newest receipt or switch row, with the version the
 *   receipt named and the phase the switch reached. Rows of other actions never touch it, so a receipt's
 *   row before it is what this holds when the receipt is written, however long ago that row was.
 * - `pass_receipt_priors`, one row per receipt the admin log still holds: the row before it, taken when
 *   the receipt is written, from the newer of the scope's mark and the admin log (the log alone for a
 *   receipt written before the record existed, while the log is whole). A receipt older than every admin
 *   row the log still holds is dropped from it, so the record lasts as long as the log's window, and no
 *   longer.
 *
 * The catch-ups are the only writers, run in this order: the priors before the marks (so a receipt's
 * prior is never itself), then the trim. Each takes only rows newer than its record's newest (admin ids
 * are ULIDs in write order), so it moves forward only and costs one row per write. Both adapters run
 * them after every row of their actions in the unit that writes it (`adminRecordCatchUpsOf`), on every
 * start of the directory, and after a restore. A scope's mark stays after the scope is gone, like the
 * scope's own row; it names a version and a phase, no one's data.
 */
import { SWITCH_ACTIONS } from './system-switch-record.js';
import type { SwitchSql } from './system-switch.js';

export const PASS_RECEIPT_RECORDS_DDL = `
  CREATE TABLE IF NOT EXISTS scope_reconcile_marks (
    scope_id    TEXT PRIMARY KEY,
    tenant_id   TEXT NOT NULL,
    admin_id    TEXT NOT NULL,
    action      TEXT NOT NULL,
    version_id  TEXT,
    phase       TEXT
  );
  CREATE INDEX IF NOT EXISTS scope_reconcile_marks_admin ON scope_reconcile_marks (admin_id);
  CREATE TABLE IF NOT EXISTS pass_receipt_priors (
    receipt_admin_id  TEXT PRIMARY KEY,
    tenant_id         TEXT NOT NULL,
    scope_id          TEXT NOT NULL,
    prior_admin_id    TEXT,
    prior_action      TEXT,
    prior_version_id  TEXT,
    prior_phase       TEXT
  );
`;

/** The admin action a provision receipt is written as. */
export const PASS_RECEIPT_ACTION = 'markScopeProvisioned';
/** The actions whose newest row on a scope is the row before its next receipt. */
export const RECONCILE_MARK_ACTIONS = [PASS_RECEIPT_ACTION, ...SWITCH_ACTIONS] as const;

const MARKS = RECONCILE_MARK_ACTIONS.map((a) => `'${a}'`).join(', ');
const text = (path: string, row = '') => `CASE json_type(${row}after, '${path}') WHEN 'text' THEN json_extract(${row}after, '${path}') END`;

export const PASS_RECEIPT_PRIORS_CATCH_UP = `
  INSERT INTO pass_receipt_priors (receipt_admin_id, tenant_id, scope_id, prior_admin_id, prior_action, prior_version_id, prior_phase)
  SELECT r.id, r.tenant_id, r.scope_id,
         CASE WHEN m.scope_id IS NOT NULL THEN m.admin_id ELSE p.id END,
         CASE WHEN m.scope_id IS NOT NULL THEN m.action ELSE p.action END,
         CASE WHEN m.scope_id IS NOT NULL THEN m.version_id ELSE ${text('$.versionId', 'p.')} END,
         CASE WHEN m.scope_id IS NOT NULL THEN m.phase ELSE ${text('$.phase', 'p.')} END
    FROM (
      SELECT x.id, x.tenant_id, x.scope_id,
             (SELECT l.id FROM _substrat_admin_log l
               WHERE l.scope_id = x.scope_id AND l.tenant_id = x.tenant_id AND l.id < x.id AND l.action IN (${MARKS})
               ORDER BY l.id DESC LIMIT 1) AS logged
        FROM _substrat_admin_log x
       WHERE x.action = '${PASS_RECEIPT_ACTION}' AND x.tenant_id IS NOT NULL AND x.scope_id IS NOT NULL
         AND x.id > COALESCE((SELECT MAX(receipt_admin_id) FROM pass_receipt_priors), '')
    ) r
    LEFT JOIN scope_reconcile_marks m
      ON m.scope_id = r.scope_id AND m.tenant_id = r.tenant_id AND m.admin_id < r.id AND (r.logged IS NULL OR m.admin_id > r.logged)
    LEFT JOIN _substrat_admin_log p ON p.id = r.logged
   WHERE true
  ON CONFLICT (receipt_admin_id) DO NOTHING
`;

export const RECONCILE_MARKS_CATCH_UP = `
  INSERT INTO scope_reconcile_marks (scope_id, tenant_id, admin_id, action, version_id, phase)
  SELECT scope_id, tenant_id, id, action, version_id, phase FROM (
    SELECT scope_id, tenant_id, id, action, ${text('$.versionId')} AS version_id, ${text('$.phase')} AS phase,
           ROW_NUMBER() OVER (PARTITION BY scope_id ORDER BY id DESC) AS n
      FROM _substrat_admin_log
     WHERE action IN (${MARKS}) AND tenant_id IS NOT NULL AND scope_id IS NOT NULL
       AND id > COALESCE((SELECT MAX(admin_id) FROM scope_reconcile_marks), '')
  )
   WHERE n = 1
  ON CONFLICT (scope_id) DO UPDATE SET tenant_id = excluded.tenant_id, admin_id = excluded.admin_id, action = excluded.action,
    version_id = excluded.version_id, phase = excluded.phase
   WHERE excluded.admin_id > scope_reconcile_marks.admin_id
`;

export const PASS_RECEIPT_PRIORS_TRIM = `
  DELETE FROM pass_receipt_priors WHERE receipt_admin_id < (SELECT MIN(id) FROM _substrat_admin_log)
`;

/** The row before a receipt on its install. */
export interface ReconcileMark {
  /** The admin row it is. */
  readonly adminId: string;
  /** `markScopeProvisioned`, or one of the kill switch's actions. */
  readonly action: string;
  /** The version a receipt named; null for a switch's row, or a receipt that named none. */
  readonly versionId: string | null;
  /** The phase a switch's row reached; null for a receipt's. */
  readonly phase: string | null;
}

/** What the record holds for one receipt: the row before it, or null when it had none. */
export interface PassReceiptPriorRecord {
  readonly prior: ReconcileMark | null;
}

/** The row before receipt `receiptAdminId` on scope `scopeId` of `tenantId`, or null when no record holds the receipt. */
export function readPassReceiptPrior(db: SwitchSql, tenantId: string, scopeId: string, receiptAdminId: string): PassReceiptPriorRecord | null {
  const [r] = db.all(
    'SELECT prior_admin_id, prior_action, prior_version_id, prior_phase FROM pass_receipt_priors WHERE receipt_admin_id = ? AND tenant_id = ? AND scope_id = ?',
    receiptAdminId,
    tenantId,
    scopeId,
  );
  if (!r) return null;
  if (r['prior_admin_id'] === null) return { prior: null };
  const orNull = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    prior: { adminId: String(r['prior_admin_id']), action: String(r['prior_action']), versionId: orNull(r['prior_version_id']), phase: orNull(r['prior_phase']) },
  };
}
