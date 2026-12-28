/**
 * Load trial for the bridge (#5274): many TLS clients through real workerd processes to the trial
 * backend, measuring what a node costs. OPT-IN: never part of the test gate, nothing in `pnpm test`
 * runs it. docs/rfc/region-tcp-bridge.md §12.
 *
 *   tsx load/run.ts idle     [--steps 1000,2000,4000] [--hold 60]
 *   tsx load/run.ts active   [--n 2000] [--hold 30]
 *   tsx load/run.ts rate     [--burst 1500] [--concurrency 50]
 *   tsx load/run.ts takeover [--n 1000] [--mode planned|hard]
 *   tsx load/run.ts limits
 *   tsx load/run.ts cycles   [--n 1000] [--rounds 4]
 *   tsx load/run.ts readers  [--n 1000] [--budget 32] [--msg 1024] [--hold 30] [--rounds 1] [--idle-after 0]   (signed-in clients that never read; --budget 0 = off; --idle-after S keeps the bridge and the healthy clients up S seconds after the last close and reports what it held before and after)
 *
 * Every scenario also takes --max (4000), --min-free (25) and --churn-cap (12000). An unknown or
 * malformed option, or a reading the guards cannot take, stops the run: a brake never reads as off.
 *
 * It starts its own bridge(s) and backend on loopback (invented account, throwaway key and
 * certificate, nothing leaves the machine) and prints one JSON object per measurement, then a
 * table. It refuses to go past 4,000 connections at once (--max to lower it), and it stops at once,
 * closing everything, if the machine's memory gets short: free memory below --min-free (25 %), or
 * the OS reporting pressure. Descriptor limits are the process's own: raise them with `ulimit -n`
 * in the shell that runs this, never system-wide.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { RULE, idleSentence, judge, readScope, stoppedReport, stretchSlopes, type RoundFigures } from './rounds.js';
import { Client, pct } from './client.js';
import { parseOptions, type OptionSpec, type OptionValue } from './guard.js';
import { readHealth } from './health.js';
import { Peak } from './peak.js';
import { cores, memoryState, sample, timeWaitCount, type Sample } from './probe.js';
import tlsModule from 'node:tls';
import { bootWorld, type Node, type World } from './world.js';

const argv = process.argv.slice(2);
const scenario = argv[0] ?? '';
const common = {
  max: { kind: 'int', min: 1, max: 4000, def: 4000 },
  'min-free': { kind: 'int', min: 1, max: 99, def: 25 },
  'churn-cap': { kind: 'int', min: 1, max: 50_000, def: 12_000 },
} as const satisfies Record<string, OptionSpec>;
const SPECS: Record<string, Record<string, OptionSpec>> = {
  idle: { ...common, steps: { kind: 'ints', min: 1, max: 4000, def: [1000, 2000, 4000] }, hold: { kind: 'int', min: 1, max: 7200, def: 60 } },
  active: { ...common, n: { kind: 'int', min: 100, max: 3980, def: 2000 }, hold: { kind: 'int', min: 1, max: 7200, def: 30 } },
  rate: { ...common, burst: { kind: 'int', min: 1, max: 2000, def: 1500 }, concurrency: { kind: 'int', min: 1, max: 500, def: 50 } },
  takeover: { ...common, n: { kind: 'int', min: 1, max: 1000, def: 1000 }, mode: { kind: 'enum', values: ['planned', 'hard'], def: 'planned' } },
  limits: { ...common },
  readers: {
    ...common,
    n: { kind: 'int', min: 10, max: 3900, def: 1000 },
    budget: { kind: 'int', min: 0, max: 4096, def: 32 },
    msg: { kind: 'int', min: 256, max: 4096, def: 1024 },
    hold: { kind: 'int', min: 1, max: 600, def: 30 },
    rounds: { kind: 'int', min: 1, max: 32, def: 1 },
    'idle-after': { kind: 'int', min: 0, max: 600, def: 0 },
  },
  cycles: { ...common, n: { kind: 'int', min: 1, max: 2000, def: 1000 }, rounds: { kind: 'int', min: 1, max: 50, def: 4 } },
};
if (!SPECS[scenario]) {
  console.error(`usage: tsx load/run.ts ${Object.keys(SPECS).join('|')} [--option value]... (see the header of load/run.ts)`);
  process.exit(2);
}
let opt: Record<string, OptionValue>;
try {
  opt = parseOptions(argv.slice(1), SPECS[scenario]!);
} catch (e) {
  console.error(`refusing to start: ${(e as Error).message}`);
  process.exit(2);
}
const MAX = opt.max as number;
const MIN_FREE = opt['min-free'] as number;

let world: World | undefined;
const clients = new Set<Client>();

/** The readers run's rounds so far, for a stop to print. */
const figures: RoundFigures[] = [];
let readersN = 0;
let stopping = false;
async function bail(code: number, why: string): Promise<never> {
  // Many workers can trip the same brake at once: the first one stops the run, the rest wait for it.
  if (stopping) return new Promise<never>(() => {});
  stopping = true;
  console.error(`STOP: ${why}`);
  if (figures.length > 0) console.log(JSON.stringify(stoppedReport(figures, readersN, why)));
  Peak.stopAll();
  for (const c of clients) c.close();
  await world?.stop().catch(() => {});
  process.exit(code);
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => void bail(130, sig));

