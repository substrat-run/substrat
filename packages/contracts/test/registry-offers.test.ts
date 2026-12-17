/**
 * App contracts §6: the module manifests' `offers` carried in the permission registry, so the
 * permission digest moves when an offer widens and a promote asks before an app bound for the
 * contract may call or hold more here. A vertical that offers nothing builds the registry it built
 * before, so its digest does not move.
 */
import { describe, expect, it } from 'vitest';
import { buildPermissionRegistry, personUsesOf, pushedOfferProblems, pushedPermissionRegistry, type DeployModuleDeclaration, type PermissionRegistryOffer, type PermissionRegistryUse, type PermissionsInput } from '../src/deploy.js';
import { offerDelegations } from '../src/manifest.js';
import { diffRegistries, hasRegistryChange, offerNote, registryDirection, unitemisedRegistryChanges, type RegistryLike } from '../src/registry-diff.js';

type Offer = { contract: string; operations: string[]; permissions: string[]; events?: string[] };

const KEYS = [
  { key: 'lists:read', description: 'Read a list' },
  { key: 'lists:write', description: 'Write a list' },
];

const surface = (modules: { id: string; offers?: Offer[] }[]): PermissionsInput =>
  ({
    modules: modules.map((m, i) => ({ manifest: { id: m.id, permissions: i === 0 ? KEYS : [], ...(m.offers ? { offers: m.offers } : {}) } })),
    roles: [{ key: 'owner', permissions: ['lists:read', 'lists:write'], source: 'vertical' }],
  }) as never;

describe('buildPermissionRegistry carries offers', () => {
  it('merges one contract across modules, sorted, into a row the push boundary admits, and builds no field when none is offered', () => {
    const reg = buildPermissionRegistry(
      surface([
        { id: '@fixture/lists', offers: [{ contract: '@todo/lists@1', operations: ['lists/read'], permissions: ['lists:read'] }] },
        {
          id: '@fixture/items',
          offers: [
            { contract: '@todo/lists@1', operations: ['items/add', 'lists/read'], permissions: ['lists:write'] },
            { contract: '@substrat/identity.person@1', operations: ['people/read'], permissions: [] },
          ],
        },
      ]),
    );
    expect(reg.offers).toEqual([
      { contract: '@substrat/identity.person@1', operations: ['people/read'], permissions: [], declaredBy: ['@fixture/items'] },
      { contract: '@todo/lists@1', operations: ['items/add', 'lists/read'], permissions: ['lists:read', 'lists:write'], declaredBy: ['@fixture/items', '@fixture/lists'] },
    ]);
    expect(pushedPermissionRegistry.safeParse(reg).success).toBe(true);
    expect('offers' in buildPermissionRegistry(surface([{ id: '@fixture/lists', offers: [] }, { id: '@fixture/items' }]))).toBe(false);
  });
});

