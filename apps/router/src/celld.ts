import { DurableObject } from 'cloudflare:workers';
import type { RateLimitPolicy } from '@substrat-run/contracts';

export { default } from './worker.js';

/** One fixed window per bucket and key. Only storage I/O between read and write,
 * so the object's input gate serializes concurrent attempts. */
export class RateLimitDO extends DurableObject {
  async take({ limit, period }: RateLimitPolicy): Promise<{ success: boolean }> {
    let window = await this.ctx.storage.get<{ until: number; count: number }>('window');
    const now = Date.now();
    if (!window || now >= window.until) window = { until: now + period * 1000, count: 0 };
    if (window.count >= limit) return { success: false };
    window.count++;
    await this.ctx.storage.put('window', window);
    return { success: true };
  }
}
