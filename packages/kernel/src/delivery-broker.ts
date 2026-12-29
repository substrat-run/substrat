/**
 * The delivery broker (K-74, rfc/broker-and-tenant-isolation.md §4): one per (tenant, app,
 * environment) (D-83, `brokerName`), and the owner of every message a scope sends once the scope has
 * handed it off.
 *
 * Not the local PEER broker (`@substrat-run/adapter-sqlite/vertical-broker`, #1706), which stands in
 * for the router on a call between apps. This one takes custody of what a commit left behind.
 *
 * What lives here is what both adapters share, so they cannot drift:
 *
 * - **The message** a scope hands off (`BrokerMessage`): an outbox row the scope emitted, or a
 *   platform intent it raised, carried whole as its row's JSON. The broker does not interpret it.
 * - **The scope's half** (`handoffBatch`, `advanceMarks`): which rows are due for handoff past the
 *   scope's marks, and how far an answer moves them. A mark is the greatest id handed off and
 *   acknowledged, per kind. Ids are the kernel's ulid, which only increases within a process and is
 *   seeded from the scope's newest id on wake, so `id > mark` is the same watermark
 *   `readScopeTimeline` walks. Nothing is written to the scope's own tables: the marks are a cache
 *   of what the broker holds (`BrokerStore.marks` is the authority), so a scope that lost them asks.
 * - **The broker's store** (`BrokerStore`): its own SQLite, which both adapters have, behind the
 *   three operations it needs. Acceptance is idempotent by message id, so a handoff repeated after a
 *   lost acknowledgement stores nothing twice and is acknowledged again.
 *
 * Delivery is effectively once inside the platform: dedup by id at every hop. Toward the internet it
 * is at least once (K-74). A broker delivers to the receivers it was given, one delivery per
 * (message, receiver), each under its subscription's policy (`delivery-policy.ts`, A4); with none it
 * holds what it accepted, bounded by `BROKER_HELD_RETENTION_MS`. Which receivers a message is owed is
 * the mode its handoff named (A5, `broker-modes.ts`). Its tables are `broker-schema.ts`.
 */
import { PRODUCTION_ENVIRONMENT, substratError, type SenderDelivery } from '@substrat-run/contracts';
import { clearedIntentPayload } from './email-intent.js';
import { migrateBrokerStore } from './broker-schema.js';
import {
  addBrokerCounts,
  nextBrokerCountShipAt,
  pruneBrokerCounts,
  carryBrokerCounts,
  readBrokerCounts,
  shipBrokerCounts,
  type BrokerCountDay,
  type BrokerCountOutcome,
  type BrokerLakeSink,
} from './broker-counts.js';
import {
  BROKER_DELIVERY_EVENT_MAX_MS,
  nextDeliveryEventShipAt,
  pruneBrokerDeliveryEvents,
  recordDeliveryEvents,
  shipBrokerDeliveryEvents,
  type BrokerDeliveryEventOutcome,
  type BrokerDeliveryEventSink,
} from './broker-delivery-events.js';
import {
  eraseSubjectFromBroker,
  screenErasedSubjects,
  type BrokerErasure,
  type BrokerErasureTarget,
} from './broker-erasure.js';
import {
  BROKER_TIMING,
  DEFAULT_DELIVERY_POLICY,
  backoffMs,
  classifyFailure,
  resolvePolicy,
  type BrokerTiming,
  type DeliveryPolicy,
  type DeliveryPolicyInput,
  type FailureClass,
} from './delivery-policy.js';
import { emittedHere } from './scope-copy.js';
import { LIVE_RECEIVER, PEER_RECEIVER, RELAYED_MODE_PREFIX, receiversFor, storedHandoffMode, type HandOffOptions } from './broker-modes.js';

/** What a scope hands off: an event it emitted, or a platform intent it raised. */
export type BrokerMessageKind = 'event' | 'intent';

export const BROKER_MESSAGE_KINDS: readonly BrokerMessageKind[] = ['event', 'intent'];

export interface BrokerMessage {
  /** The row's own id: the outbox event's, or the intent's. Dedup is by this, per broker. */
  id: string;
  kind: BrokerMessageKind;
  tenantId: string;
  scopeId: string;
  /** The event's `type`, or the intent's `kind`. */
  type: string;
  /** The row, as JSON text. The broker carries it and never parses it. */
  body: string;
  /** When the row committed: the event's `occurred_at`, the intent's `requested_at`. */
  committedAt: string;
  /**
   * The sender's ordering key (RFC §4.5): at a receiver whose subscription asks for order, messages
   * with one key are delivered one at a time, in id order. Absent: unordered everywhere.
   */
  key?: string;
  /**
   * #3488: epoch ms the sender's time to live ends, counted from the commit. A receiver that has not
   * taken it by then never gets it: its delivery goes to dead letter, and is not resent. Absent: the
   * message lives until the broker's own bounds.
   */
  expiresAt?: number;
  /**
   * #3488: `false` when the sender declared that a second delivery is not harmless outside the
   * platform. Absent: a repeat is safe. After an uncertain attempt the broker holds an unsafe
   * delivery in dead letter for an explicit resend or discard.
   */
  repeatSafe?: boolean;
  /**
   * #3474: the W3C trace id (#3386) of the request whose commit handed the message off, when the
   * handoff ran inside it and the row is that invocation's own. Absent on a retried handoff for an
   * earlier commit, and on an intent (its journal row names no invocation). Never decides anything.
   */
  traceId?: string;
  /** #3474: the invocation that wrote the outbox row (`invocation_id`), which joins to its trace. */
  invocationId?: string;
}

/** The broker's answer to a handoff: every id it now holds, a duplicate included. */
export interface HandOffAnswer {
  acked: string[];
}

/** The greatest id handed off and acknowledged, per kind. Absent: nothing yet. */
export type HandoffMarks = Partial<Record<BrokerMessageKind, string>>;

/** One broker, as a scope reaches it. */
export interface DeliveryBroker {
  /**
   * `options` (A5, #3471): the mode the scope handed these off under, which fixes the receivers each
   * is owed (`receiversFor`). Omitted, every receiver.
   */
  handOff(messages: readonly BrokerMessage[], options?: HandOffOptions): Promise<HandOffAnswer>;
  /** What this broker holds for one scope, so a scope that lost its marks resumes past them. */
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  /**
   * #3484: a subject's erasure reaching this broker's copies (`broker-erasure.ts`). The scope's
   * erasure calls it after its spine redaction and before the key is destroyed, so a throw here
   * refuses the erasure before its irreversible half.
   */
  eraseSubject(target: BrokerErasureTarget): Promise<BrokerErasure>;
}

/**
 * Where a broker delivers. A throw is a failure, of a kind `classifyFailure` reads from it: throw a
 * `DeliveryFailure` with the receiver's status (and `retryAfterMs` for a `Retry-After`) to say which.
 */
export interface DeliveryReceiver {
  deliver(message: BrokerMessage): Promise<void>;
}

/** What a broker answers every call with while it moves between its two forms (#3466). Nothing was taken. */
export const BROKER_MOVING = 'this delivery broker is being moved; ask again';

/** What it answers with while it is shut: asking again changes nothing before staff have opened it. Nothing was taken. */
export const BROKER_SHUT = 'this delivery broker is shut until staff open it';

/** How it begins what it answers a staff call it does not take, about where it lives; its reasons follow. */
export const BROKER_MOVE_REFUSED = 'broker move refused: ';

/**
 * What a call to a broker threw, as its caller passes it on: `conflict` for a staff call it refused, with its
 * reasons, and `unavailable` where the broker is being moved, or is shut. Read from the text, since a throw
 * keeps nothing else from one object to another.
 */
export const brokerErrorOf = (err: unknown): unknown => {
  if (!(err instanceof Error)) return err;
  const refused = err.message.indexOf(BROKER_MOVE_REFUSED);
  if (refused >= 0) return substratError('conflict', err.message.slice(refused));
  const text = [BROKER_MOVING, BROKER_SHUT].find((t) => err.message.includes(t));
  return text === undefined ? err : substratError('unavailable', text);
};

/** How many rows of each kind one handoff carries. A larger backlog follows in the next one. */
export const HANDOFF_BATCH = 50;

/** How many due messages one delivery pass attempts before it yields. */
export const BROKER_DELIVERY_BATCH = 50;

/** The waits after each failed handoff, as the scope retries it from its own alarm. */
export const HANDOFF_RETRY_MS: readonly number[] = [1_000, 5_000, 30_000, 2 * 60_000, 10 * 60_000];

/** How long a settled message is kept, for a duplicate handoff to find it (`BrokerTiming.deliveredRetentionMs`). */
export const BROKER_DELIVERED_RETENTION_MS = BROKER_TIMING.deliveredRetentionMs;

/** How long a message nobody delivers is held (a broker with no receiver): the K-70 bound. */
export const BROKER_HELD_RETENTION_MS = BROKER_TIMING.heldRetentionMs;

/** The wait after `attempts` failures, on a schedule: its last step repeats. */
export const retryAfter = (schedule: readonly number[], attempts: number): number =>
  schedule[Math.min(Math.max(attempts, 1), schedule.length) - 1]!;

/**
 * The broker's name in its namespace: one per (tenant, app, environment) (D-83, #3639).
 *
 * Production's is `<tenant>/<app>`, exactly what it was before environments, so an existing broker and
 * the messages it stores are addressed by the same name with no step by anyone. Naming no environment
 * names production. A named environment's is `<tenant>/<app>@<environment>`: an app's slug never holds
 * an `@` and an environment's name is a DNS label, so no named environment's broker can share a name,
 * and so an object, a queue, a pause or a dead letter, with production's.
 */
export const brokerName = (tenantId: string, app: string, environment?: string | null): string =>
  !environment || environment === PRODUCTION_ENVIRONMENT ? `${tenantId}/${app}` : `${tenantId}/${app}@${environment}`;

/**
 * The (tenant, app, environment) a broker's name says, `brokerName`'s inverse. `environment` is absent
 * for production's broker, so what a production broker reports is what it reported before. A name
 * that is not a broker's reads as its whole text for the tenant and an empty app.
 */
export function brokerIdsOf(name: string | undefined): { tenantId: string; app: string; environment?: string } {
  const at = name?.indexOf('/') ?? -1;
  if (at <= 0) return { tenantId: name ?? '', app: '' };
  const tenantId = name!.slice(0, at);
  const rest = name!.slice(at + 1);
  const env = rest.lastIndexOf('@');
  return env > 0 ? { tenantId, app: rest.slice(0, env), environment: rest.slice(env + 1) } : { tenantId, app: rest };
}

/**
 * The reads a handoff makes, one per kind, past the scope's marks. Every row is the scope's own:
 * `emittedHere` leaves out what a copy carried in, for intents as for events. (A copy's intents were
 * settled at load as not carried; one minted at the source after its last event compares above the
 * copy's key and is handed off once, settled.) K-74: with `events` false (the handoff owes them no
 * receiver, `eventsOwed`), the intents' read alone; the scope moves its event mark with
 * `pastUnowedEvents` instead.
 */
