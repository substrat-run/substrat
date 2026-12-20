import { describe, expect, it } from 'vitest';
import type { EmittedAppContracts, EmittedContractOffer, StoredAppContracts } from '@substrat-run/contracts';
import {
  choiceHeld,
  contractBindingPlan,
  contractBindingTargets,
  hostUsesBoundBy,
  oneInstallChoice,
  useMisfits,
  type HeldBinding,
  type OfferingInstall,
  type UsingInstall,
} from '../src/contract-binding.js';
import { offeringInstallsIn, type ContractInstall } from '../src/install-preflight.js';

/**
 * App-contracts §4–§6 (D-84, D-89), step 3's read: which live install each use would bind to, and
 * what an install would be refused for. Pure, so every refusal is a row here.
 */
const obj = (fields: Record<string, string>, required = Object.keys(fields)) => ({
  type: 'object',
  properties: Object.fromEntries(Object.entries(fields).map(([k, type]) => [k, { type }])),
  required,
});

const PERSON = '@substrat/identity.person@1';
const LISTS = '@todo/lists@1';
const use = (fields: Record<string, string>) => ({ operations: { resolve: { input: obj({ sub: 'string' }), output: obj(fields) } } });
const offer = (fields: Record<string, string>): EmittedContractOffer => ({
  operations: { resolve: { operation: 'x/resolve', input: obj({ sub: 'string' }), output: obj(fields) } },
});
const install = (scopeId: string, app: string, offers: Record<string, EmittedContractOffer>, plugin = false, child = false): OfferingInstall => ({
  scopeId,
  app,
  plugin,
  child,
  offers,
});

const todoA = install('s-todo-a', 'todo', { [PERSON]: offer({ id: 'string', status: 'string' }), [LISTS]: offer({ id: 'string' }) });
const todoB = install('s-todo-b', 'todo', { [PERSON]: offer({ id: 'string' }) });
const crm = install('s-crm', 'crm', { [LISTS]: offer({ id: 'string' }) });
const board = install('s-board', 'board', { [PERSON]: offer({ id: 'string', status: 'string' }) }, true);

describe('useMisfits — an offer against a use, member by member', () => {
  it('names a member the offer lacks, and a shape misfit under its member', () => {
    expect(useMisfits({ operations: { resolve: use({}).operations.resolve, page: use({}).operations.resolve } }, offer({ id: 'string' }))).toEqual([
      { path: 'page', reason: "the offer serves no operation 'page'" },
    ]);
    expect(useMisfits(use({ status: 'string' }), offer({ id: 'string' }))).toEqual([
      expect.objectContaining({ path: 'resolve.output.status' }),
    ]);
    expect(useMisfits({ events: { made: { payload: obj({ id: 'string' }) } } }, offer({}))).toEqual([
      { path: 'made', reason: "the offer emits no event 'made'" },
    ]);
  });

  it('refuses to bind a copy of an entity that does not say it follows a merge and an erasure (K-75)', () => {
    const sent = (type: string) => [{ type, payload: obj({ id: 'string' }) }];
    const offered: EmittedContractOffer = {
      entities: {
        account: {
          entity: 'account',
          identity: 'id',
          list: { operation: 'crm/list', row: obj({ id: 'string' }) },
          events: { created: sent('crm.created'), changed: sent('crm.renamed'), deleted: sent('crm.deleted') },
        },
      },
    };
    const copy = (handles?: ('erasure' | 'merge')[]) => ({ uses: { [LISTS]: { entities: { account: { identity: 'id', row: obj({ id: 'string' }), handles } } } } });
    const planned = (declared: EmittedAppContracts) => contractBindingPlan(declared, [install('s-crm', 'crm', { [LISTS]: offered })], null);
    expect(planned(copy(['erasure', 'merge'])).refusals).toEqual([]);
    const refused = planned(copy(['merge']));
    expect(refused.refusals).toEqual([{ code: 'contract_not_offered', contract: LISTS }]);
    expect(refused.uses[0]!.candidates[0]!.misfits).toEqual([{ path: 'account.handles', reason: expect.stringContaining('erasure') }]);
    expect(useMisfits(copy([]).uses[LISTS]!, {})).toEqual([{ path: 'account', reason: "the offer has no entity 'account'" }]);
  });

  it('reports a stored schema outside the subset as a misfit rather than throwing', () => {
    const odd = { operations: { resolve: { operation: 'x', input: obj({ sub: 'string' }), output: { allOf: [] } } } };
    expect(useMisfits(use({ id: 'string' }), odd)).toEqual([{ path: 'resolve.', reason: expect.stringContaining('allOf') }]);
  });
});

