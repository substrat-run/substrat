/**
 * The bridge's admission limits, applied before any upgrade (docs/rfc/region-tcp-bridge.md §7).
 * Pure: no sockets, an explicit clock.
 */
import { describe, expect, it } from 'vitest';
import { Admission, addressKey, prefixKey, type Ticket } from '../src/admission.js';
import { drains, hostile, office, people, person } from '../load/share-sim.js';
import { DEFAULT_LIMITS, type Limits } from '../src/config.js';

const limits: Limits = {
  perAddress: 2,
  newPerAddressPerMinute: 100,
  perPrefix: 100,
  newPerPrefixPerMinute: 1000,
  preAuthShare: 1,
  preAuthGroupShare: 0.1,
  pressureGiveBackMs: 30_000,
  pressureBurst: 1_000_000, // the pressure rule is off in these tests, and on in its own
  pressureAbove: 0.5,
  pressureBelow: 0.35,
  pressureMinGroups: 5,
  bufferBudget: 1000,
  total: 3,
  sources: 50_000,
  firewallSources: 500_000,
  idleMs: 1,
  stallMs: 1,
  upgradeMs: 1,
  pingMs: 1,
  drainMs: 1,
};

describe('admission', () => {
  it('groups IPv6 by /64 and folds IPv4-mapped addresses into IPv4', () => {
    expect(addressKey('2001:db8:1:2:aaaa::1')).toBe(addressKey('2001:db8:1:2:bbbb::2'));
    expect(addressKey('2001:db8:1:2::1')).not.toBe(addressKey('2001:db8:1:3::1'));
    expect(addressKey('::ffff:192.0.2.7')).toBe(addressKey('192.0.2.7'));
    const a = new Admission(limits);
    expect(a.admit('2001:db8:1:2::1', 0)).toMatchObject({ key: expect.any(String) });
    expect(a.admit('2001:db8:1:2::2', 0)).toMatchObject({ key: expect.any(String) });
    expect(a.admit('2001:db8:1:2::3', 0)).toBe('per-address');
  });

  it('counts a connection against the total from admission, before its upgrade answers', () => {
    const a = new Admission(limits);
    for (const ip of ['192.0.2.1', '192.0.2.2', '192.0.2.3']) {
      const t = a.admit(ip, 0);
      if (typeof t === 'string') throw new Error(t);
      a.signIn(t); // signed in: never the one closed to make room
    }
    expect(a.admit('192.0.2.4', 0)).toBe('total');
  });

  it('forgets sources that do not come back, and refuses new ones while its tables are full', () => {
    const a = new Admission({ ...limits, total: 100, perAddress: 100, sources: 3 });
    for (const ip of ['192.0.2.1', '192.0.2.2', '192.0.2.3']) {
      const t = a.admit(ip, 0);
      if (typeof t !== 'string') a.release(t);
    }
    expect(a.admit('192.0.2.9', 1_000)).toBe('busy');
    const known = a.admit('192.0.2.1', 1_000); // a known source still gets in
    if (typeof known === 'string') throw new Error(`refused: ${known}`);
    a.release(known);
    a.sweep(61_001);
    expect(a.tracked).toBe(0);
    expect(a.admit('192.0.2.9', 61_002)).not.toBeTypeOf('string');
  });

  it('keeps the bucket of a source with a connection open, so it cannot re-enter past the table limit', () => {
    const a = new Admission({ ...limits, total: 100, perAddress: 100, sources: 3 });
    expect(a.admit('192.0.2.1', 0)).not.toBeTypeOf('string'); // stays open
    a.sweep(61_000);
    for (const ip of ['192.0.2.2', '192.0.2.3', '192.0.2.4']) {
      const t = a.admit(ip, 61_001);
      if (typeof t !== 'string') a.release(t);
    }
    expect(a.admit('192.0.2.1', 61_002)).not.toBeTypeOf('string');
    expect(a.tracked).toBeLessThanOrEqual(3);
  });

  // An office behind one address reconnects all at once when a node drains for a release.
  it('admits 50 connections at once from one source under the first values', () => {
    const a = new Admission(DEFAULT_LIMITS);
    const got = Array.from({ length: 50 }, () => a.admit('2001:db8:1:2::7', 0));
    expect(got.filter((t) => typeof t === 'string')).toEqual([]);
  });

  it('counts an IPv6 source in its /48 as well as its /64, for the count and for the rate', () => {
    expect(prefixKey(addressKey('2001:db8:1:2::1'))).toBe(prefixKey(addressKey('2001:db8:1:ffff::9')));
    expect(prefixKey(addressKey('2001:db8:1:2::1'))).not.toBe(prefixKey(addressKey('2001:db8:2:2::1')));
    expect(prefixKey(addressKey('192.0.2.1'))).toBeUndefined();
    // Count: each /64 is under its own limit of 2, the /48 over all of them is 4.
    const a = new Admission({ ...limits, total: 100, perAddress: 2, perPrefix: 4 });
    for (const net of [1, 2, 3, 4]) expect(a.admit(`2001:db8:1:${net}::1`, 0)).not.toBeTypeOf('string');
    expect(a.admit('2001:db8:1:5::1', 0)).toBe('per-prefix');
    expect(a.admit('2001:db8:2:1::1', 0)).not.toBeTypeOf('string'); // another /48 is not held back
    // Rate: the /48's bucket (burst 4, 60 a minute) empties across /64s, each /64 far from its own.
    const b = new Admission({ ...limits, total: 100, perAddress: 50, perPrefix: 4, newPerPrefixPerMinute: 60 });
    const tickets = [1, 2, 3, 4].map((n) => b.admit(`2001:db8:1:${n}::1`, 0));
    for (const t of tickets) if (typeof t !== 'string') b.release(t);
    expect(b.admit('2001:db8:1:9::1', 0)).toBe('rate');
    expect(b.admit('2001:db8:1:9::1', 1000)).not.toBeTypeOf('string'); // one token a second
  });

  it('holds a listener whose app signals to the share from the first connection, and a listener that does not as before', () => {
    const a = new Admission({ ...limits, total: 8, perAddress: 100, preAuthShare: 0.25 }); // 2 not signed in
    const t1 = a.admit('192.0.2.1', 0, 'imaps');
    const t2 = a.admit('192.0.2.2', 1, 'imaps');
    if (typeof t1 === 'string' || typeof t2 === 'string') throw new Error('refused');
    expect(a.notSignedIn).toBe(2);
    // A listener whose app sends no signal is not in the share.
    expect(a.admit('198.51.100.1', 3, 'plain', false)).not.toBeTypeOf('string');
    expect(a.notSignedIn).toBe(2);
    // Full, and no source is a crowd: the oldest is closed for the newcomer.
    const t3 = a.admit('192.0.2.9', 4, 'imaps');
    expect(t3).not.toBeTypeOf('string');
    expect(t1.evicted).toBe(true);
    expect(t2.evicted).toBe(false);
    expect(a.notSignedIn).toBe(2);
    expect(a.signIn(t2)).toBe(true);
    expect(a.signIn(t2)).toBe(false); // a repeat changes nothing
    expect(a.notSignedIn).toBe(1);
    a.release(t1); // the closed connection ends: nothing is counted twice
    expect(a.notSignedIn).toBe(1);
    expect(a.open).toBe(3);
  });

  it('says once, when the share fills and no app has ever signalled', () => {
    const a = new Admission({ ...limits, total: 4, perAddress: 100, preAuthShare: 0.25 }); // 1
    a.admit('192.0.2.1', 0, 'imaps');
    expect(a.takeWarning()).toBe(false);
    a.admit('192.0.2.2', 0, 'imaps');
    expect(a.takeWarning()).toBe(true);
    a.admit('192.0.2.3', 0, 'imaps');
    expect(a.takeWarning()).toBe(false);
  });

  describe('when the share or the total is full, a newcomer makes room', () => {
    // Share of 20 (total 80). A crowd is more than 10 connections from one /24 or /48.
    const mk = (over: Partial<Limits> = {}) =>
      new Admission({ ...limits, total: 80, perAddress: 1000, perPrefix: 1000, preAuthShare: 0.25, sources: 100_000, ...over });
    const ev = (t: unknown) => (t as Ticket).evicted;

    it('closes the oldest of a crowd from one source, and refuses a newcomer from that source', () => {
      const a = mk();
      const flood = Array.from({ length: 20 }, (_, i) => a.admit(`203.0.113.${i + 1}`, i, 'imaps')); // one /24: the whole share
      const user = a.admit('192.0.2.7', 20, 'imaps');
      if (typeof user === 'string') throw new Error(`the user was refused: ${user}`);
      expect(a.preAuthMadeRoom).toBe(1);
      expect(ev(flood[0])).toBe(true);
      expect(ev(flood[1])).toBe(false);
      expect(a.admit('203.0.113.99', 21, 'imaps')).toBe('pre-auth'); // the crowd's own /24 holds most: refused, no one else is closed
      expect(a.preAuthRefused).toBe(1);
      expect(ev(user)).toBe(false);
    });

    it('does not turn against a few people behind one address when strangers come one from each network', () => {
      // After the share is full of strangers each from its own /24, arrivals go on; count how many
      // arrivals after the first person each person survives. Three behind one address live as long as one alone.
      const survival = (people: number): number[] => {
        const a = mk();
        for (let i = 0; i < 20; i++) a.admit(`10.1.${i}.1`, i, 'imaps');
        const mine = Array.from({ length: people }, (_, i) => a.admit(`192.0.2.${i + 1}`, 100 + i, 'imaps') as Ticket);
        const out: number[] = mine.map(() => -1);
        for (let n = 1; n <= 60; n++) {
          a.admit(`10.2.${n}.1`, 200 + n, 'imaps');
          mine.forEach((t, k) => {
            if (out[k] === -1 && t.evicted) out[k] = n;
          });
        }
        return out;
      };
      const [alone] = survival(1);
      const three = survival(3);
      expect(alone).toBeGreaterThan(0);
      // First in, first out, whoever they are: the three are closed one after another, the last after
      // as many arrivals as one alone, never ahead of their turn because they share an address.
      expect(three).toEqual([alone! - 2, alone! - 1, alone!]);
    });

    it('closes an unsigned connection for a newcomer when the total is full, and never a signed-in one', () => {
      const a = mk({ total: 4, preAuthShare: 1 });
      const signed = ['192.0.2.1', '192.0.2.2'].map((ip) => a.admit(ip, 0, 'imaps') as Ticket);
      for (const t of signed) a.signIn(t);
      const u1 = a.admit('198.51.100.1', 1, 'imaps') as Ticket;
      const u2 = a.admit('198.51.100.2', 2, 'imaps') as Ticket;
      const user = a.admit('203.0.113.1', 3, 'imaps');
      expect(user).not.toBeTypeOf('string');
      expect(ev(u1)).toBe(true);
      expect(ev(u2)).toBe(false);
      expect(signed.some((t) => t.evicted)).toBe(false);
      // Total full of signed-in connections: refused, nobody is closed.
      const b = mk({ total: 2, preAuthShare: 1 });
      for (const ip of ['192.0.2.1', '192.0.2.2']) b.signIn(b.admit(ip, 0, 'imaps') as Ticket);
      expect(b.admit('192.0.2.3', 1, 'imaps')).toBe('total');
    });

    it('lets a listener without the signal neither close nor be closed: it is outside the share', () => {
      const a = mk({ total: 3, preAuthShare: 1 });
      const none = a.admit('192.0.2.1', 0, 'plain', false) as Ticket;
      const req = [a.admit('198.51.100.1', 1, 'imaps') as Ticket, a.admit('198.51.100.2', 2, 'imaps') as Ticket];
      // Full. A newcomer on the listener without the signal is refused, and closes no one in the share.
      expect(a.admit('203.0.113.1', 3, 'plain', false)).toBe('total');
      expect(req.some((t) => t.evicted)).toBe(false);
      // A newcomer on the listener with it closes the oldest in the share, and never the other listener's connection.
      expect(a.admit('203.0.113.2', 4, 'imaps')).not.toBeTypeOf('string');
      expect(req[0]!.evicted).toBe(true);
      expect(none.evicted).toBe(false);
      // Total full of the other listener's connections only: refused.
      const b = mk({ total: 2, preAuthShare: 1 });
      b.admit('192.0.2.1', 0, 'plain', false);
      b.admit('192.0.2.2', 0, 'plain', false);
      expect(b.admit('192.0.2.3', 1, 'imaps')).toBe('total');
    });

    // Strangers keep the share full, from `sources` sources, `perSecond` connections a second, each
    // held until it is closed to make room; a person arrives each 5 s and signs in after 3 s.
    function run(sources: number, perSecond: number): { signedIn: number; tried: number } {
      const a = mk();
      const people: { t: Ticket; at: number; done: boolean }[] = [];
      const open = new Set<Ticket>(); // closed and released once evicted, as the connection's own timer does within a second
      const reap = () => {
        for (const t of open) if (t.evicted) (open.delete(t), a.release(t));
      };
      let n = 0;
      let signedIn = 0;
      let tried = 0;
      for (let sec = 0; sec < 60; sec++) {
        for (let k = 0; k < perSecond; k++) {
          const src = n++ % sources;
          const t = a.admit(`10.${(src >> 8) & 255}.${src & 255}.1`, sec * 1000 + k, 'imaps');
          if (typeof t !== 'string') open.add(t);
          reap();
        }
        if (sec % 5 === 0) {
          tried++;
          reap();
          const t = a.admit('192.0.2.200', sec * 1000 + 999, 'imaps');
          if (typeof t !== 'string') {
            open.add(t);
            people.push({ t, at: sec, done: false });
          }
        }
        for (const p of people) {
          if (!p.done && sec - p.at >= 3) {
            p.done = true;
            if (!p.t.evicted) {
              a.signIn(p.t);
              signedIn++;
            }
          }
        }
      }
      return { signedIn, tried };
    }

    it('lets a real person in and signed in while one source floods the share', () => {
      const r = run(1, 40);
      expect(r.signedIn).toBe(r.tried);
    });

    it('stops helping when the strangers come from more sources, faster than the share turns over', () => {
      // 5,000 sources, 40 a second: the share of 20 turns over in half a second, so the oldest,
      // the person's, is closed before they can sign in in 3 s. No source is a crowd.
      const r = run(5000, 40);
      expect(r.signedIn).toBeLessThan(r.tried);
    });
  });

  describe('under pressure a source\'s burst is cut', () => {
    // The first values: total 1,000, a share of 250. Simulated at 10 ms steps (load/share-sim.ts).
    it('lets a person from a never-seen address sign in against 10, 20 and 50 sources, each in its own /24, at full burst', () => {
      for (const n of [10, 20, 50]) expect(person(n, {}), `${n} sources`).toBe('signed in');
    });

    it('lets a person who opens 5 or 10 connections at once get them in: all among 20 sources, a fair share among 50', () => {
      for (const k of [5, 10]) expect(people(20, {}, k), `${k} among 20`).toBe(k);
      expect(people(50, {}, 5)).toBe(5);
      expect(people(50, {}, 10)).toBe(5); // 250 / 50: each source holds an equal part
    });

    it('keeps a person in on a busy node, and against sources that cycle or rotate to new groups', () => {
      for (const o of [{ signedIn: 900 }, { cycleMs: 500, at: 8000 }, { cycleMs: 200, at: 8000, fresh: true }, { cycleMs: 500, at: 8000, fresh: true }])
        for (const n of [4, 10, 20]) expect(hostile(n, {}, o), `${n} sources, ${JSON.stringify(o)}`).toBe('signed in');
    });

    it('lifts the pressure by itself after a flood, and the next office drain is not throttled by the past one', () => {
      const d = drains(20, {});
      expect(d.liftedAfterStopMs).toBeLessThanOrEqual(15_100); // the sign-in deadline, no restart
      expect(d.second).toBe(200);
    });

    it('leaves an office of 50 x 4 connections right after a restart unchanged: all back within 3 s', () => {
      expect(office(0, {})).toMatch(/^200\/200 by 3 s/);
    });

    it('is entered with half the share held from at least 5 groups, not by one office, and left under the band, and counts', () => {
      const mk = () => new Admission({ ...DEFAULT_LIMITS, total: 400, preAuthShare: 0.25, pressureBurst: 10 }); // a share of 100
      const one = mk();
      for (let i = 0; i < 80; i++) one.admit('192.0.2.50', i, 'imaps'); // one office: 80 % of the share, one group
      expect(one.underPressure()).toBe(false);
      const a = mk();
      const tickets: Ticket[] = [];
      for (let i = 0; i < 60; i++) tickets.push(a.admit(`10.0.${i % 6}.${i}`, i, 'imaps') as Ticket); // 60 % from 6 groups
      expect(a.underPressure()).toBe(true);
      expect(a.pressureEntered).toBe(1);
      expect(a.takePressureChange()).toBe('entered');
      expect(a.takePressureChange()).toBeUndefined();
      // Down to 40 % it is still on (the band), under 35 % it ends.
      for (const t of tickets.slice(0, 20)) a.signIn(t);
      expect(a.underPressure()).toBe(true);
      for (const t of tickets.slice(20, 26)) a.signIn(t);
      expect(a.underPressure()).toBe(false);
      expect(a.takePressureChange()).toBe('left');
      expect(a.pressureEntered).toBe(1);
    });

    it('cuts the burst, not the steady rate: a source under pressure gets its burst, then 2 a second', () => {
      const a = new Admission({ ...DEFAULT_LIMITS, total: 400, preAuthShare: 0.25, pressureBurst: 10, preAuthGroupShare: 1 });
      for (let i = 0; i < 60; i++) a.admit(`10.0.${i % 6}.${i}`, 0, 'imaps'); // pressure
      const got = Array.from({ length: 30 }, () => a.admit('198.51.100.9', 1, 'imaps')).filter((t) => typeof t !== 'string').length;
      expect(got).toBe(10);
      const later = Array.from({ length: 5 }, () => a.admit('198.51.100.9', 2001, 'imaps')).filter((t) => typeof t !== 'string').length;
      expect(later).toBe(4); // two seconds at two a second
    });

    it('returns a parked burst only after the pressure has been over for a while, and keeps no record of a swept source', () => {
      const a = new Admission({ ...DEFAULT_LIMITS, total: 400, preAuthShare: 0.25, pressureBurst: 10, preAuthGroupShare: 1, pressureGiveBackMs: 1000 });
      const flood: Ticket[] = [];
      for (let i = 0; i < 60; i++) flood.push(a.admit(`10.0.${i % 6}.${i}`, 0, 'imaps') as Ticket);
      for (let i = 0; i < 10; i++) a.admit('198.51.100.9', 1, 'imaps'); // burst of 10 used, 190 parked
      for (const t of flood) a.signIn(t); // pressure ends
      const early = Array.from({ length: 30 }, () => a.admit('198.51.100.9', 500, 'imaps')).filter((t) => typeof t !== 'string').length;
      expect(early).toBeLessThan(5); // not yet: the flood was a moment ago
      const late = Array.from({ length: 30 }, () => a.admit('198.51.100.8', 5000, 'imaps')).filter((t) => typeof t !== 'string').length;
      expect(late).toBe(30); // a source first seen after it has its whole burst
      const b = new Admission({ ...DEFAULT_LIMITS, total: 400, preAuthShare: 0.25, pressureBurst: 10, pressureGiveBackMs: 1000 });
      for (let i = 0; i < 60; i++) b.release(b.admit(`10.0.${i % 6}.${i}`, 0, 'imaps') as Ticket);
      b.sweep(10 * 60_000);
      expect((b as unknown as { buckets: Map<string, unknown> }).buckets.size).toBe(0);
    });
  });
});
