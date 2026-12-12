import { describe, it, expect } from 'vitest';
import * as older from 'zod-before-4-5';
import * as newer from 'zod';
import { emitModel, oneSchemaShape } from '../src/index.js';

/**
 * A vertical's lockfile decides its zod, and zod 4.5 respelled a union of plain types. Both real
 * versions run here: the workspace's, and an earlier one under an alias.
 */

type Z = typeof older.z;
const fields = (z: Z) =>
  z.object({
    id: z.string(),
    note: z.string().nullable(),
    done: z.boolean().nullable(),
    size: z.union([z.string(), z.number()]),
    twice: z.string().nullable().nullable(),
    was: z.string().nullable().default(null),
    said: z.string().nullable().describe('what they said').meta({ title: 'Said' }),
    // A field may be called what a JSON Schema keyword is called.
    default: z.string().nullable(),
    kind: z.enum(['a', 'b']).nullable(),
    lines: z.array(z.object({ text: z.string().nullable() })).nullable(),
  });
const text = (v: unknown) => JSON.stringify(v, null, 2);
const schema = (z: Z) => z.toJSONSchema(fields(z), { io: 'output', target: 'draft-2020-12' });

describe('one spelling for a union of plain types', () => {
  it('two versions of zod give one model.json, byte for byte, in the older spelling', () => {
    // The premise: without it the two differ. The workspace's zod is past 4.4 (a worker's startup
    // costs a third of what it did on 4.4), so the alias is the older one.
    expect(text(schema(older.z))).not.toBe(text(schema(newer.z as unknown as Z)));

    const model = (z: Z) => emitModel({ job: { table: 'jobs', fields: fields(z) } } as never);
    expect(text(model(newer.z as unknown as Z))).toBe(text(model(older.z)));
    const { note, was, said } = (model(older.z).entities.job!.fields as { properties: Record<string, unknown> }).properties;
    const asOlderZodWrites = (schema(older.z) as { properties: Record<string, unknown> }).properties;
    expect(text({ note, was, said })).toBe(text({ note: asOlderZodWrites.note, was: asOlderZodWrites.was, said: asOlderZodWrites.said }));
  });

  it('leaves data, and unions of anything more than plain types, as they are', () => {
    const untouched = {
      properties: {
        pick: { default: { type: ['a', 'b'] }, enum: [{ type: ['a', 'b'] }] },
        when: { anyOf: [{ type: 'string', format: 'date' }, { type: 'null' }] },
      },
    };
    expect(oneSchemaShape(untouched)).toEqual(untouched);
  });

  it('a change in what is accepted is still a change', () => {
    expect(oneSchemaShape({ type: ['string', 'null'] })).not.toEqual(oneSchemaShape({ type: 'string' }));
  });
});
