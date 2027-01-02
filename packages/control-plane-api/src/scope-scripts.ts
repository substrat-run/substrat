import type { AdminAction, AdminLogEntry, PlatformActorId, Scope, ScopeId, Vertical } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { CARRIED_AWAY_KEY, isLiveCopyState, metaValueIn, type HostAdmin, type ScopeScriptCopy } from '@substrat-run/kernel';
import { holdsToHandOut, NoAnswerInTime, withinMs } from './left-copy.js';
import { unrecordedMovesRefusal } from './moved-from-scripts.js';
import { firstServedAt, OTHER_SCRIPT_DEADLINE_MS, sixAtOnce, type OwnScript, type ScriptsInParts } from './other-scripts.js';
import { CLASS_MOVE_MARK_PREFIX, landedByLedger, listingOnce, mayPredateServing, noLongerThere, wipedByLedger, type ScopeCopyCleanup } from './scope-copy-cleanup.js';
import { isRouteMiss, isScopeNotHeld, type VerticalClient } from './vertical-client.js';

type Retry = <T>(fn: () => Promise<T>) => Promise<T>;
const once: Retry = (fn) => fn();

/** What the scripts of an app are asked with: no request, so the alarm asks as a route does. */
export interface ScopeScriptDeps {
  admin: HostAdmin;
  actor: PlatformActorId;
  /** Absent where no script is reached by name. */
  resolveRef?: ScopeCopyCleanup['resolveRef'];
  listScripts?: ScopeCopyCleanup['listScripts'];
  /** How long one of these scripts has for a call: `OTHER_SCRIPT_DEADLINE_MS` unless a test needs less. */
  deadlineMs?: number;
}

/** What is known of where a scope's stores are. */
export interface KnownCopies {
  /** The script it runs on, null with none on record. */
  route: string | null;
  copies: readonly ScopeScriptCopy[];
  /** The script its app was resolved to, where one was. */
  own?: string;
  /** Takes of the versions' own scripts what one try asks, and says how many are left (`ScriptsInParts.left`). */
  part?: ScriptsInParts;
}

/** The `to` of a `carried_away` mark's stored value, or null where it names none. */
export function carriedAwayTo(mark: string | null): string | null {
  try {
    const to = mark === null ? null : (JSON.parse(mark) as { to?: unknown }).to;
    return typeof to === 'string' ? to : null;
  } catch {
    return null;
  }
}

/**
 * A script of the app that may hold a store of the scope, with nothing on record to say so, and what it did instead of
 * answering. Nothing else names it to staff, so the owed row, its alert and the log do. The words are the platform's own.
 */
export class OtherScriptSilent extends ControlPlaneError {
  constructor(readonly ref: string, status: number, readonly why: string, /** No retry changes it. */ readonly lasting = false) {
    super(status, `script '${ref}', which may hold some of the app's data, ${why}`);
  }
}

/** What is asked of such a script, with where each call takes its deadline. `signInRecords` has one of its own. */
const TIMED: Readonly<Record<string, number | undefined>> = {
  listScopeTables: 1, readScopeTable: 2, readTombstoneTable: 2, queryScope: 2, redactSubject: 2, deleteScope: 1, signInRecords: undefined,
};

/**
 * `script`, each of whose calls is ended after `ms`. One that never answers is then silent, as one that fails is, and
 * every later call fails at once: a script that hangs costs its run one wait.
 */
export function inTime(ref: string, script: VerticalClient, ms: number): VerticalClient {
  let hung = false;
  return new Proxy(script, {
    get(target, name) {
      const ask: unknown = Reflect.get(target, name, target);
      if (typeof ask !== 'function') return ask;
      if (typeof name !== 'string' || !(name in TIMED)) return ask.bind(target) as unknown;
      return async (...args: unknown[]) => {
        const silent = () => new OtherScriptSilent(ref, 504, 'gave no answer in time');
        if (hung) throw silent();
        const at = TIMED[name];
        if (at !== undefined) args[at] = { deadlineMs: ms };
        try {
          return await withinMs(ms, async () => ask.apply(target, args) as unknown);
        } catch (e) {
          // The call's own deadline, which ends the request, answers 504.
          if (!(e instanceof NoAnswerInTime) && !(e instanceof ControlPlaneError && e.status === 504)) throw e;
          hung = true;
          throw silent();
        }
      };
    },
  });
}

