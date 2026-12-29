/** A moved preview, fork or named environment is reached by no scheduled reconcile, so the move is the one that answers for it. */
import { describe, expect, it, vi } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { reconcileMovedScope, type MovedScopeDeps } from '../src/moved-scope-reconcile.js';

const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
const taken = { connectionId: ulid(), permission: 'due:write' };

const moved = (connectorRevoke: () => Promise<boolean>, scope: object = { kind: 'fork', forkedFrom: ulid() }) => {
  const told: { status: number; message: string }[] = [];
  const revoked = vi.fn(connectorRevoke);
  const reconcileInstance = vi.fn();
  const seatEnvironment = vi.fn(async () => { throw new ControlPlaneError(503, 'the deployment did not answer'); });
  const deps = {
    actor: platformActorId.parse(ulid()),
    // What a seat gathers besides is empty.
    admin: new Proxy<Record<string, unknown>>({
      getScopeRecord: async () => ({ id: node.scopeId, tenantId: node.tenantId, vertical: 'todo', ...scope }),
      listConnectionGrants: async (_a: unknown, _t: unknown, opts?: { takenBackOn?: string }) => (opts?.takenBackOn ? [taken] : []),
      listEnvironments: async () => [{ name: 'qa', production: false }],
      listScopes: async () => [],
      versionManifest: async () => null,
      peerSwitchCarry: async () => ({ fences: {}, switchedOffPeers: [], tenantHeldPeers: [] }),
      connectionReach: async () => 'tenant',
      recordOpsFailure: async (f: { status: number; message: string }) => { told.push(f); },
    }, { get: (known, name) => known[name as string] ?? (async () => []) }),
    deploymentFor: async () => ({ client: { connectorGrants: async () => [taken], connectorRevoke: revoked, reconcileInstance, seatEnvironment, peerGrantsStatus: async () => [] } }),
  } as unknown as MovedScopeDeps;
  return { deps, told, revoked, reconcileInstance, seatEnvironment };
};

describe('a moved scope that is not an install', () => {
  it('has the connection keys taken back taken off its new copy, and nothing else sent', async () => {
    const f = moved(async () => true);
    await reconcileMovedScope(f.deps, node, ulid(), 5_000);
    expect(f.revoked).toHaveBeenCalledExactlyOnceWith({ ...node, ...taken });
    expect(f.reconcileInstance).not.toHaveBeenCalled();
    expect(f.told).toEqual([]);
  });

  it.each([['whose new copy does not answer in time', 20, 1], ['reached once the time is spent', 0, 0]])('%s is told to staff', async (_name, waitMs, asked) => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = moved(() => new Promise(() => {}));
    await reconcileMovedScope(f.deps, node, ulid(), waitMs);
    expect(f.revoked).toHaveBeenCalledTimes(asked);
    expect(f.told).toMatchObject([{ status: 504, message: expect.stringContaining('may not have reached the new copy') }]);
    warned.mockRestore();
  });

  it('of a named environment is seated as one, and a seat that fails is told to staff', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = moved(async () => true, { kind: 'preview', slug: previewScopeSlug('todo', 'qa'), forkedFrom: null });
    await reconcileMovedScope(f.deps, node, ulid(), 5_000);
    expect(f.told).toMatchObject([{ status: 503, message: expect.stringContaining('the deployment did not answer') }]);
    expect(f.seatEnvironment).toHaveBeenCalledTimes(1);
    expect(f.revoked).toHaveBeenCalledTimes(1);
    warned.mockRestore();
  });
});
