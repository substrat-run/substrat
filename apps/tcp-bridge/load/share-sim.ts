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
