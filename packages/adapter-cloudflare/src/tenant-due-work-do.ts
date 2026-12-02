import { DurableObject } from 'cloudflare:workers';

/**
 * K-69 (no scheduled walk over tenants), #3650: a tenant's reaps and copy cleanup run from the alarm
 * of one object per tenant, not from a phase of the `*\/15` pass (rfc/tenant-scale.md §7.4: "copy
 * claims, reaps … the tenant object's alarm").
 *
 * The object keeps one row per piece of due work (kind, unit, when) and ONE alarm, armed for the
 * earliest row, because a Durable Object holds one alarm at a time. Each alarm runs the rows that are
 * due, in a fixed order (the copy cleanup first, so a preview whose carry crashed is settled before
 * its reap; a tenant's reap last, after its scopes'), then re-arms for the next earliest, or clears.
 * An object with nothing due keeps nothing and arms nothing (D-79, a tenant at rest costs storage only).
 *
 * The object decides only WHEN. What a row does is the deployment's (`run`, closed over at code time
 * as `defineConnectionSweepDO`'s), and a row's due time is a hint, never a verdict: `run` reads the
 * record again and judges it as the pass would, so a row armed for work that is no longer due
 * reaps nothing. A run is never rethrown, because the runtime's own alarm retries would run a
 * destructive step again at once: a throw keeps the row and retries it on a back-off instead.
 *
 * Directory writes arm the owner after commit. The pass also hands over work within its horizon to
 * recover a missed handoff and pick up rows that predate the switch.
 */

/**
 * What a due row is for. Run in this order within one alarm. `hostname` (#3540) is one custom
 * domain's issuance step, its unit the hostname: before the reaps, so a scope reaped in the same
 * alarm has had its last poll, and the run finds an unbound row and does nothing. `hostname-heal`
 * (#3540) is one platform hostname's heal back to `active` (#423), its unit the hostname, a kind of
 * its own so a deployment can hand it to the tenants apart from issuance. `lifecycle` (#3540) is the
 * retry of one scope's failed lifecycle delivery (#1713, #3119), its first delivery after a
 * directory restore, or a hold it acknowledged at a deployment that no longer serves it, its unit the scope: before the reaps, which drop a reaped scope's delivery
 * bookkeeping, so the run then finds nothing owed.
 */
export type TenantDueKind = 'copies' | 'hostname' | 'hostname-heal' | 'lifecycle' | 'snapshot' | 'retention' | 'tenant';
const KIND_ORDER: readonly TenantDueKind[] = ['copies', 'hostname', 'hostname-heal', 'lifecycle', 'snapshot', 'retention', 'tenant'];

/** One piece of due work as the pass hands it over. */
export interface TenantDueItem {
  kind: TenantDueKind;
  /** The scope a scope's reap or lifecycle retry is for; the tenant's id for a tenant's reap and its copy cleanup; the hostname for its issuance or its heal. */
  unit: string;
  /** Epoch ms it is due. */
  dueAt: number;
}

/** A row as the object keeps it. */
export interface TenantDueRow extends TenantDueItem {
  /** Epoch ms the row is next looked at: its due time, or a retry's. */
  nextAt: number;
  /** Runs that failed in a row, for the back-off. */
  attempts: number;
  /** A handoff during the run needs another look even if the run reports completion. */
  generation: number;
}

/**
 * What one run of a row said:
 * - `done`: finished, or no longer due at all: drop the row. A reap that becomes due again is handed
 *   over again by the pass;
 * - `{ at }`: look again then (not due yet, or more to do);
 * - `retry`: it failed; look again after the back-off. A throw reads the same.
 */
export type TenantDueRun = 'done' | 'retry' | { at: number };

/** What the pass's check found for the items it handed one object. */
export interface TenantDueCheck {
  /** Already held, and on time. */
  held: number;
  /** Not held before: the check wrote the row. */
  started: number;
  /** Held, and due more than `overdueAfterMs` ago: the alarm was lost or keeps failing; armed for now. */
  overdue: number;
}

