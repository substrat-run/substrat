/**
 * K-69 (#3540), the intent drain's net, first part: a scope with an old pending intent is to be found
 * without the scheduled pass visiting every scope. Each scope's drain object notes, in the tenant due
 * index, when the oldest intent its drain left pending was requested, and clears the note when none is
 * left. This part builds the note and a comparison, and visits nothing new:
 *
 * - `INTENT_DRAIN_NET` unset (the default): nothing is noted, read or logged, and the pass is exactly
 *   what it was.
 * - `compare:<apps>`: the drain objects of those apps' scopes note and clear; the pass still walks every
 *   scope as before, reads the index beside its walk, and logs what an index-driven net would have found
 *   and missed. Who is visited does not change.
 * - `on:` is refused until the net that would replace the walk is built.
 *
 * The apps are `all`, or exact registry app IDs (a vertical's slug), as the other per-app settings read
 * them (`appsNamed`).
 */
import { appsNamed } from './app-selection.js';

export const INTENT_DRAIN_NET_SETTING = 'INTENT_DRAIN_NET';

export type IntentDrainNet =
  | { state: 'none' }
  | { state: 'selected'; mode: 'compare'; apps: ReadonlySet<string> | 'all' }
  | { state: 'refused'; reason: string };

/** `compare:` followed by `all` or exact registry app IDs. Unset or blank selects none; anything else is refused and selects none. */
export function intentDrainNetOf(setting: unknown): IntentDrainNet {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  const refused = { state: 'refused', reason: 'expected `compare:` followed by `all` or exact registry app IDs, such as compare:acme/todo' } as const;
  if (typeof setting !== 'string') return refused;
  const colon = setting.indexOf(':');
  if (colon < 0) return refused;
  const mode = setting.slice(0, colon).trim();
  if (mode === 'on') return { state: 'refused', reason: '`on` is not built yet: only `compare` is, which changes nothing about who is visited' };
  if (mode !== 'compare') return refused;
  const apps = appsNamed(setting.slice(colon + 1));
  // A mode written where the apps go would read as an app of that name.
  if (apps.state !== 'selected' || (apps.apps !== 'all' && [...apps.apps].some((app) => app === 'compare' || app === 'off'))) return refused;
  return { state: 'selected', mode: 'compare', apps: apps.apps };
}

/** Whether the setting selects a scope of this vertical. */
export function intentDrainNetSelects(net: IntentDrainNet, vertical: string | null | undefined): boolean {
  return net.state === 'selected' && !!vertical && (net.apps === 'all' || net.apps.has(vertical));
}

/**
 * Which script serves a scope, as far as its own record tells: its serving ref and the version it is
 * bound to. A move between scripts changes one or both, and the index's reader then drops the scope's row.
 */
export function scopeScriptKey(scope: { servingRef?: string | null; verticalVersionId?: string | null }): string {
  return `${scope.servingRef ?? ''}|${scope.verticalVersionId ?? ''}`;
}

/** What the index is to hold for one scope after one drain. */
export type ScopeDue = number | null | undefined;

/**
 * The note one drain asks for: the epoch ms of the oldest intent still pending among those it listed,
 * `null` when it left none, or `undefined` when it cannot tell and the row is left as it is (it reached no
 * deployment, or it stopped before reading every page, which its drain object comes back for).
 */
export function scopeDueOf(report: { pending: number; unreachable?: boolean; more?: boolean; oldestPendingAt?: string }): ScopeDue {
  if (report.unreachable === true) return undefined;
  if (report.oldestPendingAt !== undefined) {
    const at = Date.parse(report.oldestPendingAt);
    return Number.isSafeInteger(at) ? at : undefined;
  }
  // Nothing it listed is left, but it did not read every page, or what is left is a row it could not
  // read a time from: unknown either way.
  if (report.more === true || report.pending > 0) return undefined;
  return null;
}

export interface ScopeDueRef {
  tenantId: string;
  scopeId: string;
  /** {@link scopeScriptKey} at the drain. */
  script: string;
}

/** The index's side of a note: `null` removes the scope's row. */
export interface ScopeDueIndex {
  noteScope(ref: ScopeDueRef, stamp: number, oldestAt: number | null): Promise<unknown>;
}

/** The drain object's own storage, where it remembers the note the index last took. */
export interface ScopeDueStore {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
}

/** The key the drain object remembers the index's row under. Absent: the index holds no row for the scope. */
export const SCOPE_DUE_NOTED_KEY = 'scope-due-noted';

interface Noted {
  oldestAt: number;
  script: string;
}

const chains = new WeakMap<object, Promise<unknown>>();

/**
 * Note one scope's due time in the index, from its drain object. Nothing is sent when the index already
 * holds what is asked, so a scope that drains to empty, as a healthy one does, writes nothing anywhere.
 * What was sent is remembered only after the index answered: a lost answer throws, and the next drain
 * sends the note again. One drain object's notes are sent one at a time, in the order they were asked.
 * `force` sends it whatever is remembered: the pass's reader does, having read a row that differs.
 */
