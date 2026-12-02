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
 * The Notes plugin's notepad is reached here too, AS the person signed in (#3161): Todo keeps each
 * session's refresh token (`substrat.entry.refreshTokens`), and `door.peerAs` trades it at the
 * issuer for a token addressed to Notes, which verifies it itself and caps the call to the keys its
 * `delegations` give Todo. Nothing here names a principal: the person is whoever the session is.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import type { EntryRoutes, Env } from './worker.generated.js';
import { listChecklist } from './list-export.js';

/** The Notes plugin's notepad, read and written as the person signed in here. */
const NOTES_VIA_TODO = '/api/plugins/notes/notes';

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

  /** The notepad, read as the person: `{ entries, nextCursor }`, one page. */
  app.get(NOTES_VIA_TODO, async (c) => c.json(await door.peerAs(c, 'notes', 'notes/list-notes', {})));

  /** A note written as the person: Notes records them as its author. */
  app.post(NOTES_VIA_TODO, async (c) => {
    const body = z.object({ text: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new HTTPException(400, { message: 'text is required' });
    return c.json(await door.peerAs(c, 'notes', 'notes/add-note', { text: body.data.text }));
  });
}
