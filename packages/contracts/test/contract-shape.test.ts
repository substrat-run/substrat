/**
 * The contract comparison (app-contracts.md §4, D-84, D-89): which schemas a contract may carry, and
 * when an offer's shape fits a use, in each direction. Every case is a schema as `z.toJSONSchema`
 * writes it or a hand-written one of the same form.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  contractEventFits,
  contractOperationFits,
  contractSchemaFits,
  contractSchemaOutsideSubset,
  personResolveInput,
  personResolveOutput,
} from '../src/index.js';

const json = (s: z.ZodType, io?: 'input' | 'output') => z.toJSONSchema(s, io ? { io } : undefined);
const obj = (properties: Record<string, unknown>, required: string[] = Object.keys(properties)) => ({ type: 'object', properties, required });
const str = { type: 'string' };
const num = { type: 'number' };
const int = { type: 'integer' };
const nullable = (s: object) => ({ anyOf: [s, { type: 'null' }] });
const tag = (value: string, rest: Record<string, unknown> = {}) => obj({ kind: { type: 'string', const: value }, ...rest });
const paths = (m: readonly { path: string }[]) => m.map((x) => x.path);

describe('contractSchemaOutsideSubset', () => {
  it.each([
    ['an object with bounds, formats, a default and closed fields', json(z.object({ a: z.string().min(1).max(9).default('x'), at: z.iso.datetime(), n: z.number().int() }))],
    ['a nullable field and a const', json(z.object({ a: z.string().nullable(), b: z.literal('x') }))],
    ['a tagged union', json(z.discriminatedUnion('kind', [z.object({ kind: z.literal('a') }), z.object({ kind: z.literal('b'), y: z.number() })]))],
    ['a record keyed by any string, and one keyed by an enum', json(z.object({ a: z.record(z.string(), z.number()), b: z.record(z.enum(['x', 'y']), z.string()) }))],
    ['an array with bounds', json(z.array(z.string().min(1)).max(3))],
    ['a local $ref', { type: 'object', properties: { a: { $ref: '#/$defs/P' } }, $defs: { P: obj({ id: str }) } }],
    ['a type list with null', { type: ['string', 'null'] }],
    ['an open object', json(z.object({ a: z.string() }).loose())],
    ['keys bounded only by a pattern', { type: 'object', propertyNames: { type: 'string', pattern: '^x' }, additionalProperties: str }],
    ['a union of null alone', { anyOf: [{ type: 'null' }] }],
  ])('admits %s', (_name, schema) => {
    expect(contractSchemaOutsideSubset(schema)).toBeNull();
  });

  it.each([
    ['a schema that says nothing of its type', json(z.unknown()), '', 'type'],
    ['a tuple', json(z.tuple([z.string(), z.number()])), '', 'prefixItems'],
    ['allOf', { allOf: [str] }, '', 'allOf'],
    ['not', { type: 'string', not: { const: 'x' } }, '', 'not'],
    ['patternProperties', { type: 'object', patternProperties: { '^x': str } }, '', 'patternProperties'],
    ['a union of two scalar types', { type: ['string', 'number'] }, '', 'type'],
    ['a union with no common tag', { oneOf: [obj({ a: str }), obj({ b: str })] }, '', 'oneOf'],
    ['a union of an object and a scalar', { anyOf: [obj({ a: str }), str] }, '', 'anyOf'],
    ['a union whose branches share a tag value', { oneOf: [tag('a', { x: str }), tag('a', { y: str })] }, '', 'oneOf'],
    ['a recursive $ref', { $ref: '#/$defs/N', $defs: { N: obj({ next: { $ref: '#/$defs/N' } }, []) } }, 'next', '$ref'],
    ['a $ref to nothing', obj({ a: { $ref: '#/$defs/Missing' } }), 'a', '$ref'],
    ['an array with no items', { type: 'array' }, '', 'items'],
    ['a field required and not declared', { type: 'object', properties: {}, required: ['a'] }, '', 'required'],
    ['fields beside a schema for every other key', { type: 'object', properties: { a: str }, additionalProperties: num }, '', 'properties'],
    ['keys limited by anything but a type or a list', { type: 'object', propertyNames: { const: 1 }, additionalProperties: str }, '', 'propertyNames'],
    ['an enum value its type does not admit', { type: 'string', enum: ['a', 1] }, '', 'enum'],
    ['items on an object', { type: 'object', items: str }, '', 'items'],
    ['a union whose tag is optional in one branch', { oneOf: [tag('a'), { ...tag('b'), required: [] }] }, '', 'oneOf'],
    ['a union whose tag may be null', { oneOf: [tag('a'), obj({ kind: { anyOf: [{ const: 'b' }, { type: 'null' }] } })] }, '', 'oneOf'],
    ['a union whose tag is one of several values', { oneOf: [tag('a'), obj({ kind: { enum: ['b', 'c'] } })] }, '', 'oneOf'],
    ['a tagged union with a scalar branch', { anyOf: [tag('a'), tag('b'), str] }, '', 'anyOf'],
    ['both oneOf and anyOf', { oneOf: [str], anyOf: [str] }, '', 'anyOf'],
    ['a keyword beside a union', { type: 'object', oneOf: [tag('a'), tag('b')] }, '', 'type'],
    ['an empty union', { oneOf: [] }, '', 'oneOf'],
    ['both const and enum', { const: 'a', enum: ['a'] }, '', 'enum'],
    ['an empty enum', { enum: [] }, '', 'enum'],
    ['null in an enum its type does not admit', { type: 'string', enum: ['a', null] }, '', 'enum'],
    ['a type a contract cannot name', { type: 'date' }, '', 'type'],
    ['keys that are numbers', { type: 'object', propertyNames: { type: 'integer' }, additionalProperties: str }, '', 'propertyNames'],
    ['keys that may be null', { type: 'object', propertyNames: { type: ['string', 'null'] }, additionalProperties: str }, '', 'propertyNames'],
    ['keys limited where values say nothing', { type: 'object', propertyNames: { type: 'string' } }, '', 'propertyNames'],
    ['a record requiring a key it does not admit', { type: 'object', propertyNames: { enum: ['a'] }, additionalProperties: str, required: ['b'] }, '', 'required'],
    ['a nested problem, at its path', obj({ a: obj({ b: { type: 'array', prefixItems: [str] } }) }), 'a.b', 'prefixItems'],
  ])('refuses %s, naming the keyword', (_name, schema, path, keyword) => {
    expect(contractSchemaOutsideSubset(schema)).toMatchObject({ path, keyword });
  });

  it('throws when a comparison is asked of a schema outside it', () => {
    expect(() => contractSchemaFits('reads', { allOf: [] }, str)).toThrow(/the use's schema is outside the comparable subset/);
    expect(() => contractSchemaFits('reads', str, { allOf: [] })).toThrow(/the offer's schema is outside the comparable subset/);
  });
});

describe('contractSchemaFits — where the use sends (an input)', () => {
  it.each([
    ['the use sends every field the offer requires, and more', obj({ a: str, extra: num }), obj({ a: str, opt: num }, ['a']), []],
    ['an integer where a number is accepted', obj({ n: int }), obj({ n: num }), []],
    ['an enum where its type is accepted, and a smaller enum', obj({ a: { type: 'string', enum: ['x'] }, b: { enum: ['x'] } }), obj({ a: str, b: { enum: ['x', 'y'] } }), []],
    ['a field never null where null is accepted', obj({ a: str }), obj({ a: nullable(str) }), []],
    ['bounds on either side', obj({ a: { type: 'string', maxLength: 99 } }), obj({ a: { type: 'string', minLength: 100 } }), []],
    ['a field the offer requires, never sent', obj({ b: str }), obj({ a: str }), ['a']],
    ['a field the offer requires, sent only sometimes', obj({ a: str }, []), obj({ a: str }), ['a']],
    ['a number where an integer is accepted', obj({ n: num }), obj({ n: int }), ['n']],
    ['an enum value the offer does not accept', obj({ a: { enum: ['x', 'z'] } }), obj({ a: { enum: ['x', 'y'] } }), ['a']],
    ['any string where an enum is accepted', obj({ a: str }), obj({ a: { enum: ['x'] } }), ['a']],
    ['an enum value of the wrong type', obj({ a: { enum: ['1'] } }), obj({ a: num }), ['a']],
    ['null where it is not accepted', obj({ a: nullable(str) }), obj({ a: str }), ['a']],
    ['a scalar where an object is accepted', obj({ a: str }), obj({ a: obj({}) }), ['a']],
    ['an array of the wrong items', obj({ a: { type: 'array', items: str } }), obj({ a: { type: 'array', items: num } }), ['a[]']],
    ['an object where an array is accepted', obj({ a: obj({}) }), obj({ a: { type: 'array', items: str } }), ['a']],
    ['a nested field the offer requires', obj({ a: obj({}) }), obj({ a: obj({ b: str }) }), ['a.b']],
    ['a branch the offer does not accept', { oneOf: [tag('a'), tag('b')] }, { oneOf: [tag('a'), tag('c')] }, ['']],
    ['a branch whose fields do not fit', { oneOf: [tag('a', { x: num }), tag('b')] }, { oneOf: [tag('a', { x: int }), tag('b')] }, ['x']],
    ['fewer branches than the offer accepts', { oneOf: [tag('a'), tag('b')] }, { oneOf: [tag('a'), tag('b'), tag('c')] }, []],
    ['one object, tagged, where a union is accepted', tag('b', { y: str }), { oneOf: [tag('a'), tag('b', { y: str })] }, []],
    ['one object with no tag where a union is accepted', obj({ y: str }), { oneOf: [tag('a'), tag('b')] }, ['']],
    ['one object whose tag picks no branch', tag('z'), { oneOf: [tag('a'), tag('b')] }, ['']],
    ['a scalar where a union is accepted', str, { oneOf: [tag('a'), tag('b')] }, ['']],
    ['a union where one object is accepted, each branch judged', { oneOf: [tag('a', { y: str }), tag('b')] }, obj({ y: str }), ['y']],
    ['a union tagged on another key, each branch judged', { oneOf: [obj({ t: { const: 'a' }, kind: { const: 'x' } }), obj({ t: { const: 'b' }, kind: { const: 'x' } })] }, { oneOf: [tag('x'), tag('y')] }, []],
    ['null alone where null is accepted', { type: 'null' }, nullable(str), []],
    ['a fraction where an integer is accepted', obj({ n: { enum: [1.5] } }), obj({ n: int }), ['n']],
    ['a whole number listed where an integer is accepted', obj({ n: { enum: [2] } }), obj({ n: int }), []],
    ['a tag that may be left out where a union is accepted', { ...tag('a'), required: [] }, { oneOf: [tag('a'), tag('b')] }, ['']],
    ['a value where only null is accepted', str, { type: 'null' }, ['']],
    // zod closes an input only for a strict object, and the host refuses what such an input does not declare.
    ['a field the use may send that a strict offer input refuses', json(z.object({ a: z.string(), note: z.string().optional() }), 'input'), json(z.strictObject({ a: z.string() }), 'input'), ['note']],
    ['the same field where the offer input is not strict', json(z.object({ a: z.string(), note: z.string().optional() }), 'input'), json(z.object({ a: z.string() }), 'input'), []],
  ])('%s', (_name, use, offer, expected) => {
    expect(paths(contractSchemaFits('sends', use, offer))).toEqual(expected);
  });
});

describe('contractSchemaFits — where the use reads (an output, a payload)', () => {
  it.each([
    ['the offer carries every field the use reads, and more', obj({ a: str }), obj({ a: str, extra: num }), []],
    ['the use ignores the closed fields zod writes', json(z.object({ a: z.string() })), json(z.object({ a: z.string(), b: z.number() })), []],
    ['a field the use reads, optional for the use, never sent', obj({ a: str, b: str }, ['a']), obj({ a: str }), ['b']],
    ['a field the use requires, sent only sometimes', obj({ a: str }), obj({ a: str }, []), ['a']],
    ['null where the use requires a value', obj({ a: str }), obj({ a: nullable(str) }), ['a']],
    ['null, as a type list, where the use requires a value', obj({ a: str }), obj({ a: { type: ['string', 'null'] } }), ['a']],
    ['null, in an enum, where the use requires a value', obj({ a: { enum: ['x'] } }), obj({ a: { enum: ['x', null] } }), ['a']],
    ['a branch the use does not read', { oneOf: [tag('a'), tag('b')] }, { oneOf: [tag('a'), tag('c')] }, ['']],
    ['a branch the use reads and the offer never sends', { oneOf: [tag('a'), tag('b'), tag('c')] }, { oneOf: [tag('a'), tag('b')] }, []],
    ['a nullable union, read as nullable', nullable({ oneOf: [tag('a'), tag('b')] }), { anyOf: [tag('a'), { type: 'null' }] }, []],
    [
      'a $ref resolved on each side, and a break found inside it',
      { ...obj({ p: { $ref: '#/$defs/P' } }), $defs: { P: obj({ id: str }) } },
      { ...obj({ p: { $ref: '#/$defs/P' } }), $defs: { P: obj({ id: num }) } },
      ['p.id'],
    ],
  ])('%s', (_name, use, offer, expected) => {
    expect(paths(contractSchemaFits('reads', use, offer))).toEqual(expected);
  });
});

describe('contractSchemaFits — records', () => {
  const rec = (values: object, keys?: string[], required: string[] = []) => ({
    type: 'object',
    ...(keys ? { propertyNames: { type: 'string', enum: keys } } : {}),
    additionalProperties: values,
    ...(required.length ? { required } : {}),
  });

  it.each([
    ['reads', 'any key where any key is read', rec(num), rec(int), []],
    ['reads', 'fewer keys than are read', rec(str, ['a', 'b']), rec(str, ['a']), []],
    ['reads', 'any key where only some are read', rec(str, ['a']), rec(str), ['']],
    ['reads', 'a key that is not read', rec(str, ['a']), rec(str, ['a', 'b']), ['']],
    ['reads', 'values of the wrong type', rec(int), rec(num), ['[*]']],
    ['reads', 'a key the use requires, sent only sometimes', rec(str, ['a'], ['a']), rec(str, ['a']), ['a']],
    ['sends', 'a key the offer does not accept', rec(str, ['a', 'b']), rec(str, ['a']), ['']],
    ['sends', 'an object where a record is accepted', obj({ a: str }), rec(str), ['']],
    ['sends', 'a record where an object is accepted', rec(str), obj({ a: str }), ['']],
  ] as const)('%s: %s', (direction, _name, use, offer, expected) => {
    expect(paths(contractSchemaFits(direction, use, offer))).toEqual(expected);
  });
});

describe('contractOperationFits and contractEventFits', () => {
  it('fits the person contract as Todo serves it to a use of the fields Notes relies on', () => {
    const offer = { input: json(personResolveInput, 'input'), output: json(personResolveOutput) };
    const use = {
      input: json(z.object({ issuer: z.string().nullable(), sub: z.string(), verifiedEmail: z.string().nullable() }), 'input'),
      output: json(z.object({ person: z.object({ id: z.string() }).nullable() })),
    };
    expect(contractOperationFits(use, offer)).toEqual([]);
  });

  it('says why a value fits no branch: no tag, or a tag no branch has', () => {
    const union = { oneOf: [tag('a'), tag('b')] };
    expect(contractSchemaFits('sends', obj({ y: str }), union)).toEqual([{ path: '', reason: "the value carries no 'kind' that picks a branch" }]);
    expect(contractSchemaFits('sends', tag('z'), union)).toEqual([{ path: '', reason: 'the value is the branch kind="z", which is not accepted' }]);
  });

  it('names each misfit under input or output, with a reason in words', () => {
    const misfits = contractOperationFits(
      { input: obj({}), output: obj({ total: int }) },
      { input: obj({ id: str }), output: nullable(obj({ total: num })) },
    );
    expect(misfits).toEqual([
      { path: 'input.id', reason: 'input.id is required, and is never there' },
      { path: 'output', reason: 'output may be null, which is not accepted' },
      { path: 'output.total', reason: 'output.total is a number, and integer is accepted' },
    ]);
  });

  it('reads an event payload as an output', () => {
    expect(paths(contractEventFits({ payload: obj({ id: str, at: str }) }, { payload: obj({ id: str }) }))).toEqual(['at']);
  });
});
