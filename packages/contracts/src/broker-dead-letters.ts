import { z } from 'zod';
import { environmentName } from './environments.js';
import { instant, scopeId, tenantId } from './ids.js';
import { viewedMessageBody } from './platform-request-view.js';

// The delivery broker's dead letter, as people see it (K-74, rfc/broker-and-tenant-isolation.md
// §4.6 and §9.1, #3474). A broker runs per (tenant, app, environment) in the app's own deployment
// (D-83, #3639), and keeps a message it gave up on for one receiver for 14 days, to be resent or
// discarded. A read through an app's instance reads the broker of that instance's environment:
// production's through an install, a named environment's through its scope. A door request names a
// named environment only (`environment`); naming none is production, as every request before it.
//
// **Who sees what is decided here, once.** The tenant's admin sees their own tenant's dead letters
// WITH content: the message's row as the scope committed it, and the receiver's error text about it
// (which may echo what it was handed). The platform's operators see the same entries WITHOUT either:
// ids, the declared type, counts, times and the receiver's status code. The control plane is what
// applies the rule (`deadLetterView`), on the answer it relays, whatever the deployment sent; the
// deployment's door is also asked without content for a staff read, so content never leaves the
// app's script for one. A subject's erasure reaches a dead letter's content in the broker itself
// (#3484), so an erased subject's content is never shown to anyone.

/** The door on an app's deployment that reads its broker's dead letters (POST, the body below). */
export const BROKER_DEAD_LETTERS_PATH = '/internal/broker/dead-letters';
/** The doors that resend a dead letter (it is due again, its attempts reset) and discard one. */
export const BROKER_DEAD_LETTER_RESEND_PATH = '/internal/broker/dead-letters/resend';
export const BROKER_DEAD_LETTER_DISCARD_PATH = '/internal/broker/dead-letters/discard';

/** How many dead letters one read returns at most; the broker reads oldest first. */
export const BROKER_DEAD_LETTERS_MAX = 200;

const messageId = z.string().min(1).max(64);
/** A receiver is a subscription's name, unique per broker (`'default'`, the relay's, the lake's). */
const receiver = z.string().min(1).max(200);

/** One dead letter: a message the broker gave up on for one receiver. */
export const brokerDeadLetter = z
  .object({
    messageId,
    receiver,
    /** `event`: an outbox row the scope emitted. `intent`: a platform intent it raised. */
    kind: z.enum(['event', 'intent']),
    /** The event's declared type, or the intent's kind. */
    type: z.string().min(1),
    scopeId,
    committedAt: z.string().min(1),
    /** The sender's ordering key: while this one is dead, later messages with the key wait behind it. */
    key: z.string().nullable(),
    attempts: z.number().int().nonnegative(),
    /** The receiver's HTTP status on the last failure, when it gave one. */
    lastStatus: z.number().int().nullable(),
    deadAt: instant,
    /** When the broker drops it unless it is resent first. */
    expiresAt: instant,
    resends: z.number().int().nonnegative(),
    /** The W3C trace id the message was committed under, and the invocation that wrote it, where known. Ids, not content. */
    traceId: z.string().nullable().optional(),
    invocationId: z.string().nullable().optional(),
    /** Content: the receiver's error text about the last attempt. The tenant's view only. */
    lastError: z.string().nullable().optional(),
    /** Content: the message's row, as JSON text. The tenant's view only. */
    body: z.string().optional(),
  })
  .strict();
export type BrokerDeadLetter = z.infer<typeof brokerDeadLetter>;

/** What the dead-letter door is asked. `content` is the control plane's decision, never the caller's. */
export const brokerDeadLettersRequest = z
  .object({
    tenantId,
    /** #3639: a named environment's broker; absent, production's. Never `prod`, which is absence. */
    environment: environmentName.optional(),
    receiver: receiver.optional(),
    limit: z.number().int().min(1).max(BROKER_DEAD_LETTERS_MAX).optional(),
    content: z.boolean(),
  })
  .strict();
