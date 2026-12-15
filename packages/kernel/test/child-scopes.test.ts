/**
 * Child scopes (#2995, K-64): the link rules both hosts read before a provision writes a parent link,
 * and the plan's one-level rule. The hosts' behaviour is `childScopesContractSuite`'s.
 */
import { describe, expect, it } from 'vitest';
import {
  childDoorRefusal,
  childScopeRefusal,
  directAccessRefusal,
  ownerRoleOfScopeType,
  parentlessScopeRefusal,
  provisionedParent,
  scopeTypePlanOf,
  type ParentScopeFacts,
} from '../src/scope-types.js';

const mod = (id: string) => ({ manifest: { id } });
const plan = scopeTypePlanOf({
  modules: [mod('clinic'), mod('record')],
  scopeTypes: [
    { name: 'home', modules: ['clinic'], children: ['record', 'ledger'] },
    { name: 'record', modules: ['record'] },
    { name: 'ledger', modules: ['record'], accepts: ['direct'] },
  ],
});

const PARENT: ParentScopeFacts = { tenantId: 't1', status: 'active', vertical: 'clinic', type: 'home', parentScopeId: null, forkedFrom: null };
const CHILD = { tenantId: 't1', vertical: 'clinic', type: 'record' };

describe('scopeTypePlanOf, for child types', () => {
  it('refuses a child type holding children of its own: one level', () => {
    expect(() =>
      scopeTypePlanOf({
        modules: [mod('clinic'), mod('record')],
        scopeTypes: [
          { name: 'home', modules: ['clinic'], children: ['record'] },
          { name: 'record', modules: ['record'], children: ['record'] },
        ],
      }),
    ).toThrow(/one level deep/);
  });
});

describe('ownerRoleOfScopeType (#3962)', () => {
  const owned = scopeTypePlanOf({
    modules: [mod('clinic'), mod('record')],
    scopeTypes: [
      { name: 'home', modules: ['clinic'], roles: ['person'], children: ['record'], ownerRole: 'person' },
      { name: 'record', modules: ['record'], roles: ['owner'] },
    ],
  });

  it("seats a type's declared owner role, and the app's one owner role on a type or host that names none", () => {
    expect(ownerRoleOfScopeType(owned, 'home', 'owner')).toBe('person');
    expect(ownerRoleOfScopeType(owned, 'record', 'owner')).toBe('owner');
    expect(ownerRoleOfScopeType(scopeTypePlanOf(undefined), 'home', 'owner')).toBe('owner');
  });

  it('refuses a plan whose type seats its owner in a role it does not hold', () => {
    expect(() =>
      scopeTypePlanOf({
        modules: [mod('clinic'), mod('record')],
        scopeTypes: [
          { name: 'home', modules: ['clinic'], roles: ['person'], children: ['record'], ownerRole: 'owner' },
          { name: 'record', modules: ['record'], roles: ['owner'] },
        ],
      }),
    ).toThrow(/seats its owner in role 'owner', which it does not hold/);
  });
});

describe('childScopeRefusal', () => {
  it.each<[string, ParentScopeFacts | undefined, Partial<typeof CHILD>, string, RegExp]>([
    ['an unknown parent', undefined, {}, 'not_found', /unknown parent scope/],
    ["another tenant's scope, answered as unknown", { ...PARENT, tenantId: 't2' }, {}, 'not_found', /unknown parent scope/],
    ['a child of another app', PARENT, { vertical: 'other' }, 'validation_failed', /runs its parent's app/],
    ['a parent that is not active', { ...PARENT, status: 'archived' }, {}, 'conflict', /active scope only/],
    ['a parent that is a copy', { ...PARENT, forkedFrom: 'S0' }, {}, 'conflict', /a copy holds no children/],
    ['a parent that is a child itself', { ...PARENT, parentScopeId: 'S0' }, {}, 'validation_failed', /one level deep/],
    ['a type the parent does not hold', { ...PARENT, type: 'record' }, {}, 'validation_failed', /holds no 'record' children/],
    ['the home type as a child', PARENT, { type: 'home' }, 'validation_failed', /holds no 'home' children/],
  ])('refuses %s', (_, parent, child, code, message) => {
    const refusal = childScopeRefusal(plan, 'S1', parent, { ...CHILD, ...child });
    expect(refusal).toMatchObject({ code, message: expect.stringMatching(message) });
  });

  it("admits a type the parent's type declares, and refuses everything on a host that declares none", () => {
    expect(childScopeRefusal(plan, 'S1', PARENT, CHILD)).toBeNull();
    expect(childScopeRefusal(scopeTypePlanOf(undefined), 'S1', PARENT, CHILD)).toMatchObject({ code: 'validation_failed' });
  });
});

describe('provisionedParent', () => {
  it('fixes the link at the first provision', () => {
    expect(provisionedParent('P', undefined, 'S')).toBe('P');
    expect(provisionedParent(undefined, undefined, 'S')).toBeNull();
    expect(provisionedParent('P', 'P', 'S')).toBe('P');
    expect(provisionedParent(undefined, 'P', 'S')).toBe('P');
    expect(() => provisionedParent('Q', 'P', 'S')).toThrow(/fixed when it is provisioned/);
    expect(() => provisionedParent('P', null, 'S')).toThrow(/has no parent/);
  });
});

describe('the doors', () => {
  it('refuses a direct request to a linked child whose type accepts its parent only', () => {
    expect(directAccessRefusal(plan, 'record', 'P', 'S')).toMatchObject({ code: 'forbidden' });
    expect(directAccessRefusal(plan, 'ledger', 'P', 'S')).toBeNull();
    expect(directAccessRefusal(plan, 'record', null, 'S')).toBeNull();
  });

  it('lets only the recorded parent through the child door, of a type that accepts it, while active', () => {
    const child = { tenantId: 't1', type: 'record', parentScopeId: 'P' };
    const parent = { tenantId: 't1', status: 'active' };
    expect(childDoorRefusal(plan, 't1', 'P', 'S', child, parent)).toBeNull();
    expect(childDoorRefusal(plan, 't1', 'Q', 'S', child, parent)).toMatchObject({ code: 'not_found' });
    expect(childDoorRefusal(plan, 't2', 'P', 'S', child, parent)).toMatchObject({ code: 'not_found' });
    expect(childDoorRefusal(plan, 't1', 'P', 'S', { ...child, type: 'ledger' }, parent)).toMatchObject({ code: 'forbidden' });
    expect(childDoorRefusal(plan, 't1', 'P', 'S', child, { ...parent, status: 'suspended' })).toMatchObject({ code: 'conflict' });
  });
});

describe('a type other than home', () => {
  it('is provisioned under a parent, unless it is a copy, and home never needs one', () => {
    expect(parentlessScopeRefusal('record', null, null, 'S')).toMatchObject({ code: 'validation_failed' });
    expect(parentlessScopeRefusal('record', 'P', null, 'S')).toBeNull();
    expect(parentlessScopeRefusal('record', null, 'C', 'S')).toBeNull();
    expect(parentlessScopeRefusal('home', null, null, 'S')).toBeNull();
  });
});
