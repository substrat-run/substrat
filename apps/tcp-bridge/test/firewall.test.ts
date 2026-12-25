/**
 * The node's firewall rules, as `writeBridge` writes them (scripts/config.ts `renderFirewall`),
 * loaded into a throwaway Linux network namespace and probed with real connections from a second
 * one joined to it by a veth pair, so conntrack sees a client as a node does: the limits
 * that hold before the TLS handshake, which workerd and so the bridge never see
 * (docs/rfc/region-tcp-bridge.md §7).
 *
 * Needs Linux, nftables and passwordless sudo, as CI's runners have; skipped anywhere else.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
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
const tag = randomBytes(4).toString('hex');
/** The node: the rules and the server run here. */
const server = `tcpb-s-${tag}`;
/** The internet: every probe's source addresses live here, one veth hop away, as a remote client's would. */
const client = `tcpb-c-${tag}`;
/** A container behind the node's NAT, connecting out through it. */
const inner = `tcpb-i-${tag}`;
const SERVER4 = '10.99.255.1';
const SERVER6 = '2001:db8:1:ff::1';
const dir = mkdtempSync(join(tmpdir(), 'tcp-bridge-nft-'));
const exec = (ns: string, ...cmd: string[]) => execFileSync('sudo', ['-n', 'ip', 'netns', 'exec', ns, ...cmd], { encoding: 'utf8' });
const inServer = (...cmd: string[]) => exec(server, ...cmd);
const inClient = (...cmd: string[]) => exec(client, ...cmd);
const inInner = (...cmd: string[]) => exec(inner, ...cmd);
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Starts the drain-until-EOF server in `ns` on the probe's port and waits until it listens. */
function serve(ns: string): void {
  spawn('sudo', ['-n', 'ip', 'netns', 'exec', ns, 'python3', join(dir, 'server.py'), String(PORT)], { stdio: 'ignore', detached: true }).unref();
  const until = Date.now() + 10_000;
  while (!exec(ns, 'ss', '-Hltn', `sport = :${PORT}`).trim() && Date.now() < until) pause(100);
}

/** The rules for the probe's port; `limits` as a node's config.json would set them. */
function load(limits: Partial<Limits> = {}): void {
  writeFileSync(join(dir, 'rules.nft'), renderFirewall([PORT], limits));
  inServer('nft', '-f', join(dir, 'rules.nft'));
}

const added = new Set<string>();
/** Gives the client namespace each source address it does not have yet. */
function own(srcs: string[]): void {
  for (const a of new Set(srcs)) {
    if (added.has(a)) continue;
    if (a.includes(':')) inClient('ip', '-6', 'addr', 'add', `${a}/48`, 'dev', 'vc', 'nodad');
    else inClient('ip', 'addr', 'add', `${a}/16`, 'dev', 'vc');
    added.add(a);
  }
}

/**
 * Opens `n` connections to the server from `srcs` in turn and counts what became of them: `hold`
 * keeps each open, `close` closes each once judged, `chatty` holds each after sending ten packets
 * on it. `dropped` is a connect that never had an answer.
 */
function probe(srcs: string[], n: number, mode: 'hold' | 'close' | 'chatty' = 'hold'): { ok: number; reset: number; dropped: number } {
  own(srcs);
  const dst = srcs[0]!.includes(':') ? SERVER6 : SERVER4;
  return JSON.parse(inClient('python3', join(dir, 'probe.py'), dst, srcs.join(','), String(n), String(PORT), mode)) as never;
}

/** Drops the server's SYN-ACKs to `net` where the client receives them, so its connects never complete, as with a forged source address. */
function forged(net: string, f: () => void): void {
  writeFileSync(join(dir, 'forged.nft'), `table inet probe_forged {\n\tchain in {\n\t\ttype filter hook input priority 0; policy accept;\n\t\tip daddr ${net} tcp flags & (syn | ack) == syn | ack drop\n\t}\n}\n`);
  inClient('nft', '-f', join(dir, 'forged.nft'));
  try {
    f();
  } finally {
    inClient('nft', 'delete', 'table', 'inet', 'probe_forged');
  }
}