describe('contractBindingPlan — what an install would bind, and what it would be refused for', () => {
  const plan = (declared: StoredAppContracts, installs: OfferingInstall[], builtForScope: string | null = null) =>
    contractBindingPlan(declared, installs, builtForScope);

  it('lists every offering install as a candidate, fitting or not, and refuses nothing when one fits', () => {
    const p = plan({ uses: { [PERSON]: use({ id: 'string', status: 'string' }) } }, [todoB, crm, todoA]);
    expect(p.uses).toEqual([
      {
        contract: PERSON,
        candidates: [
          { scopeId: 's-todo-a', app: 'todo', plugin: false, misfits: [] },
          { scopeId: 's-todo-b', app: 'todo', plugin: false, misfits: [expect.objectContaining({ path: 'resolve.output.status' })] },
        ],
      },
    ]);
    expect(p).toMatchObject({ plugin: false, hosts: [], refusals: [] });
  });

  it.each([
    ['an app whose use nothing offers', { uses: { [PERSON]: use({ id: 'string' }) } }, [crm], [{ code: 'contract_not_offered', contract: PERSON }]],
    ['an app whose use is offered only with a misfit', { uses: { [PERSON]: use({ name: 'string' }) } }, [todoA], [{ code: 'contract_not_offered', contract: PERSON }]],
    ['a plugin whose use nothing offers', { plugin: true as const, uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } }, [crm], [{ code: 'contract_not_offered', contract: PERSON }]],
    ['a plugin whose use only a plugin fits', { plugin: true as const, uses: { [PERSON]: use({ id: 'string' }) } }, [board], [{ code: 'plugin_host_is_plugin', contract: PERSON, scopeIds: ['s-board'] }]],
    [
      'a plugin whose uses two apps fit and no one install fits all',
      { plugin: true as const, uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } },
      [todoB, crm],
      [{ code: 'plugin_host_split', apps: ['crm', 'todo'] }],
    ],
  ] as const)('refuses %s', (_, declared, installs, refusals) => {
    expect(plan(declared, [...installs]).refusals).toEqual(refusals);
  });

  it("gives a plugin the installs that fit every use as its hosts, never a plugin's", () => {
    const declared = { plugin: true as const, uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } };
    expect(plan(declared, [crm, board, todoB, todoA])).toMatchObject({ plugin: true, hosts: ['s-todo-a'], refusals: [] });
    // Two installs fitting everything are both hosts: the admin picks one.
    const todoC = install('s-todo-c', 'todo', todoA.offers);
    expect(plan(declared, [todoA, todoC]).hosts).toEqual(['s-todo-a', 's-todo-c']);
  });

  it("lets a plugin choose a child scope of the app as its host, and binds an app's use to none (D-94)", () => {
    const store = install('s-store', 'todo', todoB.offers, false, true);
    const uses = { [PERSON]: use({ id: 'string' }) };
    expect(plan({ plugin: true, uses }, [todoB, store]).hosts).toEqual(['s-store', 's-todo-b']);
    expect(plan({ uses }, [todoB, store]).uses[0]!.candidates.map((c) => c.scopeId)).toEqual(['s-todo-b']);
  });

  it('binds an app built for one scope to that scope alone (D-94)', () => {
    const declared = { plugin: true as const, uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } };
    const todoC = install('s-todo-c', 'todo', todoA.offers);
    expect(plan(declared, [todoA, todoC], 's-todo-c')).toMatchObject({ hosts: ['s-todo-c'], refusals: [] });
    // Built for a store: that child scope is its one host, with the app's home scope beside it.
    const store = install('s-store', 'todo', todoA.offers, false, true);
    const built = plan(declared, [todoA, store], 's-store');
    expect([built.hosts, contractBindingTargets(built)]).toMatchObject([['s-store'], { bind: [{ targetScopeId: 's-store' }] }]);
    // Another install fits, and its own scope has none: the refusal names the scope, not a missing offer.
    expect(plan(declared, [todoA], 's-todo-c')).toMatchObject({ hosts: [], refusals: [{ code: 'built_for_another_scope', scopeId: 's-todo-c' }] });
    expect(plan(declared, [crm], 's-todo-c').refusals[0]).toMatchObject({ code: 'contract_not_offered' });
  });

  it("lets an app use a plugin's offer, as a host calls its plugin", () => {
    expect(plan({ uses: { [PERSON]: use({ id: 'string' }) } }, [board]).refusals).toEqual([]);
  });

  it('binds a use a dependency entry names to an install of that app alone, its pinned copy included (D-89 Q2)', () => {
    const uses = { [LISTS]: use({ id: 'string' }) };
    // Unnamed, two apps fit and the admin chooses; named, the other app's install is a candidate that does not fit.
    expect(contractBindingTargets(plan({ uses }, [todoA, crm]))).toMatchObject({ refused: { code: 'choice_required' } });
    const named = plan({ uses, usedWith: { [LISTS]: 'crm' } }, [todoA, crm]);
    expect(named.uses[0]!.candidates).toEqual([
      { scopeId: 's-crm', app: 'crm', plugin: false, misfits: [] },
      { scopeId: 's-todo-a', app: 'todo', plugin: false, misfits: [{ path: 'dependencies', reason: `this app uses ${LISTS} with 'crm', and this install runs 'todo'` }] },
    ]);
    expect(contractBindingTargets(named)).toEqual({ bind: [{ app: 'crm', targetScopeId: 's-crm', contracts: [LISTS] }] });
    expect(contractBindingTargets(named, { uses: { [LISTS]: 's-todo-a' } })).toMatchObject({ refused: { code: 'choice_invalid' } });
    // Only the other app offers it: refused, as a use nothing fits is.
    expect(plan({ uses, usedWith: { [LISTS]: 'crm' } }, [todoA]).refusals).toEqual([{ code: 'contract_not_offered', contract: LISTS }]);
    // The tenant's own pinned copy of the named app is that app, as the push check reads it; another
    // tenant's (a listed app may be registered so), or a copy whose tenant is unknown, is not.
    const pinned = { ...install('s-pinned', 'acme/crm', crm.offers), tenantSlug: 'acme' };
    const foreign = { ...install('s-foreign', 'other/crm', crm.offers), tenantSlug: 'acme' };
    const unknown = install('s-unknown', 'acme/crm', crm.offers);
    expect(plan({ uses, usedWith: { [LISTS]: 'crm' } }, [pinned, foreign, unknown]).uses[0]!.candidates.map((c) => [c.scopeId, c.misfits.length])).toEqual([
      ['s-foreign', 1],
      ['s-pinned', 0],
      ['s-unknown', 1],
    ]);
  });
});

