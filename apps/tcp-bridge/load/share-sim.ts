/**
 * A simulation, not a load run: the admission rules for connections not yet signed in, driven with
 * strangers and one real person on a clock of 10 ms steps, against the real `Admission`. OPT-IN, never in
 * the test gate; it opens no socket. `tsx load/share-sim.ts [table]`. docs/rfc/region-tcp-bridge.md §7.
 *
 * The strangers try one connection every 10 ms from each of `n` sources (the per-address burst of 200
 * and rate of 2 a second apply), and may close all of theirs every `cycleMs` and start again, from the
 * same sources or, with `fresh`, from new /24s each cycle. A not-signed-in connection ends at the app's
 * 15 s deadline. The person arrives at `at`, opens `k` connections and signs each in `signAfter` later;
 * with `retryMs` a closed or refused connection is tried again that long afterwards.
 */
import { Admission, type Ticket } from '../src/admission.js';
import { DEFAULT_LIMITS, type Limits } from '../src/config.js';

const STEP = 10;
const DEADLINE = 15_000;
const PERSON = '192.0.2.200';

/** Oldest-first, as the bridge made room before: the control the rule is compared with. */
class Fifo extends Admission {}
(Fifo.prototype as unknown as { whoMakesRoom: () => Ticket | undefined }).whoMakesRoom = function (this: { share: Set<Ticket> }) {
  return this.share.values().next().value as Ticket | undefined;
};

export interface Case {
  fifo?: boolean;
  n: number;
  cycleMs?: number;
  fresh?: boolean;
  /** Connections already signed in when the strangers start (a busy node). */
  signedIn?: number;
  at?: number;
  k?: number;
  signAfter?: number;
  retryMs?: number;
  personAddr?: string;
  /** Addresses that also try, like a stranger, from t = 0. */
  coAddrs?: string[];
  stopAt?: number;
  over?: Partial<Limits>;
}

const a4 = (i: number) => `10.${(i >> 8) & 255}.${i & 255}.1`;

export interface Outcome {
  signed: number;
  /** When the first of the person's connections signed in, ms after arriving; -1 if none did. */
  firstMs: number;
  /** When each signed in, ms after arriving. */
  times: number[];
}

export function person(o: Case): Outcome {
  const a = new (o.fifo ? Fifo : Admission)({ ...DEFAULT_LIMITS, ...o.over });
  const open = new Set<Ticket & { born: number }>();
  const reap = () => {
    for (const t of open) if (t.evicted) (open.delete(t), a.release(t));
  };
  const at = o.at ?? 8000;
  const k = o.k ?? 1;
  const signAfter = o.signAfter ?? 2000;
  for (let i = 0; i < (o.signedIn ?? 0); i++) {
    const x = a.admit(`198.${(i >> 8) & 255}.${i & 255}.9`, -1_000_000, 'imaps');
    if (typeof x !== 'string') a.signIn(x);
  }
  const slots = Array.from({ length: k }, () => ({ next: at, t: undefined as (Ticket & { born: number }) | undefined, done: false }));
  let cycle = 0;
  let signed = 0;
  let firstMs = -1;
  const times: number[] = [];
  const end = at + signAfter + (o.retryMs ? 20_000 : 200);
  for (let t = 0; t <= end; t += STEP) {
    if (o.cycleMs && t > 0 && t % o.cycleMs === 0) {
      for (const x of open) if (x.key.startsWith('10.')) (open.delete(x), a.release(x));
      cycle++;
    }
    if (t % 100 === 0) for (const x of open) if (!x.signedIn && t - x.born >= DEADLINE) (open.delete(x), a.release(x));
    if (t < (o.stopAt ?? Infinity)) {
      for (let s = 0; s < o.n; s++) {
        const x = a.admit(a4(o.fresh ? (cycle * o.n + s) % 65_000 : s), t, 'imaps');
        if (typeof x !== 'string') open.add(Object.assign(x, { born: t }));
      }
      for (const ad of o.coAddrs ?? []) {
        const x = a.admit(ad, t, 'imaps');
        if (typeof x !== 'string') open.add(Object.assign(x, { born: t }));
      }
    }
    reap();
    if (slots.every((s) => s.done)) break;
    for (const s of slots) {
      if (s.done) continue;
      if (s.t) {
        if (s.t.evicted) {
          s.t = undefined;
          s.next = o.retryMs ? t + o.retryMs : Infinity;
        } else if (t - s.t.born >= signAfter) {
          a.signIn(s.t);
          s.done = true;
          signed++;
          times.push(t - at);
          if (firstMs < 0) firstMs = t - at;
        }
      } else if (t >= s.next) {
        const x = a.admit(o.personAddr ?? PERSON, t, 'imaps');
        if (typeof x === 'string') s.next = o.retryMs ? t + o.retryMs : Infinity;
        else (s.t = Object.assign(x, { born: t }), open.add(s.t));
      }
    }
  }
  return { signed, firstMs, times };
}

