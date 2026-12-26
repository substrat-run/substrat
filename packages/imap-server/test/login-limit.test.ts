import { describe, expect, it } from 'vitest';
import { DEFAULT_LOGIN_LIMITS, MemoryAttemptStore, limitLogins, passwordAuthenticator, sourceKeys, type AttemptStore, type Authenticator } from '../src/index.js';

const PASSWORD = 'correct horse battery';

function world(o: { store?: AttemptStore } = {}) {
  let clock = 1_000_000;
  const waits: number[] = [];
  const checked: string[] = [];
  const inner: Authenticator = {
    async login(user, password) {
      checked.push(user);
      return user === 'ann@example.test' && password === PASSWORD ? { ok: true, account: 'ann' } : { ok: false, reason: 'invalid' };
    },
  };
  const store = o.store ?? new MemoryAttemptStore();
  const auth = limitLogins(inner, {
    store,
    now: () => clock,
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  const login = (user: string, password: string, address = '192.0.2.1') => auth.login(user, password, { address, connection: 'c' });
  return { login, waits, checked, store, advance: (ms: number) => (clock += ms) };
}

describe('the login limiter', () => {
  it('refuses the pair past its limit without checking the password, and admits the same account from elsewhere', async () => {
    const w = world();
    const { refuseAfter } = DEFAULT_LOGIN_LIMITS.pair;
    for (let i = 0; i < refuseAfter; i++) expect(await w.login('ann@example.test', 'wrong')).toEqual({ ok: false, reason: 'invalid' });
    expect(await w.login('ann@example.test', PASSWORD)).toEqual({ ok: false, reason: 'throttled' });
    expect(w.checked).toHaveLength(refuseAfter);
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.7')).toEqual({ ok: true, account: 'ann' });
  });

  it('counts a parallel burst before any password is checked', async () => {
    const w = world();
    await Promise.all(Array.from({ length: 50 }, () => w.login('ann@example.test', 'wrong')));
    expect(w.checked.length).toBeLessThanOrEqual(DEFAULT_LOGIN_LIMITS.pair.refuseAfter);
  });

  it('answers and counts an unknown account as it does a wrong password', async () => {
    const w = world();
    const { refuseAfter } = DEFAULT_LOGIN_LIMITS.pair;
    const answers = [];
    for (let i = 0; i <= refuseAfter; i++) answers.push(await w.login('nobody@example.test', 'x'), await w.login('ann@example.test', 'wrong'));
    expect(answers.filter((_, i) => i % 2 === 0)).toEqual(answers.filter((_, i) => i % 2 === 1));
    expect(answers.at(-1)).toEqual({ ok: false, reason: 'throttled' });
  });

  it('slows an account tried from many sources, doubling to a ceiling, and never refuses it', async () => {
    const w = world();
    const { account, slow } = DEFAULT_LOGIN_LIMITS;
    for (let i = 0; i < account.slowAfter + 10; i++) await w.login('ANN@example.test ', 'wrong', `203.0.113.${i}`);
    expect(w.waits.slice(0, 3)).toEqual([slow.firstMs, slow.firstMs * 2, slow.firstMs * 4]);
    expect(Math.max(...w.waits)).toBe(slow.maxMs);
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.7')).toEqual({ ok: true, account: 'ann' });
    expect(w.waits.at(-1)).toBe(slow.maxMs);
  });

  it('starts the pair and the account again on success, and forgets failures as they decay', async () => {
    const w = world();
    const { refuseAfter, decayMs } = DEFAULT_LOGIN_LIMITS.pair;
    for (let i = 0; i < refuseAfter - 1; i++) await w.login('ann@example.test', 'wrong');
    expect(await w.login('ann@example.test', PASSWORD)).toMatchObject({ ok: true });
    for (let i = 0; i < refuseAfter; i++) expect(await w.login('ann@example.test', 'wrong')).toMatchObject({ reason: 'invalid' });
    expect(await w.login('ann@example.test', PASSWORD)).toMatchObject({ reason: 'throttled' });
    w.advance(2 * decayMs);
    expect(await w.login('ann@example.test', PASSWORD)).toMatchObject({ ok: true });
  });

  it('keys a source as the bridge does, by IPv4 address or IPv6 /64, with the /48 around it', () => {
    expect(sourceKeys('192.0.2.1')).toEqual({ source: '192.0.2.1', network: null });
    expect(sourceKeys('::ffff:192.0.2.1')).toEqual({ source: '192.0.2.1', network: null });
    expect(sourceKeys('[2001:DB8:1:2:3::4%eth0]')).toEqual({ source: '2001:db8:1:2::/64', network: '2001:db8:1::/48' });
    expect(sourceKeys('2001:db8::1')).toEqual({ source: '2001:db8:0:0::/64', network: '2001:db8:0::/48' });
  });

  it('slows every /64 of one /48 together', async () => {
    const w = world();
    const { network } = DEFAULT_LOGIN_LIMITS;
    for (let i = 0; i < network.slowAfter + 2; i++) await w.login(`user${i}@example.test`, 'wrong', `2001:db8:1:${i.toString(16)}::1`);
    expect(w.waits).toEqual([DEFAULT_LOGIN_LIMITS.slow.firstMs]);
  });

  it('keeps no user name or address in the store', async () => {
    const keys: string[] = [];
    const inner = new MemoryAttemptStore();
    const w = world({ store: { add: (changes, now) => (keys.push(...changes.map((c) => c.key)), inner.add(changes, now)) } });
    await w.login('ann@example.test', 'wrong', '2001:db8:1:2::3');
    expect(keys.every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
    expect(keys).toHaveLength(4);
  });
});

describe('passwordAuthenticator', () => {
  it('checks a password exactly once for a known and an unknown user, and answers both alike', async () => {
    const verified: string[] = [];
    const auth = passwordAuthenticator({
      find: async (user) => (user === 'ann@example.test' ? { account: 'ann', stored: 'hash-ann' } : null),
      verify: async (password, stored) => (verified.push(stored), stored === 'hash-ann' && password === PASSWORD),
      decoy: 'hash-decoy',
    });
    const from = { address: '192.0.2.1', connection: 'c' };
    expect(await auth.login('nobody@example.test', 'x', from)).toEqual(await auth.login('ann@example.test', 'wrong', from));
    expect(verified).toEqual(['hash-decoy', 'hash-ann']);
    expect(await auth.login('ann@example.test', PASSWORD, from)).toEqual({ ok: true, account: 'ann' });
  });
});
