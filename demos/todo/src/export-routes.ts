/**
 * Todo's HTTP routes of its own, outside its declared operations (#3523): the module
 * `substrat.entry.routes` names, which the generated entry mounts behind the door and ahead of
 * the declared operations.
 *
 * An operation answers JSON, in the shape its `output` declares, and that is what the client and
 * the OpenAPI document are generated from. A list downloaded as a Markdown file is not that shape,
 * so it is a route rather than an operation. It still reads through the door: the stub is the
 * signed-in caller's, so the operations it invokes check what they always check.
 *
 * A declared route is in neither `openapi.json` nor the generated client, because the model does
 * not describe it. Keep a route here only when an operation cannot say what it answers.
 *
 * The Notes plugin is reached here too, AS the person signed in (#3161): its notepad and the notes
 * on this app's items, which the app's own screens draw (`src/notes-plugin-routes.ts`). Todo keeps
 * each session's refresh token (`substrat.entry.refreshTokens`), and `door.peerAs` trades it at the
 * issuer for a token addressed to Notes, which verifies it itself and caps the call to the keys its
 * `delegations` give Todo. Nothing here names a principal: the person is whoever the session is.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Hono } from 'hono';
import type { EntryRoutes, Env } from './worker.generated.js';
import { listChecklist } from './list-export.js';
import { mountNotesPlugin } from './notes-plugin-routes.js';
import { NOTEPAD_CONTRACT } from '../spec/model.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door, stub }: EntryRoutes): void {
  app.get('/api/lists/:listId/export.md', async (c) => {
    const listId = c.req.param('listId');
    const body = await listChecklist(await stub(c), listId);
    return c.body(body, 200, {
      'content-type': 'text/markdown; charset=utf-8',
      // The id reaches this line only if the list exists for the caller; the name keeps its safe characters anyway.
      'content-disposition': `attachment; filename="list-${listId.replace(/[^A-Za-z0-9_-]/g, '')}.md"`,
    });
  });

  // D-89: the notepad this app uses, at whichever install its own install is bound to for it; no app is named.
  mountNotesPlugin(app, { notes: (c, member, input) => door.peerAs(c, { contract: NOTEPAD_CONTRACT }, member, input), scope: stub });
}