export type BrokerDeadLettersRequest = z.infer<typeof brokerDeadLettersRequest>;

/** The read's answer: the entries, and whether they carry content. */
export const brokerDeadLettersPage = z.object({
  entries: z.array(brokerDeadLetter),
  /** True only on the tenant's own read. A staff read is always false. */
  content: z.boolean(),
  /**
   * #3639: the environment whose broker was read: `prod` for production's, a named environment's
   * name for its own. Absent from a control plane before it, which read production's alone.
   */
  environment: z.string().min(1).optional(),
});
export type BrokerDeadLettersPage = z.infer<typeof brokerDeadLettersPage>;

/** The query a person's read carries: which receiver, and how many. */
export const brokerDeadLettersQuery = z
  .object({
    receiver: receiver.optional(),
    limit: z.coerce.number().int().min(1).max(BROKER_DEAD_LETTERS_MAX).optional(),
  })
  .strict();
export type BrokerDeadLettersQuery = z.infer<typeof brokerDeadLettersQuery>;

/** One dead letter named for a resend or a discard. No receiver: every receiver it is dead at. */
export const brokerDeadLetterTarget = z.object({ messageId, receiver: receiver.optional() }).strict();
export type BrokerDeadLetterTarget = z.infer<typeof brokerDeadLetterTarget>;

/** What the door is asked to resend or discard. */
export const brokerDeadLetterActionRequest = brokerDeadLetterTarget
  .extend({ tenantId, /** #3639: as `brokerDeadLettersRequest`'s. */ environment: environmentName.optional() })
  .strict();
export type BrokerDeadLetterActionRequest = z.infer<typeof brokerDeadLetterActionRequest>;

/** How many deliveries moved: 0 when none was dead (already resent, discarded or expired). */
export const brokerDeadLetterActionAnswer = z.object({ moved: z.number().int().nonnegative() });
export type BrokerDeadLetterActionAnswer = z.infer<typeof brokerDeadLetterActionAnswer>;

/**
 * One resend or discard, as the admin log keeps it: the app instance it was asked through, the
 * message and receiver named, and how many deliveries moved. No content: the row is the platform's.
 */
export const brokerDeadLetterAudit = z
  .object({
    action: z.enum(['resend', 'discard']),
    tenantId,
    scopeId,
    /** #3639: the named environment whose broker it was; absent for production's. */
    environment: environmentName.optional(),
    messageId,
    receiver: receiver.optional(),
    moved: z.number().int().nonnegative(),
  })
  .strict();
export type BrokerDeadLetterAudit = z.infer<typeof brokerDeadLetterAudit>;

/** A dead letter with its content removed: what a staff read is given. */
export function withoutContent(entry: BrokerDeadLetter): BrokerDeadLetter {
  const { body: _body, lastError: _lastError, ...metadata } = entry;
  return metadata;
}

/**
 * An entry with content, as its reader may see it: an intent's row keeps only what its kind shows
 * (`platform-request-view.ts`), so a mail that is waiting or dead is never read here.
 */
export function withViewedBody<T extends { kind: 'event' | 'intent'; body?: string | undefined }>(entry: T): T {
  if (entry.body === undefined) return entry;
  const { body, ...rest } = entry;
  const viewed = viewedMessageBody(entry.kind, body);
  return { ...rest, ...(viewed === undefined ? {} : { body: viewed }) } as T;
}

/**
 * The page a reader is given, whatever the deployment answered: with content only when `content`
 * is true, and stripped of it otherwise, so a deployment that ignored the flag still shows staff
 * nothing of a message. Parsed, so a field the schema does not name never rides through.
 */
export function deadLetterView(answer: unknown, content: boolean, environment?: string): BrokerDeadLettersPage {
  const entries = z.object({ entries: z.array(brokerDeadLetter) }).parse(answer).entries;
  return { entries: entries.map(content ? withViewedBody : withoutContent), content, ...(environment ? { environment } : {}) };
}
