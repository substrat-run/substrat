/**
 * #1232: the freshness evaluator's rule, shared by the host that judges (`checkFreshness`) and the
 * scope whose alarm decides when judging is next worth it (K-69, `freshnessDueAt` in scope-do.ts),
 * so the two cannot part. Pure: no clock, no storage.
 */
import { FRESHNESS_HEARTBEAT_MINUTES } from '@substrat-run/contracts';

export type FreshnessOutcome = 'ok' | 'failed' | 'skipped';

/** A type's verdict at `now`: never observed is `skipped`, the never-run analogue, not a failure. */
export function freshnessOutcome(observedAt: string | null, withinHours: number, now: number): FreshnessOutcome {
  if (observedAt === null) return 'skipped';
  return now - Date.parse(observedAt) <= withinHours * 3_600_000 ? 'ok' : 'failed';
}

/** Whether a verdict is worth recording: it changed, or the last record is older than the heartbeat. */
export function freshnessRecordDue(outcome: FreshnessOutcome, stateOutcome: string | null, stateAt: string | null, now: number): boolean {
  return stateOutcome !== outcome || stateAt === null || now - Date.parse(stateAt) > FRESHNESS_HEARTBEAT_MINUTES * 60_000;
}

/**
 * K-69: when a type's record is next due, in epoch milliseconds: `now` when it is due already, else
 * the earlier of the heartbeat and, for a type that is `ok`, the moment its window lapses.
 */
export function freshnessNextDue(
  probe: { observedAt: string | null; stateAt: string | null; stateOutcome: string | null },
  withinHours: number,
  now: number,
): number {
  const outcome = freshnessOutcome(probe.observedAt, withinHours, now);
  if (freshnessRecordDue(outcome, probe.stateOutcome, probe.stateAt, now)) return now;
  // Past the heartbeat by a millisecond: `freshnessRecordDue` asks for strictly older.
  const heartbeat = Date.parse(probe.stateAt!) + FRESHNESS_HEARTBEAT_MINUTES * 60_000 + 1;
  if (outcome !== 'ok') return heartbeat;
  return Math.min(heartbeat, Date.parse(probe.observedAt!) + withinHours * 3_600_000 + 1);
}