/** The script each failure came from, where several are asked at once. */
const failedAt = new WeakMap<object, string>();
/** The script `e` came from: one that was asked under {@link asking}. */
export const scriptOf = (e: unknown): string | undefined =>
  e instanceof OtherScriptSilent ? e.ref : typeof e === 'object' && e !== null ? failedAt.get(e) : undefined;
/** `ask`, whose failure then names `ref` (`scriptOf`). */
export async function asking<T>(ref: string, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (e) {
    if (typeof e === 'object' && e !== null && !failedAt.has(e)) failedAt.set(e, ref);
    throw e;
  }
}

/**
 * The scripts besides the one a scope runs on, or its app resolves to, that may keep a store of it with nothing on
 * record to say so. What has to reach every store of the scope asks these as well: those of the earlier majors the app
 * still serves (K-65), and the own script of each version its app resolved to since the scope was made (`ownScriptsSince`).
 * `known` is the script on record, the scope's copy ledger, and the script the app was resolved to where one was. A
 * script the ledger names is not answered: a live entry is asked as a copy is, and one whose copy was wiped
 * (`wipedByLedger`) holds nothing.
 * One from before moves were recorded is asked for in the own script of each version it may have run in by a bind, a fork too
 * (`scriptsBoundTo`), and so is one put on its script after it was made.
 * `part` takes of the versions' own scripts what one try asks.
 * One read of the registry, and up to three more for the versions' own scripts. Those are not asked about for a scope
 * of an app with one major that was pinned to its serving script when it was made (`mayPredateServing`), which one read
 * of its admin log says (`putOnScriptLater`).
 * Ask it after the app's own deployment is resolved: a major served in between is then in the one or the other.
 * Refuses where it cannot answer for all of them. A record that holds none reads back absent, so an empty list is one
 * that could not be read (`earlierMajorsOf`), which is not "none".
 */
export async function earlierMajorScriptsOf(
  { admin, actor, resolveRef, deadlineMs = OTHER_SCRIPT_DEADLINE_MS }: ScopeScriptDeps, scope: Scope, { route, copies, own, part }: KnownCopies = { route: null, copies: [] },
): Promise<Map<string, VerticalClient>> {
  const scripts = new Map<string, VerticalClient>();
  if (!scope.vertical) return scripts;
  const apps = await admin.listVerticals(actor);
  const registered = (slug: string) => apps.find((a) => a.slug === slug);
  // A bare name may be registered under its team's prefix (`registeredSlugOf`). A read of the team that fails is thrown.
  const app = registered(scope.vertical) ?? (scope.vertical.includes('/') ? undefined
    : registered(`${(await admin.getTenant(actor, scope.tenantId))?.slug}/${scope.vertical}`));
  if (!app) return scripts;
  if (app.earlierMajors?.length === 0) throw new ControlPlaneError(503, `the earlier majors '${app.slug}' serves could not be read`);
  const refs = new Set((app.earlierMajors ?? []).map((major) => major.ref));
  let resolved = own ?? app.servingRef;
  const unrecorded = unrecordedMovesRefusal(scope.createdAt) !== null;
  const later = route !== null && (await putOnScriptLater(admin, actor, scope));
  // One put on its script later may have run in a version's own by a bind as well: a child follows its parent there.
  const bound = await scriptsBoundTo(admin, actor, scope, unrecorded || later ? await rowsOfScope(admin, actor, scope, ROUTE_ACTIONS) : []);
  const whole = !unrecorded || bound.whole;
  const versions = route === null || refs.size > 0 || !whole || later || mayPredateServing(scope, copies, app.servingRef)
    ? await ownScriptsSince(admin, actor, app, scope.createdAt, !whole) : { scripts: [], prod: null };
  resolved ??= versions.prod;
  const asked = new Set(versions.scripts.map((own) => own.ref));
  const owns = [...versions.scripts, ...bound.scripts.filter((own) => !asked.has(own.ref))];
  for (const ref of part?.take(owns) ?? owns.map((own) => own.ref)) refs.add(ref);
  // With no script on record the one the app resolves to is asked as its own, and with another on record nothing else
  // names it. A fork never ran where its app is served unless its ledger says so.
  if (route !== null && !scope.forkedFrom && app.servingRef) refs.add(app.servingRef);
  for (const copy of copies) if (landedByLedger(copies, copy.scriptRef)) refs.add(copy.scriptRef);
  refs.delete(route ?? resolved ?? '');
  for (const copy of copies) if (isLiveCopyState(copy.state) || wipedByLedger(copies, copy.scriptRef)) refs.delete(copy.scriptRef);
  for (const ref of refs) {
    const script = await resolveRef?.(ref, { tenantId: scope.tenantId, id: scope.id });
    if (!script) throw new OtherScriptSilent(ref, 502, 'cannot be reached');
    scripts.set(ref, inTime(ref, script, deadlineMs));
  }
  return scripts;
}

