/**
 * The operation surface of the model (#707).
 *
 * #697 declared the entities. This declares what can be *done* to them, and
 * checks the joins that today are unchecked strings: which permission an
 * operation requires, which output field an event takes its subject from,
 * whether a payload carries something an erasure must be able to reach.
 *
 * ## A composer, not a second `defineModel`
 *
 * `defineOperations` sits beside `defineEntities` rather than swallowing it.
 * Each half stays independently adoptable — which is what let the entity half
 * ship and be taken up by two verticals before this existed. A vertical adopts
 * operations when it is ready, not as the price of adopting entities.
 *
 * ## `input`, and the transcription that is not here
 *
 * `input` is a real Zod object, not a description of one. That is the whole
 * reason the model is TypeScript (#680): a schema language would need the shape
 * written twice, and transcription is what produced 40 wrong argument names in
 * the one app where this was measured.
 *
 * Being real is also what lets the HOST parse with it (#893) — the declaration
 * is the thing that refuses a malformed call, rather than a description of a
 * refusal each handler was trusted to implement.
 */
import { LIST_PAGE_MAX, type CountedPage, type Page, type PositionedPage } from './pagination.js';
import { z } from 'zod';
import { entityStateName, entityStateOutput } from './entity-state.js';
import {
  DERIVED_KINDS,
  isUpdatedStamp,
  primaryKeyOf,
  stampsOf,
  type DerivedKind,
  type EmittedExport,
  type EntityDef,
  type EntityFields,
  type StampKind,
} from './model.js';
import type { McpImage } from './mcp-image.js';
import type { UseSpec } from './peer.js';
import { acceptsNull, baseDefOf } from './zod-read.js';
import { senderDelivery, type SenderDelivery } from './manifest.js';
import {
  parseContractName,
  pluginWithoutUse,
  type EmittedAppContracts,
  type EmittedContractMembers,
  type EmittedContractOffer,
} from './app-contracts.js';
import { CONTRACT_ENTITY_EVENTS, contractSchemaOutsideSubset, type ContractEntityEvent } from './contract-shape.js';
import { oneSchemaShape } from './schema-shape.js';
import { IDENTITY_PERSON_CONTRACT } from './people.js';

// ---------------------------------------------------------------------------
// Reading an operation's own declarations back off itself.
// ---------------------------------------------------------------------------

/** `{var}` names in a literal path. */
type PathParams<S extends string> = S extends `${string}{${infer P}}${infer Rest}`
  ? P | PathParams<Rest>
  : never;

type InputKeys<O> = O extends { input: infer I } ? (I extends z.ZodType ? keyof z.infer<I> & string : never) : never;

type OutputKeys<O> = O extends { output: infer R } ? (R extends z.ZodType ? keyof z.infer<R> & string : never) : never;

/**
 * The OUTPUT fields that hold an image (`mcpImage`, optionally absent or null), which are
 * the only ones `mcp.images` may name (#3459). None for a paged read: its answer is a page
 * of entries, and the MCP mount lifts images from a single object only.
 */
type McpImageKeys<O> = O extends { paged: object }
  ? never
  : O extends { output: infer R }
    ? R extends z.ZodType
      ? {
          [K in keyof z.infer<R>]-?: NonNullable<z.infer<R>[K]> extends McpImage ? K : never;
        }[keyof z.infer<R>] &
          string
      : never
    : never;

/** Every `{var}` must name an input field, or the path type collapses. */
type CheckedPath<O> = O extends { http: { path: infer P } }
  ? P extends string
    ? [PathParams<P>] extends [InputKeys<O>]
      ? P
      : never
    : never
  : string;

/**
 * The erasable fields OF THE ENTITY THIS EVENT IS ABOUT.
 *
 * Resolving through `emits.entity` rather than matching field names across all
 * entities is what makes the §12 check exact. A `contactPerson.email` marked
 * erasable must not stop an event about an `office` carrying its own `email` —
 * a rule that refuses correct code trains people to route around it, which is
 * how a PII rule stops being obeyed.
 */
type ErasableOf<Entities, Engines, O> = O extends { emits: { entity: infer N } }
  ? N extends keyof Entities
    ? Entities[N] extends { erasable: readonly (infer F)[] }
      ? F & string
      : never
    : // The event may be about a COMPOSED ENGINE's entity, in which case the
      // erasable set is the engine's — its declaration, not ours.
      Engines extends readonly (infer R)[]
      ? R extends Record<string, EntityDef>
        ? N extends keyof R
          ? R[N] extends { erasable: readonly (infer F)[] }
            ? F & string
            : never
          : never
        : never
      : never
  : never;

/**
 * The `outsideText` fields of the entity this event is about — resolved exactly as
 * `ErasableOf` resolves, and refused in a payload for the same reason: an event outlives
 * whatever the module later does to the row.
 */
type OutsideTextOf<Entities, Engines, O> = O extends { emits: { entity: infer N } }
  ? N extends keyof Entities
    ? Entities[N] extends { outsideText: readonly (infer F)[] }
      ? F & string
      : never
    : Engines extends readonly (infer R)[]
      ? R extends Record<string, EntityDef>
        ? N extends keyof R
          ? R[N] extends { outsideText: readonly (infer F)[] }
            ? F & string
            : never
          : never
        : never
      : never
  : never;

/**
 * The platform's own event invariant, moved from runtime to compile time.
 * `contracts/events.ts` enforces it with a `superRefine`: *"subjectId is
 * required when piiClass is 'direct' — crypto-shredding must be able to key the
 * erasure"*. Classification is mandatory here for the same reason it is there:
 * an unclassified event type cannot be declared.
 */
type PiiShape<O, OutKeys extends string> = O extends { emits: { piiClass: 'none' } }
  ? { readonly piiClass: 'none'; readonly subjectId?: never }
  : { readonly piiClass: 'pseudonymous' | 'direct'; readonly subjectId: OutKeys };

/**
 * An operation carries a leading `permission` OR `narrows` with a reason, never
 * both and never neither (rule 5 / the SDL adopter's check 14, #695). `narrows` is the
 * per-row proof walk: a salesperson listing their own customers must get their
 * list, not a denial.
 */
/**
 * What a leading `permission` actually checks — the node, or one entity.
 *
 * A bare key was ambiguous, and ambiguous in the direction that fails OPEN.
 * These two read identically in the model and behave completely differently:
 *
 * ```ts
 * 'todo/create-list': { permission: 'list:create', … }   // checked at the scope
 * 'todo/rename-list': { permission: 'list:manage', … }   // checked on ONE list
 * ```
 *
 * Only the handler decided which, via `ctx.check(perm)` versus
 * `ctx.check(perm, entityRef)`. Get it wrong in the second case and the
 * operation passes for anyone holding the key anywhere in the scope — in a
 * sharing app, any member editing any record — with every test still green,
 * because a seed that grants nothing scope-wide is the only thing that would
 * have caught it.
 *
 * So an entity-narrowed check says so, and says what it narrows to:
 *
 * ```ts
 * permission: { key: 'list:manage', entity: 'list', idFrom: 'listId' }
 * ```
 *
 * `idFrom` names the input field carrying the entity's id, so the check is
 * derivable. When the id is not in the input — `set-item-done` takes an item and
 * checks the LIST it sits on — say `resolved` instead with the reason. That
 * still records the thing that matters (this is not a node check) while being
 * honest that the handler has to find the entity itself.
 *
 * An engine narrowing to a ref the caller owns says `refFrom` and names the field
 * carrying it whole (#896) — see `PermissionRefCheck` below.
 *
 * An operation that narrows to more than one type says `entityFrom` in place of
 * `entity`, naming the input field that carries the type (#890). The admissible
 * types come from that field's own schema — `z.enum(['workorder', 'protocol'])` —
 * so the set is stated once and cannot drift from a second list. `entity` remains
 * the right answer wherever there is one type, and an open `z.string()` behind
 * `entityFrom` remains undrivable by the conformance kit, which reports it rather
 * than picking a type.
 */
type PermissionCheck<O, Entities, Engines, PermKey extends string> = {
  readonly key: PermKey;
} & (
  | {
      /**
       * The entity type the check narrows to — this module's, or a composed
       * engine's.
       *
       * Pointable only. A narrowed check is a grant against ONE entity id, and
       * `idFrom` names the single input field carrying it, so a composite-keyed
       * table has nothing to narrow to. Inlined rather than aliased, per
       * `PointableName` in `model.ts`.
       */
      readonly entity:
        | ({
            readonly [K in keyof Entities]: Entities[K] extends {
              primaryKey: readonly [unknown, unknown, ...unknown[]];
            }
              ? never
              : K;
          }[keyof Entities] &
            string)
        | (Engines extends readonly (infer R)[]
            ? R extends Record<string, EntityDef>
              ? {
                  readonly [K in keyof R]: R[K] extends {
                    primaryKey: readonly [unknown, unknown, ...unknown[]];
                  }
                    ? never
                    : K;
                }[keyof R] &
                  string
              : never
            : never);
      readonly entityFrom?: never;
    }
  | {
      /**
       * The input field carrying the entity TYPE, when one operation narrows to
       * more than one (#890).
       *
       * Both timelines are this shape: `callout/timeline` reads the spine of a
       * work order for the app and of a protocol for the signing beat, checking
       * `workorder:read` on whichever the caller names. Declaring `entity:
       * 'workorder'` was true of most callers and narrower than the operation,
       * and the artifact being narrower than the code is still the artifact
       * being wrong.
       *
       * The admissible types are NOT listed here. They are read off the schema at
       * this field, so the model states them once — `z.enum(['workorder',
       * 'protocol'])` — and a list that could go stale never exists. Leave that
       * field an open `z.string()` and the conformance kit reports the operation
       * as uncovered rather than guessing a type to drive.
       *
       * This is the bounded answer, not "any entity at all": an unbounded type
       * field is what makes an operation unsafe to bind to a URL, and it stays
       * unsafe. What changed is that the declaration can now say which few types
       * it means.
       */
      readonly entityFrom: InputKeys<O>;
      readonly entity?: never;
    }
) & (
  | { readonly idFrom: InputKeys<O>; readonly resolved?: never }
  | { readonly resolved: string; readonly idFrom?: never }
);

/**
 * A check narrowed to a ref the caller supplies WHOLE — type and id together
 * (#896).
 *
 * This is the engine case, and it is not the same shape as `entityFrom`.
 * `entityFrom` still ends at a type someone declared: the field names it, the
 * schema bounds it, and the kit creates one. An engine composed by a vertical
 * narrows to a noun that is in NO registry it can see — `engines/absence` checks
 * `absence:read` against `input.subject`, and the subject is Meridian's
 * `employee`, which absence cannot name and by design does not know:
 *
 * > It knows NOTHING about who a subject is (the vertical owns the directory).
 *
 * So the declaration stops trying to name the type and names the FIELD carrying
 * the ref instead. One field, both halves: an `EntityRef` is `{ entityType,
 * entityId }`, so there is nothing left for `entity` or `idFrom` to add, and
 * declaring either alongside is a compile error rather than a second opinion.
 *
 * What is still stated — and it is the thing that matters — is *this is not a
 * node check*. That is the whole distinction #736 was filed about, and the one an
 * engine most needs to make: a handler that checked `absence:read` at the node
 * would let anyone holding the key anywhere in the scope read anyone's ledger,
 * with every test green.
 *
 * The conformance kit drives these: it creates an entity of a type its own
 * FIXTURE names, grants the key narrowed to that ref, and requires the handler to
 * honour it — which is exactly the check, since the engine is supposed to accept
 * whatever noun it is handed.
 */
type PermissionRefCheck<O, PermKey extends string> = {
  readonly key: PermKey;
  /**
   * The input field holding the whole `EntityRef`.
   *
   * A dotted path reaches one level in, for a ref that arrives inside a larger
   * object — absence's `request` takes `subject: { ref, dataSubjectId }`, where
   * the erasure key travels beside the ref and only the ref is checked. The first
   * segment is held to the input's own fields; the second cannot be, and a path
   * that does not resolve is reported by the kit rather than driven.
   */
  readonly refFrom: InputKeys<O> | `${InputKeys<O> & string}.${string}`;
  readonly entity?: never;
  readonly entityFrom?: never;
  readonly idFrom?: never;
  readonly resolved?: never;
};

/**
 * What `trashed` may say on this operation: `'admits' | 'purges'` where the leading check is
 * `{ entity: E, idFrom }` and `E` declares `trash`, and nothing anywhere else.
 */
type TrashedShape<O, Entities> = O extends { permission: { entity: infer E; idFrom: infer F } }
  ? E extends keyof Entities
    ? Entities[E] extends { trash: object }
      ? 'admits' | (Exclude<InputKeys<O>, F> extends never ? 'purges' : never)
      : never
    : never
  : never;

type OpAuthority<O, Entities, Engines, PermKey extends string> = O extends { narrows: unknown }
  ? {
      readonly narrows: {
        readonly reason: string;
        /**
         * THIS module's permission keys the walk evaluates per entity.
         *
         * Required, and empty is a legitimate answer — the point is that it is
         * stated. Without it a key reached only by a proof walk contributes
         * nothing to the derived permission list and vanishes from the review
         * artifact, which is the one place a widened permission is supposed to
         * be impossible to miss.
         *
         * A walk may also check a COMPOSED ENGINE's key (Callout's portal walk
         * checks `workorder:read`). Those are deliberately not listed: the
         * engine's own manifest declares them, and a vertical restating another
         * module's permissions is the same two-descriptions defect this exists
         * to prevent.
         */
        readonly checks: readonly PermKey[];
        /**
         * This operation checks NOTHING — not here, not in a composed module.
         *
         * Needed because `checks: []` alone means two different things and the
         * conformance receipt counted both as a proof walk: Callout's portal walk
         * lists nothing because the key it walks (`workorder:read`) belongs to the
         * engine that declares it, while `invites/accept` lists nothing because the
         * recipient holds nothing yet and the invitation itself is the authority.
         * The first is a per-entity walk, the second is an ungated operation with a
         * stated reason — and a receipt reporting "1 per-entity proof walk" under a
         * header counting zero narrowed checks is the second one wearing the first
         * one's clothes.
         *
         * Deliberately opt-in: an operation that forgets the flag is reported as a
         * walk, which is the claim that gets scrutinised. The reason field is what
         * separates this from an oversight either way.
         */
        readonly unchecked?: true;
      };
      readonly permission?: never;
    }
  : {
      readonly permission:
        | PermKey
        | PermissionCheck<O, Entities, Engines, PermKey>
        | PermissionRefCheck<O, PermKey>;
      readonly narrows?: never;
    };

/**
 * The field names of the entity NAMED by `paged.over.entity` — this module's, or
 * a composed engine's. Resolved through the name rather than matched across all
 * entities, for the reason `ErasableOf` is: a `status` column on one entity must
 * not make `status` sortable on another.
 */
export type FieldsOfNamed<Entities, Engines, N> = N extends keyof Entities
  ? EntityFields<Entities[N]>
  : Engines extends readonly (infer R)[]
    ? R extends Record<string, EntityDef>
      ? N extends keyof R
        ? EntityFields<R[N]>
        : never
      : never
    : never;

/** The entity `paged.over` names, read back off the operation's own declaration. */
export type PagedEntityOf<O> = O extends { paged: { over: { entity: infer N } } } ? N : never;

/**
 * The kernel-composed half of a paged read (#811, K-18).
 *
 * Present means the KERNEL builds the walk over this entity's table: the `WHERE`
 * from `filterable`, the `ORDER BY` from the caller's choice among `sortable`,
 * the keyset comparison, the `LIMIT`, and — when `total` is on — the `COUNT` over
 * that same `WHERE`. It also emits the INDEXES behind them, which is the reason
 * this lives in the kernel at all and not in a query helper here: contracts sits
 * below the migration machinery, and a declared filter with no index is a table
 * scan that passes every test and degrades when one tenant's table grows.
 *
 * The handler asks `ctx.page` for a page of ROWS and maps or hydrates it with
 * `mapPage`. It invents no routes. When the page IS the entity's rows — the output
 * its `fields`, every input a declared filter of the same type, a check narrowed at
 * most to a parent — the platform can write that handler too: declare
 * `derive: 'list'` and write none, or `authored: '<reason>'` to keep yours (#1773,
 * `DerivedKind`). `defineOperations` refuses one that says neither.
 */
export type PagedOver<O, Entities, Engines> = {
  /**
   * The entity whose table the walk runs over.
   *
   * Pointable only, and for a reason particular to paging: a keyset walk over a
   * non-unique column needs a single-column tie-break to avoid skipping ties, and
   * a table keyed by `(customer_id, year, month)` has no one column to break on.
   * Inlined rather than aliased, per `PointableName` in `model.ts`.
   */
  readonly entity:
    | ({
        readonly [K in keyof Entities]: Entities[K] extends {
          primaryKey: readonly [unknown, unknown, ...unknown[]];
        }
          ? never
          : K;
      }[keyof Entities] &
        string)
    | (Engines extends readonly (infer R)[]
        ? R extends Record<string, EntityDef>
          ? {
              readonly [K in keyof R]: R[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] }
                ? never
                : K;
            }[keyof R] &
              string
          : never
        : never);
  /**
   * Columns a caller may sort by, via `?sort=`. **The first is the default**, so
   * the order of this array is a fact and not a style — which is why it is not
   * sorted on emit.
   *
   * A vertical wanting a sort the engine did not declare is the signal CLAUDE.md
   * names: add it here, rather than fork.
   */
  readonly sortable: readonly FieldsOfNamed<Entities, Engines, PagedEntityOf<O>>[];
  /**
   * Columns a caller may filter by equality on. Each becomes a query parameter in
   * the emitted document and a `(filter, sort, id)` index in the scope.
   *
   * Equality only, deliberately. Ranges, `IN`, `LIKE` and boolean composition are
   * where a filter vocabulary becomes a query language, and BPMN-in-TypeScript is
   * the tarpit master-plan.md already named. A read that needs more than equality
   * is an operation with its own name and its own arguments.
   */
  readonly filterable?: readonly FieldsOfNamed<Entities, Engines, PagedEntityOf<O>>[];
};

/** What every paged read declares, whoever composes the query. */
export interface PagedCommon {
  /** Walk direction. Defaults to `asc`; a feed reading newest-first says `desc`. */
  readonly order?: 'asc' | 'desc';
  /**
   * Also return `total` — the count of rows matching this list's filter.
   *
   * Opt-in, because a keyset page cannot produce one for free: it is a second
   * query per request. Say `true` where a screen renders `1–20 of 340`, which in
   * business software is most tables and in a feed is none of them. The handler
   * must then return `countedPageOf`, and the compiler holds it to that.
   */
  readonly total?: boolean;
  /**
   * Also return `position` on the first page: where the scope's event stream stood when the rows
   * were read (K-75, `PositionedPage`). Say `true` on a list another app starts a copy from, so
   * that it can read the events on from there.
   *
   * Opt-in, because it costs a read and says something the rows do not: when anything last
   * happened in this scope, also to a caller who may see few of its rows. `ctx.page` answers it
   * when asked (`position: true`); a handler that composes its own page takes it from the
   * kernel's `streamPosition(ctx, input)`. Every page of such a list also carries each row's
   * newest number in its entity's stream (`rowSequences`, #4511), which `ctx.page` answers too
   * and a composing handler reads with `rowSequencesOf`. The compiler holds the handler to both.
   *
   * It is part of what the operation answers: to another app's call, to a caller in process and
   * to an MCP tool. It is not on the HTTP route, whose body is the entries alone.
   */
  readonly position?: boolean;
}

/**
 * This read returns a PAGE, not the whole table (#811, #129).
 *
 * A list endpoint that returns everything is a bug with a delay on it: it passes
 * review, it passes tests, and then one tenant's table gets large. Declaring
 * `paged` is what lets that be caught mechanically rather than noticed — see the
 * `lint:model` gate, which refuses a bare `z.array()` output that does not.
 *
 * `output` declares the **entry** shape either way, and the platform wraps it: the
 * emitted document gains its query parameters and the handler returns
 * `Page<Entry>`. Declaring the entry rather than the envelope is what keeps the
 * sort checkable and stops twelve operations restating the same wrapper.
 *
 * ## Two halves, and which one a read is
 *
 * A UNION rather than one shape with optional fields, because the two describe
 * the same fact from opposite ends and stating both would let them disagree:
 *
 * - **`over`** — the kernel composes the query (see `PagedOver`). The cursor is
 *   the sort COLUMN's value, so there is no entry field to name.
 * - **`sortKey`** — the handler composes its own SQL and calls `pageOf`. The
 *   cursor is read off the ENTRY, so it names an output field.
 *
 * The second is not a legacy path. Three of the platform's own reads cannot be
 * kernel-composed and are not defects: `callout/timeline` walks `_substrat_outbox`
 * (a kernel table, not a declared entity), `protocol/list-templates` selects
 * through a correlated `MAX(version)` subquery, and `callout/portal-orders`
 * filters per row by permission. They still page, still carry a cursor, and still
 * satisfy the gate — they just own their own `WHERE`.
 *
 * Which half a read is, is a fact about its declaration; an absent `over` reads as
 * intent, the same way an engine's composition mode does.
 */
export type PagedShape<O, Entities, Engines> =
  | (PagedCommon & {
      /**
       * The OUTPUT field the cursor walks — the same compile-checked join as
       * `entityIdFrom`, and for the same reason: a cursor over a field the entry
       * does not have is a page that silently skips or repeats rows, and nothing
       * downstream would ever flag it. Keyset, never offset: on live data an
       * offset shifts between requests, so pages drop and duplicate.
       */
      readonly sortKey: OutputKeys<O>;
      readonly over?: never;
    })
  | (PagedCommon & {
      readonly over: PagedOver<O, Entities, Engines>;
      readonly sortKey?: never;
    });

/**
 * Optimistic concurrency over one entity (#129).
 *
 * Present means the caller's `If-Match` is compared against the entity's version
 * INSIDE the operation's transaction, before the guards and before any engine
 * call, and a mismatch raises `precondition_failed` (412). The response carries
 * the entity's version as an `ETag` either way, so a read hands the client the
 * token its next write will send.
 *
 * ```ts
 * 'acme/update-customer': {
 *   input: z.object({ customerId: z.string(), name: z.string().optional() }),
 *   concurrency: { over: 'customer', idFrom: 'customerId' },
 *   emits: { entity: 'customer', entityIdFrom: 'id', … },
 * }
 * ```
 *
 * ## Why this is declared rather than blanket
 *
 * #129 originally asked that every write require `If-Match`. That was reasoned
 * from a premise the model has since falsified — *"routes are hand-written thin
 * over engine in-scope functions"* — and the operations the model actually
 * produced are command-shaped, not resource-shaped. Two concurrent
 * `todo/rename-list` calls do not lose an update: the second caller sent a name,
 * not a whole entity it read and echoed back. A mandatory precondition there is a
 * forced GET round-trip guarding nothing, on every write in the fleet.
 *
 * The shape that DOES lose updates is the field-bag PATCH, and it is not left to
 * an author's memory: `assertFieldBagsDeclareConcurrency` refuses one that omits
 * this.
 *
 * ## `over` is the entity the operation EMITS about, and that is checked
 *
 * A version is the ULID of the last event about the entity, so an operation that
 * guards an entity it does not announce a change to is not merely unprotected —
 * it is WORSE than unprotected. Both writers pass their `If-Match`, neither moves
 * the version, both commit, and the 200s carry an `ETag` asserting the write was
 * serialised. `assertConcurrencyMovesVersion` refuses that at module load; see
 * `entity-version.ts`, which asks for this check by name.
 */
export type ConcurrencyShape<O, Entities, Engines> = {
  /**
   * The entity whose version the precondition compares — this module's, or a
   * composed engine's.
   *
   * Pointable only, for the reason every other narrowed position is: a version is
   * read for ONE entity id, and `idFrom` names the single input field carrying it,
   * so a composite-keyed table has nothing to point at. Inlined rather than
   * aliased, per `PointableName` in `model.ts`.
   */
  readonly over:
    | ({
        readonly [K in keyof Entities]: Entities[K] extends {
          primaryKey: readonly [unknown, unknown, ...unknown[]];
        }
          ? never
          : K;
      }[keyof Entities] &
        string)
    | (Engines extends readonly (infer R)[]
        ? R extends Record<string, EntityDef>
          ? {
              readonly [K in keyof R]: R[K] extends {
                primaryKey: readonly [unknown, unknown, ...unknown[]];
              }
                ? never
                : K;
            }[keyof R] &
              string
          : never
        : never);
  /**
   * The input field carrying that entity's id — the same compile-checked join as
   * `permission.idFrom`, and load-bearing for the same reason: a precondition read
   * against the wrong row admits every stale write while looking like it works.
   */
  readonly idFrom: InputKeys<O>;
};

