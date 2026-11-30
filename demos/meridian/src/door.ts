/**
 * Meridian's own door options: the module `substrat.entry.door` names, which the generated entry
 * spreads into `workerDoor` beneath the options it writes itself (#3524).
 *
 * - `me`: what `/api/me` adds. The SPA centres on `{ role, country, employeeId }`, so an owner
 *   holding `hr-admin` lands on the admin surface and an employee on their own work. Read from the
 *   scope itself (`hr/whoami`), so it is the scope-local permission model and not a second source.
 * - `inviteLinks`: the post-setup join path, invite-only. A teammate is handed a link at one of
 *   the roles (hr-admin, manager, payroll; employees are added as records, not invited), at
 *   `/api/invites` and `/api/accept-invite`, the paths existing installs' links point at. Managing
 *   invites is the admin's: `hr/whoami` answering `hr-admin`.
 * - `members`: the dashboard's Members section (#1150), over the same roles and directory, so a
 *   member invited from the dashboard accepts at this app's own route.
 *
 * Typed by the `EntryDoor` the entry exports, so it compiles with the entry
 * (`tsconfig.worker.json`) and is left out of the node program.
 */
import type { ScopeStub } from '@substrat-run/kernel';
import type { EntryDoor } from './worker.generated.js';
import { ROLES } from './provision.js';
import type { WhoAmI } from './schemas.js';

const roles = ROLES.map((r) => r.key);

const whoami = (scope: ScopeStub): Promise<WhoAmI> => scope.invoke<WhoAmI>('hr/whoami', undefined);

export const DOOR: EntryDoor = {
  me: async (scope) => {
    const { role, country, employeeId } = await whoami(scope);
    return { role, country, employeeId };
  },
  inviteLinks: { roles, admits: async (scope) => (await whoami(scope)).role === 'hr-admin' },
  members: { roles },
};
