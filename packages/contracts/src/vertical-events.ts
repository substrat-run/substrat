import { z } from 'zod';
import { eventId, instant, permissionKey, scopeId, tenantId, verticalSlug } from './ids.js';
import { entityRef, eventType } from './events.js';

// Cross-vertical event delivery (#1705): the three messages the platform carries between a
// producer vertical's scope and a consumer vertical's scope in the same tenant.
//
// The shape of the whole thing, so the schemas below read in context. An export is a
// declaration over the producer's OWN outbox, which is retained, so nothing new is written
// when an exported event commits. The platform sweep asks the consumer where it got to
// (`importState`), reads the producer's outbox after that watermark (`exportRead`), and
// hands the batch to the consumer (`importBatch`). The consumer runs its handlers and moves
// its watermark in the same store as their writes. Because the consumer holds the cursor,
// a restore of the consumer rewinds the cursor and the data together, and a consumer
// installed after the producer starts from the beginning of the exported history.

/**
 * One exported event as it crosses (#1705): the domain fact, and not the producer's
 * record of who was allowed to cause it.
 *
 * Deliberately NOT the envelope (`domainEvent`). `actor`, `authorization` and
 * `impersonation` describe authority inside the producer's scope: a principal id that
 * means nothing to another vertical and identifies a person to anyone who can join it
 * back, the K-34 chain, and a staff session. None of that is the consumer's to hold. So is
 * `piiClass`: only `none` crosses, so the field would carry one value. `subjectId` crosses
 * neither, because a `none` event has none.
 *
 * `hops` is how many vertical boundaries this event's cause chain has crossed, counting
 * this one. It is what breaks a P ↔ C loop. The in-scope cascade cap only defers a round
 * to the next call, so it would let two verticals feed each other forever at sweep pace.
 *
 * `sequence` is the event's place in its entity's own stream (K-75): `number` is the kernel's count of
 * that entity's events, and `previous` the number of the last one before it that THIS receiver was due,
 * `null` when it is the first. A receiver keeping a copy holds `previous` already, or it has missed
 * something and reads the entity again. Two numbers, because a receiver sent only some of an entity's
 * event types sees jumps in `number` that are no loss. Absent when the platform cannot say: an event
 * from before the numbers, or one relayed without knowing what the receiver subscribes to. An event
 * that was due and withheld counts, so the receiver reads it as the loss it is.
 */
export const exportedEvent = z.object({
  id: eventId,
  type: eventType,
  schemaVersion: z.number().int().positive(),
  occurredAt: instant,
  entity: entityRef,
  payload: z.unknown(),
  hops: z.number().int().positive(),
  sequence: z.object({ number: z.number().int().positive(), previous: z.number().int().positive().nullable() }).optional(),
  /**
   * D-89 (row 14 step 2): the contract member this event is, stamped by the producer's platform from
   * the offer its running code makes, for a receiver bound to it for that contract. The receiver runs
   * the handlers it declares for the member (`events.uses`). Absent for every other event, and an
   * older receiver strips it.
   */
  offered: z.object({ contract: z.string().min(1), event: z.string().min(1) }).optional(),
});
export type ExportedEvent = z.infer<typeof exportedEvent>;

/**
 * Why an event of a type the consumer asked for was not released to it (#1705).
 *
 * Each is PERMANENT for that event, which is what licenses stepping the watermark
 * past it: the classification, the version and the cause chain are all fixed once
 * the row is written, so asking again cannot change the answer. Authority is
 * deliberately NOT a reason here. It can change, so a missing key pauses the whole
 * edge (`paused`) instead of dropping what arrived while it was missing.
 *
 * - `pii`: the row is classified other than `none`. Only textless events cross.
 * - `version`: the row's schemaVersion is not the one the consumer declares (K-39:
 *   a strict parse on the other side would reject it, so it is never handed over).
 * - `cascade`: the cause chain has already crossed the maximum number of vertical
 *   boundaries.
 * - `undecodable`: the stored row does not decode (#1636). The decode is pure, of text
 *   already written, so a retry cannot succeed. The in-scope consumers dead-letter the same
 *   row for the same reason.
 */
export const withheldReason = z.enum(['pii', 'version', 'cascade', 'undecodable']);
export type WithheldReason = z.infer<typeof withheldReason>;

/**
 * A withheld row, named but not carried: no payload crosses. The fields are the stored
 * columns, read leniently, because an `undecodable` row is the one whose columns may be
 * exactly what failed. The consumer journals this as a dead letter, so its operator sees
 * that something was sent and not delivered.
 */
