/**
 * The handlers the platform writes from a declaration (#1773).
 *
 * `defineOperations` decides WHAT is derivable and records a plan for each `derive` declaration —
 * the table, its columns, the permission, the event (`DerivationPlan`, contracts). This turns a
 * plan into the handler. It takes the same steps a hand-written one does, through the same `ctx`
 * a module has: the declared check first, then `ctx.sql` over the entity's declared columns
 * (named, never `*`), `not_found` for a missing row, and one fat event per write.
 *
 * Nothing here decides a shape. A handler written from a plan cannot read a column, check a key or
 * emit an event the declaration did not name, because the plan holds nothing else.
 */
import {
  permissionKey,
  substratError,
  type DerivationPlan,
  type DerivedEmit,
  type DerivedParent,
  type DerivedStamp,
  type EntityRef,
} from '@substrat-run/contracts';
import { assertAllowed } from './permission-checker.js';
import type { OperationContext, OperationHandler, PageParams, SqlValue } from './scope-host.js';
import { ulid } from './ulid.js';

type Row = Record<string, unknown>;
type Input = Record<string, unknown> | undefined;

/** `"col"` — a declared column is an identifier, quoted so a keyword-named one still reads as a column. */
export const quoted = (identifier: string): string => `"${identifier.replace(/"/g, '""')}"`;

/** The declared check a plan's handler makes first: on the row the input names, or on its parent, or scope-wide. */
export function derivedCheck(plan: DerivationPlan): (ctx: OperationContext, input: Input) => Promise<void> {
  const key = permissionKey.parse(plan.permission.key);
  return async (ctx, input) => {
    const { entity, idFrom } = plan.permission;
    const decision =
      entity === undefined || idFrom === undefined
        ? await ctx.check(key)
        : await ctx.check(key, { entityType: entity, entityId: String(input?.[idFrom]) });
    assertAllowed(decision);
  };
}

/**
 * #4361 row 7 (RFC live-client §8): whether a plan's answer depends on the person only through its
 * declared check. A `get` or a `list` reads the entity's own columns through `ctx.sql` and `ctx.page`,
 * neither of which looks at who asks, so once the check passes every person gets the same answer. The
 * bin (`trashed`) is checked row by row, so it is not one, and a write is never shared.
 */
export function sharesAnswer(plan: DerivationPlan): boolean {
  return plan.kind === 'get' || plan.kind === 'list';
}

/** The handler a plan describes. */
export function derivedHandler(plan: DerivationPlan): OperationHandler<never, unknown> {
  const ref = (id: string): EntityRef => ({ entityType: plan.entity, entityId: id });
  const rowOrThrow = lookup(plan.entity, plan.table, plan.primaryKey, plan.columns.map(quoted).join(', '));
  const check = derivedCheck(plan);

  const body = bodyOf(plan, rowOrThrow, ref);
  // The bin is checked row by row, by `ctx.pageTrashed` itself (#119): a scope-wide check of the
  // trash key in front of it would deny the person whose key is narrowed to the rows they binned.
  if (plan.kind === 'trashed') return body as OperationHandler<never, unknown>;
  return (async (ctx: OperationContext, input: Input) => {
    await check(ctx, input);
    return body(ctx, input);
  }) as OperationHandler<never, unknown>;
}

