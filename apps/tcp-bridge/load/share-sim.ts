/**
 * A simulation, not a load run: the admission rules for connections not yet signed in, driven with
 * strangers and one real person on a clock of 10 ms steps. OPT-IN, never in the test gate; it opens no
 * socket. `tsx load/share-sim.ts`. docs/rfc/region-tcp-bridge.md §7.
 *
 * Scenarios, each under several settings (the burst of a source while the share is under pressure):
 *   person: S strangers' sources, one address each in its own /24, each trying one connection every
 *     10 ms at full burst; a person from a never-seen address arrives at t = 1 s and signs in 2 s later.
 *   office: 50 clients x 4 connections from one address, all at t = 0 as after a restart; each signs in
 *     500 ms after it is admitted; a refused or closed one tries again after 1 s. With and without strangers.
 */
import { Admission, type Ticket } from '../src/admission.js';
import { DEFAULT_LIMITS, type Limits } from '../src/config.js';

const STEP = 10;
/** When the person arrives (ms): 1000 by default, or later in a long attack (PERSON_AT=8000). */
const PERSON_AT = Number(process.env.PERSON_AT ?? 1000);

interface Setting {
  name: string;
  over: Partial<Limits>;
}
const SETTINGS: Setting[] = [
  { name: 'no pressure rule', over: { pressureBurst: 1_000_000 } },
  { name: 'pressure burst 10, with 5+ source groups (the rule)', over: {} },
  { name: 'pressure burst 10, any 1 group', over: { pressureMinGroups: 1 } },
];

function world(over: Partial<Limits>) {
  const a = new Admission({ ...DEFAULT_LIMITS, ...over });
  const open = new Set<Ticket>();
  const reap = () => {
    for (const t of open) if (t.evicted) (open.delete(t), a.release(t));
  };
  const addr = (i: number) => `10.${(i >> 8) & 255}.${i & 255}.1`;
  return { a, open, reap, addr };
}

export function person(strangers: number, over: Partial<Limits>): string {
  const { a, open, reap, addr } = world(over);
  let me: Ticket | undefined;
  let outcome = 'refused';
  for (let t = 0; t <= PERSON_AT + 5000; t += STEP) {
    for (let s = 0; s < strangers; s++) {
      const x = a.admit(addr(s), t, 'imaps');
      if (typeof x !== 'string') open.add(x);
    }
    reap();
    if (t === PERSON_AT) {
      const x = a.admit('192.0.2.200', t, 'imaps');
      if (typeof x !== 'string') {
        me = x;
        open.add(x);
        outcome = 'in';
      }
    }
    if (me && t === PERSON_AT + 2000) {
      if (me.evicted) outcome = 'closed before signing in';
      else {
        a.signIn(me);
        outcome = 'signed in';
      }
    }
  }
  return outcome;
}

/**
 * A person arriving at `at` among strangers who try every 10 ms from `strangers` sources, with the node's total
 * `signedIn` connections short of full (a busy node), and who close all their own connections every `cycleMs`
 * and burst again, from the same sources or, with `fresh`, from new source groups each cycle.
 */
export function hostile(strangers: number, over: Partial<Limits>, o: { signedIn?: number; cycleMs?: number; fresh?: boolean; at?: number } = {}): string {
  const { a, open, reap, addr } = world(over);
  const at = o.at ?? PERSON_AT;
  for (let i = 0; i < (o.signedIn ?? 0); i++) {
    const x = a.admit(`198.${(i >> 8) & 255}.${i & 255}.9`, -100_000, 'imaps');
    if (typeof x !== 'string') a.signIn(x);
  }
  let me: Ticket | undefined;
  let outcome = 'refused';
  let cycle = 0;
  for (let t = 0; t <= at + 5000; t += STEP) {
    if (o.cycleMs && t > 0 && t % o.cycleMs === 0) {
      for (const x of open) (open.delete(x), a.release(x));
      cycle++;
    }
    for (let s = 0; s < strangers; s++) {
      const x = a.admit(addr(o.fresh ? cycle * strangers + s : s), t, 'imaps');
      if (typeof x !== 'string') open.add(x);
    }
    reap();
    if (t === at) {
      const x = a.admit('192.0.2.200', t, 'imaps');
      if (typeof x !== 'string') (me = x, open.add(x), (outcome = 'in'));
    }
    if (me && t === at + 2000) outcome = me.evicted ? 'closed before signing in' : 'signed in';
    if (me && t === at + 2000 && !me.evicted) a.signIn(me);
  }
  return outcome;
}

/** A never-seen person whose client opens `k` connections at once and signs each in 2 s later: how many get in and stay. */
export function people(strangers: number, over: Partial<Limits>, k: number, at = PERSON_AT): number {
  const { a, open, reap, addr } = world(over);
  const mine: Ticket[] = [];
  let signed = 0;
  for (let t = 0; t <= at + 5000; t += STEP) {
    for (let s = 0; s < strangers; s++) {
      const x = a.admit(addr(s), t, 'imaps');
      if (typeof x !== 'string') open.add(x);
    }
    reap();
    if (t === at) {
      for (let i = 0; i < k; i++) {
        const x = a.admit('192.0.2.200', t, 'imaps');
        if (typeof x !== 'string') (mine.push(x), open.add(x));
      }
    }
    if (t === at + 2000) {
      for (const x of mine)
        if (!x.evicted) {
          a.signIn(x);
          signed++;
        }
    }
  }
  return signed;
}

