/**
 * #3161: the module manifests' `delegations` carried in the permission registry, from the build to
 * the push boundary to the reader, and itemised by the promote diff. A vertical that delegates
 * nothing builds the registry it built before, so its permission digest does not move.
 */
import { describe, expect, it } from 'vitest';
import {
  buildPermissionRegistry,
  delegationsOf,
  permissionRegistry,
  pushedDelegationProblems,
  pushedPermissionRegistry,
  type DeployModuleDeclaration,
  type PermissionRegistry,
  type PermissionsInput,
} from '../src/deploy.js';
import { delegationNote, diffRegistries, hasRegistryChange, registryDirection, unitemisedRegistryChanges, type RegistryLike } from '../src/registry-diff.js';
import { manifestDelegation } from '../src/manifest.js';

type Delegation = { actor: string; permissions: string[] | 'own'; channels?: ('mcp' | 'peer')[] };

const KEYS = [
  { key: 'notes:read', description: 'Read a note' },
  { key: 'notes:write', description: 'Write a note' },
  { key: 'notes:sweep', description: 'Sweep the bin', holder: 'system' as const },
];

const surface = (modules: { id: string; delegations?: Delegation[] }[]): PermissionsInput =>
  ({
    modules: modules.map((m, i) => ({ manifest: { id: m.id, permissions: i === 0 ? KEYS : [], ...(m.delegations ? { delegations: m.delegations } : {}) } })),
    roles: [{ key: 'owner', permissions: ['notes:read', 'notes:write'], source: 'vertical' }],
  }) as never;

describe('buildPermissionRegistry carries delegations', () => {
  it('merges one actor across modules (keys and modules unioned), writes channels only when not mcp alone, and sorts', () => {
    const reg = buildPermissionRegistry(
      surface([
        { id: '@fixture/notes', delegations: [{ actor: 'todo', permissions: ['notes:write'] }, { actor: 'crm', permissions: ['notes:read'], channels: ['peer'] }] },
        { id: '@fixture/tags', delegations: [{ actor: 'todo', permissions: ['notes:read', 'notes:write'], channels: ['mcp'] }] },
      ]),
    );
    expect(reg.delegations).toEqual([
      { actor: 'crm', permissions: ['notes:read'], channels: ['peer'], declaredBy: ['@fixture/notes'] },
      { actor: 'todo', permissions: ['notes:read', 'notes:write'], declaredBy: ['@fixture/notes', '@fixture/tags'] },
    ]);
    // What it builds is what the push boundary admits.
    expect(pushedPermissionRegistry.safeParse(reg).success).toBe(true);
  });

  it('builds no field when nothing is delegated, an empty list included, so the digest input is what it was', () => {
    const reg = buildPermissionRegistry(surface([{ id: '@fixture/notes', delegations: [] }, { id: '@fixture/tags' }]));
    expect('delegations' in reg).toBe(false);
  });

  it.each([
    ['a key nothing declares, on the line lint:permissions prints', [{ actor: 'todo', permissions: ['notes:delete'] }], /delegation `todo` → `notes:delete`: a key nothing here declares/],
    ['a key reserved to a system principal', [{ actor: 'todo', permissions: ['notes:sweep'] }], /delegation `todo` → `notes:sweep`: reserved to a system principal/],
  ])('refuses %s', (_, delegations, message) => {
    expect(() => buildPermissionRegistry(surface([{ id: '@fixture/notes', delegations }]))).toThrow(message);
  });

  it('refuses one actor on different channels in two modules: a merged row would hand mcp-only keys to peer', () => {
    expect(() =>
      buildPermissionRegistry(
        surface([
          { id: '@fixture/notes', delegations: [{ actor: 'todo', permissions: ['notes:read'] }] },
          { id: '@fixture/tags', delegations: [{ actor: 'todo', permissions: ['notes:write'], channels: ['peer'] }] },
        ]),
      ),
    ).toThrow(/delegations 'todo' \(@fixture\/tags\): declares channels peer where @fixture\/notes declares mcp/);
  });
});

