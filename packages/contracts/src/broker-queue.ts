import { z } from 'zod';
import { withViewedBody } from './broker-dead-letters.js';
import { environmentName } from './environments.js';
import { instant, scopeId, tenantId } from './ids.js';

// The delivery broker's queue, as people see it (K-74, #3877): what the app's broker still owes each
// receiver, and why each delivery waits. The dead letter (`broker-dead-letters.ts`) is what it gave
// up on; this is everything before that. Read through one of the app's instances, of that instance's
// environment's broker (D-83), exactly as the dead letter is.
//
// **Who sees what is the dead letter's rule, applied the same way.** The tenant's admin sees each
// waiting message's row and the receiver's last error about it; the platform's operators see ids,
// types, counts, times, the receiver's status code and its pause. The control plane applies it
// (`queueView`) on whatever the deployment answered, and asks the deployment without content for a
// staff read, so content never leaves the app's script for one. An erased subject's content is
// screened out in the broker as it is read.

/** The door on an app's deployment that reads its broker's queue (POST, the body below). */
export const BROKER_QUEUE_PATH = '/internal/broker/queue';

/** How many pending deliveries one read lists at most; the broker lists the oldest message first. */
export const BROKER_QUEUE_MAX = 200;

const receiver = z.string().min(1).max(200);

/**
 * Why a delivery is not being sent at this moment. `due` goes in the next pass; `scheduled` is not
 * yet due and was never tried; `retry` was tried and waits for its next attempt (a failure's backoff, or a
 * receiver that keeps it and asks again later); `ordering` waits on an
 * earlier message with its ordering key (pending or in dead letter); `paused` waits on its receiver's
 * breaker; `slowed` on a receiver that asked to be sent less; `expired` is past the sender's time to
 * live and goes to dead letter on the next pass.
 */
export const brokerQueuedWait = z.enum(['due', 'scheduled', 'retry', 'ordering', 'paused', 'slowed', 'expired']);
export type BrokerQueuedWait = z.infer<typeof brokerQueuedWait>;

/** One delivery the broker still owes one receiver. */
export const brokerQueuedDelivery = z
  .object({
    messageId: z.string().min(1).max(64),
    receiver,
    /** `event`: an outbox row the scope emitted. `intent`: a platform intent it raised. */
    kind: z.enum(['event', 'intent']),
    /** The event's declared type, or the intent's kind. */
    type: z.string().min(1),
    scopeId,
    committedAt: z.string().min(1),
    /** The sender's ordering key, or null. */
    key: z.string().nullable(),
    attempts: z.number().int().nonnegative(),
    /** When the broker accepted it. */
    receivedAt: instant,
    wait: brokerQueuedWait,
    /** When it can next be attempted, or null while it waits on its key's head or is past its time to live. */
    nextAt: instant.nullable(),
    /** The receiver's HTTP status on the last failure, when it gave one. */
    lastStatus: z.number().int().nullable(),
    traceId: z.string().nullable(),
    invocationId: z.string().nullable(),
    /** When the sender's time to live ends, or null when it declared none. */
    ttlEndsAt: instant.nullable(),
    /** False when the sender declared a second delivery not harmless outside the platform. */
    repeatSafe: z.boolean(),
    /** Content: the receiver's error text about the last attempt. The tenant's view only. */
    lastError: z.string().nullable().optional(),
    /** Content: the message's row, as JSON text. The tenant's view only. */
    body: z.string().optional(),
  })
  .strict();
export type BrokerQueuedDelivery = z.infer<typeof brokerQueuedDelivery>;

/** One receiver's share of the queue, and its pause. */
export const brokerReceiverQueue = z
  .object({
    receiver,
    /** Deliveries it is still owed. */
    pending: z.number().int().nonnegative(),
    /** Of those, the ones that failed at least once and will be tried again. */
    retrying: z.number().int().nonnegative(),
    /** Deliveries in dead letter for it. */
    dead: z.number().int().nonnegative(),
    /** When the oldest message it is still owed arrived, or null when it is owed none. */
    oldestAt: instant.nullable(),
    /** `paused` while its breaker is open (one probe goes when it ends), `slowed` while it asked to be sent less. */
    state: z.enum(['open', 'paused', 'slowed']),
    /** When the pause or slow-down ends, or null while it is open. */
    blockedUntil: instant.nullable(),
    /** Failures in a row, counting toward a pause. */
    failures: z.number().int().nonnegative(),
  })
  .strict();
