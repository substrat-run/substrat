/**
 * The fixture's routes of its own (`mountRoutes`), as a vertical declares them beside a generated
 * entry: each one a store call through the door (`door.storeCall`, K-64, #3378).
 *
 * The mint, the binding, the store operation and its input are this code's own choices, one route
 * per operation, and nothing in the request names any of them. The note in the mint's input is
 * {@link MINT_NOTE}, which no answer and no log line may carry.
 *
 * Typed against vertical-host's `WorkerDoor` rather than the entry's exported `EntryRoutes`: the
 * entry is rendered when the suite starts, so this file compiles without it.
 */
import type { Hono } from 'hono';
import type { WorkerDoor } from '@substrat-run/vertical-host/worker-door';

export const MINT_NOTE = 'mint-input-note-4c1e';

/** The routes and the store operation each calls. The request picks a route, never an operation. */
const ROUTES = { '/api/graph/read': 'read', '/api/graph/guarded': 'guarded' } as const;

export function mountRoutes<E extends object>(app: Hono<{ Bindings: E }>, { door }: { door: Pick<WorkerDoor<E>, 'storeCall'> }): void {
  for (const [path, operation] of Object.entries(ROUTES)) {
    app.post(path, async (c) =>
      c.json(
        (await door.storeCall(c, {
          mint: 'fixture/mint',
          mintInput: { binding: 'GRAPH', operation, note: MINT_NOTE },
          binding: 'GRAPH',
          operation,
          input: { at: 'node-1' },
        })) as object,
      ),
    );
  }
}
