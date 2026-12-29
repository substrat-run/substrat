/**
 * The partition switch on the real `AuthServerDO` (K-71, `src/partition-switch.ts`): off for every
 * issuer, turned on by the platform's `substrat:partitions` entry only on one that holds no people,
 * and from then on its people, its first administrator included, are in its partition objects.
 */
import { env, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { AuthPartitionDO, AuthServerDO } from '../../src/auth-do.js';
import { partitionName } from '../../src/partition-rpc.js';
import { PERSON_TABLES } from '../../src/partition-schema.js';

const COUNT = 2;
const stubOf = (scope: string) => env.AUTH.get(env.AUTH.idFromName(scope)) as unknown as DurableObjectStub<AuthServerDO>;
const meta = (scope: string) => ({ tenantId: 't-k71', scopeId: scope, slug: 'auth', name: 'Auth' });
const admin = (email: string) => [
  { key: 'ADMIN_EMAIL', value: email },
  { key: 'ADMIN_PASSWORD', value: 'partition-admin-1' },
];

const partitionsOf = (scope: string) => {
  const issuer = stubOf(scope).id.toString();
  return Array.from({ length: COUNT }, (_, index) =>
    env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(issuer, COUNT, index))),
  ) as unknown as DurableObjectStub<AuthPartitionDO>[];
};

/** The people in each of `scope`'s partitions, and their roles. */
async function partitionPeople(scope: string): Promise<{ email: string; role: string | null }[][]> {
  return Promise.all(
    partitionsOf(scope).map((partition) =>
      runInDurableObject(partition, (_i, state) =>
        [...state.storage.sql.exec('SELECT email, role FROM user')].map((r) => ({ email: String(r.email), role: r.role as string | null })),
      ),
    ),
  );
}

const ownUsers = (scope: string) =>
  runInDurableObject(stubOf(scope), (_i, state) => Number([...state.storage.sql.exec('SELECT count(*) AS n FROM user')][0]!.n));

/** The two times of `src/erasure-mark.ts`, as a read of the table shows them. */
const erasureMark = (stub: DurableObjectStub<AuthServerDO>) =>
  runInDurableObject(stub, async (issuer) => {
    const { rows } = await issuer.introspectTable('config', 200, 0);
    return Object.fromEntries(rows.filter(([key]) => key === 'erasures_recorded_since' || key === 'last_erased_at')) as Record<string, unknown>;
  });

/** What a wiped object holds: its tables and its alarm. */
const left = (stub: DurableObjectStub<AuthPartitionDO> | DurableObjectStub<AuthServerDO>) =>
  runInDurableObject(stub as DurableObjectStub, async (_i, state) => ({
    tables: [...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")].length,
    alarm: await state.storage.getAlarm(),
  }));

const ORIGIN = 'https://auth-server.test';
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!).filter((c) => !c.endsWith('=')).join('; ');

