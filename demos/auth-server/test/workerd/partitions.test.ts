/**
 * A shared issuer's partitions as Durable Objects (K-71, `AuthPartitionDO` in `src/auth-do.ts`):
 * Better Auth over the partitioned adapter, with each partition a real object reached by RPC, as the worker is
 * uploaded. The node suite (`test/partitioned-adapter.test.ts`) holds the routing over stores in
 * one process; this holds what only workerd has: the object, its own schema, and a query and
 * its dates crossing RPC.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { buildAuth } from '../../src/auth.js';
import { partitionedAdapter } from '../../src/partitioned-adapter.js';
import { durablePartitions, durablePeople, partitionName } from '../../src/partition-rpc.js';
import { carriedBucket, carryingBucket, hashedBucket, partitionOf } from '../../src/partition-route.js';

const ORIGIN = 'https://issuer.partition.test';
const COUNT = 2;
const ISSUER = 'k71-shared-issuer';
const partitionStub = (index: number) => env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(ISSUER, COUNT, index)));

describe('a shared issuer on partition objects', () => {
  it('signs people up into the object their email hashes to, and signs them in by a token carrying it', async () => {
    // The configuration store is beside the point here: clients and keys, which sign-up and
    // sign-in do not touch. Better Auth's own memory adapter stands in for it.
    const configTables = new Proxy({} as Record<string, unknown[]>, { get: (t, k: string) => (t[k] ??= []) });
    const auth = buildAuth({
      database: partitionedAdapter(durablePartitions(env.AUTH_PARTITION, ISSUER, COUNT, memoryAdapter(configTables))),
      secret: 'workerd-partition-test-secret-0000000000',
      baseURL: ORIGIN,
      trustedOrigins: [ORIGIN],
      transport: { send: async () => ({ id: 'not-sent' }) } as never,
      sender: { email: 'no-reply@partition.test' },
      allowSignup: true,
    });
    const people = ['ada@partition.test', 'grace@partition.test', 'linus@partition.test'];
    for (const email of people) await auth.api.signUpEmail({ body: { email, password: 'partition-pass-1', name: email } });

    for (const email of people) {
      const bucket = await hashedBucket(email);
      const home = partitionStub(partitionOf(bucket, COUNT));
      const row = await runInDurableObject(home, (_i, state) => {
        const [user] = [...state.storage.sql.exec('SELECT id, created_at FROM user WHERE email = ?', email)];
        const [claim] = [...state.storage.sql.exec("SELECT bucket FROM partition_claim WHERE kind = 'email' AND key = ?", email)];
        return { id: user?.id as string, createdAt: user?.created_at as number, claim: claim?.bucket };
      });
      expect(carriedBucket(row.id)).toBe(bucket);
      expect(row.claim).toBe(bucket);
      // A date crossed RPC and was stored as Better Auth stores it, in epoch milliseconds.
      expect(Math.abs(row.createdAt - Date.now())).toBeLessThan(60_000);
    }

    const signIn = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: people[1], password: 'partition-pass-1' }),
      }),
    );
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    const session = await auth.handler(new Request(`${ORIGIN}/api/auth/get-session`, { headers: { cookie } }));
    expect(((await session.json()) as { user: { email: string } }).user.email).toBe(people[1]);
  });

  it('arms its alarm on a write, and the alarm deletes what is a day past expiry and re-arms for the rest', async () => {
    const DAY = 86_400_000;
    const stub = env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName('k71-prune'));
    const live = Date.now() + DAY;
    await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      const past = Date.now() - 2 * DAY;
      sql.exec("INSERT INTO user (id, name, email) VALUES ('u1', 'Ada', 'ada@example.com')");
      sql.exec("INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('gone', ?, 't1', 0, 'u1'), ('kept', ?, 't2', 0, 'u1')", past, live);
      sql.exec("INSERT INTO partition_claim (kind, key, bucket, expires_at) VALUES ('oauth-token', 'h-gone', 1, ?), ('email', 'ada@example.com', 1, NULL)", past);
    });
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBeNull();
    // A write through the adapter arms it.
    await stub.query('update', { model: 'user', where: [{ field: 'id', value: 'u1' }], update: { name: 'Ada L.' } });
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).not.toBeNull();

    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const after = await runInDurableObject(stub, async (_i, state) => ({
      sessions: [...state.storage.sql.exec('SELECT id FROM session')].map((r) => r.id),
      claims: [...state.storage.sql.exec('SELECT key FROM partition_claim ORDER BY key')].map((r) => r.key),
      alarm: await state.storage.getAlarm(),
    }));
    expect(after).toEqual({ sessions: ['kept'], claims: ['ada@example.com'], alarm: live + DAY });
  });

  it('answers only the adapter\u2019s queries', async () => {
    const stub = partitionStub(0) as unknown as { query(method: string, args: object): Promise<unknown> };
    await expect(() => stub.query('transaction', {})).rejects.toThrow(/answers no 'transaction'/);
  });

  it("runs the issuer's own person operations by name, in the partition the id carries", async () => {
    const issuer = 'k71-people';
    const id = carryingBucket(0x8001, 'PersonOps00000000000000000000000');
    const home = env.AUTH_PARTITION.get(env.AUTH_PARTITION.idFromName(partitionName(issuer, COUNT, partitionOf(0x8001, COUNT))));
    await runInDurableObject(home, (_i, state) => {
      state.storage.sql.exec("INSERT INTO user (id, name, email) VALUES (?, 'Ada', 'ada@people.test')", id);
    });
    const people = durablePeople(env.AUTH_PARTITION, issuer, COUNT);
    await people.ofUser(id, 'recordLogin', id);
    expect(await people.ofUser(id, 'readActivity', id)).toEqual({ lastLoginAt: expect.any(Number), loginsCount: 1 });
    const stub = home as unknown as { personOp(op: string, args: unknown[]): Promise<unknown> };
    await expect(() => stub.personOp('dropEverything', [])).rejects.toThrow(/no person operation 'dropEverything'/);
  });
});
