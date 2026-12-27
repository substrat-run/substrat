/**
 * Three faults of the load tool found on a shared test machine: a sampler that outlived its run and threw from
 * its timer, a /health read with no time of its own, and an empty /proc/net/tcp read taken as unreadable.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { GuardError, countTimeWaitProc, retried } from '../load/guard.js';
import { readHealth } from '../load/health.js';
import { Peak } from '../load/peak.js';

describe('the memory sampler', () => {
  it('ends itself when the process is gone, keeping what it saw, and stopAll ends the rest', async () => {
    const gone = Object.assign(new Error('ENOENT: /proc/1/status'), { code: 'ENOENT' });
    let calls = 0;
    const p = new Peak(1, () => {
      if (++calls > 2) throw gone;
      return 42;
    }, 5);
    const other = new Peak(2, () => 7, 5);
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toBe(3); // thrown once, never read again, and nothing escaped the timer
    expect(Peak.live.has(p)).toBe(false);
    expect(p.stop()).toBe(42);
    expect(Peak.live.has(other)).toBe(true);
    Peak.stopAll();
    expect(Peak.live.size).toBe(0);
    expect(other.max).toBe(7);
  });
});

describe('/health', () => {
  it('a node that does not answer is a miss after its own time, and one that does is read', async () => {
    const hung = createServer(() => {});
    const ok = createServer((_, res) => res.end(JSON.stringify({ open: 3, buffered: 0, bufferEvicted: 0, notSignedIn: 0 })));
    await Promise.all([hung, ok].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
    try {
      const t = performance.now();
      expect(await readHealth((hung.address() as AddressInfo).port, 150)).toBeNull();
      expect(performance.now() - t).toBeLessThan(2000);
      expect(await readHealth((ok.address() as AddressInfo).port, 1000)).toMatchObject({ open: 3 });
    } finally {
      hung.closeAllConnections();
      hung.close();
      ok.close();
    }
  });
});

describe('an empty read of /proc/net/tcp', () => {
  const good = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:1F90 0100007F:C350 06 00000000:00000000 00:00000000 00000000     0        0 1 1 0000000000000000 100 0 0 10 0';

  it('is read again, and only one that stays empty is unreadable', () => {
    const wait = vi.fn();
    const reads = ['', good];
    expect(retried(() => countTimeWaitProc(reads.shift()!), 3, wait)).toBe(1);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(() => retried(() => countTimeWaitProc(''), 3, wait)).toThrow(GuardError);
    expect(wait).toHaveBeenCalledTimes(3); // one before the second try and the third of this call, the first call's included
  });
});