/** The RPC surface a `defineTenantDueWorkDO` class exposes over its stub. */
export interface TenantDueWorkDo {
  ensure(tenantId: string, items: readonly TenantDueItem[]): Promise<TenantDueCheck>;
}

/** The one object per tenant: `ns.get(ns.idFromName(tenantDueWorkName(tenantId)))`. */
export function tenantDueWorkName(tenantId: string): string {
  return `tenant-due:${tenantId}`;
}

/** How far past its time a row may be before the check calls it overdue: K-69's hour. */
export const TENANT_DUE_OVERDUE_MS = 60 * 60_000;

/** Rows one alarm runs; the rest run on an alarm armed at once after it. */
export const TENANT_DUE_ROWS_PER_ALARM = 10;

/** The retry back-off after a failed run: 1, 2, 4, 8 minutes, then the pass's 15. */
export function tenantDueBackoffMs(attempts: number): number {
  return Math.min(15 * 60_000, 60_000 * 2 ** Math.max(0, attempts - 1));
}

/** Coalesce already-due work and avoid immediately re-delivering an alarm backed by a past deadline. */
const MIN_GAP_MS = 1_000;

export interface TenantDueWorkConfig<Env> {
  /**
   * Whether this deployment runs a kind from the tenants' objects. Read on every alarm, so handing a
   * kind back to the pass needs no call to each object: its rows are dropped, unrun, on the next wake.
   */
  owned(env: Env, kind: TenantDueKind): boolean;
  /** One run of one row. CODE-TIME: the authority is the deployment's; this object decides only when. */
  run(env: Env, tenantId: string, row: TenantDueRow): Promise<TenantDueRun>;
  /** Default {@link TENANT_DUE_OVERDUE_MS}. */
  overdueAfterMs?: number;
  /** Default {@link TENANT_DUE_ROWS_PER_ALARM}. */
  rowsPerAlarm?: number;
  /** Default {@link tenantDueBackoffMs}. */
  backoffMs?(attempts: number): number;
  onError?(err: unknown, env: Env, row: TenantDueRow): void;
}

const TENANT_KEY = 'tenant';
const ROW_PREFIX = 'row:';
const rowKey = (kind: TenantDueKind, unit: string) => `${ROW_PREFIX}${kind}:${unit}`;

