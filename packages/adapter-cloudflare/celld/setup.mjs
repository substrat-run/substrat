import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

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
    copyFileSync('celld/wrangler.json', join(dir, 'wrangler.json'));
    writeFileSync(join(dir, '.dev.vars'), `TOKEN=${token}\n`);
    child = spawn('celld', ['dev', dir, '--no-watch', '--port', String(port)], { detached: true });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('celld did not start within 30s')), 30_000);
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
      child.once('exit', (code) => fail(new Error(`celld exited with code ${code}`)));
    });
    project.provide('celld', { url, token });
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
