/**
 * #3540 (c): the scopes `LAKE_PASS_NET=on` still visits outside their own prune hour, for the rest of a
 * UTC day. Under `on` a scope whose version carries the push mark is called in its own hour only, where it
 * is handed its prune; one that took no hand-over there (it refused, or the call failed) would otherwise
 * wait a whole day for its next hour. Such a scope is kept here and gets plain visits until UTC midnight,
 * and so does every scope whose own hour today had no pass at all, which this keeps too: one missed hour
 * must not cost a day.
 *
 * Kept in the instance that holds the scheduled pass's claim, one key, read once and written once a pass.
 * Bounded: at most {@link LAKE_BEHIND_CAP} scopes, and a set that would grow past it is `full`, which
 * reads, like a set that cannot be read, as plain visits for every owned scope for the rest of the day.
 */

/** The key, in the scheduled pass's instance (`SCHEDULED_PASS_OBJECT`). */
export const LAKE_BEHIND_KEY = 'lake-behind';

/** The most scopes the set holds; one more makes it `full` for the day. */
export const LAKE_BEHIND_CAP = 500;

export interface LakeBehindState {
  /** The UTC day (`YYYY-MM-DD`) it holds; another day's set reads as empty. */
  day: string;
  /** The scopes that took no hand-over in their own hour today. */
  scopes: string[];
  /** More than the cap were to be held: every owned scope gets plain visits for the rest of the day. */
  full: boolean;
  /** The UTC hours of today in which a pass under `on` finished its prune phase. */
  hours: number[];
}

/** One pass's changes: scopes that took no hand-over in their hour, scopes that took one, the hour it ran in. */
export interface LakeBehindChange {
  add: readonly string[];
  remove: readonly string[];
  hour: number;
}

const dayOf = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);

/** The set for the day `nowMs` falls in: the kept one when it is that day's, else an empty one. */
export function lakeBehindToday(state: LakeBehindState | undefined, nowMs: number): LakeBehindState {
  const day = dayOf(nowMs);
  return state && state.day === day ? state : { day, scopes: [], full: false, hours: [] };
}

/** The set after a pass's changes, for the day `nowMs` falls in. */
export function lakeBehindApply(state: LakeBehindState | undefined, change: LakeBehindChange, nowMs: number): LakeBehindState {
  const today = lakeBehindToday(state, nowMs);
  const removed = new Set(change.remove);
  const scopes = new Set(today.scopes.filter((s) => !removed.has(s)));
  for (const s of change.add) if (!removed.has(s)) scopes.add(s);
  const full = today.full || scopes.size > LAKE_BEHIND_CAP;
  const hours = Number.isInteger(change.hour) && change.hour >= 0 && change.hour < 24 ? [...new Set([...today.hours, change.hour])].sort((a, b) => a - b) : today.hours;
  return { day: today.day, scopes: full ? [] : [...scopes].sort(), full, hours };
}

/**
 * Whether the pass visits a marked scope outside its own hour: always where the set cannot be read or is
 * full, and otherwise where the scope is in it, or its own hour today has passed with no pass in it.
 */
export function lakeBehindVisits(
  view: LakeBehindState | 'unreadable',
  scope: { scopeId: string; hour: number },
  nowMs: number,
): 'unreadable' | 'full' | 'behind' | 'missed-hour' | null {
  if (view === 'unreadable') return 'unreadable';
  const today = lakeBehindToday(view, nowMs);
  if (today.full) return 'full';
  if (today.scopes.includes(scope.scopeId)) return 'behind';
  return scope.hour < new Date(nowMs).getUTCHours() && !today.hours.includes(scope.hour) ? 'missed-hour' : null;
}

/** The claim object's half (`PlatformDrainKickDO`). */
export interface LakeBehindStore {
  readLakeBehind(): Promise<LakeBehindState>;
  applyLakeBehind(change: LakeBehindChange): Promise<LakeBehindState>;
}
