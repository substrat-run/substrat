/**
 * Notes' HTTP routes of its own, outside its declared operations (#3523): the module
 * `substrat.entry.routes` names, which the generated entry mounts behind the door and ahead of the
 * declared operations.
 *
 * Notes on Todo's items are reached only here, after Todo has vouched for the caller
 * (`src/item-notes.ts`). Todo is asked with a peer call as Notes (`todo/vouch-access`, which Todo's
 * `peers` lets Notes make): hosted, the platform carries it to Todo's instance in this tenant;
 * locally, `substrat serve --peer ../todo` does.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { peerClient } from '@substrat-run/vertical-host';
import type { EntryRoutes, Env } from './worker.generated.js';
import { mountItemNotes } from './item-notes.js';

const todo = peerClient('todo');

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door, stub }: EntryRoutes): void {
  mountItemNotes(app, {
    async caller(c) {
      // The stub first: it is what lets a person in as Todo answers, and refuses one it does not.
      const scope = await stub(c);
      const who = await door.caller(c);
      if (!who) throw new HTTPException(401, { message: 'unauthorized' });
      return { principal: who.principal, scope };
    },
    vouch: (principal, at) => todo.invoke('todo/vouch-access', { principal, ...at }),
  });
}
