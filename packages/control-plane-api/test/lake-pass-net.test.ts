import { describe, expect, it } from 'vitest';
import type { OutboxPruneAlarmAnswer } from '@substrat-run/kernel';
import { LAKE_PASS_NET_NAMED, LakePassNetTally, lakePassNetOf, lakePassNetSelects, lakePassWouldSkip, lakePruneDifference } from '../src/index.js';

/** #3540: `LAKE_PASS_NET`, the lake phase's compare, and the line a pass writes from it. */
describe('LAKE_PASS_NET', () => {
  it('selects with compare, and refuses the switch words as apps, and anything else', () => {
    expect(lakePassNetOf(undefined)).toEqual({ state: 'none' });
    expect(lakePassNetOf(' ')).toEqual({ state: 'none' });
    expect(lakePassNetOf('compare:all')).toEqual({ state: 'selected', mode: 'compare', apps: 'all' });
    const two = lakePassNetOf('compare:acme/todo, acme/notes');
    expect(lakePassNetSelects(two, 'acme/todo')).toBe(true);
    expect(lakePassNetSelects(two, 'acme/tock')).toBe(false);
    expect(lakePassNetSelects(two, null)).toBe(false);
    for (const bad of ['compare', 'all', 'off:all', 'compare:on', 'on:compare', 'compare:compare', 'compare:', 'compare:Acme', 7]) {
      expect(lakePassNetOf(bad), String(bad)).toMatchObject({ state: 'refused' });
    }
  });

  it("honours `on` only once a whole UTC day has passed after the owner's day, and reads it as compare otherwise", () => {
    const now = Date.UTC(2027, 0, 20, 12);
    expect(lakePassNetOf('on:all', '2027-01-18', now)).toEqual({ state: 'selected', mode: 'on', apps: 'all' });
    for (const since of [undefined, '2027-01-19', '2027-02-30', '13/01/2027', 20270113]) {
      expect(lakePassNetOf('on:all', since, now), String(since)).toEqual({
        state: 'selected',
        mode: 'compare',
        apps: 'all',
        onRefused: expect.stringMatching(/LAKE_PASS_NET_COMPARED_SINCE/),
      });
    }
  });
});

const summary = (count: number, digest = 'd') => ({ count, oldestId: null, newestId: null, digest });
const compare = (onlyPass: number, onlyAlarm: number, more: Partial<NonNullable<OutboxPruneAlarmAnswer['compare']>> = {}) => ({
  pass: summary(onlyPass),
  alarm: summary(onlyAlarm),
  onlyPass,
  onlyAlarm,
  cutoffMs: 3,
  ...more,
});

