/**
 * The entity registry (#697).
 *
 * The manifest describes permissions, events, guards, schedules, attachment
 * targets, entity relations, searchables and UI contributions. It does not
 * describe **entities**: `migrations` is a pointer (`journalDir` +
 * `compatibleFrom`), the tables live in raw SQL the manifest never sees, and
 * entity *type names* appear only as bare `z.string().min(1)` fragments across
 * four unrelated, individually optional features.
 *
 * Nothing checks those four against each other or against the tables. A typo'd
 * `parentType` in `entityRelations` parses cleanly and produces an edge that
 * permission never flows along — the tuple evaluator walks a relation that does
 * not exist, and a grant that should reach a child silently does not.
 *
 * This module gives them something to be checked against.
 *
 * ## What it is not
 *
 * Migrations do not move in here, and nothing about how tables are created
 * changes. Whether the model becomes the source that migrations are *derived*
 * from is #680/#685's question; the registry is a prerequisite either way.
 */
import { z } from 'zod';
import { baseDefOf } from './zod-read.js';
import { emitLifecycles, type EmittedLifecycle, type LifecycleDef } from './lifecycle.js';
import { isKernelNamespace } from './object-ref.js';
import type { EntityStateDeclaration } from './entity-state.js';
import type { UpdatedStampDeclaration } from './entity-stamps.js';
import {
  ERASURE_REASON_MAX,
  type DeclaredEntity,
  subjectErasureDeclaration,
  type EntityErasure,
  type SubjectErasureDeclaration,
} from './subject-erasure.js';
import { permissionKey } from './ids.js';
import { oneSchemaShape } from './schema-shape.js';
import { emittedAppContractFields, pluginWithoutUse, type EmittedAppContracts } from './app-contracts.js';

/**
 * One entity: the table it lives in, its field schema, and its place in the
 * permission graph.
 */
export interface EntityDef<Names extends string = string> {
  /** The physical table. Owned by this module — never another's (rule 4). */
  readonly table: string;
  /** The row shape. Field names are what `key`, `searchables` and events check against. */
  readonly fields: z.ZodObject<z.ZodRawShape>;
  /**
   * The parent entity types permission may flow along (design doc §4.2 rule 3).
   * Checked against the declared entities — a typo is a compile error, where it
   * used to be a silently dead edge.
   *
   * **Plural, and an array even for one.** `entityRelations` is an ALLOWLIST,
   * not an assertion: the kernel accumulates permitted parents into a *set* per
   * entity type and `ctx.link` checks membership. `reservation` already hangs
   * off both `resource` and `member`; `protocol` off both `workorder` and
   * `employee`. Singular `parent` said "the parent", which is not what the
   * kernel means and cannot express the real cases.
   */
  readonly parents?: readonly Names[];
  /**
   * The table's identity. Defaults to `['id']`.
   *
   * **Declared, because not every table's identity is an `id`.** The `vertical_`
   * side table keyed by an engine's id — the composition pattern the design
   * rules prescribe — has no id of its own to have, and inventing one would be
   * wrong: it would permit two side rows for one work order, which is the very
   * thing the primary key exists to prevent. Value-keyed tables are the same
   * shape: a counter per `(kind, year)`, a budget per `(customer, year, month)`.
   *
   * **Kept distinct from `key`, because SQL's own distinction is the useful
   * one.** `primaryKey` is identity; `key` is an additional uniqueness rule. A
   * table legitimately has both — a composite primary key and a separate
   * natural key — so reading `key` as the primary key when an entity has no
   * `id` would conflate two facts to save a field.
   *
   * Order is significant and preserved: a composite primary key is also the
   * index its columns are searched by, left to right.
   *
   * **A composite key means the entity cannot be pointed AT.** An `EntityRef` is
   * one type and one id, so an attachment target, an event subject, a narrowed
   * permission check and a `parents` edge all need a single column to identify
   * the row. Those positions accept only single-column-keyed entities, and the
   * compiler says so — see `PointableName` below. A composite-keyed table is
   * still a full model member: it gets migrations, a row type and a place in
   * `model.json`. It is simply not something a grant can narrow to.
   *
   * An entity with neither `primaryKey` nor an `id` field is an ERROR, not a
   * table without a primary key. That silence is what let 15 of one production
   * vertical's 63 tables emit with no primary key at all while a column-by-column
   * parity check reported 63/63 (#804).
   */
  readonly primaryKey?: readonly string[];
  /** Natural key, if any. Must name fields that exist. */
  readonly key?: readonly string[];
  /** Fields an erasure must be able to reach (§12). Must name fields that exist. */
  readonly erasable?: readonly string[];
  /**
   * Text written by someone outside the module that is NOT the subject's personal data,
   * and so not `erasable`: a provider's or a remote site's error, a subject line a sender
   * typed, a fetched document, a raw `User-Agent`. Must name fields that exist.
   *
   * It may sit on its row, and may never ride an event, for `erasable`'s reason: an event
   * is immutable, and a copy in one outlives every cleanup the module can do to the row —
   * including deleting the content it quotes. So it is refused in an `emits.payload`
   * exactly as an erasable field is, at compile time. Kept apart from `erasable` because
   * the two answer different questions: what an erasure must reach is a statement about
   * a person, and this is a statement about who wrote the text.
   */
  readonly outsideText?: readonly string[];
  /**
   * Fields that used to be called something else — `{ current: previous }`.
   *
   * **The one thing a migration diff cannot derive.** A diff sees a field gone
   * and a field arrived and cannot tell a rename from a drop-plus-add; guessing
   * wrong drops the column and the data in it. So this is declared, and it is
   * the ONLY declaration in the journal that is not derived — everything else,
   * including the version number, comes from the diff.
   *
   * **Deletable after use.** It exists to survive one diff, not forever. Once
   * the rename has shipped, the old name is gone from the journal and the entry
   * becomes a no-op that can be removed. A model that accumulates these is
   * carrying gravestones.
   */
  readonly renamedFrom?: Readonly<Record<string, string>>;
  /**
   * The entity can be ARCHIVED — hidden from active views, retained, and readable through
   * its ordinary read authority (#119). `permission` gates `ctx.archive` and `ctx.unarchive`
   * on the entity; the kernel re-checks it, so an operation cannot archive under another key.
   *
   * Declaring it gives the table a kernel-owned `_substrat_archived_at` column (a derived
   * migration, like a search index's) and makes `ctx.page`/`ctx.search` leave archived rows
   * out unless asked for them. Only a single-column-keyed entity can declare it: the verbs
   * take an `EntityRef`.
   */
  readonly archive?: { readonly permission: string };
  /**
   * The entity can be TRASHED — a reversible delete (#119). `permission` gates `ctx.trash`,
   * `ctx.restore` and the trashed readers, and is distinct from `archive`'s on purpose:
   * putting something in the bin and seeing what is in it are not the same authority as
   * filing it away. Gives the table `_substrat_trashed_at`.
   *
   * `purgeAfterDays` adds a PURGE HORIZON (#119): an entity in the bin longer than that is
   * permanently deleted by the platform's sweep, which runs the vertical's own operation that
   * declares `trashed: 'purges'` for this entity — so what a delete cascades to stays the
   * vertical's rule. The operation is run as the module's system principal, one entity per
   * transaction. Absent, nothing is ever purged: the bin keeps what it holds until a person
   * empties it. A purge removes the row the way that operation always has; the events about the
   * entity stay, which is what separates it from erasure (#37).
   *
   * `purgeEarly: false` (#2214) makes the horizon a FLOOR for the purge operation as well: the
   * `trashed: 'purges'` operation is then refused `not_found`, for every caller, on an entity not
   * in the bin or binned less than `purgeAfterDays` ago, and its handler needs no clock rule of its
   * own. It holds that operation, not the bin: an operation declared `trashed: 'admits'` that
   * deletes the row, or a handler's own `ctx.sql`, still removes a binned entity at any time.
   * Absent, the purge operation is also the delete a person empties the bin with, at any time.
   * Requires `purgeAfterDays`.
   */
  readonly trash?: { readonly permission: string; readonly purgeAfterDays?: number; readonly purgeEarly?: boolean };
  /**
   * How a subject erasure reaches this entity's rows (#2068) — see `subject-erasure.ts`.
   *
   * `subjects` names the fields whose value is a data subject id; a row is the subject's when
   * any of them equals the id erased. `mode: 'blank'` (the default) blanks the `erasable`
   * fields and keeps the row; `'delete'` removes the row; `{ mode: 'custom' }` says the
   * module's `onSubjectErased` hook reaches it. Requires `erasable`. An entity with `erasable`
   * fields and no `erasure` is unreached, and every receipt says so.
   */
  readonly erasure?: EntityErasureDef;
  /**
   * The reason this entity holds no people: no name, no contact details and no free text a person may have typed. An
   * id alone does not count as holding people. Refused beside `erasable`, which says the opposite, and beside
   * `keepsPeople`. Without one of the three the entity is not known to hold none, and an erasure receipt names it.
   */
  readonly holdsNoPeople?: string;
  /**
   * The reason what this entity holds of a person stays after an erasure: a signature, a line of bookkeeping. Every
   * receipt prints it. Beside `erasable` it speaks of the columns that list leaves out.
   */
  readonly keepsPeople?: string;
  /**
   * Columns filled from the invocation rather than from the input (#2157, #2166) —
   * `{ column: kind }`:
   *
   * - `createdAt` — `ctx.now()`, on insert.
   * - `createdBy` — the calling principal, on insert.
   * - `updatedAt` — `ctx.now()`, on insert and whenever a call writes the row and emits about it.
   * - `updatedBy` — the calling principal, likewise.
   *
   * What makes a `create` derivable: every column of the row has to come from somewhere the
   * model names, and the time and the caller are the two sources no input carries. A stamped
   * column is a string column and never the primary key, each kind names one column, and no
   * derived body field may write it.
   *
   * **Each claim is held true.** A derived create writes every stamp and a derived update writes
   * the updated pair. A row is inserted once, so the created pair stays true without help. The
   * updated pair is held by the HOST (#2166): after any operation or consumer, every row it
   * emitted about (by `ctx.emit`) whose entity declares the pair must carry this invocation's
   * `ctx.now()` and principal, or the call is refused `internal` and rolls back. The host reads
   * the emits, not the writes: an emit about a stamped row counts as a write to it, and a write
   * that emits only about another entity is not checked. A deleted row is not checked, and
   * neither is a kernel move (archive, trash, restore), which changes only the platform's own
   * columns. So an entity with an updated stamp needs a single-column primary key: that is what
   * an event can point at. Adds no column and no migration — the column is declared in `fields`
   * like any other.
   */
  readonly stamps?: Readonly<Record<string, StampKind>>;
}

