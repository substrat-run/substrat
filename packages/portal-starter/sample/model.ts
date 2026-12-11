/**
 * The model the starter's own client (`src/api.generated.ts`) is generated from, so the starter
 * compiles in this repository against the client a build gets. It is not copied into a build:
 * a build has `spec/model.ts`, and the host generates `app/src/api.generated.ts` from that.
 */
import { defineEntities, defineOperations, z } from '@substrat-run/contracts';

export const entities = defineEntities({
  item: {
    table: 'acme_items',
    fields: z.object({ id: z.string(), name: z.string(), created_at: z.string() }),
  },
});

export const PERMISSIONS = ['item:manage'] as const;

export const operations = defineOperations(entities, PERMISSIONS)({
  'acme/list-items': {
    summary: 'The items',
    derive: 'list',
    permission: 'item:manage',
    input: z.object({}),
    output: entities.item.fields,
    paged: { over: { entity: 'item', sortable: ['id', 'name', 'created_at'] } },
    http: { method: 'GET', path: '/items' },
  },
  'acme/get-item': {
    summary: 'One item',
    derive: 'get',
    permission: { key: 'item:manage', entity: 'item', idFrom: 'id' },
    input: z.object({ id: z.string() }),
    output: entities.item.fields,
    http: { method: 'GET', path: '/items/{id}' },
  },
  'acme/add-item': {
    summary: 'Add an item',
    permission: 'item:manage',
    input: z.object({ name: z.string().min(1) }),
    output: entities.item.fields,
    http: { method: 'POST', path: '/items' },
    emits: { entity: 'item', entityIdFrom: 'id', type: 'acme.item-added', schemaVersion: 1, piiClass: 'none', payload: ['id', 'name'] },
  },
  'acme/delete-item': {
    summary: 'Delete an item',
    derive: 'delete',
    permission: { key: 'item:manage', entity: 'item', idFrom: 'id' },
    input: z.object({ id: z.string() }),
    output: z.object({ id: z.string(), deleted: z.boolean() }),
    http: { method: 'DELETE', path: '/items/{id}' },
    emits: { entity: 'item', entityIdFrom: 'id', type: 'acme.item-deleted', schemaVersion: 1, piiClass: 'none', payload: ['id'] },
  },
});
