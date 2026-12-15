import { z } from 'zod';
import {
  capabilityId,
  dataSubjectId,
  eventId,
  instant,
  moduleId,
  permissionKey,
  principalId,
  scopeId,
  tenantId,
  verticalSlug,
  type EventId,
  type Instant,
  type ModuleId,
} from './ids.js';
import { delegationStamp } from './delegations.js';
import { impersonationStamp } from './impersonation.js';
import { objectRefString } from './object-ref.js';

// Opaque ref — the kernel owns no entities (D-1); attachment contracts bind here.
export const entityRef = z.object({
  entityType: z.string().min(1),
  entityId: z.string().min(1),
});
export type EntityRef = z.infer<typeof entityRef>;

// Drives crypto-shredding (§5.3 of the plan). Required at the type level:
// an event that COULD carry PII cannot be declared without classification.
export const piiClass = z.enum(['none', 'pseudonymous', 'direct']);
export type PiiClass = z.infer<typeof piiClass>;

// 'workorder.completed' — module-namespaced
export const eventType = z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+$/);

export const systemActor = z.object({ system: moduleId });
/**
 * A CONNECTOR acted — an external provider's callback, effected through a
 * connection (#97).
 *
 * A third member rather than a synthetic principal, for the reason
 * `PlatformActorId` is branded separately from `PrincipalId`: a connector that
 * reads as a person in the audit trail is worse than one that cannot act at
 * all. The spine has to be able to say "Scrive did this" without naming a human
 * who did not.
 */
export const connectorActor = z.object({ connection: z.string().min(1) });
/**
 * WHOEVER HELD A CAPABILITY acted — a link share, a claim link (#1672).
 *
 * The fourth member, and a member rather than a principal for #97's reason: the
 * person holding a link is nobody the checker knows, and recording them as a
 * principal would put a person in the trail who does not exist. The id names the
 * capability's directory row, which says who minted it, for what, and until when —
 * so the trail can answer "reached through Anna's link" without inventing a guest.
 */
export const capabilityActor = z.object({ capability: capabilityId });
/**
 * ANOTHER VERTICAL of the same tenant acted — its deployment called one of this vertical's
 * operations through the platform (#1706).
 *
 * The fifth member, and a member rather than a principal for #97's reason: nobody signed in.
 * The calling deployment is identified by the platform at a hop it cannot forge, never by a
 * credential it holds, and the spine records it as what it is — `{ vertical, scope }`, the
 * caller's registry slug AND the instance that called, because a tenant may run two
 * instances of one vertical and "which one reached this record" is the question an audit
 * asks. Authority is keyed by the slug alone (`vertical:<slug>` tuples, declared by THIS
 * vertical's manifest `peers`), so every live instance of the caller holds the same grants.
 */
export const verticalActor = z.object({ vertical: verticalSlug, scope: scopeId });
export type VerticalActor = z.infer<typeof verticalActor>;
export const actor = z.union([principalId, systemActor, connectorActor, capabilityActor, verticalActor]);
export type Actor = z.infer<typeof actor>;

/**
 * What authorized a mutation (K-34). Each entry is a permission the emitting operation
 * checked-and-passed; `grant` — present only when the allow resolved through a
 * `granted:<perm>` tuple (an entity or node capability grant) rather than a role bundle —
 * is that granting tuple's `object`, which names WHICH grant (e.g. `workorder:01J…`,
 * `scope:01J…`). Absent `grant` ⇒ authorized by a role.
 *
 * Kernel-stamped: module code can neither supply it (it is not on `DomainEventInput`) nor
 * suppress it. The full proof chain is deliberately NOT persisted — `explain` re-derives
 * chains on demand; what re-derivation cannot recover, once tuples have since changed, is
 * which permission and grant were consulted at write time. That pointer is what is kept.
 *
 * `grant` is held to the tuple-ref grammar the walk parses with, from the same spelling
 * (#1856): a grant on a camelCase entity (`aiTurn:01J…`) is recorded like any other.
 */
export const eventAuthorization = z.object({
  permission: permissionKey,
  grant: objectRefString.optional(),
});
export type EventAuthorization = z.infer<typeof eventAuthorization>;

