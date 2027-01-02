import { namesSpineTable, type PlatformActorId, type Scope } from '@substrat-run/contracts';
import { VIRTUAL_TABLE_SHADOW_SUFFIXES, isPrimaryScope, type HostAdmin, type LoadMarker, type ScopeCopyRole } from '@substrat-run/kernel';
import { listAllScopeScriptCopies } from './scope-copy-cleanup.js';
import { holdsData } from './scope-held.js';
import { accountedFor, heldInFacet, leftWithoutData } from './scope-move-seal.js';
import { onlyInKeptCopy, recordsRefuseAMove, scriptKeepsNoSignInStore, signInRecordsIn, signsInAnyone } from './sign-in-move.js';
import type { SignInRecords } from './sign-in-records.js';
import { isScopeNotHeld, type VerticalClient } from './vertical-client.js';

/**
 * The time one call of a discard is given. A mark allows `UNDER_MARK_MS` in all, so what comes before the wipe may take
 * 40 s. Records there is no time left for stay, and are let go by the next discard.
 */
export const LEFT_COPY_CALL_DEADLINE_MS = 30_000;

/** The platform cannot tell rows a migration put in from those people did, so whoever confirms has to look. */
const COMPARE = 'Compare the two counts, tables and servedTables, before you confirm. Rows that a migration puts in count as the app\'s own, ' +
  'so a served store that is new and otherwise empty is not refused: if it holds less than you expect, this copy may be the only one';

type Retry = <T>(fn: () => Promise<T>) => Promise<T>;
export interface TableCount { name: string; rows: number }

/** The marker of the scope's own store, and the digest of its sign-in records there: null where there are none. */
export interface LeftMarker extends LoadMarker { signInRecords: string | null }

/** What a person is shown of a copy no move on record left, before they let it go. Counts, never contents. */
export interface LeftCopy {
  /** What the discard sends back, and both stores are held to. Null where the script cannot give all of it. */
  marker: LeftMarker | null;
  /** What a discard takes. Data a move can replace by itself is not in it, and stays. */
  discards: ('data' | 'sign-in-records')[];
  tables: TableCount[];
  /** The same of the store the scope is served from, to compare; null where it could not say. */
  servedTables: TableCount[] | null;
  /** What the counts are shown for, in words. */
  compare: string;
  /** The ledger's entries that name the script. */
  entries: { moveId: string; state: string; role: ScopeCopyRole | null }[];
}

const countsIn = async (holder: Pick<VerticalClient, 'listScopeTables'>, scope: Scope, retry: Retry): Promise<TableCount[]> => {
  try {
    return (await retry(() => holder.listScopeTables(scope.id))).map((t) => ({ name: t.name, rows: t.rowCount }));
  } catch (e) {
    if (isScopeNotHeld(e, scope.id)) return [];
    throw e;
  }
};

/** What a virtual table's module keeps whatever it was created with; the others depend on its options. */
const OPTIONAL_SHADOWS = new Set(['content', 'docsize', 'stat']);

/**
 * Whether a store holds rows of the app's own modules. Not `holdsData`, which the movers ask: the platform's rows count
 * there, and a store with nothing else is the one beside which a copy may be the only data. The tables SQLite keeps
 * behind a text index do not count either: an empty index has rows in them. `virtual`: the names of the store's virtual
 * tables, lower case, where they are known; without them such a table is told by its name alone.
 */
export function holdsOwnRows(tables: readonly TableCount[], virtual?: ReadonlySet<string>): boolean {
  const names = new Set(tables.map((t) => t.name.toLowerCase()));
  const behindAnIndex = (name: string) =>
    Object.values(VIRTUAL_TABLE_SHADOW_SUFFIXES).some((suffixes) => suffixes.some((suffix) => {
      if (!name.endsWith(`_${suffix}`)) return false;
      const index = name.slice(0, -suffix.length - 1);
      return names.has(index) && (virtual?.has(index) ?? true) && suffixes.every((s) => OPTIONAL_SHADOWS.has(s) || names.has(`${index}_${s}`));
    }));
  return tables.some((t) => t.rows > 0 && !namesSpineTable(t.name) && !behindAnIndex(t.name.toLowerCase()));
}

