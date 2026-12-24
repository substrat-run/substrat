/**
 * A datetime across a clock change. The zone is set for this file only: Stockholm moves to summer
 * time at 02:00 on 29 March 2026 (02:00–03:00 does not exist) and back at 03:00 on 25 October
 * (02:00–03:00 happens twice).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { instantOf, toInstant, wallOf } from '../src/date-input-model.js';

// This package compiles without node's types; the one thing used from node is the zone.
declare const process: { env: Record<string, string | undefined> };

const was = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Europe/Stockholm';
});
afterAll(() => {
  if (was === undefined) delete process.env.TZ;
  else process.env.TZ = was;
});

describe('a datetime in a zone with daylight saving', () => {
  it('turns an ordinary wall time into the right instant and back', () => {
    expect(instantOf('2026-03-04T14:30')).toBe('2026-03-04T13:30:00.000Z');
    expect(instantOf('2026-07-04T14:30')).toBe('2026-07-04T12:30:00.000Z');
    expect(wallOf('2026-07-04T12:30:00Z')).toBe('2026-07-04T14:30');
  });

  it('refuses a time in the hour the clock skips, rather than moving it', () => {
    expect(instantOf('2026-03-29T02:30')).toBeNull();
    expect(instantOf('2026-03-29T01:59')).toBe('2026-03-29T00:59:00.000Z');
    expect(instantOf('2026-03-29T03:00')).toBe('2026-03-29T01:00:00.000Z');
  });

  it('takes the earlier of the two times in the hour the clock repeats, from a wall time', () => {
    expect(instantOf('2026-10-25T02:30')).toBe('2026-10-25T00:30:00.000Z');
  });

  it('keeps an instant exactly as given, however its wall time reads', () => {
    // 02:30 on the wall, but the SECOND time it happens: the wall time alone cannot say which.
    expect(wallOf('2026-10-25T01:30:00Z')).toBe('2026-10-25T02:30');
    expect(toInstant('2026-10-25T01:30:00Z')).toBe('2026-10-25T01:30:00.000Z');
    expect(toInstant('2026-03-04T13:30:45.123Z')).toBe('2026-03-04T13:30:45.123Z');
    expect(toInstant('2026-03-04T14:30:45+01:00')).toBe('2026-03-04T13:30:45.000Z');
  });

  it('keeps the seconds of a wall time that has them', () => {
    expect(instantOf('2026-03-04T14:30:45')).toBe('2026-03-04T13:30:45.000Z');
    expect(toInstant('nope')).toBeNull();
  });
});