it('marks a child scope as one, which the plan gives to a plugin alone (K-64, D-94)', () => {
  const held = (id: string, parentScopeId: string | null) =>
    ({ scope: { id, parentScopeId }, app: 'todo', declared: { offers: todoA.offers } }) as unknown as ContractInstall;
  expect(offeringInstallsIn([held('s-home', null), held('s-child', 's-home')]).map((i) => [i.scopeId, i.child])).toEqual([['s-home', false], ['s-child', true]]);
});

describe('contractBindingTargets — the rows an install writes, from its plan and the admin\'s choice', () => {
  const pluginUses = { plugin: true as const, uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } };
  const todoC = install('s-todo-c', 'todo', todoA.offers);
  const targets = (declared: EmittedAppContracts, installs: OfferingInstall[], choice?: Parameters<typeof contractBindingTargets>[1]) =>
    contractBindingTargets(contractBindingPlan(declared, installs, null), choice);

  it('binds a plugin to its one host with every contract it uses, and an app once per offering app', () => {
    expect(targets(pluginUses, [todoA, crm])).toEqual({ bind: [{ app: 'todo', targetScopeId: 's-todo-a', contracts: [PERSON, LISTS] }] });
    expect(targets({ uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } }, [todoB, crm], {})).toEqual({
      bind: [
        { app: 'crm', targetScopeId: 's-crm', contracts: [LISTS] },
        { app: 'todo', targetScopeId: 's-todo-b', contracts: [PERSON] },
      ],
    });
    expect(targets(pluginUses, [todoA, todoC], { host: 's-todo-c' })).toEqual({ bind: [{ app: 'todo', targetScopeId: 's-todo-c', contracts: [PERSON, LISTS] }] });
  });

  it("binds a plugin to the app's home scope unless a child scope is named, so adding one changes no install (D-94)", () => {
    const store = install('s-store', 'todo', todoA.offers, false, true);
    const bound = (installs: OfferingInstall[], host?: string) => targets(pluginUses, installs, host ? { host } : undefined);
    expect(bound([todoA, store])).toMatchObject({ bind: [{ targetScopeId: 's-todo-a' }] });
    expect(bound([todoA, store], 's-store')).toMatchObject({ bind: [{ targetScopeId: 's-store' }] });
    expect(bound([todoA, todoC, store])).toMatchObject({ refused: { code: 'choice_required' } });
  });

  // D-89 (owner decision 2026-12-17): the app runs without an optional use, so nothing about it refuses an install.
  it("leaves an optional use unbound where nothing fits or several do, binds it where one does or one is chosen, and never reads a plugin's as optional", () => {
    const optional = (extra: EmittedAppContracts['uses'] = {}): EmittedAppContracts => ({ uses: { [LISTS]: { ...use({ id: 'string' }), optional: true }, ...extra } });
    expect(contractBindingPlan(optional(), [], null)).toMatchObject({ refusals: [], uses: [{ contract: LISTS, optional: true, candidates: [] }] });
    expect(targets(optional(), [])).toEqual({ bind: [] });
    expect(targets(optional(), [crm, todoA])).toEqual({ bind: [] });
    expect(targets(optional(), [crm])).toEqual({ bind: [{ app: 'crm', targetScopeId: 's-crm', contracts: [LISTS] }] });
    expect(targets(optional(), [crm, todoA], { uses: { [LISTS]: 's-todo-a' } })).toEqual({ bind: [{ app: 'todo', targetScopeId: 's-todo-a', contracts: [LISTS] }] });
    expect(targets(optional({ [PERSON]: use({ id: 'string' }) }), [crm])).toMatchObject({ refused: { code: 'contract_not_offered', message: expect.stringContaining(PERSON) } });
    expect(contractBindingPlan({ plugin: true, ...optional() }, [], null).refusals).toEqual([{ code: 'contract_not_offered', contract: LISTS }]);
  });

  // An optional use's lone candidate is never what refuses an install: it yields to the admin's pick for a
  // required use, to a live row the caller holds, and to the install the people come from.
  it("leaves an optional use's one candidate unbound where it would contradict a required pick or what stands", () => {
    // The optional use sorts first, so it is the one judged first unless the required uses go before it.
    const todoOnlyLists = install('s-todo-l', 'todo', { [LISTS]: todoA.offers[LISTS]! });
    const declared: EmittedAppContracts = { uses: { [PERSON]: { ...use({ id: 'string' }), optional: true }, [LISTS]: use({ id: 'string' }) } };
    const plan = contractBindingPlan(declared, [todoA, todoOnlyLists], null);
    const row = (app: string | null, targetScopeId: string, contracts: string[], invalidated = false) => ({ app, targetScopeId, contracts, invalidated });
    expect(contractBindingTargets(plan, { uses: { [LISTS]: 's-todo-l' } })).toEqual({ bind: [{ app: 'todo', targetScopeId: 's-todo-l', contracts: [LISTS] }] });
    expect(contractBindingTargets(plan, { uses: { [LISTS]: 's-todo-a' } })).toEqual({ bind: [{ app: 'todo', targetScopeId: 's-todo-a', contracts: [PERSON, LISTS] }] });
    const alone = contractBindingPlan({ uses: { [LISTS]: { ...use({ id: 'string' }), optional: true } } }, [todoA, crm], null);
    const crmLists = contractBindingPlan({ uses: { [LISTS]: { ...use({ id: 'string' }), optional: true } } }, [crm], null);
    expect(contractBindingTargets(crmLists, {}, [row('crm', 's-crm-old', [])])).toEqual({ bind: [] });
    expect(contractBindingTargets(crmLists, {}, [row('todo', 's-todo-a', [LISTS])])).toEqual({ bind: [] });
    // A gone install's row still holds its app's place, which the peers panel changes; it holds no contract.
    expect(contractBindingTargets(crmLists, {}, [row('crm', 's-crm-old', [LISTS], true)])).toEqual({ bind: [] });
    expect(contractBindingTargets(crmLists, {}, [row('todo', 's-todo-a', [LISTS], true), row('crm', 's-crm', [])])).toEqual({
      bind: [{ app: 'crm', targetScopeId: 's-crm', contracts: [LISTS] }],
    });
    expect(contractBindingTargets(alone, { uses: { [LISTS]: 's-todo-a' } }, [row('crm', 's-crm', [LISTS])])).toMatchObject({ bind: [{ targetScopeId: 's-todo-a' }] });
  });

  it.each([
    ['what the plan refuses', { uses: { [PERSON]: use({ id: 'string' }) } }, [crm], undefined, 'contract_not_offered'],
    ['a plugin with two hosts and no choice', pluginUses, [todoA, todoC], undefined, 'choice_required'],
    ['a plugin host that is not one', pluginUses, [todoA, crm], { host: 's-crm' }, 'choice_invalid'],
    ['a plugin chosen per use', pluginUses, [todoA], { uses: { [PERSON]: 's-todo-a' } }, 'choice_invalid'],
    ['an app given a host', { uses: { [LISTS]: use({ id: 'string' }) } }, [crm], { host: 's-crm' }, 'choice_invalid'],
    ['an app choosing for a contract it does not use', { uses: { [LISTS]: use({ id: 'string' }) } }, [crm], { uses: { [PERSON]: 's-todo-a' } }, 'choice_invalid'],
    ['an app use with two fitting installs and no choice', { uses: { [LISTS]: use({ id: 'string' }) } }, [crm, todoA], undefined, 'choice_required'],
    [
      'an app whose uses would need two installs of one app',
      { uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } },
      [todoA, todoC],
      { uses: { [PERSON]: 's-todo-a', [LISTS]: 's-todo-c' } },
      'two_installs_of_one_app',
    ],
  ] as const)('refuses %s', (_, declared, installs, choice, code) => {
    expect(targets(declared, [...installs], choice)).toMatchObject({ refused: { code } });
  });
});

