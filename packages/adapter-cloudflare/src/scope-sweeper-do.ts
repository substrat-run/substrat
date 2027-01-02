import { DurableObject } from 'cloudflare:workers';
import { SCOPE_PROMPT_BOUND_MS, boundedCall, scopePromptOf, type ScopePromptEnv } from './scope-prompt.js';
import type { ScopeId, TenantId, SweepRunsPayload } from '@substrat-run/contracts';
import type {
  CADENCE_DUE_BY_ALARM,
  ExecutorDrainReport,
  JobDriveReport,
  JobRun,
  StartJobRunInput,
  ScheduleRegistration,
  ScheduleRunReport,
  ScheduleSweepReport,
  ScheduleTick,
  FreshnessRegistration,
  FreshnessReport,
  OutboxSubscriber,
} from '@substrat-run/kernel';

/**
 * The singleton's name: every caller reaches the ONE scope sweeper via
 * `env.SWEEPER.get(env.SWEEPER.idFromName(SCOPE_SWEEPER_NAME))` — one roster,
 * one alarm, one pass at a time for the whole deployment, the same guarantee
 * `PLATFORM_SWEEPER_NAME` gives the directory-backed trigger.
 */
export const SCOPE_SWEEPER_NAME = 'scope-sweeper';

/**
 * A tenant or scope id: a ULID, exactly what `@substrat-run/contracts`' `tenantId` and
 * `scopeId` schemas accept. Checked with the pattern rather than through those schemas since
 * #1902, because this file is bundled into the sweeper the platform supplies to every upload
 * that needs one, and a runtime import of contracts pulls zod in with it (the #1893 reason
 * `routed-node.ts` gives). `test/scope-sweeper.test.ts` holds it to the schemas.
 */
export const SWEEPER_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function parseId<T extends string>(value: unknown, what: string): T {
  if (typeof value !== 'string' || !SWEEPER_ID.test(value)) {
    throw new TypeError(`${what} must be a ULID, got ${JSON.stringify(value)}`);
  }
  return value as T;
}

/** Roster keys in the sweeper's own storage: `scope:<scopeId>` → tenantId. */
const ROSTER_PREFIX = 'scope:';
/** The scopes a script's pulse reports named in a window, one key a report. */
const SCRIPT_PULSE_PREFIX = 'script-pulse:';
const JOB_START_PREFIX = 'job-start:';

/**
 * What one scope-local pass did. `scopes` is the roster size at the start of the
 * pass — every entry is visited; `schedules.scopes` keeps the kernel report's
 * narrower meaning (scopes a schedule actually fired or failed on).
 */
export interface ScopeSweepReport {
  /** Scopes on the roster this pass — each one was drained and schedule-checked. */
  scopes: number;
  /** Executor-drain outcomes summed across the roster (the retry driver). */
  drainTotals: ExecutorDrainReport;
  /**
   * The recurring-schedule outcomes summed across the roster (#383/#461). Its `platformRequests`
   * (#2431) are requests the schedules enqueued. A configured drain kick asks the platform
   * to run them after this pass; its periodic sweep remains the backstop.
   */
  schedules: ScheduleSweepReport;
  /** Present when this deployment opted into driving resumable jobs. */
  jobs?: Pick<JobDriveReport, 'attempted' | 'advanced' | 'completed' | 'retrying' | 'failed'>;
  /**
   * #1713: roster scopes the pass skipped whole because their lifecycle holds them — suspended
   * or archived, or under a suspended or deleting tenant. Nothing ran and nothing moved: their
   * deliveries stay due, their schedules' cadence untouched, their jobs where they were, so the
   * first pass after the scope is live again picks all of it up. Absent on a host that cannot say.
   */
  held?: number;
  /** Roster scopes found deleted, and dropped from the roster. Absent when none was. */
  forgotten?: number;
  /** K-69: what the net did this pass (`SUBSTRAT_SWEEP_NET`). Absent while the switch is off. */
  net?: SweepNetReport;
  /** Per-unit failures; the pass records and steps over each, never aborts. */
  errors: { kind: 'drain' | 'schedule' | 'freshness' | 'job' | 'lifecycle'; id: string; error: string }[];
}

/**
 * K-69: the sweeper's net, one pass of it. A scope whose visit proves that its own alarm holds every
 * kind of its work (executor retries and first attempts, every schedule, its freshness checks) is
 * marked, and visited again only when its net is due (`netIntervalMs`), not on every pass.
 *
 * - `on`: `skipped` scopes were left alone this pass; `proven` were visited and marked.
 * - `compare`: every scope is still visited. `wouldSkip` are those `on` would have left alone, and
 *   `missed` those of them whose visit did work (an attempt, a run, a verdict) or found overdue work its
 *   alarm had not taken: what the net would have left waiting. Zero `missed` over a run of passes is the evidence that both give the
 *   same result. The first few are named (`missedScopes`).
 */
export interface SweepNetReport {
  mode: SweepNetMode;
  skipped: number;
  proven: number;
  /**
   * Visits that found work already overdue which the scope's alarm had not taken (unset, or set later):
   * a lost or late alarm, which the visit re-armed. Counted in both modes and never proven, so the next
   * pass visits the scope again. The first few are named (`overdueScopes`).
   */
  overdue: number;
  overdueScopes?: ScopeId[];
  /**
   * Visits that found overdue work on a scope the net was not leaving (no mark of any version): the pass re-armed it as it would with the net off, so nothing waited on the net. Counted
   * apart from `overdue`, with no row: a hold the pass saw and then lifted reads here.
   */
  repaired?: number;
  /** Scopes whose row this pass did not write, over `SWEEP_NET_ROWS_PER_PASS`; one summary row says how many. */
  rowsHeld?: number;
  wouldSkip?: number;
  missed?: number;
  missedScopes?: ScopeId[];
}

/** K-69: the switch's two net values. Any other, or unset, is off: every pass visits every scope (`retired` is `SWEEPER_RETIRED_KEY`'s). */
export type SweepNetMode = 'on' | 'compare';
/** K-69: the binding the switch is read from, on the script the sweeper runs in. Nothing binds it yet. */
export const SWEEP_NET_BINDING = 'SUBSTRAT_SWEEP_NET';
/** K-69: the sweeper's storage key of a scope's net mark, beside its roster entry. */
export const SWEEP_NET_PREFIX = 'net:';
/**
 * K-69: a scope's net mark: when it is visited next, the version whose visit proved it, and the switches
 * that proof rests on (`netSwitchesOf`), so turning one back without a push makes the mark not hold.
 */
export interface SweepNetMark {
  at: number;
  version: string | null;
  switches: string;
}
/** K-69: the bindings that put a scope's work on its alarm, which a net mark is proven under. */
const NET_SWITCHES = ['SUBSTRAT_EXECUTOR_FIRST_DUE', 'SUBSTRAT_CADENCE_DUE', 'SUBSTRAT_PURGE_DUE'] as const;
/** K-69: those switches' values on this script, as one string a mark is compared by. */
export const netSwitchesOf = (env: unknown): string =>
  NET_SWITCHES.map((name) => `${name}=${String((env as Record<string, unknown> | null | undefined)?.[name] ?? '')}`).join(';');
/**
 * K-69: how long a proven scope is left between net visits. Twenty minutes, which is two pulse periods
 * (`schedulePulseDue`): the dashboard says a sweeper is silent after thirty minutes without a row, and
 * each net visit is due at the start of a pulse window, so a scope the net leaves still pulses.
 */
export const SWEEP_NET_INTERVAL_MS = 20 * 60_000;
const PULSE_PERIOD_MS = 10 * 60_000;
const MISSED_NAMED = 10;
/**
 * K-69: the operation of the sweep-run row a net visit writes for a scope whose alarm had lost due work,
 * or that `compare` counts missed. No app declares it, so no app's schedule panel reads the row; staff
 * read it in the fleet's sweep record, and the control plane keeps it because it carries a reason.
 */
export const SWEEP_NET_OPERATION = 'substrat:sweep-net';
/**
 * K-69: the most rows a pass writes for its net (`SWEEP_NET_OPERATION`), plus one summary row for the rest.
 * A scope writes its row only when its reason changes (`SWEEP_NET_ROW_PREFIX`), so a fault that lasts writes
 * one row per scope, at most this many a pass, and nothing once each is written.
 */
export const SWEEP_NET_ROWS_PER_PASS = 20;
/** K-69: the sweeper's storage key of the reason a scope's last net row gave; cleared by a clean visit. */
export const SWEEP_NET_ROW_PREFIX = 'netrow:';
/** K-69: that row's reason. */
export const sweepNetReason = (overdue: boolean, missed: boolean): string =>
  [
    overdue ? 'K-69 net: the scope’s alarm had lost work that was due; this visit re-armed the alarm or made the work itself' : null,
    missed ? 'K-69 net compare: `on` would have left this visit, and it did work' : null,
  ]
    .filter((x) => x !== null)
    .join('. ');

