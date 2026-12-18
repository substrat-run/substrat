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
  readStoreDriverAttestation,
  readStoreDriverGoodRollout,
  type SwitchSql,
} from '../src/index.js';

/**
 * K-70: a store driver's attestations and good rollouts as records of their own, so its first-rollout
 * gate reads the same verdict once the admin log keeps only a window. Executed against a real SQLite;
 * both adapters build the same DDL and run the same statements.
 */
describe('the store driver deploy records (K-70)', () => {
  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_admin_log (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT, scope_id TEXT,
      vertical TEXT, before TEXT, after TEXT, at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE scopes (scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL)`);
    // Every record a start's catch-up reaches, as an adapter's directory holds them.
    db.exec(STORE_DRIVER_DEPLOY_RECORDS_DDL);
    db.exec(WIRE_WALK_PASSES_DDL);
    db.exec(PASS_RECEIPT_RECORDS_DDL);
    db.exec(OUTSIDE_CONNECTOR_RELEASES_DDL);
    db.exec(SCOPE_STUDIO_ADMISSIONS_DDL);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    };
    /** One admin row, followed by its catch-ups, as an adapter's `recordAdmin` writes it. */
    const write = (id: string, action: string, after: Record<string, unknown>, actor = 'staff') => {
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, ?, ?, ?, ?)`)
        .run(id, actor, action, JSON.stringify(after), `at-${id}`);
      for (const stmt of adminRecordCatchUpsOf(action)) db.exec(stmt);
    };
    const attest = (id: string, after: Record<string, unknown>, actor?: string) =>
      write(id, 'rebuildStoreDriver', { outcome: 'done', walked: [], uploaded: [], ...after }, actor);
    const catchUpAll = () => { for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) db.exec(stmt); };
    return { db, sql, write, attest, catchUpAll };
  };

  it('keeps the newest finished-deploy attestation per driver and digest, and only that kind of run', () => {
    const { db, sql, attest, catchUpAll } = fresh();
    // Not attestations: a plain run, one with no digest, one whose flag is not the boolean true.
    attest('01JD01', { driver: 'graph' });
    attest('01JD02', { driver: 'graph', deployFinished: true });
    attest('01JD03', { driver: 'graph', deployFinished: 'true', registrationDigest: 'd1' });
    expect(readStoreDriverAttestation(sql, 'graph', 'd1')).toBeNull();
    attest('01JD04', { driver: 'graph', deployFinished: true, registrationDigest: 'd1' }, 'ada');
    attest('01JD05', { driver: 'graph', deployFinished: true, registrationDigest: 'd1' }, 'bo');
    attest('01JD06', { driver: 'graph', deployFinished: true, registrationDigest: 'd2' });
    attest('01JD07', { driver: 'graph' });
    expect(readStoreDriverAttestation(sql, 'graph', 'd1')).toEqual({ adminId: '01JD05', actor: 'bo', at: 'at-01JD05' });
    expect(readStoreDriverAttestation(sql, 'graph', 'd2')?.adminId).toBe('01JD06');
    expect(readStoreDriverAttestation(sql, 'other', 'd1')).toBeNull();

    // The window prunes the rows; the record stays, and an older row does not move it back.
    db.exec('DELETE FROM _substrat_admin_log');
    catchUpAll();
    expect(readStoreDriverAttestation(sql, 'graph', 'd1')?.adminId).toBe('01JD05');
    attest('01JD00', { driver: 'graph', deployFinished: true, registrationDigest: 'd1' }, 'cy');
    expect(readStoreDriverAttestation(sql, 'graph', 'd1')).toMatchObject({ adminId: '01JD05', actor: 'bo' });
  });

  it('keeps the row each rollout ended good on, from a rollout or a rollback, with its digest or none', () => {
    const { db, sql, write, catchUpAll } = fresh();
    write('01JE01', 'rollOutStoreDriver', { driver: 'graph', seq: 1, state: 'moving', registrationDigest: 'd1' });
    write('01JE02', 'rollOutStoreDriver', { driver: 'graph', seq: 1, state: 'failed', registrationDigest: 'd1' });
    expect(readStoreDriverGoodRollout(sql, 'graph', 1)).toBeNull();
    write('01JE03', 'rollOutStoreDriver', { driver: 'graph', seq: 1, state: 'good', registrationDigest: 'd1' });
    write('01JE04', 'rollBackStoreDriver', { driver: 'graph', seq: 2, state: 'good' });
    // A seq that is not an integer is not a rollout's.
    write('01JE05', 'rollOutStoreDriver', { driver: 'graph', seq: '3', state: 'good' });
    expect(readStoreDriverGoodRollout(sql, 'graph', 1)).toEqual({ adminId: '01JE03', registrationDigest: 'd1' });
    expect(readStoreDriverGoodRollout(sql, 'graph', 2)).toEqual({ adminId: '01JE04', registrationDigest: null });
    expect(readStoreDriverGoodRollout(sql, 'graph', 3)).toBeNull();
    expect(readStoreDriverGoodRollout(sql, 'other', 1)).toBeNull();

    db.exec('DELETE FROM _substrat_admin_log');
    catchUpAll();
    expect(readStoreDriverGoodRollout(sql, 'graph', 1)?.adminId).toBe('01JE03');
  });

  it('catches up from rows written while nothing kept the records', () => {
    const { db, sql, catchUpAll } = fresh();
    const row = (id: string, action: string, after: Record<string, unknown>) =>
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, 'staff', ?, ?, 'x')`).run(id, action, JSON.stringify(after));
    row('01JF01', 'rebuildStoreDriver', { driver: 'graph', deployFinished: true, registrationDigest: 'd1' });
    row('01JF02', 'rollOutStoreDriver', { driver: 'graph', seq: 1, state: 'good', registrationDigest: 'd1' });
    catchUpAll();
    expect(readStoreDriverAttestation(sql, 'graph', 'd1')?.adminId).toBe('01JF01');
    expect(readStoreDriverGoodRollout(sql, 'graph', 1)?.adminId).toBe('01JF02');
  });
});