const VIRTUAL_TABLES = "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'";

/**
 * {@link holdsOwnRows} of what `holder` holds of the scope, asked now. Where the only rows are in tables named as those
 * behind a text index, the store's schema says whether they are. A store that answers that it does not hold it has none;
 * any other failure is thrown.
 */
export const storeHoldsOwnRows = async (holder: Pick<VerticalClient, 'listScopeTables' | 'queryScope'>, scope: Scope, retry: Retry): Promise<boolean> => {
  const tables = await countsIn(holder, scope, retry);
  if (holdsOwnRows(tables)) return true;
  if (!tables.some((t) => t.rows > 0 && !namesSpineTable(t.name))) return false;
  const { columns, rows } = await retry(() => holder.queryScope(scope.id, { sql: VIRTUAL_TABLES }));
  const name = columns.indexOf('name');
  return holdsOwnRows(tables, new Set(rows.map((row) => String(row[name]).toLowerCase())));
};

type Copies = Awaited<ReturnType<typeof listAllScopeScriptCopies>>;

/**
 * Whether a copy its store marked as kept is one no move on record left: a write between this door's look and its wipe
 * makes the store mark it so. It stays this door's. One a clean-up kept has an entry that says so, or a move that landed.
 */
export async function keptOutsideAMove({ admin, actor }: { admin: HostAdmin; actor: PlatformActorId }, scope: Scope, script: string, holder: VerticalClient): Promise<boolean> {
  const copies: Copies = await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id);
  return !copies.some((c) => c.scriptRef === script && c.state === 'kept') && !accountedFor(copies, script, await holder.loadMarker(scope.id));
}

/** The scope's sign-in records in a script: null where it keeps none, `not-known` where it does not say. */
const recordsAt = async (
  { admin, actor, retry }: { admin: HostAdmin; actor: PlatformActorId; retry: Retry }, scope: Scope, script: string, client: VerticalClient,
): Promise<SignInRecords | null | 'not-known'> => {
  try {
    const held = await retry(() => signInRecordsIn(client, scope.tenantId, scope.id));
    if (held) return held.empty ? null : held;
    // No answer of ours: one that keeps none, or one built before the question, which may have some.
    return (await scriptKeepsNoSignInStore(admin, actor, scope, script)) ? null : 'not-known';
  } catch {
    return 'not-known';
  }
};

export interface LeftAnswer {
  left: LeftCopy | null;
  refusal: string | null;
  signInRecords: 'go-with-the-copy' | 'none' | 'not-known';
  /** The records themselves, for the discard. Never in an answer: they name people. */
  records: SignInRecords | null;
}

/**
 * What a script holds of a scope that a move onto it refuses, its data (`TargetHoldsData`) or its sign-in records
 * (`recordsRefuseAMove`), and why that may not be let go, if it may not. `left` is null where there is nothing of the
 * kind. Only ever for a person who asks: no move, promote or sweep lets a copy go by this.
 */