/**
 * The own script of each version of `app` that was prod at `since` or after, and before the app was first served in
 * place: until then its name resolved to that script. None where it was served in place by `since`. Where no record shows
 * when that was (`firstServedAt`), or with `all`, every version since is answered. One whose script the retention removed is not.
 * `prod` is the script of the one that is prod now, for an app that is not served in place.
 */
export async function ownScriptsSince(admin: HostAdmin, actor: PlatformActorId, app: Vertical, since: string, all = false): Promise<{ scripts: OwnScript[]; prod: string | null }> {
  const served = all ? null : await firstServedAt(admin, actor, app);
  if (served !== null && served < since) return { scripts: [], prod: null };
  const moves = (await admin.listStoredChannelHistory(actor, app.slug)).filter((move) => move.channel === 'prod')
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const first = Math.max(0, moves.findLastIndex((move) => move.at <= since));
  // By version, its last move. Older than the history itself: what prod was before its first row, and what is served
  // now, are named elsewhere, and come before every move.
  const last = new Map<string, string>();
  if (served === null && app.servingVersionId) last.set(app.servingVersionId, '0');
  const before = moves[first] && moves[first].at > since ? moves[first].fromVersionId : null;
  if (before) last.set(before, '00');
  for (const move of moves.slice(first)) if (served === null || move.at <= served) last.set(move.versionId, move.id);
  const versions = await admin.listVersions(actor, app.slug);
  return {
    scripts: versions.flatMap((v) => (v.deploymentRef && !v.bundlePrunedAt && last.has(v.id) ? [{ ref: v.deploymentRef, move: last.get(v.id)! }] : [])),
    prod: versions.find((v) => v.id === moves.at(-1)?.versionId)?.deploymentRef ?? null,
  };
}

/** Admin log rows read at a time. */
const ROUTES_PAGE = 200;
/** The rows that say a scope was made. */
export const MADE_ACTIONS: AdminAction[] = ['provisionScope', 'importScope'];
/** Those, and the rows that say the version or the script it ran on changed. */
const ROUTE_ACTIONS: AdminAction[] = [...MADE_ACTIONS, 'bindScopeVersion', 'setScopeServingRef'];

/** What a row says of the script and the version a scope ran on. */
type Said = { versionId?: string; vertical?: string; servingRef?: string | null };
const onRecord = (said: unknown) => (said as Said | null)?.servingRef ?? null;
export const isMadeRow = (row: AdminLogEntry) => MADE_ACTIONS.includes(row.action);
const saysMade = (rows: readonly AdminLogEntry[]) => rows.some(isMadeRow);

/** The admin log did not say how an install came to its script. Not known is not "nowhere else", and a later try may be told. */
export class InstallLogUnread extends ControlPlaneError {
  constructor(scopeId: ScopeId, cause: unknown) {
    super(503, `the log that says which scripts scope ${scopeId} ran in could not be read: try again later`);
    this.cause = cause;
  }
}

/**
 * Every row of a scope's admin log of these actions, oldest first, with each change already made (`AuditLogFilter.level`).
 * Refuses where the log cannot be read (`InstallLogUnread`).
 */
export async function rowsOfScope(admin: HostAdmin, actor: PlatformActorId, scope: Scope, action: AdminAction[]): Promise<AdminLogEntry[]> {
  const rows: AdminLogEntry[] = [];
  for (let read = ROUTES_PAGE; read === ROUTES_PAGE;) {
    const cursor = rows.at(-1)?.id;
    const page = await admin.auditLog(actor, { tenantId: scope.tenantId, scopeId: scope.id, action, limit: ROUTES_PAGE, level: true, ...(cursor ? { cursor } : {}) })
      .catch((e: unknown) => { throw new InstallLogUnread(scope.id, e); });
    rows.push(...page);
    read = page.length;
  }
  return rows;
}

/**
 * Whether a scope with a script on record was put on it after it was made, and with none on record until then: it may
 * have been seated where its app's name led before. A change from another script is the copy ledger's to say. So is a
 * fork's, which is put on its script once it is made. A log that no longer shows that the scope was made does not say it
 * was made there.
 */
