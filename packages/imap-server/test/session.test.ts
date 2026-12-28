import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PRE_AUTH_MS, ImapHandler, MAX_FAILURES, MemoryStore, accountTopic, type Authenticator, type Connection, type ImapDeps, type ImapState, type SessionRegistry } from '../src/index.js';
import { raw, serve, type TestHost } from './harness.js';

const PASSWORD = 'correct horse battery';
let attempts: { user: string; address: string }[] = [];
let calls = 0;
const auth: Authenticator = {
  async login(user, password, from) {
    calls++;
    attempts.push({ user, address: from.address });
    if (user === 'locked') return { ok: false, reason: 'throttled' };
    if (user === 'newcomer') return { ok: false, reason: 'paused' };
    return user === 'ann@example.test' && password === PASSWORD ? { ok: true, account: 'ann' } : { ok: false, reason: 'invalid' };
  },
};
const mail = new MemoryStore([
  { name: 'INBOX', exists: 3, unseen: 2, firstUnseen: 2, uidNext: 4, uidValidity: 77 },
  { name: 'Sent', specialUse: '\\Sent' },
  { name: 'Skräp' },
  { name: 'Projects' },
  { name: 'Projects/Alpha' },
  { name: 'Hidden', subscribed: false },
]);
const logs: Record<string, unknown>[] = [];
const deps = (over: Partial<ImapDeps> = {}): ImapDeps => ({ auth, store: () => mail, log: (e) => logs.push(e), ...over });

let host: TestHost;
beforeAll(async () => {
  host = await serve(() => new ImapHandler(deps({ preAuthMs: 5000 })), { sleep: true });
});
afterAll(() => host.stop());

const client = (password = PASSWORD) =>
  new ImapFlow({ host: '127.0.0.1', port: host.port, secure: false, doSTARTTLS: false, auth: { user: 'ann@example.test', pass: password }, logger: false, disableCompression: true });

describe('a real client', () => {
  it('signs in, lists folders with their roles, reads status, opens one and logs out', async () => {
    const c = client();
    await c.connect();
    const boxes = await c.list();
    expect(boxes.map((b) => b.path).sort()).toEqual(['Hidden', 'INBOX', 'Projects', 'Projects/Alpha', 'Sent', 'Skräp']);
    expect(boxes.find((b) => b.path === 'Sent')?.specialUse).toBe('\\Sent');
    expect(boxes.find((b) => b.path === 'Projects')?.flags.has('\\HasChildren')).toBe(true);
    expect(await c.status('INBOX', { messages: true, unseen: true, uidNext: true, uidValidity: true })).toMatchObject({
      messages: 3,
      unseen: 2,
      uidNext: 4,
      uidValidity: 77n,
    });
    const box = await c.mailboxOpen('Skräp');
    expect(box).toMatchObject({ path: 'Skräp', exists: 0 });
    await c.mailboxClose();
    expect(await c.mailboxOpen('INBOX', { readOnly: true })).toMatchObject({ exists: 3, readOnly: true, uidValidity: 77n });
    await c.logout();
    expect(logs).toContainEqual(expect.objectContaining({ event: 'login', outcome: 'ok' }));
  });

  it('is refused with a wrong password, and the log has no password in it', async () => {
    await expect(client('nope').connect()).rejects.toThrow();
    expect(JSON.stringify(logs)).not.toContain('nope');
    expect(JSON.stringify(logs)).not.toContain('127.0.0.1');
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
  });

  it('was a handler rebuilt between events, as a sleeping host does', () => {
    expect(host.made()).toBeGreaterThan(5);
  });
});

