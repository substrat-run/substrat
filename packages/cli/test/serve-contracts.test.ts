import { describe, expect, it } from 'vitest';
import { DEV_NODE_SCOPE_ID, scopeId, type EmittedAppContracts } from '@substrat-run/contracts';
import { localContractBindings } from '../src/serve-contracts.js';

/** The contract bindings of a local run (app-contracts §5, §6): who is bound to whom, and what is said of the rest. */
const scope = scopeId.parse(DEV_NODE_SCOPE_ID);
const PERSON = '@substrat/identity.person@1';
const ACCESS = '@todo/access@1';

const obj = (fields: string[]) => ({
  type: 'object',
  properties: Object.fromEntries(fields.map((f) => [f, { type: 'string' }])),
  required: fields,
  additionalProperties: false,
});
const uses = (...contracts: string[]): EmittedAppContracts['uses'] =>
  Object.fromEntries(contracts.map((c) => [c, { operations: { ask: { input: obj([]), output: obj(['id']) } } }]));
const offers = (contracts: string[], output = ['id']): EmittedAppContracts['offers'] =>
  Object.fromEntries(contracts.map((c) => [c, { operations: { ask: { operation: 'x/ask', input: obj([]), output: obj(output) } } }]));
const app = (slug: string, contracts: EmittedAppContracts) => ({ slug, contracts });
const PLUGIN = app('notes', { uses: uses(PERSON, ACCESS), plugin: true });

/** Each offering app's callers, as `caller: contracts`, the empty lists included. */
const boundTo = (served: Parameters<typeof localContractBindings>[0]) => {
  const { to, notes } = localContractBindings(served, scope);
  return { to: Object.fromEntries([...to].map(([s, list]) => [s, list.map((b) => `${b.vertical}: ${b.contracts.join(' ')}`)])), notes };
};

describe('localContractBindings', () => {
  it('delivers each binding to the offering app, named by the caller, and an empty list to every other app', () => {
    const { to, notes } = localContractBindings([PLUGIN, app('todo', { offers: offers([PERSON, ACCESS]) })], scope);
    expect([...to]).toEqual([
      ['notes', []],
      ['todo', [{ callerScopeId: scope, vertical: 'notes', contracts: [PERSON, ACCESS] }]],
    ]);
    expect(notes).toEqual([]);
    // D-89 (row 14 step 3-3): a use that takes personal data is named, as a hosted binding names it.
    const taking = app('notes', { uses: { ...uses(PERSON, ACCESS), [ACCESS]: { ...uses(ACCESS)![ACCESS]!, personalData: true } }, plugin: true });
    expect(localContractBindings([taking, app('todo', { offers: offers([PERSON, ACCESS]) })], scope).to.get('todo')).toEqual([
      { callerScopeId: scope, vertical: 'notes', contracts: [PERSON, ACCESS], personal: [ACCESS] },
    ]);
  });

  it("gives a plugin one host, the first served that fits every use, and an app each use's own", () => {
    const person = app('people', { offers: offers([PERSON]) });
    const both = app('todo', { offers: offers([PERSON, ACCESS]) });
    expect(boundTo([PLUGIN, person, both])).toEqual({
      to: { notes: [], people: [], todo: [`notes: ${PERSON} ${ACCESS}`] },
      notes: [],
    });

    const { to, notes } = boundTo([app('crm', { uses: uses(PERSON, ACCESS) }), person, both]);
    expect(to).toEqual({ crm: [], people: [`crm: ${PERSON}`], todo: [`crm: ${ACCESS}`] });
    expect(notes).toEqual([`crm: ${PERSON} could be bound to people or todo; bound to people, served first`]);
  });

  // D-89 Q2: a use a dependency entry names binds to that app alone, as a hosted install binds it.
  it('binds a use its dependencies name to that app alone, and to no other app when that one is not served', () => {
    const person = app('people', { offers: offers([PERSON]) });
    const both = app('todo', { offers: offers([PERSON, ACCESS]) });
    const crm = (named: string) => ({ ...app('crm', { uses: uses(PERSON, ACCESS) }), usedWith: { [PERSON]: named } });
    expect(boundTo([crm('todo'), person, both])).toEqual({ to: { crm: [], people: [], todo: [`crm: ${PERSON} ${ACCESS}`] }, notes: [] });
    expect(boundTo([crm('wiki'), person, both])).toEqual({
      to: { crm: [], people: [], todo: [`crm: ${ACCESS}`] },
      notes: [`crm: not bound for ${PERSON}: its dependency uses it with wiki, which is not served here or does not offer it`],
    });
  });

  it.each([
    ['nothing served offers it', [PLUGIN], 'no app that can be its host served here offers it'],
    ['only another plugin offers it', [PLUGIN, app('files', { plugin: true, offers: offers([PERSON, ACCESS]) })], 'no app that can be its host served here offers it'],
    ['the offer answers another shape', [PLUGIN, app('todo', { offers: offers([PERSON, ACCESS], ['name']) })], 'its shape does not fit (todo: ask.output'],
    ['no one app offers all a plugin uses', [PLUGIN, app('a', { offers: offers([PERSON]) }), app('b', { offers: offers([ACCESS]) })], 'a plugin has one host'],
  ])('binds nothing and says why when %s', (_why, served, said) => {
    const { to, notes } = boundTo(served);
    expect(Object.values(to).flat()).toEqual([]);
    expect(notes.length).toBeGreaterThan(0);
    for (const note of notes) expect(note).toContain(said);
  });
});
