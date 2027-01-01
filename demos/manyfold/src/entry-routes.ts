/**
 * Manyfold's HTTP routes of its own (#3523, #3524): the module `substrat.entry.routes` names,
 * which the generated entry mounts behind the door and ahead of the declared operations.
 *
 *   - `/api/sites`: the tenant's sites, the in-app switcher's list (M2), and a request for a new
 *     one (M3); `/api/sites/:slug/archive` retires one. The list is the tenant's registry, read
 *     for the ROUTED tenant before any site is selected; the two writes run an operation as the
 *     caller in their selected site, whose permission check decides.
 *
 * Every other operation is bound to HTTP on its declaration (`spec/model.ts`), and the generated
 * entry mounts those after these routes: the app calls them through its generated client. The
 * `/api/op/manyfold/*` paths of the earlier release are mounted here too (`old-paths.ts`).
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from '@substrat-run/contracts';
import { externalJson } from '@substrat-run/vertical-host';
import { mountOldPaths } from './old-paths.js';
import type { EntryRoutes, Env } from './worker.generated.js';

const requestSiteBody = z.object({ slug: z.string().min(1), name: z.string().min(1) });

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub, nodeFor }: EntryRoutes): void {
  /** The tenant's identity directory, which holds its site registry. */
  const registry = (req: Request, env: Env) => env.AUTH.get(env.AUTH.idFromName(nodeFor(req, env).tenantId));

  // `{ slug, name }`, as the dev server answers. Empty until a site is provisioned.
  app.get('/api/sites', async (c) => {
    const sites = await registry(c.req.raw, c.env).listSites();
    return c.json(sites.map((s) => ({ slug: s.slug, name: s.name })));
  });

  // A platform intent the control plane drains; 202 and the request id, and the app polls the list.
  app.post('/api/sites', async (c) => {
    const result = await (await stub(c)).invoke('manyfold/request-site', requestSiteBody.parse(await c.req.json()));
    return externalJson(c, result, 202);
  });

  // Dropped from the registry at once, so the switcher updates; the platform archives the scope.
  app.post('/api/sites/:slug/archive', async (c) => {
    const directory = registry(c.req.raw, c.env);
    const target = await directory.resolveSiteScope(c.req.param('slug'));
    if (!target) throw new HTTPException(404, { message: 'unknown site' });
    const result = await (await stub(c)).invoke('manyfold/archive-site', { scopeId: target });
    await directory.forgetSite(target);
    return externalJson(c, result, 202);
  });

  mountOldPaths(app, stub);
}
