import { describe, expect, it } from 'vitest';
import { preferredWaitSeconds, WAIT_DEFAULT_SECONDS, WAIT_MAX_SECONDS } from '../src/declared-wait.js';

describe('preferredWaitSeconds (RFC 7240)', () => {
  it.each([
    [undefined, WAIT_DEFAULT_SECONDS],
    ['return=minimal', WAIT_DEFAULT_SECONDS],
    ['respond-async', 0],
    ['respond-async, wait=3', 3],
    ['wait=600', WAIT_MAX_SECONDS],
    ['wait=-1', WAIT_DEFAULT_SECONDS],
    ['Wait="7"', 7],
  ])('reads %s as %d', (prefer, seconds) => {
    expect(preferredWaitSeconds(prefer)).toBe(seconds);
  });
});
