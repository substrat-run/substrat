/**
 * The priced platform-usage reads (#3316), folded from what the directory stores:
 *
 * - the daily Cloudflare cost rollup, summed per group by the host (`sumCostDays`);
 * - router requests from the request rollup (#2501), per scope;
 * - storage from the stored gauge's daily samples (#1524), per scope.
 *
 * A day counts only once the cost rollup has read it: before that its rows say nothing, and a
 * request or storage figure on its own would read as the whole day. Requests and storage are
 * split by kind through the scopes the cost rows name; a scope no cost row names counts as live.
 * A request keeps the vertical the router resolved for it (the request rollup's own column),
 * falling back to the scope's; stored bytes take the scope's vertical, or none.
 *
 * Cost is list price (`listCostOf`); price is cost × (1 + markup), each line at the markup in
 * force for its tenant, dimension and kind on its own day (`priceCostRows`). The tenant fold
 * returns prices only. Everything is a decimal string; nothing is floated.
 *
 * The tenant fold also breaks the scheduled wakes out of the rows (K-69, `carveScheduledWakes`).
 *
 * A line whose attribution names a tenant without billing it (`UNBILLED_ATTRIBUTIONS`: the
 * platform's own object for the tenant, an installation's non-scope objects) is in the staff fold
 * at cost and no price, and in no tenant's fold: so it is in no allowance, gate or overage charge.
 */
import {
  COST_DIMENSION_BILLED,
  COST_UNNAMED_LABEL,
  PLATFORM_USAGE_DIMENSIONS,
  QUANTITY_KEY,
  RESIDUAL_SCRIPTS_MAX,
  UNBILLED_ATTRIBUTIONS,
  addDecimal,
  compareDecimal,
  listCostOf,
  listRatesOn,
  mulDivDecimal,
  platformQuantityOf,
  priceCostRows,
  unbilledListCostOf,
  wfpScriptFeeOf,
  WFP_SCRIPTS_INCLUDED,
  type CostAttribution,
  type CostDimension,
  type MarkupRow,
  type PlatformPrices,
  type PlatformQuantities,
  type PlatformUsageDimension,
  type PlatformUsageState,
  type RequestRollupDay,
  type TenantId,
  type staffPlatformCosts,
  type tenantPlatformUsage,
  type UsageKind,
  type z,
} from '@substrat-run/contracts';
import type { CostDayTotals } from '@substrat-run/kernel';
import { utcDaysBetween } from './metered-usage-days.js';

/** What the folds return: the readings' input side, which the routes parse into the published shape. */
type TenantPlatformUsage = z.input<typeof tenantPlatformUsage>;
type StaffPlatformCosts = z.input<typeof staffPlatformCosts>;

/** The most closed days one read covers: the analytics' 90 days, and a little of the backfill beyond. */
export const PLATFORM_USAGE_DAYS_MAX = 92;
/** How many verticals a tenant's staff row names. */
const TOP_VERTICALS = 5;

export interface PlatformUsageInputs {
  since: string;
  until: string;
  readAt: string;
  costs: CostDayTotals;
  /** The cost rollup's day ledger over the window. */
  reads: readonly RequestRollupDay[];
  requests: { rows: readonly { day: string; tenantId: string; vertical: string | null; scopeId: string; requests: number }[]; truncated: boolean };
  storage: { rows: readonly { day: string; tenantId: string; scopeId: string; bytes: number }[]; truncated: boolean };
  schedule: readonly MarkupRow[];
  /**
   * K-69: the rows each app's fixed cadence ran per day (`isFixedCadenceWork`), read live from the
   * scope-work dataset (#3908), for the tenant fold's "scheduled wakes" line. `counted` false (or the
   * whole field absent) leaves every row in the rows lines.
   */
  scheduledWork?: ScheduledWork;
}

/**
 * The most scope-work rows one platform-usage read takes for its scheduled wakes: a row per (day, app,
 * kind, scheduled origin, trigger), so 92 days of about eight apps with both kinds. Past it nothing is
 * counted, rather than part of the window.
 */
