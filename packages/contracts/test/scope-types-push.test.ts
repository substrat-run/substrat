/**
 * Scope types at push and promote (#2993 part 4): the registry carries them, a push is checked
 * against them, the permission diff is made per type and a promote may not drop a held one.
 */
import { describe, expect, it } from 'vitest';
import {
  assertScopeTypesKept,
  buildPermissionRegistry,
  pushedScopeTypeProblems,
  scopeTypesOfManifestJson,
  type PermissionsInput,
} from '../src/deploy.js';
import { diffRegistries, hasRegistryChange, unitemisedRegistryChanges } from '../src/registry-diff.js';
import { scopeTypeNote, scopeTypesDropped, scopeTypesRunning, type ScopeTypeDeclaration } from '../src/scope-types.js';

const mod = (id: string, keys: string[]) =>
  ({ manifest: { id, permissions: keys.map((key) => ({ key, description: key })) } }) as unknown as PermissionsInput['modules'][number];
const role = (key: string, permissions: string[]) =>
  ({ key, permissions, source: 'vertical' }) as unknown as PermissionsInput['roles'][number];

const MODULES = [mod('clinic', ['clinic:book']), mod('record', ['record:read'])];
const ROLES = [role('staff', ['clinic:book']), role('patient', ['record:read'])];
const TYPES: ScopeTypeDeclaration[] = [
  { name: 'record', modules: ['record'], roles: ['patient'], stores: ['GRAPH'] },
  { name: 'home', modules: ['clinic'], roles: ['staff'], children: ['record'] },
];
const registryOf = (scopeTypes?: ScopeTypeDeclaration[]) => buildPermissionRegistry({ modules: MODULES, roles: ROLES, ...(scopeTypes ? { scopeTypes } : {}) });
const manifestOf = (scopeTypes?: ScopeTypeDeclaration[], scopeStores = [{ binding: 'GRAPH' }]) => ({
  modules: MODULES.map((m) => ({ id: m.manifest.id, permissions: m.manifest.permissions })),
  scopeStores,
  registry: registryOf(scopeTypes),
});

describe('the registry carries the declared types', () => {
  it('omits them for a vertical that declares none, and carries them resolved, home first, when it does', () => {
    expect(registryOf()).not.toHaveProperty('scopeTypes');
    expect(registryOf(TYPES).scopeTypes).toEqual([
      { name: 'home', modules: ['clinic'], roles: ['staff'], stores: [], children: ['record'], accepts: ['direct'] },
      { name: 'record', modules: ['record'], roles: ['patient'], stores: ['GRAPH'], children: [], accepts: ['parent'] },
    ]);
    // A coordinator acts on the names, modules, roles, child types and ways in (#2995).
    expect(scopeTypesOfManifestJson(JSON.stringify({ registry: registryOf(TYPES) }))).toEqual([
      { name: 'home', modules: ['clinic'], roles: ['staff'], children: ['record'], accepts: ['direct'] },
      { name: 'record', modules: ['record'], roles: ['patient'], children: [], accepts: ['parent'] },
    ]);
    expect(scopeTypesOfManifestJson(JSON.stringify({ registry: registryOf() }))).toBeUndefined();
    expect(scopeTypesOfManifestJson('{')).toBeUndefined();
  });
});

describe('pushedScopeTypeProblems', () => {
  it('asks nothing of a vertical that declares no types', () => {
    expect(pushedScopeTypeProblems(manifestOf(undefined, []))).toEqual([]);
  });

  it("checks each type's stores against the declared scope stores, both ways", () => {
    expect(pushedScopeTypeProblems(manifestOf(TYPES))).toEqual([]);
    expect(pushedScopeTypeProblems(manifestOf(TYPES, []))).toEqual([
      "scope type 'record' names store 'GRAPH', which runtimeNeeds.scopeStores does not declare",
    ]);
    expect(pushedScopeTypeProblems(manifestOf(TYPES, [{ binding: 'GRAPH' }, { binding: 'FILES' }]))).toEqual([
      "scope store 'FILES' is in no scope type, so no scope would have it. Name it in a type's stores, or drop it from runtimeNeeds.scopeStores",
    ]);
  });

  it("holds each store operation's key to the modules of the type that has the store (#2996)", () => {
    const manifest = manifestOf(TYPES);
    const keyed = (permission: string) => ({
      ...manifest,
      registry: { ...manifest.registry, stores: [{ binding: 'GRAPH', operations: [{ operation: 'read', permission }] }] },
    }) as unknown as Parameters<typeof pushedScopeTypeProblems>[0];
    expect(pushedScopeTypeProblems(keyed('record:read'))).toEqual([]);
    expect(pushedScopeTypeProblems(keyed('clinic:book'))).toEqual([
      "scope type 'record' has store 'GRAPH', whose operation 'read' is called under clinic:book, which no module of this type declares",
    ]);
  });

  it("refuses types that do not hold together against the push's own modules and roles", () => {
    const manifest = manifestOf(TYPES);
    // A registry from another source than the modules: the record type names a module the push does not carry.
    expect(pushedScopeTypeProblems({ ...manifest, modules: manifest.modules.filter((m) => m.id !== 'record') })).toEqual(
      expect.arrayContaining([expect.stringContaining("names module 'record', which this vertical does not declare")]),
    );
    expect(pushedScopeTypeProblems({ ...manifest, modules: undefined })).toEqual([
      'the registry declares scope types, but the manifest carries no modules to check them against',
    ]);
  });
});

