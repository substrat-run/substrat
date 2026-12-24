/**
 * The pages' generated client (`app/src/api.generated.ts`) against the routes `mountOperations`
 * derives from `spec/model.ts` (#4571, D-95): each method the app calls reaches the operation it
 * names, with the input the page passed — path values, query and body merged back into one.
 *
 * It runs the client and the mount against each other with no scope behind them, so a binding the
 * model gets wrong (a path field the body also carries, a read whose filter is dropped) fails here
 * instead of in a browser.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { ScopeStub } from '@substrat-run/kernel';
import { mountOperations } from '@substrat-run/vertical-host';
import { createClient } from '../app/src/api.generated.js';
import { manyfoldOperations } from '../spec/model.js';

function harness() {
  const calls: { op: string; input: unknown }[] = [];
  const app = new Hono();
  const stub = { invoke: async (op: string, input: unknown) => (calls.push({ op, input }), op.includes('list') || op === 'manyfold/review-queue' ? { entries: [], nextCursor: null } : { ok: true }) };
  mountOperations(app, manyfoldOperations, async () => stub as unknown as ScopeStub);
  const client = createClient({ fetch: (input, init) => app.request(String(input), init) as Promise<Response> });
  return { calls, client };
}

type Client = ReturnType<typeof harness>['client'];

/** Each call a page makes, and the operation and input it must arrive as. */
const CASES: [name: string, call: (c: Client) => Promise<unknown>, op: string, input: unknown][] = [
  ['createEntry', (c) => c.createEntry({ typeKey: 'page', body: { title: 'A' } }), 'manyfold/create-entry', { typeKey: 'page', body: { title: 'A' } }],
  ['saveDraft', (c) => c.saveDraft({ entryId: 'e1', body: { title: 'B' } }), 'manyfold/save-draft', { entryId: 'e1', body: { title: 'B' } }],
  ['restoreRevision', (c) => c.restoreRevision({ entryId: 'e1', revNo: 2 }), 'manyfold/restore-revision', { entryId: 'e1', revNo: 2 }],
  ['submitForReview', (c) => c.submitForReview({ entryId: 'e1' }), 'manyfold/submit-for-review', { entryId: 'e1' }],
  ['approve', (c) => c.approve({ entryId: 'e1' }), 'manyfold/approve', { entryId: 'e1' }],
  ['reject', (c) => c.reject({ entryId: 'e1', note: 'no' }), 'manyfold/reject', { entryId: 'e1', note: 'no' }],
  ['publish', (c) => c.publish({ entryId: 'e1' }), 'manyfold/publish', { entryId: 'e1' }],
  ['unpublish', (c) => c.unpublish({ entryId: 'e1' }), 'manyfold/unpublish', { entryId: 'e1' }],
  ['archive', (c) => c.archive({ entryId: 'e1' }), 'manyfold/archive', { entryId: 'e1' }],
  ['getEntry', (c) => c.getEntry({ entryId: 'e1' }), 'manyfold/get-entry', { entryId: 'e1' }],
  ['listEntries', (c) => c.listEntries({ typeKey: 'page', status: 'draft' }), 'manyfold/list-entries', { typeKey: 'page', status: 'draft' }],
  ['reviewQueue', (c) => c.reviewQueue(), 'manyfold/review-queue', {}],
  ['listTypes', (c) => c.listTypes(), 'manyfold/list-types', {}],
  [
    'saveType',
    (c) => c.saveType({ key: 'page', title: 'Page', titleField: 'title', fields: { title: { type: 'text', required: true } } }),
    'manyfold/save-type',
    { key: 'page', title: 'Page', titleField: 'title', fields: { title: { type: 'text', required: true } } },
  ],
  ['deleteType', (c) => c.deleteType({ key: 'page' }), 'manyfold/delete-type', { key: 'page' }],
  ['deliver', (c) => c.deliver({ typeKey: 'page', slug: 'about' }), 'manyfold/deliver', { typeKey: 'page', slug: 'about' }],
  ['listDelivery', (c) => c.listDelivery({ typeKey: 'page' }), 'manyfold/list-delivery', { typeKey: 'page' }],
];

describe('the generated client reaches the declared operations (#4571)', () => {
  it.each(CASES)('%s', async (_name, call, op, input) => {
    const { calls, client } = harness();
    await call(client);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.op).toBe(op);
    // A paged read is bounded by the mount (it adds its own `limit`), which is not the page's input.
    expect(calls[0]!.input).toMatchObject(input as object);
  });

  it('leaves no operation of the app without a binding', () => {
    const unbound = Object.entries(manyfoldOperations)
      .filter(([, decl]) => (decl as { http?: unknown }).http === undefined)
      .map(([name]) => name);
    // `/api/sites` answers these two with a 202 (`src/entry-routes.ts`).
    expect(unbound.sort()).toEqual(['manyfold/archive-site', 'manyfold/request-site']);
  });
});