/** `rate` new groups a second, one connection each, `perAddress` shape given by `addr`; is the person at 8 s signed in? */
export function wide(rate: number, addr: (i: number) => string, over: Partial<Limits> = {}): boolean {
  const a = new Admission({ ...DEFAULT_LIMITS, ...over });
  const open = new Set<Ticket & { born: number }>();
  let n = 0;
  let me: (Ticket & { born: number }) | undefined;
  for (let t = 0; t <= 10_100; t += STEP) {
    if (t % 100 === 0) for (const x of open) if (t - x.born >= DEADLINE || x.evicted) (open.delete(x), a.release(x));
    for (let i = 0; i < rate / 100; i++) {
      const x = a.admit(addr(n++), t, 'imaps');
      if (typeof x !== 'string') open.add(Object.assign(x, { born: t }));
    }
    for (const x of open) if (x.evicted) (open.delete(x), a.release(x));
    if (t === 8000) {
      const x = a.admit('2001:db9:1::5', t, 'imaps');
      if (typeof x !== 'string') me = Object.assign(x, { born: t });
    }
  }
  return !!me && !me.evicted;
}

/** An office of 50 x 4 from one address reconnects at once; each signs in 500 ms after it is admitted, a closed one retries after 1 s. */
export function office(o: { n: number; cycleMs?: number; fresh?: boolean; startAt?: number; signAfter?: number; fifo?: boolean; over?: Partial<Limits> }): number {
  const a = new (o.fifo ? Fifo : Admission)({ ...DEFAULT_LIMITS, ...o.over });
  const open = new Set<Ticket & { born: number }>();
  const startAt = o.startAt ?? 0;
  const clients = Array.from({ length: 200 }, () => ({ at: startAt, t: undefined as (Ticket & { born: number }) | undefined, done: -1 }));
  let cycle = 0;
  for (let t = 0; t <= startAt + 3000; t += STEP) {
    if (o.cycleMs && t > 0 && t % o.cycleMs === 0) {
      for (const x of open) if (x.key.startsWith('10.')) (open.delete(x), a.release(x));
      cycle++;
    }
    if (t % 100 === 0) for (const x of open) if (!x.signedIn && t - x.born >= DEADLINE) (open.delete(x), a.release(x));
    for (let s = 0; s < o.n; s++) {
      const x = a.admit(a4(o.fresh ? (cycle * o.n + s) % 65_000 : s), t, 'imaps');
      if (typeof x !== 'string') open.add(Object.assign(x, { born: t }));
    }
    for (const x of open) if (x.evicted) (open.delete(x), a.release(x));
    for (const c of clients) {
      if (c.done >= 0) continue;
      if (c.t) {
        if (c.t.evicted) (c.t = undefined, (c.at = t + 1000));
        else if (t - c.t.born >= (o.signAfter ?? 500)) (a.signIn(c.t), (c.done = t));
      } else if (t >= c.at) {
        const x = a.admit('192.0.2.50', t, 'imaps');
        if (typeof x === 'string') c.at = t + 1000;
        else (c.t = Object.assign(x, { born: t }), open.add(c.t));
      }
    }
  }
  return clients.filter((c) => c.done >= 0).length;
}