/** The memory brake. A reading it cannot take stops the run, as a low one does. */
function guard(): void {
  try {
    const m = memoryState();
    if (m.pressure || m.freePct < MIN_FREE) void bail(3, `memory: ${m.freePct}% free, pressure ${m.pressure}`);
  } catch (e) {
    void bail(3, `cannot read memory: ${(e as Error).message}`);
  }
}
setInterval(guard, 2000).unref();

/**
 * A load run on a shared machine must not use up its outgoing ports: every connection through the
 * bridge leaves a TIME_WAIT behind on loopback (the client's, and the bridge's call to the app), and
 * about 16,000 of them stop every other program on the machine from connecting anywhere. So no more
 * than BURST new connections are opened between two waits for the count to fall under SETTLED, and
 * the run stops for good after --churn-cap connections in all. A count it cannot read stops the run.
 */
const BURST = 2000;
const SETTLED = 1000;
const CHURN_CAP = opt['churn-cap'] as number;
let used = 0;
let total = 0;
let pause: Promise<void> | undefined;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function settle(): Promise<void> {
  try {
    for (const end = Date.now() + 240_000; timeWaitCount() >= SETTLED; await sleep(2000)) if (Date.now() > end) await bail(4, 'TIME_WAIT did not fall under 1,000 in 4 minutes');
  } catch (e) {
    await bail(4, `cannot count TIME_WAIT: ${(e as Error).message}`);
  }
}

/** Every new connection asks here first. */
async function gate(): Promise<void> {
  while (pause) await pause;
  if (++total > CHURN_CAP) await bail(4, `more than ${CHURN_CAP} connections opened (--churn-cap)`);
  if (used >= BURST) {
    used = 0;
    pause = settle().finally(() => (pause = undefined));
    await pause;
  }
  used++;
}

const out: Record<string, unknown>[] = [];
function record(row: Record<string, unknown>): void {
  out.push(row);
  console.log(JSON.stringify(row));
}
const r1 = (n: number) => Math.round(n * 10) / 10;

/** CPU of a process over a window, in percent of one core. */
async function cpuOver(pid: number, ms: number): Promise<number> {
  const a = sample(pid).cpuS;
  await sleep(ms);
  return r1(((sample(pid).cpuS - a) * 100000) / ms);
}

/** Opens `n` signed-in connections in IDLE on `node`, `concurrency` at a time. Returns failures. */
async function openIdle(node: Node, n: number, into: Client[], concurrency = 50): Promise<{ failed: number; greet: number[]; tls: number[] }> {
  let next = 0;
  let failed = 0;
  const greet: number[] = [];
  const tlsMs: number[] = [];
  const w = world!;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next++ < n) {
        await gate();
        try {
          const c = await Client.open(node.port, w.ca);
          clients.add(c);
          await c.login(w.user, w.password);
          await c.idle();
          into.push(c);
          greet.push(c.greetMs);
          tlsMs.push(c.tlsMs);
        } catch {
          failed++;
        }
      }
    }),
  );
  return { failed, greet, tls: tlsMs };
}

