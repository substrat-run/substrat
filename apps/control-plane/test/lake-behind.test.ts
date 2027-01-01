import { describe, expect, it } from 'vitest';
import { LAKE_BEHIND_CAP, lakeBehindApply, lakeBehindToday, lakeBehindVisits, lakeHourTaken } from '../src/lake-behind.js';

/** #3540 (c): the scopes `LAKE_PASS_NET=on` still visits outside their own hour, for the rest of a UTC day. */
describe('the lake behind set', () => {
  const at = (hour: number, day = 2) => Date.UTC(2027, 0, day, hour, 30);

  it('adds what took no hand-over, removes what took one, records the hour, and reads empty the next day', () => {
    let state = lakeBehindApply(undefined, { add: ['a', 'b'], remove: [], hour: 3 }, at(3));
    state = lakeBehindApply(state, { add: ['c'], remove: ['a'], hour: 4 }, at(4));
    expect(state).toEqual({ day: '2027-01-02', scopes: ['b', 'c'], full: false, hours: [3, 4], seq: 2, addedAt: { b: 1, c: 2 } });
    expect(lakeBehindToday(state, at(0, 3))).toEqual({ day: '2027-01-03', scopes: [], full: false, hours: [], seq: 2 });
  });

  it('is full for the rest of the day past its cap, which visits every scope', () => {
    const many = Array.from({ length: LAKE_BEHIND_CAP + 1 }, (_, i) => `s${i}`);
    const full = lakeBehindApply(undefined, { add: many, remove: [], hour: 5 }, at(5));
    expect(full).toMatchObject({ full: true, scopes: [] });
    expect(lakeBehindApply(full, { add: [], remove: ['s1'], hour: 6 }, at(6)).full).toBe(true);
    expect(lakeBehindVisits(full, { scopeId: 'other', hour: 9 }, at(6))).toBe('full');
  });

  it('visits a scope it holds, one whose hour today had no pass, and every one when unreadable', () => {
    const state = lakeBehindApply(undefined, { add: ['late'], remove: [], hour: 2 }, at(5));
    expect(lakeBehindVisits(state, { scopeId: 'late', hour: 9 }, at(5))).toBe('behind');
    expect(lakeBehindVisits(state, { scopeId: 'ok', hour: 2 }, at(5))).toBeNull();
    expect(lakeBehindVisits(state, { scopeId: 'missed', hour: 3 }, at(5))).toBe('missed-hour');
    // An hour still to come today is no missed hour.
    expect(lakeBehindVisits(state, { scopeId: 'later', hour: 7 }, at(5))).toBeNull();
    expect(lakeBehindVisits('unreadable', { scopeId: 'ok', hour: 2 }, at(5))).toBe('unreadable');
  });

  it('leaves a scope out in its hour once a pass of the hour recorded it today, unless it is behind, full or unread', () => {
    const state = lakeBehindApply(undefined, { add: ['late'], remove: [], hour: 5 }, at(5));
    expect(lakeHourTaken(state, { scopeId: 'ok', hour: 5 }, at(5))).toBe(true);
    expect(lakeHourTaken(state, { scopeId: 'late', hour: 5 }, at(5))).toBe(false);
    expect(lakeHourTaken(state, { scopeId: 'ok', hour: 6 }, at(6))).toBe(false);
    // Yesterday's record is not today's.
    expect(lakeHourTaken(state, { scopeId: 'ok', hour: 5 }, at(5, 3))).toBe(false);
    expect(lakeHourTaken({ ...state, full: true, scopes: [] }, { scopeId: 'ok', hour: 5 }, at(5))).toBe(false);
    expect(lakeHourTaken('unreadable', { scopeId: 'ok', hour: 5 }, at(5))).toBe(false);
  });

  it('records a missed hour a pass covered, so the passes after it no longer visit its scopes for it', () => {
    const state = lakeBehindApply(undefined, { add: [], remove: [], hour: 6, covered: [3, 99] }, at(6));
    expect(state.hours).toEqual([3, 6]);
    expect(lakeBehindVisits(state, { scopeId: 'was-missed', hour: 3 }, at(7))).toBeNull();
  });

  it('keeps an entry another writer added after the pass read the set, when the pass removes that scope', () => {
    const read = lakeBehindApply(undefined, { add: ['a', 'b', 'c'], remove: [], hour: -1 }, at(5));
    // While the pass runs: `b`, already there, asks again, and `d` asks for the first time.
    const during = lakeBehindApply(read, { add: ['b', 'd'], remove: [], hour: -1 }, at(5));
    const pass = { add: [], remove: ['a', 'b', 'd'], hour: 5 };
    expect(lakeBehindApply(during, { ...pass, seen: read.seq! }, at(5)).scopes).toEqual(['b', 'c', 'd']);
    // A pass that could not read the set removes nothing; the next one that reads it does.
    expect(lakeBehindApply(during, { ...pass, seen: -1 }, at(5)).scopes).toEqual(['a', 'b', 'c', 'd']);
    expect(lakeBehindApply(during, { ...pass, seen: during.seq! }, at(5)).scopes).toEqual(['c']);
    // The count goes on over midnight, so yesterday's reading removes nothing added today.
    const next = lakeBehindApply(during, { add: ['a'], remove: [], hour: -1 }, at(0, 3));
    expect(lakeBehindApply(next, { ...pass, seen: during.seq! }, at(0, 3)).scopes).toEqual(['a']);
  });

  it("records no hour of yesterday's from a pass that ends after midnight", () => {
    const over = { add: ['a'], remove: [], hour: 23, covered: [0] };
    expect(lakeBehindApply(undefined, { ...over, day: '2027-01-02' }, at(0, 3))).toMatchObject({ scopes: ['a'], hours: [] });
    expect(lakeBehindApply(undefined, { ...over, day: '2027-01-03' }, at(0, 3)).hours).toEqual([0]);
  });
});
