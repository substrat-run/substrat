import { describe, expect, it, vi } from 'vitest';
import type { HostnameBinding, Scope } from '@substrat-run/contracts';
import { ApiError } from '../src/lib/api';
import { ArchiveBackupFailed, retireScope } from '../src/lib/retire';

describe('retireScope', () => {
  const root = { id: 'S', tenantId: 'T', status: 'active', lifecycleRevision: { epoch: 0, tenant: 0, scope: 1 } } as Scope;
  const child = { ...root, id: 'C', parentScopeId: root.id } as Scope;
  const address = { scopeId: child.id, hostname: 'example.test' } as HostnameBinding;

  it('sends the original family and bindings together without any separate unbind', async () => {
    const confirmedScopeAction = vi.fn().mockResolvedValue({ status: 'reaped' });
    await retireScope({ confirmedScopeAction }, root, [root, child], [address]);
    expect(confirmedScopeAction).toHaveBeenCalledWith('T', 'S', { action: 'retire', family: [
      { id: 'S', status: 'active', lifecycleRevision: { epoch: 0, tenant: 0, scope: 1 }, addresses: [] },
      { id: 'C', status: 'active', lifecycleRevision: { epoch: 0, tenant: 0, scope: 1 }, addresses: [address] },
    ] });
  });

  it.each([{ storageStranded: true }, { incomplete: true }, { sourceUnknown: true }, {}])('refuses to report success for %j', async (result) => {
    const confirmedScopeAction = vi.fn().mockResolvedValue(result);
    await expect(retireScope({ confirmedScopeAction }, root, [], [])).rejects.toThrow();
  });

  it('does not retry or report success after an interrupted request', async () => {
    const confirmedScopeAction = vi.fn().mockRejectedValue(new Error('Connection lost.'));
    await expect(retireScope({ confirmedScopeAction }, root, [], [])).rejects.toThrow(/Reload and check/);
    expect(confirmedScopeAction).toHaveBeenCalledTimes(1);
  });

  it('offers an exception only for a complete archive failure and sends it only after acknowledgement', async () => {
    const failed = new ApiError(502, 'backup failed', undefined, { body: JSON.stringify({ reason: 'archive_backup_failed' }) });
    const confirmedScopeAction = vi.fn().mockRejectedValueOnce(failed).mockResolvedValueOnce({ status: 'archived', archivedAt: null });
    await expect(retireScope({ confirmedScopeAction }, root, [], [], 'archive')).rejects.toBeInstanceOf(ArchiveBackupFailed);
    expect(confirmedScopeAction.mock.calls[0]![2]).not.toHaveProperty('archiveWithoutBackup');
    await retireScope({ confirmedScopeAction }, root, [], [], 'archive', true);
    expect(confirmedScopeAction.mock.calls[1]![2]).toMatchObject({ archiveWithoutBackup: true });
    confirmedScopeAction.mockRejectedValueOnce(failed);
    await expect(retireScope({ confirmedScopeAction }, root, [], [], 'reap', true)).rejects.not.toBeInstanceOf(ArchiveBackupFailed);
    expect(confirmedScopeAction.mock.calls[2]![2]).not.toHaveProperty('archiveWithoutBackup');
  });

  it('requires a revision before making the request', async () => {
    const confirmedScopeAction = vi.fn();
    await expect(retireScope({ confirmedScopeAction }, { ...root, lifecycleRevision: undefined }, [], [])).rejects.toThrow(/revision/);
    expect(confirmedScopeAction).not.toHaveBeenCalled();
  });
});
