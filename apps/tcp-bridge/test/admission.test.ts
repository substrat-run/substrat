/**
 * The bridge's admission limits, applied before any upgrade (docs/rfc/region-tcp-bridge.md §7).
 * Pure: no sockets, an explicit clock.
 */
import { describe, expect, it } from 'vitest';
import { Admission, addressKey, prefixKey, type Ticket } from '../src/admission.js';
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
    for (const ip of ['192.0.2.1', '192.0.2.2', '192.0.2.3']) expect(a.admit(ip, 0)).not.toBeTypeOf('string');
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
    const t2 = a.admit('192.0.2.1', 1, 'imaps');
    if (typeof t1 === 'string' || typeof t2 === 'string') throw new Error('refused');
    expect(a.notSignedIn).toBe(2);
    // Full, and the newcomer's own /24 is the one holding most: refused.
    expect(a.admit('192.0.2.9', 2, 'imaps')).toBe('pre-auth');
    expect(a.preAuthRefused).toBe(1);
    // A listener whose app sends no signal is not in the share.
    expect(a.admit('198.51.100.1', 3, 'plain', false)).not.toBeTypeOf('string');
    expect(a.notSignedIn).toBe(2);
    expect(a.signIn(t1)).toBe(true);
    expect(a.signIn(t1)).toBe(false); // a repeat changes nothing
    expect(a.notSignedIn).toBe(1);
    a.release(t2);
    expect(a.notSignedIn).toBe(0);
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

  describe('when the share is full, a newcomer makes room', () => {
    // Share of 10 (total 40). Each tick is a second; a person signs in 3 s after arriving.
    const mk = () => new Admission({ ...limits, total: 40, perAddress: 1000, perPrefix: 1000, preAuthShare: 0.25, sources: 100_000 });

    it('closes the oldest connection of the source holding most, and refuses the source that holds most itself', () => {
      const a = mk();
      const flood = Array.from({ length: 10 }, (_, i) => a.admit(`203.0.113.${i + 1}`, i, 'imaps')); // one /24: the whole share
      const user = a.admit('192.0.2.7', 20, 'imaps');
      if (typeof user === 'string') throw new Error(`the user was refused: ${user}`);
      expect(a.preAuthMadeRoom).toBe(1);
      expect((flood[0] as { evicted: boolean }).evicted).toBe(true); // the oldest of the flood
      expect((flood[1] as { evicted: boolean }).evicted).toBe(false);
      expect(a.notSignedIn).toBe(10);
      // The flood coming again: its own /24 holds most, so it is refused, not given a second place by closing another.
      expect(a.admit('203.0.113.99', 21, 'imaps')).toBe('pre-auth');
      expect(a.preAuthRefused).toBe(1);
      // A person's own earlier connection is not what the flood costs: 192.0.2.7 holds 1 of 10.
      expect((user as { evicted: boolean }).evicted).toBe(false);
    });

    // Strangers keep the share full, from `sources` sources, `perSecond` connections a second, each
    // held until it is closed to make room; a person arrives each 5 s and signs in after 3 s.
    function run(sources: number, perSecond: number): { signedIn: number; tried: number } {
      const a = mk();
      const people: { t: { evicted: boolean }; at: number; done: boolean }[] = [];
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
          const t = a.admit('192.0.2.200', sec * 1000 + 999, 'imaps');
          reap();
          if (typeof t !== 'string') {
            open.add(t);
            people.push({ t, at: sec, done: false });
          }

        }
        for (const p of people) {
          if (!p.done && sec - p.at >= 3) {
            p.done = true;
            if (!p.t.evicted) {
              a.signIn(p.t as never);
              signedIn++;
            }
          }
        }
      }
      return { signedIn, tried };
    }

    it('lets a real person in and signed in while a few sources keep the share full', () => {
      const r = run(3, 5);
      expect(r.signedIn).toBe(r.tried);
    });

    it('stops helping when the strangers come from more sources, faster than the share turns over', () => {
      // 5,000 sources, 40 a second: the share of 10 turns over in a quarter of a second, so the
      // oldest connection, the person's, is closed before they can sign in in 3 s.
      const r = run(5000, 40);
      expect(r.signedIn).toBeLessThan(r.tried);
    });
  });
});