export const withheldEvent = z.object({
  id: eventId,
  type: z.string().min(1),
  schemaVersion: z.number().int(),
  occurredAt: z.string().min(1),
  entity: z.object({ entityType: z.string().min(1), entityId: z.string().min(1) }),
  reason: withheldReason,
});
export type WithheldEvent = z.infer<typeof withheldEvent>;

/** One (type, version) a consumer declares it receives from a given producer. */
export const wantedEvent = z.object({
  type: eventType,
  schemaVersion: z.number().int().positive(),
});
export type WantedEvent = z.infer<typeof wantedEvent>;

/**
 * The producer-side read (#1705): what the platform asks a producer scope for.
 *
 * `consumer` is the receiving vertical's slug, asserted by the platform from its directory
 * and never taken from either vertical. `wants` is what the consumer declares, and it is a
 * request, not an authority: the producer answers from its own running `exports`, so a type
 * it does not export is never released however it is asked for.
 */
/**
 * D-89 (row 14 step 2): one type a consumer takes as a member of a contract, with the contract and
 * member the directory read off the producer's running offer.
 */
export const offeredMember = z.object({ type: eventType, contract: z.string().min(1), event: z.string().min(1) });
export type OfferedMember = z.infer<typeof offeredMember>;

export const exportReadInput = z.object({
  consumer: verticalSlug,
  /** The consumer's watermark: the last event id it has taken from this producer, or null. */
  after: eventId.nullable(),
  wants: z.array(wantedEvent).min(1),
  limit: z.number().int().min(1).max(1000),
  /**
   * Every type the consumer subscribes to, for a read whose `wants` names fewer: the relay's, which
   * reads one event. It decides `sequence.previous` and releases nothing. `null`: not known, so no
   * `sequence` is sent. Absent: `wants` is all of it.
   */
  due: z.array(eventType).nullable().optional(),
  /**
   * D-89 (row 14 step 2): the wanted types the consumer takes as members of a contract, each with
   * the contract and member the directory read off this app's running offer. A type listed here is
   * released to a consumer bound to this scope for that contract (a live bound marker) without the
   * export's `readPermission`, and each event of it carries `offered`. An older producer strips it,
   * and then asks for the key, as it always did.
   */
  offered: z
    .array(offeredMember)
    .refine((rows) => new Set(rows.map((r) => r.type)).size === rows.length, { message: 'a type is offered as one member' })
    .optional(),
});
export type ExportReadInput = z.infer<typeof exportReadInput>;

/**
 * The producer's answer (#1705).
 *
 * `next` is the watermark the consumer should hold once it has taken this batch: the id of
 * the last row the read WALKED, released or withheld. A withheld row is stepped over
 * because its reason is permanent. A paused edge answers with `next === after` and no
 * events: the read walked nothing, so the producer's outbox keeps the backlog.
 *
 * `paused` lists the keys the consumer's principal does not hold here. `unexported`
 * lists what the consumer wants and this producer does not export at all. That is
 * reported rather than paused, because a consumer may declare an import its producer has
 * not shipped yet.
 */
export const exportedBatch = z.object({
  events: z.array(exportedEvent),
  withheld: z.array(withheldEvent),
  unexported: z.array(wantedEvent),
  paused: z.object({ missing: z.array(permissionKey).min(1) }).nullable(),
  next: eventId.nullable(),
  /** The read stopped at `limit`, so more rows may be waiting. */
  more: z.boolean(),
});
export type ExportedBatch = z.infer<typeof exportedBatch>;

/** One producer a consumer scope has taken events from, and how far (#1705). */
export const importCursor = z.object({
  source: scopeId,
  vertical: verticalSlug,
  cursor: eventId.nullable(),
  updatedAt: instant.nullable(),
});
export type ImportCursor = z.infer<typeof importCursor>;

/**
 * What a consumer scope says about itself before a pass (#1705): what its RUNNING code
 * imports, and its watermark per producer. Both come from the consumer, not the registry,
 * because the version serving the scope is the one whose handlers will run.
 */
export const importState = z.object({
  consumes: z.array(z.object({ from: verticalSlug, type: eventType, schemaVersion: z.number().int().positive() })),
  cursors: z.array(importCursor),
});
export type ImportState = z.infer<typeof importState>;

/**
 * The batch handed to the consumer (#1705).
 *
 * `after` is a compare-and-set: the consumer applies the batch only if its watermark for
 * this source is still `after`. Two overlapping passes (a sweep that outruns its interval)
 * would otherwise each apply what they read, and the one that read less would move the
 * watermark BACKWARDS. The redelivery that caused would be absorbed by the delivery
 * journal, but it is still work nobody asked for.
 */