describe('the push boundary and the reader', () => {
  const base = { permissions: KEYS.map((k) => ({ ...k, declaredBy: ['@fixture/notes'] })), roles: [], entityGrants: [] };

  it('refuses a registry row delegating a key it does not declare or reserves', () => {
    const r = pushedPermissionRegistry.safeParse({ ...base, delegations: [{ actor: 'todo', permissions: ['notes:delete', 'notes:sweep'], declaredBy: ['@fixture/notes'] }] });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.message)).toEqual([
      "delegations 'todo': delegates notes:delete, which the registry does not declare",
      "delegations 'todo': delegates notes:sweep, which is reserved to a system principal",
    ]);
  });

  it('holds the registry rows to the modules a current CLI sends, and cannot check an older one', () => {
    const modules = (delegations?: Delegation[]): DeployModuleDeclaration[] =>
      [{ id: '@fixture/notes', permissions: [], ...(delegations ? { delegations } : {}) }] as never;
    const row = { actor: 'todo', permissions: ['notes:read', 'notes:write'], declaredBy: ['@fixture/notes'] } as never;
    expect(pushedDelegationProblems(modules([{ actor: 'todo', permissions: ['notes:read', 'notes:write'] }]), { delegations: [row] })).toEqual([]);
    expect(pushedDelegationProblems(modules([{ actor: 'todo', permissions: ['notes:read'] }]), { delegations: [row] })).toEqual([
      "delegations 'todo': registry row disagrees with module declarations",
    ]);
    expect(pushedDelegationProblems(modules([{ actor: 'todo', permissions: ['notes:read'] }]), {})).toEqual([
      "delegations 'todo': module declaration is absent from registry",
    ]);
    expect(pushedDelegationProblems(modules(), { delegations: [row] })).toEqual([]);
  });

  it('reads a version as its delegations, [] when a current CLI declared none, and null when it cannot say', () => {
    const registry = permissionRegistry.parse(base);
    const current = [{ id: '@fixture/notes', permissions: [], delegations: [] }] as never;
    const older = [{ id: '@fixture/notes', permissions: [] }] as never;
    const rows = [{ actor: 'todo', permissions: ['notes:read'], channels: ['peer'], declaredBy: ['@fixture/notes'] }];
    expect(delegationsOf({ modules: current, registry: { ...registry, delegations: rows } as PermissionRegistry })).toEqual([
      { actor: 'todo', permissions: ['notes:read'], channels: ['peer'] },
    ]);
    expect(delegationsOf({ modules: current, registry })).toEqual([]);
    // A registry stored before the field still parses, and says nothing: never read as "revoke".
    expect('delegations' in registry).toBe(false);
    expect(delegationsOf({ modules: older, registry })).toBeNull();
    expect(delegationsOf({ registry })).toBeNull();
  });
});

describe('the promote diff itemises a delegation', () => {
  const reg = (delegations?: Delegation[]): RegistryLike => ({
    permissions: KEYS,
    roles: [],
    entityGrants: [],
    ...(delegations ? { delegations } : {}),
  });

  it('reads a new actor, a gained key or a gained channel as a widening, and the reverse as a narrowing', () => {
    const narrow = reg([{ actor: 'todo', permissions: ['notes:read'] }]);
    const wide = reg([{ actor: 'todo', permissions: ['notes:read', 'notes:write'], channels: ['mcp', 'peer'] }]);
    const d = diffRegistries(narrow, wide);
    expect(d.delegationChanges).toEqual([
      { actor: 'todo', added: ['notes:write'], removed: [], addedChannels: ['peer'], removedChannels: [], isNew: false, isGone: false },
    ]);
    expect(registryDirection(d)).toBe('adds');
    expect(registryDirection(diffRegistries(wide, narrow))).toBe('removes');
    expect(registryDirection(diffRegistries(reg(), narrow))).toBe('adds');
    expect(diffRegistries(narrow, reg()).delegationChanges).toEqual([
      { actor: 'todo', added: [], removed: ['notes:read'], addedChannels: [], removedChannels: ['mcp'], isNew: false, isGone: true },
    ]);
    // Itemised, so not named again as an unitemised field.
    expect(unitemisedRegistryChanges(narrow as never, wide as never, d)).toEqual([]);
  });

  it('is no change for channels written out as the default, and names a move of declaring module alone', () => {
    const d = diffRegistries(reg([{ actor: 'todo', permissions: ['notes:read'] }]), reg([{ actor: 'todo', permissions: ['notes:read'], channels: ['mcp'] }]));
    expect(hasRegistryChange(d)).toBe(false);
    const from = { ...reg(), delegations: [{ actor: 'todo', permissions: ['notes:read'], declaredBy: ['a'] }] };
    const to = { ...reg(), delegations: [{ actor: 'todo', permissions: ['notes:read'], declaredBy: ['b'] }] };
    expect(unitemisedRegistryChanges(from as never, to as never)).toEqual(['delegations']);
  });
});

