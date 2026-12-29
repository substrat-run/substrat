/**
 * The one fact that a wake has nothing to migrate and nothing to repair.
 *
 * Every wake used to read the whole migration journal (one row per applied migration) and, with
 * nothing pending, the whole schema catalogue to judge the derived objects against it
 * (`repairDerivedObjects`). A Durable Object bills each row read, and `sqlite_master` has no index, so
 * an idle scope paid about 1.5k rows per wake for a schema that had not moved.
 *
 * After a pass that found nothing pending and repaired nothing, the scope records a stamp in its own
 * `_substrat_meta`: a digest of what this script registers (every migration's key and SQL digest, the
 * derived plans, the version the script serves) and the journal's head (`max(rowid)`). A later wake
 * that finds the same stamp, the same head and a stamp under an hour old skips the journal and the
 * catalogue read. Anything that differs runs the whole pass, exactly as before:
 * - a changed, added or removed migration, or a different set of modules or plans, changes the digest;
 * - a migration journaled since (a half-applied pass, an older script that migrated) moves the head;
 * - no dump carries the stamp, and one copied into another storage names another object, so it never
 *   holds there; a load and a retry delete it;
 * - a script rolled back or forward serves another version, which is in the digest;
 * - anything this does not see (DDL outside a migration, a catalogue edited by hand) is found by the
 *   hour's age limit, which runs the full pass once an hour.
 */
export const MIGRATION_PROOF_KEY = 'migration-proof';

/** The stamp's longest life: past it the whole pass runs again, which is also what refreshes the stamp. */
export const MIGRATION_PROOF_MAX_AGE_MS = 60 * 60_000;

/** Bump when the pass checks something it did not: every stamp written before it is then refused. */
const PROOF_FORMAT = 1;

export interface MigrationProofStamp {
  readonly v: number;
  /** The digest of what the script registers (`proofDigestInput`). */
  readonly fp: string;
  /** The journal's highest rowid when the pass ended. */
  readonly head: number;
  /** When the full pass that wrote this ran (epoch ms). */
  readonly at: number;
}

/** What the digest covers, as text: a pure function of the registration, so two wakes of one script agree. */
export function proofDigestInput(parts: {
  readonly versionId: string;
  /** The object whose storage this stamp is about: a stamp copied into another storage names another object, so it never holds there. */
  readonly storageId: string;
  readonly steps: readonly string[];
  readonly plans: readonly (readonly [string, unknown])[][];
}): string {
  return JSON.stringify([PROOF_FORMAT, parts.versionId, parts.storageId, parts.steps, parts.plans]);
}

/** The stamp as stored, or null when it is absent, unreadable or from another format. */
export function parseProofStamp(raw: string | null): MigrationProofStamp | null {
  if (raw === null) return null;
  try {
    const s = JSON.parse(raw) as Partial<MigrationProofStamp>;
    if (s.v !== PROOF_FORMAT || typeof s.fp !== 'string' || typeof s.head !== 'number' || typeof s.at !== 'number') return null;
    return { v: s.v, fp: s.fp, head: s.head, at: s.at };
  } catch {
    return null;
  }
}

/** Whether a stamp still stands for this registration, journal head and moment. */
export function proofHolds(stamp: MigrationProofStamp | null, now: number, fp: string, head: number | null): boolean {
  if (!stamp || head === null) return false;
  // A stamp from the future (a clock that stepped back) proves nothing about the age.
  if (stamp.at > now || now - stamp.at >= MIGRATION_PROOF_MAX_AGE_MS) return false;
  return stamp.head === head && stamp.fp === fp;
}