beforeAll(() => {
  if (!usable) return;
  // The server reads each connection until the client closes it, then closes its own end, so a
  // closed connection leaves conntrack's counts as it would on a node.
  writeFileSync(
    join(dir, 'server.py'),
    `import socket, sys, threading
srv = socket.socket(socket.AF_INET6); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0); srv.bind(('::', int(sys.argv[1]))); srv.listen(4096)
def drain(c):
    try:
        while c.recv(4096): pass
    except OSError: pass
    c.close()
while True:
    c, _ = srv.accept(); threading.Thread(target=drain, args=(c,), daemon=True).start()
`,
  );
  writeFileSync(
    join(dir, 'probe.py'),
    `import json, socket, sys, time
dst, srcs, n, port, mode = sys.argv[1], sys.argv[2].split(','), int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
fam = socket.AF_INET6 if ':' in dst else socket.AF_INET
# A refused connection may be reset while connect() is still returning, or just after it. Each is
# judged alive or reset once its reset would have arrived.
def alive(s):
    s.setblocking(False)
    try: return s.recv(1) != b''
    except BlockingIOError: return True
    except OSError: return False
held, out = [], {'ok': 0, 'reset': 0, 'dropped': 0}
for i in range(n):
    s = socket.socket(fam); s.settimeout(0.5); s.bind((srcs[i % len(srcs)], 0))
    try: s.connect((dst, port))
    except (ConnectionRefusedError, ConnectionResetError): out['reset'] += 1; s.close(); continue
    except (socket.timeout, TimeoutError): out['dropped'] += 1; s.close(); continue
    if mode == 'chatty':
        try:
            for _ in range(10): s.send(b'x'); time.sleep(0.005)
        except OSError: pass
    if mode == 'close':
        time.sleep(0.05); out['ok' if alive(s) else 'reset'] += 1; s.close()
    else: held.append(s)
time.sleep(0.3)
for s in held: out['ok' if alive(s) else 'reset'] += 1
print(json.dumps(out))
`,
  );
  // Blind ACKs, as from a spoofed address: no handshake before them.
  writeFileSync(
    join(dir, 'ack.py'),
    `import random, socket, struct, sys
src, dst, port, n = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
def csum(b):
    if len(b) % 2: b += b'\\0'
    s = sum(struct.unpack('!%dH' % (len(b) // 2), b)); s = (s >> 16) + (s & 0xffff); s += s >> 16
    return ~s & 0xffff
r = socket.socket(socket.AF_INET, socket.SOCK_RAW, socket.IPPROTO_TCP); r.bind((src, 0))
for i in range(n):
    sport = 40000 + i
    h = struct.pack('!HHIIBBHHH', sport, port, random.getrandbits(32), random.getrandbits(32), 5 << 4, 0x10, 64240, 0, 0)
    pseudo = socket.inet_aton(src) + socket.inet_aton(dst) + struct.pack('!BBH', 0, socket.IPPROTO_TCP, len(h))
    r.sendto(h[:16] + struct.pack('!H', csum(pseudo + h)) + h[18:], (dst, 0))
`,
  );
  for (const ns of [server, client]) {
    execFileSync('sudo', ['-n', 'ip', 'netns', 'add', ns]);
    exec(ns, 'ip', 'link', 'set', 'lo', 'up');
  }
  execFileSync('sudo', ['-n', 'ip', 'link', 'add', 'vs', 'netns', server, 'type', 'veth', 'peer', 'name', 'vc', 'netns', client]);
  inServer('ip', 'addr', 'add', `${SERVER4}/16`, 'dev', 'vs');
  inServer('ip', '-6', 'addr', 'add', `${SERVER6}/48`, 'dev', 'vs', 'nodad');
  inServer('ip', 'link', 'set', 'vs', 'up');
  inClient('ip', 'link', 'set', 'vc', 'up');
  serve(server);
});

afterAll(() => {
  if (usable) {
    // Deleting a namespace leaves its processes running: stop the servers, which are ours, first.
    for (const ns of [server, client, inner]) {
      const pids = spawnSync('sudo', ['-n', 'ip', 'netns', 'pids', ns], { encoding: 'utf8' }).stdout.split(/\s+/).filter(Boolean);
      if (pids.length) spawnSync('sudo', ['-n', 'kill', ...pids]);
      spawnSync('sudo', ['-n', 'ip', 'netns', 'del', ns]);
    }
  }
  rmSync(dir, { recursive: true, force: true });
});

