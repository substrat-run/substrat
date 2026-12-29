import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import { adminMergeAccounts, mergeAccounts } from '../src/account-merge.js';
import { schema } from '../src/auth-schema.generated.js';
import { buildAuth } from '../src/auth.js';
import { LAST_ERASED_AT, RECORDED_SINCE, recordErasures } from '../src/erasure-mark.js';
import type { SqlExec } from '../src/introspect.js';
import { localPeople } from '../src/people.js';
import { peopleScimStore } from '../src/scim-store.js';
import { adminEraseUser } from '../src/user-erasure.js';

let db: Database.Database;
let sql: SqlExec;
const transaction = <T>(fn: () => T): T => db.transaction(fn)();

const mark = (key: string): number | null => {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key) as { value: string } | undefined;
  return row === undefined ? null : Date.parse(row.value);
};
const people = () => (db.prepare('SELECT id FROM user ORDER BY id').all() as { id: string }[]).map((r) => r.id);
const addPerson = (id: string, email = `${id}@mark.test`) =>
  db.prepare("INSERT INTO user (id, name, email, email_verified, role) VALUES (?, 'Person', ?, 1, ?)").run(id, email, id === 'boss' ? 'admin' : 'user');
/** Recorded an hour ago, so a start that begins again shows. */
const anHourAgo = () => {
  const at = Date.now() - 3_600_000;
  db.prepare('UPDATE config SET value = ? WHERE key = ?').run(new Date(at).toISOString(), RECORDED_SINCE);
  return at;
};

beforeEach(() => {
  db = new Database(':memory:');
  sql = {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
  for (const stmt of SCHEMA_STATEMENTS) db.exec(stmt);
  recordErasures(sql);
  addPerson('boss');
  addPerson('ann');
});

/** Every way this issuer deletes a person. None of them knows of the mark. */
const DOORS: Record<string, () => unknown> = {
  'the console': () => transaction(() => adminEraseUser(sql, 'ann', 'boss')),
  SCIM: () => peopleScimStore(localPeople(sql, transaction), { sql, transaction }).erase('ann'),
  'a merge of two accounts': () => transaction(() => adminMergeAccounts(sql, 'boss', 'ann', Date.now())),
  "a person's own merge": () => {
    db.prepare("UPDATE user SET email = 'bankid-0@bankid.placeholder.invalid' WHERE id = 'ann'").run();
    return transaction(() => mergeAccounts(sql, 'ann', 'boss', Date.now()));
  },
  // `github-email-plugin.ts` takes back the account it made when another flow linked the same GitHub account first.
  'an unfinished GitHub sign-up': async () => {
    const auth = buildAuth({
      database: drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema }),
      secret: 'test-secret-000000000000000000000000',
      baseURL: 'http://localhost:8877',
      trustedOrigins: ['http://localhost:8877'],
      transport: new MockEmailTransport(),
      sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    });
    await (await auth.$context).internalAdapter.deleteUser('ann');
  },
};

describe.each(Object.entries(DOORS))('a person deleted by %s', (_door, erase) => {
  it('is marked, by a time and nothing else', async () => {
    expect(mark(LAST_ERASED_AT)).toBeNull();
    const before = Date.now();
    await erase();
    expect(people()).toEqual(['boss']);
    expect(mark(LAST_ERASED_AT)).toBeGreaterThanOrEqual(before);
    expect(mark(LAST_ERASED_AT)).toBeLessThanOrEqual(Date.now());
  });

  it('stays when the mark cannot be written', async () => {
    db.exec(`CREATE TRIGGER no_mark BEFORE INSERT ON config WHEN NEW.key = '${LAST_ERASED_AT}' BEGIN SELECT RAISE(ABORT, 'no mark'); END`);
    await expect((async () => erase())()).rejects.toThrow(/no mark|nothing was changed/);
    expect(people()).toEqual(['ann', 'boss']);
  });
});

describe('an erasure that did not happen marks nothing', () => {
  it('when it is refused', () => {
    expect(transaction(() => adminEraseUser(sql, 'boss', 'boss'))).toMatchObject({ status: 409 });
    expect(mark(LAST_ERASED_AT)).toBeNull();
  });

  it('when what follows it in the transaction fails', () => {
    expect(() => transaction(() => {
      adminEraseUser(sql, 'ann', 'boss');
      expect(mark(LAST_ERASED_AT)).not.toBeNull();
      throw new Error('later');
    })).toThrow('later');
    expect(people()).toEqual(['ann', 'boss']);
    expect(mark(LAST_ERASED_AT)).toBeNull();
  });
});

describe('across builds', () => {
  it('goes on from the same time at the next start', () => {
    const since = anHourAgo();
    recordErasures(sql);
    expect(mark(RECORDED_SINCE)).toBe(since);
  });

  it.each(['DROP TRIGGER', 'CREATE TRIGGER', 'INSERT INTO config'])('claims no record where the set-up stops at %s, until a start completes it', (step) => {
    db.exec('DROP TRIGGER user_erased_mark');
    const stops: SqlExec = {
      exec(query, ...bindings) {
        if (query.startsWith(step)) throw new Error('stopped');
        return sql.exec(query, ...bindings);
      },
    };
    expect(() => recordErasures(stops)).toThrow('stopped');
    expect(mark(RECORDED_SINCE)).toBeNull();
    recordErasures(sql);
    expect(mark(RECORDED_SINCE)).not.toBeNull();
  });

  // No door knows of the mark, so a door run without a start of this build is an older build's.
  it('holds a person an older build deleted, after a stay on it', async () => {
    const since = anHourAgo();
    const older = Date.now();
    await DOORS['the console']!();
    recordErasures(sql);
    expect(mark(RECORDED_SINCE)).toBe(since);
    expect(mark(LAST_ERASED_AT)).toBeGreaterThanOrEqual(older);
  });

  it.each([
    ['built `user` anew', 'CREATE TABLE user_new AS SELECT * FROM user; DROP TABLE user; ALTER TABLE user_new RENAME TO user;'],
    ['set the old `user` aside', 'ALTER TABLE user RENAME TO user_old; CREATE TABLE user AS SELECT * FROM user_old;'],
    ['dropped the trigger', 'DROP TRIGGER user_erased_mark;'],
  ])('starts over when another build %s, and records again', (_what, ddl) => {
    const since = anHourAgo();
    db.pragma('foreign_keys = OFF');
    db.exec(ddl);
    db.exec("DELETE FROM user WHERE id = 'ann'");
    expect(mark(LAST_ERASED_AT)).toBeNull();
    recordErasures(sql);
    expect(mark(RECORDED_SINCE)).toBeGreaterThan(since);
    db.exec("DELETE FROM user WHERE id = 'boss'");
    expect(mark(LAST_ERASED_AT)).not.toBeNull();
  });
});