const health = async (n: Node) => (await (await fetch(`http://127.0.0.1:${n.adminPort}/health`)).json()) as { open: number };

/** Closes clients, `chunk` at a time, waiting for TIME_WAIT to fall between chunks. */
async function closeAll(cs: Client[], chunk = Infinity): Promise<void> {
  const all = cs.splice(0);
  for (let i = 0; i < all.length; i += chunk) {
    if (i > 0) await settle();
    for (const c of all.slice(i, i + chunk)) {
      c.close();
      clients.delete(c);
    }
  }
}

async function idle(): Promise<void> {
  const steps = opt.steps as number[];
  const hold = (opt.hold as number) * 1000;
  if (Math.max(...steps) > MAX) throw new Error(`more than ${MAX} connections`);
  world = await bootWorld(1, { total: MAX, perAddress: 100_000, newPerAddressPerMinute: 100_000_000, sources: 50_000 });
  const node = world.nodes[0]!;
  const open: Client[] = [];
  const base = sample(node.pid, true);
  record({ step: 0, bridgeRssMB: r1(base.rssMB), fds: base.fds, backendRssMB: r1(sample(world.backend.pid).rssMB) });
  for (const n of steps) {
    guard();
    const t0 = performance.now();
    const peak = new Peak(node.pid, (pid) => sample(pid).rssMB);
    const r = await openIdle(node, n - open.length, open);
    const rampS = (performance.now() - t0) / 1000;
    await sleep(5000);
    const cpu = await cpuOver(node.pid, hold);
    const s = sample(node.pid, true);
    const b = sample(world.backend.pid);
    const dead = open.filter((c) => c.closed).length;
    record({
      step: n,
      open: (await health(node)).open,
      failed: r.failed,
      closedByThemselves: dead,
      rampS: r1(rampS),
      greetP50: Math.round(pct(r.greet, 50)),
      greetP95: Math.round(pct(r.greet, 95)),
      bridgeRssMB: r1(s.rssMB),
      bridgePeakMB: peak.stop(),
      kbPerConn: r1(((s.rssMB - base.rssMB) * 1024) / n),
      fds: s.fds,
      sockets: s.sockets,
      fdsPerConn: r1((s.fds - base.fds) / n),
      cpuPctOfOneCore: cpu,
      backendRssMB: r1(b.rssMB),
    });
  }
  // One past the cap is refused, and the refusal is cheap.
  if (steps.at(-1) === MAX) {
    const extra = await Client.open(node.port, world.ca, 3000).then(
      (c) => (clients.add(c), 'admitted'),
      () => 'refused',
    );
    record({ pastTheCap: extra, refusals: world.logs().filter((l) => l.event === 'refused').map((l) => l.reason) });
  }
  await closeAll(open);
  // How long the node takes to give everything back: connections, descriptors, memory.
  const t = performance.now();
  while ((await health(node)).open > 0 && performance.now() - t < 60_000) await sleep(100);
  const closeS = r1((performance.now() - t) / 1000);
  let fdsS = -1;
  for (let last = sample(node.pid, true); performance.now() - t < 180_000; last = sample(node.pid, true)) {
    if (last.fds <= base.fds + 2) {
      fdsS = r1((performance.now() - t) / 1000);
      break;
    }
    await sleep(2000);
  }
  await sleep(2000);
  const end = sample(node.pid, true);
  record({ afterClose: { open: (await health(node)).open, closeS, fdsBackToBaselineS: fdsS, bridgeRssMB: r1(end.rssMB), fds: end.fds } });
}

