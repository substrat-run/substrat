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
 * - `on:<apps>`: the drain objects note and clear as under `compare`, and the pass's intent phase asks
 *   only the scopes of those apps that the index lists as overdue past the check's grace; the rest are
 *   neither read nor called for their intents (the walk still visits them for everything else). A scope
 *   whose index read fails is walked as before. `off`, or the setting unset, is the undo: the next pass
 *   walks every scope again.
 *
 * The apps are `all`, or exact registry app IDs (a vertical's slug), as the other per-app settings read
 * them (`appsNamed`).
 */
import { appsNamed } from './app-selection.js';

export const INTENT_DRAIN_NET_SETTING = 'INTENT_DRAIN_NET';

/** The switch's own values, never read as an app's name. */
const INTENT_DRAIN_NET_VALUES: ReadonlySet<string> = new Set(['compare', 'on', 'off']);

export type IntentDrainNet =
  | { state: 'none' }
  | { state: 'selected'; mode: 'compare' | 'on'; apps: ReadonlySet<string> | 'all' }
  | { state: 'refused'; reason: string };

/** `compare:` followed by `all` or exact registry app IDs. Unset or blank selects none; anything else is refused and selects none. */
export function intentDrainNetOf(setting: unknown): IntentDrainNet {
  if (setting === undefined || (typeof setting === 'string' && !setting.trim())) return { state: 'none' };
  const refused = { state: 'refused', reason: 'expected `compare:` followed by `all` or exact registry app IDs, or `on:` followed by exact registry app IDs, such as compare:acme/todo' } as const;
  if (typeof setting !== 'string') return refused;
  const colon = setting.indexOf(':');
  if (colon < 0) return refused;
  const mode = setting.slice(0, colon).trim();
  // A clear the pass decides from a directory read carries the stamp and the oldest of the row it read
  // (`decidedAt`, `decidedOldestAt` on `noteScopeDue`), and the index refuses it under a newer note or one of
  // the same stamp holding another oldest, so a note written in between (a scope made active again, an app
  // selected again) is not removed with it (#5512, #5519), which is what `on` waited on.
  if (mode !== 'compare' && mode !== 'on') return refused;
  const apps = appsNamed(setting.slice(colon + 1));
  // The switch's own value written where the apps go would read as an app of that name: refused, as
  // `VERTICAL_SWEEP_NET` refuses its own (#5402).
  if (apps.state !== 'selected' || (apps.apps !== 'all' && [...apps.apps].some((app) => INTENT_DRAIN_NET_VALUES.has(app)))) return refused;
  // `on` leaves an app's scopes to the notes its version writes, so it names the apps it has seen do that: `all`
  // would leave any app, an older one or one pushed tomorrow, whose version may note nothing. `compare:all` stays.
  if (mode === 'on' && apps.apps === 'all') {
    return { state: 'refused', reason: '`on:all` is refused: `on` takes exact registry app IDs only, such as on:acme/todo (compare:all is accepted)' };
  }
  return { state: 'selected', mode, apps: apps.apps };
}

/** Whether the setting is `on` for this vertical: its scopes' intents are asked only where the index lists them. */
export function intentDrainNetOn(net: IntentDrainNet, vertical: string | null | undefined): boolean {
  return net.state === 'selected' && net.mode === 'on' && intentDrainNetSelects(net, vertical);
}

/** Whether the setting selects a scope of this vertical. */
export function intentDrainNetSelects(net: IntentDrainNet, vertical: string | null | undefined): boolean {
  return net.state === 'selected' && !!vertical && (net.apps === 'all' || net.apps.has(vertical));
}

/**
 * Which script serves a scope, as far as its own record tells: its serving ref and the version it is
 * bound to. A move between scripts changes one or both, and the scope's next drain then notes its row again.
 */
export function scopeScriptKey(scope: { servingRef?: string | null; verticalVersionId?: string | null }): string {
  return `${scope.servingRef ?? ''}|${scope.verticalVersionId ?? ''}`;
}

/**
 * What the pass's reader does with a row whose scope its walk did not reach, from the scope's directory
 * record: `gone` when the directory holds no such scope, or holds it as anything but active (archived,
 * suspended, deleted); `deselected` when it is active for an app the setting no longer selects; else `keep`.
 * No drain object clears the first two kinds, since none drains such a scope for this setting, so the reader
 * clears them. An active scope of a selected app is one the pass asked and got no answer from, and its row may be
 * all that says it has work, so it stays, on whatever script the scope is now: a scope that moves while it is
 * silent is asked until it answers, and its row then takes the new script.
 */
export function unreachedRowFate(
  rec: { status: string; vertical?: string | null } | null | undefined,
  net: IntentDrainNet,
): 'keep' | 'gone' | 'deselected' {
  if (!rec || rec.status !== 'active') return 'gone';
  return intentDrainNetSelects(net, rec.vertical) ? 'keep' : 'deselected';
}

/** What the index is to hold for one scope after one drain. */
export type ScopeDue = number | null | undefined;

/**
 * The note one drain asks for: the epoch ms of the oldest intent still pending among those it listed,
 * `null` when it left none, or `undefined` when it cannot tell and the row is left as it is (it reached no
 * deployment, or it stopped before reading every page, which its drain object comes back for).
 */
export function scopeDueOf(report: {
  pending: number; unreachable?: boolean; more?: boolean; oldestPendingAt?: string; unsettleable?: { count: number };
}): ScopeDue {
  if (report.unreachable === true) return undefined;
  // A row the drain can neither run nor settle (#1637) stays until an operator repairs it, and its stored time is
  // not trusted. Noted as due since ever, so the index lists it and the pass reports it on every pass, as the walk
  // does; noted as empty, a net that asks only the listed scopes would never report it again.
  if ((report.unsettleable?.count ?? 0) > 0) return SCOPE_DUE_UNSETTLEABLE_AT;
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

/**
 * The index's side of a note: `null` removes the scope's row. `stale`: the row carries a later stamp
 * than this note, which wins. `refused`: the day's writes are used (`scope-due-day.ts` in adapter-cloudflare), and the
 * row is as it was.
 */
export interface ScopeDueIndex {
  /** `readOldestAt`, a clear's only: the oldest of the row it was decided from, which a row of its stamp must still hold. */
  noteScope(ref: ScopeDueRef, stamp: number, oldestAt: number | null, readOldestAt?: number, uncounted?: boolean): Promise<'kept' | 'cleared' | 'stale' | 'refused'>;
}

/** How long a note waits for the index's answer before it counts as lost, and is sent again on the next drain. */
export const SCOPE_DUE_NOTE_TIMEOUT_MS = 10_000;

/** The drain object's own storage, where it remembers the note the index last took. */
export interface ScopeDueStore {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
}

/** The key the drain object remembers the index's row under. Absent: the index holds no row for the scope. */
export const SCOPE_DUE_NOTED_KEY = 'scope-due-noted';

/** The due time a scope holding an unsettleable intent is noted at (`scopeDueOf`): listed at once, and until repaired. */
export const SCOPE_DUE_UNSETTLEABLE_AT = 0;

interface Noted {
  oldestAt: number;
  script: string;
}

/**
 * K-69 (#3540): a miss seen from the scope's side. Asked by the drain object after its own drain, before it
 * notes: the drain listed an intent older than the grace (`holdFromMs`) that the note it last left did not
 * cover (no note, or one for a later intent). The index then did not list it for the pass, so under `on` the
 * pass would not have asked: its own wake or a call came late instead. Null when not late; otherwise what the
 * index held, as its remembered oldest or `absent`. A note whose answer was lost is remembered as absent, so it
 * may read late where the index did hold it.
 */
export async function scopeDueLate(
  store: Pick<ScopeDueStore, 'get'>,
  oldestListedAt: string | undefined,
  holdFromMs: number,
): Promise<{ listedAt: number; indexedAt: number | 'absent' } | null> {
  if (oldestListedAt === undefined) return null;
  const listedAt = Date.parse(oldestListedAt);
  if (!Number.isSafeInteger(listedAt) || !(listedAt < holdFromMs)) return null;
  const kept = await store.get<Noted>(SCOPE_DUE_NOTED_KEY);
  if (kept !== undefined && kept.oldestAt <= listedAt) return null;
  return { listedAt, indexedAt: kept?.oldestAt ?? 'absent' };
}

const chains = new WeakMap<object, Promise<unknown>>();

/**
 * Note one scope's due time in the index, from its drain object. Nothing is sent when the index already
 * holds what is asked, so a scope that drains to empty, as a healthy one does, writes nothing anywhere.
 * What was sent is remembered only after the index answered that it took it (`kept` or `cleared`): a lost
 * answer, or none within `timeoutMs`, throws, and the next drain sends the note again. An answer that a
 * later note holds the row (`stale`, after a clock step back) forgets what was remembered, for the same
 * reason. One drain object's notes are sent one at a time, in the order they were asked. `force` sends it
 * whatever is remembered: the pass's reader does, having read a row that differs. `decidedAt`: the stamp of
 * the row a clear was decided from, sent in place of the clock, so the index keeps a note written after
 * that read; such a clear answered `stale` leaves what this object remembers, which is that newer note.
 * `decidedOldestAt`, beside `decidedAt`: that row's oldest, so a note in the same millisecond that holds
 * another oldest stays too. A note the index refused (`refused`) is not remembered, so the next drain sends it again;
 * an earlier note it still holds stays remembered. `uncounted`: a clear made
 * while the setting is off, outside the day's count.
 */
export function noteScopeDue(
  store: ScopeDueStore,
  index: ScopeDueIndex,
  ref: ScopeDueRef,
  oldestAt: number | null,
  opts?: { now?: () => number; force?: boolean; timeoutMs?: number; decidedAt?: number; decidedOldestAt?: number; uncounted?: boolean },
): Promise<'unchanged' | 'noted' | 'cleared' | 'stale' | 'refused'> {
  const now = opts?.now ?? Date.now;
  const timeoutMs = opts?.timeoutMs ?? SCOPE_DUE_NOTE_TIMEOUT_MS;
  const run = async (): Promise<'unchanged' | 'noted' | 'cleared' | 'stale' | 'refused'> => {
    const kept = await store.get<Noted>(SCOPE_DUE_NOTED_KEY);
    const same = oldestAt === null ? kept === undefined : kept?.oldestAt === oldestAt && kept.script === ref.script;
    if (same && opts?.force !== true) return 'unchanged';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await Promise.race([
      opts?.decidedAt !== undefined && opts.decidedOldestAt !== undefined && oldestAt === null
        ? index.noteScope(ref, opts.decidedAt, null, opts.decidedOldestAt, opts.uncounted)
        : index.noteScope(ref, opts?.decidedAt ?? now(), oldestAt, undefined, opts?.uncounted),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the index did not answer within ${timeoutMs} ms`)), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (answer === 'refused') {
      // A forced note can be what is remembered already. Not remembered either: the next drain sends it again.
      if (same && oldestAt !== null) await store.delete(SCOPE_DUE_NOTED_KEY);
      return 'refused';
    }
    if (answer === 'stale') {
      if (opts?.decidedAt !== undefined) return 'stale';
      await store.delete(SCOPE_DUE_NOTED_KEY);
      return 'stale';
    }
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
  /** The stamp of the note the row holds, which a clear decided from this read carries. */
  stamp?: number;
}

/** What the pass's walk found in one scope of a selected app. */
export interface ScopeDueWalked {
  tenantId: string;
  script: string;
  /** {@link PlatformDrainReport.oldestListedAt}: the oldest intent pending when the walk listed it. */
  oldestListedAt?: string;
  /** {@link scopeDueOf} the walk's drain. */
  due: ScopeDue;
  /**
   * What the pass's K-69 check found in the scope, where it ran (`holdFrom` with the scope's wake read):
   * `unwoken`, an intent its own wake has not asked about since it was requested, or never asked at all;
   * `woke`, its wake asked and an intent older than the grace is still pending. Absent: no check ran.
   */
  wake?: 'unwoken' | 'woke';
}

/** Why the walk found an overdue intent in a scope the index did not list. */
export type IntentDrainNetMissedWhy = 'unwoken' | 'woke' | 'unchecked';

/** One scope a comparison found missed, for the evidence the index keeps. */
export interface IntentDrainNetMissed {
  tenantId: string;
  scopeId: string;
  /** Epoch ms of the oldest intent the walk listed there. */
  oldestAt: number;
  /**
   * `unwoken`: the scope's own wake had not asked since the intent was requested, so it noted nothing (a
   * lost alarm, or a version that does not wake itself). `woke`: it asked, and still no row was listed (the
   * note was lost, or was not sent). `unchecked`: the pass ran no wake check, so it cannot tell.
   */
  why: IntentDrainNetMissedWhy;
}

/** The pass's check of one drain's report, as {@link ScopeDueWalked.wake}. */
export function walkedWakeOf(report: { unwoken?: number; overdue?: number }): ScopeDueWalked['wake'] {
  if ((report.unwoken ?? 0) > 0) return 'unwoken';
  if ((report.overdue ?? 0) > 0) return 'woke';
  return undefined;
}

/** The most scopes a comparison line names, of each kind. */
export const INTENT_DRAIN_NET_NAMED = 10;

export interface IntentDrainNetComparison {
  /** The `intent-drain-net` log line. */
  line: {
    mode: 'compare' | 'on';
    /** Overdue rows read, oldest first. */
    rows: number;
    /** The read stopped at its cap: more rows were overdue than it took. */
    capped: boolean;
    /** Selected scopes the walk woke this pass. */
    woke: number;
    /** Selected scopes where the walk found an intent older than the grace that no row read named: what an index-driven net would have left. */
    missed: number;
    missedScopes: string[];
    /** `missed` by {@link IntentDrainNetMissed.why}; each zero is written, so a line always carries all three. */
    missedWhy: Record<IntentDrainNetMissedWhy, number>;
    /** Like `missed`, but newer than the last row a capped read took, so the cap may be why. */
    beyondCap: number;
    /** Rows of scopes the walk found with nothing pending: an index-driven net would have woken them for nothing once. */
    staleRows: number;
    /** Rows of scopes the walk reached whose note it would change (another oldest time, or another script). */
    outdated: number;
    /** Rows of scopes the walk did not reach: their records are read, and a scope gone, not active or no longer selected has its row dropped. */
    unreached: number;
  };
  /** Notes to hand to the drain objects of the scopes the walk reached, as the drain an index-driven net asks for would. */
  forward: { ref: ScopeDueRef; oldestAt: number | null }[];
  /** Rows whose scope the walk did not reach, for the reader to check against the directory. */
  check: ScopeDueRow[];
  /** The first {@link INTENT_DRAIN_NET_NAMED} of `missed`, with their tenants and reasons. */
  missed: IntentDrainNetMissed[];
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
  /** `on`: the walk drained only the scopes the rows name, for the apps it names. `compare` unless said. */
  mode?: 'compare' | 'on';
}): IntentDrainNetComparison {
  const indexed = new Set(input.rows.map((r) => r.scopeId));
  const lastRowAt = input.rows.at(-1)?.oldestAt;
  const line: IntentDrainNetComparison['line'] = {
    mode: input.mode ?? 'compare', rows: input.rows.length, capped: input.capped, woke: input.walk.size,
    missed: 0, missedScopes: [], missedWhy: { unwoken: 0, woke: 0, unchecked: 0 }, beyondCap: 0, staleRows: 0, outdated: 0, unreached: 0,
  };
  const forward: IntentDrainNetComparison['forward'] = [];
  const check: ScopeDueRow[] = [];
  const missed: IntentDrainNetMissed[] = [];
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
    // With no check the wake reads nothing: a check that ran and found neither is a scope whose intent
    // is past the grace and was not counted as either, which reads as unchecked too.
    const why: IntentDrainNetMissedWhy = seen.wake ?? 'unchecked';
    line.missedWhy[why] += 1;
    if (line.missedScopes.length < INTENT_DRAIN_NET_NAMED) {
      line.missedScopes.push(scopeId);
      missed.push({ tenantId: seen.tenantId, scopeId, oldestAt: at, why });
    }
  }
  return { line, forward, check, missed };
}
