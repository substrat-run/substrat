import { armAlarmNoLaterThan, noAlarmStanding, runAlarm, setAlarmAfterRunning } from '@substrat-run/kernel/alarm';
import { DurableObject } from 'cloudflare:workers';
import { scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import type { TenantDueIndexDo, TenantDueNote } from './tenant-due-index-do.js';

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
 * domain's issuance step, or the unbind of a hostname whose scope was archived, its unit the
 * hostname: before the reaps, so a scope reaped in the same alarm has had its last poll. `hostname-heal`
 * (#3540) is one platform hostname's heal back to `active` (#423), its unit the hostname, a kind of
 * its own so a deployment can hand it to the tenants apart from issuance. `lifecycle` (#3540) is the
 * retry of one scope's failed lifecycle delivery (#1713, #3119), its first delivery after a
 * directory restore, a hold it has not acknowledged, or one it acknowledged at a deployment that no
 * longer serves it, its unit the scope: before the reaps, which drop a reaped scope's delivery
 * bookkeeping, so the run then finds nothing owed. `gauge` (#3540) is one scope's storage-gauge reading
 * (#1524), its unit the scope, handed over by the pass right after its drain woke the scope: before
 * the reaps too, so a scope reaped in the same alarm is not read. `reconcile` is one install's
 * provision reconcile, its unit the scope: for an install the on-wake ask does not reach (no receipt
 * yet, a receipt that left something open, a wake that was lost or never asks). Before the reading of
 * its storage, and before the reaps for the gauge's reason. `orphans` (#3540) is one scope's
 * orphan-attachment visit (#2314), its unit the scope, handed over by the pass's window in place of the
 * visit: before the reaps, so a scope reaped in the same alarm is not swept. `meter` (K-69, owner
 * decision 2026-12-21) is the tenant's meter reading of the day, its unit the tenant: never handed
 * over, the object adds it itself on its first alarm of a UTC day ({@link METERED_KEY}), and runs it
 * first, so the reading is the day's earliest this object can take. `studio` (#4379) is the removal of
 * the tenant's own studio workspace, its unit the tenant: armed with every `tenant` reap and before a
 * staff reap's last step, it acts only once the tenant is `reaped`, and is retried until the studio
 * answers. Last, so a tenant reaped in the same alarm loses its workspace in it.
 */
export type TenantDueKind = 'meter' | 'copies' | 'hostname' | 'hostname-heal' | 'lifecycle' | 'reconcile' | 'gauge' | 'orphans' | 'snapshot' | 'erasures' | 'retention' | 'tenant' | 'studio';
const KIND_ORDER: readonly TenantDueKind[] = ['meter', 'copies', 'hostname', 'hostname-heal', 'lifecycle', 'reconcile', 'gauge', 'orphans', 'snapshot', 'erasures', 'retention', 'tenant', 'studio'];

/** One piece of due work as the pass hands it over. */
export interface TenantDueItem {
  kind: TenantDueKind;
  /** Scope, tenant or hostname for the kind above. A scoped copy probe uses `scope:<scopeId>`. */
  unit: string;
  /** Epoch ms it is due. */
  dueAt: number;
  /**
   * The work changed (an install bound to another version, say), so what failed before says nothing about
   * it: a standing back-off ends and this `dueAt` counts. Absent, as the pass's hand-over and a run's own
   * receipt leave it, a back-off stands.
   */
  fresh?: boolean;
}

/** A row as the object keeps it. */
export interface TenantDueRow extends Omit<TenantDueItem, 'fresh'> {
  /** Epoch ms the row is next looked at: its due time, or a retry's. */
  nextAt: number;
  /** Runs that failed in a row, for the back-off. */
  attempts: number;
  /** A handoff during the run needs another look even if the run reports completion. */
  generation: number;
  /** The last `fresh` handoff that met this row: one later than a run's own `generation` outranks its retry. */
  freshAs?: { generation: number; dueAt: number };
  /** Held answers in a row for `heldReason`, which a run reads to tell how long it has been refused. Failed retries do not count. */
  heldRuns?: number;
  heldReason?: string;
  /**
   * Runs that threw in a row, which a run reads to tell how long it has been failing. Unlike `attempts`, a
   * `retry` a run answered ends it: that run did its work and is still owed something. So does fresh work.
   */
  thrownRuns?: number;
}

/** A row whose standing answer is over: the counts of held answers and of thrown runs start anew. */
function countsCleared(row: TenantDueRow): TenantDueRow {
  const { heldRuns: _held, heldReason: _reason, thrownRuns: _thrown, ...rest } = row;
  return rest;
}

/**
 * What one run of a row said:
 * - `done`: finished, or no longer due at all: drop the row. A reap that becomes due again is handed
 *   over again by the pass;
 * - `{ at }`: look again then (not due yet, or more to do);
 * - `{ at, held: reason }`: refused on purpose until then, and not to be pulled earlier by the pass handing the
 *   same item over again (a standing back-off, as a failed run has, which only a fresh handoff ends). The row
 *   counts the held answers in a row for one reason (`heldRuns`, `heldReason`, restarted by another reason or by any
 *   other answer), so a run can tell how long it has been refused for that reason; a failed retry leaves the count alone;
 * - `retry`: it failed; look again after the back-off. A throw reads the same.
 */
export type TenantDueRun = 'done' | 'retry' | { at: number; held?: string };

/** A row after a held answer: standing back-off (one attempt, so a non-fresh hand-over keeps its time) and the count of held answers for this reason. */
function heldRow(current: TenantDueRow, row: TenantDueRow, at: number, reason: string): TenantDueRow {
  const runs = row.heldReason === reason ? (row.heldRuns ?? 0) : 0;
  return { ...countsCleared(current), attempts: 1, nextAt: Math.max(at, Date.now() + MIN_GAP_MS), heldReason: reason, heldRuns: runs + 1 };
}

/** What the pass's check found for the items it handed one object. */
export interface TenantDueCheck {
  /** Already held, and on time. */
  held: number;
  /** Not held before: the check wrote the row. */
  started: number;
  /** Held, and due more than `overdueAfterMs` ago: the alarm was lost or keeps failing; armed for now. */
  overdue: number;
  /**
   * What the object held before this check, so the pass can say whether the safety net would have
   * found what it rescued (`tenant-due-coverage.ts`, #3540): the earliest time any row already held
   * was due, and null when it held none.
   */
  heldEarliestAt: number | null;
  /**
   * The earliest of those same rows once this check had lowered any of them: a handoff moves an
   * unattempted row to an earlier deadline the directory gives it, and that deadline is what a rescue
   * is due by. Null when it held none. The coverage reading judges the index against this.
   */
  heldDueAt: number | null;
  /** It held rows before this check and no alarm stood for them: a lost alarm, which the check armed. */
  unarmed: boolean;
}

/**
 * What a safety-net re-check found (`recheck`, K-69's nudge, #3540):
 * - `armed`: rows are held and the alarm was missing or a row is overdue: armed for now;
 * - `on-time`: rows are held and the alarm stands for them: nothing changed but the index note;
 * - `cleared`: nothing is held (any more): the object cleared, and its index row with it.
 */
export interface TenantDueRecheck {
  outcome: 'armed' | 'on-time' | 'cleared';
  /** Rows held after the re-check. */
  rows: number;
  /** Rows of a kind this deployment no longer owns, dropped unrun as the alarm drops them. */
  dropped: number;
  /** The earliest row's time as noted, null when cleared. */
  earliestAt: number | null;
}

/**
 * What `state()` reads of one object, for a staff read: the rows it holds by kind, which of them are past their
 * time, the oldest time, and the one alarm stored. Times and counts only: no unit, no tenant, no payload.
 */
export interface TenantDueState {
  /** Rows held. */
  rows: number;
  /** Rows whose time is before the read. */
  pastDue: number;
  /** The earliest row's time (ms since the epoch), null when nothing is held. */
  oldestDueAt: number | null;
  /** Per kind held: its rows, those past their time, and its earliest time. */
  byKind: Partial<Record<TenantDueKind, { rows: number; pastDue: number; oldestDueAt: number }>>;
  /** The alarm the object has stored (ms since the epoch), null when none is set. It may lie in the past. */
  alarmAt: number | null;
  /** The clock the object read these against. */
  readAt: number;
}

/** The RPC surface a `defineTenantDueWorkDO` class exposes over its stub. */
export interface TenantDueWorkDo {
  ensure(tenantId: string, items: readonly TenantDueItem[]): Promise<TenantDueCheck>;
  recheck(tenantId: string): Promise<TenantDueRecheck>;
  /** A plain read: sets, moves and deletes no alarm and no row, and runs nothing. */
  state(): Promise<TenantDueState>;
}

/** The one object per tenant: `ns.get(ns.idFromName(tenantDueWorkName(tenantId)))`. */
export function tenantDueWorkName(tenantId: string): string {
  return `tenant-due:${tenantId}`;
}

/** The bindings that decide who runs an install's owed provision reconcile ({@link reconcileOwnedByTenant}). */
export interface ReconcileOwnerEnv {
  TENANT_DUE_WORK?: unknown;
  /** `'tenant'`: an install the on-wake ask does not reach is reconciled from its tenant's alarm. */
  RECONCILE_OWNER?: string;
  DISPATCH?: unknown;
  WIRE_PLATFORM_KEY?: string;
}

/** Whether installs' owed reconciles run from their tenants' alarms (K-69): the one rule the directory and the control plane read. */
export function reconcileOwnedByTenant(env: ReconcileOwnerEnv): boolean {
  return env.RECONCILE_OWNER === 'tenant' && !!env.TENANT_DUE_WORK && !!env.DISPATCH && !!env.WIRE_PLATFORM_KEY;
}

/** The bindings that decide who runs a tenant's copy cleanup ({@link scopeCopyOwnedByTenant}). */
export interface ScopeCopyOwnerEnv {
  TENANT_DUE_WORK?: unknown;
  DISPATCH?: unknown;
  WIRE_PLATFORM_KEY?: string;
}

/**
 * Whether `tenantId`'s copy cleanup runs from its tenant's alarm (K-69, #3540): for every tenant,
 * wherever the due-work objects are bound and a script can be reached (`DISPATCH`, `WIRE_PLATFORM_KEY`).
 * The one rule the directory's handoff, the pass and the tenant's object all read, so they cannot
 * disagree. It had a switch (`SCOPE_COPY_OWNER`) and a probe of one tenant or scope until it was on for
 * every tenant; `tenantId` is kept so a caller still asks about the tenant it holds.
 */
export function scopeCopyOwnedByTenant(env: ScopeCopyOwnerEnv, _tenantId: string): boolean {
  return !!env.TENANT_DUE_WORK && !!env.DISPATCH && !!env.WIRE_PLATFORM_KEY;
}

/** How far past its time a row may be before the check calls it overdue: K-69's hour. */
export const TENANT_DUE_OVERDUE_MS = 60 * 60_000;

/** Rows one alarm runs; the rest run on an alarm armed at once after it. */
export const TENANT_DUE_ROWS_PER_ALARM = 10;

/**
 * The retry back-off after a failed run: 1, 2, 4, 8 minutes, then the pass's 15. A `reconcile` goes on
 * doubling to six hours: one that stays open past an hour needs a new version of its app, not another
 * wake of the install, and a version that cannot say it finished stays open until then.
 */
export function tenantDueBackoffMs(attempts: number, kind?: TenantDueKind): number {
  const ceiling = kind === 'reconcile' ? 6 * 60 * 60_000 : 15 * 60_000;
  return Math.min(ceiling, 60_000 * 2 ** Math.max(0, attempts - 1));
}

/** Coalesce already-due work and avoid immediately re-delivering an alarm backed by a past deadline. */
const MIN_GAP_MS = 1_000;

export interface TenantDueWorkConfig<Env> {
  /**
   * Whether this deployment runs a kind from the tenants' objects. Read on every alarm, so handing a
   * kind back to the pass needs no call to each object: its rows are dropped, unrun, on the next wake.
   * `tenantId` is the object's tenant, for a deployment that hands a kind to some tenants only (a
   * probe's allowlist, #3540); a deployment that owns a kind for every tenant ignores it.
   */
  owned(env: Env, kind: TenantDueKind, tenantId: string): boolean;
  /**
   * K-69's meter reading (owner decision 2026-12-21): whether this object adds its tenant's `meter` row
   * on its first alarm of a UTC day. Read on every alarm, like `owned`, which still decides whether the
   * row runs. Absent: never, so a deployment opts in by name and owning every kind is not enough.
   */
  meterOnWake?(env: Env, tenantId: string): boolean;
  /** One run of one row. CODE-TIME: the authority is the deployment's; this object decides only when. */
  run(env: Env, tenantId: string, row: TenantDueRow): Promise<TenantDueRun>;
  /** Default {@link TENANT_DUE_OVERDUE_MS}. */
  overdueAfterMs?: number;
  /** Default {@link TENANT_DUE_ROWS_PER_ALARM}. */
  rowsPerAlarm?: number;
  /** Default {@link tenantDueBackoffMs}. */
  backoffMs?(attempts: number, kind?: TenantDueKind): number;
  onError?(err: unknown, env: Env, row: TenantDueRow): void;
  /**
   * A handoff's receipt (#3540): called once `ensure` has kept the items and armed (or noted) for
   * them, before it answers, with what the check found. Awaited, so a caller that awaits `ensure`
   * knows the receipt was written; a hook that throws is logged and never fails the handoff, whose
   * rows and alarm already stand. Absent, `ensure` answers as before.
   */
  onEnsured?(env: Env, tenantId: string, items: readonly TenantDueItem[], check: TenantDueCheck): Promise<void> | void;
  /**
   * K-69's safety net (#3540, `tenant-due-index-do.ts`): where this object notes its earliest due row
   * at every arm (after it by default, before it under `indexOrder: 'note-first'`), and `null` after it
   * clears. Absent, or answering undefined, notes nothing, which is how a deployment that binds no index
   * runs. A note that fails is reported through `onIndexError` (or logged) and never thrown from
   * `ensure` or the alarm: the index is a hint, and the rows and the pass's handoff stand without it.
   */
  index?(env: Env): Pick<TenantDueIndexDo, 'note'> | undefined;
  onIndexError?(err: unknown, env: Env, tenantId: string): void;
  /**
   * Which comes first when this object has an index (#3540). Default `'arm-first'`: the alarm is set,
   * then the index is told, and a note that fails is only reported, as above.
   *
   * `'note-first'` is K-69's order: the index row is made durable first, then the alarm is set.
   * - Every arm, check and clear notes the object's earliest due row. The index answers only once its
   *   row is written, and the object records what the index took (`kept`) in its own storage.
   * - The alarm is set only for rows at or after an earliest the index has taken. So an alarm this
   *   object holds is one the index knows about, and if the alarm is lost the safety net's selection
   *   names the tenant within its overdue bound.
   * - A note that fails, or that the index calls `stale`, is tried again from a fresh read
   *   (`indexNoteAttempts`). If it still fails, it is reported through `onIndexError` and the arm is
   *   withheld wherever the index does not already cover it; any alarm already set stands.
   * - The rows keep the work. The object notes again on its next invocation: its alarm, the pass's
   *   handoff check, the next directory write, or a re-check.
   * - Stamps never go backwards in one object, even on a host whose clock is behind the last
   *   note's, so a note is never `stale` against this object's own earlier one.
   * - A clear leaves a tombstone at its stamp, so an older note acknowledged after it is never
   *   recorded and cannot let the object arm while the index holds `null`.
   *
   * One case is left to the pass's handoff check. If the first note of an object that holds no
   * alarm fails, no alarm and no index row stand for its rows. The handoff check's next `ensure`
   * notes it again, so that check is not retired by this order.
   */
  indexOrder?: 'arm-first' | 'note-first';
  /** One tenant can try note-first. An arm in this mode requires a note taken on this invocation. */
  noteFirstFor?(env: Env, tenantId: string): boolean;
  /** Notes tried per invocation under `'note-first'`, each from a fresh read. Default 2. */
  indexNoteAttempts?: number;
}

const TENANT_KEY = 'tenant';
/**
 * `'note-first'`: the newest note the index took (`kept`), the earliest it covers and its stamp. After
 * a clear it is a tombstone, `earliestAt: Infinity` at the clear's stamp, and is the one key an empty
 * object keeps, as the index keeps a cleared tenant's stamp.
 */
const NOTED_KEY = 'noted';
interface Noted {
  earliestAt: number;
  stamp: number;
}
/**
 * `'note-first'`: the stamp of the newest note this object sent that was not a confirm, written before
 * it leaves. A note recorded in `NOTED_KEY` is confirmed rather than written again only when nothing was
 * sent after it ({@link confirmable}), so a confirm never stands in front of an older note still in flight.
 * Removed at a clear, whose tombstone confirms nothing.
 */
const SENT_KEY = 'sent';

/**
 * Whether a note at `earliestAt` may be sent as a confirm of the recorded one (`unchangedSince`): the
 * index took a note at this same earliest, and no note was sent after it. The index still writes when its
 * row is not that note (it lost the row, or a later note landed), so a confirm never leaves it wrong.
 */
function confirmable(noted: Noted | undefined, sent: number | undefined, earliestAt: number): noted is Noted {
  return noted !== undefined && noted.earliestAt === earliestAt && (sent ?? Number.NEGATIVE_INFINITY) <= noted.stamp;
}
/**
 * K-69's meter reading (owner decision 2026-12-21): the UTC day this object last read its tenant's
 * meter. Its first alarm of any other day adds a `meter` row before it runs anything, when the
 * deployment owns the kind. Kept through a clear, so a tenant whose work ends and starts again on one
 * day is read once; one short key is what a tenant at rest keeps of it.
 */
const METERED_KEY = 'metered';
const ROW_PREFIX = 'row:';
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const rowKey = (kind: TenantDueKind, unit: string) => `${ROW_PREFIX}${kind}:${unit}`;

/** What an arm left: the earliest row's time, or null once nothing is held. */
type Armed = { earliestAt: number | null };
/** What a note-first sync left: the arm's result, and whether the index took the note. */
type Synced = Armed & { acknowledged: boolean };

export function defineTenantDueWorkDO<Env>(
  config: TenantDueWorkConfig<Env>,
): new (ctx: DurableObjectState, env: Env) => DurableObject<Env> & TenantDueWorkDo & { alarm(): Promise<void> } {
  const overdueAfterMs = config.overdueAfterMs ?? TENANT_DUE_OVERDUE_MS;
  const rowsPerAlarm = config.rowsPerAlarm ?? TENANT_DUE_ROWS_PER_ALARM;
  const backoffMs = config.backoffMs ?? tenantDueBackoffMs;
  const noteAttempts = Math.max(1, config.indexNoteAttempts ?? 2);
  /** Ties within one millisecond of one object: notes it sends in one turn keep their order. */
  let seq = 0;
  return class TenantDueWorkDO extends DurableObject<Env> {
    /** `'note-first'`: the last stamp this instance sent, so its stamps never go backwards. */
    #lastStamp = 0;
    /**
     * `'note-first'`: the stamp of the last clear this instance noted. A note older than it that the
     * index acknowledges afterwards is never recorded, even once a reset has wiped the tombstone that
     * says the same in storage. A reply in flight is lost with the instance, so memory is enough.
     */
    #clearedAt = 0;
    /**
     * The rows whose run is in flight, from just before `run` until its settle. A handoff that meets one
     * moves its generation even when it changes nothing else: the run may have read the directory before
     * the write behind the handoff, so its `done` must not drop the row. Any other row's unchanged handoff
     * writes nothing, since a run that starts later reads the directory after the handoff's write. Memory
     * is enough: a run in flight ends with this instance.
     */
    #inFlight = new Set<string>();

    /** The index to note into first, when this deployment or tenant orders the note before the arm. */
    #noteFirstIndex(tenantId: string): Pick<TenantDueIndexDo, 'note'> | undefined {
      return config.indexOrder === 'note-first' || config.noteFirstFor?.(this.env, tenantId) ? config.index?.(this.env) : undefined;
    }

    /**
     * The pass's check: hold a row for each item, and arm the alarm for the earliest. Never runs a
     * row itself, so the pass is never held by a tenant's reap.
     */
    async ensure(tenantId: string, items: readonly TenantDueItem[]): Promise<TenantDueCheck> {
      const noteFirst = this.#noteFirstIndex(tenantId);
      let armed: Armed | undefined;
      let syncReset: boolean | undefined;
      const check = await this.ctx.blockConcurrencyWhile(async () => {
        const stored = await this.ctx.storage.get<string>(TENANT_KEY);
        if (stored !== undefined && stored !== tenantId) {
          throw new Error(`this object holds the due work of tenant ${stored}, not ${tenantId}`);
        }
        const now = Date.now();
        const before = await this.#rows();
        const check: TenantDueCheck = {
          held: 0,
          started: 0,
          overdue: 0,
          heldEarliestAt: before.length === 0 ? null : Math.min(...before.map((r) => r.nextAt)),
          heldDueAt: before.length === 0 ? null : Math.min(...before.map((r) => r.nextAt)),
          unarmed: before.length > 0 && noAlarmStanding(await this.ctx.storage.getAlarm(), now),
        };
        if (items.length === 0) return check;
        for (const item of items) {
          if (!KIND_ORDER.includes(item.kind) || !Number.isFinite(item.dueAt)) {
            throw new Error(`not a due item: ${JSON.stringify(item)}`);
          }
        }
        if (stored === undefined) await this.ctx.storage.put(TENANT_KEY, tenantId);
        for (const { fresh, ...item } of items) {
          const key = rowKey(item.kind, item.unit);
          const row = await this.ctx.storage.get<TenantDueRow>(key);
          if (!row) {
            await this.ctx.storage.put(key, { ...item, nextAt: item.dueAt, attempts: 0, generation: 1 } satisfies TenantDueRow);
            check.started += 1;
            continue;
          }
          // Revalidation follows a deadline moved later. An earlier deadline can advance the
          // alarm, unless a failed run already has a back-off, which only fresh work ends.
          const attempts = fresh ? 0 : row.attempts;
          const nextAt = attempts === 0 ? Math.min(row.nextAt, item.dueAt) : row.nextAt;
          // Nothing moved and no run is in flight for it: the row stands as written (`#inFlight`). A fresh
          // handoff's `freshAs` is read only by a run already in flight, so it needs no write either.
          if (nextAt !== row.nextAt || attempts !== row.attempts || this.#inFlight.has(key)) {
            const generation = row.generation + 1;
            // A fresh handoff ends the hold, and the count of held answers with it: the wait it starts is counted anew.
            await this.ctx.storage.put(key, { ...(fresh ? countsCleared(row) : row), nextAt, attempts, generation, ...(fresh ? { freshAs: { generation, dueAt: item.dueAt } } : {}) } satisfies TenantDueRow);
          }
          check.heldDueAt = Math.min(check.heldDueAt ?? nextAt, nextAt);
          if (nextAt < now - overdueAfterMs) check.overdue += 1;
          else check.held += 1;
        }
        if (noteFirst) syncReset = check.overdue > 0;
        else armed = await this.#arm(now, check.overdue > 0);
        return check;
      });
      if (noteFirst && syncReset !== undefined) await this.#sync(tenantId, noteFirst, syncReset);
      else if (armed) await this.#note(tenantId);
      if (config.onEnsured && items.length > 0) {
        try {
          await config.onEnsured(this.env, tenantId, items, check);
        } catch (err) {
          console.error('tenant due work: the handoff receipt failed; the rows and the alarm stand', { tenantId, err });
        }
      }
      return check;
    }

    /**
     * K-69's safety net (#3540): the nudge for a tenant the index selected as overdue. The index is a
     * hint, so this judges the object's own state afresh, never the selection's: it refuses an object
     * holding another tenant's work, drops rows of a kind the deployment no longer owns (as the alarm
     * would), re-arms only when the alarm is missing or a row is overdue (the handoff check's own
     * rule), and notes what it found, so an index row that was ahead of or behind the object, or
     * stood for an object that holds nothing, is put right. It runs no row: the alarm does.
     *
     * Under `'note-first'` a re-check whose note the index did not take throws once its own changes
     * are kept, so the nudge counts it as failed and asks again on its next run.
     */
    async recheck(tenantId: string): Promise<TenantDueRecheck> {
      // Refused before the block: a throw inside it would reset this object, which belongs to another
      // tenant and may be mid-alarm. An object's tenant never changes to another, only to none.
      const stored = await this.ctx.storage.get<string>(TENANT_KEY);
      if (stored !== undefined && stored !== tenantId) {
        throw new Error(`this object holds the due work of tenant ${stored}, not ${tenantId}`);
      }
      const noteFirst = this.#noteFirstIndex(tenantId);
      if (noteFirst) {
        const found = await this.ctx.blockConcurrencyWhile(async () => {
          const now = Date.now();
          let dropped = 0;
          let overdue = false;
          for (const row of await this.#rows()) {
            if (!config.owned(this.env, row.kind, tenantId)) {
              await this.ctx.storage.delete(rowKey(row.kind, row.unit));
              dropped += 1;
            } else if (row.nextAt < now - overdueAfterMs) {
              overdue = true;
            }
          }
          return { dropped, reset: overdue || noAlarmStanding(await this.ctx.storage.getAlarm(), now) };
        });
        const synced = await this.#sync(tenantId, noteFirst, found.reset);
        if (!synced.acknowledged) {
          throw new Error(`tenant due work: the index did not take tenant ${tenantId}'s note; its rows are kept, and an alarm the index does not cover is withheld`);
        }
        const rows = (await this.#rows()).length;
        const outcome: TenantDueRecheck['outcome'] = synced.earliestAt === null ? 'cleared' : found.reset ? 'armed' : 'on-time';
        return { outcome, rows, dropped: found.dropped, earliestAt: synced.earliestAt };
      }
      const result = await this.ctx.blockConcurrencyWhile(async () => {
        const now = Date.now();
        let dropped = 0;
        let overdue = false;
        for (const row of await this.#rows()) {
          if (!config.owned(this.env, row.kind, tenantId)) {
            await this.ctx.storage.delete(rowKey(row.kind, row.unit));
            dropped += 1;
          } else if (row.nextAt < now - overdueAfterMs) {
            overdue = true;
          }
        }
        const lost = noAlarmStanding(await this.ctx.storage.getAlarm(), now);
        const armed = await this.#arm(now, overdue || lost);
        const rows = (await this.#rows()).length;
        const outcome: TenantDueRecheck['outcome'] = armed.earliestAt === null ? 'cleared' : overdue || lost ? 'armed' : 'on-time';
        return { armed, recheck: { outcome, rows, dropped, earliestAt: armed.earliestAt } satisfies TenantDueRecheck };
      });
      await this.#note(tenantId);
      return result.recheck;
    }

    /** The handler's sets know the time it runs for (`runAlarm`): a next alarm is always later than it. */
    async alarm(info?: AlarmInvocationInfo): Promise<void> {
      await runAlarm(this.ctx.storage, info, () => this.#alarm());
    }

    async #alarm(): Promise<void> {
      const tenantId = await this.ctx.storage.get<string>(TENANT_KEY);
      if (tenantId === undefined) return;
      const now = Date.now();
      await this.#meterOnFirstWake(tenantId, now);
      const rows = await this.#rows();
      const due = rows
        .filter((r) => r.nextAt <= now)
        .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.nextAt - b.nextAt);
      // Persist a recovery wake before the first destructive RPC. The next run re-reads both
      // the deadline and the directory's durable claim before resuming.
      if (due.length) await this.#armRecovery(now);
      for (const row of due.slice(0, rowsPerAlarm)) {
        const key = rowKey(row.kind, row.unit);
        if (!config.owned(this.env, row.kind, tenantId)) {
          // Handed back to the pass: dropped unrun, so the work has one runner.
          await this.ctx.storage.delete(key);
          continue;
        }
        let run: TenantDueRun;
        let threw = false;
        this.#inFlight.add(key);
        try {
          run = await config.run(this.env, tenantId, row);
        } catch (err) {
          if (config.onError) config.onError(err, this.env, row);
          else console.error('tenant due work: a run failed; it is retried on its back-off', { tenantId, kind: row.kind, unit: row.unit, err });
          run = 'retry';
          threw = true;
        }
        try {
          await this.ctx.blockConcurrencyWhile(async () => {
            const current = await this.ctx.storage.get<TenantDueRow>(key);
            if (!current) return;
            if (run === 'retry' && current.freshAs && current.freshAs.generation > row.generation) {
              // The work changed under the run, so its failure is not the new work's: no back-off.
              await this.ctx.storage.put(key, { ...countsCleared(current), attempts: 0, nextAt: Math.max(current.freshAs.dueAt, Date.now() + MIN_GAP_MS) });
            } else if (run === 'retry') {
              const attempts = row.attempts + 1;
              const { thrownRuns: _thrown, ...rest } = current;
              const thrown = threw ? { thrownRuns: (row.thrownRuns ?? 0) + 1 } : {};
              await this.ctx.storage.put(key, { ...rest, ...thrown, attempts, nextAt: Date.now() + backoffMs(attempts, row.kind) });
            } else if (typeof run === 'object' && run.held !== undefined && !(current.freshAs && current.freshAs.generation > row.generation)) {
              // Held, and the hand-over that met the run in flight was not fresh: the refusal stands, as it would have between runs.
              await this.ctx.storage.put(key, heldRow(current, row, run.at, run.held));
            } else if (current.generation !== row.generation) {
              // The new handoff may have arrived after the directory read that produced this result.
              await this.ctx.storage.put(key, { ...countsCleared(current), attempts: 0, nextAt: Math.max(current.nextAt, Date.now() + MIN_GAP_MS) });
            } else if (run === 'done') {
              await this.ctx.storage.delete(key);
              // The day this alarm began, never later than the day the run read: a run that crosses
              // midnight leaves the new day unmarked, so its next wake reads it (a repeat is a no-op).
              if (row.kind === 'meter') await this.ctx.storage.put(METERED_KEY, utcDay(now));
            } else {
              // A held answer never reaches here: without a fresh hand-over it is taken above, and a fresh one bumped the generation.
              await this.ctx.storage.put(key, { ...countsCleared(current), attempts: 0, nextAt: Math.max(run.at, Date.now() + MIN_GAP_MS) });
            }
          });
        } finally {
          this.#inFlight.delete(key);
        }
      }
      const noteFirst = this.#noteFirstIndex(tenantId);
      if (noteFirst) {
        // The recovery wake armed above stands if the note fails: it is this alarm's own retry.
        await this.#sync(tenantId, noteFirst, true);
        return;
      }
      await this.ctx.blockConcurrencyWhile(() => this.#arm(Date.now(), true));
      await this.#note(tenantId);
    }

    /**
     * K-69's order (`indexOrder: 'note-first'`): note the earliest row, and only then arm for it.
     *
     * Each attempt reads the rows and takes its stamp in one block, so a note's stamp orders it with
     * the state it describes: a retry that overtakes a newer note is `stale`, never a regression. The
     * RPC is outside every block, so it never holds this object. After it, one block records what the
     * index took and arms only where an earliest the index took covers the rows, so a row that arrived
     * during the note, or after a failed one, waits for its own note.
     */
    async #sync(tenantId: string, index: Pick<TenantDueIndexDo, 'note'>, reset: boolean): Promise<Synced> {
      let acknowledged = false;
      let taken: Noted | undefined;
      let want: number | null = null;
      for (let attempt = 0; attempt < noteAttempts && !acknowledged; attempt++) {
        const read = await this.ctx.blockConcurrencyWhile(async () => {
          const noted = await this.ctx.storage.get<Noted>(NOTED_KEY);
          const rows = await this.#rows();
          const stamp = this.#stamp(noted);
          if (rows.length === 0) {
            // Nothing held: clear first. Clearing sets no alarm, so it needs no note ahead of it. What is
            // recorded becomes a tombstone at the clear's stamp: an older note acknowledged after it is
            // refused by the stamp guard below, no earliest covers an arm until a newer note is taken,
            // and the stamp floor outlives the clear.
            await this.#clear();
            await this.ctx.storage.put(NOTED_KEY, { earliestAt: Number.POSITIVE_INFINITY, stamp } satisfies Noted);
            await this.ctx.storage.delete(SENT_KEY);
            this.#clearedAt = Math.max(this.#clearedAt, stamp);
            return { stamp, want: null, since: undefined };
          }
          const want = Math.min(...rows.map((r) => r.nextAt));
          // The earliest the index took and nothing sent since: confirm it, which writes nothing on
          // either side when the index still holds it. Otherwise this note is sent, and says so first.
          if (confirmable(noted, await this.ctx.storage.get<number>(SENT_KEY), want)) return { stamp, want, since: noted.stamp };
          await this.ctx.storage.put(SENT_KEY, stamp);
          return { stamp, want, since: undefined };
        });
        want = read.want;
        try {
          const answer = await index.note(tenantId, read.stamp, read.want, read.since);
          acknowledged = answer === 'kept' || answer === 'unchanged';
          if (!acknowledged) throw new Error('the index holds a newer note for this tenant than this one (stale)');
          // A confirm the index answered `unchanged` is the recorded note, taken again now.
          if (read.want !== null) taken = { earliestAt: read.want, stamp: answer === 'unchanged' && read.since !== undefined ? read.since : read.stamp };
        } catch (err) {
          // A confirm that got no answer proves nothing about the index: the next note is a full one.
          if (read.since !== undefined) await this.ctx.blockConcurrencyWhile(() => this.ctx.storage.put(SENT_KEY, read.stamp));
          if (attempt + 1 < noteAttempts) continue;
          if (config.onIndexError) config.onIndexError(err, this.env, tenantId);
          else console.error('tenant due work: the index note failed; the rows are kept and an alarm it does not cover is withheld', { tenantId, err });
        }
      }
      if (want === null && taken === undefined) return { earliestAt: null, acknowledged };
      return this.ctx.blockConcurrencyWhile(async () => {
        let noted = await this.ctx.storage.get<Noted>(NOTED_KEY);
        if (taken && taken.stamp > this.#clearedAt && (!noted || noted.stamp < taken.stamp)) {
          noted = taken;
          await this.ctx.storage.put(NOTED_KEY, noted);
        }
        const rows = await this.#rows();
        // Emptied meanwhile: the sync that emptied it clears it.
        if (rows.length === 0) return { earliestAt: null, acknowledged };
        const due = Math.min(...rows.map((r) => r.nextAt));
        // A tenant may have run arm-first since its last pilot. Only a note taken now proves the
        // index covers this arm. The deployment-wide note-first mode can reuse its saved coverage.
        const coverage = config.indexOrder === 'note-first' || (taken !== undefined && taken.stamp === noted?.stamp);
        if (coverage && noted !== undefined && noted.earliestAt <= due) await this.#armFor(Date.now(), due, reset);
        return { earliestAt: due, acknowledged };
      });
    }

    /** A stamp later than any this object sent, read from the clock where the clock is ahead. */
    #stamp(noted: Noted | undefined): number {
      seq = (seq + 1) % 1_000;
      const stamp = Math.max(Date.now() * 1_000 + seq, this.#lastStamp + 1, (noted?.stamp ?? 0) + 1);
      this.#lastStamp = stamp;
      return stamp;
    }

    /**
     * Note the object's earliest due row in the index, after the arm's block, so the RPC never holds this
     * object. The note the index took is recorded (`NOTED_KEY`), and the next note at the same earliest is
     * a confirm (`unchangedSince`), which the index answers by a read when its row is still that note: a
     * pass that changed nothing writes on neither side, and an index that lost the row is written again.
     */
    async #note(tenantId: string): Promise<void> {
      const index = config.index?.(this.env);
      if (!index) return;
      try {
        const note = await this.ctx.blockConcurrencyWhile(async () => {
          const prior = await this.ctx.storage.get<Noted>(NOTED_KEY);
          const rows = await this.#rows();
          const earliestAt = rows.length ? Math.min(...rows.map((row) => row.nextAt)) : null;
          const stamp = this.#stamp(prior);
          if (earliestAt !== null && confirmable(prior, await this.ctx.storage.get<number>(SENT_KEY), earliestAt)) {
            return { stamp, earliestAt, since: prior.stamp };
          }
          if (earliestAt === null) this.#clearedAt = Math.max(this.#clearedAt, stamp);
          if (prior && earliestAt === null && !config.noteFirstFor) {
            // A clear without a note-first pilot keeps nothing, as before notes were recorded (D-79).
            await this.ctx.storage.delete([NOTED_KEY, SENT_KEY]);
          } else if (prior) {
            // Rollback can replace the index row. Preserve the stamp across evictions and clear the old
            // coverage before sending, so a note whose reply is lost is never confirmed in its place.
            await this.ctx.storage.put(NOTED_KEY, { earliestAt: Number.POSITIVE_INFINITY, stamp } satisfies Noted);
          }
          return { stamp, earliestAt, since: undefined as number | undefined };
        });
        let answer: TenantDueNote;
        try {
          answer = await index.note(tenantId, note.stamp, note.earliestAt, note.since);
        } catch (err) {
          // A confirm that got no answer proves nothing about the index: clear the coverage it stood on,
          // as a sent note does, so the next note is a full one.
          if (note.since !== undefined) {
            await this.ctx.blockConcurrencyWhile(async () => {
              if ((await this.ctx.storage.get<Noted>(NOTED_KEY))?.stamp === note.since) {
                await this.ctx.storage.put(NOTED_KEY, { earliestAt: Number.POSITIVE_INFINITY, stamp: note.stamp } satisfies Noted);
              }
            });
          }
          throw err;
        }
        if (answer === 'kept' && note.earliestAt !== null) {
          const taken: Noted = { earliestAt: note.earliestAt, stamp: note.stamp };
          await this.ctx.blockConcurrencyWhile(async () => {
            const noted = await this.ctx.storage.get<Noted>(NOTED_KEY);
            // The newest note wins; one older than a clear, or than a note sent after it, is never recorded.
            if (taken.stamp > this.#clearedAt && (!noted || noted.stamp <= taken.stamp)) await this.ctx.storage.put(NOTED_KEY, taken);
          });
        }
      } catch (err) {
        if (config.onIndexError) config.onIndexError(err, this.env, tenantId);
        else console.error('tenant due work: the index note failed; the alarm and the pass still hold the work', { tenantId, err });
      }
    }

    /**
     * The first alarm of a UTC day adds the day's `meter` row, due now, unless the day is read or a
     * row is already held (one retrying on its back-off keeps it). The run that ends it `done` marks
     * the day read; a run past midnight reads, and marks, the day it ran in.
     */
    async #meterOnFirstWake(tenantId: string, now: number): Promise<void> {
      if (!config.meterOnWake?.(this.env, tenantId) || !config.owned(this.env, 'meter', tenantId)) return;
      await this.ctx.blockConcurrencyWhile(async () => {
        if ((await this.ctx.storage.get<string>(METERED_KEY)) === utcDay(now)) return;
        const key = rowKey('meter', tenantId);
        if (await this.ctx.storage.get<TenantDueRow>(key)) return;
        await this.ctx.storage.put(key, { kind: 'meter', unit: tenantId, dueAt: now, nextAt: now, attempts: 0, generation: 1 } satisfies TenantDueRow);
      });
    }

    async #armRecovery(now: number): Promise<void> {
      await this.ctx.blockConcurrencyWhile(async () => {
        await armAlarmNoLaterThan(this.ctx.storage, now + backoffMs(1));
      });
    }

    async state(): Promise<TenantDueState> {
      const readAt = Date.now();
      const rows = await this.#rows();
      const byKind: TenantDueState['byKind'] = {};
      for (const row of rows) {
        const held = byKind[row.kind];
        const past = row.nextAt < readAt ? 1 : 0;
        byKind[row.kind] = held
          ? { rows: held.rows + 1, pastDue: held.pastDue + past, oldestDueAt: Math.min(held.oldestDueAt, row.nextAt) }
          : { rows: 1, pastDue: past, oldestDueAt: row.nextAt };
      }
      return {
        rows: rows.length,
        pastDue: rows.filter((r) => r.nextAt < readAt).length,
        oldestDueAt: rows.length === 0 ? null : Math.min(...rows.map((r) => r.nextAt)),
        byKind,
        alarmAt: await this.ctx.storage.getAlarm(),
        readAt,
      };
    }

    async #rows(): Promise<TenantDueRow[]> {
      return [...(await this.ctx.storage.list<TenantDueRow>({ prefix: ROW_PREFIX })).values()];
    }

    /** Arm for the earliest row, or clear when none is left. `reset` re-arms an alarm that is stuck in the past. */
    async #arm(now: number, reset: boolean): Promise<Armed> {
      const rows = await this.#rows();
      if (rows.length === 0) {
        await this.#clear();
        return { earliestAt: null };
      }
      // The index is told when the earliest row is due, not when the alarm fires: a row overdue by an
      // hour is overdue whatever the alarm says.
      const due = Math.min(...rows.map((r) => r.nextAt));
      await this.#armFor(now, due, reset);
      return { earliestAt: due };
    }

    async #armFor(now: number, due: number, reset: boolean): Promise<void> {
      const earliest = Math.max(due, now + MIN_GAP_MS);
      if (reset) await setAlarmAfterRunning(this.ctx.storage, earliest);
      else await armAlarmNoLaterThan(this.ctx.storage, earliest);
    }

    /** The caller leaves its tombstone in `NOTED_KEY`, or removes it (`#note` without a note-first pilot). */
    async #clear(): Promise<void> {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.delete(TENANT_KEY);
    }
  };
}