const piiInvariant = (
  val: { piiClass: PiiClass; subjectId?: unknown },
  ctx: z.RefinementCtx,
): void => {
  if (val.piiClass !== 'none' && val.subjectId === undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['subjectId'],
      message: `subjectId is required when piiClass is '${val.piiClass}' — crypto-shredding must be able to key the erasure`,
    });
  }
};

// What module code passes to emit(). Everything identifying the origin is
// deliberately absent — the kernel stamps it (§6.1 of the design doc).
export const domainEventInput = z
  .object({
    type: eventType,
    schemaVersion: z.number().int().positive(),
    entity: entityRef,
    piiClass,
    subjectId: dataSubjectId.optional(),
    payload: z.unknown(),
  })
  .superRefine(piiInvariant);
export type DomainEventInput = z.infer<typeof domainEventInput>;

/**
 * The envelope's SHAPE, unrefined — the one place its fields are written down.
 *
 * `domainEvent` below is this plus the PII rule, and `drainedEvent` is this with
 * two columns swapped in plus the SAME rule. Keeping the shape separate is what
 * lets the second exist: the two schemas disagree about `operation` (optional in
 * the envelope, nullable on the way out of the spine), so neither can be built
 * from the other by extension, and intersecting them would demand a value satisfy
 * both — which `null` cannot.
 */
const domainEventShape = z
  .object({
    id: eventId, // ULID; idempotency key downstream (consumers are required-idempotent)
    type: eventType,
    schemaVersion: z.number().int().positive(),
    occurredAt: instant, // stamped by kernel
    tenantId, // stamped by kernel — a vertical cannot mislabel an event's origin
    scopeId, // stamped by kernel
    actor, // stamped by kernel from the stub's ambient context
    entity: entityRef,
    piiClass,
    subjectId: dataSubjectId.optional(),
    // K-34: the checks the emitting operation passed — stamped kernel-side, absent on
    // events written before the field existed (honestly unrecorded, not empty).
    authorization: z.array(eventAuthorization).optional(),
    // K-42: the staff actor and session this ran under, when it ran under one.
    // `actor` above stays the IMPERSONATED principal — the permission model
    // answered about them and the domain fact is theirs; this says who was
    // holding the keyboard. Stamped kernel-side on K-34's pattern: absent from
    // `DomainEventInput`, so module code can neither claim a session nor drop one.
    // Absent (not empty) on every ordinary event, which is the honest reading.
    impersonation: impersonationStamp.optional(),
    // #3176: the app that made this call FOR the person (a delegated call, #3161). `actor`
    // above stays the person, as it does under impersonation; this names the app. Stamped
    // kernel-side on the same pattern, and absent on every event nobody delegated.
    delegation: delegationStamp.optional(),
    // The signals `operation` dimension (#1231): the operation this event was
    // emitted from — the exact `invoke()` string (`ticket0/answer`,
    // `attachments.upload`), which for a scheduled emit is the schedule's own
    // operation. Stamped kernel-side on the same pattern as the two above, so
    // module code can neither forge nor suppress it. Absent on a CONSUMER-emitted
    // event — a consumer runs on behalf of no operation, and inventing a
    // pseudo-name here would make "which operations emit this" answer with
    // things that are not operations — and absent on rows that predate the field.
    operation: z.string().min(1).optional(),
    // K-75: this event's place in its entity's own stream, the count of the entity's events up to and
    // including this one. Stamped kernel-side on the same pattern. It counts every event about the
    // entity, so a jump is a missed event only to a consumer that is sent all of them. Absent on an event written before the field existed; an entity
    // that has such events is numbered from past them, so its numbers start above one.
    entitySeq: z.number().int().positive().optional(),
    payload: z.unknown(),
  });

// The full envelope as it enters the spine.
export const domainEvent = domainEventShape.superRefine(piiInvariant);
export type DomainEvent = z.infer<typeof domainEvent>;

