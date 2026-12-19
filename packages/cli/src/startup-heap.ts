/**
 * The heap a built worker's module scope leaves allocated, in MB.
 *
 * Cloudflare refuses a Worker whose startup takes too much processor time (validation 10021). That
 * time is not steady enough to judge a bundle by, but what drives it is what the module scope
 * allocates, and what it leaves on the heap after a collection reads the same in every run. That leaves
 * out what it let go of on the way, and `ArrayBuffer` bytes. The bundle is imported once, in a process of its
 * own with an empty environment and each `cloudflare:*` import answered by a stub. The platform's
 * build measures a pushed app this way, and `tools/worker-startup.mjs` this repo's own workers.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** How long one measurement may take. A build waits for it at the end, so it is short: one takes about a second. */
export const STARTUP_HEAP_TIMEOUT_MS = 5_000;

/** The built child, beside this module in `dist`. */
const CHILD = fileURLToPath(new URL('./startup-heap-child.js', import.meta.url));

/** Rejects when the bundle could not be imported, or not in time, or no process could be started. */
export function measureStartupHeapMB(bundle: string, opts: { childPath?: string; timeoutMs?: number } = {}): Promise<number> {
  const timeoutMs = opts.timeoutMs ?? STARTUP_HEAP_TIMEOUT_MS;
  return new Promise((resolveHeap, reject) => {
    let answer = '';
    let stderr = '';
    let late = false;
    // The answer comes on a descriptor of its own, so what the bundle prints is never read as one.
    const child = spawn(process.execPath, ['--expose-gc', opts.childPath ?? CHILD, resolve(bundle)], {
      cwd: tmpdir(),
      env: process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
      stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
    });
    const kill = () => child.kill('SIGKILL');
    const timer = setTimeout(() => {
      late = true;
      kill();
    }, timeoutMs);
    // A build that stops for another reason takes the measurement with it.
    process.once('exit', kill);
    const ended = () => {
      clearTimeout(timer);
      process.off('exit', kill);
    };
    // Before the streams are touched: a host out of descriptors gives a child with none, and an
    // `error` nothing listens for would end the build.
    child.on('error', (error) => {
      ended();
      reject(error);
    });
    child.on('close', (code, signal) => {
      ended();
      const heapMB = Number(answer);
      if (answer && Number.isFinite(heapMB)) return resolveHeap(heapMB);
      reject(new Error(late ? `no answer in ${timeoutMs / 1000} s` : `the bundle did not import (${signal ?? `exit ${code}`})${stderr ? `: ${stderr.trim()}` : ''}`));
    });
    child.stdio?.[3]?.on('data', (chunk: Buffer) => { answer += chunk.toString(); });
    child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-2000); });
  });
}
