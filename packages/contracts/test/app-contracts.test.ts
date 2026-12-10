import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseContractName } from '../src/app-contracts.js';
import { contractOperationFits, contractEventFits } from '../src/contract-shape.js';
import { emitModel, emittedModel } from '../src/model.js';
import { appContractsOf, eventPayloadJsonSchemaOf } from '../src/operations.js';
import { personResolveInput, personResolveOutput } from '../src/people.js';

// The one pair in the repository: Todo serves the person contract, Notes (a plugin of it) asks.
const todoOps = {
  'todo/resolve-person': { input: personResolveInput, output: personResolveOutput },
  'todo/make': {
    input: z.object({ title: z.string() }),
    output: z.object({ id: z.string(), title: z.string(), done: z.boolean() }),
    emits: { type: 'todo.item-made', payload: ['id', 'title'] },
  },
} as const;

const notesUse = {
  operations: {
    resolve: {
      input: z.object({ issuer: z.string().nullable(), sub: z.string(), verifiedEmail: z.string().nullable() }),
      output: z.object({ person: z.object({ id: z.string(), status: z.enum(['invited', 'active', 'blocked']) }).nullable() }),
    },
  },
  events: { made: { payload: z.object({ id: z.string() }) } },
};

describe('parseContractName — @<owner>/<name>@<major>, the owner a registry slug (app-contracts §3)', () => {
  it.each([
    ['@todo/lists@1', 'todo', 'lists', 1, '@todo/lists@1'],
    ['@t-abc/crm/customers@2', 't-abc/crm', 'customers', 2, '@t-abc/crm/customers@2'],
    ['@substrat/identity.person@1', 'substrat', 'identity.person', 1, '@substrat/identity.person@1'],
    ['identity.person@1', 'substrat', 'identity.person', 1, '@substrat/identity.person@1'],
    ['@notes/attachments@0', 'notes', 'attachments', 0, '@notes/attachments@0'],
  ])('%s', (text, owner, name, major, canonical) => {
    expect(parseContractName(text)).toEqual({ owner, name, major, canonical });
  });

  it.each(['@todo/lists', '@todo/lists@01', '@a/b/c/d@1', '@Todo/lists@1', '@todo/@1', 'todo/lists@1', '@todo/lists@-1', ''])(
    'refuses %j',
    (text) => expect(parseContractName(text)).toBeNull(),
  );
});