/**
 * One entry of an entity's TIMELINE — the envelope of an event about it, and
 * nothing that was said (#800).
 *
 * Five demos hand-wrote the `SELECT` behind this and all five published a
 * different shape for it, which is the small half of the problem. The large half
 * is that two of the four fields are not what a reader of `_substrat_outbox`
 * assumes:
 *
 * - **`actor` is the union, not an id.** The writer persists
 *   `JSON.stringify(actor)`, so a principal is stored WITH its quotes and a
 *   system or connector actor is stored as an object. `SELECT actor` returns a
 *   string that looks usable and is not — an agent building a timeline hit this
 *   as a real bug and had to read the adapter to find it. Here the column is
 *   decoded once, so a caller resolving a name gets the union the spine actually
 *   recorded rather than a string to trim quotes off.
 * - **`id` is the entity's VERSION at this point** (#901), not just a row key —
 *   except on a state move (`ENTITY_STATE_MOVE_TYPES`), which leaves the version
 *   at the entry before it (#2191).
 *   The same token `versionOf` returns and `If-Match` compares, so "list the
 *   history", "restore to this version" and "refuse my stale write" speak one
 *   vocabulary. It is therefore the cursor: `ORDER BY id` is creation order
 *   because `ulid()` is monotonic, and `OUTBOX_ENTITY_INDEX` makes the walk a
 *   seek.
 */
export const timelineEntry = z.object({
  id: eventId,
  type: eventType,
  occurredAt: instant,
  actor,
  /**
   * Why this entry could not be read whole (#1636). ABSENT on every row the kernel
   * wrote, which is what "decoded whole" looks like, so a healthy page reads exactly
   * as it did before.
   *
   * An entity's history is a LIST, and a strict decode let one row whose JSON would
   * not parse throw for the whole page — and end a cause walk in an exception rather
   * than at the link it could not read. So the read is tolerant and SAYS SO: every
   * column that did not decode is named here, and its field comes back EMPTY rather
   * than guessed at — `actor` as the self-naming `{ system: 'undecodable' }` marker,
   * a JSON field as `null`. Every field still satisfies this schema; a row whose id,
   * type, time or PII class does not is never returned as one of these at all.
   *
   * On a history entry this is what separates an undecodable `payload` from an
   * ERASED one: both read `null`, and only an erasure is a fact about the event.
   *
   * Reachable without a forge: `importDump` replays a dump's rows verbatim.
   */
  decodeError: z.string().min(1).optional(),
});
export type TimelineEntry = z.infer<typeof timelineEntry>;

/**
 * A timeline entry plus what a history VIEW needs — the second layer of #800.
 *
 * `timelineEntry` answers *Anna touched this at 14:02*. A history strip has to
 * answer *Anna changed Status from Lead to Customer*, and the outbox already
 * holds the rest of that. Two of these fields have a nullable that is a fact
 * rather than a gap:
 *
 * - **`payload` is null after an erasure.** A shred nulls the payload and keeps
 *   the row (§5.3: "pseudonymous keys and transaction facts remain"), so a
 *   history correctly degrades to "someone changed this, then". A renderer must
 *   expect the null; it is a supported result, not an error.
 * - **`authorization` is null when UNRECORDED** — a row written before K-34
 *   added the column — which is a different fact from an empty list (checked
 *   nothing). Keeping them distinct is the whole reason the column is nullable
 *   in the DDL.
 *
 * Field-level "X → Y" is reconstructed by diffing consecutive payloads: nothing
 * stores a before-state. For the few fields a history strip actually shows
 * (status, owner, value), emitting the previous value explicitly in the fat
 * payload is more honest than making every reader diff — a per-vertical call.
 */
