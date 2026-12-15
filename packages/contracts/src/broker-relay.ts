import { z } from 'zod';
import { environmentName } from './environments.js';
import { scopeId, tenantId, verticalSlug } from './ids.js';
import { exportedEvent, withheldEvent } from './vertical-events.js';

// Broker to broker (K-74, rfc/broker-and-tenant-isolation.md §4.3–§4.4, #3469): the messages one
// app's delivery broker hands another's, through the router, in the same tenant.
//
// Three kinds cross. An `event` is one the sending app EXPORTS (#1705), in the form the producer's
// own export read released it: the domain fact without the producer's record of who caused it, or
// a withheld row named without its payload. A `request` asks the receiving app for an answer that
// arrives later as a `reply`, carrying the request's id; the sending broker records who waits for
// it and until when, and refuses a reply that comes after.
//
// Every hop drops a duplicate by message id: the sending broker per (message, receiving app), the
// receiving broker per (calling app, message), and that broker per (message, scope). So a message
// is applied once inside the platform however often a hop repeats it (K-74's "effectively once").

/** The path the router delivers a relayed message to, on the receiving app's deployment. */
export const BROKER_RELAY_PATH = '/internal/broker-relay';

export const relayKind = z.enum(['event', 'request', 'reply']);
export type RelayKind = z.infer<typeof relayKind>;

const messageId = z.string().min(1).max(64);

/**
 * One message as the sending broker hands it to the router for ONE receiving app. Strict, so no
 * field naming the caller can ride along: who sent it is the router's to write ({@link relayEnvelope}).
 */
/** The longest ordering key a relayed event carries. A longer one is left off: the event goes unordered rather than refused. */
export const RELAY_KEY_MAX = 500;

export const relayMessage = z
  .object({
    /** The message's own id: the event's, or the request's or reply's. Dedup at every hop is by this. */
    id: messageId,
    kind: relayKind,
    /** The sending scope: the app's claim, which the router holds to an instance of that app in its tenant. */
    scopeId,
    /** The event's type, or the request's or reply's name. */
    type: z.string().min(1).max(200),
    /**
     * The content. An event: `{ event: ExportedEvent }` or `{ withheld: WithheldEvent }` (#1705's
     * shapes, which the receiving scope's import door parses). A request or reply: what the two
     * apps agree on, carried unread.
     */
    body: z.unknown(),
    committedAt: z.string().min(1),
    /** A reply: the request it answers. */
    requestId: messageId.optional(),
    /** A request: epoch ms the requester stops waiting. The receiver may read it; the requester enforces it. */
    deadline: z.number().int().positive().optional(),
    /**
     * An event: the sender's ordering key (K-74, RFC §4.5), so a receiving subscription that asks for
     * order keeps one lane per key. Carried only with an event the producer's export read released,
     * never a withheld one, since a key can be read from the payload. Absent: unordered at the receiver.
     */
    key: z.string().min(1).max(RELAY_KEY_MAX).optional(),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (m.kind === 'reply' && !m.requestId) ctx.addIssue({ code: 'custom', message: 'a reply names the request it answers' });
    if (m.kind !== 'reply' && m.requestId) ctx.addIssue({ code: 'custom', message: 'only a reply names a request' });
    if (m.kind === 'request' && m.deadline === undefined) ctx.addIssue({ code: 'custom', message: 'a request carries a deadline' });
    if (m.kind !== 'request' && m.deadline !== undefined) ctx.addIssue({ code: 'custom', message: 'only a request carries a deadline' });
    if (m.kind !== 'event' && m.key !== undefined) ctx.addIssue({ code: 'custom', message: 'only an event carries an ordering key' });
  });
export type RelayMessage = z.infer<typeof relayMessage>;

/** What a sending broker asks the router to carry: one message, to one app of its tenant. */
export const relayHandoff = z.object({ to: verticalSlug, message: relayMessage }).strict();
export type RelayHandoff = z.infer<typeof relayHandoff>;

