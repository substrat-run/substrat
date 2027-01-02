import { defineEntities } from '@substrat-run/contracts';
import { z } from 'zod';

/**
 * engine-workorder's entity (#697/#707).
 *
 * A composing vertical needs the entity-type constant — Handlebar declares
 * `{ entityType: 'workorder', parentType: 'bike' }`, where a vertical may also
 * leave it at the engine's `facility` — and the row schema, so an operation returning a work
 * order can declare an `output` without transcribing this engine's shape.
 *
 * ## `parents` is where the plural came from
 *
 * This engine declares `workorder → facility`. Handlebar declares
 * `workorder → bike`. Those do **not** conflict: `entityRelations` is an
 * allowlist, the kernel accumulates permitted parents into a set per entity
 * type, and `ctx.link` checks membership. In Handlebar's scope a work order may
 * hang off either, and the `facility` option is simply never exercised because
 * Handlebar has no facilities.
 *
 * `facility` is declared here and owned by nobody in particular: it is the
 * vertical's noun, and this engine names it as the conventional parent without
 * being able to check it. That is the honest state until `manifestEntities`
 * accepts engine registries and foreign names become checkable.
 *
 * ## Three tables, one of them pointed at
 *
 * `workorder` is the thing the platform points at. Time entries and material
 * lines are rows this engine owns and totals — never the subject of an
 * `EntityRef`. They are declared because they hold free text about people, and an
 * erasure reaches only a table the model names (K-46).
 *
 * ## Erasure
 *
 * Free text goes, the record of the work stays. An order's `description` goes with
 * its customer, where `customer_id` is the id erased. A `note` goes with the one
 * who wrote it, and with the order's customer, a link only the order holds, so the
 * module's `onSubjectErased` follows it. An order's `title` is kept: it is how the
 * order is named wherever it is listed, and `workorder.created` carries it. The
 * receipt names it as kept text.
 */
export const workorderEntities = defineEntities({
  workorder: {
    table: 'workorder_orders',
    fields: z.object({
      id: z.string(),
      number: z.number(),
      /** The parent ref, entity-agnostic: a `facility` by default, a bike in Handlebar. */
      facility_type: z.string(),
      facility_id: z.string(),
      customer_type: z.string(),
      customer_id: z.string(),
      kind: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      status: z.enum(['planned', 'in_progress', 'completed', 'closed']),
      assigned_to: z.string().nullable(),
      created_by: z.string(),
      created_at: z.string(),
      completed_at: z.string().nullable(),
    }),
    erasable: ['description'],
    erasure: { subjects: ['customer_id'] },
    // No `parents` here: the parent is the VERTICAL's noun. The manifest's
    // `entityRelations` still names `facility` as the conventional one, and that
    // stays a hand-written edge until foreign names are checkable.
  },
  'workorder-time-entry': {
    table: 'workorder_time_entries',
    fields: z.object({
      id: z.string(),
      order_id: z.string(),
      technician: z.string(),
      hours: z.string(),
      note: z.string().nullable(),
      reported_at: z.string(),
    }),
    erasable: ['note'],
    erasure: { subjects: ['technician'] },
  },
  'workorder-material-line': {
    table: 'workorder_material_lines',
    fields: z.object({
      id: z.string(),
      order_id: z.string(),
      article: z.string(),
      qty: z.string(),
      note: z.string().nullable(),
      reported_by: z.string(),
      reported_at: z.string(),
    }),
    erasable: ['note'],
    erasure: { subjects: ['reported_by'] },
  },
});

/**
 * The STORED row shape. Not what operations return — `workOrder` is that.
 *
 * The two differ: this carries `facility_type` / `facility_id` as separate
 * snake_case columns, where the published type composes them into one
 * `EntityRef` and uses camelCase. An earlier version of this comment said this
 * schema was for declaring an operation's `output`, which was wrong.
 */
export const workorderRow = workorderEntities.workorder.fields;
