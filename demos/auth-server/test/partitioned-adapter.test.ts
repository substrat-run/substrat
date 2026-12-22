import { beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { schema } from '../src/auth-schema.generated.js';
import { buildAuth, type Auth } from '../src/auth.js';
import type { SqlExec } from '../src/introspect.js';
import { claimsOver, findClaim } from '../src/partition-claims.js';
import { partitionedAdapter } from '../src/partitioned-adapter.js';
import { PersonLocks } from '../src/person-locks.js';
import { CONFIG_STATEMENTS, PARTITION_STATEMENTS } from '../src/partition-schema.js';
import { carriedBucket, carryingBucket, hashedBucket, partitionOf } from '../src/partition-route.js';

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

const REDIRECT = 'https://app.partition.test/cb';
type Client = { client_id: string; client_secret: string };

async function registerClient(name: string): Promise<Client> {
  const reg = await call('/api/auth/oauth2/register', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ client_name: name, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_post' }),
  });
  return (await reg.json()) as Client;
}

/** A person signed in and consenting to a client, and the code exchanged for tokens. */
async function authorizeAndIssue(person: { email: string; password: string }, client: Client) {
  const redirect = REDIRECT;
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
  return { token, cookie, issued: (await first.json()) as { refresh_token: string } };
}

/** Better Auth over a configuration store and `partitions.length` partition stores. */
function buildIssuer(config: Database.Database, partitions: Database.Database[]): Auth {
  const locks = partitions.map(() => new PersonLocks());
  const byDb = (db: Database.Database) => drizzleAdapter(drizzle(db, { schema }), { provider: 'sqlite', schema });
  return buildAuth({
    database: partitionedAdapter({
      count: partitions.length,
      config: byDb(config),
      partition: (i) => ({ adapter: byDb(partitions[i]!), claims: claimsOver(sqlOver(partitions[i]!)), locks: locks[i]! }),
    }),
    secret: 'test-secret-000000000000000000000000',
    baseURL: ORIGIN,
    trustedOrigins: [ORIGIN],
    transport: new MockEmailTransport(),
    sender: { email: 'no-reply@send.substrat.test', name: 'Substrat Auth' },
    allowSignup: true,
    machineScopes: ['read:users'],
  });
}

