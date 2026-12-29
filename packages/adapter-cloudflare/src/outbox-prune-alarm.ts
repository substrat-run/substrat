/**
 * #3540, K-69: the outbox prune from a scope's own alarm. Once a pass's compare visit has armed it
 * (`LAKE_PASS_NET=compare` in the control plane), it judges once a day, with the kernel's own condition
 * (`prunableOutbox`), what it would prune by itself, and each compare visit sets that beside what the pass's
 * prune really takes, in one transaction over the same rows. A plain prune visit forgets the state, so
 * switching compare off is the way back. It DELETES only under a grant: the pass's hand-over
 * (`LAKE_PASS_NET=on`, below) or, for a version that asks (K-74), the one-run grant the control plane answered its own
 * ask with. It deletes by the retention the grant carries, and what it deleted is kept in the scope's own storage until
 * the control plane acknowledges it (`OUTBOX_PRUNE_REPORT_KEY`).
 *
 * The alarm shares the scope's one alarm slot (`armAlarmBy`, earliest wins). Its work is not
 * time-critical, so it asks for a wake of its own only when nothing else is due within a day
 * (`OUTBOX_PRUNE_LATE_MS`): otherwise it runs inside the alarm run that comes anyway.
 */
import type { OutboxPruneAlarmAnswer, OutboxPruneSummary } from '@substrat-run/kernel';
import { noAlarmStanding } from '@substrat-run/kernel/alarm';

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
  /** (c): what the last run deleted, under the pass's hand-over; absent where it held none. */
  deleted?: number;
  /**
   * (c): a plain visit forgot the alarm prune but its report is not yet acknowledged: only the marker that a visit still
   * has something to answer. The alarm does not run, and a compare or a hand-over reads it as no state.
   */
  stopped?: true;
}

/** The alarm prune's state as the alarm, a compare visit and a hand-over read it: a plain visit's marker is no state. */
export function liveOutboxPruneState(state: OutboxPruneAlarmState | undefined): OutboxPruneAlarmState | undefined {
  return state?.stopped ? undefined : state;
}

/**
 * What a compare visit reports of the alarm's state (`OutboxPruneAlarmAnswer.state`). `ran` holds only until
 * an hour past the hour it is armed for: a run that has not come by then reads `armed`, which no pass counts
 * as done, and `overdue` past the day's grace.
 */
export function outboxPruneAlarmStateOf(state: OutboxPruneAlarmState | undefined, nowMs: number): OutboxPruneAlarmAnswer['state'] {
  if (!state) return 'never';
  if (nowMs > state.armedFor + OUTBOX_PRUNE_LATE_MS + OVERDUE_SLACK_MS) return 'overdue';
  return state.ranAt === undefined || nowMs > state.armedFor + OVERDUE_SLACK_MS ? 'armed' : 'ran';
}

/** Whole days an overdue run is late, counted from the hour it was armed for. */
export function outboxPruneLateDays(state: OutboxPruneAlarmState, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - state.armedFor) / 86_400_000));
}

/**
 * (c): the next whole hour after `nowMs`, where a lap its batch cap stopped continues. A whole hour, so a
 * repeated ask for the same lap writes the same time and the slot sees no new write (245's S3).
 */
export function outboxPruneNextHour(nowMs: number): number {
  return Math.floor(nowMs / 3_600_000) * 3_600_000 + 3_600_000;
}

/**
 * (c): where a scope keeps when its open prune lap began, in the synchronous key-value storage, written in
 * the same transaction as the prune that opened it and removed by the one that closes it. Absent: no lap is
 * open, or one opened before this was kept, which the next prune that sees it open records from then.
 */
export const OUTBOX_PRUNE_LAP_KEY = 'substrat:outbox-prune-lap';

/** Whole days the open lap has run: past its hour and still open is a scope behind its prune. */
export function outboxPruneLapDays(openedAt: number, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - openedAt) / 86_400_000));
}

/**
 * Whether the alarm's prune asks for a wake of its own, given the alarm already set: only when none will
 * fire (none is set, or the one set stands well past, `noAlarmStanding`) or the one set is more than a day
 * away. A nearer wake runs `alarm()` anyway, and the prune with it.
 */
export function outboxPruneWakeWanted(current: number | null, nowMs: number): boolean {
  return noAlarmStanding(current, nowMs) || (current !== null && current > nowMs + OUTBOX_PRUNE_LATE_MS);
}

/**
 * #3540 (c): where a scope keeps the hand-over the pass granted it (`takeOutboxPruneHandOff`), in the
 * object's synchronous key-value storage, so it is written, read and removed in the same transaction as the
 * rows a prune deletes. Absent: the pass prunes this scope, as it always has.
 */
export const OUTBOX_PRUNE_HANDOFF_KEY = 'substrat:outbox-prune-handoff';