/** A partitioned issuer whose administrator is signed in, and a way to call it. */
async function partitionedIssuer(scope: string) {
  const stub = stubOf(scope);
  await stub.provisionInstance(
    meta(scope),
    [{ key: 'substrat:partitions', value: String(COUNT) }, { key: 'MACHINE_SCOPES', value: 'users:provision' }, ...admin('admin@k71.test')],
    'installer-k71',
  );
  const send = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    stub.fetch(new Request(`${ORIGIN}${path}`, {
      method, headers: { origin: ORIGIN, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    }));
  const signIn = async (email: string) => {
    const res = await send('POST', '/api/auth/sign-in/email', {}, { email, password: 'partition-admin-1' });
    expect(res.status, await res.clone().text()).toBe(200);
    return { cookie: cookieOf(res), id: ((await res.json()) as { user: { id: string } }).user.id };
  };
  /** Register a machine client that may provision people. */
  const register = async (cookie: string) => {
    const res = await send('POST', '/__admin/clients', { cookie }, { application_type: 'machine', client_name: 'Member Portal', client_credentials_scopes: ['users:provision'] });
    expect(res.status, await res.clone().text()).toBe(201);
    const { client_id, client_secret } = (await res.json()) as { client_id: string; client_secret: string };
    return { client_id, client_secret };
  };
  const token = async (client: { client_id: string; client_secret: string }) => {
    const res = await send('POST', '/__oauth-token', {}, { grant_type: 'client_credentials', ...client, audience: `${ORIGIN}/scim/v2` });
    expect(res.status, await res.clone().text()).toBe(200);
    return { authorization: `Bearer ${((await res.json()) as { access_token: string }).access_token}` };
  };
  const registrant = (clientId: string) =>
    runInDurableObject(stub, (_i, state) => [...state.storage.sql.exec('SELECT user_id FROM oauth_client WHERE client_id = ?', clientId)].map((r) => r.user_id));
  return { stub, send, register, token, registrant, signIn, admin: await signIn('admin@k71.test') };
}

describe('an OAuth client on a partitioned issuer', () => {
  it('is created by an administrator, names them, and provisions people over SCIM', async () => {
    const issuer = await partitionedIssuer('k71-client');
    const client = await issuer.register(issuer.admin.cookie);
    expect(await issuer.registrant(client.client_id)).toEqual([issuer.admin.id]);

    const bearer = await issuer.token(client);
    const created = await issuer.send('POST', '/scim/v2/Users', bearer, {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: 'member-1',
      emails: [{ value: 'member@k71.test', primary: true }],
    });
    expect(created.status, await created.clone().text()).toBe(201);
    expect((await partitionPeople('k71-client')).flat().map((p) => p.email).sort()).toEqual(['admin@k71.test', 'member@k71.test']);

    // Nothing the issuer's own object keeps for itself references a person's table: only the token
    // tables do, whose rows here belong to nobody.
    const references = await runInDurableObject(issuer.stub, (_i, state) => {
      const tables = [...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")].map((r) => String(r.name));
      return tables
        .filter((table) => !PERSON_TABLES.has(table))
        .flatMap((table) => [...state.storage.sql.exec(`PRAGMA foreign_key_list("${table}")`)].filter((r) => PERSON_TABLES.has(String(r.table))).map((r) => `${table}.${String(r.from)}`));
    });
    expect(references).toEqual([]);
  });

  it('goes on working once the administrator who created it is erased, and names nobody', async () => {
    const issuer = await partitionedIssuer('k71-client-erased');
    const made = await issuer.send('POST', '/api/auth/admin/create-user', { cookie: issuer.admin.cookie }, { email: 'second@k71.test', password: 'partition-admin-1', name: 'Second', role: 'admin' });
    expect(made.status, await made.clone().text()).toBe(200);
    const second = await issuer.signIn('second@k71.test');
    const client = await issuer.register(second.cookie);

    const erased = await issuer.send('DELETE', `/__admin/users/${second.id}`, { cookie: issuer.admin.cookie });
    expect(erased.status, await erased.clone().text()).toBeLessThan(300);

    expect(await issuer.registrant(client.client_id)).toEqual([null]);
    await issuer.token(client);
    const renamed = await issuer.send('PATCH', `/__admin/clients/${client.client_id}`, { cookie: issuer.admin.cookie }, { client_name: 'Renamed' });
    expect(renamed.status, await renamed.clone().text()).toBeLessThan(300);
    // The partitions' own prunes, still armed for the others' rows, bring nothing of them back.
    for (const partition of partitionsOf('k71-client-erased')) await runDurableObjectAlarm(partition);
    expect((await partitionPeople('k71-client-erased')).flat()).toEqual([{ email: 'admin@k71.test', role: 'admin' }]);
  });
});

describe('a reap of a partitioned issuer', () => {
  it('leaves no alarm pending, so nothing wakes an object to create its tables again', async () => {
    const { stub } = await partitionedIssuer('k71-reap-pending');
    const objects = [stub, ...partitionsOf('k71-reap-pending')];
    // Signing in armed the prune of the administrator's partition; the issuer's own alarm is armed here.
    expect((await Promise.all(objects.map(left))).some((o) => o.alarm !== null)).toBe(true);
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now() + 3_600_000));
    await stub.destroyStorage();
    for (const object of objects) {
      expect(await left(object)).toEqual({ tables: 0, alarm: null });
      await evictDurableObject(object as DurableObjectStub);
      expect(await runDurableObjectAlarm(object as DurableObjectStub)).toBe(false);
    }
  });

  it('holds against an alarm already due: one that runs after the wipe writes and arms nothing', async () => {
    const { stub } = await partitionedIssuer('k71-reap-due');
    const objects = [stub, ...partitionsOf('k71-reap-due')];
    for (const object of objects) await runInDurableObject(object as DurableObjectStub, (_i, state) => state.storage.setAlarm(Date.now()));
    await stub.destroyStorage();
    for (const object of objects) {
      // The run the runtime had already handed the object when the wipe came.
      await runInDurableObject(object as DurableObjectStub, (instance) => (instance as unknown as { alarm(): Promise<void> }).alarm());
      expect(await left(object)).toEqual({ tables: 0, alarm: null });
    }
  });
});

