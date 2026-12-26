import type { TenantNarrowedControlPlane } from './authority.js';

/**
 * What Retry may do with a failed app, decided on its scope as the platform holds it, not on the
 * dashboard's row. `replace`: the scope never became active, so a fresh one stands in for it. `in-place`:
 * the scope is running (or was), so the remaining steps are finished on it. `refuse`: nothing is changed,
 * and the sentence says why.
 */
export type RetryGround = { kind: 'replace' } | { kind: 'in-place' } | { kind: 'refuse'; message: string };

export async function retryGroundOf(
  cp: Pick<TenantNarrowedControlPlane, 'listLiveScopes'>,
  appScopeId: string,
): Promise<RetryGround> {
  let live: Awaited<ReturnType<TenantNarrowedControlPlane['listLiveScopes']>>;
  try {
    live = await cp.listLiveScopes();
  } catch {
    return { kind: 'refuse', message: "The app's current state could not be read, so nothing was changed. Try again in a moment." };
  }
  const scope = live.find((s) => s.id === appScopeId);
  if (!scope) return { kind: 'replace' };
  if (scope.status === 'suspended') {
    return { kind: 'refuse', message: 'The app is suspended, not failed to start, so Retry does not replace it. Nothing was changed.' };
  }
  return scope.status === 'active' || scope.verticalVersionId ? { kind: 'in-place' } : { kind: 'replace' };
}
