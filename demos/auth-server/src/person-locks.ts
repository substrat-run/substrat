/**
 * One person's writes, one at a time (K-71): a lock per person, held where the person is.
 *
 * A SCIM change of a person reads them, judges the write, takes claims, applies it and gives back
 * what it replaced, with an `await` between each step on a partitioned issuer. Two changes of one
 * person that interleave can leave a value in the row that no claim holds: one sets back the value
 * the other is replacing, its claim landing before the other's release. Holding this lock across
 * the whole change makes them run in turn.
 *
 * Held in memory by the object holding the person: their partition, or the issuer's own object
 * when it is one object. A holder that never releases (its caller reset mid-change) loses the lock
 * when its lease runs out, so one lost request cannot stop a person's provisioning for good.
 */

/** How long a holder keeps a person's lock without releasing it. */
export const PERSON_LOCK_LEASE_MS = 30_000;

export interface PersonLock {
  /** Wait for `personId`'s lock, then hold it: answers the token that releases it. */
  acquire(personId: string): Promise<string>;
  /** Release the lock `token` holds; a token whose lease ran out releases nothing. */
  release(personId: string, token: string): Promise<void>;
}

export class PersonLocks implements PersonLock {
  /** Per person, the promise the next holder waits for. */
  readonly #tails = new Map<string, Promise<void>>();
  /** Per held token, what frees it. */
  readonly #held = new Map<string, () => void>();

  constructor(private readonly leaseMs = PERSON_LOCK_LEASE_MS) {}

  async acquire(personId: string): Promise<string> {
    const before = this.#tails.get(personId) ?? Promise.resolve();
    let free!: () => void;
    const mine = new Promise<void>((resolve) => (free = resolve));
    const tail = before.then(() => mine);
    this.#tails.set(personId, tail);
    await before;
    const token = crypto.randomUUID();
    const lease = setTimeout(() => void this.release(personId, token), this.leaseMs);
    this.#held.set(token, () => {
      clearTimeout(lease);
      free();
      if (this.#tails.get(personId) === tail) this.#tails.delete(personId);
    });
    return token;
  }

  async release(_personId: string, token: string): Promise<void> {
    const free = this.#held.get(token);
    if (!free) return;
    this.#held.delete(token);
    free();
  }
}

/** Run `fn` holding `personId`'s lock in `lock`, releasing it however `fn` ends. */
export async function holding<T>(lock: PersonLock, personId: string, fn: () => Promise<T>): Promise<T> {
  const token = await lock.acquire(personId);
  try {
    return await fn();
  } finally {
    await lock.release(personId, token);
  }
}