/**
 * K-69: when a scope proven now is visited next: `intervalMs` on, brought back to the start of the pulse
 * window it falls in, so the visit lands where the pass reports the scope's pulse. An interval shorter
 * than the pulse period is not aligned (it would fall before now).
 */
export const netVisitAt = (nowMs: number, intervalMs: number): number => {
  const at = nowMs + intervalMs;
  return intervalMs >= PULSE_PERIOD_MS ? at - (at % PULSE_PERIOD_MS) : at;
};

/**
 * K-69: the mark a visit at `passAtMs` that proved the scope leaves (`netVisitAt`), or null where the visit
 * falls outside the pulse window (`pulseDue`): it reported no pulse, and a net started from it could leave
 * the scope without one for longer than the dashboard's thirty minutes. The scope is then visited on the
 * next pass, as before, until a visit in the window marks it.
 */
export const netMarkAt = (passAtMs: number, intervalMs: number, pulseDue: (atMs: number) => boolean = schedulePulseDue): number | null =>
  pulseDue(passAtMs) ? netVisitAt(passAtMs, intervalMs) : null;

/** K-69: the net's switch as this script's env holds it. */
export const sweepNetOf = (env: unknown): SweepNetMode | null => {
  const value = (env as Record<string, unknown> | null | undefined)?.[SWEEP_NET_BINDING];
  return value === 'on' || value === 'compare' ? value : null;
};

/**
 * K-69: where a script's own scope class registers the rule that says its sweeper is retired (`sweeperRetired`,
 * `scope-self-visit.ts`), a function of the script's env. Registered by that class and not known here: the
 * platform supplies a sweeper newer than the app, which must not stand down before scopes that cannot visit
 * themselves.
 */
export const SWEEPER_RETIRED_KEY = 'substrat.sweeper-retired';

/**
 * #3540: what a scope's purge alarm is told by `runScopePurges`. `held` means nothing could run for a
 * reason that is not the scope's to retry on a clock — it is off this sweeper's roster (a copy, or a
 * scope this deployment does not serve), its lifecycle holds it, or its module's schedules are switched
 * off — so the scope does not re-arm, and the pass re-arms it once its schedules run again.
 */
export type ScopePurgeAnswer =
  /**
   * `progressed` (D-85): a job pass committed with its run still going, so the scope has work due at
   * once and its alarm re-arms without the minimum gap, as for a purge lap left open.
   */
  | {
      ran: number;
      failed: number;
      skipped: number;
      progressed?: boolean;
      /** K-69, K-74: the scope's executor drain ran through, so the deliveries it asked about are its host's. */
      drained?: true;
      /**
       * K-69, K-74: this run took the work its caller asked of it beyond the schedules (`ScopeAlarmWork`):
       * the executor retries and first attempts, and the freshness checks. A sweeper older than the
       * argument says neither, and the scope then leaves that work to the pass.
       */
      retriesTaken?: true;
      freshnessTaken?: true;
      /** K-69: schedules due that another caller's run held (`ScheduleRunReport.claimHeld`). Absent when none. */
      claimHeld?: number;
    }
  | { held: string };

/** One settled pass: the report, or the error that sank the whole pass. */
export type ScopeSweepOutcome = ScopeSweepReport | { error: string };

/**
 * The slice of `CloudflareScopeHost` a scope-local pass drives — structural, so
 * tests can hand in a fake and the DO depends on no host internals. All of it
 * is CP-less-safe: the lifecycle a CP-less host reads is the one the platform
 * delivered to the scope's own storage (#1713), and `runDueSchedules` skips the
 * directory read on a CP-less host (#461); none of it needs a platform actor.
 */
export interface ScopeSweepHost {
  /**
   * #3540: the executors this deployment registers, which a scope's own alarm judges its outbox prune
   * with (the scope names only its consumers). A host older than it has none, and the alarm then judges
   * nothing.
   */
  outboxExecutorSubscribers?(): readonly OutboxSubscriber[];
  /** K-69: `alarmRunsRetries`, the pass leaves the scope's executor retries to its alarm where it agrees. A host older than it ignores it. */
  drainDue(
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: { readonly alarmRunsRetries?: true; readonly alarmFirstAttempts?: true },
  ): Promise<ExecutorDrainReport>;
  /**
   * #1713: whether the scope's lifecycle holds its work — the ONE gate a pass asks before any
   * phase, so a held scope is skipped whole rather than refused phase by phase. Optional so a
   * fake host (and a pre-widening deployment) keeps compiling; the host's own entry points hold
   * a scope either way. `deleted`: its storage is gone for good, and the pass drops it from the roster.
   */
  lifecycleHeld?(scopeId: ScopeId): Promise<boolean | 'deleted'>;
  runDueJobs(tenantId: TenantId, scopeId: ScopeId): Promise<JobDriveReport>;
  /**
   * #3443: start (or coalesce onto the live) run of a registered job — what a `startJobs` hook
   * calls, so it needs no host of its own. Optional so a fake host (and a pre-widening deployment)
   * keeps compiling; `CloudflareScopeHost` has it.
   */
  startJobRun?(tenantId: TenantId, scopeId: ScopeId, input: StartJobRunInput): Promise<JobRun>;
  registeredSchedules(): ScheduleRegistration[];
  runDueSchedules(
    moduleId: ScheduleRegistration['moduleId'],
    tenantId: TenantId,
    scopeId: ScopeId,
    /** #2517: what the pass's earlier calls on this scope did. A host older than it ignores it. */
    tick?: ScheduleTick,
  ): Promise<ScheduleRunReport>;
  /**
   * #1232: hand one pass's schedule outcomes to the scope's intent journal, for
   * the platform drain to land in `_substrat_sweep_runs`. Optional so a fake
   * host (and a pre-widening deployment) keeps compiling; a pass on a host
   * without it simply reports nothing, exactly as every pass did before.
   */
  enqueueSweepRuns?(scopeId: ScopeId, payload: SweepRunsPayload): Promise<unknown>;
  /**
   * True when this host's report keeps a script's list of idle scopes (`pulses`). A host from an adapter
   * published before the list strips it, so it has no such property, and the sweeper reports each scope's
   * own pulse through it, as it always did.
   */
  readonly carriesSweepPulses?: boolean;
  /** #1232: declared freshness expectations + their evaluator — optional, like the two above. */
  registeredFreshness?(): FreshnessRegistration[];
  /** K-69: `alarmRunsFreshness`, the pass leaves the scope's checks to its alarm where it agrees. A host older than it ignores it. */
  checkFreshness?(
    moduleId: FreshnessRegistration['moduleId'],
    tenantId: TenantId,
    scopeId: ScopeId,
    options?: { readonly alarmRunsFreshness?: true },
  ): Promise<FreshnessReport>;
}

export interface ScopeSweeperDoConfig<Env> {
  /**
   * Milliseconds between the END of one pass and the START of the next — a gap,
   * not a fixed rate. The next alarm is set only once the current pass settles,
   * so a slow pass delays the next rather than stacking on it.
   */
  intervalMs: number;
  /**
   * Whether a pass at this time (epoch ms) reports the pulse of a scope whose schedules were all not
   * due: the one `skipped` row that tells the dashboard the sweeper reached it (`schedulePulseDue`,
   * contracts). Default that; a test pins it.
   */
  schedulePulse?: (atMs: number) => boolean;
  /**
   * Report the idle scopes' pulses as ONE report a window naming them all, instead of one entry in each
   * scope's own report. Only a deployment whose platform reads that list may turn it on: an older drain
   * records the carrier's own entry and drops the list, so every other scope would read silent. The
   * platform's supplied sweeper ships inside the platform and sets it; a vertical's own sweeper leaves it
   * off and keeps one pulse per scope. Default off.
   */
  scriptPulse?: (env: Env) => boolean;
  /** The most scopes one pulse report names (the payload's own cap, 1000, by default); a test lowers it. */
  pulsesPerReport?: (env: Env) => number;
  /**
   * The deployment's host — build it from the env's bindings per invocation,
   * never cached (a `CloudflareScopeHost` holds DO stubs, which are owned by
   * the event that created them). CODE-TIME, closed over like `defineScopeDO`'s
   * module set: a Durable Object cannot receive closures over RPC, and the
   * worker entry that exports this class is the one place that legitimately
   * assembles the module registry.
   */
  host(env: Env): ScopeSweepHost;
  /**
   * Also drain each scope's due executor deliveries (the retry driver) — the
   * other half of the vertical's own recurring work, with the same "no directory
   * to enumerate" gap as schedules. Default `true`; set `false` to sweep
   * schedules only.
   */
  drainRetries?: boolean;
  /** Drive one bounded pass of each due resumable job per scope. Default false. */
  runJobs?: boolean;
  /**
   * Start or coalesce recurring jobs for a scope before driving due runs — through
   * `host.startJobRun`, which keeps one live run per (module, job, instance), so a hook that
   * starts a retention walk every `jobStartIntervalMs` never stacks a second one on a live run.
   */
  startJobs?(host: ScopeSweepHost, tenantId: TenantId, scopeId: ScopeId): Promise<void>;
  /** Minimum time between successful startJobs calls per scope. */
  jobStartIntervalMs?: number;
  /** Max scopes worked concurrently per pass. Default 8. */
  concurrency?: number;
  /** Observe each pass — logging or a health metric. Never throws into the loop. */
  onPass?(outcome: ScopeSweepOutcome, env: Env): void;
  /**
   * #1232: the version identity the pass reports — read `env.SUBSTRAT_VERSION_ID`
   * here (an accessor rather than a widened Env constraint, so existing workers
   * compile untouched). Unset or null ⇒ the drain falls back to the scope's
   * bound version, its documented approximation.
   */
  versionId?(env: Env): string | null | undefined;
  /**
   * K-69: how long the net leaves a proven scope (`SWEEP_NET_BINDING`), `SWEEP_NET_INTERVAL_MS` unless
   * said. Read only while the switch is on or comparing.
   */
  netIntervalMs?: number;
  /**
   * K-69: under the net's `on`, a pass after which every scope on the roster holds a mark it would skip
   * leaves the next pass for the earliest of those marks instead of `intervalMs` on: never sooner than
   * `intervalMs`, never later than the net's interval. A pass in between would skip every scope, so it is
   * left out, not moved. A scope noted meanwhile (`noteScope`), during a pass too, brings the loop back to
   * `intervalMs`, and so does the first call into an instance whose version, net switches or net mode differ
   * from the ones it slept under (`SWEEP_SLEEP_KEY`). A changed binding needs that call: a sleeping loop
   * learns of it no sooner than its next call or its alarm, at most the net's interval on. Off unless said: the
   * platform's own sweeper says it, and a sweeper a vertical wires itself keeps its interval.
   */
  sleepToNet?: boolean;
}

