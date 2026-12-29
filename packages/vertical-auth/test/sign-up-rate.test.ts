import { describe, expect, it } from 'vitest';
import { SIGN_UP_WINDOW_MS, SignUpRate } from '../src/sign-up-rate.js';

describe('open sign-up’s per-minute count (#2773)', () => {
  it('takes up to the limit in a window, then none until it has passed', () => {
    const rate = new SignUpRate();
    const taken = [0, 1, 2, 3].map((n) => rate.take('s', 3, 1_000 + n));
    expect(taken).toEqual([true, true, true, false]);
    expect(rate.take('s', 3, 1_000 + SIGN_UP_WINDOW_MS - 1)).toBe(false);
    expect(rate.take('s', 3, 1_000 + SIGN_UP_WINDOW_MS)).toBe(true);
  });

  it('counts each scope on its own, and takes nothing for a limit of 0 or one that is no count', () => {
    const rate = new SignUpRate();
    expect(rate.take('a', 1, 0)).toBe(true);
    expect(rate.take('b', 1, 0)).toBe(true);
    expect(rate.take('a', 1, 1)).toBe(false);
    for (const limit of [0, -1, 1.5, Number.NaN]) expect(rate.take('c', limit, 0)).toBe(false);
  });

  it('forgets nothing it should keep, and a fresh object forgets all: an eviction starts the window again', () => {
    expect(new SignUpRate().take('a', 1, 5)).toBe(true);
    const rate = new SignUpRate();
    expect(rate.take('a', 1, 5)).toBe(true);
    expect(rate.take('a', 1, 6)).toBe(false);
    // The clock stepping back opens a new window, rather than holding a scope shut for the step.
    expect(rate.take('a', 1, 4)).toBe(true);
  });
});
