import { describe, expect, it } from 'vitest';
import { holding, PERSON_LOCK_LEASE_MS, PersonLocks } from '../src/person-locks.js';

/** K-71: a person's writes hold their lock, and a holder that never releases loses it with its lease. */
describe("a person's lock", () => {
  it('lets the next holders in, in turn, once the lease of one that never released runs out', async () => {
    expect(PERSON_LOCK_LEASE_MS).toBe(30_000);
    const locks = new PersonLocks(20);
    const order: string[] = [];
    const lost = await locks.acquire('p'); // a caller reset mid-change: it never releases in time
    const next = holding(locks, 'p', async () => void order.push('next'));
    const after = holding(locks, 'p', async () => void order.push('after'));
    await Promise.all([next, after]);
    // Its release, arriving after the lease ran out, holds nothing.
    await locks.release('p', lost);
    expect(order).toEqual(['next', 'after']);
  });
});