/**
 * The per-operation constraint, self-referential in `O`.
 *
 * Each operation is checked against ITS OWN declared input and output rather
 * than an erased supertype. Written the obvious way every check below compiles
 * clean and enforces nothing — see `test/operations.test.ts`, which exists to
 * prove they still bite.
 */
type OperationShape<O, Entities, Engines, PermKey extends string> = {
  /** One line, imperative — what invoking this does. Feeds the API document. */
  readonly summary: string;
  /**
   * The request body — the schema the HOST parses this operation's input with.
   *
   * **The handler does not have to parse it, and should not need to.** A module
   * hands its derived schemas over with its handlers, as `operations.inputs` (from
   * `operationsFor`, which calls `operationInputsOf`), and the scope host parses every invocation against
   * them before the guards and the handler run — over HTTP, from a test, from a
   * seed, from a schedule. So a handler's declared input type is a fact about
   * what it receives rather than a claim about what it was sent.
   *
   * This used to read *"the SAME Zod object the handler parses"*, and across the
   * fleet it mostly was not: of ~85 declared inputs, 40 were parsed, and
   * `demos/rally` declared 32 and parsed 2 (#893). The declaration was true
   * about the shape and false about the parsing.
   *
   * **Omitted means no body at all**, and the handler then takes `undefined`.
   * Found by the first adopter: three of Callout's six operations take no input,
   * and a required `z.object({})` cannot say so — a handler accepting only
   * `undefined` is not assignable to one accepting `{}`. A paged operation is
   * the exception in both directions: the platform supplies its page whether one
   * was declared or not, and materialises an empty one for an in-process caller
   * that passes nothing.
   *
   * This mirrors `ApiOperationDoc.input` ("Omit = no body") rather than
   * inventing a second vocabulary for the same fact.
   */
  readonly input?: z.ZodObject<z.ZodRawShape>;
  /** True when the handler accepts a body but also accepts none (filter-style reads). */
  readonly inputOptional?: boolean;
  /**
   * Declared, not inferred (#695 Ask 2). Inference documents accidents: one
   * inferred return carried `contacts?: undefined`, an artefact of an early
   * return, which generation would have cemented into the published API.
   *
   * Declare a return where a caller branches on it — a UI lane is a caller that
   * branches, which is why #682/#683 depend on this.
   */
  readonly output: z.ZodType;
  readonly http?: {
    readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly path: CheckedPath<O>;
  };
  /** A reasoned exception when a PATCH input cannot be an optional, default-free field bag. */
  readonly patchException?: string;
  /**
   * The PLATFORM writes this operation's handler (#1773) — see `DerivedKind` for the shapes and
   * what each one does.
   *
   * A declaration whose shape the platform can derive says either this or `authored`, and
   * `defineOperations` refuses one that says neither: a hand-written `get` restates its
   * declaration, and each restatement drifts a little differently. `derive` on a shape that does
   * not match refuses too, naming the clause that fails. A derived operation takes no handler —
   * `operationsFor` leaves it out of the map it requires, and supplies it.
   */
  readonly derive?: DerivedKind;
  /**
   * Why this operation's handler is written by hand although the platform could derive it
   * (#1773). The reason is the review artifact: it names what the derived handler would get
   * wrong here — a normalised input, a projection, a child table. Refused on an operation
   * that is not derivable, where every handler is authored and the line would only be noise.
   */
  readonly authored?: string;
  /**
   * This operation's MCP rendering (#112) — optional.
   *
   * An operation that declares `http` is a tool, because `http` already says it faces
   * the network; there is no `mcp: true`, and a new vertical writes nothing here. Three
   * things a declaration cannot derive:
   *
   * - `false` — **never a tool, for anyone**. The recording and service operations a
   *   harness calls on its own behalf (`record-answer` and its siblings) are reachable
   *   over HTTP because a connector posts to them, and are noise in an agent's tool
   *   list. This is declaration-time curation, and it is the only kind that belongs in
   *   a model: which tools a given CONSUMER wants is a fact about the consumer (#111),
   *   not about the operation.
   * - `description` — what the MODEL is told. `summary` is written for an API document
   *   ("The desk's settings") and answers "what is this", where tool selection needs
   *   "when would I reach for this". Say more only where the difference bites.
   * - `images` — the output fields the tool answers as MCP image content (#3459), each
   *   declared with `mcpImage`. The MCP mount sends them as image blocks, in this order,
   *   ahead of the text block, which carries the rest of the output.
   * - `destructive` and `idempotent` — what a write does that its method cannot say. The tool's
   *   hints are derived from the method (a `GET` reads, a `DELETE` destroys, a `PUT` or `DELETE`
   *   can be repeated), so a `POST` that retracts, clears or archives reads as harmless, and a
   *   client may then run it without asking. `destructive: true` marks the tool as destructive;
   *   whether that means a confirmation is the client's decision, since MCP mandates no
   *   interaction for a hint. `idempotent` says whether calling it again with the same input
   *   changes anything more. Both describe a write: a `GET` is read-only and declares neither.
   *   `destructive: false` on a `DELETE` is refused, since it would take away the hint the method
   *   gives.
   * - `readOnly: true` — a `POST` (or `PUT`/`PATCH`) that only reads, such as a search whose input is
   *   too long for a query string. The tool says `readOnlyHint: true, destructiveHint: false`, so a
   *   client that asks before a write does not ask before this. It is a promise the platform does not
   *   check, as the other hints are; it is refused beside `destructive: true` and on a `DELETE`.
   *   A `GET` needs none: the method already says it.
   */
  readonly mcp?:
    | false
    | {
        readonly description?: string;
        readonly images?: readonly McpImageKeys<O>[];
        readonly destructive?: boolean;
        readonly idempotent?: boolean;
        readonly readOnly?: boolean;
      };
  /**
   * This read returns a PAGE, not the whole table (#811, #129).
   *
   * A list endpoint that returns everything is a bug with a delay on it: it passes
   * review, it passes tests, and then one tenant's table gets large. Declaring
   * `paged` is what lets that be caught mechanically rather than noticed.
   *
   * When present, `output` declares the **entry** shape and the platform wraps it:
   * the emitted document gains `limit` / `cursor` / `order` query parameters and a
   * `{ entries, nextCursor }` envelope, and the handler returns `Page<Entry>`
   * (`pageOf` builds one). Declaring the entry rather than the envelope is what
   * keeps `sortKey` checkable and stops twelve operations from restating the same
   * wrapper.
   *
   * `sortKey` names the output field the cursor walks — the same compile-checked
   * join as `entityIdFrom`, and for the same reason: a cursor over a field the
   * entry does not have is a page that silently skips or repeats rows, and nothing
   * downstream would ever flag it. Keyset, never offset: on live data an offset
   * shifts between requests, so pages drop and duplicate.
   */
  readonly paged?: PagedShape<O, Entities, Engines>;
  /**
   * This operation participates in optimistic concurrency (#129).
   *
   * One declaration, two consequences that follow from HTTP's own method
   * semantics rather than from a second flag: the response always carries an
   * `ETag`, and an UNSAFE method (POST/PUT/PATCH/DELETE) additionally honours
   * `If-Match` and refuses a stale one with 412. So the same line on a read hands
   * out the token, and on a write requires it back.
   *
   * See `ConcurrencyShape` for why `over` must be the entity the operation emits
   * about, and why this is opt-in rather than blanket.
   */
  readonly concurrency?: ConcurrencyShape<O, Entities, Engines>;
  /**
   * Opt OUT of request idempotency (#116). Only `false` is a legal value.
   *
   * Every operation on an unsafe method honours `Idempotency-Key` by default,
   * because a retried write creating a second entity is a hazard on all of them —
   * unlike a lost update, which is a hazard on the field-bag shape alone and is
   * why `concurrency` above is opt-IN. The client opts in by sending the header;
   * the server never requires one.
   *
   * What honouring it costs, and therefore what this field is for: the response
   * is recorded in the scope database for `IDEMPOTENCY_RETENTION_MS` so that the
   * retry can be answered with it. An operation whose result must not be stored —
   * a freshly minted secret, a one-time token, a body carrying personal data the
   * erasure sweep would never find — says so here, and the host then REFUSES the
   * header rather than quietly storing the response or quietly executing twice.
   *
   * ```ts
   * 'acme/mint-token': {
   *   idempotency: false,   // the response is a credential; do not record it
   *   …
   * }
   * ```
   *
   * Opt-out rather than opt-in because the two read differently in a diff. A
   * missing opt-in is invisible — nobody reviews an absence — while `idempotency:
   * false` is a line someone wrote, and a reviewer can ask why. It is the same
   * reasoning `narrows` applies to a permission that is deliberately not
   * node-level: state the exception, never the rule.
   */
  readonly idempotency?: false;
  /**
   * This operation is only valid when the person makes it themselves (#2821): recording their
   * own consent, an attestation, a signature. Under an impersonation session (K-42) the
   * permission model answers as the impersonated principal, so without this line the act would
   * read as theirs. `'refused'` makes the HOST refuse every impersonated invocation — read-only
   * and write sessions alike — with `forbidden`, before the input is parsed and before the
   * guards and the handler run, so no handler has to remember to ask.
   *
   * Only `'refused'` is a legal value: the default, admitting a session, needs no line.
   */
  readonly impersonation?: 'refused';
  /**
   * This operation only reads, said where its method cannot say it (D-90). Served by `GET`, an
   * operation is a query already and needs no line; one with no `http` (a question another app
   * asks through the peer door) or a `POST` whose body is a search declares `query: true`.
   *
   * Another app's synchronous call, made as that app, may reach only a query: an operation that is
   * neither is refused at this app's door, and its caller queues the request instead. Declaring
   * it on an operation that announces a change (`emits`), or is served by a method that makes one,
   * is refused. A handler that writes rows and says nothing about it is not: that is the author's to keep.
   */
  readonly query?: true;
  /**
   * This operation starts a process and its route waits for it (D-90, K-77 "It answers 200 or 202"):
   * `job` names the process job, which a module of the same host declares, that the handler starts
   * with `ctx.jobs.start`. The route answers 200 with the operation's result and the run's final
   * status when the run ends within the wait, and otherwise 202 with the run's status address
   * (`declared-wait.ts` holds the shapes and the wait bounds). An operation that does not declare
   * it answers when its handler returns, whatever the handler started.
   *
   * Refused beside `query: true`, on a `GET` and on a paged read: each says the operation only
   * reads, and a process is a change.
   */
  readonly waits?: { readonly job: string };
  /**
   * This operation reaches an entity IN THE TRASH (#119). Absent — the default, and the right
   * answer for nearly every operation — the HOST refuses it on a trashed entity before the
   * guards and the handler run: `not_found` to a caller who holds the operation's key on the
   * entity, and the same `forbidden` as on an active one to a caller who does not. So a binned
   * entity is gone from everyone's point of view without each handler remembering to ask.
   *
   * - `'admits'` — the operation works on a trashed entity too: the restore, a read of the bin.
   * - `'purges'` — the operation is the entity's PERMANENT delete. It admits a trashed entity,
   *   and it is the one a declared `trash.purgeAfterDays` horizon runs (`purgeSchedulesOf`).
   *   One per entity, and its input is the id and NOTHING else — not even an optional field, so a
   *   purge can only ever reach the entity it was invoked for.
   *
   * Only legal where the host can see the entity: a leading `permission: { entity, idFrom }`
   * naming an entity that declares `trash`. Anywhere else it is a compile error, because there
   * would be nothing for it to opt out of. An operation that narrows `resolved`, by `refFrom`
   * or through `narrows` is not refused by the host at all, and keeps its own check
   * (`trashRefusalGapsOf` names them).
   */
  readonly trashed?: TrashedShape<O, Entities>;
  readonly emits?: {
    /**
     * The entity the event is about — one of THIS module's entities, or one of a
     * composed engine's.
     *
     * The engine case is the normal shape of composition, not an edge: a
     * vertical that drives an engine emits about the thing the engine owns. A
     * production vertical's `contract/checklist-toggle` emits about `protocol`,
     * which belongs to engine-protocol — and could not be declared until
     * `defineOperations` learned the engines.
     *
     * Inlined rather than via an alias: TypeScript prints an alias unresolved,
     * so the diagnostic would name it instead of listing the entities (#705).
     *
     * Pointable only. An event is ABOUT one entity and `entityIdFrom` names the
     * one output field carrying its id — so a composite-keyed table cannot be an
     * event subject. Accepting it would have made the event about a third of a
     * row, which is the #695 defect with a different cause.
     */
    readonly entity:
      | ({
          readonly [K in keyof Entities]: Entities[K] extends {
            primaryKey: readonly [unknown, unknown, ...unknown[]];
          }
            ? never
            : K;
        }[keyof Entities] &
          string)
      | (Engines extends readonly (infer R)[]
          ? R extends Record<string, EntityDef>
            ? {
                readonly [K in keyof R]: R[K] extends { primaryKey: readonly [unknown, unknown, ...unknown[]] }
                  ? never
                  : K;
              }[keyof R] &
                string
            : never
          : never);
    /**
     * Which OUTPUT field carries that entity's id.
     *
     * The #695 defect: 18 operations emitted `entityId: String(result.id)` on
     * objects that answer with `contractId` / `runId` / `instanceId`. For a
     * mutation writing a child the event is about the PARENT, so the two differ
     * and nothing downstream would ever have flagged it.
     */
    readonly entityIdFrom: OutputKeys<O>;
    readonly type: string;
    readonly schemaVersion: number;
    /**
     * Fat payload, drawn from the output — minus anything the entity marks
     * `erasable` or `outsideText`. Immutable events are the one place in a scope an
     * erasure cannot reach, and no cleanup of the row reaches them either.
     */
    readonly payload?: readonly Exclude<
      OutputKeys<O>,
      ErasableOf<Entities, Engines, O> | OutsideTextOf<Entities, Engines, O>
    >[];
  } & PiiShape<O, OutputKeys<O>>;
  /**
   * Per-field permission on the projection: omission, not denial. The caller
   * still gets the row, without the fields they may not see.
   */
  readonly gates?: { readonly [F in OutputKeys<O>]?: PermKey };
} & OpAuthority<O, Entities, Engines, PermKey> &
  (O extends { derive: unknown } ? { readonly authored?: never } : unknown);

// ---------------------------------------------------------------------------
// The composer.
// ---------------------------------------------------------------------------

/**
 * Declare a module's operations against its entities and permission keys.
 *
 * Curried so the entities and permissions are given explicitly while each
 * operation still infers its own input and output — a callback parameter cannot
 * be contextually typed by a generic being inferred from the object containing
 * it.
 *
 * ```ts
 * export const ops = defineOperations(calloutEntities, PERMISSIONS)({
 *   'customer/create': {
 *     summary: 'Register a customer',
 *     permission: 'customer:manage',
 *     input: z.object({ name: z.string() }),
 *     output: z.object({ id: z.string(), number: z.string() }),
 *     http: { method: 'POST', path: '/customers' },
 *     emits: {
 *       entity: 'customer', entityIdFrom: 'id',
 *       type: 'callout.customer-created', schemaVersion: 1, piiClass: 'none',
 *     },
 *   },
 * });
 * ```
 */
export function defineOperations<
  const Entities extends Record<string, EntityDef>,
  const Perms extends readonly string[],
  const Engines extends readonly Record<string, EntityDef>[] = [],
>(entities: Entities, _permissions: Perms, engines?: Engines) {
  return <
    const Ops extends {
      readonly [K in keyof Ops]: OperationShape<Ops[K], Entities, Engines, Perms[number]>;
    },
  >(
    operations: Ops,
  ): Ops => {
    assertDeclarations(operations, [
      assertListsArePaged,
      assertConcurrencyMovesVersion,
      (ops) => assertFieldBagsDeclareConcurrency(ops, entities, engines ?? []),
      assertPatchInputs,
      (ops) => assertTrashedDeclarations(ops, entities),
      (ops) => assertHandlersDeclared(ops, entities),
      assertJoinTakesNoAddress,
      assertOneIdPerCheckedEntity,
      assertMcpHintsFitTheMethod,
      assertQueriesOnlyRead,
      assertWaitsOnAChange,
    ]);
    return operations;
  };
}

/**
 * A read that answers with a whole table must say it is a page (#811).
 *
 * An unbounded list endpoint is a bug with a delay on it: it passes review, it
 * passes tests, and then one tenant's table gets large. So a bare `z.array(...)`
 * output with no `paged` beside it is refused — the operation either pages, or it
 * is not a list.
 *
 * ## Why at module load rather than in a lint tool
 *
 * #811 asked for this as a `lint:model --check` gate. A tool has to FIND the
 * declarations, and the ones it would have missed are exactly the ones that
 * matter: `model-diff` reads entities, not operations, and `api-diff` only sees
 * verticals that opted into `src/api.ts` — which is none of the four engines whose
 * list reads this issue was filed about. Checking here reaches every module that
 * declares operations at all, engine or vertical, with nothing to discover and
 * nothing to opt into.
 *
 * Same reasoning that moved #844's "a state the field cannot hold" check to load
 * time: it runs where it can actually bite. It fires in every build, every test
 * and every dev server, so it cannot be true only of the modules a tool knew about.
 *
 * **A nested array is untouched.** `output: z.object({ ids: z.array(…) })` is an
 * object with a list inside it — a shape whose size the operation controls — not a
 * table read. Only a TOP-LEVEL array output is a list by this rule.
 *
 * **"Top-level" looks through wrappers** (#2436). The output is judged as the handler returns it:
 * `.optional()`, `.nullable()`, `.default()`, `.readonly()` and the rest of `WRAPPER_TYPES`
 * (a promise of an array is an array), `z.lazy()`, both sides of an intersection, every option of a
 * union (`array.or(z.null())` is `.nullable()`) and every element of a fixed tuple change what a
 * handler may return, not that it answers with a whole table, so an array under any of them is read
 * as the array it is. A pipe is read at its OUT side only — `.transform()` makes one: the in side is
 * what the wire carries before the transform, not what the operation answers with.
 *
 * **What it refuses besides an array.**
 * - A record, map, set, tuple with a rest element, or object with a catchall (a record by another
 *   spelling; `looseObject` and `strictObject` are not one): a container whose size the caller does
 *   not bound, with no page to walk.
 * - An output it cannot read: `z.custom()` (`z.instanceof()` is one), `z.any()`, `z.unknown()`, and a
 *   transform (`z.transform()`, or a pipe whose out side is one, which is what `.transform()` makes).
 *   Any of them could be a whole-table array, and a gate that waves through what it cannot see is one
 *   declaration away from not existing.
 * - A schema it cannot finish judging: a `z.lazy()` whose getter throws, or one nested so deep that the
 *   walk gives up (a factory returning a fresh schema on every call never repeats, so no visited set
 *   ends it). Depth is what is capped, not width: a union of hundreds of literals is fine.
 *
 * What it does not judge is any field of an object, which is the nested-array rule above.
 */
/** The operation a check's refusal names: every one opens `model: '<name>'`. */
const OFFENDER = /^model: '([^']+)'/;

/**
 * Run every check over every operation and refuse once, with everything found.
 *
 * Each check throws at the FIRST operation it refuses, and they used to run one
 * after another, so a declaration with three problems reported one: a builder
 * agent fixed it, met the next, and spent a whole repair pass per problem. Here a
 * check that refuses an operation is run again over the rest, so every operation
 * it would refuse is found, and every check runs over the whole set — an
 * operation refused by one check is still judged by the others. One problem keeps
 * its own message, word for word; several are numbered in one.
 */
function assertDeclarations(
  operations: Record<string, unknown>,
  checks: readonly ((operations: Record<string, unknown>) => void)[],
): void {
  const offences: string[] = [];
  for (const check of checks) {
    const rest = { ...operations };
    for (;;) {
      try {
        check(rest);
        break;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        offences.push(message);
        const name = OFFENDER.exec(message)?.[1];
        // A refusal that names no operation of this set cannot be stepped past.
        if (name === undefined || !(name in rest)) break;
        delete rest[name];
      }
    }
  }
  if (offences.length === 1) throw new Error(offences[0]);
  if (offences.length > 1) {
    // A remedy already printed is named, not repeated: five unpaged list reads would otherwise
    // repeat one six-line remedy five times, and a reader that keeps the tail (the builder's
    // repair prompt does) would lose the first problems to the repetition.
    const seen = new Map<string, number>();
    const listed = offences.map((offence, i) => {
      const cut = offence.indexOf('\n');
      const head = cut < 0 ? offence : offence.slice(0, cut);
      const rest = cut < 0 ? '' : offence.slice(cut);
      const first = seen.get(rest);
      if (rest && first === undefined) seen.set(rest, i + 1);
      return `${i + 1}. ${head}${first === undefined ? rest : `\n  Remedy: as for ${first}.`}`;
    });
    throw new Error(
      `model: ${offences.length} problems in the operation declarations — fix them all before re-running:\n\n` +
        listed.join('\n\n'),
    );
  }
}

function assertListsArePaged(operations: Record<string, unknown>): void {
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as { output?: unknown; paged?: unknown };
    if (decl.paged !== undefined) continue;
    const verdict = outputListVerdict(decl.output);
    if (verdict.kind === 'ok') continue;
    const under = verdict.via.length > 0 ? ` (under ${verdict.via.join(' > ')})` : '';
    const entryOrPaged =
      '  Remedy: declare the real entry schema as `output`, or add `paged` — `paged.over` for a page the kernel ' +
      'composes, `paged.sortKey` for one the handler composes.';
    switch (verdict.kind) {
      case 'array':
        throw new Error(
          `model: '${name}' returns ${verdict.via.length > 0 ? `an array${under}` : 'a bare array'} and does not ` +
            'declare `paged` — a list read that answers with the whole table is unbounded by construction.\n' +
            '  Remedy: declare the ENTRY as `output` and add `paged`. A list of one entity\'s own rows — output\n' +
            '  its own fields, every input one of its declared filters — is a page the kernel composes, and its\n' +
            '  handler is derived, with none to write:\n' +
            "    paged: { over: { entity: 'thing', sortable: ['created_at'], filterable: ['status'] } }, derive: 'list'\n" +
            '  Only where the kernel cannot (a kernel table, a correlated subquery, a per-row permission walk)\n' +
            '  does the handler compose its own page, naming the entry field the cursor walks. That handler is\n' +
            '  hand-written by construction, so the operation declares no `authored`:\n' +
            "    paged: { sortKey: 'article' }",
        );
      case 'container':
        throw new Error(
          `model: '${name}' returns a ${verdict.type}${under} and does not declare \`paged\` — a container the ` +
            `caller does not bound is a list read with no page to walk.\n${entryOrPaged}`,
        );
      case 'opaque':
        throw new Error(
          `model: '${name}' declares an opaque output, ${verdict.what}${under}, and does not declare \`paged\` — ` +
            `the list gate cannot tell whether it is a whole-table array.\n${entryOrPaged}`,
        );
      case 'unreadable':
        throw new Error(
          `model: '${name}' declares an output the list gate cannot judge${under} — ${verdict.why} — and does ` +
            `not declare \`paged\`.\n${entryOrPaged}`,
        );
    }
  }
}

/** The schema types that wrap one inner schema and only change what a caller may send or get back. */
const WRAPPER_TYPES = new Set([
  'promise',
  'optional',
  'nullable',
  'nullish',
  'default',
  'prefault',
  'nonoptional',
  'catch',
  'readonly',
]);

/** Output schemas the gate cannot see into, by `def.type`, as the refusal names them. */
const OPAQUE_OUTPUTS: Record<string, string> = {
  custom: '`z.custom()` (or `z.instanceof()`)',
  any: '`z.any()`',
  unknown: '`z.unknown()`',
  transform: 'a transform (`.transform()`)',
};

/** Containers whose size the caller does not bound, by `def.type`. */
const UNBOUNDED_CONTAINERS = new Set(['record', 'map', 'set']);

/** The `catchall` types that mark an object strict or loose rather than a record of its values. */
const NON_RECORD_CATCHALLS = new Set(['never', 'unknown', 'any']);

/**
 * The deepest chain of wrappers, pipes, unions and lazies the walk follows before it gives up. Depth,
 * not width: the walk is depth-first, so a union of lazies that fans out reaches this on its first
 * path, and a union of hundreds of literals never gets near it.
 */
const MAX_OUTPUT_DEPTH = 32;

type OutputVerdict =
  | { kind: 'ok' }
  | { kind: 'array'; via: string[] }
  | { kind: 'container'; type: string; via: string[] }
  | { kind: 'opaque'; what: string; via: string[] }
  | { kind: 'unreadable'; why: string; via: string[] };

/**
 * What a declared output is, as far as "is this a list read" goes: the first array, unbounded
 * container, opaque schema or unjudgeable schema the walk meets, with the wrappers it went through.
 *
 * Read structurally by `def.type`, as every other Zod read in this package is. Two bounds end the
 * walk: a visited set (a lazy schema that refers to itself must not loop the declaration) and a depth
 * cap (a lazy factory that returns a fresh schema each call defeats the visited set).
 */
