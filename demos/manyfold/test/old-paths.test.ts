/**
 * The paths served before the operations were bound to REST routes (`src/old-paths.ts`): each
 * reaches the operation it names with the body as its input, and the OpenAPI document declares it.
 * `test/workerd/old-paths.test.ts` drives them on the deployed entry.
 */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { ScopeStub } from '@substrat-run/kernel';
import { API_DOCUMENT } from '../src/api.js';
import { mountOldPaths, OLD_PATH_OPERATIONS } from '../src/old-paths.js';

const page = { entries: [{ id: 'e1' }], nextCursor: 'next' };

function harness() {
  const calls: { op: string; input: unknown }[] = [];
  const app = new Hono();
  const stub = { invoke: async (op: string, input: unknown) => (calls.push({ op, input }), page) };
  mountOldPaths(app, async () => stub as unknown as ScopeStub);
  const post = (op: string, body?: unknown) =>
    app.request(`/api/op/${op}`, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { calls, post };
}

describe('the old operation paths', () => {
  it.each(OLD_PATH_OPERATIONS)('%s takes the body as its input and answers the result as it is', async (op) => {
    const { calls, post } = harness();
    // `cursor` is what a paged walk sends, `review-queue` and `list-types` (no declared input) included.
    const res = await post(op, { entryId: 'e1', cursor: 'c1' });
    expect(res.status).toBe(200);
    // A page comes back whole, not as a bare array with a `Link` header.
    expect(await res.json()).toEqual(page);
    expect(calls).toEqual([{ op, input: { entryId: 'e1', cursor: 'c1' } }]);
  });

  it('answers a call with no body, and nothing at a name it never served', async () => {
    const { calls, post } = harness();
    expect((await post('manyfold/whoami')).status).toBe(200);
    expect((await post('manyfold/no-such-operation')).status).toBe(404);
    expect(calls.map((c) => c.op)).toEqual(['manyfold/whoami']);
  });

  it('are declared in the OpenAPI document as POSTs', () => {
    const paths = API_DOCUMENT.paths as Record<string, Record<string, unknown>>;
    for (const op of OLD_PATH_OPERATIONS) expect(Object.keys(paths[`/api/op/${op}`] ?? {})).toEqual(['post']);
  });
});
