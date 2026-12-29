import { addDecimal, compareDecimal } from '@substrat-run/contracts';
import type { StaffPlatformCosts } from '@substrat-run/contracts';

/**
 * The Meters page's cost chart (#3316), as data: `GET /meters/platform-costs` cut by tenant, by
 * Cloudflare dimension, by app, or cost against billed and not billed, one value per day, with the largest few
 * series kept and the rest folded into one "other".
 *
 * Sums are decimal strings (`addDecimal`), so a tooltip adds up to what the tables beside it
 * say; a plain number only comes out for the bar heights.
 */

export type Breakdown = 'tenant' | 'class' | 'app' | 'margin';
/**
 * `cost` is the platform's list price; `billed` is what tenants are charged (the markup in force on each
 * day; previews at cost); `unbilled` is the part of `cost` in no tenant's price, cut by tenant only.
 */
export type Metric = 'cost' | 'billed' | 'unbilled';

export interface ChartSeries {
  key: string;
  label: string;
  /** Set on a tenant's series, so a click can open it. */
  tenantId?: string;
  /** The folded remainder: not a thing to open. */
  other?: boolean;
  /** One decimal string per day of the model, same order. */
  values: string[];
  total: string;
}

export interface CostChartModel {
  days: { day: string; read: boolean }[];
  series: ChartSeries[];
  /** Each day's sum over the series, for the tooltip's total and the bar scale. */
  dayTotals: string[];
}

export const TOP_N = 8;
export const UNATTRIBUTED = 'unattributed';
export const PLATFORM = 'platform';
export const TEST_ENVIRONMENT = 'test-environment';

/**
 * The part of a cost in nobody's price: cost − (price − markup), where price − markup is the cost the
 * price was made from. A preview is priced at cost, with no markup, so it is billed and not in here. A
 * cost with no price at all is not billed.
 */
export const notBilledOf = (r: { costUsd: string; markupUsd: string | null; priceUsd: string | null }): string =>
  r.priceUsd === null || r.markupUsd === null ? r.costUsd : addDecimal(addDecimal(r.costUsd, `-${r.priceUsd}`), r.markupUsd);

/**
 * A tenant's days with its share of the script fee and its own R2 beside each, which no figure of the day carries (null: the
 * plane sent no per-day fee). A day with a fee and no usage gets a row too, so the days add up to the tenant's.
 */
export function tenantDaysOf(
  reading: StaffPlatformCosts,
  tenant: StaffPlatformCosts['tenants'][number],
): (StaffPlatformCosts['tenants'][number]['days'][number] & { scriptsUsd: string | null })[] {
  const fee = new Map<string, string>();
  for (const u of reading.series?.unbilled ?? []) {
    if (u.tenantId === tenant.tenantId) fee.set(u.day, addDecimal(fee.get(u.day) ?? '0', u.costUsd));
  }
  const used = new Set(tenant.days.map((d) => d.day));
  const feeOnly = [...fee.keys()].filter((day) => !used.has(day)).map((day) => ({ day, costUsd: '0', markupUsd: '0', priceUsd: '0', previewCostUsd: '0' }));
  return [...tenant.days, ...feeOnly]
    .sort((a, b) => (a.day < b.day ? -1 : 1))
    .map((d) => ({ ...d, scriptsUsd: reading.series ? (fee.get(d.day) ?? '0') : null }));
}

/** What a reader calls each dimension. */
export const DIMENSION_LABEL: Record<string, string> = {
  'rows-written': 'DO rows written',
  'rows-read': 'DO rows read',
  storage: 'Storage',
  requests: 'Requests',
  cpu: 'CPU',
  'do-requests': 'DO requests',
  duration: 'DO duration',
  'container-memory': 'Container memory',
  'container-cpu': 'Container CPU',
  'container-disk': 'Container disk',
  'container-egress': 'Container egress',
  wfp_script_days: 'Script fee',
  r2_storage_bytes: 'R2 storage',
  r2_class_a_ops: 'R2 class A operations',
  r2_class_b_ops: 'R2 class B operations',
};

