/**
 * K-69 (#3540): the intent drain net's two daily counts, their limits, and the mark of an index a note was refused by
 * (`src/scope-due-day.ts`), on a real index object. Each case has an index of its own and sets the date; the limits are
 * small, given to a second instance over the same storage, which also stands for the object started again.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { SCOPE_DUE_CALLS_PER_DAY, SCOPE_DUE_DAY_SOURCE, SCOPE_DUE_WRITES_PER_DAY, type ScopeDueDayLimits } from '../src/scope-due-day.js';
import { defineTenantDueIndexDO, type TenantDueIndexDo } from '../src/tenant-due-index-do.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOON = Date.parse('2026-12-03T12:00:00.000Z');
const day = (at: number) => new Date(at).toISOString().slice(0, 10);
const ref = (n: number | string) => ({ tenantId: 't-day', scopeId: `s-${n}`, script: 'serve-a|v1' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOON);
});
afterEach(() => void vi.useRealTimers());

/** `run` over one index's storage, with a fresh instance of these limits each time it is asked for. */
async function withIndex(run: (open: (limits?: ScopeDueDayLimits) => TenantDueIndexDo, sql: SqlStorage) => Promise<void>) {
  const stub = env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(`day-${ulid()}`));
  await runInDurableObject(stub, (_i, state) => run((limits) => new (defineTenantDueIndexDO<unknown>(limits))(state, env), state.storage.sql));
}
const countsOf = async (index: TenantDueIndexDo, at: number) =>
  (await index.evidence({ since: day(at) })).days.find((d) => d.source === SCOPE_DUE_DAY_SOURCE)?.counts ?? {};

it('has its limits unless told otherwise: ten thousand calls and ten thousand writes a day', async () => {
  expect([SCOPE_DUE_CALLS_PER_DAY, SCOPE_DUE_WRITES_PER_DAY]).toEqual([10_000, 10_000]);
  await withIndex(async (open) => {
    const index = open();
    const plant = (counts: Record<string, number>) => index.record({ at: NOON, source: SCOPE_DUE_DAY_SOURCE, counts });
    await plant({ calls: 9_999, indexWrites: 9_999 });
    expect(await index.beginScopeDuePass({ at: NOON, calls: 1, on: true })).toEqual({ state: 'trusted' });
    expect(await index.beginScopeDuePass({ at: NOON, calls: 1, on: true })).toEqual({ state: 'calls-limit' });
    expect(await index.noteScope(ref(1), 1, NOON)).toBe('kept');
    expect(await index.noteScope(ref(2), 1, NOON)).toBe('refused');
  });
  expect(() => defineTenantDueIndexDO({ scopeDueWritesPerDay: -1 })).toThrow('not a daily limit');
});

it('counts each note and clear that changed a row, one row more each; what changes nothing, and a clear with the setting off, is not counted', async () => {
  await withIndex(async (open, sql) => {
    const index = open();
    const exec = sql.exec.bind(sql);
    let cursors: { rowsWritten: number }[] = [];
    const spy = vi.spyOn(sql, 'exec').mockImplementation(((q: string, ...b: unknown[]) => {
      const c = exec(q, ...b);
      cursors.push(c);
      return c;
    }) as typeof sql.exec);
    /** The rows `run` wrote, and by how much the day's count went up. */
    const cost = async (run: () => Promise<unknown>) => {
      const before = (await countsOf(index, NOON)).indexWrites ?? 0;
      cursors = [];
      const answer = await run();
      const rows = cursors.reduce((n, c) => n + c.rowsWritten, 0);
      return { answer, rows, counted: ((await countsOf(index, NOON)).indexWrites ?? 0) - before };
    };
    // A note of a scope the index holds no row for writes 3 (the row, its key, its place in the order) and the count's 2
    // on the day's first, 1 after it. A note over a row writes 2 and 1, a clear 1 and 1.
    expect(await cost(() => index.noteScope(ref(1), 10, NOON))).toEqual({ answer: 'kept', rows: 5, counted: 1 });
    expect(await cost(() => index.noteScope(ref(2), 10, NOON))).toEqual({ answer: 'kept', rows: 4, counted: 1 });
    expect(await cost(() => index.noteScope(ref(2), 11, NOON + 1))).toEqual({ answer: 'kept', rows: 3, counted: 1 });
    expect(await cost(() => index.noteScope(ref(2), 12, null))).toEqual({ answer: 'cleared', rows: 2, counted: 1 });
    // Nothing changed: an older note, an older clear, a clear of no row.
    expect(await cost(() => index.noteScope(ref(1), 9, NOON))).toEqual({ answer: 'stale', rows: 0, counted: 0 });
    expect(await cost(() => index.noteScope(ref(1), 9, null))).toEqual({ answer: 'stale', rows: 0, counted: 0 });
    expect(await cost(() => index.noteScope(ref(2), 13, null))).toEqual({ answer: 'cleared', rows: 0, counted: 0 });
    expect(await cost(() => index.noteScope(ref(1), 10, null, NOON, true))).toEqual({ answer: 'cleared', rows: 1, counted: 0 });
    await expect(index.noteScope(ref(1), 11, NOON, undefined, true)).rejects.toThrow('only a clear goes uncounted');
    spy.mockRestore();
  });
});

