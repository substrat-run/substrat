import { DurableObject } from 'cloudflare:workers';
import type { DBAdapter } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { schema } from './auth-schema.generated.js';
import { buildAuth } from './auth.js';
import { findClaim, putClaim, releaseClaim, type ClaimedBucket } from './partition-claims.js';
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
 * Nothing addresses a partition yet: the issuer still keeps everyone in its own object. Running
 * an issuer on its partitions is a later step, behind a switch.
 */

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
    return adapter[method](args);
  }

  async claimFind(kind: Claim, value: string): Promise<ClaimedBucket | undefined> {
    return findClaim(this.ctx.storage.sql, kind, value);
  }

  async claimPut(kind: Claim, value: string, bucket: ClaimedBucket, expiresAt?: number): Promise<boolean> {
    return putClaim(this.ctx.storage.sql, kind, value, bucket, expiresAt);
  }

  async claimRelease(kind: Claim, value: string, bucket: ClaimedBucket): Promise<void> {
    releaseClaim(this.ctx.storage.sql, kind, value, bucket);
  }
}
