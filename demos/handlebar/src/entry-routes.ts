/**
 * Handlebar's HTTP routes of its own (#3523, #3378): the module `substrat.entry.routes` names,
 * which the generated entry mounts behind the door and ahead of the declared operations.
 *
 * The two routes that supply a CONSTANT the caller does not choose:
 *
 *   - `GET /api/repairs/:id/timeline`: `bike-shop/timeline` over a repair. Its `entityType` is
 *     `z.enum(['workorder', 'protocol'])` (#890), a repair's spine and a condition report's; this
 *     route picks the first because that is the screen it feeds. Paged: the body is the entries
 *     and the walk rides in a `Link` header, as `mountOperations` projects a declared route
 *     (#829, #811).
 *   - `GET /api/repairs/:id/protocols`: `protocol/list-for-entity` takes an ordinary `z.string()`.
 *     It belongs to an engine that knows nothing about repairs, so binding it would put
 *     `entityType` in the query string and let a caller list the protocols on anything in the
 *     scope. This is where the vertical stops being entity-agnostic, so it says `workorder` here
 *     and the operation stays unbound.
 *
 * `workorder/close` has no route at all, and that absence is load-bearing: the engine's default
 * binding is withdrawn here (`handlebarWorkorderRoutes`), because a repair is not closed until the
 * customer counter-signs the tillståndsrapport. `bike-shop/close-repair` is the only door.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Hono } from 'hono';
import { PAGE_LINK_HEADER, listPageQuery, nextPageLink, type Page, type TimelineEntry } from '@substrat-run/contracts';
import { externalJson } from '@substrat-run/vertical-host';
import type { EntryRoutes, Env } from './worker.generated.js';

export function mountRoutes(app: Hono<{ Bindings: Env }>, { stub }: EntryRoutes): void {
  app.get('/api/repairs/:id/timeline', async (c) => {
    const page = await (await stub(c)).invoke<Page<TimelineEntry>>('bike-shop/timeline', {
      entityType: 'workorder',
      entityId: c.req.param('id'),
      ...listPageQuery.partial().parse(c.req.query()),
    });
    const link = nextPageLink(c.req.url, page.nextCursor);
    if (link) c.header(PAGE_LINK_HEADER, link);
    return externalJson(c, page.entries);
  });

  app.get('/api/repairs/:id/protocols', async (c) =>
    externalJson(
      c,
      await (await stub(c)).invoke('protocol/list-for-entity', { entityType: 'workorder', entityId: c.req.param('id') }),
    ),
  );
}