export const SCHEDULED_WORK_ROWS_MAX = 10_000;

/** K-69: the fixed cadence's rows per (day, app, kind), and whether they could be read at all. */
export interface ScheduledWork {
  counted: boolean;
  rows: readonly { day: string; vertical: string | null; kind: string | null; rowsWritten: number; rowsRead: number }[];
}

/** One (day, tenant, attribution, vertical, kind, dimension) group, costed. */
interface Line {
  day: string;
  tenantId: string | null;
  attribution: CostAttribution;
  vertical: string | null;
  kind: UsageKind;
  dimension: PlatformUsageDimension;
  quantity: string;
  costUsd: string;
}

const sub = (a: string, b: string): string => addDecimal(a, `-${b}`);
const sum = (values: Iterable<string>): string => {
  let total = '0';
  for (const v of values) total = addDecimal(total, v);
  return total;
};
const byCostDesc = <T>(cost: (t: T) => string) => (a: T, b: T) => compareDecimal(cost(b), cost(a));

function zeroQuantities(): PlatformQuantities {
  return Object.fromEntries(PLATFORM_USAGE_DIMENSIONS.map((d) => [QUANTITY_KEY[d], '0'])) as PlatformQuantities;
}

/** The figure a line counts under: its dimension's, or the scheduled wakes' for a carved rows line. */
const keyOf = (line: Pick<PricedLine, 'dimension' | 'scheduled'>): keyof PlatformQuantities =>
  line.scheduled ? 'scheduledWakes' : QUANTITY_KEY[line.dimension];

function addQuantity(into: PlatformQuantities, line: Pick<PricedLine, 'dimension' | 'quantity' | 'scheduled'>): void {
  const key = keyOf(line);
  into[key] = addDecimal(into[key] ?? '0', line.quantity);
}

/** Adds a line's price to its dimension's figure. */
function addPrice(into: PlatformPrices, line: Pick<PricedLine, 'dimension' | 'scheduled'>, price: string): void {
  const key = keyOf(line);
  into[key] = addDecimal(into[key] ?? '0', price);
}

/** The window's days that the cost rollup has read, and the coverage the readings report. */
function coverageOf(inputs: PlatformUsageInputs, hasUsage: boolean) {
  const days = utcDaysBetween(inputs.since, inputs.until);
  const read = new Map(inputs.reads.filter((r) => r.readAt !== null).map((r) => [r.day, r.readAt!]));
  const readDays = days.filter((d) => read.has(d)).length;
  const state: PlatformUsageState = readDays === 0 ? 'not-read' : !hasUsage ? 'empty' : readDays < days.length ? 'partial' : 'complete';
  const lastReadAt = [...read.values()].reduce<string | null>((l, at) => (l === null || at > l ? at : l), null);
  return { days, read, coverage: { since: inputs.since, until: inputs.until, readAt: inputs.readAt, state, readDays, totalDays: days.length, lastReadAt } };
}

