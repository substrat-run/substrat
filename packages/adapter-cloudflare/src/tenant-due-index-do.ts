import { DurableObject } from 'cloudflare:workers';
import {
  readTenantDueEvidence,
  recordTenantDueEvidence,
  TENANT_DUE_EVIDENCE_DDL,
  type TenantDueEvidence,
  type TenantDueEvidenceEntry,
  type TenantDueEvidenceQuery,
  type TenantDueEvidenceRecorded,
} from './tenant-due-evidence.js';

/**
 * K-69 (no scheduled walk over tenants), the safety net's first half (#3540): which tenants' due-work
 * objects hold work that should have run long ago, read without visiting every tenant.
 *
 * Each tenant's due-work object (`tenant-due-work-do.ts`) keeps its rows and one alarm. When its
 * deployment gives it an index, it notes here, after every arm and every clear, the earliest time any
 * of its rows is due (`null` once it holds none). This object keeps ONE row per tenant, ordered by
 * that time, so the tenants whose earliest row is more than an hour gone (K-69's overdue bound) are
 * the head of one index range and are read a bounded page at a time: `overdue`. `lag` says how far
 * behind the head is. Both are reads: nothing here wakes, arms or runs anything. The nudge that acts
 * on the selection is `tenant-due-nudge.ts`, and the `*\/15` pass's handoff stays the reserve beside it.
 * The same object keeps the evidence that reserve's retirement waits on (`record`, `evidence`:
 * `tenant-due-evidence.ts`), in tables of its own beside `tenant_due`.
 *
 * A note is a hint, as a due row is: an object's alarm still decides when its rows run. So:
 * - a note carries a stamp, and one older than the row's is dropped (`stale`), so two notes that
 *   arrive out of order leave the later one standing. A clear keeps its stamp on the row, so a late
 *   arm noted before it cannot bring the tenant back;
 * - an object reset loses its rows, not the clock its stamps are read from, so its next note is
 *   newer than any it sent before and replaces what the index held;
 * - a lost note leaves the index behind its object. The selection may then name a tenant with nothing
 *   overdue (its object answers that when asked), or miss one, which the pass's handoff still covers.
 *
 * One object per environment: `ns.get(ns.idFromName(TENANT_DUE_INDEX_NAME))`.
 */

/** The one index object's name. */
export const TENANT_DUE_INDEX_NAME = 'tenant-due-index';

/** How far past its time a tenant's earliest row may be before the selection calls it overdue: K-69's hour. */
export const TENANT_DUE_INDEX_OVERDUE_MS = 60 * 60_000;

/** The most tenants one `overdue` page returns, and the most one `lag` counts. */
export const TENANT_DUE_INDEX_PAGE = 100;
export const TENANT_DUE_INDEX_LAG_CAP = 1_000;

/** What a note did: `kept` replaced the row (or wrote the first), `stale` was older than it and was dropped. */
export type TenantDueNote = 'kept' | 'stale';

export interface TenantDueOverdueQuery {
  /** Epoch ms the selection is judged at. */
  now: number;
  /** Default {@link TENANT_DUE_INDEX_OVERDUE_MS}. */
  overdueAfterMs?: number;
  /** The previous page's `next`. */
  after?: string;
  /** Default and ceiling {@link TENANT_DUE_INDEX_PAGE}. */
  limit?: number;
}

export interface TenantDueOverdue {
  tenantId: string;
  /** Epoch ms of the tenant's earliest due row, as last noted. */
  earliestAt: number;
  /** `now - earliestAt`. */
  lagMs: number;
}

export interface TenantDueOverduePage {
  tenants: TenantDueOverdue[];
  /** Hand back as `after` for the next page; null when this page was the last. */
  next: string | null;
}

export interface TenantDueLag {
  /** Tenants overdue, counted up to `cap`. */
  overdue: number;
  /** True when there were more than `cap`. */
  capped: boolean;
  /** How long the oldest overdue tenant's earliest row has waited; 0 when none is overdue. */
  maxLagMs: number;
  oldestTenantId: string | null;
}

/** One tenant's row as the index holds it. */
export interface TenantDueIndexRow {
  tenantId: string;
  /** Epoch ms of the earliest due row last noted; null once the tenant's object cleared. */
  earliestAt: number | null;
  stamp: number;
}

/** The RPC surface a `defineTenantDueIndexDO` class exposes over its stub. */
export interface TenantDueIndexDo {
  note(tenantId: string, stamp: number, earliestAt: number | null): Promise<TenantDueNote>;
  overdue(query: TenantDueOverdueQuery): Promise<TenantDueOverduePage>;
  lag(query: { now: number; overdueAfterMs?: number; cap?: number }): Promise<TenantDueLag>;
  /**
   * The rows held for these tenants, at most {@link TENANT_DUE_INDEX_PAGE} a call; a tenant the index
   * has never been told about is left out. A read by primary key, for the pass's coverage reading
   * (`tenant-due-coverage.ts`): it wakes, arms and runs nothing.
   */
  rows(tenantIds: readonly string[]): Promise<TenantDueIndexRow[]>;
  /**
   * Keep one coverage or nudge reading as evidence for the reserve's retirement
   * (`tenant-due-evidence.ts`): a tally per UTC day and source, and the tenants it names.
   */
  record(entry: TenantDueEvidenceEntry): Promise<TenantDueEvidenceRecorded>;
  /** The evidence kept for a range of UTC days. */
  evidence(query: TenantDueEvidenceQuery): Promise<TenantDueEvidence>;
}

const cursorOf = (earliestAt: number, tenantId: string) => `${earliestAt}:${tenantId}`;
function parseCursor(after: string): [number, string] {
  const at = after.indexOf(':');
  const earliestAt = Number(after.slice(0, at));
  if (at <= 0 || !Number.isSafeInteger(earliestAt)) throw new Error(`not a tenant due index cursor: ${after}`);
  return [earliestAt, after.slice(at + 1)];
}