export const importBatch = z.object({
  source: z.object({ vertical: verticalSlug, scopeId }),
  after: eventId.nullable(),
  next: eventId,
  events: z.array(exportedEvent),
  withheld: z.array(withheldEvent),
});
export type ImportBatch = z.infer<typeof importBatch>;

/**
 * An event another app's broker PUSHED to this scope (K-74, #3492), as the receiving broker
 * hands it to the scope's import door: a batch with no watermark. The pull path's batch is a
 * compare-and-set on the producer's watermark and moves it; a pushed event may arrive ahead
 * of an earlier one, so it moves nothing. It is journaled by event id like any import, so the
 * pull path finds it a duplicate when it reaches it.
 */
export const pushedImport = importBatch.omit({ after: true, next: true });
export type PushedImport = z.infer<typeof pushedImport>;

/**
 * What applying one batch did (#1705).
 *
 * `stale`: the compare-and-set refused the batch, and nothing ran. `paused`: this scope
 * refused the producer at its door. The producer is not a declared peer here, or its kill
 * switch is off, so nothing ran, the watermark did not move, and the producer's outbox keeps
 * the backlog until the peer is admitted again. It is the consumer side's twin of
 * `ExportedBatch.paused`.
 */
export const importResult = z.object({
  delivered: z.number().int().nonnegative(),
  deadLettered: z.number().int().nonnegative(),
  /** Events already journaled here, from an earlier pass, and skipped. */
  duplicates: z.number().int().nonnegative(),
  withheld: z.number().int().nonnegative(),
  cursor: eventId.nullable(),
  stale: z.boolean(),
  paused: z.object({ reason: z.string().min(1) }).nullable(),
});
export type ImportResult = z.infer<typeof importResult>;

/**
 * The event an import handler is handed (#1705): the crossed fact plus where it came from.
 *
 * `source` is platform-asserted, from the directory: the producer's vertical and the scope
 * that emitted it. It is DATA, never authority. What the handler may do in its own scope is
 * decided by its own checks, against the grants its scope gave the producer's principal.
 */
export type ImportedEvent = Omit<ExportedEvent, 'hops'> & {
  source: { vertical: string; scopeId: z.infer<typeof scopeId> };
};

/**
 * A withheld event as the receiving module is told of it (K-75, #4511): the row named and not carried,
 * and where it came from. What a module that keeps a copy needs to read the entity again when the
 * withheld event was its last: no later event will say so.
 */
export type WithheldImport = WithheldEvent & { source: ImportedEvent['source'] };

/** How many vertical boundaries a cause chain may cross before its next export is withheld. */
export const EXPORT_HOP_CAP = 8;

// -- the replay lever (#1705 PR 3) -----------------------------------------------------------

/**
 * What a replay costs, in the words a person is shown before they pull the lever. The literal
 * the request must carry (`acknowledge: 'rerun-handlers'`) stands for exactly this sentence.
 */
export const REPLAY_EFFECT =
  'handlers run again; anything they send or call outside this app happens again';

/** What a skip costs, in the words a person is shown before they pull the lever. */
export const SKIP_EFFECT =
  "the skipped events are never handed to this app's handlers, unless a later replay reaches back to them";

/**
 * Move a consumer's watermark on one edge (#1705 PR 3): the lever behind "replay from N" and
 * "skip to now".
 *
 * The edge is named by the PRODUCER's vertical slug. Which scope that is, is the platform's to
 * resolve from its directory, in the consumer's tenant, exactly as the sweep does. A caller
 * never names the producer's scope.
 *
 * - `replay`: re-deliver every event after `after` (`null`: the whole exported history). Each
 *   importing module's handler runs AGAIN for every replayed event, and what it emits is a new
 *   event that fans out again. "Once per (event, module)" becomes "once per (event, module) per
 *   replay". Hence the acknowledgement, whose literal stands for `REPLAY_EFFECT`.
 * - `skip`: move the watermark forward to `through` (`'now'`: every event of an earlier millisecond
 *   than the skip's; one in the skip's own millisecond is delivered, never dropped), so
 *   what lies between is never delivered. Recoverable, since the producer's outbox keeps the
 *   events and a later replay reaches back to them. Still acknowledged, because nothing else
 *   tells the person that the app will simply not see those events.
 *
 * The mode is held to its direction: a replay refuses a target ahead of the watermark and a
 * skip refuses one behind it, so the acknowledgement a person gave always matches what moved.
 */
