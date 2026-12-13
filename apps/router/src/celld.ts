import { DurableObject } from 'cloudflare:workers';
import type { RateLimitPolicy } from '@substrat-run/contracts';

export { default } from './worker.js';

/** One in-memory window per bucket and key. Eviction resets the budget early
 * so even a stream of unique credentials leaves no durable counters. */
export class RateLimitDO extends DurableObject {
  private window?: { until: number; count: number };

  take({ limit, period }: RateLimitPolicy): { success: boolean } {
    const now = Date.now();
    if (!this.window || now >= this.window.until) this.window = { until: now + period * 1000, count: 0 };
    if (this.window.count >= limit) return { success: false };
    this.window.count++;
    return { success: true };
  }
}