export const historyEntry = timelineEntry.extend({
  payload: z.unknown(),
  authorization: z.array(eventAuthorization).nullable(),
  /**
   * The staff actor behind this entry (K-42), or null — which here means
   * "nobody was impersonating", the ordinary case, rather than "unrecorded".
   * A history strip that cannot show this shows a customer's own name against a
   * change their support engineer made.
   */
  impersonation: impersonationStamp.nullable(),
  /**
   * The app that made this change FOR the person (#3176), or null — which, like
   * `impersonation`'s null, is a fact: nobody acted for anyone, the person (or the
   * actor named) acted directly. It is never "unrecorded": every row written before the
   * column predates the possibility of a delegated call. Without it, a note an app wrote
   * for Ada reads exactly like one Ada wrote herself.
   *
   * Optional as well as nullable for version skew alone: an app running a kernel from
   * before the field answers without it, and a reader on newer contracts must still parse
   * that answer. Every `readHistory` from this version on sets it.
   */
  delegation: delegationStamp.nullable().optional(),
  piiClass,
  subjectId: dataSubjectId.nullable(),
  /**
   * The operation this entry was emitted from (#1231), or null. This null
   * honestly carries BOTH meanings the two fields above keep distinct: a
   * consumer-emitted event ran on behalf of no operation (a fact, like
   * `impersonation`'s null), and a row written before the column is unrecorded
   * (like `authorization`'s null). The spine cannot tell them apart after the
   * fact, and a renderer should say "—" rather than guess which it was.
   */
  operation: z.string().nullable(),
  /**
   * The version-registry id the emitting code ran as (#1242), or null — an
   * undeployed host (dev/sqlite with no configured id), a script deployed before
   * the SUBSTRAT_VERSION_ID binding, or a pre-column row; all honestly "no
   * version identity was present". Surfaced from the COLUMN only: the envelope
   * deliberately never carries it (#1250 — script configuration, not event data),
   * so this read is the one sanctioned way to join an event to its push.
   */
  version: z.string().nullable(),
  /**
   * The event this one was emitted in REACTION to (#1237), or null.
   *
   * The spine records what authority an operation held (`authorization`) and what
   * invocation it ran under (`operation`). Neither is cause: a consumer emits with
   * no operation at all, so the step from "this invoice exists" back to "because
   * that timesheet closed" was simply not written down, and a backwards walk had
   * to stop at the first consumer hop. This is that step.
   *
   * Stamped by the host whenever an emit happens while a delivery is in flight —
   * a module consumer or a connector/platform executor handling an event — which
   * is the only time a cause exists to record. Null therefore carries three
   * meanings the reader must not collapse: nothing was being delivered (an
   * operation emitted this directly, the ordinary case), or the row predates the
   * column. Where `operation` is also null and this is set, the pair is decisive:
   * the event came from a consumer, which neither field could establish alone.
   */
  causedBy: eventId.nullable(),
  /**
   * The INVOCATION this event was emitted during (#1237), or null.
   *
   * What `causedBy` cannot give: two events that came from the same call. A cause links
   * one event to one other; an invocation groups everything a single request did,
   * including what its consumers emitted in the same post-commit tail.
   *
   * Minted by the transport and carried on `InvokeOptions`, because nothing else could
   * be: the runtime's own request id is stamped by the log platform at ingestion, so no
   * vertical code can read it, and a trace does not cross the dispatch hop. The same id
   * goes into the invocation log line, which is what joins an event to the call's
   * duration and status.
   *
   * Null is two facts, as ever: the transport carried none (a seed, a test, an internal
   * call), or the row predates the column.
   */
  invocationId: z.string().nullable(),
  /**
   * This entry's place in its entity's own stream (K-75): the count of the entity's events up to and
   * including it, whatever their types. Null on a row
   * written before the column. Optional for version skew alone, as `delegation` is.
   */
  entitySeq: z.number().int().positive().nullable().optional(),
});
export type HistoryEntry = z.infer<typeof historyEntry>;

/**
 * One entry of a SCOPE-WIDE walk of the spine (#1582) — a timeline entry plus the
 * entity it is about.
 *
 * `timelineEntry` carries no entity because its read is per-entity and the caller
 * named it. A walk of everything since a watermark has to say which entity each
 * event was about, or a projection cannot route the event and a caller cannot run
 * a per-entity check against it. A nested `EntityRef` rather than two flat columns,
 * so `ctx.check(perm, entry.entity)` is the whole call.
 */
export const scopeTimelineEntry = timelineEntry.extend({ entity: entityRef });
export type ScopeTimelineEntry = z.infer<typeof scopeTimelineEntry>;

/**
 * `historyEntry` plus the entity it is about (#1582) — the scope-wide counterpart of
 * the per-entity history read. Every nullable keeps the meaning `historyEntry`
 * documents; walking the scope rather than one entity changes none of them.
 */
export const scopeHistoryEntry = historyEntry.extend({ entity: entityRef });
export type ScopeHistoryEntry = z.infer<typeof scopeHistoryEntry>;

/**
 * Why a causal walk stopped (#1237). The whole value of the view is in telling these
 * apart, so it is a named reason rather than the absence of a next step.
 */
