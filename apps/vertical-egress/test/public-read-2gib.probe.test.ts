import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicReadLine, PUBLIC_READ_MAX_BYTES_CEILING } from '@substrat-run/contracts';
import type { OutboundPolicy } from '../src/worker.js';

declare const __PROBE_PUBLIC_READ_2GIB__: boolean;

/**
 * OPT IN (`SUBSTRAT_PROBE_PUBLIC_READ_2GIB=1`), never part of the gate (#4880): one public read that
 * carries the platform's whole ceiling, 2 GiB, through the real egress worker on workerd, and what it
 * costs. The body is a generated stream from a local server (no file), the app reads it to its end and
 * counts, and the memory of the workerd processes this run started is sampled while it goes. Asserts
 * what must hold anywhere (every byte arrives, the announced length survives, the budget settles at
 * what was carried, memory stays far under the body) and prints the figures for a person to read.
 */
const GIB2 = PUBLIC_READ_MAX_BYTES_CEILING;
const MIB = 1024 * 1024;

const APP = `
export default { async fetch(r) {
  const { line } = await r.json();
  const res = await fetch(...line);
  const length = res.headers.get('content-length');
  const reader = res.body.getReader();
  let bytes = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) return Response.json({ status: res.status, length, bytes });
      bytes += next.value.byteLength;
    }
  } catch (e) { return Response.json({ status: res.status, length, bytes, broke: String(e) }); }
} };`;

/** The resident size, in bytes, of every descendant of this process (the workerd Miniflare started). */
function childrenRss(): number {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 3 && r.every(Number.isFinite));
  const mine = new Set<number>([process.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of rows) if (mine.has(ppid!) && !mine.has(pid!)) (mine.add(pid!), (grew = true));
  }
  mine.delete(process.pid);
  return rows.filter(([pid]) => mine.has(pid!)).reduce((n, [, , rss]) => n + rss! * 1024, 0);
}

describe.skipIf(!__PROBE_PUBLIC_READ_2GIB__)('a 2 GiB public read on workerd (opt in, #4880)', () => {
  let server: Server;
  let mf: Miniflare;
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      let gone = false;
      let wake = () => {};
      res.on('close', () => ((gone = true), wake())).on('drain', () => wake());
      res.writeHead(200, { 'content-length': GIB2 });
      const chunk = Buffer.alloc(64 * 1024);
      for (let sent = 0; sent < GIB2 && !gone; ) {
        const n = Math.min(chunk.length, GIB2 - sent);
        sent += n;
        if (!res.write(chunk.subarray(0, n)) && !gone) await new Promise<void>((resolve) => (wake = resolve));
      }
      res.end();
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
          // The platform's own time limit: this read has the ten minutes production gives it.
          bindings: { PUBLIC_READ: 'apps', PUBLIC_READ_APPS: 'feeds', OUTBOUND_POLICY: policy as unknown as Record<string, unknown> },
          durableObjects: { PUBLIC_READ_BUDGET: 'PublicReadBudget' },
          outboundService: { external: { address: `127.0.0.1:${(server.address() as AddressInfo).port}`, http: {} } },
        },
      ],
    });
    await mf.ready;
  }, 60_000);
  afterAll(async () => {
    await mf?.dispose();
    server?.closeAllConnections();
    server?.close();
  });

  it('carries every byte, keeps its length, settles the day at 2 GiB, and holds far less than the body', async () => {
    const app = await mf.getWorker('app');
    // workerd is up (`mf.ready`) and has served nothing yet: the baseline is what it holds before the read.
    const baseline = childrenRss();
    let peak = baseline;
    const sampler = setInterval(() => void (peak = Math.max(peak, childrenRss())), 100);
    const started = Date.now();
    const res = await app.fetch('http://app/', { method: 'POST', body: JSON.stringify({ line: publicReadLine('https://files.example/blob?sig=a%2Fb') }) });
    const got = (await res.json()) as { status: number; length: string | null; bytes: number; broke?: string };
    clearInterval(sampler);
    const seconds = (Date.now() - started) / 1000;
    console.log(
      `public-read 2 GiB probe: ${seconds.toFixed(1)} s (${(GIB2 / MIB / seconds).toFixed(0)} MiB/s), ` +
        `workerd resident ${(baseline / MIB).toFixed(0)} MiB before, peak ${(peak / MIB).toFixed(0)} MiB (grew ${((peak - baseline) / MIB).toFixed(0)} MiB)`,
    );
    expect(got).toEqual({ status: 200, length: String(GIB2), bytes: GIB2 });
    const ns = await mf.getDurableObjectNamespace('PUBLIC_READ_BUDGET', 'egress');
    const day = await ns.get(ns.idFromName('tenant-a/feeds')).fetch('http://b/admit', {
      method: 'POST', body: JSON.stringify({ day: new Date().toISOString().slice(0, 10), limits: { requests: 1e6, bytes: 1e15 }, reserve: 0 }),
    });
    expect(((await day.json()) as { used: { bytes: number } }).used.bytes).toBe(GIB2);
    // Far under the body: a read buffered anywhere on the way would grow by gigabytes, not tens of megabytes.
    expect(peak - baseline).toBeLessThan(256 * MIB);
  }, 700_000);
});
