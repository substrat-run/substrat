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
  /** Counts the writes, across days: what a pass read is told from what was added after it ({@link LakeBehindChange.seen}). */
  seq?: number;
  /** The write that last added each scope in `scopes`; absent for one kept by a version from before it. */
  addedAt?: Record<string, number>;
}

/** One pass's changes: scopes that took no hand-over in their hour, scopes that took one, the hour it ran in. */
export interface LakeBehindChange {
  add: readonly string[];
  remove: readonly string[];
  hour: number;
  /**
   * Missed hours whose scopes this pass visited (`missed-hour`), each pruned or put in `add`. Recorded like `hour`,
   * so the passes after it leave those scopes to tomorrow's hour instead of visiting them until midnight.
   */
  covered?: readonly number[];
  /**
   * The `seq` of the set this pass read, -1 where it could not. The scopes' own asks write the set while a pass runs
   * (`prune-ask.ts`, and a lake ask whose kick cannot land), and the pass writes its changes only when it ends: a
   * `remove` takes out only what was there when the pass read it, so an entry added since is kept, and its scope called.
   */
  seen?: number;
  /** The UTC day `hour` and `covered` are hours of. On any other day they are not recorded: the day's own hour is still to come. */
  day?: string;
}

export const lakeBehindDayOf = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);

/** The set for the day `nowMs` falls in: the kept one when it is that day's, else an empty one. */
export function lakeBehindToday(state: LakeBehindState | undefined, nowMs: number): LakeBehindState {
  const day = lakeBehindDayOf(nowMs);
  return state && state.day === day ? state : { day, scopes: [], full: false, hours: [], ...(state?.seq === undefined ? {} : { seq: state.seq }) };
}

/** The set after a pass's changes, for the day `nowMs` falls in. */
export function lakeBehindApply(state: LakeBehindState | undefined, change: LakeBehindChange, nowMs: number): LakeBehindState {
  const today = lakeBehindToday(state, nowMs);
  const seq = (today.seq ?? 0) + 1;
  const own = new Set(change.remove);
  const addedAt: Record<string, number> = {};
  for (const s of today.scopes) {
    const at = today.addedAt?.[s] ?? 0;
    if (!own.has(s) || (change.seen !== undefined && at > change.seen)) addedAt[s] = at;
  }
  // A pass's own remove wins over its own add: the prune is the last step of a scope's try.
  for (const s of change.add) if (!own.has(s)) addedAt[s] = seq;
  const scopes = Object.keys(addedAt).sort();
  const full = today.full || scopes.length > LAKE_BEHIND_CAP;
  // An hour later than the clock's is yesterday's, from a pass that ran over midnight.
  const valid = (h: number) => Number.isInteger(h) && h >= 0 && h <= new Date(nowMs).getUTCHours();
  const ran = change.day === undefined || change.day === today.day ? [change.hour, ...(change.covered ?? [])].filter(valid) : [];
  const hours = [...new Set([...today.hours, ...ran])].sort((a, b) => a - b);
  return { day: today.day, scopes: full ? [] : scopes, full, hours, seq, addedAt: full ? {} : addedAt };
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

/**
 * Whether a marked scope in its own hour is left out because an earlier pass of that hour took its hand-over:
 * the hour is recorded today (a pass under `on` finished its prune phase in it) and the scope is not in the
 * set (it took the hand-over there, or nothing put it back). Never where the set cannot be read or is full.
 * One call a day per such scope instead of one per pass of the hour; a scope whose call failed or was refused
 * is in the set, so the next pass of the hour calls it again.
 */
export function lakeHourTaken(view: LakeBehindState | 'unreadable', scope: { scopeId: string; hour: number }, nowMs: number): boolean {
  if (view === 'unreadable') return false;
  const today = lakeBehindToday(view, nowMs);
  return !today.full && today.hours.includes(scope.hour) && !today.scopes.includes(scope.scopeId);
}

/** The claim object's half (`PlatformDrainKickDO`). */
export interface LakeBehindStore {
  readLakeBehind(): Promise<LakeBehindState>;
  applyLakeBehind(change: LakeBehindChange): Promise<LakeBehindState>;
}