describe('the partition switch', () => {
  it('puts a new issuer’s first administrator in its partitions, and is a no-op delivered again', async () => {
    const scope = 'k71-switch-new';
    const stub = stubOf(scope);
    await stub.provisionInstance(meta(scope), [{ key: 'substrat:partitions', value: String(COUNT) }, ...admin('admin@k71.test')], 'installer-k71');

    expect((await partitionPeople(scope)).flat()).toEqual([{ email: 'admin@k71.test', role: 'admin' }]);
    expect(await ownUsers(scope)).toBe(0);
    expect((await stub.issuerState()).needsSetup).toBe(false);
    // The platform's delivery, sent again, changes nothing, and the entry is no setting.
    await stub.setInstanceConfig([{ key: 'substrat:partitions', value: String(COUNT) }]);
    const keys = await runInDurableObject(stub, (_i, state) => [...state.storage.sql.exec("SELECT key FROM config WHERE key LIKE '%partitions%'")].map((r) => r.key));
    expect(keys).toEqual(['partitions']);

    await expect(() => stub.setInstanceConfig([{ key: 'substrat:partitions', value: '4' }])).rejects.toThrow(/re-splitting is not built/);
    await expect(() => stub.exportDump()).rejects.toThrow(/export is not built/);
    // Its people are deleted in other objects, so it claims no record of that, after a restart either.
    expect(await erasureMark(stub)).toEqual({});
    await evictDurableObject(stub as unknown as DurableObjectStub);
    expect(await erasureMark(stub)).toEqual({});
  });

  it('refuses an issuer that already holds people, and leaves it on its own SQLite', async () => {
    const scope = 'k71-switch-held';
    const stub = stubOf(scope);
    await stub.provisionInstance(meta(scope), admin('first@k71.test'), 'installer-k71');
    await expect(() => stub.setInstanceConfig([{ key: 'substrat:partitions', value: String(COUNT) }])).rejects.toThrow(/already holds people/);
    expect(await ownUsers(scope)).toBe(1);
    expect((await partitionPeople(scope)).flat()).toEqual([]);
    // Its schema too: a client's registrant is still held to a person in this object.
    const held = await runInDurableObject(stub, (_i, state) => [...state.storage.sql.exec('PRAGMA foreign_key_list("oauth_client")')].map((r) => `${String(r.from)} -> ${String(r.table)}`));
    expect(held).toEqual(['user_id -> user']);
    // It records when it deletes a person, from its first start on.
    const first = await erasureMark(stub);
    expect(first).toEqual({ erasures_recorded_since: expect.stringMatching(/^\d{4}-.*Z$/) });
    await evictDurableObject(stub as unknown as DurableObjectStub);
    expect(await erasureMark(stub)).toEqual(first);
    await runInDurableObject(stub, (_i, state) => void state.storage.sql.exec('DELETE FROM user'));
    expect(await erasureMark(stub)).toEqual({ ...first, last_erased_at: expect.stringMatching(/^\d{4}-.*Z$/) });
  });
});
