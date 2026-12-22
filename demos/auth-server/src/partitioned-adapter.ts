import type { DBAdapter, DBAdapterInstance, Where } from 'better-auth';
import type { ClaimAnswer, ClaimedBucket, ClaimOwner, PartitionClaims } from './partition-claims.js';
import {
  carriedBucket,
  carryingBucket,
  hashedBucket,
  MAY_BELONG_TO_NOBODY,
  partitionOf,
  routeQuery,
  type Claim,
  type QueryMethod,
  type Route,
} from './partition-route.js';
import { holding, type PersonLock } from './person-locks.js';

/**
 * Better Auth's database, over a shared issuer's partitions (K-71, `docs/rfc/tenant-scale.md` §10).
 *
 * One adapter in front of a configuration adapter and `count` partition adapters. Each query goes
 * where `routeQuery` says (`src/partition-route.ts`):
 *
 *   - A new row is placed by its user's bucket, or a new user by the hash of their email, and is
 *     given an id carrying that bucket; a new session's token carries it too. Better Auth's
 *     `create` takes the id it is handed (`forceAllowId`), so this is the one place one is chosen.
 *   - A lookup by email, by provider account or by OAuth token reads its claim first, in the
 *     partition the value hashes to, and asks the partition the claim names. No claim is no row.
 *   - Creating a user, an account or an OAuth token writes its claim BEFORE its row, so a row is
 *     never reachable only by id: a failed row leaves a claim pointing at a partition that answers
 *     "no such row". Changing or deleting a user's email, or deleting an account, releases the
 *     claim AFTER the row is gone.
 *   - A write of a person's own rows, their user or one of their accounts (a change of address or
 *     name, a sign-in method linked or unlinked, a deletion), holds that person's lock in their
 *     partition (`src/person-locks.ts`), the one a SCIM change and an erasure hold, from the read it
 *     releases claims from to its last release: interleaved, two writers can leave a claim on a
 *     value no row holds, or a row value no claim holds.
 *   - The admin plugin's user list and count ask every partition and merge the answers.
 *   - Deleting a client first deletes its tokens and consents in every partition and in the
 *     configuration object, as the foreign key from them to the client did on one object. A
 *     token's claim is left to expire with it: it now leads to a partition with no such row.
 *   - A new client that names the person registering it is refused when that person does not exist,
 *     as the foreign key refused it on one object. It is checked and written under their lock, the
 *     one an erasure holds, so no client is left naming a person erased meanwhile.
 *
 * Better Auth runs its callbacks without a transaction on the issuer's SQLite (the drizzle
 * adapter's `transaction` is off), and this adapter does the same: each single query is as
 * atomic as the one partition it runs in, which is what Better Auth relies on.
 *
 * The issuer object builds Better Auth on it, over its partition objects, once its partition
 * switch is on (`src/partition-switch.ts`, `AuthServerDO` in `src/auth-do.ts`).
 */

/** One partition: its Better Auth adapter, its claims, and its locks on its people. */
export interface Partition {
  adapter: DBAdapterInstance;
  claims: PartitionClaims;
  locks: PersonLock;
}

/** A shared issuer's storage: the configuration object, and `count` partitions (a power of two). */
export interface PartitionLayout {
  count: number;
  config: DBAdapterInstance;
  partition(index: number): Partition;
}

/** A query no partition can answer: an id carrying no bucket, a key nobody routes. */
export class PartitionRouteError extends Error {
  override name = 'PartitionRouteError';
}

/** 32 alphanumerics, Better Auth's own id alphabet and length. */
export function randomAlphanumeric(length = 32): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const out: string[] = [];
  // Rejection sampling: 248 is the largest multiple of 62 under 256, so no symbol is favoured.
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < 248 && out.length < length) out.push(alphabet[byte % 62]!);
    }
  }
  return out.join('');
}

type Args = { model: string; where?: Where[]; join?: unknown; data?: Record<string, unknown>; update?: Record<string, unknown> } & Record<string, unknown>;
type Inner = { adapter: DBAdapter; claims: PartitionClaims; locks: PersonLock; bucket?: number };

/** The empty answer of each method, for a lookup nothing claims. */
const NOTHING: Record<QueryMethod, unknown> = {
  create: null,
  findOne: null,
  findMany: [],
  count: 0,
  update: null,
  updateMany: 0,
  delete: undefined,
  deleteMany: 0,
  consumeOne: null,
  incrementOne: null,
};

type ClaimOfRow = { kind: Claim; value: string; owner: ClaimOwner };