/** What a stamped column is filled with (#2157, #2166) — see `EntityDef.stamps`. */
export const STAMP_KINDS = ['createdAt', 'createdBy', 'updatedAt', 'updatedBy'] as const;
export type StampKind = (typeof STAMP_KINDS)[number];

/** The pair a write moves (#2166); the created pair is written once, on insert. */
export const isUpdatedStamp = (kind: string): boolean => kind === 'updatedAt' || kind === 'updatedBy';

/** An entity's `erasure` declaration, as authored. */
export type EntityErasureDef<F extends string = string> =
  | { readonly subjects: readonly F[]; readonly mode?: 'blank' | 'delete' }
  | { readonly mode: 'custom' };

/**
 * The entities the platform can point AT — those identified by ONE column.
 *
 * An `EntityRef` is a type and a single id. Attachments hang off one, grants
 * narrow to one, `ctx.link` joins two, an event is about one and names the
 * output field carrying its id. None of that has a meaning for a table
 * identified by `(customer_id, year, month)`: there is no one id to carry, and
 * `entityIdFrom` naming `customer_id` would silently make the event about a
 * third of a row.
 *
 * So a composite `primaryKey` is what makes an entity un-pointable, and that is
 * DERIVED rather than declared — a `pointable: true` flag would be a second
 * description of what the key already says, which is how two descriptions come
 * to disagree.
 *
 * **This alias is documentation; the positions inline it.** TypeScript prints an
 * alias unresolved, so a parameter typed `PointableName<T>` reports
 *
 *     Argument of type '"budget"' is not assignable to parameter of type
 *     'PointableName<{ readonly customer: { readonly table: "a"; … } }>'
 *
 * — the whole entity map, and not one usable name. Inlined, the same error reads
 * `Type '"budget"' is not assignable to type '"customer" | "ext" | "site"'`.
 * Same lesson as #705, verified again here. Every inlined copy has a
 * `@ts-expect-error` case in `test/model.test.ts`, so a copy that stops biting
 * turns that directive unused and fails `typecheck`.
 */
export type PointableName<T> = {
  readonly [K in keyof T]: T[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] } ? never : K;
}[keyof T] &
  string;

/** The field names of one entity, read off its own `fields` schema. */
export type EntityFields<E> = E extends { fields: infer F }
  ? F extends z.ZodObject<z.ZodRawShape>
    ? keyof z.infer<F> & string
    : never
  : never;

/**
 * Declare a module's entities.
 *
 * The constraint is self-referential — `parent` is checked against the map's own
 * keys, and `key`/`erasable` against each entity's own fields — which is what
 * makes the checks bite per-entity rather than as a union across all of them.
 * Written the obvious way (an erased supertype) every one of them compiles clean
 * and enforces nothing; see `test/model.test.ts`, which exists to prove they
 * still bite.
 */
export function defineEntities<
  const T extends {
    readonly [K in keyof T]: EntityDef<keyof T & string> & {
      // Permission flows along this edge by `ctx.link`, which joins two
      // EntityRefs — so a parent must be pointable. Inlined, per `PointableName`.
      parents?: readonly ({
        readonly [N in keyof T]: T[N] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] } ? never : N;
      }[keyof T] &
        string)[];
      primaryKey?: readonly EntityFields<T[K]>[];
      key?: readonly EntityFields<T[K]>[];
      erasable?: readonly EntityFields<T[K]>[];
      outsideText?: readonly EntityFields<T[K]>[];
      erasure?: EntityErasureDef<EntityFields<T[K]>>;
      // Checked at run time too (`stampsOf`): a constraint does not refuse an excess key.
      stamps?: Readonly<Partial<Record<EntityFields<T[K]>, StampKind>>>;
      // Keys are CURRENT field names — the thing being renamed TO. The values
      // are historical and name nothing that still exists, so they stay strings.
      //
      // The key is checked by the MIGRATION PLANNER, not here: TypeScript does
      // not apply excess-property checking when satisfying a generic
      // constraint, so an unknown key widens rather than erroring. Written the
      // obvious way this reads like a working check and enforces nothing —
      // which is worse than no check, so it is not claimed. `planMigration`
      // refuses a declaration naming a field the model does not have.
      renamedFrom?: Readonly<Partial<Record<EntityFields<T[K]>, string>>>;
    };
  },