export const causeTerminal = z.enum([
  /**
   * The chain is complete: an operation emitted the first event directly, and the
   * walk can name the invocation and the actor that began everything downstream.
   */
  'operation',
  /**
   * The trail runs out. The first event carries neither a cause nor an operation,
   * which means something emitted it — a consumer — before the cause was recorded
   * (pre-#1237). NOT the same as `operation`, and rendering it as one would present
   * a truncated chain as a whole story, which is the one thing this view must not do.
   */
  'unrecorded',
  /** The cap was reached. More chain exists above; ask for it with a higher limit. */
  'depth',
  /**
   * A cause named an event this scope's outbox does not hold — typically one the
   * retention prune removed after it was drained to the lake (#1334), where it still is.
   * Reported rather than smoothed over: silently stopping here would look exactly like
   * a complete chain.
   *
   * Also the ending when the last entry's cause could not be DECODED (#1636 — its
   * `decodeError` names `caused_by` or `operation`): the trail cannot be followed
   * further, and reading the undecodable cause as a null one would call a fragment
   * a complete chain.
   */
  'missing',
  /**
   * The walk met an event it had already passed. Impossible on a sound spine — ids
   * are monotonic and a cause is always older — so this is an integrity failure,
   * not a long chain: reporting it as `depth` would invite the reader to "ask for
   * more", and there is no more to ask for.
   */
  'cycle',
  /**
   * #1705: the cause is an event ANOTHER vertical exported, and this scope received it.
   * The chain continues in the producer's scope, which `causeChain.imported` names. It is
   * not `missing`: nothing is wrong with the record, the trail simply leaves this app.
   */
  'imported',
]);
export type CauseTerminal = z.infer<typeof causeTerminal>;

/**
 * One event's causal chain, newest first (#1237) — the walk backwards this whole
 * feature exists for: "this invoice exists; what started that?"
 *
 * `chain[0]` is the event asked about and each entry caused the one before it, so the
 * last entry is as far back as the spine can say. `terminal` says WHY it is the last,
 * and a reader must not treat the five reasons alike.
 */
export const causeChain = z.object({
  chain: z.array(historyEntry),
  terminal: causeTerminal,
  /**
   * #1705: where the trail continues, when `terminal` is `imported`: the producer's event id,
   * its vertical and its scope. Absent on every other ending.
   */
  imported: z.object({ eventId, vertical: z.string().min(1), scopeId }).optional(),
});
export type CauseChain = z.infer<typeof causeChain>;

/**
 * How one consumer's delivery of one event stands (#1237).
 *
 * `_substrat_deliveries.delivered_at` carries TWO readings — when a terminal row was
 * delivered, and when a still-retrying row was last attempted — because the column
 * predates retry state and is NOT NULL. A view that printed it as "delivered at"
 * would date a delivery that has not happened, so the state is resolved here and the
 * timestamp is labelled by it.
 */
export const deliveryState = z.enum([
  /** Ran, and did not throw. */
  'delivered',
  /** Ran, threw, and will be tried again — `attempts` says how often it has run. */
  'retrying',
  /** Ran, threw, and will not be tried again. The failure stands. */
  'dead',
]);
export type DeliveryState = z.infer<typeof deliveryState>;

/**
 * An executor delivery's persisted consumer key (#1645). Registration accepts any
 * string ID, so the decoder must accept an empty suffix or a newline as well.
 * This is a distinct brand: an executor key cannot stand in for a module ID.
 */
export const executorConsumerId = z.string().startsWith('executor:').brand<'ExecutorConsumerId'>();
export type ExecutorConsumerId = z.infer<typeof executorConsumerId>;

/** A contract handler's persisted key, separate from a source import in the same module. */
export const useConsumerId = z.string().startsWith('use:').refine((key) => {
  try {
    const parts: unknown = JSON.parse(key.slice('use:'.length));
    return Array.isArray(parts) && parts.length === 3 && moduleId.safeParse(parts[0]).success &&
      parts.slice(1).every((part) => typeof part === 'string' && part.length > 0);
  } catch {
    return false;
  }
}).brand<'UseConsumerId'>();
export type UseConsumerId = z.infer<typeof useConsumerId>;

/** The consumer keys that `_substrat_deliveries.consumer_module` holds. */
export const deliveryConsumer = z.union([moduleId, executorConsumerId, useConsumerId]);
export type DeliveryConsumer = z.infer<typeof deliveryConsumer>;

/** Read the registered executor ID; a module consumer has none. */
export function parseExecutorConsumer(consumer: string): string | undefined {
  const parsed = executorConsumerId.safeParse(consumer);
  return parsed.success ? parsed.data.slice('executor:'.length) : undefined;
}

