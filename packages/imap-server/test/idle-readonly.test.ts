import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IDLE_SILENCE_MS, ImapHandler, MemoryStore, type Authenticator, type ImapDeps } from '../src/index.js';
import { raw, serve, type TestHost } from './harness.js';

const auth: Authenticator = { async login(user, password) { return user === 'ann' && password === 'pw' ? { ok: true, account: 'ann' } : { ok: false, reason: 'invalid' }; } };
const enc = new TextEncoder();
const mail = new MemoryStore([{ name: 'INBOX', readOnly: true }, { name: 'Drafts' }]);
for (const [i, flags] of [[1, ['\\Seen']], [2, []], [3, ['\\Seen']], [4, []]] as const)
  mail.deliver('INBOX', enc.encode(`From: a@example.test\r\nSubject: m${i}\r\n\r\nbody ${i}\r\n`), { flags: [...flags] });

let allowed = true;
let allowedThrows = false;
let allowedHangs = false;
let clock = 0;
const seen: [string, number][] = [];
const released: string[] = [];
const deps = (over: Partial<ImapDeps> = {}): ImapDeps => ({ auth, store: () => mail, preAuthMs: 5000, ...over });

let host: TestHost;
let watched: TestHost;
let short: TestHost;
beforeAll(async () => {
  host = await serve(() => new ImapHandler(deps()), { sleep: true });
  watched = await serve(
    () =>
      new ImapHandler(
        deps({
          now: () => clock,
          idleMs: 10_000,
          sessions: { claim: async () => true, release: async (account) => void released.push(account) },
          watch: {
            everyMs: 100,
            allowed: async (account, connection) => {
              seen.push([account, connection.length]);
              if (allowedHangs) return new Promise<boolean>(() => {});
              if (allowedThrows) throw new Error('store down');
              return allowed;
            },
          },
        }),
      ),
    { sleep: true },
  );
  short = await serve(() => new ImapHandler(deps({ idleMs: 250 })), { sleep: true });
});
afterAll(async () => {
  await Promise.all([host.stop(), watched.stop(), short.stop()]);
});

async function signedIn(h: TestHost, select = true) {
  const s = await raw(h.port);
  await s.until(/ready/);
  s.send('l LOGIN ann pw\r\n');
  await s.until(/l OK/);
  if (select) {
    s.send('s SELECT INBOX\r\n');
    await s.until(/s OK/);
  }
  return s;
}

describe('IDLE', () => {
  it('waits, ends on DONE even when it arrives in two pieces across a sleep, and the next command runs', async () => {
    const s = await signedIn(host);
    expect(s.text()).toContain('IDLE');
    s.send('i IDLE\r\n');
    await s.until(/\+ idling\r\n/);
    await new Promise((r) => setTimeout(r, 150));
    expect(s.text()).not.toContain('i OK');
    s.send('DO');
    await new Promise((r) => setTimeout(r, 50));
    s.send('ne\r\nn NOOP\r\n');
    const t = await s.until(/n OK NOOP completed/);
    expect(t).toContain('i OK IDLE terminated');
    s.destroy();
  });

  it('is refused before sign-in, takes no argument, and a line that is not DONE ends it as a mistake without running that line', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('1 IDLE\r\n');
    await s.until(/1 BAD authenticate first/);
    s.send('2 LOGIN ann pw\r\n3 IDLE now\r\n4 IDLE\r\n');
    await s.until(/\+ idling/);
    expect(s.text()).toContain('3 BAD IDLE takes no arguments');
    s.send('5 NOOP\r\n6 NOOP\r\n');
    const t = await s.until(/6 OK NOOP/);
    expect(t).toContain('4 BAD IDLE ends with DONE');
    expect(t).toContain('5 BAD not run: IDLE was still open');
    expect(t).not.toContain('5 OK');
    s.destroy();
  });

  it('keeps a real client waiting and answering: it idles after opening the mailbox, and reads when it wakes', async () => {
    const c = new ImapFlow({ host: '127.0.0.1', port: host.port, secure: false, doSTARTTLS: false, auth: { user: 'ann', pass: 'pw' }, logger: false, disableCompression: true });
    await c.connect();
    expect(c.capabilities.has('IDLE')).toBe(true);
    await c.mailboxOpen('INBOX');
    await new Promise((r) => setTimeout(r, 400));
    const m = await c.fetchOne('2', { envelope: true });
    expect(m && m.envelope?.subject).toBe('m2');
    await c.logout();
  });

  it('closes a client that is silent past the limit, in IDLE or not', async () => {
    const s = await signedIn(short);
    s.send('i IDLE\r\n');
    await s.until(/\+ idling/);
    await s.until(/\* BYE timed out/);
    await s.closed();
  });

  it('has a default silence limit under the bridge’s 31 minutes and over the 29 a client re-issues in', () => {
    expect(IDLE_SILENCE_MS).toBeGreaterThan(29 * 60_000);
    expect(IDLE_SILENCE_MS).toBeLessThan(31 * 60_000);
  });
});

