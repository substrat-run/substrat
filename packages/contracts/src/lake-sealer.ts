/**
 * K-74 (owner decision 2026-12-09): the lake's bytes leave from the app's own script, and the keys
 * that seal them stay on the platform. The control plane's `LakeSealerCalls` entrypoint seals one
 * scope's batch of personal-data payloads under each subject's key; the uploader gives it, as the
 * service binding {@link LAKE_SEALER_BINDING} with the app in its props, only to a script whose app
 * the control plane lists for the script-side lake writer.
 */
export const LAKE_SEALER_BINDING = 'SUBSTRAT_LAKE_SEALER';
export const LAKE_SEALER_ENTRYPOINT = 'LakeSealerCalls';

/**
 * The outbox stream the writer ships to, bound as a Pipelines binding beside the sealer: the same
 * stream the control plane's own drain writes. With {@link OUTBOX_LAKE_TRACE_ID_BINDING} set to `on`,
 * the stream was provisioned with the `trace_id` column and a row carries it, as the control plane's
 * own rows do. The uploader binds it to every writer it supplies.
 */
export const OUTBOX_LAKE_BINDING = 'SUBSTRAT_OUTBOX_LAKE';
export const OUTBOX_LAKE_TRACE_ID_BINDING = 'SUBSTRAT_OUTBOX_LAKE_TRACE_ID';

/** The most payloads one seal call takes: one batch of a scope's event drain. */
export const LAKE_SEALER_MAX_ITEMS = 200;

/**
 * The most plaintext one seal call takes, in UTF-16 code units: a batch's payloads, summed. The
 * sealer refuses a call over it, so a caller splits a batch to fit (a stored payload is under the
 * 2 MB row limit, so one always fits alone).
 */
export const LAKE_SEALER_MAX_CHARS = 4 * 1024 * 1024;

/** One payload to seal: its subject and the payload's JSON text. */
export interface LakeSealItem {
  subjectId: string;
  plaintext: string;
}

/** A sealed payload as it travels: the wrapping key's id and the ciphertext. */
export interface LakeSealedCell {
  keyId: string;
  ciphertext: string;
}

/**
 * - `seal: 'on'`: `cells[i]` seals `items[i]`, and a `null` cell is a subject a shred tombstoned,
 *   whose payload ships as `null`.
 * - `seal: 'off'`: this environment ships payloads in the clear (`LAKE_PAYLOAD_SEAL=off`).
 * - `ok: false`: refused, and the writer ships nothing for the batch.
 */
export type LakeSealAnswer =
  | { ok: true; seal: 'on'; cells: (LakeSealedCell | null)[] }
  | { ok: true; seal: 'off' }
  | { ok: false; reason: string };

/** `markShipped`'s answer: how many of the ids were stamped now, or refused. */
export type LakeMarkAnswer = { ok: true; drained: number } | { ok: false; reason: string };

export interface LakeSealerCallsBinding {
  seal(tenantId: string, scopeId: string, items: readonly LakeSealItem[]): Promise<LakeSealAnswer>;
  /**
   * After the stream confirmed a batch, stamp it shipped in its scope through the platform's audited
   * door (`markEventsDrained`), so the admin log records the egress as it does for the control
   * plane's own drain. Ids only, at most {@link LAKE_SEALER_MAX_ITEMS}.
   */
  markShipped(tenantId: string, scopeId: string, eventIds: readonly string[]): Promise<LakeMarkAnswer>;
}
