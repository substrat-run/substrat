/**
 * The bike shop's own door options: the module `substrat.entry.door` names, which the generated
 * entry spreads into `workerDoor` beneath the options it writes.
 *
 *   - `unbound`: `/api/me` tells three cases apart, so a page never offers "sign in" to someone
 *     the issuer has already signed in (that loops through the issuer's own session):
 *       200 `{ principal, display, email? }`                         signed in, with access here
 *       200 `{ status: 'no-access', principal: null, display, … }`   signed in, no access here
 *       200 `{ status: 'signed-out' }`                               nobody signed in
 *     plus `{ status: 'needs-setup', … }` while the owner seat is unclaimed. `<sub-auth-gate>`
 *     and `<sub-user-menu>` from `@substrat-run/elements` read all of them.
 *
 * A sign-in that gives someone no access here ends on the host's own page whatever the app's
 * pages do (`noAccessPage`); an app that shows that case itself sets `noAccessPage: false`.
 *
 * Written against the `EntryDoor` the generated entry exports, so this file is compiled with the
 * entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { EntryDoor } from './worker.generated.js';

export const DOOR: EntryDoor = {
  unbound: true,
};
