/**
 * A canary for the host's `SecretBox` (#3464, K-74): one value in the directory, sealed by the key
 * that sealed everything else there, which every seal opens first.
 *
 * **The failure it closes.** A `SecretBox` can only prove it holds the right key by opening
 * something. A host built with another key than the one the directory's secrets were sealed under
 * fails only where it opens: a subject that already has a key, a stored connection. Where it writes
 * something new it succeeds, under the wrong key: a subject's first key, a new connection's
 * credential, a connection's sealing key. Once the right key is back, none of those opens again, so a
 * lake drain carrying that subject stalls on every pass and that connection is unusable, until the
 * rows are re-wrapped, which nothing does. With the canary, a wrong key refuses to write anything,
 * exactly as no key does (`SecretBoxUnconfiguredError`, `unavailable`): its writes wait, nothing is
 * minted, and the right key's next attempt writes them.
 *
 * **Off unless a host is told a mode** (`secretBoxCanary`). Turning it on for a directory that
 * already holds sealed secrets needs the canary to be seeded by a key that is right, and which key
 * that is cannot be decided by the code that is asking. So the mode names how a directory with no
 * canary is seeded, and there is no default among them:
 *
 * - `fresh-only`: seeded only by the first seal into a directory holding no sealed secret at all. A
 *   directory that already holds some refuses every seal until it is seeded some other way, which
 *   is nothing built today.
 * - `adopt-oldest`: a directory holding sealed secrets is seeded by a key that opens the OLDEST of
 *   them (by when it was sealed). The oldest was sealed before any later key change, so a key that
 *   opens it is the one the directory began with; a key that does not refuses. An empty directory is
 *   seeded as `fresh-only` seeds it.
 *
 * A seeded directory is judged the same in both modes: the canary opens to what it was sealed from,
 * or the seal is refused. A canary another key seeded first (two hosts seeding at once) refuses the
 * loser.
 *
 * **What it does not do.** It guards writes only: an open under a wrong key throws, as it does
 * without the canary. It re-wraps nothing a wrong key wrote before the canary was turned on. And a
 * directory whose oldest secret was itself sealed by a wrong key is adopted by that wrong key; the
 * operator's check that the deployment holds the key its connections open with is what rules that
 * out.
 *
 * Cost: per host instance, one directory read and one open on the first seal, and nothing after it
 * succeeds. A refusal for a wrong key is remembered by the instance too, since its key cannot change.
 * A failure to READ is not remembered: the next seal asks again.
 */

import { SecretBoxUnconfiguredError, type SealedSecret, type SecretBox } from './secret-box.js';

export const SECRET_BOX_CANARY_MODES = ['off', 'fresh-only', 'adopt-oldest'] as const;
export type SecretBoxCanaryMode = (typeof SECRET_BOX_CANARY_MODES)[number];

/**
 * The directory's one canary row, on both adapters. A fixed `id` rather than a `CHECK`: the spine's
 * DDL is compared between the adapters, and CHECK constraints are not part of that comparison.
 */
