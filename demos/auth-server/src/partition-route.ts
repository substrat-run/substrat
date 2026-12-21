/**
 * Where each of Better Auth's queries goes once a shared issuer keeps its people in partitions
 * (K-71, `docs/rfc/tenant-scale.md` §10). Nothing calls this yet: it is the routing table the
 * partitioned adapter will be built on, and the answer to K-71's first question, "whether Better
 * Auth's queries all key on a column a partition can be chosen from".
 *
 * The answer, from every query the issuer's node suites make (`test/partition-census.setup.ts`
 * holds them to it): yes, with four claims.
 *
 *   - A row's own id, its owner's user id, its session's id and a session token are minted by
 *     the partitioned adapter, and each carries its partition's bucket in its first characters
 *     (`carriedBucket`). Better Auth's `create` accepts an id it is handed (`forceAllowId`), so
 *     the adapter is the one place an id is chosen. The one exception is a verification Better
 *     Auth's `reserveVerificationValue` writes under an id of its own, found through a claim
 *     below; a caller-chosen id on any other new row carrying no partition is `unroutable`.
 *   - A new user is placed by the hash of their normalized email, and a verification row by the
 *     hash of its identifier.
 *   - Four lookups key on a value nothing can carry a bucket in, and go through a claim, a small
 *     row in the partition the value hashes to that names where the row is: a user by email (after
 *     an email change the user stays where they were created), an account by provider and account
 *     id (a federated sign-in knows nothing else yet), and an OAuth token by its stored value (the
 *     OAuth provider stores tokens hashed, and its hasher is handed the raw random token alone),
 *     and a verification by the deterministic id `reserveVerificationValue` gives it (its reads
 *     back by that id are what tell an existing reservation from a failed insert).
 *
 * Two queries have no key, and are not one partition's: the admin plugin's user list and count,
 * which ask every partition, and Better Auth's sweep of every expired verification on each
 * lookup, which becomes each partition's own (`own-sweep`): K-71 has every partition prune what
 * it holds from its own alarm.
 *
 * Clients, resources, signing keys and client assertions are the issuer's configuration and stay
 * in the configuration object, as does an OAuth token minted for no person (a machine client's).
 *
 * A query this table cannot place is `unroutable`. That is the census's red: a Better Auth upgrade
 * or a new plugin that looks a person up by something else fails the node suites, rather than
 * the partitioned issuer at run time.
 */

/** The bits of the hash a bucket keeps. A partition count is a power of two at most this wide. */
export const BUCKET_BITS = 16;
/** K-71's starting count: 256 partitions. Doubling reads one more bit of the same bucket. */
export const DEFAULT_PARTITIONS = 256;

/** The issuer's configuration: read-mostly, one object. */
export const CONFIG_MODELS: ReadonlySet<string> = new Set([
  'jwks',
  'oauthClient',
  'oauthResource',
  'oauthClientResource',
  'oauthClientAssertion',
]);

/** A person's rows, kept in that person's partition. */
export const PERSON_MODELS: ReadonlySet<string> = new Set([
  'user',
  'session',
  'account',
  'verification',
  'oauthAccessToken',
  'oauthRefreshToken',
  'oauthConsent',
]);

/** `scim-user-name` is the `userName` a SCIM master provisioned a person under (`scim-store.ts`), lowercased. */
export type Claim = 'email' | 'provider-account' | 'oauth-token' | 'scim-user-name' | 'reservation';

/**
 * Where a query goes.
 *
 * - `partition`, `carried`: the value names its bucket itself (an id or token the adapter minted).
 * - `partition`, `hashed`: the bucket is the hash of the normalized value.
 * - `claim`: the claim row in the partition `value` hashes to says where the row is.
 * - `fan-out`: a read asked of every partition, its answers merged, or a client's tokens and
 *   consents deleted in every partition with the client. Only the queries `FAN_OUT` and the
 *   client deletion name are: any other that names no partition is `unroutable`.
 * - `own-sweep`: an expiry sweep each partition runs over its own rows, from its own alarm.
 */
