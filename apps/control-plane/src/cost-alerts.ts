import type { CostAnomalies, PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * The daily cost-jump alert (#3316), by e-mail.
 *
 * When the cost rollup has read a new closed day, the platform judges it: a Durable Object class, a
 * script or the whole day that cost `COST_ANOMALY_THRESHOLDS.ratio` times the day before, or more than
 * its ceiling in USD, is a jump. A jump is filed as an ops-failure row (`cost.jump`), which is what the
 * staff failure digest mails (`failure-alerts.ts`, `STAFF_ALERT_EMAIL`) — the one path mail already
 * leaves this plane by, as the mail-quota alert (#4374, step D) goes. Nothing here sends mail itself, so
 * with `STAFF_ALERT_EMAIL` unset the row is still the record and nobody is mailed.
 *
 * Once a day: a row for a day already filed is not filed again, however often the rollup reads on.
 * Counts and dollars only, never a name from a tenant: the subjects are the platform's own classes and
 * scripts.
 */
export const COST_JUMP_OPERATION = 'cost.jump';

/** How many jumps the message names before it counts the rest. */
const NAMED = 8;
const usd = (s: string) => `$${Number(s).toFixed(2)}`;
const times = (r: number | null) => (r === null ? 'nothing the day before' : `${r >= 100 ? Math.round(r) : r.toFixed(1)}× the day before`);

/** The alert's text for `day`, or null when nothing on that day was a jump. */
export function costJumpMessageOf(reading: Pick<CostAnomalies, 'jumps' | 'truncated'>, day: string): string | null {
  const jumps = reading.jumps.filter((j) => j.day === day);
  if (jumps.length === 0) return null;
  const line = (j: CostAnomalies['jumps'][number]) =>
    `${j.subject === 'total' ? 'the day in total' : `${j.subject} ${j.name ?? 'unknown class'}`}: ${usd(j.costUsd)}, ${times(j.ratio)}${j.flags.includes('absolute') ? ', over its ceiling' : ''}`;
  const rest = jumps.length - NAMED;
  const text = `${day}: ${jumps.slice(0, NAMED).map(line).join('; ')}${rest > 0 ? `; and ${rest} more` : ''}${reading.truncated ? ' (a day hit the row cap: a lower bound)' : ''}. See Cost anomalies in the console.`;
  return text.slice(0, 1500);
}

export interface CostJumpAlertOptions {
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
  actor: PlatformActorId;
  /** The reading over the closed day and the one before it. */
  read: () => Promise<Pick<CostAnomalies, 'jumps' | 'truncated'> | null>;
  /** The closed day to judge: yesterday, UTC. */
  day: string;
}

export type CostJumpAlertOutcome =
  | { status: 'skipped'; reason: 'no-rollup' | 'already-filed' | 'no-jump' }
  | { status: 'filed'; message: string };

/** Judges `day` and files one `cost.jump` row when it holds a jump. Throws only what its reads throw. */
export async function fileCostJumpAlert(opts: CostJumpAlertOptions): Promise<CostJumpAlertOutcome> {
  // The row's own time is after the day it is about, so `since` the day's start finds it.
  const filed = await opts.admin.listOpsFailures(opts.actor, { operation: COST_JUMP_OPERATION, since: `${opts.day}T00:00:00.000Z`, limit: 100 });
  if (filed.some((f) => f.message.startsWith(`${opts.day}:`))) return { status: 'skipped', reason: 'already-filed' };
  const reading = await opts.read();
  if (!reading) return { status: 'skipped', reason: 'no-rollup' };
  const message = costJumpMessageOf(reading, opts.day);
  if (message === null) return { status: 'skipped', reason: 'no-jump' };
  await opts.admin.recordOpsFailure({ actor: opts.actor, operation: COST_JUMP_OPERATION, code: null, message });
  return { status: 'filed', message };
}
