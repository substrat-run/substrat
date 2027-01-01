import type { Scope } from '@substrat-run/contracts';
import { copyRefusalOf, type CopyRefusal, type RetirePlan } from '@substrat-run/control-plane-api/browser';
import type { Api } from './api';

/**
 * Take one scope down for good, held to the plan the person confirmed (#4696, what `retirePlan`
 * answered). Every path here sends or checks it: the console has no retirement that skips the check.
 *
 * - A primary is archived, then reaped. The archive comes first because the plane refuses it for an
 *   install another app is bound to (app-contracts §6), and a refused one must keep serving under its
 *   names. Each is refused if the family, a state or a name moved since the confirmation, and the reap
 *   releases the names itself once its copy is whole, so a copy that fails leaves them bound. The reap
 *   is held to the plan the archive answered, which differs from the confirmed one only by that archive.
 * - A fork's delete sends the plan to the route that takes a copy first (#5537): the plane refuses a moved plan and a
 *   copy it cannot make, and releases the names itself only after both. `withoutCopy` is the person's
 *   answer to a refused copy: it deletes the fork anyway, and the audit entry keeps their reason.
 */
export async function retireScope(
  plane: Pick<Api, 'archiveScope' | 'reapScope' | 'deleteScopeAfterCopy'>,
  scope: Pick<Scope, 'id' | 'tenantId' | 'forkedFrom'>,
  opts: { archived: boolean; plan: RetirePlan; withoutCopy?: { reason: string }; onReleased?: (hostnames: string[]) => void },
): Promise<RetireOutcome> {
  if (scope.forkedFrom) {
    const choice = opts.withoutCopy ? { withoutCopy: opts.withoutCopy } : {};
    return retireOutcomeOf(await plane.deleteScopeAfterCopy(scope.tenantId, scope.id, { ...choice, plan: opts.plan }), scope.id, 'deleted');
  }
  let plan = opts.plan;
  if (!opts.archived) {
    const archived = await plane.archiveScope(scope.tenantId, scope.id, { backup: true, plan });
    if (archived.releasedAddresses) opts.onReleased?.(archived.releasedAddresses);
    if (!archived.plan) throw new Error('the control plane did not answer the plan this archive left; nothing more was done');
    plan = archived.plan;
  }
  return retireOutcomeOf(await plane.reapScope(scope.tenantId, scope.id, { backup: true, plan, releaseNames: true }), scope.id, 'reaped');
}

/** A dialog that confirms a retirement plan, while it is open: the plan read for it, null while reading. */
export interface PlanRead {
  plan: RetirePlan | null;
}

/** The archive dialog's: also what moved, if the plan it sent last was refused. */
export interface ArchiveAsk extends PlanRead {
  changes: string[];
  /** #5796: the team's kept addresses this archive would release, read with the plan. */
  releases?: string[];
}

/**
 * The dialog once the read its opening `opened` asked for has answered; `plan` null closes that opening. A
 * dialog since cancelled, opened again or showing a newer plan is left as it is.
 */
export const answerPlanRead =
  <A extends PlanRead>(opened: A, plan: RetirePlan | null, more?: Partial<A>) =>
  (ask: A | null): A | null =>
    ask !== opened ? ask : plan && { ...opened, plan, ...more };

/**
 * Archive one scope held to the plan the person was shown (#5537). Answers the kept addresses it released
 * (#5796) when it archived. When the
 * plane refused because the plan had moved, it answers the plan as it is now and what moved, for the person
 * to confirm; any other refusal is thrown.
 */
export async function archiveAsConfirmed(
  plane: Pick<Api, 'archiveScope' | 'keptAddresses'>,
  scope: Pick<Scope, 'id' | 'tenantId'>,
  plan: RetirePlan,
): Promise<{ released: string[] } | { moved: ArchiveAsk }> {
  try {
    const { releasedAddresses } = await plane.archiveScope(scope.tenantId, scope.id, { plan });
    return { released: releasedAddresses ?? [] };
  } catch (e) {
    const moved = movedPlanIn((e as { body?: unknown }).body);
    if (!moved) throw e;
    return { moved: { ...moved, releases: (await plane.keptAddresses(scope.tenantId, [scope.id])).releases } };
  }
}