export type Route =
  | { to: 'config' }
  | { to: 'partition'; from: 'carried' | 'hashed'; field: string; value: string }
  | { to: 'claim'; claim: Claim; value: string }
  | { to: 'fan-out' }
  | { to: 'own-sweep' }
  | { to: 'unroutable'; reason: string };

/** Better Auth's adapter `where` clause, as its adapter interface hands it over. */
export interface WhereClause {
  field: string;
  value: unknown;
  operator?: string;
  connector?: 'AND' | 'OR';
}

export type QueryMethod =
  | 'create'
  | 'findOne'
  | 'findMany'
  | 'count'
  | 'update'
  | 'updateMany'
  | 'delete'
  | 'deleteMany'
  | 'consumeOne'
  | 'incrementOne';

export interface Query {
  method: QueryMethod;
  model: string;
  where?: readonly WhereClause[];
  /** A `create`'s row, before an id is chosen. */
  data?: Record<string, unknown>;
  /** The models a read joins in. */
  join?: readonly string[];
}

/**
 * The reads that ask every partition, each named: the admin plugin's user list and count, under
 * whatever filter or search the operator gives it. A read of another model, or a user read the
 * admin plugin does not make, is no every-partition question: it is `unroutable`, so it fails the
 * census instead of asking all 256 partitions on each request.
 */
const FAN_OUT: Readonly<Record<string, ReadonlySet<QueryMethod>>> = {
  user: new Set<QueryMethod>(['findMany', 'count']),
};

/**
 * How each person model is looked up, first match wins. `carried` reads the bucket off the value,
 * `hashed` hashes it, and a claim goes through its claim row. Account's provider lookup names two
 * fields, joined as `providerId:accountId`.
 */
type Lookup =
  | { field: string; from: 'carried' | 'hashed' }
  | { field: string; claim: Claim }
  | { fields: readonly [string, string]; claim: Claim };

const LOOKUPS: Record<string, readonly Lookup[]> = {
  user: [
    { field: 'id', from: 'carried' },
    { field: 'email', claim: 'email' },
  ],
  session: [
    { field: 'id', from: 'carried' },
    { field: 'token', from: 'carried' },
    { field: 'userId', from: 'carried' },
  ],
  account: [
    { field: 'id', from: 'carried' },
    { field: 'userId', from: 'carried' },
    { fields: ['providerId', 'accountId'], claim: 'provider-account' },
  ],
  verification: [
    { field: 'id', from: 'carried' },
    { field: 'identifier', from: 'hashed' },
  ],
  oauthAccessToken: [
    { field: 'id', from: 'carried' },
    { field: 'userId', from: 'carried' },
    { field: 'sessionId', from: 'carried' },
    { field: 'token', claim: 'oauth-token' },
  ],
  oauthRefreshToken: [
    { field: 'id', from: 'carried' },
    { field: 'userId', from: 'carried' },
    { field: 'sessionId', from: 'carried' },
    { field: 'token', claim: 'oauth-token' },
  ],
  oauthConsent: [
    { field: 'id', from: 'carried' },
    { field: 'userId', from: 'carried' },
  ],
};

/** Where a new row is placed: the field of its data that decides its partition. */
const PLACEMENT: Record<string, { field: string; from: 'carried' | 'hashed' }> = {
  user: { field: 'email', from: 'hashed' },
  session: { field: 'userId', from: 'carried' },
  account: { field: 'userId', from: 'carried' },
  verification: { field: 'identifier', from: 'hashed' },
  oauthAccessToken: { field: 'userId', from: 'carried' },
  oauthRefreshToken: { field: 'userId', from: 'carried' },
  oauthConsent: { field: 'userId', from: 'carried' },
};

/** The models whose rows sit in their user's partition, so a join between them stays in one object. */
const PLACED_WITH_THEIR_USER: ReadonlySet<string> = new Set([
  'user',
  'session',
  'account',
  'oauthAccessToken',
  'oauthRefreshToken',
  'oauthConsent',
]);

