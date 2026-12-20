import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { APP_MODEL_BUDGETS_DDL, modelBudgetIn, setModelBudgetIn, type ModelBudgetChange } from '../src/model-budgets.js';
import type { SwitchSql } from '../src/system-switch.js';

/**
 * D-101: the directory half both adapters share, over real SQLite. What each of the four changes
 * leaves, when a change is no change, when the row goes, how an ended raise is cleared, and what is
 * refused. Who may make which change is the route's rule, not this module's.
 */
const T = '01JZ0000000000000000TENA01';
const APP = 'todo';
const AT = '2026-12-12T12:00:00.000Z';
const TOMORROW = '2026-12-13T12:00:00.000Z';
const NONE = { bytesPerDay: null, standing: null, raise: null };

const store = (): { sql: SwitchSql; rows: () => Record<string, unknown>[] } => {
  const db = new DatabaseSync(':memory:');
  db.exec(APP_MODEL_BUDGETS_DDL);
  const sql: SwitchSql = {
    all: (q, ...p) => db.prepare(q).all(...p) as Record<string, unknown>[],
    run: (q, ...p) => {
      db.prepare(q).run(...p);
    },
  };
  return { sql, rows: () => sql.all('SELECT standing_bytes, raise_bytes, raise_until, set_by FROM app_model_budgets') };
};

const set = (sql: SwitchSql, change: ModelBudgetChange, at = AT) => setModelBudgetIn(sql, { tenantId: T, app: APP, change, actor: 'staff:ops', at });

describe('an app’s model budget in the directory (D-101)', () => {
  it('sets, ends and clears each figure apart, deleting the row once neither is left', () => {
    const { sql, rows } = store();
    const standing = { bytesPerDay: 2_000, standing: 2_000, raise: null };
    const raised = { bytesPerDay: 9_000, standing: 2_000, raise: { bytesPerDay: 9_000, until: TOMORROW } };
    expect(set(sql, { bytesPerDay: 2_000, until: null })).toEqual({ before: NONE, after: standing, changed: true });
    expect(set(sql, { bytesPerDay: 9_000, until: TOMORROW })).toEqual({ before: standing, after: raised, changed: true });
    expect(set(sql, { bytesPerDay: 9_000, until: TOMORROW }).changed).toBe(false);
    // Clearing the standing figure keeps the raise in force.
    const raiseOnly = { bytesPerDay: 9_000, standing: null, raise: raised.raise };
    expect(set(sql, { bytesPerDay: null, until: null })).toEqual({ before: raised, after: raiseOnly, changed: true });
    expect(set(sql, { bytesPerDay: null, until: null }).changed).toBe(false);
    expect(rows()).toEqual([{ standing_bytes: null, raise_bytes: 9_000, raise_until: TOMORROW, set_by: 'staff:ops' }]);
    // Ending the raise leaves nothing, so the row goes; ending it again is no change.
    expect(set(sql, { bytesPerDay: null })).toEqual({ before: raiseOnly, after: NONE, changed: true });
    expect(set(sql, { bytesPerDay: null }).changed).toBe(false);
    expect(rows()).toEqual([]);
    expect(modelBudgetIn(sql, T, APP, AT)).toEqual(NONE);
  });

  it('clears a raise once it has ended, on the next read or write, keeping the standing figure', () => {
    const { sql, rows } = store();
    set(sql, { bytesPerDay: 2_000, until: null });
    set(sql, { bytesPerDay: 9_000, until: TOMORROW });
    expect(modelBudgetIn(sql, T, APP, TOMORROW)).toEqual({ bytesPerDay: 2_000, standing: 2_000, raise: null });
    expect(rows()).toEqual([{ standing_bytes: 2_000, raise_bytes: null, raise_until: null, set_by: 'staff:ops' }]);
    // A row with only a raise goes once it has ended, and a write after its end never sees it before.
    const other = store();
    set(other.sql, { bytesPerDay: 9_000, until: TOMORROW });
    expect(set(other.sql, { bytesPerDay: null }, TOMORROW)).toEqual({ before: NONE, after: NONE, changed: false });
    expect(other.rows()).toEqual([]);
  });

  it('refuses a figure that is no whole positive number and an end that is not ahead, comparing ends as times', () => {
    const { sql, rows } = store();
    for (const change of [
      { bytesPerDay: 0, until: null },
      { bytesPerDay: 1.5, until: TOMORROW },
      { bytesPerDay: 9_000, until: 'next week' },
      { bytesPerDay: 9_000, until: AT },
      // 13:00 at +02:00 is 11:00 UTC, an hour before AT, though it sorts after it as text.
      { bytesPerDay: 9_000, until: '2026-12-12T13:00:00+02:00' },
    ]) {
      expect(() => set(sql, change), JSON.stringify(change)).toThrow(expect.objectContaining({ code: 'validation_failed' }));
    }
    expect(rows()).toEqual([]);
    // An end ahead in another offset is held as the instant it names.
    expect(set(sql, { bytesPerDay: 9_000, until: '2026-12-12T15:00:00+02:00' }).after.raise).toEqual({ bytesPerDay: 9_000, until: '2026-12-12T13:00:00.000Z' });
  });
});
