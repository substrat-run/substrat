/**
 * A scope's studio admission, as a record of its own (D-94, K-70): the newest `admitStudioBuilder` row
 * naming the scope. A reap reads it (`control-plane-api`'s `reapedWorkspaceOf`) to know whether the
 * scope has a studio workspace to delete with it. It read the admin log for that, which may keep only a
 * window (K-70): a scope admitted before the window would then be reaped with its workspace left behind.
 *
 * Two statements write it, and each replaces a record only with a NEWER one (admin ids are ULIDs in
 * write order), so neither moves a record back. `STUDIO_ADMISSION_CATCH_UP_NEWEST` follows each
 * `admitStudioBuilder` row in the unit that writes it (`adminRecordCatchUpsOf`): it takes only the row
 * just written, the log's last inserted (by rowid, never by id: an id minted after a restart whose clock
 * reads behind can sort below an older one), so an admission costs one lookup however many came before
 * it (the studio asks again every few minutes per builder).
 * `STUDIO_ADMISSION_CATCH_UP` takes the newest admission row of every scope the directory still holds,
 * and runs on every start of the directory and after a restore (`ALL_ADMIN_RECORD_CATCH_UPS`), which
 * is what catches up rows written by code from before the record. A record goes when its scope is reaped (its workspace went first) or its row is deleted (the
 * triggers below), and the join on `scopes` keeps a catch-up from bringing back the record of a scope
 * that is reaped or gone: the table holds the scopes a reap may still ask about, no more.
 */
import type { SwitchSql } from './system-switch.js';

export const SCOPE_STUDIO_ADMISSIONS_DDL = `
  CREATE TABLE IF NOT EXISTS scope_studio_admissions (
    scope_id   TEXT PRIMARY KEY,
    tenant_id  TEXT NOT NULL,
    admin_id   TEXT NOT NULL,
    at         TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS scope_studio_admissions_tenant ON scope_studio_admissions (tenant_id);
  CREATE TRIGGER IF NOT EXISTS scope_studio_admissions_gone AFTER DELETE ON scopes
  BEGIN
    DELETE FROM scope_studio_admissions WHERE scope_id = OLD.scope_id;
  END;
  CREATE TRIGGER IF NOT EXISTS scope_studio_admissions_reaped AFTER UPDATE OF status ON scopes
  WHEN NEW.status = 'reaped'
  BEGIN
    DELETE FROM scope_studio_admissions WHERE scope_id = NEW.scope_id;
  END;
`;

/** The admin action a studio admission is written as. */
export const STUDIO_ADMISSION_ACTION = 'admitStudioBuilder';

export const STUDIO_ADMISSION_CATCH_UP = `
  INSERT INTO scope_studio_admissions (scope_id, tenant_id, admin_id, at)
  SELECT a.scope_id, a.tenant_id, a.id, a.at FROM (
    SELECT scope_id, tenant_id, id, at, ROW_NUMBER() OVER (PARTITION BY scope_id ORDER BY id DESC) AS n
      FROM _substrat_admin_log
     WHERE action = '${STUDIO_ADMISSION_ACTION}' AND scope_id IS NOT NULL AND tenant_id IS NOT NULL
  ) a
  JOIN scopes s ON s.scope_id = a.scope_id AND s.tenant_id = a.tenant_id
   WHERE a.n = 1 AND s.status <> 'reaped'
  ON CONFLICT (scope_id) DO UPDATE SET admin_id = excluded.admin_id, at = excluded.at
   WHERE excluded.admin_id > scope_studio_admissions.admin_id
`;

/**
 * The in-unit catch-up: the row just written alone. In the unit that writes an admin row, that row is the
 * log's last inserted, the largest rowid (the table is a rowid table on both adapters), whatever its id
 * says: the admin log's ids come from a mint with no persisted floor, so after a restart whose clock reads
 * behind, a new row can sort below an older one by id. `MAX(rowid)` reads the end of the table, and the
 * outer lookup is by rowid. It writes nothing when the last row is another action's.
 */
export const STUDIO_ADMISSION_CATCH_UP_NEWEST = `
  INSERT INTO scope_studio_admissions (scope_id, tenant_id, admin_id, at)
  SELECT a.scope_id, a.tenant_id, a.id, a.at
    FROM _substrat_admin_log a
    JOIN scopes s ON s.scope_id = a.scope_id AND s.tenant_id = a.tenant_id
   WHERE a.rowid = (SELECT MAX(rowid) FROM _substrat_admin_log)
     AND a.action = '${STUDIO_ADMISSION_ACTION}' AND s.status <> 'reaped'
  ON CONFLICT (scope_id) DO UPDATE SET admin_id = excluded.admin_id, at = excluded.at
   WHERE excluded.admin_id > scope_studio_admissions.admin_id
`;

/** A scope's newest studio admission. */
export interface StudioAdmissionRecord {
  /** The `admitStudioBuilder` row it was taken from. */
  readonly adminId: string;
  readonly at: string;
}

/** The scope's record, or null when nobody was let into its studio (or it is not that tenant's). */
/**
 * #4379: the scopes of a tenant with a studio admission on record, by id, at most `limit`. They are the
 * scopes whose studio workspace may still hold projects: a reaped scope's record went with its workspace.
 */
export function readStudioAdmittedScopes(db: SwitchSql, tenantId: string, limit: number): string[] {
  return db
    .all('SELECT scope_id FROM scope_studio_admissions WHERE tenant_id = ? ORDER BY scope_id LIMIT ?', tenantId, limit)
    .map((r) => String(r['scope_id']));
}

export function readStudioAdmission(db: SwitchSql, tenantId: string, scopeId: string): StudioAdmissionRecord | null {
  const [r] = db.all('SELECT admin_id, at FROM scope_studio_admissions WHERE scope_id = ? AND tenant_id = ?', scopeId, tenantId);
  return r ? { adminId: String(r['admin_id']), at: String(r['at']) } : null;
}
