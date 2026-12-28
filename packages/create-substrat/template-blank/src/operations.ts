import { defineOperations, z } from '@substrat-run/contracts';
import { blankAppEntities } from './entities.js';

// ============================================================================
// The app's DECLARED OPERATION SURFACE — what each operation accepts, what it answers with, which
// permission gates it, and where it lives in the HTTP API. One declaration, bound to its handlers
// in `src/module.ts` with `operationsFor(blankAppOperations)`, so a handler that disagrees with it
// is a compile error at the exact method. The route table is derived from the `http` each
// operation declares: there is no second list of routes.
// ============================================================================

/**
 * The permission keys an operation here may name — the app's own, mirroring `APP_PERM`. One array,
 * two readers: `defineOperations` takes it as the union a mistyped `permission:` fails against,
 * and `definePermissions` in `src/provision.ts` takes the SAME array and throws at module load if
 * it and `MODULES` disagree (#1208).
 */
export const APP_PERMISSIONS = ['app:use'] as const;

export const blankAppOperations = defineOperations(blankAppEntities, APP_PERMISSIONS)({
  'app/add-note': {
    summary: 'Add a note',
    permission: 'app:use',
    input: z.object({ title: z.string().min(1) }),
    output: blankAppEntities.note.fields,
    http: { method: 'POST', path: '/notes' },
  },
  'app/list-notes': {
    summary: 'List notes, newest id last',
    permission: 'app:use',
    // The ENTRY, not the envelope — `paged` wraps it. A list that answered with the whole table
    // would be a bug with a delay on it: it passes review and tests, then one table gets large.
    output: blankAppEntities.note.fields,
    paged: { sortKey: 'id' },
    http: { method: 'GET', path: '/notes' },
  },
});
