import { build } from 'esbuild';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { publicReadLine, PUBLIC_READ_LINE_URL, PUBLIC_READ_MAX_BYTES_CEILING } from '@substrat-run/contracts';
import type { OutboundPolicy } from '../src/worker.js';

/**
 * A public read's body on workerd (D-86, #4880): the real egress worker as an app's outbound worker,
 * in front of a host that is an HTTP server on this machine. What a node suite cannot answer: the
 * length the runtime sends, how far ahead of a slow app the host is read, and whether an app that goes
 * away, a host that dies and a host that stalls each settle the day's budget.
 */

/** The app: reads the line as it is told. */
const APP = `
const read = async ({ line, stopAfterMs }) => {
  const res = await fetch(...line);
  const length = res.headers.get('content-length');
  const reader = res.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return { status: res.status, length, bytes, url: res.url };
      bytes += next.value.byteLength;
      if (stopAfterMs) {
        await new Promise((r) => setTimeout(r, stopAfterMs));
        await reader.cancel('enough');
        return { status: res.status, length, bytes };
      }
    }
  } catch (e) { return { status: res.status, length, bytes, broke: String(e) }; }
};
export default { async fetch(r) { return Response.json(await read(await r.json())); } };`;

const GIB2 = PUBLIC_READ_MAX_BYTES_CEILING;
const FILE = 1_000_003;
let asked: string[] = [];
let sent = 0;
let server: Server;
let mf: Miniflare;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    asked.push(req.url!);
    sent = 0;
    let gone = false;
    let wake = () => {};
    res.on('close', () => ((gone = true), wake())).on('drain', () => wake());
    const kind = req.url!.split('?')[0];
    if (kind === '/gzip') return void res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(Buffer.alloc(FILE)));
    if (kind === '/moved') return void res.writeHead(302, { location: '/file?sig=c%2Fd' }).end();
    if (kind === '/empty') return void res.writeHead(200, { 'content-length': 0 }).end();
    const huge = kind === '/huge' || kind === '/unannounced';
    const size = huge ? GIB2 : FILE;
    res.writeHead(200, kind === '/unannounced' ? {} : { 'content-length': size });
    const stop = huge || kind === '/file' ? size : size / 2;
    const chunk = Buffer.alloc(64 * 1024);
    while (sent < stop && !gone) {
      const n = Math.min(chunk.length, stop - sent);
      sent += n;
      if (!res.write(chunk.subarray(0, n)) && !gone) await new Promise<void>((resolve) => (wake = resolve));
    }
    if (kind === '/dies') res.destroy();
    else if (kind !== '/stalls') res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const out = await build({
    entryPoints: [fileURLToPath(new URL('../src/worker.ts', import.meta.url).href)],
    bundle: true, format: 'esm', platform: 'neutral', conditions: ['workerd', 'worker', 'import'], mainFields: ['module', 'main'], write: false,
  });
  const policy: OutboundPolicy = { slug: 'feeds', tenant: 'tenant-a', hosts: [], publicRead: { maxBytes: GIB2 }, primary: true };
  mf = new Miniflare({
    workers: [
      { name: 'app', modules: true, script: APP, compatibilityDate: '2025-01-01', outboundService: 'egress' },
      {
        name: 'egress',
        modules: [{ type: 'ESModule', path: 'worker.mjs', contents: out.outputFiles[0]!.text }],
        compatibilityDate: '2025-01-01',
        bindings: { PUBLIC_READ: 'apps', PUBLIC_READ_APPS: 'feeds', PUBLIC_READ_TIMEOUT_MS: '1500', OUTBOUND_POLICY: policy as unknown as Record<string, unknown> },
        durableObjects: { PUBLIC_READ_BUDGET: 'PublicReadBudget' },
        outboundService: { external: { address: `127.0.0.1:${(server.address() as AddressInfo).port}`, http: {} } },
      },
    ],
  });
  await mf.ready;
});
afterAll(async () => {
  await mf?.dispose();
  server?.closeAllConnections();
  server?.close();
});

const ask = async (path: string, over: Record<string, unknown> = {}) => {
  asked = [];
  const app = await mf.getWorker('app');
  const res = await app.fetch('http://app/', { method: 'POST', body: JSON.stringify({ line: publicReadLine(`https://files.example${path}`), ...over }) });
  return (await res.json()) as { status?: number; length?: string | null; bytes?: number; broke?: string };
};

/** The bytes the app's day holds, asked as one more read that reserves none. */
const held = async (): Promise<number> => {
  const ns = await mf.getDurableObjectNamespace('PUBLIC_READ_BUDGET', 'egress');
  const res = await ns.get(ns.idFromName('tenant-a/feeds')).fetch('http://b/admit', {
    method: 'POST', body: JSON.stringify({ day: new Date().toISOString().slice(0, 10), limits: { requests: 1e6, bytes: 1e15 }, reserve: 0 }),
  });
  return ((await res.json()) as { used: { bytes: number } }).used.bytes;
};
/** What `run` added to the day once it settled; a read never settled stays at its 2 GiB. */
const settles = async (run: () => Promise<void>, most: number) => {
  const before = await held();
  await run();
  await vi.waitFor(async () => expect((await held()) - before).toBeLessThanOrEqual(most), { timeout: 5000, interval: 50 });
};

describe("a public read's body, on workerd", () => {
  it('keeps the length its host announced, and settles at the bytes it carried', async () => {
    await settles(async () => {
      expect(await ask('/moved?sig=a%2Fb')).toEqual({ status: 200, length: String(FILE), bytes: FILE, url: PUBLIC_READ_LINE_URL });
    }, FILE);
    // The redirect is the exit's to follow, its address the host's alone: the app sees the line's.
    expect(asked).toEqual(['/moved?sig=a%2Fb', '/file?sig=c%2Fd']);
  });

  it('an empty file is an answer of no bytes', async () => {
    await settles(async () => {
      expect(await ask('/empty')).toMatchObject({ status: 200, length: '0', bytes: 0 });
    }, 0);
  });

  it.each([
    ['announced', '/huge', String(GIB2)],
    ['of no announced length', '/unannounced', null],
  ])('a 2 GiB file %s is read no faster than the app reads it, and an app that stops gives the budget back', async (_what, path, length) => {
    await settles(async () => {
      expect(await ask(path, { stopAfterMs: 300 })).toMatchObject({ status: 200, length });
    }, 8 * 1024 * 1024);
    // What the host got rid of: socket buffers and one read, where an unheld read would be far ahead.
    expect(sent).toBeLessThan(32 * 1024 * 1024);
  });

  it.each([
    ['dies half way', '/dies'],
    ['stalls past the time limit', '/stalls'],
  ])('a host that %s breaks the read, never ends it early, and settles it', async (_what, path) => {
    await settles(async () => {
      const got = await ask(path);
      expect(got).toMatchObject({ status: 200, length: String(FILE), broke: expect.any(String) });
      expect(got.bytes).toBeLessThan(FILE);
    }, FILE);
  });

  it('an encoded body is decoded, and announces no length', async () => {
    expect(await ask('/gzip')).toMatchObject({ status: 200, length: null, bytes: FILE });
  });
});
