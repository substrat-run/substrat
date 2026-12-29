import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_LOG_INDEXES_SQL,
  ALL_ADMIN_RECORD_CATCH_UPS,
  OUTSIDE_CONNECTOR_RELEASES_DDL,
  PASS_RECEIPT_RECORDS_DDL,
  SCOPE_STUDIO_ADMISSIONS_DDL,
  STORE_DRIVER_DEPLOY_RECORDS_DDL,
  WIRE_WALK_PASSES_DDL,
  adminRecordCatchUpsAfter,
  adminRecordCatchUpsOf,
  readPassReceiptPrior,
  type SwitchSql,
} from '../src/index.js';

/**
 * K-70, #3540: the row before each provision receipt as a record of its own, so the parity reading still
 * judges a pass receipt's kind once the admin log keeps only a window. Executed against a real SQLite;
 * both adapters build the same DDL and run the same statements.
 */
describe('the pass receipt prior record (K-70)', () => {
  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_admin_log (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT, scope_id TEXT,
      vertical TEXT, before TEXT, after TEXT, at TEXT NOT NULL
    )`);
    db.exec(ADMIN_LOG_INDEXES_SQL);
    db.exec(`CREATE TABLE scopes (scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL)`);
    // Every record a start's catch-up reaches, as an adapter's directory holds them.
    for (const ddl of [PASS_RECEIPT_RECORDS_DDL, WIRE_WALK_PASSES_DDL, STORE_DRIVER_DEPLOY_RECORDS_DDL, OUTSIDE_CONNECTOR_RELEASES_DDL, SCOPE_STUDIO_ADMISSIONS_DDL]) db.exec(ddl);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    };
    /** One admin row, followed by its catch-ups, as an adapter's `recordAdmin` writes it. */
    const write = (id: string, action: string, scope: string, after: Record<string, unknown> | null, tenant = 't1') => {
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, 'staff', ?, ?, ?, ?, 'x')`)
        .run(id, action, tenant, scope, after === null ? null : JSON.stringify(after));
      for (const stmt of adminRecordCatchUpsOf(action)) db.exec(stmt);
    };
    const receipt = (id: string, scope: string, versionId: unknown, tenant?: string) => write(id, 'markScopeProvisioned', scope, { versionId }, tenant);
    const prior = (id: string, scope = 's1', tenant = 't1') => readPassReceiptPrior(sql, tenant, scope, id);
    const catchUpAll = () => { for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) db.exec(stmt); };
    return { db, sql, write, receipt, prior, catchUpAll };
  };

  it("keeps each receipt's row before it on its install: none, the previous receipt, or a switch's row", () => {
    const { write, receipt, prior } = fresh();
    receipt('01JL01', 's1', 'v1');
    // Rows of other actions, and another scope's receipt, are never the row before it.
    write('01JL02', 'bindScopeVersion', 's1', { versionId: 'v2' });
    receipt('01JL03', 's2', 'v9');
    receipt('01JL04', 's1', 'v2');
    write('01JL05', 'revokeFromSystem', 's1', { phase: 'applied', moduleId: 'm' });
    receipt('01JL06', 's1', 'v2');
    // A version that is not text is no version.
    receipt('01JL07', 's1', 7);
    receipt('01JL08', 's1', 'v2');
    expect(prior('01JL01')).toEqual({ prior: null });
    expect(prior('01JL04')).toEqual({ prior: { adminId: '01JL01', action: 'markScopeProvisioned', versionId: 'v1', phase: null } });
    expect(prior('01JL06')).toEqual({ prior: { adminId: '01JL05', action: 'revokeFromSystem', versionId: null, phase: 'applied' } });
    expect(prior('01JL08')?.prior).toMatchObject({ adminId: '01JL07', versionId: null });
    expect(prior('01JL03', 's2')).toEqual({ prior: null });
    // Another tenant's or scope's ask of the same receipt reads nothing, and so does a receipt never written.
    expect([prior('01JL04', 's1', 't2'), prior('01JL04', 's2'), prior('01JL99')]).toEqual([null, null, null]);
  });

  it("takes the row before a receipt from its scope's mark once the admin log no longer holds it", () => {
    const { db, write, receipt, prior, catchUpAll } = fresh();
    receipt('01JM01', 's1', 'v1');
    write('01JM02', 'revokeFromPeer', 's2', { phase: 'intent' });
    // The window prunes both rows; the scopes' marks keep them.
    db.exec('DELETE FROM _substrat_admin_log');
    catchUpAll();
    receipt('01JM03', 's1', 'v2');
    receipt('01JM04', 's2', 'v2');
    expect(prior('01JM03')?.prior).toEqual({ adminId: '01JM01', action: 'markScopeProvisioned', versionId: 'v1', phase: null });
    expect(prior('01JM04', 's2')?.prior).toEqual({ adminId: '01JM02', action: 'revokeFromPeer', versionId: null, phase: 'intent' });
  });

  it('drops a receipt older than every row the admin log still holds, and never takes it back', () => {
    const { db, receipt, prior, catchUpAll } = fresh();
    receipt('01JN01', 's1', 'v1');
    receipt('01JN02', 's1', 'v2');
    db.exec(`DELETE FROM _substrat_admin_log WHERE id = '01JN01'`);
    receipt('01JN03', 's1', 'v2');
    expect(prior('01JN01')).toBeNull();
    expect(prior('01JN02')?.prior?.adminId).toBe('01JN01');
    catchUpAll();
    expect(prior('01JN01')).toBeNull();
  });

  it('catches up from rows written while nothing kept the records, each receipt from the log', () => {
    const { db, prior, catchUpAll } = fresh();
    const row = (id: string, action: string, after: Record<string, unknown>) =>
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, 'staff', ?, 't1', 's1', ?, 'x')`).run(id, action, JSON.stringify(after));
    row('01JO01', 'markScopeProvisioned', { versionId: 'v1' });
    row('01JO02', 'restoreToSystem', { phase: 'applied' });
    row('01JO03', 'markScopeProvisioned', { versionId: 'v2' });
    row('01JO04', 'markScopeProvisioned', { versionId: 'v2' });
    catchUpAll();
    expect([prior('01JO01'), prior('01JO03'), prior('01JO04')].map((r) => r?.prior?.adminId ?? null)).toEqual([null, '01JO02', '01JO03']);
    // The scope's mark is its newest row, so the next receipt reads it.
    db.exec('DELETE FROM _substrat_admin_log');
    db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES ('01JO05', 'staff', 'markScopeProvisioned', 't1', 's1', '{}', 'x')`).run();
    for (const stmt of adminRecordCatchUpsOf('markScopeProvisioned')) db.exec(stmt);
    expect(prior('01JO05')?.prior).toMatchObject({ adminId: '01JO04', versionId: 'v2' });
  });

  // An audit a cut-over tenant object owes the log (a kill switch's row among them) is replayed into it
  // later, with the id it was written with: rows with newer ids, on any scope, are there before it.
  describe('a row that reaches the log after rows with newer ids', () => {
    it("moves its own scope's mark, whatever other scopes' marks hold", () => {
      const { db, write, receipt, prior } = fresh();
      receipt('01JP01', 's1', 'v1');
      receipt('01JP05', 's2', 'v1');
      write('01JP03', 'revokeFromSystem', 's1', { phase: 'applied', moduleId: 'm' });
      // The window prunes the log, so the next receipt on s1 reads its scope's mark.
      db.exec('DELETE FROM _substrat_admin_log');
      receipt('01JP07', 's1', 'v1');
      expect(prior('01JP07')?.prior).toEqual({ adminId: '01JP03', action: 'revokeFromSystem', versionId: null, phase: 'applied' });
    });

    it('becomes the prior of the receipt it comes just before, recorded already', () => {
      const { receipt, write, prior } = fresh();
      receipt('01JQ01', 's1', 'v1');
      receipt('01JQ05', 's1', 'v1');
      receipt('01JQ06', 's1', 'v1');
      write('01JQ03', 'restoreToPeer', 's1', { phase: 'applied' });
      expect(prior('01JQ05')?.prior).toEqual({ adminId: '01JQ03', action: 'restoreToPeer', versionId: null, phase: 'applied' });
      // The receipt after that one still has its own receipt before it, and the scope's mark stays the newest.
      expect(prior('01JQ06')?.prior?.adminId).toBe('01JQ05');
      receipt('01JQ09', 's1', 'v1');
      expect(prior('01JQ09')?.prior?.adminId).toBe('01JQ06');
    });

    it('takes its own prior when it is a receipt, and is the prior of the receipt after it', () => {
      const { receipt, prior } = fresh();
      receipt('01JR01', 's1', 'v1');
      receipt('01JR05', 's2', 'v1');
      receipt('01JR06', 's1', 'v3');
      receipt('01JR03', 's1', 'v2');
      expect(prior('01JR03')?.prior).toMatchObject({ adminId: '01JR01', versionId: 'v1' });
      expect(prior('01JR06')?.prior).toMatchObject({ adminId: '01JR03', versionId: 'v2' });
    });

    it("is taken in by a start's catch-up when no unit wrote the records", () => {
      const { db, receipt, prior, catchUpAll } = fresh();
      receipt('01JS01', 's1', 'v1');
      receipt('01JS05', 's1', 'v1');
      receipt('01JS06', 's2', 'v1');
      // Written by code from before the records (a rollback), with an id below rows already recorded.
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES ('01JS03', 'staff', 'revokeFromPeer', 't1', 's1', '{"phase":"intent"}', 'x')`).run();
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES ('01JS04', 'staff', 'markScopeProvisioned', 't1', 's2', '{"versionId":"v0"}', 'x')`).run();
      catchUpAll();
      expect(prior('01JS05')?.prior).toEqual({ adminId: '01JS03', action: 'revokeFromPeer', versionId: null, phase: 'intent' });
      expect(prior('01JS04', 's2')).toEqual({ prior: null });
      expect(prior('01JS06', 's2')?.prior?.adminId).toBe('01JS04');
    });
  });

  it('touches only the rows of the scope just written to, through an index, in the unit that writes', () => {
    const { db } = fresh();
    const plans = adminRecordCatchUpsOf('markScopeProvisioned').map((stmt) =>
      (db.prepare(`EXPLAIN QUERY PLAN ${stmt}`).all() as { detail: string }[]).map((r) => r.detail));
    expect(plans.length).toBe(4);
    // A walk of a whole table is a SCAN; a one-row subquery's result is the only thing scanned.
    for (const plan of plans) expect(plan.filter((d) => /^SCAN (?!\(subquery)/.test(d))).toEqual([]);
  });

  it('a start that catches up only the rows after a stamp leaves every record as a whole catch-up does', () => {
    // Two directories with one history: rows caught up in their unit, a start's whole pass, then rows
    // written by code that ran no catch-up of its own (a rollback), one of them late with an older id.
    const history = (d: ReturnType<typeof fresh>, upTo: 'stamp' | 'all') => {
      const raw = (id: string, action: string, scope: string, after: Record<string, unknown>) =>
        d.db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at) VALUES (?, 'staff', ?, 't1', ?, ?, 'x')`)
          .run(id, action, scope, JSON.stringify(after));
      d.receipt('01JS01', 's1', 'v1');
      d.receipt('01JS02', 's2', 'v1');
      d.write('01JS04', 'revokeFromSystem', 's1', { phase: 'applied' });
      d.receipt('01JS06', 's1', 'v2');
      d.catchUpAll();
      const stamp = Number((d.db.prepare('SELECT MAX(rowid) AS r FROM _substrat_admin_log').get() as { r: number }).r);
      raw('01JS08', 'markScopeProvisioned', 's1', { versionId: 'v3' });
      raw('01JS09', 'markScopeProvisioned', 's3', { versionId: 'v1' });
      // Late: an older id than the receipt 01JS06 it comes before.
      raw('01JS05', 'revokeFromPeer', 's1', { phase: 'intent' });
      raw('01JS10', 'markScopeProvisioned', 's2', { versionId: 'v2' });
      if (upTo === 'all') d.catchUpAll();
      else for (const stmt of adminRecordCatchUpsAfter(stamp)) d.db.exec(stmt);
      return stamp;
    };
    const records = (d: ReturnType<typeof fresh>) => ({
      marks: d.db.prepare('SELECT * FROM scope_reconcile_marks ORDER BY scope_id').all(),
      priors: d.db.prepare('SELECT * FROM pass_receipt_priors ORDER BY receipt_admin_id').all(),
    });
    const whole = fresh();
    history(whole, 'all');
    const after = fresh();
    expect(history(after, 'stamp')).toBe(4);
    expect(records(after)).toEqual(records(whole));
    // The late row moved the prior of the receipt it comes before, and the rows after the stamp have theirs.
    expect(after.prior('01JS06')?.prior?.adminId).toBe('01JS05');
    expect(after.prior('01JS08')?.prior?.adminId).toBe('01JS06');
    expect(after.prior('01JS10', 's2')?.prior?.adminId).toBe('01JS02');
    expect(adminRecordCatchUpsAfter(4)).toHaveLength(ALL_ADMIN_RECORD_CATCH_UPS.length);
    expect(() => adminRecordCatchUpsAfter(-1)).toThrow(/whole number/);
  });
});
