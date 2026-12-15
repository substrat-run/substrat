/**
 * Scope types (#2993): the declaration `definePermissions` checks at load, and the one resolved
 * shape every reader takes, the implicit home type included.
 */
import { describe, expect, it } from 'vitest';
import { definePermissions, type PermissionsInput } from '../src/deploy.js';
import { HOME_SCOPE_TYPE, scopeTypeOffences, scopeTypesOf, type ScopeTypeDeclaration } from '../src/scope-types.js';

/** A manifest's keys are branded, so a fixture builds the shape and casts once. */
const mod = (id: string, keys: string[]) =>
  ({ manifest: { id, permissions: keys.map((key) => ({ key, description: key })) } }) as unknown as PermissionsInput['modules'][number];
const role = (key: string, permissions: string[]) =>
  ({ key, permissions, source: 'vertical' }) as unknown as PermissionsInput['roles'][number];

// The clinic of #2992: the home scope holds staff and bookings, a record is a child with its own people.
const MODULES = [mod('clinic', ['clinic:book', 'clinic:admin']), mod('record', ['record:read', 'record:write'])];
const ROLES = [role('staff', ['clinic:book']), role('administrator', ['clinic:book', 'clinic:admin']), role('patient', ['record:read']), role('clinician', ['record:read', 'record:write'])];
const TYPES: ScopeTypeDeclaration[] = [
  { name: 'home', modules: ['clinic'], roles: ['staff', 'administrator'], children: ['record'] },
  { name: 'record', modules: ['record'], roles: ['patient', 'clinician'], stores: ['GRAPH'], accepts: ['parent', 'direct'] },
];
const surface = (scopeTypes?: ScopeTypeDeclaration[]) => ({ modules: MODULES, roles: ROLES, scopeTypes });

describe('scopeTypesOf', () => {
  it('gives a vertical that declares none one implicit home type holding everything it declares', () => {
    expect(scopeTypesOf(surface())).toEqual([
      {
        name: HOME_SCOPE_TYPE,
        modules: ['clinic', 'record'],
        roles: ['administrator', 'clinician', 'patient', 'staff'],
        stores: null,
        children: [],
        accepts: ['direct'],
        ownerRole: null,
        implicit: true,
      },
    ]);
  });

  it('resolves a declaration with its defaults, home first', () => {
    expect(scopeTypesOf(surface([...TYPES].reverse()))).toEqual([
      { name: 'home', modules: ['clinic'], roles: ['administrator', 'staff'], stores: [], children: ['record'], accepts: ['direct'], ownerRole: null, implicit: false },
      { name: 'record', modules: ['record'], roles: ['clinician', 'patient'], stores: ['GRAPH'], children: [], accepts: ['direct', 'parent'], ownerRole: null, implicit: false },
    ]);
    // #3962: a declared owner role is carried as written.
    expect(scopeTypesOf(surface([{ ...TYPES[0]!, ownerRole: 'administrator' }, TYPES[1]!]))[0]).toMatchObject({ ownerRole: 'administrator' });
  });
});

describe('scopeTypeOffences', () => {
  const [home, record] = TYPES as [ScopeTypeDeclaration, ScopeTypeDeclaration];
  it.each<[string, ScopeTypeDeclaration[], RegExp]>([
    ['an empty list', [], /scopeTypes is empty/],
    ['no home type', [{ ...record, name: 'records' }, { ...record, name: 'other' }], /no scope type is named 'home'/],
    ['a name that is not a slug', [home, { ...record, name: 'Record' }], /lowercase slug/],
    ['a name declared twice', [home, record, record], /'record' is declared twice/],
    ['a type running no module', [{ ...home, modules: ['clinic'] }, { ...record, modules: [] }], /runs no module/],
    ['an undeclared module', [{ ...home, modules: ['clinic', 'billing'] }, record], /module 'billing', which this app does not declare/],
    ['an undeclared role', [{ ...home, roles: ['staff', 'administrator', 'owner'] }, record], /role 'owner', which this app does not declare/],
    ['a role holding a key no module of its type declares', [{ ...home, roles: ['staff', 'administrator', 'clinician'] }, record], /role 'clinician', whose keys 'record:read', 'record:write' no module/],
    ['a store not named by its binding', [home, { ...record, stores: ['graph'] }], /store 'graph'/],
    ['home named as a child', [{ ...home, children: ['record'] }, { ...record, children: ['home'] }], /names 'home' as a child/],
    ['an undeclared child type', [{ ...home, children: ['record', 'visit'] }, record], /child type 'visit', which is not declared/],
    ['a type that is no type\'s child', [{ ...home, children: [] }, record], /'record' is no type's child/],
    ['home reached through a parent', [{ ...home, accepts: ['parent'] }, record], /'home' accepts 'parent'/],
    ['home reached by the app through a parent', [{ ...home, accepts: ['direct', 'app'] }, record], /'home' accepts 'app'/],
    ['a type reached by nothing', [home, { ...record, accepts: [] }], /accepts nothing/],
    ['a module in no type', [{ ...home, modules: ['clinic'] }, { ...record, modules: ['clinic'], roles: [] }], /module 'record' is in no scope type/],
    ['a role in no type', [home, { ...record, roles: ['clinician'] }], /role 'patient' is in no scope type/],
    ['a list naming one thing twice', [{ ...home, modules: ['clinic', 'clinic'] }, record], /lists module 'clinic' twice/],
    // #2995: children are one level deep, so a child type, its own kind included, holds none.
    ['a child type holding children', [home, { ...record, children: ['record'] }], /'record' is a child type and declares children of its own/],
    // #3962: the owner is seated in a role the type holds, never one of another type's.
    ['an owner role the type does not hold', [{ ...home, ownerRole: 'clinician' }, record], /seats its owner in role 'clinician', which it does not hold/],
  ])('refuses %s', (_, types, offence) => {
    expect(scopeTypeOffences(surface(types))).toContainEqual(expect.stringMatching(offence));
  });

  it('finds nothing wrong with the clinic, or with a vertical that declares no types', () => {
    expect(scopeTypeOffences(surface(TYPES))).toEqual([]);
    expect(scopeTypeOffences(surface())).toEqual([]);
  });

  it('lets a module and a role sit in more than one type', () => {
    const shared = [{ ...TYPES[0]!, modules: ['clinic', 'record'], roles: ['staff', 'administrator', 'patient'] }, TYPES[1]!];
    expect(scopeTypeOffences(surface(shared))).toEqual([]);
  });
});

describe('definePermissions', () => {
  it('refuses to load a surface whose scope types do not hold together, and returns one that does', () => {
    expect(() => definePermissions({ modules: MODULES, roles: ROLES, scopeTypes: [TYPES[1]!] })).toThrow(/no scope type is named 'home'/);
    const input = { modules: MODULES, roles: ROLES, scopeTypes: TYPES };
    expect(definePermissions(input)).toBe(input);
  });
});
