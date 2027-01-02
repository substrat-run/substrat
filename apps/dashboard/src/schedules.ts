import { SWEEP_IDLE_HOLD_MS, type DeployManifest, type SweepRunEntry } from '@substrat-run/contracts';

/**
 * The schedule-health derivation (#1232) — the pure join between what a version
 * DECLARES (the manifest's schedules, with `everyMinutes`) and what the sweep
 * RECORDED (`_substrat_sweep_runs` rows keyed `<scopeId>:<operation>`). Kept out
 * of the worker route and out of React for the same reason the drain handlers
 * are pure over their inputs: the verdicts below are the whole feature, and a
 * verdict you cannot table-test is a verdict nobody trusts.
 */

/**
 * One sweep window: the platform cron fires every 15 minutes (apps/control-plane
 * wrangler.jsonc), and the CP-less scope sweeper's alarm gap is tighter (2 min) —
 * the dashboard cannot tell which path a scope is on, so it grants the looser
 * bound everywhere.
 */
export const SWEEP_WINDOW_MINUTES = 15;

/** The gap between a sweeper pass's end and the next (the supplied sweeper's interval). */
export const SWEEP_PASS_MINUTES = 2;

/**
 * How far past `lastRun.at + everyMinutes` a schedule may be before it reads overdue. One sweep window,
 * and for a schedule that runs at least as often as a scope files its idle ok runs (`SWEEP_IDLE_HOLD_MS`)
 * that window plus two passes and a margin: while it runs, its newest row can be that old without
 * anything wrong (the run one window after a filing may be a pass late, and its row a drain later). A
 * schedule that runs less often files every run, so the one window holds for it. The dashboard cannot tell
 * an app that holds from one that does not, so a schedule that stopped while its sweeper runs is found
 * after its cadence plus this grace, about an hour, for both.
 */
export function overdueGraceMinutes(everyMinutes: number): number {
  const hold = SWEEP_IDLE_HOLD_MS / 60_000;
  return everyMinutes <= hold ? Math.max(SWEEP_WINDOW_MINUTES, hold + 2 * SWEEP_PASS_MINUTES + 5) : SWEEP_WINDOW_MINUTES;
}

/**
 * How long the scope may go without ANY sweep row — skips included — before the
 * verdicts stop blaming schedules and start naming the sweeper. Two windows: one
 * window is an ordinary cron gap, two is a stopped loop. Plus one pass: a scope's liveness pulse is held
 * back while its newest pulse is under eight minutes old (`PULSE_ROW_REFRESH_MS`), which leaves a live
 * scope's newest row up to about 30 minutes old when one pass misses it.
 */
export const SWEEPER_SILENT_AFTER_MS = (2 * SWEEP_WINDOW_MINUTES + SWEEP_PASS_MINUTES) * 60_000;

// A type, not an interface: the route's output declares a sweep row loose, and only a type
// alias is assignable to the index signature that gives it.
export type ScheduleRunView = {
  id: string;
  outcome: string;
  at: string;
  error: string | null;
  elapsedMs: number | null;
  /** The freshness rows' evidence timestamp (#1272); null on schedule rows. */
  observedAt: string | null;
};

export interface AppScheduleRow {
  operation: string;
  moduleId: string;
  everyMinutes: number;
  permissions: string[];
  /** The newest FIRING (ok or failed) — a skip is not a run. Null = never fired. */
  lastRun: ScheduleRunView | null;
  /** `lastRun.at + everyMinutes` — the same arithmetic the scheduler itself uses. Null = never fired. */
  nextDueAt: string | null;
  /**
   * The verdict, in the order a reader needs it:
   * - `sweeper-silent` — no sweep row of ANY outcome recently; nothing below is
   *   the schedule's fault, and saying "overdue" would blame the wrong thing.
   * - `never-run` — the sweep reaches the scope, this schedule has never fired
   *   (the scheduler treats no-last-run as immediately due, so this resolves on
   *   the next pass or becomes `overdue` honestly).
   * - `overdue` — past next-due by more than one sweep window. ADDITIVE grace,
   *   deliberately: cadence + one window is derived from the same numbers the
   *   scheduler uses, where a 2× multiplier would tell a daily schedule's owner
   *   a full day late and false-alarm a five-minute one.
   * - `healthy` — inside the bound.
   */
  health: 'healthy' | 'overdue' | 'never-run' | 'sweeper-silent';
  /** Recent firings (ok+failed, never skips), newest first — the strip. */
  runs: ScheduleRunView[];
}

const viewOf = (r: SweepRunEntry): ScheduleRunView => ({
  id: r.id,
  outcome: r.outcome,
  at: r.at,
  error: r.error,
  elapsedMs: r.elapsedMs,
  observedAt: r.observedAt,
});

/**
 * Derive every declared schedule's verdict. `runsByOperation` carries the ok+failed
 * rows per operation (newest first, as `/sweep-runs` answers); `lastSweepAt` is the
 * newest row of ANY outcome for the scope — the liveness read. A schedule that is
 * not due writes no row, so for an app with nothing due this is the scope's `skipped` pulse
 * (`schedulePulseDue`, about one row in ten minutes), well inside `SWEEPER_SILENT_AFTER_MS`.
 */
