import { scopeId } from '@substrat-run/contracts';
import type { TenantNarrowedControlPlane } from './authority.js';

/**
 * What Retry may do with a failed app, decided on its scope as the platform holds it, not on the
 * dashboard's row. `replace`: the scope never became active, so a fresh one stands in for it. `in-place`:
 * the scope is running (or was), so the remaining steps are finished on it. `refuse`: nothing is changed,
 * and the sentence says why.
 */
export type RetryGround = { kind: 'replace' } | { kind: 'in-place' } | { kind: 'refuse'; message: string };

export async function retryGroundOf(
  cp: Pick<TenantNarrowedControlPlane, 'scopeRecord'>,
  appScopeId: string,
): Promise<RetryGround> {
  let scope: Awaited<ReturnType<TenantNarrowedControlPlane['scopeRecord']>>;
  try {
    scope = await cp.scopeRecord(scopeId.parse(appScopeId));
  } catch {
    return { kind: 'refuse', message: "The app's current state could not be read, so nothing was changed. Try again in a moment." };
  }
  // Only what never ran, or is gone, is replaced: no module code ran in it, or nothing is left of it.
  if (!scope || scope.status === 'reaped') return { kind: 'replace' };
  if (scope.status === 'suspended') {
    return { kind: 'refuse', message: 'The app is suspended, not failed to start, so Retry does not replace it. Nothing was changed.' };
  }
  if (scope.status === 'archived' || scope.status === 'archiving') {
    return scope.verticalVersionId
      ? { kind: 'refuse', message: 'The app is offline. Bring it back, or press Delete to remove it. Nothing was changed.' }
      : { kind: 'replace' };
  }
  return scope.status === 'active' || scope.verticalVersionId ? { kind: 'in-place' } : { kind: 'replace' };
}

/** Retry stopped before changing anything, for a reason the person can read. */
export class RetryRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryRefused';
  }
}
