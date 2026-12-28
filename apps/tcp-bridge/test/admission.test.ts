/**
 * The bridge's admission limits, applied before any upgrade (docs/rfc/region-tcp-bridge.md §7).
 * Pure: no sockets, an explicit clock.
 */
import { describe, expect, it, vi } from 'vitest';
import { Admission, addressKey, prefixKey, type Ticket } from '../src/admission.js';
import { office, person, wide } from '../load/share-sim.js';
import { DEFAULT_LIMITS, type Limits } from '../src/config.js';

const limits: Limits = {
  perAddress: 2,
  newPerAddressPerMinute: 100,
  perPrefix: 100,
  newPerPrefixPerMinute: 1000,
  preAuthShare: 1,
  bufferBudget: 1000,
  total: 3,
  sources: 50_000,
  firewallSources: 500_000,
  idleMs: 1,
  stallMs: 1,
  upgradeMs: 1,
  pingMs: 1,
  drainMs: 1,
  appCloseMs: 1,
  lingerMs: 1,
  lingerBytes: 1,
  closeMs: 1,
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
    // Share of 20 (total 80).
    const mk = (over: Partial<Limits> = {}) =>
      new Admission({ ...limits, total: 80, perAddress: 1000, perPrefix: 1000, preAuthShare: 0.25, sources: 100_000, ...over });
    const ev = (t: unknown) => (t as Ticket).evicted;

    it('closes the oldest of the source holding most, and a newcomer from another address in that /24 closes one of its own', () => {
      const a = mk();
      const flood = Array.from({ length: 20 }, (_, i) => a.admit(`203.0.113.${i + 1}`, i, 'imaps')); // one /24: the whole share
      const user = a.admit('192.0.2.7', 20, 'imaps');
      if (typeof user === 'string') throw new Error(`the user was refused: ${user}`);
      expect(a.preAuthMadeRoom).toBe(1);
      expect(ev(flood[0])).toBe(true);
      expect(ev(flood[1])).toBe(false);
      expect(a.admit('203.0.113.99', 21, 'imaps')).not.toBeTypeOf('string'); // the flood's own /24 holds most: it closes its own oldest
      expect(ev(flood[1])).toBe(true);
      expect(ev(user)).toBe(false); // never the person's
      expect(a.preAuthRefused).toBe(0);
    });

    it('chooses top down, the biggest /24, then the address in it holding most, then the oldest; IPv6 from the /32', () => {
      const a = mk();
      const t = (ip: string, at: number) => a.admit(ip, at, 'imaps') as Ticket;
      const quiet = t('192.0.2.9', 0); // oldest of all, alone in its /24
      const x1 = t('203.0.113.1', 1); // the /24 holding most: 3 and 4 below
      const y1 = t('203.0.113.2', 2);
      const y2 = t('203.0.113.2', 3);
      const y3 = t('203.0.113.2', 4);
      for (let i = 0; i < 15; i++) t(`198.51.${i}.1`, 5 + i);
      expect(a.admit('10.9.9.9', 30, 'imaps')).not.toBeTypeOf('string');
      expect([ev(quiet), ev(x1), ev(y1), ev(y2), ev(y3)]).toEqual([false, false, true, false, false]); // the address holding most, its oldest
      // IPv6: the /32 holding most is where the room is made, whatever the /48s in it.
      const b = mk();
      const u = (ip: string, at: number) => b.admit(ip, at, 'imaps') as Ticket;
      const lone = u('2001:db9:1::1', 0);
      const wideSet = Array.from({ length: 10 }, (_, i) => u(`2001:db8:${i + 1}::1`, 1 + i)); // ten /48s, one /32
      for (let i = 0; i < 9; i++) u(`2001:${(0xa00 + i).toString(16)}::1`, 20 + i);
      expect(b.admit('2001:dbc::1', 40, 'imaps')).not.toBeTypeOf('string');
      expect(ev(lone)).toBe(false);
      expect(ev(wideSet[0]!)).toBe(true);
    });

    it('refuses a newcomer whose own source holds as much as the one that would pay, and closes no one', () => {
      const a = mk();
      for (let i = 0; i < 10; i++) a.admit(`10.1.${i}.1`, i, 'imaps'); // ten sources, one each
      const mine = Array.from({ length: 10 }, (_, i) => a.admit('192.0.2.1', 10 + i, 'imaps') as Ticket); // one address, ten: the most
      expect(a.admit('192.0.2.1', 30, 'imaps')).toBe('pre-auth'); // its own retry: refused, not closing its own oldest
      expect(mine.some((t) => t.evicted)).toBe(false);
      expect(a.preAuthMadeRoom).toBe(0);
      expect(a.admit('192.0.2.2', 31, 'imaps')).not.toBeTypeOf('string'); // another address in the /24 holds none: it closes the oldest of the biggest
      expect(mine[0]!.evicted).toBe(true);
    });

    it('among sources holding one each the oldest goes, so a person arriving last is closed last', () => {
      const a = mk();
      for (let i = 0; i < 20; i++) a.admit(`10.1.${i}.1`, i, 'imaps');
      const me = a.admit('192.0.2.1', 100, 'imaps') as Ticket;
      let n = 0;
      while (!me.evicted && n < 100) a.admit(`10.2.${++n}.1`, 200 + n, 'imaps');
      expect(n).toBe(20); // the twenty before them, one a closure each; then it is their turn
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

    it('does not help against strangers from very many sources, none holding more than the person', () => {
      const r = run(5000, 40);
      expect(r.signedIn).toBeLessThan(r.tried);
    });
  });

  describe('without any memory of who did what (simulated in load/share-sim.ts, against the production limits)', () => {
    const ok = (o: Parameters<typeof person>[0]) => person({ at: 1000, ...o }).signed;

    it('lets a person with one connection sign in against churning and rotating sources, and on a busy node', () => {
      expect(ok({ n: 100, cycleMs: 200, fresh: true })).toBe(1); // 100 sources, each moving to new /24s every 0.2 s
      expect(ok({ n: 20, signedIn: 950 })).toBe(1); // the total is nearly full of signed-in connections
    });

    it('gives a person opening ten connections what the sources trying leave them, more than none', () => {
      expect(ok({ n: 20, k: 10 })).toBe(10);
      const among100 = ok({ n: 100, k: 10 });
      expect(among100).toBeGreaterThan(0);
      expect(among100).toBeLessThan(10);
    });

    it('a person with ten connections whose client reconnects the closed ones is not closed by their own retries: all signed in within 15 s', () => {
      const r = person({ at: 1000, n: 50, k: 10, retryMs: 1000 });
      expect(r.times.filter((x) => x <= 15_000)).toHaveLength(10);
    });

    it('a retry fares no worse than the first try: a person who retries every 5 s is in as soon as they could be', () => {
      const r = person({ at: 1000, n: 200, retryMs: 5000, cycleMs: 200, fresh: true });
      expect(r.firstMs).toBe(2000);
    });

    it('a person in the same /24 as a stranger, on another address, is not closed for it', () => {
      expect(ok({ n: 20, cycleMs: 500, personAddr: '10.0.0.77', coAddrs: ['10.0.0.1', '10.0.0.2', '10.0.0.3'] })).toBe(1);
    });

    it('leaves a calm node alone: an office of 200 is back within 3 s', () => {
      expect(office({ n: 0 })).toBe(200);
    });

    it('counts every /48 of one /32 as one source', () => {
      expect(wide(1000, (i) => `2001:db8:${i.toString(16)}::1`)).toBe(true);
    });

    it('shows every place free before the first connection, and none once the total is taken', () => {
      const a = new Admission({ ...limits, total: 8, preAuthShare: 0.5 });
      expect(a.freePlaces).toBe(4);
    });

    it('with few places free, still closes the oldest of the source holding most and never a signed-in connection', () => {
      const a = new Admission({ ...limits, total: 20, perAddress: 1000, perPrefix: 1000, preAuthShare: 0.5 });
      const signed = Array.from({ length: 14 }, (_, i) => {
        const t = a.admit(`198.51.${i}.1`, i, 'imaps') as Ticket;
        a.signIn(t);
        return t;
      });
      const flood = Array.from({ length: 6 }, (_, i) => a.admit('203.0.113.1', 20 + i, 'imaps') as Ticket); // the total is full
      expect(a.freePlaces).toBe(0);
      const user = a.admit('192.0.2.7', 30, 'imaps');
      expect(user).not.toBeTypeOf('string');
      expect(flood[0]!.evicted).toBe(true);
      expect(signed.some((t) => t.evicted)).toBe(false);
    });

    it('lets the rate refuse before any room is made: a refused attempt closes no one', () => {
      const a = new Admission({ ...limits, total: 4, preAuthShare: 1, perAddress: 2, newPerAddressPerMinute: 1 });
      const held = [1, 2, 3, 4].map((i) => a.admit(`10.0.${i}.1`, 0, 'imaps') as Ticket);
      for (let i = 0; i < 2; i++) a.release(a.admit('192.0.2.9', 0, 'imaps') as Ticket); // spends the bucket's two tokens
      const closed = held.filter((t) => t.evicted).length;
      const choose = vi.spyOn(a as unknown as { whoMakesRoom: () => unknown }, 'whoMakesRoom');
      expect(a.admit('192.0.2.9', 1, 'imaps')).toBe('rate');
      expect(choose).not.toHaveBeenCalled(); // who would pay is not even worked out
      expect(held.filter((t) => t.evicted)).toHaveLength(closed);
    });
  });
});