export function defineTenantDueIndexDO<Env>(): new (ctx: DurableObjectState, env: Env) => DurableObject<Env> & TenantDueIndexDo {
  return class TenantDueIndexDO extends DurableObject<Env> {
    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      // `earliest_at` null is a cleared tenant: its row stays only to hold the stamp a late note is judged by.
      ctx.storage.sql.exec(
        `CREATE TABLE IF NOT EXISTS tenant_due (tenant_id TEXT PRIMARY KEY, earliest_at INTEGER, stamp INTEGER NOT NULL)`,
      );
      ctx.storage.sql.exec(
        `CREATE INDEX IF NOT EXISTS tenant_due_earliest ON tenant_due (earliest_at, tenant_id) WHERE earliest_at IS NOT NULL`,
      );
      for (const ddl of TENANT_DUE_EVIDENCE_DDL) ctx.storage.sql.exec(ddl);
    }

    async record(entry: TenantDueEvidenceEntry): Promise<TenantDueEvidenceRecorded> {
      return this.ctx.storage.transactionSync(() => recordTenantDueEvidence(this.ctx.storage.sql, entry));
    }

    async evidence(query: TenantDueEvidenceQuery): Promise<TenantDueEvidence> {
      return readTenantDueEvidence(this.ctx.storage.sql, query);
    }

    async note(tenantId: string, stamp: number, earliestAt: number | null): Promise<TenantDueNote> {
      if (!tenantId || !Number.isSafeInteger(stamp) || (earliestAt !== null && !Number.isSafeInteger(earliestAt))) {
        throw new Error(`not a tenant due note: ${JSON.stringify({ tenantId, stamp, earliestAt })}`);
      }
      // One statement, so a note is judged and written at once: the newer stamp wins, ties to the later arrival.
      const changed = this.ctx.storage.sql.exec(
        `INSERT INTO tenant_due (tenant_id, earliest_at, stamp) VALUES (?, ?, ?)
         ON CONFLICT (tenant_id) DO UPDATE SET earliest_at = excluded.earliest_at, stamp = excluded.stamp
         WHERE excluded.stamp >= tenant_due.stamp`,
        tenantId, earliestAt, stamp,
      ).rowsWritten;
      return changed > 0 ? 'kept' : 'stale';
    }

    async overdue(query: TenantDueOverdueQuery): Promise<TenantDueOverduePage> {
      const cutoff = query.now - (query.overdueAfterMs ?? TENANT_DUE_INDEX_OVERDUE_MS);
      const limit = Math.max(1, Math.min(query.limit ?? TENANT_DUE_INDEX_PAGE, TENANT_DUE_INDEX_PAGE));
      const [afterAt, afterTenant] = query.after === undefined ? [Number.MIN_SAFE_INTEGER, ''] : parseCursor(query.after);
      // The index range, in (earliest_at, tenant_id) order, after the cursor: one row per tenant, so a
      // page never names a tenant twice. One more than the page says whether there is a next.
      const rows = this.ctx.storage.sql.exec<{ tenant_id: string; earliest_at: number }>(
        `SELECT tenant_id, earliest_at FROM tenant_due
         WHERE earliest_at IS NOT NULL AND earliest_at <= ? AND (earliest_at, tenant_id) > (?, ?)
         ORDER BY earliest_at, tenant_id LIMIT ?`,
        cutoff, afterAt, afterTenant, limit + 1,
      ).toArray();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        tenants: page.map((r) => ({ tenantId: r.tenant_id, earliestAt: r.earliest_at, lagMs: query.now - r.earliest_at })),
        next: rows.length > limit && last ? cursorOf(last.earliest_at, last.tenant_id) : null,
      };
    }

    async rows(tenantIds: readonly string[]): Promise<TenantDueIndexRow[]> {
      if (tenantIds.length > TENANT_DUE_INDEX_PAGE) {
        throw new Error(`at most ${TENANT_DUE_INDEX_PAGE} tenants a read, not ${tenantIds.length}`);
      }
      if (tenantIds.length === 0) return [];
      // One bound parameter however many ids, so the read stays inside a Durable Object's limits.
      return this.ctx.storage.sql.exec<{ tenant_id: string; earliest_at: number | null; stamp: number }>(
        `SELECT tenant_id, earliest_at, stamp FROM tenant_due WHERE tenant_id IN (SELECT value FROM json_each(?))`,
        JSON.stringify(tenantIds),
      ).toArray().map((r) => ({ tenantId: r.tenant_id, earliestAt: r.earliest_at, stamp: r.stamp }));
    }

    async lag(query: { now: number; overdueAfterMs?: number; cap?: number }): Promise<TenantDueLag> {
      const cutoff = query.now - (query.overdueAfterMs ?? TENANT_DUE_INDEX_OVERDUE_MS);
      const cap = Math.max(1, Math.min(query.cap ?? TENANT_DUE_INDEX_LAG_CAP, TENANT_DUE_INDEX_LAG_CAP));
      const rows = this.ctx.storage.sql.exec<{ tenant_id: string; earliest_at: number }>(
        `SELECT tenant_id, earliest_at FROM tenant_due
         WHERE earliest_at IS NOT NULL AND earliest_at <= ?
         ORDER BY earliest_at, tenant_id LIMIT ?`,
        cutoff, cap + 1,
      ).toArray();
      const oldest = rows[0];
      return {
        overdue: Math.min(rows.length, cap),
        capped: rows.length > cap,
        maxLagMs: oldest ? query.now - oldest.earliest_at : 0,
        oldestTenantId: oldest?.tenant_id ?? null,
      };
    }
  };
}