>(entities: T): T {
  assertEntityNames(Object.keys(entities));
  for (const [name, entity] of Object.entries(entities)) stampsOf(name, entity as EntityDef);
  return entities;
}

/**
 * The entity's stamped columns (#2157), refused where the declaration cannot be true: a column
 * that is not a field, the primary key (a derived create mints that), or a column that is not a
 * string — a timestamp is ISO text and a principal is an id.
 */
export function stampsOf(name: string, entity: EntityDef): Readonly<Record<string, StampKind>> {
  const stamps = entity.stamps;
  if (stamps === undefined) return {};
  const primaryKey = primaryKeyOf(name, entity);
  for (const [column, kind] of Object.entries(stamps)) {
    const schema = (entity.fields.shape as Record<string, unknown>)[column];
    if (schema === undefined) throw new Error(`model: ${name}.stamps names '${column}', which is not a field`);
    if (!(STAMP_KINDS as readonly string[]).includes(kind)) {
      throw new Error(`model: ${name}.stamps.${column} is '${String(kind)}' — a stamp is one of ${STAMP_KINDS.join(', ')}`);
    }
    if (primaryKey.includes(column)) throw new Error(`model: ${name}.stamps names '${column}', which is the primary key`);
    if (baseDefOf(schema)?.type !== 'string') {
      throw new Error(`model: ${name}.stamps names '${column}', which is not a string column`);
    }
  }
  const kinds = Object.values(stamps);
  const twice = kinds.find((kind, i) => kinds.indexOf(kind) !== i);
  if (twice !== undefined) throw new Error(`model: ${name}.stamps names '${twice}' twice — each kind is one column`);
  // The host holds the updated pair on the rows an event names, and an event names one id.
  if (primaryKey.length !== 1 && kinds.some(isUpdatedStamp)) {
    throw new Error(
      `model: ${name}.stamps declares an updated stamp, and '${name}' has a composite primary key — ` +
        'the host holds that stamp on the row an event names, and an event names one id',
    );
  }
  return stamps;
}

/**
 * Refuse an entity named for a kernel namespace, in any case (#1869). Its refs would be
 * stored as `scope:<id>` or `Scope:<id>` beside the kernel's own rows, and `ctx.link`
 * refuses them at write time (#1856); this says so where the model is declared and
 * emitted instead. A `parents` entry is a key of the same map, so it is covered too.
 */
function assertEntityNames(names: readonly string[]): void {
  for (const name of names) {
    if (isKernelNamespace(name)) {
      throw new Error(
        `model: '${name}' is a kernel namespace (in any case), not an entity name — ` +
          'the permission graph writes its own rows under it. Rename the entity',
      );
    }
  }
}

/** The declared entity names. */
export type EntityName<T> = keyof T & string;

/**
 * The entity's primary key — declared, or `['id']` if it has an `id` field.
 *
 * Resolved in one place because two callers need the same answer and the same
 * refusal: the DDL emitter, which cannot write a `CREATE TABLE` without it, and
 * `emitModel`, so the artifact of record carries the fact rather than leaving it
 * to be re-derived by whoever reads it.
 *
 * **It throws rather than returning nothing.** A table with no primary key is
 * not a shape the model may express: it accepts duplicate rows silently, and a
 * parity check that compares columns — the natural one to write — reports a
 * perfect match over it (#804).
 */
export function primaryKeyOf(name: string, entity: EntityDef): readonly string[] {
  const shape = entity.fields.shape as Record<string, unknown>;
  const declared = entity.primaryKey;
  if (declared?.length) {
    for (const col of declared) {
      if (!(col in shape)) {
        throw new Error(`model: ${name}.primaryKey names '${col}', which is not a field`);
      }
    }
    if (new Set(declared).size !== declared.length) {
      throw new Error(`model: ${name}.primaryKey repeats a column — (${declared.join(', ')})`);
    }
    return declared;
  }
  if ('id' in shape) return ['id'];
  throw new Error(
    `model: ${name} has no 'id' field and declares no \`primaryKey\` — a table without a ` +
      'primary key accepts duplicate rows. Declare the columns that identify a row, e.g. ' +
      "`primaryKey: ['workorder_id']` for a side table keyed by a published module's id",
  );
}

/**
 * The serialisable form — the artifact of record.
 *
 * Everything downstream (migrations, the manifest, the route table, an ER
 * diagram, a diff classifier) reads THIS, never the TypeScript. That is what
 * keeps the authoring notation swappable: a different authoring layer is a new
 * emitter writing the same JSON, and nothing downstream notices.
 *
 * Field schemas are rendered with `z.toJSONSchema`, the same conversion the
 * OpenAPI builder already uses — so there is no second schema language anywhere
 * in the pipeline.
 */
export interface EmittedEntity {
  readonly table: string;
  readonly fields: Record<string, unknown>;
  /** The permitted parent types, sorted. One shape, always. */
  readonly parents?: readonly string[];
  /**
   * Present only when it is not the `['id']` default, and **unsorted** — unlike
   * `key`, a primary key's column order is part of the fact, so sorting it for a
   * tidier diff would emit a different index than the one declared.
   */
  readonly primaryKey?: readonly string[];
  readonly key?: readonly string[];
  readonly erasable?: readonly string[];
  readonly outsideText?: readonly string[];
  /** The permission key that archives it (#119), when it can be archived. */
  readonly archive?: { readonly permission: string };
  /** The permission key that trashes it (#119), when it can be trashed, and its purge horizon. */
  readonly trash?: { readonly permission: string; readonly purgeAfterDays?: number; readonly purgeEarly?: boolean };
  /** How a subject erasure reaches it (#2068), when declared. `subjects` sorted. */
  readonly erasure?: { readonly mode: 'blank' | 'delete' | 'custom'; readonly subjects?: readonly string[] };
  /** Why it holds no people, or why what it holds of one stays, when declared. */
  readonly holdsNoPeople?: string;
  readonly keepsPeople?: string;
  /** The columns stamped from the invocation (#2157, #2166), keyed sorted. */
  readonly stamps?: Readonly<Record<string, StampKind>>;
}

export interface EmittedModel {
  /**
   * The version of the declared shape (#976) — an engine passes its
   * `manifest.version`, which versions the manifest shape independently of the
   * package version and is bumped only when that shape changes. Optional and
   * carried verbatim: a module that declares none emits none, so a vertical's
   * `model.json` is unchanged by the field's existence.
   */
  readonly version?: string;
  readonly entities: Record<string, EmittedEntity>;
  /**
   * The declared state machines (#844), keyed by entity. Absent when a module
   * declares none — an empty object would claim "this module has no lifecycles"
   * where absence honestly says "it has not declared any."
   */
  readonly lifecycles?: Record<string, EmittedLifecycle>;
  /**
   * The events this module lets another vertical receive (#1705 PR 3, D-22), keyed by type,
   * each with its payload as JSON Schema. Absent when the module exports nothing, so a model
   * that exports nothing is unchanged by the field's existence.
   *
   * Here, in the checked-in artifact, because an exported payload is a contract with ANOTHER
   * team's deployed code. `lint:model --check` holds the artifact to the declaration, and
   * `lint:export-schemas` compares it with the base branch's: at an unchanged schemaVersion a
   * field removed, retyped, newly required or no longer required is refused, because a consumer
   * already parsing that version breaks on it (K-39).
   */
  readonly exports?: Record<string, EmittedExport>;
  /**
   * Who writes each handler, for the operations whose declaration says (#1773): `derive` when the
   * platform does, `authored` with the reason when a derivable one is written by hand. Keyed by
   * operation and absent when no operation says either, so a reviewer sees a handler change
   * hands — and an exception's reason — in the diff of this file.
   */
  readonly handlers?: Record<string, EmittedHandler>;
  /**
   * The contracts this app defines, offers and uses, and whether it is a plugin (app-contracts.md
   * §3–§4, D-84, D-89), as `appContractsOf` renders them. Each is absent when the app declares
   * none, so a model that declares no contract is unchanged by the fields' existence.
   */
  readonly contracts?: EmittedAppContracts['contracts'];
  readonly offers?: EmittedAppContracts['offers'];
  readonly uses?: EmittedAppContracts['uses'];
  readonly plugin?: true;
}

