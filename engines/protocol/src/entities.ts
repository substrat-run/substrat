import { defineEntities } from '@substrat-run/contracts';
import { z } from 'zod';

/**
 * engine-protocol's entities (#697/#707).
 *
 * ## Why an engine declares these at all
 *
 * A vertical composing this engine needs two things it cannot get today:
 *
 * 1. **The entity-type constant.** Handlebar declares
 *    `{ entityType: 'protocol', parentType: 'workorder' }` and
 *    `{ entityType: 'workorder', parentType: 'bike' }` — permission-walk edges
 *    naming entities the vertical does not own. Both sides are unchecked strings
 *    today, and a typo is a silently dead edge.
 * 2. **The row schema.** `output` in a declared operation is a Zod schema, so a
 *    vertical operation returning a `ProtocolInstanceRow` would have to
 *    transcribe this engine's shape into Zod — a description held in agreement
 *    by nothing. Exporting the schema removes the transcription rather than
 *    asking every vertical to get it right.
 *
 * ## Five tables, one of them pointed at
 *
 * `protocol` is the only thing here the platform can point at: attachments hang
 * off it, grants narrow to it, and verticals declare relation edges to it.
 * Templates, responses, signatures and signature requests are rows this engine
 * owns and operates on — reachable through the exported in-scope functions, and
 * never the subject of an `EntityRef`. They are declared so that an erasure can
 * reach them (K-46).
 *
 * ## Erasure
 *
 * What proves a signature stays: the answers, the signatures and the labels on
 * them. The answers are in the content hash, so changing one would make every
 * later signature on that protocol fail. What goes is text beside the proof:
 *
 * - a party's sealed address and the reason they gave, on a request that names them
 *   (`party_ref`) or that their signature resolved. Nothing reads the address from
 *   the row once the request is emitted: the connector opens it from the event;
 * - the note on an answer, which is not in the hash, with the one who wrote it;
 * - the reason a protocol was voided, with the one who voided it;
 * - all of these notes and reasons on a protocol that hangs on the person
 *   themselves (`entity_id`).
 *
 * The links a row does not hold are the module's `onSubjectErased`. A request that
 * names no party id is tied to nobody until they sign, so no erasure finds it.
 *
 * The `_v2` table is the live one; `0001`'s originals stay in the journal
 * verbatim because it is append-only, and are not described here.
 */
export const protocolEntities = defineEntities({
  protocol: {
    // The table as it exists AFTER the journal runs. 0002 builds
    // `protocol_instances_v2` and then renames it over `protocol_instances`, so
    // the `_v2` name is a step in a migration, never a table a live scope has.
    // Naming it here read fine while nothing touched the renamed table; #711's
    // `ALTER TABLE protocol_instances` is what made the difference visible.
    table: 'protocol_instances',
    fields: z.object({
      id: z.string(),
      template_key: z.string(),
      template_version: z.number(),
      /** The entity this instance binds to — entity-agnostic by design. */
      entity_type: z.string(),
      entity_id: z.string(),
      status: z.enum(['open', 'pending_signature', 'signed', 'voided']),
      created_by: z.string(),
      created_at: z.string(),
      voided_by: z.string().nullable(),
      voided_reason: z.string().nullable(),
      voided_at: z.string().nullable(),
      /** Document kind: the vertical entity holding the real content. */
      content_ref_type: z.string().nullable(),
      content_ref_id: z.string().nullable(),
      /** Document kind: the hash the VERTICAL computed over its own rows. */
      bound_hash: z.string().nullable(),
      /**
       * Document kind: the attachment holding the bytes a signatory is SHOWN (#711).
       * Distinct from `bound_hash`, which is what the signature attests to — see
       * `bindDocument` for the check that keeps the two describing one document.
       */
      document_attachment_id: z.string().nullable(),
      /** Set when content freezes — the hash every signature must match. */
      frozen_hash: z.string().nullable(),
      frozen_at: z.string().nullable(),
      /** When the parties who have not signed were last reminded (#5268); null when never. */
      reminded_at: z.string().nullable(),
    }),
    erasable: ['voided_reason'],
    erasure: { subjects: ['voided_by', 'entity_id'] },
    /**
     * No `parent`. This engine is entity-agnostic: an instance binds to whatever
     * the vertical says, so only the vertical knows where protocols hang. That
     * absence is the design, not an omission.
     */
  },
  'protocol-template': {
    table: 'protocol_templates',
    fields: z.object({
      id: z.string(),
      key: z.string(),
      version: z.number(),
      title: z.string(),
      content_json: z.string(),
      created_at: z.string(),
    }),
  },
  'protocol-response': {
    table: 'protocol_responses',
    fields: z.object({
      id: z.string(),
      instance_id: z.string(),
      item_key: z.string(),
      value_json: z.string(),
      note: z.string().nullable(),
      responded_by: z.string(),
      responded_at: z.string(),
    }),
    erasable: ['note'],
    erasure: { subjects: ['responded_by'] },
  },
  'protocol-signature': {
    table: 'protocol_signatures',
    fields: z.object({
      id: z.string(),
      instance_id: z.string(),
      signed_by: z.string(),
      kind: z.enum(['primary', 'counter']),
      method: z.string(),
      content_hash: z.string(),
      evidence_ref: z.string().nullable(),
      signed_at: z.string(),
      request_id: z.string().nullable(),
      signatory_kind: z.enum(['principal', 'external']),
      signatory_label: z.string().nullable(),
    }),
  },
  'protocol-signature-request': {
    table: 'protocol_signature_requests',
    fields: z.object({
      id: z.string(),
      instance_id: z.string(),
      party_label: z.string(),
      party_kind: z.enum(['principal', 'external']),
      party_ref: z.string().nullable(),
      signature_kind: z.enum(['primary', 'counter']),
      method: z.string(),
      auth_level: z.enum(['basic', 'strong']).nullable(),
      sign_order: z.number().int().min(1).nullable(),
      contact_key_id: z.string().nullable(),
      contact_ciphertext: z.string().nullable(),
      status: z.enum(['pending', 'signed', 'declined', 'expired', 'cancelled']),
      content_hash: z.string(),
      external_ref: z.string().nullable(),
      resolved_note: z.string().nullable(),
      requested_by: z.string(),
      requested_at: z.string(),
      resolved_at: z.string().nullable(),
    }),
    erasable: ['contact_key_id', 'contact_ciphertext', 'resolved_note'],
    erasure: { subjects: ['party_ref'] },
  },
});

/**
 * The row shape, for a vertical declaring an operation that returns one.
 * `ProtocolInstanceRow` is derived from this rather than written beside it.
 */
export const protocolInstanceRow = protocolEntities.protocol.fields;
