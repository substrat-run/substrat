import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { foldProtocolContracts, parseContractName } from '../src/app-contracts.js';
import { contractEntityFits, contractOperationFits, contractEventFits } from '../src/contract-shape.js';
import { emitModel, emittedModel } from '../src/model.js';
import { appContractsOf, eventPayloadJsonSchemaOf, exportedEventSchemasOf, offersDeclaredBy } from '../src/operations.js';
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

  // D-89 (owner decision 2026-12-17): an app may run without a contract it uses.
  it('writes a use optional only when it is, and the parse a push applies keeps it', () => {
    const { uses } = appContractsOf(todoOps, { uses: { '@todo/lists@1': { ...notesUse, optional: true }, '@todo/other@1': notesUse } });
    expect(uses!['@todo/lists@1']).toMatchObject({ optional: true });
    expect(uses!['@todo/other@1']).not.toHaveProperty('optional');
    expect(emittedModel.parse(JSON.parse(JSON.stringify(emitModel({}, { appContracts: { uses } })))).uses).toEqual(uses);
  });

  it('leaves a model that declares no contract unchanged', () => {
    expect(appContractsOf(todoOps, {})).toEqual({});
    expect(Object.keys(emitModel({}, { appContracts: {} }))).toEqual(['entities']);
  });

  it.each([
    ['a malformed name', { uses: { 'identity.person': notesUse } }, /uses 'identity.person', which is not a contract name/],
    ['two spellings of one contract', { uses: { 'identity.person@1': notesUse, '@substrat/identity.person@1': notesUse } }, /uses @substrat\/identity.person@1 twice/],
    ['a contract with no member', { contracts: { '@todo/lists@1': {} } }, /defines @todo\/lists@1 with no operation, event or entity/],
    ['an offer of an undeclared operation', { offers: { '@todo/lists@1': { operations: { page: 'todo/page' as 'todo/make' } } } }, /as 'todo\/page', which is not a declared operation/],
    ['an offer of an event nothing emits', { offers: { '@todo/lists@1': { events: { gone: 'todo.gone' } } } }, /as 'todo.gone', which no operation emits/],
    [
      'a schema outside the subset',
      { uses: { '@todo/lists@1': { events: { made: { payload: z.object({ meta: z.unknown() }) } } } } },
      /uses @todo\/lists@1 made.payload is outside the comparable subset at meta/,
    ],
    ['a plugin that uses nothing', { plugin: true, offers: { '@notes/notes@1': { operations: { make: 'todo/make' } } } }, /a plugin uses at least one contract/],
    ['a plugin with an optional use', { plugin: true, uses: { '@todo/lists@1': { ...notesUse, optional: true } } }, /a plugin's use is never optional: .*\(@todo\/lists@1\)/],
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
    ['a plugin with an optional use', { plugin: true, uses: { '@todo/lists@1': { operations: { resolve }, optional: true } } }, /a plugin's use is never optional/],
    ['a plugin marker that is not true', { plugin: false, uses: { '@todo/lists@1': { operations: { resolve } } } }, /"path":\["plugin"\],"message":"Invalid input: expected true"/],
  ])('refuses %s', (_, fields, message) => {
    const r = emittedModel.safeParse({ entities: {}, ...fields });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(message);
  });

  it('keeps a member kind a later emitter adds out of the way rather than refusing the model', () => {
    const r = emittedModel.parse({ entities: {}, uses: { '@todo/lists@1': { operations: { resolve }, streams: { list: {} } } } });
    expect(r.uses).toEqual({ '@todo/lists@1': { operations: { resolve } } });
  });
});

