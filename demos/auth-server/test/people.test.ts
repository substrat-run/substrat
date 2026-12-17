import { beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { schema } from '../src/auth-schema.generated.js';
import { buildAuth, type Auth } from '../src/auth.js';
import type { SqlExec } from '../src/introspect.js';
import { managementApiApp } from '../src/management-api.js';
import { claimsOver, findClaim } from '../src/partition-claims.js';
import { partitionedAdapter } from '../src/partitioned-adapter.js';
import { carriedBucket, carryingBucket, hashedBucket, partitionOf } from '../src/partition-route.js';
import { peopleScimStore, ScimConflict } from '../src/scim-store.js';
import { CONFIG_STATEMENTS, PARTITION_STATEMENTS } from '../src/partition-schema.js';
import { forgetThenRemove, localPeople, partitionedPeople, type People } from '../src/people.js';
import { runPersonOp } from '../src/person-ops.js';
import { placeReport, scopeId } from '@substrat-run/contracts';
import { applyReport, placesWhere, registerPlace } from '../src/places.js';
import { adminErasePerson } from '../src/user-erasure.js';
import { adminMergeAccountsAcross, mergeAccountsAcross } from '../src/account-merge.js';
import { bankidPlaceholderAddress } from '../src/placeholder-address.js';
import { normalizePersonalNumber } from '../src/personal-number.js';
import { BANKID_SCHEMA, scimApp } from '../src/scim.js';
import { signInLoggerFor } from '../src/sign-in-log.js';

/**
 * K-71: the issuer's own reads and writes of a person, where the person is. A configuration store
 * and four partition stores; the sign-in log stays in the configuration, a person's login and
 * per-application activity go to their partition, and the Management API reads them back there.
 */

const ORIGIN = 'http://localhost:8877';
const COUNT = 4;
const PERSON = { email: 'ada@people.test', password: 'people-pass-1', name: 'Ada' };
const MACHINE = 'people-m2m';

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
const people = partitionedPeople(COUNT, (i) => ({
  run: async (op, args) => runPersonOp(sqlOver(partitionDbs[i]!), op, args),
  claims: claimsOver(sqlOver(partitionDbs[i]!)),
}));
let auth: Auth;

const homeOf = async (email: string) => partitionDbs[partitionOf(await hashedBucket(email), COUNT)]!;
const call = (path: string, init?: RequestInit) => auth.handler(new Request(`${ORIGIN}${path}`, init) as never);
const json = { 'content-type': 'application/json' } as const;

/** The Management API over the configuration store and `people`, for a machine client holding `read:users`. */
function management(path: string): Promise<Response> {
  const app = managementApiApp({
    sql: sqlOver(configDb),
    people,
    verify: async () => ({ azp: MACHINE, sub: MACHINE, scope: 'read:users' }),
    machineScopes: () => ['read:users'],
  });
  return Promise.resolve(app.request(`${ORIGIN}/api/v2${path}`, { headers: { authorization: 'Bearer machine' } }));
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
    recordSignIn: signInLoggerFor(sqlOver(configDb), people),
    recordToken: async (userId, clientId) => {
      await people.ofUser(userId, 'recordClientToken', userId, clientId);
    },
  });
  await auth.api.signUpEmail({ body: PERSON });
  configDb
    .prepare(
      `INSERT INTO oauth_client (id, client_id, name, redirect_uris, grant_types, client_credentials_scopes, created_at, updated_at)
       VALUES (?, ?, 'Machine', '[]', '["client_credentials"]', '["read:users"]', 0, 0)`,
    )
    .run(MACHINE, MACHINE);
});

