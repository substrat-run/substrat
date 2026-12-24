import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  clamp,
  dateOrder,
  formatDate,
  formatRange,
  inRange,
  instantOf,
  isDisabled,
  monthGrid,
  moveFocus,
  parseDate,
  parseRange,
  parseTime,
  pickInRange,
  splitWall,
  wallOf,
  weekOrder,
  weekStartOf,
  weekdayOf,
} from '../src/date-input-model.js';

describe('calendar arithmetic', () => {
  it('moves by days and months in UTC, clamping to a month’s last day', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2024-02-28', 2)).toBe('2024-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15');
    expect(addMonths('2026-01-15', -13)).toBe('2024-12-15');
    expect(weekdayOf('2026-03-04')).toBe(3);
  });

  it('draws six full weeks starting on the week’s first day, whatever it is', () => {
    const monday = monthGrid('2026-03-14', 1);
    expect(monday).toHaveLength(6);
    expect(monday.every((week) => week.length === 7)).toBe(true);
    expect(monday[0]![0]).toBe('2026-02-23'); // 1 March 2026 is a Sunday
    expect(monthGrid('2026-03-14', 0)[0]![0]).toBe('2026-03-01');
    expect(weekOrder(1)).toEqual([1, 2, 3, 4, 5, 6, 0]);
  });

  it('owns the grid keys the way the date-picker pattern says, and no others', () => {
    const at = '2026-03-04'; // a Wednesday
    expect(moveFocus(at, 'ArrowRight', false, 1)).toBe('2026-03-05');
    expect(moveFocus(at, 'ArrowUp', false, 1)).toBe('2026-02-25');
    expect(moveFocus(at, 'Home', false, 1)).toBe('2026-03-02');
    expect(moveFocus(at, 'End', false, 1)).toBe('2026-03-08');
    expect(moveFocus(at, 'Home', false, 0)).toBe('2026-03-01');
    expect(moveFocus(at, 'PageDown', false, 1)).toBe('2026-04-04');
    expect(moveFocus(at, 'PageUp', true, 1)).toBe('2025-03-04');
    expect(moveFocus(at, 'a', false, 1)).toBeNull();
  });

  it('refuses a day outside min and max, and clamps into them', () => {
    expect(isDisabled('2026-03-01', '2026-03-02', '2026-03-09')).toBe(true);
    expect(isDisabled('2026-03-09', '2026-03-02', '2026-03-09')).toBe(false);
    expect(clamp('2026-04-01', undefined, '2026-03-09')).toBe('2026-03-09');
    expect(clamp('2026-01-01', '2026-03-02')).toBe('2026-03-02');
  });
});

describe('typed dates', () => {
  it('reads ISO whatever the language, and the language’s own order otherwise', () => {
    expect(parseDate('2026-04-03', 'en-US')).toBe('2026-04-03');
    expect(parseDate('3/4/2026', 'en-US')).toBe('2026-03-04');
    expect(parseDate('3/4/2026', 'en-GB')).toBe('2026-04-03');
    expect(parseDate('3.4.2026', 'de')).toBe('2026-04-03');
    expect(parseDate('2026/4/3', 'en-US')).toBe('2026-04-03');
    expect(parseDate('3/4/26', 'en-GB')).toBe('2026-04-03');
    expect(parseDate('20260403', 'sv')).toBe('2026-04-03');
    expect(parseDate('03042026', 'en-GB')).toBe('2026-04-03');
  });

  it('refuses what is not a real date', () => {
    for (const bad of ['', 'soon', '2026-02-30', '31/2/2026', '13/13/2026', '1/2']) expect(parseDate(bad, 'en-GB')).toBeNull();
  });

  it('writes a date as the language does, and the order and separator follow it', () => {
    expect(formatDate('2026-04-03', 'en-US')).toBe('04/03/2026');
    expect(formatDate('2026-04-03', 'en-GB')).toBe('03/04/2026');
    expect(formatDate('2026-04-03', 'sv')).toBe('2026-04-03');
    expect(dateOrder('en-US').order).toEqual(['m', 'd', 'y']);
    expect(dateOrder('de').separator).toBe('.');
    // what is written reads back as the same day
    for (const lang of ['en-US', 'en-GB', 'sv', 'de', 'ja']) expect(parseDate(formatDate('2026-04-03', lang), lang)).toBe('2026-04-03');
  });

  it('knows the week’s first day from the language, Monday when the browser cannot say', () => {
    expect([0, 1, 6]).toContain(weekStartOf('en-US'));
    expect(weekStartOf('not a language')).toBe(1);
  });
});

describe('time and datetime', () => {
  it('reads a time the ways people write it', () => {
    expect(parseTime('9:05')).toBe('09:05');
    expect(parseTime('09.05')).toBe('09:05');
    expect(parseTime('0905')).toBe('09:05');
    expect(parseTime('24:00')).toBeNull();
    expect(parseTime('9:5')).toBeNull();
  });

  it('turns a wall time into an instant and back, in the browser’s zone', () => {
    expect(splitWall('2026-03-04T14:30')).toEqual({ date: '2026-03-04', time: '14:30' });
    expect(splitWall('2026-03-04')).toBeNull();
    const instant = instantOf('2026-03-04T14:30')!;
    expect(instant).toMatch(/^2026-03-0[345]T\d{2}:\d{2}:00\.000Z$/);
    expect(wallOf(instant)).toBe('2026-03-04T14:30');
    expect(wallOf('2026-03-04T14:30')).toBe('2026-03-04T14:30');
    expect(instantOf('nope')).toBeNull();
  });
});

describe('ranges', () => {
  it('reads and writes the ISO interval, swapping a backwards one', () => {
    expect(parseRange('2026-03-01/2026-03-07')).toEqual({ start: '2026-03-01', end: '2026-03-07' });
    expect(parseRange('2026-03-07/2026-03-01')).toEqual({ start: '2026-03-01', end: '2026-03-07' });
    expect(parseRange('2026-03-01/')).toEqual({ start: '2026-03-01', end: '' });
    expect(parseRange('')).toEqual({ start: '', end: '' });
    expect(parseRange('2026-03-01')).toEqual({ start: '2026-03-01', end: '' });
    expect(parseRange('a/b')).toBeNull();
    expect(formatRange({ start: '2026-03-01', end: '2026-03-07' })).toBe('2026-03-01/2026-03-07');
    expect(formatRange({ start: '', end: '' })).toBe('');
  });

  it('picks start, then end, swaps a second pick before the first, and starts over on a finished range', () => {
    let r = pickInRange({ start: '', end: '' }, '2026-03-10');
    expect(r).toEqual({ start: '2026-03-10', end: '' });
    expect(pickInRange(r, '2026-03-04')).toEqual({ start: '2026-03-04', end: '2026-03-10' });
    r = pickInRange(r, '2026-03-12');
    expect(r).toEqual({ start: '2026-03-10', end: '2026-03-12' });
    expect(pickInRange(r, '2026-03-20')).toEqual({ start: '2026-03-20', end: '' });
    expect(inRange('2026-03-11', r)).toBe(true);
    expect(inRange('2026-03-10', r)).toBe(false);
  });
});
