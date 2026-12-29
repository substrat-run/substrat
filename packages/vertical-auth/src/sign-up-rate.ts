/**
 * How many newcomers one install's open sign-up admits a minute (#2773), counted in the identity
 * object's own memory: no row, no migration, one place per tenant (every admission ends in this
 * object's `bindNewcomer`, and the object runs one request at a time).
 *
 * A fixed window of `WINDOW_MS` opens at the first admission after the last one closed, and takes
 * up to the limit. So the limit is exact while the object stays in memory, and an eviction forgets
 * the count: after one, the window starts again, and at most one more limit's worth of people is
 * admitted in the minute it happened in. Two adjacent windows can also admit twice the limit in
 * less than a minute across their edge. It is a brake on a flood, not a ledger.
 */
export const SIGN_UP_WINDOW_MS = 60_000;

export class SignUpRate {
  private readonly windows = new Map<string, { opened: number; taken: number }>();

  /**
   * Take one admission of `scopeId`, if the limit allows it now. `limit` is what the install said:
   * 0 admits nobody. The count is the caller's reservation, spent whether or not the admission then
   * completes, so a failure on the way never gives a flood a free retry.
   */
  take(scopeId: string, limit: number, now: number): boolean {
    for (const [id, w] of this.windows) if (now - w.opened >= SIGN_UP_WINDOW_MS || now < w.opened) this.windows.delete(id);
    if (!Number.isSafeInteger(limit) || limit <= 0) return false;
    const w = this.windows.get(scopeId) ?? { opened: now, taken: 0 };
    if (w.taken >= limit) return false;
    w.taken += 1;
    this.windows.set(scopeId, w);
    return true;
  }
}