export async function leftCopyIn(
  deps: { admin: HostAdmin; actor: PlatformActorId; retry: Retry },
  scope: Scope, script: string, route: string | null, holder: VerticalClient, served: () => Promise<VerticalClient>,
): Promise<LeftAnswer> {
  const { admin, actor, retry } = deps;
  const nothing = (refusal: string, signInRecords: LeftAnswer['signInRecords'] = 'none'): LeftAnswer => ({ left: null, refusal, signInRecords, records: null });
  if (route === null) return nothing(`the platform has no record of the script scope ${scope.id} runs on, so its only data may be in '${script}'`, 'not-known');
  if (route === script) return nothing(`scope ${scope.id} is served from '${script}'`, 'not-known');
  // A move onto it is refused for this too, and what the script shows of the scope is not what it keeps.
  try {
    if (await heldInFacet(holder, scope.id, retry)) {
      return nothing(`'${script}' keeps the scope in a facet, and the version it runs does not serve it from there: serve a version with the supervisor class there, then look again`, 'not-known');
    }
  } catch (e) {
    return nothing(`'${script}' could not say whether a facet holds scope ${scope.id} there (${e instanceof Error ? e.message : String(e)}): look again`, 'not-known');
  }
  // Before the tables, so that a write between the two is after the marker.
  const at = await retry(() => holder.loadMarker(scope.id));
  const tables = await countsIn(holder, scope, retry);
  const held = await recordsAt(deps, scope, script, holder);
  const records = held === 'not-known' ? null : held;
  const signInRecords = held === 'not-known' ? held : held ? 'go-with-the-copy' : 'none';
  const copies = await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id);
  let servedTables: TableCount[] | null = null;
  let servedRecords: Awaited<ReturnType<typeof recordsAt>> = 'not-known';
  try {
    const live = await served();
    servedRecords = await recordsAt(deps, scope, route, live);
    servedTables = await countsIn(live, scope, retry);
  } catch {
    // Refused below, and shown as not known.
  }
  const servedHeld = servedRecords === 'not-known' ? null : servedRecords;
  const data = holdsData(tables) && !accountedFor(copies, script, at);
  // A preview's or a fork's own never go along with a move, so none is refused for them.
  const primary = isPrimaryScope(scope);
  const recordsRefuse = records !== null && primary && (await recordsRefuseAMove({ admin, actor, tenantId: scope.tenantId, scopeId: scope.id, to: script }, records, servedHeld));
  const silent = `'${script}' does not say whether sign-in records of scope ${scope.id} are there. If it does not when asked again: push the app again, ` +
    'built with a current kernel, and move the scope onto that version';
  if (!data && !recordsRefuse) {
    // A move refuses this one too (`refuseOverChangedCopy`): it is marked as kept once no request comes here by an earlier route.
    if (at !== 'unfenced' && copies.some((c) => c.scriptRef === script && c.role === 'source' && c.state === 'eligible'
      && c.loadStamp !== null && c.loadStamp === at.loadStamp && c.revision !== at.revision)) {
      return nothing(`the copy of scope ${scope.id} in '${script}' changed after the scope was moved off it, and is not marked as kept yet: it can be resolved in some minutes`, signInRecords);
    }
    return nothing(held === 'not-known' ? silent : `'${script}' holds nothing of scope ${scope.id} that has to be resolved: a move onto it goes through`, signInRecords);
  }
  const named = copies.filter((c) => c.scriptRef === script);
  // With no data to let go, the served store's own rows say where the scope lives, and someone has to sign in there.
  const recordsProven = records === null || !primary || (!onlyInKeptCopy(records, servedHeld) && (data || signsInAnyone(servedHeld)));
  // Left behind on purpose, by an install that had not come up: it need not come up first, nor the served store hold
  // anything, for that copy to go.
  const givenUp = leftWithoutData(copies, script, at);
  const refusal =
    scope.status === 'provisioning' && !givenUp ? `scope ${scope.id} has not come up yet`
    : named.some((c) => c.state === 'pending') ? `a move of scope ${scope.id} that has not ended names '${script}'`
    : at === 'unfenced' ? `'${script}' keeps no marker of what it holds, so nothing there can be held to what you were shown: push the app again, built with a current kernel, and move the scope onto that version`
    : held === 'not-known' ? silent
    : servedTables === null ? `'${route}', which scope ${scope.id} is served from, could not say what it holds`
    : !givenUp && !holdsOwnRows(servedTables) ? `'${route}', which scope ${scope.id} is served from, holds no rows of the app's own, at most the platform's, so the copy in '${script}' may be the only one`
    : records && primary && servedRecords === 'not-known' ? `'${route}', which scope ${scope.id} is served from, could not say which sign-in records it holds`
    : !givenUp && !recordsProven ? `the script scope ${scope.id} runs on ('${route}') holds no sign-in records of the people who sign in to it, and '${script}' does`
    : null;
  return {
    left: {
      marker: at === 'unfenced' || held === 'not-known' ? null : { loadStamp: at.loadStamp, revision: at.revision, signInRecords: records?.digest ?? null },
      discards: [...(data ? ['data' as const] : []), ...(records ? ['sign-in-records' as const] : [])],
      tables, servedTables, compare: COMPARE, entries: named.map(({ moveId, state, role }) => ({ moveId, state, role })),
    },
    refusal, signInRecords, records,
  };
}
