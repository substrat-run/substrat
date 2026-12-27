import { describe, expect, it } from 'vitest';
import { MAX_RETENTION_DAYS, retentionWindowDays, scopeRetentionDays } from '../src/owned-reaps.js';

/** Every spelling `Number()` would read as a number of days that is not whole decimal digits. */
const NOT_DIGITS = ['0x1e', '0b11', '0o7', '1e1', '+5', '1.0', '-1', '1.5', 'abc', '5d', '1_0', '٣'];

describe('the retention windows', () => {
  it.each([[undefined, undefined], ['', undefined], [' ', undefined], ['0', undefined], ...NOT_DIGITS.map((r) => [r, undefined]), ['1', 1], [' 30 ', 30], ['007', 7]])(
    'the archive window %j reads as %j: a window below a day is no window, never "at once"',
    (raw, days) => expect(scopeRetentionDays(raw as string | undefined)).toBe(days),
  );

  it.each([[undefined, undefined], ['', undefined], ['0', 0], ['1', 1], ['30', 30], ...NOT_DIGITS.map((r) => [r, undefined])])(
    'the tenant and backup window %j reads as %j: 0 is kept, only whole decimal digits count',
    (raw, days) => expect(retentionWindowDays(raw as string | undefined)).toBe(days),
  );

  it('reads nothing past what a Date holds, so the date arithmetic of a window that was read cannot throw', () => {
    for (const raw of ['1e21', '9007199254740993', String(MAX_RETENTION_DAYS + 1), '9'.repeat(400)]) {
      expect(retentionWindowDays(raw)).toBeUndefined();
      expect(scopeRetentionDays(raw)).toBeUndefined();
    }
    expect(retentionWindowDays(String(MAX_RETENTION_DAYS))).toBe(MAX_RETENTION_DAYS);
    const now = Date.now();
    expect(() => new Date(now + MAX_RETENTION_DAYS * 86_400_000).toISOString()).not.toThrow();
    expect(() => new Date(now - MAX_RETENTION_DAYS * 86_400_000).toISOString()).not.toThrow();
  });
});