/**
 * K-66's three lines, as the router writes them from what it verified and never from the sender:
 * the calling app is the deployment the call came from, the calling scope is the message's scope
 * once the directory says it is an instance of that app, and the actor is the app itself.
 */
export const brokerRelayCaller = z
  .object({
    app: verticalSlug,
    scopeId,
    actor: z.literal('app'),
  })
  .strict();
export type BrokerRelayCaller = z.infer<typeof brokerRelayCaller>;

/** What the router hands the receiving app's broker. */
export const relayEnvelope = z
  .object({
    tenantId,
    caller: brokerRelayCaller,
    /**
     * The receiving app, and the instance the router resolved for it, by the peer call's one rule.
     * `environment` (D-83, #3530): the named environment that instance is the scope of, when the relay
     * is between two environments' brokers, so the receiving deployment hands it to that environment's
     * broker. Absent: production's install, and production's broker, as before.
     */
    target: z.object({ app: verticalSlug, scopeId, environment: environmentName.optional() }).strict(),
    message: relayMessage,
  })
  .strict();
export type RelayEnvelope = z.infer<typeof relayEnvelope>;

/**
 * Why a receiving broker refused a message. Each is final for that message: the sender records it
 * and stops, rather than retrying what can never be accepted.
 *
 * - `late`: a reply after its request's deadline (K-62: refused and logged, never applied).
 * - `unknown-request`: a reply to no request this broker sent.
 * - `wrong-app`: a reply from an app the request did not go to.
 * - `already-answered`: a second, different reply to a request already answered.
 * - `forbidden`: the router refused the call (an undeclared target, a caller that is not who it says).
 */
export const relayRefusal = z.enum(['late', 'unknown-request', 'wrong-app', 'already-answered', 'forbidden']);
export type RelayRefusal = z.infer<typeof relayRefusal>;

/**
 * A hop's answer. `accepted`: the receiving broker holds it (a duplicate included, then
 * `duplicate: true`). `no-broker`: the receiving app does not run a broker yet (a mixed fleet), so
 * this path does not carry it and the existing path still does. `refused`: final, with its reason.
 */
export const relayAnswer = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('accepted'), duplicate: z.boolean() }).strict(),
  z.object({ outcome: z.literal('no-broker') }).strict(),
  z.object({ outcome: z.literal('refused'), reason: relayRefusal, message: z.string() }).strict(),
]);
export type RelayAnswer = z.infer<typeof relayAnswer>;

/**
 * A relayed event's `body` (#3492): exactly one of #1705's two shapes, as the producer's own
 * export read released it. The receiving scope's door parses it with this, never the sender's types.
 */
export const relayEventBody = z.union([
  z.object({ event: exportedEvent }).strict(),
  z.object({ withheld: withheldEvent }).strict(),
]);
export type RelayEventBody = z.infer<typeof relayEventBody>;

/**
 * What a request's resume target is invoked with (#3492): a K-62 attempt's record operation, run as
 * the system of the module the target names, in the scope that waits. `answered` carries the
 * reply; `expired` says why the attempt is to be abandoned. A record operation parses this as its
 * input. It is handed over under one idempotency key per request, so a repeated hand-over replays.
 */
export const relayResumeInput = z
  .object({
    attemptId: z.string().min(1),
    requestId: messageId,
    result: z.discriminatedUnion('outcome', [
      z
        .object({
          outcome: z.literal('answered'),
          reply: z.object({ id: messageId, type: z.string().min(1), body: z.unknown(), from: brokerRelayCaller }).strict(),
        })
        .strict(),
      z.object({ outcome: z.literal('expired'), reason: z.enum(['deadline', 'no-broker', 'refused']) }).strict(),
    ]),
  })
  .strict();
export type RelayResumeInput = z.infer<typeof relayResumeInput>;