/**
 * The handler shapes the platform derives (#1773), in the order a declaration is classified.
 * Here rather than beside `defineOperations` because the artifact's schema reads them too.
 */
export const DERIVED_KINDS = ['get', 'list', 'update', 'delete', 'create', 'archive', 'unarchive', 'trash', 'restore', 'trashed'] as const;

/**
 * The shapes the model already describes completely, so the platform writes the handler.
 *
 * Each is matched EXACTLY — every clause below is something the derived handler relies on, and a
 * declaration that misses one is a command with its own body, not a near-miss to be stretched:
 *
 * - `get` — one row by its id. Input is the id alone, the output IS the entity's `fields`, and
 *   nothing is emitted. The check is a scope key, or narrowed to that same row.
 * - `list` — a kernel-composed page (`paged.over`) of the entity's own rows, the output IS its
 *   `fields`. Every input field is one of its declared `filterable` columns; a check narrowed to a
 *   PARENT scopes the page to that parent's rows through the link column `<parent>_id`, so the
 *   filter is the link and not merely a column of the same name as the id input, and a parent that
 *   does not exist is `not_found` rather than an empty page (#2157). Served as GET, and emits
 *   nothing: a paged command is not a read. Over an entity that declares `archive`, one
 *   optional `view: z.enum(['active', 'archived'])` input picks the view (#119); without it the
 *   page is the active rows, and the archive is unreachable.
 * - `update` — the partial `PATCH`. Absent fields are left as they are and `null` clears a
 *   nullable column; `concurrency` over the row is required, so the field bag cannot lose an
 *   update. Emits about the row, and answers with it.
 * - `delete` — removes one row with no child entity (a cascade is authored), emits, and answers
 *   `{ id, deleted: true }`.
 * - `create` — the `POST` that inserts one row and answers with it (#2157). Every column comes from
 *   exactly one place the model names: the primary key is minted (`ulid()`), a check narrowed to a
 *   PARENT fills the link column `<parent>_id` (the parent must exist, and the new row is linked
 *   to it), a declared `stamps` column is the time or the caller, an input field fills the column
 *   of its snake_case name, and a nullable column nothing names is left out of the insert, to the
 *   column's default (`NULL` unless the table sets one). An entity with a
 *   natural `key` is created idempotently: a row already holding that key is the answer, with no
 *   write and no event. Under a parent, the key must include the link column, or a replay could
 *   answer another parent's row. A replay answers on the write key alone, deliberately — as a
 *   hand-written idempotent create does — so a caller holding the write key reads the row it
 *   names. An entity that declares `trash` or `archive` cannot have a derived create with a key:
 *   the replay would answer a binned or archived row the kernel hides, and what re-creating one
 *   means is the vertical's call. Emits about the new row.
 * - `archive`, `unarchive`, `trash`, `restore` — one kernel move of an entity that declares
 *   `archive` / `trash` (#119, K-45): `ctx.archive(ref)` and its siblings. A POST whose input is
 *   the id alone, checked on that row under the key the ENTITY declares for the move (archive
 *   and unarchive under its archive key, trash and restore under its trash key), answering
 *   `entityStateOutput`. It declares no `emits`: the kernel announces the move. `restore` alone
 *   declares `trashed: 'admits'`, since it is the move that reaches a binned row; archive and
 *   unarchive share one shape, so `derive` names which.
 * - `trashed` — the bin: a kernel-composed page (`paged.over`) of an entity that declares
 *   `trash`, through `ctx.pageTrashed`, which checks the trash key on every row itself. So it
 *   declares `narrows` with exactly that key, and no leading check; filters as a `list`'s.
 *
 * A derived handler takes the same steps a hand-written one does, written once. It checks the
 * declared permission first — except the bin, which `ctx.pageTrashed` checks row by row. It reads
 * and writes only the entity's declared columns, through `ctx.sql` or, for a move, the kernel verb,
 * which also emits the move. It answers `not_found` for a missing row.
 *
 * There are no hooks around a derived handler: an operation that needs one more step is authored,
 * and says why.
 */
export type DerivedKind = (typeof DERIVED_KINDS)[number];

/** Who writes one operation's handler (#1773), as this release emits it. */
export type EmittedHandler =
  | { readonly derive: DerivedKind }
  | { readonly authored: string };

/** One exported event type in the model (#1705 PR 3). */
export interface EmittedExport {
  readonly schemaVersion: number;
  readonly readPermission: string;
  /** The payload as JSON Schema (`z.toJSONSchema` output, `$schema` dropped). Carried opaque. */
  readonly payload: Record<string, unknown>;
}

/**
 * The same shapes as Zod schemas, for re-parsing an emitted `model.json` at a trust
 * boundary — the deploy manifest carries one (#1214), and the control plane re-parses
 * rather than trusting the CLI's serialization, exactly as it does the permission
 * registry. Structural, not semantic: it holds the shape the interfaces above promise
 * (a `parents` that is a list of names, a transition that names a target state), and
 * deliberately does NOT re-check coherence — `emitModel`/`emitLifecycles` already
 * refused an incoherent declaration at emit time, and a reader of stored history must
 * not start refusing a model an older emitter legitimately produced.
 */
export const emittedState = z.object({
  on: z.record(z.string(), z.string()).optional(),
  onEvent: z.record(z.string(), z.string()).optional(),
  allow: z.array(z.string()).optional(),
  extensible: z.literal(true).optional(),
  terminal: z.literal(true).optional(),
});

export const emittedLifecycle = z.object({
  field: z.string().min(1),
  initial: z.string().min(1),
  states: z.record(z.string(), emittedState),
});

export const emittedEntity = z.object({
  table: z.string().min(1),
  /** The entity's field schema as JSON Schema (`z.toJSONSchema` output) — carried opaque. */
  fields: z.record(z.string(), z.unknown()),
  parents: z.array(z.string()).optional(),
  primaryKey: z.array(z.string()).optional(),
  key: z.array(z.string()).optional(),
  erasable: z.array(z.string()).optional(),
  outsideText: z.array(z.string()).optional(),
  archive: z.object({ permission: z.string().min(1) }).optional(),
  trash: z
    .object({ permission: z.string().min(1), purgeAfterDays: z.number().int().positive().optional(), purgeEarly: z.boolean().optional() })
    .optional(),
  erasure: z
    .object({ mode: z.enum(['blank', 'delete', 'custom']), subjects: z.array(z.string()).optional() })
    .optional(),
  holdsNoPeople: z.string().optional(),
  keepsPeople: z.string().optional(),
  // A string, not `STAMP_KINDS`: carried, never acted on — see `emittedHandler` for why a reader
  // must not refuse a kind a newer emitter knows.
  stamps: z.record(z.string(), z.string().min(1)).optional(),
});

