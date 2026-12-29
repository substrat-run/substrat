/**
 * The admin-record catch-ups a construction of the directory runs (K-70), held to the rows a wake reads.
 * The directory is rebuilt whenever it wakes, and the whole catch-ups read every receipt and mark row the
 * admin log holds. Once they have run, a construction catches up only the rows after the stamp they left,
 * and leaves the stamp where it is until those rows pass a step. A restore or import clears the stamp, and
 * a stamp from other catch-ups, or naming a row the log no longer holds there, is not trusted.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { CATCH_UP_STAMP_KEY, CATCH_UP_STAMP_STEP, ControlPlaneDO } from '../src/control-plane-do.js';
import { warmControlPlane } from './do-warmup.js';

const SCOPES = 100;
const RECEIPTS_PER_SCOPE = 20;
/**
 * What one admin row after the stamp may cost the catch-ups: its prior (the row before it on its scope, its
 * mark, the previous receipt), its scope's mark and the receipts after it on its scope. About 16 measured.
 */
const ROWS_READ_PER_NEW_ROW = 20;

type Stamp = { statements: string; epoch: number; rowid: number; id: string };

/** The rows the catch-ups (the statements over the admin log's records) read in one construction. */
async function construct(state: DurableObjectState): Promise<{ catchUpRowsRead: number }> {
  const sql = state.storage.sql;
  const proto = Object.getPrototypeOf(sql);
  const exec = proto.exec;
  const ran: { q: string; c: { rowsRead: number } }[] = [];
  proto.exec = function (this: SqlStorage, ...a: unknown[]) {
    const c = exec.apply(this, a);
    ran.push({ q: String(a[0]), c });
    return c;
  };
  try {
    new ControlPlaneDO(state as never, env as never);
    await state.blockConcurrencyWhile(async () => {});
  } finally {
    proto.exec = exec;
  }
  const records = /pass_receipt_priors|scope_reconcile_marks/;
  return { catchUpRowsRead: ran.filter((r) => records.test(r.q)).reduce((n, r) => n + r.c.rowsRead, 0) };
}

/** `count` provision receipts across the scopes, written as SQL rows with no catch-up of their own. */
function receipts(sql: SqlStorage, from: number, count: number): void {
  sql.exec(
    `WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, after, at)
     SELECT printf('01K%023d', i), 'sweep', 'markScopeProvisioned', 'wake-t', 'wake-s' || (i % ?), json_object('versionId', 'v' || (i / ?)), '2026-12-01T00:00:00.000Z' FROM n`,
    from, from + count - 1, SCOPES, SCOPES,
  );
}

it('a wake catches up only the rows after the stamp, and moves it only past a step', async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`catch-up-wake-${crypto.randomUUID()}`)), async (_i, state) => {
    const sql = state.storage.sql;
    const kv = state.storage.kv;
    receipts(sql, 1, SCOPES * RECEIPTS_PER_SCOPE);
    kv.delete(CATCH_UP_STAMP_KEY);

    // No stamp: the whole log, once, and the stamp names its newest row.
    const whole = await construct(state);
    expect(whole.catchUpRowsRead).toBeGreaterThan(SCOPES * RECEIPTS_PER_SCOPE);
    const newest = sql.exec('SELECT rowid AS rowid, id FROM _substrat_admin_log ORDER BY rowid DESC LIMIT 1').one() as { rowid: number; id: string };
    expect(kv.get<Stamp>(CATCH_UP_STAMP_KEY)).toMatchObject({ rowid: newest.rowid, id: newest.id });

    // A wake with nothing new reads next to nothing and leaves the stamp alone.
    const quiet = await construct(state);
    expect(quiet.catchUpRowsRead).toBeLessThanOrEqual(10);
    expect(kv.get<Stamp>(CATCH_UP_STAMP_KEY)?.rowid).toBe(newest.rowid);

    // A few rows after it, written as a rollback writes them: caught up, the stamp left where it is.
    receipts(sql, 100_000, 50);
    const few = await construct(state);
    expect(few.catchUpRowsRead).toBeLessThanOrEqual(50 * ROWS_READ_PER_NEW_ROW);
    expect(kv.get<Stamp>(CATCH_UP_STAMP_KEY)?.rowid).toBe(newest.rowid);
    expect(sql.exec("SELECT COUNT(*) AS n FROM pass_receipt_priors WHERE receipt_admin_id >= '01K00000000000000000100000'").one()).toEqual({ n: 50 });

    // Past the step: caught up, and the stamp moves to the newest row.
    receipts(sql, 200_000, CATCH_UP_STAMP_STEP);
    await construct(state);
    const moved = sql.exec('SELECT rowid AS rowid FROM _substrat_admin_log ORDER BY rowid DESC LIMIT 1').one() as { rowid: number };
    expect(kv.get<Stamp>(CATCH_UP_STAMP_KEY)?.rowid).toBe(moved.rowid);
  });
});

it.each([
  ['a stamp written by other catch-ups', (s: Stamp) => ({ ...s, statements: `${s.statements} ` })],
  ['a stamp whose row the log holds under another id', (s: Stamp) => ({ ...s, id: 'not-the-row' })],
  // A restore by code that did not know the stamp leaves it, and mints a new epoch, as every restore since #2020 does.
  ['a stamp from before a restore that left it', (s: Stamp, sql: SqlStorage) => {
    sql.exec("INSERT OR REPLACE INTO lifecycle_revisions (subject, revision) VALUES ('directory:epoch', ?)", Math.max(s.epoch + 1, Date.now()));
    return s;
  }],
])('%s makes the next wake read the whole log', async (_name, change) => {
  await warmControlPlane(env.CONTROL_PLANE);
  await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`catch-up-stamp-${crypto.randomUUID()}`)), async (_i, state) => {
    receipts(state.storage.sql, 1, SCOPES * RECEIPTS_PER_SCOPE);
    await construct(state);
    state.storage.kv.put(CATCH_UP_STAMP_KEY, change(state.storage.kv.get<Stamp>(CATCH_UP_STAMP_KEY)!, state.storage.sql));
    expect((await construct(state)).catchUpRowsRead).toBeGreaterThan(SCOPES * RECEIPTS_PER_SCOPE);
  });
});

it('an import of the directory clears the stamp in its unit', async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const name = `catch-up-import-${crypto.randomUUID()}`;
  await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)), async (instance, state) => {
    receipts(state.storage.sql, 1, 200);
    await construct(state);
    expect(state.storage.kv.get(CATCH_UP_STAMP_KEY)).toBeDefined();
    const dir = instance as unknown as ControlPlaneDO;
    await dir.importDump(dir.exportDump());
    expect(state.storage.kv.get(CATCH_UP_STAMP_KEY)).toBeUndefined();
  });
});