export const importCursorMove = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('replay'),
    from: verticalSlug,
    after: eventId.nullable(),
    acknowledge: z.literal('rerun-handlers'),
    reason: z.string().trim().min(1).max(500),
  }),
  z.object({
    mode: z.literal('skip'),
    from: verticalSlug,
    through: z.union([eventId, z.literal('now')]),
    acknowledge: z.literal('skip-events'),
    reason: z.string().trim().min(1).max(500),
  }),
]);
export type ImportCursorMove = z.infer<typeof importCursorMove>;

/**
 * The refusal a lever request without its acknowledgement gets (#1705 PR 3), or `null` when the
 * acknowledgement matches the mode. Said in the words the literal stands for, so a caller that
 * left it out is told what it would have agreed to, not that a string did not match.
 */
export function importCursorAcknowledgementMissing(raw: unknown): string | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as { mode?: unknown; acknowledge?: unknown };
  if (r.mode === 'replay' && r.acknowledge !== 'rerun-handlers') {
    return `a replay needs acknowledge: 'rerun-handlers' — ${REPLAY_EFFECT}`;
  }
  if (r.mode === 'skip' && r.acknowledge !== 'skip-events') {
    return `a skip needs acknowledge: 'skip-events' — ${SKIP_EFFECT}`;
  }
  return null;
}

/**
 * The far end's half of the lever (#1705 PR 3): the move, plus the producer the platform
 * resolved. A CP-less deployment has no directory to resolve it from, so the control plane
 * asserts it, as it asserts `ImportBatch.source`. `replayId` is the act the platform's admin
 * rows already name, so the rows the far end moves aside carry the same id.
 */
export const importCursorMoveAt = z.object({
  move: importCursorMove,
  source: z.object({ vertical: verticalSlug, scopeId }),
  replayId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
});
export type ImportCursorMoveAt = z.infer<typeof importCursorMoveAt>;

/**
 * What a move did (#1705 PR 3).
 *
 * `replayId` names the act: the admin-log row carries it, and so does every journal row the
 * replay moved into `_substrat_import_replays`. A replay does not delete the record that a
 * delivery happened. It moves it aside, so the live journal can take the event again and the
 * evidence of the first delivery stays. `archived` counts what moved (0 on a skip).
 */
export const importCursorMoved = z.object({
  replayId: z.string().min(1),
  mode: z.enum(['replay', 'skip']),
  source: z.object({ vertical: verticalSlug, scopeId }),
  previous: eventId.nullable(),
  cursor: eventId.nullable(),
  archived: z.object({
    journal: z.number().int().nonnegative(),
    deliveries: z.number().int().nonnegative(),
  }),
  /**
   * #2114: present only when the move went through but its `applied` row could not be written
   * to the admin log, as `SystemSwitchResult.auditWarning`. Still a success: the watermark moved,
   * and the scheduled settle closes the intent as `unknown`.
   */
  auditWarning: z.string().optional(),
});
export type ImportCursorMoved = z.infer<typeof importCursorMoved>;

// -- edge health (#1705 PR 3) ----------------------------------------------------------------

/**
 * Where one edge stands, read live (#1705 PR 3). What a person needs is whether events are
 * getting through, and if not, why.
 *
 * - `caught-up`: the consumer has everything the producer releases to it.
 * - `behind`: events are waiting past the watermark. `lagMs` says how long the oldest has waited.
 *   A sweep takes them on its next pass unless something below is also true.
 * - `paused`: one side refuses the other. Either the producer does not grant the consumer's
 *   key, or the consumer's door has the producer switched off. Nothing is lost, and the backlog
 *   waits in the producer's outbox.
 * - `unresolved`: the platform cannot name both ends. The producer is not installed, or a
 *   vertical has two primary installs.
 * - `unavailable`: a side could not be ASKED (a transport error, or a deployment that predates
 *   the routes). This is not a healthy state and must never render as one. It says nothing about
 *   whether events are moving.
 */
export const edgeHealthState = z.enum(['caught-up', 'behind', 'paused', 'unresolved', 'unavailable']);
export type EdgeHealthState = z.infer<typeof edgeHealthState>;

