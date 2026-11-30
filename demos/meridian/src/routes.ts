/**
 * Meridian's HTTP routes of its own, outside its declared operations (#3523): the module
 * `substrat.entry.routes` names, which the generated entry mounts behind the door and ahead of
 * the declared operations and the catch-alls.
 *
 * Meridian's operations declare no `http`, so none of them is a route of its own. The SPA reaches
 * them through one generic door, and the API reference through one URL per operation:
 *
 * - `POST /api/invoke` `{ op, input }`: the SPA's transport. The kernel checks the permission
 *   inside every operation, so a generic route is as safe as a table of them.
 * - `POST /api/op/<name>`: the documented surface (design/api-surface.md §2.2), the paths
 *   `openapi.json` names, so the reference's try-it client works. Only names the catalog
 *   documents resolve.
 * - `GET /openapi.json` and `GET /api/docs`: that document, and the self-hosted reference over it
 *   (`docs.ts`), for a signed-in caller. A signed-out person who typed `/api/docs` is sent to the
 *   SPA's sign-in rather than shown a bare 401.
 *
 * Every invoke goes through the caller's stub, so it runs as the person signed in. The one thing
 * a stub cannot do is give a person the `employee` shape when a record is created with their
 * login: `grantDeclaredShape` does that, and only for a shape the provision module declares.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program. What it
 * decides is in `employee-self.ts`, which a node test drives.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { externalInput, externalJson, refuse } from '@substrat-run/vertical-host';
import type { EntryRoutes, Env } from './worker.generated.js';
import { API, API_DOCUMENT } from './api.js';
import { DOCS_HTML } from './docs.js';
import { CREATE_EMPLOYEE, linkedEmployee } from './employee-self.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub, grantDeclaredShape }: EntryRoutes): void {
  /** Run one operation as the caller, through the platform's one door in and out (#2073). */
  const invoke = async (c: Context<{ Bindings: Env }>, op: string, input: unknown) => {
    const result = (await (await stub(c)).invoke(op, externalInput(input))) ?? null;
    if (op === CREATE_EMPLOYEE) {
      const linked = linkedEmployee(result);
      if (linked) await grantDeclaredShape(c, linked.entity, linked.principal);
    }
    return externalJson(c, result);
  };

  app.post('/api/invoke', async (c) => {
    const { op, input } = await c.req.json<{ op: string; input?: unknown }>();
    return invoke(c, op, input);
  });

  app.post('/api/op/*', async (c) => {
    const name = decodeURIComponent(new URL(c.req.url).pathname.slice('/api/op/'.length));
    // The name is the caller's: `refuse`, not `problemResponse`, which reads fault phrases in a message first.
    if (!(name in API)) return refuse(c, 'not_found', `unknown operation: ${name}`);
    const body = await c.req.text();
    return invoke(c, name, body ? JSON.parse(body) : undefined);
  });

  // The document enumerates the surface, so it is for signed-in callers: `stub` is 401 for nobody.
  app.get('/openapi.json', async (c) => {
    await stub(c);
    return c.json(API_DOCUMENT);
  });

  app.get('/api/docs', async (c) => {
    try {
      await stub(c);
    } catch (err) {
      if (err instanceof HTTPException && err.status === 401) return c.redirect('/');
      throw err;
    }
    return c.html(DOCS_HTML);
  });
}