async function active(): Promise<void> {
  const n = (opt.n as number);
  const hold = (opt.hold as number) * 1000;
  if (n + 20 > MAX) throw new Error(`more than ${MAX} connections`);
  world = await bootWorld(1, { total: MAX, perAddress: 100_000, newPerAddressPerMinute: 100_000_000 });
  const node = world.nodes[0]!;
  const w = world;
  const sleepers: Client[] = [];
  await openIdle(node, n, sleepers);
  await sleep(3000);
  const base = sample(node.pid);
  record({ idle: sleepers.length, bridgeRssMB: r1(base.rssMB) });

  // 1. A new message reaches every idle client: one APPEND, n EXISTS.
  const writer = await Client.open(node.port, w.ca);
  clients.add(writer);
  await writer.login(w.user, w.password);
  guard();
  const got: number[] = [];
  const t0 = performance.now();
  const waits = sleepers.map((c) =>
    c.expect(/\* \d+ EXISTS\r\n/, 60_000).then(
      () => got.push(performance.now() - t0),
      () => {},
    ),
  );
  const uid = await writer.append(2000, 'n1');
  await Promise.all(waits);
  record({ newMail: { notified: got.length, of: sleepers.length, p50Ms: Math.round(pct(got, 50)), p95Ms: Math.round(pct(got, 95)), maxMs: Math.round(Math.max(...got)), bridgeRssMB: r1(sample(node.pid).rssMB) } });

  // 2. A tenth of the connections active: NOOP once a second, while the rest idle.
  const busy = sleepers.splice(0, Math.floor(n / 10));
  for (const c of busy) {
    const p = c.expect(/a3 OK[^\r]*\r\n/);
    c.send('DONE\r\n');
    await p;
  }
  const lat: number[] = [];
  let errors = 0;
  const peak = new Peak(node.pid, (pid) => sample(pid).rssMB);
  const stopAt = performance.now() + hold;
  const cpuP = cpuOver(node.pid, hold);
  await Promise.all(
    busy.map(async (c, i) => {
      await sleep((i * 1000) / busy.length);
      for (let k = 0; performance.now() < stopAt; k++) {
        const t = performance.now();
        try {
          await c.cmd(`n${k}`, 'NOOP');
          lat.push(performance.now() - t);
        } catch {
          errors++;
        }
        await sleep(Math.max(0, 1000 - (performance.now() - t)));
      }
    }),
  );
  record({ activeNoop: { clients: busy.length, commands: lat.length, errors, p50Ms: Math.round(pct(lat, 50)), p95Ms: Math.round(pct(lat, 95)), cpuPctOfOneCore: await cpuP, bridgePeakMB: peak.stop() } });

  // 3. Messages: ordinary (200 KB, 10 at once) and large (15 MiB, 2 at once), appended and fetched.
  for (const [label, size, par] of [['ordinary200KB', 200_000, 10], ['large15MiB', 15 * 1048576, 2]] as const) {
    guard();
    const p = new Peak(node.pid, (pid) => sample(pid).rssMB);
    const cpu0 = sample(node.pid).cpuS;
    const t = performance.now();
    const res = await Promise.all(
      busy.slice(0, par).map(async (c, i) => {
        const u = await c.append(size, `m${label}${i}`);
        const t1 = performance.now();
        await c.cmd(`nn${label}${i}`, 'NOOP');
        const got = await c.fetch(u, `f${label}${i}`);
        return { up: t1 - t, down: performance.now() - t1, got };
      }),
    );
    const s = (performance.now() - t) / 1000;
    record({ [label]: { parallel: par, ok: res.every((x) => x.got >= size), seconds: r1(s), upMBps: r1((par * size) / 1048576 / (Math.max(...res.map((x) => x.up)) / 1000)), bridgePeakMB: p.stop(), cpuS: r1(sample(node.pid).cpuS - cpu0) } });
  }
  void uid;
  await closeAll(busy, 1000);
  await closeAll(sleepers, 1000);
  writer.close();
}

