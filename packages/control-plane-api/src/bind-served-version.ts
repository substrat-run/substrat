import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isPrimaryScope, rebindReviewRefusalOf, runningVersionOf, type HostAdmin } from '@substrat-run/kernel';
import { mapError } from './errors.js';
import { servingIfAny } from './scope-deployment.js';

/** How often a bind that lost to a release is asked again before it is handed to the caller. */
const ATTEMPTS = 3;

type Admin = Pick<HostAdmin, 'verticalServing' | 'bindScopeVersion' | 'getScopeRecord'>;

/**
 * Put the version `given`'s script serves on its record, where `judged` still holds for the scope and the record
 * says otherwise. The write is refused when the scope, or what the script serves, moved since it was read, and
 * both are read again. Any other failure is thrown (`notRecorded`).
 */
async function recordServed(admin: Admin, actor: PlatformActorId, given: Scope, judged: (scope: Scope) => boolean, ranIn?: string): Promise<Scope> {
  let scope = given;
  for (let attempt = 1; ; attempt++) {
    if (!scope.vertical || !isPrimaryScope(scope) || !judged(scope)) return scope;
    // Nothing to read for: it is on no script, and the caller names none it ran in.
    if (!scope.servingRef && !ranIn) return scope;
    const serving = await servingIfAny(admin, actor, scope.vertical);
    const ref = scope.servingRef ?? (serving?.ref === ranIn ? serving?.ref : null);
    // Of the script the scope is on: an app's earlier major is served from a script of its own (K-65).
    const versionId = ref && serving ? runningVersionOf({ servingRef: ref, verticalVersionId: null }, serving) : null;
    if (!ref || !serving || !versionId || (scope.servingRef && scope.verticalVersionId === versionId)) return scope;
    try {
      await admin.bindScopeVersion(actor, scope.tenantId, scope.id, versionId, {
        expectedVersionId: scope.verticalVersionId ?? null,
        ...(scope.servingRef ? {} : { servingRef: ref }),
        ...(ref === serving.ref ? { expectedServing: { vertical: scope.vertical, ref, versionId } } : {}),
      });
      return { ...scope, servingRef: ref, verticalVersionId: versionId };
    } catch (e) {
      if (attempt >= ATTEMPTS || rebindReviewRefusalOf(e) !== 'stale') throw notRecorded(scope.id, e);
      scope = (await admin.getScopeRecord(actor, scope.tenantId, scope.id)) ?? scope;
    }
  }
}

/**
 * A bind that failed, as a refusal the drain keeps its request's scope id over (any other throw loses it, and the next
 * pass would make a second scope). The host's own refusal is relayed; what broke underneath is the cause, not the text.
 */
function notRecorded(scopeId: ScopeId, cause: unknown): ControlPlaneError {
  const { status } = mapError(cause);
  return status < 500 && rebindReviewRefusalOf(cause) !== 'stale'
    ? new ControlPlaneError(status, cause instanceof Error ? cause.message : String(cause), undefined, { cause })
    : new ControlPlaneError(503, `the version scope ${scopeId} runs could not be put on record. Send this again`, undefined, { cause });
}

/** A child is placed on its parent's version (K-64), and keeps it. */
const placedByParent = (scope: Scope): boolean => Boolean(scope.parentScopeId && scope.verticalVersionId);

/**
 * Bind a scope that is being provisioned to the version its script serves, so that no install comes up on a
 * script with no version on record. A scope recorded while its app serves in place inherits the script, not the
 * version (#286). `ranIn`: the script its app was just seated in, recorded with the version where the scope has none.
 *
 * Asked once the app has been seated, never before: a version on a scope's record says that its app ran there, which is
 * what a delete's copy and the dashboard's Retry read it as. On a failure the scope stays `provisioning`, and the
 * caller's next attempt asks again. A scope in use is returned as it was given: nothing is rebound here.
 */
export const bindServedVersion = (admin: Admin, actor: PlatformActorId, scope: Scope, ranIn?: string): Promise<Scope> =>
  recordServed(admin, actor, scope, (s) => s.status === 'provisioning' && !placedByParent(s), ranIn);

/**
 * The same for an install that was just activated, whose app released meanwhile: the release moves the installs that
 * are active when it lists them, after it serves, so it may have missed this one. One with no version is left as it is.
 */
export async function followRelease(admin: Admin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<void> {
  const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
  if (scope) await recordServed(admin, actor, scope, (s) => s.status === 'active' && Boolean(s.verticalVersionId) && !placedByParent(s));
}

/** Activate an install that is bound to what its script serves, before and after. Safe to ask again. */
export async function activateBound(admin: Admin & Pick<HostAdmin, 'activateScope'>, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<void> {
  const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
  if (scope) await bindServedVersion(admin, actor, scope);
  await admin.activateScope(actor, tenantId, scopeId);
  await followRelease(admin, actor, tenantId, scopeId);
}

/** Why a provision left `scope` with no version on record, and what gives it one. */
export function notBoundBecause(scope: Scope): string {
  const bind = `\`substrat scope bind ${scope.id} --version <versionId>\``;
  if (scope.status !== 'provisioning') {
    return scope.servingRef
      ? `the install was in use already, so its version was not changed. Bind it to the version the app serves now: ${bind}`
      : 'the install was in use already, so its version was not changed, and the platform has no record of the script it runs on. ' +
        `Platform staff serve it first: \`substrat scope adopt-serving ${scope.id}\` records both`;
  }
  return `the platform has no record of a version that app '${scope.vertical}' serves in the script the install runs on. ` +
    `Once a version is promoted to prod, bind it: ${bind}`;
}
