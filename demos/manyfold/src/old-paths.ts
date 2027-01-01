/**
 * The paths Manyfold served before its operations were bound to REST routes (#5110): one
 * `POST /api/op/manyfold/<name>` for each. They answer beside the new ones, through the same
 * operations, so a client written against the earlier release keeps working, and a promote
 * within the same major removes nothing (K-65).
 *
 * A fixed list: an operation added later has no old path.
 */
import type { Hono } from 'hono';
import { z } from '@substrat-run/contracts';
import { mountOperations, type ResolveStub } from '@substrat-run/vertical-host';
import { manyfoldOperations } from '../spec/model.js';

export const OLD_PATH_OPERATIONS = [
  'manyfold/create-entry',
  'manyfold/save-draft',
  'manyfold/restore-revision',
  'manyfold/submit-for-review',
  'manyfold/approve',
  'manyfold/reject',
  'manyfold/publish',
  'manyfold/unpublish',
  'manyfold/archive',
  'manyfold/list-entries',
  'manyfold/review-queue',
  'manyfold/get-entry',
  'manyfold/list-types',
  'manyfold/save-type',
  'manyfold/delete-type',
  'manyfold/request-site',
  'manyfold/archive-site',
  'manyfold/deliver',
  'manyfold/list-delivery',
  'manyfold/whoami',
  'manyfold/timeline',
] as const satisfies readonly (keyof typeof manyfoldOperations)[];

/**
 * What the OpenAPI document says of each old path: the summary and the request body. No `http`,
 * so the document builder writes it as `POST /api/op/<name>`; no `output` or `paged`, since the
 * answer here is the operation's result as it is, a page included.
 */
export const oldPathDocs = Object.fromEntries(
  OLD_PATH_OPERATIONS.map((name) => {
    const op: { summary: string; input?: z.ZodObject; inputOptional?: boolean } = manyfoldOperations[name];
    return [name, { summary: op.summary, input: op.input, inputOptional: op.inputOptional }];
  }),
);

/**
 * The same operations bound at their old paths, for `mountOperations`. Every one takes the body
 * as its input, an operation that declares none included: a paged read's `cursor` arrives there,
 * and the host parses it as it does on every other path.
 */
export function mountOldPaths(app: Parameters<typeof mountOperations>[0], stub: ResolveStub): void {
  const bound = Object.fromEntries(
    OLD_PATH_OPERATIONS.map((name) => [
      name,
      { input: oldPathDocs[name]!.input ?? z.object({}), http: { method: 'POST', path: `/op/${name}` } },
    ]),
  );
  mountOperations(app, bound, stub, { docs: false, mcp: false });
}