async function rate(): Promise<void> {
  // A short burst, not a sustained rate: a burst is what a node meets when its neighbour is lost,
  // and it leaves few ports behind. The rate is the burst's size over the time it took.
  const burst = Math.min(BURST, opt.burst as number);
  const conc = (opt.concurrency as number);
  world = await bootWorld(1, { total: MAX, perAddress: 100_000, newPerAddressPerMinute: 100_000_000 });
  const node = world.nodes[0]!;
  const w = world;
  for (const kind of ['greeting', 'tls-only'] as const) {
    await settle();
    guard();
    const lat: number[] = [];
    const tlsMs: number[] = [];
    const why: Record<string, number> = {};
    let failed = 0;
    let next = 0;
    const logs0 = w.logs().length;
    const cpu0 = sample(node.pid).cpuS;
    const b0 = sample(w.backend.pid).cpuS;
    const t0 = performance.now();
    await Promise.all(
      Array.from({ length: conc }, async () => {
        while (next++ < burst) {
          await gate();
          try {
            if (kind === 'greeting') {
              const c = await Client.open(node.port, w.ca);
              lat.push(c.greetMs);
              tlsMs.push(c.tlsMs);
              c.close();
            } else {
              await new Promise<void>((res, rej) => {
                const t = performance.now();
                const sock = tlsModule.connect({ host: '127.0.0.1', port: node.port, ca: w.ca, servername: 'localhost' }, () => {
                  tlsMs.push(performance.now() - t);
                  lat.push(tlsMs.at(-1)!);
                  sock.destroy();
                  res();
                });
                sock.on('error', rej);
              });
            }
          } catch (e) {
            failed++;
            const k = String(e).slice(0, 70);
            why[k] = (why[k] ?? 0) + 1;
          }
        }
      }),
    );
    const sec = (performance.now() - t0) / 1000;
    const bridgeSaid: Record<string, number> = {};
    for (const l of w.logs().slice(logs0)) {
      if (l.event === 'open' || l.event === 'close') continue;
      const k = `${l.event}:${l.reason ?? String(l.error ?? '').slice(0, 50)}`;
      bridgeSaid[k] = (bridgeSaid[k] ?? 0) + 1;
    }
    const after = sample(node.pid, true);
    record({
      rate: kind,
      burst,
      concurrency: conc,
      seconds: r1(sec),
      perSecond: r1(lat.length / sec),
      failed,
      why,
      bridgeSaid,
      p50Ms: Math.round(pct(lat, 50)),
      p95Ms: Math.round(pct(lat, 95)),
      tlsP50Ms: Math.round(pct(tlsMs, 50)),
      bridgeCpuPctOfOneCore: r1(((sample(node.pid).cpuS - cpu0) * 100) / sec),
      backendCpuPctOfOneCore: r1(((sample(w.backend.pid).cpuS - b0) * 100) / sec),
      fdsRightAfter: after.fds,
      rssMB: r1(after.rssMB),
    });
    await sleep(20_000);
    const later = sample(node.pid, true);
    record({ afterRate: kind, fdsAfter20s: later.fds, rssAfter20sMB: r1(later.rssMB) });
  }
}

/** One node taking every connection of the other, at a planned stop (drain) and at a hard one (SIGKILL). */
async function takeover(): Promise<void> {
  const n = (opt.n as number);
  const mode = (opt.mode as string);
  if (2 * n > MAX || n > 1000) throw new Error('takeover: at most 1,000 connections per node, which leaves some 5,000 sockets in TIME_WAIT; a bigger one would use up the machine\'s outgoing ports');
  world = await bootWorld(2, { total: MAX, perAddress: 100_000, newPerAddressPerMinute: 100_000_000 });
  const [a, b] = world.nodes as [Node, Node];
  const w = world;
  const onA: Client[] = [];
  const onB: Client[] = [];
  await Promise.all([openIdle(a, n, onA), openIdle(b, n, onB)]);
  await sleep(3000);
  record({ before: { a: (await health(a)).open, b: (await health(b)).open, bRssMB: r1(sample(b.pid, true).rssMB), bFds: sample(b.pid, true).fds } });
  await settle();
  used = 0; // the reconnects of the takeover are the next burst, not a wait on the last one
  guard();

  // Each client of A, when its connection goes, comes back to B at once and signs in again.
  const back: number[] = [];
  const failed: string[] = [];
  const again: Client[] = [];
  const peak = new Peak(b.pid, (pid) => sample(pid).rssMB);
  const cpu0 = sample(b.pid).cpuS;
  let killedAt = 0;
  const t0 = performance.now();
  let lostAt: number[] = [];
  const done = Promise.all(
    onA.map(
      (c) =>
        new Promise<void>((res) => {
          c.onClose = async () => {
            const lost = performance.now();
            lostAt.push(lost - t0);
            // The first attempt may be refused while B is busy; clients retry as a mail client does.
            for (let attempt = 0; attempt < 5; attempt++) {
              try {
                await gate();
                const nc = await Client.open(b.port, w.ca);
                clients.add(nc);
                await nc.login(w.user, w.password);
                await nc.idle();
                again.push(nc);
                back.push(performance.now() - lost);
                return res();
              } catch (e) {
                if (attempt === 4) failed.push(String(e).slice(0, 60));
                await sleep(200 * (attempt + 1));
              }
            }
            res();
          };
        }),
    ),
  );
  killedAt = performance.now();
  if (mode === 'planned') {
    await fetch(`http://127.0.0.1:${a.adminPort}/drain`, { method: 'POST' });
  } else {
    a.proc.kill('SIGKILL');
  }
  await Promise.race([done, sleep(120_000)]);
  const total = (performance.now() - killedAt) / 1000;
  const sB = sample(b.pid, true);
  record({
    takeover: mode,
    clients: n,
    backOnB: back.length,
    failed: failed.length,
    firstLossMs: Math.round(Math.min(...lostAt)),
    lastLossMs: Math.round(Math.max(...lostAt)),
    backP50Ms: Math.round(pct(back, 50)),
    backP95Ms: Math.round(pct(back, 95)),
    backMaxMs: Math.round(Math.max(...back)),
    allBackS: r1(total),
    bOpen: (await health(b)).open,
    bPeakMB: peak.stop(),
    bRssMB: r1(sB.rssMB),
    bFds: sB.fds,
    bCpuPctOfOneCore: r1(((sample(b.pid).cpuS - cpu0) * 100) / total),
  });
  await closeAll(onA, 500);
  await closeAll(onB, 500);
  await closeAll(again, 500);
  void killedAt;
  lostAt = [];
}

