import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { writeCapnp } from '../../../tools/local-env/capnp.mjs';

// CONTRACT_RUNTIME=workerd runs the same suite against `workerd serve` (one instance, no bucket) over the
// config tools/local-env/capnp.mjs writes; the default is celld dev.
const RUNTIME = process.env.CONTRACT_RUNTIME === 'workerd' ? 'workerd' : 'celld';

// The binary of the workerd this package's own test stack declares (the one miniflare, behind the vitest plugin,
// depends on), so the version that runs is the one the lockfile pins — not the newest directory in the store.
function workerdBin() {
  if (process.env.WORKERD_BIN) return process.env.WORKERD_BIN;
  const from = (dir) => createRequire(realpathSync(dir) + '/x.js');
  const plugin = from('node_modules/@cloudflare/vitest-plugin');
  const miniflare = dirname(plugin.resolve('miniflare/package.json'));
  return from(miniflare)('workerd').default;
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
    // Vitest's stack-mapping fails on an error thrown from here and prints "code.charCodeAt is not a function"
    // in its place; a message with no stack is printed as written.
    const failure = new Error(error instanceof Error ? error.message : String(error));
    failure.stack = failure.message;
    throw failure;
  }
}
