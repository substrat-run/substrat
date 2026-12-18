import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  ALL_ADMIN_RECORD_CATCH_UPS,
  OUTSIDE_CONNECTOR_RELEASES_DDL,
  SCOPE_STUDIO_ADMISSIONS_DDL,
  STORE_DRIVER_DEPLOY_RECORDS_DDL,
  PASS_RECEIPT_RECORDS_DDL,
  WIRE_WALK_PASSES_DDL,
  WIRE_WALK_PASSES_READ_MAX,
  adminRecordCatchUpsOf,
  readWireWalkPasses,
  type SwitchSql,
} from '../src/index.js';

/**
 * K-70: the fleet walk's passes as a record of their own, so the last confirming walk is still found
 * once the admin log keeps only a window. Executed against a real SQLite; both adapters build the same
 * DDL and run the same statements (the shared scope-host suite holds them to it end to end).
 */
describe('the fleet walk passes record (K-70)', () => {
  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_admin_log (
      id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT, scope_id TEXT,
      vertical TEXT, before TEXT, after TEXT, at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE scopes (scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, status TEXT NOT NULL)`);
    // Every record a start's catch-up reaches, as an adapter's directory holds them.
    db.exec(WIRE_WALK_PASSES_DDL);
    db.exec(PASS_RECEIPT_RECORDS_DDL);
    db.exec(STORE_DRIVER_DEPLOY_RECORDS_DDL);
    db.exec(OUTSIDE_CONNECTOR_RELEASES_DDL);
    db.exec(SCOPE_STUDIO_ADMISSIONS_DDL);
    const sql: SwitchSql = {
      all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
      run: (q, ...p) => void db.prepare(q).run(...p),
    };
    /** One walk row, as written raw (`after` as given), followed by its catch-ups. */
    const raw = (id: string, after: string | null) => {
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, 'staff', 'walkWireAuth', ?, ?)`).run(id, after, `at-${id}`);
      for (const stmt of adminRecordCatchUpsOf('walkWireAuth')) db.exec(stmt);
    };
    /** One pass of a walk: confirming and applied unless said otherwise. */
    const pass = (id: string, from: string | null, next: string | null, more: Record<string, unknown> = {}) =>
      raw(id, JSON.stringify({ apply: true, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from, next, ...more }));
    const kept = () => readWireWalkPasses(sql, WIRE_WALK_PASSES_READ_MAX).map((r) => r.adminId);
    const catchUpAll = () => { for (const stmt of ALL_ADMIN_RECORD_CATCH_UPS) db.exec(stmt); };
    return { db, sql, raw, pass, kept, catchUpAll };
  };

  it('keeps the passes of the newest walk, newest first, leaving out dry runs and what came before its start', () => {
    const { sql, pass, kept } = fresh();
    pass('01JG01', null, 'b');
    pass('01JG02', 'b', null);
    // A new confirming walk starts: what came before it can no longer change the judgement.
    pass('01JG03', null, 'b');
    pass('01JG04', 'b', 'c', { apply: false });
    pass('01JG05', 'b', null);
    expect(kept()).toEqual(['01JG05', '01JG03']);
    expect(readWireWalkPasses(sql, 1)).toEqual([
      { adminId: '01JG05', after: { apply: true, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from: 'b', next: null }, at: 'at-01JG05' },
    ]);
  });

  it('stops at an applied pass that is not confirming, or refused, or failed, or with no start time', () => {
    for (const stop of [{ confirm: false }, { refused: 'r' }, { error: 'e' }, { startedAt: undefined }]) {
      const { pass, kept } = fresh();
      pass('01JH01', null, 'b');
      pass('01JH02', 'b', 'c', stop);
      pass('01JH03', 'c', null);
      expect(kept(), JSON.stringify(stop)).toEqual(['01JH03', '01JH02']);
    }
  });

  it('keeps a row it cannot read, and stops at it, so the walk reads as unknown rather than confirmed', () => {
    for (const unreadable of ['not json', null, JSON.stringify({ apply: 'yes' })]) {
      const { pass, raw, kept, sql } = fresh();
      pass('01JI01', null, 'b');
      raw('01JI02', unreadable);
      pass('01JI03', 'b', null);
      expect(kept()).toEqual(['01JI03', '01JI02']);
      expect(readWireWalkPasses(sql, 2)[1]!.after).toEqual(unreadable === null || unreadable === 'not json' ? null : { apply: 'yes' });
    }
  });

  it('outlives the admin rows it was taken from, and a catch-up never brings back what it dropped', () => {
    const { db, pass, kept, catchUpAll } = fresh();
    pass('01JJ01', null, null);
    pass('01JJ02', null, 'b');
    pass('01JJ03', 'b', null);
    expect(kept()).toEqual(['01JJ03', '01JJ02']);
    db.exec('DELETE FROM _substrat_admin_log');
    catchUpAll();
    expect(kept()).toEqual(['01JJ03', '01JJ02']);
    // Rows the log holds again (a restore of an older log) are older than the record: none comes back.
    db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES ('01JJ01', 'staff', 'walkWireAuth', ?, 'x')`)
      .run(JSON.stringify({ apply: true, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from: null, next: null }));
    catchUpAll();
    expect(kept()).toEqual(['01JJ03', '01JJ02']);
  });

  it('catches up from rows written while nothing kept the record', () => {
    const { db, kept, catchUpAll } = fresh();
    const row = (id: string, after: Record<string, unknown>) =>
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, 'staff', 'walkWireAuth', ?, 'x')`).run(id, JSON.stringify(after));
    row('01JK01', { apply: true, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from: null, next: 'b' });
    row('01JK02', { apply: true, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from: 'b', next: null });
    catchUpAll();
    expect(kept()).toEqual(['01JK02', '01JK01']);
  });

  it('takes in a pass written after rows with newer ids, which can stop the walk', () => {
    // An audit a cut-over tenant object owes the log arrives later than rows with newer ids, keeping its
    // own; a refused pass among them makes the walk unconfirmed, wherever its id sorts.
    const { pass, kept, catchUpAll } = fresh();
    pass('01JL01', null, 'b');
    pass('01JL05', 'c', null);
    pass('01JL03', 'b', 'c', { refused: 'r' });
    expect(kept()).toEqual(['01JL05', '01JL03']);
    // A start reads every row from the newest stop on, so it agrees with the record kept row by row.
    catchUpAll();
    expect(kept()).toEqual(['01JL05', '01JL03']);
  });

  it("a start's catch-up takes in a pass the record missed above its newest stop, and none below it", () => {
    const { db, pass, kept, catchUpAll } = fresh();
    pass('01JM02', null, 'b');
    pass('01JM05', 'c', null);
    const row = (id: string, after: Record<string, unknown>) =>
      db.prepare(`INSERT INTO _substrat_admin_log (id, actor, action, after, at) VALUES (?, 'staff', 'walkWireAuth', ?, 'x')`).run(id, JSON.stringify(after));
    // Written while nothing kept the record (code from before it), with ids below the newest row.
    row('01JM03', { apply: true, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from: 'b', next: 'c' });
    row('01JM01', { apply: true, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from: null, next: null });
    catchUpAll();
    expect(kept()).toEqual(['01JM05', '01JM03', '01JM02']);
  });

  it('refuses a limit outside one to the read cap, never clamping it', () => {
    const { sql } = fresh();
    for (const limit of [0, WIRE_WALK_PASSES_READ_MAX + 1, 1.5]) expect(() => readWireWalkPasses(sql, limit)).toThrow(RangeError);
  });
});