/** The per-source limits at the production defaults, beside a total raised to the cap: they must still bind. */
async function limits(): Promise<void> {
  world = await bootWorld(1, { total: MAX });
  const node = world.nodes[0]!;
  const w = world;
  const open: Client[] = [];
  const r = await openIdle(node, 200, open, 20);
  const refused = async (): Promise<string> =>
    Client.open(node.port, w.ca, 3000).then(
      (c) => (clients.add(c), open.push(c), 'admitted'),
      () => 'refused',
    );
  record({ perSource: { admitted: open.length, failedOfFirst200: r.failed, the201st: await refused() } });
  await closeAll(open);
  await sleep(1500);
  // The bucket was emptied by the 200: it refills at 120 a minute, two a second.
  const burst: string[] = [];
  for (let i = 0; i < 10; i++) burst.push(await refused());
  const said: Record<string, number> = {};
  for (const l of w.logs()) if (l.event === 'refused') said[String(l.reason)] = (said[String(l.reason)] ?? 0) + 1;
  record({ rateAfterEmptying: { admitted: burst.filter((x) => x === 'admitted').length, of: 10 }, refusedBy: said });
  await closeAll(open);
}

/** A leak shows as memory or descriptors that each open-and-close cycle leaves a little higher. */
async function cycles(): Promise<void> {
  const n = (opt.n as number);
  const rounds = (opt.rounds as number);
  world = await bootWorld(1, { total: MAX, perAddress: 100_000, newPerAddressPerMinute: 100_000_000 });
  const node = world.nodes[0]!;
  for (let i = 1; i <= rounds; i++) {
    const open: Client[] = [];
    const r = await openIdle(node, n, open);
    await sleep(3000);
    const full = sample(node.pid, true);
    await closeAll(open);
    await sleep(30_000);
    const end = sample(node.pid, true);
    record({ cycle: i, failed: r.failed, rssFullMB: r1(full.rssMB), rssAfter30sMB: r1(end.rssMB), fdsAfter30s: end.fds });
  }
}

/** Memory the kernel holds for sockets, which a process's resident size does not show but the node still pays for. */
function kernelNet(): Record<string, number | string> {
  try {
    if (process.platform === 'linux') {
      const m = /TCP: inuse \d+ orphan \d+ tw \d+ alloc \d+ mem (\d+)/.exec(readFileSync('/proc/net/sockstat', 'utf8'));
      return { kernelTcpMB: m ? r1((Number(m[1]) * 4096) / 1048576) : -1 };
    }
    const out = execFileSync('netstat', ['-m'], { encoding: 'utf8' });
    return { networkKB: Number(/(\d+) KB allocated to network/.exec(out)?.[1] ?? -1), memoryDenied: Number(/(\d+) requests for memory denied/.exec(out)?.[1] ?? -1) };
  } catch {
    return { kernelNet: 'unreadable' };
  }
}