/** The person a row belongs to: `field`'s value, or nobody. */
const personOf = (row: Record<string, unknown>, field: string): ClaimOwner => (typeof row[field] === 'string' ? (row[field] as string) : null);

/**
 * The claim a model's row is reachable by, the value it is claimed under, and its owner: the
 * person whose row it is (a user is their own), or nobody (a reservation, a machine client's token).
 */
function claimOf(model: string, row: Record<string, unknown>): ClaimOfRow | undefined {
  if (model === 'user' && typeof row.email === 'string') return { kind: 'email', value: row.email, owner: personOf(row, 'id') };
  if (model === 'account' && typeof row.providerId === 'string' && typeof row.accountId === 'string') {
    return { kind: 'provider-account', value: `${row.providerId}:${row.accountId}`, owner: personOf(row, 'userId') };
  }
  if ((model === 'oauthAccessToken' || model === 'oauthRefreshToken') && typeof row.token === 'string') {
    return { kind: 'oauth-token', value: row.token, owner: personOf(row, 'userId') };
  }
  if (model === 'verification' && typeof row.id === 'string' && carriedBucket(row.id) === undefined) {
    return { kind: 'reservation', value: row.id, owner: null };
  }
  return undefined;
}

/**
 * What names a client and lives beside a person, so no foreign key reaches it from the client:
 * deleted with the client, in every partition. An access token goes before the refresh token it
 * names.
 */
const HELD_FOR_A_CLIENT = ['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent'] as const;

/** The models whose rows are a person's own, and the field naming the person. */
const PERSON_FIELD: Readonly<Record<string, string>> = { user: 'id', account: 'userId' };

/** The methods that write a row. */
const WRITES: ReadonlySet<string> = new Set(['update', 'updateMany', 'delete', 'deleteMany']);

/** Released when the row goes; a token's claim instead expires with the token. */
const RELEASED_WITH_ROW: ReadonlySet<string> = new Set(['user', 'account']);

function epochMs(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return undefined;
}

