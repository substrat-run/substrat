/**
 * Boots the trial backend and one or more bridges as real workerd processes on loopback, as the
 * tests do, and hands back their process ids so a run can read what each costs.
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

export interface Node {
  name: string;
  port: number;
  adminPort: number;
  proc: ChildProcess;
  pid: number;
}

export interface World {
  ca: string;
  user: string;
  password: string;
  nodes: Node[];
  backend: { proc: ChildProcess; pid: number };
  /** Every log line either process wrote, parsed when they are the bridge's JSON. */
  logs: () => Record<string, unknown>[];
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

async function waitForPort(port: number): Promise<void> {
  for (const until = Date.now() + 15_000; ; await new Promise((r) => setTimeout(r, 50))) {
    const ok = await new Promise<boolean>((r) => {
      const s = net.connect(port, '127.0.0.1', () => (s.destroy(), r(true)));
      s.once('error', () => r(false));
    });
    if (ok) return;
    if (Date.now() > until) throw new Error(`port ${port} never opened`);
  }
}

/**
 * LOAD_BRIDGE_WRAP puts a command in front of each bridge's workerd, and only the bridge's, so a
 * Linux node can hold it to what the unit holds it to. Both of these exec workerd, so the process id
 * stays the one the run reads:
 *   LOAD_BRIDGE_WRAP="taskset -c 0"
 *   LOAD_BRIDGE_WRAP="systemd-run --scope --quiet -p MemoryMax=768M -p CPUQuota=100% --"
 */
const WRAP = (process.env.LOAD_BRIDGE_WRAP ?? '').split(/\s+/).filter(Boolean);

function run(capnp: string, out: string[], wrap: string[] = []): ChildProcess {
  const [cmd, ...pre] = [...wrap, WORKERD];
  const p = spawn(cmd!, [...pre, 'serve', capnp, '--verbose'], { cwd: dirname(capnp), stdio: ['ignore', 'pipe', 'pipe'] });
  const take = (b: Buffer) => out.push(...b.toString().split('\n').filter(Boolean));
  p.stdout!.on('data', take);
  p.stderr!.on('data', take);
  return p;
}

export async function bootWorld(bridges: number, limits: Partial<Limits>): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'tcp-bridge-load-'));
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'],
    { stdio: 'ignore' },
  );
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signingJwk = JSON.stringify(privateKey.export({ format: 'jwk' }));
  const keyId = 'load-node';
  const user = 'load@example.test';
  const password = randomBytes(18).toString('base64url');
  const backendPort = await freePort();
  const target = `http://127.0.0.1:${backendPort}/__tcp/imap`;
  const lines: string[] = [];

  const backendProc = run(
    writeBackend(join(dir, 'backend'), {
      http: `127.0.0.1:${backendPort}`,
      storageDir: join(dir, 'do'),
      bindings: {
        BRIDGE_PUBLIC_KEYS: JSON.stringify([{ keyId, jwk: publicKey.export({ format: 'jwk' }) }]),
        TARGET_URL: target,
        TEST_USER: user,
        TEST_PASSWORD_SHA256: createHash('sha256').update(password).digest('hex'),
        SERVER_NAME: 'imap-load',
        CONNECT_TLS_ENDED: 'true',
        TEST_HOOKS: 'false',
        SLEEP_ON_RELEASE: 'false',
      },
    }),
    lines,
  );
  const nodes: Node[] = [];
  for (let i = 0; i < bridges; i++) {
    const [port, adminPort] = [await freePort(), await freePort()];
    const name = String.fromCharCode(65 + i);
    const proc = run(
      writeBridge(join(dir, `bridge-${name}`), {
        tcp: [`127.0.0.1:${port}`],
        admin: `127.0.0.1:${adminPort}`,
        certPath: join(dir, 'c.pem'),
        keyPath: join(dir, 'k.pem'),
        signingJwk,
        allowPrivateNetwork: true,
        config: { node: name, keyId, listeners: { [String(port)]: { name: 'imap-load', target, signInSignal: 'none' } }, allowedTargetHosts: ['127.0.0.1'], allowLoopbackHttp: true, limits },
      }),
      lines,
      WRAP,
    );
    nodes.push({ name, port, adminPort, proc, pid: proc.pid! });
  }
  const stop = async () => {
    for (const p of [...nodes.map((n) => n.proc), backendProc]) {
      p.kill('SIGKILL');
      await new Promise((r) => (p.exitCode !== null || p.signalCode !== null ? r(null) : p.once('exit', r)));
    }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await Promise.all([backendPort, ...nodes.flatMap((n) => [n.port, n.adminPort])].map(waitForPort));
  } catch (e) {
    await stop();
    throw e;
  }
  return {
    ca: readFileSync(join(dir, 'c.pem'), 'utf8'),
    user,
    password,
    nodes,
    backend: { proc: backendProc, pid: backendProc.pid! },
    logs: () =>
      lines.flatMap((l) => {
        const i = l.indexOf('{"at"');
        if (i < 0) return [];
        try {
          return [JSON.parse(l.slice(i).replace(/;?\s*$/, '')) as Record<string, unknown>];
        } catch {
          return [];
        }
      }),
    stop,
  };
}