describe('an entity other apps keep copies of (K-75)', () => {
  const fields = z.object({ id: z.string(), name: z.string(), team: z.string().nullable(), phone: z.string().nullable() });
  const entities = {
    account: { table: 'crm_accounts', fields, erasable: ['phone'] },
    filed: { table: 'crm_filed', fields, archive: { permission: 'crm:archive' } },
    pair: { table: 'crm_pairs', fields, primaryKey: ['id', 'team'] },
  };
  const row = fields.pick({ id: true, name: true, team: true });
  const about = (type: string, payload: readonly string[], entity = 'account') => ({ input: z.object({}), output: fields, emits: { type, entity, entityIdFrom: 'id', payload } });
  const ops = {
    'crm/list': { input: z.object({ team: z.string().optional() }), output: row, permission: 'account:read', paged: { over: { entity: 'account', sortable: ['name'] }, position: true } },
    'crm/list-plain': { input: z.object({}), output: row, permission: 'account:read', paged: {} },
    'crm/list-of-team': { input: z.object({ team: z.string() }), output: row, permission: 'account:read', paged: { position: true } },
    'crm/list-phones': { input: z.object({}), output: fields, permission: 'account:read', paged: { position: true } },
    'crm/list-pairs': { input: z.object({}), output: row, permission: 'account:read', paged: { over: { entity: 'pair', sortable: ['name'] }, position: true } },
    'crm/create': about('crm.created', ['id', 'name']),
    'crm/rename': about('crm.renamed', ['id', 'name']),
    'crm/move': about('crm.moved', ['id', 'name', 'team']),
    'crm/call': about('crm.called', ['id', 'phone']),
    'crm/delete': about('crm.deleted', ['id']),
    'crm/pair': about('crm.paired', ['id'], 'pair'),
  };
  const events = { created: 'crm.created', changed: ['crm.renamed', 'crm.moved'], deleted: 'crm.deleted' };
  const name = '@crm/account@1';
  type Offer = { entity: string; list: string; events: Record<string, string | string[]> };
  const offer = (over: Partial<Offer> = {}) =>
    appContractsOf(ops, { offers: { [name]: { entities: { account: { entity: 'account', list: 'crm/list', events, ...over } as never } } } }, entities);
  const use = (over: object = {}) =>
    appContractsOf({}, {
      uses: {
        [name]: {
          entities: {
            account: {
              identity: 'id',
              row: z.object({ id: z.string(), name: z.string() }),
              events: { created: { payload: z.object({ name: z.string() }) }, changed: { payload: z.object({ name: z.string() }) } },
              handles: { merge: true, erasure: true },
              ...over,
            } as never,
          },
        },
      },
    });
  const fits = (u: ReturnType<typeof use>, o = offer()) =>
    contractEntityFits(u.uses![name]!.entities!.account!, o.offers![name]!.entities!.account!).map((m) => m.path);

  it('is offered from the app\'s own declarations, exported, and fits a use that handles merge and erasure', () => {
    const exported = exportedEventSchemasOf(ops, ['crm.created', 'crm.renamed', 'crm.moved', 'crm.deleted'].map((type) => ({ type, schemaVersion: 1, readPermission: 'account:read' })));
    const model = emitModel({}, { exports: exported, appContracts: offer() });
    const account = emittedModel.parse(JSON.parse(JSON.stringify(model))).offers![name]!.entities!.account!;
    expect(account).toMatchObject({ entity: 'account', identity: 'id', list: { operation: 'crm/list' } });
    expect(account.events.changed?.map((e) => e.type)).toEqual(['crm.moved', 'crm.renamed']);
    expect(fits(use())).toEqual([]);
    // Another app's copy starts from the list, so the binding admits that call with the list's key.
    expect(offersDeclaredBy(ops, offer())).toEqual({ offers: [{ contract: name, operations: ['crm/list'], permissions: ['account:read'], copied: ['crm.created', 'crm.deleted', 'crm.moved', 'crm.renamed'] }] });
    expect(() => emitModel({}, { exports: exported.slice(1), appContracts: offer() })).toThrow(/whose events crm.created this app does not export/);
  });

  // D-89 (row 14 step 3-3): an offered operation's personal fields, which a use without personal data
  // is answered without: the entity's own, found, and the rest named on the offer.
  it("withholds the fields the entity an offered operation is about declares personal, and those the offer names", () => {
    const withPage = { ...ops, 'crm/page': { input: z.object({}), output: fields, permission: 'account:read', paged: { over: { entity: 'account', sortable: ['name'] } } } };
    const offered = (personal?: Record<string, string[]>, contract = name) =>
      appContractsOf(withPage, { offers: { [contract]: { operations: { call: 'crm/call', page: 'crm/page', list: 'crm/list-plain' }, ...(personal ? { personal } : {}) } } }, entities);
    const members = offered({ list: ['name'] }).offers![name]!.operations!;
    expect([members.call!.personal, members.page!.personal, members.list!.personal]).toEqual([['phone'], ['phone'], ['name']]);
    expect(offersDeclaredBy(withPage, offered()).offers[0]!.personal).toEqual([
      { operation: 'crm/call', fields: ['phone'] },
      { operation: 'crm/page', fields: ['phone'], paged: true },
    ]);
    expect(() => offered({ list: ['phone'] })).toThrow(/names personal field\(s\) phone, which its output does not carry/);
    expect(() => offered({ gone: ['name'] })).toThrow(/personal fields of gone, which it serves by no operation/);
    // A column the entity names in snake_case is found under the output's camelCase spelling.
    const contacts = { 'crm/contacts': { input: z.object({}), output: z.object({ id: z.string(), displayName: z.string() }), permission: 'account:read', paged: { over: { entity: 'contact', sortable: ['id'] } } } };
    const contact = { table: 'crm_contacts', fields: z.object({ id: z.string(), display_name: z.string() }), erasable: ['display_name'] };
    expect(appContractsOf(contacts, { offers: { [name]: { operations: { contacts: 'crm/contacts' } } } }, { contact }).offers![name]!.operations!.contacts!.personal).toEqual(['displayName']);
    // The platform's people contract withholds nothing (K-63).
    expect(offered(undefined, 'identity.person@1').offers!['@substrat/identity.person@1']!.operations!.call!.personal).toBeUndefined();
    expect(() => offered({ list: ['name'] }, 'identity.person@1')).toThrow(/the people contract withholds nothing/);
  });

  it.each([
    ['neither merge nor erasure', { handles: {} }, ['handles', 'handles']],
    ['no merge', { handles: { erasure: true } }, ['handles']],
    ['a copy keyed by another field', { identity: 'name' }, ['identity']],
    ['a field one of the changed events does not carry', { events: { changed: { payload: z.object({ team: z.string().nullable() }) } } }, ['changed (crm.renamed).team']],
    ['a row field the list does not carry', { row: z.object({ id: z.string(), phone: z.string() }) }, ['row.phone']],
  ])('does not fit a use with %s', (_, over, paths) => {
    expect(fits(use(over))).toEqual(paths);
  });

  it('takes a use that reads a merge from an app that has none: there is nothing to handle', () => {
    expect(fits(use({ events: { merged: { payload: z.object({ into: z.string() }) } } }))).toEqual([]);
  });

  it.each<[string, Partial<Offer>, RegExp]>([
    ['an entity the app does not declare', { entity: 'person' }, /'person', which is not among the entities/],
    ['a composite key', { entity: 'pair' }, /whose key is id \+ team/],
    ['an entity whose rows can be archived', { entity: 'filed' }, /which can be archived/],
    ['a list without a position', { list: 'crm/list-plain' }, /hands out no position/],
    ['a list that needs an argument', { list: 'crm/list-of-team' }, /cannot be called without team/],
    ['a list of another entity', { list: 'crm/list-pairs' }, /walks 'pair'/],
    ['a row with an erasable field', { list: 'crm/list-phones' }, /would copy 'phone' to other apps \(the list crm\/list-phones\)/],
    ['a payload with an erasable field', { events: { ...events, changed: 'crm.called' } }, /would copy 'phone' to other apps \(the event crm.called\)/],
    ['an event nothing emits', { events: { ...events, deleted: 'crm.gone' } }, /'crm.gone', which no operation emits/],
    ['an event about another entity', { events: { ...events, changed: 'crm.paired' } }, /an event about 'pair'/],
    ['no deletion', { events: { created: 'crm.created', changed: 'crm.renamed' } }, /names no 'deleted' event/],
    ['half a merge', { events: { ...events, merged: 'crm.deleted' } }, /one half of a merge/],
  ])('refuses to offer %s', (_, over, message) => {
    expect(() => offer(over)).toThrow(message);
  });
});

