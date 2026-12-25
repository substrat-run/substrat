/**
 * The bridge's admission limits, applied before any upgrade (docs/rfc/region-tcp-bridge.md §7).
 * Pure: no sockets, an explicit clock.
 */
import { describe, expect, it } from 'vitest';
import { Admission, addressKey } from '../src/admission.js';
import { DEFAULT_LIMITS, type Limits } from '../src/config.js';

const limits: Limits = {
  perAddress: 2,
  newPerAddressPerMinute: 100,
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
      if (typeof t !== 'string') a.release(t.key);
    }
    expect(a.admit('192.0.2.9', 1_000)).toBe('busy');
    const known = a.admit('192.0.2.1', 1_000); // a known source still gets in
    if (typeof known === 'string') throw new Error(`refused: ${known}`);
    a.release(known.key);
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
      if (typeof t !== 'string') a.release(t.key);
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
});