export const edgeHealth = z.object({
  tenantId,
  consumer: z.object({ scopeId, vertical: z.string() }),
  /** `'*'`, with no scope: the consumer could not be asked, so no producer was named. */
  producer: z.object({ vertical: z.string(), scopeId: scopeId.nullable() }),
  state: edgeHealthState,
  /** The sentence a person reads. Set on every state but `caught-up`. */
  reason: z.string().nullable(),
  /** The consumer's watermark on this edge. `null`: it has taken nothing yet. */
  watermark: z.object({ cursor: eventId, updatedAt: instant.nullable() }).nullable(),
  /** The oldest event waiting past the watermark (released or withheld). */
  oldestPending: z.object({ id: eventId, occurredAt: z.string() }).nullable(),
  /** How long the oldest pending event has waited, in ms. `null` when nothing waits, or it is unknown. */
  lagMs: z.number().int().nonnegative().nullable(),
  /** Types the consumer imports that the producer does not export. Reported, not paused. */
  unexported: z.array(wantedEvent),
  /** The latest sweep pass that moved this edge. */
  lastDelivered: z.object({ at: instant }).nullable(),
  /** The latest sweep pass on this edge that did NOT deliver, if it is newer than the last one that did. */
  lastProblem: z
    .object({ at: instant, outcome: z.enum(['failed', 'skipped']), error: z.string().nullable() })
    .nullable(),
});
export type EdgeHealth = z.infer<typeof edgeHealth>;

/**
 * Every edge in one tenant (#1705 PR 3), read live. `history` is the sweep-run read that
 * supplies `lastDelivered` / `lastProblem`. If it fails, the live states still stand, and the
 * view says the history is missing rather than showing edges with no past.
 */
export const edgeHealthReport = z.object({
  tenantId,
  checkedAt: instant,
  edges: z.array(edgeHealth),
  /** Set when the tenant's importing apps could not be listed at all: no edge can be shown. */
  unavailable: z.string().nullable(),
  history: z.object({ available: z.boolean(), reason: z.string().nullable() }),
});
export type EdgeHealthReport = z.infer<typeof edgeHealthReport>;

// -- what the console and the dashboard say about an edge (#1705 PR 3) ------------------------
// One copy, because a tenant and an operator looking at the same edge must be told the same
// thing: the same label, the same tone, the same lag, and the same request behind the lever.

/**
 * How each state reads on a badge. `unavailable` is a side nobody could ask. It says nothing
 * about whether events move, so it is never `success`, and only a caught-up edge is green.
 */
export const EDGE_STATE: Record<EdgeHealthState, { tone: 'success' | 'warning' | 'danger'; label: string }> = {
  'caught-up': { tone: 'success', label: 'Caught up' },
  behind: { tone: 'warning', label: 'Behind' },
  paused: { tone: 'danger', label: 'Paused' },
  unresolved: { tone: 'warning', label: 'Unresolved' },
  unavailable: { tone: 'danger', label: 'Unavailable' },
};

/**
 * The badge one edge wears, which is its state's unless the consumer imports types its producer
 * does not export (`edge.unexported`). Those never arrive, so a caught-up edge carrying them is
 * not green: it is caught up on what is exported, and waiting forever on the rest.
 */
export function edgeBadge(edge: Pick<EdgeHealth, 'state' | 'unexported'>): { tone: 'success' | 'warning' | 'danger'; label: string } {
  const base = EDGE_STATE[edge.state];
  if (edge.unexported.length === 0 || base.tone !== 'success') return base;
  return { tone: 'warning', label: `${base.label} · ${edge.unexported.length} type(s) never arrive` };
}

/** The sentence naming what an edge's producer does not export, or null when it exports all of it. */
export function unexportedNote(edge: Pick<EdgeHealth, 'unexported' | 'producer'>): string | null {
  if (edge.unexported.length === 0) return null;
  const types = edge.unexported.map((w) => `${w.type} v${w.schemaVersion}`).join(', ');
  return `'${edge.producer.vertical}' does not export ${types} — this app imports it, and it never arrives until the producer exports it`;
}

/** How long the oldest waiting event has waited, in a person's words. */
export function lagText(ms: number | null): string | null {
  if (ms === null) return null;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/**
 * Whether a view of `scopeId` offers the lever on an edge: only on an edge INTO it (the watermark
 * is the consumer's), and only where both ends resolved and could be asked.
 */
export function leverOffered(edge: EdgeHealth, scopeId: string): boolean {
  return (
    edge.consumer.scopeId === scopeId &&
    edge.producer.scopeId !== null &&
    edge.state !== 'unresolved' &&
    edge.state !== 'unavailable'
  );
}

export type LeverMode = ImportCursorMove['mode'];

/** What a lever does, in the words the platform refuses a missing acknowledgement in. */
export const LEVER_EFFECT: Record<LeverMode, string> = { replay: REPLAY_EFFECT, skip: SKIP_EFFECT };

/** The request a dialog sends once the person has agreed: the whole history, or up to now. */
export function leverRequest(mode: LeverMode, from: string, reason: string): ImportCursorMove {
  return mode === 'replay'
    ? { mode: 'replay', from, after: null, acknowledge: 'rerun-handlers', reason: reason.trim() }
    : { mode: 'skip', from, through: 'now', acknowledge: 'skip-events', reason: reason.trim() };
}
