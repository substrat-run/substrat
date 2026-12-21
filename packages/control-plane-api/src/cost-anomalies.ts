/**
 * The cost anomaly fold (#3316): the cost rollup's rows read and written per Durable Object class and
 * UTC day, each against the day before and against an absolute ceiling (`COST_ANOMALY_THRESHOLDS`).
 *
 * A pure fold over what the rollup stores. A day the rollup has not read has no figures, and a day
 * whose predecessor is unread has no ratio rather than a ratio against zero: an unread day says
 * nothing of usage, and "nothing" would flag everything after it.
 */
import {
  COST_ANOMALY_THRESHOLDS,
  COST_DIMENSION_BILLED,
  addDecimal,
  compareDecimal,
  listCostOf,
  platformQuantityOf,
  wfpScriptFeeOf,
  type costAnomalies,
  type CostDay,
  type z,
} from '@substrat-run/contracts';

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
  /** Every row of the day (or the dimensions the caller asked for): each figure takes the rows it needs. */
  rows: readonly Pick<CostDay, 'script' | 'objectClass' | 'dimension' | 'quantity'>[];
}

const DIMENSIONS: readonly Dimension[] = ['do_rows_read', 'do_rows_written'];
const FLOOR: Record<Dimension, number> = { do_rows_read: COST_ANOMALY_THRESHOLDS.minRowsRead, do_rows_written: COST_ANOMALY_THRESHOLDS.minRowsWritten };
const CEILING: Record<Dimension, number> = { do_rows_read: COST_ANOMALY_THRESHOLDS.absRowsRead, do_rows_written: COST_ANOMALY_THRESHOLDS.absRowsWritten };

/**
 * `days` oldest first. The first day is compared with nothing: its row carries no previous figure. A day
 * whose predecessor hit the row cap is compared with nothing too: a capped sum is a lower bound, and a
 * ratio against it would flag a class that did not move. The ceilings still judge it.
 */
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
    const before = i > 0 && !input.days[i - 1]!.truncated ? sums.get(input.days[i - 1]!.day) : undefined;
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

  // Cost at list price per day: the whole day, each script, each Durable Object class.
  type Cost = Map<string, string>; // `${subject}\0${name}` -> USD
  const costs = new Map<string, Cost>();
  const totals: CostAnomalies['totals'] = [];
  for (const d of input.days) {
    if (!d.read) continue;
    const m: Cost = new Map();
    let total = '0';
    const put = (key: string, usd: string) => m.set(key, addDecimal(m.get(key) ?? '0', usd));
    for (const r of d.rows) {
      const billed = COST_DIMENSION_BILLED[r.dimension];
      if (billed === null) continue;
      const usd = listCostOf(billed, platformQuantityOf(r.dimension, r.quantity), d.day);
      if (usd === null) continue;
      total = addDecimal(total, usd);
      put(`script\0${r.script}`, usd);
      if (r.objectClass !== null || r.dimension.startsWith('do_')) put(`class\0${r.objectClass ?? ''}`, usd);
    }
    m.set('total\0', total);
    costs.set(d.day, m);
    totals.push({ day: d.day, costUsd: total });
  }
  const T = COST_ANOMALY_THRESHOLDS;
  const jumps: CostAnomalies['jumps'] = [];
  input.days.forEach((d, i) => {
    const today = costs.get(d.day);
    if (!today) return;
    const before = i > 0 && !input.days[i - 1]!.truncated ? costs.get(input.days[i - 1]!.day) : undefined;
    for (const [key, costUsd] of today) {
      const [subject, name] = key.split('\0') as ['class' | 'script' | 'total', string];
      const previousUsd = before ? (before.get(key) ?? '0') : null;
      const ratio = previousUsd !== null && compareDecimal(previousUsd, '0') > 0 ? Number(costUsd) / Number(previousUsd) : null;
      const flags: ('ratio' | 'absolute')[] = [];
      if (ratio !== null && ratio >= T.ratio && compareDecimal(costUsd, T.minUsd) >= 0) flags.push('ratio');
      // Nothing before it and over the floor is a jump too: it is what a new scan looks like.
      else if (previousUsd !== null && compareDecimal(previousUsd, '0') === 0 && compareDecimal(costUsd, T.minUsd) >= 0) flags.push('ratio');
      if (compareDecimal(costUsd, T.absUsd[subject]) >= 0) flags.push('absolute');
      if (flags.length > 0) jumps.push({ day: d.day, subject, name: subject === 'total' ? null : name === '' ? null : name, costUsd, previousUsd, ratio, flags });
    }
  });
  jumps.sort((a, b) => b.day.localeCompare(a.day) || compareDecimal(b.costUsd, a.costUsd));

  return {
    since: input.since,
    until: input.until,
    readAt: input.readAt,
    thresholds: { ...T, absUsd: { ...T.absUsd } },
    days: input.days.map((d) => ({ day: d.day, read: d.read, truncated: d.truncated, error: d.error })),
    rows,
    jumps,
    totals,
    scripts: input.days.map((d) => {
      const held = d.read ? d.rows.find((r) => r.dimension === 'dispatch_scripts') : undefined;
      const count = held ? Number(held.quantity) : null;
      return { day: d.day, count, feeUsd: count === null ? null : wfpScriptFeeOf(count, d.day) };
    }),
    truncated: input.days.some((d) => d.read && d.truncated),
  };
}
