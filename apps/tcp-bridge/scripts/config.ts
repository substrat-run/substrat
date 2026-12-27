/**
 * Writes a directory workerd can serve: the bridge's (or, for tests, the trial backend's)
 * `config.capnp` beside every file it embeds. The tests and the node trial use the same
 * function, so the configuration the tests prove is the one the nodes run.
 *
 *   tsx scripts/config.ts bridge <dir> <options.json>   # config.capnp, tcp-bridge.nft and what they embed
 *   tsx scripts/config.ts keygen <signing.jwk> <keyId>   # prints the app's public-key entry
 */
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LIMITS, configProblems, type BridgeConfig, type Limits } from '../src/config.js';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, '..', 'dist');

export interface BridgeFiles {
  /** Each TLS listener: `address:port`. The port is what `config.listeners` is keyed by. */
  tcp: string[];
  /** The admin socket, loopback only: `127.0.0.1:port`. */
  admin: string;
  /** PEM files, copied into the directory. */
  certPath: string;
  keyPath: string;
  /** The node's Ed25519 private key as a JWK, as text. */
  signingJwk: string;
  config: BridgeConfig;
  /** Tests only: let the bridge reach private and loopback addresses. */
  allowPrivateNetwork?: boolean;
}

function quote(s: string): string {
  return JSON.stringify(s);
}

/**
 * Makes a node's Ed25519 key, for the bridge alone: never the platform's K-58 signing key, and
 * never shared between nodes, so one node is revoked by dropping its key id. The private half is
 * written 0600 for its owner; the returned entry is what the app's public-key list holds.
 */