it('refuses notes and clears past the writes limit and changes no row; a refused note leaves the index incomplete, a refused clear does not', async () => {
  await withIndex(async (open) => {
    const index = open({ scopeDueWritesPerDay: 1 });
    await index.noteScope(ref(1), 10, NOON - 2 * HOUR);
    const rows = await index.overdueScopes({ now: NOON });
    expect(await index.noteScope(ref(1), 11, null)).toBe('refused');
    // Nothing to change: answered as on any day.
    expect(await index.noteScope(ref(2), 11, null)).toBe('cleared');
    expect(await index.noteScope(ref(1), 9, NOON)).toBe('stale');
    expect(await index.beginScopeDuePass({ at: NOON, calls: 1, on: true })).toEqual({ state: 'trusted' });
    for (let i = 0; i < 3; i++) expect(await index.noteScope(ref(2), 11, NOON - HOUR)).toBe('refused');
    expect(await index.overdueScopes({ now: NOON })).toEqual(rows);
    expect(await index.beginScopeDuePass({ at: NOON, calls: 1, on: true })).toEqual({ state: 'incomplete' });
    // The setting off: its clears go on, and are not counted.
    expect(await index.noteScope(ref(1), 11, null, undefined, true)).toBe('cleared');
    // Three notes refused, one change of the mark.
    expect(await countsOf(index, NOON)).toEqual({ calls: 1, indexWrites: 1, incomplete: 1, limitWalks: 1 });
  });
});

it('an incomplete index stays so over a restart, a new day and the retention, and only a whole walk with no note refused meanwhile ends it', async () => {
  await withIndex(async (open) => {
    await open({ scopeDueWritesPerDay: 0 }).noteScope(ref(1), 1, NOON);
    // A hundred days on, after a record that drops everything past the retention, in an object started anew.
    const later = NOON + 100 * DAY;
    vi.setSystemTime(later);
    const index = open();
    await index.record({ at: later, source: 'nudge', counts: { reports: 1 } });
    expect(await countsOf(index, NOON)).toEqual({});
    const first = await index.beginScopeDuePass({ at: later, calls: 5, on: true });
    expect(first).toEqual({ state: 'incomplete', claim: later });
    // A second pass begun before the first ended: the first's walk no longer vouches for the index, though both began in one millisecond.
    const second = await index.beginScopeDuePass({ at: later, calls: 5, on: true });
    expect(await index.completeScopeDue(first.claim!)).toBe(false);
    // Nor does the second's, once a note was refused during it.
    await open({ scopeDueWritesPerDay: 0 }).noteScope(ref(2), 1, NOON);
    expect(await index.completeScopeDue(second.claim!)).toBe(false);
    const third = await open().beginScopeDuePass({ at: later + 1, calls: 5, on: true });
    expect(third.state).toBe('incomplete');
    expect(await open().completeScopeDue(third.claim!)).toBe(true);
    expect(await index.beginScopeDuePass({ at: later + 2, calls: 5, on: true })).toEqual({ state: 'trusted' });
    // No pass that walked reserved a call; each is counted as a walk.
    expect(await countsOf(index, later)).toEqual({ calls: 5, incomplete: 1, limitWalks: 3 });
  });
});

it('calls are reserved before they are made and corrected on the same day after; overlapping passes go over by one pass at most, and a killed one counts whole', async () => {
  await withIndex(async (open) => {
    const index = open({ scopeDueCallsPerDay: 100 });
    const lateAt = Date.parse('2026-12-03T23:59:00.000Z');
    expect(await index.beginScopeDuePass({ at: lateAt, calls: 90, on: true })).toEqual({ state: 'trusted' });
    // Two more begin before it ends: the one that finds the day under its limit is let through whole, the next is not.
    expect(await index.beginScopeDuePass({ at: lateAt, calls: 90, on: true })).toEqual({ state: 'trusted' });
    expect(await index.beginScopeDuePass({ at: lateAt, calls: 90, on: true })).toEqual({ state: 'calls-limit' });
    expect(await countsOf(index, lateAt)).toEqual({ calls: 180, limitWalks: 1 });
    // A pass that walks by its own setting is no limit's doing.
    expect(await index.beginScopeDuePass({ at: lateAt, calls: 0, on: false })).toEqual({ state: 'trusted' });
    // Nor are the calls that correct rows, which share the limit.
    expect(await index.reserveScopeDueCalls({ at: lateAt, calls: 1 })).toBe(false);
    // The first ends after midnight and corrects the day it began on; the second is killed and never does.
    vi.setSystemTime(lateAt + 2 * 60_000);
    await index.endScopeDuePass({ at: lateAt, reserved: 90, made: 3 });
    expect(await index.reserveScopeDueCalls({ at: lateAt, calls: 2 })).toBe(true);
    expect((await countsOf(index, lateAt)).calls).toBe(95);
    expect(await countsOf(index, lateAt + 2 * 60_000)).toEqual({});
    expect(await index.beginScopeDuePass({ at: lateAt + 2 * 60_000, calls: 90, on: true })).toEqual({ state: 'trusted' });
  });
});