/** Every group of the window, costed, on the days the cost rollup has read. */
export function platformLines(inputs: PlatformUsageInputs, readDays: ReadonlySet<string>): Line[] {
  const quantities = new Map<string, Omit<Line, 'costUsd'>>();
  const add = (line: Omit<Line, 'costUsd'>) => {
    if (!readDays.has(line.day)) return;
    const key = JSON.stringify([line.day, line.tenantId, line.attribution, line.vertical, line.kind, line.dimension]);
    const held = quantities.get(key);
    if (held) held.quantity = addDecimal(held.quantity, line.quantity);
    else quantities.set(key, { ...line });
  };
  for (const t of inputs.costs.totals) {
    const dimension = COST_DIMENSION_BILLED[t.dimension];
    if (dimension === null) continue;
    add({ day: t.day, tenantId: t.tenantId, attribution: t.attribution, vertical: t.vertical, kind: t.kind, dimension, quantity: platformQuantityOf(t.dimension, t.quantity) });
  }
  const scopes = new Map(inputs.costs.scopes.map((s) => [s.scopeId, s]));
  for (const r of inputs.requests.rows) {
    if (r.requests === 0) continue;
    const scope = scopes.get(r.scopeId);
    add({ day: r.day, tenantId: r.tenantId, attribution: 'scope', vertical: r.vertical ?? scope?.vertical ?? null, kind: scope?.kind ?? 'live', dimension: 'requests', quantity: String(r.requests) });
  }
  for (const r of inputs.storage.rows) {
    if (r.bytes === 0) continue;
    const scope = scopes.get(r.scopeId);
    add({ day: r.day, tenantId: r.tenantId, attribution: 'scope', vertical: scope?.vertical ?? null, kind: scope?.kind ?? 'live', dimension: 'storage', quantity: String(r.bytes) });
  }
  return [...quantities.values()].map((l) => ({ ...l, costUsd: listCostOf(l.dimension, l.quantity, l.day) ?? '0' }));
}

interface PricedLine extends Line {
  priceUsd: string | null;
  /** K-69: the part of a rows line the fixed cadence ran, carved out (`carveScheduledWakes`). */
  scheduled?: true;
}

/** The rows dimensions a scheduled wake is carved out of, and the scope-work field each one reads. */
const SCHEDULED_WAKE_ROWS = [
  ['rows-written', 'rowsWritten'],
  ['rows-read', 'rowsRead'],
] as const;

/** A whole, non-negative row count, as a decimal string: the dataset's sampled estimates are fractional. */
const wholeRows = (n: number): string => (Number.isFinite(n) && n > 0 ? String(Math.round(n)) : '0');

/**
 * K-69, owner decisions 2026-12-08 and 2026-12-10 (#3316): the rows an app's fixed cadence ran on a
 * day, carved out of that app's rows lines as their own "scheduled wakes" lines. A carve-out, not an
 * extra charge: a carved line is a share of the line it came from, its cost and price that line's
 * scaled by rows, and the line keeps the rest, so every figure still sums to what it summed before.
 *
 * The count is the scope's own (#3908), an estimate, and the rows lines are Cloudflare's, so a carve
 * never takes more than the app's rows line holds that day, of that kind. A cadence row with no rows
 * line to come from (the day not read, an app the rollup did not attribute) carves nothing.
 */
export function carveScheduledWakes(lines: readonly PricedLine[], work: ScheduledWork): PricedLine[] {
  const wanted = new Map<string, string>();
  for (const r of work.rows) {
    for (const [dimension, field] of SCHEDULED_WAKE_ROWS) {
      const key = JSON.stringify([r.day, r.vertical, r.kind ?? 'live', dimension]);
      wanted.set(key, addDecimal(wanted.get(key) ?? '0', wholeRows(r[field])));
    }
  }
  const out: PricedLine[] = [];
  for (const line of lines) {
    const key = JSON.stringify([line.day, line.vertical, line.kind, line.dimension]);
    const left = wanted.get(key);
    // A rows quantity is a whole count; anything else is not carved rather than split by a fraction.
    if (left === undefined || compareDecimal(left, '0') <= 0 || !/^\d+$/.test(line.quantity) || line.quantity === '0') {
      out.push(line);
      continue;
    }
    const carved = compareDecimal(left, line.quantity) >= 0 ? line.quantity : left;
    wanted.set(key, sub(left, carved));
    const share = (usd: string) => mulDivDecimal(usd, carved, BigInt(line.quantity));
    const costUsd = share(line.costUsd);
    const priceUsd = line.priceUsd === null ? null : share(line.priceUsd);
    out.push({ ...line, quantity: carved, costUsd, priceUsd, scheduled: true });
    if (carved === line.quantity) continue;
    out.push({
      ...line,
      quantity: sub(line.quantity, carved),
      costUsd: sub(line.costUsd, costUsd),
      priceUsd: line.priceUsd === null ? null : sub(line.priceUsd, priceUsd!),
    });
  }
  return out;
}

