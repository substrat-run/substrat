/**
 * K-69 (#3540): the lake phase's net. For a scope whose lake the broker owns, the quarter-hourly pass stops
 * visiting it once the scope prunes its own outbox from its alarm.
 *
 * - `LAKE_PASS_NET=compare:<apps>`: the pass still visits every scope and prunes as before. For a scope of a
 *   selected app whose lake the broker owns, its prune call asks the scope to set its own alarm's prune
 *   beside it (`alarmCompare`); the scope's alarm judges once a day what it would prune and deletes
 *   nothing. One `lake-pass-net` line a pass counts what an `on` pass would have skipped, and every
 *   difference between the two prunes with its reason.
 * - `LAKE_PASS_NET=on:<apps>` (#3540 c): for such a scope whose running version carries the push mark
 *   (`platformLakePruneHandOff` beside `platformLakePruneJudged`), the pass calls only in the scope's own prune hour, 4 passes of 96, and
 *   hands it the prune there (`takeOutboxPruneHandOff`); outside that hour it makes no call. The scope takes
 *   it or refuses it and prunes in the same call. Every other scope is pruned as under `compare`. `on` is
 *   honoured only beside `LAKE_PASS_NET_COMPARED_SINCE`, the day the compare figures were first read in that
 *   environment, with a whole day of them since: the owner's decision, written down. Without it `on` reads as `compare`.
 *   **The day is written only when the compare line reads, for EVERY app `on` will name (`compare:` naming that app
 *   alone), `compare.judged` and `compare.withRows` above 0 and `compare.differ` 0.** The date is one for the environment, so no
 *   code holds it to an app: what the code holds is one scope at a time. A scope refuses its prune until its own alarm has
 *   judged once with the subscribers it has now, and the pass prunes it meanwhile. A version pushed before that check is not
 *   handed anything (`on.unmarked` counts its scopes) until its app is pushed again.
 *
 * Ownership is decided without a read per scope: the switch by tenant and app, and the census verdict of
 * the scope's running version (`brokerRetirementVerdict`), read once per version for the pass.
 */
import type { OutboxPruneAlarmAnswer, OutboxPruneHandOffAnswer } from '@substrat-run/kernel';
import { appsNamed } from './app-selection.js';

export const LAKE_PASS_NET_SETTING = 'LAKE_PASS_NET';
/** The owner's record that the compare figures have been read since this day (`YYYY-MM-DD`), which `on` needs. */
export const LAKE_PASS_NET_COMPARED_SINCE_SETTING = 'LAKE_PASS_NET_COMPARED_SINCE';
/**
 * The whole UTC days of compare figures `on` needs behind it, after the day the owner names (which may have begun before the
 * figures did, so it is not counted). One is enough: each scope's alarm judges its prune once a day in its own hour, so a day
 * asks every scope once, and a longer wait asks each the same question again. What changes the answer is a promote that changes
 * an app's subscribers, so **one promote of a selected app falls during that day**; no code can see that it did.
 */
export const LAKE_PASS_NET_COMPARE_DAYS = 1;

/** The switch's own values, never read as an app's name. */
const LAKE_PASS_NET_VALUES: ReadonlySet<string> = new Set(['compare', 'on', 'off']);

export type LakePassNet =
  | { state: 'none' }
  | {
      state: 'selected';
      mode: 'compare' | 'on';
      apps: ReadonlySet<string> | 'all';
      /** `on` was asked for and is not honoured, with why: the pass compares instead. */
      onRefused?: string;
    }
  | { state: 'refused'; reason: string };

/**
 * `compare:` or `on:` followed by `all` or exact registry app IDs. Unset or blank selects none; anything else
 * is refused and selects none. `on` without {@link LAKE_PASS_NET_COMPARE_DAYS} whole
 * UTC day between the `comparedSince` day and `nowMs` selects the same apps for `compare`, and says so.
 */