export type BrokerReceiverQueue = z.infer<typeof brokerReceiverQueue>;

/** The broker's queue in one read: its totals, each receiver, and the oldest pending deliveries. */
export const brokerQueue = z
  .object({
    /** Messages some receiver is still owed, the oldest one's arrival, receivers paused, dead letters. */
    totals: z
      .object({
        depth: z.number().int().nonnegative(),
        oldestAt: instant.nullable(),
        pausedReceivers: z.number().int().nonnegative(),
        deadLetters: z.number().int().nonnegative(),
      })
      .strict(),
    /** Messages accepted while the broker had no receiver: owed to whichever it gets. */
    held: z.number().int().nonnegative(),
    receivers: z.array(brokerReceiverQueue),
    /** The pending deliveries, oldest message first, at most the read's limit. */
    deliveries: z.array(brokerQueuedDelivery),
  })
  .strict();
export type BrokerQueue = z.infer<typeof brokerQueue>;

/** What the queue door is asked. `content` is the control plane's decision, never the caller's. */
export const brokerQueueRequest = z
  .object({
    tenantId,
    /** A named environment's broker; absent, production's. Never `prod`, which is absence. */
    environment: environmentName.optional(),
    receiver: receiver.optional(),
    limit: z.number().int().min(1).max(BROKER_QUEUE_MAX).optional(),
    content: z.boolean(),
  })
  .strict();
export type BrokerQueueRequest = z.infer<typeof brokerQueueRequest>;

/** The query a person's read carries: which receiver, and how many deliveries. */
export const brokerQueueQuery = z
  .object({
    receiver: receiver.optional(),
    limit: z.coerce.number().int().min(1).max(BROKER_QUEUE_MAX).optional(),
  })
  .strict();
export type BrokerQueueQuery = z.infer<typeof brokerQueueQuery>;

/** The read's answer: the queue, whether its deliveries carry content, and whose broker it was. */
export const brokerQueuePage = brokerQueue.extend({
  /** True only on the tenant's own read. A staff read is always false. */
  content: z.boolean(),
  /** The environment whose broker was read: `prod` for production's, else a named environment's name. */
  environment: z.string().min(1).optional(),
});
export type BrokerQueuePage = z.infer<typeof brokerQueuePage>;

/** A queued delivery with its content removed: what a staff read is given. */
export function queuedWithoutContent(entry: BrokerQueuedDelivery): BrokerQueuedDelivery {
  const { body: _body, lastError: _lastError, ...metadata } = entry;
  return metadata;
}

/**
 * The page a reader is given, whatever the deployment answered: content only when `content` is
 * true, and stripped otherwise, so a deployment that ignored the flag still shows staff nothing of a
 * message. Parsed, so a field the schema does not name never rides through.
 */
export function queueView(answer: unknown, content: boolean, environment?: string): BrokerQueuePage {
  // A deployment answers the page its own `queueView` made, so its `content` and `environment` are
  // dropped before the strict parse: this reader decides both, never the deployment.
  const queue = brokerQueue.parse(withoutPageFields(answer));
  return {
    ...queue,
    deliveries: queue.deliveries.map((d) => (content ? withViewedBody(d) : queuedWithoutContent(d))),
    content,
    ...(environment ? { environment } : {}),
  };
}

function withoutPageFields(answer: unknown): unknown {
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) return answer;
  const { content: _content, environment: _environment, ...queue } = answer as Record<string, unknown>;
  return queue;
}

/** Epoch ms as the wire's instant, or null. */
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/**
 * The broker's own read (`BrokerStore.queue`, epoch ms) as the wire carries it, keeping only `tenantId`'s
 * deliveries (one broker per tenant, so a row of another is never shown) and content only when asked.
 * Typed structurally, so contracts does not depend on the kernel. Unparsed: `queueView` parses it.
 */