/**
 * K-69: what a sweeper last slept under (`sleepToNet`), written only when it changes: its version, the net
 * switches its marks were proven under (`netSwitchesOf`) and the net's mode (`sweepNetOf`). A change in any
 * of them means the marks it slept to may not hold.
 */
export const SWEEP_SLEEP_KEY = 'netsleep:under';
/** K-69: the value `SWEEP_SLEEP_KEY` holds for this script. */
export const sweepSleepUnderOf = (versionId: string | null, env: unknown): string =>
  `${String(versionId)}|${netSwitchesOf(env)}|${String(sweepNetOf(env))}`;

/** The RPC surface a `defineScopeSweeperDO` class exposes over its stub. */
export interface ScopeSweeperDo {
  /**
   * Put one scope on the roster and (re)arm the loop. Idempotent — call it on
   * every `/internal/provision` and `/internal/reconcile`; re-noting a known
   * scope is a cheap overwrite.
   */
  noteScope(tenantId: TenantId, scopeId: ScopeId): Promise<{ scopes: number }>;
  /** Drop one scope from the roster (the `/internal/delete-scope` mirror). */
  forgetScope(scopeId: ScopeId): Promise<{ scopes: number }>;
  /** Arm the loop if it is not armed — idempotent, safe on every request. */
  ensureArmed(): Promise<{ armed: boolean; alarmAt: number }>;
  /** Run a pass now (joining any in-flight pass), then re-arm. */
  sweepNow(): Promise<ScopeSweepOutcome>;
  /**
   * #3540: run ONE scope's purge schedules now, for the scope's own alarm, which found one due by
   * event. Only a scope on the roster, under the same lifecycle gate a pass asks first.
   */
  runScopePurges(tenantId: TenantId, scopeId: ScopeId, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer>;
  /**
   * #3540: run ONE scope's work due by event now, for its own alarm: its purge schedules, as
   * `runScopePurges`, and its `due: 'event'` schedules whose date has come. A scope asks this only
   * once a pass of this sweeper said it can (`ScheduleTick.alarmRunsDue`). `work` (K-69, K-74): a scope
   * facet's alarm asking for its executor retries and freshness checks too, which the answer says it took.
   */
  runScopeDue(tenantId: TenantId, scopeId: ScopeId, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer>;
  /**
   * K-69 (#3540): whether this sweeper's pass leaves a scope's due work to the scope's own alarm, as
   * every pass of this version does (`alarmRunsPurges`, `alarmRunsDue`, and `alarmRunsCadence` where
   * the deployment says so). A scope asks before it takes that work at provision rather than at its
   * first pass. A sweeper from before this has no such method, and its pass may still run the work
   * itself, so the scope waits for a pass to say so instead.
   */
  leavesDueWorkToScopes(): boolean;
}

/**
 * `defineScopeSweeperDO` — the timer a CP-LESS vertical owns (#461): a singleton
 * Durable Object that keeps a roster of this deployment's scopes and, on an
 * alarm, runs each one's due recurring work — `drainDue` (executor retries) and
 * `runDueSchedules` (#383) — through the deployment's own host.
 *
 * Why it exists: `runPlatformSweep`'s schedule and drain phases enumerate scopes
 * via the control-plane directory (`admin.listScopes`), which a CP-less host
 * does not have — so a pushed vertical's declared schedules parsed, granted, and
 * never ran (#461's "unfalsifiable zero"). The scopes a CP-less deployment
 * serves are exactly the ones the platform provisions into it, so the roster IS
 * knowable locally: `/internal/provision` and `/internal/reconcile` call
 * `noteScope`, `/internal/delete-scope` calls `forgetScope`, and no directory is
 * needed. Scopes provisioned before this sweeper shipped join the roster on
 * their next platform reconcile (repair is the roster's backfill).
 *
 * Deliberately NOT noted: snapshot targets (`/internal/snapshot`) and other
 * forks. The platform sweep excludes forks from schedules — recurring side
 * effects must not run off a preview copy — and fork-ness lives only in the
 * directory, so the CP-less roster keeps forks out by never learning them:
 * provision and reconcile are called for primaries only. Do not "self-heal" the
 * roster from routed request traffic — a routed preview would smuggle a fork in.
 *
 * Trigger mechanics — alarm, singleton, non-overlap, never-dies — are exactly
 * `definePlatformSweeperDO`'s (see its docstring for why an alarm and not a
 * cron; `platform-sweeper.test.ts` pins the shared loop shape, including a pass
 * that sinks whole still re-arming). One difference: the alarm re-arms only
 * while the roster is non-empty, so a deployment with no scopes costs nothing —
 * `noteScope` (re)arms when the first scope arrives.
 *
 * A pushed vertical rarely calls this itself any more (#1902): the uploader supplies a
 * sweeper built from it — `SweeperDO` bound as `SWEEPER`, its host the one the vertical's
 * `mountPlatformSurface` registers — to a version that declares schedules and exports none.
 * Wire one by hand to change what the platform's does (`runJobs`, `startJobs`, a different
 * interval), or for a deployment not pushed through the platform:
 *
 * ```ts
 * export const SweeperDO = defineScopeSweeperDO<Env>({
 *   intervalMs: 120_000,
 *   host: hostFor, // the same builder the routes use
 * });
 * // package.json substrat.runtimeNeeds.stores: add { binding: 'SWEEPER', class: 'SweeperDO' }
 * // /internal/provision + /internal/reconcile → stub.noteScope(tenantId, scopeId)
 * // /internal/delete-scope                    → stub.forgetScope(scopeId)
 * ```
 *
 * What `intervalMs` and `runJobs` still decide (#4010). `noteScope` runs no pass: a new scope waits
 * for the loop's next alarm. When `noteScope` arms the loop, that is one `intervalMs`. When an alarm
 * is already pending (the loop is running, or `forgetScope` left one), it is whenever that alarm fires,
 * which can be sooner. A scope noted during a running pass, after the pass read its roster, waits for
 * the rest of that pass plus one `intervalMs`.
 *
 * - With `SUBSTRAT_PURGE_DUE=event` off (the binding the hosted uploader adds to every script it
 *   uploads; a script uploaded before it, or a self-hosted one, may lack it), the pass is the only driver of everything here, so `intervalMs` is the
 *   latency of every schedule, purge, executor retry and, with `runJobs`, every job run. A deployment
 *   that starts job runs must set `runJobs`, or they are never driven.
 * - With it on, a scope's purges run from its own alarm from the first commit that bins a row. A
 *   `due: 'event'` schedule runs from the alarm once a pass has reached the scope and the schedule
 *   has run once under that form, which writes its first due date; until then its cadence decides.
 *   The scope's job runs run from the alarm only if it has at least one `due: 'event'` schedule, once
 *   a pass has reached it (that schedule need not have run yet). Until then, and in a scope with no
 *   such schedule, job runs need `runJobs` on the pass.
 *   After that the pass is the net: it re-arms each scope's alarm and still runs cadence schedules
 *   and executor retries, so `intervalMs` remains their latency.
 * - With `SUBSTRAT_CADENCE_DUE=alarm` beside it (off by default), a schedule with a fixed cadence runs
 *   from the alarm too, its cadence after its last run, once a pass has reached the scope. Executor
 *   retries stay the pass's.
 * - "Once a pass has reached the scope" is also met at its provision and at every reconcile, when
 *   the bundle registers the vertical's own host and this sweeper says it leaves the work to scopes
 *   (`leavesDueWorkToScopes`): the scope then arms its alarm itself, as that pass would (K-69).
 */
export function defineScopeSweeperDO<Env>(
  config: ScopeSweeperDoConfig<Env>,
): new (ctx: DurableObjectState, env: Env) => DurableObject<Env> & ScopeSweeperDo {
  return class ScopeSweeperDO extends DurableObject<Env> {
    /** The in-flight pass, when one is running — the overlap guard. */
    #pass: Promise<ScopeSweepOutcome> | null = null;
    /** K-69 (`sleepToNet`): the earliest net mark the last pass left, when every scope holds one. */
    #netSleepAt: number | null = null;
    /** K-69 (`sleepToNet`): this instance has compared what it slept under. */
    #sleepUnderSeen = false;
    /**
     * K-69 (`sleepToNet`): how many times something brought the loop back (`#wakeWithinInterval`). A pass
     * sleeps only if it is unchanged since the pass began: a scope noted while it ran would otherwise be
     * undone by the sleep the pass decided before it.
     */
    #woken = 0;

    async noteScope(tenantId: TenantId, scopeId: ScopeId): Promise<{ scopes: number }> {
      // Parse, don't trust: RPC delivers plain strings; a malformed id must fail
      // loudly here, not surface as a stuck roster entry that never sweeps.
      const t = parseId<TenantId>(tenantId, 'tenantId');
      const s = parseId<ScopeId>(scopeId, 'scopeId');
      await this.ctx.storage.put(`${ROSTER_PREFIX}${s}`, t);
      // K-69: a provision, a seat or a reconcile can change what the scope's alarm holds, so the next
      // pass visits it whatever its net said. The mark is made due, not removed: a loss that visit finds
      // happened while the net was leaving the scope, and is the net's (`overdue`).
      const markKey = `${SWEEP_NET_PREFIX}${s}`;
      const mark = await this.ctx.storage.get<SweepNetMark>(markKey);
      if (mark !== undefined) await this.ctx.storage.put(markKey, { ...mark, at: 0 } satisfies SweepNetMark);
      await this.ensureArmed();
      // K-69: a loop sleeping to its earliest mark comes back within one interval for the scope noted.
      await this.#wakeWithinInterval();
      return { scopes: await this.#rosterSize() };
    }

    async forgetScope(scopeId: ScopeId): Promise<{ scopes: number }> {
      const s = parseId<ScopeId>(scopeId, 'scopeId');
      await this.ctx.storage.delete([`${ROSTER_PREFIX}${s}`, `${JOB_START_PREFIX}${s}`, `${SWEEP_NET_PREFIX}${s}`]);
      // The alarm is left as-is: an empty-roster pass simply does not re-arm.
      return { scopes: await this.#rosterSize() };
    }

    /**
     * Arm the loop if it is not armed. Idempotent: a set alarm is left where it
     * is, so this is safe to call on every request.
     */
    async ensureArmed(): Promise<{ armed: boolean; alarmAt: number }> {
      await this.#wakeIfVersionChanged();
      const existing = await this.ctx.storage.getAlarm();
      // One standing more than 30 s past will not fire: armed again, as no alarm. The kernel's `noAlarmStanding`
      // (`STANDING_ALARM_STALE_MS`), written out: this module is bundled into every vertical's upload without the kernel,
      // and this comment is not (the bundle keeps doc comments, and has a ceiling).
      if (existing !== null && existing >= Date.now() - 30_000) return { armed: false, alarmAt: existing };
      const alarmAt = Date.now() + config.intervalMs;
      await this.ctx.storage.setAlarm(alarmAt);
      return { armed: true, alarmAt };
    }

    /**
     * Run a pass NOW (a manual kick, a just-provisioned scope's first tick, a
     * test). Joins the in-flight pass if one is running — never a second one —
     * and re-arms afterwards while scopes remain.
     */
    async sweepNow(): Promise<ScopeSweepOutcome> {
      return this.#run();
    }

    /**
     * #3540: one scope's purge schedules, for its own alarm (`runPurgeAlarm` in the ScopeDO). The
     * alarm decides WHEN, from its trashed rows; this decides WHETHER, with what a pass asks before
     * any schedule: the roster (a fork or a preview is never on it, so a copy runs none), the
     * lifecycle, then the host's own door — the kill switch, the rewind hold, the tenant — on each
     * module's `runDueSchedules`, told it is the alarm (`purgeAlarm`), so only its purges run.
     *
     * The runs are reported to the intent journal and kick the platform drain the way a pass's do.
     * Not joined to the pass's overlap guard: the pass leaves a purge due by event to this call
     * (`alarmRunsPurges`), so the two never run one purge, and the scope re-checks every cutoff.
     */
    async runScopePurges(tenantId: TenantId, scopeId: ScopeId, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer> {
      return this.#runScopeAlarm(tenantId, scopeId, false, work);
    }

    /**
     * #3540: `runScopePurges`, and the scope's `due: 'event'` schedules beside its purges, told it is
     * that alarm (`dueAlarm`), so each runs only when the date its work wrote has come. Same roster,
     * same lifecycle gate, same door.
     */
    async runScopeDue(tenantId: TenantId, scopeId: ScopeId, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer> {
      return this.#runScopeAlarm(tenantId, scopeId, true, work);
    }

    leavesDueWorkToScopes(): boolean {
      return true;
    }

    async #runScopeAlarm(tenantId: TenantId, scopeId: ScopeId, schedules: boolean, work?: ScopeAlarmWork): Promise<ScopePurgeAnswer> {
      const t = parseId<TenantId>(tenantId, 'tenantId');
      const s = parseId<ScopeId>(scopeId, 'scopeId');
      await this.#wakeIfVersionChanged();
      if ((await this.ctx.storage.get<string>(`${ROSTER_PREFIX}${s}`)) !== t) {
        return { held: 'the scope is not on this sweeper\'s roster, and a scope off it (a copy among them) runs no schedule' };
      }
      return runScopeDueWork(config.host(this.env), t, s, schedules, {
        versionId: config.versionId?.(this.env) ?? null,
        cadence: cadenceDueByAlarm(this.env),
        // K-69, K-74: a scope facet's alarm, which has no host of its own, asks for its retries and checks here.
        ...(work?.retries === true ? { retries: true } : {}),
        ...(work?.freshness === true ? { freshness: true } : {}),
        kickPlatformDrain: () => this.ctx.waitUntil(Promise.resolve().then(() => kickPlatformDrain(this.env, t, s)).catch(() => {})),
      });
    }

    /** The loop: one pass, then re-arm. Never throws (see the class doc). */
    async alarm(): Promise<void> {
      // K-69: retired, it runs nothing and sets no next alarm. The roster stays, so a reconcile under the switch
      // turned back starts it again. One that drives an app's jobs keeps its passes: no scope does that for itself.
      if (!config.runJobs && (globalThis as unknown as Record<symbol, ((env: unknown) => boolean) | undefined>)[Symbol.for(SWEEPER_RETIRED_KEY)]?.(this.env)) return;
      await this.#run();
    }

    /** K-69: mark a scope its visit proved for the net, or (null) drop the mark of one it did not. */
    async #markNet(scopeId: ScopeId, mark: SweepNetMark | null): Promise<void> {
      const key = `${SWEEP_NET_PREFIX}${scopeId}`;
      if (mark) await this.ctx.storage.put(key, mark);
      else await this.ctx.storage.delete(key);
    }

    /** K-69 (`sleepToNet`): an alarm further off than one interval is brought back to it. Writes only then. */
    async #wakeWithinInterval(): Promise<void> {
      if (!config.sleepToNet) return;
      this.#woken += 1;
      const existing = await this.ctx.storage.getAlarm();
      const within = Date.now() + config.intervalMs;
      if (existing !== null && existing > within) await this.ctx.storage.setAlarm(within);
    }

    /**
     * K-69 (`sleepToNet`): once per instance, on its first call, a loop that slept under another version, other
     * net switches or another net mode wakes within one interval, since the marks it slept to were proven under
     * the old ones. One read per instance.
     */
    async #wakeIfVersionChanged(): Promise<void> {
      if (!config.sleepToNet || this.#sleepUnderSeen) return;
      this.#sleepUnderSeen = true;
      const slept = await this.ctx.storage.get<string>(SWEEP_SLEEP_KEY);
      if (slept !== undefined && slept !== sweepSleepUnderOf(config.versionId?.(this.env) ?? null, this.env)) await this.#wakeWithinInterval();
    }

    async #rosterSize(): Promise<number> {
      return (await this.ctx.storage.list({ prefix: ROSTER_PREFIX })).size;
    }

    async #run(): Promise<ScopeSweepOutcome> {
      if (this.#pass) return this.#pass;
      const woken = this.#woken;
      this.#pass = (async (): Promise<ScopeSweepOutcome> => {
        try {
          const report = await this.#sweep();
          config.onPass?.(report, this.env);
          return report;
        } catch (err) {
          // A pass that ends in an error sleeps no further than the gap, whatever it proposed before.
          this.#netSleepAt = null;
          const outcome = { error: err instanceof Error ? err.message : String(err) };
          config.onPass?.(outcome, this.env);
          return outcome;
        }
      })();
      try {
        return await this.#pass;
      } finally {
        this.#pass = null;
        // Gap, not rate — and only while there is anything to sweep: the alarm
        // lapses on an empty roster, and `noteScope` restarts the loop.
        // The roster first: no await may come between the wake check below and the alarm it decides.
        const rostered = (await this.#rosterSize()) > 0;
        // A wake while the pass ran (a scope noted) cancels the sleep the pass decided before it.
        const sleep = this.#woken === woken ? this.#netSleepAt : null;
        this.#netSleepAt = null;
        if (rostered) {
          const now = Date.now();
          const gap = now + config.intervalMs;
          // K-69 (`sleepToNet`): to the earliest mark, at most the net's interval, and never sooner than the gap.
          const at = sleep === null ? gap : Math.max(gap, Math.min(sleep, now + (config.netIntervalMs ?? SWEEP_NET_INTERVAL_MS)));
          await this.ctx.storage.setAlarm(at);
          if (at > gap) {
            const under = sweepSleepUnderOf(config.versionId?.(this.env) ?? null, this.env);
            if ((await this.ctx.storage.get<string>(SWEEP_SLEEP_KEY)) !== under) await this.ctx.storage.put(SWEEP_SLEEP_KEY, under);
          }
        }
      }
    }

    /** One pass over the roster: drain + due schedules per scope, errors contained. */
    async #sweep(): Promise<ScopeSweepReport> {
      const host = config.host(this.env);
      const roster = await this.ctx.storage.list<string>({ prefix: ROSTER_PREFIX });
      const report: ScopeSweepReport = {
        scopes: roster.size,
        drainTotals: { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 },
        schedules: { scopes: 0, fired: 0, skipped: 0, failed: 0 },
        ...(config.runJobs ? { jobs: { attempted: 0, advanced: 0, completed: 0, retrying: 0, failed: 0 } } : {}),
        errors: [],
      };
      const registrations = host.registeredSchedules().filter((r) => r.schedules.length > 0);
      const entries = [...roster].map(([key, tenant]) => ({
        scopeId: key.slice(ROSTER_PREFIX.length) as ScopeId,
        tenantId: tenant as TenantId,
      }));
      const concurrency = config.concurrency ?? 8;
      // K-69: the net (`SWEEP_NET_BINDING`). Off, nothing below reads or writes a mark.
      const netMode = sweepNetOf(this.env);
      // K-69: how long the pass takes (`passMs` on the net's line): a scope's pulse under `on` holds while it is under about 50 s.
      const passStartedAt = Date.now();
      const net: SweepNetReport | undefined = netMode === null
        ? undefined
        : { mode: netMode, skipped: 0, proven: 0, overdue: 0, ...(netMode === 'compare' ? { wouldSkip: 0, missed: 0 } : {}) };
      if (net) report.net = net;
      const netVersion = config.versionId?.(this.env) ?? null;
      const netSwitches = netSwitchesOf(this.env);
      const netIntervalMs = config.netIntervalMs ?? SWEEP_NET_INTERVAL_MS;
      // K-69: the net's rows this pass, and the scopes over the cap, the first of which carries the summary.
      let netRows = 0;
      // The scopes this pass reached with nothing due: their liveness is ONE report for the script, not one
      // report, one drain and one access-log read each.
      const idleScopes: { scopeId: ScopeId; tenantId: TenantId; operation: string }[] = [];
      let netRowsHeldAt: ScopeId | null = null;
      // K-69 (`sleepToNet`): whether every scope holds a mark this pass skipped or wrote, and the earliest.
      this.#netSleepAt = null;
      let allMarked = config.sleepToNet === true && netMode === 'on';
      let earliestMark = Number.POSITIVE_INFINITY;
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < entries.length) {
          const { tenantId, scopeId } = entries[next++]!;
          // K-69: a scope whose last visit proved its alarm holds all its work, inside its net and under
          // the same version, is left to that alarm. Compared, it is visited and counted.
          let wouldSkip = false;
          let marked = false;
          let lastRow: string | undefined;
          if (net) {
            const kept = await this.ctx.storage.get<SweepNetMark | string>([`${SWEEP_NET_PREFIX}${scopeId}`, `${SWEEP_NET_ROW_PREFIX}${scopeId}`]);
            const mark = kept.get(`${SWEEP_NET_PREFIX}${scopeId}`) as SweepNetMark | undefined;
            lastRow = kept.get(`${SWEEP_NET_ROW_PREFIX}${scopeId}`) as string | undefined;
            marked = mark !== undefined;
            // A mark more than one interval ahead does not hold: no visit writes one, so it was written under a
            // clock that has since stepped back, and holding it would leave the scope that much longer.
            const now = Date.now();
            wouldSkip = mark !== undefined && mark.at > now && mark.at <= now + netIntervalMs && mark.version === netVersion && mark.switches === netSwitches;
            if (wouldSkip && net.mode === 'on') {
              net.skipped += 1;
              earliestMark = Math.min(earliestMark, mark!.at);
              continue;
            }
            if (wouldSkip) net.wouldSkip! += 1;
          }
          // What this visit proves of the scope's alarm, and whether it did any work itself.
          const errorsBefore = report.errors.length;
          let netOwned = !config.runJobs;
          let netWorked = false;
          let netOverdue = false;
          if (host.lifecycleHeld) {
            try {
              const held = await host.lifecycleHeld(scopeId);
              if (held === 'deleted') {
                // Deleted while nothing told this sweeper, as while a version without schedules served.
                await this.forgetScope(scopeId);
                report.forgotten = (report.forgotten ?? 0) + 1;
                continue;
              }
              if (held) {
                report.held = (report.held ?? 0) + 1;
                allMarked = false;
                if (net && !wouldSkip && marked) await this.#markNet(scopeId, null);
                continue;
              }
            } catch (err) {
              // Unread is not live: a scope whose hold cannot be read runs nothing this pass.
              report.errors.push({ kind: 'lifecycle', id: scopeId, error: message(err) });
              allMarked = false;
              if (net && !wouldSkip && marked) await this.#markNet(scopeId, null);
              continue;
            }
          }
          let needsPlatformDrain = false;
          if (config.drainRetries !== false) {
            try {
              // K-69: the scope's alarm takes the retries where the scope agrees, and this pass the
              // first attempts; a host older than the option drains every one, as before.
              const r = await host.drainDue(tenantId, scopeId, { alarmRunsRetries: true });
              if (r.alarmOwned !== true) netOwned = false;
              if ((r.overdue ?? 0) > 0) netOverdue = true;
              if (r.attempted > 0 || (r.routedToPlatform ?? 0) > 0 || (r.awaitingRoom ?? 0) > 0) netWorked = true;
              // #3365: a delivery this pass routed is the platform's to run, and one it left for
              // want of room waits for a drain to make it. Either asks for the drain now: before
              // this, only a schedule's intent did, and routed deliveries waited for the 15-minute sweep.
              if ((r.routedToPlatform ?? 0) > 0 || (r.awaitingRoom ?? 0) > 0) needsPlatformDrain = true;
              report.drainTotals.attempted += r.attempted;
              report.drainTotals.delivered += r.delivered;
              report.drainTotals.retrying += r.retrying;
              report.drainTotals.deadLettered += r.deadLettered;
            } catch (err) {
              report.errors.push({ kind: 'drain', id: scopeId, error: message(err) });
            }
          }
          if (config.runJobs) {
            if (config.startJobs) {
              try {
                const key = `${JOB_START_PREFIX}${scopeId}`;
                const last = await this.ctx.storage.get<number>(key);
                const now = Date.now();
                if (last === undefined || now - last >= (config.jobStartIntervalMs ?? config.intervalMs)) {
                  await config.startJobs(host, tenantId, scopeId);
                  await this.ctx.storage.put(key, now);
                }
              } catch (err) {
                report.errors.push({ kind: 'job', id: `${scopeId}:start`, error: message(err) });
              }
            }
            try {
              const r = await host.runDueJobs(tenantId, scopeId);
              const totals = report.jobs!;
              totals.attempted += r.attempted;
              totals.advanced += r.advanced;
              totals.completed += r.completed;
              totals.retrying += r.retrying;
              totals.failed += r.failed;
              for (const error of r.errors) {
                report.errors.push({ kind: 'job', id: `${scopeId}:${error.runId}`, error: error.error });
              }
            } catch (err) {
              report.errors.push({ kind: 'job', id: scopeId, error: message(err) });
            }
          }
          let touched = false;
          // #1232: the pass's outcomes, batched for ONE intent per scope — a pass every
          // couple of minutes times N schedules cannot be one intent each against the
          // journal cap. Stamped with pass time here; the drain runs a window later.
          const passAt = new Date().toISOString();
          const passRuns: SweepRunsPayload['entries'] = [];
          // #2517: the requests this scope's purge runs enqueued so far in the pass, across modules —
          // nothing drains between them, so a later purge head the cap refuses waits for the next pass.
          let purgeRequests = 0;
          let pulseOp: string | null = null;
          for (const reg of registrations) {
            try {
              // #3540: this sweeper takes a scope alarm's call (`runScopePurges`), so a scope whose
              // purges are due by event leaves them to its alarm and only re-arms it here.
              const r = await host.runDueSchedules(reg.moduleId, tenantId, scopeId, {
                earlierPurgeRequests: purgeRequests,
                alarmRunsPurges: true,
                // #3540: and `runScopeDue`, so a `due: 'event'` schedule that has run under that form
                // is left to the scope's alarm too, which this pass only arms.
                alarmRunsDue: true,
                // K-69: and its ordinary schedules, where the deployment puts those on the alarm.
                ...(cadenceDueByAlarm(this.env) ? { alarmRunsCadence: true as const } : {}),
              });
              if (r.fired > 0 || r.failed > 0) touched = true;
              // K-69: every schedule the scope runs is its alarm's, and nothing ran here.
              if (r.fired > 0 || r.failed > 0 || r.switchedOff || r.lifecycleHeld || (r.byAlarm ?? 0) !== r.skipped) netOwned = false;
              if (r.fired > 0 || r.failed > 0 || (r.deferred ?? 0) > 0 || (r.platformRequests ?? 0) > 0) netWorked = true;
              if ((r.overdue ?? 0) > 0) netOverdue = true;
              report.schedules.fired += r.fired;
              report.schedules.skipped += r.skipped;
              report.schedules.failed += r.failed;
              if (r.deferred) report.schedules.deferred = (report.schedules.deferred ?? 0) + r.deferred;
              purgeRequests += r.purgeRequests ?? 0;
              if (r.platformRequests) {
                report.schedules.platformRequests = (report.schedules.platformRequests ?? 0) + r.platformRequests;
                needsPlatformDrain = true;
              }
              for (const e of r.errors) {
                report.errors.push({
                  kind: 'schedule',
                  id: `${scopeId}:${e.operation}`,
                  error: e.error,
                });
              }
              const { entries, unreasoned } = scheduleRunEntries(r, passAt as SweepRunsPayload['entries'][number]['at']);
              passRuns.push(...entries);
              // A schedule not due writes no row; this is the one signal that the pass reached the scope.
              if (pulseOp === null && (unreasoned || (r.skipped ?? 0) > (r.runs ?? []).filter((x) => x.outcome === 'skipped').length)) {
                pulseOp = reg.schedules[0]?.operation ?? null;
              }
            } catch (err) {
              report.errors.push({
                kind: 'schedule',
                id: `${scopeId}:${reg.moduleId}`,
                error: message(err),
              });
            }
          }
          if (touched) report.schedules.scopes += 1;
          // A pass whose only schedule entries are runs that went ok and did nothing (`idle`): the scope holds
          // them back (`holdIdleRuns`), so they say nothing of the scope's liveness for up to the hold, and the
          // pulse says it, as for a scope with nothing due. A failed run, a run that did something and a skip
          // with a reason are filed at once and need no pulse.
          const schedules = passRuns.filter((x) => x.kind === 'schedule');
          const onlyIdle = schedules.length > 0 && schedules.every((x) => x.outcome === 'ok' && x.idle === true);
          if (pulseOp === null && onlyIdle) pulseOp = schedules[0]!.operation ?? null;
          if (pulseOp !== null && (schedules.length === 0 || onlyIdle) && (config.schedulePulse ?? schedulePulseDue)(Date.parse(passAt))) {
            if (config.scriptPulse?.(this.env) === true && host.carriesSweepPulses === true) idleScopes.push({ scopeId, tenantId, operation: pulseOp });
            else passRuns.push({ kind: 'schedule', operation: pulseOp, outcome: 'skipped', at: passAt as SweepRunsPayload['entries'][number]['at'] });
          }
          // #1232: freshness verdicts join the same batch — ONCE per scope, since
          // the evaluator aggregates every module's expectations (per-module calls
          // would fight over shared gating state and dedupe units). Change-gated +
          // heartbeat, so most passes contribute nothing here.
          if (host.registeredFreshness && host.checkFreshness) {
            const freshRegs = host.registeredFreshness().filter((r) => r.freshness.length > 0);
            if (freshRegs.length > 0) {
              try {
                // K-69: the scope's alarm takes the checks where the scope agrees; then this records nothing.
                const r = await host.checkFreshness(freshRegs[0]!.moduleId, tenantId, scopeId, { alarmRunsFreshness: true });
                if (r.byAlarm !== true) netOwned = false;
                if (r.checks.length > 0) netWorked = true;
                if (r.overdue === true) netOverdue = true;
                for (const check of r.checks) {
                  passRuns.push({
                    kind: 'freshness',
                    eventType: check.eventType,
                    outcome: check.outcome,
                    at: passAt as SweepRunsPayload['entries'][number]['at'],
                    observedAt: check.observedAt as SweepRunsPayload['entries'][number]['observedAt'],
                  });
                }
              } catch (err) {
                report.errors.push({ kind: 'freshness', id: scopeId, error: message(err) });
              }
            }
          }
          if (net) {
            // This scope's own errors only: the other visits of the pass push to the same list meanwhile.
            if (report.errors.slice(errorsBefore).some((e) => e.id === scopeId || e.id.startsWith(`${scopeId}:`))) netOwned = false;
            // Overdue work the alarm had not taken is the visit's work: it is what re-armed that alarm. It is
            // the net's to answer for wherever the visit began with a mark, whatever its version or switches:
            // a promote, a switch change or a reconcile since may have ended it, but the loss happened while
            // the net was leaving the scope. A scope with none (a hold's visit drops it) was visited by every
            // pass, as with the net off, and the pass repaired it as that would (`repaired`).
            const lostToNet = netOverdue && marked;
            if (netOverdue) {
              netWorked = true;
              if (lostToNet) {
                net.overdue += 1;
                if ((net.overdueScopes ??= []).length < MISSED_NAMED) net.overdueScopes.push(scopeId);
              } else net.repaired = (net.repaired ?? 0) + 1;
            }
            const missed = wouldSkip && netWorked;
            let netAt: number | null = null;
            if (missed) {
              net.missed! += 1;
              if ((net.missedScopes ??= []).length < MISSED_NAMED) net.missedScopes.push(scopeId);
            }
            // Seen by staff, not only logged: a row in the scope's own sweep record (Operations → Sweeps),
            // `skipped` with the reason, under an operation no app declares, so no app's schedule reads it.
            // Written when the scope's reason changes, not on every pass, and at most `SWEEP_NET_ROWS_PER_PASS`
            // a pass: a scope over the cap is written on a later pass, and the pass writes one summary row.
            const reason = lostToNet || missed ? sweepNetReason(lostToNet, missed) : null;
            if (reason === null) {
              // A clean visit ends the reason; a repaired one keeps it, as the cause may not have ended.
              if (lastRow !== undefined && !netOverdue) await this.ctx.storage.delete(`${SWEEP_NET_ROW_PREFIX}${scopeId}`);
            } else if (reason !== lastRow) {
              if (netRows < SWEEP_NET_ROWS_PER_PASS) {
                netRows += 1;
                passRuns.push({ kind: 'schedule', operation: SWEEP_NET_OPERATION, outcome: 'skipped', at: passAt as SweepRunsPayload['entries'][number]['at'], error: reason });
                await this.ctx.storage.put(`${SWEEP_NET_ROW_PREFIX}${scopeId}`, reason);
              } else {
                net.rowsHeld = (net.rowsHeld ?? 0) + 1;
                netRowsHeldAt ??= scopeId;
              }
            }
            // Compared (`wouldSkip`): the mark stays as `on` would have kept it, so the comparison follows the
            // net's own schedule.
            if (wouldSkip) {
              // nothing to change
            } else if (netOwned && !netWorked && (netAt = netMarkAt(Date.parse(passAt), netIntervalMs, config.schedulePulse)) !== null) {
              // Marked only from a visit in the pulse window (`netMarkAt`); outside it, visited as before.
              await this.#markNet(scopeId, { at: netAt, version: netVersion, switches: netSwitches });
              net.proven += 1;
              earliestMark = Math.min(earliestMark, netAt);
            } else {
              allMarked = false;
              if (marked) await this.#markNet(scopeId, null);
            }
          } else allMarked = false;
          if (passRuns.length > 0 && host.enqueueSweepRuns) {
            try {
              await host.enqueueSweepRuns(scopeId, {
                version: config.versionId?.(this.env) ?? null,
                // The payload caps its batch; a pathological schedule count truncates
                // rather than refusing the whole report.
                entries: passRuns.slice(0, 64),
                idlePulse: true,
              });
            } catch {
              // Telemetry never sinks a pass — a failed report is the next pass's to retry.
            }
          }
          // One kick per scope per pass, after every schedule has run. A failed kick affects
          // latency only: the intents are durable and the platform's sweep will find them.
          if (needsPlatformDrain) {
            this.ctx.waitUntil(Promise.resolve().then(() => kickPlatformDrain(this.env, tenantId, scopeId)).catch(() => {}));
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.max(1, Math.min(concurrency, entries.length)) }, worker),
      );
      // The script's liveness pulse, once a window: the idle scopes this pass reached, named in reports of at
      // most PULSES_PER_REPORT each. A report goes into one idle scope's queue (the carrier, which also carries
      // its own pulse as an entry) and the carrier rotates with the window, so a scope whose queue is full or
      // whose drain is stuck costs at most the windows it is chosen for; a refused report (`null`: the room is
      // full) goes to the next idle scope. A scope the pass did not reach is not named.
      const pulseWindow = Math.floor(Date.now() / PULSE_PERIOD_MS);
      if (idleScopes.length > 0 && host.enqueueSweepRuns) {
        // Which scopes this window has named is kept in storage, by scope id and not by position: an idle
        // object is evicted within seconds, so between two passes (two minutes apart) memory is usually gone,
        // and a scope reached by a later pass of the window is named then, whatever the earlier passes sent.
        const heldKeys = await this.ctx.storage.list<string[]>({ prefix: SCRIPT_PULSE_PREFIX });
        const named = new Set<string>();
        const stale: string[] = [];
        for (const [key, ids] of heldKeys) {
          if (key.startsWith(`${SCRIPT_PULSE_PREFIX}${pulseWindow}:`)) for (const id of ids) named.add(id);
          else stale.push(key);
        }
        for (let at = 0; at < stale.length; at += 128) await this.ctx.storage.delete(stale.slice(at, at + 128));
        const todo = idleScopes.filter((i) => !named.has(i.scopeId));
        const perReport = Math.max(1, Math.min(config.pulsesPerReport?.(this.env) ?? PULSES_PER_REPORT, PULSES_PER_REPORT));
        const chunks = Math.ceil(todo.length / perReport);
        const unsent = (c: number) => report.errors.push({ kind: 'schedule', id: 'script-pulse', error: `no idle scope took report ${c + 1} of ${chunks} (${Math.min(idleScopes.length, PULSE_CARRIER_TRIES)} tried); it is sent on the next pass in the window` });
        for (let c = 0; c < chunks; c++) {
          const part = todo.slice(c * perReport, (c + 1) * perReport);
          const pulses = part.map(({ scopeId, operation }) => ({ scopeId, operation }));
          let took = false;
          for (let attempt = 0; attempt < Math.min(idleScopes.length, PULSE_CARRIER_TRIES) && !took; attempt++) {
            const carrier = idleScopes[(pulseWindow + c + attempt) % idleScopes.length]!;
            try {
              const queued = await host.enqueueSweepRuns(carrier.scopeId, {
                version: config.versionId?.(this.env) ?? null,
                entries: [{ kind: 'schedule', operation: carrier.operation, outcome: 'skipped', at: new Date().toISOString() as SweepRunsPayload['entries'][number]['at'] }],
                pulses,
              });
              if (queued === null) continue;
              took = true;
              await this.ctx.storage.put(`${SCRIPT_PULSE_PREFIX}${pulseWindow}:${Date.now()}-${c}`, part.map((i) => i.scopeId));
              this.ctx.waitUntil(Promise.resolve().then(() => kickPlatformDrain(this.env, carrier.tenantId, carrier.scopeId)).catch(() => {}));
            } catch {
              // Telemetry never sinks a pass — the next candidate, then the next pass in the window, tries again.
            }
          }
          if (!took) unsent(c);
        }
      }
      // K-69: the scopes over the net's row cap, said once, in the first one's sweep record.
      if (net?.rowsHeld && netRowsHeldAt !== null && host.enqueueSweepRuns) {
        try {
          await host.enqueueSweepRuns(netRowsHeldAt, {
            version: config.versionId?.(this.env) ?? null,
            entries: [{
              kind: 'schedule',
              operation: SWEEP_NET_OPERATION,
              outcome: 'skipped',
              at: new Date().toISOString() as SweepRunsPayload['entries'][number]['at'],
              error: `K-69 net: ${net.rowsHeld} scopes this pass, this one among them, had a net row over the cap of ${SWEEP_NET_ROWS_PER_PASS}; each is written on a later pass, and the scope-sweep-net line counts them`,
            }],
          });
        } catch {
          // Telemetry never sinks a pass.
        }
      }
      // K-69: the net's own line, the evidence its comparison is read from: on every pass that missed
      // anything or found an alarm lost, and otherwise on the passes that report a pulse (about one in
      // five), counts and the first few scope ids only.
      if (net && ((net.missed ?? 0) > 0 || net.overdue > 0 || (net.repaired ?? 0) > 0 || schedulePulseDue(Date.now()))) {
        console.log(JSON.stringify({ substrat: 'scope-sweep-net', scopes: report.scopes, passMs: Date.now() - passStartedAt, ...net }));
      }
      // A pass with an error (an unsent pulse among them) is followed at the gap, as before.
      if (allMarked && report.errors.length === 0 && Number.isFinite(earliestMark)) this.#netSleepAt = earliestMark;
      return report;
    }
  };
}