describe("a partitioned issuer's own person rows", () => {
  it('counts a sign-in where the person is, and the Management API reads it there', async () => {
    const res = await call('/api/auth/sign-in/email', { method: 'POST', headers: json, body: JSON.stringify(PERSON) });
    expect(res.status).toBe(200);
    // The attempt in the issuer's log; the login with the person.
    expect((configDb.prepare("SELECT count(*) AS n FROM sign_in_attempt WHERE outcome = 'succeeded'").get() as { n: number }).n).toBeGreaterThan(0);
    const home = await homeOf(PERSON.email);
    const id = (home.prepare('SELECT id FROM user WHERE email = ?').get(PERSON.email) as { id: string }).id;
    // Two: the sign-up signed them in too.
    expect(home.prepare('SELECT logins_count FROM user_activity WHERE user_id = ?').get(id)).toEqual({ logins_count: 2 });

    const byId = await management(`/users/${id}`);
    expect(byId.status).toBe(200);
    expect(await byId.json()).toMatchObject({ user_id: id, email: PERSON.email, logins_count: 2, identities: [{ provider: 'auth0' }] });
    const byEmail = await management(`/users-by-email?email=${encodeURIComponent(PERSON.email)}`);
    expect(((await byEmail.json()) as { user_id: string }[]).map((u) => u.user_id)).toEqual([id]);
  });

  it("names each application that had a token for the person, from the issuer's clients", async () => {
    const home = await homeOf(PERSON.email);
    const id = (home.prepare('SELECT id FROM user WHERE email = ?').get(PERSON.email) as { id: string }).id;
    await people.ofUser(id, 'recordClientToken', id, MACHINE);
    await people.ofUser(id, 'recordClientToken', id, 'a-client-since-removed');
    const res = await management(`/users/${id}/x-client-activity`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { clients: { client_id: string; name?: string }[] }).clients).toEqual([
      expect.objectContaining({ client_id: MACHINE, name: 'Machine' }),
    ]);
  });

  it('answers 404 for an id that carries no partition, and nothing for an address nobody holds', async () => {
    expect((await management('/users/Abcdefghijklmnopqrstuvwxyz012345')).status).toBe(404);
    expect(await (await management('/users-by-email?email=nobody%40people.test')).json()).toEqual([]);
  });

  it('reads and removes a sign-in method where the person is, giving back its provider claim', async () => {
    const home = await homeOf(PERSON.email);
    const id = (home.prepare('SELECT id FROM user WHERE email = ?').get(PERSON.email) as { id: string }).id;
    const ctx = await auth.$context;
    // A federated sign-in, placed and claimed by the partitioned adapter as Better Auth writes it.
    await ctx.adapter.create({
      model: 'account',
      data: { userId: id, providerId: 'github', accountId: '42', createdAt: new Date(), updatedAt: new Date() },
    });
    const claimHome = await homeOf('github:42');
    expect(findClaim(sqlOver(claimHome), 'provider-account', 'github:42')).toBeDefined();

    const found = await people.ofUser(id, 'signInMethods', id);
    expect(found?.exists).toBe(true);
    expect(found?.rows.map((r) => [r.provider_id, r.usable])).toEqual(expect.arrayContaining([['credential', 1], ['github', 1]]));
    const githubRow = found!.rows.find((r) => r.provider_id === 'github')!;
    expect(await people.ofUser(id, 'removeSignInMethod', id, githubRow.id)).toEqual({ removed: { provider_id: 'github', account_id: '42' } });
    await people.release('provider-account', 'github:42', id);
    expect(findClaim(sqlOver(claimHome), 'provider-account', 'github:42')).toBeUndefined();
    expect(await people.ofUser('Abcdefghijklmnopqrstuvwxyz012345', 'signInMethods', 'Abcdefghijklmnopqrstuvwxyz012345')).toBeUndefined();
  });

  it("reads a token exchange's subject and a page's picture where the person is", async () => {
    const home = await homeOf(PERSON.email);
    const id = (home.prepare('SELECT id FROM user WHERE email = ?').get(PERSON.email) as { id: string }).id;
    home.prepare("UPDATE user SET image = 'https://people.test/ada.png' WHERE id = ?").run(id);
    expect(await people.ofUser(id, 'userAddress', id)).toMatchObject({ email: PERSON.email, banned: 0 });
    expect(await people.ofUser(id, 'userImage', id)).toBe('https://people.test/ada.png');
  });

  it("forgets a removed client's tokens, consents and activity in every partition", async () => {
    // Two people in two partitions, each holding every kind of row for two clients.
    const adaPartition = partitionOf(await hashedBucket(PERSON.email), COUNT);
    let kit = '';
    for (let n = 0; !kit; n += 1) if (partitionOf(await hashedBucket(`kit${n}@people.test`), COUNT) !== adaPartition) kit = `kit${n}@people.test`;
    await auth.api.signUpEmail({ body: { email: kit, password: 'people-pass-9', name: 'Kit' } });
    for (const email of [PERSON.email, kit]) {
      const home = await homeOf(email);
      const id = (home.prepare('SELECT id FROM user WHERE email = ?').get(email) as { id: string }).id;
      for (const clientId of ['removed-client', 'kept-client']) {
        const tag = `${clientId}-${id}`;
        await people.ofUser(id, 'recordClientToken', id, clientId);
        home
          .prepare("INSERT INTO oauth_consent (id, client_id, user_id, scopes, created_at, updated_at) VALUES (?, ?, ?, '[]', 0, 0)")
          .run(`consent-${tag}`, clientId, id);
        home
          .prepare("INSERT INTO oauth_refresh_token (id, token, client_id, user_id, expires_at, created_at, scopes) VALUES (?, ?, ?, ?, 0, 0, '[]')")
          .run(`refresh-${tag}`, `refresh-token-${tag}`, clientId, id);
        // An access token names its refresh token, so the forget must take it first.
        home
          .prepare("INSERT INTO oauth_access_token (id, token, client_id, user_id, refresh_id, expires_at, created_at, scopes) VALUES (?, ?, ?, ?, ?, 0, 0, '[]')")
          .run(`access-${tag}`, `access-token-${tag}`, clientId, id, `refresh-${tag}`);
      }
    }
    const TABLES = ['oauth_access_token', 'oauth_refresh_token', 'oauth_consent', 'user_client_activity'];
    const held = (clientId: string) =>
      partitionDbs.map((db) => TABLES.map((t) => (db.prepare(`SELECT count(*) AS n FROM ${t} WHERE client_id = ?`).get(clientId) as { n: number }).n));
    const keptBefore = held('kept-client');
    expect(held('removed-client').filter((counts) => counts.every((n) => n > 0))).toHaveLength(2);

    await people.everywhere('forgetClient', 'removed-client');

    expect(held('removed-client').flat().every((n) => n === 0)).toBe(true);
    expect(held('kept-client')).toEqual(keptBefore);
  });

  it('forgets removed clients before removing them, so a failed forget leaves them to retry', async () => {
    const forgot: string[] = [];
    let failures = 1;
    const local = localPeople(sqlOver(partitionDbs[0]!));
    const flaky: People = {
      ...local,
      everywhere: async (op, ...args) => {
        if (failures-- > 0) throw new Error('a partition was reset');
        forgot.push(String(args[0]));
        return local.everywhere(op, ...args);
      },
    };
    const removed: string[][] = [];
    const remove = (ids: string[]) => () => {
      removed.push(ids);
      return { deleted: ids };
    };

    await expect(forgetThenRemove(flaky, ['a', null], remove(['a']), (r) => r.deleted)).rejects.toThrow('reset');
    expect(removed).toEqual([]);
    // The retry forgets first, and a client the removal took that was not read as a target (one
    // recorded while the forget awaited) is forgotten after, once.
    expect(await forgetThenRemove(flaky, ['a'], remove(['a', 'b']), (r) => r.deleted)).toEqual({ deleted: ['a', 'b'] });
    expect(removed).toEqual([['a', 'b']]);
    expect(forgot).toEqual(['a', 'b']);
  });
});

