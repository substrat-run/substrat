/**
 * #37: an erasure reaches the copies forked from its scope. A preview, a snapshot, or a copy of either holds
 * the person's rows as they were at the fork, under subject keys of its own, so destroying the source's key
 * does nothing to them. The shred route finds every scope of the tenant whose `forkedFrom` chain reaches the
 * erased one, holds each as owed in the same step as the erasure (`holdOwedErasure`, before the erased
 * scope's own hold, so no crash leaves the erasure owed and its forks forgotten), and the owed pass erases
 * them as it erases any owed erasure. An archived fork counts and is erased like any other; one that cannot
 * be reached stays owed, and a restore erases what is owed before the scope serves.
 *
 * The chain is followed through a copy deleted between: a deleted snapshot's directory row is gone, and its
 * own `forkedFrom` is read from the admin log, which keeps it on the scope's `provisionScope` and
 * `deleteSnapshot` rows. What is not searched is said on the receipt (`FORK_NOT_SEARCHED_NOTE`): a copy in
 * another tenant, and a scope loaded from another's copy with no `forkedFrom`, are not found.
 */
import type { AdminLogEntry, ScopeStatus } from '@substrat-run/contracts';

/** What every receipt that searched for forks says was not searched. */
export const FORK_NOT_SEARCHED_NOTE =
  'forks were searched in this tenant only, by the forkedFrom each copy records: a copy in another tenant, ' +
  'or a scope loaded from a copy without forkedFrom, is not found and is not erased';

/** The admin actions whose `after` names a scope's `forkedFrom`, read for a scope whose row is gone. */
export const FORKED_FROM_ACTIONS = ['provisionScope', 'deleteSnapshot'] as const;

/**
 * Every `forkedFrom` the admin rows written about a scope name, in row order, each once (#5537). No writer changes a
 * scope's `forkedFrom` once its row is made, but a row re-created under the same id (provisioned again) may name
 * another, so a walk that must not miss a copy follows them all.
 */
export function forkedFromsOfRows(rows: readonly Pick<AdminLogEntry, 'after'>[]): string[] {
  const named = new Set<string>();
  for (const row of rows) {
    const from = (row.after as { forkedFrom?: unknown } | null)?.forkedFrom;
    if (typeof from === 'string' && from.length > 0) named.add(from);
  }
  return [...named];
}

/** A scope's `forkedFrom` from the admin rows written about it (the first row naming one), or null when none names one. */
export function forkedFromOfRows(rows: readonly Pick<AdminLogEntry, 'after'>[]): string | null {
  return forkedFromsOfRows(rows)[0] ?? null;
}

/** One directory row as the walk reads it. */
export interface ForkCandidate {
  id: string;
  forkedFrom: string | null;
  status: ScopeStatus;
}

/**
 * The tenant's scopes whose `forkedFrom` chain reaches `target`, live ones only (a reaped scope holds nothing
 * to erase; it is still a link in a chain), in id order. `goneParentOf` answers the `forkedFrom` of a scope no
 * row names (deleted), from the admin log; it is asked at most once per scope.
 */
export async function forksReaching(input: {
  target: string;
  scopes: readonly ForkCandidate[];
  goneParentOf: (scopeId: string) => Promise<string | null>;
}): Promise<{ scopeId: string; archived: boolean }[]> {
  const rows = new Map(input.scopes.map((s) => [s.id, s]));
  const gone = new Map<string, Promise<string | null>>();
  const parentOf = (id: string): Promise<string | null> => {
    const row = rows.get(id);
    if (row) return Promise.resolve(row.forkedFrom);
    let p = gone.get(id);
    if (!p) gone.set(id, (p = input.goneParentOf(id)));
    return p;
  };
  const forks: { scopeId: string; archived: boolean }[] = [];
  for (const s of input.scopes) {
    if (s.id === input.target || s.forkedFrom === null || s.status === 'reaped') continue;
    const seen = new Set<string>([s.id]);
    for (let at: string | null = s.forkedFrom; at !== null && !seen.has(at); at = await parentOf(at)) {
      if (at === input.target) {
        forks.push({ scopeId: s.id, archived: s.status === 'archived' || s.status === 'archiving' });
        break;
      }
      seen.add(at);
    }
  }
  return forks.sort((a, b) => (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0));
}

/** The receipt's `forkNotes` for these forks: what was not searched, then a line for each fork still owed. */
export function forkNotesOf(forks: readonly { scopeId: string; archived: boolean; outcome: 'erased' | 'owed' }[]): string[] {
  return [
    FORK_NOT_SEARCHED_NOTE,
    ...forks
      .filter((f) => f.outcome === 'owed')
      .map((f) =>
        `the fork ${f.scopeId} is still owed this erasure` +
        (f.archived ? ': it is archived, is tried again until it lands, and is erased before it serves if it is restored first' : ', and it is tried again until it lands'),
      ),
  ];
}
