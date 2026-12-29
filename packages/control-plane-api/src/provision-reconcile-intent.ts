/**
 * K-69 (no scheduled walk over tenants), step 5 of rfc/tenant-scale.md §7.5: the platform's half of
 * the on-wake provision reconcile. A scope writes one `provision-reconcile` intent the first time it
 * wakes on a version it has not asked about (`adapter-cloudflare`'s `reconcileOnWake`); the drain
 * that reaches it (the router's kick after the request that woke the scope, or the backstop) runs
 * this handler.
 *
 * The intent is only the wake signal. Whether there is anything to do is read from the directory,
 * with the batched pass's own rule (`provisionReconcileTarget`), so the two cannot disagree: a scope
 * the batched pass already reconciled settles `up-to-date` here and runs nothing, and one this
 * handler reconciled is skipped by the next pass. The reach and the receipt are the batched pass's
 * too (`reconcile` is the control plane's `reconcileOneScope`), so a reconcile runs against the
 * version the scope RUNS (#1653), never against the one its intent named.
 *
 * A throw leaves the intent `pending`: the drain retries it on its next pass and gives up at its
 * attempt ceiling, which files an ops-failure row (#570). Except a refusal no retry can lift on this
 * version (`CannotReconcileVersion`, #4137): the intent settles `failed` on that attempt, which files
 * the terminal ops-failure pair and journals the reason in the scope, and the next version asks again.
 * The batched pass stays on behind its own switch until the progress count has been watched through
 * several promotes, so a scope whose intent gave up is still reached.
 *
 * What no ask covers runs from the tenant's alarm instead (`runOwnedReconcile`, `RECONCILE_OWNER`):
 * an install with no receipt, one whose receipt left something open, and one the warm-up woke that
 * did not ask. Same rule, same reach, same receipt.
 */
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ROLE_NOT_ON_SCOPE_TYPE, isPrimaryScope, provisionReconcileTarget, runningVersionOf, seatedContractsOf, seatedEntitlementsOf, type HostAdmin, type ReconcileOutcome, type ServingPointer } from '@substrat-run/kernel';
import { RUNNING_VERSION_HEADER, platformActorId, verticalSlug, type PlatformActorId, type ProvisionReconcileResult, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { problemReasonOf } from './attachment-sweep.js';
import type { PlatformRequestHandler } from './platform-drain.js';

/**
 * The actor the on-wake handler reads the directory and writes its receipt as. Distinct from the
 * sweep's, as the connection relay's is, so the admin log says which path reconciled an install:
 * a `markScopeProvisioned` row under this id came from the scope's own ask, one under the sweep's
 * from the batched pass. That is the read-only evidence the batched pass is retired on (K-69):
 * `GET /admin-log?action=markScopeProvisioned&actor=<this id>`, beside the progress count.
 */
export const RECONCILE_ON_WAKE_ACTOR: PlatformActorId = platformActorId.parse('01JZ00000000000000000000RW');

/**
 * The actor the control plane's scheduled sweep runs as, the batched reconcile phase included. Named
 * here beside the on-wake actor so the parity reading (`readReconcileParity`) and the worker that
 * runs the sweep read one constant, and a receipt is never misfiled as another path's.
 */
export const PLATFORM_SWEEP_ACTOR: PlatformActorId = platformActorId.parse('01JZ00000000000000000000SW');

/**
 * The actor a tenant's alarm reconciles an install as (K-69, `RECONCILE_OWNER`), so its receipts are told
 * apart in the admin log from the scope's own ask and from the batched pass. The parity reading counts
 * it under `other`.
 */
export const RECONCILE_ALARM_ACTOR: PlatformActorId = platformActorId.parse('01JZ00000000000000000000RA');

export interface InstallReconcileDeps {
  admin: Pick<HostAdmin, 'getScopeRecord' | 'verticalServing' | 'markScopeProvisioned' | 'contractBindingsTo' | 'listEntitlements'>;
  /** Who reads the directory and writes the receipt, so its admin-log row names the path. */
  actor: PlatformActorId;
  /**
   * Reach the scope's deployment and run its reconcile against `target`, the version it runs. Throws
   * on any refusal, as the batched pass's reach does: a silent return would write a receipt for a
   * reconcile that never ran.
   */
  reconcile: (tenantId: TenantId, scopeId: ScopeId, target: string) => Promise<'unsupported' | ReconcileOutcome>;
}

export interface OwnedReconcileDeps extends InstallReconcileDeps {
  /**
   * Told of a run that ended because `versionId` seats a role the scope's type does not declare (#4137): the run
   * is `done`, so nothing else says it. Not told of a version with no reconcile: nothing failed. Must not throw.
   */
  cannotReconcile?: (versionId: string) => Promise<void>;
}

export interface ProvisionReconcileIntentDeps extends InstallReconcileDeps {
  /** The switch (`PROVISION_RECONCILE_ON_WAKE`). Off: settled without reconciling, and the batched pass reconciles. */
  enabled: boolean;
  /** The control plane's drain attribution for an app running broker-live. */
  deliveryPath?: ProvisionReconcileResult['deliveryPath'];
}

/** `PROVISION_RECONCILE_ON_WAKE`: on unless it says `off` (or `0`, `false`). */
export function reconcileOnWakeEnabled(raw: string | undefined): boolean {
  const v = raw?.trim().toLowerCase();
  return !(v === 'off' || v === '0' || v === 'false');
}

/**
 * `PROVISION_RECONCILE_WAKE_ONLY` (#3540): the one app whose installs the batched phase leaves to this
 * handler (`runPlatformSweep`'s `provisionReconcileWakeOnly`). Unset, empty, not one vertical slug (a
 * list included) or with this handler switched off, it is `undefined` and the phase reconciles every
 * app as before: leaving an app to a handler that settles every ask `switched-off` would leave its
 * installs to nobody. Unsetting it is the restore; the next pass takes the app's installs back.
 */
export function reconcileWakeOnlyOf(raw: string | undefined, onWakeEnabled: boolean): string | undefined {
  if (!onWakeEnabled) return undefined;
  const parsed = verticalSlug.safeParse(raw?.trim());
  return parsed.success ? parsed.data : undefined;
}

/**
 * #4137: a reconcile the deployment refused for a reason no retry against the same version can lift:
 * the app's provision hook seats a role the scope's type does not declare (`ROLE_NOT_ON_SCOPE_TYPE`).
 * A scope's type is fixed at its first provision and the roles each type holds are the version's
 * declaration, so asking again re-runs the same code to the same refusal. Thrown by `reconcileInstall`
 * so each reach ends it in its own way: the drain settles the intent `failed`, the alarm stops.
 * A transient refusal (a 5xx, an unreachable deployment, any other 4xx) is not one, and still retries;
 * nor is this refusal from a deployment that does not state it runs the due version (`cannotReconcile`).
 */
export class CannotReconcileVersion extends Error {
  constructor(
    readonly versionId: string,
    readonly detail: string,
  ) {
    super(
      `the app's provision hook at version ${versionId} seats a role this scope's type does not declare, so a retry cannot succeed ` +
        `until a version of the app seats on each scope only the roles that scope's type declares (the platform's own seats ran): ${detail}`,
    );
    this.name = 'CannotReconcileVersion';
  }
}

/** How much of the app's own sentence is carried into a journal, a failure row and a log line. */
export const APP_DETAIL_MAX_CHARS = 300;

/**
 * The refusal's own sentence, from the problem document the deployment answered with. It is the app's
 * text, not ours: one line, no control characters, at most `APP_DETAIL_MAX_CHARS`, and quoted as what
 * the app's deployment said, before it reaches the intent's `lastError`, the ops-failure row or a log.
 */
function problemDetailOf(e: ControlPlaneError): string {
  let raw = e.message;
  try {
    const detail = (JSON.parse(e.body ?? '') as { detail?: unknown } | null)?.detail;
    if (typeof detail === 'string' && detail !== '') raw = detail;
  } catch {
    // not JSON: the message
  }
  const line = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...line];
  const capped = chars.length > APP_DETAIL_MAX_CHARS ? `${chars.slice(0, APP_DETAIL_MAX_CHARS).join('')}…` : line;
  return `the app's deployment said: "${capped}"`;
}

