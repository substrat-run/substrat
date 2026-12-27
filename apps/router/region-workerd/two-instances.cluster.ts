/**
 * OPT-IN proof (`pnpm --filter @substrat-run/router test:region-cluster`, in no CI gate): the region bundle on TWO
 * workerd nodes in cluster mode, over one local MinIO bucket (tools/local-env/cluster.mjs, the pinned binary at
 * ~/.substrat-local/bin/minio). It shows, on this machine only, what the region needs of a cluster:
 *   - one directory and one app database for both nodes: a publish through A is seen by B's very next request, and a
 *     counter in the app's SQLite counts calls made through either node;
 *   - a planned stop of a node under a steady stream of calls through the other one loses no acknowledged write, and the
 *     gap is a number, printed;
 *   - kill -9 of a node is survived too, after the lease gap.
 * Loopback only; nothing leaves this machine.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { EncryptJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fleetDirectoryKey } from '@substrat-run/contracts';
// @ts-expect-error plain JS
import { writeCapnp } from '../../../tools/local-env/capnp.mjs';
// @ts-expect-error plain JS
import { nodeServeArgs } from '../../../tools/local-env/node-binds.mjs';
// @ts-expect-error plain JS
import { CLUSTER_PREFIX, clusterEnv, s3Call } from '../../../tools/local-env/cluster.mjs';
// @ts-expect-error plain JS
import { killOnExit, workerdBin } from '../../../tools/workerd-bin.mjs';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const REGION = 'west';
const SECRET = crypto.randomUUID() + crypto.randomUUID();
const HOST = 'app.region.example.test';
const TENANT = '01JZ0000000000000000000001';
const SCOPE = '01JZ0000000000000000000002';
/** A neutral public name (IANA's), and names whose public DNS answer is an address that must stay shut. */
const PUBLIC = 'example.com';
const NAMED_PRIVATE = ['localtest.me', '169.254.169.254.nip.io', '10.0.0.1.nip.io'];
/** `REGION_CLUSTER_POLICIES=1`: the nodes run as a bucket user that holds the node policy only, and the rest of this file's checks are made under it. */
const POLICIES = process.env.REGION_CLUSTER_POLICIES === '1';
const haveMinio = existsSync(join(homedir(), '.substrat-local', 'bin', 'minio')) || Boolean(process.env.LOCAL_ENV_MINIO);

const appSource = `
import { DurableObject } from 'cloudflare:workers';
export class AppFacet extends DurableObject {
  async fetch(request) {
    const u = new URL(request.url).searchParams.get('egress');
    if (u) {
      try { const r = await fetch(u, { redirect: 'manual' }); return Response.json({ status: r.status, text: (await r.text()).slice(0, 80) }); }
      catch (e) { return Response.json({ error: String(e) }); }
    }
    const sql = this.ctx.storage.sql;
    sql.exec('create table if not exists hits (n integer)');
    sql.exec('insert into hits values (1)');
    return Response.json({ hits: sql.exec('select count(*) as c from hits').one().c });
  }
}
export default { fetch: () => new Response('not an entry') };
`;

