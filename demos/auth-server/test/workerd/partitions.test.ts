/**
 * A shared issuer's partitions as Durable Objects (K-71, `AuthPartitionDO` in `src/auth-do.ts`):
 * Better Auth over the partitioned adapter, with each partition a real object reached by RPC, as the worker is
 * uploaded. The node suite (`test/partitioned-adapter.test.ts`) holds the routing over stores in
 * one process; this holds what only workerd has: the object, its own schema, and a query and
 * its dates crossing RPC.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { buildAuth } from '../../src/auth.js';
import { partitionedAdapter } from '../../src/partitioned-adapter.js';
import { durablePartitions, partitionName } from '../../src/partition-rpc.js';
import { carriedBucket, hashedBucket, partitionOf } from '../../src/partition-route.js';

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

  it('answers only the adapter\u2019s queries', async () => {
    const stub = partitionStub(0) as unknown as { query(method: string, args: object): Promise<unknown> };
    await expect(() => stub.query('transaction', {})).rejects.toThrow(/answers no 'transaction'/);
  });
});