/**
 * `e`, when it is a refusal no retry on `versionId` can lift, as `CannotReconcileVersion`; else null.
 * Only when the deployment that refused states it runs `versionId` (`RUNNING_VERSION_HEADER`): mid-promote
 * an isolate on the old code can still answer, and its refusal says nothing about the version that may
 * fix it. A deployment that names another version, or none (a host too old to say), is retried as before.
 */
function cannotReconcile(e: unknown, versionId: string): CannotReconcileVersion | null {
  if (!(e instanceof ControlPlaneError) || e.status !== 403) return null;
  if (problemReasonOf(e.body) !== ROLE_NOT_ON_SCOPE_TYPE) return null;
  if (e.headers?.get(RUNNING_VERSION_HEADER) !== versionId) return null;
  return new CannotReconcileVersion(versionId, problemDetailOf(e));
}

export function provisionReconcileHandler(deps: ProvisionReconcileIntentDeps): PlatformRequestHandler {
  const done = (result: ProvisionReconcileResult) => ({
    status: 'done' as const,
    result: deps.deliveryPath === undefined ? result : { ...result, deliveryPath: deps.deliveryPath },
  });
  return async (ctx) => {
    if (!deps.enabled) return done({ outcome: 'switched-off' });
    try {
      return done(await reconcileInstall(deps, ctx.tenantId, ctx.scopeId));
    } catch (e) {
      if (!(e instanceof CannotReconcileVersion)) throw e;
      // Terminal: the drain files the ops-failure pair once and journals this sentence on the intent. The
      // result names the version, so the scope's next wake on it asks nothing more (`reaskDue`).
      const result: ProvisionReconcileResult = { outcome: 'cannot-reconcile', versionId: e.versionId, reason: ROLE_NOT_ON_SCOPE_TYPE };
      return {
        status: 'failed',
        result: deps.deliveryPath === undefined ? result : { ...result, deliveryPath: deps.deliveryPath },
        error: e.message,
        failure: { origin: 'platform', code: 'forbidden', permission: null },
      };
    }
  };
}

