/**
 * One rule, for both hosts, for a sweep-run entry that repeats its unit's newest row: while that row says
 * the same (kind, outcome, error, version) and is younger than the entry's window, the entry writes nothing.
 * Any change is written at once, and so is an entry older than the newest row (a time in the future never
 * holds a later entry back). A held entry refreshes nothing, so the next one written is timed from the
 * stored row, and a reader of rows sees at least one per window. Each kind of repeat is one rule,
 * recognised by the entry's shape or by a mark its sender set; the first that applies decides. Every
 * window stays under the reader that judges that kind's silence.
 *
 * "Its unit's newest row" is the newest of the rows its rule compares with (`compares`): a pulse with the
 * unit's newest pulse, a failure with the unit's newest run, ok or failed, and the rest with the unit's newest
 * row of any outcome. A pulse and a failure of one schedule share a unit (`<scope>:<operation>`), and each
 * compared with the other would be written every time the other was, so neither held.
 *
 * Each host reads that row itself (`kind = ? AND unit = ?`, then `SWEEP_REPEAT.newestWhere(entry)`, then
 * `ORDER BY id DESC LIMIT 1`) and asks `SWEEP_REPEAT.held`, so the two cannot disagree about what holds.
 */

/** What a rule reads off an entry, in the kernel's words (`SweepRunInput`, with the time it is written at). */
export interface SweepRepeatEntry {
  kind: string;
  outcome: string;
  error: string | null;
  scopeId: string | null;
  version: string | null;
  /** The sender's mark that this entry may stand on the newest identical row (`SweepRunInput.mayRepeat`). */
  mayRepeat?: boolean;
  at: string;
}

/** The unit's newest stored row, as a host reads it. */
export interface SweepRepeatNewest {
  outcome: string;
  error: string | null;
  version: string | null;
  at: string;
}

export interface SweepRepeatRule {
  readonly name: string;
  readonly windowMs: number;
  readonly applies: (entry: SweepRepeatEntry) => boolean;
  /**
   * Which of the unit's rows an entry is compared with: `unit`, its newest row of any outcome; `pulse`, its
   * newest pulse (`skipped`, no error); `run`, its newest run (`ok` or `failed`).
   */
  readonly compares: 'unit' | 'pulse' | 'run';
}

/** The condition each `compares` adds to a host's newest-row read: constants, never an entry's value. */
const NEWEST_WHERE: Readonly<Record<SweepRepeatRule['compares'], string>> = {
  unit: '',
  pulse: " AND outcome = 'skipped' AND error IS NULL",
  run: " AND outcome IN ('ok', 'failed')",
};

const MIN = 60_000;
const isSchedule = (e: SweepRepeatEntry): boolean => e.kind === 'schedule' && e.scopeId != null;

/**
 * - `connector-ok`, an hour: a connector sweep's OK its sender marked `mayRepeat` (nothing landed, granted
 *   or bound, and not the first sweep after one that died). Every connection is swept every fifteen
 *   minutes, so a shorter window would save nothing; what needs a fresher time reads the connection's
 *   attempt marker (the poll interval, a binding's last OK), and the failing-syncs gate is a day.
 * - `schedule-pulse`, eight minutes: a scope's liveness pulse (`schedulePulseDue`), one `skipped` schedule
 *   entry with no error, sent in the first three minutes of every ten; the dashboard calls a sweeper silent
 *   after thirty-two (`SWEEPER_SILENT_AFTER_MS`). Not longer: one missed pass in a window must not reach it.
 * - `schedule-skip`, twenty minutes: a schedule skipped with its reason (switched off, held by the scope's
 *   lifecycle, deferred). The scope's newest row is its liveness, and a pass carrying such an entry sends no
 *   pulse, so the row is renewed inside thirty-two with a pass or two to spare.
 * - `schedule-failure`, ten minutes: the newest failure is also the schedule's `lastRun`, called overdue at
 *   the newest row plus its cadence plus fifteen. A held run's newest row can be the window plus a pass
 *   old, so ten keeps even a one-minute schedule that keeps failing from reading as overdue. Its finding
 *   reopens a resolved one only when a row is written, and a failure's count on its finding is one per
 *   window, not one per pass.
 *
 * A pulse is compared with the unit's newest pulse: what reads it is the time of the scope's newest row of
 * any outcome, which a run written in between only makes younger. A failure is compared with the unit's
 * newest run, which is the `lastRun` it stands for: a pulse in between changes nothing that reads it, and an
 * `ok` in between is a change, written at once. The other two rules compare with the unit's newest row.
 */
const RULES: readonly SweepRepeatRule[] = [
  { name: 'connector-ok', windowMs: 60 * MIN, applies: (e) => e.kind === 'connector' && e.outcome === 'ok' && e.mayRepeat === true, compares: 'unit' },
  { name: 'schedule-pulse', windowMs: 8 * MIN, applies: (e) => isSchedule(e) && e.outcome === 'skipped' && e.error == null, compares: 'pulse' },
  { name: 'schedule-skip', windowMs: 20 * MIN, applies: (e) => isSchedule(e) && e.outcome === 'skipped' && e.error != null, compares: 'unit' },
  { name: 'schedule-failure', windowMs: 10 * MIN, applies: (e) => isSchedule(e) && e.outcome === 'failed', compares: 'run' },
];

export const SWEEP_REPEAT = {
  rules: RULES,
  /** The rule an entry falls under, or none: an entry no rule names is always written. */
  ruleOf: (entry: SweepRepeatEntry): SweepRepeatRule | undefined => RULES.find((r) => r.applies(entry)),
  /** What a host's read of the unit's newest row adds after `kind = ? AND unit = ?` for `entry` (`compares`). */
  newestWhere: (entry: SweepRepeatEntry): string => NEWEST_WHERE[RULES.find((r) => r.applies(entry))?.compares ?? 'unit'],
  /**
   * Whether `entry` writes nothing: its rule applies, and `newest`, the row its rule compares with (read with
   * `newestWhere`), says the same inside the rule's window.
   */
  held: (entry: SweepRepeatEntry, newest: SweepRepeatNewest | undefined): boolean => {
    const rule = RULES.find((r) => r.applies(entry));
    if (!rule || !newest) return false;
    if (newest.outcome !== entry.outcome || newest.error !== entry.error || (newest.version ?? null) !== (entry.version ?? null)) return false;
    const age = Date.parse(entry.at) - Date.parse(newest.at);
    return age >= 0 && age < rule.windowMs;
  },
} as const;