export const eventDelivery = z.object({
  /** The module, executor or contract handler this row is about. */
  consumer: deliveryConsumer,
  state: deliveryState,
  /** Delivered: when. Retrying or dead: when it was last attempted. */
  at: instant,
  /** The thrown message, for a row that is not `delivered`. */
  error: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  /**
   * The invocation the attempt `at` dates ran in (#1525), or null.
   *
   * NOT the event's — that one is on the outbox, and a delivery already joins to it
   * through its event id. This is the call that attempted the DELIVERY, which for an
   * executor is a different fact: attempt one runs in the emitting call's post-commit
   * tail, and every retry after it in a drain that is another call or none. It moves
   * with the row, like `at`, `error` and `attempts`, so it describes the latest
   * attempt rather than the first.
   *
   * Null is two facts, as ever: the attempt carried no call (a scheduled drain, an
   * alarm, a seed, an attachment RPC), or the row predates the column.
   */
  invocationId: z.string().nullable(),
  /**
   * Why this delivery could not be read whole (#1643). ABSENT on every row the kernel
   * wrote. A nullable column that broke its schema reads as `null` beside this reason;
   * `state` is resolved from the stored `next_attempt_at` and `error`, so it stays the
   * fact even when `error` itself did not decode. A row whose consumer, time or
   * `attempts` does not decode is never returned as one of these at all.
   */
  decodeError: z.string().min(1).optional(),
});
export type EventDelivery = z.infer<typeof eventDelivery>;

/**
 * One event and what it set off (#1237) — the forward half of the causal spine, and
 * the honest answer to "expand this invocation".
 *
 * Assembled from what is already recorded rather than from spans: which consumers the
 * event reached (`_substrat_deliveries`), and which events they emitted in turn
 * (`caused_by`, #1437). What it is NOT is a timing waterfall — nothing in the platform
 * emits a span for an operation, a permission check or an engine call, so those steps
 * have no duration to draw and this does not pretend otherwise.
 */
export interface EventEffects {
  event: HistoryEntry;
  /**
   * The consumers this event reached.
   *
   * EMPTY IS AMBIGUOUS and the reader must be told so: no consumer declares this type,
   * or dispatch has not run yet. The delivery table records arrivals, not the absence
   * of them, and nothing here can tell the two apart.
   */
  deliveries: EventDelivery[];
  /** The events emitted in reaction to this one, each with its own effects. */
  effects: EventEffects[];
}

/** How far the forward walk got, with the same care as `causeTerminal`. */
export const effectsTerminal = z.enum([
  /** Everything reachable was walked. The tree is whole. */
  'complete',
  /** The cap was reached; more exists below. */
  'depth',
  /** The event asked about is not in this scope's outbox. */
  'missing',
  /**
   * An event was reached twice. Impossible on a sound spine — a cause is always older
   * than what it caused — so this is an integrity failure rather than a big tree, and
   * is named as one instead of inviting a reader to ask for a higher limit.
   */
  'cycle',
]);
export type EffectsTerminal = z.infer<typeof effectsTerminal>;

export interface EffectsTree {
  root: EventEffects | null;
  terminal: EffectsTerminal;
  /** Events in the tree, the root included — what the cap was spent on. */
  count: number;
}

/**
 * Everything one call emitted (#1237), oldest first — `readInvocation`'s answer.
 *
 * The read neither walk can make: the two follow cause, so both miss a SIBLING, and
 * two events one operation emitted independently are most of "what did this request
 * do". Consumers' emits in the same post-commit tail share the id and are included.
 */
export interface InvocationEvents {
  events: HistoryEntry[];
  /**
   * The call did MORE than is shown. A different claim from "the call did this much",
   * and a reader must be told which one they are looking at.
   */
  truncated: boolean;
}

/**
 * One delivery that gave up (#1525), with enough of its event to find it again —
 * `readDeadLetters`' entry.
 *
 * The scope-wide read `walkEventEffects` could not be: that walk reaches a delivery
 * only THROUGH its event, so a dead letter was visible only to someone who already knew
 * which record to open. An in-scope consumer does not retry, so one failure is terminal
 * and these rows wait for a human.
 *
 * No payload, deliberately. The envelope is enough to open the event's own reads, and a
 * list that decoded every payload would be a disclosure decision per row.
 */