function outputListVerdict(schema: unknown): OutputVerdict {
  const pending: { schema: unknown; via: string[] }[] = [{ schema, via: [] }];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const { schema: current, via } = pending.pop()!;
    if (current === undefined || current === null || seen.has(current)) continue;
    seen.add(current);
    if (via.length > MAX_OUTPUT_DEPTH) return { kind: 'unreadable', why: 'schema too deep to judge', via: [] };
    const def = (current as { _zod?: { def?: unknown } })._zod?.def as
      | {
          type?: string;
          innerType?: unknown;
          out?: unknown;
          getter?: () => unknown;
          options?: unknown[];
          left?: unknown;
          right?: unknown;
          rest?: unknown;
          items?: unknown[];
          catchall?: unknown;
        }
      | undefined;
    if (def?.type === undefined) continue;
    const type = def.type;
    const deeper = [...via, type];
    if (type === 'array') return { kind: 'array', via };
    if (type in OPAQUE_OUTPUTS) return { kind: 'opaque', what: OPAQUE_OUTPUTS[type]!, via };
    if (UNBOUNDED_CONTAINERS.has(type)) return { kind: 'container', type, via };
    if (type === 'tuple' && def.rest != null) return { kind: 'container', type: 'tuple with a rest element', via };
    const catchall = (def.catchall as { _zod?: { def?: { type?: string } } } | undefined)?._zod?.def?.type;
    if (type === 'object' && catchall !== undefined && !NON_RECORD_CATCHALLS.has(catchall)) {
      return { kind: 'container', type: 'catchall object (a record by another spelling)', via };
    }
    // Pushed in reverse, so the first option is the first judged.
    if (WRAPPER_TYPES.has(type)) pending.push({ schema: def.innerType, via: deeper });
    else if (type === 'pipe') pending.push({ schema: def.out, via: deeper });
    else if (type === 'union' || type === 'tuple') {
      for (const option of [...(def.options ?? def.items ?? [])].reverse()) pending.push({ schema: option, via: deeper });
    } else if (type === 'intersection') {
      pending.push({ schema: def.right, via: deeper }, { schema: def.left, via: deeper });
    } else if (type === 'lazy') {
      try {
        pending.push({ schema: def.getter?.(), via: deeper });
      } catch {
        return { kind: 'unreadable', why: 'a `z.lazy()` whose getter throws at declaration', via };
      }
    }
  }
  return { kind: 'ok' };
}

/**
 * A guarded operation must ANNOUNCE the change it guards (#129).
 *
 * An entity's version is the ULID of the last event about it, so a `concurrency`
 * declaration over an entity the operation does not emit about is not a weaker
 * protection — it is an inverted one:
 *
 * 1. A and B both read the customer at version V and both send `If-Match: V`.
 * 2. A's write commits. It emits nothing about `customer`, so the version is still V.
 * 3. B's precondition compares V against V, passes, and overwrites A.
 * 4. Both callers received 200 and an `ETag`, which is the wire's way of saying
 *    the write was serialised against a known version.
 *
 * That is the original lost update, now with a mechanism asserting it did not
 * happen — strictly worse than no precondition, because it is believed. So the
 * join is checked rather than trusted, which is what `entity-version.ts` asks for
 * where it names the one hole in deriving a version from the spine:
 *
 * > a mutation that emits no event does not move the version … the answer is
 * > that a declared `concurrency` must be compile-checked against the operation's
 * > declared `emits` (#129), which is strictly more than a trigger would have
 * > given: a trigger guarantees the column moved, never that the operation
 * > announced what it did.
 *
 * ## Why a read is exempt
 *
 * An operation with no `emits` at all is a READ, and on a read this declaration
 * means "answer with an `ETag`" — there is nothing to serialise and nothing to
 * refuse. The rule therefore bites only where the operation emits and names a
 * DIFFERENT entity, plus the one case that cannot be read as a read: an unsafe
 * HTTP method with no event, which is a mutation that does not announce itself
 * and is already a rule violation without this.
 */
function assertConcurrencyMovesVersion(operations: Record<string, unknown>): void {
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as {
      concurrency?: { over?: unknown };
      emits?: { entity?: unknown };
      http?: { method?: unknown };
    };
    const over = decl.concurrency?.over;
    if (typeof over !== 'string') continue;
    const emitted = decl.emits?.entity;
    if (emitted === over) continue;
    const method = decl.http?.method;
    const unsafe = method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
    if (emitted === undefined && !unsafe) continue; // a read: the ETag half only
    throw new Error(
      `model: '${name}' declares \`concurrency.over: '${over}'\` but ` +
        (emitted === undefined
          ? `emits no event, and it is served as ${String(method)} — a mutation that ` +
            'announces nothing does not move a version'
          : `emits about '${String(emitted)}'`) +
        '.\n' +
        `  An entity's version IS the last event about it, so nothing this operation ` +
        `does moves '${over}'. Two callers holding the same tag would both pass the ` +
        'precondition and both commit — the lost update this declaration exists to ' +
        'refuse, with a 200 and an `ETag` asserting it did not happen.\n' +
        `  Remedy: emit about '${over}' (\`emits: { entity: '${over}', … }\`), or guard ` +
        'the entity this operation actually announces.',
    );
  }
}

/**
 * A read-modify-write shape must say how it serialises (#129).
 *
 * `concurrency` is opt-in because most declared operations are command-shaped and
 * genuinely do not need it (see `ConcurrencyShape`). But "remember to opt in on
 * the dangerous ones" is not a guarantee, and the dangerous ones have a shape the
 * model can already see: a single required field naming the row, and every other
 * field OPTIONAL over that entity's own columns. That is read-modify-write by
 * construction — the caller GET the entity, changed a field, and sent the bag
 * back — and it is the one shape where a concurrent writer's change is silently
 * destroyed rather than merely re-ordered.
 *
 * This is the `paged`-vs-bare-array refusal applied to a second defect class, and
 * it is deliberately being added while it matches NOTHING in the fleet: zero
 * operations means zero migration, which makes now the cheapest moment it will
 * ever be. Waiting until the shape appears means waiting until it appears
 * unguarded.
 *
 * ## Why the test is this narrow
 *
 * A rule that refuses correct code trains people to route around it, so every
 * clause here exists to exclude something legitimate:
 *
 * - **Two or more optional fields.** One optional field is a nullable
 *   command (`{ orderId, note? }`), not a bag.
 * - **Exactly one required field.** `shop/set-stock` takes `{ productId,
 *   quantity }` — two required fields, a command that states its whole intent.
 * - **Every optional field is a column of that entity.** A filter, a flag, or a
 *   reason code alongside the update is not the entity being echoed back.
 * - **The required field names an EXISTING row** (#4610): the entity's id
 *   (`id`, `<entity>Id`, or the `idFrom` of a permission narrowed to it) or its
 *   natural key. A create takes the same shape — `{ name, website?, notes? }` —
 *   and loses nothing: the platform mints the new row's id, so there is no
 *   earlier version for a second caller to overwrite, and `name` is only the one
 *   column the row must have. Counting required columns cannot tell the two
 *   apart, which made an entity with one required column refused and one with two
 *   accepted. A `derive: 'create'` is skipped outright: the derived create
 *   refuses `concurrency` itself, since a row that does not exist has no version.
 *
 * Column names are snake_case and input fields are camelCase, so the comparison
 * crosses that seam explicitly rather than accidentally matching nothing.
 */
function assertFieldBagsDeclareConcurrency(
  operations: Record<string, unknown>,
  entities: Record<string, EntityDef>,
  engines: readonly Record<string, EntityDef>[],
): void {
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as {
      concurrency?: unknown;
      derive?: unknown;
      emits?: { entity?: unknown };
      permission?: { entity?: unknown; idFrom?: unknown };
      input?: z.ZodObject<z.ZodRawShape>;
    };
    if (decl.concurrency !== undefined) continue;
    // A derived create inserts a row whose id the platform mints: nothing earlier to overwrite.
    if (decl.derive === 'create') continue;
    // The entity the operation is ABOUT. `emits` is the reliable statement; a
    // narrowed permission is the fallback, and it is what catches the write that
    // does not emit — which would otherwise escape by breaking a second rule.
    const about = decl.emits?.entity ?? decl.permission?.entity;
    if (typeof about !== 'string') continue;
    const entity = entities[about] ?? engines.map((r) => r[about]).find(Boolean);
    if (!entity) continue;
    const shape = decl.input?.shape;
    if (!shape) continue;

    const required: string[] = [];
    const optional: string[] = [];
    for (const [field, schema] of Object.entries(shape)) {
      (isOptionalSchema(schema) ? optional : required).push(field);
    }
    if (required.length !== 1 || optional.length < 2) continue;

    const columns = new Set(Object.keys(entity.fields.shape));
    if (!optional.every((field) => columns.has(snakeCaseField(field)))) continue;

    // Only a bag that names an existing row can echo one back. Without the id or the natural
    // key the operation adds a row (an authored create), and there is no version to lose.
    const field = required[0] as string;
    const names = rowNamedBy(field, about, entity, decl.permission);
    if (names === undefined) continue;

    const emits = typeof decl.emits?.entity === 'string';
    const idFrom = names === 'id' ? field : `${camelCaseName(about)}Id`;
    throw new Error(
      `model: '${name}' takes a partial field-bag over '${about}' — ` +
        `\`${field}\` names the row${names === 'key' ? ' by its natural key' : ''} and ` +
        `${optional.map((f) => `\`${f}\``).join(', ')} ` +
        'are its own columns, every one optional — and declares no `concurrency`.\n' +
        '  That is read-modify-write: two callers who both read the row, each change ' +
        'one field and each save, do not conflict. The second write silently destroys ' +
        'the first, and nothing surfaces it.\n' +
        (names === 'key'
          ? `  Remedy: address the row by its id, which is what a precondition reads — take ` +
            `\`${idFrom}\` and declare \`concurrency: { over: '${about}', idFrom: '${idFrom}' }\``
          : `  Remedy: \`concurrency: { over: '${about}', idFrom: '${idFrom}' }\``) +
        (emits
          ? '.'
          : `, and emit about '${about}' — a version is the last event about an entity, ` +
            'so a write that announces nothing cannot be guarded.'),
    );
  }
}

/**
 * How a field-bag's one required field names an existing row of `about`: as its `id` (the
 * single primary-key column, `<entity>Id` in any spelling, or the `idFrom` of a permission
 * narrowed to `about`), as its natural `key`, or not at all — a new row's first column.
 */
function rowNamedBy(
  field: string,
  about: string,
  entity: EntityDef,
  permission: { entity?: unknown; idFrom?: unknown } | undefined,
): 'id' | 'key' | undefined {
  if (permission?.entity === about && permission.idFrom === field) return 'id';
  const primaryKey = entity.primaryKey ?? ['id'];
  const column = snakeCaseField(field);
  if (primaryKey.length === 1 && column === primaryKey[0]) return 'id';
  if (idSpelling(field) === `${idSpelling(about)}id`) return 'id';
  const key = entity.key ?? [];
  if (key.length === 1 && key[0] === column) return 'key';
  return undefined;
}

/** `work_order`, `work-order` → `workOrder`: an entity name as the stem of an input field. */
function camelCaseName(value: string): string {
  return value.replace(/[_-]+([a-zA-Z0-9])/g, (_, c: string) => c.toUpperCase());
}

/** `customerId` → `customer_id`: input fields and columns sit either side of this seam. */
function snakeCaseField(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/**
 * Is this declared field one the caller may omit?
 *
 * Read structurally, for the reason every other Zod read in the repo is: two
 * copies of the library in one build make `instanceof` a coin toss. Looks through
 * the wrappers that do not change optionality's answer, and treats a `default` as
 * optional — a field the caller can leave out is a field the caller can leave out,
 * however the gap is filled.
 */
function isOptionalSchema(schema: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  const def = (schema as { _zod?: { def?: unknown } })?._zod?.def as { type?: string; innerType?: unknown } | undefined;
  switch (def?.type) {
    case 'optional':
    case 'nullish':
    case 'default':
    case 'prefault':
      return true;
    case 'readonly':
    case 'nullable':
      return isOptionalSchema(def.innerType, depth + 1);
    default:
      return false;
  }
}

type PatchSchemaIssue = { kind: 'default' } | { kind: 'uninspectable'; schemaKind: string } | null;

/** A default fills an absent PATCH field before its handler can preserve the old value. */
function inputDefaultIssue(schema: unknown): PatchSchemaIssue {
  const pending = [schema];
  const seen = new Set<unknown>();
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || current === null || seen.has(current)) continue;
    seen.add(current);
    const def = (current as { _zod?: { def?: unknown } })?._zod?.def as
      | {
          type?: string;
          innerType?: unknown;
          in?: unknown;
          out?: unknown;
          getter?: () => unknown;
          shape?: Record<string, unknown> | (() => Record<string, unknown>);
          element?: unknown;
          keyType?: unknown;
          valueType?: unknown;
          options?: unknown[];
          items?: unknown[];
          rest?: unknown;
          left?: unknown;
          right?: unknown;
          catchall?: unknown;
          checks?: unknown;
          transform?: unknown;
          reverseTransform?: unknown;
        }
      | undefined;
    if (def?.type === 'default' || def?.type === 'prefault' || def?.type === 'catch') return { kind: 'default' };
    if (typeof def?.type !== 'string') return { kind: 'uninspectable', schemaKind: 'unknown' };
    const checkIssue = checksIssue({ type: def.type, checks: def.checks });
    if (checkIssue) return checkIssue;
    switch (def.type) {
      case 'optional':
      case 'nullable':
      case 'nullish':
      case 'readonly':
        pending.push(def.innerType);
        break;
      case 'lazy':
        try {
          pending.push(def.getter?.());
        } catch {
          return { kind: 'uninspectable', schemaKind: 'lazy' };
        }
        break;
      case 'object': {
        try {
          const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
          if (!shape || typeof shape !== 'object') return { kind: 'uninspectable', schemaKind: 'object' };
          pending.push(...Object.values(shape), def.catchall);
        } catch {
          return { kind: 'uninspectable', schemaKind: 'object' };
        }
        break;
      }
      case 'array':
        pending.push(def.element);
        break;
      case 'record':
      case 'map':
        pending.push(def.keyType, def.valueType);
        break;
      case 'set':
        pending.push(def.valueType);
        break;
      case 'union':
        if (!Array.isArray(def.options)) return { kind: 'uninspectable', schemaKind: 'union' };
        pending.push(...def.options);
        break;
      case 'tuple':
        if (!Array.isArray(def.items)) return { kind: 'uninspectable', schemaKind: 'tuple' };
        pending.push(...def.items, def.rest);
        break;
      case 'intersection':
        pending.push(def.left, def.right);
        break;
      case 'pipe':
        if (def.transform !== undefined || def.reverseTransform !== undefined) {
          return { kind: 'uninspectable', schemaKind: 'pipe transform' };
        }
        pending.push(def.in, def.out);
        break;
      // These kinds cannot contain another schema that can apply a default.
      case 'string':
      case 'number':
      case 'boolean':
      case 'bigint':
      case 'date':
      case 'symbol':
      case 'undefined':
      case 'null':
      case 'any':
      case 'unknown':
      case 'never':
      case 'void':
      case 'literal':
      case 'enum':
      case 'file':
      case 'template_literal':
      case 'function':
        break;
      default:
        return { kind: 'uninspectable', schemaKind: def.type };
    }
  }
  return null;
}

/** A check that can change the parsed value, judged on one node; its children are walked elsewhere. */
function checksIssue(def: { type: string; checks?: unknown }): PatchSchemaIssue {
  if (def.checks === undefined) return null;
  if (!Array.isArray(def.checks)) return { kind: 'uninspectable', schemaKind: `${def.type} checks` };
  for (const check of def.checks) {
    const checkDef = (check as { _zod?: { def?: unknown }; def?: unknown })?._zod?.def ??
      (check as { def?: unknown })?.def;
    const checkKind = (checkDef as { check?: unknown; type?: unknown } | undefined)?.check ??
      (checkDef as { type?: unknown } | undefined)?.type;
    // A named string normalizer rewrites only a string the caller supplied, so it
    // cannot give an omitted field a value.
    if (checkKind === 'overwrite' && def.type === 'string' && isStringNormalizer(checkDef)) continue;
    // Zod check classes are extensible. Permit only known validation checks;
    // overwrite and future check kinds could change the parsed value.
    if (typeof checkKind !== 'string' || !PATCH_VALUE_PRESERVING_CHECKS.has(checkKind)) {
      return { kind: 'uninspectable', schemaKind: typeof checkKind === 'string' ? checkKind : `${def.type} check` };
    }
  }
  return null;
}

/**
 * The input object itself: a plain object, so its fields are the body, and nothing on it
 * that can rewrite the parsed body as a whole.
 */
function inputRootIssue(input: unknown): PatchSchemaIssue {
  if (input === undefined) return null;
  const def = (input as { _zod?: { def?: unknown } })?._zod?.def as
    | { type?: unknown; checks?: unknown; catchall?: unknown }
    | undefined;
  if (typeof def?.type !== 'string') return { kind: 'uninspectable', schemaKind: 'unknown' };
  if (def.type !== 'object') return { kind: 'uninspectable', schemaKind: def.type };
  return checksIssue({ type: def.type, checks: def.checks }) ?? inputDefaultIssue(def.catchall);
}

const PATCH_VALUE_PRESERVING_CHECKS = new Set([
  'min_length',
  'max_length',
  'length_equals',
  'string_format',
  'greater_than',
  'less_than',
  'number_format',
  'number_multiple_of',
  'bigint_format',
  'date_minimum',
  'date_maximum',
  'mime_type',
  'size',
  'property',
  'custom',
]);

let stringNormalizerSources: Set<string> | undefined;

/**
 * Zod builds `.trim()`, `.toLowerCase()`, `.toUpperCase()` and `.normalize()` as overwrite
 * checks with a fresh closure each time, so they are recognized by their source text, read
 * from the same Zod this package loads. A custom `.overwrite()` is arbitrary code and does
 * not match, even on a string.
 */
function isStringNormalizer(checkDef: unknown): boolean {
  const tx = (checkDef as { tx?: unknown } | undefined)?.tx;
  if (typeof tx !== 'function') return false;
  stringNormalizerSources ??= new Set(
    [z.string().trim(), z.string().toLowerCase(), z.string().toUpperCase(), z.string().normalize()].map(
      (schema) => String((schema._zod.def.checks?.[0]?._zod.def as { tx?: unknown } | undefined)?.tx),
    ),
  );
  return stringNormalizerSources.has(Function.prototype.toString.call(tx));
}

/** Check the effective HTTP method, both on local operations and bound engine routes. */
/**
 * A join must not take the caller's own address (K-61).
 *
 * Sharing finds people by the address they joined with, so a join that stores what it is
 * given lets one person claim an address and receive what was shared with it. The kernel
 * cannot see this for itself: a vertical's table holds any string. So it is refused here,
 * where `check_model`, `substrat push` and every test load the model, and it arrives with
 * the release that gives an operation `ctx.verifiedEmail`, so an upgrade brings the remedy
 * with the refusal and a vertical on its old pins is not stopped mid-hotfix.
 *
 * Names and one field, deliberately: `customer/register` taking `email` is staff recording
 * somebody else, and only the operation's own name says this address is the caller's.
 */
function assertJoinTakesNoAddress(operations: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(operations)) {
    if (!/\/(join|sign-?up)$/.test(name)) continue;
    const shape = (value as { input?: z.ZodObject<z.ZodRawShape> }).input?.shape ?? {};
    if (!('email' in shape)) continue;
    throw new Error(
      `model: '${name}' takes the caller's own address as input, so anyone can claim an address ` +
        'and receive what was shared with it; drop `email` and read `ctx.verifiedEmail`, or if ' +
        'the address is somebody else\'s, name the operation for what it does',
    );
  }
}

/**
 * A declared MCP hint describes a write, and never makes one look safer than its method says.
 *
 * A client decides from the hints whether to ask before it runs a tool: one hinted destructive is
 * the kind it may confirm first, one hinted read-only the kind it may run without asking. MCP
 * mandates neither, so the hints are all the server can say. So `destructive` or `idempotent` on
 * a `GET` is refused (a read is read-only, and the protocol gives both hints meaning only beside a
 * write), and so is `destructive: false` on a `DELETE`, which would take away the hint the method
 * earns. The other direction is the
 * reason the hints exist: a `POST` that retracts or archives says `destructive: true`.
 */
function assertMcpHintsFitTheMethod(operations: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(operations)) {
    const op = value as { http?: { method?: string }; mcp?: unknown };
    const mcp = op.mcp as { destructive?: unknown; idempotent?: unknown; readOnly?: unknown } | false | undefined;
    if (!mcp || (mcp.destructive === undefined && mcp.idempotent === undefined && mcp.readOnly === undefined)) continue;
    // A client reads each as a boolean, so `destructive: 'true'` from untyped code would be no caution at all.
    for (const hint of ['destructive', 'idempotent', 'readOnly'] as const) {
      if (mcp[hint] !== undefined && typeof mcp[hint] !== 'boolean') {
        throw new Error(`model: '${name}' declares \`mcp.${hint}\` as ${JSON.stringify(mcp[hint])}; it is true or false`);
      }
    }
    // No `http` here: an engine's operation, judged when a vertical binds its route
    // (`defineEngineRoutes`).
    const method = op.http?.method;
    if (mcp.readOnly === true) {
      const refusal =
        mcp.destructive === true
          ? 'declares `mcp.destructive: true` beside `mcp.readOnly: true`, which contradict each other'
          : method === 'DELETE'
            ? 'is served as DELETE, which removes, and declares `mcp.readOnly: true`'
            : method === 'GET'
              ? 'is served as GET, which is already read-only, and declares `mcp.readOnly: true`'
              : undefined;
      if (refusal) throw new Error(`model: '${name}' ${refusal}; drop one of them`);
    }
    if (method === 'GET') {
      throw new Error(
        `model: '${name}' is served as GET, which is read-only, and declares \`mcp.${mcp.destructive !== undefined ? 'destructive' : mcp.idempotent !== undefined ? 'idempotent' : 'readOnly'}\`, ` +
          'which describes a write; drop it, or serve the operation with the method of the write it does',
      );
    }
    if (method === 'DELETE' && mcp.destructive === false) {
      throw new Error(
        `model: '${name}' is served as DELETE and declares \`mcp.destructive: false\`, which would tell a client it may ` +
          'run it without asking; drop it, or serve the operation with another method if it removes nothing',
      );
    }
  }
}

/** `query: true` (D-90) beside something that says the operation changes data contradicts itself. */
function assertQueriesOnlyRead(operations: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(operations)) {
    const op = value as { query?: unknown; emits?: unknown; http?: { method?: string } };
    if (op.query === undefined) continue;
    const method = op.http?.method;
    const why =
      op.query !== true
        ? `declares \`query: ${JSON.stringify(op.query)}\`, and only \`true\` means anything; leave the line out`
        : op.emits !== undefined
          ? 'declares `query: true` and `emits`, which announces a change; drop one of the two'
          : method !== undefined && method !== 'GET' && method !== 'POST'
            ? `declares \`query: true\` and is served as ${method}, which makes a change; drop one of the two`
            : undefined;
    if (why !== undefined) throw new Error(`model: '${name}' ${why}`);
  }
}

/** `waits` (D-90) names a job, on an operation that may change data: a process is a change. */
function assertWaitsOnAChange(operations: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(operations)) {
    const op = value as { waits?: { job?: unknown }; query?: unknown; paged?: unknown; http?: { method?: string } };
    if (op.waits === undefined) continue;
    const job = op.waits?.job;
    const why =
      typeof job !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(job)
        ? 'declares `waits` without a `job` naming a declared job (a lower-case slug)'
        : op.query !== undefined
          ? 'declares `waits` and `query: true`, which says it only reads; drop one of the two'
          : op.http?.method === 'GET'
            ? 'declares `waits` and is served as GET, which only reads; serve it with the method of the change it starts'
            : op.paged !== undefined
              ? 'declares `waits` and `paged`, which makes it a list read; drop one of the two'
              : undefined;
    if (why !== undefined) throw new Error(`model: '${name}' ${why}`);
  }
}