/** What names a client and lives beside a person: deleted in every partition with the client. */
const HELD_FOR_A_CLIENT: ReadonlySet<string> = new Set(['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent']);

/** The models whose row may belong to no person, and then stays in the configuration object. */
export const MAY_BELONG_TO_NOBODY: ReadonlySet<string> = new Set(['oauthAccessToken', 'oauthRefreshToken']);

/** An equality on `field`, ANDed with the rest: the only condition a partition can be chosen from. */
function equalityOn(where: readonly WhereClause[], field: string): string | undefined {
  const clause = where.find((w) => w.field === field);
  if (!clause) return undefined;
  if (clause.operator !== undefined && clause.operator !== 'eq') return undefined;
  return typeof clause.value === 'string' && clause.value !== '' ? clause.value : undefined;
}

/**
 * An `in` on `field`, ANDed with the rest, whose values all carry one bucket: the first of them, which
 * names it. Better Auth revokes a session's tokens at sign-out this way, by the ids it read by the
 * session (`applyBackchannelLogoutPlan` in `@better-auth/oauth-provider`), so they are one person's
 * and in one partition. Values in several partitions, or one carrying none, are no single partition's.
 */
function carriedInOn(where: readonly WhereClause[], field: string): string | undefined {
  const clause = where.find((w) => w.field === field);
  if (clause?.operator !== 'in' || !Array.isArray(clause.value) || clause.value.length === 0) return undefined;
  const values = clause.value as unknown[];
  if (!values.every((v): v is string => typeof v === 'string')) return undefined;
  const bucket = carriedBucket(values[0]!);
  if (bucket === undefined || values.some((v) => carriedBucket(v) !== bucket)) return undefined;
  return values[0];
}

/** Where `query` goes. Pure; resolving a `hashed` value or a claim to a bucket is the caller's. */
export function routeQuery(query: Query): Route {
  const { model, method } = query;
  if (CONFIG_MODELS.has(model)) return { to: 'config' };
  if (!PERSON_MODELS.has(model)) return { to: 'unroutable', reason: `no partition rule for model '${model}'` };
  // A join is read in the same object as its base row, so it may reach only the same person's rows.
  const strayJoin = query.join?.find((m) => !PLACED_WITH_THEIR_USER.has(m) || model === 'verification');
  if (strayJoin !== undefined) return { to: 'unroutable', reason: `${model} joins ${strayJoin}, which is not kept beside it` };

  if (method === 'create') {
    // An id is chosen below this table, by the partitioned adapter, so a create that already holds
    // one had it chosen by its caller. Only Better Auth's `reserveVerificationValue` does, and its
    // reads back by that id go through the `reservation` claim; any other such id names no partition.
    const id = query.data?.id;
    if (typeof id === 'string' && id !== '' && model !== 'verification' && carriedBucket(id) === undefined) {
      return { to: 'unroutable', reason: `a new ${model}'s id is chosen by its caller and carries no partition` };
    }
    const place = PLACEMENT[model]!;
    const value = query.data?.[place.field];
    if (typeof value === 'string' && value !== '') return { to: 'partition', from: place.from, field: place.field, value };
    if (MAY_BELONG_TO_NOBODY.has(model) && (value === undefined || value === null)) return { to: 'config' };
    return { to: 'unroutable', reason: `a new ${model} names no ${place.field}` };
  }

  const where = query.where ?? [];
  // An OR can match rows in several partitions, so it is no single partition's question.
  const anyOr = where.some((w) => w.connector === 'OR');
  if (!anyOr) {
    for (const lookup of LOOKUPS[model]!) {
      if ('fields' in lookup) {
        const [a, b] = lookup.fields.map((f) => equalityOn(where, f));
        if (a !== undefined && b !== undefined) return { to: 'claim', claim: lookup.claim, value: `${a}:${b}` };
        continue;
      }
      const value = equalityOn(where, lookup.field) ?? (lookup.field === 'id' && 'from' in lookup ? carriedInOn(where, 'id') : undefined);
      if (value === undefined) continue;
      if ('claim' in lookup) return { to: 'claim', claim: lookup.claim, value };
      // Better Auth's `reserveVerificationValue` gives its row a deterministic id carrying no
      // bucket, and reads it back by that id: the row's `reservation` claim says where it is.
      if (model === 'verification' && lookup.field === 'id' && carriedBucket(value) === undefined) {
        return { to: 'claim', claim: 'reservation', value };
      }
      return { to: 'partition', from: lookup.from, field: lookup.field, value };
    }
  }

  // Better Auth's own sweep of expired verifications, on every lookup: each partition's alarm.
  if (
    model === 'verification' &&
    (method === 'findMany' || method === 'deleteMany') &&
    where.length > 0 &&
    where.every((w) => w.field === 'expiresAt' && w.operator === 'lt' && w.connector !== 'OR')
  ) {
    return { to: 'own-sweep' };
  }
  if (FAN_OUT[model]?.has(method)) return { to: 'fan-out' };
  // A client's tokens and consents, which no foreign key from the client reaches across objects.
  if (method === 'deleteMany' && HELD_FOR_A_CLIENT.has(model) && where.length === 1 && equalityOn(where, 'clientId') !== undefined) {
    return { to: 'fan-out' };
  }
  return {
    to: 'unroutable',
    reason: `${method} on ${model} by ${where.map((w) => `${w.field}${w.operator ? `:${w.operator}` : ''}`).join(',') || 'nothing'} names no partition`,
  };
}

