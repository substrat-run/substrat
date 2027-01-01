/**
 * The fixture's routes of its own (#3523). First, a file put on a note. Bytes are a route's to handle, and
 * the door's file routes serve one back at `GET /api/attachments/:id` (`substrat.entry.attachments`).
 * The permission is the target's own (`moves:write`), which the store checks as the caller.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`).
 */
import type { Hono } from 'hono';
import type { EntryRoutes, Env } from './worker.generated.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door }: EntryRoutes): void {
  app.post('/api/notes/:id/file', async (c) => {
    const files = await door.attachments(c);
    const stored = await files.upload({
      entity: { entityType: 'note', entityId: c.req.param('id') },
      filename: 'note.txt',
      contentType: 'text/plain',
      visibility: 'internal',
      body: new Uint8Array(await c.req.arrayBuffer()),
    });
    return c.json({ id: stored.id, size: stored.size, sha256: stored.sha256 }, 201);
  });

  // A child scope is reached through its parent's door only, as the person signed in here (#2995). The host
  // judges the link, so the id may come from the request.
  app.get('/api/children/:id/state', async (c) => c.json(await (await door.child(c, c.req.param('id'))).invoke('moves/state', {})));
  app.post('/api/children/:id/notes', async (c) => c.json(await (await door.child(c, c.req.param('id'))).invoke('moves/add-note', await c.req.json())));
}