export const emittedExport = z.object({
  schemaVersion: z.number().int().positive(),
  readPermission: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});

/** Who writes an operation's handler, as the EMITTER states it: a kind this release knows. */
const declaredHandler = z.union([
  z.object({ derive: z.enum(DERIVED_KINDS) }).strict(),
  z.object({ authored: z.string().min(1) }).strict(),
]);

/**
 * Who writes an operation's handler, for the operations whose declaration says (#1773) — as a
 * READER parses it, and so structural, per this block's rule (#2157).
 *
 * A control plane parses a pushed model with the contracts it was built with. A closed list of
 * kinds here refused every model an emitter newer than it wrote: the first `derive: 'create'` a
 * vertical pushed was a 400 until the control plane was redeployed. The kind is carried, not
 * judged — `defineOperations` refused an unknown one when the vertical loaded, and no reader acts
 * on it. Loose for the same reason: a later emitter may say more about a handler, and a reader
 * that stores the model keeps what it said.
 */
export const emittedHandler = z.union([
  z.looseObject({ derive: z.string().min(1) }),
  z.looseObject({ authored: z.string().min(1) }),
]);

/**
 * What a READER holds once it has parsed a model at a trust boundary — the control plane's deploy
 * parse, `substrat push`'s pre-flight. Not `EmittedModel`: a newer emitter may have written a kind
 * this release does not know, which the reader carries as a string (#2157, `emittedHandler`).
 */
export type IngressModel = z.infer<typeof emittedModel>;

export const emittedModel = z.object({
  version: z.string().min(1).optional(),
  entities: z.record(z.string(), emittedEntity),
  lifecycles: z.record(z.string(), emittedLifecycle).optional(),
  exports: z.record(z.string(), emittedExport).optional(),
  handlers: z.record(z.string(), emittedHandler).optional(),
  ...emittedAppContractFields,
}).superRefine((model, ctx) => {
  const problem = pluginWithoutUse(model);
  if (problem) ctx.addIssue({ code: 'custom', path: ['plugin'], message: problem });
});

/**
 * Render the registry to plain JSON. Deterministic: entities and their fields
 * are emitted in sorted order, so the checked-in artifact diffs cleanly and a
 * reordered declaration is not a spurious change.
 */
export function emitModel<T extends Record<string, EntityDef>>(
  entities: T,
  options: {
    readonly lifecycles?: Record<string, LifecycleDef>;
    /**
     * Rendered as the artifact's top-level `version` when supplied (#976). An
     * engine passes its `manifest.version`, so the checked-in `model.json` is
     * the field's reader and `lint:model --check` gates a bump the way it gates
     * a changed table. Omitted when absent — never defaulted — so a module that
     * declares no version emits no claim about one.
     */
    readonly version?: string;
    /**
     * The module's exported events with their payload schemas (#1705 PR 3), as
     * `exportedEventSchemasOf(operations, eventsExportedBy(...))` builds them. Rendered sorted,
     * and omitted when empty.
     */
    readonly exports?: readonly ({ type: string } & EmittedExport)[];
    /**
     * The module's operation declarations (#1773). Each one that declares `derive` or
     * `authored` is rendered under `handlers`, sorted, so a handler the platform takes over —
     * or one a module keeps writing by hand, with its reason — appears in the reviewed diff.
     * Read structurally; omitted when no operation says either.
     */
    readonly operations?: Readonly<Record<string, object>>;
    /**
     * The contracts the app defines, offers and uses, and its plugin marker, as
     * `appContractsOf(operations, { … })` renders them (app-contracts.md §4). Placed at the top of
     * the model as rendered; `appContractsOf` has already refused a malformed declaration.
     */
    readonly appContracts?: EmittedAppContracts;
  } = {},
): EmittedModel {
  if (options.version !== undefined && options.version.length === 0) {
    throw new Error('model: `version` is declared but empty — omit it or state one');
  }
  assertEntityNames(Object.keys(entities));
  const out: Record<string, EmittedEntity> = {};
  for (const name of Object.keys(entities).sort()) {
    const e = entities[name];
    if (!e) continue;
    const { $schema: _drop, ...fields } = oneSchemaShape(
      z.toJSONSchema(e.fields, { io: 'output', target: 'draft-2020-12' }),
    ) as Record<string, unknown>;
    out[name] = {
      table: e.table,
      fields,
      ...(e.parents?.length ? { parents: [...e.parents].sort() } : {}),
      // Resolved, not just copied: this also refuses an entity with no identity
      // at all, so `lint:model --check` goes red on it the same way the DDL
      // emitter does.
      ...(primaryKeyOf(name, e).join() === 'id' ? {} : { primaryKey: primaryKeyOf(name, e) }),
      ...(e.key ? { key: [...e.key].sort() } : {}),
      ...(e.erasable ? { erasable: [...e.erasable].sort() } : {}),
      ...(e.outsideText ? { outsideText: [...e.outsideText].sort() } : {}),
      ...(e.archive ? { archive: { permission: e.archive.permission } } : {}),
      ...(e.trash
        ? {
            trash: {
              permission: e.trash.permission,
              ...(e.trash.purgeAfterDays !== undefined ? { purgeAfterDays: e.trash.purgeAfterDays } : {}),
              ...(e.trash.purgeEarly === false ? { purgeEarly: false } : {}),
            },
          }
        : {}),
      ...(e.erasure ? { erasure: emittedErasure(e.erasure) } : {}),
      ...(e.holdsNoPeople !== undefined ? { holdsNoPeople: e.holdsNoPeople } : {}),
      ...(e.keepsPeople !== undefined ? { keepsPeople: e.keepsPeople } : {}),
      ...(e.stamps && Object.keys(e.stamps).length ? { stamps: sortedStamps(name, e) } : {}),
    };
  }
  // Refused at emit too, so `lint:model --check` goes red where `manifestEntities` would.
  entityStatesOf(entities);
  subjectErasureOf(entities);
  const lifecycles = options.lifecycles ? emitLifecycles(options.lifecycles) : undefined;
  if (lifecycles) {
    // A machine over an entity the registry does not declare is the same class
    // of defect as a `parents` edge naming nothing: it parses, it emits, and it
    // describes an entity that does not exist.
    for (const entity of Object.keys(lifecycles)) {
      if (!(entity in entities)) {
        throw new Error(`model: a lifecycle is declared for '${entity}', which is not a declared entity`);
      }
    }
  }
  const exports: Record<string, EmittedExport> = {};
  for (const e of [...(options.exports ?? [])].sort((a, b) => a.type.localeCompare(b.type))) {
    if (e.type in exports) throw new Error(`model: '${e.type}' is exported twice`);
    exports[e.type] = { schemaVersion: e.schemaVersion, readPermission: e.readPermission, payload: e.payload };
  }
  // K-75: a copy in another app is kept by events, and only an exported type reaches one.
  for (const [contract, offer] of Object.entries(options.appContracts?.offers ?? {})) {
    for (const [member, entity] of Object.entries(offer.entities ?? {})) {
      const kept = Object.values(entity.events).flat().map((e) => e.type).filter((type) => !(type in exports));
      if (kept.length) {
        throw new Error(`model: offers ${contract} ${member}, whose events ${kept.join(', ')} this app does not export, so no other app is sent them`);
      }
    }
  }
  const handlers: Record<string, EmittedHandler> = {};
  for (const name of Object.keys(options.operations ?? {}).sort()) {
    const { derive, authored } = (options.operations?.[name] ?? {}) as { derive?: unknown; authored?: unknown };
    if (derive !== undefined) handlers[name] = declaredHandler.parse({ derive });
    else if (authored !== undefined) handlers[name] = declaredHandler.parse({ authored });
  }
  return {
    // First, so a reader of the checked-in artifact meets it before the entities.
    ...(options.version !== undefined ? { version: options.version } : {}),
    entities: out,
    ...(lifecycles && Object.keys(lifecycles).length ? { lifecycles } : {}),
    ...(Object.keys(exports).length ? { exports } : {}),
    ...(Object.keys(handlers).length ? { handlers } : {}),
    ...(options.appContracts?.contracts ? { contracts: options.appContracts.contracts } : {}),
    ...(options.appContracts?.offers ? { offers: options.appContracts.offers } : {}),
    ...(options.appContracts?.uses ? { uses: options.appContracts.uses } : {}),
    ...(options.appContracts?.plugin ? { plugin: true as const } : {}),
  };
}

