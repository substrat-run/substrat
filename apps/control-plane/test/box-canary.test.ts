import { describe, expect, it, vi } from 'vitest';
import { boxCanaryOf } from '../src/box-canary.js';

describe('BOX_CANARY (#3464)', () => {
  it('is off unset and when off, names its seeding mode, and is off on a value it does not know', () => {
    const warn = vi.fn();
    expect([undefined, '', 'off', ' OFF '].map((v) => boxCanaryOf(v, warn))).toEqual(['off', 'off', 'off', 'off']);
    expect([' fresh-only', 'Adopt-Oldest'].map((v) => boxCanaryOf(v, warn))).toEqual(['fresh-only', 'adopt-oldest']);
    expect(warn).not.toHaveBeenCalled();
    // No shorthand for on: which seeding mode a directory takes is the owner's choice.
    expect(boxCanaryOf('on', warn)).toBe('off');
    expect(warn).toHaveBeenCalledOnce();
  });
});
