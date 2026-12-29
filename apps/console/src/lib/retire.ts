import type { Scope } from '@substrat-run/contracts';
import type { RetirePlan } from '@substrat-run/control-plane-api/browser';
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
 * - A fork's delete has no plan on the plane, so the plan is read again here first and a moved one
 *   refuses before a name is released. That check is the console's, made before the delete and not
 *   under it, so a change in between is not seen.
 */
export async function retireScope(
  plane: Pick<Api, 'archiveScope' | 'unbindHostname' | 'reapScope' | 'deleteScope' | 'retirePlan'>,
  scope: Pick<Scope, 'id' | 'tenantId' | 'forkedFrom'>,
  opts: { archived: boolean; plan: RetirePlan },
): Promise<RetireOutcome> {
  if (scope.forkedFrom) {
    const now = await plane.retirePlan(scope.tenantId, scope.id);
    if (now.plan !== opts.plan.plan) throw new Error('this app changed after the plan was confirmed — nothing was done; review the current plan and confirm again');
    for (const h of now.hostnames) await plane.unbindHostname(h.hostname);
    return retireOutcomeOf(await plane.deleteScope(scope.tenantId, scope.id), scope.id, 'deleted');
  }
  let plan = opts.plan;
  if (!opts.archived) {
    const archived = await plane.archiveScope(scope.tenantId, scope.id, { backup: true, plan });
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
}

/**
 * The dialog once the read its opening `opened` asked for has answered; `plan` null closes that opening. A
 * dialog since cancelled, opened again or showing a newer plan is left as it is.
 */
export const answerPlanRead =
  <A extends PlanRead>(opened: A, plan: RetirePlan | null) =>
  (ask: A | null): A | null =>
    ask !== opened ? ask : plan && { ...opened, plan };

/**
 * Archive one scope held to the plan the person was shown (#5537). Answers null when it archived. When the
 * plane refused because the plan had moved, it answers the plan as it is now and what moved, for the person
 * to confirm; any other refusal is thrown.
 */
export async function archiveAsConfirmed(
  plane: Pick<Api, 'archiveScope'>,
  scope: Pick<Scope, 'id' | 'tenantId'>,
  plan: RetirePlan,
): Promise<ArchiveAsk | null> {
  try {
    await plane.archiveScope(scope.tenantId, scope.id, { plan });
    return null;
  } catch (e) {
    const moved = movedPlanIn((e as { body?: unknown }).body);
    if (!moved) throw e;
    return moved;
  }
}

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

/** A bulk retirement's line beside its retired count: what failed, stranded storage and unconfirmed answers apart; null when none. */
export function bulkRetireApart(n: { failed: number; stranded: number; unconfirmed: number }): string | null {
  const parts = [
    n.failed > 0 ? `${n.failed} failed` : null,
    n.stranded > 0 ? `${n.stranded} retired with storage stranded (see Failures, scope.reap · storage-stranded)` : null,
    n.unconfirmed > 0 ? `${n.unconfirmed} not confirmed (reload and check)` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}