export function handoffQueries(
  marks: HandoffMarks,
  limit = HANDOFF_BATCH,
  events = true,
): { kind: BrokerMessageKind; sql: string; params: unknown[] }[] {
  return [
    ...(events
      ? [
          {
            kind: 'event' as const,
            sql: `SELECT * FROM _substrat_outbox WHERE id > ? AND ${emittedHere()} ORDER BY id LIMIT ?`,
            params: [marks.event ?? '', limit],
          },
        ]
      : []),
    {
      kind: 'intent',
      sql: `SELECT id, kind, payload, requested_by, impersonation, requested_at
              FROM _substrat_platform_requests WHERE id > ? AND ${emittedHere()} ORDER BY id LIMIT ?`,
      params: [marks.intent ?? '', limit],
    },
  ];
}

/** The scope's newest event of its own: one read down the outbox's key. */
export const NEWEST_EVENT_SQL = `SELECT id FROM _substrat_outbox WHERE ${emittedHere()} ORDER BY id DESC LIMIT 1`;

/**
 * K-74: the marks past the events a handoff owes no receiver (`eventsOwed`), from the scope's newest
 * event (`NEWEST_EVENT_SQL`). The events are not sent: the drain delivers them, and the broker would
 * hold them owed nothing. The mark moves all the same, so a lake or relay that comes on later is
 * owed only what follows, never what the drain already delivered. It never moves back.
 */
export function pastUnowedEvents(marks: HandoffMarks, newest: string | undefined): HandoffMarks {
  return newest !== undefined && newest > (marks.event ?? '') ? { ...marks, event: newest } : marks;
}

/**
 * #3488: the sender's delivery declaration of every type a scope's modules emit, as its handoff reads
 * them. Built once from the registered manifests (`senderDeliveryOf`).
 */
export type SenderDeliveryIndex = ReadonlyMap<string, SenderDelivery>;

/**
 * The declarations the registered modules make, by type. Two modules declaring one type differently
 * are refused, at registration: there is one sender's answer per message type.
 */
export function senderDeliveryOf(
  manifests: readonly { id: string; events: { emits: readonly { type: string; delivery?: SenderDelivery }[] } }[],
): SenderDeliveryIndex {
  const out = new Map<string, SenderDelivery>();
  const by = new Map<string, string>();
  for (const m of manifests) {
    for (const e of m.events.emits) {
      if (!e.delivery) continue;
      const seen = out.get(e.type);
      if (seen && JSON.stringify(seen) !== JSON.stringify(e.delivery)) {
        throw new Error(
          `senderDeliveryOf: '${e.type}' is declared with two deliveries, by ${by.get(e.type)} and ${m.id} — one type has one sender's answer`,
        );
      }
      out.set(e.type, e.delivery);
      by.set(e.type, m.id);
    }
  }
  return out;
}

/** The ordering key one outbox row carries under its type's declaration, or null for none. */
function keyOf(row: Record<string, unknown>, delivery: SenderDelivery): string | null {
  const key = delivery.key;
  if (key === undefined) return null;
  if (key === 'entity') {
    return typeof row.entity_type === 'string' && typeof row.entity_id === 'string' ? `${row.entity_type}:${row.entity_id}` : null;
  }
  // An erased payload is null: that message is unordered, as one with no key.
  if (typeof row.payload !== 'string') return null;
  let payload: unknown;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    return null;
  }
  const v = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>)[key.field] : undefined;
  return typeof v === 'string' && v !== '' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null;
}

/**
 * #3568: an intent row as the broker keeps it. A mail is handed off without its message and its
 * recipient, and a mail-in address request without its allowlist: no receiver reads an intent's body
 * (the live receiver reads the intent's state in its scope, the recorder keeps no body), and a broker
 * keeps what it holds for a day after delivery and two weeks as a dead letter, beyond the scope's clear.
 */
function intentForBroker(row: Record<string, unknown>, committedAt: string): Record<string, unknown> {
  if (typeof row.payload !== 'string') return row;
  const cleared = clearedIntentPayload(row.kind, row.payload, committedAt, 'handed-off');
  return cleared === null ? row : { ...row, payload: cleared };
}

/** A handoff read's rows, as the messages they become. */
export function messagesOf(
  kind: BrokerMessageKind,
  rows: readonly Record<string, unknown>[],
  ids: { tenantId: string; scopeId: string },
  /**
   * #3474: the invocation whose commit this handoff follows, and the trace it ran under. A row that
   * invocation wrote carries the trace; any other (a backlog from an earlier commit) does not, so a
   * message is never stamped with a trace it was not committed under.
   */
  commit?: { invocationId: string | null; traceId: string | null },
  /**
   * #3488: the sender's declarations by type. An event's declaration sets its key, its time to live
   * and whether a repeat is safe; an intent has none (the platform authors its kinds).
   */
  senders?: SenderDeliveryIndex,
): BrokerMessage[] {
  return rows.map((row) => {
    const invocation = typeof row.invocation_id === 'string' && row.invocation_id !== '' ? row.invocation_id : null;
    const traced = commit?.traceId && invocation !== null && invocation === commit.invocationId ? commit.traceId : null;
    const committedAt = String(kind === 'event' ? row.occurred_at : row.requested_at);
    const delivery = kind === 'event' ? senders?.get(String(row.type)) : undefined;
    const key = delivery ? keyOf(row, delivery) : null;
    const committedMs = Date.parse(committedAt);
    const expiresAt = delivery?.ttl && Number.isFinite(committedMs) ? committedMs + delivery.ttl.minutes * 60_000 : null;
    return {
      id: String(row.id),
      kind,
      tenantId: ids.tenantId,
      scopeId: ids.scopeId,
      type: String(kind === 'event' ? row.type : row.kind),
      body: JSON.stringify(kind === 'intent' ? intentForBroker(row, committedAt) : row),
      committedAt,
      ...(key === null ? {} : { key }),
      ...(expiresAt === null ? {} : { expiresAt }),
      ...(delivery?.repeatSafe === undefined ? {} : { repeatSafe: delivery.repeatSafe }),
      ...(invocation === null ? {} : { invocationId: invocation }),
      ...(traced === null ? {} : { traceId: traced }),
    };
  });
}

/**
 * How far an answer moves the marks: per kind, over the longest run of the batch, in id order, that
 * the broker acknowledged. A gap stops it, so an unacknowledged message is handed off again rather
 * than skipped.
 */
export function advanceMarks(
  marks: HandoffMarks,
  sent: readonly BrokerMessage[],
  answer: HandOffAnswer,
): HandoffMarks {
  const acked = new Set(answer.acked);
  const next: HandoffMarks = { ...marks };
  for (const kind of BROKER_MESSAGE_KINDS) {
    for (const m of sent.filter((s) => s.kind === kind).sort((a, b) => (a.id < b.id ? -1 : 1))) {
      if (!acked.has(m.id)) break;
      next[kind] = m.id;
    }
  }
  return next;
}

/** The SQL a broker store runs, over its own database. Both adapters have SQLite. */
export interface BrokerSql {
  run(sql: string, ...params: unknown[]): void;
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  /** Run `fn` in one transaction (`transactionSync` on the Durable Object, `db.transaction` on better-sqlite3). Nests. */
  transaction<T>(fn: () => T): T;
}

/** A subscription as the store knows it: its receiver's name and the policy it declared. */
export interface BrokerSubscriptionSpec {
  /** The receiver's name, unique per broker. A1's single receiver is `'default'`. */
  name: string;
  policy?: DeliveryPolicyInput;
  /**
   * K-74: only events of these types are owed to it — a subscription that carries one type, so a
   * message it never carries can hold none of its lanes and fill none of its dead letters. Unset:
   * every message, as before. An empty list: none. An intent is never owed to it, whatever its type.
   * Applied wherever the store owes a message (a handoff, and a reopen's backfill), within the
   * receivers the handoff's mode names. Only the pure host's relay edges set it.
   */
  eventTypes?: readonly string[];
  /**
   * K-74: its ordered lanes are per (tenant, key), not per key. A hosted broker is one per (tenant,
   * app, environment), so its lanes never span tenants; a pure host's broker is handed whatever
   * tenants its harness gives it, so a relay edge sets this to keep one tenant's head from holding
   * another tenant's key. Unset: per key, as before. Only the pure host's relay edges set it.
   */
  tenantLanes?: boolean;
  /**
   * K-74's receiver's half: owed only a message whose stored mode names it (`acceptRelayed`, an event
   * another app's broker relayed here), never a scope's handoff and never a reopen's backfill of one.
   * An import subscription (`importSubscriptionsOf` in `broker-relay.ts`) sets it.
   */
  explicit?: boolean;
  /**
   * K-74's receiver's half: a name prefix. When the store opens, every open delivery (pending or dead)
   * under a receiver with this prefix that the store no longer has is moved to this subscription,
   * under its policy: the deliveries of an import the running version dropped. Without it, such a row
   * would never be due and never pruned. The undeclared-import subscription sets it.
   */
  adopts?: string;
}

export interface BrokerStoreOptions {
  /** Where the broker delivers. None: it holds what it accepts. */
  subscriptions: readonly BrokerSubscriptionSpec[];
  /** The platform's timing, over `BROKER_TIMING`. Tests shorten it; production passes nothing. */
  timing?: Partial<BrokerTiming>;
  /** The jitter's draw, 0 ≤ r < 1. Defaults to `Math.random`. */
  random?: () => number;
  /** Epoch ms when the store opens, to judge what it held against its bound. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * #3472: record each retry, dead letter and pause for the lake's delivery stream
   * (`broker-delivery-events.ts`), in the transaction that decides it. Off by default: a broker with
   * no delivery lake to ship to records none.
   */
  deliveryEvents?: boolean;
}

/**
 * K-74: a (receiver, tenant) group whose eligibility could not be read (`BrokerStore.holdEligibility`):
 * how many reads in a row came back unknown, and the one time it is asked again.
 */
export interface EligibilityHold {
  receiver: string;
  tenantId: string;
  unknownReads: number;
  retryAt: number;
}

const holdKey = (receiver: string, tenantId: string): string => JSON.stringify([receiver, tenantId]);

/** One delivery due: a message, and the receiver it is for. */
export interface DueDelivery {
  message: BrokerMessage;
  receiver: string;
  /** Attempts already spent on it. */
  attempts: number;
}

/** A message the broker gave up on, for one receiver: kept `deadLetterRetentionMs`, to be resent or discarded. */
export interface DeadLetter {
  messageId: string;
  receiver: string;
  kind: BrokerMessageKind;
  type: string;
  tenantId: string;
  scopeId: string;
  committedAt: string;
  key: string | null;
  attempts: number;
  lastError: string | null;
  lastStatus: number | null;
  /** Epoch ms it was given up on, and when it expires unless resent. */
  deadAt: number;
  expiresAt: number;
  resends: number;
  /** #3474: the trace and invocation the message was committed under, where known. Ids only. */
  traceId: string | null;
  invocationId: string | null;
  /** #3488: epoch ms the sender's time to live ended or ends, or null when it declared none. Past it, a resend moves nothing. */
  ttlEndsAt: number | null;
  /** #3488: whether the sender declared a repeat safe (true unless it said otherwise). */
  repeatSafe: boolean;
  /** The message's row, only when content was asked for: the tenant's admin sees it, the platform does not. */
  body?: string;
}