/** What one install is owed, read from the directory now: a reconcile against `due`, or the settled answer. */
async function judgeInstall(
  deps: InstallReconcileDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
): Promise<{ due: string; routedBy: { ref: string | null } } | { settled: ProvisionReconcileResult }> {
  const notAnInstall = (reason: string) => ({ settled: { outcome: 'not-an-install' as const, reason } });
  const rec = await deps.admin.getScopeRecord(deps.actor, tenantId, scopeId);
  // The drain already holds an inactive scope's intents and settles a copy's inert (#1713, #2005);
  // said again here, since a reconcile with platform authority is the one place it must not slip.
  if (!rec) return notAnInstall('the scope has no directory record');
  if (!rec.vertical) return notAnInstall('the scope is bound to no app');
  if (rec.status !== 'active') return notAnInstall(`the scope is ${rec.status}`);
  if (!isPrimaryScope(rec)) return notAnInstall('the scope is a preview or a fork');
  // Only a scope on the stable serving script can run anything but its bound version.
  const state = rec.servingRef ? await deps.admin.verticalServing(deps.actor, rec.vertical) : null;
  const serving: ServingPointer | null = state
    ? { ref: state.ref, versionId: state.versionId, ...(state.earlier ? { earlier: state.earlier } : {}) }
    : null;
  const contracts = seatedContractsOf(await deps.admin.contractBindingsTo(deps.actor, tenantId, scopeId));
  const entitlements = seatedEntitlementsOf(await deps.admin.listEntitlements(deps.actor, tenantId));
  const due = provisionReconcileTarget(rec, serving, contracts, entitlements);
  return due ? { due: due.target, routedBy: { ref: rec.servingRef ?? null } } : { settled: { outcome: 'up-to-date', versionId: runningVersionOf(rec, serving) } };
}

async function reconcileInstall(deps: InstallReconcileDeps, tenantId: TenantId, scopeId: ScopeId): Promise<ProvisionReconcileResult> {
  const judged = await judgeInstall(deps, tenantId, scopeId);
  if ('settled' in judged) return judged.settled;
  let outcome: Awaited<ReturnType<InstallReconcileDeps['reconcile']>>;
  try {
    outcome = await deps.reconcile(tenantId, scopeId, judged.due);
  } catch (e) {
    throw cannotReconcile(e, judged.due) ?? e;
  }
  // A 501: nothing ran, so nothing is recorded, as the batched pass counts it. Settled, since asking
  // again changes nothing until another version is bound or served.
  if (outcome === 'unsupported') return { outcome: 'unsupported', versionId: judged.due };
  // The version reconciled against, read before the call, as the pass marks it (#1653).
  await deps.admin.markScopeProvisioned(deps.actor, tenantId, scopeId, judged.due, { ...outcome, routedBy: judged.routedBy });
  return { outcome: 'reconciled', versionId: judged.due };
}

/**
 * One run of an install's `reconcile` row on its tenant's alarm (K-69, `RECONCILE_OWNER`). `retry` when
 * the install is still owed something after the reconcile: a retirement or a bound shape left open, or a
 * receipt withheld while a switch's re-assert is owed (#2045). The alarm then backs off, as it does on a
 * throw. Everything else is `done`, an app that cannot reconcile at all included: the next bind or
 * promote makes it due again.
 */
export async function runOwnedReconcile(deps: OwnedReconcileDeps, tenantId: TenantId, scopeId: ScopeId): Promise<'done' | 'retry'> {
  let result: ProvisionReconcileResult;
  try {
    result = await reconcileInstall(deps, tenantId, scopeId);
  } catch (e) {
    if (!(e instanceof CannotReconcileVersion)) throw e;
    // #4137: no back-off can lift it; the next bind or promote makes the install due again.
    console.warn(JSON.stringify({ event: 'provision-reconcile.cannot-pass', tenantId, scopeId, versionId: e.versionId, message: e.message }));
    await deps.cannotReconcile?.(e.versionId);
    return 'done';
  }
  // Counted, not an error, as in the batched phase: the version answered exactly that it has no reconcile.
  if (result.outcome === 'unsupported') console.log(JSON.stringify({ event: 'provision-reconcile.unsupported', tenantId, scopeId, versionId: result.versionId }));
  if (result.outcome !== 'reconciled') return 'done';
  return 'due' in (await judgeInstall(deps, tenantId, scopeId)) ? 'retry' : 'done';
}