describe('a mailbox that is read-only', () => {
  it('answers READ-ONLY to SELECT, and a folder that is not marked answers READ-WRITE', async () => {
    const s = await signedIn(host, false);
    s.send('1 SELECT INBOX\r\n2 SELECT Drafts\r\n');
    const t = await s.until(/2 OK/);
    expect(t).toContain('1 OK [READ-ONLY] SELECT completed');
    expect(t).toContain('2 OK [READ-WRITE] SELECT completed');
    s.destroy();
  });

  it('refuses every write with a NO that says so, with a UID prefix too, and after sign-in only', async () => {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send('0 STORE 1 +FLAGS (\\Seen)\r\n');
    await s.until(/0 BAD authenticate first/);
    s.send('l LOGIN ann pw\r\ns SELECT INBOX\r\n');
    await s.until(/s OK/);
    const writes = ['STORE 1 +FLAGS (\\Deleted)', 'UID STORE 1 +FLAGS (\\Deleted)', 'EXPUNGE', 'COPY 1 Drafts', 'UID MOVE 1 Drafts', 'CREATE X', 'DELETE Drafts', 'RENAME Drafts X', 'SUBSCRIBE X', 'UNSUBSCRIBE X'];
    s.send(writes.map((w, i) => `w${i} ${w}\r\n`).join('') + 'a APPEND INBOX {2+}\r\nhi\r\nz NOOP\r\n');
    const t = await s.until(/z OK NOOP/);
    for (let i = 0; i < writes.length; i++) expect(t, writes[i]).toContain(`w${i} NO [READ-ONLY] this server does not change mail\r\n`);
    expect(t).toContain('a NO [READ-ONLY]');
    s.destroy();
  });

  it('is read-only to a real client, which knows it', async () => {
    const c = new ImapFlow({ host: '127.0.0.1', port: host.port, secure: false, doSTARTTLS: false, auth: { user: 'ann', pass: 'pw' }, logger: false, disableCompression: true });
    await c.connect();
    expect((await c.mailboxOpen('INBOX')).readOnly).toBe(true);
    expect(await c.messageFlagsAdd('1', ['\\Seen'])).toBe(false);
    await c.logout();
  });
});

