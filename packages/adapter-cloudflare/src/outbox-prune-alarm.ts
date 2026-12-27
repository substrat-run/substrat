/**
 * #3540, K-69: the outbox prune from a scope's own alarm, first part. The alarm deletes nothing: once a
 * pass's compare visit has armed it (`LAKE_PASS_NET=compare` in the control plane), it judges once a day,
 * with the kernel's own condition (`prunableOutbox`), what it would prune by itself, and each compare visit
 * sets that beside what the pass's prune really takes, in one transaction over the same rows. A plain
 * prune visit forgets the state, so switching compare off is the way back. The real delete, and the
 * switch value that lets the pass stop visiting, come later, behind a mark the pass writes.
 *
 * The alarm shares the scope's one alarm slot (`armAlarmBy`, earliest wins). Its work is not
 * time-critical, so it asks for a wake of its own only when nothing else is due within a day
 * (`OUTBOX_PRUNE_LATE_MS`): otherwise it runs inside the alarm run that comes anyway.
 */
import type { OutboxPruneAlarmAnswer, OutboxPruneSummary } from '@substrat-run/kernel';

/** Where the scope keeps its alarm prune's state. Absent: no compare visit armed it, or a plain one forgot it. */
export const OUTBOX_PRUNE_ALARM_KEY = 'substrat:outbox-prune-alarm';

/** The longest the alarm's prune waits behind another wake, and the grace before a visit calls it overdue. */
export const OUTBOX_PRUNE_LATE_MS = 24 * 60 * 60_000;

/** One hour: a run counts as overdue only past the day's grace and this. */
const OVERDUE_SLACK_MS = 60 * 60_000;

export interface OutboxPruneAlarmState {
  /** The start of the prune hour the next run is for (`outboxPruneHourStart`, a day after the last). */
  armedFor: number;
  /** When the last run judged. */
  ranAt?: number;
  /** What it judged, and the digest of the subscribers it judged with. */
  last?: OutboxPruneSummary;
  /** Why the last run could judge nothing. */
  unavailable?: string;
}

/** What a compare visit reports of the alarm's state (`OutboxPruneAlarmAnswer.state`). */
export function outboxPruneAlarmStateOf(state: OutboxPruneAlarmState | undefined, nowMs: number): OutboxPruneAlarmAnswer['state'] {
  if (!state) return 'never';
  if (nowMs > state.armedFor + OUTBOX_PRUNE_LATE_MS + OVERDUE_SLACK_MS) return 'overdue';
  return state.ranAt === undefined ? 'armed' : 'ran';
}

/**
 * Whether the alarm's prune asks for a wake of its own, given the alarm already set: only when none is
 * set or the one set is more than a day away. A nearer wake runs `alarm()` anyway, and the prune with it.
 */
export function outboxPruneWakeWanted(current: number | null, nowMs: number): boolean {
  return current === null || current > nowMs + OUTBOX_PRUNE_LATE_MS;
}
