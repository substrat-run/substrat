/** A moved preview or fork is reached by no scheduled reconcile, so the move is the one that answers for it. */
import { describe, expect, it, vi } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { reconcileMovedScope, type MovedScopeDeps } from '../src/moved-scope-reconcile.js';

const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const taken = { connectionId: ulid(), permission: 'due:write' };

const fork = (connectorRevoke: () => Promise<boolean>) => {
  const told: { status: number; message: string }[] = [];
  const revoked = vi.fn(connectorRevoke);
  const reconcileInstance = vi.fn();
  const deps = {
    actor: platformActorId.parse(ulid()),
    admin: {
      getScopeRecord: async () => ({ id: node.scopeId, tenantId: node.tenantId, vertical: 'todo', kind: 'fork', forkedFrom: ulid() }),
      listConnectionGrants: async (_a: unknown, _t: unknown, opts?: { takenBackOn?: string }) => (opts?.takenBackOn ? [taken] : []),
      recordOpsFailure: async (f: { status: number; message: string }) => { told.push(f); },
    },
    deploymentFor: async () => ({ client: { connectorGrants: async () => [taken], connectorRevoke: revoked, reconcileInstance } }),
  } as unknown as MovedScopeDeps;
  return { deps, told, revoked, reconcileInstance };
};

describe('a moved preview or fork', () => {
  it('has the connection keys taken back taken off its new copy, and nothing else sent', async () => {
    const f = fork(async () => true);
    await reconcileMovedScope(f.deps, node, ulid(), 5_000);
    expect(f.revoked).toHaveBeenCalledExactlyOnceWith({ ...node, ...taken });
    expect(f.reconcileInstance).not.toHaveBeenCalled();
    expect(f.told).toEqual([]);
  });

  it.each([['whose new copy does not answer in time', 20, 1], ['reached once the time is spent', 0, 0]])('%s is told to staff', async (_name, waitMs, asked) => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fork(() => new Promise(() => {}));
    await reconcileMovedScope(f.deps, node, ulid(), waitMs);
    expect(f.revoked).toHaveBeenCalledTimes(asked);
    expect(f.told).toMatchObject([{ status: 504, message: expect.stringContaining('may still be held there') }]);
    warned.mockRestore();
  });
});