export function noteScopeDue(
  store: ScopeDueStore,
  index: ScopeDueIndex,
  ref: ScopeDueRef,
  oldestAt: number | null,
  opts?: { now?: () => number; force?: boolean },
): Promise<'unchanged' | 'noted' | 'cleared'> {
  const now = opts?.now ?? Date.now;
  const run = async (): Promise<'unchanged' | 'noted' | 'cleared'> => {
    const kept = await store.get<Noted>(SCOPE_DUE_NOTED_KEY);
    const same = oldestAt === null ? kept === undefined : kept?.oldestAt === oldestAt && kept.script === ref.script;
    if (same && opts?.force !== true) return 'unchanged';
    await index.noteScope(ref, now(), oldestAt);
    if (oldestAt === null) {
      await store.delete(SCOPE_DUE_NOTED_KEY);
      return 'cleared';
    }
    await store.put<Noted>(SCOPE_DUE_NOTED_KEY, { oldestAt, script: ref.script });
    return 'noted';
  };
  const next = (chains.get(store) ?? Promise.resolve()).then(run, run);
  chains.set(store, next.catch(() => undefined));
  return next;
}

/** One row the index holds. */
export interface ScopeDueRow {
  scopeId: string;
  tenantId: string;
  script: string;
  oldestAt: number;
}

/** What the pass's walk found in one scope of a selected app. */
export interface ScopeDueWalked {
  tenantId: string;
  script: string;
  /** {@link PlatformDrainReport.oldestListedAt}: the oldest intent pending when the walk listed it. */
  oldestListedAt?: string;
  /** {@link scopeDueOf} the walk's drain. */
  due: ScopeDue;
}

/** The most scopes a comparison line names, of each kind. */
export const INTENT_DRAIN_NET_NAMED = 10;

export interface IntentDrainNetComparison {
  /** The `intent-drain-net` log line. */
  line: {
    mode: 'compare';
    /** Overdue rows read, oldest first. */
    rows: number;
    /** The read stopped at its cap: more rows were overdue than it took. */
    capped: boolean;
    /** Selected scopes the walk woke this pass. */
    woke: number;
    /** Selected scopes where the walk found an intent older than the grace that no row read named: what an index-driven net would have left. */
    missed: number;
    missedScopes: string[];
    /** Like `missed`, but newer than the last row a capped read took, so the cap may be why. */
    beyondCap: number;
    /** Rows of scopes the walk found with nothing pending: an index-driven net would have woken them for nothing once. */
    staleRows: number;
    /** Rows of scopes the walk reached whose note it would change (another oldest time, or another script). */
    outdated: number;
    /** Rows of scopes the walk did not reach: their records are read, and a scope gone or moved has its row dropped. */
    unreached: number;
  };
  /** Notes to hand to the drain objects of the scopes the walk reached, as the drain an index-driven net asks for would. */
  forward: { ref: ScopeDueRef; oldestAt: number | null }[];
  /** Rows whose scope the walk did not reach, for the reader to check against the directory. */
  check: ScopeDueRow[];
}

/**
 * Compare one pass's walk with the overdue rows read from the index before it. Pure: nothing here visits
 * a scope, and the walk is over before it runs.
 */
export function intentDrainNetCompare(input: {
  rows: readonly ScopeDueRow[];
  capped: boolean;
  /** Epoch ms: an intent requested before this is older than the grace. */
  holdFromMs: number;
  walk: ReadonlyMap<string, ScopeDueWalked>;
}): IntentDrainNetComparison {
  const indexed = new Set(input.rows.map((r) => r.scopeId));
  const lastRowAt = input.rows.at(-1)?.oldestAt;
  const line: IntentDrainNetComparison['line'] = {
    mode: 'compare', rows: input.rows.length, capped: input.capped, woke: input.walk.size,
    missed: 0, missedScopes: [], beyondCap: 0, staleRows: 0, outdated: 0, unreached: 0,
  };
  const forward: IntentDrainNetComparison['forward'] = [];
  const check: ScopeDueRow[] = [];
  for (const row of input.rows) {
    const seen = input.walk.get(row.scopeId);
    if (!seen) {
      check.push(row);
      continue;
    }
    if (seen.due === undefined) continue;
    if (seen.due === null) line.staleRows += 1;
    else if (seen.due !== row.oldestAt || seen.script !== row.script) line.outdated += 1;
    else continue;
    forward.push({ ref: { tenantId: seen.tenantId, scopeId: row.scopeId, script: seen.script }, oldestAt: seen.due });
  }
  line.unreached = check.length;
  for (const [scopeId, seen] of input.walk) {
    if (indexed.has(scopeId) || seen.oldestListedAt === undefined) continue;
    const at = Date.parse(seen.oldestListedAt);
    if (!(at < input.holdFromMs)) continue;
    if (input.capped && lastRowAt !== undefined && at >= lastRowAt) {
      line.beyondCap += 1;
      continue;
    }
    line.missed += 1;
    if (line.missedScopes.length < INTENT_DRAIN_NET_NAMED) line.missedScopes.push(scopeId);
  }
  return { line, forward, check };
}