/** An unbilled line with no tenant: the platform's own when it is R2 on the platform's buckets, else no one could be named. */
const R2_DIMENSIONS: ReadonlySet<string> = new Set(['r2_storage_bytes', 'r2_class_a_ops', 'r2_class_b_ops']);

/**
 * R2 over the window (#3316): its cost summed over the days its R2 was read (null when none was), and
 * the read days whose R2 was not read, which are unknown rather than $0. Null for a plane from before R2.
 */
export function r2CoverageOf(reading: StaffPlatformCosts): { costUsd: string | null; readDays: number; totalDays: number; notRead: string[] } | null {
  if (!reading.r2) return null;
  const read = reading.r2.days.filter((d) => d.read);
  return {
    costUsd: read.length === 0 ? null : read.reduce((n, d) => addDecimal(n, d.costUsd ?? '0'), '0'),
    readDays: read.length,
    totalDays: reading.r2.days.length,
    notRead: reading.r2.days.filter((d) => !d.read).map((d) => d.day),
  };
}

/** Whether the plane's answer carries the per-day cuts the class and app breakdowns need. */
export const hasSeries = (r: StaffPlatformCosts): boolean => r.series !== undefined;

interface Raw {
  key: string;
  label: string;
  tenantId?: string;
  values: Map<string, string>;
}

const add = (into: Raw, day: string, v: string) => into.values.set(day, addDecimal(into.values.get(day) ?? '0', v));

function collect(rows: Map<string, Raw>, key: string, label: string, tenantId?: string): Raw {
  let r = rows.get(key);
  if (!r) {
    r = { key, label, ...(tenantId ? { tenantId } : {}), values: new Map() };
    rows.set(key, r);
  }
  return r;
}

/** Fold the largest `topN` series by window total, and the rest into "other". */
function finish(days: CostChartModel['days'], raws: Raw[], topN: number, keepOrder = false): CostChartModel {
  const withTotal = raws.map((r) => ({
    ...r,
    values: days.map((d) => r.values.get(d.day) ?? '0'),
  })).map((r) => ({ ...r, total: r.values.reduce((n, v) => addDecimal(n, v), '0') }));
  const nonzero = withTotal.filter((r) => keepOrder || compareDecimal(r.total, '0') > 0);
  const ranked = keepOrder ? nonzero : nonzero.sort((a, b) => compareDecimal(b.total, a.total));
  const head: ChartSeries[] = ranked.slice(0, topN).map(({ key, label, tenantId, values, total }) => ({ key, label, ...(tenantId ? { tenantId } : {}), values, total }));
  const rest = ranked.slice(topN);
  if (rest.length > 0) {
    const values = days.map((_, i) => rest.reduce((n, r) => addDecimal(n, r.values[i]!), '0'));
    head.push({ key: '__other', label: `Other (${rest.length})`, other: true, values, total: values.reduce((n, v) => addDecimal(n, v), '0') });
  }
  const dayTotals = days.map((_, i) => head.reduce((n, s) => addDecimal(n, s.values[i]!), '0'));
  return { days, series: head, dayTotals };
}

/**
 * The chart's model for a reading. `nameOf` turns a tenant id into the name the tables show. The
 * dispatch-namespace script cost (`series.unbilled`) is cost with no price, so it is in every
 * cost and not-billed cut and in no billed one.
 */