describe('appContractsOf — the declaration, rendered into model.json (app-contracts §4, D-84)', () => {
  const offered = appContractsOf(todoOps, {
    offers: { 'identity.person@1': { operations: { resolve: 'todo/resolve-person' }, events: { made: 'todo.item-made' } } },
  });
  const used = appContractsOf({}, { plugin: true, uses: { '@substrat/identity.person@1': notesUse } });

  it('takes an offer\'s shapes from the operation and the event that serve it, under the canonical name', () => {
    expect(offered).toEqual({
      offers: {
        '@substrat/identity.person@1': {
          operations: {
            resolve: {
              operation: 'todo/resolve-person',
              input: eventPayloadJsonSchemaOf(personResolveInput, 'input'),
              output: eventPayloadJsonSchemaOf(personResolveOutput, 'output'),
            },
          },
          events: { made: { type: 'todo.item-made', payload: eventPayloadJsonSchemaOf(z.object({ id: z.string(), title: z.string() })) } },
        },
      },
    });
  });

  it('carries the use and the plugin marker through emitModel and the parse a push applies, and the pair fits', () => {
    const model = emitModel({}, { appContracts: used });
    expect(model).toMatchObject({ plugin: true, uses: { '@substrat/identity.person@1': {} } });
    expect(emittedModel.parse(JSON.parse(JSON.stringify(model)))).toEqual(model);
    const use = used.uses!['@substrat/identity.person@1']!;
    const offer = offered.offers!['@substrat/identity.person@1']!;
    expect(contractOperationFits(use.operations!.resolve!, offer.operations!.resolve!)).toEqual([]);
    expect(contractEventFits(use.events!.made!, offer.events!.made!)).toEqual([]);
  });

  it('renders each schema as the side it stands for: a default is optional to whoever parses it', () => {
    const withDefault = z.object({ id: z.string(), limit: z.number().default(10) });
    const op = { input: withDefault, output: withDefault };
    const { contracts, uses } = appContractsOf(
      {},
      { contracts: { '@todo/lists@1': { operations: { page: op } } }, uses: { '@todo/lists@1': { operations: { page: op } } } },
    );
    const required = (s: unknown) => (s as { required?: string[] }).required;
    // The definition accepts the input and produces the output; the use sends the one and reads the other.
    expect(required(contracts!['@todo/lists@1']!.operations!.page!.input)).toEqual(['id']);
    expect(required(contracts!['@todo/lists@1']!.operations!.page!.output)).toEqual(['id', 'limit']);
    expect(required(uses!['@todo/lists@1']!.operations!.page!.input)).toEqual(['id', 'limit']);
    expect(required(uses!['@todo/lists@1']!.operations!.page!.output)).toEqual(['id']);
  });

  it('leaves a model that declares no contract unchanged', () => {
    expect(appContractsOf(todoOps, {})).toEqual({});
    expect(Object.keys(emitModel({}, { appContracts: {} }))).toEqual(['entities']);
  });

  it.each([
    ['a malformed name', { uses: { 'identity.person': notesUse } }, /uses 'identity.person', which is not a contract name/],
    ['two spellings of one contract', { uses: { 'identity.person@1': notesUse, '@substrat/identity.person@1': notesUse } }, /uses @substrat\/identity.person@1 twice/],
    ['a contract with no member', { contracts: { '@todo/lists@1': {} } }, /defines @todo\/lists@1 with no operation or event/],
    ['an offer of an undeclared operation', { offers: { '@todo/lists@1': { operations: { page: 'todo/page' as 'todo/make' } } } }, /as 'todo\/page', which is not a declared operation/],
    ['an offer of an event nothing emits', { offers: { '@todo/lists@1': { events: { gone: 'todo.gone' } } } }, /as 'todo.gone', which no operation emits/],
    [
      'a schema outside the subset',
      { uses: { '@todo/lists@1': { events: { made: { payload: z.object({ meta: z.unknown() }) } } } } },
      /uses @todo\/lists@1 made.payload is outside the comparable subset at meta/,
    ],
    ['a plugin that uses nothing', { plugin: true, offers: { '@notes/notes@1': { operations: { make: 'todo/make' } } } }, /a plugin uses at least one contract/],
  ] as const)('refuses %s', (_, declared, message) => {
    expect(() => appContractsOf(todoOps, declared)).toThrow(message);
  });
});

describe('emittedModel — what substrat push and the deploy parse refuse in a model\'s contracts', () => {
  const resolve = { input: { type: 'object', properties: {} }, output: { type: 'object', properties: {} } };

  it.each([
    ['a name not in its canonical spelling', { uses: { 'identity.person@1': { operations: { resolve } } } }, /is written '@substrat\/identity.person@1' in model.json/],
    ['a malformed name', { offers: { '@todo/lists': { operations: { r: { operation: 'todo/r', ...resolve } } } } }, /is not a contract name/],
    [
      'a schema outside the subset, with its keyword',
      { contracts: { '@todo/lists@1': { events: { made: { payload: { allOf: [] } } } } } },
      /outside the comparable subset at \(the schema\): 'allOf'/,
    ],
    ['an offered operation that names none', { offers: { '@todo/lists@1': { operations: { r: resolve } } } }, /"r","operation"\],"message":"Invalid input: expected string/],
    ['a plugin that uses nothing', { plugin: true }, /a plugin uses at least one contract/],
    ['a plugin marker that is not true', { plugin: false, uses: { '@todo/lists@1': { operations: { resolve } } } }, /"path":\["plugin"\],"message":"Invalid input: expected true"/],
  ])('refuses %s', (_, fields, message) => {
    const r = emittedModel.safeParse({ entities: {}, ...fields });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(message);
  });

  it('keeps a member kind a later emitter adds out of the way rather than refusing the model', () => {
    const r = emittedModel.parse({ entities: {}, uses: { '@todo/lists@1': { operations: { resolve }, entities: { list: {} } } } });
    expect(r.uses).toEqual({ '@todo/lists@1': { operations: { resolve } } });
  });
});