/** The kernel's `CADENCE_DUE_BY_ALARM`, written out: this module ships with every vertical and imports no runtime code from it. */
const CADENCE_ON_ALARM: typeof CADENCE_DUE_BY_ALARM = 'alarm';
/** K-69 (#3540): whether the deployment runs ordinary schedules from each scope's own alarm. */
const cadenceDueByAlarm = (env: unknown): boolean =>
  (env as { SUBSTRAT_CADENCE_DUE?: string }).SUBSTRAT_CADENCE_DUE === CADENCE_ON_ALARM;

/** What a skipped run's entry says, by the reason the host gave (`ScheduleSkipReason`). */
const SKIP_LABELS = {
  'switched-off': 'switched off or held on this scope',
  lifecycle: "held by the scope's lifecycle",
  deferred: 'deferred: the platform-request queue is full',
} as const;

/**
 * One schedule outcome as the sweep-run entry the pass reports, or null for a skipped run with no reason
 * to give. A skipped run says why, each by its own `reason`; a host that predates it is read by its
 * report's flags, the queue named only when the report says a purge was deferred. A skip no reason
 * covers is a schedule not due, which a host from before #5243 still reported: no entry, as the
 * kernel's own sweep has it, and the pulse answers that the pass reached the scope.
 */
function scheduleRunEntry(
  run: NonNullable<ScheduleRunReport['runs']>[number],
  idle: boolean,
  r: ScheduleRunReport,
  at: SweepRunsPayload['entries'][number]['at'],
): SweepRunsPayload['entries'][number] | null {
  let error: string | null | undefined;
  if (run.outcome === 'failed') error = r.errors.find((e) => e.operation === run.operation)?.error ?? null;
  else if (run.outcome === 'skipped') {
    const reason = run.reason ?? (r.switchedOff ? 'switched-off' : r.lifecycleHeld ? 'lifecycle' : r.deferred ? 'deferred' : undefined);
    if (reason === undefined) return null;
    error = SKIP_LABELS[reason];
  }
  return { kind: 'schedule', operation: run.operation, outcome: run.outcome, at, ...(error === undefined ? {} : { error }), ...(idle ? { idle: true as const } : {}) };
}