describe('protocol edges', () => {
  it('answers CAPABILITY, ID and NAMESPACE, and refuses what it does not do', async () => {
    const s = await raw(host.port);
    await s.until(/\* OK \[CAPABILITY IMAP4rev1 .*\] substrat IMAP ready\r\n/);
    s.send('1 ID ("name" "x")\r\n2 NOOP\r\n3 CAPABILITY\r\n');
    const t = await s.until(/3 OK CAPABILITY completed/);
    expect(t).toContain('* ID ("name" "substrat-imap")');
    expect(t).toContain('2 OK NOOP completed');
    s.send('4 NAMESPACE\r\n5 FETCH 1 FLAGS\r\n6 LOGIN ann@example.test "' + PASSWORD + '"\r\n7 NAMESPACE\r\n8 NOSUCH\r\n9 LOGIN a b\r\n');
    const u = await s.until(/9 BAD/);
    expect(u).toContain('4 BAD authenticate first');
    expect(u).toContain('5 BAD authenticate first');
    expect(u).toMatch(/6 OK \[CAPABILITY .*\] LOGIN completed/);
    expect(u).toContain('* NAMESPACE (("" "/")) NIL NIL\r\n7 OK');
    expect(u).toContain('8 BAD unknown or unsupported command');
    expect(u).toContain('9 BAD already authenticated');
    s.destroy();
  });

  it('takes a user name and a password as literals, and keeps them apart', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 LOGIN {16}\r\n');
    await s.until(/\+ Ready/);
    s.send('ann@example.test {21}\r\n');
    await s.until(/\+ Ready.*\+ Ready/s);
    s.send(`${PASSWORD}\r\n`);
    expect(await s.until(/1 OK/)).toContain('LOGIN completed');
    s.destroy();
  });

  it('selects, reports what a failed SELECT leaves, and unselects', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n2 select inbox\r\n3 SELECT Nowhere\r\n4 UNSELECT\r\n5 CLOSE\r\n6 STATUS inbox (MESSAGES UIDNEXT)\r\n7 STATUS INBOX (BOGUS)\r\n`);
    const t = await s.until(/7 BAD/);
    expect(t).toContain('* 3 EXISTS');
    expect(t).toContain('* OK [UNSEEN 2]');
    expect(t).toContain('* OK [UIDVALIDITY 77]');
    expect(t).toContain('2 OK [READ-WRITE] SELECT completed');
    expect(t).toContain('3 NO [NONEXISTENT]');
    expect(t).toContain('4 BAD no mailbox selected');
    expect(t).toContain('5 BAD no mailbox selected');
    expect(t).toContain('* STATUS "INBOX" (MESSAGES 3 UIDNEXT 4)');
    s.destroy();
  });

  it.each([
    ['*', ['Hidden', 'INBOX', 'Projects', 'Projects/Alpha', 'Sent', 'Skr&AOQ-p']],
    ['%', ['Hidden', 'INBOX', 'Projects', 'Sent', 'Skr&AOQ-p']],
    ['Projects/%', ['Projects/Alpha']],
    ['Skr&AOQ-*', ['Skr&AOQ-p']],
    ['inbox', []],
  ])('LIST "" %s', async (pattern, want) => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n2 LIST "" "${pattern}"\r\n3 LSUB "" "*"\r\n4 LIST "" ""\r\n`);
    const t = await s.until(/4 OK/);
    const listed = [...t.matchAll(/\* LIST \([^)]*\) "\/" "(.+)"\r\n/g)].map((m) => m[1]!).sort();
    expect(listed).toEqual(want.map((n) => n).sort());
    expect(t).toMatch(/\* LSUB .*"INBOX"/);
    expect(t).not.toContain('"Hidden"\r\n3 OK'); // unsubscribed folders stay out of LSUB
    expect(t).toContain('* LIST (\\Noselect) "/" ""');
    s.destroy();
  });
});