/** The stamps, validated, keyed in sorted order so the artifact diffs cleanly. */
function sortedStamps(name: string, entity: EntityDef): Record<string, StampKind> {
  const stamps = stampsOf(name, entity);
  return Object.fromEntries(Object.keys(stamps).sort().map((column) => [column, stamps[column] as StampKind]));
}

/**
 * `entityRelations` derived from the `parent` declarations, rather than written
 * a second time by hand.
 *
 * Two descriptions of one fact is how they come to disagree — and the disagreement
 * here is invisible, because a relation naming an entity that does not exist is a
 * permission edge that silently never resolves.
 */
export function entityRelationsOf<T extends Record<string, EntityDef>>(
  entities: T,
): { entityType: string; parentType: string }[] {
  return Object.keys(entities)
    .sort()
    .flatMap((name) => {
      const parents = entities[name]?.parents;
      if (!parents?.length) return [];
      return [...parents].sort().map((parentType) => ({ entityType: name, parentType }));
    });
}

// ---------------------------------------------------------------------------
// The manifest, checked against the registry.
// ---------------------------------------------------------------------------

/**
 * The entity-referencing half of a manifest, narrowed to declared entities.
 *
 * Entity-name positions are written `keyof T & string` inline rather than as
 * `EntityName<T>`. A type ALIAS is printed unresolved in diagnostics — the error
 * names the alias and inlines the whole entity map — where the inline form lists
 * the actual names:
 *
 *     Type '"bkie"' is not assignable to type '"bike" | "customer"'.
 */
type EntityRefs<T extends Record<string, EntityDef>, M> = {
  /**
   * An attachment hangs off ONE entity id, so the target must be pointable.
   * Inlined rather than aliased, per `PointableName`.
   */
  readonly attachmentTargets?: readonly {
    readonly entityType: {
      readonly [K in keyof T]: T[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] } ? never : K;
    }[keyof T] &
      string;
    readonly readPermission: string;
    readonly writePermission?: string;
    /** Admits a remove (not an upload) beside the write key (#3434). */
    readonly removePermission?: string;
    readonly uploadLinks?: { readonly maxBytes: number; readonly contentTypes?: readonly string[] };
  }[];
  /**
   * A live read announces a change to ONE entity id, so the target must be
   * pointable for the same reason an attachment target is (#938): the push carries
   * `(entityType, entityId)` and the client re-reads that entity through the
   * ordinary operation. A composite key has no single id to send.
   * Inlined rather than aliased, per `PointableName`.
   */
  readonly liveTargets?: readonly {
    readonly entityType: {
      readonly [K in keyof T]: T[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] } ? never : K;
    }[keyof T] &
      string;
    readonly readPermission: string;
  }[];
  /**
   * `fields` is checked against the NAMED entity's own fields — the only place
   * in the manifest today where a field name appears at all, and nothing
   * checked it.
   */
  readonly searchables?: M extends { searchables: infer S }
    ? {
        readonly [I in keyof S]: S[I] extends { entityType: infer N }
          ? N extends keyof T & string
            ? // A hit is one id, so a composite-keyed entity has none to return —
              // the same position as an attachment target, and refused the same
              // way. Inlined rather than aliased, per `PointableName`.
              T[N] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] }
              ? never
              : {
                readonly entityType: N;
                readonly fields: readonly EntityFields<T[N]>[];
                /** `substring` buys inside-the-word matching for a bigger index. Default `prefix`. */
                readonly tokenizer?: 'prefix' | 'substring';
              }
            : never
          : never;
      }
    : never;
  readonly entityViews?: readonly { readonly entityType: keyof T & string; readonly view: string }[];
  /**
   * The engine registries this module composes, so relation edges naming their
   * entities can be checked.
   */
  readonly engines?: readonly Record<string, EntityDef>[];
  /**
   * Parent edges involving an entity this module does not own.
   *
   * A vertical legitimately declares these: an engine is entity-agnostic, so
   * only the vertical knows that a work order hangs off a bike, or a protocol
   * off a work order. **Both sides are checked** against the local entities plus
   * every entity of every registry in `engines`.
   *
   * Local-to-local edges do not belong here — they are DERIVED from the
   * entities' own `parents`, and declaring one twice is how two descriptions of
   * a fact come to disagree.
   *
   * This replaces the `foreignChildOf` / `foreignChildren` pair, which existed
   * only because foreign names were uncheckable. They are now, so the split has
   * nothing left to say.
   */
  readonly relations?: readonly {
    // Inlined rather than via a `ComposedName<T, M>` alias: TypeScript prints an
    // alias UNRESOLVED, so the diagnostic would name the alias and dump the
    // whole entity map instead of listing the names (learned in #705).
    //
    // BOTH sides are pointable-only: a relation is walked by `ctx.link`, which
    // joins two EntityRefs, and neither end of a link can be a third of a row.
    readonly entityType:
      | ({
          readonly [K in keyof T]: T[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] } ? never : K;
        }[keyof T] &
          string)
      | (M extends { engines: readonly (infer R)[] } ? PointableNamesOf<R> : never);
    readonly parentType:
      | ({
          readonly [K in keyof T]: T[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] } ? never : K;
        }[keyof T] &
          string)
      | (M extends { engines: readonly (infer R)[] } ? PointableNamesOf<R> : never);
  }[];
};

/** Every entity name in one registry. */
type NamesOf<R> = R extends Record<string, EntityDef> ? keyof R & string : never;

/**
 * The pointable entity names of one composed engine's registry.
 *
 * An alias is tolerable HERE, unlike the local side: an engine's names are not
 * what a diagnostic needs to list — the local union carries those, and this arm
 * only widens it. Engines declare their registries with `defineEntities` too, so
 * the tuple survives and the filter bites on their entities as well.
 */
type PointableNamesOf<R> = R extends Record<string, EntityDef>
  ? {
      readonly [K in keyof R]: R[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] } ? never : K;
    }[keyof R] &
      string
  : never;


