import { spawn } from 'node:child_process';

// The router's tsconfig carries workers-types only, so the little of node's child process this test uses is typed here.
interface ChildProcess { kill(signal: string): boolean; on(event: 'exit', cb: (code: number | null) => void): void; stdout: { on(e: 'data', cb: (b: Buffer) => void): void }; stderr: { on(e: 'data', cb: (b: Buffer) => void): void } }
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, it } from 'vitest';
// @ts-expect-error a script module with no types
import { writeNodeAddresses } from '../scripts/region-node-config.mjs';
// @ts-expect-error a script module with no types
import { writeCapnp } from '../../../tools/local-env/capnp.mjs';

// The node's own deny file, proved on the real workerd: the config imports it, and the network it names refuses a node's
// public address that the fixed config alone does not (workerd runs the same bytes of config for every region).
const WORKERD = resolve(import.meta.dirname, '../../../node_modules/.pnpm/workerd@1.20261217.1/node_modules/workerd/bin/workerd');
const dirs: string[] = [];
const children: ChildProcess[] = [];
afterAll(() => { for (const c of children) c.kill('SIGKILL'); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'region-node-deny-')); dirs.push(d); return d; };

const WORKER = `export default { async fetch(request, env) {
  const host = new URL(request.url).searchParams.get('host');
  try { await env.EGRESS_NET.fetch('http://' + host + ':1/', { signal: AbortSignal.timeout(1500) }); return new Response('answered'); }
  catch (e) { return new Response(String(e)); }
} };`;
const freePort = () => new Promise<number>((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });

async function config(): Promise<string> {
  const dir = tmp();
  await writeCapnp({ compatibility_date: '2026-01-01', vars: {}, durable_objects: { bindings: [] }, migrations: [] }, dir,
    { workerJs: new TextEncoder().encode(WORKER), networks: [{ name: 'EGRESS_NET', allow: ['public'], denyFile: true }] });
  return dir;
}
function serve(dir: string, port: number): Promise<{ out: string; code: number | null; child: ChildProcess }> {
  return new Promise((done) => {
    const child = spawn(WORKERD, ['serve', join(dir, 'config.capnp'), '--socket-addr', `http=127.0.0.1:${port}`, '--directory-path', `do-storage=${dir}`], { stdio: ['ignore', 'pipe', 'pipe'] }) as unknown as ChildProcess;
    children.push(child);
    let out = '';
    const seen = (b: Buffer) => { out += b.toString(); if (/Listening/.test(out)) done({ out, code: null, child }); };
    child.stdout.on('data', seen); child.stderr.on('data', seen);
    child.on('exit', (code: number | null) => done({ out, code, child }));
  });
}

it('workerd will not start on a config whose node file is missing or malformed, and with one the network refuses the node\'s public address', async () => {
  expect(existsSync(WORKERD), 'the pinned workerd is installed').toBe(true);
  const dir = await config();
  expect(readdirSync(dir)).not.toContain('node-deny.capnp');
  const missing = await serve(dir, await freePort());
  expect(missing.code).not.toBeNull();
  expect(missing.out).toMatch(/Import failed: node-deny\.capnp/);

  writeFileSync(join(dir, 'node-deny.capnp'), 'const egressDeny :List(Text) = [');
  const malformed = await serve(dir, await freePort());
  expect(malformed.code).not.toBeNull();

  const env = writeNodeAddresses(dir, 2, '203.0.113.5,198.51.100.7,10.1.0.4');
  expect(env).toEqual({ REGION_CLUSTER_ADDRESSES: '203.0.113.5,198.51.100.7,10.1.0.4', REGION_NODE_COUNT: '2' });
  const port = await freePort();
  const up = await serve(dir, port);
  expect(up.code).toBeNull();
  const answer = async (host: string) => (await fetch(`http://127.0.0.1:${port}/?host=${host}`)).text();
  for (const host of ['203.0.113.5', '198.51.100.7', '10.1.0.4', '10.0.0.1']) expect(await answer(host)).toMatch(/not allowed/);
  up.child.kill('SIGKILL');
});

it('writes nothing for a list the worker would refuse: not addresses, too few public ones, a count that is not a number', () => {
  const dir = tmp();
  for (const [count, list] of [[2, '203.0.113.5,10.0.0.4'], [1, 'example.com'], [1, ''], ['two', '203.0.113.5'], [2, '203.0.113.5,203.0.113.5'], [1, '2001:db8::1'], [1, '2002::1']] as const) {
    expect(() => writeNodeAddresses(dir, count, list), `${count} ${list}`).toThrow();
  }
  expect(readdirSync(dir)).toEqual([]);
});