/** One declared freshness expectation's verdict on an app (#1232). */
export interface AppFreshnessRow {
  eventType: string;
  moduleId: string;
  withinHours: number;
  /** The newest matching evidence the evaluator recorded; null = never observed. */
  observedAt: string | null;
  /**
   * - `sweeper-silent` — as for schedules: nothing below is the expectation's fault.
   * - `never-seen` — no event of this type has ever landed (the never-run analogue;
   *   a brand-new install must not open red).
   * - `stale` — the last recorded verdict says the window lapsed.
   * - `fresh` — evidence within the window.
   */
  health: 'fresh' | 'stale' | 'never-seen' | 'sweeper-silent';
  /** Recent verdict changes + heartbeats, newest first — sparse by design. */
  runs: ScheduleRunView[];
}

/**
 * Derive each declared freshness expectation's verdict from its recorded rows.
 * Unlike schedules there is no next-due arithmetic to re-run: the evaluator
 * already judged, change-gated and heartbeat-bounded — the newest row IS the
 * verdict, and this only translates outcomes into the panel's vocabulary.
 * Rows arrive unfiltered by outcome (change-gating means no flood to dodge).
 */
export function deriveFreshnessHealth(
  declared: NonNullable<DeployManifest['freshness']>,
  runsByEventType: Map<string, SweepRunEntry[]>,
  lastSweepAt: string | null,
  now: number,
  /** K-69: false where the running version has no sweeper: no pulse is owed, so its absence says nothing. */
  swept = true,
): AppFreshnessRow[] {
  const silent = swept && (lastSweepAt === null || now - Date.parse(lastSweepAt) > SWEEPER_SILENT_AFTER_MS);
  // Collapse duplicate declarations exactly as the evaluator does — tightest
  // window, first declarer named — so the panel shows what is actually judged.
  const seen = new Map<string, { moduleId: string; withinHours: number }>();
  for (const spec of declared) {
    const prev = seen.get(spec.eventType);
    if (prev === undefined || spec.within.hours < prev.withinHours) {
      seen.set(spec.eventType, { moduleId: spec.moduleId, withinHours: spec.within.hours });
    }
  }
  return [...seen].map(([eventType, { moduleId, withinHours }]) => {
    const runs = (runsByEventType.get(eventType) ?? []).map(viewOf);
    const last = runs[0] ?? null;
    const health: AppFreshnessRow['health'] = silent
      ? 'sweeper-silent'
      : last === null || last.outcome === 'skipped'
        ? 'never-seen'
        : last.outcome === 'failed'
          ? 'stale'
          : 'fresh';
    return {
      eventType,
      moduleId,
      withinHours,
      observedAt: last?.observedAt ?? null,
      health,
      runs,
    };
  });
}

export function deriveScheduleHealth(
  declared: NonNullable<DeployManifest['schedules']>,
  runsByOperation: Map<string, SweepRunEntry[]>,
  lastSweepAt: string | null,
  now: number,
  /** K-69: false where the running version has no sweeper: no pulse is owed, so its absence says nothing. */
  swept = true,
): AppScheduleRow[] {
  const silent = swept && (lastSweepAt === null || now - Date.parse(lastSweepAt) > SWEEPER_SILENT_AFTER_MS);
  return declared.map((spec) => {
    const runs = (runsByOperation.get(spec.operation) ?? []).map(viewOf);
    const lastRun = runs[0] ?? null;
    const nextDueMs =
      lastRun === null ? null : Date.parse(lastRun.at) + spec.cadence.everyMinutes * 60_000;
    const health: AppScheduleRow['health'] = silent
      ? 'sweeper-silent'
      : lastRun === null
        ? 'never-run'
        : now > nextDueMs! + overdueGraceMinutes(spec.cadence.everyMinutes) * 60_000
          ? 'overdue'
          : 'healthy';
    return {
      operation: spec.operation,
      moduleId: spec.moduleId,
      everyMinutes: spec.cadence.everyMinutes,
      permissions: [...spec.permissions],
      lastRun,
      nextDueAt: nextDueMs === null ? null : new Date(nextDueMs).toISOString(),
      health,
      runs,
    };
  });
}

/** The kinds of sweep row the platform's pass writes for one scope. */
const SCOPE_SWEEP_KINDS = ['schedule', 'freshness', 'vertical-events'] as const;

/**
 * The newest sweep row that proves the platform's pass reached `scopeId`, or null: the liveness the
 * verdicts above take as `lastSweepAt`. Every kind the pass writes per scope counts — a
 * freshness-only app writes no schedule rows — and connector rows do not: a poll a vertical asked
 * for (#2672) is recorded as a connector row for its scope, and proves nothing about the sweeper.
 */
export async function lastScopeSweepAt<S extends string>(
  list: (filter: { kind: (typeof SCOPE_SWEEP_KINDS)[number]; scopeId: S; limit: number }) => Promise<SweepRunEntry[]>,
  scopeId: S,
): Promise<string | null> {
  const rows = await Promise.all(SCOPE_SWEEP_KINDS.map((kind) => list({ kind, scopeId, limit: 1 })));
  const ats = rows.flatMap((r) => (r[0] ? [r[0].at] : []));
  return ats.length === 0 ? null : ats.reduce((a, b) => (a > b ? a : b));
}