/**
 * Every run of one host report as the entries the pass files, in the report's order, and whether a run
 * gave no entry (a skip with no reason). `idleRuns` names positions in this same `runs`: the host writes
 * both on one object in one loop, pushing a run's position just before the run (`runDueSchedules` on
 * both hosts), and the report reaches here as that object, uncopied, with nothing filtering, sorting or
 * cutting `runs` between. A run is marked idle only when its position is listed AND it went ok, so a
 * missing field, an index out of range or one naming a failed or skipped run marks nothing, and the run
 * is filed as it always was. A host from before `idleRuns` sends none: every run is filed.
 */
export function scheduleRunEntries(
  r: ScheduleRunReport,
  at: SweepRunsPayload['entries'][number]['at'],
): { entries: SweepRunsPayload['entries']; unreasoned: boolean } {
  const idle = new Set(Array.isArray(r.idleRuns) ? r.idleRuns : []);
  const entries: SweepRunsPayload['entries'] = [];
  let unreasoned = false;
  for (const [i, run] of (r.runs ?? []).entries()) {
    const entry = scheduleRunEntry(run, run.outcome === 'ok' && idle.has(i), r, at);
    if (entry) entries.push(entry);
    else unreasoned = true;
  }
  return { entries, unreasoned };
}

/**
 * `schedulePulseDue` of `@substrat-run/contracts`, written out: this module is bundled into every
 * vertical's upload, and a runtime import of contracts' barrel would add all of it. A test holds the
 * two equal (`test/schedule-pulse.test.ts`).
 */