export function generateNodeKey(path: string, keyId: string): { publicEntry: { keyId: string; jwk: JsonWebKey } } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(path, JSON.stringify(privateKey.export({ format: 'jwk' })), { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  const { kty, crv, x } = publicKey.export({ format: 'jwk' });
  return { publicEntry: { keyId, jwk: { kty, crv, x } } };
}

/** The admin socket serves an unauthenticated /drain: it is refused anywhere but loopback. */
function assertLoopback(admin: string): void {
  if (!/^(127\.0\.0\.1|\[::1\]):\d{1,5}$/.test(admin)) {
    throw new Error(`admin socket must be 127.0.0.1:<port> or [::1]:<port>, not ${JSON.stringify(admin)}`);
  }
}

/**
 * The node's firewall rules for the listener ports: the limits that hold before the TLS handshake,
 * which workerd keeps open for minutes and the bridge never sees (docs/rfc/region-tcp-bridge.md §7).
 * Written from the same ports and limits as the bridge, so the two cannot differ.
 *
 * Every limit counts a connection once its TCP handshake has completed. The client's SYN and the
 * node's SYN-ACK on the listener ports are left untracked (`notrack`), only for connections to this
 * node (`fib daddr type local`): one the node forwards to the same port, a container's behind NAT,
 * stays tracked, since NAT runs on the conntrack entry. So conntrack first meets a
 * connection at the client's ACK, which it takes up as new (`nf_conntrack_tcp_loose`, on by
 * default; no sysctl is changed). A forged source address never sends that ACK, so spoofed SYNs
 * count against nothing, and the kernel's SYN cookies absorb a SYN flood as before. A blind ACK is
 * taken up too, but the node answers it with a reset, which closes its entry: it counts until then,
 * not for the minute a half-open SYN did. A refusal is a TCP reset, after the handshake.
 *
 * - Per source (IPv4 address or IPv6 /64): `perAddress` at once. The rate of new connections is
 *   the bridge's to limit, after TLS: here a blind ACK from a spoofed address would spend it.
 * - A source the per-source sets cannot take, because they hold `firewallSources` already, is refused
 *   (reset): a rule whose set cannot take an element does not apply, so without the check after
 *   each insert the per-source limit would fail open.
 * - Across all sources: the bridge's total plus a tenth, for connections still in their TLS
 *   handshake, which the bridge has not seen yet.
 *
 * Its own table, replaced whole on each load (atomically, by the delete-then-add idiom); it touches
 * no other table. Replacing it empties the connection counts, so it is loaded only before the bridge
 * starts, when nothing is open: if the table goes missing, the unit restarts the bridge (drained)
 * rather than load it beside open connections.
 */
export function renderFirewall(ports: number[], partial: Partial<Limits> = {}): string {
  const l = { ...DEFAULT_LIMITS, ...partial };
  const n = (v: number) => {
    if (!Number.isInteger(v) || v < 1) throw new Error(`firewall limit must be a positive integer, not ${v}`);
    return v;
  };
  if (ports.length === 0) throw new Error('no listener ports');
  const total = n(l.total) + Math.ceil(l.total / 10);
  const p = ports.map(n).join(', ');
  return `#!/usr/sbin/nft -f
# Written per node by apps/tcp-bridge/scripts/config.ts beside config.capnp; not checked in.
# docs/rfc/region-tcp-bridge.md §7.

table inet tcp_bridge
delete table inet tcp_bridge

table inet tcp_bridge {
	set conn4 { type ipv4_addr; size ${n(l.firewallSources)}; flags dynamic; }
	set conn6 { type ipv6_addr; size ${l.firewallSources}; flags dynamic; }

	# Conntrack first meets a connection at the client's ACK, which a forged source never sends.
	# Only connections to this node: one it forwards (a container's, behind NAT) stays tracked.
	chain handshake_untracked_in {
		type filter hook prerouting priority raw; policy accept;
		fib daddr type local tcp dport { ${p} } tcp flags & (fin | syn | rst | ack) == syn notrack
	}

	chain handshake_untracked_out {
		type filter hook output priority raw; policy accept;
		fib saddr type local tcp sport { ${p} } tcp flags & (fin | syn | rst | ack) == syn | ack notrack
	}

	chain input {
		type filter hook input priority filter - 10; policy accept;
		tcp dport { ${p} } ct state new jump handshake_completed
	}

	chain handshake_completed {
		meta l4proto tcp add @conn4 { ip saddr ct count over ${l.perAddress} } reject with tcp reset
		meta l4proto tcp add @conn6 { ip6 saddr and ffff:ffff:ffff:ffff:: ct count over ${l.perAddress} } reject with tcp reset
		meta l4proto tcp ip saddr != @conn4 reject with tcp reset
		meta l4proto tcp ip6 saddr and ffff:ffff:ffff:ffff:: != @conn6 reject with tcp reset
		meta l4proto tcp ct count over ${total} reject with tcp reset
	}
}
`;
}

export function writeBridge(dir: string, f: BridgeFiles): string {
  assertLoopback(f.admin);
  const bad = configProblems(f.config);
  if (bad.length) throw new Error(`bridge configuration refused: ${bad.join('; ')}`);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o750);
  // Readable by root and the bridge's group only, whatever mode a source file had.
  const put = (name: string, data: string | Buffer) => {
    writeFileSync(join(dir, name), data);
    chmodSync(join(dir, name), 0o640);
  };
  put('bridge.js', readFileSync(join(dist, 'bridge.js')));
  put('cert.pem', readFileSync(f.certPath));
  put('key.pem', readFileSync(f.keyPath));
  put('signing.jwk', f.signingJwk);
  put('config.json', JSON.stringify(f.config, null, 2));
  const allow = f.allowPrivateNetwork ? '["public", "private", "local"]' : '["public"]';
  const sockets = f.tcp.map(
    (addr, i) =>
      `    (name = "tcp${i}", address = ${quote(addr)}, service = "bridge",\n` +
      `      tcp = (tlsOptions = (keypair = (privateKey = embed "key.pem", certificateChain = embed "cert.pem"))))`,
  );
  sockets.push(`    (name = "admin", address = ${quote(f.admin)}, http = (), service = "bridge")`);
  const capnp = `# Written per node by apps/tcp-bridge/scripts/config.ts; not checked in.
using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "bridge", worker = .bridge),
    (name = "internet", network = (allow = ${allow}, tlsOptions = (trustBrowserCas = true))),
  ],
  sockets = [
${sockets.join(',\n')}
  ],
);
const bridge :Workerd.Worker = (
  modules = [ (name = "bridge.js", esModule = embed "bridge.js") ],
  compatibilityDate = "2026-12-01",
  bindings = [
    (name = "CONFIG", json = embed "config.json"),
    (name = "SIGNING_KEY", text = embed "signing.jwk"),
  ],
);
`;
  put('config.capnp', capnp);
  put('tcp-bridge.nft', renderFirewall(f.tcp.map((a) => Number(a.slice(a.lastIndexOf(':') + 1))), f.config.limits));
  return join(dir, 'config.capnp');
}

export interface BackendFiles {
  http: string;
  storageDir: string;
  bindings: Record<string, string>;
  /** A TLS socket served by the backend's own `connect()`: the Spectrum-shaped path, on workerd. */
  direct?: { address: string; certPath: string; keyPath: string };
  /** Which app runs: the throwaway trial backend (default), or the IMAP trial app, whose bindings are its two stores. */
  app?: 'trial-backend' | 'imap-trial';
  /**
   * The IMAP trial app is reached through the router, which says whose install a request is (`x-substrat-*`, signed with a
   * secret the app holds). Tests have no router, so a small worker in front of the app says it, and strips what a client sent.
   */
  front?: { tenantId: string; scopeId: string; routerSecret: string };
}

