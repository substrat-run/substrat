/**
 * A node-wide budget for bytes held in buffers, both directions, over every connection. Each
 * connection may hold a window of 256 KiB each way (RFC §6), so a thousand clients that stop
 * reading could together hold more than the unit's memory cap, and the cap kills every connection
 * at once. Over the budget, the slowest connection is closed first. Pure: no sockets, no clock.
 * docs/rfc/region-tcp-bridge.md §7.
 */

/** What the budget asks of one connection. */
export interface Holder {
  /** Bytes this connection holds now, as it has told the budget. */
  buffered(): number;
  /** When its oldest unfinished transfer began, or 0 if none: the longer ago, the slower. */
  slowSince(): number;
  /**
   * Ends the connection. Called from another connection's event, so it only marks it: a socket may
   * not be used from another request's context, and the connection's own timer closes it.
   */
  evict(): void;
}

export class BufferBudget {
  /** Connections closed for holding too much, since the node started. */
  evicted = 0;
  private held = 0;
  private holders = new Map<string, Holder>();

  constructor(readonly limit: number) {}

  /** Bytes held, as connections have told the budget. */
  get used(): number {
    return this.held;
  }

  join(id: string, h: Holder): void {
    this.holders.set(id, h);
  }

  /** A connection ended (or was evicted): what it held is no longer counted. Safe to call twice. */
  leave(id: string): void {
    const h = this.holders.get(id);
    if (!h) return;
    this.holders.delete(id);
    this.held = Math.max(0, this.held - h.buffered());
  }

  /** `n` bytes more (or fewer, if negative) are held by a connection that has joined. */
  add(n: number, now: number): void {
    this.held = Math.max(0, this.held + n);
    if (n > 0) this.enforce(now);
  }

  /** While over the limit, evicts the slowest holder; ties go to the one holding most. */
  private enforce(now: number): void {
    while (this.held > this.limit) {
      let victim: [string, Holder] | undefined;
      let worst = -1;
      let most = -1;
      for (const entry of this.holders) {
        const b = entry[1].buffered();
        if (b <= 0) continue;
        const since = entry[1].slowSince();
        const age = since > 0 ? now - since : 0;
        if (age > worst || (age === worst && b > most)) {
          victim = entry;
          worst = age;
          most = b;
        }
      }
      if (!victim) return;
      this.leave(victim[0]);
      this.evicted++;
      victim[1].evict();
    }
  }
}
