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
    let n = 0;
    const flaky = new Peak(3, () => {
      if (++n === 2) throw new Error('EIO');
      return 9;
    }, 5);
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toBe(3); // thrown once, never read again, and nothing escaped the timer
    expect(Peak.live.has(p)).toBe(false);
    expect(p.stop()).toBe(42);
    expect(Peak.live.has(other)).toBe(true);
    expect(Peak.live.has(flaky)).toBe(true); // a reading that failed for another reason does not end it, and is counted
    expect(flaky.missed).toBe(1);
    Peak.stopAll();
    expect(Peak.live.size).toBe(0);
    expect(other.max).toBe(7);
  });
});

describe('/health', () => {
  it('a node that does not answer is a miss after its own time, and one that does is read', async () => {
    const hung = createServer(() => {});
    const ok = createServer((req, res) => {
      if (req.url === '/health') res.end(JSON.stringify({ open: 3, buffered: 0, bufferEvicted: 0, notSignedIn: 0 }));
    });
    const sick = createServer((_, res) => res.writeHead(503).end(JSON.stringify({ error: 'busy' })));
    const odd = createServer((_, res) => res.end(JSON.stringify({ error: 'busy' })));
    await Promise.all([hung, ok, sick, odd].map((s) => new Promise<void>((r) => s.listen(0, '127.0.0.1', r))));
    try {
      const t = performance.now();
      expect(await readHealth((hung.address() as AddressInfo).port, 150)).toBeNull();
      expect(performance.now() - t).toBeLessThan(2000);
      expect(await readHealth((ok.address() as AddressInfo).port, 1000)).toMatchObject({ open: 3 });
      // An answer that is not a health reading is a miss too, whatever its body says.
      expect(await readHealth((sick.address() as AddressInfo).port, 1000)).toBeNull();
      expect(await readHealth((odd.address() as AddressInfo).port, 1000)).toBeNull();
    } finally {
      hung.closeAllConnections();
      hung.close();
      ok.close();
      sick.close();
      odd.close();
    }
  });
});

describe('/proc/net/tcp6', () => {
  // The header and rows as a 6.8 kernel writes them: `remote_address` where /proc/net/tcp says `rem_address`, 32-digit addresses.
  const tcp6 = [
    '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode',
    '   0: 00000000000000000000000001000000:1F90 00000000000000000000000001000000:C350 06 00000000:00000000 03:0000012A 00000000     0        0 0 3 0000000000000000',
    '   1: 00000000000000000000000001000000:1F90 00000000000000000000000001000000:C351 01 00000000:00000000 00:00000000 00000000     0        0 12345 1 0000000000000000 100 0 0 10 0',
  ].join('\n');

  it('is counted, and a refusal names the file it came from', () => {
    expect(countTimeWaitProc(tcp6, '/proc/net/tcp6')).toBe(1);
    expect(() => countTimeWaitProc('', '/proc/net/tcp6')).toThrow('unreadable /proc/net/tcp6: no header');
    expect(() => countTimeWaitProc(tcp6.replace('remote_address', 'peer_address'), '/proc/net/tcp6')).toThrow(GuardError);
    expect(() => countTimeWaitProc('')).toThrow('unreadable /proc/net/tcp: no header');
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
