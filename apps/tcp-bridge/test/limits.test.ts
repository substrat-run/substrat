/**
 * The bridge's total and rate limits through real sockets, in a world of their own so their small
 * numbers bind nothing else. docs/rfc/region-tcp-bridge.md §7.
 */
import tls from 'node:tls';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { boot, type World } from './harness.js';

let w: World;
beforeAll(async () => {
  w = await boot({ total: 2, perAddress: 5, newPerAddressPerMinute: 1, preAuthShare: 1 }, { signInSignal: 'none' });
});
afterAll(() => w?.stop());

/** Opens a TLS connection and resolves with what it received once the server spoke or hung up. */
function greet(): Promise<{ sock: tls.TLSSocket; text: string }> {
  return new Promise((resolve) => {
    let text = '';
    const sock = tls.connect({ host: '127.0.0.1', port: w.bridgePort, ca: w.ca, servername: 'localhost' });
    sock.on('data', (b: Buffer) => {
      text += b.toString();
      if (text.includes('\r\n')) resolve({ sock, text });
    });
    sock.on('error', () => {});
    sock.on('close', () => resolve({ sock, text }));
  });
}

async function health(): Promise<{ open: number }> {
  return (await (await fetch(`http://127.0.0.1:${w.adminPort}/health`)).json()) as { open: number };
}

async function allClosed(): Promise<void> {
  for (const end = Date.now() + 5000; (await health()).open > 0; await new Promise((r) => setTimeout(r, 20)))
    if (Date.now() > end) throw new Error('connections never closed');
}

// One test: the rate limit counts every connection this world admitted, so its two halves share a clock.
it('counts connections still upgrading against the total, and refuses a source over its rate', async () => {
  // Three at once: each is admitted while the others' upgrades are still in flight.
  const all = await Promise.all([greet(), greet(), greet()]);
  expect(all.filter((c) => c.text.startsWith('* OK')).length).toBe(2);
  expect(w.logs().some((l) => l.event === 'refused' && l.reason === 'total')).toBe(true);
  for (const c of all) c.sock.destroy();
  await allClosed();

  // Two admitted so far; three more spend the burst of five (perAddress), and the sixth is refused.
  for (let i = 0; i < 3; i++) {
    const c = await greet();
    expect(c.text).toMatch(/^\* OK/);
    c.sock.destroy();
    await allClosed();
  }
  expect((await greet()).text).toBe('');
  expect(w.logs().some((l) => l.event === 'refused' && l.reason === 'rate')).toBe(true);
});
