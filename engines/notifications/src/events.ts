/**
 * engine-notifications' event contract — what a VERTICAL imports so that reading this
 * engine's outcomes by event is checked rather than guessed.
 *
 * Types plus one stamp, plus each payload's schema, the same shape as every other engine's
 * `events.ts`: the runtime contract is the fat payload and the consumer's own Zod parse;
 * `emitNotificationsEvent` forwards to `ctx.emit`, adding only the `schemaVersion` from
 * `notificationsEventVersions` (#1597). The payload schemas (`notificationsEventPayloads`,
 * #3367) are declarative: the module states them in `emittedPayloads` so the generated
 * `asyncapi.json` carries each payload as JSON Schema, and nothing parses an emission with them.
 *
 * **No address appears.** Each payload but `topic-recorded`'s names a principal (pseudonymous, and the event's
 * `subjectId`) and never where their mail goes: the address is erasable and lives only on
 * the engine's recipient row and on the platform's send intent, both of which an erasure
 * reaches. A field added here must keep that true.
 *
 * Additive, like every other engine surface: a new event type may appear, an existing
 * payload field does not change shape without a `schemaVersion` bump.
 */
import { entityRef, z, type DomainEventInput, type EntityRef } from '@substrat-run/contracts';
import type { EmittedPayload, OperationContext } from '@substrat-run/kernel';

import { deliveryRow, digestCadence, digestItemRow } from './entities.js';
import { notificationCadence, notificationsOperations, topicPreference } from './operations.js';

/**
 * What `notify` did for one (occasion, topic, person, channel).
 *
 * `requested`: a send intent was written, and `request` is its id. `skipped`: nothing was
 * sent on its own, by preference (`reason: 'muted'`), for want of an address (`'no_address'`),
 * or because the person takes this topic in a digest (`'digest'`): the occasion is held for
 * their next one. What becomes of a held occasion is told later, naming this `deliveryId`: the
 * `notifications.digest-sent` that carried it, the `notifications.preference-set` whose
 * switch-off withdrew it (its delivery then reads `skipped`/`muted`), or the
 * `notifications.digest-quarantined` that set it aside unreadable (`skipped`/`quarantined`, until
 * a `notifications.digest-released` holds it again), or the `notifications.digest-withdrawn` that
 * withdrew it because the topic was switched off since (`skipped`/`muted`). An erasure of the person
 * deletes it with no event, like a held send it cancels, and its delivery stays as it was.
 * `dedupeKey` is the occasion as the caller named it — from a consumer, the triggering event's id.
 *
 * A digest is a delivery as well, under the reserved topic `@digest` (no vertical topic can be
 * spelled that way), with `about: null`.
 */
export interface NotificationsDeliveryRecordedPayload {
  deliveryId: string;
  topic: string;
  principal: string;
  channel: string;
  status: 'requested' | 'skipped';
  reason: string | null;
  request: string | null;
  dedupeKey: string;
  about: EntityRef | null;
}

/**
 * What the platform reported back for a `requested` delivery: the provider accepted it
 * (`sent`), refused it for good (`refused`), or every attempt failed (`dead_lettered`).
 * `code` is the platform's taxonomy code for a refusal or the last failure; null on `sent`.
 */
export interface NotificationsDeliverySettledPayload {
  deliveryId: string;
  topic: string;
  principal: string;
  channel: string;
  status: 'sent' | 'refused' | 'dead_lettered';
  code: string | null;
  request: string;
}

/**
 * A person switched one topic on or off for one channel, and perhaps chose when it arrives.
 * A switch-off also withdraws that topic's occasions still held for their digest.
 */
export interface NotificationsPreferenceSetPayload {
  principal: string;
  topic: string;
  channel: string;
  enabled: boolean;
  /**
   * When the topic reaches them after the call — always `immediate` for a required topic.
   * Absent on events written before digests existed.
   */
  cadence?: 'immediate' | 'daily-digest';
  /**
   * The deliveries of the occasions this switch-off withdrew from the person's digest, each now
   * `skipped`/`muted`. Absent when it withdrew none.
   */
  withdrawn?: string[];
}

/** A person set or cleared where their notifications go — whether, never what. */
export interface NotificationsRecipientUpdatedPayload {
  principal: string;
  hasAddress: boolean;
}

/** A topic was first used, or its description or `required` changed. Names nobody. */
export interface NotificationsTopicRecordedPayload {
  topic: string;
  description: string;
  required: boolean;
}

/** One occasion a digest carried, named by its own (`skipped`, `digest`) delivery. */
export interface NotificationsDigestItem {
  deliveryId: string;
  topic: string;
  dedupeKey: string;
  about: EntityRef | null;
  queuedAt: string;
}

/**
 * One person's digest was composed from everything held for them: the occasions it carried,
 * oldest first, and the digest's own delivery (topic `@digest`). `status` is that delivery's:
 * `requested` with the send intent's `request`, or `skipped` with `reason: 'no_address'` when
 * the person had cleared their address since. Either way the items are no longer held, and the
 * digest's delivery settles like any other.
 */
