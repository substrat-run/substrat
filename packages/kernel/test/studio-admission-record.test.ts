import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ADMIN_LOG_INDEXES_SQL, ALL_ADMIN_RECORD_CATCH_UPS, OUTSIDE_CONNECTOR_RELEASES_DDL, SCOPE_STUDIO_ADMISSIONS_DDL, STORE_DRIVER_DEPLOY_RECORDS_DDL, WIRE_WALK_PASSES_DDL, PASS_RECEIPT_RECORDS_DDL, adminRecordCatchUpsOf, readStudioAdmission, type SwitchSql } from '../src/index.js';

/**
 * K-70: a scope's studio admission as a record of its own, so a reap still deletes the workspace of a
 * scope admitted before the admin log's window. Executed against a real SQLite; both adapters build the
 * same DDL and run the same statement (the platform contract suite holds them to it end to end).
 */
describe('the studio admission record (K-70)', () => {
  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_admin_log (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT, scope_id TEXT,
      vertical TEXT, before TEXT, after TEXT, at TEXT NOT NULL
    )`);
    db.exec(ADMIN_LOG_INDEXES_SQL);
    db.exec(`CREATE TABLE scopes (scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL)`);
    db.exec(SCOPE_STUDIO_ADMISSIONS_DDL);
    // Every record a start's catch-up reaches, as an adapter's directory holds them.
    db.exec(OUTSIDE_CONNECTOR_RELEASES_DDL);
    db.exec(STORE_DRIVER_DEPLOY_RECORDS_DDL);
    db.exec(WIRE_WALK_PASSES_DDL);
    db.exec(PASS_RECEIPT_RECORDS_DDL);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    };
    const scope = (id: string, tenant = 't1') => db.prepare(`INSERT INTO scopes VALUES (?, ?, 'active')`).run(id, tenant);
    /** One admission row, followed by its catch-ups, as an adapter's `recordAdmin` writes it. */
    const admit = (id: string, scopeId: string, tenant = 't1') => {
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, at) VALUES (?, 'staff', 'admitStudioBuilder', ?, ?, ?)`)
        .run(id, tenant, scopeId, `2026-12-${id.slice(-2)}T00:00:00.000Z`);
      for (const stmt of adminRecordCatchUpsOf('admitStudioBuilder')) db.exec(stmt);
    };
    const catchUpAll = () => { for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) db.exec(stmt); };
    const read = (scopeId: string, tenant = 't1') => readStudioAdmission(sql, tenant, scopeId);
    return { db, scope, admit, catchUpAll, read };
  };

  it("keeps a scope's newest admission past the admin rows it was taken from, and never moves it back", () => {
    const { db, scope, admit, catchUpAll, read } = fresh();
    scope('s1');
    expect(read('s1')).toBeNull();
    admit('01JA01', 's1');
    admit('01JA02', 's1');
    expect(read('s1')).toEqual({ adminId: '01JA02', at: '2026-12-02T00:00:00.000Z' });
    // Another tenant's ask of the same scope reads nothing.
    expect(read('s1', 't2')).toBeNull();

    db.exec('DELETE FROM _substrat_admin_log');
    catchUpAll();
    expect(read('s1')?.adminId).toBe('01JA02');
    admit('01JA00', 's1');
    expect(read('s1')?.adminId).toBe('01JA02');
  });

  it('goes with its scope when the scope is reaped or its row deleted, and no catch-up brings it back', () => {
    const { db, scope, admit, catchUpAll, read } = fresh();
    scope('s1');
    scope('s2');
    admit('01JB01', 's1');
    admit('01JB02', 's2');
    db.exec(`UPDATE scopes SET status = 'archived' WHERE scope_id = 's1'`);
    expect(read('s1')).not.toBeNull();
    db.exec(`UPDATE scopes SET status = 'reaped' WHERE scope_id = 's1'`);
    db.exec(`DELETE FROM scopes WHERE scope_id = 's2'`);
    catchUpAll();
    expect([read('s1'), read('s2')]).toEqual([null, null]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM scope_studio_admissions').get()).toEqual({ n: 0 });
  });

  it("an admission's own catch-up looks its row up and scans nothing, however many admissions came before", () => {
    const { db, scope, admit, read } = fresh();
    for (let i = 10; i < 40; i += 1) {
      scope(`s${i}`);
      admit(`01JD${i}`, `s${i}`);
    }
    const [inUnit, ...rest] = adminRecordCatchUpsOf('admitStudioBuilder');
    expect(rest).toEqual([]);
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${inUnit}`).all() as { detail: string }[]).map((r) => r.detail);
    // Every step is a keyed lookup: no scan of the admin log, of a subquery over it, or of the scopes.
    expect(plan.filter((d) => /^SCAN\b/.test(d))).toEqual([]);
    expect(plan.join('\n')).toMatch(/INTEGER PRIMARY KEY \(rowid=\?\)/);
    // And it still records exactly the scope just admitted.
    scope('s99');
    admit('01JD99', 's99');
    expect(read('s99')?.adminId).toBe('01JD99');
    expect(read('s39')?.adminId).toBe('01JD39');
  });

  it('records the row just written even when its id sorts below an older admission (a clock behind after a restart)', () => {
    const { scope, admit, read } = fresh();
    scope('sa');
    scope('sb');
    admit('01JE50', 'sa');
    // Minted after a restart whose clock reads behind: a lower id than sa's, written later.
    admit('01JE10', 'sb');
    expect(read('sb')).toEqual({ adminId: '01JE10', at: '2026-12-10T00:00:00.000Z' });
    expect(read('sa')?.adminId).toBe('01JE50');
  });

  it('catches up from rows written while nothing kept the record, and only for a scope the directory holds', () => {
    const { db, scope, catchUpAll, read } = fresh();
    scope('s1');
    // Rows written by code that wrote no record, and one naming a scope the directory does not hold.
    for (const [id, scopeId] of [['01JC01', 's1'], ['01JC02', 'gone']] as const) {
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, at) VALUES (?, 'staff', 'admitStudioBuilder', 't1', ?, 'x')`).run(id, scopeId);
    }
    catchUpAll();
    expect(read('s1')?.adminId).toBe('01JC01');
    expect(read('gone')).toBeNull();
  });
});