export const deadLetter = z.object({
  eventId,
  eventType,
  occurredAt: instant,
  /** The entity the event was about — what a reader opens next. */
  entity: entityRef,
  /**
   * The call the EVENT came from (#1237). Null for a seed or internal call, or an
   * event older than the column.
   *
   * It is not, in general, the call that attempted the delivery — see
   * `attemptInvocationId`, which is. This one said it was until #1525 put the
   * delivery's own id beside it, and the rows in this very list are where the two
   * come apart most often.
   */
  invocationId: z.string().nullable(),
  /**
   * The call the LAST attempt ran in (#1525) — the one that gave up, since these rows
   * are terminal. Pairs with `at`, which is when that attempt happened.
   *
   * Usually NOT `invocationId`: an executor's first attempt runs in the emitting
   * call's post-commit tail, and every retry after it in a drain that is a different
   * call or none. A row that exhausted its attempts therefore most often names a
   * later call, or null. An in-scope consumer does not retry, so for those two the
   * ids do agree — and that agreement is a fact about consumers, not a rule.
   *
   * Null is two facts: the attempt carried no call (a drain, an alarm, a seed), or
   * the row predates the column.
   */
  attemptInvocationId: z.string().nullable(),
  /** The module, executor or contract handler that gave up. */
  consumer: deliveryConsumer,
  /** When it was last attempted, which for a dead row is when it gave up. */
  at: instant,
  error: z.string(),
  attempts: z.number().int().nonnegative(),
  /**
   * Why this row could not be read whole (#1643). ABSENT on every row the kernel wrote.
   * Only the two invocation ids are nullable columns, so those are what can come back
   * `null` beside this reason; a row whose event id, type, time, entity, consumer, error
   * or `attempts` does not decode is never returned as one of these at all.
   */
  decodeError: z.string().min(1).optional(),
});
export type DeadLetter = z.infer<typeof deadLetter>;

/**
 * One event as it leaves the scope for Tier 2 (#1334) — the exact-history lake
 * the master plan commits to (§5.3: "domain events → Pipelines → Iceberg on R2").
 *
 * Everything the envelope holds, because the lake is where reporting,
 * reconciliation and audit are answered and a field dropped here cannot be
 * recovered later. In particular it carries:
 *
 * - **`subjectId`**, the pseudonymous erasure key. A shred erases Tier 1's
 *   payload; the lake copy has to be reachable too, and this is the column that
 *   makes "delete every row for this subject" expressible there. Shipping
 *   payloads without it would put personal data somewhere an erasure cannot
 *   follow — so the key travels with them, always.
 * - **`authorization`, `impersonation`, `operation`, `version`** — the K-34 chain,
 *   the K-42 stamp and the signals dimensions, whose nulls stay facts on the way
 *   out exactly as `historyEntry` documents them.
 * - **`causedBy`** (#1237) — the event this one was emitted in reaction to. Tier 2
 *   is where a causal walk over MANY scopes or a long history is answerable at
 *   all, so the one column that makes the walk possible cannot be the one the
 *   drain drops. It was: the outbox has carried `caused_by` since #1237 and the
 *   generated stream schema declares it, while this shape did not — so the lake's
 *   column would have been null on every row, reading as "nothing ever had a
 *   cause" rather than "we never shipped it". The schema gate pins the declared
 *   columns to the adapters' DDL; nothing pins them to what this type can supply.
 */