/**
 * (c): what the scope's alarm deleted that the pass has not yet acknowledged, written in the same transaction as the
 * delete (synchronous key-value storage). A visit of the pass answers it without removing it; the pass acknowledges
 * what it recorded (`acknowledgeOutboxPruneReport`) and only then is that part removed. Absent: the alarm deleted
 * nothing unacknowledged (the key is kept at count 0 once acknowledged, so the running total `upTo` goes on). It is told with the scope's next ask (K-74) or answered by a visit of the pass; no wake is made for it, so an idle scope makes no call on its account.
 */
export const OUTBOX_PRUNE_REPORT_KEY = 'substrat:outbox-prune-alarm-report';

export interface OutboxPruneReport {
  /** Rows deleted and not yet acknowledged, over every run of the alarm. */
  count: number;
  /** The latest cutoff a run deleted up to. */
  through: string;
  /** When the last run that deleted did, by the scope's clock (ISO). */
  at: string;
  /** Rows deleted in all, up to this report: `upTo - count` is what has been acknowledged. */
  upTo: number;
}

/** The report after a run that deleted `deleted` rows up to `through`, added to what an earlier run left unacknowledged. */
export function outboxPruneReportAfter(before: OutboxPruneReport | undefined, deleted: number, through: string, at: string): OutboxPruneReport {
  return {
    count: (before?.count ?? 0) + deleted,
    through: before !== undefined && Date.parse(before.through) > Date.parse(through) ? before.through : through,
    at,
    upTo: (before?.upTo ?? 0) + deleted,
  };
}

/**
 * The report once the pass has acknowledged everything up to `upTo`. Only the acknowledged part goes: a run that deleted
 * since leaves its rows for the next visit. An acknowledgement already applied changes nothing (the same one can arrive
 * twice), and one naming more than was ever deleted is not believed.
 */
export function outboxPruneReportAcknowledged(report: OutboxPruneReport, upTo: number): OutboxPruneReport {
  if (upTo > report.upTo) return report;
  if (upTo <= report.upTo - report.count) return report;
  // Fully acknowledged, the running total stays (count 0): a later report continues it, so an acknowledgement
  // heard again can never name rows it did not see, and two histories never read alike.
  return { ...report, count: report.upTo - upTo };
}

export interface OutboxPruneHandOff {
  /** The version the pass saw the scope run when it granted this; any other version holds no hand-over. */
  versionId: string;
  /** The digest of the subscribers the pass and the alarm agreed on; another digest holds none. */
  digest: string;
  /** Past this the hand-over is void until the pass grants it again. */
  leaseUntil: number;
  /** When the scope's own clock granted it: a clock read before this has gone back, and holds none. */
  grantedAt: number;
  /**
   * The retention the pass cut its own prune with, in whole days, handed over with the rest: the alarm deletes by this
   * and never by a shorter one. Absent (a hand-over written before it was kept): the alarm deletes nothing.
   */
  retentionDays?: number;
  /** K-74: a grant the scope asked for, good for ONE run: removed in the delete's own transaction, whatever that run decides. */
  oneRun?: true;
  /** K-74: the rows of the scope's report the control plane has recorded, taken off it in the delete's transaction before the delete. */
  acknowledged?: { at: string; upTo: number };
}

/** K-74: where the app's own host notes, for one version, the digest of the subscribers it names (the alarm's second source). */
export const SCOPE_SERVED_DIGEST_KEY = 'substrat:served-digest';

/** K-74: how long a grant the scope asked for lasts: the run it was asked for. */
export const OUTBOX_PRUNE_ASK_LEASE_MS = 5 * 60_000;

/**
 * (c): how long a hand-over granted now lasts. Never past an hour after the end of the scope's next prune
 * hour by its own clock, whatever lease the pass asked for: a missed hour lapses it, so a clock that jumps or
 * an hour without a pass delays a prune and never extends a hand-over.
 */
export function outboxPruneLeaseUntil(hourStart: number, nowMs: number, leaseMs: number): number {
  return Math.min(nowMs + leaseMs, hourStart + 86_400_000 + 2 * 3_600_000);
}

/** Why a scope's alarm may not delete under this hand-over now, or null when it may. Every check is a refusal. */
export function outboxPruneHandOffRefusal(
  handOff: OutboxPruneHandOff | undefined,
  at: { versionId: string | null; digest: string | null; nowMs: number },
): string | null {
  if (!handOff) return 'not handed over';
  if (!Number.isInteger(handOff.retentionDays) || (handOff.retentionDays as number) < 1) return 'no retention was handed over';
  if (at.versionId === null || at.versionId !== handOff.versionId) return 'another version runs than the one handed over';
  if (at.nowMs >= handOff.leaseUntil) return 'the hand-over lapsed';
  if (!(at.nowMs >= handOff.grantedAt)) return 'the clock reads before the hand-over was granted';
  if (at.digest === null || at.digest !== handOff.digest) return 'its subscribers are not the ones handed over';
  return null;
}