/** Whether a line is one its tenant is billed for: it names one, by an attribution that bills it. */
const billed = (line: Pick<Line, 'tenantId' | 'attribution'>): boolean => line.tenantId !== null && !UNBILLED_ATTRIBUTIONS.has(line.attribution);

/** Each tenant's line priced at the markup in force for it on its day. A line no tenant is billed for has no price. */
function priced(lines: readonly Line[], schedule: readonly MarkupRow[]): PricedLine[] {
  return lines.map((line) => {
    if (line.tenantId === null || !billed(line)) return { ...line, priceUsd: null };
    const [p] = priceCostRows([{ day: line.day, tenantId: line.tenantId, dimension: line.dimension, kind: line.kind, costUsd: line.costUsd }], schedule);
    return { ...line, priceUsd: p!.priceUsd };
  });
}

/**
 * The tenant's reading: what its apps used and would cost at the platform's price, per day, by
 * app and kind. Only `wouldCostUsd` figures leave here, never a cost or a markup. A line the
 * schedule has no row for (it always has the platform default) is counted at no price.
 */
export function foldTenantPlatformUsage(inputs: PlatformUsageInputs, tenantId: string): TenantPlatformUsage {
  const reads = new Set(inputs.reads.filter((r) => r.readAt !== null).map((r) => r.day));
  const counted = inputs.scheduledWork?.counted === true;
  const pricedLines = priced(
    platformLines(inputs, reads).filter((l) => l.tenantId === tenantId && billed(l)),
    inputs.schedule,
  );
  const lines = counted ? carveScheduledWakes(pricedLines, inputs.scheduledWork!) : pricedLines;
  // Counted, the line is there at zero too: a zero then says the cadence ran nothing.
  const quantitiesOf = (): PlatformQuantities => (counted ? { ...zeroQuantities(), scheduledWakes: '0' } : zeroQuantities());
  const { days, coverage } = coverageOf(inputs, lines.length > 0);
  const price = (l: PricedLine) => l.priceUsd ?? '0';

  const quantities = quantitiesOf();
  const apps = new Map<string, { vertical: string | null; kind: UsageKind; wouldCostUsd: string; quantities: PlatformQuantities }>();
  for (const l of lines) {
    addQuantity(quantities, l);
    const key = JSON.stringify([l.vertical, l.kind]);
    const app = apps.get(key) ?? { vertical: l.vertical, kind: l.kind, wouldCostUsd: '0', quantities: quantitiesOf() };
    app.wouldCostUsd = addDecimal(app.wouldCostUsd, price(l));
    addQuantity(app.quantities, l);
    apps.set(key, app);
  }
  const ofKind = (kind: UsageKind, of: readonly PricedLine[]) => sum(of.filter((l) => l.kind === kind).map(price));
  return {
    ...coverage,
    wouldCostUsd: sum(lines.map(price)),
    liveWouldCostUsd: ofKind('live', lines),
    previewWouldCostUsd: ofKind('preview', lines),
    chargedUsd: '0',
    quantities,
    apps: [...apps.values()].sort(byCostDesc((a) => a.wouldCostUsd)),
    days: days.map((day) => {
      if (!reads.has(day)) {
        return { day, read: false, wouldCostUsd: null, liveWouldCostUsd: null, previewWouldCostUsd: null, quantities: null, wouldCostByDimension: null, byApp: [] };
      }
      const own = lines.filter((l) => l.day === day);
      const q = quantitiesOf();
      const prices = quantitiesOf();
      const byApp = new Map<string, { vertical: string | null; kind: UsageKind; wouldCostUsd: string; wouldCostByDimension: PlatformPrices }>();
      for (const l of own) {
        addQuantity(q, l);
        addPrice(prices, l, price(l));
        const key = JSON.stringify([l.vertical, l.kind]);
        const app = byApp.get(key) ?? { vertical: l.vertical, kind: l.kind, wouldCostUsd: '0', wouldCostByDimension: quantitiesOf() };
        app.wouldCostUsd = addDecimal(app.wouldCostUsd, price(l));
        addPrice(app.wouldCostByDimension, l, price(l));
        byApp.set(key, app);
      }
      return {
        day,
        read: true,
        wouldCostUsd: sum(own.map(price)),
        liveWouldCostUsd: ofKind('live', own),
        previewWouldCostUsd: ofKind('preview', own),
        quantities: q,
        wouldCostByDimension: prices,
        byApp: [...byApp.values()].sort(byCostDesc((a) => a.wouldCostUsd)),
      };
    }),
    truncated: inputs.requests.truncated || inputs.storage.truncated,
    scheduledWakesCounted: counted,
  };
}

