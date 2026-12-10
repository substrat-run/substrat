import { describe, expect, it } from 'vitest';
import type { EmittedAppContracts, EmittedContractOffer } from '@substrat-run/contracts';
import { contractBindingPlan, useMisfits, type OfferingInstall } from '../src/contract-binding.js';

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
const install = (scopeId: string, app: string, offers: Record<string, EmittedContractOffer>, plugin = false): OfferingInstall => ({
  scopeId,
  app,
  plugin,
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

  it('reports a stored schema outside the subset as a misfit rather than throwing', () => {
    const odd = { operations: { resolve: { operation: 'x', input: obj({ sub: 'string' }), output: { allOf: [] } } } };
    expect(useMisfits(use({ id: 'string' }), odd)).toEqual([{ path: 'resolve.', reason: expect.stringContaining('allOf') }]);
  });
});

describe('contractBindingPlan — what an install would bind, and what it would be refused for', () => {
  const plan = (declared: EmittedAppContracts, installs: OfferingInstall[], builtForScope: string | null = null) =>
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

  it('binds an app built for one scope to that scope alone (D-94)', () => {
    const declared = { plugin: true as const, uses: { [PERSON]: use({ id: 'string' }), [LISTS]: use({ id: 'string' }) } };
    const todoC = install('s-todo-c', 'todo', todoA.offers);
    expect(plan(declared, [todoA, todoC], 's-todo-c')).toMatchObject({ hosts: ['s-todo-c'], refusals: [] });
    // Another install fits, and its own scope has none: the refusal names the scope, not a missing offer.
    expect(plan(declared, [todoA], 's-todo-c')).toMatchObject({ hosts: [], refusals: [{ code: 'built_for_another_scope', scopeId: 's-todo-c' }] });
    expect(plan(declared, [crm], 's-todo-c').refusals[0]).toMatchObject({ code: 'contract_not_offered' });
  });

  it("lets an app use a plugin's offer, as a host calls its plugin", () => {
    expect(plan({ uses: { [PERSON]: use({ id: 'string' }) } }, [board]).refusals).toEqual([]);
  });
});
