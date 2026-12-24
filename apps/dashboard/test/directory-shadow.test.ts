import { describe, expect, it, vi } from 'vitest';
import { compareShadow, directoryFor, type ShadowedRead, type ShadowOutcome } from '../src/directory-shadow.js';

/** A namespace whose one object is `stub`, recording the names it was asked for. */
function namespace(stub: Record<string, unknown>) {
  return { idFromName: (name: string) => ({ name }), get: () => stub } as unknown as DurableObjectNamespace;
}

const active = { id: 't1', slug: 'team', name: 'Team', status: 'active' };

function shadowed(local: Record<string, unknown>, shared: Record<string, unknown>, opts: { rate?: string; random?: () => number; timeoutMs?: number } = {}) {
  const lines: Record<string, unknown>[] = [];
  const ns = directoryFor(
    { CONTROL_PLANE: namespace(local), SHARED_CONTROL_PLANE: namespace(shared), DASHBOARD_DIRECTORY: 'shadow', DASHBOARD_DIRECTORY_SHADOW_RATE: opts.rate ?? '1' },
    { random: opts.random ?? (() => 0), log: (l) => void lines.push(l), timeoutMs: opts.timeoutMs ?? 1000 },
  );
  const stub = ns.get(ns.idFromName('control-plane')) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  return { stub, lines };
}

describe('the dashboard directory mode (#1343, phase 3)', () => {
  it('hands the host its own binding unless shadow is selected, and refuses a mode it does not have', () => {
    const local = namespace({});
    expect(directoryFor({ CONTROL_PLANE: local })).toBe(local);
    expect(directoryFor({ CONTROL_PLANE: local, DASHBOARD_DIRECTORY: 'local' })).toBe(local);
    expect(() => directoryFor({ CONTROL_PLANE: local, DASHBOARD_DIRECTORY: 'remote' })).toThrow(/not a directory mode/);
    // Phase 6's `shared` refuses unless what it rests on is bound and running (directory-shared.test.ts).
    expect(() => directoryFor({ CONTROL_PLANE: local, DASHBOARD_DIRECTORY: 'shared' })).toThrow(/needs SHARED_CONTROL_PLANE/);
  });

  it('shadows nothing without the shared binding or a rate, and says so', () => {
    const local = namespace({});
    const log = vi.fn();
    expect(directoryFor({ CONTROL_PLANE: local, DASHBOARD_DIRECTORY: 'shadow', DASHBOARD_DIRECTORY_SHADOW_RATE: '1' }, { log })).toBe(local);
    expect(directoryFor({ CONTROL_PLANE: local, SHARED_CONTROL_PLANE: namespace({}), DASHBOARD_DIRECTORY: 'shadow' }, { log })).toBe(local);
    expect(log.mock.calls.map(([l]) => (l as { reason: string }).reason)).toEqual(['the shared directory is not bound', 'no shadow rate is set']);
  });
});

describe('compareShadow', () => {
  const memberships = (...m: [string, string][]) => ({ topology: 'central', memberships: m.map(([tenant, principal]) => ({ tenant: { id: tenant }, principal })) });
  const cases: [ShadowedRead, unknown, unknown, ShadowOutcome][] = [
    ['getTenant', active, { ...active }, 'same'],
    ['getTenant', { ...active, status: 'deleting' }, active, 'conflicting'],
    ['getTenant', active, { ...active, name: 'Renamed' }, 'conflicting'],
    // A closing team: the dashboard's own directory never reaps, so it stays `deleting` while the platform's
    // tenant ends as `reaped`. Both refuse everyone, so that is one meaning, not a conflict. A team the
    // platform still holds `active` after the dashboard closed it IS one (teams deleted before #4980).
    ['getTenant', { ...active, status: 'deleting' }, { ...active, status: 'reaped' }, 'same'],
    ['getTenant', { ...active, status: 'deleting' }, { ...active, status: 'deleting' }, 'same'],
    ['getTenant', { ...active, status: 'deleting' }, { ...active, status: 'reaped', name: 'Renamed' }, 'conflicting'],
    ['getTenant', active, { ...active, slug: 't-0000000001' }, 'same'],
    ['getTenant', active, undefined, 'missing'],
    ['getTenant', undefined, active, 'extra'],
    ['resolveIdentity', { principal: 'p1', scopeId: 's1' }, { principal: 'p1', scopeId: null }, 'same'],
    ['resolveIdentity', { principal: 'p1', scopeId: null }, { principal: 'p2', scopeId: null }, 'conflicting'],
    ['resolveIdentity', { principal: 'p1', scopeId: null }, undefined, 'missing'],
    ['identityMemberships', memberships(['t1', 'p1']), memberships(['t1', 'p1']), 'same'],
    ['identityMemberships', memberships(['t1', 'p1'], ['t2', 'p2']), memberships(['t1', 'p1']), 'missing'],
    ['identityMemberships', memberships(['t1', 'p1']), memberships(['t1', 'p1'], ['t9', 'p9']), 'extra'],
    ['identityMemberships', memberships(['t1', 'p1'], ['t2', 'p2']), memberships(['t2', 'p3']), 'conflicting'],
    ['identityTenants', ['t1', 't2'], ['t2', 't1'], 'same'],
    ['identityTenants', ['t1'], [], 'missing'],
    // Scope admission: the tenant row on both sides, by presence and status.
    ['scopeAccessRefusal', active, { ...active, name: 'Renamed' }, 'same'],
    ['scopeAccessRefusal', { ...active, status: 'deleting' }, active, 'conflicting'],
    ['scopeAccessRefusal', { ...active, status: 'deleting' }, { ...active, status: 'reaped' }, 'same'],
    ['scopeAccessRefusal', active, undefined, 'missing'],
    ['scopeAccessRefusal', undefined, active, 'extra'],
  ];
  it.each(cases)('%s: local %j against shared %j is %s', (read, local, shared, outcome) => {
    expect(compareShadow(read, local, shared)).toBe(outcome);
  });
});

