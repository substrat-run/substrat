import { describe, expect, it } from 'vitest';
import { declaredEntitlementHeld, declaredEntitlementSource, declaredEntitlementsRefusal } from '../src/declared-entitlements.js';

// K-82, #1343 phase 2b: the dashboard's two entitlements as a constant of its host.
describe('declared entitlements', () => {
  it('answers only from the declared set while on, never falling back to the stored grants', () => {
    let on = true;
    const source = declaredEntitlementSource(['invites', 'dashboard'], () => on);
    expect(source.keys).toEqual(['dashboard', 'invites']);
    expect(declaredEntitlementHeld(source, 'dashboard')).toBe(true);
    // A key the set does not name is NOT held: `false`, not `undefined`, so no stored row is read.
    expect(declaredEntitlementHeld(source, 'billing')).toBe(false);
    on = false;
    expect(declaredEntitlementHeld(source, 'dashboard')).toBeUndefined();
    expect(declaredEntitlementHeld(undefined, 'dashboard')).toBeUndefined();
  });

  it('refuses a switch it cannot read rather than admitting', () => {
    const source = declaredEntitlementSource(['dashboard'], () => {
      throw new Error('env unreadable');
    });
    expect(() => declaredEntitlementHeld(source, 'dashboard')).toThrow('env unreadable');
  });

  it.each([
    [[], /none declared/],
    [['dashboard', 'dashboard'], /declared twice/],
    [[''], /not an entitlement key/],
    [[' dashboard'], /not an entitlement key/],
    [[7], /not an entitlement key/],
  ])('refuses %j at construction', (keys, why) => {
    expect(declaredEntitlementsRefusal(keys)).toMatch(why);
    expect(() => declaredEntitlementSource(keys as string[], () => true)).toThrow(why);
  });
});