/**
 * An entity-narrowed check reads ONE id, so the input carries that id once.
 *
 * `permission: { entity, idFrom }` says which input field names the entity the caller is checked
 * on, and every check reads that field: a derived handler's, an authored handler's
 * `ctx.check(perm, ref)`, the host's in front of a trashed entity, and the conformance pair that
 * holds a handler to the declaration. Nothing tied what the operation then READ to it. One of five
 * CRM-shaped builds in a builder eval (#3017) declared two derived lists as
 *
 * ```ts
 * derive: 'list',
 * permission: { key: 'deal:access', entity: 'deal', idFrom: 'dealId' },
 * input: z.object({ dealId: z.string(), deal_id: z.string().optional() }),
 * paged: { over: { entity: 'dealHistory', filterable: ['deal_id'] } },
 * http: { method: 'GET', path: '/deals/{dealId}/history' },
 * ```
 *
 * The derived plan took `deal_id` as a second filter on the same link column, the caller's value
 * last, so the page checked the deal its path named and filtered by the one the query named: a rep
 * allowed deal A read any deal B's history with `GET /deals/A/history?deal_id=B`, through REST,
 * `/api/invoke` and MCP alike. An authored handler reading `input.deal_id ?? input.dealId` has the
 * same hole. The conformance pair passes either way, because it fills the field `idFrom` names and
 * never the optional one beside it. Without the second field there is nothing to send: the host's
 * parse drops an undeclared `deal_id`, and a derived page filters only by declared inputs.
 *
 * So a second field naming the same id is refused. Names are compared as spellings, case and `_`/`-`
 * ignored, because that is how the duplicate arrives: a field other than `idFrom` that equals it, or
 * equals `<entity>Id`, under that comparison. Every input a derived page or create could map onto
 * the parent's link column is one of those spellings. A second id with a different name
 * (`intoListId` on a merge, `targetDealId`) is untouched: it names a second entity on purpose, the
 * conformance kit drives it as a `coEntities` entry, and the handler checks the caller on it too.
 * With `entityFrom` there is no one entity name, so only the spellings of `idFrom` itself are
 * refused.
 *
 * ## Why a bare `id` is not refused
 *
 * Beside a different `idFrom`, `id` is the child row's id in the nested-route shape — the check on
 * the list (`listId`), the item addressed by `id` (`/lists/{listId}/items/{id}`). That is a
 * different entity's id, which the handler must still confirm sits under the checked one, and its
 * name alone cannot tell it from a second spelling of the checked id. A rule that refuses correct
 * code gets routed around, so `id` passes. `deal_id` beside `id` as the `idFrom` is refused: that
 * spelling says which entity it names.
 *
 * Load time for the reasons `assertListsArePaged` gives: it reaches every module that declares
 * operations, and fires in every build, test and dev server.
 */
function assertOneIdPerCheckedEntity(operations: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(operations)) {
    const op = value as {
      permission?: { entity?: unknown; idFrom?: unknown };
      input?: z.ZodObject<z.ZodRawShape>;
      http?: { path?: unknown };
    };
    const permission = typeof op.permission === 'object' && op.permission !== null ? op.permission : {};
    const { entity, idFrom } = permission;
    if (typeof idFrom !== 'string') continue;
    const spellings = new Set([idSpelling(idFrom)]);
    if (typeof entity === 'string') spellings.add(`${idSpelling(entity)}id`);
    const twins = Object.keys(op.input?.shape ?? {}).filter(
      (field) => field !== idFrom && spellings.has(idSpelling(field)),
    );
    if (twins.length === 0) continue;
    const named = twins.map((field) => `\`${field}\``).join(' and ');
    const what = typeof entity === 'string' ? `the '${entity}'` : 'the entity';
    const path = typeof op.http?.path === 'string' ? op.http.path : undefined;
    const inPath =
      path === undefined
        ? ''
        : path.includes(`{${idFrom}}`)
          ? `, which the path already names (\`${path}\`)`
          : `, named in the path as \`{${idFrom}}\``;
    throw new Error(
      `model: '${name}' checks ${what} named by \`${idFrom}\`, and its input also takes ${named} — ` +
        'a second field naming the same id. Whatever reads that one (a derived page filters by it) reads ' +
        'an entity the caller was never checked on, so a caller allowed one reads any other by sending ' +
        'its id there.\n' +
        `  Remedy: take the id once, as \`${idFrom}\`${inPath}; drop ${named}. A second entity of ` +
        `the same kind on purpose (a merge target) is named for its role — \`target${idFrom.charAt(0).toUpperCase()}` +
        `${idFrom.slice(1)}\` — and checked in the handler too.`,
    );
  }
}

/** `deal_id`, `dealId`, `Deal-ID` → `dealid`: the spellings of one id name compare equal. */
function idSpelling(name: string): string {
  return name.toLowerCase().replace(/[_-]/g, '');
}

