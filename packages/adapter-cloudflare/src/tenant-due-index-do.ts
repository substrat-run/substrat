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
import {
  beginScopeDuePass,
  completeScopeDue,
  countScopeDueWrite,
  endScopeDuePass,
  markScopeDueIncomplete,
  reserveScopeDueCalls,
  scopeDueDayLimits,
  scopeDueWritesUsed,
  type ScopeDueDayLimits,
  type ScopeDuePassAnswer,
} from './scope-due-day.js';
import type { ConnectionSweepRef } from './connection-sweep-do.js';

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
 * The same object keeps the connections' rows (#3376, `connection_due`), apart from the tenants': each
 * connection's sweep object (`connection-sweep-do.ts`) notes when its alarm is next due after every arm
 * and check, and `null` when it clears, by the same stamp rule. `overdueConnections` is the same
 * bounded selection over them, which the `*\/15` pass reads instead of walking every connection. A
 * connection's row is its own, never the tenant's: the tenants' selection and nudge do not see it.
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

/**
 * What a note did: `kept` replaced the row (or wrote the first), `stale` was older than it and was dropped,
 * `unchanged` found the row already holding the note the object named (`unchangedSince`) at the same
 * earliest and wrote nothing. Only a tenant's note answers `unchanged`.
 */
export type TenantDueNote = 'kept' | 'stale' | 'unchanged';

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

/** One connection the selection calls overdue: its address, and when its alarm was last noted due. */
export interface ConnectionDueOverdue extends ConnectionSweepRef {
  /** Epoch ms the connection's alarm was last noted due at. */
  nextAt: number;
  /** `now - nextAt`. */
  lagMs: number;
}

export interface ConnectionDueOverduePage {
  connections: ConnectionDueOverdue[];
  /** Hand back as `after` for the next page; null when this page was the last. */
  next: string | null;
}

/**
 * The connections' rows (#3376), beside the tenants' and apart from them. A cleared connection keeps its
 * row, `next_at` null, to hold the stamp a late note is judged by, as a cleared tenant's does.
 */
export const CONNECTION_DUE_DDL = [
  `CREATE TABLE IF NOT EXISTS connection_due (
     connection_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, vertical TEXT NOT NULL, provider TEXT NOT NULL,
     next_at INTEGER, stamp INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS connection_due_next ON connection_due (next_at, connection_id) WHERE next_at IS NOT NULL`,
] as const;

const isRefPart = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
/**
 * K-69 (#3540): the scopes with an intent pending, beside the tenants and the connections and apart from
 * them. One row per scope whose drain object last left an intent pending, holding when the oldest of them
 * was requested and which script served the scope then; none when every scope drained to empty. A clear
 * removes the row: one drain object per scope writes it, one note at a time, so no tombstone has to hold a
 * stamp against a late note.
 */
export const SCOPE_DUE_DDL = [
  `CREATE TABLE IF NOT EXISTS scope_due (
     scope_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, script TEXT NOT NULL, oldest_at INTEGER NOT NULL, stamp INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS scope_due_oldest ON scope_due (oldest_at, scope_id)`,
] as const;

/** The most scopes one `overdueScopes` read returns. */
export const SCOPE_DUE_READ_CAP = 200;

/** The scope a due note is about, as its drain object names it. */
export interface ScopeDueNoteRef {
  tenantId: string;
  scopeId: string;
  /** Which script served the scope at the drain (`scopeScriptKey`). */
  script: string;
}

export interface ScopeDueOverdue {
  scopeId: string;
  tenantId: string;
  script: string;
  /** Epoch ms the oldest pending intent was requested. */
  oldestAt: number;
  /**
   * The stamp of the note this row holds. A clear decided from this read carries it, with `oldestAt`, so a
   * note written after the read (a newer stamp, or the same stamp with another oldest) is not removed with it.
   */
  stamp: number;
}

