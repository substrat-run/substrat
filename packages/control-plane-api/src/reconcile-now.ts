/**
 * Reconcile one install from the write that made it due, rather than at the sweep's next pass, and
 * write the receipt the sweep would write. Used where a directory write is delivered by a reconcile:
 * a contract binding (`seatContractTarget`) and a changed entitlement list (#4795).
 *
 * Always a fast path: the receipt is compared with the directory's lists (`provisionReconcileTarget`),
 * so an install this does not reach stays due, and nothing depends on it.
 */
import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { isPrimaryScope, type HostAdmin } from '@substrat-run/kernel';
import { reconcileOutcomeOf, reconcilePayloadFor, reconcileThenReassert, type ReconcileGatherAdmin, type SwitchCarryAdmin } from './reconcile.js';
import { releaseReconciledCopy, type LiveCopyAdmin } from './scope-copy-cleanup.js';
import { versionReachedAt, type ScopeDeployment } from './scope-deployment.js';
import type { VerticalClient } from './vertical-client.js';

/** What one reconcile reads and writes. */
export interface ReconcileNowDeps {
  admin: ReconcileGatherAdmin & SwitchCarryAdmin & LiveCopyAdmin & Pick<HostAdmin, 'listConnectionGrants' | 'getScopeRecord' | 'verticalServing' | 'reassertSystemSwitches' | 'markScopeProvisioned'>;
  actor: PlatformActorId;
  /** The deployment that serves the scope, by the ladder every reconcile climbs. */
  deploymentFor: (scope: Scope) => Promise<ScopeDeployment | undefined>;
}

/** Run it. `null` when nothing serves the scope now; throws when the reconcile is refused or does not complete. */
export async function reconcileNow(
  deps: ReconcileNowDeps,
  node: { tenantId: TenantId; scopeId: ScopeId },
  /** `reconcileThenReassert`'s, for the way back of a turned script alone. */
  existing?: boolean,
): Promise<Awaited<ReturnType<VerticalClient['reconcileInstance']>> | null> {
  const { admin, actor } = deps;
  const scope = await admin.getScopeRecord(actor, node.tenantId, node.scopeId);
  if (!scope || !scope.vertical) return null;
  const reached = await deps.deploymentFor(scope);
  if (!reached) return null;
  // Kept: a failed read names the bound version, which picks no script. The receipt then asks for one more reconcile.
  const serving = reached.via === 'serving-script' ? await admin.verticalServing(actor, scope.vertical).catch(() => null) : null;
  const ranAs = versionReachedAt(reached.via, scope, serving);
  const payload = await reconcilePayloadFor(admin, actor, { tenantId: scope.tenantId, id: scope.id, vertical: scope.vertical }, ranAs);
  const result = await reconcileThenReassert(admin, actor, scope, reached.client, 'reconcile', (carry) =>
    reached.client.reconcileInstance({
      ...node,
      entitlements: payload.entitlements,
      identityLinks: payload.identityLinks as never,
      connectionGrants: payload.connectionGrants as never,
      connectionEntityGrants: payload.connectionEntityGrants as never,
      connectionKeys: payload.connectionKeys as never,
      ...(payload.entityGrants ? { entityGrants: payload.entityGrants } : {}),
      // As the provision route: a vertical with no owner of record still seats what its version declares.
      ownerless: 'seat',
      ...carry,
    }),
  existing);
  await releaseReconciledCopy({ admin, actor }, scope, reached, result);
  // As the provision route and the sweep write it (#1172), so neither does the same reconcile again.
  if (ranAs) {
    await admin.markScopeProvisioned(actor, node.tenantId, node.scopeId, ranAs, {
      ...reconcileOutcomeOf(payload.entityGrants, result, payload.entitlements), routedBy: { ref: scope.servingRef ?? null },
    });
  }
  return result;
}

/** How many of a tenant's installs are reconciled at once. */
const DELIVERY_CONCURRENCY = 5;

/**
 * #4795: the tenant's entitlement list moved, so reconcile each of its installs now: a scope's gate
 * reads the copy its last reconcile left, and a revoked key is honoured until the next one.
 *
 * Active installs only, as the sweep. One that fails or cannot be reached is logged and left due: the
 * sweep retries it until it lands. Never throws.
 */
export async function deliverEntitlements(
  deps: Omit<ReconcileNowDeps, 'admin'> & { admin: ReconcileNowDeps['admin'] & Pick<HostAdmin, 'listScopes'> },
  tenantId: TenantId,
): Promise<void> {
  try {
    const scopes = await deps.admin.listScopes(deps.actor, { tenantId, status: ['active'] });
    const installs = scopes.filter((s) => isPrimaryScope(s) && s.vertical);
    for (let i = 0; i < installs.length; i += DELIVERY_CONCURRENCY) {
      await Promise.all(
        installs.slice(i, i + DELIVERY_CONCURRENCY).map(async (s) => {
          try {
            await reconcileNow(deps, { tenantId, scopeId: s.id });
          } catch (err) {
            console.warn('substrat: an entitlement change has not reached a scope yet; the sweep retries it (#4795)', {
              tenantId,
              scopeId: s.id,
              err: err instanceof Error ? err.message : String(err),
            });
          }
        }),
      );
    }
  } catch (err) {
    console.warn('substrat: could not deliver an entitlement change; the sweep does it (#4795)', {
      tenantId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
