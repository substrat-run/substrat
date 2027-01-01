/** A moved preview, fork or named environment is reached by no scheduled reconcile, so the move is the one that answers for it. */
import { describe, expect, it, vi } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { reconcileMovedScope, type MovedScopeDeps } from '../src/moved-scope-reconcile.js';
import { REGIVE_RETRY_MS, resendConnectionRevocations } from '../src/reconcile.js';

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
      markScopeSettings: async () => ({ mark: 'm', versionId: undefined, servingRef: null }),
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

  it.each([['whose new copy does not answer in time', 20, 1, 'not reconciled in time'], ['reached once the time is spent', 0, 0, 'was not asked']])('%s is told to staff', async (_name, waitMs, asked, why) => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = moved(() => new Promise(() => {}));
    await reconcileMovedScope(f.deps, node, ulid(), waitMs);
    expect(f.revoked).toHaveBeenCalledTimes(asked);
    expect(f.told).toMatchObject([{ status: 504, message: expect.stringMatching(new RegExp(`may not have reached the new copy.*${why}`)) }]);
    warned.mockRestore();
  });

  it('whose removals fail twice is told to staff once, as one that may still hold them', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = moved(async () => { throw new ControlPlaneError(503, 'the deployment did not answer'); });
    await reconcileMovedScope(f.deps, node, ulid(), 5_000);
    expect(f.revoked).toHaveBeenCalledTimes(2);
    expect(f.told).toMatchObject([{ status: 503, message: expect.stringContaining('may still be held there: the deployment did not answer') }]);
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

it('a key given again is delivered again also when a later removal fails', async () => {
  const later = { ...taken, permission: 'due:read' };
  const connectorGrant = vi.fn(async () => {});
  const admin = { listConnectionGrants: async (_a: unknown, _t: unknown, opts?: { takenBackOn?: string }) => (opts?.takenBackOn ? [taken, later] : [{ ...taken, scopeId: node.scopeId }]) };
  const client = {
    connectorGrants: async () => [taken, later],
    connectorRevoke: async ({ permission }: { permission: string }) => { if (permission === later.permission) throw new ControlPlaneError(503, 'no answer'); return true; },
    connectorGrant,
  };
  await expect(resendConnectionRevocations(admin as never, platformActorId.parse(ulid()), node, client as never)).rejects.toThrow('no answer');
  expect(connectorGrant).toHaveBeenCalledExactlyOnceWith({ ...node, ...taken });
});

it('a key given again whose delivery keeps failing is tried three times, and then fails the reconcile', async () => {
  const connectorGrant = vi.fn(async () => { throw new ControlPlaneError(503, 'no answer'); });
  const admin = { listConnectionGrants: async (_a: unknown, _t: unknown, opts?: { takenBackOn?: string }) => (opts?.takenBackOn ? [taken] : [{ ...taken, scopeId: node.scopeId }]) };
  const client = { connectorGrants: async () => [taken], connectorRevoke: async () => true, connectorGrant };
  await expect(resendConnectionRevocations(admin as never, platformActorId.parse(ulid()), node, client as never, undefined, [1, 1])).rejects.toThrow('no answer');
  expect([connectorGrant.mock.calls.length, REGIVE_RETRY_MS]).toEqual([3, [100, 400]]);
});