interface Priced {
  costUsd: string;
  markupUsd: string | null;
  priceUsd: string | null;
  previewCostUsd: string;
}

/**
 * Cost, markup and price over some lines. Cost is every line's; price and markup are the billed
 * lines' only (markup is price − their cost), and null when any billed line has no price.
 */
function pricedOf(lines: readonly PricedLine[]): Priced {
  const costUsd = sum(lines.map((l) => l.costUsd));
  const charged = lines.filter(billed);
  const unpriced = charged.some((l) => l.priceUsd === null);
  const priceUsd = unpriced ? null : sum(charged.map((l) => l.priceUsd!));
  return {
    costUsd,
    markupUsd: priceUsd === null ? null : sub(priceUsd, sum(charged.map((l) => l.costUsd))),
    priceUsd,
    previewCostUsd: sum(lines.filter((l) => l.kind === 'preview').map((l) => l.costUsd)),
  };
}

function groupBy<T, K>(items: readonly T[], key: (t: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    const held = groups.get(k);
    if (held) held.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}

/** How some attributed lines were attributed, costliest first, and the cost no tenant is billed for. */
function attributedOf(lines: readonly Line[]) {
  return {
    byAttribution: [...groupBy(lines, (l) => l.attribution)]
      .map(([attribution, of]) => ({ attribution, costUsd: sum(of.map((l) => l.costUsd)) }))
      .filter((a) => compareDecimal(a.costUsd, '0') > 0)
      .sort(byCostDesc((a) => a.costUsd)),
    unbilledCostUsd: sum(lines.filter((l) => !billed(l)).map((l) => l.costUsd)),
  };
}

/** A residual line's bucket: why no tenant is charged for it. */
const residualOf = (l: Line): 'unmapped' | 'platform' | 'unknown' | 'test' =>
  l.attribution === 'unmapped' || l.attribution === 'platform' || l.attribution === 'test' ? l.attribution : 'unknown';

function residualSplit(lines: readonly Line[]) {
  return {
    unmapped: sum(lines.filter((l) => residualOf(l) === 'unmapped').map((l) => l.costUsd)),
    platform: sum(lines.filter((l) => residualOf(l) === 'platform').map((l) => l.costUsd)),
    unknown: sum(lines.filter((l) => residualOf(l) === 'unknown').map((l) => l.costUsd)),
    test: sum(lines.filter((l) => residualOf(l) === 'test').map((l) => l.costUsd)),
  };
}

/**
 * The residual's `unknown` and `test` cost by script, costliest first: what the rollup kept a script's
 * name for (`CostDayTotal.script`). A cut of the same cost, never an addition to it.
 */
function residualScriptsOf(inputs: PlatformUsageInputs, reads: ReadonlySet<string>) {
  const by = new Map<string, { script: string; attribution: CostAttribution; costUsd: string }>();
  for (const t of inputs.costs.totals) {
    if (t.script === undefined || t.tenantId !== null || !reads.has(t.day)) continue;
    const dimension = COST_DIMENSION_BILLED[t.dimension];
    if (dimension === null) continue;
    const costUsd = listCostOf(dimension, platformQuantityOf(t.dimension, t.quantity), t.day) ?? '0';
    // An object whose namespace names no script has none to show.
    const script = t.script === '' ? COST_UNNAMED_LABEL : t.script;
    const key = JSON.stringify([script, t.attribution]);
    const held = by.get(key);
    if (held) held.costUsd = addDecimal(held.costUsd, costUsd);
    else by.set(key, { script, attribution: t.attribution, costUsd });
  }
  return [...by.values()].filter((s) => compareDecimal(s.costUsd, '0') > 0).sort(byCostDesc((s) => s.costUsd)).slice(0, RESIDUAL_SCRIPTS_MAX);
}

/** The staff reading: per tenant and day, cost, markup and price, plus the unattributed residual. */
export function foldStaffPlatformCosts(inputs: PlatformUsageInputs): StaffPlatformCosts {
  const reads = new Set(inputs.reads.filter((r) => r.readAt !== null).map((r) => r.day));
  const all = priced(platformLines(inputs, reads), inputs.schedule);
  const { days, coverage } = coverageOf(inputs, all.length > 0);
  const attributed = all.filter((l) => l.tenantId !== null);
  const residual = all.filter((l) => l.tenantId === null);
  const ledger = new Map(inputs.reads.map((r) => [r.day, r]));

  const tenants = [...groupBy(attributed, (l) => l.tenantId!)].map(([tenantId, lines]) => ({
    tenantId,
    ...pricedOf(lines),
    ...attributedOf(lines),
    topVerticals: [...groupBy(lines, (l) => l.vertical)]
      .map(([vertical, of]) => ({ vertical, ...pricedOf(of) }))
      .sort(byCostDesc((v) => v.costUsd))
      .slice(0, TOP_VERTICALS),
    days: [...groupBy(lines, (l) => l.day)].map(([day, of]) => ({ day, ...pricedOf(of) })).sort((a, b) => a.day.localeCompare(b.day)),
  }));
  tenants.sort(byCostDesc((t) => t.costUsd));

  return {
    ...coverage,
    days: days.map((day) => {
      const r = ledger.get(day);
      return { day, read: r?.readAt != null, readAt: r?.readAt ?? null, error: r?.error ?? null };
    }),
    rates: listRatesOn(inputs.until).map((r) => ({ ...r })),
    totals: { ...pricedOf(attributed), residualCostUsd: sum(residual.map((l) => l.costUsd)), ...attributedOf(attributed) },
    tenants,
    residual: {
      costUsd: sum(residual.map((l) => l.costUsd)),
      ...residualSplit(residual),
      days: [...groupBy(residual, (l) => l.day)].map(([day, of]) => ({ day, costUsd: sum(of.map((l) => l.costUsd)), ...residualSplit(of) })).sort((a, b) => a.day.localeCompare(b.day)),
      scripts: residualScriptsOf(inputs, reads),
    },
    truncated: inputs.requests.truncated || inputs.storage.truncated,
    scripts: scriptCountsOf(inputs, reads),
    unbilled: unbilledOf(inputs, reads),
    r2: r2DaysOf(inputs, reads),
    series: seriesOf(all, inputs, reads),
  };
}

/** The staff reading's per-day cuts by dimension and by app, and the unbilled cost per day, for the console's chart. */
function seriesOf(all: readonly PricedLine[], inputs: PlatformUsageInputs, reads: ReadonlySet<string>): NonNullable<StaffPlatformCosts['series']> {
  const money = (of: readonly PricedLine[]) => {
    const p = pricedOf(of);
    return { costUsd: p.costUsd, priceUsd: p.priceUsd ?? '0' };
  };
  // One row per day, dimension and tenant: the rollup keeps one per script and attribution.
  const folded = new Map<string, NonNullable<StaffPlatformCosts['series']>['unbilled'][number]>();
  for (const l of unbilledLinesOf(inputs, reads)) {
    if (compareDecimal(l.costUsd, '0') <= 0) continue;
    const key = JSON.stringify([l.day, l.dimension, l.tenantId]);
    const held = folded.get(key);
    if (held) held.costUsd = addDecimal(held.costUsd, l.costUsd);
    else folded.set(key, { day: l.day, dimension: l.dimension, tenantId: l.tenantId as TenantId | null, costUsd: l.costUsd });
  }
  const unbilled = [...folded.values()];
  return {
    days: [...groupBy(all, (l) => l.day)]
      .map(([day, of]) => ({
        day,
        byDimension: [...groupBy(of, (l) => l.dimension)].map(([dimension, d]) => ({ dimension, ...money(d) })).sort(byCostDesc((d) => d.costUsd)),
        byVertical: [...groupBy(of, (l) => l.vertical)].map(([vertical, v]) => ({ vertical, ...money(v) })).sort(byCostDesc((v) => v.costUsd)),
      }))
      .sort((a, b) => a.day.localeCompare(b.day)),
    unbilled,
  };
}

/**
 * What Cloudflare charges the account on dimensions no tenant is billed on (`UNBILLED_LIST_RATES`),
 * per dimension and per tenant on the days the rollup has read. List price, no markup: nothing here is charged.
 */
function unbilledOf(inputs: PlatformUsageInputs, reads: ReadonlySet<string>): NonNullable<StaffPlatformCosts['unbilled']> {
  const byDimension = new Map<CostDimension, string>();
  const byTenant = new Map<string | null, string>();
  for (const l of unbilledLinesOf(inputs, reads)) {
    byDimension.set(l.dimension, addDecimal(byDimension.get(l.dimension) ?? '0', l.costUsd));
    byTenant.set(l.tenantId, addDecimal(byTenant.get(l.tenantId) ?? '0', l.costUsd));
  }
  const byCost = (a: { costUsd: string }, b: { costUsd: string }) => Number(b.costUsd) - Number(a.costUsd);
  return {
    costUsd: sum([...byDimension.values()]),
    byDimension: [...byDimension].map(([dimension, costUsd]) => ({ dimension, costUsd })).sort(byCost),
    tenants: [...byTenant].map(([tenantId, costUsd]) => ({ tenantId: tenantId as TenantId | null, costUsd })).sort(byCost),
  };
}

/**
 * The list cost of every dimension no tenant is billed on, per day and tenant: what both the totals and the
 * per-day series read, so they always agree. The script fee is priced on the count Cloudflare reports
 * (`cloudflareCountByDay`), because that is what Cloudflare bills: the catalog keeps naming a script deleted
 * behind its back, so its count is shown beside this one and never priced. Rows are priced here, at read, so
 * a stored day follows this rule too. The plan's included scripts are taken off once per day, and the fee is
 * shared over the holders Cloudflare's list named (`wfp_script_days`) by what they hold, rounded
 * cumulatively, so the shares add up to the day's fee however the holdings are grouped.
 */
function unbilledLinesOf(inputs: PlatformUsageInputs, reads: ReadonlySet<string>): { day: string; dimension: CostDimension; tenantId: string | null; costUsd: string }[] {
  const out: { day: string; dimension: CostDimension; tenantId: string | null; costUsd: string }[] = [];
  const holders = new Map<string, { tenantId: string | null; quantity: string }[]>();
  const r2Read = r2ReadDays(inputs);
  for (const t of inputs.costs.totals) {
    if (COST_DIMENSION_BILLED[t.dimension] !== null || !reads.has(t.day)) continue;
    // R2 counts only on a day whose R2 was read: elsewhere it is unknown, never $0 (`r2DaysOf`).
    if (R2_DIMENSIONS.has(t.dimension) && !r2Read.has(t.day)) continue;
    if (t.dimension === 'wfp_script_days') {
      holders.set(t.day, [...(holders.get(t.day) ?? []), { tenantId: t.tenantId, quantity: t.quantity }]);
      continue;
    }
    const cost = unbilledListCostOf(t.dimension, t.quantity, t.day);
    if (cost !== null) out.push({ day: t.day, dimension: t.dimension, tenantId: t.tenantId, costUsd: cost });
  }
  for (const [day, count] of cloudflareCountByDay(inputs, reads)) {
    const total = wfpScriptFeeOf(count, day);
    if (compareDecimal(total, '0') <= 0) continue;
    // A day read long after it ended has the count and no list of who held them: no tenant's.
    const rows = holders.get(day) ?? [{ tenantId: null, quantity: '1' }];
    const all = Number(sum(rows.map((r) => r.quantity)));
    // Rounded cumulatively: a share is what the running total gained, so none can come out negative.
    let held = '0';
    let given = '0';
    for (const r of rows) {
      held = addDecimal(held, r.quantity);
      const upTo = mulDivDecimal(total, held, all);
      out.push({ day, dimension: 'wfp_script_days', tenantId: r.tenantId, costUsd: sub(upTo, given) });
      given = upTo;
    }
  }
  return out;
}

/** The rollup dimensions R2 is costed on (#3316). */
const R2_DIMENSIONS: ReadonlySet<CostDimension> = new Set<CostDimension>(['r2_storage_bytes', 'r2_class_a_ops', 'r2_class_b_ops']);

/** The days whose R2 was read: those holding the `r2_read` marker (#3316). */
function r2ReadDays(inputs: PlatformUsageInputs): Set<string> {
  return new Set(inputs.costs.totals.filter((t) => t.dimension === 'r2_read').map((t) => t.day));
}

/**
 * #3316: each day the rollup read, whether its R2 was read, and R2's list cost on it when it was
 * (from `unbilledLinesOf`, so the two always agree); null when it was not, never $0.
 */
function r2DaysOf(inputs: PlatformUsageInputs, reads: ReadonlySet<string>): NonNullable<StaffPlatformCosts['r2']> {
  const r2Read = r2ReadDays(inputs);
  const cost = new Map<string, string>();
  for (const l of unbilledLinesOf(inputs, reads)) {
    if (R2_DIMENSIONS.has(l.dimension)) cost.set(l.day, addDecimal(cost.get(l.day) ?? '0', l.costUsd));
  }
  return {
    days: [...reads].sort().map((day) => (r2Read.has(day) ? { day, read: true, costUsd: cost.get(day) ?? '0' } : { day, read: false, costUsd: null })),
  };
}

/** Cloudflare's own count of the dispatch namespace's scripts per read day (`dispatch_scripts`): the script fee's basis. */
function cloudflareCountByDay(inputs: PlatformUsageInputs, reads: ReadonlySet<string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of inputs.costs.totals) {
    if (t.dimension === 'dispatch_scripts' && reads.has(t.day)) out.set(t.day, Number(t.quantity));
  }
  return out;
}

