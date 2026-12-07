import { describe, expect, it } from 'vitest';
import { versionRetirementJudgement } from '../src/version-retirement.js';

const DAY = 86_400_000;
const now = Date.parse('2026-12-06T10:00:00.000Z');
const daysOut = (d: number) => new Date(now + d * DAY).toISOString();

describe('a version retirement date (#3374 decision (c))', () => {
  it('is refused sooner than 90 days out, and stored as UTC at 90 days', () => {
    expect(() => versionRetirementJudgement('v', null, daysOut(89), now)).toThrow(/at least 90 days out/);
    expect(versionRetirementJudgement('v', null, '2027-03-06T11:00:00+01:00', now)).toBe('2027-03-06T10:00:00.000Z');
  });

  it('moves later only while staying 90 days out', () => {
    // A date set long ago may be close now: moving it later is still held to the full notice.
    expect(() => versionRetirementJudgement('v', daysOut(10), daysOut(20), now)).toThrow(/at least 90 days out/);
    expect(versionRetirementJudgement('v', daysOut(10), daysOut(95), now)).toBe(daysOut(95));
  });
});
