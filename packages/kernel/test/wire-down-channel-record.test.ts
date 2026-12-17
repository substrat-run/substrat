import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { DEPLOYMENT_WIRE_AUTH_DDL, WIRE_DOWN_CHANNEL_CATCH_UP_SQL, readWireDownChannel, type SwitchSql } from '../src/index.js';

/**
 * K-70: the down channel the newest applied fleet walk pass gave, as a record of its own, so the flip a
 * walk admitted outlives the admin row that says so. Executed against a real SQLite; both adapters run
 * the same statement (the shared scope-host suite holds them to it end to end).
 */
describe('the wire down channel record (K-70)', () => {
  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_admin_log (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT, scope_id TEXT,
      vertical TEXT, before TEXT, after TEXT, at TEXT NOT NULL
    )`);
    db.exec(DEPLOYMENT_WIRE_AUTH_DDL);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    };
    const walk = (id: string, after: unknown) =>
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, 'staff', 'walkWireAuth', ?, ?)`)
        .run(id, JSON.stringify(after), `2026-12-${id.slice(-2)}T00:00:00.000Z`);
    const catchUp = () => db.exec(WIRE_DOWN_CHANNEL_CATCH_UP_SQL);
    return { db, sql, walk, catchUp, read: () => readWireDownChannel(sql) };
  };

  it('keeps the newest applied pass, passes dry runs over, and outlives the admin rows it was taken from', () => {
    const { db, walk, catchUp, read } = fresh();
    catchUp();
    expect(read()).toBeNull();

    walk('01JA01', { apply: true, downChannel: 'signed-only' });
    walk('01JA02', { apply: false, downChannel: 'dual' });
    // Another action, and an `apply` that is not true, move nothing.
    db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES ('01JA03', 'staff', 'recordWireAuth', '{"apply":true,"downChannel":"dual"}', 'x')`).run();
    walk('01JA04', { apply: 'yes', downChannel: 'dual' });
    catchUp();
    expect(read()).toEqual({ downChannel: 'signed-only', adminId: '01JA01', at: '2026-12-01T00:00:00.000Z' });

    // The window prunes every walk row: the flip stays admitted, and a catch-up leaves it.
    db.exec(`DELETE FROM _substrat_admin_log`);
    catchUp();
    expect(read()?.downChannel).toBe('signed-only');

    // A row older than the record's never moves it back; a newer one does, and one naming no state reads as none.
    walk('01JA00', { apply: true, downChannel: 'dual' });
    catchUp();
    expect(read()?.adminId).toBe('01JA01');
    walk('01JA05', { apply: true });
    catchUp();
    expect(read()).toEqual({ downChannel: null, adminId: '01JA05', at: '2026-12-05T00:00:00.000Z' });
  });

  it('catches up from rows written while nothing kept the record, as a directory from before it or a rollback leaves them', () => {
    const { walk, catchUp, read } = fresh();
    walk('01JB01', { apply: true, downChannel: 'dual' });
    catchUp();
    walk('01JB02', { apply: true, downChannel: 'signed-only' });
    walk('01JB03', { apply: false, downChannel: 'dual' });
    expect(read()?.downChannel).toBe('dual');
    catchUp();
    expect(read()).toMatchObject({ downChannel: 'signed-only', adminId: '01JB02' });
  });
});
