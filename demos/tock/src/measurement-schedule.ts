/**
 * When a day of ad-insertion records is counted, and as what — HOST code (#3712).
 *
 * Two kinds of count, recorded in two tables that never mix (concept section 13):
 *
 * - **final**: a closed UTC day, counted once it has ended and a settle period has passed,
 *   because the producer's edge keeps writing late batches after midnight. Recorded by
 *   `tock/record-final-measurement`, which is unique on (day, rule) in the scope database.
 *   A day already final is not read again, and a retry of one whose answer was lost writes
 *   nothing new.
 * - **provisional**: today, counted every `provisionalEveryMs` for pacing. Recorded by
 *   `tock/record-provisional-measurement` beside the finals, never among them.
 *
 * `dueRuns` decides what is due from a clock and what is already recorded. It is pure, so the
 * policy can be read and tested on its own. `runDueMeasurements` asks the scope what is
 * recorded, reads each due day through `measureDay` (section 12's reader: the tenant's own
 * layout, bounded, by key and content hash), and records it.
 *
 * ## Nothing calls this yet
 *
 * There is no trigger here: no cron, no alarm, no binding. Whatever calls this runs it for
 * ONE scope, with the tenant the router asserts and that tenant's bucket. A pass over every
 * tenant on a timer is what the target architecture removes (K-69), and this file does not
 * add one. A day that is missed is not lost: every closed day in the look-back window without
 * a final is due again on the next call.
 *
 * The clock is the caller's: `now` is passed in, never read here, so a test drives a day with
 * a manual clock and the scope judges "has this day ended" by its own.
 */
import { measureDay, SourceRefusal, type ObjectSource, type SourceLimits, type SourceRefusalCode } from './measurement-source.js';
import { breakdownOf, ruleHashOf, ruleStatesOf, type CoverageRule } from './measurement.js';

export interface SchedulePolicy {
  /** How long after a UTC day ends before it is counted as final. Late batches arrive in it. */
  settleMs: number;
  /** How often today is counted provisionally. */
  provisionalEveryMs: number;
  /** How many closed days back a call still looks for one without a final. */
  lookbackDays: number;
}

export const DEFAULT_SCHEDULE_POLICY: SchedulePolicy = {
  settleMs: 2 * 60 * 60_000,
  provisionalEveryMs: 60 * 60_000,
  lookbackDays: 7,
};

export type MeasurementKind = 'final' | 'provisional';

export interface DueRun {
  kind: MeasurementKind;
  day: string;
}

/** What the scope already holds for one rule, as far as the planner needs it. */
export interface RecordedMeasurements {
  /** Days that have their final under the rule. */
  finalDays: readonly string[];
  /** The newest provisional under the rule, if any. */
  latestProvisional: { day: string; recordedAt: string } | null;
}

const DAY_MS = 24 * 60 * 60_000;
const dayAt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function instantMs(now: string): number {
  const ms = Date.parse(now);
  if (!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(now) || Number.isNaN(ms)) throw new Error(`'${now}' is not a UTC instant`);
  return ms;
}

/**
 * What is due at `now`, oldest final first and the provisional last.
 *
 * A closed day is due as final once `settleMs` has passed since it ended and it has no final.
 * Today is due as provisional when it has none yet, or its newest is `provisionalEveryMs` old.
 */
export function dueRuns(now: string, recorded: RecordedMeasurements, policy: SchedulePolicy = DEFAULT_SCHEDULE_POLICY): DueRun[] {
  const nowMs = instantMs(now);
  const todayStart = Date.parse(`${dayAt(nowMs)}T00:00:00.000Z`);
  const final = new Set(recorded.finalDays);
  const due: DueRun[] = [];
  for (let back = policy.lookbackDays; back >= 1; back--) {
    const start = todayStart - back * DAY_MS;
    const day = dayAt(start);
    if (nowMs >= start + DAY_MS + policy.settleMs && !final.has(day)) due.push({ kind: 'final', day });
  }
  const today = dayAt(nowMs);
  const latest = recorded.latestProvisional;
  if (!latest || latest.day !== today || nowMs - instantMs(latest.recordedAt) >= policy.provisionalEveryMs)
    due.push({ kind: 'provisional', day: today });
  return due;
}

/** The part of a scope stub this uses: `ScopeStub.invoke`. */
export interface MeasurementScope {
  invoke<T>(operation: string, input?: unknown): Promise<T>;
}

