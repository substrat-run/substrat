import type { SqlExec } from './introspect.js';
import type { PartitionClaims } from './partition-claims.js';
import { carriedBucket, hashedBucket, partitionOf, type Claim } from './partition-route.js';
import { runPersonOp, type PersonOpName, type PersonOps } from './person-ops.js';

/**
 * Where the issuer's own code finds a person's rows (K-71).
 *
 * An issuer that is one object keeps everyone in its own SQLite (`localPeople`). A shared issuer
 * split by person keeps each person in the partition object their id carries, found by email
 * through the email claim, as the partitioned adapter finds them for Better Auth
 * (`src/partitioned-adapter.ts`), and runs a named person operation (`src/person-ops.ts`) there.
 *
 * Both answer `undefined` when nobody is there: an id carrying no partition, or an address no
 * partition holds. On one object an operation runs on the issuer's SQLite before the promise is
 * returned, so a caller that does not wait still sees it done.
 */

type Rest<F> = F extends (sql: SqlExec, ...rest: infer A) => unknown ? A : never;
type Out<F> = F extends (...args: never[]) => infer R ? R : never;

export interface People {
  /** `op` over the store holding the person whose id this is. */
  ofUser<K extends PersonOpName>(userId: string, op: K, ...args: Rest<PersonOps[K]>): Promise<Out<PersonOps[K]> | undefined>;
  /** `op` over the store holding the person this address is claimed for. */
  ofEmail<K extends PersonOpName>(email: string, op: K, ...args: Rest<PersonOps[K]>): Promise<Out<PersonOps[K]> | undefined>;
  /**
   * Give back the claim a row of `ownerId` held, once the issuer's own code has deleted the row
   * (an account's, by provider). Only a claim naming `ownerId` goes: one another person holds is
   * kept. One object keeps no claims, so there it is nothing.
   */
  release(kind: Claim, value: string, ownerId: string): Promise<void>;
  /** `op` over every store that holds people: the issuer's own SQLite, or each partition. */
  everywhere<K extends PersonOpName>(op: K, ...args: Rest<PersonOps[K]>): Promise<void>;
}

/**
 * Remove clients and forget them where their people are (K-71), forgetting FIRST. `targets` are
 * the clients `remove` is about to delete, read the way it reads them. A forget that throws (one
 * partition of 256 reset or overloaded) then leaves the client and the record it is found by in
 * place, so a retry finds it and does both steps again; deleting first would leave that
 * partition's tokens unreachable for good. A client `remove` deletes that was not among `targets`
 * (recorded while the forget awaited) is forgotten after, which is the only order left for it.
 */
export async function forgetThenRemove<T>(
  people: People,
  targets: readonly (string | null)[],
  remove: () => T,
  removedOf: (result: T) => readonly (string | null)[],
): Promise<T> {
  const forgotten = new Set(targets.filter((id): id is string => Boolean(id)));
  for (const clientId of forgotten) await people.everywhere('forgetClient', clientId);
  const result = remove();
  for (const clientId of removedOf(result)) {
    if (clientId && !forgotten.has(clientId)) await people.everywhere('forgetClient', clientId);
  }
  return result;
}

/** Everyone in the issuer's own SQLite. */
export function localPeople(sql: SqlExec): People {
  const run = (op: string, args: readonly unknown[]) => Promise.resolve(runPersonOp(sql, op, args) as never);
  return {
    ofUser: (_userId, op, ...args) => run(op, args),
    ofEmail: (_email, op, ...args) => run(op, args),
    release: async () => undefined,
    everywhere: async (op, ...args) => {
      runPersonOp(sql, op, args);
    },
  };
}

/** One partition, as `People` reaches it: its person operations and its claims. */
export interface PersonStore {
  run(op: PersonOpName, args: readonly unknown[]): Promise<unknown>;
  claims: PartitionClaims;
}

/** Everyone in `count` partitions (a power of two). */
export function partitionedPeople(count: number, store: (index: number) => PersonStore): People {
  partitionOf(0, count); // refuses a count that is not a power of two, at construction
  const inBucket = (bucket: number) => store(partitionOf(bucket, count));
  return {
    async ofUser(userId, op, ...args) {
      const bucket = carriedBucket(userId);
      if (bucket === undefined) return undefined;
      return (await inBucket(bucket).run(op, args)) as never;
    },
    async ofEmail(email, op, ...args) {
      const bucket = await inBucket(await hashedBucket(email)).claims.find('email', email);
      if (bucket === undefined || bucket === null) return undefined;
      return (await inBucket(bucket).run(op, args)) as never;
    },
    async release(kind, value, ownerId) {
      const bucket = carriedBucket(ownerId);
      if (bucket === undefined) return;
      await inBucket(await hashedBucket(value)).claims.release(kind, value, bucket, ownerId);
    },
    async everywhere(op, ...args) {
      await Promise.all(Array.from({ length: count }, (_, index) => store(index).run(op, args)));
    },
  };
}
