/**
 * What a reconcile delivers, gathered in one place (#1172).
 *
 * Everything a scope is re-provisioned WITH is authoritative platform state, never the
 * caller's: the tenant's entitlements (#310), its identity links (#406), the connection
 * grants and sealing keys that belong to this scope's vertical (#592/#687). Three call
 * sites had already grown their own copy of this gather, and a fourth was about to —
 * which is how a reconcile triggered one way quietly stops delivering what the same
 * reconcile triggered another way does.
 *
 * The gather is here; what to DO with it stays at the call site, because the callers
 * genuinely differ — the repair route mints missing stores first, the drain settles an
 * intent, the sweep records a receipt.
 */
import {
  mayHoldBound,
  retiredKeysOf,
  storedDeployManifest,
  type EntitlementGrant,
  type EntityGrantShape,
  type ModuleId,
  type PlatformActorId,
  type ScopeId,
  type SwitchedOffInUnit,
  type TenantId,
} from '@substrat-run/contracts';
import { seatedEntitlementsOf, switchSubjectOf, type ContractBindingTo, type HostAdmin, type ReconcileOutcome } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { ScriptFormAdmin } from './script-form-hold.js';
import { seatInstance, type ScopeMarks } from './sign-in-record.js';
import { connectionEntityGrantsForScope, connectionGrantsForScope, isRouteMiss, type VerticalClient } from './vertical-client.js';

/** The slice of `HostAdmin` a gather needs. Narrow on purpose: this reads, never writes. */
export interface ReconcileGatherAdmin {
  listEntitlements: (actor: PlatformActorId, tenantId: TenantId) => Promise<EntitlementGrant[]>;
  listIdentityLinks: (
    actor: PlatformActorId,
    tenantId: TenantId,
  ) => Promise<{ tenantId: TenantId }[]>;
  listConnectionGrants: (actor: PlatformActorId, tenantId: TenantId) => Promise<unknown[]>;
  connectionSealingKeys: (tenantId: TenantId, vertical: string, scopeId?: ScopeId) => Promise<unknown[]>;
  versionManifest: (actor: PlatformActorId, verticalSlug: string, versionId: string) => Promise<string | null>;
}

export interface ReconcilePayload {
  entitlements: EntitlementGrant[];
  identityLinks: unknown[];
  connectionGrants: unknown[];
  /** #4857: the narrowed ones, apart (`connectionEntityGrantsForScope`). */
  connectionEntityGrants?: unknown[];
  connectionKeys: unknown[];
  /** #2071: the reached version's reviewed shapes — see {@link reviewedEntityGrants}. */
  entityGrants?: EntityGrantShape[];
}

/**
 * #2071: the entity-grant shapes in the REVIEWED registry of one version — the stored deploy
 * manifest's `registry.entityGrants`, the very object `digests.permission` covers and a promote
 * acknowledges. The only source a reconcile tops holders up from: a shape a vertical's runtime
 * code names instead could declare `bootstrap` where the reviewed registry did not, and top up
 * every sharee with no digest change. `undefined` when the version holds no registry (pushed before
 * registries were), which reconciles nothing; a version the platform does not hold is
 * `not_found`, so the reconcile fails rather than running without it.
 */
export async function reviewedEntityGrants(
  admin: Pick<ReconcileGatherAdmin, 'versionManifest'>,
  actor: PlatformActorId,
  vertical: string,
  versionId: string,
): Promise<EntityGrantShape[] | undefined> {
  const json = await admin.versionManifest(actor, vertical, versionId);
  if (!json) return undefined;
  return storedDeployManifest.parse(JSON.parse(json)).registry?.entityGrants;
}