describe('foldProtocolContracts — a member-less platform contract in package.json (D-89, row 14 step 4)', () => {
  it('refuses non-list legacy capabilities before folding either protocol declaration', () => {
    expect(foldProtocolContracts({ uses: ['@substrat/oidc-issuer@1'], requires: 'scrive' }).problems)
      .toEqual(['substrat.requires: expected a list of capability names']);
    expect(foldProtocolContracts({ offers: ['@substrat/oidc-issuer@1'], provides: 'scrive' }).problems)
      .toEqual(['substrat.provides: expected a list of capability names']);
  });

  it('folds an offer and a use into the capability each stands for, once, and leaves an app that writes none alone', () => {
    expect(foldProtocolContracts({ offers: ['@substrat/oidc-issuer@1'] })).toMatchObject({ provides: ['oidc-issuer'], problems: [] });
    // The bare spelling of a platform contract, beside a connector that stays a capability.
    expect(foldProtocolContracts({ uses: ['oidc-issuer@1'], requires: ['scrive'] })).toMatchObject({
      requires: ['scrive', 'oidc-issuer'],
      replaceable: { offers: [], uses: [] },
    });
    expect(foldProtocolContracts({ uses: ['@substrat/oidc-issuer@1'], requires: ['oidc-issuer'] })).toMatchObject({
      requires: ['oidc-issuer'],
      replaceable: { uses: ['oidc-issuer'] },
    });
    expect(foldProtocolContracts({ requires: ['scrive'] })).toEqual({ provides: undefined, requires: ['scrive'], problems: [], replaceable: { offers: [], uses: [] } });
  });

  it('refuses a contract with members, or a list that is not one, naming the entry', () => {
    expect(foldProtocolContracts({ uses: ['@todo/identity.person@1'], offers: 'oidc-issuer' }).problems).toEqual([
      'substrat.offers: a list of platform contracts, such as ["@substrat/oidc-issuer@1"]',
      "substrat.uses.0: '@todo/identity.person@1' is not a platform protocol contract (@substrat/oidc-issuer@1); a contract with operations, events or entities is used in spec/model.ts",
    ]);
  });
});
