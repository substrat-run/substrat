/**
 * A version's retirement date (#3374 decision (c), K-58 step 7), judged once for both adapters.
 *
 * A version never rebuilt keeps the up-calls and the legacy checks it was built with, so it holds the
 * withdrawal of the shared credentials back for as long as it is live. The owner decided it gets a
 * bridge (Q10's per-deployment values) and an end: a date, set by staff, that the platform shows to
 * the app's owner and to every install that runs the version. This is the end's rule:
 *
 * - **At least `VERSION_RETIREMENT_MIN_DAYS` out** from the moment it is set (K-65's 90 days), so
 *   whoever is shown it has that long to push again or move.
 * - **Never moved earlier.** A later date is accepted, still at least the minimum out; the same date
 *   again changes nothing and records nothing. A date cannot be cleared: whoever was shown one was
 *   told the version ends, and a retraction is a later date, never silence.
 *
 * Nothing happens at the date yet; what does is a later step's. The adapters read the version's row
 * and write it in one unit, so two staff writes cannot pass each other's judgement.
 */
import { VERSION_RETIREMENT_MIN_DAYS, substratError } from '@substrat-run/contracts';

const DAY_MS = 86_400_000;

/**
 * What a write of `next` over the stored `current` records: the date to store, as UTC ISO 8601, or
 * `null` when it is the date already set and nothing is written. Throws a refusal otherwise.
 */
export function versionRetirementJudgement(
  versionId: string,
  current: string | null | undefined,
  next: string,
  nowMs: number,
): string | null {
  const nextMs = Date.parse(next);
  if (Number.isNaN(nextMs)) throw substratError('validation_failed', `retiresAt is not an instant: ${next}`);
  if (current) {
    const currentMs = Date.parse(current);
    if (nextMs === currentMs) return null;
    if (nextMs < currentMs) {
      throw substratError('conflict', `version ${versionId} already retires on ${current}; a retirement date is never moved earlier`);
    }
  }
  if (nextMs < nowMs + VERSION_RETIREMENT_MIN_DAYS * DAY_MS) {
    throw substratError(
      'validation_failed',
      `a retirement date is at least ${VERSION_RETIREMENT_MIN_DAYS} days out; ${next} is sooner`,
    );
  }
  return new Date(nextMs).toISOString();
}
