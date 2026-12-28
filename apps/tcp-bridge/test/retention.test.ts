/**
 * Nothing is left open after a connection ends: after a number of them the heap holds no Socket. Counted
 * in a heap snapshot (the V8 inspector), which collects first. Held for a client that drops, one that
 * ends with LOGOUT and a drain, against the real app side; test/closing.test.ts holds every path and
 * an app that does not answer the close.
 */
import tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boot, freePort, type World } from './harness.js';

let w: World;
let inspector: number;
beforeAll(async () => {
  inspector = await freePort();
  w = await boot({ drainMs: 500 }, { inspectorPort: inspector });
  await through((s) => s.destroy()); // the first connections allocate what every later one reuses
}, 30_000);
afterAll(() => w?.stop());

/** The objects a connection uses, counted by kind in one heap snapshot. */
const KINDS = ['workerd / Socket', 'workerd / WebSocket', 'workerd / WritableStreamDefaultWriter', 'Error', 'Promise', 'workerd / CppgcShim'] as const;
async function sockets(): Promise<Record<string, number>> {
  const targets = (await (await fetch(`http://127.0.0.1:${inspector}/json`)).json()) as { webSocketDebuggerUrl: string }[];
  const ws = new WebSocket(targets[0]!.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  const chunks: string[] = [];
  let reply: (() => void) | undefined;
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data));
    if (m.method === 'HeapProfiler.addHeapSnapshotChunk') chunks.push(m.params.chunk);
    if (m.id === 1) reply?.();
  });
  await new Promise<void>((r) => {
    reply = r;
    ws.send(JSON.stringify({ id: 1, method: 'HeapProfiler.takeHeapSnapshot', params: { reportProgress: false } }));
  });
  ws.close();
  const snap = JSON.parse(chunks.join('')) as { snapshot: { meta: { node_fields: string[] } }; nodes: number[]; strings: string[] };
  const fields = snap.snapshot.meta.node_fields;
  const name = fields.indexOf('name');
  const n = Object.fromEntries(KINDS.map((k) => [k, 0]));
  for (let i = 0; i < snap.nodes.length; i += fields.length) {
    const k = snap.strings[snap.nodes[i + name]!]!;
    if (k in n) n[k]!++;
  }
  return n;
}

const COUNT = 12;

/** Nothing of a connection is left: whole objects not at all, and the many small ones (promises, shims) fewer than one a connection. */
function expectNone(before: Record<string, number>, after: Record<string, number>): void {
  const grew = Object.fromEntries(KINDS.map((k) => [k, after[k]! - before[k]!]));
  for (const k of ['workerd / Socket', 'workerd / WebSocket', 'workerd / WritableStreamDefaultWriter', 'Error'] as const) expect(grew[k], k).toBeLessThanOrEqual(0);
  for (const k of ['Promise', 'workerd / CppgcShim'] as const) expect(grew[k], k).toBeLessThan(COUNT);
}

/** Opens connections, waits for each greeting (the connection went through the upgrade), ends each as `end` says. */
async function through(end: (s: tls.TLSSocket) => void): Promise<void> {
  await Promise.all(
    Array.from({ length: COUNT }, () =>
      new Promise<void>((resolve, reject) => {
        const s = tls.connect({ host: '127.0.0.1', port: w.bridgePort, ca: w.ca, servername: 'localhost' });
        s.on('error', () => {});
        s.once('close', () => resolve());
        s.once('data', () => setTimeout(() => end(s), 100));
        setTimeout(() => reject(new Error('no greeting')), 10_000).unref();
      }),
    ),
  );
  for (const until = Date.now() + 10_000; ; await new Promise((r) => setTimeout(r, 50))) {
    const h = (await (await fetch(`http://127.0.0.1:${w.adminPort}/health`)).json()) as { open: number };
    if (h.open === 0) break;
    if (Date.now() > until) throw new Error('connections never closed');
  }
  await new Promise((r) => setTimeout(r, 500));
}

describe('connections that have closed', () => {
  // A snapshot of a small heap is about a second.
  it.each([
    ['the client drops the connection', (s: tls.TLSSocket) => s.destroy()],
    ['the client ends it after LOGOUT', (s: tls.TLSSocket) => s.write('a LOGOUT\r\n')],
  ])('leave no Socket behind when %s', { timeout: 30_000 }, async (_name, end) => {
    const before = await sockets();
    await through(end);
    expectNone(before, await sockets());
  });

  // Last: a drain refuses every connection after it.
  it('leave no Socket behind when the node drains', { timeout: 30_000 }, async () => {
    const before = await sockets();
    await through(() => void fetch(`http://127.0.0.1:${w.adminPort}/drain`, { method: 'POST' }));
    expectNone(before, await sockets());
  });
});
