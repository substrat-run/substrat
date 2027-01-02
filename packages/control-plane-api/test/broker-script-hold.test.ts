import { afterEach, describe, expect, it, vi } from 'vitest';
import { platformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { BROKER_SCRIPT_HOLD_MS, BROKER_SCRIPT_RENEW_MS, brokerScriptHolds } from '../src/broker-script-hold.js';

/** #3466: an upload has no end of its own, so its hold is taken anew for as long as it runs, and only so long. */
describe('the hold of an upload beside a broker move', () => {
  afterEach(() => void vi.useRealTimers());
  it.each(['release', 'keep'] as const)('is renewed while the write runs, and never after %s', async (end) => {
    vi.useFakeTimers();
    const taken: unknown[] = [];
    const holds = brokerScriptHolds(
      { holdStoreDriver: async (_a, input) => (taken.push(input), true), releaseStoreDriverHold: async () => undefined },
      platformActorId.parse(ulid()),
    );
    await holds.take(['acme--shop', 'acme--shop'], 'the upload');
    expect(taken).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(BROKER_SCRIPT_HOLD_MS);
    expect(taken.slice(1)).toEqual(Array(3).fill(expect.objectContaining({ mode: 'shared', renew: true, ttlMs: BROKER_SCRIPT_HOLD_MS })));
    await holds[end]();
    await vi.advanceTimersByTimeAsync(BROKER_SCRIPT_HOLD_MS);
    expect(taken).toHaveLength(4);
    expect(BROKER_SCRIPT_RENEW_MS * 2).toBeLessThan(BROKER_SCRIPT_HOLD_MS);
  });
});