// About 12 s: each never-completed connect waits out its 0.5 s timeout (11 of them).
describe.skipIf(!usable)('the firewall before the handshake', { timeout: 30_000 }, () => {
  it('resets a source holding more than its share, counting an IPv6 /64 as one source', () => {
    load({ perAddress: 20 });
    expect(probe(['10.99.0.3'], 25)).toEqual({ ok: 20, reset: 5, dropped: 0 });
    expect(probe(['2001:db8:1:2::1', '2001:db8:1:2::2'], 25)).toEqual({ ok: 20, reset: 5, dropped: 0 });
    // Another /64 is another source.
    expect(probe(['2001:db8:1:3::1'], 3)).toEqual({ ok: 3, reset: 0, dropped: 0 });
  });

  it('resets connections past the total across all sources, a tenth above the bridge’s own', () => {
    load({ total: 10 });
    const sources = Array.from({ length: 12 }, (_, i) => `10.99.1.${i + 1}`);
    expect(probe(sources, 12)).toEqual({ ok: 11, reset: 1, dropped: 0 });
  });

  it('refuses a new source while the per-source sets are full, rather than let it past them', () => {
    load({ firewallSources: 2, perAddress: 3 });
    // Two sources fill the sets; a known one still gets in, the third is refused.
    expect(probe(['10.99.2.1', '10.99.2.2', '10.99.2.1', '10.99.2.3', '10.99.2.3'], 5)).toEqual({ ok: 3, reset: 2, dropped: 0 });
  });

  it('counts nothing for a source whose handshakes never complete', () => {
    load({ perAddress: 3 });
    forged('10.99.5.0/24', () => expect(probe(['10.99.5.1'], 5)).toEqual({ ok: 0, reset: 0, dropped: 5 }));
    // Its whole share is still there.
    expect(probe(['10.99.5.1'], 3)).toEqual({ ok: 3, reset: 0, dropped: 0 });
  });

  it('counts nothing against the total for handshakes that never complete', () => {
    load({ total: 4 }); // a total of 5
    forged('10.99.6.0/24', () => {
      expect(probe(Array.from({ length: 6 }, (_, i) => `10.99.6.${i + 1}`), 6)).toEqual({ ok: 0, reset: 0, dropped: 6 });
      expect(probe(Array.from({ length: 5 }, (_, i) => `10.99.7.${i + 1}`), 5)).toEqual({ ok: 5, reset: 0, dropped: 0 });
    });
  });

  it('counts a completed connection once, however many packets it carries', () => {
    load({ perAddress: 3 });
    expect(probe(['10.99.8.1'], 4, 'chatty')).toEqual({ ok: 3, reset: 1, dropped: 0 });
  });

  it('counts a blind ACK from a source no longer than until the node resets it', () => {
    load({ perAddress: 3, total: 3 }); // a total of 4
    own(['10.99.9.1']);
    inClient('python3', join(dir, 'ack.py'), '10.99.9.1', SERVER4, String(PORT), '20');
    expect(probe(['10.99.9.1'], 4)).toEqual({ ok: 3, reset: 1, dropped: 0 });
  });

  it('admits 50 connections at once from one source under the first values', () => {
    load();
    expect(probe(['2001:db8:1:2::1'], 50)).toEqual({ ok: 50, reset: 0, dropped: 0 });
  });

  it('leaves a connection the node forwards to a listener port tracked, so its NAT still runs', () => {
    load();
    // A container behind the node's masquerade, fetching mail from a remote server on the same port.
    execFileSync('sudo', ['-n', 'ip', 'netns', 'add', inner]);
    execFileSync('sudo', ['-n', 'ip', 'link', 'add', 'vi', 'netns', server, 'type', 'veth', 'peer', 'name', 've', 'netns', inner]);
    inServer('ip', 'addr', 'add', '192.168.77.1/24', 'dev', 'vi');
    inServer('ip', 'link', 'set', 'vi', 'up');
    inInner('ip', 'addr', 'add', '192.168.77.2/24', 'dev', 've');
    inInner('ip', 'link', 'set', 've', 'up');
    inInner('ip', 'route', 'add', 'default', 'via', '192.168.77.1');
    inServer('sysctl', '-qw', 'net.ipv4.ip_forward=1');
    writeFileSync(join(dir, 'nat.nft'), 'table ip probe_nat {\n\tchain post {\n\t\ttype nat hook postrouting priority srcnat; policy accept;\n\t\toifname "vs" masquerade\n\t}\n}\n');
    inServer('nft', '-f', join(dir, 'nat.nft'));
    own(['10.99.250.1']); // the remote server, on the far side of the node
    serve(client);
    const connect = `import socket\ntry:\n    socket.create_connection(('10.99.250.1', ${PORT}), timeout=2).sendall(b'x'); print('connected')\nexcept OSError as e: print(type(e).__name__)\n`;
    expect(inInner('python3', '-c', connect).trim()).toBe('connected');
  });

  it('forgets a source once its connections have closed', () => {
    load();
    probe(['10.99.3.1'], 3); // the probe's exit closes all three
    const listed = () => inServer('nft', 'list', 'set', 'inet', 'tcp_bridge', 'conn4');
    const until = Date.now() + 10_000;
    while (listed().includes('10.99.3.1') && Date.now() < until) pause(250);
    expect(listed()).not.toContain('10.99.3.1');
  });
});
