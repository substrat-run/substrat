import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { SIGN_IN_RECORDS_MOVE_ID, isLiveCopyState, type HostAdmin, type ScopeScriptCopy } from '@substrat-run/kernel';
import { isEnvironmentServingRef } from './deploy.js';
import { movedFromHolds, movedFromRefusal } from './moved-from-scripts.js';
import { listAllScopeScriptCopies } from './scope-copy-cleanup.js';

/**
 * Whether a named environment's own script may be deleted (D-83, #3530), and the one place that
 * decides it. Deleting a script deletes every Durable Object class it defines with their storage, and
 * nothing brings that back, so the delete is reached only through here and only when every condition
 * below holds. Owner decision, 2026-12-06: the script an environment served from goes once
 * `environment rm --delete-data` has reaped its preview with nothing stranded. Never a version's
 * archive script (it is the bundle store every later serve reads from) and never production's scripts.
 *
 * - **It is an environment's script, of this app.** Its name has the shape only
 *   `environmentServingRefFor` mints (`<stem>_e<ulid>`), so a record naming production's stable
 *   script, a major's (`_m<N>`) or a version's archive script is refused here whatever wrote it.
 * - **Nothing was stranded.** A reap that could not wipe the scope on some script (a 501, #248) leaves
 *   bytes behind that are recorded and visible. They are left for that record, not destroyed here.
 * - **No scope is still on it.** No scope of the app in the tenant, in any status but `reaped`, is
 *   served from it. Archived and suspended scopes keep their data, so they count.
 * - **No copy is left on it.** No copy-ledger entry of those scopes names it in any state but `done`:
 *   a pending, eligible, retained or kept copy is data the ledger still answers for.
 * - **No living scope was moved from it.** No entry in any state names it for a scope that is not reaped
 *   (`movedFromRefusal`), nor for one that has since moved to another app (`movedFrom`).
 *
 * Null when it may go; otherwise the reason it stays, which the route returns as is.
 */
export function environmentScriptDeleteRefusal(input: {
  slug: string;
  name: string;
  /** The script the environment's serving record names. */
  ref: string;
  storageStranded: boolean;
  /** Every scope of the app in the tenant, read after the reap. */
  scopes: readonly Pick<Scope, 'id' | 'tenantId' | 'status' | 'servingRef'>[];
  /** Every copy-ledger entry of those scopes. */
  copies: readonly Pick<ScopeScriptCopy, 'tenantId' | 'scopeId' | 'scriptRef' | 'moveId' | 'state'>[];
  /** The scripts scopes were moved from, read by name, and why each stays. */
  movedFrom: ReadonlyMap<string, string>;
}): string | null {
  const { slug, name, ref } = input;
  const kept = `the script '${ref}' of the environment '${name}' is kept`;
  if (!isEnvironmentServingRef(slug, ref)) return `${kept}: it is not a script an environment of '${slug}' serves from`;
  if (input.storageStranded) return `${kept}: some of its preview's storage could not be wiped and is recorded as stranded`;
  const scope = input.scopes.find((s) => s.servingRef === ref && s.status !== 'reaped');
  if (scope) return `${kept}: the scope ${scope.id} (${scope.status}) is still served from it`;
  // A stranded entry (#5537) is no live copy: what a reap stranded refuses through `storageStranded` above.
  // Nor are sign-in records a reaped scope left there: deleting the script is how they go.
  const copy = input.copies.find((c) => c.scriptRef === ref && c.moveId !== SIGN_IN_RECORDS_MOVE_ID && isLiveCopyState(c.state));
  if (copy) return `${kept}: a ${copy.state} copy of the scope ${copy.scopeId} is still on it`;
  const moved = movedFromRefusal(ref, input.copies, input.scopes) ?? input.movedFrom.get(ref);
  return moved ? `${kept}: ${moved}` : null;
}

/**
 * The guard's reads: every scope of the app in the tenant, each one's copy-ledger entries, and who was moved
 * from each of `refs`. `besides`: a scope about to be reaped with the script, which does not hold it.
 */
export async function environmentScriptDeleteInputs(
  admin: HostAdmin,
  actor: PlatformActorId,
  tenantId: TenantId,
  slug: string,
  refs: readonly string[],
  besides?: ScopeId,
): Promise<{ scopes: Scope[]; copies: ScopeScriptCopy[]; movedFrom: Map<string, string> }> {
  const scopes = (await admin.listScopes(actor, { tenantId, vertical: slug })).filter((s) => s.id !== besides);
  const copies: ScopeScriptCopy[] = [];
  for (const scope of scopes) copies.push(...(await listAllScopeScriptCopies(admin, actor, tenantId, scope.id)));
  return { scopes, copies, movedFrom: await movedFromHolds(admin, actor, slug, refs, besides) };
}