export function partitionedAdapter(layout: PartitionLayout, mint: () => string = randomAlphanumeric): DBAdapterInstance {
  partitionOf(0, layout.count); // refuses a count that is not a power of two, at construction
  return (options) => {
    const config = layout.config(options);
    const built = new Map<number, Inner>();
    const partition = (index: number): Inner => {
      let inner = built.get(index);
      if (!inner) {
        const p = layout.partition(index);
        inner = { adapter: p.adapter(options), claims: p.claims, locks: p.locks };
        built.set(index, inner);
      }
      return inner;
    };
    const ofBucket = (bucket: number): Inner => ({ ...partition(partitionOf(bucket, layout.count)), bucket });
    /** A value's claim is kept in the partition the value hashes to. */
    const claimsFor = async (value: string): Promise<PartitionClaims> => ofBucket(await hashedBucket(value)).claims;

    const carried = (field: string, value: string): number => {
      const bucket = carriedBucket(value);
      if (bucket === undefined) throw new PartitionRouteError(`${field} '${value}' carries no partition`);
      return bucket;
    };

    /** Where a routed query runs: a partition, the configuration object, or nowhere. */
    async function resolve(route: Route): Promise<Inner | 'config' | 'nowhere'> {
      switch (route.to) {
        case 'config':
          return 'config';
        case 'partition': {
          if (route.from === 'hashed') return ofBucket(await hashedBucket(route.value));
          // Every row's id is minted carrying its bucket, so one carrying none matches no row: a
          // mistyped or pre-partition id reads as not found, as it did on one object.
          const bucket = carriedBucket(route.value);
          return bucket === undefined ? 'nowhere' : ofBucket(bucket);
        }
        case 'claim': {
          const claimed: ClaimedBucket | undefined = await (await claimsFor(route.value)).find(route.claim, route.value);
          if (claimed === undefined) return 'nowhere';
          return claimed === null ? 'config' : ofBucket(claimed);
        }
        default:
          throw new PartitionRouteError(`resolve: ${route.to}`);
      }
    }

    /**
     * Run `fn` holding each person's lock, in their partition, one after another in id order so two
     * writers holding several cannot wait for each other. An id carrying no partition names nobody.
     */
    async function holdingEach<T>(personIds: readonly string[], fn: () => Promise<T>): Promise<T> {
      const [first, ...rest] = [...new Set(personIds)].sort();
      if (first === undefined) return fn();
      const bucket = carriedBucket(first);
      if (bucket === undefined) return holdingEach(rest, fn);
      return holding(ofBucket(bucket).locks, first, () => holdingEach(rest, fn));
    }

    async function put(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner, expiresAt?: number): Promise<ClaimAnswer> {
      const answer = await (await claimsFor(value)).put(kind, value, bucket, owner, expiresAt);
      if (!answer) throw new PartitionRouteError(`${kind} is already claimed`);
      return answer;
    }

    async function release(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner): Promise<void> {
      await (await claimsFor(value)).release(kind, value, bucket, owner);
    }

    async function create(args: Args): Promise<unknown> {
      const { model } = args;
      const data = { ...(args.data ?? {}) };
      const route = routeQuery({ method: 'create', model, data });
      if (route.to === 'unroutable') throw new PartitionRouteError(route.reason);
      if (route.to === 'config') {
        const claim = claimOf(model, data);
        if (claim) await put(claim.kind, claim.value, null, claim.owner, epochMs(data.expiresAt));
        const registrant = model === 'oauthClient' ? personOf(data, 'userId') : null;
        if (registrant === null) return config.create(args as never);
        return holdingEach([registrant], async () => {
          if (!(await run('findOne', { model: 'user', where: [{ field: 'id', value: registrant }] }))) {
            throw new PartitionRouteError('a new client names a person who does not exist');
          }
          return config.create(args as never);
        });
      }
      if (route.to !== 'partition') throw new PartitionRouteError(`create: ${route.to}`);
      const bucket = route.from === 'carried' ? carried(route.field, route.value) : await hashedBucket(route.value);
      if (data.id === undefined || data.id === null) {
        data.id = carryingBucket(bucket, mint());
      } else if (model !== 'verification' && carriedBucket(String(data.id)) !== bucket) {
        // Better Auth's deterministic reservation id may stay as it is, and its `reservation`
        // claim finds it again; any other row is found by its id, which must carry its bucket.
        throw new PartitionRouteError(`a new ${model}'s id does not carry its partition`);
      }
      if (model === 'session' && typeof data.token === 'string') data.token = carryingBucket(bucket, data.token);
      const write = async () => {
        const claim = claimOf(model, data);
        if (claim) await put(claim.kind, claim.value, bucket, claim.owner, epochMs(data.expiresAt));
        return ofBucket(bucket).adapter.create({ ...args, data, forceAllowId: true } as never);
      };
      // A new user is nobody else's to write yet; a sign-in method linked to one is theirs.
      return model === 'account' && typeof data.userId === 'string' ? holdingEach([data.userId], write) : write();
    }

    /** Every partition's answer to a read, merged: concatenated, sorted, then paged. */
    async function fanOut(method: 'findMany' | 'count' | 'deleteMany', args: Args): Promise<unknown> {
      const indexes = Array.from({ length: layout.count }, (_, i) => i);
      if (method === 'deleteMany') {
        // A client's rows: in every partition, and a token belonging to nobody in the configuration.
        const counts = await Promise.all(indexes.map((i) => partition(i).adapter.deleteMany(args as never)));
        const nobody = MAY_BELONG_TO_NOBODY.has(args.model) ? await config.deleteMany(args as never) : 0;
        return counts.reduce((a, b) => a + b, nobody);
      }
      if (method === 'count') {
        const counts = await Promise.all(indexes.map((i) => partition(i).adapter.count(args as never)));
        return counts.reduce((a, b) => a + b, 0);
      }
      const offset = typeof args.offset === 'number' ? args.offset : 0;
      const limit = typeof args.limit === 'number' ? args.limit : undefined;
      // Each partition returns its first rows in the merge's own order, or a page is a slice of
      // insertion-order prefixes and skips people: the default order is handed down too.
      const sortBy = (args.sortBy as { field: string; direction: 'asc' | 'desc' } | undefined) ?? { field: 'id', direction: 'asc' };
      const each = { ...args, sortBy, offset: undefined, limit: limit === undefined ? undefined : offset + limit };
      const pages = await Promise.all(indexes.map((i) => partition(i).adapter.findMany(each as never)));
      const sign = sortBy.direction === 'desc' ? -1 : 1;
      const rows = (pages.flat() as Record<string, unknown>[]).sort((a, b) => {
        const x = a[sortBy.field] as never;
        const y = b[sortBy.field] as never;
        return x < y ? -sign : x > y ? sign : 0;
      });
      return rows.slice(offset, limit === undefined ? undefined : offset + limit);
    }

    /** A client's tokens and consents, each model a fan-out (`routeQuery`). */
    async function deleteHeldFor(clientId: string): Promise<void> {
      for (const model of HELD_FOR_A_CLIENT) await run('deleteMany', { model, where: [{ field: 'clientId', value: clientId }] });
    }

    async function run(method: Exclude<QueryMethod, 'create'>, args: Args): Promise<unknown> {
      const { model } = args;
      const route = routeQuery({
        method,
        model,
        where: args.where,
        join: args.join && typeof args.join === 'object' ? Object.keys(args.join) : undefined,
      });
      if (route.to === 'unroutable') throw new PartitionRouteError(route.reason);
      if (route.to === 'own-sweep') return NOTHING[method];
      if (route.to === 'fan-out') return fanOut(method as 'findMany' | 'count' | 'deleteMany', args);
      const target = await resolve(route);
      if (target === 'nowhere') return NOTHING[method];
      const adapter = target === 'config' ? config : target.adapter;
      const bucket: ClaimedBucket = target === 'config' ? null : (target.bucket ?? null);
      const call = (m: string, a: Args) => (adapter as unknown as Record<string, (a: Args) => Promise<unknown>>)[m]!(a);
      const field = PERSON_FIELD[model];
      if (field === undefined || !WRITES.has(method)) return write(method, args, call, bucket);
      // Whose rows these are, read before the lock; the write reads them again under it.
      const rows = (await call('findMany', { model, where: args.where })) as Record<string, unknown>[];
      const persons = rows.map((row) => personOf(row, field)).filter((id): id is string => id !== null);
      return holdingEach(persons, () => write(method, args, call, bucket));
    }

    /** A routed query in one store, giving back the claims of what it replaced or removed. */
    async function write(
      method: Exclude<QueryMethod, 'create'>,
      args: Args,
      call: (m: string, a: Args) => Promise<unknown>,
      bucket: ClaimedBucket,
    ): Promise<unknown> {
      const { model } = args;
      // A user's new email is claimed before it is written, and the old one released after.
      const newEmail = model === 'user' && typeof args.update?.email === 'string' ? args.update.email : undefined;
      if (newEmail !== undefined && method === 'updateMany') {
        throw new PartitionRouteError('updateMany cannot change a user\u2019s email on a partitioned issuer');
      }
      const releasing =
        RELEASED_WITH_ROW.has(model) && (method === 'delete' || method === 'deleteMany' || method === 'consumeOne' || newEmail !== undefined);
      const before = releasing
        ? ((await call('findMany', { model, where: args.where })) as Record<string, unknown>[])
        : [];
      // A claim this change takes names this user, not the one the address hashes to, so a failed
      // or empty update must give it back, or the address is locked for everyone else. Only a claim
      // this call wrote is its to give back: one the user already held stays theirs.
      let took = false;
      const owner = newEmail === undefined ? null : personOf(before[0] ?? {}, 'id');
      if (newEmail !== undefined) {
        // Nobody to update, so no address to claim for them.
        if (owner === null) return NOTHING[method];
        took = (await put('email', newEmail, bucket, owner)) === 'taken';
      }
      if (model === 'oauthClient' && (method === 'delete' || method === 'deleteMany')) {
        const clients = (await call('findMany', { model, where: args.where })) as { clientId?: unknown }[];
        for (const { clientId } of clients) if (typeof clientId === 'string') await deleteHeldFor(clientId);
      }
      let result: unknown;
      try {
        result = await call(method, args);
      } catch (error) {
        if (took) await release('email', newEmail!, bucket, owner);
        throw error;
      }
      if (took && (result === null || result === undefined)) {
        await release('email', newEmail!, bucket, owner);
        return result;
      }
      for (const row of before) {
        const claim = claimOf(model, row);
        if (!claim) continue;
        if (newEmail !== undefined && claim.value.toLowerCase() === newEmail.trim().toLowerCase()) continue;
        await release(claim.kind, claim.value, bucket, claim.owner);
      }
      return result;
    }

    const adapter = {
      id: 'partitioned',
      create: (args: Args) => create(args),
      findOne: (args: Args) => run('findOne', args),
      findMany: (args: Args) => run('findMany', args),
      count: (args: Args) => run('count', args),
      update: (args: Args) => run('update', args),
      updateMany: (args: Args) => run('updateMany', args),
      delete: (args: Args) => run('delete', args),
      deleteMany: (args: Args) => run('deleteMany', args),
      consumeOne: (args: Args) => run('consumeOne', args),
      incrementOne: (args: Args) => run('incrementOne', args),
      // As the issuer's drizzle adapter: no transaction, each query atomic in its own partition.
      transaction: <R>(callback: (trx: DBAdapter) => Promise<R>) => callback(adapter),
      options: config.options,
    } as unknown as DBAdapter;
    return adapter;
  };
}
