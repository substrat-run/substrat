/**
 * Notes' HTTP routes of its own, outside its declared operations (#3523): the module
 * `substrat.entry.routes` names, which the generated entry mounts behind the door and ahead of the
 * declared operations.
 *
 * Notes on Todo's items are reached only here, after Todo has said the caller sees the list
 * (`src/item-notes.ts`). Todo is asked AS the person (D-96, `door.peerAs`): the session's kept refresh
 * token (`substrat.entry.refreshTokens`) is exchanged for one addressed to Todo, and Todo's
 * `delegations` let Notes read a list or an item with it. Hosted, the platform carries the call to
 * Todo's instance in this tenant; locally, `substrat serve --peer ../todo` does.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { EntryRoutes, Env } from './worker.generated.js';
import { mountItemNotes, seenAsPerson } from './item-notes.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door, stub }: EntryRoutes): void {
  mountItemNotes(app, {
    async caller(c) {
      // The stub first: it is what lets a person in as Todo answers, and refuses one it does not.
      const scope = await stub(c);
      if (!(await door.caller(c))) throw new HTTPException(401, { message: 'unauthorized' });
      return { scope };
    },
    vouch: (c, at) => seenAsPerson((operation, input) => door.peerAs(c, 'todo', operation, input), at),
  });
}