describe("oneInstallChoice — the people master and the contract choice, where both come from one app", () => {
  const both = { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) };
  const plugin: EmittedAppContracts = { plugin: true, uses: both };
  const todoC = install('s-todo-c', 'todo', todoA.offers);
  const old = install('s-todo-old', 'todo', {});
  const pinned = install('s-pinned', 'acme/todo', todoA.offers);
  const choose = (declared: EmittedAppContracts, installs: OfferingInstall[], choice?: Parameters<typeof oneInstallChoice>[1], chosen?: string) =>
    oneInstallChoice(contractBindingPlan(declared, installs, null), choice, {
      master: 'todo',
      installs: installs.filter((i) => i.app === 'todo' || i.app === 'acme/todo').map(({ scopeId, app }) => ({ scopeId, app })),
      ...(chosen ? { chosen } : {}),
    });

  it.each([
    ["takes the people's install as a plugin's host", plugin, [todoA, todoC], undefined, 's-todo-c', { contracts: { host: 's-todo-c' }, peopleMaster: 's-todo-c' }],
    ["takes it for each use only its app's installs fit", { uses: both }, [todoA, todoC], undefined, 's-todo-c', { contracts: { uses: { [PERSON]: 's-todo-c', [LISTS]: 's-todo-c' } }, peopleMaster: 's-todo-c' }],
    ["takes the people from the plugin's host", plugin, [todoA, todoC], { host: 's-todo-c' }, undefined, { contracts: { host: 's-todo-c' }, peopleMaster: 's-todo-c' }],
    ['takes the people from the one install that fits, beside an older one', plugin, [todoA, old], undefined, undefined, { contracts: {}, peopleMaster: 's-todo-a' }],
    ["takes a plugin's people from its host, also where another app has exactly the master's name", plugin, [old, pinned], undefined, undefined, { contracts: {}, peopleMaster: 's-pinned' }],
    ["leaves an app's people with the app named exactly, when its contracts bind to another of that name", { uses: both }, [old, pinned], undefined, undefined, { contracts: {} }],
    ['keeps two apps apart: people from one, contracts from the other', plugin, [old, pinned], undefined, 's-todo-old', { contracts: {}, peopleMaster: 's-todo-old' }],
  ] as const)('%s', (_, declared, installs, choice, chosen, expected) => {
    expect(choose(declared, [...installs], choice, chosen)).toEqual(expected);
  });

  it.each([
    ['a host and a people install of one app that differ', [todoA, todoC], { host: 's-todo-a' }, 's-todo-c'],
    ['people from an install of the app that cannot be the host', [todoA, old], undefined, 's-todo-old'],
    ["people from the workspace's own app, where the host is the app named exactly: one name, two installs", [todoA, install('s-pinned', 'acme/todo', {})], undefined, 's-pinned'],
  ] as const)('refuses %s', (_, installs, choice, chosen) => {
    expect(choose(plugin, [...installs], choice, chosen)).toMatchObject({ refused: { code: 'people_elsewhere' } });
  });

  it("refuses a child scope of the people's app as the host, since the app answers for its people in its home scope only (D-94)", () => {
    const store = install('s-store', 'todo', todoA.offers, false, true);
    const pick = (choice?: Parameters<typeof oneInstallChoice>[1], chosen?: string, master = 'todo') =>
      oneInstallChoice(contractBindingPlan(plugin, [todoA, store], null), choice, { master, installs: master === 'todo' ? [{ scopeId: 's-todo-a', app: 'todo' }] : [{ scopeId: 's-hr', app: 'hr' }], ...(chosen ? { chosen } : {}) });
    expect(pick({ host: 's-store' })).toMatchObject({ refused: { code: 'people_at_home_scope' } });
    expect(pick({ host: 's-store' }, 's-todo-a')).toMatchObject({ refused: { code: 'people_at_home_scope' } });
    // Unnamed, the home scope is the host. And a plugin whose people another app answers for may have the store.
    expect(pick()).toEqual({ contracts: {}, peopleMaster: 's-todo-a' });
    expect(pick({ host: 's-store' }, undefined, 'hr')).toEqual({ contracts: { host: 's-store' } });
  });

  it("leaves an optional use unbound when its one candidate is another install of the people's app", () => {
    const lists = { [LISTS]: todoA.offers[LISTS]! };
    const declared: EmittedAppContracts = { uses: { [LISTS]: { ...use({ id: 'string' }), optional: true } } };
    expect(choose(declared, [install('s-todo-l', 'todo', lists), install('s-todo-x', 'todo', {})], undefined, 's-todo-x')).toEqual({
      contracts: {},
      peopleMaster: 's-todo-x',
    });
  });

  it('asks for a use two apps offer, whichever install the people come from', () => {
    expect(choose({ uses: { [LISTS]: use({ id: 'string' }) } }, [todoA, crm], undefined, 's-todo-a')).toMatchObject({ refused: { code: 'choice_required' } });
  });
});