describe('the lake-pass-net line', () => {
  it('names why two prunes differed: their subscribers, their clocks, or neither', () => {
    expect(lakePruneDifference(compare(0, 0))).toBeNull();
    expect(lakePruneDifference(compare(1, 0, { alarm: summary(0, 'other') }))).toBe('subscribers');
    expect(lakePruneDifference(compare(1, 0, { cutoffMs: 3_600_000 }))).toBe('clock');
    expect(lakePruneDifference(compare(0, 1, { dueDiffers: true }))).toBe('clock');
    // A cutoff a few milliseconds apart is one clock read twice: a difference beside it is unexplained.
    expect(lakePruneDifference(compare(1, 0))).toBe('unexplained');
  });

  it('would skip only an owned scope whose alarm ran with the subscribers it has now and took what the pass took', () => {
    const ran: OutboxPruneAlarmAnswer = { state: 'ran' };
    expect(lakePassWouldSkip({ scopeId: 's', owned: true, alarm: ran })).toBe(true);
    expect(lakePassWouldSkip({ scopeId: 's', owned: true, alarm: { ...ran, compare: compare(0, 0) } })).toBe(true);
    for (const alarm of [
      undefined,
      'unreadable' as const,
      { state: 'never' as const },
      { state: 'armed' as const },
      { state: 'overdue' as const },
      { ...ran, unavailable: 'no host' },
      { ...ran, digestChanged: true },
      { ...ran, subscribersDiffer: true },
      { ...ran, compare: compare(0, 1) },
    ]) {
      expect(lakePassWouldSkip({ scopeId: 's', owned: true, ...(alarm === undefined ? {} : { alarm }) }), JSON.stringify(alarm)).toBe(false);
    }
    expect(lakePassWouldSkip({ scopeId: 's', owned: false, alarm: ran })).toBe(false);
  });

  it('counts every state apart, and names at most ten differences', () => {
    const tally = new LakePassNetTally();
    tally.versionRead();
    tally.add({ scopeId: 'unowned', owned: false });
    tally.add({ scopeId: 'old-bundle', owned: true });
    tally.add({ scopeId: 'garbled', owned: true, alarm: 'unreadable' });
    tally.add({ scopeId: 'new', owned: true, alarm: { state: 'never' } });
    tally.add({ scopeId: 'facet', owned: true, alarm: { state: 'never', unavailable: 'facet' } });
    tally.add({ scopeId: 'promoted', owned: true, alarm: { state: 'ran', digestChanged: true, compare: compare(0, 0) } });
    tally.add({ scopeId: 'late', owned: true, alarm: { state: 'overdue' } });
    tally.add({ scopeId: 'same', owned: true, alarm: { state: 'ran', compare: compare(0, 0) } });
    // Both took the same three rows: the only agreement here that says anything.
    tally.add({ scopeId: 'same-rows', owned: true, alarm: { state: 'ran', compare: { ...compare(0, 0), pass: summary(3), alarm: summary(3) } } });
    for (let i = 0; i < LAKE_PASS_NET_NAMED + 2; i++) tally.add({ scopeId: `differs-${i}`, owned: true, alarm: { state: 'armed', compare: compare(1, 0) } });
    const line = tally.line();
    expect(line).toMatchObject({
      substrat: 'lake-pass-net',
      mode: 'compare',
      scopes: 21,
      owned: 20,
      wouldSkip: 2,
      versionsRead: 1,
      alarm: { never: 2, armed: 12, ran: 3, overdue: 1, unavailable: 1, digestChanged: 1, noAnswer: 1, unreadable: 1 },
      compare: { judged: 15, withRows: 13, passRows: 15, alarmRows: 3, same: 3, differ: 12 },
    });
    expect(line.differences).toHaveLength(LAKE_PASS_NET_NAMED);
    expect(line.differences[0]).toEqual({ scopeId: 'differs-0', reason: 'unexplained', onlyPass: 1, onlyAlarm: 0 });
    expect('on' in line).toBe(false);
  });

  it('under on, counts what the hand-over did, and every scope behind its prune with how many days', () => {
    const tally = new LakePassNetTally('on');
    tally.add({ scopeId: 'quiet', owned: true, on: 'skipped' });
    tally.add({ scopeId: 'old-version', owned: true, on: 'unmarked', alarm: { state: 'overdue', lateDays: 4 } });
    tally.add({ scopeId: 'failed', owned: true, on: null });
    tally.add({ scopeId: 'taken', owned: true, on: { pruned: 0, handedOver: true, lapDays: 0, undrainedHours: 5 } });
    tally.add({ scopeId: 'behind', owned: true, on: { pruned: 500, handedOver: false, reason: 'its alarm prune is overdue', lateDays: 2, lapDays: 3 } });
    for (let i = 0; i < LAKE_PASS_NET_NAMED + 1; i++) tally.add({ scopeId: `r-${i}`, owned: true, on: { pruned: 1, handedOver: false, reason: `reason ${i}` } });
    const line = tally.line();
    expect(line).toMatchObject({
      mode: 'on',
      owned: 16,
      alarm: { overdue: 1, noAnswer: 0 },
      on: { skipped: 1, unmarked: 1, failed: 1, taken: 1, refused: 12 },
      late: {
        overdue: 2,
        overdueMaxDays: 4,
        behind: 1,
        behindMaxDays: 3,
        lakeHeld: 1,
        lakeHeldMaxHours: 5,
        named: [{ scopeId: 'old-version', overdueDays: 4 }, { scopeId: 'taken', undrainedHours: 5 }, { scopeId: 'behind', overdueDays: 2, lapDays: 3 }],
      },
    });
    // Ten reasons by name; the rest under one key.
    expect(Object.keys(line.on!.refusals)).toHaveLength(LAKE_PASS_NET_NAMED + 1);
    expect(line.on!.refusals).toMatchObject({ 'its alarm prune is overdue': 1, other: 2 });
  });
});
