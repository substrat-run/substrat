/**
 * The bridge's admission limits, applied before any upgrade (docs/rfc/region-tcp-bridge.md §7).
 * Pure: no sockets, an explicit clock.
 */
import { describe, expect, it } from 'vitest';
import { Admission, addressKey, prefixKey } from '../src/admission.js';
import { DEFAULT_LIMITS, type Limits } from '../src/config.js';

const limits: Limits = {
  perAddress: 2,
  newPerAddressPerMinute: 100,
  perPrefix: 100,
  newPerPrefixPerMinute: 1000,
  preAuthShare: 0.5,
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

  it('keeps connections not yet signed in to a share of the total, once the app has sent the signal', () => {
    const a = new Admission({ ...limits, total: 8, perAddress: 100, preAuthShare: 0.25 }); // 2 not signed in
    const first = a.admit('192.0.2.1', 0, 'imaps');
    const second = a.admit('192.0.2.2', 0, 'imaps');
    if (typeof first === 'string' || typeof second === 'string') throw new Error('refused');
    // No signal seen yet on this listener: behaves as before, the share is not enforced.
    const third = a.admit('192.0.2.3', 0, 'imaps');
    expect(third).not.toBeTypeOf('string');
    expect(a.signIn(first)).toBe(true); // the first signal on the listener
    expect(a.signIn(first)).toBe(false); // a repeat changes nothing
    expect(a.notSignedIn).toBe(2);
    expect(a.admit('192.0.2.4', 0, 'imaps')).toBe('pre-auth'); // 2 of 2 not signed in
    expect(a.admit('192.0.2.4', 0, 'other')).not.toBeTypeOf('string'); // a listener without the signal is as before
    a.release(second); // a not-signed-in connection ends: room for another
    const fifth = a.admit('192.0.2.5', 0, 'imaps');
    expect(fifth).not.toBeTypeOf('string');
    for (const t of [third, fifth]) if (typeof t !== 'string') a.signIn(t);
    // Signed-in connections count against the total only: they fill the node past the share.
    const outcomes = Array.from({ length: 10 }, (_, i) => {
      const t = a.admit(`192.0.2.${10 + i}`, 0, 'imaps');
      if (typeof t !== 'string') a.signIn(t);
      return typeof t === 'string' ? t : 'in';
    });
    expect(outcomes).not.toContain('pre-auth');
    expect(outcomes).toContain('total');
    expect(a.open).toBe(8);
  });
});
