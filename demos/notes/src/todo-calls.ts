/**
 * Todo calling Notes AS the person signed in to Todo (#3161): the routes Todo's node app mounts
 * through its `routes` option. Harness code, on Todo's side of the pair.
 *
 * The routes are Todo's own (`demos/todo/src/notes-plugin-routes.ts`), the ones its generated entry
 * serves with `door.peerAs`. Here `devDelegate` stands in for that: it trades the session's refresh
 * token for a token addressed to Notes at the issuer, and the broker carries the call with it.
 * Notes' own door says who the person is and what they hold there, and the token's keys
 * (`delegations` in `src/manifest.ts`) are a ceiling over that.
 */
import type { Hono } from 'hono';
import type { DevDelegate } from '@substrat-run/dev-issuer';
import type { ResolveStub } from '@substrat-run/vertical-host';
import { mountNotesPlugin } from '@substrat-run/demo-todo/src/notes-plugin-routes.js';

export { NOTES_VIA_TODO } from '@substrat-run/demo-todo/src/notes-plugin-routes.js';

export function notesCallRoutes(delegate: Pick<DevDelegate, 'invoke'>): (app: Hono, scope: ResolveStub) => void {
  return (app, scope) =>
    mountNotesPlugin(app, {
      notes: (c, operation, input) => delegate.invoke(c.req.raw.headers, 'notes', operation, input),
      scope,
    });
}