/**
 * Compose the entity-referencing manifest fragments against the registry.
 *
 * `entityRelations` is absent by design: it is DERIVED from the entities'
 * `parent` declarations (`entityRelationsOf`) rather than written a second time.
 *
 * Spread the result into the module's manifest:
 *
 * ```ts
 * export const manifest = moduleManifest.parse({
 *   id: '@acme/vertical',
 *   …,
 *   ...manifestEntities(entities, {
 *     attachmentTargets: [{ entityType: 'contract', readPermission: 'x:read' }],
 *     searchables: [{ entityType: 'customer', fields: ['name'] }],
 *   }),
 * });
 * ```
 *
 * A typo in any `entityType` is now a compile error naming the declared
 * entities, and a `searchables` field that the entity does not have is too.
 */
/**
 * A searchable as the MANIFEST carries it — the declaration plus the two facts
 * the kernel cannot build an index without.
 *
 * Not authored. `table` and `idColumn` come from the same registry entry whose
 * fields the declaration is already checked against, so there is no second
 * statement of where a customer lives to drift from the first (#827).
 */
export interface EnrichedSearchable {
  readonly entityType: string;
  readonly fields: readonly string[];
  readonly table: string;
  readonly idColumn: string;
  readonly tokenizer?: 'prefix' | 'substring';
}

/**
 * Fill each declared searchable in from its entity.
 *
 * **A composite-keyed entity is refused, for the same reason it cannot be
 * pointed at.** A hit is an id — one column — and an entity keyed by
 * `(customer_id, year, month)` has none to return. The compiler already stops a
 * composite key reaching an attachment target or a `parents` edge (see
 * `PointableName`); search is the same position, and the refusal names it rather
 * than emitting an index whose hits identify a third of a row.
 */
function enrichSearchables(
  entities: Record<string, EntityDef>,
  searchables: unknown,
): EnrichedSearchable[] {
  const declared = (searchables ?? []) as readonly {
    entityType: string;
    fields: readonly string[];
    tokenizer?: 'prefix' | 'substring';
  }[];
  return declared.map((decl) => {
    const entity = entities[decl.entityType];
    if (!entity) {
      throw new Error(`model: searchables names '${decl.entityType}', which is not a declared entity`);
    }
    const key = primaryKeyOf(decl.entityType, entity);
    if (key.length !== 1) {
      throw new Error(
        `model: '${decl.entityType}' is keyed by (${key.join(', ')}) and cannot be searchable — ` +
          'a hit is one id, and a composite key has none to return',
      );
    }
    return {
      entityType: decl.entityType,
      fields: decl.fields,
      table: entity.table,
      idColumn: key[0] as string,
      ...(decl.tokenizer ? { tokenizer: decl.tokenizer } : {}),
    };
  });
}

/**
 * The `updatedStamps` manifest entries (#2166), derived from each entity's own `stamps` — the
 * entities whose updated pair the host holds on every row a call emits about. `stampsOf` has
 * already refused one on a composite key, so the id column is the key's only column.
 */
export function updatedStampsOf(entities: Record<string, EntityDef>): UpdatedStampDeclaration[] {
  const out: UpdatedStampDeclaration[] = [];
  for (const name of Object.keys(entities).sort()) {
    const entity = entities[name] as EntityDef;
    const stamps = Object.entries(stampsOf(name, entity));
    const at = stamps.find(([, kind]) => kind === 'updatedAt')?.[0];
    const by = stamps.find(([, kind]) => kind === 'updatedBy')?.[0];
    if (at === undefined && by === undefined) continue;
    out.push({
      entityType: name,
      table: entity.table,
      idColumn: primaryKeyOf(name, entity)[0] as string,
      ...(at !== undefined ? { at } : {}),
      ...(by !== undefined ? { by } : {}),
    });
  }
  return out;
}

/**
 * The `entityStates` manifest entries (#119), derived from each entity's own `archive` /
 * `trash` — never written a second time, as `entityRelations` is derived from `parents`.
 *
 * Refuses a composite-keyed entity for `enrichSearchables`'s reason: the verbs take an
 * `EntityRef`, which is one id, and a row keyed by three columns has none to give.
 */
export function entityStatesOf(entities: Record<string, EntityDef>): EntityStateDeclaration[] {
  const out: EntityStateDeclaration[] = [];
  for (const name of Object.keys(entities).sort()) {
    const entity = entities[name];
    if (!entity || (!entity.archive && !entity.trash)) continue;
    const key = primaryKeyOf(name, entity);
    if (key.length !== 1) {
      throw new Error(
        `model: '${name}' is keyed by (${key.join(', ')}) and cannot be archived or trashed — ` +
          'ctx.archive and ctx.trash take one id, and a composite key has none to give',
      );
    }
    const days = entity.trash?.purgeAfterDays;
    if (days !== undefined && !(Number.isInteger(days) && days > 0)) {
      throw new Error(`model: '${name}' declares trash.purgeAfterDays ${String(days)} — a horizon is a whole number of days, at least 1`);
    }
    if (entity.trash?.purgeEarly === false && days === undefined) {
      throw new Error(
        `model: '${name}' declares trash.purgeEarly false and no purgeAfterDays — there is no horizon to hold a purge to`,
      );
    }
    out.push({
      entityType: name,
      ...(entity.archive ? { archivePermission: permissionKey.parse(entity.archive.permission) } : {}),
      ...(entity.trash ? { trashPermission: permissionKey.parse(entity.trash.permission) } : {}),
      ...(entity.trash?.purgeAfterDays !== undefined ? { purgeAfterDays: entity.trash.purgeAfterDays } : {}),
      ...(entity.trash?.purgeEarly === false ? { purgeEarly: false } : {}),
      table: entity.table,
      idColumn: key[0] as string,
    });
  }
  return out;
}

/** An authored `erasure`, in the artifact's one shape: the mode spelled out, subjects sorted. */
function emittedErasure(e: EntityErasureDef): NonNullable<EmittedEntity['erasure']> {
  return 'subjects' in e
    ? { mode: e.mode ?? 'blank', subjects: [...e.subjects].sort() }
    : { mode: 'custom' };
}

/**
 * What a blank writes into one erasable field (#2068): NULL when the field admits it, else the
 * empty string when IT admits that, else nothing a blank can write — and the model is refused.
 * Probed against the field's own schema, so the answer is the one the row's writers live by.
 */
function blankFor(entity: string, field: string, schema: z.ZodType): null | '' {
  const blank = blankOf(schema);
  if (blank !== undefined) return blank;
  throw new Error(
    `model: ${entity}.${field} is erasable, admits neither NULL nor '', and so cannot be blanked — ` +
      "make it nullable, or declare `erasure: { subjects, mode: 'delete' }`",
  );
}

/** NULL when the field admits it, else `''` when it admits that, else undefined. */
function blankOf(schema: z.ZodType): null | '' | undefined {
  if (schema.safeParse(null).success) return null;
  if (schema.safeParse('').success) return '';
  return undefined;
}

/**
 * The `erasure` manifest block (#2068), derived from each entity's `erasable` and `erasure`.
 * With them the entities that say they hold no people, or keep what they hold of one (`holdsNoPeople`, `keepsPeople`).
 * Undefined when no entity declares any, so such a model emits a manifest byte-for-byte what it was before.
 *
 * Refuses, at emit and at manifest time alike:
 * - an `erasure` on an entity with no `erasable` fields — it would reach nothing;
 * - a subject column that is not a field;
 * - a `blank` that would write into the primary key, or write `''` into a `key` column (a
 *   second blanked row would collide with the first and fail the erasure mid-way) — such an
 *   entity is the person's data whole, and declares `mode: 'delete'`;
 * - a blank of a field that admits neither NULL nor `''`;
 * - `holdsNoPeople` beside `erasable` or `keepsPeople`, and either of the two without a reason.
 */