/** The trial backend, or the IMAP trial app, under plain workerd: the only way either runs in a test. */
export function writeBackend(dir: string, f: BackendFiles): string {
  mkdirSync(dir, { recursive: true });
  mkdirSync(f.storageDir, { recursive: true });
  const app = f.app ?? 'trial-backend';
  copyFileSync(join(dist, `${app}.js`), join(dir, `${app}.js`));
  const stores =
    app === 'imap-trial'
      ? [
          { className: 'ImapSession', key: 'trial-imap-session', binding: 'SESSION' },
          { className: 'TrialState', key: 'trial-imap-state', binding: 'TRIAL' },
        ]
      : [
          { className: 'Session', key: 'trial-session', binding: 'SESSION' },
          { className: 'Mailbox', key: 'trial-mailbox', binding: 'MAILBOX' },
        ];
  const text = Object.entries(f.bindings).map(([k, v]) => `    (name = ${quote(k)}, text = ${quote(v)}),`);
  let direct = '';
  if (f.direct) {
    copyFileSync(f.direct.certPath, join(dir, 'cert.pem'));
    copyFileSync(f.direct.keyPath, join(dir, 'key.pem'));
    direct =
      `,\n    (name = "direct", address = ${quote(f.direct.address)}, service = "backend",\n` +
      `      tcp = (tlsOptions = (keypair = (privateKey = embed "key.pem", certificateChain = embed "cert.pem"))))`;
  }
  const front = f.front;
  if (front) {
    writeFileSync(join(dir, 'front.js'), `export default { fetch(req, env) {
  const h = new Headers(req.headers);
  for (const k of [...h.keys()]) if (k.startsWith('x-substrat-') && k !== 'x-substrat-platform') h.delete(k); // the platform's own calls reach the app directly, not through a router
  const other = h.get('x-test-scope'); h.delete('x-test-scope'); // tests only: an install the router would have named
  h.set('x-substrat-tenant', ${quote(front.tenantId)}); h.set('x-substrat-scope', other || ${quote(front.scopeId)});
  h.set('x-substrat-surface', 'app'); h.set('x-substrat-vertical', 'imap-trial'); h.set('x-substrat-router', ${quote(front.routerSecret)});
  return env.APP.fetch(new Request(req.url, { method: req.method, headers: h, body: req.body, redirect: 'manual' }));
} };\n`);
  }
  const capnp = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "backend", worker = .backend),${front ? '\n    (name = "front", worker = .front),' : ''}
    (name = "do-storage", disk = (path = ${quote(f.storageDir)}, writable = true)),
  ],
  sockets = [
    (name = "http", address = ${quote(f.http)}, http = (), service = ${front ? '"front"' : '"backend"'})${direct}
  ],
);${front ? `
const front :Workerd.Worker = (
  modules = [ (name = "front.js", esModule = embed "front.js") ], compatibilityDate = "2026-12-01",
  bindings = [ (name = "APP", service = "backend") ],
);` : ''}
const backend :Workerd.Worker = (
  modules = [ (name = "${app}.js", esModule = embed "${app}.js") ],
  compatibilityDate = "2026-12-01",
  durableObjectNamespaces = [
${stores.map((o) => `    (className = ${quote(o.className)}, uniqueKey = ${quote(o.key)}, enableSql = true),`).join('\n')}
  ],
  durableObjectStorage = (localDisk = "do-storage"),
  bindings = [
${text.join('\n')}
${stores.map((o) => `    (name = ${quote(o.binding)}, durableObjectNamespace = ${quote(o.className)}),`).join('\n')}
  ],
);
`;
  writeFileSync(join(dir, 'config.capnp'), capnp);
  return join(dir, 'config.capnp');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [kind, a, b] = process.argv.slice(2);
  if (kind === 'keygen' && a && b) {
    console.log(JSON.stringify(generateNodeKey(a, b).publicEntry));
  } else if (kind === 'bridge' && a && b) {
    const o = JSON.parse(readFileSync(b, 'utf8')) as Omit<BridgeFiles, 'signingJwk'> & { signingJwkPath: string };
    console.log(writeBridge(a, { ...o, signingJwk: readFileSync(o.signingJwkPath, 'utf8') }));
  } else {
    console.error('usage: tsx scripts/config.ts bridge <dir> <options.json> | keygen <signing.jwk> <keyId>');
    process.exit(2);
  }
}
