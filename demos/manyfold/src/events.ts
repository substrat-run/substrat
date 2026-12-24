import { z } from 'zod';
import { manyfoldEntities } from './entities.js';
import { deliveryPayload, entryListItem } from '../spec/model.js';
import { rejectInput } from './schemas.js';

/**
 * The payloads of the six `content.*` events Manyfold emits from code (#3367).
 *
 * No operation's `emits` declares them: each is a `ctx.emit` inside a lifecycle
 * handler, with a payload that is not a pick of the operation's output. So the
 * module states them in `emittedPayloads`, and the generated AsyncAPI contract
 * (`asyncapi.json`, `pnpm lint:asyncapi --check`) carries each as JSON Schema
 * instead of saying the message is undeclared.
 *
 * Every field is the parser that already holds the value it carries: an id, a
 * type key, a slug or a revision number is the entry row's, the rejection note is
 * the operation input's, and a published hash and title are what the delivery and
 * list reads return. The payloads themselves are the ones these events always had;
 * each emit site in `module.ts` is held to its schema here by `satisfies`, and
 * `test/emitted-payloads.test.ts` parses what the outbox actually holds.
 *
 * Declarative only. The host never reads `emittedPayloads`, so nothing about how
 * these events are emitted or delivered changes.
 */

const entryRow = manyfoldEntities['manyfold-entry'].fields.shape;

/** What every lifecycle event carries: which entry moved, and of which content type. */
export const entryMovedPayload = z.object({
  entryId: entryRow.id,
  typeKey: entryRow.type_key,
});

export const entryRejectedPayload = entryMovedPayload.extend({
  note: rejectInput.shape.note,
});

export const entryPublishedPayload = entryMovedPayload.extend({
  // Null for a content type with no slug field (a snippet).
  slug: entryRow.slug,
  // The revision the publish froze; the entry stores it as `published_rev`, never null once published.
  revNo: entryRow.published_rev.unwrap(),
  hash: deliveryPayload.shape.hash,
  title: entryListItem.shape.title,
});

/** `ModuleRegistration.emittedPayloads` for `manyfoldModule`: one entry per `content.*` type its manifest emits. */
export const manyfoldEmittedPayloads = [
  { type: 'content.submitted', schemaVersion: 1, payload: entryMovedPayload },
  { type: 'content.approved', schemaVersion: 1, payload: entryMovedPayload },
  { type: 'content.rejected', schemaVersion: 1, payload: entryRejectedPayload },
  { type: 'content.published', schemaVersion: 1, payload: entryPublishedPayload },
  { type: 'content.unpublished', schemaVersion: 1, payload: entryMovedPayload },
  { type: 'content.archived', schemaVersion: 1, payload: entryMovedPayload },
] as const;