export interface NotificationsDigestSentPayload {
  deliveryId: string;
  principal: string;
  channel: string;
  cadence: 'daily-digest';
  status: 'requested' | 'skipped';
  reason: string | null;
  request: string | null;
  items: NotificationsDigestItem[];
}

/**
 * A person's digest was due and could not be composed or written — a send or a write that
 * failed. (A held message that no longer reads is set aside instead; see
 * `notifications.digest-quarantined`.) Nothing was sent for them and nothing of theirs was let
 * go: their `items` stay held, and the next attempt is at `retryAt`, a window later. Everyone
 * else's digest in the same pass went out regardless. `code` is the platform's error code; the
 * cause itself is on the error line the pass writes, not here.
 */
export interface NotificationsDigestFailedPayload {
  principal: string;
  channel: string;
  cadence: 'daily-digest';
  items: number;
  code: string;
  retryAt: string;
}

/**
 * Held occasions of one person's digest no longer read — a stored row that left the shape this
 * engine publishes — and were set aside rather than mailed or allowed to block the rest. Each is
 * marked, its delivery reads `skipped` with reason `quarantined`, and the person's readable
 * messages went out as usual. A set-aside row is read again once a window and released when it
 * reads (`notifications.digest-released`); this event is written when a row is first set aside,
 * never again while it stays unreadable. `occasions` names the deliveries whose id still read;
 * `unidentified` counts the rows whose id did not. Never what a row held.
 */
export interface NotificationsDigestQuarantinedPayload {
  principal: string;
  channel: string;
  occasions: string[];
  unidentified: number;
}

/**
 * Set-aside occasions of one person read again — whatever left them unreadable, a version that
 * stored a shape this one rejects, say, is gone — and are held for the digest once more: each
 * delivery reads `skipped`/`digest` again, unsettled, and goes out in the person's next digest.
 * One whose topic the person has switched off since is not released but withdrawn
 * (`notifications.digest-withdrawn`).
 */
export interface NotificationsDigestReleasedPayload {
  principal: string;
  channel: string;
  occasions: string[];
}

/**
 * Held occasions of one person were withdrawn, unsent, because the person has switched their
 * topic off since they were held, found when a set-aside row read again or when the digest was
 * composed. Each delivery reads `skipped`/`muted`. (A switch-off's own withdrawal is named on
 * `notifications.preference-set`.) A mute always wins over a digest.
 */
export interface NotificationsDigestWithdrawnPayload {
  principal: string;
  channel: string;
  occasions: string[];
}

export type NotificationsEvents = {
  events: {
    'notifications.delivery-recorded': NotificationsDeliveryRecordedPayload;
    'notifications.delivery-settled': NotificationsDeliverySettledPayload;
    'notifications.preference-set': NotificationsPreferenceSetPayload;
    'notifications.recipient-updated': NotificationsRecipientUpdatedPayload;
    'notifications.topic-recorded': NotificationsTopicRecordedPayload;
    'notifications.digest-sent': NotificationsDigestSentPayload;
    'notifications.digest-failed': NotificationsDigestFailedPayload;
    'notifications.digest-quarantined': NotificationsDigestQuarantinedPayload;
    'notifications.digest-released': NotificationsDigestReleasedPayload;
    'notifications.digest-withdrawn': NotificationsDigestWithdrawnPayload;
  };
};

/** Every event type this engine emits. */
export type NotificationsEventType = keyof NotificationsEvents['events'];

/** The one home for each event's `schemaVersion` (#1597); `emits` is read off it. */
export const notificationsEventVersions = {
  'notifications.delivery-recorded': 1,
  'notifications.delivery-settled': 1,
  'notifications.preference-set': 1,
  'notifications.recipient-updated': 1,
  'notifications.topic-recorded': 1,
  'notifications.digest-sent': 1,
  'notifications.digest-failed': 1,
  'notifications.digest-quarantined': 1,
  'notifications.digest-released': 1,
  'notifications.digest-withdrawn': 1,
} as const satisfies Record<NotificationsEventType, number>;

/** The manifest's `events.emits`, read off {@link notificationsEventVersions}. */
export const notificationsEmitDeclarations: { type: string; schemaVersion: number }[] = Object.entries(
  notificationsEventVersions,
).map(([type, schemaVersion]) => ({ type, schemaVersion }));

/** `ctx.emit` with the event type and its payload welded together, and the version stamped. */
export function emitNotificationsEvent<K extends NotificationsEventType>(
  ctx: OperationContext,
  event: Omit<DomainEventInput, 'type' | 'payload' | 'schemaVersion'> & {
    type: K;
    payload: NotificationsEvents['events'][K];
  },
): void {
  ctx.emit({ ...event, schemaVersion: notificationsEventVersions[event.type] });
}

