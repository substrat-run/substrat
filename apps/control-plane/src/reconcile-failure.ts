/**
 * K-69: an install its tenant's alarm cannot reconcile, told to staff, in two ways.
 *
 * One that fails on every try (`tellReconcileFailure`).
 *
 * The alarm backs off up to six hours and writes no receipt, so without this the failure is a log line and
 * the install looks like one that is only waiting. One operation-failure row per install and UTC day, from
 * the third try in a row that threw: a promote still landing makes the first ones fail and then passes. The
 * row has no tenant, so only staff read it (#2540), and the pass's failure digest mails it.
 *
 * One its version cannot reconcile at all (`tellCannotReconcile`): it is not retried on a back-off, so nothing
 * counts its tries, and the reason is the version's, so every install of it would say the same at each promote.
 * One row per app and version for a version with no reconcile, and one per version and scope type for a role that
 * type does not declare; each names the first install that met it. The row ages out of the ledger with every
 * other, and is then written once more.
 *
 * No row carries a word of what the app answered or threw (`failureInOurWords`): that text is the app's and may
 * name its customers. The alarm's log line has it.
 */
import { ControlPlaneError, problemReasonOf, type CannotReconcile } from '@substrat-run/control-plane-api';
import { errorCodeOf, type PlatformActorId, type ScopeId } from '@substrat-run/contracts';
import { ROLE_NOT_ON_SCOPE_TYPE, type HostAdmin } from '@substrat-run/kernel';

export const RECONCILE_FAILURE_OPERATION = 'sweep.provision-reconcile';
/** Its own operation, so neither kind of row holds back the other. */
export const CANNOT_RECONCILE_OPERATION = 'sweep.provision-cannot-reconcile';
/** Tries in a row that threw before staff are told. */
export const RECONCILE_FAILURE_TRIES = 3;

/** The refusal reasons that are the platform's own words. An app may answer any other, so no other is repeated. */
const PLATFORM_REASONS: ReadonlySet<string> = new Set([ROLE_NOT_ON_SCOPE_TYPE]);

/**
 * A failed call into an app's deployment, for a row staff read: the status, a code of the platform's own list and
 * a reason of `PLATFORM_REASONS`, never a message. A thrown one is no safer than an answer: what the deployment's
 * code threw rides in the transport's own sentence. Without an answer that refuses, nothing more is said than that
 * the run failed: an answer that did not parse, and a row of our own that could not be written after a good
 * answer, come here too.
 */
export function failureInOurWords(err: unknown): string {
  const answered = err instanceof ControlPlaneError && err.body !== undefined ? err : null;
  const status = err instanceof ControlPlaneError && err.status > 0 ? String(err.status) : undefined;
  const reason = answered ? problemReasonOf(answered.body) : undefined;
  const named = [
    ...(answered ? [answered.problemCode] : [status, errorCodeOf(err)]),
    reason !== undefined && PLATFORM_REASONS.has(reason) ? reason : undefined,
  ].filter((v): v is string => v !== undefined);
  const what = answered ? `the app's deployment answered ${status}` : 'the run failed';
  return `${what}${named.length > 0 ? ` (${named.join(', ')})` : ''}; the log has the words`;
}

/** Why a reconcile failed. `vertical-host`'s own refusal for want of an owner is told apart, since another remedy ends it. */
export function reconcileFailureReason(err: unknown): string {
  return err instanceof ControlPlaneError && err.status === 409 && err.message.startsWith('no owner of record for scope ')
    ? 'the app holds no owner of record for this install (409): re-run the full install'
    : failureInOurWords(err);
}

/**
 * Never throws: a failure that cannot be recorded is a log line, and the reconcile is retried either way.
 * Once a day holds because one install's row is run by its own tenant's alarm alone, which runs its rows one
 * after another: the read below and the write after it are two calls, and a second caller could pass between them.
 */
export async function tellReconcileFailure(
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>,
  actor: PlatformActorId,
  failure: { scopeId: ScopeId; versionId: string | null; tries: number; err: unknown },
): Promise<void> {
  const { scopeId, versionId, tries, err } = failure;
  if (tries < RECONCILE_FAILURE_TRIES) return;
  try {
    const since = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
    const told = await admin.listOpsFailures(actor, { operation: RECONCILE_FAILURE_OPERATION, scopeId, since, limit: 1 });
    if (told.length > 0) return;
    // The digest prints neither the scope nor the version, so the message names them.
    await admin.recordOpsFailure({
      actor,
      operation: RECONCILE_FAILURE_OPERATION,
      tenantId: null,
      scopeId,
      version: versionId,
      status: err instanceof ControlPlaneError && err.status > 0 ? err.status : null,
      code: null,
      message: `scope ${scopeId}, version ${versionId ?? 'not read'}, ${tries} tries in a row: ${reconcileFailureReason(err)}`,
    });
  } catch (e) {
    console.error('provision reconcile: the failure could not be recorded', { scopeId, error: e instanceof Error ? e.message : String(e) });
  }
}

const CANNOT: Record<CannotReconcile, { status: number; reason: string }> = {
  unsupported: { status: 501, reason: "the app's deployment has no reconcile, or keeps no owner of record to run one from (501)" },
  role_not_on_scope_type: { status: 403, reason: "the app's provision hook seats a role this scope type does not declare (403)" },
};

/**
 * Never throws, as `tellReconcileFailure`. Its row is one for every tenant that runs the version, and their alarms
 * run at the same time, so whether it was told already is judged inside the write (`once`), not by a read before it:
 * the key is the operation, the app and the version, with the scope type as the stage for a refused role.
 */
export async function tellCannotReconcile(
  admin: Pick<HostAdmin, 'recordOpsFailure'>,
  actor: PlatformActorId,
  refusal: { scopeId: ScopeId; vertical: string | null; scopeType: string; versionId: string; why: CannotReconcile },
): Promise<void> {
  const { scopeId, vertical, scopeType, versionId, why } = refusal;
  const { status, reason } = CANNOT[why];
  const typed = why === ROLE_NOT_ON_SCOPE_TYPE;
  try {
    await admin.recordOpsFailure({
      actor,
      operation: CANNOT_RECONCILE_OPERATION,
      stage: typed ? scopeType : null,
      tenantId: null,
      scopeId: null,
      vertical,
      version: versionId,
      status,
      code: null,
      message:
        `version ${versionId}${typed ? `, scope type ${scopeType}` : ''}, first met on scope ${scopeId}: ${reason}; ` +
        'asking this version again changes nothing, another version of the app must be bound or served',
      once: true,
    });
  } catch (e) {
    console.error('provision reconcile: a version that cannot reconcile could not be recorded', { scopeId, error: e instanceof Error ? e.message : String(e) });
  }
}