describe("a login's places, where its people are", () => {
  const APP = scopeId.parse('01J00000000000000000000APP');
  const CLIENT = 'place-client';
  const report = (op: object) => placeReport.parse({ client_id: CLIENT, client_secret: 'unused-in-this-test', scope_id: APP, ...op });
  let ada: string;
  let bea: string;
  const memberIn = (sub: string) => partitionDbs.map((db, i) => (db.prepare('SELECT 1 FROM place_member WHERE sub = ? AND app_scope_id = ?').get(sub, APP) ? i : -1)).filter((i) => i >= 0);
  const placesFor = (sub: string) => placesWhere(people, sqlOver(configDb), sub);

  beforeAll(async () => {
    const homeIndex = async (email: string) => partitionOf(await hashedBucket(email), COUNT);
    // A second person in another partition than Ada, so a whole-set report spans two.
    let other = '';
    for (let n = 0; !other; n += 1) if ((await homeIndex(`bea${n}@people.test`)) !== (await homeIndex(PERSON.email))) other = `bea${n}@people.test`;
    await auth.api.signUpEmail({ body: { email: other, password: 'people-pass-2', name: 'Bea' } });
    const idOf = async (email: string) => ((await homeOf(email)).prepare('SELECT id FROM user WHERE email = ?').get(email) as { id: string }).id;
    ada = await idOf(PERSON.email);
    bea = await idOf(other);
    // The issuer issued to the place's client for both: a consent, with each person.
    for (const [email, id] of [[PERSON.email, ada], [other, bea]] as const) {
      (await homeOf(email))
        .prepare("INSERT INTO oauth_consent (id, client_id, user_id, scopes, created_at, updated_at) VALUES (?, ?, ?, '[]', 0, 0)")
        .run(`place-consent-${id}`, CLIENT, id);
    }
    const drops: string[] = [];
    registerPlace(sqlOver(configDb), '01J0000000000000000000TEAM', { appScopeId: APP, clientId: CLIENT, hostname: 'shop.people.test', name: 'Shop' }, 0, (id) => drops.push(id));
    // A fresh registration clears what a failed drop may have left under the scope.
    expect(drops).toEqual([APP]);
  });

  it('keeps each entry with its person, and reads a login’s places from them and the registry', async () => {
    // An id carrying a partition, with nothing issued for it there.
    const stranger = carryingBucket(await hashedBucket('nobody@people.test'), 'Stranger'.padEnd(32, '0'));
    expect(await applyReport(people, APP, report({ op: 'replace', subs: [ada, bea, stranger] }))).toEqual({ added: 2, removed: 0, dropped: 1 });
    expect(memberIn(ada)).toEqual([partitionOf(await hashedBucket(PERSON.email), COUNT)]);
    expect(memberIn(bea)).toHaveLength(1);
    expect(memberIn(bea)).not.toEqual(memberIn(ada));
    expect(await placesFor(ada)).toEqual([expect.objectContaining({ scopeId: APP, name: 'Shop' })]);

    expect(await applyReport(people, APP, report({ op: 'absent', sub: bea }))).toEqual({ added: 0, removed: 1, dropped: 0 });
    expect(await placesFor(bea)).toEqual([]);
    expect(await applyReport(people, APP, report({ op: 'present', sub: bea }))).toEqual({ added: 1, removed: 0, dropped: 0 });
    expect(await applyReport(people, APP, report({ op: 'present', sub: 'Abcdefghijklmnopqrstuvwxyz012345' }))).toEqual({ added: 0, removed: 0, dropped: 1 });
    // The repair, across both partitions: Bea is no longer named.
    expect(await applyReport(people, APP, report({ op: 'replace', subs: [ada] }))).toEqual({ added: 0, removed: 1, dropped: 0 });
    expect(memberIn(bea)).toEqual([]);
  });

  it("drops an app's entries in every partition when the issuer hands the app to another client", async () => {
    await applyReport(people, APP, report({ op: 'replace', subs: [ada, bea] }));
    const drops: string[] = [];
    // The configuration holds no entries, so the change must hand the drop on.
    registerPlace(sqlOver(configDb), '01J0000000000000000000TEAM', { appScopeId: APP, clientId: 'another-client', hostname: 'shop.people.test', name: 'Shop' }, 1, (id) => drops.push(id));
    expect(drops).toEqual([APP]);
    for (const id of drops) await people.everywhere('dropMembers', id);
    expect([...memberIn(ada), ...memberIn(bea)]).toEqual([]);
    expect(await placesFor(ada)).toEqual([]);
  });
});