/** What a failed attempt led to. */
export type FailureOutcome = 'retry' | 'dead' | 'slow' | 'wait';

/** What `BrokerStore.held` probes per statement: under the Durable Object's 100 bound parameters. */
const HELD_PROBE_CHUNK = 50;

/** A broker's state, as `BrokerStore.stats` reads it (#3474). */
export interface BrokerStats {
  /** Messages some receiver is still owed: held, or pending somewhere (`pending()`'s count). */
  depth: number;
  /** Epoch ms the oldest of them arrived, or null when there are none. */
  oldestAt: number | null;
  /** Receivers whose breaker is open now. A slow-down is not a pause. */
  pausedReceivers: number;
  /** Deliveries in dead letter now. */
  deadLetters: number;
}

/**
 * #3877: why a pending delivery is not being sent at this moment, in the order `due` decides it:
 * - `expired`: past the sender's time to live; the next pass moves it to dead letter.
 * - `paused`: its receiver's breaker is open; after the pause one probe goes.
 * - `slowed`: its receiver asked to be sent less (429, `Retry-After`); nothing was spent.
 * - `ordering`: an earlier message with its key is still owed at this receiver (pending or dead).
 * - `retry`: it was tried and waits for its next attempt: a failure's backoff, or a receiver that keeps
 *   it and asks for it again later (D-90: a queued peer call following its process). A wait records no
 *   status and a slow-down records the receiver's, so a slowed delivery never counted stays `scheduled`.
 * - `scheduled`: never tried yet, and not yet due (a held message, or one just accepted).
 * - `due`: the next pass sends it.
 */
export type QueuedWait = 'expired' | 'paused' | 'slowed' | 'ordering' | 'retry' | 'scheduled' | 'due';

/** #3877: one delivery the broker still owes a receiver, as the queue view lists it. */
export interface QueuedDelivery {
  messageId: string;
  receiver: string;
  kind: BrokerMessageKind;
  type: string;
  tenantId: string;
  scopeId: string;
  committedAt: string;
  /** The sender's ordering key, or null. */
  key: string | null;
  /** Attempts already spent on it at this receiver. */
  attempts: number;
  /** Epoch ms the broker accepted the message. */
  receivedAt: number;
  wait: QueuedWait;
  /**
   * Epoch ms it can next be attempted: its own next attempt or its receiver's pause, whichever ends
   * later. Null while it waits on its lane's head (`ordering`) or is past its time to live.
   */
  nextAt: number | null;
  /** The receiver's HTTP status on the last failure, when it gave one. */
  lastStatus: number | null;
  traceId: string | null;
  invocationId: string | null;
  /** Epoch ms the sender's time to live ends, or null when it declared none. */
  ttlEndsAt: number | null;
  repeatSafe: boolean;
  /** Content: the receiver's error text about the last attempt. Only when content was asked for. */
  lastError?: string | null;
  /** Content: the message's row, screened against erasures. Only when content was asked for. */
  body?: string;
}

/** #3877: one receiver's queue at the broker. */
export interface ReceiverQueue {
  receiver: string;
  /** Deliveries it is still owed. */
  pending: number;
  /** Of those, the ones that failed at least once and will be tried again. */
  retrying: number;
  /** Deliveries in dead letter for it, inside their retention. */
  dead: number;
  /** Epoch ms the oldest message it is still owed arrived, or null when it is owed none. */
  oldestAt: number | null;
  /** `paused` while its breaker is open, `slowed` while it asked to be sent less, else `open`. */
  state: 'open' | 'paused' | 'slowed';
  /** Epoch ms the pause or slow-down ends, or null when it is open. */
  blockedUntil: number | null;
  /** Failures in a row counting toward a pause. */
  failures: number;
}

/** #3877: the broker's queue, as `BrokerStore.queue` reads it. */
export interface BrokerQueue {
  stats: BrokerStats;
  /** Messages accepted while the broker had no receiver: owed to whichever receiver it gets. */
  held: number;
  /** One per receiver the broker has, or still owes something, or holds a pause for. */
  receivers: ReceiverQueue[];
  /** The pending deliveries, oldest message first, at most the read's limit. */
  deliveries: QueuedDelivery[];
}

/** #3877: how many pending deliveries one queue read lists by default. */
export const BROKER_QUEUE_DEFAULT_LIMIT = 50;

/**
 * Told the outcome of each attempt in a pass (#3474, `BrokerTelemetry.passObserver`), after the
 * store recorded it. It must not throw.
 */
export interface DeliveryObserver {
  attempted(delivery: DueDelivery, outcome: 'delivered' | FailureOutcome, startedAt: number, at: number): void;
}

/** One delivery pass's outcome, for the caller to re-arm on. */
export interface DeliveryPass {
  delivered: number;
  /** Attempts that failed and will be tried again (a slow-down included). */
  failed: number;
  /** Deliveries the pass gave up on: now in dead letter. */
  deadLettered: number;
  /** Epoch ms the store next has work (`BrokerStore.nextWakeAt`), or null when it holds nothing. */
  nextAt: number | null;
}

/** A delivery is open while the broker still owes it: pending, or dead and resendable. */
const OPEN = "('pending', 'dead')";

/** The subscription the shadow recorder had (A5), before K-74 removed it. */
const RETIRED_SHADOW_RECEIVER = 'shadow';

/** A pending delivery may go now only as its lane's head: no lower message id open in its (receiver, lane). */
const LANE_HEAD = `(d.lane IS NULL OR NOT EXISTS (
    SELECT 1 FROM broker_deliveries e
     WHERE e.receiver = d.receiver AND e.lane = d.lane AND e.state IN ${OPEN} AND e.message_id < d.message_id))`;

const UNKNOWN_DELIVERY_OUTCOME = 'delivery outcome unknown and repeat is unsafe';

/**
 * The messages some receiver is still owed: held (owed none yet, `held`), or pending somewhere. Each
 * half by its own index, so the read is what is owed, never the settled history beside it. The halves
 * never meet (a held message has no delivery), and `IN` counts a message pending at two receivers once.
 */
const OWED_MESSAGES = `(SELECT received_at FROM broker_messages WHERE held = 1
          UNION ALL
          SELECT received_at FROM broker_messages WHERE id IN (SELECT message_id FROM broker_deliveries WHERE state = 'pending'))`;

/** How many settled messages one prune deletes; the rest go in the next. */
const PRUNE_BATCH = 500;

interface DueRow {
  message_id: string;
  receiver: string;
  attempts: number;
  kind: BrokerMessageKind;
  tenant_id: string;
  scope_id: string;
  type: string;
  body: string;
  committed_at: string;
  ordering_key: string | null;
  trace_id: string | null;
  invocation_id: string | null;
  expires_at: number | null;
  repeat_safe: number | null;
}

/** A delivery row joined with its message, as the message it carries. */
const messageOf = (r: DueRow): BrokerMessage => ({
  id: r.message_id,
  kind: r.kind,
  tenantId: r.tenant_id,
  scopeId: r.scope_id,
  type: r.type,
  body: r.body,
  committedAt: r.committed_at,
  ...(r.ordering_key === null ? {} : { key: r.ordering_key }),
  ...(r.trace_id == null ? {} : { traceId: r.trace_id }),
  ...(r.invocation_id == null ? {} : { invocationId: r.invocation_id }),
  ...(r.expires_at == null ? {} : { expiresAt: r.expires_at }),
  ...(r.repeat_safe == null ? {} : { repeatSafe: r.repeat_safe === 1 }),
});

/** The message columns a `DueRow` reads, from `broker_messages m`. */
const MESSAGE_COLUMNS =
  'm.kind, m.tenant_id, m.scope_id, m.type, m.body, m.committed_at, m.ordering_key, m.trace_id, m.invocation_id, m.expires_at, m.repeat_safe';

/** #3488: the error a delivery is dead-lettered with when the sender's time to live ran out. */
export const TTL_PASSED = 'time to live passed';

/**
 * The broker's store (schema: `broker-schema.ts`). Each method is synchronous over `BrokerSql`, and
 * each that writes runs in one transaction.
 *
 * A message is stored once (`broker_messages`, its content) and owed once per receiver
 * (`broker_deliveries`, its fate there), so a receiver that fails or is paused holds back only its
 * own deliveries. Ordering is per (receiver, key): only a lane's head is ever due, so a message stuck
 * on key 17 holds back key 17 at that receiver and nothing else. A dead head keeps its lane stopped,
 * since delivering past it would break the order the receiver asked for: the later messages of that
 * key wait, spending nothing, until the dead letter is resent and delivered, discarded, or expires.
 */
export class BrokerStore {
  private readonly policies: ReadonlyMap<string, DeliveryPolicy>;
  /** K-74: the subscriptions that carry only some event types (`eventTypes`), and those types. */
  private readonly eventTypes: ReadonlyMap<string, ReadonlySet<string>>;
  /** K-74: the subscriptions whose ordered lanes are per (tenant, key) (`tenantLanes`). */
  private readonly tenantLanes: ReadonlySet<string>;
  /** K-74: the subscriptions owed only a message whose stored mode names them (`explicit`). */
  private readonly explicit: ReadonlySet<string>;
  /**
   * K-74: the (receiver, tenant) groups whose eligibility is unknown (`holdEligibility`), each with
   * the one time it is asked again. In memory: only the pure host's broker fills it, and that broker
   * is in memory whenever it has relay edges, so the map lives exactly as long as the rows it holds.
   */
  private readonly eligibilityHolds = new Map<string, EligibilityHold>();
  private readonly receivers: string;
  private readonly timing: BrokerTiming;
  private readonly random: () => number;
  /** An attempt started by this store that is still awaiting its receiver or recording its answer. */
  private readonly activeUnsafeAttempts = new Set<string>();
  /** #3472: whether delivery events are recorded for the lake. */
  private readonly events: boolean;

