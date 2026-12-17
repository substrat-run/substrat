import { beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { schema } from '../src/auth-schema.generated.js';
import { buildAuth, type Auth } from '../src/auth.js';
import type { SqlExec } from '../src/introspect.js';
import { claimsOver, findClaim } from '../src/partition-claims.js';
import { partitionedAdapter } from '../src/partitioned-adapter.js';
import { CONFIG_STATEMENTS, PARTITION_STATEMENTS } from '../src/partition-schema.js';
import { carriedBucket, hashedBucket, partitionOf } from '../src/partition-route.js';

/**
 * K-71: Better Auth, unchanged, over a shared issuer's partitions. Four partitions and a
 * configuration object, each its own SQLite, and the issuer's real flows run through them: sign-up,
 * sign-in, the session cookie, the OIDC code and refresh grants, the admin list, an email change.
 */

const ORIGIN = 'http://localhost:8877';
const COUNT = 4;
const PEOPLE = ['ada@partition.test', 'grace@partition.test', 'linus@partition.test'].map((email) => ({
  email,
  password: 'partition-pass-1',
  name: email.split('@')[0]!,
}));

function sqlOver(db: Database.Database): SqlExec {
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      if (!stmt.reader) {
        stmt.run(...(bindings as []));
        return { columnNames: [], toArray: () => [], raw: () => [][Symbol.iterator]() };
      }
      const rows = stmt.all(...(bindings as [])) as Record<string, unknown>[];
      return { columnNames: stmt.columns().map((c) => c.name), toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
}

function store(statements: readonly string[]): Database.Database {
  const db = new Database(':memory:');
  for (const stmt of statements) db.exec(stmt);
  return db;
}

const configDb = store(CONFIG_STATEMENTS);
const partitionDbs = Array.from({ length: COUNT }, () => store(PARTITION_STATEMENTS));
let auth: Auth;

function call(path: string, init?: RequestInit): Promise<Response> {
  return auth.handler(new Request(`${ORIGIN}${path}`, init) as never);
}
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
const json = { 'content-type': 'application/json' } as const;

async function partitionDbOf(email: string): Promise<Database.Database> {
  return partitionDbs[partitionOf(await hashedBucket(email), COUNT)]!;
}

async function signIn(who: { email: string; password: string }): Promise<string> {
  const res = await call('/api/auth/sign-in/email', { method: 'POST', headers: json, body: JSON.stringify(who) });
  expect(res.status).toBe(200);
  return cookieOf(res);
}

beforeAll(async () => {
  const byDb = (db: Database.Database) => drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema });
  auth = buildAuth({
    database: partitionedAdapter({
      count: COUNT,
      config: byDb(configDb),
      partition: (i) => ({ adapter: byDb(partitionDbs[i]!), claims: claimsOver(sqlOver(partitionDbs[i]!)) }),
    }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
  });
  for (const person of PEOPLE) await auth.api.signUpEmail({ body: person });
});

describe('a partitioned issuer', () => {
  it('splits the schema by object, keeping no foreign key from one into the other', () => {
    const tables = (db: Database.Database) =>
      new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    const keysTo = (db: Database.Database) =>
      [...tables(db)].flatMap((t) => (db.prepare(`PRAGMA foreign_key_list(${t})`).all() as { table: string }[]).map((k) => k.table));
    const partition = tables(partitionDbs[0]!);
    expect([...partition].sort()).toEqual(
      ['account', 'oauth_access_token', 'oauth_consent', 'oauth_refresh_token', 'partition_claim', 'session', 'user', 'verification'],
    );
    for (const table of keysTo(partitionDbs[0]!)) expect(partition).toContain(table);
    const config = tables(configDb);
    expect(config).toContain('oauth_client');
    for (const table of keysTo(configDb)) expect(partition.has(table) && table !== 'partition_claim').toBe(false);
  });

  it('places each person in the partition their email hashes to, under an id carrying it', async () => {
    for (const { email } of PEOPLE) {
      const bucket = await hashedBucket(email);
      const row = (await partitionDbOf(email)).prepare('SELECT id FROM user WHERE email = ?').get(email) as { id: string } | undefined;
      expect(row).toBeDefined();
      expect(carriedBucket(row!.id)).toBe(bucket);
      // The email's claim, kept beside the user at creation.
      expect(findClaim(sqlOver(await partitionDbOf(email)), 'email', email)).toBe(bucket);
    }
  });

  it('refuses a second sign-up with an address already held, in any case', async () => {
    await expect(
      auth.api.signUpEmail({ body: { ...PEOPLE[0]!, email: PEOPLE[0]!.email.toUpperCase() } }),
    ).rejects.toThrow();
    const users = partitionDbs.map((db) => (db.prepare('SELECT count(*) AS n FROM user').get() as { n: number }).n);
    expect(users.reduce((a, b) => a + b)).toBe(PEOPLE.length);
  });

  it('signs a person in on a session whose token carries their partition, and reads it back', async () => {
    const person = PEOPLE[1]!;
    const cookie = await signIn(person);
    const session = await call('/api/auth/get-session', { headers: { cookie } });
    expect(((await session.json()) as { user: { email: string } }).user.email).toBe(person.email);
    const rows = (await partitionDbOf(person.email)).prepare('SELECT token FROM session').all() as { token: string }[];
    expect(rows.length).toBeGreaterThan(0);
    for (const { token } of rows) expect(carriedBucket(token)).toBe(await hashedBucket(person.email));
  });

  it('issues and refreshes OAuth tokens kept beside their person, found through their claims', async () => {
    const person = PEOPLE[2]!;
    const redirect = 'https://app.partition.test/cb';
    const reg = await call('/api/auth/oauth2/register', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ client_name: 'Partition RP', redirect_uris: [redirect], token_endpoint_auth_method: 'client_secret_post' }),
    });
    const client = (await reg.json()) as { client_id: string; client_secret: string };
    // A client is configuration.
    expect(configDb.prepare('SELECT count(*) AS n FROM oauth_client WHERE client_id = ?').get(client.client_id)).toEqual({ n: 1 });

    const cookie = await signIn(person);
    const verifier = 'v'.repeat(64);
    const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    const authorize = await call(
      `/api/auth/oauth2/authorize?${new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: redirect,
        scope: 'openid email offline_access',
        state: 'st',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })}`,
      { headers: { 'sec-fetch-mode': 'navigate', cookie } },
    );
    const consent = await call('/api/auth/oauth2/consent', {
      method: 'POST',
      headers: { ...json, 'sec-fetch-mode': 'cors', cookie },
      body: JSON.stringify({ accept: true, oauth_query: (authorize.headers.get('location') ?? '').split('?')[1] }),
    });
    const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get('code') ?? '';
    const token = (form: Record<string, string>) =>
      call('/api/auth/oauth2/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...form, client_id: client.client_id, client_secret: client.client_secret }).toString(),
      });
    const first = await token({ grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier });
    expect(first.status).toBe(200);
    const issued = (await first.json()) as { refresh_token: string };

    const home = await partitionDbOf(person.email);
    const stored = home.prepare('SELECT token FROM oauth_refresh_token').get() as { token: string };
    expect(findClaim(sqlOver(partitionDbs[partitionOf(await hashedBucket(stored.token), COUNT)]!), 'oauth-token', stored.token)).toBe(
      await hashedBucket(person.email),
    );

    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: issued.refresh_token });
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as { refresh_token: string }).refresh_token).not.toBe(issued.refresh_token);
  });

  it('lists and counts people across every partition, one page at a time', async () => {
    const admin = PEOPLE[0]!;
    (await partitionDbOf(admin.email)).prepare("UPDATE user SET role = 'admin' WHERE email = ?").run(admin.email);
    const cookie = await signIn(admin);
    const page = await call('/api/auth/admin/list-users?limit=2&offset=1&sortBy=email&sortDirection=asc', { headers: { cookie } });
    expect(page.status).toBe(200);
    const body = (await page.json()) as { users: { email: string }[]; total: number };
    expect(body.total).toBe(PEOPLE.length);
    expect(body.users.map((u) => u.email)).toEqual([...PEOPLE.map((p) => p.email)].sort().slice(1, 3));
  });

  it('moves an email claim when a person changes address, freeing the one they left', async () => {
    const ctx = await auth.$context;
    const person = PEOPLE[1]!;
    const user = (await ctx.internalAdapter.findUserByEmail(person.email))!.user;
    // An address claimed for this person's partition, not the one it hashes to; then left.
    const passing = 'grace.passing@partition.test';
    const settled = 'grace.settled@partition.test';
    await ctx.internalAdapter.updateUser(user.id, { email: passing });
    expect((await ctx.internalAdapter.findUserByEmail(passing))?.user.id).toBe(user.id);
    await ctx.internalAdapter.updateUser(user.id, { email: settled });

    expect((await ctx.internalAdapter.findUserByEmail(settled))?.user.id).toBe(user.id);
    expect(await ctx.internalAdapter.findUserByEmail(passing)).toBeNull();
    // The address left behind is free: a new person signs up with it, placed where it hashes.
    await auth.api.signUpEmail({ body: { ...person, email: passing, name: 'Another' } });
    const another = (await ctx.internalAdapter.findUserByEmail(passing))!.user;
    expect(another.id).not.toBe(user.id);
    expect(carriedBucket(another.id)).toBe(await hashedBucket(passing));
  });
});