beforeAll(async () => {
  auth = buildIssuer(configDb, partitionDbs);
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
      [
        'account',
        'oauth_access_token',
        'oauth_consent',
        'oauth_refresh_token',
        'partition_claim',
        'place_member',
        'scim_user',
        'session',
        'user',
        'user_activity',
        'user_client_activity',
        'verification',
      ],
    );
    for (const table of keysTo(partitionDbs[0]!)) expect(partition).toContain(table);
    const config = tables(configDb);
    // Clients, and the tokens that belong to nobody; no person and no claim.
    for (const table of ['oauth_client', 'oauth_access_token', 'oauth_refresh_token']) expect(config).toContain(table);
    for (const table of ['user', 'session', 'account', 'oauth_consent', 'user_activity', 'user_client_activity', 'place_member', 'scim_user', 'partition_claim']) {
      expect(config).not.toContain(table);
    }
    for (const table of keysTo(configDb)) expect(config).toContain(table);
  });

  it('issues a machine client a token that belongs to nobody, kept and introspected in the configuration object', async () => {
    const reg = await call('/api/auth/oauth2/register', {
      method: 'POST',
      headers: json,
      body: JSON.stringify({ client_name: 'Machine RP', redirect_uris: ['https://app.partition.test/cb'], token_endpoint_auth_method: 'client_secret_post' }),
    });
    const client = (await reg.json()) as { client_id: string; client_secret: string };
    configDb
      .prepare(`UPDATE oauth_client SET grant_types = '["client_credentials"]', client_credentials_scopes = '["read:users"]' WHERE client_id = ?`)
      .run(client.client_id);
    const form = (path: string, body: Record<string, string>) =>
      call(path, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...body, client_id: client.client_id, client_secret: client.client_secret }).toString(),
      });
    // With no resource there is no audience, so Better Auth issues an opaque token with no user.
    const issued = await form('/api/auth/oauth2/token', { grant_type: 'client_credentials' });
    expect(issued.status).toBe(200);
    const { access_token } = (await issued.json()) as { access_token: string };
    expect(configDb.prepare('SELECT count(*) AS n FROM oauth_access_token WHERE client_id = ?').get(client.client_id)).toEqual({ n: 1 });
    const introspected = await form('/api/auth/oauth2/introspect', { token: access_token, token_type_hint: 'access_token' });
    expect(introspected.status).toBe(200);
    expect(((await introspected.json()) as { active: boolean }).active).toBe(true);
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
    const client = await registerClient('Partition RP');
    const { token, issued } = await authorizeAndIssue(person, client);
    // A client is configuration.
    expect(configDb.prepare('SELECT count(*) AS n FROM oauth_client WHERE client_id = ?').get(client.client_id)).toEqual({ n: 1 });

    const home = await partitionDbOf(person.email);
    const stored = home.prepare('SELECT token FROM oauth_refresh_token WHERE client_id = ?').get(client.client_id) as { token: string };
    expect(findClaim(sqlOver(partitionDbs[partitionOf(await hashedBucket(stored.token), COUNT)]!), 'oauth-token', stored.token)).toBe(
      await hashedBucket(person.email),
    );

    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: issued.refresh_token });
    expect(refreshed.status).toBe(200);
    expect(((await refreshed.json()) as { refresh_token: string }).refresh_token).not.toBe(issued.refresh_token);
  });

  it("revokes a session's access tokens in its person's partition when they sign out", async () => {
    const person = PEOPLE[1]!;
    const client = await registerClient('Partition sign-out RP');
    const { cookie } = await authorizeAndIssue(person, client);
    const home = await partitionDbOf(person.email);
    const revoked = () => home.prepare('SELECT revoked FROM oauth_access_token WHERE client_id = ?').all(client.client_id) as { revoked: unknown }[];
    expect(revoked().map((r) => r.revoked)).toEqual([null]);

    const out = await call('/api/auth/sign-out', { method: 'POST', headers: { ...json, origin: ORIGIN, cookie }, body: '{}' });
    expect(out.status).toBe(200);
    await vi.waitFor(() => expect(revoked()[0]!.revoked).not.toBeNull());
  });

  it('deletes a client\u2019s tokens and consents in every partition with the client', async () => {
    // Two people in two partitions, so the client's rows are in more than one of them.
    const homes = await Promise.all(PEOPLE.map((p) => partitionDbOf(p.email)));
    const one = PEOPLE[0]!;
    const two = PEOPLE[homes.findIndex((db) => db !== homes[0])]!;
    expect(two).toBeDefined();
    const client = await registerClient('Deleted RP');
    await authorizeAndIssue(one, client);
    await authorizeAndIssue(two, client);
    const held = (db: Database.Database) =>
      ['oauth_access_token', 'oauth_refresh_token', 'oauth_consent'].map((t) =>
        db === configDb && t === 'oauth_consent'
          ? 0
          : (db.prepare(`SELECT count(*) AS n FROM ${t} WHERE client_id = ?`).get(client.client_id) as { n: number }).n,
      );
    for (const { email } of [one, two]) expect(held(await partitionDbOf(email))).toEqual([1, 1, 1]);
    // And the client's own token, which belongs to nobody and so is configuration.
    configDb.prepare(`UPDATE oauth_client SET grant_types = '["authorization_code","refresh_token","client_credentials"]', client_credentials_scopes = '["read:users"]' WHERE client_id = ?`).run(client.client_id);
    const machine = await call('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: client.client_id, client_secret: client.client_secret }).toString(),
    });
    expect(machine.status).toBe(200);
    expect(held(configDb).slice(0, 1)).toEqual([1]);

    // What Better Auth's `/oauth2/delete-client` asks of its database.
    const ctx = await auth.$context;
    await ctx.adapter.delete({ model: 'oauthClient', where: [{ field: 'clientId', value: client.client_id }] });

    expect(configDb.prepare('SELECT count(*) AS n FROM oauth_client WHERE client_id = ?').get(client.client_id)).toEqual({ n: 0 });
    for (const db of partitionDbs) expect(held(db)).toEqual([0, 0, 0]);
    expect(held(configDb).slice(0, 2)).toEqual([0, 0]);
  });

  it('refuses a client naming a person who does not exist, as the foreign key does on one object', async () => {
    const ctx = await auth.$context;
    const nobody = carryingBucket(0x1234, 'Nobody'.padEnd(32, '0'));
    const create = (clientId: string, userId: string) =>
      ctx.adapter.create({ model: 'oauthClient', data: { clientId, userId, redirectUris: [REDIRECT] } });
    await expect(create('of-nobody', nobody)).rejects.toThrow(/person who does not exist/);
    await expect(create('of-an-unplaced-id', 'not-an-id-of-ours')).rejects.toThrow(/person who does not exist/);
    expect(configDb.prepare("SELECT count(*) AS n FROM oauth_client WHERE client_id LIKE 'of-%'").get()).toEqual({ n: 0 });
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

  it('answers not found, not an error, for an id that carries no partition', async () => {
    const ctx = await auth.$context;
    // Better Auth's own id shape, as a pre-partition issuer or a mistyped deep link would hand it.
    const unbucketed = 'Abcdefghijklmnopqrstuvwxyz012345';
    expect(await ctx.internalAdapter.findUserById(unbucketed)).toBeNull();
    expect(await ctx.adapter.update({ model: 'user', where: [{ field: 'id', value: unbucketed }], update: { name: 'x' } })).toBeNull();
  });

  it('reserves a value once, and finds and consumes the reservation by its own unbucketed id', async () => {
    const ctx = await auth.$context;
    const reservation = { identifier: 'cooldown:reserved@partition.test', value: 'sent', expiresAt: new Date(Date.now() + 60_000) };
    // Better Auth writes the row under a deterministic id carrying no partition, and on the second
    // reservation reads it back by that id to tell "already reserved" from a failed insert.
    expect(await ctx.internalAdapter.reserveVerificationValue(reservation)).toBe(true);
    expect(await ctx.internalAdapter.reserveVerificationValue(reservation)).toBe(false);
    // Consuming it finds the latest row by identifier, then takes it by that same id.
    expect((await ctx.internalAdapter.consumeVerificationValue(reservation.identifier))?.value).toBe('sent');
    expect(await ctx.internalAdapter.reserveVerificationValue(reservation)).toBe(true);
  });

  it('gives back an email claim when the change it was taken for updates nobody', async () => {
    const ctx = await auth.$context;
    const address = 'unclaimed.after.all@partition.test';
    // A user id carrying a partition other than the one the address hashes to, and no user behind it.
    const elsewhere = ((await hashedBucket(address)) + 0x8000) & 0xffff;
    const stale = carryingBucket(elsewhere, 'Stale'.padEnd(32, '0'));
    expect(await ctx.internalAdapter.updateUser(stale, { email: address })).toBeFalsy();
    expect(findClaim(sqlOver(await partitionDbOf(address)), 'email', address)).toBeUndefined();
    // So the address is anyone's to sign up with.
    await auth.api.signUpEmail({ body: { email: address, password: 'partition-pass-1', name: 'Later' } });
    expect((await ctx.internalAdapter.findUserByEmail(address))?.user.email).toBe(address);
  });
});

describe('a partitioned issuer paging people with no order given', () => {
  it('pages in id order, so every person is shown once', async () => {
    const config = store(CONFIG_STATEMENTS);
    const partitions = [store(PARTITION_STATEMENTS), store(PARTITION_STATEMENTS)];
    // Inserted in an order that is not the id order, all in partition 0 (bucket 0000).
    const ids = ['0000_zzz', '0000_aaa', '0000_mmm'];
    for (const id of ids) {
      partitions[0]!.prepare('INSERT INTO user (id, name, email) VALUES (?, ?, ?)').run(id, id, `${id}@partition.test`);
    }
    const ctx = await buildIssuer(config, partitions).$context;
    const pages: string[] = [];
    for (let offset = 0; offset < ids.length; offset++) {
      const page = (await ctx.adapter.findMany({ model: 'user', limit: 1, offset })) as { id: string }[];
      pages.push(...page.map((u) => u.id));
    }
    expect(pages).toEqual([...ids].sort());
  });
});