const freePort = () => new Promise<number>((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => ok(port)); });
});
const portFree = (port: number) => new Promise<boolean>((ok) => {
  const s = createServer().once('error', () => ok(false)).listen(port, '127.0.0.1', () => s.close(() => ok(true)));
});
/** `REGION_CLUSTER_NUMBERS=<file>`: one JSON line per measurement, for a run repeated many times. */
const note = (what: string, numbers: Record<string, unknown>) => { if (process.env.REGION_CLUSTER_NUMBERS) appendFileSync(process.env.REGION_CLUSTER_NUMBERS, JSON.stringify({ what, ...numbers }) + '\n'); };
/** A step that must finish: when it does not, the failure says what it waited for and for how long. */
const within = <T>(what: string, ms: number, work: Promise<T>) => new Promise<T>((ok, fail) => {
  const timer = setTimeout(() => fail(new Error(`${what} did not finish in ${ms} ms`)), ms);
  work.then((v) => { clearTimeout(timer); ok(v); }, (e) => { clearTimeout(timer); fail(e); });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Node = { name: 'a' | 'b'; http: number; cluster: number; child?: ChildProcess; log: string };
let dir = '';
let stopStore: () => Promise<void> = async () => {};
let store: { env: Record<string, string>; users?: { node: { access: string; secret: string }; deploy: { access: string; secret: string } }; rootSecret: string };
let config = '';
let envFile = '';
const nodes: Node[] = [{ name: 'a', http: 0, cluster: 0, log: '' }, { name: 'b', http: 0, cluster: 0, log: '' }];

const call = (n: Node, path: string, init: { method?: string; host?: string; body?: string } = {}, timeoutMs = 3000) =>
  new Promise<{ status: number; text: string }>((ok, fail) => {
    const req = httpRequest({ host: '127.0.0.1', port: n.http, path, method: init.method ?? 'GET', timeout: timeoutMs, headers: {
      host: init.host ?? HOST, ...(init.body ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => ok({ status: res.statusCode!, text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', fail);
    req.end(init.body);
  });

let storePid = 0;
let s3Port = 0;
let auditPort = 0;
let auditServer: ReturnType<typeof createServer> | undefined;
const audit: { api?: { name?: string; object?: string; statusCode?: number; status?: string }; accessKey?: string }[] = [];
killOnExit(() => {
  for (const n of nodes) if (n.child && n.child.exitCode === null) n.child.kill('SIGKILL');
  if (storePid) try { process.kill(storePid, 'SIGKILL'); } catch { /* already gone */ }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const start = async (n: Node) => {
  // The command line is the one `nodeServeArgs` builds and judges: the two ports on named addresses, and no other way to listen.
  n.child = spawn(workerdBin(), nodeServeArgs({ dataDir: join(dir, 'do-' + n.name), config, entry: 'config', envFile,
    service: { address: '127.0.0.1', port: n.http }, cluster: { address: '127.0.0.1', port: n.cluster } }),
  { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '', ...store.env } });
  await new Promise<void>((ok, fail) => {
    let log = '';
    const timer = setTimeout(() => fail(new Error(`node ${n.name} did not start: ${log}`)), 60_000);
    for (const s of [n.child!.stdout!, n.child!.stderr!]) s.on('data', (d) => { log += d; n.log += d; if (log.includes('Listening')) { clearTimeout(timer); ok(); } });
    n.child!.once('exit', (code) => fail(new Error(`node ${n.name} exited ${code}: ${log}`)));
  });
};
const stop = async (n: Node, signal: 'SIGTERM' | 'SIGKILL') => {
  const c = n.child!;
  if (c.exitCode !== null || c.signalCode !== null) { n.child = undefined; return; }
  const gone = new Promise((r) => c.once('exit', r));
  c.kill(signal);
  await within(`node ${n.name} to exit after ${signal}`, 30_000, gone);
  n.child = undefined;
};

const publish = async (n: Node, startedAt: number) => {
  const directory = { regionId: REGION, startedAt, entries: [{ hostname: HOST, release: 'r1',
    target: { tenantId: TENANT, scopeId: SCOPE, verticalSlug: 'todo', deploymentRef: 'stable', region: null, surface: 'app', primary: true, outboundHosts: [PUBLIC, ...NAMED_PRIVATE] } }] };
  const body = await new EncryptJWT({ directory }).setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience(REGION).setIssuedAt().setExpirationTime('90s').encrypt(await fleetDirectoryKey(REGION, SECRET));
  return call(n, '/internal/region-directory', { method: 'PUT', body, host: 'control.example.test' });
};
const hits = async (n: Node) => (JSON.parse((await call(n, '/')).text) as { hits: number }).hits;

/** Calls through `via` every 100 ms while `during` runs; each answer is recorded with when it came. */
async function stream(via: Node, during: () => Promise<unknown>) {
  const acked: number[] = [];
  let failed = 0;
  const kinds: Record<string, number> = {};
  const note = (k: string) => { kinds[k] = (kinds[k] ?? 0) + 1; };
  let last = Date.now();
  let longest = 0;
  let live = true;
  const loop = (async () => {
    while (live) {
      try {
        const r = await call(via, '/', {}, 2500);
        if (r.status === 200) { acked.push((JSON.parse(r.text) as { hits: number }).hits); longest = Math.max(longest, Date.now() - last); last = Date.now(); }
        else { failed++; note(`status ${r.status}: ${r.text.replace(/\s+/g, ' ').slice(0, 90)}`); }
      } catch (e) { failed++; note((e as Error).message); }
      await sleep(100);
    }
  })();
  await during();
  await sleep(500);
  live = false;
  await loop;
  return { acked, failed, kinds, longestGapMs: longest };
}

describe.skipIf(!haveMinio)('two nodes of the region bundle in cluster mode', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'region-cluster-'));
    const releases = { [JSON.stringify(['todo', 'r1'])]: appSource };
    const bundle = (await build({
      entryPoints: [resolve(ROOT, 'apps/router/region-workerd/alarm-probe-entry.ts')], bundle: true, minify: true, format: 'esm', platform: 'neutral',
      target: 'es2022', conditions: ['workerd', 'worker', 'browser'], mainFields: ['module', 'main'],
      external: ['cloudflare:*', 'node:*'], define: { __REGION_RELEASES__: JSON.stringify(releases) }, write: false, logLevel: 'silent',
    })).outputFiles[0]!.contents;
    config = await writeCapnp({
      compatibility_date: '2026-01-01',
      vars: { REGION_ID: REGION, REGION_EGRESS: 'on', REGION_EGRESS_HOSTS: [PUBLIC, ...NAMED_PRIVATE].join(','), REGION_CLUSTER_ADDRESSES: '127.0.0.1,::1', REGION_NODE_COUNT: '2', REGION_TEST_LOOPBACK_NODES: 'yes', RATE_LIMITS: JSON.stringify({ credential: { limit: 1200, period: 60 }, ip: { limit: 6000, period: 60 } }) },
      durable_objects: { bindings: [
        { name: 'APPS', class_name: 'AppSupervisor' }, { name: 'PROBE', class_name: 'AlarmProbe' }, { name: 'LOAD', class_name: 'LoadProbe' }, { name: 'DIRECTORY', class_name: 'DirectoryPublisher' }, { name: 'RATE_LIMIT_DO', class_name: 'RateLimitDO' },
      ] },
      worker_loaders: [{ binding: 'LOADER' }],
      migrations: [{ new_sqlite_classes: ['AlarmProbe', 'LoadProbe', 'AppSupervisor', 'DirectoryPublisher', 'RateLimitDO'] }],
    }, join(dir, 'config'), { workerJs: bundle, secrets: ['REGION_PLATFORM_SECRET'], cluster: true, networks: [{ name: 'EGRESS_NET', allow: ['public'], deny: ['127.0.0.1'], trustBrowserCas: true }] });
    envFile = join(dir, 'region.env');
    writeFileSync(envFile, `REGION_PLATFORM_SECRET=${SECRET}\n`, { mode: 0o600 });
    let auditUrl: string | undefined;
    if (POLICIES) {
      // The store reports every call it judged; the ones it refused are what this run is read against.
      auditServer = createServer((req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => { res.end(); try { audit.push(JSON.parse(body)); } catch { /* not an event */ } });
      });
      await new Promise<void>((ok) => auditServer!.listen(0, '127.0.0.1', ok));
      auditPort = (auditServer.address() as { port: number }).port;
      auditUrl = `http://127.0.0.1:${auditPort}/`;
    }
    // The store's console takes the next port: both must be free. Another process may take one between the check and the bind,
    // which the store reports by not coming up: three tries, each on new ports.
    let started: Awaited<ReturnType<typeof clusterEnv>> | undefined;
    for (let attempt = 1; !started; attempt += 1) {
      let s3 = await freePort();
      while (!(await portFree(s3 + 1)) || s3 === auditPort) s3 = await freePort();
      s3Port = s3;
      try {
        started = await clusterEnv({ home: dir, s3Port: s3 }, {}, () => {}, (state: { s3?: { pid: number } }) => { if (state.s3) storePid = state.s3.pid; }, (stopper: () => Promise<void>) => { stopStore = stopper; }, { policies: POLICIES, auditUrl });
      } catch (e) {
        if (attempt === 3) throw e;
        await stopStore();
        rmSync(join(dir, 's3'), { recursive: true, force: true });
      }
    }
    store = started;
    stopStore = started.stop;
    for (const n of nodes) { n.http = await freePort(); n.cluster = await freePort(); mkdirSync(join(dir, 'do-' + n.name)); }
    await start(nodes[0]!);
    await start(nodes[1]!);
  });

  afterAll(async () => {
    for (const n of nodes) if (n.child) await stop(n, 'SIGKILL');
    await stopStore();
    auditServer?.close();
    storePid = 0; // gone: a later exit must not signal a pid the system has reused
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const [a, b] = nodes as [Node, Node];

  it('a publish through one node is seen by the other, and both count into one app database', async () => {
    expect((await call(b, '/')).status).toBe(404);
    expect((await publish(a, Date.now() - 1000)).status).toBe(204);
    const seen: number[] = [];
    for (const n of [b, a, b, a, b, a]) seen.push(await hits(n));
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('a planned stop of either node, under a steady stream through the other, loses no acknowledged write', async () => {
    for (const [leaving, staying] of [[a, b], [b, a]] as const) {
      const before = await hits(staying);
      const run = await stream(staying, async () => { await sleep(1000); await stop(leaving, 'SIGTERM'); await sleep(1500); });
      const stored = await hits(staying);
      // Every acknowledged call is a distinct stored row; a call that failed may or may not have been stored.
      expect(new Set(run.acked).size).toBe(run.acked.length);
      expect(stored - before - 1).toBeGreaterThanOrEqual(run.acked.length);
      expect(stored - before - 1).toBeLessThanOrEqual(run.acked.length + run.failed);
      console.log(`planned stop of ${leaving.name}: ${run.acked.length} acknowledged, ${run.failed} failed ${JSON.stringify(run.kinds)}, longest gap ${run.longestGapMs} ms`);
      await start(leaving);
      expect((await call(leaving, '/')).status).toBe(200);
    }
  });

  // Cost probes, not gates (`REGION_CLUSTER_PLANNED=1`): what one node's planned stop costs the region. Numbers go to `REGION_CLUSTER_NUMBERS`.
  const probe = describe.skipIf(process.env.REGION_CLUSTER_PLANNED !== '1');
  probe('planned stop probes', () => {
    const settle = async (n: Node) => { await start(n); await sleep(3000); };
    const obj = (n: Node, name: string, tail = 'hit', timeout = 5000) => call(n, `/__obj/${name}/${tail}`, {}, timeout);

    it('PROBE (a) clean and drained, each with either node leading', async () => {
      for (const leaving of [a, b]) for (const drained of [false, true]) {
        const staying = leaving === a ? b : a;
        for (let i = 0; i < 3; i += 1) await call(leaving, '/');
        let routing = true;
        let toLeaving = 0;
        const toLeavingKinds: Record<string, number> = {};
        const clients = (async () => {
          while (routing) {
            try { const r = await call(leaving, '/', {}, 2500); if (r.status === 200) toLeaving += 1; else toLeavingKinds[`status ${r.status}`] = (toLeavingKinds[`status ${r.status}`] ?? 0) + 1; }
            catch (e) { toLeavingKinds[(e as Error).message] = (toLeavingKinds[(e as Error).message] ?? 0) + 1; }
            await sleep(100);
          }
        })();
        const at = { stop: 0, exitMs: 0 };
        const run = await stream(staying, async () => {
          await sleep(1000);
          if (drained) { routing = false; await sleep(1000); }
          at.stop = Date.now();
          await stop(leaving, 'SIGTERM');
          at.exitMs = Date.now() - at.stop;
          routing = false;
          await sleep(6000);
        });
        await clients;
        const restarted = Date.now();
        await start(leaving);
        note(`(a) ${drained ? 'drained' : 'clean'} leaving ${leaving.name}`, { exitMs: at.exitMs, failedViaStaying: run.failed, kinds: run.kinds, longestGapMs: run.longestGapMs, toLeaving, toLeavingKinds, restartMs: Date.now() - restarted });
        await sleep(3000);
      }
    }, 240_000);

    for (const count of [50, 500]) {
      it(`PROBE (b) ${count} objects on the leaving node`, async () => {
        const names = Array.from({ length: count }, (_, i) => `o${count}-${i}`);
        const par = async <T>(items: string[], width: number, work: (s: string) => Promise<T>) => {
          const out: T[] = [];
          let next = 0;
          await Promise.all(Array.from({ length: width }, async () => { while (next < items.length) { const k = items[next++]!; out.push(await work(k)); } }));
          return out;
        };
        await par(names, 25, (k) => obj(a, k, 'hit', 30_000)); // the objects start on the leaving node
        const t0 = Date.now();
        const leaving = stop(a, 'SIGTERM');
        const lat: { ms: number; ok: boolean; hits?: number; err?: string }[] = [];
        await par(names, 25, async (k) => {
          const began = Date.now();
          try { const r = await obj(b, k, 'hit', 60_000); lat.push({ ms: Date.now() - began, ok: r.status === 200, hits: r.status === 200 ? (JSON.parse(r.text) as { hits: number }).hits : undefined, err: r.status === 200 ? undefined : `status ${r.status}` }); }
          catch (e) { lat.push({ ms: Date.now() - began, ok: false, err: (e as Error).message }); }
        });
        const allDone = Date.now() - t0;
        await leaving;
        const exitMs = Date.now() - t0;
        // The same objects once the node is gone: each must hold both its writes.
        const after = await par(names, 25, async (k) => { try { return (JSON.parse((await obj(b, k, 'hit', 60_000)).text) as { hits: number }).hits; } catch { return -1; } });
        const ms = lat.map((l) => l.ms).sort((x, y) => x - y);
        note(`(b) ${count} objects`, { exitMs, allAnsweredMs: allDone, failed: lat.filter((l) => !l.ok).length, over1s: ms.filter((m) => m > 1000).length, over8s: ms.filter((m) => m > 8000).length, over15s: ms.filter((m) => m > 15000).length, p50: ms[Math.floor(ms.length / 2)], p99: ms[Math.floor(ms.length * 0.99)], max: ms.at(-1), lostWrites: after.filter((h) => h < 3).length, kinds: lat.filter((l) => !l.ok).map((l) => l.err).slice(0, 3) });
        await settle(a);
      }, 300_000);
    }

    // (b2) many objects; `killAfter` is the process manager's stop time: the node is killed that long after the signal if it has not exited.
    for (const [count, killAfter] of [[2000, null], [2000, 8000], [2000, 2000]] as const) {
      it(`PROBE (b2) ${count} objects, ${killAfter === null ? 'left to exit' : `killed ${killAfter} ms after the signal`}`, async () => {
        const tag = `p${count}-${killAfter ?? 'free'}`;
        const names = Array.from({ length: count }, (_, i) => `${tag}-${i}`);
        const par = async <T>(items: string[], width: number, work: (s: string) => Promise<T>) => {
          const out: T[] = new Array(items.length);
          let next = 0;
          await Promise.all(Array.from({ length: width }, async () => { while (next < items.length) { const i = next++; out[i] = await work(items[i]!); } }));
          return out;
        };
        await par(names, 50, (k) => obj(a, k, 'hit', 60_000));
        const t0 = Date.now();
        let exitAt = 0;
        let killed = false;
        const exited = stop(a, 'SIGTERM').then(() => { exitAt = Date.now(); });
        const killer = killAfter === null ? undefined : setTimeout(() => { if (a.child && a.child.exitCode === null) { killed = true; a.child.kill('SIGKILL'); } }, killAfter);
        const lat = await par(names, 50, async (k) => {
          const began = Date.now();
          try { const r = await obj(b, k, 'hit', 90_000); return { ms: Date.now() - began, ok: r.status === 200 }; } catch { return { ms: Date.now() - began, ok: false }; }
        });
        const answeredMs = Date.now() - t0;
        await exited;
        if (killer) clearTimeout(killer);
        const exitMs = exitAt - t0;
        const after = await par(names, 50, async (k) => { try { return (JSON.parse((await obj(b, k, 'hit', 90_000)).text) as { hits: number }).hits; } catch { return -1; } });
        const ms = lat.map((l) => l.ms).sort((x, y) => x - y);
        note(`(b2) ${count} objects ${killAfter === null ? 'free' : `killed at ${killAfter}`}`, { exitMs, killed, allAnsweredMs: answeredMs, failed: lat.filter((l) => !l.ok).length, over5s: ms.filter((m) => m > 5000).length, over10s: ms.filter((m) => m > 10_000).length, over19s: ms.filter((m) => m > 19_000).length, p50: ms[Math.floor(ms.length / 2)], p99: ms[Math.floor(ms.length * 0.99)], max: ms.at(-1), acknowledgedButLost: lat.filter((l, i) => l.ok && after[i]! < 3).length, failedButLanded: lat.filter((l, i) => !l.ok && after[i] === 3).length, failedNotLanded: lat.filter((l, i) => !l.ok && after[i] === 2).length, unreadAfter: after.filter((h) => h < 0).length, appliedTwice: after.filter((h) => h > 3).length });
        await settle(a);
      }, 400_000);
    }

    it('PROBE (c) a request of 3 s and one of 10 s in flight when SIGTERM arrives', async () => {
      await obj(a, 's3', 'hit'); await obj(a, 's10', 'hit'); await obj(a, 'v3', 'hit'); await obj(a, 'v10', 'hit');
      const result: Record<string, unknown> = {};
      const timed = (label: string, via: Node, name: string, ms: number) => {
        const began = Date.now();
        return obj(via, name, `slow?ms=${ms}`, 60_000).then((r) => { result[label] = { status: r.status, tookMs: Date.now() - began }; }, (e) => { result[label] = { error: (e as Error).message, tookMs: Date.now() - began }; });
      };
      const flights = [timed('3s via leaving', a, 's3', 3000), timed('10s via leaving', a, 's10', 10_000), timed('3s via staying', b, 'v3', 3000), timed('10s via staying', b, 'v10', 10_000)];
      await sleep(300);
      const t0 = Date.now();
      await stop(a, 'SIGTERM');
      const exitMs = Date.now() - t0;
      await Promise.all(flights);
      note('(c) in flight at SIGTERM', { exitMs, ...result });
      await settle(a);
    }, 120_000);

    it('PROBE (d) an open WebSocket when SIGTERM arrives', async () => {
      await obj(a, 'ws', 'hit');
      const opened = (n: Node) => new Promise<WebSocket>((ok, fail) => {
        const ws = new WebSocket(`ws://127.0.0.1:${n.http}/__obj/ws/socket`);
        const timer = setTimeout(() => fail(new Error('open timeout')), 3000);
        ws.addEventListener('open', () => { clearTimeout(timer); ok(ws); });
        ws.addEventListener('error', () => { clearTimeout(timer); fail(new Error('open error')); });
      });
      const ws = await opened(a);
      const closed = new Promise<{ code: number; clean: boolean; at: number }>((ok) => ws.addEventListener('close', (e) => ok({ code: e.code, clean: e.wasClean, at: Date.now() })));
      let echoed = 0;
      ws.addEventListener('message', () => { echoed += 1; });
      const ping = setInterval(() => { try { ws.send('x'); } catch { /* closed */ } }, 100);
      await sleep(500);
      const t0 = Date.now();
      const leaving = stop(a, 'SIGTERM');
      const close = await within('the socket to close', 20_000, closed);
      clearInterval(ping);
      // Reconnect through the other node as a client would, every 100 ms, until a socket opens and echoes.
      let attempts = 0;
      let reconnectedAt = 0;
      while (!reconnectedAt && Date.now() - t0 < 30_000) {
        attempts += 1;
        try {
          const again = await opened(b);
          const echo = new Promise<void>((ok) => again.addEventListener('message', () => ok()));
          again.send('x');
          await within('an echo', 3000, echo);
          reconnectedAt = Date.now();
          again.close();
        } catch { await sleep(100); }
      }
      await leaving;
      note('(d) websocket', { closeCode: close.code, clean: close.clean, closedAfterMs: close.at - t0, reconnectedAfterMs: reconnectedAt ? reconnectedAt - t0 : null, attempts, echoedBeforeClose: echoed, exitMs: Date.now() - t0 });
      await settle(a);
    }, 120_000);
  });

  it('an app reaches a declared public host through the region, and a declared name answering a shut address is refused', async () => {
    const egress = async (u: string) => JSON.parse((await call(a, `/?egress=${encodeURIComponent(u)}`, {}, 15_000)).text) as { status?: number; text?: string; error?: string };
    const open = await egress(`https://${PUBLIC}/`);
    expect(open.status, JSON.stringify(open)).toBe(200);
    expect(open.text).toMatch(/<html/i);
    for (const name of NAMED_PRIVATE) {
      const refused = await egress(`https://${name}/`);
      expect(refused.status, name).not.toBe(200);
      console.log(`${name}: ${JSON.stringify(refused)}`);
    }
    // Undeclared, an address, and a port other than 443: refused before any connect.
    for (const u of ['https://example.org/', 'https://93.184.216.34/', `https://${PUBLIC}:8443/`, `http://${PUBLIC}/`]) {
      const r = await egress(u);
      expect(r.status === 200 ? 'reached' : 'refused', u).toBe('refused');
    }
  });

  it('kill -9 of a node is survived after the lease gap, with the same accounting', async () => {
    const before = await within('the count read through b before the kill', 10_000, hits(b));
    const run = await within('the stream through b across the kill', 60_000, stream(b, async () => { await sleep(1000); await stop(a, 'SIGKILL'); await sleep(30_000); }));
    const stored = await within('the count read through b after the kill', 10_000, hits(b));
    expect(new Set(run.acked).size).toBe(run.acked.length);
    expect(stored - before - 1).toBeGreaterThanOrEqual(run.acked.length);
    expect(stored - before - 1).toBeLessThanOrEqual(run.acked.length + run.failed);
    expect(run.longestGapMs).toBeLessThan(40_000);
    console.log(`kill -9 of a: ${run.acked.length} acknowledged, ${run.failed} failed ${JSON.stringify(run.kinds)}, longest gap ${run.longestGapMs} ms`);
    const restarted = Date.now();
    await start(a);
    console.log(`a started again after ${Date.now() - restarted} ms`);
    note('kill -9', { acked: run.acked.length, failed: run.failed, kinds: run.kinds, longestGapMs: run.longestGapMs, restartMs: Date.now() - restarted });
  });

  it('a changed cluster key means stopping both nodes and starting them again: how long the region is down', async () => {
    const before = await hits(b);
    const began = Date.now();
    // Stopped one after the other, as an operator would; planned stops (SIGTERM).
    await stop(a, 'SIGTERM');
    await stop(b, 'SIGTERM');
    const stopped = Date.now() - began;
    store.env.WORKERD_CLUSTER_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    await start(a);
    await start(b);
    const started = Date.now() - began;
    let answered = 0;
    for (;;) {
      try {
        if ((await call(a, '/', {}, 2000)).status === 200) { answered = Date.now() - began; break; }
      } catch { /* not yet */ }
      if (Date.now() - began > 90_000) throw new Error('the region did not answer within 90 s of the key change');
      await sleep(100);
    }
    console.log(`key change: both stopped after ${stopped} ms, both started after ${started} ms, first answer after ${answered} ms`);
    // The data is the bucket's and survives the key. At least the two counted calls (a timed-out one may also have written).
    expect(await hits(b)).toBeGreaterThanOrEqual(before + 2);
  });

  describe.skipIf(!POLICIES)('under the two bucket policies', () => {
    const T = 'substrat-local-cluster';
    const V1 = `${CLUSTER_PREFIX}/v1`;
    /** What the checks below ask the store to refuse, as the store's own audit will name it. */
    const askedFor: string[] = [];
    const refusedWrite = (user: 'region-node' | 'region-deploy', api: string, key: string) => askedFor.push(`${user} ${api} ${key} 403`);
    const asNode = (method: string, key: string, body = '') => s3Call(s3Port, store.users!.node.access, store.users!.node.secret, method, `/${T}/${key}`, { body: Buffer.from(body) });
    const asDeploy = (method: string, key: string, body = '') => s3Call(s3Port, store.users!.deploy.access, store.users!.deploy.secret, method, `/${T}/${key}`, { body: Buffer.from(body) });

    it('an alarm set on an object moves with it when its node stops, and fires on the other', async () => {
      for (const [leaving, staying] of [[a, b], [b, a]] as const) {
        const fired = async () => JSON.parse((await call(staying, '/__alarm/count', {}, 5000)).text).fired as number;
        const before = await fired();
        // Set through the node that is about to stop, which then holds the object, and read through the other one.
        const armed = await call(leaving, '/__alarm/arm?ms=9000');
        expect(armed.status, armed.text.slice(0, 600)).toBe(200);
        await stop(leaving, 'SIGTERM');
        await sleep(11_000);
        expect(await fired(), `after ${leaving.name} stopped`).toBe(before + 1);
        await start(leaving);
      }
    }, 120_000);

    it('a publisher with the deploy policy publishes, and both nodes restart onto it', async () => {
      const project = join(dir, 'project');
      mkdirSync(project);
      writeFileSync(join(project, 'wrangler.jsonc'), JSON.stringify({ name: 'proof', main: 'index.js', compatibility_date: '2026-01-01' }));
      writeFileSync(join(project, 'index.js'), "export default { fetch: () => new Response('deployed') };");
      const published = spawnSync(workerdBin(), ['deploy', '--experimental', project, '--bucket', `s3://${T}/${CLUSTER_PREFIX}`, '--endpoint', `http://127.0.0.1:${s3Port}`, '--verbose'], {
        encoding: 'utf8', env: { PATH: process.env.PATH ?? '', AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: store.users!.deploy.access, AWS_SECRET_ACCESS_KEY: store.users!.deploy.secret },
      });
      console.log(`workerd deploy: exit ${published.status} ${published.stdout.trim()} ${published.stderr.trim().slice(-400)}`);
      expect(published.status).toBe(0);
      for (const n of [a, b]) { await stop(n, 'SIGTERM'); }
      await start(a);
      await start(b);
      expect((await call(a, '/')).status).toBe(200);
      expect((await call(b, '/')).status).toBe(200);
    }, 120_000);

    it('a node can not write or delete under deploy/, and the publisher can not read anything else', async () => {
      const planted = await asNode('PUT', `${V1}/deploy/planted`, 'x');
      refusedWrite('region-node', 'PutObject', `${V1}/deploy/planted`);
      expect([planted.status, planted.text.match(/<Code>(\w+)/)?.[1]]).toEqual([403, 'AccessDenied']);
      // The exact key `deploy`, without the slash, and anything outside the cluster's own prefix.
      expect((await asNode('PUT', `${V1}/deploy`, 'x')).status).toBe(403);
      refusedWrite('region-node', 'PutObject', `${V1}/deploy`);
      expect((await asNode('PUT', 'elsewhere/x', 'x')).status).toBe(403);
      refusedWrite('region-node', 'PutObject', 'elsewhere/x');
      const listing = await s3Call(s3Port, store.users!.node.access, store.users!.node.secret, 'GET', `/${T}`, { query: `list-type=2&prefix=${encodeURIComponent(`${V1}/deploy/`)}` });
      expect(listing.status).toBe(200);
      const key = [...listing.text.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]!)[0]!;
      expect(key).toBeTruthy();
      expect((await asNode('GET', key)).status).toBe(200);
      expect((await asNode('DELETE', key)).status).toBe(403);
      refusedWrite('region-node', 'DeleteObject', key);
      // The node's own state is writable by it, and the publisher can not read it.
      expect((await asNode('PUT', `${V1}/nodes/proof.probe`, 'x')).status).toBe(200);
      expect((await asNode('DELETE', `${V1}/nodes/proof.probe`)).status).toBe(204);
      for (const area of ['nodes/a.json', 'do/x', 'alarms/x']) {
        expect((await asDeploy('GET', `${V1}/${area}`)).status, area).toBe(403);
        refusedWrite('region-deploy', 'GetObject', `${V1}/${area}`);
      }
      // The dangerous direction: the publisher writing or deleting what is not deploy/, which would forge a lease or an app's data.
      expect((await asDeploy('PUT', `${V1}/do/x`, 'x')).status).toBe(403);
      refusedWrite('region-deploy', 'PutObject', `${V1}/do/x`);
      expect((await asDeploy('DELETE', `${V1}/nodes/a.json`)).status).toBe(403);
      refusedWrite('region-deploy', 'DeleteObject', `${V1}/nodes/a.json`);
      const dolist = await s3Call(s3Port, store.users!.deploy.access, store.users!.deploy.secret, 'GET', `/${T}`, { query: `list-type=2&prefix=${encodeURIComponent(`${V1}/do/`)}` });
      expect(dolist.status).toBe(403);
      askedFor.push('region-deploy ListObjectsV2  403');
      expect((await asDeploy('PUT', `${V1}/deploy/proof.probe`, 'x')).status).toBe(200);
      expect((await asDeploy('DELETE', `${V1}/deploy/proof.probe`)).status).toBe(204);
    });

    it('the store refused exactly what these checks asked it to, object by object, and the nodes logged no denial', async () => {
      await sleep(500);
      const refused = audit.filter((e) => (e.api?.statusCode ?? 0) >= 400);
      console.log(`refused by the store (${audit.length} calls judged):\n${refused.map((e) => `${e.accessKey} ${e.api?.name} ${e.api?.object ?? ''} ${e.api?.statusCode}`).join('\n')}`);
      // 404: a read of what is not there yet. 412: workerd's own check that the store honours conditional writes, which it makes by being refused.
      const strays = refused.filter((e) => e.api?.statusCode !== 404 && e.api?.statusCode !== 412).map((e) => `${e.accessKey} ${e.api?.name} ${e.api?.object ?? ''} ${e.api?.statusCode}`).sort();
      // Every refusal that is not one of those two is one a check above made on purpose, by user, call AND object: a denied write of a
      // node during a failover would not be in this list, and fails here.
      expect(strays).toEqual([...askedFor].sort());
      for (const n of nodes) expect(n.log, `node ${n.name}`).not.toMatch(/AccessDenied|\b403\b|denied/i);
    });
  });
});
