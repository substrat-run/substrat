/**
 * Boots the trial backend and the bridge as two real workerd processes on loopback, with a
 * throwaway certificate, a throwaway node key and a generated test account. Nothing here is a
 * secret worth keeping: every value is made per run and deleted with its directory.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Limits } from '../src/config.js';
import { writeBackend, writeBridge } from '../scripts/config.js';

const require = createRequire(import.meta.url);
const WORKERD = join(dirname(require.resolve('workerd/package.json')), 'bin', 'workerd');

export interface World {
  bridgePort: number;
  /** workerd's own TLS socket in front of the backend's `connect()`: host (b), no bridge. */
  directPort: number;
  adminPort: number;
  backendPort: number;
  target: string;
  ca: string;
  user: string;
  password: string;
  signingJwk: JsonWebKey;
  keyId: string;
  /** Delivers entries to the trial app, as the Env tab does; answers the status. */
  configure: (entries: { key: string; value: string }[]) => Promise<number>;
  logs: () => Record<string, unknown>[];
  stop: () => Promise<void>;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  for (;;) {
    const ok = await new Promise<boolean>((r) => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.destroy();
        r(true);
      });
      s.once('error', () => r(false));
    });
    if (ok) return;
    if (Date.now() > until) throw new Error(`port ${port} never opened`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

function run(capnp: string, out: string[]): ChildProcess {
  const p = spawn(WORKERD, ['serve', capnp, '--verbose'], { cwd: dirname(capnp), stdio: ['ignore', 'pipe', 'pipe'] });
  const take = (b: Buffer) => out.push(...b.toString().split('\n').filter(Boolean));
  p.stdout!.on('data', take);
  p.stderr!.on('data', take);
  return p;
}

export interface BootOptions {
  /** The bridged Session behaves as if it hibernated after every event that left nothing held. */
  sleepOnRelease?: boolean;
  /** The IMAP handler's deadlines: before sign-in, and between a literal's bytes. */
  preAuthMs?: number;
  literalMs?: number;
  /** The listener's setting; the default is the bridge's (`required`). */
  signInSignal?: 'required' | 'none';
  /** Runs the IMAP trial app (apps/imap-trial) instead of the throwaway backend; its settings, with these left out or changed. */
  imapTrial?: Record<string, string | undefined>;
}

export async function boot(limits: Partial<Limits> = {}, opts: BootOptions = {}): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'tcp-bridge-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-keyout', join(dir, 'tls-key.pem'), '-out', join(dir, 'tls-cert.pem'), '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
  ], { stdio: 'ignore' });

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signingJwk = privateKey.export({ format: 'jwk' }) as JsonWebKey;
  const publicJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
  const keyId = 'test-node';
  const user = 'trial@example.test';
  const password = randomBytes(18).toString('base64url');

  const [bridgePort, adminPort, backendPort, directPort] = await Promise.all([freePort(), freePort(), freePort(), freePort()]);
  const target = `http://127.0.0.1:${backendPort}/__tcp/imap`;
  const lines: string[] = [];

  const bridgeKeys = JSON.stringify([{ keyId, jwk: publicJwk }]);
  const trialSettings = (): Record<string, string> => {
    const all: Record<string, string | undefined> = {
      IMAP_TRIAL: 'on',
      IMAP_URL: target,
      IMAP_BRIDGE_KEYS: bridgeKeys,
      IMAP_ACCOUNT: user,
      IMAP_PASSWORD_SHA256: createHash('sha256').update(password).digest('hex'),
      ...opts.imapTrial,
    };
    return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined));
  };
  // The trial app is told its settings the way the platform tells every app: `/internal/configure`, after `/internal/provision`.
  const IDS = { tenantId: '01J0000000000000000000000T', scopeId: '01J0000000000000000000000S' };
  const PLATFORM = randomBytes(16).toString('hex');
  const ROUTER = randomBytes(16).toString('hex');
  const platformCall = (path: string, body: unknown) =>
    fetch(`http://127.0.0.1:${backendPort}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-platform': PLATFORM }, body: JSON.stringify(body) });
  const backend = run(
    writeBackend(join(dir, 'backend'), {
      http: `127.0.0.1:${backendPort}`,
      storageDir: join(dir, 'do'),
      app: opts.imapTrial ? 'imap-trial' : 'trial-backend',
      ...(opts.imapTrial ? { front: { ...IDS, routerSecret: ROUTER } } : {}),
      bindings: opts.imapTrial ? { ROUTER_SECRET: ROUTER, PLATFORM_SECRET: PLATFORM } : {
        BRIDGE_PUBLIC_KEYS: JSON.stringify([{ keyId, jwk: publicJwk }]),
        TARGET_URL: target,
        TEST_USER: user,
        TEST_PASSWORD_SHA256: createHash('sha256').update(password).digest('hex'),
        SERVER_NAME: 'imap-test',
        CONNECT_TLS_ENDED: 'true',
        TEST_HOOKS: 'true',
        ...(opts.preAuthMs ? { PREAUTH_MS: String(opts.preAuthMs) } : {}),
        ...(opts.literalMs ? { LITERAL_MS: String(opts.literalMs) } : {}),
        SLEEP_ON_RELEASE: opts.sleepOnRelease ? 'true' : 'false',
      },
      direct: { address: `127.0.0.1:${directPort}`, certPath: join(dir, 'tls-cert.pem'), keyPath: join(dir, 'tls-key.pem') },
    }),
    lines,
  );
  const bridge = run(
    writeBridge(join(dir, 'bridge'), {
      tcp: [`127.0.0.1:${bridgePort}`],
      admin: `127.0.0.1:${adminPort}`,
      certPath: join(dir, 'tls-cert.pem'),
      keyPath: join(dir, 'tls-key.pem'),
      signingJwk: JSON.stringify(signingJwk),
      allowPrivateNetwork: true,
      config: {
        node: 'test',
        keyId,
        listeners: { [String(bridgePort)]: { name: 'imap-test', target, ...(opts.signInSignal ? { signInSignal: opts.signInSignal } : {}) } },
        allowedTargetHosts: ['127.0.0.1'],
        allowLoopbackHttp: true,
        limits,
      },
    }),
    lines,
  );
  const kill = async () => {
    for (const p of [bridge, backend]) {
      p.kill('SIGKILL');
      await new Promise((r) => (p.exitCode !== null || p.signalCode !== null ? r(null) : p.once('exit', r)));
    }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await Promise.all([waitForPort(backendPort), waitForPort(bridgePort), waitForPort(adminPort), waitForPort(directPort)]);
  } catch (e) {
    console.log(lines.join('\n'));
    await kill();
    throw e;
  }

  if (opts.imapTrial) {
    const provisioned = await platformCall('/internal/provision', { ...IDS, owner: 'trial-owner' });
    const delivered = await platformCall('/internal/configure', { ...IDS, entries: Object.entries(trialSettings()).map(([key, value]) => ({ key, value })) });
    if (provisioned.status !== 201 || delivered.status !== 200) {
      await kill();
      throw new Error(`the trial app was not installed: provision ${provisioned.status}, configure ${delivered.status}`);
    }
  }

  return {
    configure: async (entries) => (await platformCall('/internal/configure', { ...IDS, entries })).status,
    bridgePort,
    directPort,
    adminPort,
    backendPort,
    target,
    ca: readFileSync(join(dir, 'tls-cert.pem'), 'utf8'),
    user,
    password,
    signingJwk,
    keyId,
    logs: () =>
      (process.env.DBG && console.log(lines.join('\n')), lines).flatMap((l) => {
        const i = l.indexOf('{"at"');
        if (i < 0) return [];
        try {
          return [JSON.parse(l.slice(i).replace(/;?\s*$/, '')) as Record<string, unknown>];
        } catch {
          return [];
        }
      }),
    stop: kill,
  };
}

/** Waits until `pred` holds, polling. */
export async function until<T>(pred: () => T | undefined | false, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}