export function queueOnTheWire(
  read: {
    stats: { depth: number; oldestAt: number | null; pausedReceivers: number; deadLetters: number };
    held: number;
    receivers: readonly { receiver: string; pending: number; retrying: number; dead: number; oldestAt: number | null; state: 'open' | 'paused' | 'slowed'; blockedUntil: number | null; failures: number }[];
    deliveries: readonly {
      messageId: string; receiver: string; kind: 'event' | 'intent'; type: string; tenantId: string; scopeId: string; committedAt: string;
      key: string | null; attempts: number; receivedAt: number; wait: BrokerQueuedWait; nextAt: number | null; lastStatus: number | null;
      traceId: string | null; invocationId: string | null; ttlEndsAt: number | null; repeatSafe: boolean; lastError?: string | null; body?: string;
    }[];
  },
  tenantId: string,
  content: boolean,
): z.input<typeof brokerQueue> {
  return {
    totals: { ...read.stats, oldestAt: iso(read.stats.oldestAt) },
    held: read.held,
    receivers: read.receivers.map((r) => ({ ...r, oldestAt: iso(r.oldestAt), blockedUntil: iso(r.blockedUntil) })),
    deliveries: read.deliveries
      .filter((d) => d.tenantId === tenantId)
      .map((d) => ({
        messageId: d.messageId,
        receiver: d.receiver,
        kind: d.kind,
        type: d.type,
        scopeId: d.scopeId,
        committedAt: d.committedAt,
        key: d.key,
        attempts: d.attempts,
        receivedAt: iso(d.receivedAt)!,
        wait: d.wait,
        nextAt: iso(d.nextAt),
        lastStatus: d.lastStatus,
        traceId: d.traceId,
        invocationId: d.invocationId,
        ttlEndsAt: iso(d.ttlEndsAt),
        repeatSafe: d.repeatSafe,
        ...(content ? { lastError: d.lastError ?? null, ...(d.body === undefined ? {} : { body: d.body }) } : {}),
      })),
  };
}

// #3877, part 2: two moves on the queue, both audited. A receiver's pause ended now (its breaker stays
// open, so its first send is still the one probe), and a waiting delivery made due now (its attempts
// kept, its lane never jumped). Neither touches a dead letter: that is resend and discard.

/** The doors on an app's deployment that end a receiver's pause now, and make a waiting delivery due now. */
export const BROKER_RECEIVER_RESUME_PATH = '/internal/broker/queue/resume';
export const BROKER_SEND_NOW_PATH = '/internal/broker/queue/send-now';

const messageId = z.string().min(1).max(64);

/** The receiver whose pause or slow-down ends now. */
export const brokerResumeTarget = z.object({ receiver }).strict();
export type BrokerResumeTarget = z.infer<typeof brokerResumeTarget>;

/** The delivery made due now: one message, at one receiver or wherever it waits. */
export const brokerSendNowTarget = z.object({ messageId, receiver: receiver.optional() }).strict();
export type BrokerSendNowTarget = z.infer<typeof brokerSendNowTarget>;

/** What the deployment's doors are asked. */
export const brokerResumeRequest = brokerResumeTarget.extend({ tenantId, environment: environmentName.optional() }).strict();
export type BrokerResumeRequest = z.infer<typeof brokerResumeRequest>;
export const brokerSendNowRequest = brokerSendNowTarget.extend({ tenantId, environment: environmentName.optional() }).strict();
export type BrokerSendNowRequest = z.infer<typeof brokerSendNowRequest>;

/** How much moved: for a resume 1 or 0 (there was no pause to end), for a send-now the deliveries made due. */
export const brokerQueueMoveAnswer = z.object({ moved: z.number().int().nonnegative() }).strict();
export type BrokerQueueMoveAnswer = z.infer<typeof brokerQueueMoveAnswer>;

/**
 * One move, as the admin log keeps it: the app instance it was asked through, what was named, and how
 * much moved. No content: the row is the platform's.
 */
export const brokerQueueMoveAudit = z
  .object({
    action: z.enum(['resume', 'send-now']),
    tenantId,
    scopeId,
    /** The named environment whose broker it was; absent for production's. */
    environment: environmentName.optional(),
    messageId: messageId.optional(),
    receiver: receiver.optional(),
    moved: z.number().int().nonnegative(),
  })
  .strict();
export type BrokerQueueMoveAudit = z.infer<typeof brokerQueueMoveAudit>;
