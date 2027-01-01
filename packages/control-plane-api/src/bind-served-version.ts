import type { PlatformActorId, Scope } from '@substrat-run/contracts';
import { rebindReviewRefusalOf, runningVersionOf, type HostAdmin } from '@substrat-run/kernel';
import { servingIfAny } from './scope-deployment.js';

/** How often a bind that lost to a release is asked again before it is handed to the caller. */
const ATTEMPTS = 3;

/**
 * Bind a scope that is being provisioned to the version its script serves, so that no install comes up on a
 * script with no version on record. Asked before the scope is activated, by every path that provisions one.
 *
 * A scope recorded while its app serves in place inherits the script, not the version (#286). One recorded
 * before that has neither: its script and version are recorded in one write, where `takes` says it may run in
 * the script its app serves.
 *
 * The write is refused when a release moved what the script serves since it was read, and asked again. Any
 * other failure is thrown: the scope stays `provisioning`, and the caller's next attempt asks again.
 *
 * Returned as it was given: a scope that is not being provisioned (it is in use, and nothing is rebound here),
 * one with a version already, and one whose script no app's record names.
 */
export async function bindServedVersion(
  admin: Pick<HostAdmin, 'verticalServing' | 'bindScopeVersion' | 'getScopeRecord'>,
  actor: PlatformActorId,
  given: Scope,
  takes: (ref: string) => boolean = () => true,
): Promise<Scope> {
  let scope = given;
  for (let attempt = 1; ; attempt++) {
    if (scope.status !== 'provisioning' || !scope.vertical) return scope;
    if (scope.servingRef && scope.verticalVersionId) return scope;
    const serving = await servingIfAny(admin, actor, scope.vertical);
    const ref = scope.servingRef ?? (serving && takes(serving.ref) ? serving.ref : null);
    // Of the script the scope is on: an app's earlier major is served from a script of its own (K-65).
    const versionId = ref && serving ? runningVersionOf({ servingRef: ref, verticalVersionId: null }, serving) : null;
    if (!ref || !serving || !versionId) return scope;
    try {
      await admin.bindScopeVersion(actor, scope.tenantId, scope.id, versionId, {
        expectedVersionId: scope.verticalVersionId ?? null,
        ...(scope.servingRef ? {} : { servingRef: ref }),
        ...(ref === serving.ref ? { expectedServing: { vertical: scope.vertical, ref, versionId } } : {}),
      });
      return { ...scope, servingRef: ref, verticalVersionId: versionId };
    } catch (e) {
      if (attempt >= ATTEMPTS || rebindReviewRefusalOf(e) !== 'stale') throw e;
      scope = (await admin.getScopeRecord(actor, scope.tenantId, scope.id)) ?? scope;
    }
  }
}

/** Why a provision left `scope` with no version on record, and what gives it one. */
export function notBoundBecause(scope: Scope): string {
  const bind = `\`substrat scope bind ${scope.id} --version <versionId>\``;
  if (scope.status !== 'provisioning') {
    return scope.servingRef
      ? `the install was in use already, so its version was not changed. Bind it to the version the app serves now: ${bind}`
      : 'the install was in use already, so its version was not changed, and the platform has no record of the script it runs on. ' +
        `Serve it first: \`substrat scope adopt-serving ${scope.id}\` records both`;
  }
  return `the platform has no record of a version that app '${scope.vertical}' serves in the script the install runs on. ` +
    `Once a version is promoted to prod, bind it: ${bind}`;
}