  constructor(
    private readonly sql: BrokerSql,
    opts: BrokerStoreOptions,
  ) {
    this.policies = new Map(opts.subscriptions.map((s) => [s.name, resolvePolicy(s.policy)]));
    this.eventTypes = new Map(opts.subscriptions.flatMap((s) => (s.eventTypes ? [[s.name, new Set(s.eventTypes)] as const] : [])));
    this.tenantLanes = new Set(opts.subscriptions.filter((s) => s.tenantLanes === true).map((s) => s.name));
    this.explicit = new Set(opts.subscriptions.filter((s) => s.explicit === true).map((s) => s.name));
    if (this.policies.size !== opts.subscriptions.length) throw new Error('BrokerStore: two subscriptions share a name');
    this.receivers = JSON.stringify([...this.policies.keys()]);
    this.timing = { ...BROKER_TIMING, ...opts.timing };
    this.random = opts.random ?? Math.random;
    this.events = opts.deliveryEvents === true;
    migrateBrokerStore(sql);
    const adopting = opts.subscriptions.filter((s) => s.adopts !== undefined && s.adopts !== '');
    if (adopting.length) sql.transaction(() => adopting.forEach((s) => this.adopt(s.name, s.adopts!)));
    // K-74: the shadow recorder is gone. A delivery still open to it, from a store opened before it
    // went, is dropped, so its message is pruned as settled, or held as owed nothing. One statement per
    // open state, each over its partial index, so a store with none left reads no more than those.
    if (!this.policies.has(RETIRED_SHADOW_RECEIVER)) {
      // Literal states: a partial index serves only a term that names its own. What a dropped delivery
      // was the last open one of is stamped held or settled by the schema's trigger.
      sql.run("DELETE FROM broker_deliveries WHERE state = 'pending' AND receiver = ?", RETIRED_SHADOW_RECEIVER);
      sql.run("DELETE FROM broker_deliveries WHERE state = 'dead' AND receiver = ?", RETIRED_SHADOW_RECEIVER);
    }
    // A store opened with receivers over rows held while it had none: those still inside their bound
    // become due, from when they arrived, at every receiver it has now. One past it is dropped first,
    // as the prune would have, so it is never sent (its marks stay).
    if (this.policies.size) {
      const now = (opts.now ?? Date.now)();
      sql.transaction(() => {
        this.pruneHeld(now);
        const held = sql.all<{
          id: string;
          kind: BrokerMessageKind;
          type: string;
          ordering_key: string | null;
          tenant_id: string;
          received_at: number;
          handoff_mode: string | null;
        }>(
          `SELECT id, kind, type, ordering_key, tenant_id, received_at, handoff_mode FROM broker_messages WHERE held = 1`,
        );
        // A5: only the receivers its handoff's mode named, so a message handed off in shadow (by a scope
        // from before) never reaches one.
        for (const m of held) {
          const owed = this.owedTo(m.kind, m.type, receiversFor(m.handoff_mode, m.kind, m.type));
          // Owed now: the schema's trigger clears `held` with the first delivery.
          this.owe(m.id, owed, m.ordering_key, m.tenant_id, m.received_at);
        }
      });
    }
  }

  /**
   * The receivers a new message is owed: each this store has (of `only`, when given). A receiver that
   * carries only some event types (`eventTypes`) is owed only an event of one of them. None: the
   * message is held, and stored so (`held`); one owed a delivery is stored `held = 0`.
   */
  private owedTo(kind: BrokerMessageKind, type: string, only?: readonly string[]): string[] {
    // D-90: an intent owed the broker's own peer delivery, at a broker built without it (a bundle whose
    // broker predates it, a harness that gives none), is owed the live receiver instead: the drain's.
    if (kind === 'intent' && only?.length === 1 && only[0] === PEER_RECEIVER && !this.policies.has(PEER_RECEIVER)) only = [LIVE_RECEIVER];
    return [...this.policies.keys()].filter((receiver) => {
      if (only && !only.includes(receiver)) return false;
      if (this.explicit.has(receiver) && !only) return false;
      const types = this.eventTypes.get(receiver);
      return !types || (kind === 'event' && types.has(type));
    });
  }

  /** One delivery per receiver `owedTo` named, due at `at`. A receiver with `tenantLanes` orders each key within its tenant. */
  private owe(id: string, receivers: readonly string[], key: string | null, tenantId: string, at: number): void {
    for (const receiver of receivers) {
      const lane = this.laneOf(receiver, key, tenantId);
      this.sql.run(
        `INSERT OR IGNORE INTO broker_deliveries (message_id, receiver, lane, state, next_at) VALUES (?, ?, ?, 'pending', ?)`,
        id,
        receiver,
        lane,
        at,
      );
    }
  }

  /** The lane a delivery to `receiver` takes: per key where its policy asks for order, per (tenant, key) with `tenantLanes`. */
  private laneOf(receiver: string, key: string | null, tenantId: string): string | null {
    const policy = this.policies.get(receiver);
    if (!policy?.ordered || key === null) return null;
    return this.tenantLanes.has(receiver) ? JSON.stringify([tenantId, key]) : key;
  }

  /**
   * K-74's receiver's half: take custody of an event another app's broker relayed here, owed only to
   * `receiver`, an `explicit` subscription of this store (its import subscription for the event's
   * (from app, type)). Stored under the relayed mode, so a reopen's backfill owes it that one
   * subscription again and nothing else. No mark is moved and no receipt counted: a scope's marks and
   * counts are what that scope handed off, and this is not. Idempotent by id. Runs inside the
   * caller's transaction (the relay's `accept`), so the receipt and the custody are one write.
   */
  acceptRelayed(m: BrokerMessage, receiver: string, now: number): void {
    // D-90: the peer receiver is explicit so that only a mode naming it reaches it, and no relay names it.
    if (!this.explicit.has(receiver) || receiver === PEER_RECEIVER) {
      throw new Error(`BrokerStore: '${receiver}' is not a subscription a relayed event can be owed`);
    }
    if (this.sql.all('SELECT 1 FROM broker_messages WHERE id = ?', m.id).length > 0) return;
    const owed = this.owedTo(m.kind, m.type, [receiver]);
    this.sql.run(
      `INSERT INTO broker_messages
         (id, kind, tenant_id, scope_id, type, body, committed_at, received_at, ordering_key, handoff_mode, trace_id, invocation_id,
          expires_at, repeat_safe, held)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?)`,
      m.id, m.kind, m.tenantId, m.scopeId, m.type, m.body, m.committedAt, now, m.key ?? null, `${RELAYED_MODE_PREFIX}${receiver}`,
      owed.length ? 0 : 1,
    );
    this.owe(m.id, owed, m.key ?? null, m.tenantId, now);
  }

  /**
   * The rule for an import the running version dropped (K-74's receiver's half): each open delivery
   * under a `prefix` receiver this store does not have moves to `to`, keeping its attempts and its
   * state (a dead letter stays one, and can be resent there), its lane recomputed under `to`'s policy.
   * Its message's stored mode follows, and the old receiver's pause is forgotten.
   */
  private adopt(to: string, prefix: string): void {
    const rows = this.sql.all<{ message_id: string; receiver: string; ordering_key: string | null; tenant_id: string }>(
      `SELECT d.message_id, d.receiver, m.ordering_key, m.tenant_id FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
        WHERE d.state IN ${OPEN} AND substr(d.receiver, 1, ?) = ? AND d.receiver NOT IN (SELECT value FROM json_each(?))`,
      prefix.length,
      prefix,
      this.receivers,
    );
    for (const r of rows) {
      this.sql.run(
        'UPDATE broker_deliveries SET receiver = ?, lane = ? WHERE message_id = ? AND receiver = ?',
        to, this.laneOf(to, r.ordering_key, r.tenant_id), r.message_id, r.receiver,
      );
      this.sql.run('UPDATE broker_messages SET handoff_mode = ? WHERE id = ?', `${RELAYED_MODE_PREFIX}${to}`, r.message_id);
    }
    for (const gone of new Set(rows.map((r) => r.receiver))) this.sql.run('DELETE FROM broker_receivers WHERE receiver = ?', gone);
  }