export function lakePassNetOf(setting: unknown, comparedSince?: unknown, nowMs: number = Date.now()): LakePassNet {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  const refused = { state: 'refused', reason: 'expected `compare:` or `on:` followed by `all` or exact registry app IDs, such as compare:acme/todo' } as const;
  if (typeof setting !== 'string') return refused;
  const colon = setting.indexOf(':');
  if (colon < 0) return refused;
  const mode = setting.slice(0, colon).trim();
  if (mode !== 'compare' && mode !== 'on') return refused;
  const apps = appsNamed(setting.slice(colon + 1));
  // The switch's own value written where the apps go would read as an app of that name.
  if (apps.state !== 'selected' || (apps.apps !== 'all' && [...apps.apps].some((app) => LAKE_PASS_NET_VALUES.has(app)))) return refused;
  if (mode === 'compare') return { state: 'selected', mode, apps: apps.apps };
  const onRefused = lakePassNetOnRefusal(comparedSince, nowMs);
  return onRefused === null ? { state: 'selected', mode: 'on', apps: apps.apps } : { state: 'selected', mode: 'compare', apps: apps.apps, onRefused };
}

/** Why `on` is not honoured beside this `LAKE_PASS_NET_COMPARED_SINCE`, or null when it is. */
function lakePassNetOnRefusal(comparedSince: unknown, nowMs: number): string | null {
  const why = `\`on\` needs ${LAKE_PASS_NET_COMPARED_SINCE_SETTING}, the day the compare figures were first read here, with ${LAKE_PASS_NET_COMPARE_DAYS} whole UTC day of them since: reads as compare`;
  if (typeof comparedSince !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(comparedSince.trim())) return why;
  const since = Date.parse(`${comparedSince.trim()}T00:00:00.000Z`);
  if (!Number.isFinite(since) || new Date(since).toISOString().slice(0, 10) !== comparedSince.trim()) return why;
  return nowMs - since >= (LAKE_PASS_NET_COMPARE_DAYS + 1) * 86_400_000 ? null : why;
}

/** Whether the setting selects a scope of this vertical. */
export function lakePassNetSelects(net: LakePassNet, vertical: string | null | undefined): boolean {
  return net.state === 'selected' && !!vertical && (net.apps === 'all' || net.apps.has(vertical));
}

/** The most scopes a line names with a difference. */
export const LAKE_PASS_NET_NAMED = 10;

/** Why the two prunes differed, as far as the answer shows. */
export type LakePruneDifference = 'subscribers' | 'clock' | 'unexplained';

/** One selected scope's prune, as the pass saw it. */
export interface LakePassNetVisit {
  scopeId: string;
  /** The broker owns its lake, by the switch and its version's census verdict. */
  owned: boolean;
  /** The scope's answer about its alarm prune: absent from a deployment older than it, `unreadable` when it does not parse. */
  alarm?: OutboxPruneAlarmAnswer | 'unreadable';
  /**
   * (c), under `on`: `skipped`, outside its hour with the push mark, so no call; `unmarked`, its version
   * carries no push mark, so it was compared instead; `hour-taken`, in its hour after an earlier pass of that
   * hour took its hand-over, so no call; or its answer to the hand-over, null where the call failed.
   */
  on?: 'skipped' | 'hour-taken' | 'unmarked' | { behind: LakeBehindVisit } | OutboxPruneHandOffAnswer | null;
}

/**
 * (c), under `on`: why a marked scope was visited outside its own hour: it took no hand-over in its hour
 * today (`behind`), its hour had no pass (`missed-hour`), or the behind set is `full` or `unreadable`.
 */
export type LakeBehindVisit = 'behind' | 'missed-hour' | 'full' | 'unreadable';

/**
 * Whether an `on` pass could have skipped this scope: its lake is the broker's, its alarm has judged its
 * prune for its last hour with the subscribers it has now, which are the pass's too (asked on every visit),
 * that run could name them, and where the two prunes were set side by side this visit they took the same rows.
 */
export function lakePassWouldSkip(v: LakePassNetVisit): boolean {
  const a = v.alarm;
  if (!v.owned || a === undefined || a === 'unreadable' || a.state !== 'ran' || a.unavailable !== undefined || a.digestChanged === true || a.subscribersDiffer === true) return false;
  return a.compare === undefined || (a.compare.onlyPass === 0 && a.compare.onlyAlarm === 0);
}