/**
 * #2185: what the receipt of a reconcile or provision records beside it. Its retirements count as
 * finished when the shapes it carried retire nothing (`retiredKeysOf`), or when the deployment
 * answered that it left none open. Anything else, an answer without the count (a deployment whose
 * `adapter-cloudflare` or `vertical-host` predates it) included, is not finished: the install is judged as still holding the keys its
 * version retires, and the sweep reconciles it again.
 *
 * #2184: and which of the sent shapes the scope has bound through a link: the bootstrap shapes with a
 * table holder (`mayHoldBound`) whose type the deployment answered in `boundShapeTypes`. When the
 * sent shapes have none, that is `[]` without asking; otherwise an answer without the list leaves it
 * unknown, so the gate counts every such shape as bound and the sweep reconciles the install again.
 *
 * App contracts step 5b: and the contract bindings the call delivered (`VerticalClient` says which), so
 * the sweep finds the install due again as soon as the directory's list is another one. A deployment
 * built before the field counts as delivered: only its next version can take the list, and that
 * version's receipt is behind anyway.
 *
 * #4795: and the entitlements it carried, so the sweep finds the install due again once the tenant's
 * list is another one. Likewise counted as delivered whatever the deployment did with them.
 */
export function reconcileOutcomeOf(
  sent: readonly EntityGrantShape[] | undefined,
  answer: { retirementsLeftOpen?: number; boundShapeTypes?: readonly string[]; seatedContracts?: readonly string[] } | null,
  /** #4795: the tenant's entitlements the call carried, which the receipt names. */
  entitlements: readonly EntitlementGrant[],
): ReconcileOutcome {
  const retires = (sent ?? []).some((shape) => retiredKeysOf(shape).length > 0);
  const holding = [...new Set((sent ?? []).filter(mayHoldBound).map((s) => s.entityType))].sort();
  const reported = answer?.boundShapeTypes;
  const boundShapes = holding.length === 0 ? [] : reported ? holding.filter((t) => reported.includes(t)) : undefined;
  return {
    retirementsFinished: !retires || answer?.retirementsLeftOpen === 0,
    ...(boundShapes ? { boundShapes } : {}),
    ...(answer?.seatedContracts ? { contracts: [...answer.seatedContracts] } : {}),
    entitlements: seatedEntitlementsOf(entitlements),
  };
}

/**
 * Gather what a reconcile of this scope must carry.
 *
 * `vertical` null ⇒ no connection material: grants and keys are per-vertical, and a scope
 * bound to nothing has none. The entitlements and links are still the tenant's.
 */
export async function reconcilePayloadFor(
  admin: ReconcileGatherAdmin,
  actor: PlatformActorId,
  scope: { tenantId: TenantId; id: ScopeId; vertical: string | null },
  /** #2071: the version this reconcile reaches, whose reviewed shapes it carries. */
  versionId?: string | null,
): Promise<ReconcilePayload> {
  const entitlements = await admin.listEntitlements(actor, scope.tenantId);
  // The tenant leg is dropped: the vertical is being told about links INTO this tenant,
  // and echoing the id it already knows back at it is noise on every delivery.
  const identityLinks = (await admin.listIdentityLinks(actor, scope.tenantId)).map(
    ({ tenantId: _tenantId, ...link }) => link,
  );
  const grantRecords = scope.vertical ? await admin.listConnectionGrants(actor, scope.tenantId) : [];
  const connectionGrants = scope.vertical ? connectionGrantsForScope(grantRecords as never, scope.vertical, scope.id) : [];
  const connectionEntityGrants = scope.vertical ? connectionEntityGrantsForScope(grantRecords as never, scope.vertical, scope.id) : [];
  const connectionKeys = scope.vertical
    ? await admin.connectionSealingKeys(scope.tenantId, scope.vertical, scope.id)
    : [];
  const entityGrants =
    scope.vertical && versionId ? await reviewedEntityGrants(admin, actor, scope.vertical, versionId) : undefined;
  return {
    entitlements,
    identityLinks,
    connectionGrants: connectionGrants as unknown[],
    connectionEntityGrants: connectionEntityGrants as unknown[],
    connectionKeys,
    ...(entityGrants ? { entityGrants } : {}),
  };
}

/**
 * What a reconcile, provision or restore carries of the switches (#1742): the modules (and,
 * #2029, the peers) the directory records OFF on this one scope. Spread into the call's body, so the deployment
 * switches them off again inside the unit that re-creates the scope's grants. Empty when
 * nothing is recorded off, so a body for a scope never switched off is unchanged.
 */
