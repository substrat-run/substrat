import { DurableObject } from 'cloudflare:workers';
import type { DBAdapter } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { schema } from './auth-schema.generated.js';
import { buildAuth } from './auth.js';
import { PARTITION_PRUNE_KINDS, PRUNE_DEFAULTS, nextPruneAlarm, pruneExpired } from './expiry-prune.js';
import { log } from './log.js';
import { findClaim, nextClaimExpiry, pruneExpiredClaims, putClaim, releaseClaim, type ClaimedBucket } from './partition-claims.js';
import type { PartitionRpc } from './partition-rpc.js';
import type { Claim, QueryMethod } from './partition-route.js';
import { PARTITION_STATEMENTS } from './partition-schema.js';

/**
 * One partition of a shared issuer (K-71, `docs/rfc/tenant-scale.md` §10), as its own Durable
 * Object: a slice of the issuer's people (users, accounts, sessions, tokens, consents,
 * verifications) and the claims that hash to it, in its own SQLite.
 *
 * It runs no Better Auth endpoint and holds no secret. The issuer object runs Better Auth and sends
 * each of its database queries here through the partitioned adapter (`src/partitioned-adapter.ts`,
 * `src/partition-rpc.ts`). This object answers it on its own Better Auth adapter, built over the
 * same plugin list the issuer's schema is emitted from (`scripts/gen-schema.mts`), so that a
 * plugin's fields map here exactly as they do there.
 *
 * **What expires is deleted** (K-71): a write arms this object's alarm, so a partition in use
 * prunes at least every `PRUNE_DEFAULTS.intervalMs`, and the alarm deletes the sessions, tokens,
 * verifications and token claims a day past their expiry, in the bounded batches the issuer
 * object's prune uses (`src/expiry-prune.ts`), then re-arms for the next row due, or not at all
 * when nothing here will expire. Unlike the issuer object's, this prune has no switch: a
 * partitioned issuer is itself the switch, and K-71 asks every partition to prune.
 *
 * Nothing addresses a partition yet: the issuer still keeps everyone in its own object. Running
 * an issuer on its partitions is a later step, behind a switch.
 */

/** The queries that can leave a row that expires, and so arm the prune. */
const WRITES: ReadonlySet<QueryMethod> = new Set<QueryMethod>(['create', 'update', 'updateMany', 'incrementOne']);

const METHODS: ReadonlySet<string> = new Set<QueryMethod>([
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
]);

/** A partition sends no mail: the issuer object does. */
const NO_MAIL = {
  send: async () => {
    throw new Error('a partition object sends no mail');
  },
};

export class AuthPartitionDO extends DurableObject implements PartitionRpc {
  #adapter: DBAdapter | undefined;
  /** When the alarm is set for, as last read or set here: `undefined` until read. */
  #alarmAt: number | null | undefined;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    ctx.blockConcurrencyWhile(async () => {
      for (const statement of PARTITION_STATEMENTS) ctx.storage.sql.exec(statement);
    });
  }

  /** Better Auth's adapter over this object's SQLite, with the options the schema is emitted from. */
  private adapter(): DBAdapter {
    if (!this.#adapter) {
      const database = drizzleAdapter(drizzle(this.ctx.storage, { schema }), { provider: 'sqlite', schema });
      // Only the plugin list shapes the adapter's mapping; the rest is never used here. The
      // secret is fresh per instance because nothing here signs, and a fixed one would read
      // as a credential.
      const secret = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      const auth = buildAuth({
        database,
        secret,
        baseURL: 'http://partition.invalid',
        trustedOrigins: [],
        transport: NO_MAIL,
        sender: { email: 'no-reply@partition.invalid' },
      });
      this.#adapter = database(auth.options as never);
    }
    return this.#adapter;
  }

  async query(method: QueryMethod, args: Record<string, unknown>): Promise<unknown> {
    if (!METHODS.has(method)) throw new Error(`a partition answers no '${String(method)}'`);
    const adapter = this.adapter() as unknown as Record<QueryMethod, (a: Record<string, unknown>) => Promise<unknown>>;
    const result = await adapter[method](args);
    if (WRITES.has(method)) await this.armPrune(Date.now());
    return result;
  }

  /** Make sure a partition in use prunes within `intervalMs`: a comparison in memory once read. */
  private async armPrune(now: number): Promise<void> {
    const by = now + PRUNE_DEFAULTS.intervalMs;
    if (this.#alarmAt != null && this.#alarmAt <= by) return;
    if (this.#alarmAt === undefined) {
      this.#alarmAt = await this.ctx.storage.getAlarm();
      if (this.#alarmAt !== null && this.#alarmAt <= by) return;
    }
    await this.ctx.storage.setAlarm(by);
    this.#alarmAt = by;
  }

  /** The prune: bounded batches of what is a grace past its expiry, then re-armed for what is next. */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const graceMs = PRUNE_DEFAULTS.graceHours * 3_600_000;
    const sql = this.ctx.storage.sql;
    let next: number | null;
    try {
      const rows = pruneExpired(sql, now, { mode: 'on', graceMs, kinds: PARTITION_PRUNE_KINDS });
      const claims = pruneExpiredClaims(sql, now - graceMs, PRUNE_DEFAULTS.batch, PRUNE_DEFAULTS.maxBatches);
      const more = rows.more || claims.more;
      log.info('partition: expired rows pruned', { counts: rows.counts, claims: claims.deleted, more });
      next = nextPruneAlarm(sql, now, graceMs, more, PARTITION_PRUNE_KINDS);
      const claimDue = more ? null : nextClaimExpiry(sql, now - graceMs);
      if (claimDue !== null) {
        const at = Math.max(claimDue + graceMs, now + PRUNE_DEFAULTS.minGapMs);
        next = next === null ? at : Math.min(next, at);
      }
    } catch (error) {
      // Not rethrown: the runtime would retry at once and again. The next interval retries it.
      log.error('partition: expired-row prune failed', { error });
      next = now + PRUNE_DEFAULTS.intervalMs;
    }
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
    this.#alarmAt = next;
  }

  async claimFind(kind: Claim, value: string): Promise<ClaimedBucket | undefined> {
    return findClaim(this.ctx.storage.sql, kind, value);
  }

  async claimPut(kind: Claim, value: string, bucket: ClaimedBucket, expiresAt?: number): Promise<boolean> {
    const claimed = putClaim(this.ctx.storage.sql, kind, value, bucket, expiresAt);
    if (expiresAt !== undefined) await this.armPrune(Date.now());
    return claimed;
  }

  async claimRelease(kind: Claim, value: string, bucket: ClaimedBucket): Promise<void> {
    releaseClaim(this.ctx.storage.sql, kind, value, bucket);
  }
}