describe("choiceHeld — the choice a caller's rows already make", () => {
  const row = (targetScopeId: string, over: object = {}) => ({ targetScopeId, active: true, invalidated: false, ...over }) as unknown as HeldBinding;
  const app = contractBindingPlan({ uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } }, [todoA, todoB], null);
  const plugin = contractBindingPlan({ plugin: true, uses: { [PERSON]: use({ id: 'string' }) } }, [todoA, todoB], null);

  it('reads the install of each use, and a plugin’s host, off one live row, and nothing off a stopped, suspended or double one', () => {
    expect(choiceHeld(app, [row('s-todo-b')])).toEqual({ uses: { [PERSON]: 's-todo-b' } });
    expect(choiceHeld(plugin, [row('s-todo-b')])).toEqual({ host: 's-todo-b' });
    expect(choiceHeld(plugin, [row('s-todo-b', { invalidated: true }), row('s-elsewhere')])).toEqual({});
    expect(choiceHeld(plugin, [row('s-todo-b', { active: false })])).toEqual({});
    expect(choiceHeld(plugin, [row('s-todo-a'), row('s-todo-b')])).toEqual({});
  });
});

describe('hostUsesBoundBy — the optional uses a new install would be bound for (D-89, owner decision 2026-12-17)', () => {
  const notes = install('s-notes', 'notes', { [LISTS]: offer({ id: 'string' }) });
  const optional = { ...use({ id: 'string' }), optional: true as const };
  const todo = (over: Partial<UsingInstall> = {}): UsingInstall => ({
    scopeId: 's-todo', app: 'todo', declared: { uses: { [LISTS]: { ...optional, as: 'person', personalData: true } } }, builtForScope: null, rows: [], ...over,
  });
  const row = (app: string, over: object = {}) => ({ app, vertical: app, targetScopeId: `s-${app}-1`, active: true, invalidated: false, ...over }) as unknown as HeldBinding;
  const bound = [{ scopeId: 's-todo', app: 'todo', contract: LISTS, as: 'person', personalData: true }];

  it.each<[string, OfferingInstall, readonly OfferingInstall[], UsingInstall, unknown[]]>([
    ['binds an unbound optional use the new install alone fits, saying how it calls', notes, [], todo(), bound],
    ['binds it beside an install whose offer does not fit', notes, [install('s-crm', 'crm', { [LISTS]: offer({ name: 'string' }) })], todo(), bound],
    ['binds it beside a child scope that fits too, which an app\'s use never binds to', notes, [install('s-store', 'crm', { [LISTS]: offer({ id: 'string' }) }, false, true)], todo(), bound],
    ['binds it where the row carrying the contract has stopped', notes, [], todo({ rows: [row('crm', { contracts: [LISTS], invalidated: true })] }), bound],
    ['leaves a use another install fits too for the peers panel', notes, [crm], todo(), []],
    ['leaves a use a row carries already', notes, [], todo({ rows: [row('crm', { contracts: [LISTS] })] }), []],
    ['leaves a host bound to another install of the offering app, gone or not', notes, [], todo({ rows: [row('notes', { invalidated: true })] }), []],
    ['leaves a required use', notes, [], todo({ declared: { uses: { [LISTS]: use({ id: 'string' }) } } }), []],
    ['leaves a use the new install does not fit', install('s-notes', 'notes', { [LISTS]: offer({ name: 'string' }) }), [], todo(), []],
    ['leaves an app built for one scope (D-94)', notes, [], todo({ builtForScope: 's-elsewhere' }), []],
    ['binds no use to a child scope', install('s-notes', 'notes', notes.offers, false, true), [], todo(), []],
    ['never binds a plugin backwards', notes, [], todo({ declared: { plugin: true, uses: { [LISTS]: optional } } }), []],
    ['leaves a use the host names under another app (D-89 Q2)', notes, [], todo({ declared: { uses: { [LISTS]: { ...optional, as: 'person', personalData: true } }, usedWith: { [LISTS]: 'crm' } } }), []],
    ['binds a use the host names under this app beside another app that fits', notes, [crm], todo({ declared: { uses: { [LISTS]: { ...optional, as: 'person', personalData: true } }, usedWith: { [LISTS]: 'notes' } } }), bound],
  ])('%s', (_, offering, others, host, expected) => {
    expect(hostUsesBoundBy(offering, others, [host])).toEqual(expected);
  });
});