export interface SwitchCarry {
  switchedOff?: ModuleId[];
  /**
   * Of `switchedOff`, the modules the tenant holds a live tenant-level grant for (#1823). Such a
   * module has nothing in the scope's storage, so the deployment's in-unit OFF finds it held
   * only because the platform says so. Absent when none is.
   */
  tenantHeld?: ModuleId[];
  /**
   * #2029: the peers the directory records OFF on this scope, switched off again in the same
   * unit. A deployment built before the field strips it, and the re-assert after the call
   * switches them off instead. Absent when none is.
   */
  switchedOffPeers?: string[];
  /** Of `switchedOffPeers`, those held on this scope only by a tenant-level grant (#2030). */
  tenantHeldPeers?: string[];
  /**
   * #2045: each recorded-off subject's fence, by tuple subject (`system:<m>`, `vertical:<v>`): the
   * operation id of the call the record holds, so the deployment's in-unit OFF leaves a subject a
   * newer call has moved as that call put it. A deployment built before it strips it.
   */
  switchFences?: Record<string, string>;
  /**
   * App contracts step 5b: the directory's live contract bindings to this scope
   * (`HostAdmin.contractBindingsTo`), carried on every reconcile and provision, an empty list
   * included. The deployment converges the scope's bound markers on it: each listed one written,
   * every other tombstoned, each bound contract's offered keys seated. An empty list is what takes
   * back the marker of a binding that moved away or whose caller retired, so it is never left out.
   * A deployment built before the field strips it, and its markers stay as they were.
   */
  contractBindings?: ContractBindingTo[];
  /** Track B, the end form (`scope-end-form.ts`): on a turned script, the word that the scope exists, so its
   *  reconcile is refused rather than begin an empty scope. Absent on every other script. */
  existing?: true;
}

/** The slice of `HostAdmin` that `switchCarryFor` reads. */
export type SwitchCarryAdmin = Pick<HostAdmin, 'listSystemSwitches' | 'tenantHeldSystemModules' | 'peerSwitchCarry' | 'contractBindingsTo'>;

/**
 * Read the record for one scope, for `SwitchCarry`. The fleet read, narrowed to this scope
 * and `off`, and of those the modules the tenant holds a tenant-level grant for (#1823); then
 * the same for the peers (#2029); then the contract bindings to it (app contracts step 5b).
 * Access-logged like the gather's other reads.
 */
export async function switchCarryFor(
  admin: SwitchCarryAdmin,
  actor: PlatformActorId,
  node: { tenantId: TenantId; scopeId: ScopeId },
): Promise<SwitchCarry> {
  const [rows, peers, contractBindings] = await Promise.all([
    admin.listSystemSwitches(actor, { position: 'off', tenantId: node.tenantId, scopeId: node.scopeId }),
    admin.peerSwitchCarry(actor, node),
    admin.contractBindingsTo(actor, node.tenantId, node.scopeId),
  ]);
  const switchedOff = rows.map((r) => r.moduleId);
  const tenantHeld = switchedOff.length ? await admin.tenantHeldSystemModules(actor, node.tenantId, switchedOff) : [];
  const switchFences: Record<string, string> = Object.fromEntries([
    ...rows.map((r) => [switchSubjectOf('system', r.moduleId), r.operationId]),
    ...Object.entries(peers.fences).map(([v, fence]) => [switchSubjectOf('peer', v), fence]),
  ]);
  return {
    ...(switchedOff.length ? { switchedOff } : {}),
    ...(tenantHeld.length ? { tenantHeld } : {}),
    ...(peers.switchedOffPeers.length ? { switchedOffPeers: peers.switchedOffPeers } : {}),
    ...(peers.tenantHeldPeers.length ? { tenantHeldPeers: peers.tenantHeldPeers } : {}),
    ...(Object.keys(switchFences).length ? { switchFences } : {}),
    contractBindings,
  };
}

