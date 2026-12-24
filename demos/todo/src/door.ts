/**
 * Todo's own door options: the module `substrat.entry.door` names, which the generated entry spreads
 * into `workerDoor` beneath the options it writes.
 *
 *   - `unbound`: `/api/me` tells "nobody is signed in" from "signed in, but not a member of this
 *     workspace" (#4640). The app's `<sub-auth-gate>` sends the first straight to sign in and shows
 *     the second who they are signed in as, with another account or signing out: sending that
 *     person to sign in again would loop through the issuer's own session.
 *
 * Written against the `EntryDoor` the generated entry exports, so this file is compiled with the
 * entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { EntryDoor } from './worker.generated.js';

export const DOOR: EntryDoor = {
  unbound: true,
};
