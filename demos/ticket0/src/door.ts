/**
 * ticket0's own door options: the module `substrat.entry.door` names, which the generated entry
 * spreads into `workerDoor` beneath the options it writes itself (#3524).
 *
 * - `ownerClaim`: the owner is the desk's first colleague, so claiming the seat writes their row in
 *   the staff directory (#1149) as them. Without it the one human on a fresh hosted desk is missing
 *   from `list-agents`, which leaves the assignee picker empty and their name a ULID. The signed-out
 *   refusal calls the thing a desk.
 * - `admitByAddress: false`: a person reaches a desk through its own invite flow (`harness/invites.ts`,
 *   mounted by `harness/entry-routes.ts`), which records a staff profile and binds a customer to their
 *   contact on accept. Admitted by their verified address first, the invitee's accept would find the
 *   invite spent. A seat a manager reserved for the owner's address is still claimed (#3202).
 * - `unbind`: the route that takes a customer's portal back (#1686).
 *
 * The desk's service accounts are not here: they are declared in `package.json`
 * (`substrat.entry.services`), so the entry tells every host it builds about them too.
 *
 * Typed by the `EntryDoor` the entry exports, so it compiles with the entry
 * (`tsconfig.worker.json`) and is left out of the node program.
 */
import type { EntryDoor } from './worker.generated.js';
import { recordStaffProfile } from '../harness/invites.js';

export const DOOR: EntryDoor = {
  ownerClaim: {
    noun: 'desk',
    onClaimed: (owner, { principal, subject }) =>
      recordStaffProfile((_principal, operation, input) => owner.invoke(operation, input), principal, subject),
  },
  admitByAddress: false,
  unbind: true,
};