export interface ScopeDueOverduePage {
  /** Oldest first. */
  scopes: ScopeDueOverdue[];
  /** More rows were overdue than the read took. */
  capped: boolean;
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
  /**
   * `unchangedSince` is the stamp of the note the object last recorded the index as having taken. When
   * the row still holds that note at `earliestAt`, nothing is written and the answer is `unchanged`; any
   * other row (none, another stamp, another earliest) is written as a plain note would be.
   */
  note(tenantId: string, stamp: number, earliestAt: number | null, unchangedSince?: number): Promise<TenantDueNote>;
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
  /**
   * #3376: a connection's sweep object noting when its alarm is next due, or `null` once it cleared.
   * The newer stamp wins, as for a tenant's note.
   */
  noteConnection(connection: ConnectionSweepRef, stamp: number, nextAt: number | null): Promise<TenantDueNote>;
  /** #3376: the connections whose alarm was noted due more than the overdue bound ago, a page at a time. */
  overdueConnections(query: TenantDueOverdueQuery): Promise<ConnectionDueOverduePage>;
  /**
   * #3540: a scope's drain object noting when the oldest intent its drain left pending was requested, or
   * `null` once none is, which removes the row. The newer stamp wins. A note or clear that changes the row is counted
   * in the day's writes (`scope-due-day.ts`). With none left both are `refused` and nothing changes: a refused note
   * leaves the index incomplete; a refused clear leaves its row, which only has the scope asked once more.
   * `uncounted`: a clear made while the setting is off, which is neither counted nor refused.
   */
  noteScope(ref: ScopeDueNoteRef, stamp: number, oldestAt: number | null, readOldestAt?: number, uncounted?: boolean): Promise<'kept' | 'cleared' | 'stale' | 'refused'>;
  /** #3540: a pass asks whether it may leave scopes to the net, reserving the calls it may make (`scope-due-day.ts`). */
  beginScopeDuePass(pass: { at: number; calls: number; on: boolean }): Promise<ScopeDuePassAnswer>;
  /** #3540: calls that pass makes after its walk to bring rows up to date, counted before they are made. False: the day's calls are used. */
  reserveScopeDueCalls(pass: { at: number; calls: number }): Promise<boolean>;
  /** #3540: that pass's end: its reservation is corrected to the calls it made, on the same day (`at`). */
  endScopeDuePass(pass: { at: number; reserved: number; made: number }): Promise<void>;
  /** #3540: a whole walk that claimed an incomplete index had every scope noted. False: a note was refused since, or a later walk claimed it. */
  completeScopeDue(claim: number): Promise<boolean>;
  /** #3540: the scopes whose oldest pending intent was requested more than the overdue bound ago, oldest first, at most `limit`. */
  overdueScopes(query: { now: number; overdueAfterMs?: number; limit?: number }): Promise<ScopeDueOverduePage>;
}

const cursorOf = (earliestAt: number, tenantId: string) => `${earliestAt}:${tenantId}`;
function parseCursor(after: string): [number, string] {
  const at = after.indexOf(':');
  const earliestAt = Number(after.slice(0, at));
  if (at <= 0 || !Number.isSafeInteger(earliestAt)) throw new Error(`not a tenant due index cursor: ${after}`);
  return [earliestAt, after.slice(at + 1)];
}