// Built from the SHAPE, not from `domainEvent` — and deliberately not as an
// intersection of the two. `operation` is `.optional()` on the envelope and
// nullable here, and an intersection requires a value to satisfy BOTH sides: the
// one thing this schema exists to carry, a drained row whose `operation` is null,
// is exactly what such a schema would reject. Re-applying `piiInvariant` keeps the
// PII rule the envelope's own — a `direct` class must still name a subject.
export const drainedEvent = domainEventShape
  .extend({
    /**
     * The `invoke()` string this event was emitted from (#1231), or null — two
     * facts the spine cannot separate afterwards: a consumer emitted it (no
     * operation ran), or the row predates the column.
     *
     * `.min(1)` because the envelope's own `operation` carries it: the drain
     * WIDENS absent to null, and widening that far would also admit `''`, which
     * is neither a fact nor an operation — just a row nothing can be grouped by.
     */
    operation: z.string().min(1).nullable(),
    /**
     * The version the emitting code was deployed as (#1242), or null. Read from
     * the outbox COLUMN, never the envelope — #1250 kept it off `domainEvent` on
     * purpose (script configuration, not event data), so a drain is one of the
     * few sanctioned joins from an event to its push. `.min(1)` for the reason
     * `operation` carries it: "no version identity was present" is spelled null,
     * and an empty string is a third spelling of it that nothing should have to
     * handle.
     */
    version: z.string().min(1).nullable(),
    /**
     * The event this one was emitted in REACTION to (#1237), or null. Read from
     * the outbox COLUMN, on `version`'s precedent rather than `operation`'s: the
     * host stamps it during a delivery, so it is no more part of the envelope
     * module code hands in than the script a push deployed.
     *
     * Null carries the three meanings `historyEntry` sets out and a reader must
     * not collapse — nothing was being delivered (an operation emitted this
     * directly, the ordinary case), or the row predates the column. Where
     * `operation` is null and this is set, the pair is decisive: the event came
     * from a consumer, which neither field establishes alone.
     */
    causedBy: eventId.nullable(),
    /**
     * #1237, and here for the reason `causedBy` is (#1471): an event that leaves for
     * the lake without it loses the grouping permanently. A cause survives the trip and
     * the call it belonged to would not, so the lake could say what set an event off
     * and never which request did it.
     */
    invocationId: z.string().nullable(),
    /**
     * The W3C trace id (`traceparent`'s 32 lowercase hex) of the call this event was emitted
     * during, or null: the request's trace, which the router starts or continues and every hop
     * after it carries. What `invocationId` cannot give: the invocation names one call in one
     * scope, while a trace crosses the router, calls between apps and the broker, so it is the
     * key a reader follows from one app's events to another's. Carried into the lake so a trace
     * is followed past Workers Logs' retention.
     *
     * Null is three facts: the call carried no trace (a seed, a test, an internal call, an
     * alarm-driven drain), or the row predates the column. Optional, unlike the columns above,
     * because a control plane reads drained events from a deployed app that may predate it.
     */
    traceId: z
      .string()
      .regex(/^[0-9a-f]{32}$/)
      .nullable()
      .optional(),
  })
  .superRefine(piiInvariant);
export type DrainedEvent = z.infer<typeof drainedEvent>;

/**
 * `redrainEvents` input (#1334): reopen rows stamped strictly before this instant.
 *
 * `instant`, so it is the same ISO 8601 shape `drained_at` holds and the adapters' string
 * comparison stays a time comparison. Required with no default on purpose — see the
 * contract in the kernel: the instant IS the guard against reopening rows that already
 * reached the rebuilt table.
 */
/**
 * How many rows one `redrainEvents` call reopens at most (#1334).
 *
 * "Every stamped row before an instant" reaches back the whole retention window (#1334):
 * on a busy scope a single UPDATE would scan and rewrite months of history, and on the Durable-Object host that is one request against a fixed budget —
 * it would fail, and fail again on every retry, so the scope could never make progress.
 * A bounded call always finishes, which is what makes the operation retryable at all.
 *
 * The protocol is therefore a LOOP, not a single shot: call until it returns 0. A call
 * that returns the cap has almost certainly left rows behind; one that returns fewer has
 * not, and the final 0 is the only proof the window is exhausted.
 */
export const REDRAIN_BATCH = 5_000;

/**
 * `countOnly` (#1545): answer how many rows the window holds and reopen NOTHING.
 *
 * Optional, and absent means the reopen this verb has always performed — so every caller
 * written before it keeps its behaviour. It exists because a dry run had no way to ask the
 * one question it is run to answer: `redrainEvents` only ever reopened, so a caller could
 * either learn the number by changing the rows or learn nothing. `pnpm lake:redrain
 * --dry-run` was the honest version of the second.
 *
 * A count is UNBOUNDED where the reopen is batched at `REDRAIN_BATCH`: an aggregate
 * materialises no rows, so the Durable-Object request budget that forces the batch does not
 * apply. It therefore answers for the WHOLE window in one call — which is also why it is not
 * comparable to a single reopen call's return value, only to the sum of the loop.
 */
export const redrainEventsInput = z.object({ drainedBefore: instant, countOnly: z.boolean().optional() });
export type RedrainEventsInput = z.infer<typeof redrainEventsInput>;

