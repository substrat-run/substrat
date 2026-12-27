/**
 * The move-pin suite's app: a bin the purge horizon deletes (`binsModule`) and contract-tests' `due:
 * 'event'` schedule, so an idle scope has a purge and a schedule due by event and nothing else.
 * Imported from its own file: contract-tests' package root brings in its suites, which a Worker refuses
 * at module scope.
 */
import type { PermissionKey, RoleDefinition } from '@substrat-run/contracts';
import { dueMod } from '../../../contract-tests/dist/schedule-due-module.js';
import { binsModule } from './platform-module.js';

export const PIN_MODULES = [binsModule, dueMod];

export const PIN_OWNER_ROLE = 'owner';
export const PIN_ROLES: RoleDefinition[] = [
  {
    key: PIN_OWNER_ROLE,
    permissions: ['bins:read', 'bins:write', 'bins:trash', 'bins:delete', 'due:read', 'due:write'].map((k) => k as PermissionKey),
    source: 'vertical',
  },
];