describe('the promote diff itemises an offer', () => {
  const reg = (offers?: (Offer & { declaredBy?: string[] })[]): RegistryLike & Record<string, unknown> => ({
    permissions: KEYS,
    roles: [],
    entityGrants: [],
    ...(offers ? { offers: offers.map((o) => ({ declaredBy: ['@fixture/lists'], ...o })) } : {}),
  });
  const narrow = reg([{ contract: '@todo/lists@1', operations: ['lists/read'], permissions: ['lists:read'] }]);
  const wide = reg([{ contract: '@todo/lists@1', operations: ['items/add', 'lists/read'], permissions: ['lists:read', 'lists:write'] }]);

  it('reads a new offer, a gained operation or a gained key as a widening and the reverse as a narrowing, itemised so not named again', () => {
    const d = diffRegistries(narrow, wide);
    expect(d.offerChanges).toEqual([
      { contract: '@todo/lists@1', addedOperations: ['items/add'], removedOperations: [], addedEvents: [], removedEvents: [], added: ['lists:write'], removed: [], isNew: false, isGone: false },
    ]);
    expect(registryDirection(d)).toBe('adds');
    expect(registryDirection(diffRegistries(wide, narrow))).toBe('removes');
    expect(registryDirection(diffRegistries(reg(), narrow))).toBe('adds');
    expect(registryDirection(diffRegistries(narrow, reg()))).toBe('removes');
    expect(unitemisedRegistryChanges(narrow, wide, d)).toEqual([]);
  });

  it('includes event releases in the pushed registry and describes event-only changes at promotion', () => {
    const offer = { contract: '@todo/lists@1', operations: [], permissions: [] };
    const build = (events: string[]) => pushedPermissionRegistry.parse(buildPermissionRegistry(surface([
      { id: '@fixture/lists', offers: [{ ...offer, events }] },
      { id: '@fixture/items', offers: [{ ...offer, events: ['lists.created'] }] },
    ])));
    const before = build(['lists.created']);
    const after = build(['lists.updated', 'lists.created']);
    expect(before.offers?.[0]?.events).toEqual(['lists.created']);
    expect(after.offers?.[0]?.events).toEqual(['lists.created', 'lists.updated']);
    const widened = diffRegistries(before, after);
    expect(hasRegistryChange(widened)).toBe(true);
    expect(registryDirection(widened)).toBe('adds');
    expect(offerNote(widened.offerChanges[0]!)).toContain('now receives lists.updated without the export read key');
    expect(unitemisedRegistryChanges(before, after, widened)).toEqual([]);
    const narrowed = diffRegistries(after, before);
    expect(registryDirection(narrowed)).toBe('removes');
    expect(offerNote(narrowed.offerChanges[0]!)).toContain('no longer receives lists.updated');
    expect(offerNote(diffRegistries(reg(), before).offerChanges[0]!)).toContain('receives lists.created');
    expect(offerNote(diffRegistries(before, reg()).offerChanges[0]!)).toContain('no longer receives lists.created');
  });

  it('is no itemised change when only the declaring module moved, and names the field instead', () => {
    const moved = reg([{ contract: '@todo/lists@1', operations: ['lists/read'], permissions: ['lists:read'], declaredBy: ['@fixture/items'] }]);
    expect(hasRegistryChange(diffRegistries(narrow, moved))).toBe(false);
    expect(unitemisedRegistryChanges(narrow, moved)).toEqual(['offers']);
  });
});

// D-89 (row 14 step 3-2): an offer that opens keys lets a bound install whose use is as the person read
// for that person with them; a delegation the modules declare for the same contract stands instead.
describe('the delegations an offer implies, and the contracts a version uses as the person', () => {
  it('one peer delegation per contract with keys, merged, never for one a declaration names', () => {
    expect(
      offerDelegations(
        [{ contract: '@acme/lists@1' }, {}],
        [
          { contract: '@acme/lists@1', permissions: ['lists:write'] },
          { contract: '@acme/people@1', permissions: ['lists:read'] },
          { contract: '@acme/people@1', permissions: ['lists:write', 'lists:read'] },
          { contract: '@acme/feed@1', permissions: [] },
        ],
      ),
    ).toEqual([{ contract: '@acme/people@1', permissions: ['lists:read', 'lists:write'], channels: ['peer'] }]);
  });

  it('reads only the uses as the person, and none off a registry that carries none', () => {
    const uses: PermissionRegistryUse[] = [
      { contract: '@acme/people@1', as: 'person', personalData: false },
      { contract: '@acme/feed@1', as: 'app', personalData: true },
    ];
    expect(personUsesOf({ uses })).toEqual(['@acme/people@1']);
    expect(personUsesOf(undefined)).toEqual([]);
  });
});

describe('pushedOfferProblems holds registry.offers to the module declarations (D-89 row 14 step 3-2)', () => {
  const offer = { contract: '@todo/lists@1', operations: ['lists/read'], permissions: ['lists:read'] };
  const modules = (offers?: Offer[]) => [{ id: '@fixture/lists', permissions: [], ...(offers ? { offers } : {}) }] as unknown as DeployModuleDeclaration[];
  const row = { ...offer, declaredBy: ['@fixture/lists'] } as unknown as PermissionRegistryOffer;

  it('names a row no module declares, one that disagrees, and a declared offer the registry lacks', () => {
    expect(pushedOfferProblems(modules([offer]), { offers: [row] })).toEqual([]);
    expect(pushedOfferProblems(modules([]), { offers: [row] })).toEqual(["offers '@todo/lists@1': registry lists an offer no module declares"]);
    expect(pushedOfferProblems(modules([{ ...offer, permissions: [] }]), { offers: [row] })).toEqual([
      "offers '@todo/lists@1': registry row disagrees with module declarations",
    ]);
    expect(pushedOfferProblems(modules([offer]), {})).toEqual(["offers '@todo/lists@1': module declaration is absent from registry"]);
  });

  it('cannot cross-check a push from a CLI that sends no module offers', () => {
    expect(pushedOfferProblems(modules(), { offers: [row] })).toEqual([]);
  });
});
