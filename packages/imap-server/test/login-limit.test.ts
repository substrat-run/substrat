import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOGIN_LIMITS,
  MemoryAttemptStore,
  ceilingOf,
  checkAttemptStore,
  limitLogins,
  passwordAuthenticator,
  sourceKeys,
  type AttemptStore,
  type Authenticator,
} from '../src/index.js';

const PASSWORD = 'correct horse battery';
const { pair, source, network, account, slow } = DEFAULT_LOGIN_LIMITS;

function world<S extends AttemptStore = MemoryAttemptStore>(o: { store?: S; advanceOnSleep?: boolean; limits?: Partial<typeof DEFAULT_LOGIN_LIMITS> } = {}) {
  let clock = 1_000_000;
  const waits: number[] = [];
  const checked: string[] = [];
  const inner: Authenticator = {
    async login(user, password) {
      checked.push(user);
      if (password === 'hang') return new Promise(() => {});
      if (password === 'throw') throw new Error('the directory refused the name');
      if (password === 'slow') await new Promise((r) => setTimeout(r, 1)); // so attempts in flight overlap
      if (password !== PASSWORD) return { ok: false, reason: 'invalid' };
      if (user === 'ann@example.test') return { ok: true, account: 'ann' };
      return /^u\d+@office\.test$/.test(user) ? { ok: true, account: user } : { ok: false, reason: 'invalid' };
    },
  };
  const store = (o.store ?? new MemoryAttemptStore()) as S;
  const auth = limitLogins(inner, {
    store,
    limits: o.limits,
    now: () => clock,
    sleep: async (ms) => {
      if (ms !== pair.pollMs) waits.push(ms);
      if (o.advanceOnSleep) clock += ms;
      await new Promise((r) => setTimeout(r, 0));
    },
  });
  const login = (user: string, password: string, address = '192.0.2.1') => auth.login(user, password, { address, connection: 'c' });
  return { login, waits, checked, store, now: () => clock, advance: (ms: number) => (clock += ms) };
}

const refused = { ok: false, reason: 'throttled' };
const paused = { ok: false, reason: 'paused' };
const unavailable = { ok: false, reason: 'unavailable' };
/** A store whose process is lost after taking a place, while `lost` is set: it never gives the place back. */
function losing() {
  const inner = new MemoryAttemptStore();
  const s = {
    lost: false,
    writes: inner.writes,
    add: (changes: Parameters<AttemptStore['add']>[0], now: number) => (s.lost && changes.some((c) => c.release !== undefined) ? Promise.reject(new Error('lost')) : inner.add(changes, now)),
  };
  return s;
}
const ann = { ok: true, account: 'ann' };