/**
 * Each event's payload as a Zod schema (#3367), for `notificationsModule.emittedPayloads` and
 * through it the generated `asyncapi.json`, which until now said every `notifications.*` message
 * was undeclared.
 *
 * Every field is the parser that already holds the value it carries, never a restatement: a
 * delivery's id, topic, principal, channel, status, reason and dedupe key are the stored
 * `deliveryRow`'s (its status narrowed to the values each event reports), a held occasion's are
 * `digestItemRow`'s, a topic's declaration and a switch are the published `topicPreference`'s, a
 * cadence is `notificationCadence`/`digestCadence`, and what a delivery is about is an
 * `entityRef`. The channel is the row's text, as the payload types publish it, not the
 * `notificationChannel` enum today's only value comes from. No schema here carries an address,
 * as no payload does.
 *
 * Four values no schema held before: `hasAddress`, a boolean; the counts `items` and
 * `unidentified`, non-negative integers; and `retryAt`, an ISO date-time. A failed digest's
 * `code` is the platform's error code as text.
 *
 * Held to the payload types above at compile time by `payloadSchemasFor` (both directions, every
 * type), and to what is emitted by `test/emitted-payloads.test.ts`, which parses the outbox.
 */
const delivery = deliveryRow.shape;
const about = entityRef.nullable();
const count = z.number().int().nonnegative();

export const notificationsEventPayloads = payloadSchemasFor<NotificationsEvents['events']>()({
  'notifications.delivery-recorded': z.object({
    deliveryId: delivery.id,
    topic: delivery.topic,
    principal: delivery.principal,
    channel: delivery.channel,
    status: delivery.status.extract(['requested', 'skipped']),
    reason: delivery.reason,
    request: delivery.request_id,
    dedupeKey: delivery.dedupe_key,
    about,
  }),
  'notifications.delivery-settled': z.object({
    deliveryId: delivery.id,
    topic: delivery.topic,
    principal: delivery.principal,
    channel: delivery.channel,
    status: delivery.status.extract(['sent', 'refused', 'dead_lettered']),
    code: z.string().nullable(),
    // A settled delivery was a requested one, so it names its send intent.
    request: delivery.request_id.unwrap(),
  }),
  'notifications.preference-set': z.object({
    principal: delivery.principal,
    topic: notificationsOperations['notifications/set-my-preference'].input.shape.topic,
    channel: delivery.channel,
    enabled: topicPreference.shape.enabled,
    cadence: notificationCadence.optional(),
    withdrawn: z.array(delivery.id).optional(),
  }),
  'notifications.recipient-updated': z.object({
    principal: delivery.principal,
    hasAddress: z.boolean(),
  }),
  'notifications.topic-recorded': z.object({
    topic: topicPreference.shape.topic,
    description: topicPreference.shape.description,
    required: topicPreference.shape.required,
  }),
  'notifications.digest-sent': z.object({
    deliveryId: delivery.id,
    principal: delivery.principal,
    channel: delivery.channel,
    cadence: digestCadence,
    status: delivery.status.extract(['requested', 'skipped']),
    reason: delivery.reason,
    request: delivery.request_id,
    items: z.array(
      z.object({
        deliveryId: digestItemRow.shape.id,
        topic: digestItemRow.shape.topic,
        dedupeKey: digestItemRow.shape.dedupe_key,
        about,
        queuedAt: digestItemRow.shape.queued_at,
      }),
    ),
  }),
  'notifications.digest-failed': z.object({
    principal: delivery.principal,
    channel: delivery.channel,
    cadence: digestCadence,
    items: count,
    code: z.string(),
    retryAt: z.iso.datetime(),
  }),
  'notifications.digest-quarantined': z.object({
    principal: delivery.principal,
    channel: delivery.channel,
    occasions: z.array(delivery.id),
    unidentified: count,
  }),
  'notifications.digest-released': z.object({
    principal: delivery.principal,
    channel: delivery.channel,
    occasions: z.array(delivery.id),
  }),
  'notifications.digest-withdrawn': z.object({
    principal: delivery.principal,
    channel: delivery.channel,
    occasions: z.array(delivery.id),
  }),
});

/** `true` when `A` and `B` are assignable to each other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Identity at run time. At compile time it takes one schema per key of the payload map `M`, and
 * refuses an entry whose parsed output is not exactly that key's payload type — assignable both
 * ways, so a field the schema adds, drops or makes optional against the type is a compile error
 * rather than a published contract that disagrees with what is emitted. Every engine that states
 * its payloads carries the same helper: engines share code only through the kernel and contracts.
 */
function payloadSchemasFor<M>() {
  return <S extends { [K in keyof M]: z.ZodType<M[K]> }>(
    schemas: S & { [K in keyof M]: Same<z.output<S[K]>, M[K]> extends true ? unknown : 'output differs from the payload type' },
  ): S => schemas;
}

/** `ModuleRegistration.emittedPayloads` for `notificationsModule`: one entry per type it emits, at its version. */
export const notificationsEmittedPayloads: readonly EmittedPayload[] = (
  Object.keys(notificationsEventVersions) as NotificationsEventType[]
).map((type) => ({ type, schemaVersion: notificationsEventVersions[type], payload: notificationsEventPayloads[type] }));