/** What an archive or a retire released of the team's kept addresses, for its toast; empty when nothing. */
export const releasedWords = (released: readonly string[]): string =>
  released.length > 0 ? ` · released at the team's limit of kept addresses: ${released.join(', ')}` : '';

/** The plan and the changes a `plan_changed` refusal carries, from the problem body as the transport keeps it (text). */
function movedPlanIn(body: unknown): ArchiveAsk | null {
  if (typeof body !== 'string') return null;
  try {
    const said = JSON.parse(body) as { reason?: unknown; plan?: RetirePlan; changes?: string[] } | null;
    return said?.reason === 'plan_changed' && said.plan ? { plan: said.plan, changes: said.changes ?? [] } : null;
  } catch {
    return null;
  }
}

/**
 * What a reap or a fork's delete left, read from its answer (#5537), so the console never shows it as a plain
 * success when it is not one:
 * - `done`: the plane says the scope is reaped (or the fork deleted), and nothing stranded.
 * - `stranded`: the directory changed, but some of the scope's storage could not be reached or wiped. The plane
 *   records it in Failures as operation `scope.reap`, stage `storage-stranded`, for that scope; its bytes go
 *   only when the script that holds them is removed (#1722).
 * - `unconfirmed`: the plane answered without saying the scope is reaped or deleted, so the outcome is not known.
 */
export type RetireOutcome = 'done' | 'stranded' | 'unconfirmed';

export function retireOutcomeOf(answer: unknown, scopeId: string, expect: 'reaped' | 'deleted'): RetireOutcome {
  const a = (answer ?? {}) as { storageStranded?: unknown; status?: unknown; deleted?: unknown };
  if (a.storageStranded === true) return 'stranded';
  return (expect === 'deleted' ? a.deleted === scopeId : a.status === 'reaped') ? 'done' : 'unconfirmed';
}

/** The words for an outcome that is not `done`, shown apart from success; null for `done`. */
export function retireOutcomeWords(outcome: RetireOutcome, handle: string): { title: string; detail: string } | null {
  if (outcome === 'stranded') {
    return {
      title: 'Retired, storage stranded',
      detail: `${handle} · the directory changed, but some of its storage could not be reached or wiped; see Failures, scope.reap · storage-stranded for this scope, for where it was left; its bytes go only when that script is removed`,
    };
  }
  if (outcome === 'unconfirmed') {
    return {
      title: 'Retirement not confirmed',
      detail: `${handle} · the control plane answered without confirming the scope is gone; reload and check it before trying again`,
    };
  }
  return null;
}

/** Whether deleting without a copy may be offered for this failed retire (#5537), and why: a fork alone. */
export function mayDeleteWithoutCopy(scope: Pick<Scope, 'forkedFrom'>, error: unknown): CopyRefusal | null {
  return scope.forkedFrom ? copyRefusalOf(error) : null;
}

/** What a person types to delete a fork without a copy, after its copy was refused (#5537). */
export const WITHOUT_COPY_PHRASE = 'delete without a copy';

/** A bulk retirement's line beside its retired count: what failed, stranded storage and unconfirmed answers apart; null when none. */
export function bulkRetireApart(n: { failed: number; stranded: number; unconfirmed: number; uncopied?: number }): string | null {
  const parts = [
    n.failed > 0 ? `${n.failed} failed` : null,
    n.uncopied ? `${n.uncopied} snapshot fork${n.uncopied === 1 ? '' : 's'} kept, no copy could be made (retire each on its own to see why and choose)` : null,
    n.stranded > 0 ? `${n.stranded} retired with storage stranded (see Failures, scope.reap · storage-stranded)` : null,
    n.unconfirmed > 0 ? `${n.unconfirmed} not confirmed (reload and check)` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}
