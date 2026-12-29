import { defineEntities, z } from '@substrat-run/contracts';

// ============================================================================
// The app's ENTITY REGISTRY — what this app declares exists. One entity, so the whole chain is
// there to read and replace: the entity here, its table in `src/migrations.ts`, the operations on
// it in `src/operations.ts` and their handlers in `src/module.ts`.
//
// An entity is a thing the platform can point AT: attachments hang off one, grants narrow to one,
// events are about one. Field names mirror the SQL columns verbatim, so there is one description
// of each row, not two. Rename `note` to the first thing your app keeps, or delete it.
// ============================================================================
export const blankAppEntities = defineEntities({
  note: {
    table: 'app_notes',
    fields: z.object({
      id: z.string(),
      title: z.string(),
      created_at: z.string(),
    }),
  },
});
