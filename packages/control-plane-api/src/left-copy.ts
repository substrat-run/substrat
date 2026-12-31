import { namesSpineTable, type PlatformActorId, type Scope } from '@substrat-run/contracts';
import { VIRTUAL_TABLE_SHADOW_SUFFIXES, type HostAdmin, type LoadMarker, type ScopeCopyRole } from '@substrat-run/kernel';
import { listAllScopeScriptCopies } from './scope-copy-cleanup.js';
import { holdsData } from './scope-held.js';
import { accountedFor } from './scope-move-seal.js';
import { isScopeNotHeld, type VerticalClient } from './vertical-client.js';

type Retry = <T>(fn: () => Promise<T>) => Promise<T>;
export interface TableCount { name: string; rows: number }

/** What a person is shown of a copy no move on record left, before they let it go. Counts, never contents. */
export interface LeftCopy {
  /** What the discard sends back, and the store is held to. Null where the script keeps none. */
  marker: LoadMarker | null;
  tables: TableCount[];
  /** The same of the store the scope is served from, to compare; null where it could not say. */
  servedTables: TableCount[] | null;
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
 * behind a text index do not count either: an empty index has rows in them.
 */
export function holdsOwnRows(tables: readonly TableCount[]): boolean {
  const names = new Set(tables.map((t) => t.name.toLowerCase()));
  const behindAnIndex = (name: string) =>
    Object.values(VIRTUAL_TABLE_SHADOW_SUFFIXES).some((suffixes) => suffixes.some((suffix) => {
      if (!name.endsWith(`_${suffix}`)) return false;
      const index = name.slice(0, -suffix.length - 1);
      return names.has(index) && suffixes.every((s) => OPTIONAL_SHADOWS.has(s) || names.has(`${index}_${s}`));
    }));
  return tables.some((t) => t.rows > 0 && !namesSpineTable(t.name) && !behindAnIndex(t.name.toLowerCase()));
}

/**
 * What a script holds of a scope that a move onto it refuses (`TargetHoldsData`), and why that may not be let go, if
 * it may not. `left` is null where there is nothing of the kind. Only ever for a person who asks: no move, promote or
 * sweep lets a copy go by this.
 */
export async function leftCopyIn(
  { admin, actor, retry }: { admin: HostAdmin; actor: PlatformActorId; retry: Retry },
  scope: Scope, script: string, route: string | null, holder: VerticalClient, served: () => Promise<VerticalClient>,
): Promise<{ left: LeftCopy | null; refusal: string | null }> {
  const nothing = (refusal: string) => ({ left: null, refusal });
  if (route === null) return nothing(`the platform has no record of the script scope ${scope.id} runs on, so its only data may be in '${script}'`);
  if (route === script) return nothing(`scope ${scope.id} is served from '${script}'`);
  // Before the tables, so that a write between the two is after the marker.
  const at = await retry(() => holder.loadMarker(scope.id));
  const tables = await countsIn(holder, scope, retry);
  const copies = await listAllScopeScriptCopies(admin, actor, scope.tenantId, scope.id);
  if (!holdsData(tables) || accountedFor(copies, script, at)) {
    return nothing(`'${script}' holds nothing of scope ${scope.id} that has to be resolved: a move onto it goes through`);
  }
  let servedTables: TableCount[] | null = null;
  try {
    servedTables = await countsIn(await served(), scope, retry);
  } catch {
    // Refused below, and shown as not known.
  }
  const named = copies.filter((c) => c.scriptRef === script);
  const refusal =
    scope.status === 'provisioning' ? `scope ${scope.id} has not come up yet`
    : named.some((c) => c.state === 'pending') ? `a move of scope ${scope.id} that has not ended names '${script}'`
    : at === 'unfenced' ? `'${script}' keeps no marker of what it holds, so nothing there can be held to what you were shown: push the app again, built with a current kernel, and move the scope onto that version`
    : servedTables === null ? `'${route}', which scope ${scope.id} is served from, could not say what it holds`
    : !holdsOwnRows(servedTables) ? `'${route}', which scope ${scope.id} is served from, holds no rows of the app's own, at most the platform's, so the copy in '${script}' may be the only one`
    : null;
  return {
    left: { marker: at === 'unfenced' ? null : at, tables, servedTables, entries: named.map(({ moveId, state, role }) => ({ moveId, state, role })) },
    refusal,
  };
}