interface RecordedRow {
  id: string;
  day: string;
  input_hash: string;
  recorded_at: string;
  recorded: boolean;
}

export type RunOutcome =
  | { kind: MeasurementKind; day: string; status: 'recorded' | 'unchanged'; id: string; inputHash: string }
  /** The reader refused the day; nothing was recorded, and a final stays due. */
  | { kind: MeasurementKind; day: string; status: 'refused'; code: SourceRefusalCode };

const OPERATION: Record<MeasurementKind, string> = {
  final: 'tock/record-final-measurement',
  provisional: 'tock/record-provisional-measurement',
};

/** What the scope holds for this rule: finals inside the look-back window, and today's newest provisional. */
async function recordedFor(scope: MeasurementScope, ruleHash: string, now: string, policy: SchedulePolicy) {
  const nowMs = instantMs(now);
  const oldest = dayAt(nowMs - policy.lookbackDays * DAY_MS);
  const finalDays: string[] = [];
  let cursor: string | null = null;
  do {
    const page: { entries: { day: string }[]; nextCursor: string | null } = await scope.invoke(
      'tock/list-final-measurements',
      { ruleHash, sort: 'day', order: 'desc', limit: 200, ...(cursor ? { cursor } : {}) },
    );
    for (const e of page.entries) if (e.day >= oldest) finalDays.push(e.day);
    // Newest first, so a page that reaches past the window is the last one needed.
    const last = page.entries[page.entries.length - 1];
    cursor = last && last.day >= oldest ? page.nextCursor : null;
  } while (cursor);

  const today = dayAt(nowMs);
  const provisional: { entries: { day: string; recorded_at: string }[] } = await scope.invoke(
    'tock/list-provisional-measurements',
    { day: today, ruleHash, sort: 'recorded_at', order: 'desc', limit: 1 },
  );
  const newest = provisional.entries[0];
  return {
    finalDays,
    latestProvisional: newest ? { day: newest.day, recordedAt: newest.recorded_at } : null,
  } satisfies RecordedMeasurements;
}

/**
 * Count and record whatever is due for one scope at `now`.
 *
 * Each due day is read on its own, so a day the reader refuses (over a limit, an object that
 * does not fit the layout) is reported and the others still run. An error from the scope is
 * not caught: a refusal there is a fact about the record, not about the bucket.
 */
export async function runDueMeasurements(input: {
  scope: MeasurementScope;
  source: ObjectSource;
  /** The tenant the router asserts for this scope. Never one from a request body. */
  tenantId: string;
  rule: CoverageRule;
  now: string;
  policy?: Partial<SchedulePolicy>;
  limits?: Partial<SourceLimits>;
}): Promise<RunOutcome[]> {
  const policy = { ...DEFAULT_SCHEDULE_POLICY, ...input.policy };
  const ruleHash = await ruleHashOf(await ruleStatesOf(input.rule));
  const due = dueRuns(input.now, await recordedFor(input.scope, ruleHash, input.now, policy), policy);

  const outcomes: RunOutcome[] = [];
  for (const run of due) {
    let counted: Awaited<ReturnType<typeof measureDay>>;
    try {
      counted = await measureDay({
        source: input.source,
        tenantId: input.tenantId,
        day: run.day,
        rule: input.rule,
        ...(input.limits ? { limits: input.limits } : {}),
      });
    } catch (e) {
      if (e instanceof SourceRefusal) {
        outcomes.push({ ...run, status: 'refused', code: e.code });
        continue;
      }
      throw e;
    }
    const { measurement, provenance } = counted;
    const row = await input.scope.invoke<RecordedRow>(OPERATION[run.kind], {
      day: run.day,
      inputHash: provenance.inputHash,
      objects: provenance.objects.map(({ key, contentHash, byteSize, decisions, deliveries, malformed, outsideDay }) => ({
        key,
        contentHash,
        byteSize,
        decisions,
        deliveries,
        malformed,
        outsideDay,
      })),
      rules: provenance.rules,
      downloads: measurement.downloads.length,
      impressions: measurement.impressions.length,
      findings: measurement.findings,
      // A final keeps its counts by dimension for reports (concept section 14). A provisional
      // does not yet: pacing per flight is a slice of its own.
      ...(run.kind === 'final' ? { breakdown: breakdownOf(measurement) } : {}),
    });
    outcomes.push({ ...run, status: row.recorded ? 'recorded' : 'unchanged', id: row.id, inputHash: row.input_hash });
  }
  return outcomes;
}
