import type { HostnameBinding, Scope } from '@substrat-run/contracts';
import { ApiError, type Api } from './api';

export class ArchiveBackupFailed extends Error {}

type Action = Parameters<Api['confirmedScopeAction']>[2]['action'];

export function affectedScopes(scope: Scope, scopes: Scope[], action: Action) {
  if (action === 'unarchive' || (action === 'retire' && scope.forkedFrom)) return [scope];
  return [scope, ...scopes.filter((s) => s.parentScopeId === scope.id && s.status !== 'reaped')];
}

export async function retireScope(
  plane: Pick<Api, 'confirmedScopeAction'>,
  scope: Scope,
  scopes: Scope[],
  bindings: HostnameBinding[],
  action: Action = 'retire',
  archiveWithoutBackup = false,
) {
  const family = affectedScopes(scope, scopes, action).map(({ id, status, lifecycleRevision }) => {
    if (!lifecycleRevision) throw new Error('Lifecycle revision unavailable. Reload before continuing.');
    return { id, status, lifecycleRevision, addresses: bindings.filter((h) => h.scopeId === id) };
  });
  const result = await plane.confirmedScopeAction(scope.tenantId, scope.id, {
    action, family, ...(action === 'archive' && archiveWithoutBackup ? { archiveWithoutBackup: true } : {}),
  }).catch((e: unknown) => {
    if (action === 'archive' && !archiveWithoutBackup && e instanceof ApiError && e.status === 502 && e.body) {
      let reason: unknown;
      try { reason = JSON.parse(e.body)?.reason; } catch { /* an interrupted response cannot authorize an exception */ }
      if (reason === 'archive_backup_failed') throw new ArchiveBackupFailed(e.message);
    }
    const detail = e instanceof Error ? e.message : 'Outcome unknown.';
    throw new Error(`${detail} Reload and check the scope and addresses before retrying.`, { cause: e });
  });
  if (result?.storageStranded) throw new Error('The directory changed but some storage could not be removed.');
  if (result?.incomplete || result?.sourceUnknown) {
    throw new Error('Changes may already have taken effect. Erasure replay is incomplete or unverified. Previously erased data may be present.');
  }
  const done = action === 'retire' && scope.forkedFrom ? result?.deleted === scope.id
    : result?.status === (action === 'archive' ? 'archived' : action === 'unarchive' ? 'active' : 'reaped');
  if (!done) throw new Error('Outcome unknown. Reload and check the scope before retrying.');
  return result;
}