export function subjectErasureOf(entities: Record<string, EntityDef>): SubjectErasureDeclaration | undefined {
  const out: EntityErasure[] = [];
  const holdsNoPeople: DeclaredEntity[] = [];
  const keepsPeople: DeclaredEntity[] = [];
  for (const name of Object.keys(entities).sort()) {
    const entity = entities[name];
    if (!entity) continue;
    const erasable = entity.erasable ?? [];
    for (const [word, list] of [['holdsNoPeople', holdsNoPeople], ['keepsPeople', keepsPeople]] as const) {
      const reason = entity[word];
      if (reason === undefined) continue;
      if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > ERASURE_REASON_MAX) {
        throw new Error(`model: ${name}.${word} is the reason, in at most ${ERASURE_REASON_MAX} characters — every erasure receipt prints it`);
      }
      list.push({ entityType: name, table: entity.table, reason: reason.trim() });
    }
    if (entity.holdsNoPeople !== undefined && (erasable.length > 0 || entity.keepsPeople !== undefined)) {
      throw new Error(`model: ${name} declares \`holdsNoPeople\` and ${erasable.length > 0 ? '`erasable` fields' : '`keepsPeople`'} — it holds people or it does not`);
    }
    if (erasable.length === 0) {
      if (entity.erasure) {
        throw new Error(`model: ${name} declares an \`erasure\` but no \`erasable\` fields — it would reach nothing`);
      }
      continue;
    }
    const shape = entity.fields.shape as Record<string, z.ZodType>;
    const emitted = entity.erasure && emittedErasure(entity.erasure);
    const mode = emitted?.mode ?? 'unreached';
    const subjects = emitted?.subjects;
    for (const col of subjects ?? []) {
      if (!(col in shape)) throw new Error(`model: ${name}.erasure.subjects names '${col}', which is not a field`);
    }
    if (subjects?.length === 0) throw new Error(`model: ${name}.erasure.subjects is empty — name the subject column`);
    const fields = [...erasable].sort().map((f) => {
      const schema = shape[f];
      if (!schema) throw new Error(`model: ${name}.erasable names '${f}', which is not a field`);
      // Only a blank writes the value, so only a blank is refused for having none to write.
      return { name: f, blank: mode === 'blank' ? blankFor(name, f, schema) : blankOf(schema) === null ? null : ('' as const) };
    });
    if (mode === 'blank') {
      const pk = new Set(primaryKeyOf(name, entity));
      const key = new Set(entity.key ?? []);
      for (const f of fields) {
        const inPk = pk.has(f.name);
        if (inPk || (f.blank === '' && key.has(f.name))) {
          throw new Error(
            `model: ${name}.${f.name} is erasable and part of the ${inPk ? 'primary key' : '`key`'}, so a ` +
              "blank would collide with the next one — declare `erasure: { subjects, mode: 'delete' }`",
          );
        }
      }
    }
    out.push({
      entityType: name,
      table: entity.table,
      mode,
      ...(subjects ? { subjects: [...subjects], primaryKey: [...primaryKeyOf(name, entity)] } : {}),
      fields,
    });
  }
  if (out.length + holdsNoPeople.length + keepsPeople.length === 0) return undefined;
  const tables = [...new Set(Object.values(entities).map((e) => e.table))].sort();
  return subjectErasureDeclaration.parse({
    tables, entities: out, ...(holdsNoPeople.length > 0 ? { holdsNoPeople } : {}), ...(keepsPeople.length > 0 ? { keepsPeople } : {}),
  });
}

export function manifestEntities<
  const T extends Record<string, EntityDef>,
  const M extends EntityRefs<T, M>,
>(
  entities: T,
  refs: M,
): {
  attachmentTargets: NonNullable<M['attachmentTargets']> | [];
  liveTargets: NonNullable<M['liveTargets']> | [];
  searchables: EnrichedSearchable[];
  entityRelations: { entityType: string; parentType: string }[];
  entityStates?: EntityStateDeclaration[];
  erasure?: SubjectErasureDeclaration;
  updatedStamps?: UpdatedStampDeclaration[];
  ui: { entityViews: M['entityViews'] };
} {
  // Absent rather than `[]` when nothing declares one, so a manifest that has no archivable
  // entity is byte-for-byte what it was before #119.
  const entityStates = entityStatesOf(entities);
  // #2068: absent when nothing is erasable, for the same reason.
  const erasure = subjectErasureOf(entities);
  // #2166: absent when no entity declares the updated pair, for the same reason.
  const updatedStamps = updatedStampsOf(entities);
  return {
    attachmentTargets: (refs.attachmentTargets ?? []) as NonNullable<M['attachmentTargets']> | [],
    // `[]` when undeclared, like `attachmentTargets` — and it means the same
    // fail-closed thing the manifest field says: nothing about this module's
    // entities is announced on a live read (#938).
    liveTargets: (refs.liveTargets ?? []) as NonNullable<M['liveTargets']> | [],
    searchables: enrichSearchables(entities, refs.searchables),
    // Derived edges first, then the ones this module cannot check.
    // Local edges are derived from the entities' own `parents`; edges involving
    // a composed engine's entity are declared, and both sides are checked.
    entityRelations: [...entityRelationsOf(entities), ...(refs.relations ?? [])],
    ...(entityStates.length ? { entityStates } : {}),
    ...(erasure ? { erasure } : {}),
    ...(updatedStamps.length ? { updatedStamps } : {}),
    ui: { entityViews: refs.entityViews as M['entityViews'] },
  };
}

/**
 * The row type of a declared entity — what `ctx.sql.query` returns for it.
 *
 * `ctx.sql.query` leaves `T` to the vertical, so every handler writes its own
 * row interface and the schema ends up described three times: the DDL, the
 * registry, and a hand-written `interface CustomerRow`. This collapses the
 * third into the second.
 *
 * ```ts
 * export type CustomerRow = EntityRow<typeof calloutEntities, 'customer'>;
 * ```
 */
export type EntityRow<T extends Record<string, EntityDef>, K extends keyof T> = T[K] extends {
  fields: infer F;
}
  ? F extends z.ZodObject<z.ZodRawShape>
    ? z.infer<F>
    : never
  : never;


/** Marker prefix on a JSON column's description. Read by the DDL emitter. */
export const JSON_COLUMN = 'substrat:json:';

/**
 * A column holding arbitrary JSON.
 *
 * Some columns genuinely hold a document — a requirement blob, a set of ids, a
 * geometry — and modelling their interior would be a second description of
 * something the vertical parses itself. A production vertical has 19 such fields
 * across 10 tables, which is what promoted this from "plausible" to real.
 *
 * The `because` is required, and that is the point: `z.unknown()` on its own is
 * still an ERROR to the emitter, so a JSON column can never appear because
 * somebody could not think of a type. Deliberately opaque and not-yet-modelled
 * have to be distinguishable, or the first quietly becomes cover for the second.
 *
 * Stored as TEXT — SQLite has no JSON type, only functions over TEXT.
 */
export function jsonColumn(because: string): z.ZodType {
  if (!because.trim()) throw new Error('jsonColumn(because) needs a reason — that is what it is for');
  return z.unknown().describe(`${JSON_COLUMN}${because}`);
}
