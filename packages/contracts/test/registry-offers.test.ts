/**
 * App contracts §6: the module manifests' `offers` carried in the permission registry, so the
 * permission digest moves when an offer widens and a promote asks before an app bound for the
 * contract may call or hold more here. A vertical that offers nothing builds the registry it built
 * before, so its digest does not move.
 */
import { describe, expect, it } from 'vitest';
import { buildPermissionRegistry, personUsesOf, pushedOfferProblems, pushedPermissionRegistry, type DeployModuleDeclaration, type PermissionRegistryOffer, type PermissionRegistryUse, type PermissionsInput } from '../src/deploy.js';
import { offerDelegations } from '../src/manifest.js';
import { offerSpec } from '../src/peer.js';
import { diffRegistries, hasRegistryChange, offerNote, registryDirection, unitemisedRegistryChanges, type RegistryLike } from '../src/registry-diff.js';

type Offer = { contract: string; operations: string[]; permissions: string[]; events?: string[]; personal?: { operation: string; fields: string[] }[] };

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
      { contract: '@todo/lists@1', addedWithheld: [], removedWithheld: [], addedOperations: ['items/add'], removedOperations: [], addedEvents: [], removedEvents: [], added: ['lists:write'], removed: [], isNew: false, isGone: false },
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

  // D-89 (row 14 step 3-3): a field no longer withheld reaches a use without personal data (a widening).
  it('carries the withheld fields into the pushed registry, and reads a field no longer withheld as a widening', () => {
    const offer = { contract: '@todo/lists@1', operations: ['lists/read', 'lists/get'], permissions: ['lists:read'] };
    const build = (personal: { operation: string; fields: string[] }[]) => pushedPermissionRegistry.parse(buildPermissionRegistry(surface([
      { id: '@fixture/lists', offers: [{ ...offer, personal }] },
      { id: '@fixture/items', offers: [{ ...offer, personal: [{ operation: 'lists/read', fields: ['owner'] }] }] },
    ] as never)));
    const before = build([{ operation: 'lists/read', fields: ['email'] }, { operation: 'lists/get', fields: ['email'] }]);
    const after = build([{ operation: 'lists/read', fields: ['email'] }]);
    expect(before.offers?.[0]?.personal).toEqual([
      { operation: 'lists/get', fields: ['email'] },
      { operation: 'lists/read', fields: ['email', 'owner'] },
    ]);
    const widened = diffRegistries(before, after);
    expect(widened.offerChanges[0]).toMatchObject({ addedWithheld: [], removedWithheld: ['lists/get.email'] });
    expect(registryDirection(widened)).toBe('adds');
    expect(registryDirection(diffRegistries(after, before))).toBe('removes');
    expect(offerNote(widened.offerChanges[0]!)).toContain('now receives lists/get.email without receiving personal data');
    expect(unitemisedRegistryChanges(before, after, widened)).toEqual([]);
    expect(offerSpec.safeParse({ ...offer, personal: [{ operation: 'lists/gone', fields: ['email'] }] }).success).toBe(false);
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

  it('withholds the offer of a stored row a delegation cannot carry, and keeps the others', () => {
    const wide = Array.from({ length: 65 }, (_, i) => `lists:k${i}`);
    expect(
      offerDelegations(
        [],
        [
          { contract: '@Acme/lists@1', permissions: ['lists:read'] },
          { contract: '@acme/wide@1', permissions: wide },
          { contract: '@acme/bad@1', permissions: ['Not A Key'] },
          { contract: '@acme/people@1', permissions: ['lists:read'] },
        ],
      ),
    ).toEqual([{ contract: '@acme/people@1', permissions: ['lists:read'], channels: ['peer'] }]);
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

  it("holds a row's personal fields to the modules', whatever order either lists them in", () => {
    const personal = [{ operation: 'lists/read', fields: ['ownerEmail', 'ownerName'] }];
    expect(pushedOfferProblems(modules([{ ...offer, personal }]), { offers: [row] })).toEqual([
      "offers '@todo/lists@1': registry row disagrees with module declarations",
    ]);
    const reordered = { ...row, personal: [{ operation: 'lists/read', fields: ['ownerName', 'ownerEmail'] }] } as PermissionRegistryOffer;
    expect(pushedOfferProblems(modules([{ ...offer, personal }]), { offers: [reordered] })).toEqual([]);
  });

  it('cannot cross-check a push from a CLI that sends no module offers', () => {
    expect(pushedOfferProblems(modules(), { offers: [row] })).toEqual([]);
  });

  // Each module's offer stays within its own bound; their union is what a delegation pass would carry.
  it('refuses a contract whose offers merge past the keys a delegation carries, on every push and at build', () => {
    const keys = (from: number, n: number) => Array.from({ length: n }, (_, i) => `lists:k${from + i}`);
    const split = [keys(0, 32), keys(32, 32), keys(64, 1)].map((permissions, i) => ({ id: `@fixture/m${i}`, offers: [{ ...offer, permissions }] }));
    const wide = { ...offer, permissions: keys(0, 65), declaredBy: split.map((m) => m.id) } as unknown as PermissionRegistryOffer;
    const refusal = `offers '@todo/lists@1': @fixture/m0, @fixture/m1, @fixture/m2 offer 65 keys together, more than 64, the most the delegation it implies can carry`;
    expect(pushedOfferProblems(modules(), { offers: [wide] })).toEqual([refusal]);
    expect(pushedOfferProblems(modules(), { offers: [{ ...wide, permissions: keys(0, 64) } as unknown as PermissionRegistryOffer] })).toEqual([]);
    expect(() => buildPermissionRegistry(surface(split))).toThrow(refusal);
  });

  it('counts the keys of two pushed rows for one contract together, and none for a contract a declared delegation names', () => {
    const keys = (from: number, n: number) => Array.from({ length: n }, (_, i) => `lists:k${from + i}`);
    const half = (from: number, id: string) => ({ ...offer, permissions: keys(from, 33), declaredBy: [id] }) as unknown as PermissionRegistryOffer;
    const offers = [half(0, '@fixture/m0'), half(33, '@fixture/m1')];
    expect(pushedOfferProblems(modules(), { offers })).toEqual([
      `offers '@todo/lists@1': @fixture/m0, @fixture/m1 offer 66 keys together, more than 64, the most the delegation it implies can carry`,
    ]);
    const delegations = [{ contract: '@todo/lists@1', permissions: ['lists:read'], declaredBy: ['@fixture/m0'] }] as never;
    expect(pushedOfferProblems(undefined, { offers, delegations })).toEqual([]);
  });
});
