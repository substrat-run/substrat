/**
 * Writes a directory workerd can serve: the bridge's (or, for tests, the trial backend's)
 * `config.capnp` beside every file it embeds. The tests and the node trial use the same
 * function, so the configuration the tests prove is the one the nodes run.
 *
 *   tsx scripts/config.ts bridge <dir> <options.json>
 *   tsx scripts/config.ts keygen <signing.jwk> <keyId>   # prints the app's public-key entry
 */
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BridgeConfig } from '../src/config.js';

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