describe('the permission diff, made per type', () => {
  it('itemises each type that moved, and none for two versions without types', () => {
    expect(diffRegistries(registryOf(), registryOf()).scopeTypeChanges).toEqual([]);
    const wider: ScopeTypeDeclaration[] = [TYPES[1]!, { ...TYPES[0]!, stores: ['GRAPH', 'FILES'], accepts: ['parent', 'direct'] }];
    const diff = diffRegistries(registryOf(TYPES), registryOf(wider));
    expect(diff.scopeTypeChanges).toMatchObject([{ name: 'record', addedStores: ['FILES'], addedAccepts: ['direct'], isNew: false }]);
    expect(scopeTypeNote(diff.scopeTypeChanges[0]!)).toBe("scope type 'record': has store FILES; is reached direct");
    expect(hasRegistryChange(diff)).toBe(true);
    expect(unitemisedRegistryChanges(registryOf(TYPES), registryOf(wider), diff)).toEqual([]);
    // Declaring types for the first time lists every type as new.
    expect(diffRegistries(registryOf(), registryOf(TYPES)).scopeTypeChanges.map((t) => [t.name, t.isNew])).toEqual([['home', true], ['record', true]]);
  });

  it('itemises an owner role per type moving, and keeps the registry of a type that names none as it was (#3962)', () => {
    expect(registryOf(TYPES).scopeTypes!.some((t) => 'ownerRole' in t)).toBe(false);
    const owned: ScopeTypeDeclaration[] = [{ ...TYPES[0]!, ownerRole: 'patient' }, TYPES[1]!];
    expect(registryOf(owned).scopeTypes!.find((t) => t.name === 'record')).toMatchObject({ ownerRole: 'patient' });
    const diff = diffRegistries(registryOf(TYPES), registryOf(owned));
    expect(diff.scopeTypeChanges).toMatchObject([{ name: 'record', ownerRole: { from: null, to: 'patient' } }]);
    expect(scopeTypeNote(diff.scopeTypeChanges[0]!)).toBe("scope type 'record': seats its owner in patient (was the app's owner role)");
    expect(unitemisedRegistryChanges(registryOf(TYPES), registryOf(owned), diff)).toEqual([]);
  });

  it('names the types whose scopes run a migration, and nothing for a vertical without types', () => {
    const types = registryOf(TYPES).scopeTypes;
    expect(scopeTypesRunning(types, 'record')).toEqual(['record']);
    expect(scopeTypesRunning(undefined, 'record')).toBeUndefined();
  });
});

describe('the promote check, made per type', () => {
  it('refuses a version that does not declare a type a scope holds, home included in one with none', () => {
    const typed = JSON.stringify({ registry: registryOf(TYPES) });
    const untyped = JSON.stringify({ registry: registryOf() });
    expect(scopeTypesDropped(['record'], undefined)).toEqual(['record']);
    expect(scopeTypesDropped(['home'], undefined)).toEqual([]);
    expect(() => assertScopeTypesKept('clinic', ['record'], typed)).not.toThrow();
    expect(() => assertScopeTypesKept('clinic', [], untyped)).not.toThrow();
    expect(() => assertScopeTypesKept('clinic', ['record'], untyped)).toThrow(
      expect.objectContaining({ code: 'precondition_failed', message: expect.stringContaining("scope type 'record'") }),
    );
  });
});