/** `limits`: the intent drain net's daily limits, each with its default (`scope-due-day.ts`). */
export function defineTenantDueIndexDO<Env>(limits?: ScopeDueDayLimits): new (ctx: DurableObjectState, env: Env) => DurableObject<Env> & TenantDueIndexDo {
  const dayLimits = scopeDueDayLimits(limits);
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
      for (const ddl of CONNECTION_DUE_DDL) ctx.storage.sql.exec(ddl);
      for (const ddl of SCOPE_DUE_DDL) ctx.storage.sql.exec(ddl);
    }

    async noteScope(ref: ScopeDueNoteRef, stamp: number, oldestAt: number | null, readOldestAt?: number, uncounted?: boolean): Promise<'kept' | 'cleared' | 'stale' | 'refused'> {
      const { tenantId, scopeId, script } = ref ?? ({} as ScopeDueNoteRef);
      if (![tenantId, scopeId].every(isRefPart) || typeof script !== 'string' || script.length > 400 ||
        !Number.isSafeInteger(stamp) || (oldestAt !== null && !Number.isSafeInteger(oldestAt)) ||
        (readOldestAt !== undefined && (oldestAt !== null || !Number.isSafeInteger(readOldestAt)))) {
        throw new Error(`not a scope due note: ${JSON.stringify({ ref, stamp, oldestAt, readOldestAt })}`.slice(0, 500));
      }
      if (uncounted === true && oldestAt !== null) throw new Error('only a clear goes uncounted');
      const sql = this.ctx.storage.sql;
      const at = Date.now();
      const counted = uncounted !== true;
      // One transaction: a row changes only together with the day's count of it.
      return this.ctx.storage.transactionSync(() => {
        const rowOf = () => sql.exec<{ stamp: number }>(`SELECT stamp FROM scope_due WHERE scope_id = ?`, scopeId).toArray()[0];
        if (counted && scopeDueWritesUsed(sql, at, dayLimits.scopeDueWritesPerDay)) {
          // What would have changed nothing anyway is answered as on any day.
          const row = rowOf();
          if (oldestAt === null && !row) return 'cleared';
          if (row && row.stamp > stamp) return 'stale';
          if (oldestAt !== null) markScopeDueIncomplete(sql, at);
          return 'refused';
        }
        if (oldestAt === null) {
          // A clear decided from a read (`readOldestAt`, the row's `oldest_at` as read; `script`, the row's
          // script as read) removes a row of the same stamp only if it still holds what was read: a newer note
          // in the same millisecond, which a note writes over the row at an equal stamp, stays. A clear without
          // it removes any row up to its stamp.
          const cleared = readOldestAt === undefined
            ? sql.exec(`DELETE FROM scope_due WHERE scope_id = ? AND stamp <= ?`, scopeId, stamp).rowsWritten
            : sql.exec(`DELETE FROM scope_due WHERE scope_id = ? AND (stamp < ? OR (stamp = ? AND oldest_at = ? AND script = ?))`, scopeId, stamp, stamp, readOldestAt, script).rowsWritten;
          if (cleared > 0 && counted) countScopeDueWrite(sql, at);
          // No row left is cleared, whether this removed it or an earlier clear did; a row left is a later note's.
          return rowOf() ? 'stale' : 'cleared';
        }
        const changed = sql.exec(
          `INSERT INTO scope_due (scope_id, tenant_id, script, oldest_at, stamp) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (scope_id) DO UPDATE SET tenant_id = excluded.tenant_id, script = excluded.script,
             oldest_at = excluded.oldest_at, stamp = excluded.stamp
           WHERE excluded.stamp >= scope_due.stamp`,
          scopeId, tenantId, script, oldestAt, stamp,
        ).rowsWritten;
        if (changed > 0) countScopeDueWrite(sql, at);
        return changed > 0 ? 'kept' : 'stale';
      });
    }

    async beginScopeDuePass(pass: { at: number; calls: number; on: boolean }): Promise<ScopeDuePassAnswer> {
      return this.ctx.storage.transactionSync(() => beginScopeDuePass(this.ctx.storage.sql, pass, dayLimits));
    }

    async reserveScopeDueCalls(pass: { at: number; calls: number }): Promise<boolean> {
      return this.ctx.storage.transactionSync(() => reserveScopeDueCalls(this.ctx.storage.sql, pass, dayLimits));
    }

    async endScopeDuePass(pass: { at: number; reserved: number; made: number }): Promise<void> {
      this.ctx.storage.transactionSync(() => endScopeDuePass(this.ctx.storage.sql, pass));
    }

    async completeScopeDue(claim: number): Promise<boolean> {
      return this.ctx.storage.transactionSync(() => completeScopeDue(this.ctx.storage.sql, claim));
    }

    async overdueScopes(query: { now: number; overdueAfterMs?: number; limit?: number }): Promise<ScopeDueOverduePage> {
      const cutoff = query.now - (query.overdueAfterMs ?? TENANT_DUE_INDEX_OVERDUE_MS);
      const limit = Math.max(1, Math.min(query.limit ?? SCOPE_DUE_READ_CAP, SCOPE_DUE_READ_CAP));
      // The index range, oldest first; one more than the cap says whether the read stopped at it.
      const rows = this.ctx.storage.sql.exec<{ scope_id: string; tenant_id: string; script: string; oldest_at: number; stamp: number }>(
        `SELECT scope_id, tenant_id, script, oldest_at, stamp FROM scope_due WHERE oldest_at <= ? ORDER BY oldest_at, scope_id LIMIT ?`,
        cutoff, limit + 1,
      ).toArray();
      return {
        scopes: rows.slice(0, limit).map((r) => ({ scopeId: r.scope_id, tenantId: r.tenant_id, script: r.script, oldestAt: r.oldest_at, stamp: r.stamp })),
        capped: rows.length > limit,
      };
    }

    async noteConnection(connection: ConnectionSweepRef, stamp: number, nextAt: number | null): Promise<TenantDueNote> {
      const { id, tenantId, vertical, provider } = connection ?? ({} as ConnectionSweepRef);
      if (![id, tenantId, vertical, provider].every(isRefPart) || !Number.isSafeInteger(stamp) || (nextAt !== null && !Number.isSafeInteger(nextAt))) {
        throw new Error(`not a connection due note: ${JSON.stringify({ connection, stamp, nextAt })}`.slice(0, 500));
      }
      const changed = this.ctx.storage.sql.exec(
        `INSERT INTO connection_due (connection_id, tenant_id, vertical, provider, next_at, stamp) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (connection_id) DO UPDATE SET tenant_id = excluded.tenant_id, vertical = excluded.vertical,
           provider = excluded.provider, next_at = excluded.next_at, stamp = excluded.stamp
         WHERE excluded.stamp >= connection_due.stamp`,
        id, tenantId, vertical, provider, nextAt, stamp,
      ).rowsWritten;
      return changed > 0 ? 'kept' : 'stale';
    }

    async overdueConnections(query: TenantDueOverdueQuery): Promise<ConnectionDueOverduePage> {
      const cutoff = query.now - (query.overdueAfterMs ?? TENANT_DUE_INDEX_OVERDUE_MS);
      const limit = Math.max(1, Math.min(query.limit ?? TENANT_DUE_INDEX_PAGE, TENANT_DUE_INDEX_PAGE));
      const [afterAt, afterId] = query.after === undefined ? [Number.MIN_SAFE_INTEGER, ''] : parseCursor(query.after);
      const rows = this.ctx.storage.sql.exec<{ connection_id: string; tenant_id: string; vertical: string; provider: string; next_at: number }>(
        `SELECT connection_id, tenant_id, vertical, provider, next_at FROM connection_due
         WHERE next_at IS NOT NULL AND next_at <= ? AND (next_at, connection_id) > (?, ?)
         ORDER BY next_at, connection_id LIMIT ?`,
        cutoff, afterAt, afterId, limit + 1,
      ).toArray();
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        connections: page.map((r) => ({
          id: r.connection_id, tenantId: r.tenant_id, vertical: r.vertical, provider: r.provider,
          nextAt: r.next_at, lagMs: query.now - r.next_at,
        })),
        next: rows.length > limit && last ? cursorOf(last.next_at, last.connection_id) : null,
      };
    }

    async record(entry: TenantDueEvidenceEntry): Promise<TenantDueEvidenceRecorded> {
      return this.ctx.storage.transactionSync(() => recordTenantDueEvidence(this.ctx.storage.sql, entry));
    }

    async evidence(query: TenantDueEvidenceQuery): Promise<TenantDueEvidence> {
      return readTenantDueEvidence(this.ctx.storage.sql, query);
    }

    async note(tenantId: string, stamp: number, earliestAt: number | null, unchangedSince?: number): Promise<TenantDueNote> {
      if (
        !tenantId || !Number.isSafeInteger(stamp) || (earliestAt !== null && !Number.isSafeInteger(earliestAt)) ||
        (unchangedSince !== undefined && !Number.isSafeInteger(unchangedSince))
      ) {
        throw new Error(`not a tenant due note: ${JSON.stringify({ tenantId, stamp, earliestAt, unchangedSince })}`);
      }
      // A pass that changed nothing confirms the note the object recorded, and is answered by a read: the
      // row is that note exactly, so writing it again would change only its stamp. The read and the write
      // below run in one turn of this object, so no other note lands between them.
      if (unchangedSince !== undefined && earliestAt !== null) {
        const same = this.ctx.storage.sql.exec(
          `SELECT 1 FROM tenant_due WHERE tenant_id = ? AND stamp = ? AND earliest_at = ?`,
          tenantId, unchangedSince, earliestAt,
        ).toArray();
        if (same.length > 0) return 'unchanged';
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