export const SECRET_BOX_CANARY_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_secret_box_canary (
    id          TEXT PRIMARY KEY,
    key_id      TEXT NOT NULL,
    ciphertext  TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );`;

/** The canary row's one `id`. */
export const SECRET_BOX_CANARY_ID = 'canary';

/**
 * The oldest secret the directory holds sealed under the host's box, across every table that holds
 * one: a connection's credential (sealed again on each rotation, hence `updated_at`), a connection's
 * sealing key, a subject's key (a shredded subject's row holds none), and a named environment's secret
 * settings (sealed again when set again). One row or none.
 * A scan of each table: it runs only while a directory has no canary, at most once per host instance.
 */
export const OLDEST_WRAPPED_SECRET_SQL = `
  SELECT key_id, ciphertext FROM (
    SELECT key_id, ciphertext, updated_at AS sealed_at FROM _substrat_connection_secrets
    UNION ALL
    SELECT wrapped_key_id, wrapped_private, created_at FROM _substrat_connection_keys
    UNION ALL
    SELECT key_id, wrapped_dek, created_at FROM _substrat_subject_keys WHERE wrapped_dek IS NOT NULL AND key_id IS NOT NULL
    UNION ALL
    SELECT key_id, ciphertext, updated_at FROM environment_secrets
  ) ORDER BY sealed_at LIMIT 1`;

/** The storage half each adapter fills with its directory. Sync or async, as `SubjectKeyRecords`. */
export interface SecretBoxCanaryRecords {
  read(): Promise<SealedSecret | undefined> | SealedSecret | undefined;
  /** `INSERT OR IGNORE`: the first canary stays, and the caller reads back which one that is. */
  insert(row: SealedSecret & { createdAt: string }): Promise<void> | void;
  /** The oldest sealed secret the directory holds (`OLDEST_WRAPPED_SECRET_SQL`), if any. */
  oldestWrapped(): Promise<SealedSecret | undefined> | SealedSecret | undefined;
}

/** What the canary is sealed from. Not a secret: it proves which key sealed it, nothing else. */
const CANARY_PLAINTEXT = 'substrat:secret-box-canary:v1';

/** What a box finds in the directory: the canary, and (only when there is none) the oldest sealed secret. */
export type CanaryRead = 'absent' | 'opens' | 'does-not-open';
export interface SecretBoxCanaryInspection {
  canary: CanaryRead;
  /** Read only when the directory has no canary: a seeded directory is judged by its canary alone. */
  oldestSealedSecret: CanaryRead | 'not-read';
}

/** The reads `guardSecretBox` decides from, and nothing it writes. */
type CanaryReads = Pick<SecretBoxCanaryRecords, 'read' | 'oldestWrapped'>;

async function opensTo(box: SecretBox, sealed: SealedSecret, expected?: string): Promise<boolean> {
  try {
    const plain = await box.open(sealed);
    return expected === undefined || plain === expected;
  } catch {
    return false;
  }
}

/** Read the canary, and the oldest sealed secret when there is no canary, and try `box` on each. Writes nothing. */
export async function inspectSecretBoxCanary(box: SecretBox, records: CanaryReads): Promise<SecretBoxCanaryInspection> {
  const stored = await records.read();
  if (stored) {
    return { canary: (await opensTo(box, stored, CANARY_PLAINTEXT)) ? 'opens' : 'does-not-open', oldestSealedSecret: 'not-read' };
  }
  const oldest = await records.oldestWrapped();
  return { canary: 'absent', oldestSealedSecret: !oldest ? 'absent' : (await opensTo(box, oldest)) ? 'opens' : 'does-not-open' };
}

/**
 * Whether a mode admits a seal on what an inspection found: `true`, or why not. The one decision the
 * guard acts on and the preflight reports, so the two cannot disagree. `true` on an absent canary
 * means the seal seeds it.
 */
export function canaryAdmits(inspection: SecretBoxCanaryInspection, mode: Exclude<SecretBoxCanaryMode, 'off'>): true | string {
  if (inspection.canary === 'opens') return true;
  if (inspection.canary === 'does-not-open') return 'the canary does not open under it';
  if (inspection.oldestSealedSecret === 'absent') return true;
  if (mode === 'fresh-only') return 'the directory holds sealed secrets and no canary, and fresh-only seeds only an empty directory';
  return inspection.oldestSealedSecret === 'opens' ? true : 'the oldest sealed secret in the directory does not open under it';
}

/**
 * #3464: what each mode would do with `box` on this directory, read without writing: the inspection,
 * and per mode `true` (a seal would go ahead, seeding the canary if there is none) or the reason it
 * would be refused. For a person deciding the mode before setting it.
 */
export async function secretBoxCanaryPreflight(
  box: SecretBox,
  records: CanaryReads,
): Promise<SecretBoxCanaryInspection & { wouldSeal: Record<'fresh-only' | 'adopt-oldest', true | string> }> {
  const inspection = await inspectSecretBoxCanary(box, records);
  return {
    ...inspection,
    wouldSeal: { 'fresh-only': canaryAdmits(inspection, 'fresh-only'), 'adopt-oldest': canaryAdmits(inspection, 'adopt-oldest') },
  };
}

/** #3464: what a host's `HostAdmin.secretBoxCanaryPreflight` answers: its mode, and with a key, the preflight. */
export type SecretBoxCanaryPreflightReport = { mode: SecretBoxCanaryMode } & (
  | { keyConfigured: false }
  | ({ keyConfigured: true } & Awaited<ReturnType<typeof secretBoxCanaryPreflight>>)
);

/**
 * The K-24 access receipt a preflight leaves. The preflight opens sealed material for a person (the
 * canary, or the directory's oldest sealed secret), so it is recorded like every other directory read
 * of it, even though it returns only a verdict. The receipt carries verdicts and nothing else: no
 * plaintext, no ciphertext, no key id, and no subject or connection id, since the oldest secret is
 * read without knowing whose it is. `resultCount` is how many sealed values the box opened: 0 or 1.
 */
export function secretBoxCanaryReceipt(report: SecretBoxCanaryPreflightReport): {
  params: { mode: SecretBoxCanaryMode; keyConfigured: boolean; canary?: CanaryRead; oldestSealedSecret?: CanaryRead | 'not-read' };
  resultCount: number;
} {
  if (!report.keyConfigured) return { params: { mode: report.mode, keyConfigured: false }, resultCount: 0 };
  const { mode, canary, oldestSealedSecret } = report;
  return {
    params: { mode, keyConfigured: true, canary, oldestSealedSecret },
    resultCount: canary === 'opens' || oldestSealedSecret === 'opens' ? 1 : 0,
  };
}

/**
 * `box`, guarded: every `seal` first proves the box holds the directory's key, and refuses as an
 * unconfigured box does when it does not. `open` is the box's own. `off` returns `box` itself, so a
 * host that is not told a mode behaves exactly as before.
 */
export function guardSecretBox(box: SecretBox, records: SecretBoxCanaryRecords, mode: SecretBoxCanaryMode): SecretBox {
  if (mode === 'off') return box;
  /** Settled per instance: `true` once proven, or the refusal for this box's key. */
  let verdict: true | SecretBoxUnconfiguredError | undefined;
  let pending: Promise<true | SecretBoxUnconfiguredError> | undefined;

  const refuse = (why: string) =>
    new SecretBoxUnconfiguredError(`this host's SecretBox does not hold the directory's key: ${why}. Nothing was sealed`);

  const judge = async (): Promise<true | SecretBoxUnconfiguredError> => {
    const inspection = await inspectSecretBoxCanary(box, records);
    const admitted = canaryAdmits(inspection, mode);
    if (admitted !== true) return refuse(admitted);
    if (inspection.canary === 'opens') return true;
    const sealed = await box.seal(CANARY_PLAINTEXT);
    await records.insert({ ...sealed, createdAt: new Date().toISOString() });
    // Read back: two hosts can seed at once, and only the stored canary decides.
    const winner = await records.read();
    return winner && (await opensTo(box, winner, CANARY_PLAINTEXT)) ? true : refuse('another key seeded the canary first');
  };

  const ensure = async (): Promise<void> => {
    if (verdict === undefined) {
      pending ??= judge().finally(() => {
        pending = undefined;
      });
      verdict = await pending;
    }
    if (verdict !== true) throw verdict;
  };

  return {
    async seal(plaintext) {
      await ensure();
      return box.seal(plaintext);
    },
    open: (sealed) => box.open(sealed),
  };
}
