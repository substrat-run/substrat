import { DurableObject } from 'cloudflare:workers';
import type { TenantDueIndexDo } from './tenant-due-index-do.js';

/**
 * K-69 (no scheduled walk over tenants), step 4.2 (rfc/tenant-scale.md §7.4, §8.8, §12; #3376): a
 * connection's connector sweep driven by that connection's own alarm, rather than by a phase of the
 * `*\/15` pass that walks every connection.
 *
 * One object per connection (`connectionSweepName`). It holds the connection's address and its
 * alarm, nothing else: no credential, no authority, no data. Each alarm runs the deployment's sweep
 * for the one connection (`run`, closed over at code time like `defineKickCoalescerDO`'s), and then
 * arms the next: at the connection's interval from the end of this run, or at the time the sweep
 * itself said is worth another try (a crash back-off's end, a provider's poll interval). Its sweep is
 * the pass's own, so the attempt rows, the crash back-off, the per-connection budget, the landings
 * and the operator's pause (#3324) all hold unchanged. What changes is that one connection's sweep is
 * its own invocation: a slow or failing one holds no other connection behind it.
 *
 * Nothing is kept at rest (D-79): an object whose connection is revoked or gone clears its storage
 * and arms nothing, and so does one whose deployment has handed the sweep back to the pass (`owned`
 * false). A handed-back object is woken again only by `ensure`.
 *
 * Where its deployment gives it an index (`index`, #3376), it notes there when its alarm is next due
 * after every check and every arm, and `null` when it clears, so the pass can read which connections
 * are overdue instead of asking every one. It arms first and notes second; a note that fails is only
 * reported. The index is a hint: the alarm decides when the sweep runs.
 *
 * How long and how often one connection's sweep runs in a UTC day is bounded: a number of runs and an
 * active time. At either limit nothing runs until the next 00:00 UTC (spread by id, as a first run
 * is), whoever asks: the alarm checks before it runs, and `ensure` never arms sooner. The two counts
 * are the only other thing an object keeps, and they go with the rest when it clears. A run is charged
 * before it starts, at {@link CONNECTION_SWEEP_RUN_CHARGE_MS}, and corrected to its real length when
 * it ends, so a run that dies half-way stays charged.
 */

/** Which connection an object sweeps: what the deployment needs to read it back. */
export interface ConnectionSweepRef {
  id: string;
  tenantId: string;
  vertical: string;
  provider: string;
}

/** What one run of a connection's sweep said, so the object knows when to run again. */
export interface ConnectionSweepRun {
  /** The connection is revoked or no longer exists: clear, and arm nothing. */
  gone?: boolean;
  /** Epoch ms: the sweep waited the connection out (back-off, poll interval) until then. */
  notBefore?: number;
  /** This connection's interval between runs, ms. Absent, the object's default. */
  intervalMs?: number;
}

/**
 * What the pass's check found for one connection (`ensure`):
 * - `held`: armed, on time. The connection's own alarm has it.
 * - `started`: nothing was armed, so the check armed it. The first time for a connection, or one the
 *   pass handed over this pass; on any later pass, an alarm that was lost.
 * - `overdue`: armed for a time more than `overdueAfterMs` gone, so the check armed it for now.
 */
export type ConnectionSweepCheck = 'held' | 'started' | 'overdue';

/** The RPC surface a `defineConnectionSweepDO` class exposes over its stub. */
export interface ConnectionSweepDo {
  ensure(connection: ConnectionSweepRef): Promise<ConnectionSweepCheck>;
}

/** What a connection had used when it reached a daily limit, and when its sweep starts again. */
export interface ConnectionSweepLimit {
  runs: number;
  activeMs: number;
  /** Epoch ms. */
  resumesAt: number;
}

/** One connection's use of one UTC day. */
export interface ConnectionSweepDay {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  runs: number;
  activeMs: number;
  /** The deployment's `onLimit` has answered for this day. */
  told?: true;
}

