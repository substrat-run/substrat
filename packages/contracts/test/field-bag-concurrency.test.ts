/**
 * #129, #4610 — the field-bag rule refuses a read-modify-write that names an existing row and
 * declares no `concurrency`, and leaves alone the create that has the same shape: one required
 * column and the rest optional, over a row whose id the platform mints.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineEntities } from '../src/model.js';
import { defineOperations } from '../src/operations.js';

const organizationFields = z.object({
  id: z.string(),
  name: z.string(),
  website: z.string().nullable(),
  industry: z.string().nullable(),
  notes: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
const entities = defineEntities({
  organization: {
    table: 'app_organizations',
    fields: organizationFields,
    stamps: { created_at: 'createdAt', updated_at: 'updatedAt' },
  },
  // The same entity with two required columns, which the rule used to accept.
  person: {
    table: 'app_people',
    fields: z.object({
      id: z.string(),
      first_name: z.string(),
      last_name: z.string(),
      email: z.string().nullable(),
      phone: z.string().nullable(),
    }),
  },
  // A natural key: `name` names an existing row, but it is not the id a precondition reads.
  label: {
    table: 'app_labels',
    fields: z.object({ id: z.string(), name: z.string(), colour: z.string().nullable(), note: z.string().nullable() }),
    key: ['name'],
  },
});
const define = defineOperations(entities, ['app:use'] as const);
const emits = (entity: 'organization' | 'person' | 'label', type: string) =>
  ({ entity, entityIdFrom: 'id', type, schemaVersion: 1, piiClass: 'none', payload: ['id'] }) as const;

const createInput = organizationFields
  .omit({ id: true, created_at: true, updated_at: true })
  .partial({ website: true, industry: true, notes: true });
const CREATE = {
  summary: 's',
  permission: 'app:use',
  input: createInput,
  output: organizationFields,
  emits: emits('organization', 'app.organization-created'),
  http: { method: 'POST', path: '/organizations' },
} as const;

describe('a create is not a field bag (#4610)', () => {
  it("loads the issue's derived create: one required column, three optional", () => {
    expect(() => define({ 'app/create-organization': { ...CREATE, derive: 'create' } })).not.toThrow();
  });

  it('loads a derived create over a natural key, which answers the row holding it rather than writing over it', () => {
    const labelCreate = {
      summary: 's',
      permission: 'app:use',
      input: z.object({ name: z.string(), colour: z.string().optional(), note: z.string().optional() }),
      output: entities.label.fields,
      emits: emits('label', 'app.label-created'),
      http: { method: 'POST', path: '/labels' },
      derive: 'create',
    } as const;
    expect(() => define({ 'app/create-label': labelCreate })).not.toThrow();
  });

  it.each([
    ['one required column', CREATE],
    [
      'two required columns',
      {
        ...CREATE,
        input: z.object({ firstName: z.string(), lastName: z.string(), email: z.string().optional(), phone: z.string().optional() }),
        output: entities.person.fields,
        emits: emits('person', 'app.person-created'),
      },
    ],
  ])('loads an authored create with %s, since its input names no existing row', (_, decl) => {
    expect(() => define({ 'app/create': { ...decl, authored: 'r' } as never })).not.toThrow();
  });
});

describe('an update-shaped bag still declares concurrency (#129)', () => {
  const bag = { website: z.string().optional(), industry: z.string().optional() };
  const UPDATE = {
    summary: 's',
    input: z.object({ organizationId: z.string(), ...bag }),
    output: organizationFields,
    emits: emits('organization', 'app.organization-updated'),
    http: { method: 'PATCH', path: '/organizations/{organizationId}' },
    authored: 'r',
  } as const;

  it.each([
    ['`<entity>Id`', { ...UPDATE, permission: 'app:use' }, 'organizationId'],
    ['the primary key', { ...UPDATE, permission: 'app:use', input: z.object({ id: z.string(), ...bag }) }, 'id'],
    [
      'the idFrom of a permission narrowed to the row',
      { ...UPDATE, permission: { key: 'app:use', entity: 'organization', idFrom: 'orgId' }, input: z.object({ orgId: z.string(), ...bag }) },
      'orgId',
    ],
  ])('refuses one naming the row by %s, guarding on that field', (_, decl, idFrom) => {
    expect(() => define({ 'app/update-organization': decl as never })).toThrow(
      `Remedy: \`concurrency: { over: 'organization', idFrom: '${idFrom}' }\`.`,
    );
  });

  it('refuses one naming the row by its natural key, and guards on the id rather than the key', () => {
    const byName = {
      summary: 's',
      permission: 'app:use',
      input: z.object({ name: z.string(), colour: z.string().optional(), note: z.string().optional() }),
      output: entities.label.fields,
      emits: emits('label', 'app.label-updated'),
      http: { method: 'PATCH', path: '/labels/{name}' },
      authored: 'r',
    } as const;
    const refusal = (() => {
      try {
        define({ 'app/update-label': byName as never });
      } catch (error) {
        return (error as Error).message;
      }
      return 'loaded';
    })();
    expect(refusal).toContain('`name` names the row by its natural key');
    expect(refusal).toContain("take `labelId` and declare `concurrency: { over: 'label', idFrom: 'labelId' }`");
    expect(refusal).not.toContain("idFrom: 'name'");
  });
});
