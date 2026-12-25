/**
 * Todo calling Notes AS the person signed in to Todo (#3161): the routes Todo's node app mounts
 * through its `routes` option. Harness code, on Todo's side of the pair.
 *
 * The routes are Todo's own (`demos/todo/src/notes-plugin-routes.ts`), the ones its generated entry
 * serves with `door.peerAs`. Here `devDelegate` stands in for that: it trades the session's refresh
 * token for a token addressed to Notes at the issuer, and the broker carries the call with it.
 * Notes' own door says who the person is and what they hold there, and the token's keys (the ones
 * Notes' offer of `@notes/notepad@1` opens, for Todo's install bound to it) are a ceiling over that.
 */
import type { Context, Hono } from 'hono';
import type { DevDelegate } from '@substrat-run/dev-issuer';
import type { ScopeStub } from '@substrat-run/kernel';
import { mountNotesPlugin } from '@substrat-run/demo-todo/src/notes-plugin-routes.js';
import { NOTEPAD_CONTRACT } from '../spec/model.js';

export { NOTES_VIA_TODO } from '@substrat-run/demo-todo/src/notes-plugin-routes.js';

/** Todo's scope as whoever a request is signed in as: what Todo's node app hands its `routes`. */
export type TodoScopeOf = (c: Context) => Promise<Pick<ScopeStub, 'invoke'>>;

export function notesCallRoutes(delegate: Pick<DevDelegate, 'invoke'>): (app: Hono, scope: TodoScopeOf) => void {
  return (app, scope) =>
    mountNotesPlugin(app, {
      notes: (c, member, input) => delegate.invoke(c.req.raw.headers, NOTEPAD_CONTRACT, member, input),
      scope,
    });
}