async function putOnScriptLater(admin: HostAdmin, actor: PlatformActorId, scope: Scope): Promise<boolean> {
  if (scope.forkedFrom) return false;
  const rows = await rowsOfScope(admin, actor, scope, [...MADE_ACTIONS, 'setScopeServingRef']);
  return !saysMade(rows) || rows.some((row) => row.action === 'setScopeServingRef' && onRecord(row.before) === null && onRecord(row.after) !== null);
}

/**
 * The own script of each version `scope` may have run in by a bind, as the admin log says: of each it was bound to while
 * no other script was on record for it. A promote binds a scope to the next version too, and leaves it in the script it
 * serves it from. Each row that changes the script says what it was before, so the rows are followed from the first, and
 * where they do not fit together, or do not end at the script on record, every version in them is answered. One whose
 * script the retention removed is not. Not `whole` where the log no longer shows that the scope was made. `rows`: those of `ROUTE_ACTIONS`.
 */
async function scriptsBoundTo(admin: HostAdmin, actor: PlatformActorId, scope: Scope, rows: readonly AdminLogEntry[]): Promise<{ scripts: OwnScript[]; whole: boolean }> {
  const whole = saysMade(rows);
  const changes = (row: AdminLogEntry) => 'servingRef' in ((row.after ?? {}) as Said);
  const firstChange = rows.find(changes);
  let on = firstChange ? onRecord(firstChange.before) : scope.servingRef ?? null;
  let fits = whole;
  let bound: [string, string] | undefined;
  const all: [string, string, string][] = [];
  const ran: [string, string, string][] = [];
  for (const row of rows) {
    if (changes(row)) {
      fits &&= onRecord(row.before) === on;
      on = onRecord(row.after);
    }
    const { versionId, vertical } = (row.after ?? {}) as Said;
    if (row.action === 'bindScopeVersion' && versionId && vertical) {
      bound = [vertical, versionId];
      all.push([...bound, row.id]);
    }
    if (on === null && bound) ran.push([...bound, row.id]);
  }
  fits &&= on === (scope.servingRef ?? null);
  const last = new Map<string, Map<string, string>>();
  for (const [vertical, versionId, at] of fits ? ran : all) last.set(vertical, (last.get(vertical) ?? new Map<string, string>()).set(versionId, at));
  const scripts: OwnScript[] = [];
  for (const [vertical, versions] of last) {
    for (const v of await admin.listVersions(actor, vertical)) {
      if (v.deploymentRef && !v.bundlePrunedAt && versions.has(v.id)) scripts.push({ ref: v.deploymentRef, move: versions.get(v.id)! });
    }
  }
  return { scripts, whole };
}

/**
 * Whether a script of `scripts` that failed is gone from the namespace, and took what it held with it, as the copy
 * sweep judges a script the ledger names (`noLongerThere`). Nothing takes a script off the app's record for it.
 * `found` is filled with each one that is.
 */
export function goneFrom({ listScripts }: Pick<ScopeScriptDeps, 'listScripts'>, scripts: ReadonlyMap<string, unknown>, found?: Set<string>): (ref: string, e: unknown) => Promise<boolean> {
  const listing = listingOnce({ listScripts });
  return async (ref, e) => {
    if (!scripts.has(ref) || !(await noLongerThere(listing, ref, e))) return false;
    found?.add(ref);
    return true;
  };
}

/**
 * How many of an app's other scripts one run asks for its reaps: each is up to seven calls where it
 * holds a store and sign-in records, more where a script holds nothing but over 100 of the platform's own request rows
 * (up to 16). At seven that is 7,000 before the directory's, and a Worker invocation may make 10,000 for everything it
 * does. A reap keeps no place for a next one to go on from.
 */
export const REAP_SCRIPTS_PER_RUN = 1_000;

/** A scope has more scripts to ask than are left of a run. */
export class TooManyScripts extends ControlPlaneError {
  constructor(readonly scopeId: ScopeId, readonly count: number, readonly most: number, /** With those of the scopes that go with it. */ readonly together = count) {
    super(409, `scope ${scopeId} may have data in ${count} scripts of its app${together > count ? `, and with those of the installs to be reaped with it that is ${together}` : ''}, more than ` +
      `the ${most} asked in one go: nothing of it was removed. ` +
      (together > count ? 'Archive and reap the installs one at a time first' : "Ask staff to remove scripts of the app's old versions first"));
  }
}

/** What the reaps of one request ask of the scripts nothing on record names. */
export class ReapRun {
  private asked = 0;