/**
 * Run a hosted reconcile or provision, then put the directory's recorded OFF positions back
 * (#1674, #1742).
 *
 * Both run in the vertical's own deployment, and its seat recreates the `system:` grants a
 * wiped scope lost (#1659). So the record is read first and CARRIED into the call (#1742):
 * the deployment switches those modules off inside the seat's own unit, and no sweep of its
 * own can land between the two. The re-assert after the call stays, as the fallback for a
 * deployment built before the field, and it is idempotent: it finds the carried modules
 * already off, and audits the moves the deployment reported instead (`appliedInUnit`).
 *
 * And after it, the connection grants the directory took back on the scope (`resendConnectionRevocations`):
 * the call seats the live ones and takes none away.
 *
 * Every caller of `reconcileInstance`, and every `provisionInstance` whose directory row
 * already exists, goes through this, so no path can forget either half. A re-assert failure
 * throws, so a caller that records a receipt does not record one for a scope it left on.
 *
 * All of it runs while the scope is not being moved (`seatInstance`), at the deployment found for `found`, the scope
 * as the caller read it.
 *
 * Its own narrow admin slice: unlike the gather above, this one writes.
 */
export async function reconcileThenReassert<T extends { switchedOff?: SwitchedOffInUnit[] } | 'unsupported'>(
  admin: Pick<HostAdmin, 'reassertSystemSwitches' | 'listConnectionGrants' | ScopeMarks> & SwitchCarryAdmin & ScriptFormAdmin,
  actor: PlatformActorId,
  found: Parameters<typeof seatInstance>[1],
  client: ConnectionRevocationClient & { readonly scriptRef?: string | undefined },
  kind: 'provision' | 'reconcile',
  reconcile: (carry: SwitchCarry, opts: { deadlineMs?: number }) => Promise<T>,
  /** Whether the scope is known to exist, from the way back of a turned script alone: the script's record says it elsewhere. */
  existing?: boolean,
): Promise<T> {
  const node = { tenantId: found.tenantId, scopeId: found.id };
  return seatInstance({ admin, actor }, found, kind, async (opts) => {
    const known = kind === 'reconcile' && (existing ?? (await knownOnTurned(admin, actor, found.status, found.servingRef ?? client.scriptRef)));
    const result = await reconcile({ ...(await switchCarryFor(admin, actor, node)), ...(known ? { existing: true as const } : {}) }, opts);
    // What the deployment reported switching off in the unit, for the re-assert to audit.
    const appliedInUnit = result === 'unsupported' ? undefined : result.switchedOff;
    await admin.reassertSystemSwitches(actor, node, { appliedInUnit });
    await resendConnectionRevocations(admin, actor, node, client);
    return result;
  }, client.scriptRef);
}

/**
 * Whether the scope's script binds the supervisor class alone, or is being turned so, and the scope has come up:
 * every such scope answered from its facet before the upload, or began there. Never while the script goes back,
 * where the object form has yet to be told of some (`returnScript`).
 */
async function knownOnTurned(admin: ScriptFormAdmin, actor: PlatformActorId, status: string, on: string | undefined): Promise<boolean> {
  if (!on || status === 'provisioning' || !admin.scriptScopeForm) return false;
  const form = await admin.scriptScopeForm(actor, on);
  return form?.state === 'supervised' || form?.state === 'turning';
}

/** What `resendConnectionRevocations` asks the deployment serving the scope. */
export type ConnectionRevocationClient = Pick<VerticalClient, 'connectorGrants' | 'connectorRevoke' | 'connectorGrant' | 'connectorEntityGrant'>;

/**
 * How many removals one `resendConnectionRevocations` sends, all its rounds together. More than that fail it, so a
 * reconcile leaves no receipt and the next one goes on. A move whose reconcile failed calls it once more: 200 at most.
 */
export const CONNECTION_REVOCATIONS_MAX = 100;

/** How often it looks at the copy: the first time, and again after each time it delivered a key given again. */
const RESEND_ROUNDS = 3;

/** The waits before a key given again is delivered a second and a third time. */
export const REGIVE_RETRY_MS: readonly number[] = [100, 400];