/** What the handler does once the check has passed. */
function bodyOf(
  plan: DerivationPlan,
  rowOrThrow: (ctx: OperationContext, id: string) => Row,
  ref: (id: string) => EntityRef,
): (ctx: OperationContext, input: Input) => unknown {
  switch (plan.kind) {
    case 'get':
      return (ctx, input) => rowOrThrow(ctx, String(input?.[plan.idFrom]));

    case 'list': {
      const parentOrThrow = plan.parent && parentLookup(plan.parent);
      return (ctx, input) => {
        // A page of a parent's rows names the parent: one that does not exist is not an empty page.
        parentOrThrow?.(ctx, input);
        return ctx.page<Row>(plan.entity, {
          ...pageOf(input),
          // The page is the checked parent's, whatever else the input names. A plan built before
          // `defineOperations` refused a second field over the link column could carry one, and
          // a filter keyed by column would let it replace the parent's id the check read.
          filters: plan.parent
            ? { ...filtersOf(plan.filters, input), [plan.parent.column]: input?.[plan.parent.idFrom] }
            : filtersOf(plan.filters, input),
          ...(plan.total ? { total: true } : {}),
          ...(plan.position ? { position: true } : {}),
          // The host parsed it against `z.enum(['active', 'archived'])` (#119).
          ...(plan.viewFrom !== undefined && input?.[plan.viewFrom] !== undefined
            ? { view: input[plan.viewFrom] as PageParams['view'] }
            : {}),
        });
      };
    }

    case 'update':
      return (ctx, input) => {
        const id = String(input?.[plan.idFrom]);
        const existing = rowOrThrow(ctx, id);
        // Absent is untouched, `null` clears: only the fields the caller sent are written.
        const sent = plan.fields.filter(({ field }) => input?.[field] !== undefined);
        // Nothing sent is nothing changed — no write, and no event to move the version.
        if (sent.length === 0) return existing;
        // The sent fields, then the updated pair (#2166), which every write moves.
        const set = [...sent.map(({ column }) => column), ...plan.stamps.map(({ column }) => column)];
        ctx.sql.exec(
          `UPDATE ${quoted(plan.table)} SET ${set.map((column) => `${quoted(column)} = ?`).join(', ')} ` +
            `WHERE ${quoted(plan.primaryKey)} = ?`,
          // The plan admits only string and number columns, and the host parsed the input against them.
          [...sent.map(({ field }) => input?.[field] as SqlValue), ...stamped(ctx, plan.stamps), id],
        );
        const row = rowOrThrow(ctx, id);
        ctx.emit(eventOf(plan.emit, ref(id), row));
        return row;
      };

    case 'delete':
      return (ctx, input) => {
        const id = String(input?.[plan.idFrom]);
        rowOrThrow(ctx, id);
        ctx.sql.exec(`DELETE FROM ${quoted(plan.table)} WHERE ${quoted(plan.primaryKey)} = ?`, [id]);
        const result = { id, deleted: true };
        ctx.emit(eventOf(plan.emit, ref(id), result));
        return result;
      };

    case 'create': {
      const parentOrThrow = plan.parent && parentLookup(plan.parent);
      // Every column but the id, in the order the values are bound: the link, the input, the stamps.
      const written = [
        ...(plan.parent ? [plan.parent.column] : []),
        ...plan.values.map(({ column }) => column),
        ...plan.stamps.map(({ column }) => column),
      ];
      const insert =
        `INSERT INTO ${quoted(plan.table)} (${[plan.primaryKey, ...written].map(quoted).join(', ')}) ` +
        `VALUES (${['?', ...written.map(() => '?')].join(', ')})`;
      const keyAt = plan.key.map((column) => written.indexOf(column));
      const byKey =
        `SELECT ${plan.columns.map(quoted).join(', ')} FROM ${quoted(plan.table)} WHERE ` +
        plan.key.map((column) => `${quoted(column)} IS ?`).join(' AND ');
      return (ctx, input) => {
        const parentId = parentOrThrow?.(ctx, input);
        const values: SqlValue[] = [
          ...(parentId !== undefined ? [parentId] : []),
          // A field the caller left out is NULL — the plan admits it only over a nullable column.
          ...plan.values.map(({ field }) => (input?.[field] ?? null) as SqlValue),
          ...stamped(ctx, plan.stamps),
        ];
        // Idempotent on the natural key: the row that already holds it is the answer, unchanged.
        if (keyAt.length > 0) {
          const existing = ctx.sql.query<Row>(byKey, keyAt.map((i) => values[i] as SqlValue))[0];
          if (existing) return existing;
        }
        const id = ulid();
        ctx.sql.exec(insert, [id, ...values]);
        // The edge the permission walk follows from the new row to the parent it was checked on.
        if (plan.parent) ctx.link(ref(id), { entityType: plan.parent.entity, entityId: String(parentId) });
        const created = rowOrThrow(ctx, id);
        ctx.emit(eventOf(plan.emit, ref(id), created));
        return created;
      };
    }

    // One kernel move (#119): the verb checks the entity's declared key again, refuses a wrong
    // move as `conflict` and a missing row as `not_found`, and emits the move itself.
    case 'archive':
    case 'unarchive':
    case 'trash':
    case 'restore': {
      const move = plan.kind;
      return async (ctx, input) => {
        const id = String(input?.[plan.idFrom]);
        return { id, state: await ctx[move](ref(id)) };
      };
    }

    case 'trashed':
      return (ctx, input) => ctx.pageTrashed<Row>(plan.entity, { ...pageOf(input), filters: filtersOf(plan.filters, input) });
  }
}

/** A read by primary key that answers `not_found` in the words a hand-written read uses. */
function lookup(entity: string, table: string, primaryKey: string, columns: string): (ctx: OperationContext, id: string) => Row {
  const select = `SELECT ${columns} FROM ${quoted(table)} WHERE ${quoted(primaryKey)} = ?`;
  return (ctx, id) => {
    const row = ctx.sql.query<Row>(select, [id])[0];
    if (!row) throw substratError('not_found', `${entity} not found: ${id}`);
    return row;
  };
}

/** The parent the input names, or `not_found` — answered after the check, so it probes nothing. */
function parentLookup(parent: DerivedParent): (ctx: OperationContext, input: Input) => string {
  const exists = lookup(parent.entity, parent.table, parent.primaryKey, '1 AS found');
  return (ctx, input) => {
    const id = String(input?.[parent.idFrom]);
    exists(ctx, id);
    return id;
  };
}

/** Each stamp's value for this invocation, in the plan's order: the time, or the caller. */
function stamped(ctx: OperationContext, stamps: readonly DerivedStamp[]): SqlValue[] {
  const now = ctx.now();
  const caller = String(ctx.principal);
  return stamps.map(({ kind }) => (kind === 'createdAt' || kind === 'updatedAt' ? now : caller));
}

/** The page the platform supplied with the input (`limit`, `cursor`, `sort`, `order`). */
function pageOf(input: Input) {
  return {
    limit: input?.limit as number | undefined,
    cursor: input?.cursor as string | undefined,
    sort: input?.sort as string | undefined,
    order: input?.order as 'asc' | 'desc' | undefined,
  };
}

/** The declared filters the caller sent, by column. */
function filtersOf(filters: readonly { readonly field: string; readonly column: string }[], input: Input): Row {
  const out: Row = {};
  for (const { field, column } of filters) {
    if (input?.[field] !== undefined) out[column] = input[field];
  }
  return out;
}

/** The declared event, its payload and subject drawn from what the operation answers with. */
function eventOf(emit: DerivedEmit, entity: EntityRef, output: Row): Parameters<OperationContext['emit']>[0] {
  const payload: Row = {};
  for (const field of emit.payload) payload[field] = output[field];
  return {
    type: emit.type,
    schemaVersion: emit.schemaVersion,
    entity,
    piiClass: emit.piiClass,
    ...(emit.subjectId !== undefined ? { subjectId: output[emit.subjectId] } : {}),
    payload,
  } as Parameters<OperationContext['emit']>[0];
}
