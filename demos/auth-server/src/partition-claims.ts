import type { SqlExec } from './introspect.js';
import { normalizedKey, type Claim } from './partition-route.js';

/**
 * K-71's claims, in one partition's own SQLite (`partition_claim`, `db/ddl.generated.ts`).
 *
 * A claim answers a lookup by a value that carries no bucket (`src/partition-route.ts`): it is
 * kept in the partition the value hashes to, and names the bucket of the partition the row is in,
 * or `null` for the configuration object. Each operation is one statement in one object, so a
 * claim is as atomic as the object it is in.
 *
 * - `email` is unique: claiming an address another person holds is refused, which is what keeps
 *   an address unique across partitions after an email change has left a person in the partition
 *   their first address chose. It holds until released. A second claim for the same bucket is
 *   kept rather than refused: that row lands in the same partition, whose `user.email UNIQUE`
 *   refuses a duplicate itself.
 * - `scim-user-name` is unique in the same way: the `userName` a SCIM master provisioned a person
 *   under, which `scim_user.user_name UNIQUE` holds only within one partition.
 * - A BankID's `provider-account` claim (`bankid:<personal number>`) is unique in the same way: a
 *   personal number belongs to one person, and `account (provider_id, account_id) UNIQUE` holds
 *   only within one partition, so two people placed in different partitions could otherwise both
 *   link it, and a failed write could give back the other's.
 * - Every other `provider-account`, and `oauth-token`, is a pointer, overwritten by the newest row. A token's
 *   claim carries the token's expiry and is pruned with it; a stale pointer only ever leads to a
 *   partition that answers "no such row".
 * - `reservation` points at a verification row Better Auth's `reserveVerificationValue` wrote
 *   under a deterministic id that carries no bucket. It carries the row's expiry and is pruned with
 *   it, not released with the row: the id is derived from the identifier, as the row's partition
 *   is, so a claim left behind still names the partition a re-reservation lands in.
 */

/** The bucket a claim names: a number, `null` for the configuration object. */
export type ClaimedBucket = number | null;

/** The key a value is claimed under: an email in its normal form, any other value as it is. */
export function claimKey(kind: Claim, value: string): string {
  return kind === 'email' ? normalizedKey(value) : value;
}

/** The claims refused when another bucket holds them; the others are pointers, written over. */
const UNIQUE: ReadonlySet<Claim> = new Set(['email', 'scim-user-name']);
const isUnique = (kind: Claim, value: string): boolean => UNIQUE.has(kind) || (kind === 'provider-account' && value.startsWith('bankid:'));

/** Where `value` is, or `undefined` when nothing claims it. */
export function findClaim(sql: SqlExec, kind: Claim, value: string): ClaimedBucket | undefined {
  const row = sql
    .exec('SELECT bucket FROM partition_claim WHERE kind = ? AND key = ?', kind, claimKey(kind, value))
    .toArray()[0] as { bucket: number | null } | undefined;
  return row === undefined ? undefined : row.bucket;
}

/**
 * What `putClaim` did: `'taken'` when this call wrote the claim, `'held'` when it already named the
 * bucket (another writer's, perhaps, so not this caller's to give back), `false` when a unique
 * claim is held for another bucket. Both answers that hold the claim are truthy.
 */
export type ClaimAnswer = 'taken' | 'held' | false;

/**
 * Claim `value` for `bucket`. A unique claim (`email`, `scim-user-name`, a BankID's) already held for another bucket is refused
 * (`false`); held for the same bucket it is kept (`'held'`). A pointer is written over. One
 * synchronous call, so the answer is the claim's state at the write, not a separate read's.
 */
export function putClaim(
  sql: SqlExec,
  kind: Claim,
  value: string,
  bucket: ClaimedBucket,
  expiresAt?: number,
): ClaimAnswer {
  const key = claimKey(kind, value);
  if (!isUnique(kind, value)) {
    const before = findClaim(sql, kind, value);
    sql.exec(
      'INSERT OR REPLACE INTO partition_claim (kind, key, bucket, expires_at) VALUES (?, ?, ?, ?)',
      kind,
      key,
      bucket,
      expiresAt ?? null,
    );
    return before === bucket ? 'held' : 'taken';
  }
  const inserted = sql
    .exec(
      'INSERT INTO partition_claim (kind, key, bucket, expires_at) VALUES (?, ?, ?, NULL) ON CONFLICT (kind, key) DO NOTHING RETURNING kind',
      kind,
      key,
      bucket,
    )
    .toArray().length;
  if (inserted) return 'taken';
  return findClaim(sql, kind, value) === bucket ? 'held' : false;
}

/** Release `value`'s claim, only if it still names `bucket`: a newer claim elsewhere is kept. */
export function releaseClaim(sql: SqlExec, kind: Claim, value: string, bucket: ClaimedBucket): void {
  sql.exec(
    'DELETE FROM partition_claim WHERE kind = ? AND key = ? AND bucket IS ?',
    kind,
    claimKey(kind, value),
    bucket,
  );
}

/** A partition's claims, as the partitioned adapter asks them (`src/partitioned-adapter.ts`). */
export interface PartitionClaims {
  find(kind: Claim, value: string): Promise<ClaimedBucket | undefined>;
  put(kind: Claim, value: string, bucket: ClaimedBucket, expiresAt?: number): Promise<ClaimAnswer>;
  release(kind: Claim, value: string, bucket: ClaimedBucket): Promise<void>;
}

/** The claims of a partition whose SQLite is in this process. */
export function claimsOver(sql: SqlExec): PartitionClaims {
  return {
    find: async (kind, value) => findClaim(sql, kind, value),
    put: async (kind, value, bucket, expiresAt) => putClaim(sql, kind, value, bucket, expiresAt),
    release: async (kind, value, bucket) => releaseClaim(sql, kind, value, bucket),
  };
}

/**
 * Delete the claims that expired before `cut`, in bounded statements walking the expiry index:
 * a token's claim goes with the token (`src/expiry-prune.ts`, from the partition's alarm). An
 * email's or a provider account's claim has no expiry and is never touched here.
 */
export function pruneExpiredClaims(sql: SqlExec, cut: number, batch: number, maxBatches: number): { deleted: number; more: boolean } {
  let deleted = 0;
  for (let i = 0; i < maxBatches; i++) {
    const n = sql
      .exec(
        `DELETE FROM partition_claim WHERE (kind, key) IN (
           SELECT kind, key FROM partition_claim WHERE expires_at IS NOT NULL AND expires_at < ? ORDER BY expires_at LIMIT ?
         ) RETURNING kind`,
        cut,
        batch,
      )
      .toArray().length;
    deleted += n;
    if (n < batch) return { deleted, more: false };
  }
  return { deleted, more: true };
}

/** The earliest expiry at or after `cut` among the claims that expire, or null when none does. */
export function nextClaimExpiry(sql: SqlExec, cut: number): number | null {
  const row = sql.exec('SELECT min(expires_at) AS at FROM partition_claim WHERE expires_at >= ?', cut).toArray()[0];
  return row?.at == null ? null : Number(row.at);
}