describe('limits from the open internet', () => {
  it('closes a connection that does not sign in in time, with a goodbye', async () => {
    const h = await serve(() => new ImapHandler(deps({ preAuthMs: 150 })), { sleep: true });
    const s = await raw(h.port);
    await s.until(/ready/);
    await s.until(/\* BYE timed out/);
    await s.closed();
    await h.stop();
  });

  it('closes after too many failures, and at once on a throttled or a paused answer, telling the two apart', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    for (let i = 1; i <= MAX_FAILURES; i++) s.send(`${i} LOGIN ann@example.test wrong\r\n`);
    await s.until(/\* BYE too many failures/);
    await s.closed();
    const t = await raw(host.port);
    await t.until(/ready/);
    t.send('1 LOGIN locked x\r\n');
    expect(await t.until(/\* BYE/)).toContain('1 NO [UNAVAILABLE] too many attempts, try again later');
    await t.closed();
    const u = await raw(host.port);
    await u.until(/ready/);
    u.send('1 LOGIN newcomer x\r\n');
    const said = await u.until(/\* BYE/);
    expect(said).toContain('1 NO [UNAVAILABLE] sign-in from this network is paused, try again later');
    expect(said).not.toContain('too many');
    await u.closed();
  });

  it('closes on a line too long for a stranger, before the line ends', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 LOGIN ' + 'x'.repeat(3000));
    await s.until(/\* BYE line too long/);
    await s.closed();
  });

  it('answers a literal too big for a stranger with NO [TOOBIG] and keeps the connection', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 LOGIN {5000}\r\n2 NOOP\r\n');
    const t = await s.until(/2 OK/);
    expect(t).toContain('1 NO [TOOBIG]');
    expect(t).not.toContain('+ Ready');
    s.destroy();
  });

  it('closes on an announced literal that will not fit, when the client does not wait', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 LOGIN {5000+}\r\n');
    await s.until(/\* BYE literal too large/);
    await s.closed();
  });

  it('keeps no partial command across a sleep unless it holds one', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 LOGIN ann@exam');
    await new Promise((r) => setTimeout(r, 50));
    s.send(`ple.test "${PASSWORD}"\r\n`);
    await s.until(/1 OK/);
    s.destroy();
  });

  it('refuses a stream whose TLS nobody ended', async () => {
    const h = await serve(() => new ImapHandler(deps()), { tlsEnded: false });
    const s = await raw(h.port);
    await s.closed();
    expect(s.text()).toBe('');
    await h.stop();
  });
});

