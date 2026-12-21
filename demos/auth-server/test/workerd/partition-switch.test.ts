/**
 * The partition switch on the real `AuthServerDO` (K-71, `src/partition-switch.ts`): off for every
 * issuer, turned on by the platform's `substrat:partitions` entry only on one that holds no people,
 * and from then on its people, its first administrator included, are in its partition objects.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { AuthServerDO } from '../../src/auth-do.js';
import { partitionName } from '../../src/partition-rpc.js';

const COUNT = 2;
const stubOf = (scope: string) => env.AUTH.get(env.AUTH.idFromName(scope)) as unknown as DurableObjectStub<AuthServerDO>;
const meta = (scope: string) => ({ tenantId: 't-k71', scopeId: scope, slug: 'auth', name: 'Auth' });
const admin = (email: string) => [
  { key: 'ADMIN_EMAIL', value: email },
  { key: 'ADMIN_PASSWORD', value: 'partition-admin-1' },
];

/** The people in each of `scope`'s partitions, and their roles. */
async function partitionPeople(scope: string): Promise<{ email: string; role: string | null }[][]> {
  const issuer = stubOf(scope).id.toString();
  return Promise.all(
    Array.from({ length: COUNT }, (_, index) =>
      runInDurableObject(env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(issuer, COUNT, index))), (_i, state) =>
        [...state.storage.sql.exec('SELECT email, role FROM user')].map((r) => ({ email: String(r.email), role: r.role as string | null })),
      ),
    ),
  );
}

const ownUsers = (scope: string) =>
  runInDurableObject(stubOf(scope), (_i, state) => Number([...state.storage.sql.exec('SELECT count(*) AS n FROM user')][0]!.n));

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
    // A reap wipes every partition with the issuer: no table is left in either.
    await stub.destroyStorage();
    const issuer = stub.id.toString();
    for (let index = 0; index < COUNT; index++) {
      const partition = env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(issuer, COUNT, index)));
      const tables = await runInDurableObject(partition, (_i, state) => [...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")].length);
      expect(tables).toBe(0);
    }
  });

  it('refuses an issuer that already holds people, and leaves it on its own SQLite', async () => {
    const scope = 'k71-switch-held';
    const stub = stubOf(scope);
    await stub.provisionInstance(meta(scope), admin('first@k71.test'), 'installer-k71');
    await expect(() => stub.setInstanceConfig([{ key: 'substrat:partitions', value: String(COUNT) }])).rejects.toThrow(/already holds people/);
    expect(await ownUsers(scope)).toBe(1);
    expect((await partitionPeople(scope)).flat()).toEqual([]);
  });
});
