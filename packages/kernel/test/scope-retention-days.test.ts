import { describe, expect, it } from 'vitest';
import { scopeRetentionDays } from '../src/owned-reaps.js';

describe('the archive retention window', () => {
  it.each([[undefined, undefined], ['', undefined], [' ', undefined], ['0', undefined], ['-1', undefined], ['abc', undefined], ['1.5', undefined], ['1', 1], ['30', 30]])(
    '%j reads as %j: a window below a day is no window, never "at once"',
    (raw, days) => expect(scopeRetentionDays(raw)).toBe(days),
  );
});
