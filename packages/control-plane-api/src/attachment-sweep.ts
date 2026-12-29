import type { PlatformActorId, ScopeId, TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ORPHAN_SWEEP_UNLICENSED, SETTLED_COPY_STATES, isPrimaryScope, runningVersionOf, unsettledCopyRefusal, type HostAdmin, type OrphanAttachmentOutcome, type OrphanRefusalReason } from '@substrat-run/kernel';
import { listAllScopeScriptCopies, routeOfScope } from './scope-copy-cleanup.js';
import type { ClientScope } from './platform-wire.js';
import { isRouteMiss, type VerticalClient } from './vertical-client.js';

/** What the platform's orphan-attachment reach needs (#2314). */
export interface AttachmentSweepReach {
  admin: HostAdmin;
  actor: PlatformActorId;
  /** The client for one dispatch script, by its name, for one scope's calls. */
  resolveRef: (scriptRef: string, on: ClientScope | null) => Promise<Pick<VerticalClient, 'sweepOrphanAttachments'> | undefined>;
}

const refuse = (reason: OrphanRefusalReason, refused: string): OrphanAttachmentOutcome => ({ refused, reason });

/** The copy-ledger states a move under way leaves by itself; every other unsettled one waits for staff. */
const MOVING_COPY_STATES: readonly string[] = ['pending', 'eligible'];

/**
 * One scope's orphan-attachment pass, reached from the control plane (#2314).
 *
 * The deployment that holds a scope cannot tell on its own that it still SERVES it, and a CP-less
 * one cannot read the copy ledger, so both questions are answered here, from this directory, before
 * any deployment is asked to judge anything:
 * - the scope must be on record, active and primary, bound to a vertical, under an active tenant;
 * - every copy-ledger entry of the scope must be settled (`done` only, the kernel's allowlist): a
 *   copy in another script may hold rows the serving one lacks;
 * - the pass goes to the script the directory routes the scope to (its serving script, else its
 *   bound version's), with no fallback to another script and never to a host here, whose scope
 *   namespace holds none of the scope's rows and would judge every object an orphan.
 * Each of those is a `refused` outcome with its `reason`, a standing condition the sweep counts. A deployment built
 * before the route (501, or a route miss) is `unsupported`. A destructive pass the scope refuses
 * for want of its own dry-run licence (#2350) is `unlicensed`. Anything else throws.
 */
export async function sweepScopeAttachments(
  reach: AttachmentSweepReach,
  tenantId: TenantId,
  scopeId: ScopeId,
  opts: { dryRun: boolean },
): Promise<OrphanAttachmentOutcome> {
  const scope = await reach.admin.getScopeRecord(reach.actor, tenantId, scopeId);
  if (!scope) return refuse('scope-not-on-record', `scope ${scopeId} is not on record in tenant ${tenantId}`);
  if (scope.status !== 'active') return refuse('scope-not-active', `scope ${scopeId} is ${scope.status}`);
  if (!isPrimaryScope(scope)) return refuse('scope-is-a-copy', `scope ${scopeId} is a copy`);
  if (!scope.vertical) return refuse('no-app', `scope ${scopeId} is bound to no app`);
  const tenant = await reach.admin.getTenant(reach.actor, tenantId);
  if (!tenant || tenant.status !== 'active') return refuse('tenant-not-active', `tenant ${tenantId} is ${tenant?.status ?? 'not on record'}`);
  const copies = await listAllScopeScriptCopies(reach.admin, reach.actor, tenantId, scopeId);
  const unsettled = unsettledCopyRefusal(scopeId, copies);
  if (unsettled) {
    const moving = copies.every((c) => SETTLED_COPY_STATES.includes(c.state) || MOVING_COPY_STATES.includes(c.state));
    return refuse(moving ? 'copy-moving' : 'copy-held', unsettled.message);
  }
  const route = await routeOfScope(reach, scope);
  if (!route) return refuse('no-deployment', `no deployment serves scope ${scopeId}`);
  // The version that runs there: the serving pointer's when the scope is on its vertical's serving
  // script, else its bound version (`runningVersionOf`). The deployment refuses a pass whose version
  // is not its own, so a stale or mixed-up script never judges the scope.
  const serving = scope.servingRef ? await reach.admin.verticalServing(reach.actor, scope.vertical) : null;
  const expectedVersionId = runningVersionOf(scope, serving);
  if (!expectedVersionId) return refuse('no-version', `no version is known to run on scope ${scopeId}`);
  const client = await reach.resolveRef(route, scope);
  if (!client) return refuse('deployment-unreachable', `the script serving scope ${scopeId} cannot be reached`);
  try {
    return { swept: await client.sweepOrphanAttachments({ tenantId, scopeId, dryRun: opts.dryRun, copiesSettled: true, expectedVersionId }) };
  } catch (err) {
    if (err instanceof ControlPlaneError) {
      if (err.status === 501 || isRouteMiss(err)) {
        return { unsupported: `the deployment serving scope ${scopeId} predates the orphan-attachment sweep (${err.status}); redeploy it` };
      }
      // #2350: the scope's own storage holds no dry-run licence in force, so the phase dry-runs it.
      if (err.status === 409 && problemReasonOf(err.body) === ORPHAN_SWEEP_UNLICENSED) return { unlicensed: err.message };
      // The deployment's own guards (a copy marker, a lifecycle it holds, a receipt naming another
      // tenant, a version that is not the one routed to, as a promote mid-pass leaves it) refuse with
      // a conflict or a not-found: the same standing kind as the ones above, and never a licence.
      if (err.status === 409 || err.status === 404) return refuse(err.status === 409 ? 'deployment-conflict' : 'deployment-not-found', err.message);
    }
    throw err;
  }
}

/** The `reason` a refusal's problem document carries, or undefined. */
export function problemReasonOf(body: string | undefined): string | undefined {
  try {
    const reason = (JSON.parse(body ?? '') as { reason?: unknown } | null)?.reason;
    return typeof reason === 'string' ? reason : undefined;
  } catch {
    return undefined;
  }
}