/** The most scopes one pulse report names (the payload's own cap). */
const PULSES_PER_REPORT = 1000;
/** How many idle scopes a pulse report is offered to, in turn, before the pass leaves it to the next one. */
const PULSE_CARRIER_TRIES = 3;
export const schedulePulseDue = (atMs: number): boolean => atMs % (10 * 60_000) < 3 * 60_000;

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * #3540: one scope's work due by event, run now through `host`'s door, for that scope's own alarm:
 * its purge schedules (tick `purgeAlarm`), or with `schedules` its `due: 'event'` schedules beside
 * them (tick `dueAlarm`), so each runs only when its rows or the date its work wrote say it is due.
 * The lifecycle is asked first, as a pass asks it; the host's `runDueSchedules` then holds the
 * tenant pair, the kill switch and the rewind hold, and the scope re-checks every purge's cutoff.
 *
 * Two callers. The sweeper's `runScopePurges`/`runScopeDue`, after its roster check, for a scope
 * whose adapter predates the next one. And the scope object itself (`runPurgeAlarm`), which runs its
 * due work through the vertical's own host with no sweeper in between, once a pass has said it
 * leaves that work to the alarm. A copy never gets here from either: it is off the roster, and its
 * own alarm arms nothing.
 *
 * The runs are handed to the scope's intent journal, and a run that enqueued platform requests asks
 * for the platform drain (`kickPlatformDrain`), as a pass does.
 */
