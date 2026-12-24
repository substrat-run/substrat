import { describe, it, expect } from 'vitest';
import {
  appMachineClientRemove,
  appMachineClientSettle,
  diffRegistries,
  hasRegistryChange,
  issuerScopeNote,
  issuerScopes,
  issuerScopesOfManifestJson,
  machineClientEnsure,
  permissionDigestOf,
  permissionRegistry,
  pushedIssuerScopeProblems,
  registryDirection,
  unitemisedRegistryChanges,
} from '../src/index.js';

/**
 * An app's declared issuer scopes (#3134): scope tokens of the issuer's machine APIs, never a
 * scope a person grants by signing in, and never one the issuer's comma-separated ceiling
 * could not name.
 */
const ulid = '01J2Q8Z3V9K4W7X2M5N6P7ENV1';

describe('declared issuer scopes (#3134)', () => {
  it('accepts the scopes of the issuer’s machine APIs', () => {
    expect(issuerScopes.safeParse(['read:users', 'users:provision']).success).toBe(true);
  });

  it.each([
    [['openid'], 'a sign-in scope'],
    [['offline_access'], 'a sign-in scope'],
    [['read:users,users:provision'], 'a comma'],
    [['read users'], 'a space'],
    [['read:"users"'], 'a quote'],
    [[''], 'an empty scope'],
    [['read:users', 'read:users'], 'a scope named twice'],
    [Array.from({ length: 33 }, (_, i) => `scope:${i}`), 'more than 32'],
  ])('refuses %j — %s', (scopes) => {
    expect(issuerScopes.safeParse(scopes).success).toBe(false);
    expect(
      machineClientEnsure.safeParse({ tenantId: ulid, scopeId: ulid, appScopeId: ulid, clientName: 'Desk', scopes }).success,
    ).toBe(false);
  });

  it('reads a stored manifest’s declaration, and reads none as an empty list', () => {
    expect(issuerScopesOfManifestJson(JSON.stringify({ issuerScopes: ['read:users', 'openid', 7, 'read:users'] }))).toEqual([
      'read:users',
    ]);
    expect(issuerScopesOfManifestJson(JSON.stringify({ calls: [] }))).toEqual([]);
    expect(issuerScopesOfManifestJson('not json')).toEqual([]);
    expect(issuerScopesOfManifestJson(null)).toEqual([]);
  });
});

describe("the control plane's settle of an app's machine client (#3134, part 2)", () => {
  it('takes no scopes and no issuer from the caller: the body is a rotate flag and nothing else', () => {
    expect(appMachineClientSettle.parse({})).toEqual({});
    expect(appMachineClientSettle.parse({ rotate: true })).toEqual({ rotate: true });
    expect(appMachineClientSettle.safeParse({ scopes: ['read:users'] }).success).toBe(false);
    expect(appMachineClientSettle.safeParse({ issuerScopeId: ulid }).success).toBe(false);
    expect(appMachineClientRemove.safeParse({ issuerScopeId: ulid, scopes: [] }).success).toBe(false);
  });
});

/**
 * Part 4: a version's issuer scopes are part of its permission surface. They travel in the registry
 * (the copy the permission digest covers), so a promote that moves them is refused unacknowledged,
 * and every reader of the version-to-version diff names them.
 */
describe('issuer scopes in the permission surface (#3134, part 4)', () => {
  const base = { permissions: [{ key: 'desk:read', description: 'Read', declaredBy: ['desk'] }], roles: [] as { key: string; permissions: string[] }[], entityGrants: [] };

  it('a push whose declaration and registry copy disagree is refused, in either direction', () => {
    expect(pushedIssuerScopeProblems({ issuerScopes: ['read:users'], registry: {} })).toEqual([
      expect.stringContaining('absent from registry.issuerScopes'),
    ]);
    expect(pushedIssuerScopeProblems({ registry: { issuerScopes: ['read:users'] } })).toEqual([
      expect.stringContaining('no issuerScopes declares it'),
    ]);
    expect(pushedIssuerScopeProblems({ issuerScopes: ['read:users', 'users:provision'], registry: { issuerScopes: ['read:users'] } })).toEqual([
      expect.stringContaining('users:provision'),
    ]);
    // The same set, in another order, and none on either side, are what a push sends.
    expect(pushedIssuerScopeProblems({ issuerScopes: ['users:provision', 'read:users'], registry: { issuerScopes: ['read:users', 'users:provision'] } })).toEqual([]);
    expect(pushedIssuerScopeProblems({ registry: {} })).toEqual([]);
  });

  it('moves the permission digest when declared, and leaves an app that declares none where it was', async () => {
    const none = await permissionDigestOf(permissionRegistry.parse(base));
    expect(await permissionDigestOf(base)).toBe(none);
    expect(await permissionDigestOf(permissionRegistry.parse({ ...base, issuerScopes: ['read:users'] }))).not.toBe(none);
    expect(permissionRegistry.safeParse({ ...base, issuerScopes: ['openid'] }).success).toBe(false);
  });

  it('the diff names a scope gained as a widening and a scope lost as a narrowing', () => {
    const widened = diffRegistries({ ...base, issuerScopes: ['read:users'] }, { ...base, issuerScopes: ['read:users', 'users:provision'] });
    expect(widened.issuerScopeChanges).toEqual([{ scope: 'users:provision', change: 'added' }]);
    expect([hasRegistryChange(widened), registryDirection(widened)]).toEqual([true, 'adds']);
    expect(issuerScopeNote(widened.issuerScopeChanges[0]!)).toContain('MACHINE_SCOPES');

    const narrowed = diffRegistries({ ...base, issuerScopes: ['read:users'] }, base);
    expect(narrowed.issuerScopeChanges).toEqual([{ scope: 'read:users', change: 'removed' }]);
    expect(registryDirection(narrowed)).toBe('removes');
    expect(unitemisedRegistryChanges({ ...base, issuerScopes: ['read:users'] }, base)).toEqual([]);

    expect(hasRegistryChange(diffRegistries({ ...base, issuerScopes: ['b:x', 'a:x'] }, { ...base, issuerScopes: ['a:x', 'b:x'] }))).toBe(false);
  });
});