/**
 * What the adapter mints, exactly: four hex digits, `_`, then Better Auth's own 32 alphanumerics
 * (its ids, and its session tokens, `generateId(32)`). Anchored to the length, so no other value is
 * read as carrying a bucket: Better Auth's reservation id is 43 characters of base64url, and about
 * one identifier in 55,000 hashes to one starting with four hex digits and `_`.
 */
const CARRIED = /^([0-9a-f]{4})_[A-Za-z0-9]{32}$/;

/** The bucket an id or token the partitioned adapter minted carries, or `undefined` for any other. */
export function carriedBucket(value: string): number | undefined {
  const m = CARRIED.exec(value);
  return m ? Number.parseInt(m[1]!, 16) : undefined;
}

/** An id or token carrying `bucket`, around `random` (Better Auth's own 32 alphanumerics). */
export function carryingBucket(bucket: number, random: string): string {
  if (!Number.isInteger(bucket) || bucket < 0 || bucket >= 1 << BUCKET_BITS) throw new RangeError(`bucket ${bucket} out of range`);
  if (!/^[A-Za-z0-9]{32}$/.test(random)) throw new RangeError('an id carrying a bucket ends in 32 alphanumerics');
  return `${bucket.toString(16).padStart(4, '0')}_${random}`;
}

/** The normal form a hashed value is hashed in: an email or identifier, trimmed and lowercased. */
export function normalizedKey(value: string): string {
  return value.trim().toLowerCase();
}

/** The bucket a value hashes to: the first {@link BUCKET_BITS} bits of SHA-256 of its normal form. */
export async function hashedBucket(value: string): Promise<number> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizedKey(value))));
  return (digest[0]! << 8) | digest[1]!;
}

/**
 * The partition a bucket is in, out of `count` partitions: the bucket's top bits. `count` is a
 * power of two, so doubling it splits partition `p` into `2p` and `2p + 1` and moves no row to any
 * other partition.
 */
export function partitionOf(bucket: number, count: number = DEFAULT_PARTITIONS): number {
  if (!Number.isInteger(count) || count < 1 || count > 1 << BUCKET_BITS || (count & (count - 1)) !== 0) {
    throw new RangeError(`partition count ${count} is not a power of two up to ${1 << BUCKET_BITS}`);
  }
  return bucket >>> (BUCKET_BITS - Math.log2(count));
}