/**
 * An office of 50 x 4 drains and reconnects while `strangers` sources hold the share under pressure (from
 * t = 0 to `until`), and again at `second` once they are gone. Their unsigned connections end after the 15 s
 * sign-in deadline. Returns how many of the office's 200 are signed in 3 s after each drain, and when pressure lifted.
 */
export function drains(strangers: number, over: Partial<Limits>, until = 10_000, firstAt = 5000, second = 130_000): { first: number; second: number; liftedAfterStopMs: number } {
  const { a, open, reap, addr } = world(over);
  const result = { first: 0, second: 0, liftedAfterStopMs: -1 };
  type C = { at: number; admittedAt: number; ticket?: Ticket; done: boolean };
  const run = (from: number): C[] => Array.from({ length: 200 }, () => ({ at: from, admittedAt: 0, done: false }));
  let office = run(firstAt);
  let wave = 1;
  for (let t = 0; t <= second + 6000; t += STEP) {
    if (t < until) {
      for (let s = 0; s < strangers; s++) {
        const x = a.admit(addr(s), t, 'imaps');
        if (typeof x !== 'string') open.add(x);
      }
    }
    // After the flood stops, its unsigned connections end at the app's 15 s deadline.
    if (t >= until + 15_000) for (const x of open) if (x.listener === 'imaps' && !x.signedIn && x.key.startsWith('10.')) x.evicted = true;
    if (t === second) {
      // The node drains: the office's connections of the first wave end.
      for (const c of office) if (c.ticket) a.release(c.ticket);
      office = run(second);
      wave = 2;
    }
    for (const c of office) {
      if (c.done) continue;
      if (c.ticket) {
        if (c.ticket.evicted) (c.ticket = undefined, (c.at = t + 1000));
        else if (t - c.admittedAt >= 500) (a.signIn(c.ticket), (c.done = true));
      } else if (t >= c.at) {
        const x = a.admit('192.0.2.50', t, 'imaps');
        if (typeof x === 'string') c.at = t + 1000;
        else (c.ticket = x, (c.admittedAt = t), open.add(x));
      }
    }
    reap();
    if (result.liftedAfterStopMs < 0 && t > until && !a.underPressure()) result.liftedAfterStopMs = t - until;
    const base = wave === 1 ? firstAt : second;
    if (t === base + 3000) result[wave === 1 ? 'first' : 'second'] = office.filter((c) => c.done).length;
  }
  return result;
}

export function office(strangers: number, over: Partial<Limits>): string {
  const { a, open, reap, addr } = world(over);
  const clients = Array.from({ length: 200 }, () => ({ at: 0, admittedAt: 0, ticket: undefined as Ticket | undefined, done: -1 }));
  for (let t = 0; t <= 20_000; t += STEP) {
    for (let s = 0; s < strangers; s++) {
      const x = a.admit(addr(s), t, 'imaps');
      if (typeof x !== 'string') open.add(x);
    }
    for (const c of clients) {
      if (c.done >= 0) continue;
      if (c.ticket) {
        if (c.ticket.evicted) c.ticket = undefined, (c.at = t + 1000);
        else if (t - c.admittedAt >= 500) {
          a.signIn(c.ticket);
          c.done = t;
        }
      } else if (t >= c.at) {
        const x = a.admit('192.0.2.50', t, 'imaps');
        if (typeof x === 'string') c.at = t + 1000;
        else {
          c.ticket = x;
          c.admittedAt = t;
          open.add(x);
        }
      }
    }
    reap();
  }
  const by = (ms: number) => clients.filter((c) => c.done >= 0 && c.done <= ms).length;
  return `${by(3000)}/200 by 3 s, ${by(10_000)} by 10 s, ${by(20_000)} by 20 s`;
}

function main(): void {
  const burst = (b: number) => ({ pressureBurst: b });
  console.log('How many of the connections a never-seen person opens at once get in and sign in (2 s later), against N stranger sources\n');
  console.log(['burst', 'K', 'N=10', '20', '50', '100'].join(' | '));
  for (const b of [10, 30, 50, 100]) for (const k of [5, 10, 30]) console.log([b, k, ...[10, 20, 50, 100].map((n) => `${people(n, burst(b), k)}/${k}`)].join(' | '));
  console.log('\nAn office of 50 x 4 drains during a flood (until 10 s, from N sources), and again at 130 s\n');
  for (const n of [0, 20, 50]) {
    const d = drains(n, {});
    console.log(`N=${n}: back within 3 s of the first drain (5 s): ${d.first}/200; pressure lifted ${d.liftedAfterStopMs} ms after the flood stopped; second drain: ${d.second}/200`);
  }
  console.log();
  const rows: string[][] = [];
  for (const s of SETTINGS) {
    const r = [s.name];
    for (const n of [10, 20, 50, 100, 200, 1000]) r.push(person(n, s.over));
    rows.push(r);
  }
  console.log('A person from a never-seen address, signs in 2 s after arriving; strangers from N sources, one /24 each\n');
  console.log(['setting', 'N=10', '20', '50', '100', '200', '1000'].join(' | '));
  for (const r of rows) console.log(r.join(' | '));
  console.log('\nAn office of 50 x 4 connections after a restart (sign-in takes 500 ms)\n');
  for (const s of SETTINGS) console.log(`${s.name}: alone: ${office(0, s.over)}; with 20 stranger sources: ${office(20, s.over)}; with 200: ${office(200, s.over)}`);
}

// Run as a program, not when a test imports the scenarios.
if (process.argv[1]?.endsWith('share-sim.ts')) main();
