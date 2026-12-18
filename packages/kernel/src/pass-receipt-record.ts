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
 * The statements below are the only writers. After every row of their actions, in the unit that writes
 * it (`adminRecordCatchUpsOf`), an adapter takes the row just written, the log's newest by rowid: a
 * receipt's prior ({@link PASS_RECEIPT_PRIOR_NEWEST}), then the receipt after it on its scope that it
 * now comes before ({@link PASS_RECEIPT_RELINK_NEWEST}), then the scope's mark
 * ({@link RECONCILE_MARK_NEWEST}), then the trim; each touches one scope's rows, through an index. On
 * every start of the directory and after a restore it runs the whole counterpart of each instead
 * ({@link PASS_RECEIPT_PRIORS_CATCH_UP}, {@link PASS_RECEIPT_RELINK}, {@link RECONCILE_MARKS_CATCH_UP}),
 * which reads every receipt and mark row the log holds. All of them move a record only forward, by id.
 *
 * None selects by "newer than the newest id the record holds". "Before" is by id, as the log read it,
 * but an admin id is a ULID from the clock of whatever wrote it, and on the hosted adapter a row can
 * reach this log after rows with newer ids: an audit a cut-over tenant object owes the log, a kill
 * switch's row among them, is replayed later with the id it was written with. Such a row is skipped by
 * no statement here: it moves its own scope's mark if it is the newest there, becomes the prior of the
 * receipt it comes just before if that one is recorded already, and takes its own prior if it is a
 * receipt. Seeding the admin id mint from the log's newest id would not do it instead: the replay
 * recognises an owed audit by its id, so the row cannot be given a new one.
 *
 * A scope's mark stays after the scope is gone, like the scope's own row; it names a version and a
 * phase, no one's data.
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
  CREATE INDEX IF NOT EXISTS pass_receipt_priors_scope ON pass_receipt_priors (scope_id, tenant_id, receipt_admin_id);
`;

/** The admin action a provision receipt is written as. */
export const PASS_RECEIPT_ACTION = 'markScopeProvisioned';
/** The actions whose newest row on a scope is the row before its next receipt. */
export const RECONCILE_MARK_ACTIONS = [PASS_RECEIPT_ACTION, ...SWITCH_ACTIONS] as const;

const MARKS = RECONCILE_MARK_ACTIONS.map((a) => `'${a}'`).join(', ');
const text = (path: string, row = '') => `CASE json_type(${row}after, '${path}') WHEN 'text' THEN json_extract(${row}after, '${path}') END`;

/** The log's newest row by rowid: the row the unit just wrote. */
const NEWEST_ROW = `(SELECT MAX(rowid) FROM _substrat_admin_log)`;

/** Receipts' priors, for the receipts `which` selects from the log as `x` that the record lacks. */
const priorsOf = (which: string) => `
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
       WHERE ${which} AND x.action = '${PASS_RECEIPT_ACTION}' AND x.tenant_id IS NOT NULL AND x.scope_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM pass_receipt_priors k WHERE k.receipt_admin_id = x.id)
    ) r
    LEFT JOIN scope_reconcile_marks m
      ON m.scope_id = r.scope_id AND m.tenant_id = r.tenant_id AND m.admin_id < r.id AND (r.logged IS NULL OR m.admin_id > r.logged)
    LEFT JOIN _substrat_admin_log p ON p.id = r.logged
   WHERE true
  ON CONFLICT (receipt_admin_id) DO NOTHING
`;

/** A start's and a restore's: the prior of every receipt the log holds that the record lacks. */
export const PASS_RECEIPT_PRIORS_CATCH_UP = priorsOf('true');

/** In the unit: the prior of the row just written, when it is a receipt. */
export const PASS_RECEIPT_PRIOR_NEWEST = priorsOf(`x.rowid = ${NEWEST_ROW}`);

/**
 * In the unit: the receipt the row just written comes before on its scope, by id, takes it as its prior
 * when its own is older. Only a row that reached the log after a receipt with a newer id finds one: the
 * receipt after it has its own receipt or a newer row as its prior.
 */
export const PASS_RECEIPT_RELINK_NEWEST = `
  UPDATE pass_receipt_priors
     SET (prior_admin_id, prior_action, prior_version_id, prior_phase) =
         (SELECT n.id, n.action, ${text('$.versionId', 'n.')}, ${text('$.phase', 'n.')} FROM _substrat_admin_log n WHERE n.rowid = ${NEWEST_ROW})
   WHERE (scope_id, tenant_id) = (SELECT n.scope_id, n.tenant_id FROM _substrat_admin_log n WHERE n.rowid = ${NEWEST_ROW} AND n.action IN (${MARKS}))
     AND receipt_admin_id > (SELECT n.id FROM _substrat_admin_log n WHERE n.rowid = ${NEWEST_ROW})
     AND COALESCE(prior_admin_id, '') < (SELECT n.id FROM _substrat_admin_log n WHERE n.rowid = ${NEWEST_ROW})
`;

/**
 * A start's and a restore's: every recorded receipt whose newest receipt or switch row before it in the
 * log is newer than the prior it holds takes that row instead.
 */
export const PASS_RECEIPT_RELINK = `
  UPDATE pass_receipt_priors
     SET (prior_admin_id, prior_action, prior_version_id, prior_phase) =
         (SELECT l.id, l.action, ${text('$.versionId', 'l.')}, ${text('$.phase', 'l.')} FROM _substrat_admin_log l
           WHERE l.scope_id = pass_receipt_priors.scope_id AND l.tenant_id = pass_receipt_priors.tenant_id
             AND l.id < pass_receipt_priors.receipt_admin_id AND l.action IN (${MARKS})
           ORDER BY l.id DESC LIMIT 1)
   WHERE COALESCE(prior_admin_id, '') < (SELECT l.id FROM _substrat_admin_log l
           WHERE l.scope_id = pass_receipt_priors.scope_id AND l.tenant_id = pass_receipt_priors.tenant_id
             AND l.id < pass_receipt_priors.receipt_admin_id AND l.action IN (${MARKS})
           ORDER BY l.id DESC LIMIT 1)
`;

/** Each scope's mark, from the receipt and switch rows `which` selects from the log, when newer by id. */
const marksOf = (which: string) => `
  INSERT INTO scope_reconcile_marks (scope_id, tenant_id, admin_id, action, version_id, phase)
  SELECT scope_id, tenant_id, id, action, version_id, phase FROM (
    SELECT scope_id, tenant_id, id, action, ${text('$.versionId')} AS version_id, ${text('$.phase')} AS phase,
           ROW_NUMBER() OVER (PARTITION BY scope_id ORDER BY id DESC) AS n
      FROM _substrat_admin_log
     WHERE ${which} AND action IN (${MARKS}) AND tenant_id IS NOT NULL AND scope_id IS NOT NULL
  )
   WHERE n = 1
  ON CONFLICT (scope_id) DO UPDATE SET tenant_id = excluded.tenant_id, admin_id = excluded.admin_id, action = excluded.action,
    version_id = excluded.version_id, phase = excluded.phase
   WHERE excluded.admin_id > scope_reconcile_marks.admin_id
`;

/** A start's and a restore's: every scope's newest receipt or switch row the log holds. */
export const RECONCILE_MARKS_CATCH_UP = marksOf('true');

/** In the unit: the row just written, as its scope's mark when it is newer by id. */
export const RECONCILE_MARK_NEWEST = marksOf(`rowid = ${NEWEST_ROW}`);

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
