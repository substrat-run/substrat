import type { DBAdapter, DBAdapterInstance } from 'better-auth';
import type { ClaimAnswer, ClaimedBucket, ClaimOwner } from './partition-claims.js';
import type { Partition, PartitionLayout } from './partitioned-adapter.js';
import { partitionOf, type Claim, type QueryMethod } from './partition-route.js';
import { partitionedPeople, type People } from './people.js';
import type { PersonOpName } from './person-ops.js';
import type { KeeperRpc } from './rewind-door.js';

/**
 * The partitioned adapter's partitions, as Durable Objects (`AuthPartitionDO`, `src/auth-do.ts`), reached by RPC.
 *
 * A query crosses as Better Auth hands it to an adapter (a model, a `where`, a row, a join): plain
 * values and dates, which RPC carries as they are. Each partition runs it on its own adapter.
 */

/** What a partition object answers. */
export interface PartitionRpc extends KeeperRpc {
  query(method: QueryMethod, args: Record<string, unknown>): Promise<unknown>;
  claimFind(kind: Claim, value: string): Promise<ClaimedBucket | undefined>;
  claimPut(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner, expiresAt?: number): Promise<ClaimAnswer>;
  claimRelease(kind: Claim, value: string, bucket: ClaimedBucket, owner: ClaimOwner): Promise<void>;
  /** One of the issuer's own person operations (`src/person-ops.ts`), over this partition's rows. */
  personOp(op: PersonOpName, args: readonly unknown[]): Promise<unknown>;
  /** Hold one of this partition's people's lock (`src/person-locks.ts`), and release it. */
  lockAcquire(personId: string): Promise<string>;
  lockRelease(personId: string, token: string): Promise<void>;
  /** Wipe this partition, with its issuer. */
  destroyStorage(): Promise<void>;
}

const METHODS: readonly QueryMethod[] = [
  'create',
  'findOne',
  'findMany',
  'count',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'consumeOne',
  'incrementOne',
];

/** A partition object as the partitioned adapter's `Partition`. */
export function remotePartition(rpc: PartitionRpc): Partition {
  const adapter: DBAdapterInstance = () => {
    const forwarded: Record<string, unknown> = { id: 'partition-object' };
    for (const method of METHODS) forwarded[method] = (args: Record<string, unknown>) => rpc.query(method, args);
    // Never called: the partitioned adapter runs Better Auth's callbacks without a transaction.
    forwarded.transaction = <R>(callback: (trx: DBAdapter) => Promise<R>) => callback(forwarded as unknown as DBAdapter);
    return forwarded as unknown as DBAdapter;
  };
  return {
    adapter,
    claims: {
      find: (kind, value) => rpc.claimFind(kind, value),
      put: (kind, value, bucket, owner, expiresAt) => rpc.claimPut(kind, value, bucket, owner, expiresAt),
      release: (kind, value, bucket, owner) => rpc.claimRelease(kind, value, bucket, owner),
    },
    locks: { acquire: (personId) => rpc.lockAcquire(personId), release: (personId, token) => rpc.lockRelease(personId, token) },
  };
}

/** `issuer`'s people as the issuer's own code reaches them, in the partitions of `ns`. */
export function durablePeople(ns: PartitionNamespace, issuer: string, count: number): People {
  return partitionedPeople(count, (index) => {
    const rpc = ns.get(ns.idFromName(partitionName(issuer, count, index))) as PartitionRpc;
    const { claims, locks } = remotePartition(rpc);
    return { run: (op, args) => rpc.personOp(op, args), claims, locks };
  });
}

/** The Durable Object namespace partitions are addressed in. */
export interface PartitionNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): unknown;
}

/**
 * The name of `issuer`'s partition `index` of `count`. The count is part of the name, so a
 * re-split by doubling fills a new generation of objects rather than rewriting the live one.
 */
export function partitionName(issuer: string, count: number, index: number): string {
  partitionOf(0, count);
  if (!Number.isInteger(index) || index < 0 || index >= count) throw new RangeError(`partition ${index} of ${count}`);
  return `${issuer}/partition/${count}/${index}`;
}

/** `issuer`'s partitions as Durable Objects in `ns`, beside its configuration adapter. */
export function durablePartitions(
  ns: PartitionNamespace,
  issuer: string,
  count: number,
  config: DBAdapterInstance,
): PartitionLayout {
  return {
    count,
    config,
    partition: (index) => remotePartition(ns.get(ns.idFromName(partitionName(issuer, count, index))) as PartitionRpc),
  };
}