/** Where a process's resident memory sits, from the OS: macOS `vmmap -summary` rows, Linux smaps_rollup. Not heap against external: workerd does not expose that. */
function regions(pid: number): string[] {
  try {
    if (process.platform === 'linux') return readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8').split('\n').filter((l) => /^(Rss|Pss_Anon|Pss_File|Private_Dirty|Anonymous):/.test(l)).map((l) => l.replace(/\s+/g, ' '));
    return execFileSync('vmmap', ['-summary', String(pid)], { encoding: 'utf8', timeout: 20_000 })
      .split('\n')
      .filter((l) => /^(TOTAL|MALLOC|VM_ALLOCATE|mapped file|WebKit Malloc)/.test(l))
      .map((l) => l.replace(/\s+/g, ' '));
  } catch {
    return ['unreadable'];
  }
}

/**
 * Signed-in clients that ask for a message and never read it, beside a few that do their work. Each
 * stuck reader fills its kernel buffers and then the bridge's window of 256 KiB; the node-wide budget
 * for buffered output (`--budget` MB, 0 = off) is what keeps a thousand of them under the unit's cap.
 */
async function readers(): Promise<void> {
  const n = opt.n as number;
  const budgetMB = opt.budget as number;
  const msgKiB = opt.msg as number;
  const hold = (opt.hold as number) * 1000;
  if (n + 40 > MAX) throw new Error(`more than ${MAX} connections`);
  world = await bootWorld(1, {
    total: MAX,
    perAddress: 100_000,
    newPerAddressPerMinute: 100_000_000,
    bufferBudget: budgetMB === 0 ? 1e12 : budgetMB * 1024 * 1024,
  });
  const node = world.nodes[0]!;
  const w = world;
  // A node throttled by its memory limit can take seconds to answer: a read that gets no answer in time is a miss, counted and shown as null.
  let healthMisses = 0;
  const wide = async () => {
    const h = await readHealth(node.adminPort);
    if (!h) healthMisses++;
    return h;
  };

  const seed = await Client.open(node.port, w.ca);
  clients.add(seed);
  await seed.login(w.user, w.password);
  const uid = await seed.append(msgKiB * 1024);
  seed.close();
  clients.delete(seed);

  // The ones that do their work: a NOOP each second, timed.
  const healthy: Client[] = [];
  for (let i = 0; i < 20; i++) {
    await gate();
    const c = await Client.open(node.port, w.ca);
    clients.add(c);
    await c.login(w.user, w.password);
    healthy.push(c);
  }
  const base = sample(node.pid, true);
  record({ step: 0, bridgeRssMB: r1(base.rssMB), backendRssMB: r1(sample(world.backend.pid).rssMB) });

  const rounds = opt.rounds as number;
  readersN = n;
  for (let round = 1; round <= rounds; round++) {
    const stuck: Client[] = [];
    let failed = 0;
    let next = 0;
    const peak = new Peak(node.pid, (pid) => sample(pid).rssMB);
    await Promise.all(
      Array.from({ length: 50 }, async () => {
        while (next++ < n) {
          guard();
          await gate();
          try {
            const c = await Client.open(node.port, w.ca);
            clients.add(c);
            await c.login(w.user, w.password);
            c.send(`f1 UID FETCH ${uid} (BODY.PEEK[])\r\n`);
            c.sock.pause(); // never read again
            stuck.push(c);
          } catch {
            failed++;
          }
        }
      }),
    );

    const lat: number[] = [];
    let noopFailed = 0;
    const t0 = performance.now();
    let tick = 0;
    while (performance.now() - t0 < hold) {
      guard();
      await Promise.all(
        healthy.map(async (c, i) => {
          const t = performance.now();
          try {
            await c.cmd(`n${tick}x${i}`, 'NOOP', 10_000);
            lat.push(performance.now() - t);
          } catch {
            noopFailed++;
          }
        }),
      );
      tick++;
      await sleep(1000);
    }
    const h = await wide();
    const s = sample(node.pid, true);
    record({
      round,
      readers: n,
      budgetMB,
      messageKiB: msgKiB,
      openFailed: failed,
      stuckStillOpen: stuck.filter((c) => !c.closed).length,
      bridgeOpen: h?.open ?? null,
      bufferedMB: h ? r1(h.buffered / 1048576) : null,
      closedForBudget: h?.bufferEvicted ?? null,
      healthMisses,
      bridgeRssMB: r1(s.rssMB),
      bridgePeakMB: peak.stop(),
      peakReadsMissed: peak.missed,
      backendRssMB: r1(sample(world.backend.pid).rssMB),
      healthyClients: healthy.length,
      healthyStillOpen: healthy.filter((c) => !c.closed).length,
      noopOk: lat.length,
      noopFailed,
      noopP50ms: Math.round(pct(lat, 50)),
      noopP95ms: Math.round(pct(lat, 95)),
    });
    const wave = readScope(node.pid);
    record({ round, afterWave: { kernel: kernelNet(), bridgeRegions: regions(node.pid), scope: wave ?? 'unreadable' } });
    await closeAll(stuck, 1000);
    await sleep(20_000);
    // What stays after everything is closed: memory the process keeps, not memory in use. A level is acceptable across rounds, a rise is not.
    const closed = readScope(node.pid);
    const openAfter = (await wide())?.open;
    record({ round, afterClose: { bridgeRssMB: r1(sample(node.pid, true).rssMB), open: openAfter ?? null, healthMisses, kernel: kernelNet(), bridgeRegions: regions(node.pid), scope: closed ?? 'unreadable' } });
    figures.push({ round, wave, closed, open: openAfter, keptOpen: healthy.length });
  }
  // Left alone: what the bridge keeps with nothing happening, beside the 20 that stay (report only; the verdict below does not read it).
  const idleAfter = opt['idle-after'] as number;
  let idleLine: string | undefined;
  if (idleAfter > 0) {
    const before = readScope(node.pid);
    const openBefore = (await wide())?.open;
    for (let left = idleAfter; left > 0; left -= 10) {
      guard();
      await sleep(Math.min(10, left) * 1000);
    }
    const after = readScope(node.pid);
    const openAfter = (await wide())?.open;
    record({ idleAfter: { seconds: idleAfter, before: before ?? 'unreadable', after: after ?? 'unreadable', openBefore: openBefore ?? null, openAfter: openAfter ?? null } });
    idleLine = idleSentence(idleAfter, before, after, openBefore, openAfter);
  }
  await closeAll(healthy);
  // The verdict, from the bridge's own scope: a run that cannot read it, or has fewer than eight rounds, fails rather than passing.
  const problems = judge(figures, n);
  const stretches = stretchSlopes(figures, n).map((x) => `rounds ${x.from}-${x.to}: ${x.bytesPerReaderPerRound} bytes per reader per round`);
  record({ verdict: problems.length === 0 ? 'pass' : 'fail', problems, healthMisses, ...(stretches.length > 0 ? { settledAnonSlopes: stretches } : {}), ...(figures.length > RULE.to ? { judged: `the 1,024 limit over rounds ${RULE.from}-${RULE.to}, over rounds ${RULE.from}-${figures.length}, and over the last stretch (round 17 on, once it has three rounds); the stretch between is printed, not judged; open count, socket and kernel memory over rounds ${RULE.from}-${figures.length}` } : {}), ...(idleLine ? { idle: idleLine } : {}) });
  if (problems.length > 0) process.exitCode = 1;
}

const scenarios: Record<string, () => Promise<void>> = { idle, active, rate, takeover, limits, cycles, readers };
if (!scenarios[scenario]) {
  console.error('usage: tsx load/run.ts idle|active|rate|takeover|limits [--flag value]');
  process.exit(2);
}
guard();
console.error(`cores on this machine: ${cores}; at most ${MAX} connections; stop below ${MIN_FREE}% free memory`);
try {
  await scenarios[scenario]!();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  for (const c of clients) c.close();
  await world?.stop();
  process.exit(process.exitCode ?? 0);
}
export type { Sample };