describe('the shadowed directory', () => {
  it('answers from the local directory and logs the read and outcome, never who', async () => {
    const shared = { getTenant: vi.fn(async () => ({ ...active, status: 'deleting' })) };
    const { stub, lines } = shadowed({ getTenant: async () => active }, shared);
    expect(await stub.getTenant!('t1')).toEqual(active);
    expect(shared.getTenant).toHaveBeenCalledWith('t1');
    expect(lines).toEqual([{ event: 'dashboard.directory-shadow', read: 'getTenant', outcome: 'conflicting' }]);
  });

  it('keeps the local answer when the shared read fails or is slow', async () => {
    const failing = shadowed({ resolveIdentity: async () => ({ principal: 'p1' }) }, { resolveIdentity: async () => { throw new Error('gone'); } });
    expect(await failing.stub.resolveIdentity!('t1', 'idp', 'sub')).toEqual({ principal: 'p1' });
    const slow = shadowed({ resolveIdentity: async () => ({ principal: 'p1' }) }, { resolveIdentity: () => new Promise(() => undefined) }, { timeoutMs: 5 });
    expect(await slow.stub.resolveIdentity!('t1', 'idp', 'sub')).toEqual({ principal: 'p1' });
    expect([...failing.lines, ...slow.lines].map((l) => l.outcome)).toEqual(['unreachable', 'slow']);
  });

  it('asks the shared side only the sampled shadowed reads, and never to publish a login', async () => {
    const shared = { identityMemberships: vi.fn(async () => ({ topology: 'central', memberships: [] })), defineRole: vi.fn(), getTenant: vi.fn(async () => active) };
    // The local refusal is about the scope itself (not active yet); the tenant is active on both sides.
    const refusal = { code: 'forbidden', message: 'scope is provisioning', reason: 'scope_not_active' };
    const local = {
      identityMemberships: async () => ({ topology: 'central', memberships: [] }),
      defineRole: vi.fn(async () => 'local'),
      scopeAccessRefusal: async () => refusal,
      getTenant: async () => active,
    };
    const { stub, lines } = shadowed(local, shared);
    await stub.identityMemberships!('idp', 'sub', { id: 'a1', actor: 'x', at: 'now', publish: true });
    expect(shared.identityMemberships).toHaveBeenCalledWith('idp', 'sub', { id: 'a1', actor: 'x', at: 'now', publish: false });
    expect(await stub.defineRole!('t1', { key: 'owner' })).toBe('local');
    expect(shared.defineRole).not.toHaveBeenCalled();
    // Scope admission is compared as the shared side's rule: the team's tenant status.
    expect(await stub.scopeAccessRefusal!('t1', 's1')).toBe(refusal);
    expect(shared.getTenant).toHaveBeenCalledWith('t1');
    expect(lines.map((l) => [l.read, l.outcome])).toEqual([['identityMemberships', 'same'], ['scopeAccessRefusal', 'same']]);

    const unsampled = shadowed({ getTenant: async () => active }, shared, { rate: '0.5', random: () => 0.9 });
    shared.getTenant.mockClear();
    await unsampled.stub.getTenant!('t1');
    expect(shared.getTenant).not.toHaveBeenCalled();
    expect(unsampled.lines).toEqual([]);
  });
});