describe('erasing a person whose rows are spread across partitions', () => {
  const CY = { email: 'cy@people.test', password: 'people-pass-3', name: 'Cy' };
  const issuer = { sql: sqlOver(configDb), transaction: <T>(fn: () => T): T => configDb.transaction(fn)() };
  const PERSON_TABLES = ['user', 'session', 'account', 'oauth_consent', 'oauth_access_token', 'oauth_refresh_token', 'user_activity', 'user_client_activity'];
  const naming = (id: string) =>
    partitionDbs.flatMap((db, i) => [
      ...PERSON_TABLES.filter((t) => (db.prepare(`SELECT count(*) AS n FROM ${t} WHERE ${t === 'user' ? 'id' : 'user_id'} = ?`).get(id) as { n: number }).n).map(
        (t) => `${i}:${t}`,
      ),
      ...((db.prepare('SELECT count(*) AS n FROM place_member WHERE sub = ?').get(id) as { n: number }).n ? [`${i}:place_member`] : []),
    ]);

  it('erases them in every store, gives back their claims, and lets the address sign up again', async () => {
    await auth.api.signUpEmail({ body: CY });
    const home = await homeOf(CY.email);
    const id = (home.prepare('SELECT id FROM user WHERE email = ?').get(CY.email) as { id: string }).id;
    const ctx = await auth.$context;
    await ctx.adapter.create({ model: 'account', data: { userId: id, providerId: 'github', accountId: '77', createdAt: new Date(), updatedAt: new Date() } });
    await people.ofUser(id, 'recordClientToken', id, MACHINE);
    home.prepare("INSERT INTO oauth_consent (id, client_id, user_id, scopes, created_at, updated_at) VALUES ('cy-consent', ?, ?, '[]', 0, 0)").run(MACHINE, id);
    home.prepare("INSERT INTO place_member (sub, app_scope_id) VALUES (?, 'cy-app')").run(id);
    // One-time rows, each placed by its own identifier: a BankID email step naming Cy, the
    // challenge keyed by the step's digest, and a phone challenge keyed by Cy's session.
    const session = (home.prepare('SELECT id FROM session WHERE user_id = ?').get(id) as { id: string }).id;
    const expiresAt = new Date(Date.now() + 600_000);
    for (const [identifier, value] of [
      ['bankid-email:cyhash', JSON.stringify({ userId: id })],
      ['bankid-email-challenge:cyhash', 'challenge'],
      [`phone-challenge:${session}`, 'code'],
      ['someone-elses', 'kept'],
    ]) {
      await ctx.adapter.create({ model: 'verification', data: { identifier, value, expiresAt } });
    }
    const verifications = () =>
      partitionDbs.flatMap((db) => (db.prepare('SELECT identifier FROM verification').all() as { identifier: string }[]).map((r) => r.identifier)).sort();
    expect(verifications()).toEqual(expect.arrayContaining(['bankid-email-challenge:cyhash', 'bankid-email:cyhash', `phone-challenge:${session}`]));
    configDb.prepare("UPDATE oauth_client SET user_id = ? WHERE client_id = ?").run(id, MACHINE);
    expect(naming(id).length).toBeGreaterThan(4);

    expect(await adminErasePerson(issuer, people, id, 'some-administrator')).toEqual({ erased: id });

    expect(naming(id)).toEqual([]);
    expect(verifications()).toEqual(['someone-elses']);
    expect(configDb.prepare('SELECT user_id FROM oauth_client WHERE client_id = ?').get(MACHINE)).toEqual({ user_id: null });
    expect((configDb.prepare('SELECT count(*) AS n FROM sign_in_attempt WHERE user_id = ?').get(id) as { n: number }).n).toBe(0);
    expect(findClaim(sqlOver(await homeOf(CY.email)), 'email', CY.email)).toBeUndefined();
    expect(findClaim(sqlOver(await homeOf('github:77')), 'provider-account', 'github:77')).toBeUndefined();
    await expect(auth.api.signUpEmail({ body: CY })).resolves.toMatchObject({ user: { email: CY.email } });
  });

  it('finishes an erasure whose claim release failed, when it is run again', async () => {
    const ERIN = { email: 'erin@people.test', password: 'people-pass-4', name: 'Erin' };
    await auth.api.signUpEmail({ body: ERIN });
    const id = ((await homeOf(ERIN.email)).prepare('SELECT id FROM user WHERE email = ?').get(ERIN.email) as { id: string }).id;
    let failures = 1;
    const flaky = {
      ...people,
      release: async (...args: Parameters<typeof people.release>) => {
        if (args[0] === 'email' && failures-- > 0) throw new Error('a partition was reset');
        return people.release(...args);
      },
    };

    await expect(adminErasePerson(issuer, flaky, id, 'some-administrator')).rejects.toThrow('reset');
    expect(await adminErasePerson(issuer, flaky, id, 'some-administrator')).toEqual({ erased: id });
    expect(naming(id)).toEqual([]);
    expect(findClaim(sqlOver(await homeOf(ERIN.email)), 'email', ERIN.email)).toBeUndefined();
    await expect(auth.api.signUpEmail({ body: ERIN })).resolves.toMatchObject({ user: { email: ERIN.email } });
  });

  it('refuses an id nobody holds, and the last administrator counted across every partition', async () => {
    expect(await adminErasePerson(issuer, people, 'Abcdefghijklmnopqrstuvwxyz012345', 'some-administrator')).toMatchObject({ status: 404 });
    const home = await homeOf(PERSON.email);
    const ada = (home.prepare('SELECT id FROM user WHERE email = ?').get(PERSON.email) as { id: string }).id;
    home.prepare("UPDATE user SET role = 'admin' WHERE id = ?").run(ada);
    expect(await adminErasePerson(issuer, people, ada, 'some-administrator')).toMatchObject({ status: 409, refused: expect.stringContaining('last administrator') });
    // Another administrator, in another partition, and Ada may go.
    const other = partitionDbs.find((db) => db !== home && (db.prepare('SELECT count(*) AS n FROM user').get() as { n: number }).n)!;
    other.prepare("UPDATE user SET role = 'admin' WHERE id = (SELECT id FROM user LIMIT 1)").run();
    expect(await adminErasePerson(issuer, people, ada, 'some-administrator')).toEqual({ erased: ada });
  });
});

