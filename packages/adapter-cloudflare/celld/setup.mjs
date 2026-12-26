import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { writeCapnp } from '../../../tools/local-env/capnp.mjs';

// CONTRACT_RUNTIME=workerd runs the same suite against `workerd serve` (one instance, no bucket) over the
// config tools/local-env/capnp.mjs writes; the default is celld dev.
const LOAD_TIME_RANDOM = `(() => {
  const real = crypto.getRandomValues.bind(crypto);
  let loading = true;
  let x = 0x9e3779b9;
  crypto.getRandomValues = (array) => {
    if (!loading) return real(array);
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; bytes[i] = x & 255; }
    return array;
  };
  globalThis.__endLoad = () => { loading = false; };
})();`;
const RUNTIME = process.env.CONTRACT_RUNTIME === 'workerd' ? 'workerd' : 'celld';

function workerdBin() {
  if (process.env.WORKERD_BIN) return process.env.WORKERD_BIN;
  const pnpm = resolve('../../node_modules/.pnpm');
  const found = readdirSync(pnpm).filter((d) => d.startsWith('workerd@')).sort().reverse()
    .map((d) => join(pnpm, d, 'node_modules', 'workerd', 'bin', 'workerd')).find((f) => existsSync(f));
  if (!found) throw new Error('no workerd under node_modules/.pnpm (pnpm install first)');
  return found;
}

// celld dev requires a nonzero port. Pick a free one for this test process.
async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

export default async function setup(project) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const token = crypto.randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'celld-contract-'));
  let child;
  const cleanup = async () => {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      // celld dev launches a node of its own. Stop both before removing their state.
      process.kill(-child.pid, 'SIGTERM');
      await once(child, 'exit');
    }
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await build({
      entryPoints: ['celld/worker.ts'],
      outfile: join(dir, 'worker.js'),
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'neutral',
      mainFields: ['module', 'main'],
      conditions: ['worker', 'workerd'],
      external: ['cloudflare:*', 'node:*'],
      // workerd refuses random values in a module's global scope; celld does not, and the shared fixtures
      // mint a few ids there (`ulid()` constants). Until the first request those come from a fixed-seed
      // generator, which is enough for an id that only has to differ from the others in this process.
      banner: RUNTIME === 'workerd' ? { js: LOAD_TIME_RANDOM } : {},
      // The contract package exports fixtures and Vitest suites together.
      // Only the fixtures run inside the worker. Vitest stays in Node.
      plugins: [{
        name: 'vitest-in-node',
        setup(b) {
          b.onResolve({ filter: /^vitest$/ }, () => ({ path: 'vitest', external: true, sideEffects: false }));
          b.onResolve({ filter: /^\.\/.*-suite\.js$/ }, ({ resolveDir, path }) => ({
            path: resolve(resolveDir, path), sideEffects: false,
          }));
        },
      }],
    });
    if (RUNTIME === 'workerd') {
      const wrangler = JSON.parse(readFileSync('celld/wrangler.json', 'utf8'));
      const config = await writeCapnp(
        {
          compatibility_date: wrangler.compatibility_date,
          vars: { ...wrangler.vars, TOKEN: token },
          durable_objects: wrangler.durable_objects,
          migrations: [{ new_sqlite_classes: wrangler.durable_objects.bindings.map((b) => b.class_name) }],
        },
        join(dir, 'config'),
        { workerJs: readFileSync(join(dir, 'worker.js')) },
      );
      mkdirSync(join(dir, 'do-storage'));
      // The listener is the config's `http` socket, moved to this process's free port.
      child = spawn(workerdBin(), ['serve', '--experimental', '-d', `do-storage=${join(dir, 'do-storage')}`, '-s', `http=127.0.0.1:${port}`, config, 'config'], { detached: true });
    } else {
      copyFileSync('celld/wrangler.json', join(dir, 'wrangler.json'));
      writeFileSync(join(dir, '.dev.vars'), `TOKEN=${token}\n`);
      child = spawn('celld', ['dev', dir, '--no-watch', '--port', String(port)], { detached: true });
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${RUNTIME} did not start within 30s`)), 30_000);
      const fail = (error) => {
        clearTimeout(timer);
        reject(error);
      };
      for (const stream of [child.stdout, child.stderr]) {
        let tail = '';
        stream.on('data', (data) => {
          process.stderr.write(data);
          const output = tail + data;
          // A URL can straddle chunks, but never spans stdout and stderr.
          tail = output.slice(1 - url.length);
          if (output.includes(url)) {
            clearTimeout(timer);
            resolve();
          }
        });
      }
      child.once('error', fail);
      child.once('exit', (code) => fail(new Error(`${RUNTIME} exited with code ${code}`)));
    });
    project.provide('celld', { url, token });
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