export function costChartModel(
  reading: StaffPlatformCosts,
  breakdown: Breakdown,
  metric: Metric,
  nameOf: (tenantId: string) => string,
  topN: number = TOP_N,
): CostChartModel {
  const days = reading.days.map((d) => ({ day: d.day, read: d.read }));
  const rows = new Map<string, Raw>();
  const cost = metric !== 'billed';
  const unbilled = cost || breakdown === 'margin' ? (reading.series?.unbilled ?? []) : [];

  if (breakdown === 'tenant') {
    for (const t of reading.tenants) {
      const r = collect(rows, t.tenantId, nameOf(t.tenantId), t.tenantId);
      for (const d of t.days) add(r, d.day, metric === 'unbilled' ? notBilledOf(d) : cost ? d.costUsd : (d.priceUsd ?? '0'));
    }
    if (cost) {
      // The platform's own scripts apart from what no one could be named for.
      for (const d of reading.residual.days) {
        add(collect(rows, PLATFORM, 'Platform'), d.day, d.platform);
        add(collect(rows, UNATTRIBUTED, 'Unattributed'), d.day, addDecimal(d.unmapped, d.unknown));
        // The other environment's scripts, kept apart so the cut still adds up to the day's cost.
        if (d.test !== undefined && d.test !== '0') add(collect(rows, TEST_ENVIRONMENT, 'Test environment'), d.day, d.test);
      }
      for (const u of unbilled) {
        const r = u.tenantId
          ? collect(rows, u.tenantId, nameOf(u.tenantId), u.tenantId)
          : R2_DIMENSIONS.has(u.dimension) ? collect(rows, PLATFORM, 'Platform') : collect(rows, UNATTRIBUTED, 'Unattributed');
        add(r, u.day, u.costUsd);
      }
    }
  } else if (breakdown === 'class') {
    for (const day of reading.series?.days ?? []) {
      for (const d of day.byDimension) add(collect(rows, d.dimension, DIMENSION_LABEL[d.dimension] ?? d.dimension), day.day, cost ? d.costUsd : d.priceUsd);
    }
    for (const u of unbilled) add(collect(rows, u.dimension, DIMENSION_LABEL[u.dimension] ?? u.dimension), u.day, u.costUsd);
  } else if (breakdown === 'app') {
    for (const day of reading.series?.days ?? []) {
      for (const v of day.byVertical) add(collect(rows, v.vertical ?? '__none', v.vertical ?? 'No app'), day.day, cost ? v.costUsd : v.priceUsd);
    }
    for (const u of unbilled) add(collect(rows, '__none', 'No app'), u.day, u.costUsd);
  } else {
    // Three series that are not stacked. Cost is everything Cloudflare charges; billed is what tenants
    // pay; not billed is the part of cost in no price, so cost − not billed is what billed was priced from.
    const costRow = collect(rows, 'cost', 'Cost');
    const billedRow = collect(rows, 'billed', 'Billed');
    const notBilledRow = collect(rows, 'unbilled', 'Not billed');
    for (const t of reading.tenants) {
      for (const d of t.days) {
        add(costRow, d.day, d.costUsd);
        add(billedRow, d.day, d.priceUsd ?? '0');
        add(notBilledRow, d.day, notBilledOf(d));
      }
    }
    for (const row of [costRow, notBilledRow]) {
      for (const d of reading.residual.days) add(row, d.day, d.costUsd);
      for (const u of unbilled) add(row, u.day, u.costUsd);
    }
    return finish(days, [costRow, billedRow, notBilledRow], 3, true);
  }
  return finish(days, [...rows.values()], topN);
}

/** USD for a tooltip or axis: cents when small, whole dollars when large. */
export const fmtUsd = (s: string): string => {
  const n = Number(s);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: n >= 100 ? 0 : 2, maximumFractionDigits: n >= 100 ? 0 : 2 }).format(n);
};

/**
 * Colour-blind-safe series colours (Okabe–Ito, with one more violet), readable on the light and the
 * dark surface alike; "other" is the neutral text tone, so it never reads as a series.
 */
export const SERIES_COLORS = ['#0072B2', '#E69F00', '#009E73', '#D55E00', '#CC79A7', '#56B4E9', '#F0E442', '#8E7CC3'] as const;
export const OTHER_COLOR = 'var(--text-tertiary, #6b7280)';
export const colorOf = (s: ChartSeries, i: number): string => (s.other ? OTHER_COLOR : SERIES_COLORS[i % SERIES_COLORS.length]!);
