/**
 * #2993 part 3: the Durable Object runs its scope's type. The type is fixed in the scope's own
 * `_substrat_meta` at provision and read at wake, so one `ScopeDO` class serves every type of a
 * vertical and each scope runs only its type's modules.
 *
 * Two hosts over `ScopeTypesScopeDO` (worker.ts), whose class declares `SCOPE_TYPE_PERMISSIONS`:
 * a control-plane host, held to the shared `scopeTypesContractSuite` the pure host passes, and a
 * CP-less host, the one a deployed vertical provisions through (`/internal/provision`).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import {
  childScopesContractSuite,
  scopeFamilyContractSuite,
  connectionsEndingContractSuite,
  scopeReturnedContractSuite,
  SCOPE_TYPE_CLINIC_ROLE,
  SCOPE_TYPE_MODULES,
  SCOPE_TYPE_PERMISSIONS,
  SCOPE_TYPE_RECORD_ROLE,
  scopeTypesContractSuite,
} from '@substrat-run/contract-tests';
import { ROLE_NOT_ON_SCOPE_TYPE, tenantOwnerOf, UNSAFE_allowAllChecker, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';

const ownerRoles = [
  { key: SCOPE_TYPE_CLINIC_ROLE, permissions: [permissionKey.parse('perm:scope-type')], source: 'vertical' as const },
  { key: SCOPE_TYPE_RECORD_ROLE, permissions: [permissionKey.parse('scope-type:read-note')], source: 'vertical' as const },
];

scopeTypesContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE_TYPES_SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    checker: UNSAFE_allowAllChecker,
    permissions: SCOPE_TYPE_PERMISSIONS,
  });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return { host, cleanup: async () => host.close() };
});

// #4315 (§5.8): a revoke, a team's delete and an app's archive (its children with it) first run the work done
// as the connection, in the worker and never inside the ControlPlaneDO's unit; a refused change runs none.
scopeReturnedContractSuite('adapter-cloudflare', async (options) => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, checker: UNSAFE_allowAllChecker, ...options });
  return { host, cleanup: async () => host.close() };
});

connectionsEndingContractSuite('adapter-cloudflare', async (options) => {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE_TYPES_SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    checker: UNSAFE_allowAllChecker,
    permissions: SCOPE_TYPE_PERMISSIONS,
    ...options,
  });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return { host, cleanup: async () => host.close() };
});

// #2995: the parent link in the directory, the doors into a child and its store, and a lifecycle that follows the link.
// The real checker: the suite holds that a role at the parent grants nothing in a child. The caller
// reaps a parent's children first (`reapChildrenFirst` above the seam), so the host refuses until then.
childScopesContractSuite(
  'adapter-cloudflare',
  async (scopeStores) => {
    const host = new CloudflareScopeHost({
      scope: env.SCOPE_TYPES_SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      permissions: SCOPE_TYPE_PERMISSIONS,
      scopeStores,
    });
    for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
    return { host, cleanup: async () => host.close() };
  },
  { reapsChildren: false },
);

// K-64: judged in the write that moves one of a family, in the directory and, of a cut-over team, in its own object.
const familyHost = (controlPlane: typeof env.CONTROL_PLANE) => async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE_TYPES_SCOPE, controlPlane, permissions: SCOPE_TYPE_PERMISSIONS });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return { host, cleanup: async () => host.close() };
};
scopeFamilyContractSuite('adapter-cloudflare, the directory', familyHost(env.CONTROL_PLANE));
scopeFamilyContractSuite("adapter-cloudflare, a cut-over team's object", familyHost(env.BACKFILL_CONTROL_PLANE as never), {
  settled: async (t) => {
    const directory = env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName('control-plane'));
    // The team was made after the directory's first fill, so it is filled by itself before the comparison reads it.
    await runInDurableObject(directory, (o) => void (o as unknown as { directoryBackfill: { fillAgain(owner: string): void } }).directoryBackfill.fillAgain(tenantOwnerOf(t)));
    await directory.settleDirectoryMirror();
    await directory.settleDirectoryBackfill();
    await vi.waitFor(async () => {
      await directory.settleDirectoryVerify();
      expect(await directory.directoryVerifyStatus()).toMatchObject({ enabled: true, phase: 'done' });
    });
    await directory.settleDirectoryMirror();
    expect(await directory.cutOverTenantDirectory(t, 'on', 'staff:test')).toMatchObject({ row: { state: 'on' } });
  },
});

describe('scope types through a CP-less provision (#2993 part 3)', () => {
  const t = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());
  const hostFor = (scope = env.SCOPE_TYPES_SCOPE) => {
    const host = new CloudflareScopeHost({ scope, ...(scope === env.SCOPE_TYPES_SCOPE ? { permissions: SCOPE_TYPE_PERMISSIONS } : {}) });
    if (scope === env.SCOPE_TYPES_SCOPE) for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
    return host;
  };
  const provision = (s: ScopeId, scopeType?: string, opts: {
    scope?: typeof env.SCOPE_TYPES_SCOPE;
    ownerRoleKey?: string;
  } = {}) =>
    hostFor(opts.scope).provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: ownerRoles,
      ownerRoleKey: opts.ownerRoleKey ?? (scopeType === 'record' ? SCOPE_TYPE_RECORD_ROLE : SCOPE_TYPE_CLINIC_ROLE),
      ...(scopeType === undefined ? {} : { scopeType }),
    });
  const tablesOf = async (s: ScopeId) =>
    (await hostFor().exportScopeLocal(s)).map((d) => d.name).filter((name) => name.startsWith('st_')).sort();
  const scope = (s: ScopeId) => hostFor().getScope(owner, t, s);

  it('fixes the type the platform names before anything migrates, runs only its modules, and answers it back', async () => {
    const s = scopeId.parse(ulid());
    await expect(provision(s, 'record')).resolves.toMatchObject({ scopeType: 'record' });
    expect(await tablesOf(s)).toEqual(['st_note']);
    await expect((await scope(s)).invoke('scope-type/note', { id: 'n1' })).resolves.toEqual({ id: 'n1' });
    await expect((await scope(s)).invoke('scope-type/book', { id: 'b1' })).rejects.toMatchObject({ code: 'not_found' });
    // A reconcile names no type, keeps the one held and answers it (#4137); naming another is refused.
    await expect(provision(s, undefined, { ownerRoleKey: SCOPE_TYPE_RECORD_ROLE })).resolves.toMatchObject({ scopeType: 'record' });
    await expect(provision(s, 'home')).rejects.toMatchObject({ code: 'conflict' });
    await expect((await scope(s)).invoke('scope-type/note', { id: 'n2' })).resolves.toEqual({ id: 'n2' });
  });

  it("is 'home' when provisioned naming none, as every scope from before types is, and stays it", async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    expect(await tablesOf(s)).toEqual(['st_booking']);
    await expect((await scope(s)).invoke('scope-type/book', { id: 'b1' })).resolves.toEqual({ id: 'b1' });
    await expect(provision(s, 'record')).rejects.toMatchObject({ code: 'conflict' });
    await expect(provision(s, 'home')).resolves.toMatchObject({ scopeType: 'home' });
  });

  it('refuses a type the class does not declare, and fixes nothing', async () => {
    const s = scopeId.parse(ulid());
    await expect(provision(s, 'visit')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(provision(s, 'record')).resolves.toMatchObject({ scopeType: 'record' });
  });

  it('refuses a role of another type at the scope-role doors', async () => {
    const s = scopeId.parse(ulid());
    await provision(s, 'record');
    await expect(hostFor().canAssign(t, s, owner, SCOPE_TYPE_CLINIC_ROLE)).rejects.toMatchObject({ code: 'forbidden' });
    // #4137: the door an app's provision hook seats through, its refusal said as itself.
    await expect(hostFor().assignScopeRole(s, principalId.parse(ulid()), SCOPE_TYPE_CLINIC_ROLE)).rejects.toMatchObject({
      code: 'forbidden',
      extensions: { reason: ROLE_NOT_ON_SCOPE_TYPE },
    });
  });

  it('provisions the scope type and skips an owner role that belongs to another type', async () => {
    const s = scopeId.parse(ulid());
    await expect(provision(s, 'record', { ownerRoleKey: SCOPE_TYPE_CLINIC_ROLE })).resolves.toMatchObject({ scopeType: 'record' });
    expect(await hostFor().hasScopeRoleLocal(t, s, owner)).toBe(false);
    expect(await tablesOf(s)).toEqual(['st_note']);
    await provision(s, 'record');
    expect(await hostFor().hasScopeRoleLocal(t, s, owner)).toBe(true);
  });

  it('reconciles projections and keeps the existing seat when the default owner role belongs to another type', async () => {
    const s = scopeId.parse(ulid());
    const candidate = principalId.parse(ulid());
    await provision(s, 'record');
    await hostFor().provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner: candidate,
      roles: ownerRoles,
      ownerRoleKey: SCOPE_TYPE_CLINIC_ROLE,
      identityLinks: [{ provider: 'test', externalId: 'owner-signed-in', principal: owner }],
    });
    await expect(hostFor().resolveIdentityLocal(t, s, 'test', 'owner-signed-in')).resolves.toMatchObject({ principal: owner });
    expect(await hostFor().hasScopeRoleLocal(t, s, candidate)).toBe(false);
    expect(await hostFor().hasScopeRoleLocal(t, s, owner)).toBe(true);
  });

  it("seats a type's declared owner role where the app's one owner role belongs to another type, and the hand-over asks the same (#3962)", async () => {
    // The class's own declaration is the shared one; the host reads the owner role off its surface.
    const owned = {
      ...SCOPE_TYPE_PERMISSIONS,
      scopeTypes: SCOPE_TYPE_PERMISSIONS.scopeTypes!.map((type) => (type.name === 'record' ? { ...type, ownerRole: SCOPE_TYPE_RECORD_ROLE } : type)),
    };
    const host = new CloudflareScopeHost({ scope: env.SCOPE_TYPES_SCOPE, permissions: owned });
    for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
    const s = scopeId.parse(ulid());
    const home = scopeId.parse(ulid());
    const provisionOn = (id: ScopeId, scopeType: string) =>
      host.provisionScopeLocal({ tenantId: t, scopeId: id, owner, roles: ownerRoles, ownerRoleKey: SCOPE_TYPE_CLINIC_ROLE, scopeType });
    await expect(provisionOn(s, 'record')).resolves.toMatchObject({ scopeType: 'record' });
    expect(await host.hasScopeRoleLocal(t, s, owner)).toBe(true);
    await expect(host.ownerRoleOf(s, SCOPE_TYPE_CLINIC_ROLE)).resolves.toBe(SCOPE_TYPE_RECORD_ROLE);
    // A type that names none keeps the app's one owner role.
    await provisionOn(home, 'home');
    expect(await host.hasScopeRoleLocal(t, home, owner)).toBe(true);
    await expect(host.ownerRoleOf(home, SCOPE_TYPE_CLINIC_ROLE)).resolves.toBe(SCOPE_TYPE_CLINIC_ROLE);
  });

  it('on a class that declares no types, provisions as before and refuses any type but home', async () => {
    const s = scopeId.parse(ulid());
    await expect(provision(s, 'record', { scope: env.SCOPE })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(provision(s, undefined, { scope: env.SCOPE })).resolves.not.toHaveProperty('scopeType');
  });
});

describe('a child through a CP-less provision (#2995)', () => {
  // What a deployed vertical runs: no directory, so the child's own object holds its link, fixed by the
  // platform's provision, and the host's doors judge the child by it.
  const t = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());
  const host = () => {
    const h = new CloudflareScopeHost({ scope: env.SCOPE_TYPES_SCOPE, permissions: SCOPE_TYPE_PERMISSIONS });
    for (const mod of SCOPE_TYPE_MODULES) h.registerModule(mod);
    return h;
  };
  const provision = (
    s: ScopeId,
    scopeType?: string,
    parentScopeId?: ScopeId,
    ownerRoleKey = scopeType === 'record' ? SCOPE_TYPE_RECORD_ROLE : SCOPE_TYPE_CLINIC_ROLE,
  ) =>
    host().provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: ownerRoles,
      ownerRoleKey,
      ...(scopeType === undefined ? {} : { scopeType }),
      ...(parentScopeId === undefined ? {} : { parentScopeId }),
    });
  const door = (caller: ScopeId, child: ScopeId) =>
    host().getChildScope({ parentScopeId: caller, actor: { kind: 'person', principal: owner } }, t, child);

  it("fixes the link in the child's object, refuses a direct request, and opens the door to its parent only", async () => {
    const parent = scopeId.parse(ulid());
    const child = scopeId.parse(ulid());
    const sibling = scopeId.parse(ulid());
    await provision(parent);
    await expect(provision(child, 'record', parent)).resolves.toMatchObject({ scopeType: 'record', parentScopeId: parent });
    await provision(sibling, 'record', parent);
    await expect(host().getScope(owner, t, child)).rejects.toMatchObject({ code: 'forbidden' });
    await expect((await door(parent, child)).invoke('scope-type/note', { id: 'n1' })).resolves.toEqual({ id: 'n1' });
    await expect(door(sibling, child)).rejects.toMatchObject({ code: 'not_found' });
    await expect(door(child, child)).rejects.toMatchObject({ code: 'not_found' });
    // The link is fixed: restated or named by none it stays, another is refused, and a scope
    // provisioned without one is never given one.
    await expect(provision(child, 'record', parent)).resolves.toMatchObject({ parentScopeId: parent });
    // #4137: a reconcile names neither, and is told both. A home scope has neither to tell.
    await expect(provision(child, undefined, undefined, SCOPE_TYPE_RECORD_ROLE)).resolves.toMatchObject({ scopeType: 'record', parentScopeId: parent });
    const home = await provision(parent);
    expect(home).not.toHaveProperty('scopeType');
    expect(home).not.toHaveProperty('parentScopeId');
    await expect(provision(child, undefined, sibling, SCOPE_TYPE_RECORD_ROLE)).rejects.toMatchObject({ code: 'conflict' });
    await expect(provision(parent, undefined, sibling)).rejects.toMatchObject({ code: 'conflict' });
    await expect((await door(parent, child)).invoke('scope-type/note', { id: 'n2' })).resolves.toEqual({ id: 'n2' });
  });
});
