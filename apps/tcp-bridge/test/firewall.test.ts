/**
 * The node's firewall rules, as `writeBridge` writes them (scripts/config.ts `renderFirewall`),
 * loaded into a throwaway Linux network namespace and probed with real connections: the limits
 * that hold before the TLS handshake, which workerd and so the bridge never see
 * (docs/rfc/region-tcp-bridge.md §7).
 *
 * Needs Linux, nftables and passwordless sudo, as CI's runners have; skipped anywhere else.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderFirewall } from '../scripts/config.js';
import type { Limits } from '../src/config.js';

const usable =
  process.platform === 'linux' &&
  spawnSync('sudo', ['-n', 'nft', '--version']).status === 0 &&
  spawnSync('sudo', ['-n', 'ip', 'netns', 'list']).status === 0;

const PORT = 9993;
const ns = `tcpb-${randomBytes(4).toString('hex')}`;
const dir = mkdtempSync(join(tmpdir(), 'tcp-bridge-nft-'));
const inNs = (...cmd: string[]) => execFileSync('sudo', ['-n', 'ip', 'netns', 'exec', ns, ...cmd], { encoding: 'utf8' });

/** The rules for the probe's port; `limits` as a node's config.json would set them. */
function load(limits: Partial<Limits> = {}): void {
  writeFileSync(join(dir, 'rules.nft'), renderFirewall([PORT], limits));
  inNs('nft', '-f', join(dir, 'rules.nft'));
}

/**
 * A refill fast enough not to bind, to test the counts alone. The burst is `perAddress`, so a
 * slower one (100,000 a minute) still dropped a SYN among 25 back-to-back attempts on CI.
 */
const unlimitedRate = { newPerAddressPerMinute: 6_000_000 };

/** Opens `n` connections to `dst` from `srcs` in turn, holding each (or closing it at once), and counts what happened. */
function probe(dst: string, srcs: string[], n: number, hold = true): { ok: number; reset: number; dropped: number } {
  return JSON.parse(inNs('python3', join(dir, 'probe.py'), dst, srcs.join(','), String(n), String(PORT), hold ? 'hold' : 'close')) as never;
}

beforeAll(() => {
  if (!usable) return;
  writeFileSync(
    join(dir, 'probe.py'),
    `import json, socket, sys, threading
dst, srcs, n, port, hold = sys.argv[1], sys.argv[2].split(','), int(sys.argv[3]), int(sys.argv[4]), sys.argv[5] == 'hold'
fam = socket.AF_INET6 if ':' in dst else socket.AF_INET
srv = socket.socket(fam); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind((dst, port)); srv.listen(500)
kept = []
threading.Thread(target=lambda: [kept.append(srv.accept()) for _ in iter(int, 1)], daemon=True).start()
held, out = [], {'ok': 0, 'reset': 0, 'dropped': 0}
for i in range(n):
    s = socket.socket(fam); s.settimeout(0.5); s.bind((srcs[i % len(srcs)], 0))
    try:
        s.connect((dst, port)); out['ok'] += 1
        held.append(s) if hold else s.close()
    except ConnectionRefusedError: out['reset'] += 1
    except (socket.timeout, TimeoutError): out['dropped'] += 1
print(json.dumps(out))
`,
  );
  execFileSync('sudo', ['-n', 'ip', 'netns', 'add', ns]);
  inNs('ip', 'link', 'set', 'lo', 'up');
  for (const a of ['2001:db8:1:2::1', '2001:db8:1:2::2', '2001:db8:1:2::99', '2001:db8:1:3::1'])
    inNs('ip', '-6', 'addr', 'add', `${a}/64`, 'dev', 'lo', 'nodad');
});

afterAll(() => {
  if (usable) spawnSync('sudo', ['-n', 'ip', 'netns', 'del', ns]);
  rmSync(dir, { recursive: true, force: true });
});

// A few seconds: each dropped connection waits out its 0.5 s connect timeout.
describe.skipIf(!usable)('the firewall before the handshake', { timeout: 30_000 }, () => {
  it('drops a source opening new connections faster than its rate, past a burst of its share', () => {
    load({ newPerAddressPerMinute: 10, perAddress: 10 });
    const r = probe('127.0.0.1', ['127.0.0.1'], 15, false); // each closed at once, so only the rate binds
    expect(r.ok).toBeGreaterThanOrEqual(10);
    expect(r.ok).toBeLessThanOrEqual(11);
    expect(r.dropped).toBe(15 - r.ok);
  });

  it('resets a source holding more than its share, counting an IPv6 /64 as one source', () => {
    load({ ...unlimitedRate, perAddress: 20 });
    expect(probe('127.0.0.2', ['127.0.0.3'], 25)).toEqual({ ok: 20, reset: 5, dropped: 0 });
    expect(probe('2001:db8:1:2::99', ['2001:db8:1:2::1', '2001:db8:1:2::2'], 25)).toEqual({ ok: 20, reset: 5, dropped: 0 });
    // Another /64 is another source.
    expect(probe('2001:db8:1:2::99', ['2001:db8:1:3::1'], 3)).toEqual({ ok: 3, reset: 0, dropped: 0 });
  });

  it('resets connections past the total across all sources, a tenth above the bridge’s own', () => {
    load({ ...unlimitedRate, total: 10 });
    const sources = Array.from({ length: 12 }, (_, i) => `127.0.1.${i + 1}`);
    expect(probe('127.0.0.4', sources, 12)).toEqual({ ok: 11, reset: 1, dropped: 0 });
  });

  it('refuses a new source while the per-source sets are full, rather than let it past them', () => {
    load({ ...unlimitedRate, sources: 2, perAddress: 3 });
    // Two sources fill the sets; a known one still gets in, the third is refused.
    expect(probe('127.0.0.5', ['127.0.2.1', '127.0.2.2', '127.0.2.1', '127.0.2.3', '127.0.2.3'], 5)).toEqual({ ok: 3, reset: 2, dropped: 0 });
  });

  it('admits 50 connections at once from one source under the first values', () => {
    load();
    expect(probe('2001:db8:1:2::99', ['2001:db8:1:2::1'], 50)).toEqual({ ok: 50, reset: 0, dropped: 0 });
  });

  it('forgets a source once its connections have closed', () => {
    load();
    probe('127.0.0.6', ['127.0.3.1'], 3); // the probe's exit closes all three
    // The rate set keeps it for two minutes, so the address is listed as this expects.
    expect(inNs('nft', 'list', 'set', 'inet', 'tcp_bridge', 'rate4')).toContain('127.0.3.1');
    const listed = () => inNs('nft', 'list', 'set', 'inet', 'tcp_bridge', 'conn4');
    const until = Date.now() + 10_000;
    while (listed().includes('127.0.3.1') && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    expect(listed()).not.toContain('127.0.3.1');
  });
});
