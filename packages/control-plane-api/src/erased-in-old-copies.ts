/**
 * A person erased where a scope runs is marked erased in every other script a live copy-ledger entry of the
 * scope names, too: each still holds the sign-in records it had when the scope left it, and a later move back,
 * or a person with access to the script, would find them there.
 */
import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isLiveCopyState, type HostAdmin } from '@substrat-run/kernel';
import type { ClientScope } from './platform-wire.js';
import { listAllScopeScriptCopies, routeOfScope, scriptKeepsNoSignInStore } from './scope-copy-cleanup.js';
import { SignInRecordsRefused, type SignInRecords, type SignInRows } from './sign-in-records.js';
import type { VerticalClient } from './vertical-client.js';

export interface OldCopyMarks {
  admin: Pick<HostAdmin, 'getVersion' | 'listScopeScriptCopies' | 'getScopeRecord' | 'verticalServing' | 'listEnvironments' | 'versionManifest'>;
  actor: PlatformActorId;
  /** A script by name. Absent on a control plane with no per-script dispatch, which then reaches no old script. */
  resolveRef?: (scriptRef: string, on: ClientScope) => Promise<Pick<VerticalClient, 'signInRecords'> | undefined>;
}

/** How the reason of a row owed for the mark alone begins; the scripts follow. */
export const ERASE_MARK_OWED_REASON = '502: the sign-in records are not marked erased yet in';

/**
 * Whether an owed erasure's row waits for nothing but the mark: everything else of it has landed. Such a row is
 * retried by asking those scripts alone, and holds no automatic removal back, since the removal is what clears
 * their records or names them.
 */
export const owedForTheMarkAlone = (reason: string): boolean => reason.startsWith(ERASE_MARK_OWED_REASON);

/** The erasure is done but for the mark in `scripts`, each the name of a script and why it was not taken. */
export class EraseMarkOwed extends ControlPlaneError {
  constructor(scopeId: string, readonly scripts: readonly string[]) {
    super(502, `the person's sign-in records are not erased yet in an old copy of scope ${scopeId}: ${scripts.join(', ')}`);
  }
}

/**
 * Tell each old script of `scope` that `principal` is erased. Every one is asked, and `EraseMarkOwed` is thrown while
 * one has not taken it, which leaves the erasure owed. Run once the rest of the erasure has landed, so such a script
 * holds nothing else back. The script the scope runs on is not asked: its app's people door writes the mark there.
 */
export async function markErasedInOldCopies(deps: OldCopyMarks, scope: Scope, principal: string): Promise<void> {
  const serving = await routeOfScope(deps, scope);
  const copies = await listAllScopeScriptCopies(deps.admin, deps.actor, scope.tenantId, scope.id);
  const refs = new Set(copies.filter((c) => isLiveCopyState(c.state) && c.scriptRef !== serving).map((c) => c.scriptRef));
  const unmarked: string[] = [];
  for (const ref of refs) {
    try {
      await markIn(deps, scope, ref, principal);
    } catch (err) {
      // The kind of failure only: what an app's script answers could name a person.
      unmarked.push(`'${ref}' (${err instanceof SignInRecordsRefused ? err.why : 'not reached'})`);
    }
  }
  if (unmarked.length > 0) throw new EraseMarkOwed(scope.id, unmarked);
}

async function markIn({ admin, actor, resolveRef }: OldCopyMarks, scope: Scope, ref: string, principal: string): Promise<void> {
  const { tenantId, id: scopeId } = scope;
  const holder = await resolveRef?.(ref, scope);
  if (!holder) throw new Error(`script '${ref}' cannot be reached`);
  let before: SignInRecords;
  try {
    before = await holder.signInRecords('read', tenantId, scopeId, {});
  } catch (e) {
    if (e instanceof SignInRecordsRefused && e.why !== 'failed' && await scriptKeepsNoSignInStore(admin, actor, tenantId, scopeId, ref)) return;
    throw e;
  }
  // Nothing about anybody is there, and a mark on its own would read to the copy sweep as a change.
  if (before.empty) return;
  try {
    await holder.signInRecords('append', tenantId, scopeId, { erased: [principal] });
  } catch (e) {
    // A store from before erasure marks can take none. It holds nobody up where it holds nothing about them.
    const holds = PERSON_TABLES.some((table) => before.rows[table]?.some((row) => row['principal'] === principal));
    if (e instanceof SignInRecordsRefused && e.why === 'missing-table' && !holds) return;
    throw e;
  }
  // The sweep keeps a copy whose rows are no longer what the move read. Where only this erasure changed
  // them, the store is told again that these are the rows that left.
  const left = before.marks.left;
  if (!left || left.digest !== before.digest) return;
  const after = await holder.signInRecords('read', tenantId, scopeId, {});
  if (onlyErased(before.rows, after.rows, principal)) {
    await holder.signInRecords('look', tenantId, scopeId, { digest: after.digest, leaving: left.moveId });
  }
}

/** The tables an `append` of an erasure removes a person's rows from (`platform-entry/identity-carry.ts`). */
const PERSON_TABLES: readonly string[] = ['person_seat', 'person_profile', 'identity', 'invite'];
const ERASED_TABLE = 'person_erased';

/**
 * Whether `after` is `before` less what is held about `principal`, their erasure mark aside. A table this
 * misses leaves the two unequal, so the copy is kept for staff rather than wiped.
 */
function onlyErased(before: SignInRows, after: SignInRows, principal: string): boolean {
  const others = (rows: SignInRows, table: string, without: readonly string[]) => (rows[table] ?? [])
    .filter((row) => !(without.includes(table) && row['principal'] === principal))
    .map((row) => JSON.stringify(Object.entries(row).filter(([, value]) => value !== null).sort()))
    .sort()
    .join('\n');
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].every((table) =>
    others(before, table, [...PERSON_TABLES, ERASED_TABLE]) === others(after, table, [ERASED_TABLE]));
}