describe('SCIM on a partitioned issuer', () => {
  const PROVISIONER = 'people-scim';
  const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
  const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
  const BULK = 'urn:ietf:params:scim:api:messages:2.0:BulkRequest';
  const pnr = (() => {
    for (let c = 0; c <= 9; c++) if (!('refused' in normalizePersonalNumber(`19800101238${c}`))) return `19800101238${c}`;
    throw new Error('unreachable');
  })();
  const app = () =>
    scimApp({
      sql: sqlOver(configDb),
      verify: async () => ({ azp: PROVISIONER, sub: PROVISIONER, scope: 'users:provision' }),
      machineScopes: () => ['users:provision'],
      issuer: ORIGIN,
      transaction: (fn) => configDb.transaction(fn)(),
      people,
    });
  const scim = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const res = await app().request(`${ORIGIN}/scim/v2${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: 'Bearer machine', 'content-type': 'application/scim+json' },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as Record<string, unknown> & { Resources?: { id: string }[] } };
  };
  const claimOf = async (kind: Parameters<typeof findClaim>[1], value: string) => findClaim(sqlOver(await homeOf(value)), kind, value);
  const everyone = () => partitionDbs.reduce((n, db) => n + (db.prepare('SELECT count(*) AS n FROM user').get() as { n: number }).n, 0);

  beforeAll(() => {
    configDb
      .prepare(
        `INSERT INTO oauth_client (id, client_id, name, redirect_uris, grant_types, client_credentials_scopes, created_at, updated_at)
         VALUES (?, ?, 'Provisioner', '[]', '["client_credentials"]', '["users:provision"]', 0, 0)`,
      )
      .run(PROVISIONER, PROVISIONER);
  });

  it('places a provisioned person by their address, finds them by every key, and moves their claims with a change', async () => {
    const created = await scim('/Users', {
      method: 'POST',
      body: { schemas: [USER, BANKID_SCHEMA], userName: 'Dee-1', externalId: 'ext-dee', emails: [{ value: 'dee@people.test' }], [BANKID_SCHEMA]: { personalNumber: pnr } },
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const home = await homeOf('dee@people.test');
    expect(home.prepare('SELECT user_name, client_id FROM scim_user WHERE user_id = ?').get(id)).toEqual({ user_name: 'dee-1', client_id: PROVISIONER });
    expect(await claimOf('scim-user-name', 'dee-1')).toBe(await claimOf('email', 'dee@people.test'));

    const ids = async (filter: string) => ((await scim(`/Users?filter=${encodeURIComponent(filter)}`)).body.Resources ?? []).map((r) => r.id);
    expect(await ids('userName eq "DEE-1"')).toEqual([id]);
    expect(await ids('emails.value eq "dee@people.test"')).toEqual([id]);
    expect(await ids('externalId eq "ext-dee"')).toEqual([id]);
    expect((await scim('/Users')).body.totalResults).toBe(everyone());

    // Another account may not take the userName or the personal number, wherever it would be placed.
    expect((await scim('/Users', { method: 'POST', body: { schemas: [USER], userName: 'dee-1', emails: [{ value: 'other@people.test' }] } })).status).toBe(409);
    expect(
      (await scim('/Users', { method: 'POST', body: { schemas: [USER, BANKID_SCHEMA], userName: 'other', [BANKID_SCHEMA]: { personalNumber: pnr } } })).status,
    ).toBe(409);

    const patched = await scim(`/Users/${id}`, {
      method: 'PATCH',
      body: { schemas: [PATCH], Operations: [{ op: 'replace', value: { userName: 'dee-2', emails: [{ value: 'dee2@people.test' }] } }] },
    });
    expect(patched.status).toBe(200);
    expect(await ids('userName eq "dee-1"')).toEqual([]);
    expect(await ids('userName eq "dee-2"')).toEqual([id]);
    expect(await claimOf('scim-user-name', 'dee-1')).toBeUndefined();
    expect(await claimOf('email', 'dee@people.test')).toBeUndefined();

    expect((await scim(`/Users/${id}`, { method: 'DELETE' })).status).toBe(204);
    expect(await claimOf('scim-user-name', 'dee-2')).toBeUndefined();
    expect(await claimOf('email', 'dee2@people.test')).toBeUndefined();
    expect(await claimOf('provider-account', `bankid:${pnr}`)).toBeUndefined();
    expect((await scim('/Users', { method: 'POST', body: { schemas: [USER], userName: 'dee-2', emails: [{ value: 'dee2@people.test' }] } })).status).toBe(201);
  });

  it('answers a dry-run Bulk from what its earlier operations would have written, and writes nothing', async () => {
    const before = everyone();
    const res = await scim('/Bulk?dryRun=true', {
      method: 'POST',
      body: {
        schemas: [BULK],
        Operations: [
          { method: 'POST', bulkId: 'eve', path: '/Users', data: { schemas: [USER], userName: 'eve', emails: [{ value: 'eve@people.test' }] } },
          { method: 'POST', bulkId: 'dup', path: '/Users', data: { schemas: [USER], userName: 'eve-again', emails: [{ value: 'eve@people.test' }] } },
          { method: 'PATCH', path: '/Users/bulkId:eve', data: { schemas: [PATCH], Operations: [{ op: 'replace', path: 'displayName', value: 'Eve E.' }] } },
        ],
      },
    });
    expect((res.body.Operations as { status: string }[]).map((o) => o.status)).toEqual(['201', '409', '200']);
    expect(everyone()).toBe(before);
    expect(await claimOf('email', 'eve@people.test')).toBeUndefined();
  });

  /**
   * Two creates for one person (a master retrying a slow POST): both judge the address and the
   * userName free, and both land in the partition the address hashes to, so the second finds the
   * first's claims already naming it. Its write then fails on the partition's own unique index, and
   * it must give back nothing it did not take, or the first person is no longer found by either.
   */
  it("answers a racing duplicate create 409, and leaves the winner's claims where they were", async () => {
    const created = await scim('/Users', { method: 'POST', body: { schemas: [USER], userName: 'gus', emails: [{ value: 'gus@people.test' }] } });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const write = {
      name: 'Gus',
      email: 'gus@people.test',
      emailChanged: true,
      user_name: 'gus',
      external_id: null,
      given_name: null,
      family_name: null,
      client_id: PROVISIONER,
      active: 'keep' as const,
      now: Date.now(),
    };

    await expect(peopleScimStore(people, { sql: sqlOver(configDb), transaction: (fn) => configDb.transaction(fn)() }).apply(write)).rejects.toBeInstanceOf(ScimConflict);
    expect(await claimOf('email', 'gus@people.test')).toBe(carriedBucket(id));
    expect(await claimOf('scim-user-name', 'gus')).toBe(carriedBucket(id));
    expect((await scim('/Users?filter=userName%20eq%20%22gus%22')).body.Resources?.map((r) => r.id)).toEqual([id]);
  });

  /**
   * The other order of the same race: this write takes the claims first, and the concurrent create
   * (same address, same partition) writes its row before this one does. This write then fails on
   * the partition's unique index holding claims that now name the winner's row too.
   */
  it("keeps a claim a failed create took when the winner's row landed first and holds it", async () => {
    const email = 'jay@people.test';
    const home = await homeOf(email);
    const winner = carryingBucket(await hashedBucket(email), 'Winnerjay'.padEnd(32, '0'));
    let landed = false;
    const racing: People = {
      ...people,
      ofUser: async (userId, op, ...args) => {
        if (op === 'scimApply' && !landed) {
          landed = true;
          home.prepare("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Jay', ?, 0, 0, 0)").run(winner, email);
          home.prepare('INSERT INTO scim_user (user_id, user_name, client_id) VALUES (?, ?, ?)').run(winner, 'jay', PROVISIONER);
        }
        return people.ofUser(userId, op, ...args);
      },
    };
    const write = {
      name: 'Jay',
      email,
      emailChanged: true,
      user_name: 'jay',
      external_id: null,
      given_name: null,
      family_name: null,
      client_id: PROVISIONER,
      active: 'keep' as const,
      now: Date.now(),
    };

    await expect(peopleScimStore(racing, { sql: sqlOver(configDb), transaction: (fn) => configDb.transaction(fn)() }).apply(write)).rejects.toBeInstanceOf(ScimConflict);
    expect(await claimOf('email', email)).toBe(carriedBucket(winner));
    expect(await claimOf('scim-user-name', 'jay')).toBe(carriedBucket(winner));
    expect((await scim('/Users?filter=userName%20eq%20%22jay%22')).body.Resources?.map((r) => r.id)).toEqual([winner]);
  });

  /**
   * One personal number, two addresses in two partitions, both judged free: the second create must
   * not take the BankID over (a pointer would have been written over, linking it twice), nor give
   * the first person's back when it fails.
   */
  it('answers a racing create for a personal number another person holds 409, and leaves their BankID with them', async () => {
    const number = (() => {
      for (let c = 0; c <= 9; c++) if (!('refused' in normalizePersonalNumber(`19700101238${c}`))) return `19700101238${c}`;
      throw new Error('unreachable');
    })();
    const created = await scim('/Users', {
      method: 'POST',
      body: { schemas: [USER, BANKID_SCHEMA], userName: 'hal', emails: [{ value: 'hal@people.test' }], [BANKID_SCHEMA]: { personalNumber: number } },
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const halPartition = partitionOf(await hashedBucket('hal@people.test'), COUNT);
    let other = '';
    for (let i = 0; !other; i++) {
      if (partitionOf(await hashedBucket(`ivy${i}@people.test`), COUNT) !== halPartition) other = `ivy${i}@people.test`;
    }
    const write = {
      name: 'Ivy',
      email: other,
      emailChanged: true,
      user_name: 'ivy',
      external_id: null,
      given_name: null,
      family_name: null,
      client_id: PROVISIONER,
      personalNumber: number,
      active: 'keep' as const,
      now: Date.now(),
    };

    await expect(peopleScimStore(people, { sql: sqlOver(configDb), transaction: (fn) => configDb.transaction(fn)() }).apply(write)).rejects.toBeInstanceOf(ScimConflict);
    expect(await claimOf('provider-account', `bankid:${number}`)).toBe(carriedBucket(id));
    expect(await claimOf('email', other)).toBeUndefined();
    expect(partitionDbs.some((db) => db.prepare('SELECT 1 FROM user WHERE email = ?').get(other))).toBe(false);
  });

  it('refuses a value another request claimed after it was judged free, and gives back what it had taken', async () => {
    // A claim with no row behind it reads as free, and is still held: the race, frozen.
    await people.claim('scim-user-name', 'fay', carryingBucket(0, 'Someoneelse'.padEnd(32, '0')));
    const res = await scim('/Users', { method: 'POST', body: { schemas: [USER], userName: 'fay', emails: [{ value: 'fay@people.test' }] } });
    expect(res).toMatchObject({ status: 409, body: { scimType: 'uniqueness' } });
    expect(await claimOf('email', 'fay@people.test')).toBeUndefined();
    expect(partitionDbs.some((db) => db.prepare("SELECT 1 FROM user WHERE email = 'fay@people.test'").get())).toBe(false);
  });
});

describe('joining two accounts on a partitioned issuer', () => {
  const issuer = { sql: sqlOver(configDb), transaction: <T>(fn: () => T): T => configDb.transaction(fn)() };
  const partitionOfEmail = async (email: string) => partitionOf(await hashedBucket(email), COUNT);
  /** An address placed in (or out of) partition `index`. */
  const addressIn = async (prefix: string, index: number, same: boolean) => {
    for (let n = 0; ; n += 1) if (((await partitionOfEmail(`${prefix}${n}@people.test`)) === index) === same) return `${prefix}${n}@people.test`;
  };
  /** A person with no password, placed and claimed as Better Auth's own writes are. */
  const person = async (email: string, providers: [string, string][] = []) => {
    const ctx = await auth.$context;
    const user = (await ctx.adapter.create({ model: 'user', data: { email, name: email, emailVerified: true, createdAt: new Date(), updatedAt: new Date() } })) as { id: string };
    for (const [providerId, accountId] of providers) {
      await ctx.adapter.create({ model: 'account', data: { userId: user.id, providerId, accountId, createdAt: new Date(), updatedAt: new Date() } });
    }
    return user.id;
  };
  const accountsOf = (id: string) =>
    partitionDbs.flatMap((db, i) => (db.prepare('SELECT id, provider_id, account_id FROM account WHERE user_id = ?').all(id) as { id: string; provider_id: string; account_id: string }[]).map((r) => ({ ...r, partition: i })));
  const claimBucket = async (value: string) => findClaim(sqlOver(await homeOf(value)), 'provider-account', value);

  it("moves the retired account's sign-in methods to the survivor's partition, from another partition or the same one", async () => {
    const gusEmail = await addressIn('gus', 0, true);
    const gus = await person(gusEmail, [['google', 'g-1']]);
    const hal = await person(await addressIn('hal', 0, false), [['github', '88']]);
    const jo = await person(await addressIn('jo', 0, true), [['github', '99']]);
    await people.ofUser(hal, 'recordLogin', hal);

    for (const retired of [hal, jo]) {
      expect(await adminMergeAccountsAcross(issuer, people, gus, retired, Date.now())).toEqual({ survivor: gus });
      expect(accountsOf(retired)).toEqual([]);
      expect(partitionDbs.some((db) => db.prepare('SELECT 1 FROM user WHERE id = ?').get(retired))).toBe(false);
    }
    const moved = accountsOf(gus);
    expect(moved.map((a) => `${a.provider_id}:${a.account_id}`).sort()).toEqual(['github:88', 'github:99', 'google:g-1']);
    // Every method in Gus's partition, under an id that carries it, and claimed for it.
    expect(new Set(moved.map((a) => a.partition))).toEqual(new Set([0]));
    expect(moved.every((a) => partitionOf(carriedBucket(a.id)!, COUNT) === 0)).toBe(true);
    for (const value of ['github:88', 'github:99']) expect(await claimBucket(value)).toBe(carriedBucket(gus));
    expect((await people.ofUser(gus, 'readActivity', gus))?.loginsCount).toBe(1);
  });

  it('lets a bound placeholder survive a BankID join and take the other account’s address', async () => {
    const placeholder = await person(bankidPlaceholderAddress(), [['bankid', '198001012385']]);
    const ivyEmail = 'ivy@people.test';
    const ivy = await person(ivyEmail, [['github', 'ivy-1']]);
    // An app bound the placeholder's sub, so it is the one that must survive.
    const home = partitionDbs[partitionOf(carriedBucket(placeholder)!, COUNT)]!;
    home.prepare('INSERT INTO place_member (sub, app_scope_id) VALUES (?, ?)').run(placeholder, '01J00000000000000000000APP');
    const placeholderEmail = (home.prepare('SELECT email FROM user WHERE id = ?').get(placeholder) as { email: string }).email;

    expect(await mergeAccountsAcross(issuer, people, placeholder, ivy, Date.now())).toEqual({ survivor: placeholder });
    expect(home.prepare('SELECT email, email_verified FROM user WHERE id = ?').get(placeholder)).toEqual({ email: ivyEmail, email_verified: 1 });
    expect(await claimOf('email', ivyEmail)).toBe(carriedBucket(placeholder));
    expect(await claimOf('email', placeholderEmail)).toBeUndefined();
    expect(await claimBucket('github:ivy-1')).toBe(carriedBucket(placeholder));
    expect(partitionDbs.some((db) => db.prepare('SELECT 1 FROM user WHERE id = ?').get(ivy))).toBe(false);
  });

  const claimOf = async (kind: 'email', value: string) => findClaim(sqlOver(await homeOf(value)), kind, value);
});
