/**
 * The trial's handler, deps and the object's logic with a real IMAP client over a socket: what a
 * session may do, the five-session and wrong-password limits, and what ending access does to an open
 * one. The object's tables are real SQLite in memory; the bridge, the router and a deployed object
 * are in `apps/tcp-bridge/test/imap-trial.test.ts`.
 */
import { createHash } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ImapHandler } from '@substrat-run/imap-server';
import { raw, serve, type TestHost } from './host.js';
import { MAX_SESSIONS, trialDeps, type TrialApi } from '../src/deps.js';
import { readSettings, SETTING, type Settings } from '../src/settings.js';
import { SqlSessions, migrateSessions } from '../src/sessions.js';
import { SqlAttemptStore, migrateAttempts } from '../src/sql-attempts.js';
import { memorySql } from './sql.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const PASSWORD = 'a-long-random-app-password';
const settingsFor = (password: string | null): Settings | null =>
  password === null
    ? null
    : readSettings({
        [SETTING.switch]: 'on',
        [SETTING.url]: 'https://app.example.test/imap-bridge',
        [SETTING.keys]: JSON.stringify([{ keyId: 'a', jwk: { kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43) } }]),
        [SETTING.user]: 'trial@example.test',
        [SETTING.hash]: sha(password),
      });

let current: Settings | null;
let trial: TrialApi;
let host: TestHost;
let logs: Record<string, unknown>[];
let claimed: string[];

function newTrial(): TrialApi {
  const sql = memorySql();
  migrateAttempts(sql);
  migrateSessions(sql);
  const attempts = new SqlAttemptStore(sql);
  const sessions = new SqlSessions(sql);
  return {
    attempts: async (changes, now) => attempts.addSync(changes, now),
    claim: async (account, connection, max, now, ttl) => {
      const ok = sessions.claim(account, connection, max, now, ttl);
      if (ok) claimed.push(connection);
      return ok;
    },
    touch: async (connection, now, ttl) => sessions.touch(connection, now, ttl),
    release: async (connection) => sessions.release(connection),
  };
}

beforeAll(async () => {
  host = await serve(() => new ImapHandler(trialDeps(() => current, trial, { watchMs: 50, log: (e) => logs.push(e) })), { sleep: true });
});
afterAll(() => host.stop());
beforeEach(() => {
  current = settingsFor(PASSWORD);
  trial = newTrial();
  logs = [];
  claimed = [];
});

const client = (pass = PASSWORD, user = 'trial@example.test') =>
  new ImapFlow({ host: '127.0.0.1', port: host.port, secure: false, doSTARTTLS: false, auth: { user, pass }, logger: false, disableCompression: true });

describe('a session', () => {
  it('reads the five messages, read-only, and the log has no password or message text', async () => {
    const c = client();
    await c.connect();
    const box = await c.mailboxOpen('INBOX');
    expect(box).toMatchObject({ exists: 5, readOnly: true });
    expect(await c.search({ seen: false })).toEqual([2, 3, 4, 5]);
    const subjects: string[] = [];
    for await (const m of c.fetch('1:*', { envelope: true })) subjects.push(m.envelope!.subject!);
    expect(subjects).toEqual(['A plain message', 'A message with HTML', 'A message with an attachment', 'Välkommen – ¡Hola! 你好', 'A large message']);
    const big = await c.download('5');
    let n = 0;
    for await (const chunk of big.content) n += chunk.length;
    expect(n).toBeGreaterThan(100_000);
    expect(await c.messageFlagsAdd('1', ['\\Flagged'])).toBe(false);
    await c.logout();
    expect(JSON.stringify(logs)).not.toContain(PASSWORD);
    expect(JSON.stringify(logs)).not.toContain('plain message');
  });

  it('is refused with a wrong password, a wrong user, or when the trial is off', async () => {
    await expect(client('nope').connect()).rejects.toThrow();
    await expect(client(PASSWORD, 'other@example.test').connect()).rejects.toThrow();
    current = null;
    await expect(client().connect()).rejects.toThrow();
  });

  it('counts wrong passwords across connections: after five checked tries, the right one waits too', async () => {
    for (let i = 0; i < 5; i++) await expect(client('nope').connect()).rejects.toThrow();
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN trial@example.test ${PASSWORD}\r\n`);
    expect(await s.until(/1 NO/)).toContain('[UNAVAILABLE] too many attempts');
    s.destroy();
  });

  it('is one of five at most: the sixth is refused with a reason, and a place given back is taken again', async () => {
    const open: ImapFlow[] = [];
    for (let i = 0; i < MAX_SESSIONS; i++) {
      const c = client();
      await c.connect();
      open.push(c);
    }
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN trial@example.test ${PASSWORD}\r\n`);
    expect(await s.until(/1 NO/)).toContain('[LIMIT] too many connections');
    s.destroy();
    await open.pop()!.logout();
    const again = client();
    await again.connect();
    await again.logout();
    for (const c of open) await c.logout();
  });
});

describe('ending access', () => {
  async function idling() {
    const s = await raw(host.port);
    await s.until(/ready/);
    s.send(`1 LOGIN trial@example.test ${PASSWORD}\r\n2 SELECT INBOX\r\n3 IDLE\r\n`);
    await s.until(/\+ idling/);
    return s;
  }

  it('changing the password hash closes a session that is waiting in IDLE, and refuses the old password', async () => {
    const s = await idling();
    await new Promise((r) => setTimeout(r, 200));
    expect(s.text()).not.toContain('BYE');
    current = settingsFor('a-new-password');
    const t0 = Date.now();
    await s.until(/\* BYE access to this account has ended/, 2000);
    await s.closed();
    expect(Date.now() - t0).toBeLessThan(1000);
    await expect(client(PASSWORD).connect()).rejects.toThrow();
    const c = client('a-new-password');
    await c.connect();
    await c.logout();
  });

  it.each([
    ['removing the hash', null],
    ['changing the user name', 'user'],
  ])('%s closes every open session', async (_n, how) => {
    const a = await idling();
    const b = await idling();
    current = how === null ? null : readSettings({ ...{ [SETTING.switch]: 'on', [SETTING.url]: 'https://app.example.test/imap-bridge', [SETTING.keys]: JSON.stringify([{ keyId: 'a', jwk: { kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43) } }]), [SETTING.hash]: sha(PASSWORD) }, [SETTING.user]: 'someone@example.test' });
    await Promise.all([a.until(/BYE access/, 2000), b.until(/BYE access/, 2000)]);
  });

  it('closes a session whose place is gone, rather than leave one open that the count does not know of', async () => {
    const s = await idling();
    await trial.release(claimed[0]!);
    await s.until(/\* BYE access to this account has ended/, 2000);
  });
});