describe('the login limiter', () => {
  it('refuses the pair once it holds its limit of checked failures, and admits the same account from elsewhere', async () => {
    const w = world();
    for (let i = 0; i < pair.refuseAfter; i++) expect(await w.login('ann@example.test', 'wrong')).toEqual({ ok: false, reason: 'invalid' });
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(refused);
    expect(w.checked).toHaveLength(pair.refuseAfter);
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.7')).toEqual(ann);
  });

  it('writes nothing for 1,000 refused tries', async () => {
    const w = world();
    for (let i = 0; i < pair.refuseAfter; i++) await w.login('ann@example.test', 'wrong');
    const writes = () => [...w.store.writes.values()].reduce((a, b) => a + b, 0);
    const before = writes();
    for (let i = 0; i < 1_000; i++) expect(await w.login('ann@example.test', 'wrong')).toEqual(refused);
    expect(writes()).toBe(before);
  });

  it('checks a parallel burst of wrong passwords no more than the attempts in flight plus the limit', async () => {
    const w = world();
    await Promise.all(Array.from({ length: 50 }, () => w.login('ann@example.test', 'slow')));
    expect(w.checked.length).toBeLessThanOrEqual(pair.inFlight + pair.refuseAfter);
    expect(w.checked.length).toBeLessThanOrEqual(pair.refuseAfter); // those in flight count against the room left
  });

  it('signs in nine devices of one person at once from one address', async () => {
    const w = world();
    expect(await Promise.all(Array.from({ length: 9 }, () => w.login('ann@example.test', PASSWORD)))).toEqual(Array(9).fill(ann));
  });

  it('delays and does not refuse the person when lost processes hold every place, and the waiting polls write nothing', async () => {
    expect(pair.holdMs).toBeLessThan(pair.queueMs);
    expect(slow.maxMs + pair.queueMs + pair.checkMs).toBeLessThan(15_000); // the 15 s a connection has to sign in
    const store = losing();
    const w = world<AttemptStore>({ store, advanceOnSleep: true });
    store.lost = true;
    for (let i = 0; i < pair.inFlight; i++) expect(await w.login('ann@example.test', PASSWORD)).toEqual(unavailable);
    store.lost = false;
    const writes = () => [...store.writes.values()].reduce((a, b) => a + b, 0);
    const before = writes();
    const started = w.now();
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann);
    expect(w.now() - started).toBeGreaterThanOrEqual(pair.holdMs);
    expect(writes()).toBe(before + 2); // its place and its success: none of its polls
  });

  it('refuses as paused, not as too many attempts, when no place frees within the queue time', async () => {
    const store = losing();
    const w = world<AttemptStore>({ store, advanceOnSleep: true, limits: { pair: { ...pair, holdMs: 2 * pair.queueMs } } });
    store.lost = true;
    for (let i = 0; i < pair.inFlight; i++) await w.login('ann@example.test', PASSWORD);
    store.lost = false;
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(paused);
  });

  it('gives back the place of a check that throws, and counts it on the pair', async () => {
    const w = world();
    for (let i = 0; i < pair.inFlight; i++) expect(await w.login('ann@example.test', 'throw')).toEqual(unavailable);
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann); // no place was kept
    for (let i = pair.inFlight; i < pair.refuseAfter; i++) await w.login('ann@example.test', 'throw');
    expect(await w.login('ann@example.test', 'throw')).toEqual(unavailable); // full, and refused without a check
    expect(w.checked).toHaveLength(pair.refuseAfter + 1);
  });

  it('slows no new place after an hour-long outage of the check', async () => {
    const w = world();
    for (let minute = 0; minute < 60; minute++) {
      for (let i = 0; i < 30; i++) await w.login('ann@example.test', 'throw', `203.0.113.${(minute * 30 + i) % 250}`);
      for (let i = 0; i < 30; i++) await w.login(`u${i}@office.test`, 'throw', '192.0.2.50');
      for (let i = 0; i < 30; i++) await w.login(`n${minute}-${i}@example.test`, 'throw', `2001:db8:1:${(minute * 30 + i).toString(16)}::1`);
      w.advance(60_000);
    }
    expect(w.waits).toEqual([]);
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.9')).toEqual(ann); // a new place for a guessed-at account
    expect(await w.login('u1@office.test', PASSWORD, '192.0.2.50')).toMatchObject({ ok: true }); // the office address
    expect(await w.login('ann@example.test', PASSWORD, '2001:db8:1:ffff::1')).toEqual(ann); // the /48
    expect(w.waits).toEqual([]);
  });

  it('gives the place back even when the store refuses to count the attempt', async () => {
    const inner = new MemoryAttemptStore();
    const w = world<AttemptStore>({ store: { add: (changes, now) => (changes.some((c) => c.add !== 0) ? Promise.reject(new Error('down')) : inner.add(changes, now)) }, advanceOnSleep: true });
    for (let i = 0; i < pair.inFlight; i++) expect(await w.login('ann@example.test', 'wrong')).toEqual(unavailable);
    const started = w.now();
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann);
    expect(w.now()).toBe(started); // no place was left to expire
  });

  it('answers a check that outlasts its time as unavailable, counts it, gives its place back, and never says too many attempts', async () => {
    const w = world({ limits: { pair: { ...pair, checkMs: 5, holdMs: 60_000 } } });
    expect(await Promise.all(Array.from({ length: pair.inFlight }, () => w.login('ann@example.test', 'hang')))).toEqual(Array(pair.inFlight).fill(unavailable));
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann); // no place was kept
    for (let i = pair.inFlight; i < pair.refuseAfter; i++) await w.login('ann@example.test', 'hang');
    const checked = w.checked.length;
    // A right password whose hash is slower than checkMs fills the pair, and is told the check is unavailable.
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(unavailable);
    expect(w.checked).toHaveLength(checked); // refused before its check: every one was counted
  });

  it('says too many attempts only when the checked wrong passwords alone fill the pair', async () => {
    const w = world();
    for (let i = 0; i < pair.refuseAfter - 1; i++) await w.login('ann@example.test', 'wrong');
    await w.login('ann@example.test', 'throw');
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(unavailable);
    w.advance(pair.decayMs); // the undecided one and one wrong password have decayed
    await w.login('ann@example.test', 'wrong');
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(refused);
  });

  it('answers and counts an unknown account as it does a wrong password', async () => {
    const w = world();
    const answers = [];
    for (let i = 0; i <= pair.refuseAfter; i++) answers.push(await w.login('nobody@example.test', 'x'), await w.login('ann@example.test', 'wrong'));
    expect(answers.filter((_, i) => i % 2 === 0)).toEqual(answers.filter((_, i) => i % 2 === 1));
    expect(answers.at(-1)).toEqual(refused);
  });

  it('slows an account tried from many sources, doubling to a ceiling, and never refuses it', async () => {
    const w = world();
    for (let i = 0; i < account.slowAfter + 10; i++) await w.login('ANN@example.test ', 'wrong', `203.0.113.${i}`);
    expect(w.waits.slice(0, 3)).toEqual([slow.firstMs, slow.firstMs * 2, slow.firstMs * 4]);
    expect(Math.max(...w.waits)).toBe(slow.maxMs);
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.7')).toEqual(ann);
    expect(w.waits.at(-1)).toBe(slow.maxMs);
  });

  it('gives a stranger probing an account the same delay before and after its owner signs in', async () => {
    const w = world();
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.7')).toEqual(ann); // the owner's own place, now known
    for (let i = 0; i < account.slowAfter + 10; i++) await w.login('ann@example.test', 'wrong', `203.0.113.${i}`);
    await w.login('ann@example.test', 'probe', '192.0.2.200');
    const before = w.waits.at(-1);
    const waited = w.waits.length;
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.7')).toEqual(ann);
    expect(w.waits).toHaveLength(waited); // the owner is not slowed
    await w.login('ann@example.test', 'probe', '192.0.2.201');
    expect(w.waits).toHaveLength(waited + 1);
    expect(w.waits.at(-1)).toBe(before);
  });

  it('hands no fresh tries to a stranger on the same address when the owner signs in, and forgets failures as they decay', async () => {
    const w = world();
    for (let i = 0; i < pair.refuseAfter - 1; i++) await w.login('ann@example.test', 'guess');
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann);
    expect(await w.login('ann@example.test', 'guess')).toMatchObject({ reason: 'invalid' });
    expect(await w.login('ann@example.test', 'guess')).toEqual(refused);
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(refused);
    w.advance(2 * pair.decayMs);
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann);
  });

  it('admits the right password a minute after a refusal, refused tries in that minute extending nothing', async () => {
    const w = world();
    for (let i = 0; i < pair.refuseAfter; i++) await w.login('ann@example.test', 'wrong');
    for (let s = 0; s < 5; s++) {
      w.advance(10_000);
      expect(await w.login('ann@example.test', PASSWORD)).toEqual(refused);
    }
    w.advance(10_000);
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann);
  });

  it('admits the right password tried once a minute within two minutes after a stale client retried for 30 minutes', async () => {
    const w = world();
    for (let minute = 0; minute < 30; minute++) {
      for (let c = 0; c < 5; c++) await w.login('ann@example.test', 'old');
      w.advance(60_000);
    }
    let minutes = 0;
    while ((await w.login('ann@example.test', PASSWORD)).ok !== true) {
      w.advance(60_000);
      minutes++;
    }
    expect(minutes).toBeLessThanOrEqual(2);
  });

  it('keys a source as the bridge does, by IPv4 address or IPv6 /64, with the /48 around it', () => {
    expect(sourceKeys('192.0.2.1')).toEqual({ source: '192.0.2.1', network: null });
    expect(sourceKeys('::ffff:192.0.2.1')).toEqual({ source: '192.0.2.1', network: null });
    expect(sourceKeys('[2001:DB8:1:2:3::4%eth0]')).toEqual({ source: '2001:db8:1:2::/64', network: '2001:db8:1::/48' });
    expect(sourceKeys('2001:db8::1')).toEqual({ source: '2001:db8:0:0::/64', network: '2001:db8:0::/48' });
  });

  it('slows every /64 of one /48 together', async () => {
    const w = world();
    for (let i = 0; i < network.slowAfter + 2; i++) await w.login(`user${i}@example.test`, 'wrong', `2001:db8:1:${i.toString(16)}::1`);
    expect(w.waits).toEqual([slow.firstMs]);
    w.advance(1_000); // a step of the slowing holds for a decay period, not only at the instant of the failure
    await w.login('another@example.test', 'wrong', '2001:db8:1:ffff::1');
    expect(w.waits).toEqual([slow.firstMs, slow.firstMs * 2]);
  });

  it('keeps no user name or address in the store', async () => {
    const keys: string[] = [];
    const inner = new MemoryAttemptStore();
    const w = world<AttemptStore>({ store: { add: (changes, now) => (keys.push(...changes.map((c) => c.key)), inner.add(changes, now)) } });
    await w.login('ann@example.test', 'wrong', '2001:db8:1:2::3');
    expect(keys.every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
    expect(new Set(keys).size).toBe(5); // the four, and the pair's count of checks that did not decide
  });
});

