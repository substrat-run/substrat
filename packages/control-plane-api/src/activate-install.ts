import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { isActivationRace, isPrimaryScope, runningVersionOf, type HostAdmin, type ScopeActivationVersion, type ScopeMoved } from '@substrat-run/kernel';
import { pairOfScope } from './child-scopes.js';
import { mapError } from './errors.js';
import { servingIfAny } from './scope-deployment.js';

/** How often the activate route reads again what a release, or a move of the scope, changed under it. */
const ATTEMPTS = 3;

type Admin = Pick<HostAdmin, 'verticalServing' | 'getScopeRecord' | 'activateScope'>;

/**
 * The version a new install is activated on, and what has to hold for it: the one the script it is on serves. Null
 * where none can be named (an app that serves no version), and for a scope that is not a new install: those are
 * activated as they are. A child takes its parent's version (K-64).
 *
 * Read before the app is seated, so that a release that lands meanwhile makes the activation fail and the next
 * attempt seats the install again, in the version it then comes up on.
 */
export async function activationOf(admin: Admin, actor: PlatformActorId, scope: Scope, parent?: Scope): Promise<ScopeActivationVersion | null> {
  if (scope.status !== 'provisioning' || !scope.vertical || !isPrimaryScope(scope)) return null;
  const servingRef = scope.servingRef ?? null;
  const serving = servingRef ? await servingIfAny(admin, actor, scope.vertical) : null;
  const beside = scope.parentScopeId ? parent ?? (await admin.getScopeRecord(actor, scope.tenantId, scope.parentScopeId)) : undefined;
  // Of the script the scope is on: an app's earlier major is served from a script of its own (K-65).
  const versionId = beside?.verticalVersionId ?? runningVersionOf({ servingRef, verticalVersionId: null }, serving);
  if (!versionId) return null;
  return {
    versionId,
    expectedVersionId: scope.verticalVersionId ?? null,
    servingRef,
    ...(serving?.versionId && serving.ref === servingRef ? { expectedServing: { ref: serving.ref, versionId: serving.versionId } } : {}),
  };
}

/**
 * Activate an install the drain just seated, on what `activationOf` read before the seat. Every failure is a
 * `ControlPlaneError`: the drain keeps its request's scope id over one, where any other throw would make the next
 * pass mint a second scope. `parent`: a child's, as it was read before the child was placed and seated. The host's own refusal is relayed. A lost race and a broken directory ask for another pass.
 */
export async function activateSeated(admin: Admin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId, version: ScopeActivationVersion | null, parent?: Scope): Promise<ScopeMoved> {
  try {
    return await admin.activateScope(actor, tenantId, scopeId, { ...(version ? { version } : {}), ...(parent ? { parent: pairOfScope(parent) } : {}) });
  } catch (cause) {
    const { status } = mapError(cause);
    throw status < 500 && !isActivationRace(cause)
      ? new ControlPlaneError(status, cause instanceof Error ? cause.message : String(cause), undefined, { cause })
      : new ControlPlaneError(503, `scope ${scopeId} could not be activated. Send this again`, undefined, { cause });
  }
}

/** Activate an install its caller seated in a request of its own: on what it is on now, read again when that moved. */
export async function activateInstall(admin: Admin, actor: PlatformActorId, tenantId: TenantId, scopeId: ScopeId): Promise<ScopeMoved> {
  for (let attempt = 1; ; attempt++) {
    const scope = await admin.getScopeRecord(actor, tenantId, scopeId);
    const parent = scope?.parentScopeId ? await admin.getScopeRecord(actor, tenantId, scope.parentScopeId) : undefined;
    const version = scope ? await activationOf(admin, actor, scope, parent) : null;
    try {
      return await admin.activateScope(actor, tenantId, scopeId, { ...(version ? { version } : {}), ...(parent ? { parent: pairOfScope(parent) } : {}) });
    } catch (e) {
      if (attempt >= ATTEMPTS || !isActivationRace(e)) throw e;
    }
  }
}

/**
 * The refusal of an unarchive of an install that never started: archived while it was `provisioning`, with no version
 * on record, or as a child served per version, whose version is on record before it is seated. It would come up active
 * as an app nobody finished setting up. Null for any other scope.
 */
export const neverStartedRefusal = (scope: Scope | undefined): string | null =>
  scope?.status === 'archived' && scope.vertical && isPrimaryScope(scope) && scope.archivedFromStatus === 'provisioning' &&
    (!scope.verticalVersionId || (scope.parentScopeId && !scope.servingRef))
    ? `scope ${scope.id} was archived before its app was ever started in it, so there is nothing to restore. Install the app again`
    : null;

/** Why an install has no version on record once its app was seated, and what gives it one. */
export function notBoundBecause(scope: Scope, version: ScopeActivationVersion | null): string {
  const bind = `\`substrat scope bind ${scope.id} --version <versionId>\``;
  if (version) return 'the install is not active yet: the version its script serves is recorded when it is activated';
  if (scope.status !== 'provisioning') {
    return scope.servingRef
      ? `the install was in use already, so its version was not changed. Bind it to the version the app serves now: ${bind}`
      : 'the install was in use already, so its version was not changed, and the platform has no record of the script it runs on. ' +
        `Platform staff serve it first: \`substrat scope adopt-serving ${scope.id}\` records both`;
  }
  return `the platform has no record of a version that app '${scope.vertical}' serves in the script the install runs on. ` +
    `Once a version is promoted to prod, bind it: ${bind}`;
}