/** The one object per connection: `ns.get(ns.idFromName(connectionSweepName(connectionId)))`. */
export function connectionSweepName(connectionId: string): string {
  return `connection:${connectionId}`;
}

/** A connection's default interval between runs: the pass's cadence, as each connection had. */
export const CONNECTION_SWEEP_INTERVAL_MS = 15 * 60_000;

/** How far past its time an armed alarm may be before the check calls it overdue: K-69's hour. */
export const CONNECTION_SWEEP_OVERDUE_MS = 60 * 60_000;

/**
 * The window a connection's first run is spread over, by its id. Handing every connection over in one
 * pass would otherwise start every sweep in the same second.
 */
export const CONNECTION_SWEEP_FIRST_SPREAD_MS = 5 * 60_000;

/**
 * The most runs one connection's sweep starts in a UTC day. The shortest interval a connector can
 * declare is 15 minutes, counted from a run's end, so a healthy connection starts at most 96.
 */
export const CONNECTION_SWEEP_DAILY_RUNS = 200;

/** The most time one connection's sweep is active in a UTC day, where its deployment names no other. */
export const CONNECTION_SWEEP_DAILY_ACTIVE_MS = 80 * 60_000;

/** What a run is charged before it starts: the longest an alarm handler may run (15 minutes). */
export const CONNECTION_SWEEP_RUN_CHARGE_MS = 15 * 60_000;

/** The least gap between two runs, so a sweep that answers a time already gone never spins. */
const MIN_GAP_MS = 60_000;

/** A stable spread of `[0, spreadMs)` by a connection's id. */
export function spreadOf(connectionId: string, spreadMs: number): number {
  // FNV-1a, then a finalizing mix: ids that differ only in a last character still land far apart.
  let h = 0x811c9dc5;
  for (let i = 0; i < connectionId.length; i += 1) h = Math.imul(h ^ connectionId.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) >>> 0;
  return spreadMs > 0 ? h % spreadMs : 0;
}

export interface ConnectionSweepConfig<Env> {
  /**
   * Whether this connection is swept by its object. Read on every alarm, so handing the sweep back
   * needs no call to the object: it clears on its next wake.
   */
  owned(env: Env, connection: ConnectionSweepRef): boolean;
  /**
   * One run of one connection's sweep. CODE-TIME, as `defineKickCoalescerDO`'s `run`: the authority
   * is the deployment's, so this object decides only WHEN. A throw is logged and the next run armed
   * at the interval; it is never rethrown, since the runtime's own alarm retries would run the sweep
   * again at once, which the sweep's crash back-off exists to prevent.
   */
  run(env: Env, connection: ConnectionSweepRef): Promise<ConnectionSweepRun>;
  /** Default {@link CONNECTION_SWEEP_INTERVAL_MS}. */
  intervalMs?: number;
  /** Default {@link CONNECTION_SWEEP_OVERDUE_MS}. */
  overdueAfterMs?: number;
  /** Delay before a connection's first run. Default: spread over {@link CONNECTION_SWEEP_FIRST_SPREAD_MS} by id. */
  firstDelayMs?(connectionId: string): number;
  onError?(err: unknown, env: Env): void;
  /** Default {@link CONNECTION_SWEEP_DAILY_RUNS}. */
  dailyRuns?: number;
  /** This connection's active time a day, ms. Default {@link CONNECTION_SWEEP_DAILY_ACTIVE_MS}. */
  dailyActiveMs?(env: Env, connection: ConnectionSweepRef): number;
  /** Default {@link CONNECTION_SWEEP_RUN_CHARGE_MS}. */
  runChargeMs?: number;
  /**
   * The connection reached a limit: the deployment records it where staff and the pass can read it.
   * Asked once a day; a throw is logged, and asked again at the next alarm or `ensure`.
   */
  onLimit?(env: Env, connection: ConnectionSweepRef, limit: ConnectionSweepLimit): Promise<void>;
  /**
   * #3376: where this object notes when its alarm is next due (`tenant-due-index-do.ts`). Read on every
   * note, so a deployment turns it on and off without a call to the object. Absent, or answering
   * undefined, notes nothing.
   */
  index?(env: Env): Pick<TenantDueIndexDo, 'noteConnection'> | undefined;
}

