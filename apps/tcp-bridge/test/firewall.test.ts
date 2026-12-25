/**
 * The node's firewall rules (deploy/tcp-bridge.nft), loaded into a throwaway Linux network
 * namespace and probed with real connections: the limits that hold before the TLS handshake,
 * which workerd and so the bridge never see (docs/rfc/region-tcp-bridge.md §7).
 *
 * Needs Linux, nftables and passwordless sudo, as CI's runners have; skipped anywhere else.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const usable =
  process.platform === 'linux' &&
  spawnSync('sudo', ['-n', 'nft', '--version']).status === 0 &&
  spawnSync('sudo', ['-n', 'ip', 'netns', 'list']).status === 0;

const PORT = 9993;
const ns = `tcpb-${randomBytes(4).toString('hex')}`;
const dir = mkdtempSync(join(tmpdir(), 'tcp-bridge-nft-'));
const inNs = (...cmd: string[]) => execFileSync('sudo', ['-n', 'ip', 'netns', 'exec', ns, ...cmd], { encoding: 'utf8' });

/** The shipped rules, aimed at the probe's port; `lift` turns the rate limit off to test the count alone. */
function load(lift = false): void {
  let rules = readFileSync(join(import.meta.dirname, '..', 'deploy', 'tcp-bridge.nft'), 'utf8').replace('{ 993 }', `{ ${PORT} }`);
  if (lift) rules = rules.replaceAll('limit rate over 30/minute burst 10 packets', 'limit rate over 100000/minute burst 100000 packets');
  writeFileSync(join(dir, 'rules.nft'), rules);
  inNs('nft', '-f', join(dir, 'rules.nft'));
}

/** Opens `n` connections to `dst` from `srcs` in turn, holding each, and counts what happened. */
function probe(dst: string, srcs: string[], n: number): { ok: number; reset: number; dropped: number } {
  return JSON.parse(inNs('python3', join(dir, 'probe.py'), dst, srcs.join(','), String(n), String(PORT))) as never;
}

beforeAll(() => {
  if (!usable) return;
  writeFileSync(
    join(dir, 'probe.py'),
    `import json, socket, sys, threading
dst, srcs, n, port = sys.argv[1], sys.argv[2].split(','), int(sys.argv[3]), int(sys.argv[4])
fam = socket.AF_INET6 if ':' in dst else socket.AF_INET
srv = socket.socket(fam); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind((dst, port)); srv.listen(500)
kept = []
threading.Thread(target=lambda: [kept.append(srv.accept()) for _ in iter(int, 1)], daemon=True).start()
held, out = [], {'ok': 0, 'reset': 0, 'dropped': 0}
for i in range(n):
    s = socket.socket(fam); s.settimeout(0.5); s.bind((srcs[i % len(srcs)], 0))
    try:
        s.connect((dst, port)); held.append(s); out['ok'] += 1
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
  it('drops a source opening new connections faster than 30 a minute, past a burst of 10', () => {
    load();
    const r = probe('127.0.0.1', ['127.0.0.1'], 15);
    expect(r.ok).toBeGreaterThanOrEqual(10);
    expect(r.ok).toBeLessThanOrEqual(11);
    expect(r.dropped).toBe(15 - r.ok);
  });

  it('resets a source holding more than 20, counting an IPv6 /64 as one source', () => {
    load(true);
    expect(probe('127.0.0.2', ['127.0.0.3'], 25)).toEqual({ ok: 20, reset: 5, dropped: 0 });
    expect(probe('2001:db8:1:2::99', ['2001:db8:1:2::1', '2001:db8:1:2::2'], 25)).toEqual({ ok: 20, reset: 5, dropped: 0 });
    // Another /64 is another source.
    expect(probe('2001:db8:1:2::99', ['2001:db8:1:3::1'], 3)).toEqual({ ok: 3, reset: 0, dropped: 0 });
  });
});
