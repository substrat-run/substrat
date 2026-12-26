/**
 * K-69 (#3540): the lake phase's net, first part. For a scope whose lake the broker owns, the quarter-hourly pass is
 * to stop visiting it, once the scope prunes its own outbox from its alarm. This part builds nothing that
 * changes who is visited or what is deleted:
 *
 * - `LAKE_PASS_NET=compare:<apps>`: the pass still visits every scope and prunes as before. For a scope of a
 *   selected app whose lake the broker owns, its prune call asks the scope to set its own alarm's prune
 *   beside it (`alarmCompare`); the scope's alarm judges once a day what it would prune and deletes
 *   nothing. One `lake-pass-net` line a pass counts what an `on` pass would have skipped, and every
 *   difference between the two prunes with its reason.
 * - `on:` is refused and reads as off, with a line saying so: it comes with the scope's own backstop.
 *
 * Ownership is decided without a read per scope: the switch by tenant and app, and the census verdict of
 * the scope's running version (`brokerRetirementVerdict`), read once per version for the pass.
 */
import type { OutboxPruneAlarmAnswer } from '@substrat-run/kernel';
import { appsNamed } from './app-selection.js';

export const LAKE_PASS_NET_SETTING = 'LAKE_PASS_NET';

/** The switch's own values, never read as an app's name. */
const LAKE_PASS_NET_VALUES: ReadonlySet<string> = new Set(['compare', 'on', 'off']);

export type LakePassNet =
  | { state: 'none' }
  | { state: 'selected'; mode: 'compare'; apps: ReadonlySet<string> | 'all' }
  | { state: 'refused'; reason: string };

/** `compare:` followed by `all` or exact registry app IDs. Unset or blank selects none; anything else is refused and selects none. */
export function lakePassNetOf(setting: unknown): LakePassNet {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  const refused = { state: 'refused', reason: 'expected `compare:` followed by `all` or exact registry app IDs, such as compare:acme/todo' } as const;
  if (typeof setting !== 'string') return refused;
  const colon = setting.indexOf(':');
  if (colon < 0) return refused;
  const mode = setting.slice(0, colon).trim();
  if (mode === 'on') return { state: 'refused', reason: '`on` is not built yet and reads as off: only `compare` is, which changes nothing about who is visited or what is pruned' };
  if (mode !== 'compare') return refused;
  const apps = appsNamed(setting.slice(colon + 1));
  // The switch's own value written where the apps go would read as an app of that name.
  if (apps.state !== 'selected' || (apps.apps !== 'all' && [...apps.apps].some((app) => LAKE_PASS_NET_VALUES.has(app)))) return refused;
  return { state: 'selected', mode: 'compare', apps: apps.apps };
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
}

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
  readonly #line = {
    scopes: 0,
    owned: 0,
    wouldSkip: 0,
    alarm: { never: 0, armed: 0, ran: 0, overdue: 0, unavailable: 0, digestChanged: 0, subscribersDiffer: 0, noAnswer: 0, unreadable: 0 },
    compare: { judged: 0, same: 0, differ: 0 },
    differences: [] as { scopeId: string; reason: LakePruneDifference; onlyPass: number; onlyAlarm: number }[],
    versionsRead: 0,
  };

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
    const a = v.alarm;
    if (a === undefined) line.alarm.noAnswer += 1;
    else if (a === 'unreadable') line.alarm.unreadable += 1;
    else {
      line.alarm[a.state] += 1;
      if (a.unavailable !== undefined) line.alarm.unavailable += 1;
      if (a.digestChanged) line.alarm.digestChanged += 1;
      if (a.subscribersDiffer) line.alarm.subscribersDiffer += 1;
      if (a.compare) {
        line.compare.judged += 1;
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

  /** The pass's line, a copy. */
  line() {
    const l = this.#line;
    return { substrat: 'lake-pass-net' as const, mode: 'compare' as const, ...l, alarm: { ...l.alarm }, compare: { ...l.compare }, differences: [...l.differences] };
  }
}
