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
 *   their first address chose. It holds until released.
 * - `scim-user-name` is unique in the same way: the `userName` a SCIM master provisioned a person
 *   under, which `scim_user.user_name UNIQUE` holds only within one partition.
 * - A BankID's `provider-account` claim (`bankid:<personal number>`) is unique in the same way: a
 *   personal number belongs to one person, and `account (provider_id, account_id) UNIQUE` holds
 *   only within one partition, so two people placed in different partitions could otherwise both
 *   link it.
 * - Every other `provider-account`, and `oauth-token`, is a pointer, overwritten by the newest row. A token's
 *   claim carries the token's expiry and is pruned with it; a stale pointer only ever leads to a
 *   partition that answers "no such row".
 * - `reservation` points at a verification row Better Auth's `reserveVerificationValue` wrote
 *   under a deterministic id that carries no bucket. It carries the row's expiry and is pruned with
 *   it, not released with the row: the id is derived from the identifier, as the row's partition
 *   is, so a claim left behind still names the partition a re-reservation lands in.
 *
 * A claim carries its **owner**: the id of the person whose row holds the value, or `null` when
 * nobody's does (a reservation, a machine client's token). The bucket alone cannot tell two people
 * in one partition apart, so without the owner a second create of a held address read the first
 * person's claim as its own, and a failed write gave it back. Now a claim is kept only for the
 * owner it names and released only by it.
 */

/** The bucket a claim names: a number, `null` for the configuration object. */
export type ClaimedBucket = number | null;

/** Whose row holds a claimed value: a person's id, or `null` when nobody's does. */
export type ClaimOwner = string | null;

/** The key a value is claimed under: an email in its normal form, any other value as it is. */
export function claimKey(kind: Claim, value: string): string {
  return kind === 'email' ? normalizedKey(value) : value;
}

/** Whether a claim is refused while another owner holds it; the others are pointers, written over. */
function isUnique(kind: Claim, value: string): boolean {
  return kind === 'email' || kind === 'scim-user-name' || (kind === 'provider-account' && value.startsWith('bankid:'));
}

/** Where `value` is, or `undefined` when nothing claims it. */
export function findClaim(sql: SqlExec, kind: Claim, value: string): ClaimedBucket | undefined {
  return heldBy(sql, kind, claimKey(kind, value))?.bucket;
}

function heldBy(sql: SqlExec, kind: Claim, key: string): { bucket: ClaimedBucket; owner: ClaimOwner } | undefined {
  return sql.exec('SELECT bucket, owner FROM partition_claim WHERE kind = ? AND key = ?', kind, key).toArray()[0] as
    | { bucket: ClaimedBucket; owner: ClaimOwner }
    | undefined;
}

/**
 * What `putClaim` did: `'taken'` when this call wrote the claim, so it is the caller's to give back
 * if its write fails; `'held'` when the same owner already held it in the same bucket, so it is not;
 * `false` when a unique claim is held by another owner. Both answers that hold the claim are truthy.
 */
export type ClaimAnswer = 'taken' | 'held' | false;

/**
 * Claim `value` for `owner`'s row in `bucket`. A unique claim held by another owner is refused,
 * whatever bucket it names: two people in one partition are two owners. A pointer is written over.
 * One synchronous call, so the answer is the claim's state at the write, not a separate read's.
 */
export function putClaim(
  sql: SqlExec,
  kind: Claim,
  value: string,
  bucket: ClaimedBucket,
  owner: ClaimOwner,
  expiresAt?: number,
): ClaimAnswer {
  const key = claimKey(kind, value);
  const before = heldBy(sql, kind, key);
  const same = before !== undefined && before.bucket === bucket && before.owner === owner;
  if (!isUnique(kind, value)) {
    sql.exec(
      'INSERT OR REPLACE INTO partition_claim (kind, key, bucket, owner, expires_at) VALUES (?, ?, ?, ?, ?)',
      kind,
      key,
      bucket,
      owner,
      expiresAt ?? null,
    );
    return same ? 'held' : 'taken';
  }
  if (before !== undefined) return same ? 'held' : false;
  sql.exec('INSERT INTO partition_claim (kind, key, bucket, owner, expires_at) VALUES (?, ?, ?, ?, NULL)', kind, key, bucket, owner);
  return 'taken';
}

/**
 * Release `value`'s claim, only if it still names `bucket` and `owner`: a claim another person
 * holds, in this partition or another, is kept.
 */
export function releaseClaim(sql: SqlExec, kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner): void {
  sql.exec(
    'DELETE FROM partition_claim WHERE kind = ? AND key = ? AND bucket IS ? AND owner IS ?',
    kind,
    claimKey(kind, value),
    bucket,
    owner,
  );
}

/** A partition's claims, as the partitioned adapter asks them (`src/partitioned-adapter.ts`). */
export interface PartitionClaims {
  find(kind: Claim, value: string): Promise<ClaimedBucket | undefined>;
  put(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner, expiresAt?: number): Promise<ClaimAnswer>;
  release(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner): Promise<void>;
}

/** The claims of a partition whose SQLite is in this process. */
export function claimsOver(sql: SqlExec): PartitionClaims {
  return {
    find: async (kind, value) => findClaim(sql, kind, value),
    put: async (kind, value, bucket, owner, expiresAt) => putClaim(sql, kind, value, bucket, owner, expiresAt),
    release: async (kind, value, bucket, owner) => releaseClaim(sql, kind, value, bucket, owner),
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