function assertPatchInputs(operations: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(operations)) {
    const op = value as {
      http?: { method?: string; path?: string };
      input?: z.ZodObject<z.ZodRawShape>;
      patchException?: unknown;
    };
    const reason = op.patchException;
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim() === '')) {
      throw new Error(`model: '${name}' declares patchException without a reason`);
    }
    if (op.http?.method !== 'PATCH' || reason !== undefined) continue;
    const rootIssue = inputRootIssue(op.input);
    if (rootIssue !== null) {
      const offence = rootIssue.kind === 'default'
        ? 'has a default'
        : `uses an uninspectable Zod schema kind '${rootIssue.schemaKind}'`;
      throw new Error(
        `model: '${name}' routes as PATCH, but its input object ${offence}; ` +
          'route it as PUT, drop the hook that rewrites the body, or declare patchException with a reason',
      );
    }
    const pathFields = new Set(Array.from((op.http.path ?? '').matchAll(/\{([^}]+)\}/g), (match) => match[1]));
    for (const [field, schema] of Object.entries(op.input?.shape ?? {})) {
      if (pathFields.has(field)) continue;
      const issue = inputDefaultIssue(schema);
      const offence = issue?.kind === 'default'
        ? 'has a default'
        : issue?.kind === 'uninspectable'
          ? `uses an uninspectable Zod schema kind '${issue.schemaKind}'`
          : !isOptionalSchema(schema)
            ? 'is required'
            : null;
      if (offence !== null) {
        throw new Error(
          `model: '${name}' routes as PATCH, but body field '${field}' ${offence}; ` +
            'route it as PUT, make the field optional without a default, or declare patchException with a reason',
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Handlers the platform derives, and the exception that writes one by hand (#1773).
// ---------------------------------------------------------------------------


/** The keys of the operations whose handler the platform writes. */
export type DerivedKeys<Ops> = {
  [K in keyof Ops]: Ops[K] extends { derive: DerivedKind } ? K : never;
}[keyof Ops];

/** The event a derived write emits, read off the operation's own `emits`. */
export interface DerivedEmit {
  readonly type: string;
  readonly schemaVersion: number;
  readonly piiClass: 'none' | 'pseudonymous' | 'direct';
  /** The OUTPUT field carrying the data subject, for a classified event. */
  readonly subjectId?: string;
  /** The OUTPUT fields the payload carries, in declared order. */
  readonly payload: readonly string[];
}

/**
 * The parent a check narrowed to it names (#2157): the row that must exist, and the link column
 * the input's id fills or filters.
 */
export interface DerivedParent {
  readonly entity: string;
  readonly table: string;
  readonly primaryKey: string;
  /** The input field carrying the parent's id. */
  readonly idFrom: string;
  /** The link column, `<parent>_id`. */
  readonly column: string;
}

/** A column a derived write stamps, and with what (#2157) — see `EntityDef.stamps`. */
export interface DerivedStamp {
  readonly column: string;
  readonly kind: StampKind;
}

/**
 * Everything a derived handler needs, resolved from the declaration once, at module load. The
 * kernel builds the handler from this and nothing else, so the handler cannot read a field the
 * declaration did not name.
 */
export type DerivationPlan = {
  readonly entity: string;
  readonly table: string;
  /** The single primary-key column. */
  readonly primaryKey: string;
  /** Every declared column, in declared order — what a derived read names instead of `*`. */
  readonly columns: readonly string[];
  /** The leading check: a scope key, or narrowed to `entity` by the id in input field `idFrom`. */
  readonly permission: { readonly key: string; readonly entity?: string; readonly idFrom?: string };
} & (
  | { readonly kind: 'get'; readonly idFrom: string }
  | {
      readonly kind: 'list';
      /** input field → the column it filters, the parent's id field included. */
      readonly filters: readonly { readonly field: string; readonly column: string }[];
      readonly total: boolean;
      /** The first page also answers the stream position (K-75). */
      readonly position?: boolean;
      /** The parent the check narrows to, which must exist — absent for a scope-wide page. */
      readonly parent?: DerivedParent;
      /** The input field that picks the view of an archivable entity (#119), when declared. */
      readonly viewFrom?: string;
    }
  | {
      readonly kind: 'update';
      readonly idFrom: string;
      /** input field → the column it writes. */
      readonly fields: readonly { readonly field: string; readonly column: string }[];
      /** The updated pair, when declared (#2166): written with every write. */
      readonly stamps: readonly DerivedStamp[];
      readonly emit: DerivedEmit;
    }
  | { readonly kind: 'delete'; readonly idFrom: string; readonly emit: DerivedEmit }
  | {
      readonly kind: 'create';
      /** The parent the check narrows to: it must exist, fills its link column and is linked to. */
      readonly parent?: DerivedParent;
      /** input field → the column it fills. A field the caller left out is `NULL`. */
      readonly values: readonly { readonly field: string; readonly column: string }[];
      /** Every stamp: each is written on insert. */
      readonly stamps: readonly DerivedStamp[];
      /** The natural key's columns — a row already holding them is the answer. Empty for none. */
      readonly key: readonly string[];
      readonly emit: DerivedEmit;
    }
  | { readonly kind: EntityMoveKind; readonly idFrom: string }
  | {
      readonly kind: 'trashed';
      /** input field → the column it filters. */
      readonly filters: readonly { readonly field: string; readonly column: string }[];
    }
);


/**
 * Every derived declaration's plan, keyed by the declaration object itself. Keyed per operation
 * rather than per map so a module that spreads its operations into a larger map still reaches
 * them, and module-private so nothing but `defineOperations` can say what a handler does.
 */
const DERIVATION_PLANS = new WeakMap<object, DerivationPlan>();

/**
 * The plan `defineOperations` recorded for a `derive` declaration — `undefined` for anything else,
 * including a declaration that never passed through `defineOperations`.
 */
export function derivationPlanOf(operation: object): DerivationPlan | undefined {
  return DERIVATION_PLANS.get(operation);
}

type DeclarationRead = {
  input?: z.ZodObject<z.ZodRawShape>;
  inputOptional?: unknown;
  output?: unknown;
  http?: { method?: string };
  permission?: unknown;
  narrows?: unknown;
  emits?: {
    entity?: unknown;
    entityIdFrom?: unknown;
    type?: unknown;
    schemaVersion?: unknown;
    piiClass?: unknown;
    subjectId?: unknown;
    payload?: readonly string[];
  };
  paged?: { over?: { entity?: unknown; filterable?: readonly string[] }; total?: unknown; position?: unknown };
  concurrency?: { over?: unknown; idFrom?: unknown };
  gates?: unknown;
  trashed?: unknown;
  patchException?: unknown;
  derive?: unknown;
  authored?: unknown;
};

/** The column kinds a derived write binds as they arrive: a JSON or boolean column needs encoding. */
const DERIVED_WRITE_KINDS = new Set(['string', 'number', 'literal']);

/** This module's entity whose `fields` the output IS, by identity — a projection is not the row. */
function entityOfOutput(output: unknown, entities: Record<string, EntityDef>): string | undefined {
  return Object.keys(entities).find((name) => entities[name]?.fields === output);
}

/** The plan fields every shape shares, read off the entity. */
type PlanHead = Pick<DerivationPlan, 'entity' | 'table' | 'primaryKey' | 'columns'>;

/** The entity's definition and the plan's shared head, or the clause the entity fails. */
function derivableEntity(
  entityName: string,
  entities: Record<string, EntityDef>,
): { def: EntityDef; head: PlanHead } | string {
  const def = entities[entityName];
  if (!def) return `'${entityName}' is not this module's entity — a composed module's table is that module's to read`;
  const primaryKey = primaryKeyOf(entityName, def);
  if (primaryKey.length !== 1) return `'${entityName}' has a composite primary key, so no one id addresses a row`;
  return {
    def,
    head: { entity: entityName, table: def.table, primaryKey: primaryKey[0] as string, columns: Object.keys(def.fields.shape) },
  };
}

/** The leading check, read back: a scope key, `{ key, entity, idFrom }`, or the clause it fails. */
function plainPermission(
  permission: unknown,
): { key: string; entity?: string; idFrom?: string } | string {
  if (typeof permission === 'string') return { key: permission };
  const p = permission as { key?: unknown; entity?: unknown; idFrom?: unknown } | undefined;
  if (typeof p?.key === 'string' && typeof p.entity === 'string' && typeof p.idFrom === 'string') {
    return { key: p.key, entity: p.entity, idFrom: p.idFrom };
  }
  return 'its permission is resolved, carried in a ref, or narrowed per row — the derived check is a scope key or `{ key, entity, idFrom }`';
}

function emitOf(decl: DeclarationRead): DerivedEmit {
  const e = decl.emits ?? {};
  return {
    type: e.type as string,
    schemaVersion: e.schemaVersion as number,
    piiClass: e.piiClass as DerivedEmit['piiClass'],
    ...(typeof e.subjectId === 'string' ? { subjectId: e.subjectId } : {}),
    payload: [...(e.payload ?? [])],
  };
}

/** The input's fields, split by whether a caller may omit them. */
function inputFields(decl: DeclarationRead): { required: string[]; optional: string[] } {
  const required: string[] = [];
  const optional: string[] = [];
  for (const [field, schema] of Object.entries(decl.input?.shape ?? {})) {
    (isOptionalSchema(schema) ? optional : required).push(field);
  }
  return { required, optional };
}

/** Clauses every derived shape shares: no per-row walk, no per-field projection, no bin access. */
function commonClause(decl: DeclarationRead, kind: DerivedKind): string | null {
  // The bin page's per-row check is `ctx.pageTrashed`'s own, so its `narrows` is part of its shape.
  if (decl.narrows !== undefined && kind !== 'trashed') {
    return 'it narrows per row (`narrows`), which is a walk the handler composes';
  }
  if (decl.gates !== undefined) return 'it gates fields (`gates`), a projection the handler applies';
  if (decl.inputOptional !== undefined) return 'it declares `inputOptional`';
  const reachesBin =
    (kind === 'delete' && decl.trashed === 'purges') || (kind === 'restore' && decl.trashed === 'admits');
  if (decl.trashed !== undefined && !reachesBin) {
    return `it declares \`trashed: '${String(decl.trashed)}'\` — reaching the bin is authored`;
  }
  return null;
}

function getPlan(decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string {
  if (decl.paged !== undefined) return 'it is paged — a page is a `list`';
  if (decl.emits !== undefined) return 'it emits, and a read announces nothing';
  // An invoke-only operation that emits nothing may still write — a silent transition reads the
  // same from here — so a `get` is one the declaration itself SERVES as a read.
  if (decl.http?.method !== 'GET') return 'it is not served as GET, the method that says it only reads';
  const name = entityOfOutput(decl.output, entities);
  if (name === undefined) return "its output is not one of this module's entities' own `fields`";
  const base = derivableEntity(name, entities);
  if (typeof base === 'string') return base;
  const { required, optional } = inputFields(decl);
  if (required.length !== 1 || optional.length !== 0) return 'its input is not the id alone';
  const idFrom = required[0] as string;
  const permission = plainPermission(decl.permission);
  if (typeof permission === 'string') return permission;
  if (permission.entity !== undefined && (permission.entity !== name || permission.idFrom !== idFrom)) {
    return `its check narrows to '${permission.entity}' by '${String(permission.idFrom)}', not to the row it reads`;
  }
  if (permission.entity === undefined && base.def.trash !== undefined) {
    return `'${name}' declares \`trash\`, and only a check narrowed to the row lets the host refuse a binned one`;
  }
  return { kind: 'get', ...base.head, permission, idFrom };
}

/** The column kinds a derived filter binds as they arrive — a boolean filter over a 0/1 column needs encoding. */
const DERIVED_FILTER_KINDS = new Set(['string', 'number', 'literal', 'enum']);

/** A derived page binds the input value as the filter, so the two must be the same kind. */
function filterTypeIssue(decl: DeclarationRead, field: string, column: string, entity: EntityDef): string | null {
  const columnKind = baseDefOf(entity.fields.shape[column])?.type;
  if (!columnKind || !DERIVED_FILTER_KINDS.has(columnKind)) {
    return `filter column '${column}' is not a string, number or enum column`;
  }
  if (baseDefOf(decl.input?.shape[field])?.type !== columnKind) {
    return `input field '${field}' is not the same type as filter column '${column}', so the handler maps it`;
  }
  return null;
}

/** One optional input as a declared filter of the page, or the clause it fails. */
function optionalFilterOf(
  decl: DeclarationRead,
  field: string,
  filterable: ReadonlySet<string>,
  entity: EntityDef,
): { field: string; column: string } | string {
  const column = snakeCaseField(field);
  if (!filterable.has(column)) return `input field '${field}' is not a declared \`filterable\` column`;
  if (inputDefaultIssue(decl.input?.shape[field]) !== null) return `input field '${field}' has a default`;
  return filterTypeIssue(decl, field, column, entity) ?? { field, column };
}

function listPlan(decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string {
  const over = decl.paged?.over;
  if (over === undefined) return 'it is not a kernel-composed page (`paged.over`)';
  // A page is a read, matched as exactly as a `get`: a paged command that emits, or one served
  // as anything but GET, writes as well as reads, and its handler is its own.
  if (decl.emits !== undefined) return 'it emits, and a read announces nothing';
  if (decl.http?.method !== 'GET') return 'it is not served as GET, the method that says it only reads';
  const name = over.entity as string;
  if (decl.output !== entities[name]?.fields) return `its output is not '${name}'s own \`fields\``;
  const base = derivableEntity(name, entities);
  if (typeof base === 'string') return base;
  const permission = plainPermission(decl.permission);
  if (typeof permission === 'string') return permission;
  const filterable = new Set(over.filterable ?? []);
  const filters: { field: string; column: string }[] = [];
  const { required, optional } = inputFields(decl);
  let parent: DerivedParent | undefined;
  if (permission.entity !== undefined) {
    const target = parentTarget(name, base.def, permission, entities, 'filters');
    if (typeof target === 'string') return target;
    parent = target;
    const { idFrom, column } = target;
    if (!required.includes(idFrom) || !filterable.has(column)) {
      return `the parent's id '${idFrom}' is not a required input filtering the declared \`filterable\` column '${column}'`;
    }
    const issue = filterTypeIssue(decl, idFrom, column, base.def);
    if (issue) return issue;
    filters.push({ field: idFrom, column });
  }
  for (const field of required) {
    if (field !== permission.idFrom) return `input field '${field}' is required, and only the parent's id may be`;
  }
  let viewFrom: string | undefined;
  for (const field of optional) {
    if (field === VIEW_FIELD && base.def.archive !== undefined) {
      const issue = viewIssue(decl.input?.shape[field], filterable);
      if (issue) return issue;
      viewFrom = field;
      continue;
    }
    // A second field over the link column would let a caller pass the check on one parent and
    // page another's rows: the check reads the parent's id, the filter would read this one.
    if (snakeCaseField(field) === parent?.column) {
      return `input field '${field}' filters the link column '${parent.column}' as well as the parent's id '${parent.idFrom}', so the page could be another ${parent.entity}'s than the one checked`;
    }
    const filter = optionalFilterOf(decl, field, filterable, base.def);
    if (typeof filter === 'string') return filter;
    filters.push(filter);
  }
  return {
    kind: 'list',
    ...base.head,
    permission,
    filters,
    total: decl.paged?.total === true,
    ...(decl.paged?.position === true ? { position: true } : {}),
    ...(parent ? { parent } : {}),
    ...(viewFrom !== undefined ? { viewFrom } : {}),
  };
}

/**
 * The parent a check narrows to, for a page of its children or a child created under it (#2157).
 * The input's id must fill the LINK column `<parent>_id` — a filter or a value on any other column
 * passes the check on one row and reads or writes another.
 */
function parentTarget(
  name: string,
  def: EntityDef,
  permission: { key: string; entity?: string; idFrom?: string },
  entities: Record<string, EntityDef>,
  verb: 'filters' | 'fills',
): DerivedParent | string {
  const parent = permission.entity as string;
  if (!(def.parents ?? []).includes(parent)) return `its check narrows to '${parent}', which is not a parent of '${name}'`;
  const idFrom = permission.idFrom as string;
  const column = snakeCaseField(idFrom);
  const link = `${snakeCaseField(parent)}_id`;
  if (column !== link) {
    return `the parent's id '${idFrom}' ${verb} column '${column}', which is not the link to '${parent}' ('${link}')`;
  }
  const base = derivableEntity(parent, entities);
  if (typeof base === 'string') return base;
  return { entity: parent, table: base.head.table, primaryKey: base.head.primaryKey, idFrom, column };
}

/** The input field a derived page of an archivable entity reads its view from (#119). */
const VIEW_FIELD = 'view';
/** The views `ctx.page` serves; the bin is its own read (`trashed`). */
const PAGE_VIEWS = entityStateName.exclude(['trashed']).options;

/** Why `view` cannot be passed to `ctx.page` as it arrives, or `null`. */
function viewIssue(schema: unknown, filterable: ReadonlySet<string>): string | null {
  if (filterable.has(VIEW_FIELD)) {
    return `'${VIEW_FIELD}' is both the archive view and a declared \`filterable\` column, so the input means two things`;
  }
  if (inputDefaultIssue(schema) !== null) return `input field '${VIEW_FIELD}' has a default`;
  const base = baseDefOf(schema) as { type?: string; entries?: Record<string, unknown> } | undefined;
  const values = base?.type === 'enum' ? Object.values(base.entries ?? {}).map(String).sort() : [];
  if (values.join() !== [...PAGE_VIEWS].sort().join()) {
    return `input field '${VIEW_FIELD}' is not \`z.enum(['active', 'archived'])\`, the views a page serves`;
  }
  return null;
}

/** The clauses a derived write shares: narrowed to the row it writes, announcing it, by that row's id. */
function writeTarget(
  decl: DeclarationRead,
  entities: Record<string, EntityDef>,
):
  | {
      name: string;
      base: Exclude<ReturnType<typeof derivableEntity>, string>;
      idFrom: string;
      permission: { key: string; entity: string; idFrom: string };
    }
  | string {
  const permission = plainPermission(decl.permission);
  if (typeof permission === 'string') return permission;
  if (permission.entity === undefined) return 'its check is scope-wide, and a derived write is narrowed to the row it writes';
  const name = permission.entity;
  const base = derivableEntity(name, entities);
  if (typeof base === 'string') return base;
  if (decl.emits?.entity !== name) return `it does not emit about '${name}', the row it writes`;
  if (decl.emits.entityIdFrom !== base.head.primaryKey) {
    return `its event takes its subject from '${String(decl.emits.entityIdFrom)}', not the row's id '${base.head.primaryKey}'`;
  }
  const idFrom = permission.idFrom as string;
  return { name, base, idFrom, permission: { key: permission.key, entity: name, idFrom } };
}

function updatePlan(decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string {
  if (decl.http?.method !== 'PATCH') return 'it is not served as PATCH, the method whose absent fields stay untouched';
  if (decl.patchException !== undefined) return 'it declares `patchException`, so its body is not a field bag';
  if (decl.paged !== undefined) return 'it is paged';
  const target = writeTarget(decl, entities);
  if (typeof target === 'string') return target;
  const { name, base, idFrom } = target;
  if (decl.output !== base.def.fields) return `its output is not '${name}'s own \`fields\``;
  if (decl.concurrency?.over !== name || decl.concurrency.idFrom !== idFrom) {
    return `it declares no \`concurrency: { over: '${name}', idFrom: '${idFrom}' }\`, and a field bag without one loses updates`;
  }
  const { required, optional } = inputFields(decl);
  if (required.length !== 1 || required[0] !== idFrom) return `its input requires more than the id '${idFrom}'`;
  if (optional.length === 0) return 'its input has no field to write';
  const columnShape = base.def.fields.shape;
  const stamps = stampsOf(name, base.def);
  const fields: { field: string; column: string }[] = [];
  for (const field of optional) {
    const target = writableColumn(decl, field, name, base.head.primaryKey, columnShape, stamps, UPDATE_WORDS);
    if (typeof target === 'string') return target;
    const { column, columnSchema, fieldSchema } = target;
    if (acceptsNull(fieldSchema) && !acceptsNull(columnSchema)) {
      return `body field '${field}' accepts null, and column '${column}' cannot be cleared`;
    }
    fields.push({ field, column });
  }
  return {
    kind: 'update',
    ...base.head,
    permission: target.permission,
    idFrom,
    fields,
    stamps: stampList(stamps).filter(({ kind }) => isUpdatedStamp(kind)),
    emit: emitOf(decl),
  };
}

/** How a derived write's refusals name the field and the two columns it may not fill. */
interface WriteWords {
  readonly field: string;
  readonly onId: string;
  readonly onEnum: string;
}
const UPDATE_WORDS: WriteWords = {
  field: 'body field',
  onId: "would rewrite the row's id",
  onEnum: 'a change of state is a lifecycle edge with its own operation',
};
const CREATE_WORDS: WriteWords = {
  field: 'input field',
  onId: "would set the row's id, which a create mints",
  onEnum: "a row's first state is its lifecycle's, and authored",
};

/**
 * The column one input field of a derived write fills, by its snake_case name — or the clause it
 * fails: no such column, the id, a stamp, an enum, a kind the write cannot bind as it arrives, or
 * a field of another type. Whether it may be empty is the caller's rule.
 */
function writableColumn(
  decl: DeclarationRead,
  field: string,
  name: string,
  primaryKey: string,
  columnShape: z.ZodRawShape,
  stamps: Readonly<Record<string, StampKind>>,
  words: WriteWords,
): { column: string; columnSchema: unknown; fieldSchema: unknown } | string {
  const column = snakeCaseField(field);
  const columnSchema = columnShape[column];
  if (columnSchema === undefined) return `${words.field} '${field}' is not a column of '${name}'`;
  if (column === primaryKey) return `${words.field} '${field}' ${words.onId}`;
  if (stamps[column] !== undefined) return `${words.field} '${field}' writes '${column}', which is stamped`;
  const fieldSchema = decl.input?.shape[field];
  const kind = baseDefOf(columnSchema)?.type;
  if (kind === 'enum') return `column '${column}' is an enum — ${words.onEnum}`;
  if (!kind || !DERIVED_WRITE_KINDS.has(kind)) return `column '${column}' is not a string or number column`;
  if (baseDefOf(fieldSchema)?.type !== kind) return `${words.field} '${field}' is not the same type as column '${column}'`;
  return { column, columnSchema, fieldSchema };
}

/** The declared stamps, in declared order. */
function stampList(stamps: Readonly<Record<string, StampKind>>): DerivedStamp[] {
  return Object.entries(stamps).map(([column, kind]) => ({ column, kind }));
}

function deletePlan(decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string {
  if (decl.http?.method !== 'DELETE') return 'it is not served as DELETE, the method that says it removes the row';
  if (decl.paged !== undefined) return 'it is paged';
  const target = writeTarget(decl, entities);
  if (typeof target === 'string') return target;
  const { name, base, idFrom } = target;
  const outputKeys = Object.keys((decl.output as z.ZodObject<z.ZodRawShape> | undefined)?.shape ?? {}).sort();
  if (outputKeys.join() !== 'deleted,id') return 'its output is not `{ id, deleted }`';
  const { required, optional } = inputFields(decl);
  if (required.length !== 1 || required[0] !== idFrom || optional.length !== 0) return `its input is not the id '${idFrom}' alone`;
  const children = Object.keys(entities).filter((child) => (entities[child]?.parents ?? []).includes(name));
  if (children.length > 0) {
    return `${children.map((c) => `'${c}'`).join(', ')} declare${children.length === 1 ? 's' : ''} '${name}' as parent, so a delete would orphan them — a cascade is authored`;
  }
  return { kind: 'delete', ...base.head, permission: target.permission, idFrom, emit: emitOf(decl) };
}

/** A column a row may leave empty — what a derived create writes when no source names it. */
const columnMayBeNull = (schema: unknown): boolean => acceptsNull(schema) || isOptionalSchema(schema);

function createPlan(decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string {
  if (decl.http?.method !== 'POST') return 'it is not served as POST, the method that says it adds a row';
  if (decl.paged !== undefined) return 'it is paged';
  if (decl.concurrency !== undefined) return 'it declares `concurrency`, and a row that does not exist yet has no version';
  const name = decl.emits?.entity;
  if (typeof name !== 'string') return 'it emits nothing, and a create announces the row it adds';
  const base = derivableEntity(name, entities);
  if (typeof base === 'string') return base;
  const { primaryKey } = base.head;
  if (decl.output !== base.def.fields) return `its output is not '${name}'s own \`fields\``;
  if (decl.emits?.entityIdFrom !== primaryKey) {
    return `its event takes its subject from '${String(decl.emits?.entityIdFrom)}', not the row's id '${primaryKey}'`;
  }
  const columnShape = base.def.fields.shape;
  if (baseDefOf(columnShape[primaryKey])?.type !== 'string') {
    return `'${name}'s id '${primaryKey}' is not a string column, so a minted id cannot fill it`;
  }
  const permission = plainPermission(decl.permission);
  if (typeof permission === 'string') return permission;
  const { required, optional } = inputFields(decl);
  let parent: DerivedParent | undefined;
  if (permission.entity !== undefined) {
    const target = parentTarget(name, base.def, permission, entities, 'fills');
    if (typeof target === 'string') return target;
    if (!required.includes(target.idFrom)) return `the parent's id '${target.idFrom}' is not a required input`;
    if (baseDefOf(decl.input?.shape[target.idFrom])?.type !== baseDefOf(columnShape[target.column])?.type) {
      return `input field '${target.idFrom}' is not the same type as link column '${target.column}'`;
    }
    parent = target;
  }
  const stamps = stampsOf(name, base.def);
  // Every input field fills the column of its name — an input the row does not hold is one the
  // handler does something else with.
  const values: { field: string; column: string }[] = [];
  for (const field of [...required, ...optional]) {
    if (field === parent?.idFrom) continue;
    if (snakeCaseField(field) === parent?.column) return `input field '${field}' writes the link column '${parent.column}'`;
    const target = writableColumn(decl, field, name, primaryKey, columnShape, stamps, CREATE_WORDS);
    if (typeof target === 'string') return target;
    const { column, columnSchema, fieldSchema } = target;
    if ((optional.includes(field) || acceptsNull(fieldSchema)) && !columnMayBeNull(columnSchema)) {
      return `input field '${field}' may be absent or null, and column '${column}' cannot be empty`;
    }
    values.push({ field, column });
  }
  const filled = new Set([primaryKey, ...(parent ? [parent.column] : []), ...Object.keys(stamps), ...values.map((v) => v.column)]);
  for (const column of Object.keys(columnShape)) {
    if (!filled.has(column) && !columnMayBeNull(columnShape[column])) {
      return `column '${column}' is filled by nothing the model names — no input, stamp or parent link — and cannot be empty`;
    }
  }
  const key = [...(base.def.key ?? [])];
  const fromInput = new Set([...(parent ? [parent.column] : []), ...values.map((v) => v.column)]);
  for (const column of key) {
    if (!fromInput.has(column)) return `its natural key column '${column}' is not filled from the input, so no existing row can be matched by it`;
  }
  // A replay answers the row already holding the key. The check passed on the parent the caller
  // named, so the key must pin that parent too, or the lookup answers another parent's row.
  if (parent && key.length > 0 && !key.includes(parent.column)) {
    return `its natural key does not include the link to '${parent.entity}' ('${parent.column}'), so a replay could answer another ${parent.entity}'s row`;
  }
  // A replay would also answer a row the kernel hides (#119, K-45): a binned one to a caller who
  // may not see the bin, or an archived one the active view leaves out — and skipping hidden rows
  // only moves the clash to the insert. What re-creating one means is the vertical's to decide.
  const hides = [base.def.trash ? '`trash`' : null, base.def.archive ? '`archive`' : null].filter(Boolean);
  if (key.length > 0 && hides.length > 0) {
    return `'${name}' declares ${hides.join(' and ')} and a natural key, so a replay could answer a row the kernel hides — whether re-creating one restores it, unarchives it or refuses is the app's call, so its handler is written by hand`;
  }
  return {
    kind: 'create',
    ...base.head,
    permission,
    ...(parent ? { parent } : {}),
    values,
    stamps: stampList(stamps),
    key,
    emit: emitOf(decl),
  };
}

/** The derived kinds that are one kernel move (#119, K-45), and which declaration gates each. */
const MOVE_GATE = {
  archive: 'archive',
  unarchive: 'archive',
  trash: 'trash',
  restore: 'trash',
} as const satisfies Record<string, 'archive' | 'trash'>;
type EntityMoveKind = keyof typeof MOVE_GATE;

/**
 * One kernel move: a POST of the id alone, narrowed to that row under the key the entity declares
 * for it, answering `entityStateOutput` and declaring no event, since the kernel emits the move.
 */
function movePlan(kind: EntityMoveKind) {
  return (decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string => {
    if (decl.http?.method !== 'POST') return 'it is not served as POST, the method a move of state is';
    if (decl.paged !== undefined) return 'it is paged';
    if (decl.emits !== undefined) return 'it declares `emits`, and the kernel announces the move itself';
    if (decl.output !== entityStateOutput) return 'its output is not `entityStateOutput`';
    const permission = plainPermission(decl.permission);
    if (typeof permission === 'string') return permission;
    if (permission.entity === undefined) return 'its check is scope-wide, and a move is checked on the row it moves';
    const name = permission.entity;
    const base = derivableEntity(name, entities);
    if (typeof base === 'string') return base;
    const gate = MOVE_GATE[kind];
    const declared = base.def[gate]?.permission;
    if (declared === undefined) return `'${name}' declares no \`${gate}\``;
    if (permission.key !== declared) {
      return `its check is '${permission.key}', not the key '${name}' declares for its ${gate}, '${declared}'`;
    }
    const idFrom = permission.idFrom as string;
    const { required, optional } = inputFields(decl);
    if (required.length !== 1 || required[0] !== idFrom || optional.length !== 0) return `its input is not the id '${idFrom}' alone`;
    if (kind === 'restore' && decl.trashed !== 'admits') {
      return "it does not declare `trashed: 'admits'`, and a restore is the move that reaches a binned row";
    }
    return { kind, ...base.head, permission: { key: declared, entity: name, idFrom }, idFrom };
  };
}

/** The bin: `ctx.pageTrashed` over an entity that declares `trash`, which checks its key per row. */
function trashedPlan(decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string {
  const over = decl.paged?.over;
  if (over === undefined) return 'it is not a kernel-composed page (`paged.over`)';
  if (decl.emits !== undefined) return 'it emits, and a read announces nothing';
  if (decl.http?.method !== 'GET') return 'it is not served as GET, the method that says it only reads';
  if (decl.paged?.total !== undefined) return 'it asks for a total, and a page of the bin carries none';
  if (decl.paged?.position !== undefined) return 'it asks for the stream position, and a page of the bin carries none';
  const name = over.entity as string;
  if (decl.output !== entities[name]?.fields) return `its output is not '${name}'s own \`fields\``;
  const base = derivableEntity(name, entities);
  if (typeof base === 'string') return base;
  const key = base.def.trash?.permission;
  if (key === undefined) return `'${name}' declares no \`trash\``;
  // `ctx.pageTrashed` checks the trash key on every row: a leading check on top would deny the
  // person whose key is narrowed to the rows they binned, and say nothing the walk does not.
  if (decl.permission !== undefined) return 'it declares a leading check, and the bin is checked row by row';
  // `unchecked` says the operation checks nothing, which a bin walked under its key is not.
  const narrows = decl.narrows as { checks?: readonly unknown[]; unchecked?: unknown } | undefined;
  if (narrows?.unchecked !== undefined || narrows?.checks?.length !== 1 || narrows.checks[0] !== key) {
    return `it does not declare \`narrows\` checking exactly '${key}', the key the bin is walked under`;
  }
  const filterable = new Set(over.filterable ?? []);
  const filters: { field: string; column: string }[] = [];
  const { required, optional } = inputFields(decl);
  if (required.length !== 0) return `input field '${required[0]}' is required, and a page of the bin takes filters only`;
  for (const field of optional) {
    const filter = optionalFilterOf(decl, field, filterable, base.def);
    if (typeof filter === 'string') return filter;
    filters.push(filter);
  }
  return { kind: 'trashed', ...base.head, permission: { key }, filters };
}

const PLANNERS: Record<DerivedKind, typeof getPlan> = {
  get: getPlan,
  list: listPlan,
  update: updatePlan,
  delete: deletePlan,
  create: createPlan,
  archive: movePlan('archive'),
  unarchive: movePlan('unarchive'),
  trash: movePlan('trash'),
  restore: movePlan('restore'),
  trashed: trashedPlan,
};

/** The plan for one shape, or the clause the declaration fails — the shared clauses first. */
function planFor(kind: DerivedKind, decl: DeclarationRead, entities: Record<string, EntityDef>): DerivationPlan | string {
  return commonClause(decl, kind) ?? PLANNERS[kind](decl, entities);
}

/**
 * The shape the platform could derive this operation's handler as, read off its declaration and
 * the module's entities alone — `undefined` when it matches none of `DerivedKind`. Pure: this
 * classifies, and `defineOperations` is what refuses. The first shape that matches is answered:
 * a `get` is served as GET and not paged, a `list` is paged, an `update` is a PATCH that emits, a
 * `delete` is a DELETE answering `{ id, deleted }`, a `create` is a POST that emits. The moves are
 * the exception (`derivedKindsOf`).
 */
export function derivationOf(decl: object, entities: Record<string, EntityDef>): DerivationPlan | undefined {
  for (const kind of DERIVED_KINDS) {
    const plan = planFor(kind, decl as DeclarationRead, entities);
    if (typeof plan !== 'string') return plan;
  }
  return undefined;
}

/**
 * Every shape a declaration matches. One, except for a move (#119): archive and unarchive declare
 * the same shape, so a hand-written one is named as both and `derive` says which it is.
 */
function derivedKindsOf(decl: DeclarationRead, entities: Record<string, EntityDef>): DerivedKind[] {
  return DERIVED_KINDS.filter((kind) => typeof planFor(kind, decl, entities) !== 'string');
}

/**
 * A handler the platform could write is either written by it or excused, by name (#1773).
 *
 * Runs at module load, beside the PATCH and paged gates, and for their reason: it fires in every
 * build, test, dev server and `lint:model --check`, so it cannot be true only of the modules a
 * tool knew about. A derivable operation declaring neither `derive` nor `authored` is refused;
 * so are a `derive` whose shape does not match (with the clause that fails), an `authored` on
 * an operation nothing could derive, and the two together.
 */
function assertHandlersDeclared(operations: Record<string, unknown>, entities: Record<string, EntityDef>): void {
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as DeclarationRead;
    const { derive, authored } = decl;
    if (derive !== undefined && authored !== undefined) {
      throw new Error(
        `model: '${name}' declares both \`derive\` and \`authored\` — a handler is written by the platform or by you, not both.\n` +
          '  Remedy: keep `derive` and delete the handler, or keep `authored` and drop `derive`.',
      );
    }
    if (authored !== undefined && (typeof authored !== 'string' || authored.trim() === '')) {
      throw new Error(
        `model: '${name}' declares \`authored\` without a reason.\n` +
          '  Remedy: say what the derived handler would get wrong here, or declare `derive` and delete the handler.',
      );
    }
    if (derive !== undefined) {
      if (!(DERIVED_KINDS as readonly unknown[]).includes(derive)) {
        throw new Error(
          `model: '${name}' declares \`derive: '${String(derive)}'\` — the derivable shapes are ${DERIVED_KINDS.join(', ')}.\n` +
            '  Remedy: declare one of them, or drop `derive` and write the handler.',
        );
      }
      const plan = planFor(derive as DerivedKind, decl, entities);
      if (typeof plan === 'string') {
        throw new Error(
          `model: '${name}' declares \`derive: '${String(derive)}'\`, but ${plan}.\n` +
            '  Remedy: make the declaration the shape it derives, or drop `derive` and write the handler.',
        );
      }
      DERIVATION_PLANS.set(op as object, plan);
      continue;
    }
    const plan = derivationOf(decl, entities);
    if (plan === undefined) {
      if (authored !== undefined) {
        // The one way into this an agent was led (the paged remedy offered `sortKey` beside `over`):
        // a handler-composed page reads as needing `authored`, and is the one page that cannot.
        const sortKeyed = (decl as { paged?: { sortKey?: unknown } }).paged?.sortKey !== undefined;
        throw new Error(
          `model: '${name}' declares \`authored\`, but nothing about it is derivable — it matches none of ` +
            `${DERIVED_KINDS.join(', ')}, so every handler for it is authored already.\n` +
            (sortKeyed
              ? '  A `paged: { sortKey }` page is composed by its handler, so it is hand-written by construction.\n' +
                "  Remedy: remove `authored` — or, for a list of one entity's own rows (its own fields out, its " +
                'declared filters in), declare ' +
                "`paged: { over: { entity, … } }` with `derive: 'list'` and delete the handler."
              : '  Remedy: remove `authored`.'),
        );
      }
      continue;
    }
    if (authored !== undefined) continue;
    const kinds = derivedKindsOf(decl, entities);
    const named = kinds.map((k) => `\`${k}\``).join(' or ');
    const derives = kinds.map((k) => `\`derive: '${k}'\``).join(' or ');
    throw new Error(
      `model: '${name}' is derivable from the model as ${named} over '${plan.entity}', and declares neither ` +
        '`derive` nor `authored`.\n' +
        `  A hand-written ${plan.kind} restates its declaration, and each restatement drifts (#1773).\n` +
        `  Remedy: declare ${derives} and delete its handler, or declare ` +
        `\`authored: '<why the derived ${plan.kind} is wrong here>'\`.`,
    );
  }
}

/**
 * The concurrency each operation declares, for the host (#129).
 *
 * Handed over as `operations.concurrency`, beside the inputs, and read the same way — the adapter
 * compares versions from this map rather than each handler being trusted to. Same
 * argument as the parse: one place that cannot be forgotten beats a rule every
 * new operation has to remember.
 */
export function operationConcurrencyOf(
  operations: Readonly<Record<string, object>>,
): Record<string, { entity: string; idFrom: string }> {
  const out: Record<string, { entity: string; idFrom: string }> = {};
  for (const [name, op] of Object.entries(operations)) {
    const decl = (op as { concurrency?: { over?: unknown; idFrom?: unknown } }).concurrency;
    if (typeof decl?.over !== 'string' || typeof decl.idFrom !== 'string') continue;
    out[name] = { entity: decl.over, idFrom: decl.idFrom };
  }
  return out;
}

/**
 * What an operation declares it checks, copied as plain data (#2384): its leading `permission`
 * (a scope-wide key, or `{ key, … }` saying what it narrows to) or its `narrows` walk —
 * `unchecked: true` with its reason for an operation that checks nothing by declaration.
 *
 * A read contract, not an internal: the permission checkpoint and other tools read it off
 * `BoundOperations.checks`, so it evolves additively only — a field may be added, never renamed,
 * retyped or removed.
 */
export type OperationCheck =
  | {
      readonly permission:
        | string
        | {
            readonly key: string;
            readonly entity?: string;
            readonly entityFrom?: string;
            readonly idFrom?: string;
            readonly resolved?: string;
            readonly refFrom?: string;
          };
    }
  | { readonly narrows: { readonly reason: string; readonly checks: readonly string[]; readonly unchecked?: true } };

/**
 * name → the check each operation declares, for the permission checkpoint (#2384).
 *
 * The binder carries it beside the handlers so `PERMISSIONS.md` can say which key each operation
 * checks from the same declaration the host parses with. Only strings are copied, so the map is
 * data a tool can read without the schemas. An operation declaring neither shape is absent: what
 * it checks is not declared, and the reader must say so rather than guess.
 */
export function operationChecksOf(operations: Readonly<Record<string, object>>): Record<string, OperationCheck> {
  const str = (v: unknown): v is string => typeof v === 'string';
  const out: Record<string, OperationCheck> = {};
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as { permission?: unknown; narrows?: { reason?: unknown; checks?: unknown; unchecked?: unknown } };
    const p = decl.permission;
    if (str(p)) {
      out[name] = { permission: p };
    } else if (typeof p === 'object' && p !== null && str((p as { key?: unknown }).key)) {
      const q = p as Record<string, unknown>;
      const fields = ['entity', 'entityFrom', 'idFrom', 'resolved', 'refFrom'] as const;
      out[name] = {
        permission: {
          key: q.key as string,
          ...Object.fromEntries(fields.filter((f) => str(q[f])).map((f) => [f, q[f] as string])),
        },
      };
    } else if (decl.narrows && str(decl.narrows.reason)) {
      const checks = Array.isArray(decl.narrows.checks) ? decl.narrows.checks.filter(str) : [];
      out[name] = {
        narrows: { reason: decl.narrows.reason, checks, ...(decl.narrows.unchecked === true ? { unchecked: true as const } : {}) },
      };
    }
  }
  return out;
}

/**
 * The entity an operation addresses by id, as the host reads it (#119).
 *
 * `key` is the operation's DECLARED leading check, which the host evaluates itself before it
 * refuses a trashed entity — so a caller without the key meets the same `forbidden` there that
 * the handler would have given on an active one, and learns nothing about the bin.
 */
export interface OperationTarget {
  readonly entity: string;
  readonly idFrom: string;
  readonly key: string;
  readonly trashed?: 'admits' | 'purges';
}

/**
 * name → the entity each operation addresses by id, for the host (#119).
 *
 * Every operation whose leading check is `{ entity, idFrom }`, whether or not its entity
 * declares `trash` — the host keeps the ones whose entity does. Carried by `operations.inputs`,
 * and required by the host from any module with a trashable entity, so a
 * module cannot leave its binned entities reachable by forgetting the line.
 */
export function operationTargetsOf(
  operations: Readonly<Record<string, object>>,
): Record<string, OperationTarget> {
  const out: Record<string, OperationTarget> = {};
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as { permission?: { key?: unknown; entity?: unknown; idFrom?: unknown }; trashed?: unknown };
    const p = decl.permission;
    if (typeof p !== 'object' || p === null) continue;
    if (typeof p.key !== 'string' || typeof p.entity !== 'string' || typeof p.idFrom !== 'string') continue;
    out[name] = {
      entity: p.entity,
      idFrom: p.idFrom,
      key: p.key,
      ...(decl.trashed === 'admits' || decl.trashed === 'purges' ? { trashed: decl.trashed } : {}),
    };
  }
  return out;
}

/** How often a purge horizon's schedule runs (#119). The horizon is in days; hourly is plenty. */
export const PURGE_CADENCE_MINUTES = 60;

/**
 * The schedules a module's purge horizons run as (#119), derived — spread into the manifest's
 * `schedules` beside any the module writes:
 *
 * ```ts
 * schedules: purgeSchedulesOf(todoOperations, todoEntities),
 * ```
 *
 * One per entity declaring `trash.purgeAfterDays`, running the operation that declares
 * `trashed: 'purges'` for it, holding exactly that operation's key. Being a schedule is what
 * gives the purge everything a schedule already has: the module's system principal and its
 * seated grant (rendered in `PERMISSIONS.md`), the kill switch, the lifecycle hold, the
 * exclusion of preview copies, and a sweeper on a pushed deploy.
 *
 * Refuses a horizon with no purging operation, and a purging operation whose input needs
 * more than the id — the sweep has nothing else to pass it.
 */
export function purgeSchedulesOf(
  operations: Readonly<Record<string, object>>,
  entities: Readonly<Record<string, EntityDef>>,
): { operation: string; cadence: { everyMinutes: number }; permissions: string[]; purge: { entityType: string } }[] {
  const targets = operationTargetsOf(operations);
  const out = [];
  for (const entityType of Object.keys(entities).sort()) {
    const days = entities[entityType]?.trash?.purgeAfterDays;
    if (days === undefined) continue;
    const purging = Object.entries(targets).filter(([, t]) => t.entity === entityType && t.trashed === 'purges');
    if (purging.length !== 1) {
      throw new Error(
        `model: '${entityType}' declares trash.purgeAfterDays but ` +
          (purging.length === 0
            ? "no operation declares `trashed: 'purges'` for it — the horizon has nothing to run.\n" +
              "  Remedy: mark the entity's permanent delete `trashed: 'purges'`."
            : `${purging.map(([n]) => `'${n}'`).join(', ')} all declare \`trashed: 'purges'\` for it — one permanent delete per entity.`),
      );
    }
    const [operation, target] = purging[0]!;
    out.push({
      operation,
      cadence: { everyMinutes: PURGE_CADENCE_MINUTES },
      permissions: [target.key],
      purge: { entityType },
    });
  }
  return out;
}

/**
 * The operations on a trashable entity the HOST cannot refuse on a trashed one (#119), because
 * it cannot see which one they reach. Each keeps its own `ctx.entityState` check. `lint:model`
 * prints them as warnings, so the gap is seen when a vertical is built rather than found in
 * review. Two declared signals name one, and `via` says which:
 *
 * - `'check'` — the check names the entity but not the input field carrying its id: it is
 *   `resolved` in the handler.
 * - `'concurrency'` — the check is not on the entity (a scope-wide key, or another entity), but
 *   `concurrency: { over, idFrom }` says the operation addresses one by an input id (#2161). The
 *   general form of a scope-key read or edit by id; the remedy is usually a check on the row.
 *
 * What it cannot name, and K-45 states: an operation that reaches a trashable entity with
 * neither signal — a `narrows` walk, a `refFrom` check, a node-level key with no concurrency.
 */
export function trashRefusalGapsOf(
  operations: Readonly<Record<string, object>>,
  entities: Readonly<Record<string, EntityDef>>,
): { operation: string; entity: string; via: 'check' | 'concurrency' }[] {
  const targets = operationTargetsOf(operations);
  const out: { operation: string; entity: string; via: 'check' | 'concurrency' }[] = [];
  for (const [name, op] of Object.entries(operations).sort(([a], [b]) => a.localeCompare(b))) {
    // The entity the host already refuses this operation on, if any.
    const target = targets[name]?.entity;
    const decl = op as { permission?: { entity?: unknown }; concurrency?: { over?: unknown } };
    const checked = decl.permission?.entity;
    if (typeof checked === 'string' && checked !== target && entities[checked]?.trash) {
      out.push({ operation: name, entity: checked, via: 'check' });
    }
    const over = decl.concurrency?.over;
    if (typeof over === 'string' && over !== checked && over !== target && entities[over]?.trash) {
      out.push({ operation: name, entity: over, via: 'concurrency' });
    }
  }
  return out;
}

/**
 * `trashed`'s compile-time rule, held at load time too (#119) — an operations object built
 * around the types (a cast, a generated map) must not opt out of a refusal the host cannot
 * then see.
 */
function assertTrashedDeclarations(
  operations: Record<string, unknown>,
  entities: Record<string, EntityDef>,
): void {
  const purges = new Map<string, string>();
  const targets = operationTargetsOf(operations as Record<string, object>);
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as { trashed?: unknown; permission?: unknown; input?: z.ZodObject<z.ZodRawShape> };
    if (decl.trashed === undefined) continue;
    const target = targets[name];
    if ((decl.trashed !== 'admits' && decl.trashed !== 'purges') || !target || !entities[target.entity]?.trash) {
      throw new Error(
        `model: '${name}' declares \`trashed: ${JSON.stringify(decl.trashed)}\` — it is 'admits' or 'purges', ` +
          'and only on an operation whose check is `{ entity, idFrom }` over an entity that declares `trash`',
      );
    }
    if (decl.trashed !== 'purges') continue;
    const other = purges.get(target.entity);
    if (other) {
      throw new Error(`model: '${other}' and '${name}' both declare \`trashed: 'purges'\` for '${target.entity}' — one permanent delete per entity`);
    }
    purges.set(target.entity, name);
    const extra = Object.keys(decl.input?.shape ?? {}).filter((field) => field !== target.idFrom);
    if (extra.length > 0) {
      throw new Error(
        `model: '${name}' declares \`trashed: 'purges'\` but its input also takes ${extra.map((f) => `\`${f}\``).join(', ')} — ` +
          `a purge's input is the id (\`${target.idFrom}\`) and nothing else, optional fields included`,
      );
    }
    if (!isStrictObjectSchema(decl.input)) {
      throw new Error(
        `model: '${name}' declares \`trashed: 'purges'\` but its input is not a strict object — a passthrough or ` +
          'default object would let the call carry, or quietly drop, fields beside the id.\n' +
          `  Remedy: \`input: z.strictObject({ ${target.idFrom}: … })\`.`,
      );
    }
  }
}

/**
 * Whether `schema` is a zod object that REFUSES unknown keys (`z.strictObject`, `.strict()`) —
 * what a `trashed: 'purges'` operation's input must be (#119), so that the parsed input is the id
 * and nothing else: a passthrough object keeps an extra field, and a default one drops it silently.
 */
export function isStrictObjectSchema(schema: unknown): boolean {
  const def = (schema as { _zod?: { def?: { type?: unknown; catchall?: { _zod?: { def?: { type?: unknown } } } } } } | undefined)?._zod?.def;
  return def?.type === 'object' && def.catchall?._zod?.def?.type === 'never';
}

/**
 * The operations that opted OUT of request idempotency (#116).
 *
 * A set of names rather than a map, because there is nothing to configure: the
 * declaration is a refusal, and its only content is which operations made it.
 *
 * Read structurally, like every other extractor here — a module hands the host
 * its plain operations object and the host never sees the declaration's types.
 */
export function operationIdempotencyOptOutsOf(
  operations: Readonly<Record<string, object>>,
): string[] {
  return Object.entries(operations)
    .filter(([, op]) => (op as { idempotency?: unknown }).idempotency === false)
    .map(([name]) => name)
    .sort();
}

/**
 * The operations that declared `impersonation: 'refused'` (#2821) — acts that are only valid
 * when the person makes them. Names only, like the idempotency opt-outs above.
 */
export function operationImpersonationRefusalsOf(
  operations: Readonly<Record<string, object>>,
): string[] {
  return Object.entries(operations)
    .filter(([, op]) => (op as { impersonation?: unknown }).impersonation === 'refused')
    .map(([name]) => name)
    .sort();
}

/**
 * The operations that only read, as declared (D-90): served by `GET`, or saying `query: true`. The
 * host's peer door answers another app's synchronous call for these and no other.
 */
export function operationQueriesOf(operations: Readonly<Record<string, object>>): string[] {
  return Object.entries(operations)
    .filter(([, op]) => {
      const { http, query } = op as { http?: { method?: unknown }; query?: unknown };
      return query === true || http?.method === 'GET';
    })
    .map(([name]) => name)
    .sort();
}

/**
 * The permission keys an operation set actually requires, for the manifest.
 *
 * Read structurally rather than through a `{ permission?: string }` parameter:
 * a `narrows` operation has neither `permission` nor `emits`, and TypeScript's
 * weak-type rule rejects an object sharing no properties with the parameter.
 */
export function permissionsUsedBy(operations: Readonly<Record<string, object>>): string[] {
  const keys = Object.values(operations).flatMap((op) => {
    const permission = (op as { permission?: unknown }).permission;
    if (typeof permission === 'string') return [permission];
    // An entity-narrowed check carries the key in `.key`; it is no less part of
    // this module's permission surface for being narrowed.
    if (permission && typeof permission === 'object') {
      const key = (permission as { key?: unknown }).key;
      if (typeof key === 'string') return [key];
    }
    // A proof walk checks per entity rather than up front, but the keys it
    // evaluates are just as much part of this module's permission surface.
    const checks = (op as { narrows?: { checks?: unknown } }).narrows?.checks;
    return Array.isArray(checks) ? checks.filter((k): k is string => typeof k === 'string') : [];
  });
  return [...new Set(keys)].sort();
}

/** The event types an operation set emits, for `manifest.events.emits`. */
export function eventsEmittedBy(
  operations: Readonly<Record<string, object>>,
): { type: string; schemaVersion: number }[] {
  const seen = new Map<string, number>();
  for (const op of Object.values(operations)) {
    const emits = (op as { emits?: { type?: unknown; schemaVersion?: unknown } }).emits;
    if (typeof emits?.type === 'string' && typeof emits.schemaVersion === 'number') {
      seen.set(emits.type, emits.schemaVersion);
    }
  }
  return [...seen.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, schemaVersion]) => ({ type, schemaVersion }));
}

/**
 * The sender's delivery declarations (#3488, K-74), merged into `manifest.events.emits`: each emitted
 * type the map names carries its `delivery`. `manifestOperations(ops, { …, delivery })` calls it.
 *
 * ```ts
 * delivery: { 'shop.order-paid': { key: { field: 'orderId' }, ttl: { minutes: 60 } } },
 * ```
 *
 * Held at declaration, so a typo is an error at module load rather than an unordered lane:
 * - a type no operation emits is refused;
 * - a `{ field }` key must be in the payload of EVERY operation emitting the type, or some of its
 *   messages would carry no key and slip their lane;
 * - a `{ field }` key must not be the event's `subjectId`: the key is kept beside the message,
 *   where no erasure rewrites it, so it must be an id rather than a person.
 */
export function deliveryDeclaredBy(
  operations: Readonly<Record<string, object>>,
  delivery: Readonly<Record<string, SenderDelivery>>,
): { type: string; schemaVersion: number; delivery?: SenderDelivery }[] {
  const emitters = new Map<string, { name: string; payload: readonly string[]; subjectId?: string }[]>();
  for (const [name, op] of Object.entries(operations)) {
    const emits = (op as { emits?: { type?: unknown; payload?: readonly string[]; subjectId?: unknown } }).emits;
    if (typeof emits?.type !== 'string') continue;
    const list = emitters.get(emits.type) ?? [];
    list.push({
      name,
      payload: emits.payload ?? [],
      ...(typeof emits.subjectId === 'string' ? { subjectId: emits.subjectId } : {}),
    });
    emitters.set(emits.type, list);
  }
  for (const [type, declared] of Object.entries(delivery)) {
    const parsed = senderDelivery.parse(declared);
    const ops = emitters.get(type);
    if (!ops) {
      throw new Error(`deliveryDeclaredBy: '${type}' declares delivery but no operation emits it`);
    }
    const key = parsed.key;
    if (key === undefined || key === 'entity') continue;
    const missing = ops.filter((o) => !o.payload.includes(key.field)).map((o) => o.name);
    if (missing.length) {
      throw new Error(
        `deliveryDeclaredBy: '${type}' is keyed on '${key.field}', which ${missing.join(', ')} ` +
          `${missing.length === 1 ? 'does' : 'do'} not carry in its payload — every message of a keyed type needs its key`,
      );
    }
    const subject = ops.find((o) => o.subjectId === key.field);
    if (subject) {
      throw new Error(
        `deliveryDeclaredBy: '${type}' is keyed on '${key.field}', the subject of ${subject.name} — ` +
          'a key is kept where no erasure rewrites it, so key on an id instead',
      );
    }
  }
  return eventsEmittedBy(operations).map((e) => {
    const d = delivery[e.type];
    return d === undefined ? e : { ...e, delivery: senderDelivery.parse(d) };
  });
}

/**
 * The event types an operation set lets other verticals receive, for
 * `manifest.events.exports` (#1705) — derived from the same `emits` declarations
 * `eventsEmittedBy` reads, so an export and the event it names cannot describe
 * different versions.
 *
 * ```ts
 * exports: eventsExportedBy(ops, { 'crm.customer-created': 'customer:read' }),
 * ```
 *
 * This is where the PII rule is held at declaration: a type is exportable only if
 * EVERY operation declaring it classifies it `piiClass: 'none'`. One operation that
 * emits the same type as `direct` makes the type unexportable, because the export read
 * cannot tell from the type which instance it is holding. It withholds the classified
 * row anyway, and then the export silently delivers less than it promised. Throwing here,
 * at module load, puts the refusal in front of the author instead.
 *
 * Also refused: a type no operation emits (a typo, or an event this module never
 * produces), and a type declared at two schemaVersions (there is no single version
 * to promise).
 */
export function eventsExportedBy(
  operations: Readonly<Record<string, object>>,
  exports: Readonly<Record<string, string>>,
): { type: string; schemaVersion: number; readPermission: string }[] {
  const declared = new Map<string, { versions: Set<number>; classified: string[] }>();
  for (const [name, op] of Object.entries(operations)) {
    const emits = (op as { emits?: { type?: unknown; schemaVersion?: unknown; piiClass?: unknown } }).emits;
    if (typeof emits?.type !== 'string' || typeof emits.schemaVersion !== 'number') continue;
    const seen = declared.get(emits.type) ?? { versions: new Set<number>(), classified: [] };
    seen.versions.add(emits.schemaVersion);
    if (emits.piiClass !== 'none') seen.classified.push(`${name} (${String(emits.piiClass)})`);
    declared.set(emits.type, seen);
  }
  return Object.entries(exports)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([type, readPermission]) => {
      const seen = declared.get(type);
      if (!seen) {
        throw new Error(
          `eventsExportedBy: '${type}' is exported but no operation emits it — ` +
            `an export must name an event this module declares in an operation's \`emits\``,
        );
      }
      if (seen.classified.length > 0) {
        throw new Error(
          `eventsExportedBy: '${type}' cannot be exported — ${seen.classified.join(', ')} ` +
            `classif${seen.classified.length === 1 ? 'ies' : 'y'} it as carrying personal data. ` +
            `Only piiClass 'none' crosses an app boundary (#1705): a shred in this scope cannot ` +
            `reach what another app derived from it. Export a textless event instead, and let ` +
            `the receiving app read the subject's data through a governed call.`,
        );
      }
      if (seen.versions.size > 1) {
        throw new Error(
          `eventsExportedBy: '${type}' is emitted at schemaVersions ${[...seen.versions].sort().join(', ')} — ` +
            `an export promises one version; finish the replace (K-39) before exporting it`,
        );
      }
      return { type, schemaVersion: [...seen.versions][0]!, readPermission };
    });
}

/**
 * Each exported event's payload as JSON Schema (#1705 PR 3, D-22), for `emitModel`'s `exports`:
 *
 * ```ts
 * const exported = eventsExportedBy(ops, { 'crm.customer-created': 'customer:read' });
 * export const crmModel = emitModel(crmEntities, { exports: exportedEventSchemasOf(ops, exported) });
 * ```
 *
 * The payload is what `emits.payload` declares: those fields of the operation's `output`. That
 * is the promise another vertical parses against, so it goes into the checked-in model, where
 * `lint:export-schemas` compares it with the base branch's. An operation that declares no
 * `payload` promises an empty object.
 *
 * Refused, at module load:
 * - an export no operation emits (`eventsExportedBy` refuses it too, and this is its backstop);
 * - a payload drawn from an output that is not an object, which has no fields to pick;
 * - two operations emitting one exported type with DIFFERENT payload schemas. A consumer
 *   receives both under one (type, version), so the version would promise two shapes.
 */
export function exportedEventSchemasOf(
  operations: Readonly<Record<string, object>>,
  exports: readonly { type: string; schemaVersion: number; readPermission: string }[],
): ({ type: string } & EmittedExport)[] {
  return exports.map((e) => {
    const payload = payloadOfEmittedType('exportedEventSchemasOf', operations, e.type, 'exported (type, schemaVersion)');
    if (payload === null) {
      throw new Error(`exportedEventSchemasOf: '${e.type}' is exported but no operation emits it`);
    }
    return { type: e.type, schemaVersion: e.schemaVersion, readPermission: e.readPermission, payload };
  });
}

/**
 * The one payload schema the operations emitting `type` declare, or null when none emits it. Two
 * operations emitting it with different payloads are refused: a receiver gets both under one type.
 */
function payloadOfEmittedType(
  caller: string,
  operations: Readonly<Record<string, object>>,
  type: string,
  promise: string,
): Record<string, unknown> | null {
  let payload: Record<string, unknown> | null = null;
  let first = '';
  for (const [name, op] of Object.entries(operations)) {
    const emits = (op as { emits?: { type?: unknown } }).emits;
    if (emits?.type !== type) continue;
    const schema = emittedPayloadSchema(caller, name, op);
    if (payload === null) {
      payload = schema;
      first = name;
    } else if (JSON.stringify(payload) !== JSON.stringify(schema)) {
      throw new Error(
        `${caller}: '${type}' is emitted by ${first} and ${name} with different payloads — one ${promise} promises one shape`,
      );
    }
  }
  return payload;
}

/** A contract's members with the shapes the app writes: a definition, or what a use relies on. */
export interface ContractMembersDeclaration {
  readonly operations?: Readonly<Record<string, { readonly input: z.ZodType; readonly output: z.ZodType }>>;
  readonly events?: Readonly<Record<string, { readonly payload: z.ZodType }>>;
  readonly entities?: Readonly<Record<string, ContractEntityDeclaration>>;
}

/**
 * An entity other apps keep copies of (K-75), as a definition states it: the field that identifies it,
 * the row of the list a copy starts from, and the payload of each kind of event. An event's envelope
 * already names the entity and its place in that entity's stream.
 */
export interface ContractEntityDeclaration {
  readonly identity: string;
  readonly row: z.ZodObject;
  readonly events?: Partial<Readonly<Record<ContractEntityEvent, { readonly payload: z.ZodType }>>>;
}

/**
 * A use's members. An entity's copy has to follow what the offering app removes, so the use says it
 * handles both: a merge (`merged` ends the entity, `absorbed` is the one that stays), and an erasure.
 * No event carries an erasure to another app: one about a person is withheld, erased or not, so the copy
 * reads the entity again when an event of it did not arrive. An install of a use that does not say so is
 * refused (`contractEntityFits`).
 */
export interface ContractUseDeclaration extends Omit<ContractMembersDeclaration, 'entities'> {
  readonly entities?: Readonly<Record<string, ContractEntityDeclaration & { readonly handles: { readonly merge: true; readonly erasure: true } }>>;
  /**
   * D-89 Q3: whom a call through this use is made as. `'app'`, the default, is this app itself.
   * `'person'` is the person signed in to this app, within the keys of the offer's operations and
   * what that person holds there: it stands where the offering app's `delegations` entry naming
   * this one would. PERMISSIONS.md renders it, and so does the offering app's permission diff.
   */
  readonly as?: 'app' | 'person';
  /**
   * D-89 Q3: whether what reaches this app through the use keeps the fields the offer marks as a
   * person's data. `false`, the default, has them withheld. Rendered beside `as`.
   */
  readonly personalData?: boolean;
  /**
   * D-89 (owner decision 2026-12-17): the app runs without an install offering this contract. An install
   * is not refused for it: it binds where exactly one live install fits, and is otherwise left unbound
   * until one is chosen on the peers panel. A plugin's use is never optional.
   */
  readonly optional?: true;
}

/**
 * An offered entity: the app's own name for it, the list a copy starts from (an operation declaring
 * `paged.position`, callable with no input but the page), and the event types of each kind.
 */
export interface ContractEntityOfferDeclaration<O extends string = string> {
  readonly entity: string;
  readonly list: O;
  readonly events: Readonly<Record<'created' | 'changed' | 'deleted', string | readonly string[]>> &
    Partial<Readonly<Record<'merged' | 'absorbed', string | readonly string[]>>>;
}

/**
 * An offer: for each member, the declared operation that serves it, or the event type an operation
 * emits for it. The shapes are taken from those declarations, never written a second time.
 */
export interface ContractOfferDeclaration<O extends string = string> {
  readonly operations?: Readonly<Record<string, O>>;
  /**
   * D-89 (row 14 step 3-3): per operation member, the output fields that are a person's data, which a
   * bound install whose use does not receive personal data is answered without. Those of the entity
   * the operation is about (its `erasable` and `outsideText` fields) are found without being named;
   * name the rest here. The platform's people contract (`identity.person@1`) takes none: its answer is
   * what the platform keeps about a person anyway (K-63).
   */
  readonly personal?: Readonly<Record<string, readonly string[]>>;
  readonly events?: Readonly<Record<string, string>>;
  readonly entities?: Readonly<Record<string, ContractEntityOfferDeclaration<O>>>;
}

/** What an app declares about contracts (app-contracts.md §3–§4): every list keyed by contract name. */
export interface AppContractsDeclaration<O extends string = string> {
  /** The contracts this app defines, each under `@<its own slug>/<name>@<major>`. */
  readonly contracts?: Readonly<Record<string, ContractMembersDeclaration>>;
  readonly offers?: Readonly<Record<string, ContractOfferDeclaration<O>>>;
  readonly uses?: Readonly<Record<string, ContractUseDeclaration>>;
  /** C8: this app is a plugin. Its host is the one app its uses bind to, so it uses at least one contract. */
  readonly plugin?: true;
}

/**
 * An app's contracts as `model.json` carries them (app-contracts.md §3–§4, D-84, D-89), for
 * `emitModel`'s `appContracts`:
 *
 * ```ts
 * export const notesModel = emitModel(notesEntities, {
 *   operations: notesOperations,
 *   appContracts: appContractsOf(notesOperations, {
 *     plugin: true,
 *     uses: { 'identity.person@1': { operations: { resolve: { input: personResolveInput, output: personResolveOutput } } } },
 *   }),
 * });
 * ```
 *
 * Each schema is rendered as the side it stands for: what a party accepts as Zod's `input`, what it
 * produces as Zod's `output`. So an offer's operation input and a use's operation output are
 * `input`, and the rest `output`: a field with a default is optional to the side that parses it.
 * Names are written in their canonical spelling (`identity.person@1` is
 * `@substrat/identity.person@1`), and every list and member is sorted.
 *
 * Refused, at module load, so `lint:model --check` goes red too:
 * - a name that is not `@<owner>/<name>@<major>`, or two spellings of one contract in one list;
 * - a contract with no member;
 * - an offer naming an operation the app does not declare, or an event type no operation emits;
 * - a schema outside the comparable subset of §4, with the keyword that takes it out;
 * - a plugin that uses no contract;
 * - an offered entity (K-75) whose copies could not be kept right: see `offeredEntity`. It is judged
 *   against the app's own entities, so an app that offers one passes them.
 */
export function appContractsOf<O extends Readonly<Record<string, object>>>(
  operations: O,
  declared: AppContractsDeclaration<keyof O & string>,
  entities: Readonly<Record<string, EntityDef>> = {},
): EmittedAppContracts {
  const problem = pluginWithoutUse(declared);
  if (problem) throw new Error(`appContractsOf: ${problem}`);
  const contracts = contractList('defines', declared.contracts, (c, m) => writtenMembers(c, m, 'defines'));
  const offers = contractList('offers', declared.offers, (c, m) => offeredMembers(c, m, operations, entities));
  // D-89 Q3: the defaults are not written, so a model that declares neither is the model it was.
  const uses = contractList('uses', declared.uses, (c, m) => ({
    ...writtenMembers(c, m, 'uses'),
    ...(m.as === 'person' ? { as: 'person' as const } : {}),
    ...(m.personalData === true ? { personalData: true as const } : {}),
    ...(m.optional === true ? { optional: true as const } : {}),
  }));
  return {
    ...(contracts ? { contracts } : {}),
    ...(offers ? { offers } : {}),
    ...(uses ? { uses } : {}),
    ...(declared.plugin ? { plugin: true as const } : {}),
  };
}

function contractList<D extends { readonly operations?: object; readonly events?: object; readonly entities?: object }, E>(
  role: 'defines' | 'offers' | 'uses',
  declared: Readonly<Record<string, D>> | undefined,
  render: (contract: string, members: D) => E,
): Record<string, E> | undefined {
  const entries = Object.entries(declared ?? {});
  if (entries.length === 0) return undefined;
  const canonical = new Map<string, D>();
  for (const [text, members] of entries) {
    const name = parseContractName(text);
    if (!name) throw new Error(`appContractsOf: ${role} '${text}', which is not a contract name — write @<owner>/<name>@<major>`);
    if (canonical.has(name.canonical)) throw new Error(`appContractsOf: ${role} ${name.canonical} twice`);
    if ([members.operations, members.events, members.entities].every((m) => Object.keys(m ?? {}).length === 0)) {
      throw new Error(`appContractsOf: ${role} ${name.canonical} with no operation, event or entity`);
    }
    canonical.set(name.canonical, members);
  }
  return Object.fromEntries([...canonical.keys()].sort().map((c) => [c, render(c, canonical.get(c)!)]));
}

/** One schema of a contract as JSON Schema, refused when it leaves the comparable subset. */
function contractSchemaOf(where: string, schema: z.ZodType, io: 'input' | 'output'): Record<string, unknown> {
  return inSubset(where, eventPayloadJsonSchemaOf(schema, io));
}

function inSubset(where: string, schema: Record<string, unknown>): Record<string, unknown> {
  const problem = contractSchemaOutsideSubset(schema);
  if (problem) {
    throw new Error(
      `appContractsOf: ${where} is outside the comparable subset at ${problem.path || '(the schema)'}: ` +
        `'${problem.keyword}' ${problem.reason} (app-contracts §4)`,
    );
  }
  return schema;
}

function sortedRecord<V, E>(record: Readonly<Record<string, V>> | undefined, render: (key: string, value: V) => E) {
  const keys = Object.keys(record ?? {}).sort();
  return keys.length ? Object.fromEntries(keys.map((k) => [k, render(k, record![k]!)])) : undefined;
}

function writtenMembers(contract: string, members: ContractMembersDeclaration | ContractUseDeclaration, role: 'defines' | 'uses'): EmittedContractMembers {
  // A definition stands where the offer does: it accepts the input and produces the output and
  // the payload. A use is the other side of each: it produces the input and accepts the rest.
  const [inputAs, readAs] = role === 'defines' ? (['input', 'output'] as const) : (['output', 'input'] as const);
  const operations = sortedRecord(members.operations, (m, op) => ({
    input: contractSchemaOf(`${role} ${contract} ${m}.input`, op.input, inputAs),
    output: contractSchemaOf(`${role} ${contract} ${m}.output`, op.output, readAs),
  }));
  const events = sortedRecord(members.events, (m, e) => ({
    payload: contractSchemaOf(`${role} ${contract} ${m}.payload`, e.payload, readAs),
  }));
  const entities = sortedRecord<ContractEntityDeclaration & { readonly handles?: object }, NonNullable<EmittedContractMembers['entities']>[string]>(members.entities, (m, e) => {
    const where = `${role} ${contract} ${m}`;
    const row = contractSchemaOf(`${where}.row`, e.row, readAs);
    assertIdentifies(where, row, e.identity);
    return {
      identity: e.identity,
      row,
      events: Object.fromEntries(
        CONTRACT_ENTITY_EVENTS.flatMap((kind) => {
          const event = e.events?.[kind];
          return event ? [[kind, { payload: contractSchemaOf(`${where}.${kind}.payload`, event.payload, readAs) }]] : [];
        }),
      ),
      ...(role === 'uses' ? { handles: (['erasure', 'merge'] as const).filter((h) => (e.handles as Record<string, unknown> | undefined)?.[h] === true) } : {}),
    };
  });
  return { ...(operations ? { operations } : {}), ...(events ? { events } : {}), ...(entities ? { entities } : {}) };
}

/** A copy is keyed by `identity`, so every row carries it as a string. */
function assertIdentifies(where: string, row: Record<string, unknown>, identity: string): void {
  const field = (row.properties as Record<string, { type?: unknown }> | undefined)?.[identity];
  if (field?.type !== 'string' || !((row.required as string[] | undefined) ?? []).includes(identity)) {
    throw new Error(`appContractsOf: ${where} is identified by '${identity}', which is not a required text field of its list's row`);
  }
}

/**
 * An entity offered for copies (K-75), with what a wrong copy would come from refused:
 *
 * - an entity this app does not declare, or one with a composite key, which no event can be about;
 * - an entity that can be archived or trashed. The platform's own events announce those moves, under
 *   one type for every entity, and the list leaves the rows out: a copy started before a move and one
 *   started after it would differ;
 * - a list that hands out no position (`paged.position`), walks another entity, or cannot be called
 *   without input: the reader knows the contract and nothing else of the app;
 * - an event type no operation emits, or one emitted about another entity;
 * - `merged` without `absorbed`, or the other way: one of the two entities' streams would not say it;
 * - a field the entity declares `erasable` or `outsideText`, in the row or in a payload. A person's
 *   name and address come from the platform's own copy of a profile (K-63), which the platform erases.
 */
function offeredEntity(
  where: string,
  declared: ContractEntityOfferDeclaration,
  operations: Readonly<Record<string, object>>,
  entities: Readonly<Record<string, EntityDef>>,
): NonNullable<EmittedContractOffer['entities']>[string] {
  const refuse = (why: string): never => {
    throw new Error(`appContractsOf: ${where} ${why}`);
  };
  const { entity, list } = declared;
  const def = Object.hasOwn(entities, entity) ? entities[entity]! : refuse(`is the entity '${entity}', which is not among the entities passed to appContractsOf`);
  const key = def.primaryKey ?? ['id'];
  if (key.length !== 1) refuse(`is the entity '${entity}', whose key is ${key.join(' + ')}: an event names an entity by one id`);
  if (def.archive || def.trash) refuse(`is the entity '${entity}', which can be ${def.trash ? 'trashed' : 'archived'}: a copy in another app does not hear of that`);

  const withheld = new Set([...(def.erasable ?? []), ...(def.outsideText ?? [])]);
  const carriesNone = (at: string, schema: Record<string, unknown>) => {
    const field = Object.keys((schema.properties as object | undefined) ?? {}).find((f) => withheld.has(f) || withheld.has(snakeCaseField(f)));
    if (field) refuse(`would copy '${field}' to other apps (${at}): ${entity} declares it as personal data or text from outside. Carry the person's id; their name comes from the platform`);
    return schema;
  };

  const op = operations[list] as DeclarationRead & { input?: z.ZodType; output?: z.ZodType };
  if (!op?.output) refuse(`is listed by '${list}', which is not a declared operation`);
  if (op.paged?.position !== true) refuse(`is listed by '${list}', which hands out no position: declare \`paged: { position: true }\`, so a copy can read the events on from there`);
  const over = op.paged?.over?.entity;
  if (over !== undefined && over !== entity) refuse(`is listed by '${list}', which walks '${String(over)}'`);
  const needs = op.input ? ((eventPayloadJsonSchemaOf(op.input, 'input').required as string[] | undefined) ?? []) : [];
  if (needs.length > 0) refuse(`is listed by '${list}', which cannot be called without ${needs.join(', ')}`);
  const row = carriesNone(`the list ${list}`, contractSchemaOf(`${where}.row (${list})`, op.output!, 'output'));
  const fields = Object.keys((row.properties as object | undefined) ?? {});
  const identity = fields.find((f) => f === key[0] || snakeCaseField(f) === key[0]) ?? key[0]!;
  assertIdentifies(where, row, identity);

  if (!declared.events.merged !== !declared.events.absorbed) refuse('declares one half of a merge: `merged` is the event on the entity that goes, `absorbed` the one on the entity that stays');
  const events = Object.fromEntries(
    CONTRACT_ENTITY_EVENTS.flatMap((kind) => {
      const types = [declared.events[kind] ?? []].flat();
      if (types.length === 0) return kind === 'merged' || kind === 'absorbed' ? [] : refuse(`names no '${kind}' event`);
      return [[kind, [...new Set(types)].sort().map((type) => {
        const payload = payloadOfEmittedType('appContractsOf', operations, type, 'offered event') ?? refuse(`is ${kind} by '${type}', which no operation emits`);
        const about = Object.values(operations).map((o) => (o as { emits?: { type?: unknown; entity?: unknown } }).emits).find((e) => e?.type === type && e.entity !== entity);
        if (about) refuse(`is ${kind} by '${type}', an event about '${String(about.entity)}'`);
        return { type, payload: carriesNone(`the event ${type}`, inSubset(`${where}.${kind}.payload (${type})`, payload)) };
      })]];
    }),
  );
  return { entity, identity, list: { operation: list, row }, events };
}

function offeredMembers(
  contract: string,
  members: ContractOfferDeclaration,
  operations: Readonly<Record<string, object>>,
  entities: Readonly<Record<string, EntityDef>>,
): EmittedContractOffer {
  const unserved = Object.keys(members.personal ?? {}).filter((m) => !(m in (members.operations ?? {})));
  if (unserved.length > 0) {
    throw new Error(`appContractsOf: offers ${contract} names personal fields of ${unserved.join(', ')}, which it serves by no operation`);
  }
  const ops = sortedRecord(members.operations, (m, name) => {
    const op = operations[name] as { input?: z.ZodType; output?: z.ZodType } | undefined;
    if (!op?.output) {
      throw new Error(`appContractsOf: offers ${contract} ${m} as '${name}', which is not a declared operation`);
    }
    const output = contractSchemaOf(`offers ${contract} ${m}.output (${name})`, op.output, 'output');
    const personal = personalFieldsOf(`offers ${contract} ${m} (${name})`, contract, op, output, members.personal?.[m] ?? [], entities);
    return {
      operation: name,
      input: contractSchemaOf(`offers ${contract} ${m}.input (${name})`, op.input ?? z.object({}), 'input'),
      output,
      ...(personal.length ? { personal } : {}),
    };
  });
  const events = sortedRecord(members.events, (m, type) => {
    const payload = payloadOfEmittedType('appContractsOf', operations, type, 'offered event');
    if (payload === null) {
      throw new Error(`appContractsOf: offers ${contract} ${m} as '${type}', which no operation emits`);
    }
    return { type, payload: inSubset(`offers ${contract} ${m}.payload (${type})`, payload) };
  });
  const copied = sortedRecord(members.entities, (m, e) => offeredEntity(`offers ${contract} ${m}, which`, e, operations, entities));
  return { ...(ops ? { operations: ops } : {}), ...(events ? { events } : {}), ...(copied ? { entities: copied } : {}) };
}

/**
 * D-89 (row 14 step 3-3): the output fields of an offered operation that are a person's data: the
 * entity it is about (`emits.entity`, else its narrowed permission's, else the entity its page walks)
 * declares them `erasable` or `outsideText`, or the offer names them. A named field the output does not
 * carry is refused, since withholding it would withhold nothing. The platform's people contract takes
 * none, and naming one on it is refused.
 */
function personalFieldsOf(
  where: string,
  contract: string,
  op: object,
  output: Record<string, unknown>,
  named: readonly string[],
  entities: Readonly<Record<string, EntityDef>>,
): string[] {
  const fields = Object.keys((output.properties as Record<string, unknown> | undefined) ?? {});
  const missing = named.filter((f) => !fields.includes(f));
  if (missing.length > 0) throw new Error(`appContractsOf: ${where} names personal field(s) ${missing.join(', ')}, which its output does not carry`);
  if (contract === `@substrat/${IDENTITY_PERSON_CONTRACT}`) {
    if (named.length > 0) throw new Error(`appContractsOf: ${where}: the people contract withholds nothing (K-63), so it names no personal field`);
    return [];
  }
  const decl = op as { emits?: { entity?: unknown }; permission?: { entity?: unknown }; paged?: { over?: { entity?: unknown } } };
  const about = decl.emits?.entity ?? decl.permission?.entity ?? decl.paged?.over?.entity;
  const def = typeof about === 'string' ? entities[about] : undefined;
  // An entity names its columns in snake_case and an output often spells them in camelCase
  // (`display_name`, `displayName`): either spelling is the column, as `offeredEntity` reads it.
  const withheld = new Set([...(def?.erasable ?? []), ...(def?.outsideText ?? [])]);
  const derived = fields.filter((f) => withheld.has(f) || withheld.has(snakeCaseField(f)));
  return [...new Set([...derived, ...named])].sort();
}

/**
 * The payload one operation's `emits` declares, as JSON Schema: those fields of its `output`, or an
 * empty object when it names none. The ONE conversion behind both `exportedEventSchemasOf` (the
 * exported payloads in `model.json`) and `eventPayloadSchemasOf` (every payload in `asyncapi.json`,
 * #3651), so the two artifacts cannot state one event's payload differently.
 */
function emittedPayloadSchema(caller: string, name: string, op: object): Record<string, unknown> {
  const emits = (op as { emits?: { type?: unknown; payload?: readonly string[] } }).emits;
  const output = (op as { output?: unknown }).output;
  const keys = [...(emits?.payload ?? [])];
  let picked: z.ZodType;
  if (keys.length === 0) picked = z.object({});
  else if (output instanceof z.ZodObject) {
    picked = output.pick(Object.fromEntries(keys.map((k) => [k, true])) as Record<string, true>);
  } else {
    throw new Error(`${caller}: ${name} emits '${String(emits?.type)}' with a payload drawn from an output that is not an object`);
  }
  return eventPayloadJsonSchemaOf(picked);
}

/**
 * One event payload's Zod schema as the JSON Schema the generated artifacts carry: draft 2020-12, the
 * parsed (`output`) side, `$schema` dropped. `emittedPayloadSchema` converts an operation's `emits`
 * with it, and the kernel's `declaredPayloadsOf` converts a payload a module states for an event it
 * emits from code (`ModuleRegistration.emittedPayloads`, #3367) with it too, so every payload in
 * `model.json` and `asyncapi.json` goes through this one conversion.
 */
export function eventPayloadJsonSchemaOf(payload: z.ZodType, io: 'input' | 'output' = 'output'): Record<string, unknown> {
  const { $schema: _drop, ...schema } = oneSchemaShape(
    z.toJSONSchema(payload, { io, target: 'draft-2020-12' }),
  ) as Record<string, unknown>;
  return schema;
}

/**
 * Every emitted event's payload as JSON Schema (#3651), for the generated AsyncAPI contract: one
 * entry per (type, schemaVersion) an operation's `emits` declares, converted exactly as
 * `exportedEventSchemasOf` converts an exported one.
 *
 * `payloads` lists each distinct shape once, in the order of the first operation (by name) that
 * emits it. Two operations emitting one type with different payloads is legal for a type that stays
 * in the scope (the message is one of those shapes), so it is reported, not refused; an EXPORTED type
 * is held to one shape by `exportedEventSchemasOf`. An event emitted from code that no operation
 * declares — an engine's in-scope function, say — is absent here, and the contract says so.
 */
export function eventPayloadSchemasOf(
  operations: Readonly<Record<string, object>>,
): { type: string; schemaVersion: number; payloads: Record<string, unknown>[] }[] {
  const found = new Map<string, { type: string; schemaVersion: number; seen: Map<string, Record<string, unknown>> }>();
  for (const name of Object.keys(operations).sort()) {
    const op = operations[name]!;
    const emits = (op as { emits?: { type?: unknown; schemaVersion?: unknown } }).emits;
    if (typeof emits?.type !== 'string' || typeof emits.schemaVersion !== 'number') continue;
    const key = `${emits.schemaVersion}:${emits.type}`;
    const entry = found.get(key) ?? { type: emits.type, schemaVersion: emits.schemaVersion, seen: new Map() };
    const schema = emittedPayloadSchema('eventPayloadSchemasOf', name, op);
    const text = JSON.stringify(schema);
    if (!entry.seen.has(text)) entry.seen.set(text, schema);
    found.set(key, entry);
  }
  return [...found.values()]
    .sort((a, b) => a.type.localeCompare(b.type) || a.schemaVersion - b.schemaVersion)
    .map((e) => ({ type: e.type, schemaVersion: e.schemaVersion, payloads: [...e.seen.values()] }));
}

/**
 * The paged lists an operation set declares, for the manifest (#811).
 *
 * Read off every `paged.over` the way `eventsEmittedBy` reads every `emits`, and
 * for the identical reason: the index the kernel provisions and the columns the
 * operation offers are ONE fact, and a manifest restating it by hand is how two
 * descriptions come to disagree. `table` and `idColumn` are resolved here from
 * the same registry the columns are compile-checked against, so nothing states
 * twice where a work order lives.
 *
 * **Two operations may page the same entity** — `workorder/list` and a vertical's
 * portal read over the same table — so their vocabularies are UNIONED rather than
 * refused. The index has to cover both walks either way, and one of them being
 * narrower is not a conflict. (Two *modules* claiming one entity type IS refused;
 * that check belongs to the kernel, which is the only thing that sees them all.)
 */
/**
 * The `peers` a module declares, derived from the operations each peer may invoke (#1706).
 *
 * A `peers` entry has two halves that must agree: the operations a calling vertical is
 * allowlisted for, and the permission keys it holds while doing so. Written by hand they
 * drift, and drift is silent in the worst direction — a peer allowlisted for an operation
 * whose key it was not given is refused at that operation every time, and the refusal looks
 * like the door working rather than like the declaration being wrong. So the keys are READ
 * off the operations, by the same rule `permissionsUsedBy` reads this module's own surface.
 *
 * ```ts
 * ...peersDeclaredBy(crmOperations, {
 *   'acme/board-room': ['customer/list', 'customer/get'],
 *   // Receive-only (#1705): no operation, so the keys are named — a delivery meets no
 *   // allowlist, and there is nothing to derive them from.
 *   'acme/ledger': { permissions: ['customer:read'] },
 * })
 * ```
 *
 * The operation names are `keyof Ops`, so naming one this module does not declare is a
 * compile error — and a runtime one too, because a cast can dodge the compiler and the
 * artifact of record must not carry a peer pointed at nothing.
 */
/**
 * A module manifest's `offers` (app-contracts §6, build step 5), from the contracts its model
 * declares (`appContractsOf`): for each offered contract, the operations serving its members and
 * the keys those operations check, read off their declarations as `peersDeclaredBy` reads a
 * peer's. The list an offered entity's copies start from is one of them (K-75), and `copied` names
 * the events that carry the entity on. `events` is the exported types that are the offer's event
 * members, which a read checks before it releases one to a bound install. An offer serving only
 * events names no operation, so it admits no call.
 *
 * ```ts
 * export const todoManifest = { …, ...peersDeclaredBy(…), ...offersDeclaredBy(todoOperations, todoContracts) };
 * ```
 */
export function offersDeclaredBy(
  operations: Readonly<Record<string, object>>,
  contracts: Pick<EmittedAppContracts, 'offers'>,
): {
  offers: {
    contract: string;
    operations: string[];
    permissions: string[];
    copied?: string[];
    events?: string[];
    personal?: { operation: string; fields: string[]; paged?: true }[];
  }[];
} {
  const offers = Object.entries(contracts.offers ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([contract, offer]) => {
      const served = [...Object.values(offer.operations ?? {}), ...Object.values(offer.entities ?? {}).map((e) => e.list)];
      const named = [...new Set(served.map((o) => o.operation))].sort();
      const events = [...new Set(Object.values(offer.events ?? {}).map((e) => e.type))].sort();
      if (named.length === 0 && events.length === 0) return [];
      const unknown = named.filter((op) => !(op in operations));
      if (unknown.length > 0) {
        throw new Error(`offersDeclaredBy: ${contract} is served by ${unknown.join(', ')}, which this module does not declare`);
      }
      const permissions = permissionsUsedBy(Object.fromEntries(named.map((op) => [op, operations[op]!])));
      const copied = Object.values(offer.entities ?? {}).flatMap((e) => Object.values(e.events).flat().map((event) => event.type));
      // D-89 (row 14 step 3-3): per serving operation, the fields withheld from a use without personal
      // data; `paged` says the answer is a page, whose `entries` carry them.
      const fieldsOf = new Map<string, Set<string>>();
      for (const o of Object.values(offer.operations ?? {})) {
        // Members one operation serves are withheld as their union: a field personal under any of them is withheld for all.
        for (const f of o.personal ?? []) fieldsOf.set(o.operation, (fieldsOf.get(o.operation) ?? new Set()).add(f));
      }
      const personal = [...fieldsOf.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([operation, fields]) => ({
          operation,
          fields: [...fields].sort(),
          ...((operations[operation] as { paged?: unknown }).paged !== undefined ? { paged: true as const } : {}),
        }));
      return [
        {
          contract,
          operations: named,
          permissions,
          ...(copied.length ? { copied: [...new Set(copied)].sort() } : {}),
          ...(events.length ? { events } : {}),
          ...(personal.length ? { personal } : {}),
        },
      ];
    });
  return { offers };
}

/**
 * A module manifest's `uses` (D-89 Q3), from the contracts its model declares (`appContractsOf`): for
 * each used contract, whom a call through it is made as and whether personal data reaches the app,
 * with the defaults written out, so PERMISSIONS.md renders every use and not only a widened one.
 *
 * ```ts
 * export const notesManifest = { …, ...usesDeclaredBy(notesContracts) };
 * ```
 */
export function usesDeclaredBy(contracts: Pick<EmittedAppContracts, 'uses'>): { uses: UseSpec[] } {
  return {
    uses: Object.entries(contracts.uses ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([contract, use]) => ({ contract, as: use.as ?? 'app', personalData: use.personalData === true })),
  };
}

export function peersDeclaredBy<const Ops extends Record<string, object>>(
  operations: Ops,
  peers: Readonly<
    Record<
      string,
      | readonly (keyof Ops & string)[]
      | {
          readonly operations?: readonly (keyof Ops & string)[];
          /**
           * The keys this peer holds, when they are not the ones its operations check —
           * required for a receive-only peer, which has no operations to read them from.
           *
           * Naming them does not widen: a key one of its own allowlisted operations checks
           * may not be left out, because the peer would then be allowlisted for a call it is
           * always refused at.
           */
          readonly permissions?: readonly string[];
        }
    >
  >,
): { peers: { vertical: string; operations: string[]; permissions: string[] }[] } {
  const declared = Object.keys(operations);
  const out = Object.keys(peers)
    .sort()
    .map((vertical) => {
      const spec = peers[vertical]! as
        | readonly string[]
        | { readonly operations?: readonly string[]; readonly permissions?: readonly string[] };
      const isList = Array.isArray(spec);
      const named: readonly string[] = isList ? spec : ((spec as { operations?: readonly string[] }).operations ?? []);
      const explicit = isList ? undefined : (spec as { permissions?: readonly string[] }).permissions;
      const unknown = named.filter((op) => !declared.includes(op));
      if (unknown.length > 0) {
        throw new Error(
          `peersDeclaredBy: peer '${vertical}' names operation(s) ${unknown.join(', ')}, which this ` +
            'module does not declare — a peer allowlisted for an operation that does not exist can only ever be refused',
        );
      }
      const needed = permissionsUsedBy(
        Object.fromEntries(named.map((op) => [op, operations[op] as object])) as Record<string, object>,
      );
      if (explicit === undefined && named.length === 0) {
        throw new Error(
          `peersDeclaredBy: peer '${vertical}' names no operation and no permissions — a receive-only ` +
            'peer (#1705) states the keys it holds, since there is nothing to derive them from',
        );
      }
      const permissions = explicit === undefined ? needed : [...new Set(explicit)].sort();
      const missing = needed.filter((key) => !permissions.includes(key));
      if (missing.length > 0) {
        throw new Error(
          `peersDeclaredBy: peer '${vertical}' is allowlisted for operations checking ${missing.join(', ')}, ` +
            'but is not given those keys — it would be refused at its own allowlisted calls',
        );
      }
      // D-89: a name-only entry, `{ operations: [], permissions: [] }` written out, grants nothing and keeps the name.
      if (permissions.length === 0 && !(explicit !== undefined && named.length === 0)) {
        throw new Error(
          `peersDeclaredBy: peer '${vertical}' would hold no permission — its operations check none, so ` +
            'state the keys it needs, or do not declare it',
        );
      }
      return { vertical, operations: [...named].sort(), permissions };
    });
  return { peers: out };
}

export function listsDeclaredBy(
  operations: Readonly<Record<string, object>>,
  entities: Record<string, EntityDef>,
  engines: readonly Record<string, EntityDef>[] = [],
): {
  entityType: string;
  sortable: string[];
  filterable?: string[];
  table: string;
  idColumn: string;
}[] {
  const byEntity = new Map<string, { sortable: string[]; filterable: string[] }>();
  for (const [name, op] of Object.entries(operations)) {
    const over = (op as { paged?: { over?: unknown } }).paged?.over as
      | { entity?: unknown; sortable?: unknown; filterable?: unknown }
      | undefined;
    if (!over || typeof over.entity !== 'string') continue;
    const acc = byEntity.get(over.entity) ?? { sortable: [], filterable: [] };
    for (const c of (over.sortable ?? []) as unknown[]) {
      if (typeof c === 'string' && !acc.sortable.includes(c)) acc.sortable.push(c);
    }
    for (const c of (over.filterable ?? []) as unknown[]) {
      if (typeof c === 'string' && !acc.filterable.includes(c)) acc.filterable.push(c);
    }
    if (!acc.sortable.length) {
      throw new Error(`model: '${name}' declares \`paged.over\` with no sortable column`);
    }
    byEntity.set(over.entity, acc);
  }
  return [...byEntity.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([entityType, acc]) => {
      const entity = entities[entityType] ?? engines.map((r) => r[entityType]).find(Boolean);
      if (!entity) {
        throw new Error(
          `model: a paged list is declared over '${entityType}', which is not a declared entity`,
        );
      }
      const key = primaryKeyOf(entityType, entity);
      if (key.length !== 1) {
        throw new Error(
          `model: '${entityType}' is keyed by (${key.join(', ')}) and cannot be paged — ` +
            'a keyset walk needs one column to break ties on, and a composite key has none',
        );
      }
      return {
        entityType,
        // NOT sorted: the first sortable column is the DEFAULT sort, so the order
        // of this array is part of the fact.
        sortable: acc.sortable,
        ...(acc.filterable.length ? { filterable: [...acc.filterable].sort() } : {}),
        table: entity.table,
        idColumn: key[0] as string,
      };
    });
}

/**
 * The handler map a declared operation set requires — the `satisfies Impl`
 * seam the SDL adopter asked for (#695), which is what makes the declaration
 * BINDING rather than decorative.
 *
 * A module does not apply it by hand: the kernel's `operationsFor(ops)(handlers)` holds its
 * handler map to this type exactly, and the registration accepts no other map (#1835).
 *
 * Four things become compile errors at the exact method: a handler whose input
 * disagrees with the declared `input`, one whose return disagrees with the
 * declared `output`, an operation declared and not implemented, and one
 * implemented and not declared.
 *
 * `Ctx` is a parameter rather than `OperationContext` because contracts is below
 * the kernel and must not import it. The vertical supplies it.
 */
export type OperationImpl<Ops, Ctx> = {
  // A derived operation has no handler to write (#1773): the platform supplies it.
  [K in keyof Ops as Ops[K] extends { derive: DerivedKind } ? never : K]: Ops[K] extends { output: infer O }
    ? O extends z.ZodType
      ? (
          ctx: Ctx,
          input: ImplInput<Ops[K]>,
        ) => HandlerOutput<Ops[K]> | Promise<HandlerOutput<Ops[K]>>
      : never
    : never;
};

/**
 * What the PLATFORM adds to a paged read's input (#811).
 *
 * Not declared per operation, and that is the fix: every paged read used to
 * restate `limit` and `cursor` in its own `input` schema, which made the default
 * and the `LIST_PAGE_MAX` ceiling true of the reads whose author remembered them
 * rather than of the surface. `mountOperations` now parses the trio with the one
 * shared schema and merges it in, so a declaration cannot ship an uncapped page.
 *
 * Every field is OPTIONAL, including `limit`, and that is a correction rather
 * than a convenience: the host defaults the trio for an HTTP call, but an
 * in-process caller — a test, a seed, another operation, an MCP tool — invokes
 * with no page at all, and typing `limit` as always-present made a handler's
 * `input.limit` a lie that only showed up as a crash at runtime. `listLimitOf`
 * resolves it, and `ctx.page` applies it, so the answer is the same either way.
 */
export interface PagedInput {
  limit?: number;
  cursor?: string;
  order?: 'asc' | 'desc';
  /** One of the declared `sortable` columns; unset means the first. */
  sort?: string;
}

/**
 * No declared `input` means the handler takes `undefined` — unless it is paged,
 * in which case the platform hands it the page trio whether it declared one or not.
 */
type ImplInput<O> = O extends { paged: unknown }
  ? (O extends { input: infer I }
      ? I extends z.ZodType
        ? O extends { inputOptional: true }
          ? Partial<z.infer<I>>
          : z.infer<I>
        : unknown
      : unknown) &
      PagedInput
  : O extends { input: infer I }
    ? I extends z.ZodType
      ? O extends { inputOptional: true }
        ? z.infer<I> | undefined
        : z.infer<I>
      : undefined
    : undefined;

// ---------------------------------------------------------------------------
// The manifest fragment the operations contribute.
// ---------------------------------------------------------------------------

/** Every permission key some operation declares, as a type. */
export type PermissionsDeclaredBy<Ops> = {
  [K in keyof Ops]: Ops[K] extends { permission: infer P } ? (P extends string ? P : never) : never;
}[keyof Ops];

/**
 * A key's description in `manifestOperations`, or its description and who may hold it: the object
 * form carries `holder: 'system'` onto the manifest's permission declaration, so a vertical built
 * from its model reserves a key of its own where it describes it, as an engine does.
 */
export type PermissionDescription = string | { readonly description: string; readonly holder: 'system' };

/**
 * The operation half of a module's manifest — derived, not written twice.
 *
 * `manifestEntities` already derives the entity-shaped fragments from the
 * registry; this is its counterpart for the operation surface. Together they
 * leave the hand-written manifest holding only what is genuinely a fact about
 * *this deployment* rather than about the app: id, version, migrations dir,
 * entitlement, env spec.
 *
 * ```ts
 * export const manifest = moduleManifest.parse({
 *   id: '@acme/vertical', version: '0.1.0', kernelContract: '^0.0.1',
 *   migrations: { journalDir: './migrations', compatibleFrom: '0.1.0' },
 *   ...manifestOperations(operations, {
 *     permissions: { 'list:manage': 'Own and manage your lists' },
 *   }),
 *   ...manifestEntities(entities, {}),
 * });
 * ```
 *
 * **Descriptions are supplied, keys are derived.** The prose feeds the human
 * permission diff and belongs beside the manifest; the key SET is a fact about
 * what the operations check, and deriving it is what stops the two disagreeing.
 * A key some operation checks but nobody described is an error rather than a
 * silently undocumented permission.
 *
 * Extra descriptions are allowed on purpose: a `narrows` operation walks with a
 * permission the model does not name (it declares only the reason), so a key
 * reached solely by a proof walk has to be declarable here or it would vanish
 * from the review artifact.
 */
export function manifestOperations<const Ops extends Record<string, object>>(
  operations: Ops,
  spec: {
    readonly permissions: Readonly<Record<PermissionsDeclaredBy<Ops>, PermissionDescription>> &
      Readonly<Record<string, PermissionDescription>>;
    /**
     * Keys these operations CHECK but another module DECLARES — each named with
     * the module that owns it.
     *
     * A vertical composing an engine is gated by the engine's keys, not only its
     * own: `callout/timeline` checks `workorder:read`, and the work order engine
     * is what declares that key, describes it, and owns its meaning. Without a
     * way to say so, such an operation had two bad options — restate the engine's
     * key in this manifest (two modules declaring one key, and the description
     * free to drift from the owner's) or name a key of its own that it does not
     * actually check. Callout took the second and declared `customer:manage` on
     * an operation enforcing `workorder:read`, which is how its permission
     * snapshot came to tell a technician they could not read a timeline they
     * could read every time (#865).
     *
     * Listed, never inferred. An unlisted key is still an error, so this cannot
     * swallow a typo; and an entry naming a key no operation checks is an error
     * too, because a stale exemption reads as coverage that is not there.
     */
    readonly checksDeclaredElsewhere?: Readonly<Record<string, string>>;
    /** Event types this module consumes — not derivable from its own operations. */
    readonly consumes?: readonly { readonly type: string; readonly schemaVersion: number }[];
    /** #3488: the sender's delivery declaration per emitted type (`deliveryDeclaredBy`). */
    readonly delivery?: Readonly<Record<string, SenderDelivery>>;
  },
): {
  permissions: { key: string; description: string; holder?: 'system' }[];
  events: {
    emits: { type: string; schemaVersion: number; delivery?: SenderDelivery }[];
    consumes: { type: string; schemaVersion: number }[];
  };
} {
  const described = spec.permissions as Record<string, PermissionDescription>;
  // The prose, in either form: an empty description is no description, written as a string or not.
  const describedText = (key: string): string | undefined => {
    const d = described[key];
    return typeof d === 'string' ? d : d?.description;
  };
  const elsewhere = spec.checksDeclaredElsewhere ?? {};
  const used = permissionsUsedBy(operations);

  const undescribed = used.filter((key) => !describedText(key) && !elsewhere[key]);
  if (undescribed.length > 0) {
    throw new Error(
      `manifestOperations: no description for permission(s) ${undescribed.join(', ')} — ` +
        'every key an operation checks appears in the permission review, so it needs prose',
    );
  }

  // The exemption is only worth having if it stays true. A key listed here that
  // no operation checks is a note left behind by a change, and it would sit in
  // the source looking like an accounted-for engine dependency.
  const stale = Object.keys(elsewhere).filter((key) => !used.includes(key));
  if (stale.length > 0) {
    throw new Error(
      `manifestOperations: checksDeclaredElsewhere names permission(s) no operation checks: ` +
        `${stale.sort().join(', ')} — a stale exemption reads as a dependency that is still there`,
    );
  }

  // A key cannot be both this module's and someone else's.
  const both = Object.keys(elsewhere).filter((key) => describedText(key));
  if (both.length > 0) {
    throw new Error(
      `manifestOperations: permission(s) ${both.sort().join(', ')} are described here AND ` +
        'declared elsewhere — one module owns a key, and its description belongs with it',
    );
  }

  return {
    permissions: Object.keys(described)
      .sort()
      .map((key) => {
        const d = described[key]!;
        return typeof d === 'string' ? { key, description: d } : { key, description: d.description, holder: d.holder };
      }),
    events: {
      emits: spec.delivery ? deliveryDeclaredBy(operations, spec.delivery) : eventsEmittedBy(operations),
      consumes: [...(spec.consumes ?? [])].sort((a, b) => a.type.localeCompare(b.type)),
    },
  };
}

// ---------------------------------------------------------------------------
// The schemas the HOST parses an invocation against.
// ---------------------------------------------------------------------------

/**
 * What the PLATFORM merges into a paged read's input, as a schema (#811/#893).
 *
 * The mirror of `PagedInput` on the value side. `mountOperations` merges the
 * page trio into the payload AFTER the declaration has had its say, so a strict
 * parse against `input` alone would strip `limit`/`cursor`/`order`/`sort` back
 * out and hand every paged handler an unpaged request. Declared here once so
 * the two descriptions of the same four fields cannot drift.
 *
 * Every field is optional and none is defaulted here — `order` gets its
 * DECLARED default per operation in `operationInputsOf` (#2001). `listPageQuery` already
 * resolved the default and the ceiling at the wire, and an in-process caller
 * legitimately passes no page at all (`listLimitOf` is what answers then).
 * Re-defaulting here would make `limit` present for a caller who never sent it —
 * the exact lie `PagedInput` was corrected to stop telling.
 */
const pagedInputFields = {
  limit: z.number().int().positive().max(LIST_PAGE_MAX).optional(),
  cursor: z.string().min(1).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  sort: z.string().min(1).optional(),
} as const;

/**
 * name → the schema the host parses an invocation's input against (#893).
 *
 * ## Why this is derived rather than parsed in the handler
 *
 * `input` documents itself as *"the SAME Zod object the handler parses"*, and
 * across the fleet it mostly was not: of ~85 declared inputs, 40 were parsed.
 * Rally declared 32 and parsed 2. The declaration was true about the shape —
 * `idFrom` and `entityIdFrom` are held to it by the compiler — and false about
 * the parsing, which is the half that actually refuses a malformed call.
 *
 * A lint rule was the other candidate and is strictly weaker. It can only ask
 * whether *some* `.parse` appears in a handler body, not whether it is the
 * declared schema, at the boundary, before the first read of a field. And it is
 * unfulfillable where the schema is declared inline (`input: z.object({…})`) —
 * callout, handlebar and todo declare 25 inputs with no identifier a handler
 * could name, and the reference implementation is one of them.
 *
 * So the host parses instead, from the same declaration that already produces
 * the manifest, the routes and the OpenAPI document. `mountOperations` already
 * does exactly this for the page trio, and for the same stated reason: it is
 * what makes the ceiling *"true of every paged endpoint rather than of the ones
 * whose author remembered"*.
 *
 * ## What it means for a handler
 *
 * The input a handler receives is parsed, so unknown keys are gone and every
 * declared field has its declared type. A handler that parsed for itself may
 * keep doing so — the second parse is a no-op on an already-parsed value — but
 * it no longer has to, and a new operation cannot forget.
 *
 * An operation with no declared `input` is absent from the map: it takes
 * `undefined`, and `z.object({})` cannot say that (see `input` above). A paged
 * operation is always present even with no `input`, because the platform hands
 * it a page whether it declared one or not.
 */
export function operationInputsOf<const Ops extends Record<string, object>>(
  operations: Ops,
): Readonly<Record<string, z.ZodType>> {
  const inputs: Record<string, z.ZodType> = {};
  for (const [name, op] of Object.entries(operations)) {
    const decl = op as {
      input?: z.ZodObject<z.ZodRawShape>;
      inputOptional?: boolean;
      paged?: { order?: 'asc' | 'desc' };
    };
    if (decl.paged) {
      // `inputOptional` on a paged read means the FILTERS are optional, not the
      // body — the platform always supplies a page. `.partial()` is what
      // `ImplInput` says (`Partial<z.infer<I>> & PagedInput`), and saying it
      // twice is how the two would come to disagree.
      const filters = decl.input ?? z.object({});
      // #2001: the declared `order` is the default a caller gets by saying nothing — on
      // every door, because every door parses here: the route, MCP, an in-process
      // `invoke`, a seed, a schedule, on either adapter. It used to be read ONLY by the
      // OpenAPI emitter, which advertised `desc` while `ctx.page` served `asc`. The one
      // field that IS defaulted, unlike `limit` below: the declaration states it, so a
      // value present for a caller who never sent it is the truth rather than a lie.
      // An undeclared order stays absent, so a `sortKey` handler's own fallback still
      // decides there.
      const declaredOrder = decl.paged.order;
      const paging =
        declaredOrder === undefined
          ? pagedInputFields
          : { ...pagedInputFields, order: pagedInputFields.order.default(declaredOrder) };
      const shape = (decl.inputOptional ? filters.partial() : filters).extend(paging);
      // A paged handler is never handed `undefined` — `ImplInput` types its
      // input as `… & PagedInput` with no undefined arm, because the PLATFORM
      // supplies the page "whether it declared one or not". Over HTTP that is
      // already true: `mountOperations` merges the trio into a payload that
      // therefore exists. In process it was not — `invoke('booking/list')` with
      // no argument is the ordinary way a test, a seed or another operation
      // reads a list, and the declaration promises that answers the same way.
      //
      // So the empty page is materialised here rather than each paged handler
      // learning to survive `undefined`. A required FILTER still fails, just
      // against `{}` and with a message naming the field.
      inputs[name] = z.preprocess((value) => value ?? {}, shape);
      continue;
    }
    if (!decl.input) continue;
    inputs[name] = decl.inputOptional ? decl.input.optional() : decl.input;
  }
  // #119: the declared surface travels with the schemas, so the host DERIVES each operation's
  // target from the same declaration it parses with — a module cannot hand it a partial map.
  // Both are frozen, and the pair is recorded where only this module can write
  // (`declaredSurfaceOf`), so neither can be edited or imitated after the fact.
  const targets = operationTargetsOf(operations);
  for (const target of Object.values(targets)) Object.freeze(target);
  DECLARED_SURFACES.set(
    inputs,
    Object.freeze({ operations: Object.freeze(Object.keys(operations)), targets: Object.freeze(targets) }),
  );
  return Object.freeze(inputs);
}

/**
 * What `operationInputsOf` records for each map it builds (#119): every declared operation's name
 * and the entity each addresses by id. Deep-frozen.
 */
export interface DeclaredOperationSurface {
  readonly operations: readonly string[];
  readonly targets: Readonly<Record<string, Readonly<OperationTarget>>>;
}

/**
 * Every map `operationInputsOf` built, and the surface it was built from (#119). Module-private
 * and keyed by the map's identity: no property on the map carries the surface, so a copy, a spread
 * or a hand-built map has none, and nothing outside this module can add one.
 */
const DECLARED_SURFACES = new WeakMap<object, DeclaredOperationSurface>();

/**
 * The declared surface an `operationInputs` map was derived from — `undefined` for any map
 * `operationInputsOf` did not itself return (a hand-built one, a copy, or one built by a second
 * copy of this package, whose record this one cannot read).
 */
export function declaredSurfaceOf(operationInputs: object | undefined): DeclaredOperationSurface | undefined {
  return operationInputs === undefined ? undefined : DECLARED_SURFACES.get(operationInputs);
}

/**
 * Track B (scope-facets.md §9): the inputs map of a module a host holds as its declaration rather than
 * its code, as the script of an app whose scopes run as facets does. It records `surface`, where the
 * module's map carried one, as `operationInputsOf` records the one it derives, so the host finds the
 * same targets; a map with none, from the test seam, stays without. It has one
 * entry for each of `withInput`, the operations that declared an input or a page. Every entry refuses
 * to parse with `refusal(name)`: the facet holds the module's code and parses there. A `purges`
 * operation's entry keeps the one strict field the host's purge check reads, and refuses the same way.
 */
export function declaredOperationInputs(
  surface: DeclaredOperationSurface | undefined,
  withInput: readonly string[],
  refusal: (name: string) => string,
): Readonly<Record<string, z.ZodType>> {
  const refuse = (name: string) => () => {
    throw new Error(refusal(name));
  };
  const inputs: Record<string, z.ZodType> = {};
  for (const name of withInput) {
    const target = surface?.targets[name];
    inputs[name] =
      target?.trashed === 'purges'
        ? // The refusal sits in the field, which is read first whatever the input holds: on the object it
          // would wait for the object to parse.
          z.strictObject({ [target.idFrom]: z.unknown().superRefine(refuse(name)) })
        : z.unknown().superRefine(refuse(name));
  }
  if (surface !== undefined) {
    const targets = Object.fromEntries(Object.entries(surface.targets).map(([name, t]) => [name, Object.freeze({ ...t })]));
    DECLARED_SURFACES.set(inputs, Object.freeze({ operations: Object.freeze([...surface.operations]), targets: Object.freeze(targets) }));
  }
  return Object.freeze(inputs);
}

// ---------------------------------------------------------------------------
// Binding a composed engine's operations to this vertical's URLs.
// ---------------------------------------------------------------------------

/**
 * Where one composed-engine operation lives in THIS vertical's HTTP surface.
 *
 * `{var}` is checked against the ENGINE's own declared input, so a path naming a
 * field the engine does not accept is a compile error.
 */
type EngineRouteBinding<Op, B> = {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  // Self-referential in the binding, so the LITERAL path flows into the check.
  // Written `PathAgainst<Op, string>` the constraint compiles clean and enforces
  // nothing: `PathParams<string>` is `never`, which vacuously satisfies any
  // input — the exact shape of a decorative type-level check.
  readonly path: B extends { readonly path: infer P } ? PathAgainst<Op, P> : never;
};

/** Every `{var}` in the path must name a field of the engine operation's input. */
type PathAgainst<Op, P> = P extends string
  ? [PathParams<P>] extends [InputKeys<Op>]
    ? P
    : never
  : never;

/**
 * Declare where a composed engine's operations live in this vertical's API.
 *
 * An engine declares no `http`, and should not: it is entity-agnostic and does
 * not own a URL shape — a bike shop calls the same work order a repair, and both
 * are right. The path is the vertical's decision, and this is where it gets
 * declared instead of buried in a hand-written route table (Callout: 17 of 27
 * routes).
 *
 * ```ts
 * export const engineRoutes = defineEngineRoutes(workorderOperations)({
 *   'workorder/get': { method: 'GET', path: '/workorders/{orderId}' },
 * });
 * ```
 *
 * Curried, so the engine's operations are given explicitly while each binding is
 * still checked against its own operation. The result MERGES the engine's
 * declaration with the path, so `mountOperations` and `apiCatalogFrom` read it
 * exactly as they read a vertical's own operations — the engine's real input and
 * output schemas reach the router and the API document, rather than a
 * restatement the vertical had to write.
 *
 * A `{var}` naming a field the engine's input does not accept is a compile
 * error. An operation the engine does not have throws when the module loads —
 * see the note in the body for why that one is not a type error.
 */
export function defineEngineRoutes<const Ops extends Record<string, object>>(operations: Ops) {
  return <const R extends { readonly [K in keyof R]: K extends keyof Ops ? EngineRouteBinding<Ops[K], R[K]> : never }>(
    routes: R,
  ): { [K in keyof R]: (K extends keyof Ops ? Ops[K] : never) & { http: R[K] } } => {
    const out: Record<string, unknown> = {};
    for (const [name, http] of Object.entries(routes)) {
      const op = operations[name as keyof Ops];
      // Checked HERE rather than by the type. The constraint is self-referential
      // in `R`, and inference degrades: an unknown key resolves to `never` in
      // the constraint and TypeScript accepts it anyway. A constraint that reads
      // like a check and enforces nothing is worse than no constraint, so this
      // is not claimed at the type level — it throws when the module loads,
      // which is still long before anything serves a request.
      if (!op) {
        throw new Error(
          `defineEngineRoutes: '${name}' is not an operation of this module — it declares ` +
            `${Object.keys(operations).sort().join(', ')}`,
        );
      }
      out[name] = { ...(op as object), http };
    }
    assertPatchInputs(out);
    // The method is only known here for an engine's operation, so its MCP hints, and a `waits`
    // served as GET, are judged here too.
    assertMcpHintsFitTheMethod(out);
    assertWaitsOnAChange(out);
    return out as { [K in keyof R]: (K extends keyof Ops ? Ops[K] : never) & { http: R[K] } };
  };
}

/**
 * The input and output a HANDLER must have, derived from its declaration.
 *
 * These exist so a vertical writes the `satisfies` clause once against the model
 * instead of restating how a declaration maps to a handler signature — and, more to
 * the point, so `paged` is understood in ONE place. A paged read declares its ENTRY
 * shape and returns a `Page` of it; deriving that in each vertical's module file
 * would mean each vertical could get it wrong, and one that did would typecheck
 * against an envelope it never returns.
 *
 * `OperationHandler` itself stays in the kernel (contracts cannot import it, and does
 * not need to) — these describe only the two type arguments.
 *
 * ```ts
 * } satisfies {
 *   [K in keyof typeof todoOperations]: OperationHandler<
 *     HandlerInput<(typeof todoOperations)[K]>,
 *     HandlerOutput<(typeof todoOperations)[K]>
 *   >;
 * };
 * ```
 */
export type HandlerInput<O> = ImplInput<O>;

export type HandlerOutput<O> = O extends { output: infer R }
  ? R extends z.ZodType
    ? O extends { paged: { position: true } }
      ? PositionedPage<z.infer<R>> & (O extends { paged: { total: true } } ? CountedPage<z.infer<R>> : unknown)
      : O extends { paged: { total: true } }
      ? CountedPage<z.infer<R>>
      : O extends { paged: unknown }
        ? Page<z.infer<R>>
        : z.infer<R>
    : unknown
  : unknown;

// ---------------------------------------------------------------------------
// Routes: a declared HTTP surface whose handlers are host code, not operations.
// ---------------------------------------------------------------------------

/**
 * One route an app answers with a hand-written handler rather than an operation (#2170).
 *
 * The same `http`/`input`/`output` shape an operation declares, minus everything that
 * makes a thing an OPERATION — no permission key, no events, no entity. A route exists
 * because its handler does what module code may not: call the control plane, `HostAdmin`,
 * a provider's API. What it still owes the reader is a declaration, so the route table,
 * the input parse, the output parse and the browser client are derived from one object
 * (`mountRoutes` in `@substrat-run/vertical-host`, `renderClient` in model-emit) instead
 * of being restated beside the handler.
 *
 * Shaped like an operation on purpose: a route that later becomes a model operation
 * (#1185) keeps its path, its schemas and its client method, and only its implementation
 * moves.
 */
type RouteShape<R> = {
  /** One line; the client method's doc comment. */
  readonly summary: string;
  /** Path params, query (a read) or body (a write), merged and parsed as one object. */
  readonly input?: z.ZodType;
  /** What the handler answers. Parsed on the way OUT, so the response is what this says. */
  readonly output: z.ZodType;
  /** `{var}` must name an input field — checked here, so the path cannot outrun the input. */
  readonly http: {
    readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly path: CheckedPath<R>;
  };
  /** The success status, when it is not 200 — `201` for a create. */
  readonly status?: R extends { statuses: unknown } ? never : RouteStatus;
  /**
   * Every success status the route answers, when there is more than one — `[200, 202]` for an
   * accept whose effect may still be landing. The first is what a plain return answers; any
   * other is chosen by returning `answered(status, body)`. Declared instead of `status`.
   */
  readonly statuses?: readonly [RouteStatus, RouteStatus, ...RouteStatus[]];
  /**
   * Response headers that say what the body cannot (a logs page's `incomplete`). The client
   * method answers `{ body, headers }`, and `headers` holds only these names.
   */
  readonly responseHeaders?: readonly string[];
};

/**
 * Declare an app's hand-handled routes (#2170).
 *
 * ```ts
 * export const routes = defineRoutes({
 *   'dashboard/list-findings': {
 *     summary: "This team's findings, most recently seen first",
 *     input: z.object({ status: findingStatus.optional() }),
 *     output: z.object({ available: z.boolean(), entries: z.array(findingEntry) }),
 *     http: { method: 'GET', path: '/findings' },
 *   },
 * });
 * ```
 */
export function defineRoutes<const Routes extends { readonly [K in keyof Routes]: RouteShape<Routes[K]> }>(
  routes: Routes,
): Routes {
  return routes;
}

/** What a route's handler is handed: its parsed input, or `undefined` when it declares none. */
export type RouteInput<R> = R extends { input: infer I } ? (I extends z.ZodType ? z.infer<I> : undefined) : undefined;

/** A success status a declared route may answer. */
export type RouteStatus = 200 | 201 | 202;

/**
 * A handler's answer at a status other than its route's first (#2170): made by `answered`, and
 * honoured by `mountRoutes` only when the route lists the status in `statuses`.
 */
export class RouteAnswer<S extends RouteStatus = RouteStatus, T = unknown> {
  constructor(
    readonly status: S,
    readonly body: T,
  ) {}
}

/** Answer a declared route at one of the other statuses it lists in `statuses`. */
export function answered<S extends RouteStatus, T>(status: S, body: T): RouteAnswer<S, T> {
  return new RouteAnswer(status, body);
}

/**
 * What a route's handler answers — the declared output, before the mount parses it, or, on a
 * route declaring `statuses`, that output wrapped at one of them.
 */
export type RouteOutput<R> = R extends { output: infer O }
  ? O extends z.ZodType
    ? z.input<O> | (R extends { statuses: readonly (infer S extends RouteStatus)[] } ? RouteAnswer<S, z.input<O>> : never)
    : never
  : never;

/**
 * The handler map a declared route set requires — the routes' twin of `OperationImpl`.
 *
 * Written `{ … } satisfies RouteImpl<typeof routes, Ctx>`, it makes four things compile
 * errors at the exact handler: a route declared and not handled, one handled and not
 * declared, an input the handler reads differently from the declaration, and a return
 * the declared output would not accept. `Ctx` is whatever the app's mount resolves per
 * request — for the dashboard, the caller's team.
 */
export type RouteImpl<Routes, Ctx> = {
  readonly [K in keyof Routes]: (ctx: Ctx, input: RouteInput<Routes[K]>) => RouteOutput<Routes[K]> | Promise<RouteOutput<Routes[K]>>;
};