/** Cutoffs read this far apart are one clock read twice, not two clocks: the pass and the scope run seconds apart. */
export const LAKE_CUTOFF_SKEW_MS = 60_000;

/**
 * Why two prunes set side by side differed: other subscribers, the two clocks (a retention cutoff more
 * than a minute apart, or one inside its lap's hour and the other not), or neither, which is the one an
 * `on` must never be switched over.
 */
export function lakePruneDifference(compare: NonNullable<OutboxPruneAlarmAnswer['compare']>): LakePruneDifference | null {
  if (compare.onlyPass === 0 && compare.onlyAlarm === 0) return null;
  if (compare.pass.digest !== compare.alarm.digest) return 'subscribers';
  return compare.dueDiffers === true || Math.abs(compare.cutoffMs) > LAKE_CUTOFF_SKEW_MS ? 'clock' : 'unexplained';
}

/** One pass's `lake-pass-net` line. */
export class LakePassNetTally {
  readonly #mode: 'compare' | 'on';
  readonly #line = {
    scopes: 0,
    owned: 0,
    wouldSkip: 0,
    alarm: { never: 0, armed: 0, ran: 0, overdue: 0, unavailable: 0, digestChanged: 0, subscribersDiffer: 0, noAnswer: 0, unreadable: 0 },
    /**
     * `judged`: scopes whose two prunes were set side by side; `withRows`: of those, the ones where either prune had
     * something to take, and `passRows` and `alarmRows` what each would take. A scope younger than the retention has
     * nothing to prune and agrees on nothing, so `judged` alone proves nothing: read `withRows`.
     */
    compare: { judged: 0, withRows: 0, passRows: 0, alarmRows: 0, same: 0, differ: 0 },
    differences: [] as { scopeId: string; reason: LakePruneDifference; onlyPass: number; onlyAlarm: number }[],
    /**
     * (c): the scopes behind their prune, however it ran: an alarm run past its day's grace (`overdue`, whole
     * days late), and a lap still open a day or more after it began (`behind`, whole days it has run).
     */
    late: {
      overdue: 0,
      overdueMaxDays: 0,
      behind: 0,
      behindMaxDays: 0,
      /** Handed-over scopes whose oldest event not shipped to the lake had waited an hour or more at their hour. */
      lakeHeld: 0,
      lakeHeldMaxHours: 0,
      named: [] as { scopeId: string; overdueDays?: number; lapDays?: number; undrainedHours?: number }[],
    },
    /** (c): under `on`, what the hand-over did. */
    on: {
      skipped: 0,
      /** Marked scopes in their hour that an earlier pass of the hour already handed their prune: no call. */
      hourTaken: 0,
      /** Owned scopes whose version lacks the push marks, one of them newer than the hand-over's: they stay with the pass until the app is pushed again. */
      unmarked: 0,
      taken: 0,
      refused: 0,
      failed: 0,
      refusals: {} as Record<string, number>,
      /** Drain-object kicks left out: a marked scope outside its hour, not behind, whose own wake asks instead. */
      kicksSkipped: 0,
      /** Marked scopes visited outside their hour, by why. */
      visitedBehind: { behind: 0, 'missed-hour': 0, full: 0, unreadable: 0 } as Record<LakeBehindVisit, number>,
    },
    versionsRead: 0,
  };

  constructor(mode: 'compare' | 'on' = 'compare') {
    this.#mode = mode;
  }

  /** (c): the pass left out a scope's drain-object kick. */
  kickSkipped(): void {
    this.#line.on.kicksSkipped += 1;
  }

  /** A version's census verdict was read for this pass. */
  versionRead(): void {
    this.#line.versionsRead += 1;
  }

  add(v: LakePassNetVisit): void {
    const line = this.#line;
    line.scopes += 1;
    if (!v.owned) return;
    line.owned += 1;
    if (lakePassWouldSkip(v)) line.wouldSkip += 1;
    const on = v.on;
    if (on === 'skipped') line.on.skipped += 1;
    else if (on === 'hour-taken') line.on.hourTaken += 1;
    else if (on === 'unmarked') line.on.unmarked += 1;
    else if (on !== null && on !== undefined && 'behind' in on) line.on.visitedBehind[on.behind] += 1;
    else if (on === null) line.on.failed += 1;
    else if (on !== undefined && 'handedOver' in on) {
      if (on.handedOver) line.on.taken += 1;
      else {
        line.on.refused += 1;
        const reason = (on.reason ?? 'refused').slice(0, 120);
        // A handful of reasons, each counted; the rest under one key, so the line stays small.
        const key = reason in line.on.refusals || Object.keys(line.on.refusals).length < LAKE_PASS_NET_NAMED ? reason : 'other';
        line.on.refusals[key] = (line.on.refusals[key] ?? 0) + 1;
      }
      this.#late(v.scopeId, on.lateDays, on.lapDays, on.undrainedHours);
    }
    // A hand-over's answer says nothing of the alarm; an unmarked or behind scope was compared.
    if (on === 'skipped' || on === 'hour-taken' || on === null || (on !== undefined && on !== 'unmarked' && !('behind' in on))) return;
    const a = v.alarm;
    if (a === undefined) line.alarm.noAnswer += 1;
    else if (a === 'unreadable') line.alarm.unreadable += 1;
    else {
      line.alarm[a.state] += 1;
      if (a.unavailable !== undefined) line.alarm.unavailable += 1;
      if (a.digestChanged) line.alarm.digestChanged += 1;
      if (a.subscribersDiffer) line.alarm.subscribersDiffer += 1;
      this.#late(v.scopeId, a.state === 'overdue' ? (a.lateDays ?? 0) : undefined, a.lapDays);
      if (a.compare) {
        line.compare.judged += 1;
        if (a.compare.pass.count > 0 || a.compare.alarm.count > 0) line.compare.withRows += 1;
        line.compare.passRows += a.compare.pass.count;
        line.compare.alarmRows += a.compare.alarm.count;
        const reason = lakePruneDifference(a.compare);
        if (reason === null) line.compare.same += 1;
        else {
          line.compare.differ += 1;
          if (line.differences.length < LAKE_PASS_NET_NAMED) {
            line.differences.push({ scopeId: v.scopeId, reason, onlyPass: a.compare.onlyPass, onlyAlarm: a.compare.onlyAlarm });
          }
        }
      }
    }
  }

  /** Count a scope behind its prune: overdue by whole days, or a lap open a day or more. */
  #late(scopeId: string, overdueDays: number | undefined, lapDays: number | undefined, undrainedHours?: number): void {
    const late = this.#line.late;
    const behind = lapDays !== undefined && lapDays >= 1;
    const held = undrainedHours !== undefined && undrainedHours >= 1;
    if (held) {
      late.lakeHeld += 1;
      late.lakeHeldMaxHours = Math.max(late.lakeHeldMaxHours, undrainedHours);
    }
    if (overdueDays !== undefined) {
      late.overdue += 1;
      late.overdueMaxDays = Math.max(late.overdueMaxDays, overdueDays);
    }
    if (behind) {
      late.behind += 1;
      late.behindMaxDays = Math.max(late.behindMaxDays, lapDays);
    }
    if ((overdueDays !== undefined || behind || held) && late.named.length < LAKE_PASS_NET_NAMED) {
      late.named.push({ scopeId, ...(overdueDays === undefined ? {} : { overdueDays }), ...(behind ? { lapDays } : {}), ...(held ? { undrainedHours } : {}) });
    }
  }

  /** The pass's line, a copy. `on` appears only on a pass that hands over. */
  line() {
    const { on, late, ...l } = this.#line;
    return {
      substrat: 'lake-pass-net' as const,
      mode: this.#mode,
      ...l,
      alarm: { ...l.alarm },
      compare: { ...l.compare },
      differences: [...l.differences],
      late: { ...late, named: [...late.named] },
      ...(this.#mode === 'on' ? { on: { ...on, refusals: { ...on.refusals }, visitedBehind: { ...on.visitedBehind } } } : {}),
    };
  }
}
