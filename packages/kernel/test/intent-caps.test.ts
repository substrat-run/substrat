/**
 * B18 (K-74, owner decision 2026-12-08): the one rule both adapters decide a lifted cap by. The
 * contract suite holds the adapters to it on a live and a shadow scope; this holds every other
 * combination, the switch left off among them.
 */
import { describe, expect, it } from 'vitest';
import {
  assertPlatformRequestRoom,
  intentCapsLifted,
  isPlatformRequestRefusal,
  MAX_PENDING_BROKER_LIVE_REQUESTS,
  type IntentCapsFacts,
} from '../src/platform-request-cap.js';

const live: IntentCapsFacts = { switched: true, broker: true, mode: 'live', environment: null };

describe('intentCapsLifted', () => {
  it.each<[string, Partial<IntentCapsFacts>, boolean]>([
    ['production, live, broker bound, switch on', {}, true],
    ['the switch off (the default)', { switched: false }, false],
    ['no broker bound (a version without the platform broker)', { broker: false }, false],
    ['shadow, whose delivery is still the drain', { mode: 'shadow' }, false],
    ['off', { mode: null }, false],
    ['a named environment, live', { environment: 'staging' }, false],
  ])('%s', (_name, change, lifted) => {
    expect(intentCapsLifted({ ...live, ...change })).toBe(lifted);
  });
});

describe('the broker-live ceiling', () => {
  it('refuses at MAX_PENDING_BROKER_LIVE_REQUESTS, as the same marked refusal the cap throws', () => {
    expect(() => assertPlatformRequestRoom(MAX_PENDING_BROKER_LIVE_REQUESTS - 1, undefined, MAX_PENDING_BROKER_LIVE_REQUESTS)).not.toThrow();
    let refusal: unknown;
    try {
      assertPlatformRequestRoom(MAX_PENDING_BROKER_LIVE_REQUESTS, undefined, MAX_PENDING_BROKER_LIVE_REQUESTS);
    } catch (err) {
      refusal = err;
    }
    expect(isPlatformRequestRefusal(refusal)).toBe(true);
    expect((refusal as Error).message).toBe('too many pending platform requests (256); retry once some have drained');
  });
});
