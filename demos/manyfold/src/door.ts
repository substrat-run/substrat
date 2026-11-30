/**
 * Manyfold's own door options (#3524): the module `substrat.entry.door` names, which the
 * generated entry spreads into `workerDoor` beneath the options it writes.
 *
 * Everything here used to be wired by hand in `src/worker.ts`. Sign-in itself (the login round
 * trip, the owner seat and its claim link, the places report, the per-scope settings) is the
 * door's, as for every generated entry. What is Manyfold's:
 *
 *   - `sites`: a tenant holds several sites, one scope each, and the app picks one with `x-site`
 *     (by slug) or `x-scope` (by id). Sign-in stays the routed site's, and each provisioned site
 *     is recorded in the tenant's registry, which `/api/sites` lists (multi-scope-manyfold.md M2).
 *   - `me`: the selected site and the caller's capability map, which the app reads from `/api/me`
 *     before its first operation.
 *   - `inviteLinks`: an admin hands a teammate a link (`/api/invites`, `/api/accept-invite`).
 *   - `members`: the dashboard's Members section (#1150), over the same directory.
 *
 * Written against the `EntryDoor` the generated entry exports, so this file is compiled with the
 * entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { ScopeStub } from '@substrat-run/kernel';
import type { EntryDoor } from './worker.generated.js';
import { ROLES } from './provision.js';

const roles = ROLES.map((r) => r.key);

/** What the caller may do in their selected site, as the scope's own grants say. */
async function capabilities(scope: ScopeStub): Promise<Record<string, boolean>> {
  return ((await scope.invoke('manyfold/whoami', undefined)) as { can: Record<string, boolean> }).can;
}

export const DOOR: EntryDoor = {
  sites: true,
  me: async (scope, { node }) => ({ site: node.scopeId, can: await capabilities(scope) }),
  inviteLinks: { roles, admits: async (scope) => (await capabilities(scope)).admin === true },
  members: { roles },
};