describe('SEARCH as far as a client needs it to open a mailbox', () => {
  it('answers ALL, the flag keys, numbers and UID sets, joined, with sequence numbers or UIDs', async () => {
    const s = await signedIn(host);
    let n = 0;
    const ask = async (line: string) => {
      const tag = `q${++n}`;
      const before = s.text().length;
      s.send(`${tag} ${line}\r\n`);
      const t = (await s.until(new RegExp(`\\r\\n${tag} (OK|NO|BAD)[^\\r]*\\r\\n`))).slice(before);
      return { line: /^(\* SEARCH[^\r]*)\r\n/m.exec(t)?.[1] ?? null };
    };
    expect((await ask('SEARCH ALL')).line).toBe('* SEARCH 1 2 3 4');
    expect((await ask('SEARCH UNSEEN')).line).toBe('* SEARCH 2 4');
    expect((await ask('SEARCH SEEN UNDELETED')).line).toBe('* SEARCH 1 3');
    expect((await ask('SEARCH 2:3')).line).toBe('* SEARCH 2 3');
    expect((await ask('SEARCH UNSEEN UID 3:*')).line).toBe('* SEARCH 4');
    expect((await ask('UID SEARCH UID 2:*')).line).toBe('* SEARCH 2 3 4');
    expect((await ask('SEARCH CHARSET UTF-8 UNSEEN')).line).toBe('* SEARCH 2 4');
    expect((await ask('SEARCH DELETED')).line).toBe('* SEARCH');
    s.destroy();
  });

  it('refuses a key it does not know with a NO a client reads as "do it yourself", a missing one as a mistake, and needs a mailbox', async () => {
    const s = await signedIn(host);
    s.send('1 SEARCH SUBJECT hello\r\n2 SEARCH\r\n3 SEARCH UID\r\n4 SEARCH 0\r\n');
    const t = await s.until(/4 (OK|NO|BAD)/);
    expect(t).toContain('1 NO [CANNOT] the search key SUBJECT is not supported');
    expect(t).toContain('2 NO [CANNOT] SEARCH needs a key');
    expect(t).toContain('3 NO [CANNOT] UID takes a set');
    expect(t).toContain('4 NO [CANNOT] invalid sequence set');
    s.destroy();
    const n = await signedIn(host, false);
    n.send('5 SEARCH ALL\r\n');
    await n.until(/5 BAD no mailbox selected/);
    n.destroy();
  });

  it('is what a real client asks to find what is new', async () => {
    const c = new ImapFlow({ host: '127.0.0.1', port: host.port, secure: false, doSTARTTLS: false, auth: { user: 'ann', pass: 'pw' }, logger: false, disableCompression: true });
    await c.connect();
    await c.mailboxOpen('INBOX');
    expect(await c.search({ seen: false }, { uid: true })).toEqual([2, 4]);
    expect(await c.search({ all: true })).toEqual([1, 2, 3, 4]);
    await c.logout();
  });
});