/**
 * K-69, K-74: what a scope facet's alarm asks the sweeper to take besides the schedules, since the facet
 * has no host of its own to run it with: its executor retries and first attempts, and its freshness checks.
 */
export interface ScopeAlarmWork {
  readonly retries?: boolean;
  readonly freshness?: boolean;
  /** K-69: with no sweeper bound, the scope's visit to itself (`scope-self-visit.ts`), made by its supervisor. Alone. */
  readonly visit?: boolean;
}

export async function runScopeDueWork(
  host: ScopeSweepHost,
  t: TenantId,
  s: ScopeId,
  schedules: boolean,
  /** `cadence`: the deployment puts ordinary schedules on the alarm as well (`CADENCE_DUE_BINDING`). */
  /**
   * `retries`: a pass left the scope's executor retries to its alarm (`PurgeAlarmState.retries`).
   * `freshness`: and its freshness checks (`PurgeAlarmState.freshness`).
   */
  options: { versionId: string | null; kickPlatformDrain: () => void; cadence?: boolean; retries?: boolean; freshness?: boolean },
): Promise<ScopePurgeAnswer> {
  if (host.lifecycleHeld && (await host.lifecycleHeld(s))) return { held: 'the scope\'s lifecycle holds its work' };
  const answer: { ran: number; failed: number; skipped: number; drained?: true; retriesTaken?: true; freshnessTaken?: true; claimHeld?: number } = {
    ran: 0,
    failed: 0,
    skipped: 0,
    ...(options.retries ? { retriesTaken: true as const } : {}),
    ...(options.freshness ? { freshnessTaken: true as const } : {}),
  };
  let heldBy: string | null = null;
  let purgeRequests = 0;
  let needsPlatformDrain = false;
  // K-69: the executor retries now due, drained as a pass drains them, with every due first attempt
  // beside them. A delivery routed to the platform, or one waiting for room, asks for its drain.
  // K-69, K-74: told it is the scope's alarm, so where the scope makes its first attempts too
  // (`SUBSTRAT_EXECUTOR_FIRST_DUE`) it is handed only those past the grace an operation's tail has.
  if (options.retries) {
    try {
      const r = await host.drainDue(t, s, { alarmFirstAttempts: true });
      answer.drained = true;
      answer.ran += r.delivered;
      answer.failed += r.retrying + r.deadLettered;
      if ((r.routedToPlatform ?? 0) > 0 || (r.awaitingRoom ?? 0) > 0) needsPlatformDrain = true;
    } catch {
      answer.failed += 1;
    }
  }
  const passAt = new Date().toISOString();
  const passRuns: SweepRunsPayload['entries'] = [];
  const alarmed = (x: { purge?: unknown; due?: string }) => Boolean(x.purge) || (schedules && (options.cadence === true || x.due === 'event'));
  for (const reg of host.registeredSchedules().filter((r) => r.schedules.some(alarmed))) {
    try {
      const r = await host.runDueSchedules(reg.moduleId, t, s, {
        ...(schedules ? { dueAlarm: true as const } : { purgeAlarm: true as const }),
        ...(schedules && options.cadence ? { alarmRunsCadence: true as const } : {}),
        earlierPurgeRequests: purgeRequests,
      });
      answer.ran += r.fired;
      answer.failed += r.failed;
      answer.skipped += r.skipped;
      if (r.claimHeld) answer.claimHeld = (answer.claimHeld ?? 0) + r.claimHeld;
      if (r.switchedOff) heldBy = `the schedules of ${reg.moduleId} are switched off or held on this scope`;
      if (r.lifecycleHeld) heldBy = 'the scope\'s lifecycle holds its work';
      purgeRequests += r.purgeRequests ?? 0;
      if (r.platformRequests) needsPlatformDrain = true;
      passRuns.push(...scheduleRunEntries(r, passAt as SweepRunsPayload['entries'][number]['at']).entries);
    } catch {
      answer.failed += 1;
    }
  }
  // D-85: the scope's due job runs, when the alarm runs its due work (`schedules`): a run started by
  // `ctx.jobs.start` armed this alarm, and is driven here rather than by a pass over scopes (K-69).
  // One pass per run, as a sweep drives it; a failure is on the run's own record. A run that advanced
  // is due again at once, which `progressed` says.
  let progressed = false;
  if (schedules) {
    try {
      const r = await host.runDueJobs(t, s);
      answer.ran += r.completed + r.advanced;
      answer.failed += r.failed;
      progressed = r.advanced > 0;
    } catch {
      answer.failed += 1;
    }
  }
  // K-69: the freshness verdicts, judged as a pass judges them, once for the scope; a recorded one is work done.
  if (options.freshness && host.registeredFreshness && host.checkFreshness) {
    const freshRegs = host.registeredFreshness().filter((r) => r.freshness.length > 0);
    if (freshRegs.length > 0) {
      try {
        const r = await host.checkFreshness(freshRegs[0]!.moduleId, t, s);
        answer.ran += r.checks.length;
        for (const check of r.checks) {
          passRuns.push({
            kind: 'freshness',
            eventType: check.eventType,
            outcome: check.outcome,
            at: passAt as SweepRunsPayload['entries'][number]['at'],
            observedAt: check.observedAt as SweepRunsPayload['entries'][number]['observedAt'],
          });
        }
      } catch {
        answer.failed += 1;
      }
    }
  }
  if (passRuns.length > 0 && host.enqueueSweepRuns) {
    try {
      await host.enqueueSweepRuns(s, { version: options.versionId, entries: passRuns.slice(0, 64), idlePulse: true });
    } catch {
      // Telemetry never sinks a run.
    }
  }
  if (needsPlatformDrain) options.kickPlatformDrain();
  return heldBy && !(answer.ran || answer.failed || answer.claimHeld) ? { held: heldBy } : { ...answer, ...(progressed ? { progressed } : {}) };
}

/** The router's existing per-scope drain call, also used after an unattended pass and a scope's due alarm. */
export async function kickPlatformDrain<Env>(
  env: Env,
  tenantId: TenantId,
  scopeId: ScopeId,
  timeoutMs: number = SCOPE_PROMPT_BOUND_MS,
): Promise<void> {
  const ask = scopePromptOf(env as ScopePromptEnv);
  if (!ask) return;
  // Nobody awaits this (`waitUntil`), so nothing else would end a call that never answers.
  await boundedCall(timeoutMs, async (signal) => {
    const res = await ask({ tenantId, scopeId, platformRequests: true, exports: false }, signal);
    // The answer is not read: an unread body keeps the request open, and with it the object that made it.
    await res.body?.cancel().catch(() => undefined);
  });
}
