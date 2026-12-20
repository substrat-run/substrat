/**
 * D-101: what the model-budget routes decide before the directory is written. The routes themselves
 * are in `api.ts`, on the tenant credential's list (pinned by path) and absent from the builder's.
 *
 * - A tenant credential raises an app's budget for a limited time: `until` in the future and at most
 *   seven days ahead (`raiseUntilProblem`, the one rule the dashboard's form says too). A raise has no
 *   cap of its own: D-88's ceiling and serving hold bound what it can spend.
 * - A tenant credential, or staff, ends the raise in force now with `{ bytesPerDay: null }`.
 * - Only staff set the standing figure, with `until: null`, and only staff clear it, with
 *   `{ bytesPerDay: null, until: null }`; a tenant credential that sends either is refused.
 * - The app is one the tenant runs: a scope of it on record in the tenant that is not archived or
 *   reaped. Any other answers 404, so a team cannot tell another's app from one that does not exist.
 *
 * The default is not decided here: both answers carry it as `default`, read by the exit's own rule.
 */
import { modelBudgetWriteBody, raiseUntilProblem, verticalSlug, type PlatformActorId, type TenantId } from '@substrat-run/contracts';
import type { HostAdmin, ModelBudgetChange } from '@substrat-run/kernel';

/** A write judged: the change to make, or the refusal to answer. */
export type ModelBudgetWriteVerdict =
  | { readonly ok: true; readonly change: ModelBudgetChange }
  | { readonly ok: false; readonly code: 'validation_failed' | 'forbidden'; readonly detail: string; readonly reason: string }
  | { readonly ok: false; readonly status: 422; readonly detail: string; readonly reason: string };

const STAFF_ONLY =
  "only platform staff set or clear an app's standing budget; a team raises it for a limited time, with an end date at most 7 days ahead, and may end its raise early";

/** Judge a `PUT` body for a caller that is staff or not, at `now`. */
export function judgeModelBudgetWrite(raw: unknown, staff: boolean, now: Date): ModelBudgetWriteVerdict {
  const parsed = modelBudgetWriteBody.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'validation_failed',
      reason: 'model_budget_body',
      detail:
        'a model budget write is { bytesPerDay, until }: a whole, positive number of bytes a day and the date and time the raise ends; ' +
        '{ bytesPerDay: null } ends the raise now',
    };
  }
  const body = parsed.data;
  // The standing figure, set or cleared, is staff's.
  if ('until' in body && body.until === null) {
    if (!staff) return { ok: false, code: 'forbidden', reason: 'model_budget_standing', detail: STAFF_ONLY };
    return { ok: true, change: body.bytesPerDay === null ? { bytesPerDay: null, until: null } : { bytesPerDay: body.bytesPerDay, until: null } };
  }
  if (body.bytesPerDay === null) return { ok: true, change: { bytesPerDay: null } };
  const until = (body as { until: string }).until;
  const problem = raiseUntilProblem(until, now);
  if (problem !== null) return { ok: false, status: 422, reason: 'model_budget_until', detail: problem };
  return { ok: true, change: { bytesPerDay: body.bytesPerDay, until } };
}

/**
 * Whether `app` is one the tenant runs: a scope of it in the tenant, provisioning, active or
 * suspended. One page of one row, so the answer costs one indexed read.
 */
export async function tenantRunsApp(admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, app: string): Promise<boolean> {
  if (!verticalSlug.safeParse(app).success) return false;
  const scopes = await admin.listScopes(actor, { tenantId, vertical: app, status: ['provisioning', 'active', 'suspended'], limit: 1 });
  return scopes.length > 0;
}
