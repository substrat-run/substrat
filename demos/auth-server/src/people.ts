import type { SqlExec } from './introspect.js';
import type { ClaimAnswer, PartitionClaims } from './partition-claims.js';
import { carriedBucket, hashedBucket, partitionOf, type Claim } from './partition-route.js';
import { holding, PersonLocks, type PersonLock } from './person-locks.js';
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
 *
 * Each operation is one transaction in the store it runs in, so one that writes several rows
 * (a whole-set place report) lands entirely or not at all THERE. `everywhere` is one transaction
 * per store and none across them: what it runs is written to be repeated.
 */

type Rest<F> = F extends (sql: SqlExec, ...rest: infer A) => unknown ? A : never;
type Out<F> = F extends (...args: never[]) => infer R ? R : never;

export interface People {
  /** `op` over the store holding the person whose id this is. */
  ofUser<K extends PersonOpName>(userId: string, op: K, ...args: Rest<PersonOps[K]>): Promise<Out<PersonOps[K]> | undefined>;
  /** `op` over the store holding the person this address is claimed for. */
  ofEmail<K extends PersonOpName>(email: string, op: K, ...args: Rest<PersonOps[K]>): Promise<Out<PersonOps[K]> | undefined>;
  /** `op` over the store holding the person `value` is claimed for, as `kind`. */
  ofClaim<K extends PersonOpName>(kind: Claim, value: string, op: K, ...args: Rest<PersonOps[K]>): Promise<Out<PersonOps[K]> | undefined>;
  /**
   * Claim `value` for the person `ownerId`, before the issuer's own code writes the row that holds
   * it: `'taken'` when this call wrote the claim, `'held'` when they already held it (so it is
   * not this caller's to give back on a failure), `false` when a unique claim is held by somebody
   * else, in their partition or this one. One object keeps no claims, and its own unique indexes refuse a duplicate, so
   * there it is always `'held'`.
   */
  claim(kind: Claim, value: string, ownerId: string): Promise<ClaimAnswer>;
  /**
   * Give back the claim a row of `ownerId` held, once the issuer's own code has deleted the row
   * (an account's, by provider). Only a claim naming `ownerId` goes: one another person holds is
   * kept. One object keeps no claims, so there it is nothing.
   */
  release(kind: Claim, value: string, ownerId: string): Promise<void>;
  /** `op` over every store that holds people: the issuer's own SQLite, or each partition. Each store's answer. */
  everywhere<K extends PersonOpName>(op: K, ...args: Rest<PersonOps[K]>): Promise<Out<PersonOps[K]>[]>;
  /**
   * Whether the people are in the issuer's own SQLite, where a write to them can join the issuer's
   * own transaction. A partitioned issuer's cannot, so it does them after its own commits.
   */
  readonly inOneObject: boolean;
  /**
   * Run `fn` holding the person's lock (`src/person-locks.ts`), where the person is: their writes
   * that read, claim, apply and give back across several awaits run one at a time.
   */
  exclusive<T>(personId: string, fn: () => Promise<T>): Promise<T>;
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

/** A store's transaction: the DO's `storage.transactionSync`, better-sqlite3's `transaction`. */
export type Transaction = <T>(fn: () => T) => T;

/**
 * Everyone in the issuer's own SQLite. `transaction` makes each operation one; `locks` is the
 * object's own, kept by the object across requests, so `exclusive` holds across them.
 */
export function localPeople(sql: SqlExec, transaction: Transaction = (fn) => fn(), locks: PersonLock = new PersonLocks()): People {
  const run = (op: string, args: readonly unknown[]) => {
    try {
      return Promise.resolve(transaction(() => runPersonOp(sql, op, args)) as never);
    } catch (e) {
      return Promise.reject(e);
    }
  };
  return {
    ofUser: (_userId, op, ...args) => run(op, args),
    ofEmail: (_email, op, ...args) => run(op, args),
    ofClaim: (_kind, _value, op, ...args) => run(op, args),
    claim: async () => 'held',
    release: async () => undefined,
    everywhere: async (op, ...args) => [await run(op, args)],
    inOneObject: true,
    exclusive: (personId, fn) => holding(locks, personId, fn),
  };
}

/** One partition, as `People` reaches it: its person operations and its claims. */
export interface PersonStore {
  run(op: PersonOpName, args: readonly unknown[]): Promise<unknown>;
  claims: PartitionClaims;
  /** The partition's locks on its people (`src/person-locks.ts`). */
  locks: PersonLock;
}

/** Everyone in `count` partitions (a power of two). */
export function partitionedPeople(count: number, store: (index: number) => PersonStore): People {
  partitionOf(0, count); // refuses a count that is not a power of two, at construction
  const inBucket = (bucket: number) => store(partitionOf(bucket, count));
  const people: People = {
    async ofUser(userId, op, ...args) {
      const bucket = carriedBucket(userId);
      if (bucket === undefined) return undefined;
      return (await inBucket(bucket).run(op, args)) as never;
    },
    ofEmail: (email, op, ...args) => people.ofClaim('email', email, op, ...args),
    async ofClaim(kind, value, op, ...args) {
      const bucket = await inBucket(await hashedBucket(value)).claims.find(kind, value);
      if (bucket === undefined || bucket === null) return undefined;
      return (await inBucket(bucket).run(op, args)) as never;
    },
    async claim(kind, value, ownerId) {
      const bucket = carriedBucket(ownerId);
      if (bucket === undefined) throw new RangeError(`'${ownerId}' carries no partition`);
      return inBucket(await hashedBucket(value)).claims.put(kind, value, bucket, ownerId);
    },
    async release(kind, value, ownerId) {
      const bucket = carriedBucket(ownerId);
      if (bucket === undefined) return;
      await inBucket(await hashedBucket(value)).claims.release(kind, value, bucket, ownerId);
    },
    async everywhere(op, ...args) {
      return (await Promise.all(Array.from({ length: count }, (_, index) => store(index).run(op, args)))) as never;
    },
    inOneObject: false,
    async exclusive(personId, fn) {
      const bucket = carriedBucket(personId);
      // An id carrying no partition names nobody, so there is nobody to write: nothing to hold.
      if (bucket === undefined) return fn();
      return holding(inBucket(bucket).locks, personId, fn);
    },
  };
  return people;
}