const KEY = 'connection';
const DAY_KEY = 'day';
const DAY_MS = 24 * 60 * 60_000;

const utcDayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const sameRef = (a: ConnectionSweepRef, b: ConnectionSweepRef): boolean =>
  a.id === b.id && a.tenantId === b.tenantId && a.vertical === b.vertical && a.provider === b.provider;

export function defineConnectionSweepDO<Env>(
  config: ConnectionSweepConfig<Env>,
): new (ctx: DurableObjectState, env: Env) => DurableObject<Env> & ConnectionSweepDo {
  const intervalMs = config.intervalMs ?? CONNECTION_SWEEP_INTERVAL_MS;
  const overdueAfterMs = config.overdueAfterMs ?? CONNECTION_SWEEP_OVERDUE_MS;
  const firstDelayMs = config.firstDelayMs ?? ((id: string) => spreadOf(id, CONNECTION_SWEEP_FIRST_SPREAD_MS));
  const dailyRuns = config.dailyRuns ?? CONNECTION_SWEEP_DAILY_RUNS;
  const runChargeMs = config.runChargeMs ?? CONNECTION_SWEEP_RUN_CHARGE_MS;
  return class ConnectionSweepDO extends DurableObject<Env> {
    /** The last stamp this instance noted, so its stamps never go backwards. */
    #stamp = 0;
    /** A run is in progress, so the day holds its charge and not yet its real length. */
    #running = false;

    /** What the connection has used of the UTC day `now` falls in. */
    async #day(now: number): Promise<ConnectionSweepDay> {
      const day = utcDayOf(now);
      const stored = await this.ctx.storage.get<ConnectionSweepDay>(DAY_KEY);
      return stored?.day === day ? stored : { day, runs: 0, activeMs: 0 };
    }

    /** The limit `used` has reached, or undefined while the connection may still run that day. */
    #limit(connection: ConnectionSweepRef, used: ConnectionSweepDay): ConnectionSweepLimit | undefined {
      const activeMs = config.dailyActiveMs?.(this.env, connection) ?? CONNECTION_SWEEP_DAILY_ACTIVE_MS;
      if (used.runs < dailyRuns && used.activeMs < activeMs) return undefined;
      const resumesAt = Date.parse(used.day) + DAY_MS + Math.max(0, firstDelayMs(connection.id));
      return { runs: used.runs, activeMs: used.activeMs, resumesAt };
    }

    /** Tell the deployment, once a day. Never throws. */
    async #tell(connection: ConnectionSweepRef, used: ConnectionSweepDay, limit: ConnectionSweepLimit): Promise<void> {
      if (used.told || !config.onLimit) return;
      try {
        await config.onLimit(this.env, connection, limit);
        // Read again: the day may have moved on while the deployment answered, and `used` with it.
        const stored = await this.ctx.storage.get<ConnectionSweepDay>(DAY_KEY);
        if (stored?.day === used.day) await this.ctx.storage.put(DAY_KEY, { ...stored, told: true } satisfies ConnectionSweepDay);
      } catch (err) {
        console.error('connection sweep: the daily limit could not be recorded; the limit stands', { connectionId: connection.id, err });
      }
    }

    /** Arm nothing before the limit's day is over. */
    async #hold(connection: ConnectionSweepRef, used: ConnectionSweepDay, limit: ConnectionSweepLimit): Promise<void> {
      await this.ctx.storage.setAlarm(limit.resumesAt);
      await this.#note(connection, limit.resumesAt);
      await this.#tell(connection, used, limit);
    }

    /** Tell the index when this connection is next due, or `null` once cleared. Never throws. */
    async #note(connection: ConnectionSweepRef, nextAt: number | null): Promise<void> {
      const index = config.index?.(this.env);
      if (!index) return;
      this.#stamp = Math.max(Date.now(), this.#stamp + 1);
      try {
        await index.noteConnection(connection, this.#stamp, nextAt);
      } catch (err) {
        console.error('connection sweep: the due index note failed; the alarm stands', { connectionId: connection.id, err });
      }
    }

    /**
     * The pass's check (K-69): make sure this connection's alarm is armed, and say what was found.
     * Never runs the sweep itself, so the pass is never held by a connection's provider.
     */
    async ensure(connection: ConnectionSweepRef): Promise<ConnectionSweepCheck> {
      const stored = await this.ctx.storage.get<ConnectionSweepRef>(KEY);
      if (stored && stored.id !== connection.id) {
        throw new Error(`this object sweeps connection ${stored.id}, not ${connection.id}`);
      }
      if (!stored || !sameRef(stored, connection)) await this.ctx.storage.put(KEY, connection);
      const at = await this.ctx.storage.getAlarm();
      const now = Date.now();
      // Taken on both sides of the read: a run in progress has only its charge in the day, which is
      // no use of it, and the run may end before this check is done.
      const before = this.#running;
      const used = await this.#day(now);
      const limit = before || this.#running ? undefined : this.#limit(connection, used);
      let found: ConnectionSweepCheck = 'held';
      let next = at;
      if (at === null) {
        found = 'started';
        next = limit?.resumesAt ?? now + Math.max(0, firstDelayMs(connection.id));
      } else if (at < now - overdueAfterMs) {
        found = 'overdue';
        next = limit?.resumesAt ?? now;
      }
      if (next !== at) await this.ctx.storage.setAlarm(next!);
      await this.#note(connection, next!);
      // A record the alarm could not make, or a run that died before it: the next check makes it.
      if (limit) await this.#tell(connection, used, limit);
      return found;
    }

    async alarm(): Promise<void> {
      const connection = await this.ctx.storage.get<ConnectionSweepRef>(KEY);
      if (!connection || !config.owned(this.env, connection)) {
        await this.#clear(connection);
        return;
      }
      const started = Date.now();
      const before = await this.#day(started);
      const limited = this.#limit(connection, before);
      if (limited) {
        await this.#hold(connection, before, limited);
        return;
      }
      // Charged before the run: one that dies with its isolate is never corrected down.
      const charged: ConnectionSweepDay = { ...before, runs: before.runs + 1, activeMs: before.activeMs + runChargeMs };
      await this.ctx.storage.put(DAY_KEY, charged);
      let run: ConnectionSweepRun = {};
      this.#running = true;
      try {
        run = await config.run(this.env, connection);
      } catch (err) {
        if (config.onError) config.onError(err, this.env);
        else console.error('connection sweep: the run failed; the next is armed at the interval', { connectionId: connection.id, err });
      }
      if (run.gone) {
        this.#running = false;
        await this.#clear(connection);
        return;
      }
      const ended = Date.now();
      const used: ConnectionSweepDay = { ...charged, activeMs: before.activeMs + Math.max(0, ended - started) };
      await this.ctx.storage.put(DAY_KEY, used);
      // Only now does the day hold the run's real length.
      this.#running = false;
      // A run that ran past midnight is charged to the day it started in, which is over.
      const reached = used.day === utcDayOf(ended) ? this.#limit(connection, used) : undefined;
      if (reached) {
        await this.#hold(connection, used, reached);
        return;
      }
      // From the run's end: a provider's poll interval is judged against the outcome row its sweep
      // writes as it ends, so an interval from the start would wake the object only to wait it out.
      const next = Math.max(run.notBefore ?? Date.now() + (run.intervalMs ?? intervalMs), Date.now() + MIN_GAP_MS);
      await this.ctx.storage.setAlarm(next);
      await this.#note(connection, next);
    }

    async #clear(connection: ConnectionSweepRef | undefined): Promise<void> {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      if (connection) await this.#note(connection, null);
    }
  };
}
