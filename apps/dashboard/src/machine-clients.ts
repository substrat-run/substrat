import { scopeId as scopeIdSchema, type AppMachineClientOutcome, type ScopeId } from '@substrat-run/contracts';
import { ControlPlaneError, type TenantNarrowedControlPlane } from './authority.js';
import { McpReconcileGate } from './mcp-resources.js';
import type { DashboardAppRow } from './module.js';

/**
 * An app's MACHINE client at the team auth-server it signs in at (#3134), registered from its
 * declaration the way its sign-in client is registered at install.
 *
 * The dashboard only says WHEN. The control plane decides the rest from nothing the dashboard
 * sends: the scopes from the version the app runs, the issuer from the sign-in the platform
 * recorded for it (an auth-server of the team's own), and it delivers the secret to the app
 * alone (`app-machine-client.ts` in control-plane-api). So no secret passes through here, and a
 * dashboard caller cannot ask for a scope the app did not declare.
 *
 * ## When
 *
 *   - **Install**: right after the app's `substrat:auth` is delivered, which records its issuer.
 *   - **Identity change**: removed at the auth-server it left, settled at the one it signs in at now.
 *   - **Delete**: removed at the auth-server it signed in at, before its scope is taken offline.
 *   - **Everything else**: the Apps list's pass below settles every app once per isolate per team.
 *     That is how an install that predates this gets its client, and how a new version's changed
 *     declaration reaches the client: a settle converges the scopes on what the app runs NOW.
 *
 * Every one is best-effort, like the MCP registration beside it: an install whose sign-in works
 * must not fail because the machine client did not, and the pass retries what did not land.
 */

type MachineClientControlPlane = Pick<TenantNarrowedControlPlane, 'settleAppMachineClient' | 'removeAppMachineClient'>;

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Say what an operator has to do: a declared scope outside the issuer's ceiling, or an issuer to sign in at. */
function logOutcome(appScopeId: string, outcome: AppMachineClientOutcome): void {
  if (outcome.status === 'ensured' && outcome.withheld.length > 0) {
    console.warn('dashboard: machine client holds fewer scopes than its app declares', {
      appScopeId,
      issuerScopeId: outcome.issuerScopeId,
      withheld: outcome.withheld,
      fix: "add them to the auth server's MACHINE_SCOPES setting",
    });
  }
}

/** Settle one app's machine client; logged and left to the next pass when it fails. */
export async function settleMachineClient(cp: MachineClientControlPlane, appScopeId: ScopeId): Promise<AppMachineClientOutcome | null> {
  try {
    const outcome = await cp.settleAppMachineClient(appScopeId);
    logOutcome(appScopeId, outcome);
    return outcome;
  } catch (e) {
    console.error('dashboard: machine client settle failed', { appScopeId, reason: reasonOf(e) });
    return null;
  }
}

/** Remove one app's machine client at an auth-server of the team; logged when it fails. */
export async function removeMachineClientAt(cp: MachineClientControlPlane, appScopeId: ScopeId, issuerScopeId: ScopeId): Promise<void> {
  try {
    await cp.removeAppMachineClient(appScopeId, issuerScopeId);
  } catch (e) {
    console.error('dashboard: machine client removal failed', { appScopeId, issuerScopeId, reason: reasonOf(e) });
  }
}

/** What one pass did: each app it settled, and each it could not. */
export interface MachineClientsReconcileOutcome {
  settled: string[];
  failed: Array<{ appScopeId: string; reason: string }>;
}

/**
 * Settle every active app of the team that is not itself an auth-server. A deployment too old to
 * answer (501, an auth-server built before machine clients) counts as settled for this pass, so a
 * team that has not redeployed its auth-server is not asked again on every load; anything else
 * that failed is retried by the next load.
 */
export async function reconcileMachineClients(deps: {
  apps: readonly DashboardAppRow[];
  isIssuer: (app: DashboardAppRow) => boolean;
  controlPlane: MachineClientControlPlane;
}): Promise<MachineClientsReconcileOutcome> {
  const out: MachineClientsReconcileOutcome = { settled: [], failed: [] };
  for (const app of deps.apps) {
    if (app.status !== 'active' || deps.isIssuer(app)) continue;
    try {
      logOutcome(app.app_scope_id, await deps.controlPlane.settleAppMachineClient(scopeIdSchema.parse(app.app_scope_id)));
      out.settled.push(app.app_scope_id);
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 501) out.settled.push(app.app_scope_id);
      else out.failed.push({ appScopeId: app.app_scope_id, reason: reasonOf(e) });
    }
  }
  if (out.failed.length) console.error('dashboard: machine client reconcile left apps unsettled', JSON.stringify(out.failed));
  return out;
}

/** The Apps list's once-per-isolate gate for the pass above, per team (`McpReconcileGate` says why per team). */
export const machineClientsReconcile = new McpReconcileGate();