describe('what a client pipelines behind a close, and the cost of what it asks', () => {
  it('runs no further LOGIN once the failure cap has closed the session', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    calls = 0;
    s.send(Array.from({ length: 50 }, (_, i) => `${i + 1} LOGIN ann@example.test wrong\r\n`).join(''));
    await s.closed();
    expect(calls).toBe(MAX_FAILURES);
  });

  it('runs no LOGIN after a throttled answer', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    calls = 0;
    s.send(Array.from({ length: 50 }, (_, i) => `${i + 1} LOGIN locked x\r\n`).join(''));
    await s.closed();
    expect(calls).toBe(1);
  });

  it('runs nothing after LOGOUT in the same write', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    calls = 0;
    s.send('1 LOGOUT\r\n2 LOGIN ann@example.test "' + PASSWORD + '"\r\n');
    await s.closed();
    expect(calls).toBe(0);
  });

  it('answers UID before a command that takes none with BAD, and runs nothing', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n2 UID SELECT INBOX\r\n3 UID LIST "" "*"\r\n4 UID\r\n5 NOOP\r\n`);
    const t = await s.until(/5 OK/);
    expect(t).toContain('2 BAD UID does not go with SELECT');
    expect(t).toContain('3 BAD UID does not go with LIST');
    expect(t).toContain('4 BAD');
    expect(t).not.toContain('EXISTS');
    s.destroy();
  });

  it('refuses a LIST pattern with more wildcards than a client can mean', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n2 LIST "" "${'a*'.repeat(17)}"\r\n3 LIST "" "${'a*'.repeat(16)}"\r\n`);
    const t = await s.until(/3 OK/);
    expect(t).toContain('2 BAD pattern too complex');
    s.destroy();
  });

  it('closes an idle signed-in connection when asked to', async () => {
    const h = await serve(() => new ImapHandler(deps({ idleMs: 150 })), { sleep: true });
    const s = await raw(h.port);
    await s.until(/ready/);
    s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n`);
    await s.until(/1 OK/);
    await s.until(/\* BYE timed out/);
    await s.closed();
    await h.stop();
  });
});

describe('the limits a signed-in or unsigned client meets, each held by a test', () => {
  const lit = (n: number) => 'x'.repeat(n);

  it('closes an unsigned command whose lines and literals add up past what a login needs', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    // Five literals of 1 KiB with 1.5 KiB lines between: each within its limit, the command over 8 KiB.
    let cmd = `1 X ${lit(1500)} {1024+}\r\n${lit(1024)}`;
    for (let i = 0; i < 4; i++) cmd += ` ${lit(1500)} {1024+}\r\n${lit(1024)}`;
    s.send(cmd + '\r\n');
    await s.until(/\* BYE command too large/);
    await s.closed();
  });

  it('closes a command with more literals than a client needs', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 X ' + '{1+}\r\na '.repeat(9) + '\r\n');
    await s.until(/\* BYE too many literals/);
    await s.closed();
  });

  it('closes a signed-in line over 64 KiB, and takes one just under', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n`);
    await s.until(/1 OK/);
    s.send(`2 NOOP ${lit(60000)}\r\n`);
    await s.until(/2 OK/);
    s.send(`3 NOOP ${lit(70000)}\r\n`);
    await s.until(/\* BYE line too long/);
    await s.closed();
  });

  it('refuses a literal that is more than a name or a search string, even signed in', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n2 SELECT {9000}\r\n3 NOOP\r\n`);
    const t = await s.until(/3 OK/);
    expect(t).toContain('2 NO [TOOBIG]');
    s.send('4 SELECT {9000+}\r\n');
    await s.until(/\* BYE literal too large/);
    await s.closed();
  });
});

describe('limits before sign-in', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('closes a client trickling a command on time: bytes received do not renew the window', async () => {
    const h = await serve(() => new ImapHandler(deps({ preAuthMs: 300 })), { sleep: true });
    const s = await raw(h.port);
    await s.until(/ready/);
    const opened = Date.now();
    const trickle = setInterval(() => s.send('x'), 40);
    await s.until(/\* BYE timed out/);
    clearInterval(trickle);
    await s.closed();
    expect(Date.now() - opened).toBeLessThan(1000);
    await h.stop();
  });

  it('closes a client that announces a literal and never sends it all', async () => {
    const h = await serve(() => new ImapHandler(deps({ preAuthMs: 300 })), { sleep: true });
    const s = await raw(h.port);
    await s.until(/ready/);
    s.send('1 LOGIN {20}\r\n');
    await s.until(/\+ Ready/);
    s.send('ann@');
    await s.until(/\* BYE timed out/);
    await s.closed();
    await h.stop();
  });

  function fake(over: Partial<Connection<ImapState>> = {}) {
    const written: string[] = [];
    let state: ImapState = { phase: 'notauth', failures: 0 };
    const c: Connection<ImapState> = {
      id: 'c1',
      serverName: 'test',
      client: { address: '192.0.2.1', port: 1, vouchedBy: 'socket' },
      tlsEnded: true,
      get state() {
        return state;
      },
      save: (next) => void (state = next),
      write: async (d) => void written.push(String(d)),
      close: () => {},
      deadline: () => {},
      hold: () => {},
      release: () => {},
      subscribe: async () => {},
      unsubscribe: async () => {},
      ...over,
    };
    return { c, written: () => written.join('') };
  }
  const signIn = new TextEncoder().encode(`1 LOGIN ann@example.test "${PASSWORD}"\r\n`);

  it('answers an authenticator that throws with a tagged NO [UNAVAILABLE], and signs no one in', async () => {
    const f = fake();
    const handler = new ImapHandler(deps({ auth: { login: () => Promise.reject(new Error('store down')) } }));
    await handler.data(f.c, signIn);
    expect(f.written()).toContain('1 NO [UNAVAILABLE]');
    expect(f.c.state.phase).toBe('logout');
  });

  it('gives the session claim back when subscribing after it fails', async () => {
    const released: string[] = [];
    const sessions: SessionRegistry = { claim: async () => true, release: async (a, id) => void released.push(`${a}/${id}`) };
    const f = fake({ subscribe: () => Promise.reject(new Error('gone')) });
    await new ImapHandler(deps({ sessions })).data(f.c, signIn);
    expect(released).toEqual(['ann/c1']);
    expect(f.written()).toContain('1 NO [UNAVAILABLE]');
    expect(f.c.state.phase).toBe('logout');
  });

  it('gives a connection 15 s to sign in by default, and tells the host once it has', async () => {
    const deadlines: (number | null)[] = [];
    let signedIn = 0;
    let state: ImapState = { phase: 'notauth', failures: 0 };
    const c: Connection<ImapState> = {
      id: 'c1',
      serverName: 'test',
      client: { address: '192.0.2.1', port: 1, vouchedBy: 'socket' },
      tlsEnded: true,
      get state() {
        return state;
      },
      save: (next) => void (state = next),
      write: async () => {},
      close: () => {},
      deadline: (ms) => void deadlines.push(ms),
      hold: () => {},
      release: () => {},
      subscribe: async () => {},
      unsubscribe: async () => {},
      signedIn: () => void signedIn++,
    };
    const handler = new ImapHandler(deps());
    await handler.open(c);
    expect(deadlines).toEqual([DEFAULT_PRE_AUTH_MS]);
    expect(DEFAULT_PRE_AUTH_MS).toBe(15_000);
    await handler.data(c, new TextEncoder().encode('1 LOGIN ann@example.test wrong\r\n'));
    expect(signedIn).toBe(0); // never before a sign-in is accepted
    await handler.data(c, new TextEncoder().encode(`2 LOGIN ann@example.test "${PASSWORD}"\r\n3 NOOP\r\n`));
    expect(signedIn).toBe(1);
  });

  it('gives the session claim back once when the host reports a signed-in connection closed, and only then', async () => {
    const released: string[] = [];
    const sessions: SessionRegistry = { claim: async () => true, release: async (a, id) => void released.push(`${a}/${id}`) };
    const handler = new ImapHandler(deps({ sessions }));
    const stranger = fake();
    await handler.closed(stranger.c, 'peer'); // never signed in: nothing claimed
    const dropped = fake();
    await handler.data(dropped.c, signIn);
    await handler.closed(dropped.c, 'peer');
    expect(released).toEqual(['ann/c1']);
    const leaving = fake();
    await handler.data(leaving.c, signIn);
    await handler.data(leaving.c, new TextEncoder().encode('2 LOGOUT\r\n'));
    await handler.closed(leaving.c, 'logout'); // released when the handler closed it, not again
    expect(released).toEqual(['ann/c1', 'ann/c1']);
  });

  it('caps the connections one account holds signed in, and frees a place when one ends', async () => {
    const held = new Map<string, Set<string>>();
    const sessions: SessionRegistry = {
      async claim(account, connection, max) {
        const set = held.get(account) ?? new Set();
        if (set.size >= max) return false;
        held.set(account, set.add(connection));
        return true;
      },
      async release(account, connection) {
        held.get(account)?.delete(connection);
      },
    };
    const h = await serve(() => new ImapHandler(deps({ sessions, maxSessionsPerAccount: 2 })), { sleep: true });
    const signIn = async () => {
      const s = await raw(h.port);
      await s.until(/ready/);
      s.send(`1 LOGIN ann@example.test "${PASSWORD}"\r\n`);
      return { s, answer: await s.until(/1 (OK|NO)/) };
    };
    const [a, b] = [await signIn(), await signIn()];
    expect(a.answer + b.answer).not.toContain('NO');
    const c = await signIn();
    expect(await c.s.until(/\* BYE/)).toContain('1 NO [LIMIT]');
    await c.s.closed();
    a.s.send('2 LOGOUT\r\n');
    await a.s.closed();
    await sleep(10);
    expect((await signIn()).answer).toMatch(/1 OK/);
    expect(held.get('ann')?.size).toBe(2);
    expect(accountTopic('ann')).toBe('imap-account/ann');
    await h.stop();
  });
});
