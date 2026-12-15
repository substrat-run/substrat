import { afterEach, describe, it, expect, vi } from 'vitest';

/** An app's lockfile decides its zod, and from 4.5 zod refuses a date-time without seconds. */
describe('an instant written to the minute', () => {
  afterEach(() => {
    vi.doUnmock('zod');
    vi.resetModules();
  });

  it.each([
    ['an earlier one', 'zod-before-4-5', true],
    ['the zod of this workspace', 'zod', false],
  ])('is accepted and leaves with its seconds: %s', async (_, zod, zodTakesMinutes) => {
    vi.resetModules();
    const real = (await import(zod)) as typeof import('zod');
    vi.doMock('zod', () => real);
    const { instant } = await import('../src/ids.js');
    // The premise: without it the first row proves nothing.
    expect(real.z.string().datetime().safeParse('2026-12-11T09:00Z').success).toBe(zodTakesMinutes);

    expect(instant.parse('2026-12-11T09:00Z')).toBe('2026-12-11T09:00:00.000Z');
    expect(instant.parse('2026-12-11T09:00+01:00')).toBe('2026-12-11T08:00:00.000Z');
    for (const refused of ['2026-12-11T09:00', '2026-02-30T09:00Z', '2026-12-11T25:00Z', '2026-12-11']) {
      expect(instant.safeParse(refused).success, refused).toBe(false);
    }
  });
});