function main(): void {
  const which = process.argv[2] ?? 'all';
  const on = (n: string) => which === 'all' || which === n;
  const NS = [2, 4, 10, 20, 50, 100, 200];
  const row = (label: string, f: (n: number) => string) => console.log(label.padEnd(44) + NS.map((n) => f(n).padStart(7)).join(''));
  const head = (t: string) => console.log(`\n${t}\n${''.padEnd(44)}${NS.map((n) => String(n).padStart(7)).join('')}`);
  if (on('basic')) {
    head('person K=1, signs in 2 s after arriving, against N sources (signed in / asked)');
    for (const at of [1000, 8000, 30_000])
      for (const cyc of [0, 200, 500, 1000])
        for (const fresh of cyc ? [false, true] : [false]) row(`arrive ${at / 1000}s cycle ${cyc || '-'}${fresh ? ' fresh' : ''}`, (n) => `${person({ n, at, cycleMs: cyc || undefined, fresh }).signed}/1`);
    head('node total busy (signed in connections), person at 8 s');
    for (const s of [900, 950]) row(`${s} signed in`, (n) => `${person({ n, signedIn: s }).signed}/1`);
  }
  if (on('k')) {
    head('person opening K connections at 8 s');
    for (const k of [5, 10]) for (const sa of [2000, 5000]) for (const [cyc, fresh] of [[0, false], [500, true]] as const)
      row(`K=${k} sign-in ${sa / 1000}s ${cyc ? 'cycle 500 fresh' : 'static'}`, (n) => `${person({ n, k, signAfter: sa, cycleMs: cyc || undefined, fresh }).signed}/${k}`);
  }
  if (on('retry')) {
    head('person retrying every 5 s (first connection signed in after, ms) at 8 s');
    for (const [cyc, fresh] of [[0, false], [500, true], [200, true]] as const)
      row(`retry 5 s, ${cyc ? `cycle ${cyc} fresh` : 'static'}`, (n) => `${person({ n, retryMs: 5000, cycleMs: cyc || undefined, fresh }).firstMs}`);
  }
  if (on('carrier')) {
    head('person sharing a /24 or an address with a churning stranger (20 sources; person at 8 s)');
    for (const [label, addr, co] of [
      ['same /24, another address, 1 stranger', '10.0.0.77', ['10.0.0.1']],
      ['same /24, 3 strangers on 3 addresses', '10.0.0.77', ['10.0.0.1', '10.0.0.2', '10.0.0.3']],
      ['same address as a stranger', '10.0.0.1', []],
    ] as const)
      row(label, (n) => `${person({ n, at: 8000, cycleMs: 500, personAddr: addr, coAddrs: [...co] }).signed}/1`);
  }
  if (on('wide')) {
    const R = [50, 125, 250, 500, 1000, 2000];
    console.log(`\nperson signs in against R new groups a second, one connection each\n${''.padEnd(44)}${R.map((r) => String(r).padStart(7)).join('')}`);
    const v6 = (i: number) => `2001:db8:${i.toString(16)}::1`;
    const v6own = (i: number) => `2001:${(i >> 4).toString(16)}:${(i & 15).toString(16)}::1`;
    console.log('one /32, a new /48 each'.padEnd(44) + R.map((r) => String(wide(r, v6) ? 1 : 0).padStart(7)).join(''));
    console.log('a new /32 each'.padEnd(44) + R.map((r) => String(wide(r, v6own) ? 1 : 0).padStart(7)).join(''));
    console.log('IPv4, a new /24 each'.padEnd(44) + R.map((r) => String(wide(r, a4) ? 1 : 0).padStart(7)).join(''));
    console.log('1000 /48s of one /32 at once, then person:', wide(100_000, v6));
  }
  if (on('multi')) {
    const N3 = [20, 50, 200];
    console.log('\nperson with K connections, client reconnects a closed one after 1 s, sign-in 2 s: signed in by 3 s / by 15 s (max-min vs oldest-first)');
    console.log(''.padEnd(34) + N3.map((n) => `N=${n}`.padStart(16)).join(''));
    for (const k of [5, 10, 30])
      for (const [cyc, fresh] of [[0, false], [500, true]] as const)
        for (const fifo of [false, true]) {
          const cell = (n: number) => {
            const r = person({ n, k, retryMs: 1000, signAfter: 2000, cycleMs: cyc || undefined, fresh, fifo });
            return `${r.times.filter((x) => x <= 3000).length}/${r.times.filter((x) => x <= 15_000).length}/${k}`;
          };
          console.log(`K=${k} ${cyc ? 'fresh cycling' : 'static'} ${fifo ? 'oldest-first' : 'max-min'}`.padEnd(34) + N3.map((n) => cell(n).padStart(16)).join(''));
        }
  }
  if (on('office')) {
    console.log('\noffice of 200 back within 3 s (a calm node, then strangers from N sources)');
    console.log(' calm', office({ n: 0 }));
    for (const sa of [500, 2000])
      for (const fifo of [false, true])
        for (const n of [20, 50, 200])
          console.log(` sign-in ${sa} ms ${fifo ? 'oldest-first' : 'max-min'} ${n} sources: static`, office({ n, startAt: 5000, signAfter: sa, fifo }), 'fresh cycling', office({ n, startAt: 5000, cycleMs: 500, fresh: true, signAfter: sa, fifo }));
  }
}

// Run as a program, not when a test imports the scenarios.
if (process.argv[1]?.endsWith('share-sim.ts')) main();