describe('what a stranger can make the store hold', () => {
  const lifetime = Math.max(
    ceilingOf(source.slowAfter) * source.decayMs,
    ceilingOf(network.slowAfter) * network.decayMs,
    ceilingOf(account.slowAfter) * account.decayMs,
    pair.refuseAfter * pair.decayMs,
  );

  it('leaves a bounded number of rows and writes for 10,000 random names from one source, and none once they expire', async () => {
    const w = world();
    for (let i = 0; i < 10_000; i++) await w.login(`n${i}@example.test`, 'x');
    const ceiling = ceilingOf(source.slowAfter);
    expect(w.store.size).toBeLessThanOrEqual(1 + 2 * ceiling);
    // Each attempt before the ceiling writes its source once, its pair twice and its account once; a refused one writes nothing.
    expect([...w.store.writes.values()].reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4 * ceiling);
    w.advance(lifetime);
    w.store.sweep(w.now(), 100_000);
    expect(w.store.size).toBe(0);
  });

  it('bounds the rows of every /64 in one /48 together; at its ceiling a new /64 is refused and a known pair gets in', async () => {
    const w = world();
    expect(await w.login('ann@example.test', PASSWORD, '2001:db8:1:ffff::1')).toEqual(ann); // known there
    for (let i = 0; i < 2_000; i++) await w.login(`n${i}@example.test`, 'x', `2001:db8:1:${i.toString(16)}::1`);
    expect(w.store.size).toBeLessThanOrEqual(2 + 3 * ceilingOf(network.slowAfter));
    const checked = w.checked.length;
    expect(await w.login('ann@example.test', PASSWORD, '2001:db8:1:fffe::1')).toEqual(paused);
    expect(w.checked).toHaveLength(checked);
    const waited = w.waits.length;
    expect(await w.login('ann@example.test', PASSWORD, '2001:db8:1:ffff::1')).toEqual(ann);
    expect(w.waits).toHaveLength(waited);
  });

  it('checks about 60 guesses an hour for one account from one source, however many connections try at once', async () => {
    const w = world();
    for (let i = 0; i < 10; i++) await w.login('ann@example.test', 'slow'); // the first five, then refused
    const checked = w.checked.length;
    for (let minute = 0; minute < 60; minute++) {
      w.advance(60_000);
      await Promise.all(Array.from({ length: 10 }, () => w.login('ann@example.test', 'slow')));
    }
    expect(w.checked.length - checked).toBeLessThanOrEqual(61);
  });

  it('checks about 60 guesses an hour in total for the unknown pairs of a /48 at its ceiling', async () => {
    const w = world();
    let n = 0;
    const guess = () => w.login(`n${n}@example.test`, 'x', `2001:db8:1:${(n++ % 60_000).toString(16)}::1`);
    for (let i = 0; i < 300; i++) await guess();
    const checked = w.checked.length;
    for (let minute = 0; minute < 60; minute++) {
      w.advance(60_000);
      for (let i = 0; i < 30; i++) await guess();
    }
    expect(w.checked.length - checked).toBeLessThanOrEqual(61);
  });

  it('refuses a target tried from a source that random names filled, even one with a row from before', async () => {
    const w = world();
    await w.login('ann@example.test', 'guess'); // a row for the pair, made before the ceiling
    for (let i = 0; i < ceilingOf(source.slowAfter); i++) await w.login(`n${i}@example.test`, 'x');
    const checked = w.checked.length;
    for (let i = 0; i < 50; i++) await w.login('ann@example.test', 'guess');
    expect(w.checked).toHaveLength(checked);
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(paused);
    expect(await w.login('ann@example.test', PASSWORD, '198.51.100.7')).toEqual(ann);
  });

  it.each([
    ['a source', (n: number) => ['192.0.2.1', `n${n}@example.test`] as const, ceilingOf(source.slowAfter), 1 + 2 * ceilingOf(source.slowAfter)],
    ['a /48', (n: number) => [`2001:db8:1:${(n % 60_000).toString(16)}::1`, `n${n}@example.test`] as const, ceilingOf(network.slowAfter), 1 + 3 * ceilingOf(network.slowAfter)],
  ])('keeps %s at its ceiling as the clock moves: no new pair 1 ms, 1 s or 5 s later, and one an hour per decay', async (_, next, ceiling, rows) => {
    const w = world();
    let n = 0;
    const stranger = () => {
      const [address, user] = next(n++);
      return w.login(user, 'x', address);
    };
    while (w.checked.length < ceiling) await stranger();
    const filled = w.checked.length;
    for (const ms of [1, 999, 4_000]) {
      w.advance(ms);
      expect(await stranger()).toEqual(paused);
    }
    expect(w.checked).toHaveLength(filled);
    for (let second = 0; second < 3_600; second++) {
      w.advance(1_000);
      await stranger();
      w.store.sweep(w.now(), 100_000); // as the app must, without waiting for another attempt
      expect(w.store.size).toBeLessThanOrEqual(rows);
    }
    expect(w.checked.length - filled).toBeLessThanOrEqual(61);
  });

  it('lets an office of 50 known users sign in at once while a stranger on the same address floods', async () => {
    const w = world();
    const office = Array.from({ length: 50 }, (_, i) => `u${i}@office.test`);
    for (const u of office) expect(await w.login(u, PASSWORD)).toMatchObject({ ok: true });
    for (let i = 0; i < 1_000; i++) await w.login(`n${i}@example.test`, 'x');
    const waited = w.waits.length;
    expect(await Promise.all(office.map((u) => w.login(u, PASSWORD)))).toEqual(office.map((u) => ({ ok: true, account: u })));
    expect(w.waits.length).toBe(waited);
    for (let i = 0; i < pair.refuseAfter; i++) await w.login(office[0]!, 'wrong');
    expect(await w.login(office[0]!, PASSWORD)).toEqual(refused);
  });

  it('slows no one in an office of 50 signing in with four devices each at once', async () => {
    const w = world();
    const office = Array.from({ length: 50 }, (_, i) => `u${i}@office.test`);
    const answers = await Promise.all(office.flatMap((u) => Array.from({ length: 4 }, () => w.login(u, PASSWORD))));
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(w.waits).toEqual([]);
  });

  it('never slows an office for a stale phone retrying with an old password for an hour', async () => {
    const w = world();
    for (let minute = 0; minute < 60; minute++) {
      for (let c = 0; c < 4; c++) await w.login('ann@example.test', 'old');
      w.advance(60_000);
    }
    const waited = w.waits.length;
    expect(await w.login('u1@office.test', PASSWORD)).toEqual({ ok: true, account: 'u1@office.test' });
    expect(w.waits).toHaveLength(waited);
  });

  it('holds a pair a parallel burst hammered at its ceiling, so it recovers in bounded time', async () => {
    const w = world();
    await Promise.all(Array.from({ length: 100 }, () => w.login('ann@example.test', 'slow')));
    w.advance(pair.decayMs);
    expect(await w.login('ann@example.test', PASSWORD)).toEqual(ann);
  });
});

