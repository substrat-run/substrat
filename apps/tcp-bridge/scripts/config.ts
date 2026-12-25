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
import { DEFAULT_LIMITS, type BridgeConfig, type Limits } from '../src/config.js';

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
 * Every limit counts a connection once its TCP handshake has completed: on the first established
 * packet from the client, the ACK a forged source address can never send. A SYN counts against
 * nothing, so spoofed SYNs cannot fill a limit, and the kernel's SYN cookies absorb a SYN flood as
 * before. A connection that passed is marked with one bit of its conntrack mark (`COUNTED`, the
 * other bits kept), so it is judged once. A refusal is a TCP reset, after the handshake.
 *
 * - Per source (IPv4 address or IPv6 /64): `perAddress` at once and `newPerAddressPerMinute` new
 *   ones a minute with a burst of `perAddress`.
 * - A source the per-source sets cannot take, because they hold `sources` already, is refused
 *   (reset): a rule whose set cannot take an element does not apply, so without the check after
 *   each insert the per-source limits would fail open.
 * - Across all sources: the bridge's total plus a tenth, for connections still in their TLS
 *   handshake, which the bridge has not seen yet.
 *
 * Its own table, replaced whole on each load (atomically, by the delete-then-add idiom); it touches
 * no other table. Replacing it empties the connection counts, so it is loaded only before the bridge
 * starts, when nothing is open: if the table goes missing, the unit restarts the bridge (drained)
 * rather than load it beside open connections.
 */
/** The conntrack mark bit of a connection the rules have counted; every other bit is left alone. */
const COUNTED = '0x40000000';

export function renderFirewall(ports: number[], partial: Partial<Limits> = {}): string {
  const l = { ...DEFAULT_LIMITS, ...partial };
  const n = (v: number) => {
    if (!Number.isInteger(v) || v < 1) throw new Error(`firewall limit must be a positive integer, not ${v}`);
    return v;
  };
  if (ports.length === 0) throw new Error('no listener ports');
  const total = n(l.total) + Math.ceil(l.total / 10);
  const rate = `limit rate over ${n(l.newPerAddressPerMinute)}/minute burst ${n(l.perAddress)} packets`;
  // An element is refreshed on each new connection (`update`) and expires only after the bucket
  // would have refilled, so expiry never hands a source a full burst early.
  const rateTimeout = Math.ceil((60 * l.perAddress) / l.newPerAddressPerMinute) + 60;
  return `#!/usr/sbin/nft -f
# Written per node by apps/tcp-bridge/scripts/config.ts beside config.capnp; not checked in.
# docs/rfc/region-tcp-bridge.md §7.

table inet tcp_bridge
delete table inet tcp_bridge

table inet tcp_bridge {
	set rate4 { type ipv4_addr; size ${n(l.sources)}; flags dynamic, timeout; timeout ${rateTimeout}s; }
	set rate6 { type ipv6_addr; size ${l.sources}; flags dynamic, timeout; timeout ${rateTimeout}s; }
	set conn4 { type ipv4_addr; size ${l.sources}; flags dynamic; }
	set conn6 { type ipv6_addr; size ${l.sources}; flags dynamic; }

	chain input {
		type filter hook input priority filter - 10; policy accept;
		tcp dport { ${ports.map(n).join(', ')} } ct direction original ct state established ct mark and ${COUNTED} == 0 jump handshake_completed
	}

	chain handshake_completed {
		meta l4proto tcp update @rate4 { ip saddr ${rate} } reject with tcp reset
		meta l4proto tcp update @rate6 { ip6 saddr and ffff:ffff:ffff:ffff:: ${rate} } reject with tcp reset
		meta l4proto tcp ip saddr != @rate4 reject with tcp reset
		meta l4proto tcp ip6 saddr and ffff:ffff:ffff:ffff:: != @rate6 reject with tcp reset
		meta l4proto tcp add @conn4 { ip saddr ct count over ${l.perAddress} } reject with tcp reset
		meta l4proto tcp add @conn6 { ip6 saddr and ffff:ffff:ffff:ffff:: ct count over ${l.perAddress} } reject with tcp reset
		meta l4proto tcp ip saddr != @conn4 reject with tcp reset
		meta l4proto tcp ip6 saddr and ffff:ffff:ffff:ffff:: != @conn6 reject with tcp reset
		meta l4proto tcp ct count over ${total} reject with tcp reset
		ct mark set ct mark or ${COUNTED}
	}
}
`;
}

export function writeBridge(dir: string, f: BridgeFiles): string {
  assertLoopback(f.admin);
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
}

/** The trial backend under plain workerd: the only way it runs. */
export function writeBackend(dir: string, f: BackendFiles): string {
  mkdirSync(dir, { recursive: true });
  mkdirSync(f.storageDir, { recursive: true });
  copyFileSync(join(dist, 'trial-backend.js'), join(dir, 'trial-backend.js'));
  const text = Object.entries(f.bindings).map(([k, v]) => `    (name = ${quote(k)}, text = ${quote(v)}),`);
  let direct = '';
  if (f.direct) {
    copyFileSync(f.direct.certPath, join(dir, 'cert.pem'));
    copyFileSync(f.direct.keyPath, join(dir, 'key.pem'));
    direct =
      `,\n    (name = "direct", address = ${quote(f.direct.address)}, service = "backend",\n` +
      `      tcp = (tlsOptions = (keypair = (privateKey = embed "key.pem", certificateChain = embed "cert.pem"))))`;
  }
  const capnp = `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "backend", worker = .backend),
    (name = "do-storage", disk = (path = ${quote(f.storageDir)}, writable = true)),
  ],
  sockets = [
    (name = "http", address = ${quote(f.http)}, http = (), service = "backend")${direct}
  ],
);
const backend :Workerd.Worker = (
  modules = [ (name = "trial-backend.js", esModule = embed "trial-backend.js") ],
  compatibilityDate = "2026-12-01",
  durableObjectNamespaces = [
    (className = "Session", uniqueKey = "trial-session", enableSql = true),
    (className = "Mailbox", uniqueKey = "trial-mailbox", enableSql = true),
  ],
  durableObjectStorage = (localDisk = "do-storage"),
  bindings = [
${text.join('\n')}
    (name = "SESSION", durableObjectNamespace = "Session"),
    (name = "MAILBOX", durableObjectNamespace = "Mailbox"),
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
