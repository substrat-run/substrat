import { describe, expect, it } from 'vitest';
import { checkAttemptStore } from '@substrat-run/imap-server';
import { MESSAGE_LIMIT, messages, trialMailbox } from '../src/mailbox.js';
import { accountOf, readSettings, SETTING } from '../src/settings.js';
import { SqlAttemptStore, migrateAttempts } from '../src/sql-attempts.js';
import { memorySql } from './sql.js';

const KEY = { keyId: 'node-a', jwk: { kty: 'OKP', crv: 'Ed25519', x: 'A'.repeat(43) } };
const ALL = {
  [SETTING.switch]: 'on',
  [SETTING.url]: 'https://app.example.test/imap-bridge',
  [SETTING.keys]: JSON.stringify([KEY]),
  [SETTING.user]: 'trial@example.test',
  [SETTING.hash]: 'ab'.repeat(32),
};

describe('settings', () => {
  it('are read when every one is there', () => {
    expect(readSettings(ALL)).toMatchObject({ url: ALL.IMAP_URL, path: '/imap-bridge', user: 'trial@example.test', hash: 'ab'.repeat(32), keys: [{ keyId: 'node-a' }] });
  });

  it('takes plain http to this machine, which is how the tests run', () => {
    expect(readSettings({ ...ALL, IMAP_URL: 'http://127.0.0.1:8787/x' })).not.toBeNull();
  });

  it.each(Object.keys(ALL))('leave the trial off when %s is missing, empty or blank', (name) => {
    expect(readSettings({ ...ALL, [name]: undefined })).toBeNull();
    expect(readSettings({ ...ALL, [name]: '' })).toBeNull();
    expect(readSettings({ ...ALL, [name]: '  ' })).toBeNull();
  });

  it.each([
    ['a switch that is not on', { IMAP_TRIAL: 'yes' }],
    ['a URL that is not a URL', { IMAP_URL: 'imap-bridge' }],
    ['a URL with no path', { IMAP_URL: 'https://app.example.test/' }],
    ['a URL with a query', { IMAP_URL: 'https://app.example.test/x?a=1' }],
    ['a URL that is plain http to another machine', { IMAP_URL: 'http://app.example.test/x' }],
    ['a URL that is not http', { IMAP_URL: 'ftp://app.example.test/x' }],
    ['keys that are not JSON', { IMAP_BRIDGE_KEYS: 'nope' }],
    ['no keys', { IMAP_BRIDGE_KEYS: '[]' }],
    ['a key of another kind', { IMAP_BRIDGE_KEYS: JSON.stringify([{ keyId: 'a', jwk: { kty: 'RSA', n: 'x' } }]) }],
    ['a key with no id', { IMAP_BRIDGE_KEYS: JSON.stringify([{ jwk: KEY.jwk }]) }],
    ['a user name with a space', { IMAP_ACCOUNT: 'a b' }],
    ['a user name with the separator', { IMAP_ACCOUNT: 'a#b' }],
    ['a hash that is short', { IMAP_PASSWORD_SHA256: 'ab' }],
    ['a hash that is not hex', { IMAP_PASSWORD_SHA256: 'zz'.repeat(32) }],
  ])('leave the trial off for %s', (_name, over) => {
    expect(readSettings({ ...ALL, ...over })).toBeNull();
  });

  it('name the session by the user and the start of the hash, so a changed hash is a different account', () => {
    const a = accountOf(readSettings(ALL)!);
    expect(a).toBe(`trial@example.test#${'ab'.repeat(6)}`);
    expect(accountOf(readSettings({ ...ALL, IMAP_PASSWORD_SHA256: 'cd'.repeat(32) })!)).not.toBe(a);
    expect(accountOf(readSettings({ ...ALL, IMAP_PASSWORD_SHA256: 'AB'.repeat(32) })!)).toBe(a);
  });
});

describe('the mailbox', () => {
  it('holds five messages, one seen, none over the limit, each the same every time', async () => {
    const list = messages();
    expect(list).toHaveLength(5);
    expect(list.map((m) => m.seen)).toEqual([true, false, false, false, false]);
    const sizes = list.map((m) => new TextEncoder().encode(m.raw).byteLength);
    expect(Math.max(...sizes)).toBeLessThan(MESSAGE_LIMIT);
    expect(Math.max(...sizes)).toBeGreaterThan(MESSAGE_LIMIT * 0.9);
    expect(messages().map((m) => m.raw)).toEqual(list.map((m) => m.raw));
    const store = trialMailbox();
    const inbox = (await store.folder('INBOX'))!;
    expect(inbox).toMatchObject({ exists: 5, unseen: 4, readOnly: true, uidNext: 6 });
    expect((await store.folders()).map((f) => f.name)).toEqual(['INBOX']);
  });
});

describe('the attempt store in SQLite', () => {
  it('keeps the contract the login limits hold every store to', async () => {
    await checkAttemptStore(() => {
      const sql = memorySql();
      migrateAttempts(sql);
      return new SqlAttemptStore(sql);
    });
  });

  it('forgets a row that has run out without another attempt on its key, a bounded number at a time', async () => {
    const sql = memorySql();
    migrateAttempts(sql);
    const store = new SqlAttemptStore(sql);
    const T = 1_000_000;
    for (let i = 0; i < 5; i++) await store.add([{ key: `k${i}`, add: 1, decayMs: 1000, ceiling: 5, create: true }], T);
    expect(store.sweep(T + 500)).toBe(0);
    expect(store.sweep(T + 1001, 2)).toBe(2);
    expect(store.sweep(T + 1001)).toBe(3);
    expect(store.any()).toBe(false);
  });
});
