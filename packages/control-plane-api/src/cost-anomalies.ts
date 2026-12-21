/**
 * The cost anomaly fold (#3316): the cost rollup's rows read and written per Durable Object class and
 * UTC day, each against the day before and against an absolute ceiling (`COST_ANOMALY_THRESHOLDS`).
 *
 * A pure fold over what the rollup stores. A day the rollup has not read has no figures, and a day
 * whose predecessor is unread has no ratio rather than a ratio against zero: an unread day says
 * nothing of usage, and "nothing" would flag everything after it.
 */
import { COST_ANOMALY_THRESHOLDS, type costAnomalies, type CostDay, type z } from '@substrat-run/contracts';

/** What the fold returns: the input side, which the route parses into the published shape. */
type CostAnomalies = z.input<typeof costAnomalies>;
type Row = CostAnomalies['rows'][number];
type Dimension = Row['dimension'];

export interface CostAnomalyDay {
  day: string;
  /** Whether the rollup read the day; an unread day's rows are ignored. */
  read: boolean;
  /** The day's rows hit the read cap. */
  truncated: boolean;
  error: string | null;
  /** Only `do_rows_read` and `do_rows_written` rows count; others are skipped. */
  rows: readonly Pick<CostDay, 'objectClass' | 'dimension' | 'quantity'>[];
}

const DIMENSIONS: readonly Dimension[] = ['do_rows_read', 'do_rows_written'];
const FLOOR: Record<Dimension, number> = { do_rows_read: COST_ANOMALY_THRESHOLDS.minRowsRead, do_rows_written: COST_ANOMALY_THRESHOLDS.minRowsWritten };
const CEILING: Record<Dimension, number> = { do_rows_read: COST_ANOMALY_THRESHOLDS.absRowsRead, do_rows_written: COST_ANOMALY_THRESHOLDS.absRowsWritten };

/** `days` oldest first. The first day is compared with nothing: its row carries no previous figure. */
export function foldCostAnomalies(input: { since: string; until: string; readAt: string; days: readonly CostAnomalyDay[] }): CostAnomalies {
  // class\0dimension -> quantity, per read day.
  const sums = new Map<string, Map<string, number>>();
  for (const d of input.days) {
    if (!d.read) continue;
    const m = new Map<string, number>();
    for (const r of d.rows) {
      if (!(DIMENSIONS as readonly string[]).includes(r.dimension)) continue;
      const key = `${r.objectClass ?? ''}\0${r.dimension}`;
      m.set(key, (m.get(key) ?? 0) + Number(r.quantity));
    }
    sums.set(d.day, m);
  }

  const rows: Row[] = [];
  input.days.forEach((d, i) => {
    const today = sums.get(d.day);
    if (!today) return;
    const before = i > 0 ? sums.get(input.days[i - 1]!.day) : undefined;
    const todayRows: Row[] = [];
    for (const [key, quantity] of today) {
      const [cls, dimension] = key.split('\0') as [string, Dimension];
      // The day before was read but held nothing of this class: that is 0, not unknown.
      const previous = before ? (before.get(key) ?? 0) : null;
      const ratio = previous !== null && previous > 0 ? quantity / previous : null;
      const flags: Row['flags'] = [];
      if (ratio !== null && ratio >= COST_ANOMALY_THRESHOLDS.ratio && quantity >= FLOOR[dimension]) flags.push('ratio');
      if (previous === 0 && quantity >= FLOOR[dimension]) flags.push('new');
      if (quantity >= CEILING[dimension]) flags.push('absolute');
      todayRows.push({ day: d.day, objectClass: cls === '' ? null : cls, dimension, quantity, previous, ratio, flags });
    }
    todayRows.sort((a, b) => b.quantity - a.quantity || (a.objectClass ?? '').localeCompare(b.objectClass ?? '') || a.dimension.localeCompare(b.dimension));
    rows.push(...todayRows);
  });

  return {
    since: input.since,
    until: input.until,
    readAt: input.readAt,
    thresholds: { ...COST_ANOMALY_THRESHOLDS },
    days: input.days.map((d) => ({ day: d.day, read: d.read, truncated: d.truncated, error: d.error })),
    rows,
    truncated: input.days.some((d) => d.read && d.truncated),
  };
}