/**
 * Take off the scope's serving copy each connection key the directory holds a removal of on this scope and has
 * not given again. A reconcile seats the live scope-wide keys and cannot tell one that was taken back from one it
 * was never told of, so a copy read before the removal would keep it: the directory's tombstones are the proof.
 *
 * Nothing is asked of the deployment when nothing was taken back, and only keys the copy still holds are sent. A
 * deployment built before either route is left as it is: `revokeFromConnection` refuses a removal it cannot take.
 *
 * The copy is read first and the record after it, so a key given again by then is not taken off. One given again
 * later may have reached the copy before its removal did. A grant is recorded before it is delivered, so the record
 * is read once more after the last removal, also when one failed, and whatever is live there by then is delivered
 * again, and tried again: no later reconcile lifts the mark a removal left. That key may have been taken back once
 * more while it was delivered, so then the copy is looked at again.
 */
export async function resendConnectionRevocations(
  admin: Pick<HostAdmin, 'listConnectionGrants'>,
  actor: PlatformActorId,
  node: { tenantId: TenantId; scopeId: ScopeId },
  client: ConnectionRevocationClient,
  max: number = CONNECTION_REVOCATIONS_MAX,
  regiveWaitsMs: readonly number[] = REGIVE_RETRY_MS,
): Promise<void> {
  const readTakenBack = () => admin.listConnectionGrants(actor, node.tenantId, { takenBackOn: node.scopeId });
  const keyOf = (g: { connectionId: string; permission: string }) => `${g.connectionId}\n${g.permission}`;
  let takenBack = await readTakenBack();
  if (takenBack.length === 0) return;
  let left = max;
  try {
    for (let round = 1; round <= RESEND_ROUNDS; round += 1) {
      const held = new Set((await client.connectorGrants(node)).map(keyOf));
      if (!takenBack.some((t) => held.has(keyOf(t)))) return;
      takenBack = await readTakenBack();
      const owed = takenBack.filter((t) => held.has(keyOf(t)));
      if (owed.length === 0) return;
      const sent = new Set<string>();
      let failed: { err: unknown } | undefined;
      try {
        for (const g of owed.slice(0, left)) {
          sent.add(keyOf(g)); // before the call: one that failed may have landed
          await client.connectorRevoke({ ...node, connectionId: g.connectionId, permission: g.permission } as Parameters<ConnectionRevocationClient['connectorRevoke']>[0]);
        }
      } catch (err) {
        failed = { err };
      }
      left -= sent.size;
      const again = await deliverGivenAgain(admin, actor, node, client, (g) => sent.has(keyOf(g)), regiveWaitsMs);
      if (failed) throw failed.err;
      if (owed.length > sent.size) {
        throw new ControlPlaneError(503, `${owed.length - sent.size} more connection grants taken back on scope ${node.scopeId} are still held there; the next reconcile takes them off`);
      }
      if (!again) return;
    }
    throw new ControlPlaneError(503, `connection grants on scope ${node.scopeId} were given again each time they were taken off; the next reconcile compares them once more`);
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 501 || isRouteMiss(e))) return;
    throw e;
  }
}

/** Deliver the live connection grants on the scope that `which` names, each tried again when it fails. Whether there was one. */
async function deliverGivenAgain(
  admin: Pick<HostAdmin, 'listConnectionGrants'>,
  actor: PlatformActorId,
  node: { tenantId: TenantId; scopeId: ScopeId },
  client: ConnectionRevocationClient,
  which: (g: { connectionId: string; permission: string }) => boolean,
  waitsMs: readonly number[],
): Promise<boolean> {
  const live = (await admin.listConnectionGrants(actor, node.tenantId))
    .filter((g) => which(g) && (g.scopeId === null || g.scopeId === node.scopeId));
  for (const g of live) {
    const grant = { ...node, connectionId: g.connectionId, permission: g.permission, ...(g.expiresAt ? { expiresAt: g.expiresAt } : {}) } as Parameters<ConnectionRevocationClient['connectorGrant']>[0];
    for (let attempt = 0; ; attempt += 1) {
      try {
        await (g.entity ? client.connectorEntityGrant({ ...grant, entity: g.entity }) : client.connectorGrant(grant));
        break;
      } catch (err) {
        const wait = waitsMs[attempt];
        if (wait === undefined || (err instanceof ControlPlaneError && err.status > 0 && err.status < 500)) throw err;
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
    }
  }
  return live.length > 0;
}