  /**
   * Take custody. Idempotent by id; every id handed in is acknowledged, a duplicate too. `options.mode`
   * (A5) fixes which receivers each new message is owed, and is kept with it; a duplicate keeps the
   * receivers it was first owed, whatever mode it is handed off under again.
   */
  accept(messages: readonly BrokerMessage[], now: number, options: HandOffOptions = {}): HandOffAnswer {
    // A6 (#3472): `live` with `lake` is stored as its own mode, so the lake is owed only what was handed off with it.
    const mode = storedHandoffMode(options);
    return this.sql.transaction(() => {
      // #3484: an erased subject's content is refused before it is stored, however late the handoff.
      for (const m of screenErasedSubjects(this.sql, messages)) {
        const known = this.sql.all('SELECT 1 FROM broker_messages WHERE id = ?', m.id).length > 0;
        if (!known) {
          const owed = this.owedTo(m.kind, m.type, receiversFor(mode, m.kind, m.type));
          this.sql.run(
            `INSERT INTO broker_messages
               (id, kind, tenant_id, scope_id, type, body, committed_at, received_at, ordering_key, handoff_mode, trace_id, invocation_id,
                expires_at, repeat_safe, held)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            m.id, m.kind, m.tenantId, m.scopeId, m.type, m.body, m.committedAt, now, m.key ?? null, mode,
            m.traceId ?? null, m.invocationId ?? null,
            typeof m.expiresAt === 'number' && Number.isFinite(m.expiresAt) ? m.expiresAt : null,
            m.repeatSafe === undefined ? null : m.repeatSafe ? 1 : 0,
            owed.length ? 0 : 1,
          );
          this.owe(m.id, owed, m.key ?? null, m.tenantId, now);
          addBrokerCounts(this.sql, [{ tenantId: m.tenantId, scopeId: m.scopeId, channel: m.kind, receiver: '', outcome: 'received', n: 1 }], now);
        }
        this.sql.run(
          `INSERT INTO broker_marks (tenant_id, scope_id, kind, mark) VALUES (?, ?, ?, ?)
             ON CONFLICT (tenant_id, scope_id, kind) DO UPDATE SET mark = MAX(mark, excluded.mark)`,
          m.tenantId, m.scopeId, m.kind, m.id,
        );
      }
      return { acked: messages.map((m) => m.id) };
    });
  }

  /** #3484: one message as the store holds it now, or null when it holds none by that id. */
  current(id: string): BrokerMessage | null {
    const r = this.sql.all<DueRow>(
      `SELECT m.id AS message_id, '' AS receiver, 0 AS attempts, ${MESSAGE_COLUMNS} FROM broker_messages m WHERE m.id = ?`,
      id,
    )[0];
    return r ? messageOf(r) : null;
  }

  /** #3484: erase one subject from what this store holds, dead letters included, in one transaction. */
  eraseSubject(target: BrokerErasureTarget): BrokerErasure {
    return this.sql.transaction(() => eraseSubjectFromBroker(this.sql, target));
  }

  marks(tenantId: string, scopeId: string): HandoffMarks {
    const rows = this.sql.all<{ kind: BrokerMessageKind; mark: string }>(
      'SELECT kind, mark FROM broker_marks WHERE tenant_id = ? AND scope_id = ?',
      tenantId,
      scopeId,
    );
    return Object.fromEntries(rows.map((r) => [r.kind, r.mark])) as HandoffMarks;
  }

  // -- K-74: a relay edge's eligibility, on the pure host ------------------------------------------
  //
  // A relay edge is owed every event of its type, and only its receiver asks whether the app
  // subscribes in the message's tenant. The prune runs before any receiver, so an event of a tenant
  // the app does not subscribe in could reach its time to live first and stop its lane as a dead
  // letter. The pure host's broker asks before each pass instead (`InProcessDeliveryBroker`): it
  // settles what is owed to nobody (`settleIneligible`), and holds a (receiver, tenant) group whose
  // answer is unknown (`holdEligibility`) — nothing in it is sent, expires or wakes the store, until
  // its one retry time, when it is asked again. Nothing else calls these, and a store that holds
  // nothing runs the SQL it ran before.

  /** The tenants with a delivery at `receiver` still pending and not started, and those whose group is held. */
  eligibilityTenants(receiver: string): string[] {
    const pending = this.sql
      .all<{ tenant_id: string }>(
        `SELECT DISTINCT m.tenant_id FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
          WHERE d.receiver = ? AND d.state = 'pending' AND d.attempt_started = 0`,
        receiver,
      )
      .map((r) => r.tenant_id);
    const held = [...this.eligibilityHolds.values()].filter((h) => h.receiver === receiver).map((h) => h.tenantId);
    return [...new Set([...pending, ...held])];
  }

  /** The hold on a (receiver, tenant) group, or null when its eligibility is not held. */
  eligibilityHold(receiver: string, tenantId: string): EligibilityHold | null {
    return this.eligibilityHolds.get(holdKey(receiver, tenantId)) ?? null;
  }

  /**
   * Hold a (receiver, tenant) group whose eligibility could not be read at `now`: one unknown read
   * more, asked again after the receiver's own backoff for that many. A group already held whose retry
   * time has not come keeps it, so other traffic never moves it forward or resets its backoff.
   */
  holdEligibility(receiver: string, tenantId: string, now: number): EligibilityHold {
    const policy = this.policies.get(receiver);
    if (!policy) throw new Error(`BrokerStore: no receiver '${receiver}' to hold`);
    const key = holdKey(receiver, tenantId);
    const prior = this.eligibilityHolds.get(key);
    if (prior && prior.retryAt > now) return prior;
    const unknownReads = (prior?.unknownReads ?? 0) + 1;
    const hold = { receiver, tenantId, unknownReads, retryAt: now + backoffMs(policy, unknownReads, this.random) };
    this.eligibilityHolds.set(key, hold);
    return hold;
  }

  /** The group's eligibility is known: what it holds is sent, and expires, as any delivery. */
  releaseEligibility(receiver: string, tenantId: string): void {
    this.eligibilityHolds.delete(holdKey(receiver, tenantId));
  }

  /**
   * Settle what `receiver` is owed in `tenantId` that is pending and not started: its app does not
   * subscribe there, so it is owed nothing, as when the receiver finds so itself (counted delivered).
   * The receiver's pause is left as it is: nothing reached it. Returns how many settled.
   */
  settleIneligible(receiver: string, tenantId: string, now: number): number {
    return this.sql.transaction(() => {
      const where = `FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
        WHERE d.receiver = ? AND m.tenant_id = ? AND d.state = 'pending' AND d.attempt_started = 0`;
      const rows = this.sql.all<{ scope_id: string; kind: BrokerMessageKind; n: number }>(
        `SELECT m.scope_id, m.kind, COUNT(*) AS n ${where} GROUP BY m.scope_id, m.kind`,
        receiver,
        tenantId,
      );
      if (!rows.length) return 0;
      addBrokerCounts(this.sql, rows.map((r) => ({ tenantId, scopeId: r.scope_id, channel: r.kind, receiver, outcome: 'delivered', n: Number(r.n) })), now);
      this.sql.run(
        `UPDATE broker_deliveries SET state = 'delivered', next_at = NULL, settled_at = ?, last_error = NULL, last_status = NULL
          WHERE receiver = ? AND state = 'pending' AND attempt_started = 0
            AND message_id IN (SELECT id FROM broker_messages WHERE tenant_id = ?)`,
        now,
        receiver,
        tenantId,
      );
      return rows.reduce((n, r) => n + Number(r.n), 0);
    });
  }

  /**
   * The clause that leaves every held group out, given the SQL naming a row's receiver and tenant, and
   * its one parameter. Empty when nothing is held, so the SQL is unchanged.
   */
  private unheld(receiver: string, tenant: string): { sql: string; params: unknown[] } {
    if (this.eligibilityHolds.size === 0) return { sql: '', params: [] };
    return {
      sql: `
            AND NOT EXISTS (SELECT 1 FROM json_each(?) h
                             WHERE json_extract(h.value, '$[0]') = ${receiver} AND json_extract(h.value, '$[1]') = ${tenant})`,
      params: [JSON.stringify([...this.eligibilityHolds.values()].map((h) => [h.receiver, h.tenantId]))],
    };
  }

  /**
   * The deliveries due at `now`, oldest due first: pending, at a receiver this store has and that is
   * neither paused nor slowed, and the head of their lane. `skip` names deliveries already attempted
   * this pass (`deliveryKey`), so a wait of zero is not attempted twice in one pass.
   */
  due(now: number, limit = BROKER_DELIVERY_BATCH, skip: readonly string[] = []): DueDelivery[] {
    // K-74: a group whose eligibility is unknown sends nothing, so it spends no attempt.
    const unheld = this.unheld('d.receiver', 'm.tenant_id');
    return this.sql
      .all<DueRow>(
        `SELECT d.message_id, d.receiver, d.attempts, ${MESSAGE_COLUMNS}
           FROM broker_deliveries d
           JOIN broker_messages m ON m.id = d.message_id
           LEFT JOIN broker_receivers r ON r.receiver = d.receiver
          WHERE d.state = 'pending' AND d.attempt_started = 0 AND d.next_at <= ?
            AND d.receiver IN (SELECT value FROM json_each(?))
            AND (r.blocked_until IS NULL OR r.blocked_until <= ?)
            AND (m.expires_at IS NULL OR m.expires_at > ?)
            AND ${LANE_HEAD}${unheld.sql}
            AND (d.message_id || ' ' || d.receiver) NOT IN (SELECT value FROM json_each(?))
          ORDER BY d.next_at, d.message_id LIMIT ?`,
        now,
        this.receivers,
        now,
        now,
        ...unheld.params,
        JSON.stringify(skip),
        limit,
      )
      .map((r) => ({ receiver: r.receiver, attempts: r.attempts, message: messageOf(r) }));
  }

  /** Whether a receiver is paused or slowed at `now`: nothing is sent to it. */
  blocked(receiver: string, now: number): boolean {
    const row = this.sql.all<{ blocked_until: number | null }>('SELECT blocked_until FROM broker_receivers WHERE receiver = ?', receiver)[0];
    return row?.blocked_until != null && row.blocked_until > now;
  }

  /**
   * Whether a delivery `due` returned may still go now: still pending, its receiver neither paused
   * nor slowed, and still its lane's head. A pass asks right before each send, because a handoff (or
   * a resend) that commits while an earlier send awaits can put a lower id at the head of its lane.
   */
  sendable(id: string, receiver: string, now: number): boolean {
    if (this.blocked(receiver, now)) return false;
    return (
      this.sql.all(
        `SELECT 1 FROM broker_deliveries d
          WHERE d.message_id = ? AND d.receiver = ? AND d.state = 'pending' AND d.attempt_started = 0 AND ${LANE_HEAD}`,
        id,
        receiver,
      ).length > 0
    );
  }

  /** Record an unsafe attempt before giving the message to its receiver. */
  beginUnsafeAttempt(id: string, receiver: string): boolean {
    const marked = this.sql.all(
      `UPDATE broker_deliveries SET attempt_started = 1
        WHERE message_id = ? AND receiver = ? AND state = 'pending' AND attempt_started = 0 RETURNING message_id`,
      id,
      receiver,
    );
    if (!marked.length) return false;
    this.activeUnsafeAttempts.add(deliveryKey({ message: { id }, receiver }));
    return true;
  }

  endUnsafeAttempt(id: string, receiver: string): void {
    this.activeUnsafeAttempts.delete(deliveryKey({ message: { id }, receiver }));
  }

  /** A stored start without a live sender has an unknown outcome, even if the broker never got an answer. */
  recoverUnsafeAttempts(now: number): number {
    const started = this.sql.all<{ message_id: string; receiver: string; attempts: number }>(
      "SELECT message_id, receiver, attempts FROM broker_deliveries WHERE attempt_started = 1 AND state = 'pending'",
    ).filter((row) => !this.activeUnsafeAttempts.has(deliveryKey({ message: { id: row.message_id }, receiver: row.receiver })));
    if (started.length) {
      this.sql.transaction(() => {
        for (const row of started) {
          this.deadLetter(row.message_id, row.receiver, row.attempts + 1, null,
            `${UNKNOWN_DELIVERY_OUTCOME}: the broker stopped before recording the answer`, now);
        }
      });
    }
    return started.length;
  }

  /** A delivery landed: it settles, and the receiver's pause, if any, is over. */
  delivered(id: string, receiver: string, now: number): void {
    this.sql.transaction(() => {
      this.count(id, receiver, 'delivered', "d.state = 'pending'", now);
      // #3472: a landed delivery closes the receiver's pause, if it was open.
      if (this.events && this.paused(receiver)) this.note(id, receiver, 'pause-end', 'resumed', now);
      this.sql.run(
        `UPDATE broker_deliveries SET state = 'delivered', attempt_started = 0, next_at = NULL, settled_at = ?, last_error = NULL, last_status = NULL
          WHERE message_id = ? AND receiver = ? AND state = 'pending'`,
        now,
        id,
        receiver,
      );
      this.sql.run('DELETE FROM broker_receivers WHERE receiver = ?', receiver);
    });
  }

  /** A delivery failed, as `classifyFailure` read it. Says what follows for that delivery. */
  failed(id: string, receiver: string, failure: FailureClass, now: number): FailureOutcome {
    return this.sql.transaction(() => {
      const row = this.sql.all<{ attempts: number; attempt_started: number }>(
        "SELECT attempts, attempt_started FROM broker_deliveries WHERE message_id = ? AND receiver = ? AND state = 'pending'",
        id,
        receiver,
      )[0];
      const r = this.sql.all<{ failures: number; open: number; pause_ms: number | null; blocked_until: number | null }>(
        'SELECT failures, open, pause_ms, blocked_until FROM broker_receivers WHERE receiver = ?',
        receiver,
      )[0] ?? { failures: 0, open: 0, pause_ms: null, blocked_until: null };
      if (failure.kind === 'wait') {
        // The receiver keeps it and knows where it stands: only this delivery waits. Nothing spent, no
        // event (nothing failed), the receiver's pace and its run toward a pause untouched.
        if (row) {
          this.sql.run(
            'UPDATE broker_deliveries SET attempt_started = 0, next_at = ?, last_error = ?, last_status = NULL WHERE message_id = ? AND receiver = ?',
            now + Math.min(Math.max(failure.afterMs, this.timing.minSlowDownMs), this.timing.maxSlowDownMs), failure.error, id, receiver,
          );
        }
        return 'wait';
      }
      const status = failure.status ?? null;
      // A 429 explicitly declined the attempt. A Retry-After on another response still controls
      // the receiver's pace, but does not prove that the receiver never applied the message.
      const uncertain = row?.attempt_started === 1 && (failure.kind === 'retry' || (failure.kind === 'slow' && status !== 429));
      if (failure.kind === 'slow') {
        // Not a failure: nothing spent, the run toward a pause unchanged; the receiver waits.
        const wait = Math.min(Math.max(failure.afterMs ?? this.timing.slowDownMs, this.timing.minSlowDownMs), this.timing.maxSlowDownMs);
        const until = Math.max(r.blocked_until ?? 0, now + wait);
        this.saveReceiver(receiver, { ...r, blocked_until: until });
        if (!uncertain) {
          if (row) {
            this.note(id, receiver, 'retry', 'slowed', now, { attempts: row.attempts, status, waitMs: wait });
            this.sql.run(
              'UPDATE broker_deliveries SET attempt_started = 0, next_at = ?, last_error = ?, last_status = ? WHERE message_id = ? AND receiver = ?',
              now + wait, failure.error, status, id, receiver,
            );
          }
          return 'slow';
        }
      } else if (failure.kind === 'fail') {
        // The receiver answered: it is up, and this message will never land there.
        if (r.open) this.note(id, receiver, 'pause-end', 'resumed', now, { status });
        this.sql.run('DELETE FROM broker_receivers WHERE receiver = ?', receiver);
      } else if (r.open) {
        // A failed probe: paused again, for longer.
        const pause = Math.min((r.pause_ms ?? this.timing.pauseMs) * 2, this.timing.maxPauseMs);
        this.saveReceiver(receiver, { failures: r.failures + 1, open: 1, pause_ms: pause, blocked_until: now + pause });
      } else if (r.failures + 1 >= this.timing.pauseAfterFailures) {
        this.saveReceiver(receiver, { failures: r.failures + 1, open: 1, pause_ms: this.timing.pauseMs, blocked_until: now + this.timing.pauseMs });
        this.note(id, receiver, 'pause-start', 'paused', now, { attempts: row ? row.attempts + 1 : 0, status, waitMs: this.timing.pauseMs });
      } else {
        this.saveReceiver(receiver, { ...r, failures: r.failures + 1 });
      }
      if (!row) return 'retry';
      const attempts = row.attempts + 1;
      const policy = this.policies.get(receiver) ?? DEFAULT_DELIVERY_POLICY;
      if (uncertain || failure.kind === 'fail' || attempts >= policy.attempts) {
        const error = uncertain ? `${UNKNOWN_DELIVERY_OUTCOME}: ${failure.error}`.slice(0, 500) : failure.error;
        this.deadLetter(id, receiver, attempts, status, error, now);
        return 'dead';
      }
      this.count(id, receiver, 'retried', "d.state = 'pending'", now);
      const backoff = backoffMs(policy, attempts, this.random);
      this.note(id, receiver, 'retry', 'scheduled', now, { attempts, status, waitMs: backoff });
      this.sql.run(
        'UPDATE broker_deliveries SET attempts = ?, next_at = ?, last_error = ?, last_status = ? WHERE message_id = ? AND receiver = ?',
        attempts, now + backoff, failure.error, status, id, receiver,
      );
      return 'retry';
    });
  }

  private deadLetter(id: string, receiver: string, attempts: number, status: number | null, error: string, now: number): void {
    this.count(id, receiver, 'dead', "d.state = 'pending'", now);
    this.note(id, receiver, 'dead-letter', 'dead', now, { attempts, status });
    this.sql.run(
      `UPDATE broker_deliveries SET state = 'dead', attempt_started = 0, attempts = ?, next_at = NULL, dead_at = ?, last_error = ?, last_status = ?
        WHERE message_id = ? AND receiver = ?`,
      attempts, now, error, status, id, receiver,
    );
  }

  private saveReceiver(
    receiver: string,
    r: { failures: number; open: number; pause_ms: number | null; blocked_until: number | null },
  ): void {
    this.sql.run(
      `INSERT INTO broker_receivers (receiver, failures, open, pause_ms, blocked_until) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (receiver) DO UPDATE SET failures = excluded.failures, open = excluded.open,
           pause_ms = excluded.pause_ms, blocked_until = excluded.blocked_until`,
      receiver, r.failures, r.open, r.pause_ms, r.blocked_until,
    );
  }

  /**
   * The dead letters at `now`, oldest first; `content` adds each message's body. One past its
   * retention is not listed, whether or not a prune has expired it yet.
   */
  deadLetters(opts: { receiver?: string; limit?: number; content?: boolean }, now: number): DeadLetter[] {
    const rows = this.sql.all<DueRow & {
      dead_at: number; last_error: string | null; last_status: number | null; resends: number;
    }>(
      `SELECT d.message_id, d.receiver, d.attempts, d.dead_at, d.last_error, d.last_status, d.resends, ${MESSAGE_COLUMNS}
         FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
        WHERE d.state = 'dead' AND d.dead_at > ? AND (? IS NULL OR d.receiver = ?)
        ORDER BY d.dead_at, d.message_id LIMIT ?`,
      now - this.timing.deadLetterRetentionMs,
      opts.receiver ?? null,
      opts.receiver ?? null,
      opts.limit ?? 50,
    );
    // #3474: a body shown is screened against the scope's erasure tombstones as it is read, as a
    // handoff is screened as it is stored. The erasure already rewrote what was stored (#3484), so
    // this changes nothing today; it is what keeps "an erased subject's content is never shown" true
    // of a row some later path stores without the screen.
    const bodies = opts.content
      ? screenErasedSubjects(this.sql, rows.map(messageOf))
      : [];
    return rows.map((r, i) => ({
      messageId: r.message_id,
      receiver: r.receiver,
      kind: r.kind,
      type: r.type,
      tenantId: r.tenant_id,
      scopeId: r.scope_id,
      committedAt: r.committed_at,
      key: r.ordering_key,
      attempts: r.attempts,
      lastError: r.last_error,
      lastStatus: r.last_status,
      deadAt: r.dead_at,
      expiresAt: r.dead_at + this.timing.deadLetterRetentionMs,
      resends: r.resends,
      traceId: r.trace_id ?? null,
      invocationId: r.invocation_id ?? null,
      ttlEndsAt: r.expires_at ?? null,
      repeatSafe: r.repeat_safe !== 0,
      ...(opts.content ? { body: bodies[i]!.body } : {}),
    }));
  }

  /**
   * Resend a dead letter: due now, with its attempts afresh, back at the head of its lane. Only a
   * dead delivery inside its retention moves, so a resend repeated, sent after the message landed, or
   * after the dead letter expired, changes nothing and the receiver gets it at most once. `receiver` omitted: at every receiver where it is dead. Returns how
   * many deliveries it moved.
   *
   * K-74: a receiver that gets one back has its pause ended too, as `resumeReceiver` does: whoever
   * resends has fixed the receiver, and the message would otherwise wait the pause out. The next send is
   * still the one probe. A slow-down stays, since the receiver asked for that wait itself.
   */
  resend(id: string, receiver: string | undefined, now: number): number {
    // #3488: a message past its sender's time to live is not worth delivering, by the sender's own
    // declaration: it stays a dead letter, to be discarded or to expire.
    const expired = this.sql.all('SELECT 1 FROM broker_messages WHERE id = ? AND expires_at IS NOT NULL AND expires_at <= ?', id, now);
    if (expired.length) return 0;
    return this.settleDead(
      'resent',
      `UPDATE broker_deliveries SET state = 'pending', attempt_started = 0, attempts = 0, next_at = ?, dead_at = NULL, resends = resends + 1`,
      id,
      receiver,
      now,
      (at) => this.sql.run('UPDATE broker_receivers SET blocked_until = ? WHERE receiver = ? AND open = 1 AND blocked_until > ?', now, at, now),
    );
  }

  /**
   * #3877: end a receiver's pause or slow-down now, so the next pass sends to it. A paused receiver
   * stays paused in all but time: its breaker is still open, so the first send is the one probe and a
   * failed probe pauses it again, for longer, before anything else goes. Returns whether there was a
   * pause or slow-down to end; one already over, or a receiver never paused, changes nothing.
   */
  resumeReceiver(receiver: string, now: number): boolean {
    return this.sql.transaction(() => {
      const r = this.sql.all<{ blocked_until: number | null }>('SELECT blocked_until FROM broker_receivers WHERE receiver = ?', receiver)[0];
      if (r?.blocked_until == null || r.blocked_until <= now) return false;
      this.sql.run('UPDATE broker_receivers SET blocked_until = ? WHERE receiver = ?', now, receiver);
      return true;
    });
  }

  /**
   * #3877: make a waiting delivery due now: one pending on its backoff or not yet tried, at `receiver`,
   * or wherever it waits when none is named. Its attempts are kept. It does not jump its lane: only a
   * lane's head moves, so an `ordering` wait stays one. A paused receiver stays paused (that is
   * `resumeReceiver`), and a message past its sender's time to live is left to go to dead letter.
   * Returns how many deliveries moved; a repeat, or one already due, moves none.
   */
  sendNow(id: string, receiver: string | undefined, now: number): number {
    return this.sql.transaction(() => {
      const moving = this.sql.all<{ receiver: string }>(
        `SELECT d.receiver FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
          WHERE d.message_id = ? AND d.state = 'pending' AND d.next_at > ? AND (? IS NULL OR d.receiver = ?)
            AND (m.expires_at IS NULL OR m.expires_at > ?) AND ${LANE_HEAD}`,
        id,
        now,
        receiver ?? null,
        receiver ?? null,
        now,
      );
      for (const m of moving) {
        this.sql.run(
          "UPDATE broker_deliveries SET next_at = ? WHERE message_id = ? AND receiver = ? AND state = 'pending'",
          now,
          id,
          m.receiver,
        );
      }
      return moving.length;
    });
  }

  /** Discard a dead letter: it settles, and its lane moves on. Idempotent as `resend` is. */
  discard(id: string, receiver: string | undefined, now: number): number {
    return this.settleDead('discarded', `UPDATE broker_deliveries SET state = 'discarded', settled_at = ?`, id, receiver, now);
  }

  private settleDead(outcome: 'resent' | 'discarded', update: string, id: string, receiver: string | undefined, now: number, also?: (receiver: string) => void): number {
    return this.sql.transaction(() => {
      const where = "WHERE message_id = ? AND state = 'dead' AND dead_at > ? AND (? IS NULL OR receiver = ?)";
      const args = [id, now - this.timing.deadLetterRetentionMs, receiver ?? null, receiver ?? null];
      const moved = this.sql.all<{ receiver: string }>(`SELECT receiver FROM broker_deliveries ${where}`, ...args);
      for (const m of moved) this.count(id, m.receiver, outcome, "d.state = 'dead'", now);
      if (this.events) {
        recordDeliveryEvents(
          this.sql,
          { step: 'dead-letter', outcome, receiver: { column: 'd.receiver' }, attempts: { column: 'd.attempts' }, status: null, now },
          `FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
            WHERE d.message_id = ? AND d.state = 'dead' AND d.dead_at > ? AND (? IS NULL OR d.receiver = ?)`,
          ...args,
        );
      }
      this.sql.run(`${update} ${where}`, now, ...args);
      if (also) for (const m of moved) also(m.receiver);
      return moved.length;
    });
  }

  /**
   * #3474: count one decision about one delivery, in the transaction making it, when the delivery is
   * in the state the decision moves it from (`guard`, over `broker_deliveries d`), so a decision that
   * moves nothing counts nothing.
   */
  private count(id: string, receiver: string, outcome: BrokerCountOutcome, guard: string, now: number): void {
    const rows = this.sql.all<{ tenant_id: string; scope_id: string; kind: BrokerMessageKind }>(
      `SELECT m.tenant_id, m.scope_id, m.kind FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
        WHERE d.message_id = ? AND d.receiver = ? AND ${guard}`,
      id,
      receiver,
    );
    addBrokerCounts(this.sql, rows.map((r) => ({ tenantId: r.tenant_id, scopeId: r.scope_id, channel: r.kind, receiver, outcome, n: 1 })), now);
  }

  /**
   * #3472: record one delivery event about (message, receiver), in the caller's transaction, when the
   * store records them. `status` is the receiver's answer; `waitMs` the wait the broker chose.
   */
  private note(
    id: string,
    receiver: string,
    step: 'retry' | 'dead-letter' | 'pause-start' | 'pause-end',
    outcome: BrokerDeliveryEventOutcome,
    now: number,
    more: { attempts?: number; status?: number | null; waitMs?: number | null } = {},
  ): void {
    if (!this.events) return;
    const attempts =
      more.attempts ??
      Number(
        this.sql.all<{ attempts: number }>('SELECT attempts FROM broker_deliveries WHERE message_id = ? AND receiver = ?', id, receiver)[0]
          ?.attempts ?? 0,
      );
    recordDeliveryEvents(
      this.sql,
      { step, outcome, receiver, attempts, status: more.status ?? null, waitMs: more.waitMs ?? null, now },
      'FROM broker_messages m WHERE m.id = ?',
      id,
    );
  }

  /** #3472: ship one batch of the delivery events the lake does not have; a throwing sink drops nothing. */
  shipDeliveryEvents(sink: BrokerDeliveryEventSink, app: string, environment?: string): Promise<number> {
    return shipBrokerDeliveryEvents(this.sql, sink, app, environment);
  }

  /** #3472: when the delivery events are next due to ship (the oldest one's time), or null with none. */
  nextDeliveryEventShipAt(): number | null {
    return nextDeliveryEventShipAt(this.sql);
  }

  /** #3474: the exact counts on or after `since` (a UTC day). */
  counts(since?: string): BrokerCountDay[] {
    return readBrokerCounts(this.sql, since);
  }

  /** #3466: the counts of the facet this broker was put back from. */
  carryCounts(rows: readonly BrokerCountDay[], now: number): void {
    carryBrokerCounts(this.sql, rows, now);
  }

  /** #3474: ship one batch of the counts the lake does not have yet; a throwing sink marks nothing. */
  shipCounts(sink: BrokerLakeSink, app: string, now: number, environment?: string): Promise<number> {
    return shipBrokerCounts(this.sql, sink, app, now, environment);
  }

  /** #3474: when the counts are next due to ship, or null when the lake has them all. */
  nextCountShipAt(): number | null {
    return nextBrokerCountShipAt(this.sql);
  }

  /**
   * Epoch ms the store next has work: the earliest of the next delivery that can go (a lane's head, at
   * a receiver it has, after the receiver's pause or slow-down) and the moment a kept row's bound runs
   * out (a settled message's `deliveredRetentionMs`, a dead letter's `deadLetterRetentionMs`, a held
   * message's `heldRetentionMs`, an unshipped delivery event's `BROKER_DELIVERY_EVENT_MAX_MS`, whether
   * or not this store still records them). Null only when it holds nothing, so an idle broker arms nothing and
   * a busy one never keeps a row past its bound for want of an alarm. A message waiting behind its
   * lane's head is not work: the head's settling is what wakes it.
   */
  nextWakeAt(): number | null {
    // K-74: a held group wakes the store once, at its retry time; neither its rows' own due times nor
    // their time to live do, or a passed time to live would wake every pass and spin past its backoff.
    const dueUnheld = this.unheld('d.receiver', '(SELECT tenant_id FROM broker_messages WHERE id = d.message_id)');
    const ttlUnheld = this.unheld('d.receiver', 'm.tenant_id');
    const row = this.sql.all<{ due: number | null; settled: number | null; dead: number | null; held: number | null; ttl: number | null }>(
      `SELECT
         (SELECT MIN(MAX(d.next_at, COALESCE(r.blocked_until, 0)))
            FROM broker_deliveries d LEFT JOIN broker_receivers r ON r.receiver = d.receiver
           WHERE d.state = 'pending' AND d.receiver IN (SELECT value FROM json_each(?)) AND ${LANE_HEAD}${dueUnheld.sql}) AS due,
         (SELECT MIN(settled_at) FROM broker_messages WHERE settled_at IS NOT NULL) AS settled,
         (SELECT MIN(dead_at) FROM broker_deliveries WHERE state = 'dead') AS dead,
         (SELECT MIN(received_at) FROM broker_messages WHERE held = 1) AS held,
         (SELECT MIN(m.expires_at) FROM broker_deliveries d CROSS JOIN broker_messages m ON m.id = d.message_id
           WHERE d.state = 'pending' AND m.expires_at IS NOT NULL AND d.receiver IN (SELECT value FROM json_each(?))${ttlUnheld.sql}) AS ttl`,
      this.receivers,
      ...dueUnheld.params,
      this.receivers,
      ...ttlUnheld.params,
    )[0];
    const times = [
      row?.due ?? null,
      row?.settled == null ? null : row.settled + this.timing.deliveredRetentionMs,
      row?.dead == null ? null : row.dead + this.timing.deadLetterRetentionMs,
      row?.held == null ? null : row.held + this.timing.heldRetentionMs,
      row?.ttl ?? null,
      ...[...this.eligibilityHolds.values()].map((h) => h.retryAt),
      // The prune drops an event strictly older than the bound, so the wake is one ms past it.
      ((oldest) => (oldest === null ? null : oldest + BROKER_DELIVERY_EVENT_MAX_MS + 1))(nextDeliveryEventShipAt(this.sql)),
    ].filter((t): t is number => t !== null);
    return times.length ? Math.min(...times) : null;
  }

  /**
   * Drop what the bounds say has been kept long enough (K-70). A dead letter past its bound expires,
   * which settles it as of when it died, so its message goes in the same prune and its lane moves on.
   * Marks stay: they are one row per scope and kind.
   */
  prune(now: number): void {
    this.sql.transaction(() => {
      this.expireTtl(now);
      // #3474: each dead letter expiring now is counted, per (scope, channel, receiver).
      const expiring = this.sql.all<{ tenant_id: string; scope_id: string; kind: BrokerMessageKind; receiver: string; n: number }>(
        `SELECT m.tenant_id, m.scope_id, m.kind, d.receiver, COUNT(*) AS n
           FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id
          WHERE d.state = 'dead' AND d.dead_at <= ?
          GROUP BY m.tenant_id, m.scope_id, m.kind, d.receiver`,
        now - this.timing.deadLetterRetentionMs,
      );
      addBrokerCounts(
        this.sql,
        expiring.map((r) => ({ tenantId: r.tenant_id, scopeId: r.scope_id, channel: r.kind, receiver: r.receiver, outcome: 'expired', n: Number(r.n) })),
        now,
      );
      pruneBrokerCounts(this.sql, now);
      if (this.events) {
        recordDeliveryEvents(
          this.sql,
          { step: 'dead-letter', outcome: 'expired', receiver: { column: 'd.receiver' }, attempts: { column: 'd.attempts' }, now },
          `FROM broker_deliveries d JOIN broker_messages m ON m.id = d.message_id WHERE d.state = 'dead' AND d.dead_at <= ?`,
          now - this.timing.deadLetterRetentionMs,
        );
      }
      // Bounded whether or not this broker records: one whose delivery lake was unbound keeps no rows forever.
      pruneBrokerDeliveryEvents(this.sql, now);
      this.sql.run(
        "UPDATE broker_deliveries SET state = 'expired', settled_at = dead_at WHERE state = 'dead' AND dead_at <= ?",
        now - this.timing.deadLetterRetentionMs,
      );
      // Each message is stamped settled by the schema's trigger as its last open delivery settles.
      // Oldest settled first, by its own index: the read is what it deletes, whatever the history.
      const settled = this.sql.all<{ message_id: string }>(
        `SELECT id AS message_id FROM broker_messages WHERE settled_at IS NOT NULL AND settled_at <= ? ORDER BY settled_at LIMIT ?`,
        now - this.timing.deliveredRetentionMs,
        PRUNE_BATCH,
      );
      if (settled.length) {
        const ids = JSON.stringify(settled.map((s) => s.message_id));
        this.sql.run('DELETE FROM broker_deliveries WHERE message_id IN (SELECT value FROM json_each(?))', ids);
        this.sql.run('DELETE FROM broker_messages WHERE id IN (SELECT value FROM json_each(?))', ids);
      }
      this.pruneHeld(now);
    });
  }

  /**
   * #3488: every delivery still pending whose message's time to live has ended goes to dead letter,
   * counted as a dead delivery. Whether it was waiting on a retry, a pause or its lane's head, the
   * sender said it is no longer worth delivering. Its lane, if ordered, stays stopped behind it as
   * behind any dead head, until it is discarded or expires.
   *
   * K-74: except in a held group (`holdEligibility`), judged here, as the prune runs: whether its app
   * is owed anything at all is unknown, so it stays pending, a row that joined the group after the
   * hold included, until the answer is known.
   */
  private expireTtl(now: number): void {
    const unheld = this.unheld('d.receiver', 'm.tenant_id');
    const expiring = this.sql.all<{ tenant_id: string; scope_id: string; kind: BrokerMessageKind; receiver: string; n: number }>(
      `SELECT m.tenant_id, m.scope_id, m.kind, d.receiver, COUNT(*) AS n
         FROM broker_deliveries d CROSS JOIN broker_messages m ON m.id = d.message_id
        WHERE d.state = 'pending' AND d.attempt_started = 0 AND m.expires_at IS NOT NULL AND m.expires_at <= ?${unheld.sql}
        GROUP BY m.tenant_id, m.scope_id, m.kind, d.receiver`,
      now,
      ...unheld.params,
    );
    if (!expiring.length) return;
    addBrokerCounts(
      this.sql,
      expiring.map((r) => ({ tenantId: r.tenant_id, scopeId: r.scope_id, channel: r.kind, receiver: r.receiver, outcome: 'dead', n: Number(r.n) })),
      now,
    );
    if (this.events) {
      recordDeliveryEvents(
        this.sql,
        { step: 'dead-letter', outcome: 'dead', receiver: { column: 'd.receiver' }, attempts: { column: 'd.attempts' }, now },
        `FROM broker_deliveries d CROSS JOIN broker_messages m ON m.id = d.message_id
          WHERE d.state = 'pending' AND d.attempt_started = 0 AND m.expires_at IS NOT NULL AND m.expires_at <= ?${unheld.sql}`,
        now,
        ...unheld.params,
      );
    }
    const unheldRow = this.unheld('broker_deliveries.receiver', '(SELECT tenant_id FROM broker_messages WHERE id = broker_deliveries.message_id)');
    this.sql.run(
      `UPDATE broker_deliveries SET state = 'dead', next_at = NULL, dead_at = ?, last_error = ?, last_status = NULL
        WHERE state = 'pending' AND attempt_started = 0
          AND EXISTS (SELECT 1 FROM broker_messages m WHERE m.id = broker_deliveries.message_id AND m.expires_at IS NOT NULL AND m.expires_at <= ?)${unheldRow.sql}`,
      now,
      TTL_PASSED,
      now,
      ...unheldRow.params,
    );
  }

  /** Drop the held messages (no delivery row) past `heldRetentionMs`. */
  private pruneHeld(now: number): void {
    this.sql.run(
      `DELETE FROM broker_messages WHERE held = 1 AND received_at <= ?
         AND NOT EXISTS (SELECT 1 FROM broker_deliveries d WHERE d.message_id = broker_messages.id)`,
      now - this.timing.heldRetentionMs,
    );
  }

  /**
   * #3474: which of `ids` the store already holds, so a receipt can tell a new message from a repeated
   * handoff. Primary-key reads only, in chunks under the Durable Object's bound-parameter limit.
   */
  held(ids: readonly string[]): Set<string> {
    const found = new Set<string>();
    for (let i = 0; i < ids.length; i += HELD_PROBE_CHUNK) {
      const chunk = ids.slice(i, i + HELD_PROBE_CHUNK);
      const rows = this.sql.all<{ id: string }>(
        `SELECT id FROM broker_messages WHERE id IN (${chunk.map(() => '?').join(', ')})`,
        ...chunk,
      );
      for (const r of rows) found.add(r.id);
    }
    return found;
  }

  /**
   * #3474: the broker's state in one read — what `pending()` counts and its oldest arrival, the
   * receivers whose breaker is open, and the dead letters. Run once per wake and after each pass,
   * never on a handoff.
   */
  stats(): BrokerStats {
    const row = this.sql.all<{ depth: number; oldest: number | null; paused: number; dead: number }>(
      `SELECT COUNT(*) AS depth, MIN(received_at) AS oldest,
              (SELECT COUNT(*) FROM broker_receivers WHERE open = 1) AS paused,
              (SELECT COUNT(*) FROM broker_deliveries WHERE state = 'dead') AS dead
         FROM ${OWED_MESSAGES}`,
    )[0];
    return {
      depth: Number(row?.depth ?? 0),
      oldestAt: row?.oldest ?? null,
      pausedReceivers: Number(row?.paused ?? 0),
      deadLetters: Number(row?.dead ?? 0),
    };
  }

  /**
   * #3877: the queue as a person reads it: `stats`, each receiver's share of it and its pause, and the
   * pending deliveries oldest first (of one receiver, when `receiver` is given), each with why it is
   * waiting. `content` adds each delivery's body, screened against erasures as a dead letter's is, and
   * the receiver's last error; without it neither leaves the store. Reads only: nothing moves.
   */
  queue(opts: { receiver?: string; limit?: number; content?: boolean }, now: number): BrokerQueue {
    const only = opts.receiver ?? null;
    const counted = this.sql.all<{ receiver: string; pending: number; retrying: number; dead: number; oldest: number | null }>(
      `SELECT d.receiver,
              SUM(CASE WHEN d.state = 'pending' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN d.state = 'pending' AND d.attempts > 0 THEN 1 ELSE 0 END) AS retrying,
              SUM(CASE WHEN d.state = 'dead' AND d.dead_at > ? THEN 1 ELSE 0 END) AS dead,
              MIN(CASE WHEN d.state = 'pending' THEN m.received_at END) AS oldest
         FROM (SELECT * FROM broker_deliveries WHERE state = 'pending' AND (? IS NULL OR receiver = ?)
               UNION ALL
               SELECT * FROM broker_deliveries WHERE state = 'dead' AND (? IS NULL OR receiver = ?)) d
         CROSS JOIN broker_messages m ON m.id = d.message_id
        GROUP BY d.receiver`,
      now - this.timing.deadLetterRetentionMs,
      only,
      only,
      only,
      only,
    );
    const breakers = this.sql.all<{ receiver: string; failures: number; open: number; blocked_until: number | null }>(
      'SELECT receiver, failures, open, blocked_until FROM broker_receivers WHERE (? IS NULL OR receiver = ?)',
      only,
      only,
    );
    const names = new Set<string>([...this.policies.keys()].filter((n) => only === null || n === only));
    for (const r of counted) names.add(r.receiver);
    for (const b of breakers) names.add(b.receiver);
    const receivers = [...names].sort().map((receiver): ReceiverQueue => {
      const c = counted.find((r) => r.receiver === receiver);
      const b = breakers.find((r) => r.receiver === receiver);
      const blocked = b?.blocked_until != null && b.blocked_until > now;
      return {
        receiver,
        pending: Number(c?.pending ?? 0),
        retrying: Number(c?.retrying ?? 0),
        dead: Number(c?.dead ?? 0),
        oldestAt: c?.oldest ?? null,
        state: !blocked ? 'open' : b!.open ? 'paused' : 'slowed',
        blockedUntil: blocked ? b!.blocked_until : null,
        failures: Number(b?.failures ?? 0),
      };
    });

    const held = this.sql.all<{ n: number }>(
      'SELECT COUNT(*) AS n FROM broker_messages WHERE held = 1',
    )[0];

    const rows = this.sql.all<DueRow & {
      next_at: number | null; last_error: string | null; last_status: number | null; received_at: number;
      open: number | null; blocked_until: number | null; head: number;
    }>(
      `SELECT d.message_id, d.receiver, d.attempts, d.next_at, d.last_error, d.last_status, m.received_at,
              r.open, r.blocked_until, CASE WHEN ${LANE_HEAD} THEN 1 ELSE 0 END AS head, ${MESSAGE_COLUMNS}
         FROM broker_deliveries d
         JOIN broker_messages m ON m.id = d.message_id
         LEFT JOIN broker_receivers r ON r.receiver = d.receiver
        WHERE d.state = 'pending' AND (? IS NULL OR d.receiver = ?)
        ORDER BY m.received_at, d.message_id, d.receiver LIMIT ?`,
      only,
      only,
      opts.limit ?? BROKER_QUEUE_DEFAULT_LIMIT,
    );
    const bodies = opts.content ? screenErasedSubjects(this.sql, rows.map(messageOf)) : [];
    const deliveries = rows.map((r, i): QueuedDelivery => {
      const blocked = r.blocked_until != null && r.blocked_until > now;
      const wait: QueuedWait =
        r.expires_at != null && r.expires_at <= now ? 'expired'
        : blocked ? (r.open ? 'paused' : 'slowed')
        : !r.head ? 'ordering'
        : r.next_at != null && r.next_at > now ? (r.attempts > 0 || (r.last_error != null && r.last_status == null) ? 'retry' : 'scheduled')
        : 'due';
      return {
        messageId: r.message_id,
        receiver: r.receiver,
        kind: r.kind,
        type: r.type,
        tenantId: r.tenant_id,
        scopeId: r.scope_id,
        committedAt: r.committed_at,
        key: r.ordering_key,
        attempts: r.attempts,
        receivedAt: r.received_at,
        wait,
        nextAt: wait === 'expired' || wait === 'ordering' || r.next_at == null ? null : Math.max(r.next_at, blocked ? r.blocked_until! : 0),
        lastStatus: r.last_status,
        traceId: r.trace_id ?? null,
        invocationId: r.invocation_id ?? null,
        ttlEndsAt: r.expires_at ?? null,
        repeatSafe: r.repeat_safe !== 0,
        ...(opts.content ? { lastError: r.last_error, body: bodies[i]!.body } : {}),
      };
    });
    return { stats: this.stats(), held: Number(held?.n ?? 0), receivers, deliveries };
  }

  /** #3474: whether a receiver's breaker is open (paused, as against slowed). One primary-key read. */
  paused(receiver: string): boolean {
    return this.sql.all<{ open: number }>('SELECT open FROM broker_receivers WHERE receiver = ?', receiver)[0]?.open === 1;
  }

  /**
   * #3474: when a delivery can next be attempted: its own `next_at`, or the receiver's pause or
   * slow-down if that ends later; null when none is scheduled. Two primary-key reads in one statement.
   */
  nextAttemptAt(id: string, receiver: string): number | null {
    const row = this.sql.all<{ next_at: number | null; blocked_until: number | null }>(
      `SELECT d.next_at, r.blocked_until FROM broker_deliveries d
         LEFT JOIN broker_receivers r ON r.receiver = d.receiver
        WHERE d.message_id = ? AND d.receiver = ?`,
      id,
      receiver,
    )[0];
    if (row?.next_at == null) return null;
    return Math.max(row.next_at, row.blocked_until ?? 0);
  }

  /** #3474: the receivers whose breaker is open now, so a reporter that woke knows which pauses it inherits. */
  openReceivers(): string[] {
    return this.sql.all<{ receiver: string }>('SELECT receiver FROM broker_receivers WHERE open = 1').map((r) => r.receiver);
  }

  /** How many messages it holds that some receiver is still owed (held, or pending somewhere). */
  pending(): number {
    const row = this.sql.all<{ n: number }>(
      `SELECT COUNT(*) AS n FROM ${OWED_MESSAGES}`,
    )[0];
    return Number(row?.n ?? 0);
  }
}

/** A delivery's key in a pass's `skip` list. */
const deliveryKey = (d: { message: { id: string }; receiver: string }) => `${d.message.id} ${d.receiver}`;

/**
 * One delivery pass over a store, for both adapters: attempt each due delivery once, record the
 * outcome, and say when the next is due. A receiver's throw is a failure of that delivery alone,
 * read by `classifyFailure`. The pass re-reads what is due as it goes, so the message behind a lane's
 * head goes in the same pass once the head landed, and a receiver that a failure paused (or a probe
 * that failed) is sent nothing more in it. At most `limit` attempts. It prunes first (`prune`).
 */
export async function runDeliveryPass(
  store: BrokerStore,
  receivers: Readonly<Record<string, DeliveryReceiver>>,
  now: () => number,
  limit = BROKER_DELIVERY_BATCH,
  observer?: DeliveryObserver,
): Promise<DeliveryPass> {
  let delivered = 0;
  let failed = 0;
  let deadLettered = store.recoverUnsafeAttempts(now());
  // Attempted this pass. One `due` returned but no longer sendable is not in it: it may go later in
  // the pass, once the head that overtook it has landed.
  const tried: string[] = [];
  // First, so a dead letter that expired releases its lane to this pass.
  store.prune(now());
  // `due` only returns what `sendable` admits, so a round attempts something unless a send raced it;
  // the rounds are bounded all the same.
  for (let round = 0; round < limit && tried.length < limit; round++) {
    const batch = store.due(now(), limit - tried.length, tried);
    if (!batch.length) break;
    for (const d of batch) {
      if (tried.length >= limit) break;
      const receiver = receivers[d.receiver];
      if (!receiver || !store.sendable(d.message.id, d.receiver, now())) continue;
      tried.push(deliveryKey(d));
      // #3484: read again just before it goes. A delivery awaits its receiver, and an erasure can run
      // meanwhile; the rest of a batch read before it must go as the store now holds it.
      const message = store.current(d.message.id);
      if (!message) continue;
      const unsafe = message.repeatSafe === false;
      if (unsafe && !store.beginUnsafeAttempt(message.id, d.receiver)) continue;
      const startedAt = now();
      try {
        try {
          await receiver.deliver(message);
        } catch (err) {
          const outcome = store.failed(d.message.id, d.receiver, classifyFailure(err), now());
          if (outcome === 'dead') deadLettered++;
          else if (outcome !== 'wait') failed++;
          observer?.attempted(d, outcome, startedAt, now());
          continue;
        }
        // A storage error is the broker's, never the receiver's failure. An unsafe attempt remains
        // marked in storage and the next pass recovers it as uncertain.
        store.delivered(d.message.id, d.receiver, now());
        delivered++;
        observer?.attempted(d, 'delivered', startedAt, now());
      } finally {
        if (unsafe) store.endUnsafeAttempt(message.id, d.receiver);
      }
    }
  }
  return { delivered, failed, deadLettered, nextAt: store.nextWakeAt() };
}
