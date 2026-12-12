/**
 * #1835 — the handler/declaration join, as a type the registration enforces.
 *
 * Like `typed-consumers.test.ts`, the `@ts-expect-error` lines ARE the feature: if a check stops
 * biting, `tsc` reports the directive unused and `pnpm --filter @substrat-run/kernel typecheck`
 * goes red. Each refusal has its positive twin beside it, so a check that refuses everything
 * cannot pass for one that refuses the right thing.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  defineEntities,
  defineOperations,
  operationConcurrencyOf,
  operationIdempotencyOptOutsOf,
  operationInputsOf,
  z,
} from '@substrat-run/contracts';
import {
  assertBoundOperations,
  checkHeldOperationsOf,
  operationsFor,
  sharedReadChecksOf,
  undeclaredOperations,
  type ModuleRegistration,
  type OperationHandler,
} from '../src/index.js';
import { forgeBoundOperationsForTest } from '../src/testing.js';

const note = z.object({ id: z.string(), text: z.string() });

const notesOperations = {
  'notes/add': {
    permission: 'note:write',
    input: z.object({ text: z.string() }),
    output: note,
    impersonation: 'refused',
  },
  'notes/rename': {
    permission: 'note:write',
    input: z.object({ id: z.string(), text: z.string() }),
    output: note,
    concurrency: { over: 'note', idFrom: 'id' },
    idempotency: false,
  },
} as const;

const addOp = async (_ctx: unknown, input: { text: string }) => ({ id: 'n1', text: input.text });
const renameOp = async (_ctx: unknown, input: { id: string; text: string }) => ({ id: input.id, text: input.text });

const manifest = { id: 'notes', version: '0.1.0' } as unknown as ModuleRegistration['manifest'];

describe('operationsFor (#1835)', () => {
  it('binds an exact map, with the handler parameters typed from the declaration', () => {
    const bound = operationsFor(notesOperations)({
      'notes/add': async (_ctx, input) => ({ id: 'n1', text: input.text }),
      'notes/rename': renameOp,
    });
    const registration: ModuleRegistration = { manifest, ...bound };
    expect(Object.keys(registration.operations?.handlers ?? {})).toEqual(['notes/add', 'notes/rename']);
  });

  it('binds a named map as well as a literal', () => {
    const OPERATIONS = { 'notes/add': addOp, 'notes/rename': renameOp };
    expect(Object.keys(operationsFor(notesOperations)(OPERATIONS).operations.handlers)).toHaveLength(2);
  });

  it('refuses a declared operation with no handler', () => {
    // @ts-expect-error — 'notes/rename' is declared and not implemented
    operationsFor(notesOperations)({ 'notes/add': addOp });
  });

  it('refuses a handler no operation declares', () => {
    // @ts-expect-error — 'notes/remove' is not declared
    operationsFor(notesOperations)({ 'notes/add': addOp, 'notes/rename': renameOp, 'notes/remove': addOp });
    const OPERATIONS = { 'notes/add': addOp, 'notes/rename': renameOp, 'notes/remove': addOp };
    // @ts-expect-error — the same, through a named map, where no excess-property check applies
    operationsFor(notesOperations)(OPERATIONS);
  });

  it('refuses a handler whose input disagrees with the declaration', () => {
    operationsFor(notesOperations)({
      // @ts-expect-error — the declared input has no `title`
      'notes/add': async (_ctx: unknown, input: { title: string }) => ({ id: 'n1', text: input.title }),
      'notes/rename': renameOp,
    });
  });

  it('refuses a handler whose return disagrees with the declaration', () => {
    operationsFor(notesOperations)({
      // @ts-expect-error — the declared output is a note, not a number
      'notes/add': async () => 1,
      'notes/rename': renameOp,
    });
  });

  it('refuses an entry whose type was erased with a cast', () => {
    // @ts-expect-error — `as never` would otherwise pass every slot
    operationsFor(notesOperations)({ 'notes/add': addOp as never, 'notes/rename': renameOp });
    // @ts-expect-error — and so would `as any`
    operationsFor(notesOperations)({ 'notes/add': addOp as any, 'notes/rename': renameOp });
    // @ts-expect-error — a cast to a function of `any` erases the input and the return all the same
    operationsFor(notesOperations)({ 'notes/add': addOp as (...a: any[]) => any, 'notes/rename': renameOp });
    // @ts-expect-error — and so does an untyped handler, with no cast at all
    operationsFor(notesOperations)({ 'notes/add': async (_c: any, i: any) => i, 'notes/rename': renameOp });
    // @ts-expect-error — a return of `any` alone is enough
    operationsFor(notesOperations)({ 'notes/add': async (_c, i) => JSON.parse(i.text), 'notes/rename': renameOp });
  });

  it('hands the host the inputs, concurrency and opt-outs of the SAME declaration', () => {
    const { operations: bound } = operationsFor(notesOperations)({ 'notes/add': addOp, 'notes/rename': renameOp });
    // The very object `operationInputsOf` returns carries the declared surface (#119) — and a
    // fresh call returns an equal one, so compare what the host reads, not identity.
    expect(Object.keys(bound.inputs ?? {})).toEqual(Object.keys(operationInputsOf(notesOperations)));
    expect(bound.concurrency).toEqual(operationConcurrencyOf(notesOperations));
    expect(bound.idempotencyOptOuts).toEqual(operationIdempotencyOptOutsOf(notesOperations));
    expect(bound.concurrency).toEqual({ 'notes/rename': { entity: 'note', idFrom: 'id' } });
    expect(bound.idempotencyOptOuts).toEqual(['notes/rename']);
    expect(bound.impersonationRefused).toEqual(['notes/add']);
    expect(bound.queries).toEqual([]);
    expect(() => bound.inputs?.['notes/add']?.parse({})).toThrow();
  });
});

describe('the registration field (#1835)', () => {
  it('refuses a plain object literal', () => {
    const registration: ModuleRegistration = {
      manifest,
      // @ts-expect-error — a hand-written map is not a BoundOperations
      operations: { 'notes/add': addOp as OperationHandler<never, unknown> },
    };
    expect(registration).toBeDefined();
  });

  it('refuses the derived maps handed over beside the handlers rather than with them', () => {
    const bound = operationsFor(notesOperations)({ 'notes/add': addOp, 'notes/rename': renameOp });
    const twin: ModuleRegistration = { manifest, ...bound };
    expect(twin.operations?.inputs).toBeDefined();
    const inputs = operationInputsOf(notesOperations);
    // @ts-expect-error — `operationInputs` is not a registration field: the schemas ride with the handlers
    const withInputs: ModuleRegistration = { manifest, ...undeclaredOperations('x', {}), operationInputs: inputs };
    // @ts-expect-error — nor is `operationConcurrency`
    const withConcurrency: ModuleRegistration = { manifest, ...bound, operationConcurrency: {} };
    // @ts-expect-error — nor `operationIdempotencyOptOuts`
    const withOptOuts: ModuleRegistration = { manifest, ...bound, operationIdempotencyOptOuts: [] };
    // A copy of the bound value is not one: the brand is an ES-private field, absent from a spread.
    const other = operationsFor({ 'notes/add': notesOperations['notes/add'] })({ 'notes/add': addOp });
    // @ts-expect-error — the schemas dropped after binding
    const dropped: ModuleRegistration = { manifest, operations: { ...bound.operations, inputs: undefined } };
    // @ts-expect-error — the handlers of one declaration with the schemas of another
    const mixed: ModuleRegistration = { manifest, operations: { ...bound.operations, inputs: other.operations.inputs } };
    const added: ModuleRegistration = {
      manifest,
      // @ts-expect-error — a handler added after binding, with no schema behind it
      operations: { ...bound.operations, handlers: { ...bound.operations.handlers, 'notes/remove': addOp } },
    };
    expect([dropped, mixed, added]).toHaveLength(3);
    // @ts-expect-error — and the bound value cannot be assembled by hand either
    const assembled: ModuleRegistration = { manifest, operations: { handlers: {}, inputs } };
    expect([withInputs, withConcurrency, withOptOuts, assembled]).toHaveLength(4);
  });

  it('accepts the declared exception, which must give its reason', () => {
    const registration: ModuleRegistration = {
      manifest,
      ...undeclaredOperations('a fixture with no declared surface', { 'notes/add': addOp }),
    };
    expect(Object.keys(registration.operations?.handlers ?? {})).toEqual(['notes/add']);
    expect(registration.operations?.inputs).toBeUndefined();
    expect(() => undeclaredOperations('  ', { 'notes/add': addOp })).toThrow(/reason/);
  });
});

describe('operationsFor and derived handlers (#1773)', () => {
  const entities = defineEntities({
    card: { table: 'k_cards', fields: z.object({ id: z.string(), title: z.string() }) },
  });
  const cardsOperations = defineOperations(entities, ['card:read', 'card:write'] as const)({
    'cards/get': {
      summary: 'One card',
      derive: 'get',
      permission: { key: 'card:read', entity: 'card', idFrom: 'cardId' },
      input: z.object({ cardId: z.string() }),
      output: entities.card.fields,
      http: { method: 'GET', path: '/cards/{cardId}' },
    },
    'cards/list': {
      summary: 'Every card',
      authored: 'a fixture exception, to prove an authored handler is still required',
      permission: 'card:read',
      output: entities.card.fields,
      paged: { over: { entity: 'card', sortable: ['title'] } },
      http: { method: 'GET', path: '/cards' },
    },
  });
  const listCards = async () => ({ entries: [], nextCursor: null });

  it('takes no handler for a derived operation, and supplies one — in the branded value', () => {
    const bound = operationsFor(cardsOperations)({ 'cards/list': listCards });
    expect(Object.keys(bound.operations.handlers).sort()).toEqual(['cards/get', 'cards/list']);
    expect(bound.operations.handlers['cards/list']).toBe(listCards);
    expect(() => assertBoundOperations('@test/cards', bound.operations)).not.toThrow();
  });

  it('freezes the derived handlers with the rest: none can be swapped, removed or added', () => {
    const { operations } = operationsFor(cardsOperations)({ 'cards/list': listCards });
    const derived = operations.handlers['cards/get'];
    const handlers = operations.handlers as Record<string, unknown>;
    const edits: Record<string, () => unknown> = {
      swapped: () => Object.assign(operations.handlers, { 'cards/get': listCards }),
      removed: () => delete handlers['cards/get'],
      added: () => Object.assign(operations.handlers, { 'cards/remove': listCards }),
      rebound: () => Object.assign(operations, { handlers: { 'cards/list': listCards } }),
    };
    for (const [edit, run] of Object.entries(edits)) expect(run, edit).toThrow(TypeError);
    // Twin: the platform's handler is still the one bound.
    expect(Object.isFrozen(operations.handlers)).toBe(true);
    expect(operations.handlers['cards/get']).toBe(derived);
    expect(Object.keys(operations.handlers).sort()).toEqual(['cards/get', 'cards/list']);
  });

  it('refuses a handler for a derived operation — at compile time, and through a cast at load', () => {
    expect(() =>
      // @ts-expect-error — 'cards/get' is derived: the platform writes its handler
      operationsFor(cardsOperations)({ 'cards/list': listCards, 'cards/get': listCards }),
    ).toThrow("'cards/get' is derived");
    const cast = { 'cards/list': listCards, 'cards/get': listCards } as unknown as { 'cards/list': typeof listCards };
    expect(() => operationsFor(cardsOperations)(cast)).toThrow(
      "operationsFor: 'cards/get' is derived (`derive`) and must not be handed a handler — delete it, or declare `authored` in place of `derive`",
    );
  });

  it('still requires the handler of an `authored` operation', () => {
    // @ts-expect-error — 'cards/list' is authored, so its handler is the module's to write
    operationsFor(cardsOperations)({});
  });

  it('refuses a `derive` declaration that never passed through defineOperations', () => {
    const raw = { 'cards/get': { ...cardsOperations['cards/get'] } } as const;
    expect(() => operationsFor(raw)({})).toThrow(
      "operationsFor: 'cards/get' declares `derive`, but its declaration did not pass through `defineOperations`, which is what decides whether it is derivable",
    );
  });
});

describe('the run-time mark (#2155 review)', () => {
  const { operations } = operationsFor(notesOperations)({ 'notes/add': addOp, 'notes/rename': renameOp });

  it('refuses a copy — a spread, Object.assign onto the prototype, a literal of the same shape', () => {
    const copies = {
      spread: { ...operations },
      assigned: Object.assign(Object.create(Object.getPrototypeOf(operations) as object), operations),
      literal: { handlers: operations.handlers, inputs: operations.inputs },
      cloned: structuredClone({ inputs: {}, concurrency: operations.concurrency }),
    };
    for (const [shape, copy] of Object.entries(copies)) {
      expect(() => assertBoundOperations('@test/notes', copy), shape).toThrow(/not a value operationsFor/);
    }
    // Twins: the value as made, and no operations at all.
    expect(() => assertBoundOperations('@test/notes', operations)).not.toThrow();
    expect(() => assertBoundOperations('@test/notes', undefined)).not.toThrow();
  });

  it('accepts the value made by a second copy of the kernel in the same process', async () => {
    // A test that resets its module graph holds two; so does a bundle that resolved two. The
    // `#bound` field is private to one copy of the class, which is why it is not the run-time check.
    vi.resetModules();
    const again = (await import('../src/module-operations.js')) as typeof import('../src/module-operations.js');
    const fromSecondCopy = again.operationsFor(notesOperations)({ 'notes/add': addOp, 'notes/rename': renameOp }).operations;
    expect(Object.getPrototypeOf(fromSecondCopy)).not.toBe(Object.getPrototypeOf(operations));
    expect(() => assertBoundOperations('@test/notes', fromSecondCopy)).not.toThrow();
  });
});

describe('a bound value is frozen (#2155 review)', () => {
  it('refuses an edit in place — schemas dropped or swapped, a handler added, a precondition moved', () => {
    const { operations } = operationsFor(notesOperations)({ 'notes/add': addOp, 'notes/rename': renameOp });
    const other = operationsFor({ 'notes/add': notesOperations['notes/add'] })({ 'notes/add': addOp }).operations;
    const edits: Record<string, () => unknown> = {
      dropped: () => Object.assign(operations, { inputs: undefined }),
      swapped: () => Object.assign(operations, { inputs: other.inputs }),
      added: () => Object.assign(operations.handlers, { 'notes/remove': addOp }),
      moved: () => Object.assign(operations.concurrency!['notes/rename']!, { idFrom: 'text' }),
      optedIn: () => (operations.idempotencyOptOuts as string[]).pop(),
    };
    for (const [edit, run] of Object.entries(edits)) expect(run, edit).toThrow(TypeError);
    // Twin: nothing moved.
    expect(operations.inputs).toBeDefined();
    expect(Object.keys(operations.handlers)).toEqual(['notes/add', 'notes/rename']);
    expect(operations.concurrency).toEqual({ 'notes/rename': { entity: 'note', idFrom: 'id' } });
    expect(operations.idempotencyOptOuts).toEqual(['notes/rename']);
  });

  it('copies the handler map it is given, so the caller\'s object stays its own', () => {
    const handlers = { 'notes/add': addOp, 'notes/rename': renameOp };
    const { operations } = operationsFor(notesOperations)(handlers);
    expect(Object.isFrozen(handlers)).toBe(false);
    expect(operations.handlers).not.toBe(handlers);
    expect(operations.handlers['notes/add']).toBe(addOp);
  });
});

describe('the operations held to a check (#2387)', () => {
  const entities = defineEntities({
    card: { table: 'k_cards', fields: z.object({ id: z.string(), title: z.string() }) },
  });
  const ops = defineOperations(entities, ['card:read', 'card:write'] as const)({
    'cards/add': { summary: 'Add', permission: 'card:write', output: entities.card.fields },
    'cards/rename': {
      summary: 'Rename one',
      permission: { key: 'card:write', entity: 'card', idFrom: 'cardId' },
      input: z.object({ cardId: z.string() }),
      output: entities.card.fields,
    },
    'cards/get': {
      summary: 'One card',
      derive: 'get',
      permission: { key: 'card:read', entity: 'card', idFrom: 'cardId' },
      input: z.object({ cardId: z.string() }),
      output: entities.card.fields,
      http: { method: 'GET', path: '/cards/{cardId}' },
    },
    'cards/mine': {
      summary: 'The cards the caller may read',
      narrows: { reason: 'each row is checked', checks: ['card:read'] },
      output: z.object({ ids: z.array(z.string()) }),
    },
    'cards/claim': {
      summary: 'Claim by token',
      narrows: { reason: 'the token is the authority', checks: [], unchecked: true },
      output: z.object({ ok: z.boolean() }),
    },
  });
  const card = async () => ({ id: 'c1', title: 't' });
  const handlers = {
    'cards/add': card,
    'cards/rename': card,
    'cards/mine': async () => ({ ids: [] }),
    'cards/claim': async () => ({ ok: true }),
  };
  const bind = () => operationsFor(ops)(handlers);

  it('holds every authored operation that declares a permission — a bare key or one on an entity', () => {
    expect([...checkHeldOperationsOf(bind().operations)].sort()).toEqual(['cards/add', 'cards/rename']);
  });

  it('holds none of a derived operation, a narrows walk or a declared no-check', () => {
    const held = checkHeldOperationsOf(bind().operations);
    for (const name of ['cards/get', 'cards/mine', 'cards/claim']) expect(held.has(name), name).toBe(false);
  });

  it('survives the ways a registration is passed on: spread, Object.assign, wrapped, re-spread', () => {
    const registration = { manifest, ...bind() };
    const passed = {
      spread: { ...registration },
      assigned: Object.assign({}, registration),
      wrapped: { ...registration, manifest: { ...manifest } },
      respread: { ...{ ...registration } },
    };
    for (const [how, reg] of Object.entries(passed)) {
      expect(reg.operations, how).toBe(registration.operations);
      expect([...checkHeldOperationsOf(reg.operations)].sort(), how).toEqual(['cards/add', 'cards/rename']);
    }
  });

  it('is fixed when bound: the value is frozen, so the set cannot be edited or replaced', () => {
    const { operations } = bind();
    const key = Object.getOwnPropertySymbols(operations).find((s) => s.description === 'substrat.kernel.checkHeld')!;
    expect(() => Object.defineProperty(operations, key, { value: [] })).toThrow(TypeError);
    expect(() => ((operations as unknown as Record<symbol, string[]>)[key]!).pop()).toThrow(TypeError);
    expect(checkHeldOperationsOf(operations).size).toBe(2);
  });

  it('shares only a derived read: its answer depends on the person through its check alone (#4361 row 7)', () => {
    expect([...sharedReadChecksOf(bind().operations).keys()]).toEqual(['cards/get']);
    expect(sharedReadChecksOf(undeclaredOperations('a fixture', handlers).operations).size).toBe(0);
  });

  it('holds nothing for a module that declares no operations, or the test seam', () => {
    expect(checkHeldOperationsOf(undeclaredOperations('a fixture', handlers).operations).size).toBe(0);
    expect(checkHeldOperationsOf(forgeBoundOperationsForTest(handlers, {})).size).toBe(0);
    expect(checkHeldOperationsOf(undefined).size).toBe(0);
  });

  it('is read by a second copy of the kernel in the same process', async () => {
    vi.resetModules();
    const again = (await import('../src/module-operations.js')) as typeof import('../src/module-operations.js');
    // The notes declaration: a reset module graph reloads contracts too, whose record of what
    // `defineOperations` derived is then a different copy's.
    const fromSecondCopy = again.operationsFor(notesOperations)({ 'notes/add': addOp, 'notes/rename': renameOp }).operations;
    expect([...checkHeldOperationsOf(fromSecondCopy)].sort()).toEqual(['notes/add', 'notes/rename']);
  });

  it('fails CLOSED: a bound value that does not say holds every operation it binds', () => {
    // The shape a copy of the kernel from before #2387 makes: branded, no held set.
    const older = Object.defineProperty({ handlers }, Symbol.for('substrat.kernel.boundOperations'), { value: true });
    expect(() => assertBoundOperations('@test/cards', older)).not.toThrow();
    expect([...checkHeldOperationsOf(older as never)].sort()).toEqual(Object.keys(handlers).sort());
  });
});

describe('the declared checks travel with the handlers (#2384)', () => {
  const sharedOperations = {
    'notes/add': { permission: 'note:write', input: z.object({ text: z.string() }), output: note },
    'notes/rename': {
      permission: { key: 'note:write', entity: 'note', idFrom: 'id' },
      input: z.object({ id: z.string(), text: z.string() }),
      output: note,
    },
    'notes/tidy': {
      permission: { key: 'note:write', entity: 'note', resolved: 'the note a line sits on' },
      input: z.object({ lineId: z.string() }),
      output: note,
    },
    'notes/mine': { narrows: { reason: 'each note the caller may read', checks: ['note:read'] }, output: note },
    'notes/accept': { narrows: { reason: 'the invitation is the authority', checks: [], unchecked: true }, output: note },
  } as const;

  it('carries each operation’s declared check as plain data: scope key, narrowed key, walk, unchecked', () => {
    const { operations } = operationsFor(sharedOperations)({
      'notes/add': addOp,
      'notes/rename': renameOp,
      'notes/tidy': async () => ({ id: 'n1', text: '' }),
      'notes/mine': async () => ({ id: 'n1', text: '' }),
      'notes/accept': async () => ({ id: 'n1', text: '' }),
    });
    expect(operations.checks).toEqual({
      'notes/add': { permission: 'note:write' },
      'notes/rename': { permission: { key: 'note:write', entity: 'note', idFrom: 'id' } },
      'notes/tidy': { permission: { key: 'note:write', entity: 'note', resolved: 'the note a line sits on' } },
      'notes/mine': { narrows: { reason: 'each note the caller may read', checks: ['note:read'] } },
      'notes/accept': { narrows: { reason: 'the invitation is the authority', checks: [], unchecked: true } },
    });
    // Frozen to the leaf, like the other derived maps: a moved key cannot be written in after binding.
    expect(() => Object.assign(operations.checks!['notes/rename']!, { permission: 'other:key' })).toThrow(TypeError);
    expect(() => (operations.checks!['notes/mine'] as unknown as { narrows: { checks: string[] } }).narrows.checks.push('x')).toThrow(TypeError);
  });

  it('its twin: an undeclared module carries an EMPTY map — nothing declared, which is not the same as not carried', () => {
    const { operations } = undeclaredOperations('a fixture with no declaration', {
      'notes/add': addOp as OperationHandler<never, unknown>,
    });
    expect(operations.checks).toEqual({});
  });
});

describe('a forged value declares only what it is handed (#2384 review)', () => {
  it('carries an empty checks map by default — "not declared", never "bound by an older kernel"', async () => {
    const { forgeBoundOperationsForTest } = await import('../src/testing.js');
    const forged = forgeBoundOperationsForTest({ 'notes/add': addOp as OperationHandler<never, unknown> }, {});
    expect(forged.checks).toEqual({});
  });

  it('its twin: checks it is handed are carried as given', async () => {
    const { forgeBoundOperationsForTest } = await import('../src/testing.js');
    const forged = forgeBoundOperationsForTest(
      { 'notes/add': addOp as OperationHandler<never, unknown> },
      { checks: { 'notes/add': { permission: 'note:write' } } },
    );
    expect(forged.checks).toEqual({ 'notes/add': { permission: 'note:write' } });
  });
});
