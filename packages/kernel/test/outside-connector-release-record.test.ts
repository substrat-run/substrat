import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  ALL_ADMIN_RECORD_CATCH_UPS,
  OUTSIDE_CONNECTOR_RELEASES_DDL,
  SCOPE_STUDIO_ADMISSIONS_DDL,
  STORE_DRIVER_DEPLOY_RECORDS_DDL,
  PASS_RECEIPT_RECORDS_DDL,
  WIRE_WALK_PASSES_DDL,
  adminRecordCatchUpsOf,
  readOutsideConnectorReleases,
  type SwitchSql,
} from '../src/index.js';

/**
 * K-70: an outside connector release's own record, so its upload and its live approval outlive the
 * admin rows that say so. Executed against a real SQLite; both adapters run the same statements (the
 * shared scope-host suite holds them to it end to end).
 */
describe('the outside connector release record (K-70)', () => {
  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_admin_log (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT, scope_id TEXT,
      vertical TEXT, before TEXT, after TEXT, at TEXT NOT NULL
    )`);
    db.exec(OUTSIDE_CONNECTOR_RELEASES_DDL);
    // Every record a start's catch-up reaches, as an adapter's directory holds them.
    db.exec(`CREATE TABLE scopes (scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL)`);
    db.exec(SCOPE_STUDIO_ADMISSIONS_DDL);
    db.exec(STORE_DRIVER_DEPLOY_RECORDS_DDL);
    db.exec(WIRE_WALK_PASSES_DDL);
    db.exec(PASS_RECEIPT_RECORDS_DDL);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    };
    /** One admin row, followed by its catch-ups, as an adapter's `recordAdmin` writes it. */
    const row = (id: string, step: 'upload' | 'approve' | 'revoke', provider: string, digest: string, extra: object = {}) => {
      const action = `${step}OutsideConnectorRelease`;
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, ?, ?, ?, ?)`)
        .run(id, `staff-${id}`, action, JSON.stringify({ action: step, provider, digest, ...extra }), `2026-12-${id.slice(-2)}T00:00:00.000Z`);
      for (const stmt of adminRecordCatchUpsOf(action)) db.exec(stmt);
    };
    const one = (provider: string, digest: string) => readOutsideConnectorReleases(sql, { provider, digest, limit: 1 })[0];
    return { db, sql, row, one };
  };

  it("keeps each release's newest upload and decision, and outlives the admin rows it was taken from", () => {
    const { db, sql, row, one } = fresh();
    row('01JA01', 'upload', 'docbox', 'd1');
    row('01JA02', 'approve', 'docbox', 'd1', { approvalId: 'a1', isolationReview: { egressLimitedToDeclaredHosts: { met: true, evidence: 'e' } } });
    row('01JA03', 'upload', 'docbox', 'd2');
    row('01JA04', 'approve', 'mailbox', 'm1', { approvalId: 'a2' });
    row('01JA05', 'revoke', 'mailbox', 'm1', { approvalId: 'a2', reason: 'withdrawn', emergency: false });
    expect(one('docbox', 'd1')).toEqual({
      provider: 'docbox',
      digest: 'd1',
      upload: { adminId: '01JA01', at: '2026-12-01T00:00:00.000Z' },
      decision: {
        adminId: '01JA02',
        actor: 'staff-01JA02',
        at: '2026-12-02T00:00:00.000Z',
        entry: { action: 'approve', provider: 'docbox', digest: 'd1', approvalId: 'a1', isolationReview: { egressLimitedToDeclaredHosts: { met: true, evidence: 'e' } } },
      },
    });
    expect(one('mailbox', 'm1')?.decision).toMatchObject({ adminId: '01JA05', entry: { action: 'revoke' } });
    expect(one('mailbox', 'm1')?.upload).toBeNull();
    // Newest decision first, undecided last; `decided` leaves the undecided out.
    expect(readOutsideConnectorReleases(sql, { limit: 10 }).map((r) => r.digest)).toEqual(['m1', 'd1', 'd2']);
    expect(readOutsideConnectorReleases(sql, { provider: 'docbox', decided: true, limit: 10 }).map((r) => r.digest)).toEqual(['d1']);

    // The window prunes every admin row: the record stays, and a catch-up leaves it.
    db.exec('DELETE FROM _substrat_admin_log');
    for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) db.exec(stmt);
    expect(one('docbox', 'd1')?.decision?.entry.action).toBe('approve');
    expect(one('docbox', 'd2')?.upload?.adminId).toBe('01JA03');

    // A row older than the record's never moves it back; a newer one does.
    row('01JA00', 'revoke', 'docbox', 'd1', { approvalId: 'a1' });
    expect(one('docbox', 'd1')?.decision?.adminId).toBe('01JA02');
    row('01JA06', 'revoke', 'docbox', 'd1', { approvalId: 'a1' });
    expect(one('docbox', 'd1')?.decision).toMatchObject({ adminId: '01JA06', entry: { action: 'revoke' } });
  });

  it('catches up from rows written while nothing kept the record, as a directory from before it or a rollback leaves them', () => {
    const { db, row, one } = fresh();
    row('01JB01', 'upload', 'docbox', 'd1');
    // Rows written by code that wrote no record.
    for (const [id, action] of [['01JB02', 'approveOutsideConnectorRelease'], ['01JB03', 'uploadOutsideConnectorRelease']] as const) {
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, 'staff', ?, ?, 'x')`)
        .run(id, action, JSON.stringify({ provider: 'docbox', digest: 'd1', approvalId: 'a1' }));
    }
    expect(one('docbox', 'd1')?.decision).toBeNull();
    for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) db.exec(stmt);
    expect(one('docbox', 'd1')).toMatchObject({ upload: { adminId: '01JB03' }, decision: { adminId: '01JB02', entry: { action: 'approve' } } });
    // An action no record follows has no catch-up, including a name the prototype holds.
    expect(adminRecordCatchUpsOf('grant')).toEqual([]);
    expect(adminRecordCatchUpsOf('constructor')).toEqual([]);
  });

  it('refuses a limit outside one to the read cap, never clamping it', () => {
    const { sql } = fresh();
    for (const limit of [0, 501, 1.5]) expect(() => readOutsideConnectorReleases(sql, { limit })).toThrow(RangeError);
  });
});