describe('a store that fails, or breaks its contract', () => {
  type Rows = Awaited<ReturnType<AttemptStore['add']>>;
  const answering = (rows: (raw: Rows) => unknown): AttemptStore => {
    const inner = new MemoryAttemptStore();
    return { add: async (changes, now) => rows(await inner.add(changes, now)) as Rows };
  };

  it.each([
    ['too few rows', answering(() => [])],
    ['a negative score', answering((rows) => rows.map((r) => r && { ...r, score: -9e15 }))],
    ['a score that is not a number', answering((rows) => rows.map((r) => r && { ...r, score: Number.NaN }))],
    ['an error', { add: async () => Promise.reject(new Error('down')) } satisfies AttemptStore],
  ])('refuses as unavailable on %s, the right password included', async (_, store) => {
    const w = world<AttemptStore>({ store });
    expect(await w.login('ann@example.test', 'wrong')).toEqual({ ok: false, reason: 'unavailable' });
    expect(await w.login('ann@example.test', PASSWORD)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('refuses as unavailable when the store fails after the right password was checked', async () => {
    const inner = new MemoryAttemptStore();
    const w = world<AttemptStore>({ store: { add: (changes, now) => (changes.some((c) => c.markMs !== undefined) ? Promise.reject(new Error('down')) : inner.add(changes, now)) } });
    expect(await w.login('ann@example.test', PASSWORD)).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('holds the memory store to the contract, and refuses careless ones', async () => {
    await checkAttemptStore(() => new MemoryAttemptStore());
    const unclamped: AttemptStore = {
      async add(changes) {
        return changes.map((c) => ({ score: c.add, known: false, held: false, holds: 0 }));
      },
    };
    await expect(checkAttemptStore(() => unclamped)).rejects.toThrow(/attempt store/);
    await expect(checkAttemptStore(() => answering(() => []))).rejects.toThrow(/one row per change/);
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
    expect(await auth.login('ann@example.test', PASSWORD, from)).toEqual(ann);
  });
});