/** Each counted day's catalog script count: the sum of the day's `wfp_catalog_script_days` rows. Never priced. */
function catalogCountByDay(inputs: PlatformUsageInputs): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of inputs.costs.totals) {
    if (t.dimension === 'wfp_catalog_script_days') out.set(t.day, (out.get(t.day) ?? 0) + Number(t.quantity));
  }
  return out;
}

/**
 * The script counts per day: Cloudflare's, which the fee is on, and the catalog's beside it, the pair the
 * daily reconciliation compares. A day Cloudflare's count is missing for has no fee (null), never the
 * catalog's. A read day with neither is listed too, both null, so a missing count shows.
 */
function scriptCountsOf(inputs: PlatformUsageInputs, reads: ReadonlySet<string>): NonNullable<StaffPlatformCosts['scripts']> {
  const catalog = catalogCountByDay(inputs);
  const cloudflare = cloudflareCountByDay(inputs, reads);
  const days = [...new Set([...reads, ...catalog.keys(), ...cloudflare.keys()])].sort();
  return {
    included: WFP_SCRIPTS_INCLUDED,
    days: days.map((day) => {
      const count = cloudflare.get(day);
      return { day, catalog: catalog.get(day) ?? null, cloudflare: count ?? null, feeUsd: count === undefined ? null : wfpScriptFeeOf(count, day) };
    }),
  };
}