export function defineTenantDueWorkDO<Env>(
  config: TenantDueWorkConfig<Env>,
): new (ctx: DurableObjectState, env: Env) => DurableObject<Env> & TenantDueWorkDo & { alarm(): Promise<void> } {
  const overdueAfterMs = config.overdueAfterMs ?? TENANT_DUE_OVERDUE_MS;
  const rowsPerAlarm = config.rowsPerAlarm ?? TENANT_DUE_ROWS_PER_ALARM;
  const backoffMs = config.backoffMs ?? tenantDueBackoffMs;
  return class TenantDueWorkDO extends DurableObject<Env> {
    /**
     * The pass's check: hold a row for each item, and arm the alarm for the earliest. Never runs a
     * row itself, so the pass is never held by a tenant's reap.
     */
    async ensure(tenantId: string, items: readonly TenantDueItem[]): Promise<TenantDueCheck> {
      return this.ctx.blockConcurrencyWhile(async () => {
        const stored = await this.ctx.storage.get<string>(TENANT_KEY);
        if (stored !== undefined && stored !== tenantId) {
          throw new Error(`this object holds the due work of tenant ${stored}, not ${tenantId}`);
        }
        const now = Date.now();
        const check: TenantDueCheck = { held: 0, started: 0, overdue: 0 };
        if (items.length === 0) return check;
        for (const item of items) {
          if (!KIND_ORDER.includes(item.kind) || !Number.isFinite(item.dueAt)) {
            throw new Error(`not a due item: ${JSON.stringify(item)}`);
          }
        }
        if (stored === undefined) await this.ctx.storage.put(TENANT_KEY, tenantId);
        for (const item of items) {
          const key = rowKey(item.kind, item.unit);
          const row = await this.ctx.storage.get<TenantDueRow>(key);
          if (!row) {
            await this.ctx.storage.put(key, { ...item, nextAt: item.dueAt, attempts: 0, generation: 1 } satisfies TenantDueRow);
            check.started += 1;
            continue;
          }
          // Revalidation follows a deadline moved later. An earlier deadline can advance the
          // alarm, unless a failed run already has a back-off.
          const nextAt = row.attempts === 0 ? Math.min(row.nextAt, item.dueAt) : row.nextAt;
          await this.ctx.storage.put(key, { ...row, nextAt, generation: row.generation + 1 });
          if (nextAt < now - overdueAfterMs) check.overdue += 1;
          else check.held += 1;
        }
        await this.#arm(now, check.overdue > 0);
        return check;
      });
    }

    async alarm(): Promise<void> {
      const tenantId = await this.ctx.storage.get<string>(TENANT_KEY);
      if (tenantId === undefined) return;
      const now = Date.now();
      const rows = await this.#rows();
      const due = rows
        .filter((r) => r.nextAt <= now)
        .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.nextAt - b.nextAt);
      // Persist a recovery wake before the first destructive RPC. The next run re-reads both
      // the deadline and the directory's durable claim before resuming.
      if (due.length) await this.#armRecovery(now);
      for (const row of due.slice(0, rowsPerAlarm)) {
        const key = rowKey(row.kind, row.unit);
        if (!config.owned(this.env, row.kind)) {
          // Handed back to the pass: dropped unrun, so the work has one runner.
          await this.ctx.storage.delete(key);
          continue;
        }
        let run: TenantDueRun;
        try {
          run = await config.run(this.env, tenantId, row);
        } catch (err) {
          if (config.onError) config.onError(err, this.env, row);
          else console.error('tenant due work: a run failed; it is retried on its back-off', { tenantId, kind: row.kind, unit: row.unit, err });
          run = 'retry';
        }
        await this.ctx.blockConcurrencyWhile(async () => {
          const current = await this.ctx.storage.get<TenantDueRow>(key);
          if (!current) return;
          if (run === 'retry') {
            const attempts = row.attempts + 1;
            await this.ctx.storage.put(key, { ...current, attempts, nextAt: Date.now() + backoffMs(attempts) });
          } else if (current.generation !== row.generation) {
            // The new handoff may have arrived after the directory read that produced this result.
            await this.ctx.storage.put(key, { ...current, attempts: 0, nextAt: Math.max(current.nextAt, Date.now() + MIN_GAP_MS) });
          } else if (run === 'done') {
            await this.ctx.storage.delete(key);
          } else {
            await this.ctx.storage.put(key, { ...current, attempts: 0, nextAt: Math.max(run.at, Date.now() + MIN_GAP_MS) });
          }
        });
      }
      await this.ctx.blockConcurrencyWhile(() => this.#arm(Date.now(), true));
    }

    async #armRecovery(now: number): Promise<void> {
      await this.ctx.blockConcurrencyWhile(async () => {
        const current = await this.ctx.storage.getAlarm();
        const recoveryAt = now + backoffMs(1);
        if (current === null || current > recoveryAt) await this.ctx.storage.setAlarm(recoveryAt);
      });
    }

    async #rows(): Promise<TenantDueRow[]> {
      return [...(await this.ctx.storage.list<TenantDueRow>({ prefix: ROW_PREFIX })).values()];
    }

    /** Arm for the earliest row, or clear when none is left. `reset` re-arms an alarm that is stuck in the past. */
    async #arm(now: number, reset: boolean): Promise<void> {
      const rows = await this.#rows();
      if (rows.length === 0) {
        await this.#clear();
        return;
      }
      const earliest = Math.max(Math.min(...rows.map((r) => r.nextAt)), now + MIN_GAP_MS);
      const current = await this.ctx.storage.getAlarm();
      if (current === null || current > earliest || reset) await this.ctx.storage.setAlarm(earliest);
    }

    async #clear(): Promise<void> {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.delete(TENANT_KEY);
    }
  };
}
