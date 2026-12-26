import { describe, expect, it } from 'vitest';
import { LAKE_BEHIND_CAP, lakeBehindApply, lakeBehindToday, lakeBehindVisits } from '../src/lake-behind.js';

/** #3540 (c): the scopes `LAKE_PASS_NET=on` still visits outside their own hour, for the rest of a UTC day. */
describe('the lake behind set', () => {
  const at = (hour: number, day = 2) => Date.UTC(2027, 0, day, hour, 30);

  it('adds what took no hand-over, removes what took one, records the hour, and reads empty the next day', () => {
    let state = lakeBehindApply(undefined, { add: ['a', 'b'], remove: [], hour: 3 }, at(3));
    state = lakeBehindApply(state, { add: ['c'], remove: ['a'], hour: 4 }, at(4));
    expect(state).toEqual({ day: '2027-01-02', scopes: ['b', 'c'], full: false, hours: [3, 4] });
    expect(lakeBehindToday(state, at(0, 3))).toEqual({ day: '2027-01-03', scopes: [], full: false, hours: [] });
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
});
