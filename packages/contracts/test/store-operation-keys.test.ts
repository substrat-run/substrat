/**
 * #2996 (K-64): the permission key each scope-store operation is called under. What the surface
 * refuses at load, what the registry carries (and omits, so a vertical with no store keeps its
 * digest), what a push refuses about the declared stores, and the proof's place on the wire.
 */
import { describe, expect, it } from 'vitest';
import {
  buildPermissionRegistry,
  definePermissions,
  storeCallRequest,
  unkeyedScopeStoreOffences,
  type ModuleManifest,
  type StoreOperationKeys,
} from '../src/index.js';

/** Only what the readers take off a module: its id and its declared keys. */
const manifest = {
  id: '@test/graph',
  permissions: [
    { key: 'graph:read', description: 'read the graph' },
    { key: 'graph:write', description: 'change the graph' },
  ],
} as unknown as ModuleManifest;
const surface = (stores: StoreOperationKeys[]) => ({ modules: [{ manifest }], roles: [], stores });

describe('store keys on the permission surface (#2996)', () => {
  it.each<[string, StoreOperationKeys[], RegExp]>([
    ['a key no module declares', [{ binding: 'GRAPH', operations: { read: 'graph:admin' } }], /key 'graph:admin' is declared by no module/],
    ['a binding declared twice', [{ binding: 'GRAPH', operations: { read: 'graph:read' } }, { binding: 'GRAPH', operations: { put: 'graph:write' } }], /declared twice/],
    ['a binding with no operation', [{ binding: 'GRAPH', operations: {} }], /declares no operation/],
    ['a reserved operation', [{ binding: 'GRAPH', operations: { 'substrat.wipe': 'graph:write' } }], /not a store operation a vertical may call/],
    ['a binding that is not a binding name', [{ binding: 'graph', operations: { read: 'graph:read' } }], /not a binding name/],
  ])('refuses %s when the surface loads, and where the registry is built', (_, stores, message) => {
    expect(() => definePermissions(surface(stores))).toThrow(message);
    expect(() => buildPermissionRegistry(surface(stores))).toThrow(message);
  });

  it('carries the keys into the registry, sorted, and omits them when none are declared', () => {
    const registry = buildPermissionRegistry(
      surface([
        { binding: 'NOTES', operations: { read: 'graph:read' } },
        { binding: 'GRAPH', operations: { put: 'graph:write', get: 'graph:read' } },
      ]),
    );
    expect(registry.stores).toEqual([
      { binding: 'GRAPH', operations: [{ operation: 'get', permission: 'graph:read' }, { operation: 'put', permission: 'graph:write' }] },
      { binding: 'NOTES', operations: [{ operation: 'read', permission: 'graph:read' }] },
    ]);
    expect(buildPermissionRegistry({ modules: [{ manifest }], roles: [] })).not.toHaveProperty('stores');
  });

  it('a push refuses a declared store with no keys, and keys for a store it does not declare', () => {
    const keyed = [{ binding: 'GRAPH', operations: { read: 'graph:read' } }];
    expect(unkeyedScopeStoreOffences([{ binding: 'GRAPH' }], keyed)).toEqual([]);
    expect(unkeyedScopeStoreOffences([{ binding: 'GRAPH' }], undefined)).toEqual([expect.stringMatching(/'GRAPH' has no permission key/)]);
    expect(unkeyedScopeStoreOffences([], keyed)).toEqual([expect.stringMatching(/names 'GRAPH', which runtimeNeeds.scopeStores does not declare/)]);
  });
});

describe('a store call carries its proof (#2996)', () => {
  const call = { scopeId: '01J00000000000000000000S01', binding: 'GRAPH', operation: 'read' };

  it('admits a proof of the minted shape, or none, and refuses anything else in its place', () => {
    expect(storeCallRequest.safeParse({ ...call, proof: 'sbsp_' + 'A'.repeat(43) }).success).toBe(true);
    expect(storeCallRequest.safeParse(call).success).toBe(true);
    for (const proof of ['sbsp_short', 'sbdl_' + 'A'.repeat(43), 42]) {
      expect(storeCallRequest.safeParse({ ...call, proof }).success, String(proof)).toBe(false);
    }
  });
});