  constructor(private readonly most = REAP_SCRIPTS_PER_RUN) {}

  /** Counts the scripts of a scope before the first is asked. */
  take(scopeId: ScopeId, scripts: number): void {
    this.asked += scripts;
    if (this.asked > this.most) throw new TooManyScripts(scopeId, scripts, this.most, this.asked);
  }
}

type Asked = Pick<VerticalClient, 'listScopeTables' | 'readScopeTable' | 'readTombstoneTable' | 'queryScope'>;

/** `script`, asked only once for a store it says it does not hold: a reap looks before its copy and again before its wipe. */
export function askedOnceFor(said: Map<string, unknown>, ref: string | undefined, script: VerticalClient): Asked {
  return {
    readScopeTable: (...args) => script.readScopeTable(...args),
    queryScope: (...args) => script.queryScope(...args),
    readTombstoneTable: (...args) => script.readTombstoneTable(...args),
    listScopeTables: async (scopeId) => {
      const key = `${scopeId} ${ref}`;
      if (said.has(key)) throw said.get(key);
      try {
        return await script.listScopeTables(scopeId);
      } catch (e) {
        if (ref && isScopeNotHeld(e, scopeId)) said.set(key, e);
        throw e;
      }
    },
  };
}

/**
 * Whether a script has a store of the scope, asked before a delete is sent there: a delete leaves a mark of its own, so
 * one sent where the scope never was makes a store of it. Not whether that holds something a copy is owed of
 * (`otherScriptHoldingRows`): a store that only woke, or that keeps only the mark of a move, is a store. `movedTo`: the
 * script its data went to. A script from before the question is sent the delete, whose own answer then tells. Any other
 * failure to answer is thrown, never read as nothing.
 */
export async function storeIn(script: Pick<Asked, 'listScopeTables' | 'readTombstoneTable'>, scopeId: ScopeId, retry: Retry = once): Promise<{ held: boolean; movedTo?: string }> {
  try {
    await retry(() => script.listScopeTables(scopeId));
    return { held: true };
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 501 || isRouteMiss(e))) return { held: true };
    if (!isScopeNotHeld(e, scopeId)) throw e;
  }
  const { marked, movedTo } = await carriedAwayIn(script, scopeId, retry);
  return { held: marked, ...(movedTo ? { movedTo } : {}) };
}

/** Whether a script's store says it was wiped once its data had gone elsewhere, and the script that took it. */
export async function carriedAwayIn(script: Pick<Asked, 'readTombstoneTable'>, scopeId: ScopeId, retry: Retry = once): Promise<{ marked: boolean; movedTo?: string }> {
  let mark: string | null;
  try {
    const page = await retry(() => script.readTombstoneTable(scopeId, { table: '_substrat_meta', limit: 100, offset: 0 }));
    mark = metaValueIn(page.rows, page.columns, CARRIED_AWAY_KEY);
  } catch (e) {
    // A store deleted a moment ago has no such table until its object starts again.
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) return { marked: false };
    throw e;
  }
  const to = carriedAwayTo(mark);
  if (!to || to.startsWith(CLASS_MOVE_MARK_PREFIX)) return { marked: mark !== null };
  // The mark is read from the app's store, so only what can be a script's name is asked for, or repeated.
  if (!/^[a-z0-9_-]{1,255}$/i.test(to)) throw new ControlPlaneError(409, `a store of scope ${scopeId} says its data went to something that is no script's name`);
  return { marked: true, movedTo: to };
}

/**
 * The first of `scripts` that holds something of the scope a copy of another script lacks (`holdsToHandOut`). One that is
 * `gone` holds nothing. A failure to answer is thrown and names its script (`scriptOf`).
 */
export async function otherScriptHoldingRows(
  scripts: Iterable<readonly [string, Pick<Asked, 'listScopeTables' | 'readScopeTable' | 'queryScope'>]>, scopeId: ScopeId,
  gone: (ref: string, e: unknown) => Promise<boolean>, retry: Retry = once,
): Promise<string | undefined> {
  const holding: string[] = [];
  const all = [...scripts];
  await sixAtOnce(all, ([ref, script]) => asking(ref, async () => {
    if (holding.length > 0) return;
    try {
      if (await holdsToHandOut(script, scopeId, retry)) holding.push(ref);
    } catch (e) {
      if (!(await gone(ref, e))) throw e;
    }
  }));
  return all.find(([ref]) => holding.includes(ref))?.[0];
}
