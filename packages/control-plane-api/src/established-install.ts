/**
 * Whether a scope's install may be provisioned again. An app's `/internal/provision` records an owner seat
 * when it holds none for the scope, which is right for a first install and wrong for a scope that is
 * already in use: its record is owed, not to be made anew.
 *
 * The directory's status tells the two apart. A scope is activated only once a provision has answered, and
 * nothing sets it back, so `provisioning` is a first install, or a retry of one whose answer was lost, and
 * is provisioned without a question. In any other status the app is asked for the scope's owner seat
 * first: with no owner of record the install is not run.
 */
import type { ScopeId, ScopeStatus, TenantId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { VerticalClient } from './vertical-client.js';

/**
 * The refusal to answer with, or null when the provision may go ahead. `vertical` is the client the
 * provision would be sent to, which for a scope in use is the deployment that scope runs on. A client
 * error other than "keeps no owner seat" (501) is thrown, so a seat that cannot be read is never taken
 * for one that is there.
 */
export async function establishedInstallRefusal(
  vertical: Pick<VerticalClient, 'ownerSeat'>,
  scope: { tenantId: TenantId; scopeId: ScopeId; status: ScopeStatus | undefined },
): Promise<string | null> {
  if (scope.status === 'provisioning') return null;
  try {
    if ((await vertical.ownerSeat(scope.tenantId, scope.scopeId)).state !== 'unknown') return null;
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 501) return null;
    throw e;
  }
  return (
    `scope ${scope.scopeId} is already in use and the app holds no owner of record for it, so the install was ` +
    'not run. Do not run it again: platform staff need to read the scope\'s owner seat and restore its sign-in ' +
    'records where the app is served.'
  );
}