describe("the person's own keys as a declaration (#3360)", () => {
  const BOTH = ['mcp', 'peer'] as ('mcp' | 'peer')[];
  const base = { permissions: KEYS.map((k) => ({ ...k, declaredBy: ['@fixture/notes'] })), roles: [], entityGrants: [] };

  it('is a form of its own on a manifest, never a key inside the list', () => {
    expect(manifestDelegation.safeParse({ actor: 'todo', permissions: 'own', channels: BOTH }).success).toBe(true);
    expect(manifestDelegation.safeParse({ actor: 'todo', permissions: ['own'] }).success).toBe(false);
    expect(manifestDelegation.safeParse({ actor: 'todo', permissions: 'all' }).success).toBe(false);
    // On peer alone it would admit nothing: the issuer refuses a peer exchange for it.
    expect(manifestDelegation.safeParse({ actor: 'todo', permissions: 'own', channels: ['peer'] }).success).toBe(false);
    expect(manifestDelegation.safeParse({ actor: 'todo', permissions: 'own' }).success).toBe(true);
  });

  it('merges with the same form across modules into one row the push boundary admits, and is carried to the reader as the form', () => {
    const reg = buildPermissionRegistry(
      surface([
        { id: '@fixture/notes', delegations: [{ actor: 'todo', permissions: 'own', channels: BOTH }] },
        { id: '@fixture/tags', delegations: [{ actor: 'todo', permissions: 'own', channels: BOTH }] },
      ]),
    );
    expect(reg.delegations).toEqual([{ actor: 'todo', permissions: 'own', channels: BOTH, declaredBy: ['@fixture/notes', '@fixture/tags'] }]);
    // No key to judge: nothing is undeclared or reserved, so the boundary admits it.
    expect(pushedPermissionRegistry.safeParse(reg).success).toBe(true);
    const modules = [{ id: '@fixture/notes', permissions: [], delegations: [{ actor: 'todo', permissions: 'own', channels: BOTH }] }] as never;
    const row = { actor: 'todo', permissions: 'own', channels: BOTH, declaredBy: ['@fixture/notes'] } as never;
    expect(pushedDelegationProblems(modules, { delegations: [row] })).toEqual([]);
    const listed = { actor: 'todo', permissions: ['notes:read'], channels: BOTH, declaredBy: ['@fixture/notes'] } as never;
    expect(pushedDelegationProblems(modules, { delegations: [listed] })).toEqual(["delegations 'todo': registry row disagrees with module declarations"]);
    const current = [{ id: '@fixture/notes', permissions: [], delegations: [] }] as never;
    const registry = permissionRegistry.parse({ ...base, delegations: [row] });
    expect(delegationsOf({ modules: current, registry })).toEqual([{ actor: 'todo', permissions: 'own', channels: BOTH }]);
  });

  it("refuses the form beside a key list for one actor: one module's own would hand the actor the other's keys", () => {
    expect(() =>
      buildPermissionRegistry(
        surface([
          { id: '@fixture/notes', delegations: [{ actor: 'todo', permissions: ['notes:read'], channels: BOTH }] },
          { id: '@fixture/tags', delegations: [{ actor: 'todo', permissions: 'own', channels: BOTH }] },
        ]),
      ),
    ).toThrow(/delegations 'todo' \(@fixture\/tags\): declares the person's own keys where @fixture\/notes declares a key list/);
  });

  it('itemises a move onto the form as a widening and off it as a narrowing, in words a reader can act on', () => {
    const reg = (permissions?: string[] | 'own', channels: ('mcp' | 'peer')[] = BOTH): RegistryLike => ({
      permissions: KEYS,
      roles: [],
      entityGrants: [],
      ...(permissions ? { delegations: [{ actor: 'todo', permissions, channels }] } : {}),
    });
    const listed = reg(['notes:read']);
    const own = reg('own');
    // Over the MCP endpoint alone, the move only widens.
    const mcpOnto = diffRegistries(reg(['notes:read'], ['mcp']), reg('own', ['mcp']));
    expect(mcpOnto.delegationChanges).toEqual([
      { actor: 'todo', added: [], removed: [], addedChannels: [], removedChannels: [], isNew: false, isGone: false, ownKeys: 'gained', listed: ['notes:read'] },
    ]);
    expect(registryDirection(mcpOnto)).toBe('adds');
    expect(delegationNote(mcpOnto.delegationChanges[0]!)).toBe(
      "todo acting for a person here: now with the person's own keys (every key they hold here), in place of notes:read (a ceiling over the person's own keys, never a grant)",
    );
    // With `peer` declared on both sides the channels are unchanged, but the own keys reach no peer
    // call, so the acting app's peer calls end: that is a narrowing beside the widening.
    const onto = diffRegistries(listed, own);
    expect(onto.delegationChanges[0]).toMatchObject({ ownKeys: 'gained', peerCalls: 'lost', addedChannels: [], removedChannels: [] });
    expect(registryDirection(onto)).toBe('mixed');
    expect(delegationNote(onto.delegationChanges[0]!)).toMatch(/its peer calls are refused, since the person's own keys reach none/);
    const off = diffRegistries(own, listed);
    expect(off.delegationChanges[0]).toMatchObject({ ownKeys: 'lost', peerCalls: 'gained', listed: ['notes:read'], added: [], removed: [] });
    expect(registryDirection(off)).toBe('mixed');
    expect(registryDirection(diffRegistries(reg('own', ['mcp']), reg(['notes:read'], ['mcp'])))).toBe('removes');
    const fresh = diffRegistries(reg(), own);
    expect(fresh.delegationChanges[0]).toMatchObject({ isNew: true, ownKeys: 'gained', added: [] });
    expect(registryDirection(fresh)).toBe('adds');
    expect(delegationNote(fresh.delegationChanges[0]!)).toBe("todo may now act for a person here with the person's own keys (every key they hold here) over mcp, peer");
    expect(hasRegistryChange(diffRegistries(own, reg('own')))).toBe(false);
  });
});

// D-89 (row 14): a delegation that names a contract this app offers instead of an app.
describe('a delegation through a contract', () => {
  const C = '@acme/notes.board@1';
  const peerOnly = { contract: C, permissions: ['notes:read'], channels: ['peer'] as ('mcp' | 'peer')[] };

  it('names one contract in its canonical spelling, a key list and the peer channel alone', () => {
    expect(manifestDelegation.safeParse(peerOnly).success).toBe(true);
    for (const bad of [
      { ...peerOnly, actor: 'todo' },
      { permissions: ['notes:read'], channels: ['peer'] },
      { ...peerOnly, contract: 'notes.board@1' },
      { ...peerOnly, channels: ['mcp', 'peer'] },
      { ...peerOnly, channels: undefined },
      { ...peerOnly, permissions: 'own' },
    ]) {
      expect(manifestDelegation.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('builds a row of its own beside an app of any name, which the push boundary matches by the contract', () => {
    const reg = buildPermissionRegistry(
      surface([{ id: '@fixture/notes', delegations: [peerOnly as never, { actor: 'todo', permissions: ['notes:read'], channels: ['peer'] }] }]),
    );
    expect(reg.delegations).toEqual([
      { contract: C, permissions: ['notes:read'], channels: ['peer'], declaredBy: ['@fixture/notes'] },
      { actor: 'todo', permissions: ['notes:read'], channels: ['peer'], declaredBy: ['@fixture/notes'] },
    ]);
    const modules = [{ id: '@fixture/notes', permissions: [], delegations: [peerOnly] }] as never;
    expect(pushedDelegationProblems(modules, { delegations: [reg.delegations![0]!] })).toEqual([]);
    // Another contract's row is not this one's, though neither names an app.
    const other = { ...reg.delegations![0]!, contract: '@acme/other@1' };
    expect(pushedDelegationProblems(modules, { delegations: [other] })).toEqual([
      "delegations '@acme/other@1': registry lists a delegation no module declares",
      `delegations '${C}': module declaration is absent from registry`,
    ]);
  });

  it('is refused at the push boundary unless the registry offers the contract', () => {
    const base = { permissions: KEYS.map((k) => ({ ...k, declaredBy: ['@fixture/notes'] })), roles: [], entityGrants: [] };
    const row = { contract: C, permissions: ['notes:read'], channels: ['peer'], declaredBy: ['@fixture/notes'] };
    expect(pushedPermissionRegistry.safeParse({ ...base, delegations: [row] }).success).toBe(false);
    const offers = [{ contract: C, operations: [], permissions: [], declaredBy: ['@fixture/notes'] }];
    expect(pushedPermissionRegistry.safeParse({ ...base, offers, delegations: [row] }).success).toBe(true);
  });

  it('reads in the promote diff as the install a binding makes', () => {
    const reg = (delegations: RegistryLike['delegations']): RegistryLike => ({ permissions: KEYS, roles: [], entityGrants: [], ...(delegations ? { delegations } : {}) });
    const [change] = diffRegistries(reg(undefined), reg([peerOnly])).delegationChanges;
    expect(change).toMatchObject({ actor: C, isNew: true, added: ['notes:read'] });
    expect(delegationNote(change!)).toMatch(/^an install bound here for @acme\/notes\.board@1 may now act for a person here with notes:read over peer/);
  });
});