describe('ending access ends the session', () => {
  it('closes an idle session within the check interval of the account being refused, and not before', async () => {
    allowed = true;
    allowedThrows = false;
    const s = await signedIn(watched);
    s.send('i IDLE\r\n');
    await s.until(/\+ idling/);
    await new Promise((r) => setTimeout(r, 350));
    expect(s.text()).not.toContain('BYE');
    expect(seen.at(-1)).toEqual(['ann', 32]);
    allowed = false;
    const t0 = Date.now();
    await s.until(/\* BYE access to this account has ended/, 2000);
    await s.closed();
    expect(Date.now() - t0).toBeLessThan(1000);
    allowed = true;
  });

  it('refuses the next command of a signed-in session once access has ended, without running it', async () => {
    const s = await signedIn(watched);
    allowed = false;
    s.send('n NOOP\r\n');
    await s.until(/\* BYE access to this account has ended/);
    expect(s.text()).not.toContain('n OK');
    await s.closed();
    allowed = true;
  });

  it('closes when the check itself fails, rather than keep a session it cannot vouch for', async () => {
    const s = await signedIn(watched);
    allowedThrows = true;
    await s.until(/\* BYE access to this account has ended/, 2000);
    allowedThrows = false;
  });

  it('counts a check that does not answer as a refusal, within half the check interval', async () => {
    const s = await signedIn(watched);
    allowedHangs = true;
    const t0 = Date.now();
    await s.until(/\* BYE access to this account has ended/, 2000);
    allowedHangs = false;
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it('holds the check at sign-in to the same limit: one that never answers refuses the login, and the place is given back', async () => {
    allowedHangs = true;
    const s = await raw(watched.port);
    await s.until(/ready/);
    const t0 = Date.now();
    released.length = 0;
    s.send('l LOGIN ann pw\r\ns SELECT INBOX\r\n');
    const t = await s.until(/\* BYE/, 2000);
    allowedHangs = false;
    expect(t).toContain('l NO [AUTHENTICATIONFAILED]');
    expect(Date.now() - t0).toBeLessThan(500);
    expect(t).not.toContain('EXISTS');
    expect(released).toContain('ann');
    await s.closed();
  });

  it('asks at sign-in too: nothing pipelined behind a LOGIN runs once access has ended', async () => {
    allowed = false;
    const s = await raw(watched.port);
    await s.until(/ready/);
    s.send('l LOGIN ann pw\r\ns SELECT INBOX\r\nf FETCH 1:* (BODY[])\r\n');
    const t = await s.until(/\* BYE/);
    allowed = true;
    expect(t).toContain('l NO [AUTHENTICATIONFAILED] access to this account has ended');
    expect(t).not.toContain('EXISTS');
    expect(t).not.toContain('FETCH');
    await s.closed();
  });

  it('keeps counting silence by the clock it is given: a quiet session is closed when the limit has passed', async () => {
    clock = 1_000_000;
    const s = await signedIn(watched);
    s.send('i IDLE\r\n');
    await s.until(/\+ idling/);
    clock += 11_000;
    await s.until(/\* BYE timed out/, 2000);
    await s.closed();
  });
});

describe('what the highest UID is', () => {
  /** A folder whose last messages are gone: `uidNext` is well past the highest UID in use. */
  class Gapped extends MemoryStore {
    override async folder(name: string) {
      const f = await super.folder(name);
      return f && { ...f, uidNext: f.uidNext + 5 };
    }
  }
  const gapped = new Gapped([{ name: 'INBOX' }, { name: 'Empty' }]);
  for (let i = 0; i < 3; i++) gapped.deliver('INBOX', enc.encode(`Subject: g${i}\r\n\r\nx\r\n`));
  let h: TestHost;
  beforeAll(async () => {
    h = await serve(() => new ImapHandler(deps({ store: () => gapped })), { sleep: true });
  });
  afterAll(() => h.stop());

  it('is what * means in a UID set, for SEARCH and for FETCH, once the last UIDs are gone', async () => {
    const s = await signedIn(h);
    s.send('1 UID SEARCH UID *\r\n2 UID SEARCH UID 100:*\r\n3 UID FETCH * (UID)\r\n4 UID FETCH 100:* (UID)\r\n5 SELECT Empty\r\n6 SEARCH ALL\r\n7 UID SEARCH UID *\r\n');
    const t = await s.until(/7 OK/);
    expect(t).toContain('* SEARCH 3\r\n1 OK');
    expect(t).toContain('* SEARCH 3\r\n2 OK');
    expect(t.match(/\* 3 FETCH \(UID 3\)/g)).toHaveLength(2);
    expect(t).toContain('* SEARCH\r\n6 OK');
    expect(t).toContain('* SEARCH\r\n7 OK');
    s.destroy();
  });
});

describe('a revoke does not wait for a long read', () => {
  /** A store that takes its time, so a burst of commands or a long FETCH lasts longer than the check interval. */
  class Slow extends MemoryStore {
    override async messages(...a: Parameters<MemoryStore['messages']>) {
      await new Promise((r) => setTimeout(r, 40));
      return super.messages(...a);
    }
  }
  const slow = new Slow([{ name: 'INBOX' }]);
  for (let i = 0; i < 250; i++) slow.deliver('INBOX', enc.encode(`Subject: s${i}\r\n\r\nbody\r\n`));
  const HUGE = 16_000_000; // more than the sockets and the host window can hold, so the revoke lands while it is still going out
  let written = 0;
  /** The handler's clock, held still while the reader drips and moved past everyMs at the revoke, so the next slice boundary asks. */
  let hugeClock = 0;
  const huge = new MemoryStore([{ name: 'INBOX' }]);
  huge.deliver('INBOX', enc.encode(`Subject: big\r\n\r\n${'x'.repeat(HUGE)}\r\n`));
  const heavy = new MemoryStore([{ name: 'INBOX' }]);
  for (let i = 0; i < 6; i++) heavy.deliver('INBOX', enc.encode(`Subject: h${i}\r\n\r\n${'x'.repeat(3_000_000)}\r\n`));
  let calls = 0;
  let allowNow = true;
  let h: TestHost;
  let big: TestHost;
  let hugeHost: TestHost;
  beforeAll(async () => {
    h = await serve(() => new ImapHandler(deps({ store: () => slow, watch: { everyMs: 60, allowed: async () => ++calls < 4 } })), { sleep: true });
    hugeHost = await serve(() => new ImapHandler(deps({ store: () => huge, now: () => hugeClock, watch: { everyMs: 60, allowed: async () => allowNow } })), { sleep: true, onWrite: (n) => (written += n) });
    big = await serve(() => new ImapHandler(deps({ store: () => heavy, watch: { everyMs: 60, allowed: async () => allowNow } })), { sleep: true });
  });
  afterAll(() => Promise.all([h.stop(), big.stop(), hugeHost.stop()]));

  it('closes in the middle of a FETCH, and in the middle of a pipelined burst, rather than at their end', async () => {
    calls = 0;
    const s = await signedIn(h);
    s.send('f FETCH 1:* (BODY[])\r\n');
    const t = await s.until(/\* BYE access to this account has ended/, 3000);
    expect(t).not.toContain('f OK');
    expect(t).not.toContain('* 250 FETCH');
    await s.closed();
    calls = 0;
    const b = await signedIn(h);
    b.send(Array.from({ length: 40 }, (_, i) => `b${i} FETCH 1 (FLAGS)\r\n`).join(''));
    const u = await b.until(/\* BYE access to this account has ended/, 3000);
    expect(u).not.toContain('b39 OK');
    await b.closed();
  });

  it('lets a reader that held back and then resumes receive no more than part of the message being written, and the connection closes with no goodbye in the literal', async () => {
    const { connect } = await import('node:net');
    calls = 0;
    allowNow = true;
    const socket = connect(big.port, '127.0.0.1');
    socket.on('error', () => {});
    let got = '';
    socket.on('data', (b) => (got += b.toString('latin1')));
    await new Promise<void>((r) => socket.once('connect', () => r()));
    socket.pause();
    socket.write('l LOGIN ann pw\r\ns SELECT INBOX\r\nf FETCH 1:* (BODY[])\r\n');
    await new Promise((r) => setTimeout(r, 400)); // the server is writing the first message into a socket nobody reads
    allowNow = false;
    await new Promise((r) => setTimeout(r, 150));
    socket.resume();
    await new Promise<void>((r) => (socket.destroyed ? r() : socket.once('close', () => r())));
    expect(got.match(/\* \d+ FETCH/g)).toHaveLength(1);
    expect(got).not.toContain('BYE'); // inside a literal it would be read as message bytes
    expect(got).not.toContain('f OK');
    expect(got.length).toBeLessThan(3_000_000);
  });

  it('stops inside one long message for a reader that takes a little at a time and never stalls', async () => {
    const { connect } = await import('node:net');
    allowNow = true;
    written = 0;
    hugeClock = 0;
    const socket = connect(hugeHost.port, '127.0.0.1');
    socket.on('error', () => {});
    let got = 0;
    let tail = '';
    socket.on('data', (b) => {
      got += b.length;
      tail = (tail + b.toString('latin1', Math.max(0, b.length - 300))).slice(-300);
    });
    await new Promise<void>((r) => socket.once('connect', () => r()));
    socket.write('l LOGIN ann pw\r\ns SELECT INBOX\r\nf FETCH 1 (BODY[])\r\n');
    // A drip: a little read, a pause, a little read; always making progress, so no single write ever waits long.
    socket.pause();
    const drip = setInterval(() => {
      socket.resume();
      setTimeout(() => socket.pause(), 3);
    }, 20);
    await vi.waitFor(() => expect(got).toBeGreaterThan(50_000), { timeout: 5000 });
    const writtenAtRevoke = written;
    allowNow = false;
    hugeClock += 1000; // the check is due now, whatever the sockets let through meanwhile
    await new Promise((r) => setTimeout(r, 200)); // past everyMs, still dripping
    clearInterval(drip);
    socket.resume(); // from here the reader takes everything the server still sends
    await new Promise<void>((r) => (socket.destroyed ? r() : socket.once('close', () => r())));
    expect(tail).not.toContain('BYE');
    expect(tail).not.toContain('f OK');
    // What the handler wrote after the revoke: the slice in progress and the one the next check stops, not the message.
    // Counted where it writes, since what the client holds also depends on how much the sockets could take in.
    expect(writtenAtRevoke).toBeLessThan(HUGE); // the revoke came while the message was still going out
    expect(written - writtenAtRevoke).toBeLessThanOrEqual(2 * 64 * 1024);
    socket.destroy();
  });
});
