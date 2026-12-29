/**
 * Platform usage, priced (#3316): what a team's apps used of Cloudflare, per day, and what it
 * would cost at the platform's price.
 *
 * - **Cost** is the attributed quantity at Cloudflare's list price (`CLOUDFLARE_LIST_RATES`),
 *   before the account's included allowances, as the #3316 measurement priced it.
 * - **Price** is cost × (1 + markup), the markup read from the schedule in force on each day
 *   (`priceCostRows`, `markup.ts`).
 * - A tenant sees the price only (`tenantPlatformUsage`). Staff see cost, markup and price side
 *   by side, plus what no tenant is charged for (`staffPlatformCosts`).
 *
 * Every figure is a decimal string computed with the contracts helpers, never a float.
 */
import { z } from 'zod';
import { costAttribution, costDimension, costQuantity, utcDay, type CostDimension } from './control-plane.js';
import { instant, tenantId } from './ids.js';
import { billedDimension, markupPercentFor, priceOf, usageKind, type BilledDimension, type MarkupRow, type UsageKind } from './markup.js';
import { CONTAINER_INSTANCES } from './job-run.js';
import { addDecimal, mulDivDecimal } from './money.js';

/** The billed dimensions platform usage reports: Cloudflare's, in the order a reader scans them. */
export const PLATFORM_USAGE_DIMENSIONS = [
  'rows-written',
  'rows-read',
  'storage',
  'requests',
  'cpu',
  'do-requests',
  'duration',
  'container-memory',
  'container-cpu',
  'container-disk',
  'container-egress',
] as const satisfies readonly BilledDimension[];
export type PlatformUsageDimension = (typeof PLATFORM_USAGE_DIMENSIONS)[number];

/**
 * One list rate: `usd` per `per` units of the dimension's quantity. Quantities are in the unit
 * `platformQuantityOf` reports: requests, CPU milliseconds, Durable Object requests, GB-seconds,
 * rows, and bytes stored on the day (storage is quoted per GB-month and charged per day, so a
 * day's storage costs `bytes × usd / (per × days in that month)`); for Containers, vCPU-seconds,
 * GiB-seconds, GB-seconds and bytes sent.
 */
export interface ListRate {
  dimension: PlatformUsageDimension;
  usd: string;
  per: number;
  unit: string;
}

/**
 * Cloudflare's list prices for Workers and SQLite-backed Durable Objects, dated like the markup
 * schedule: a change is a new entry with the UTC day it takes effect, so a past day keeps the
 * price it was billed at. The figures are the public price list, the ones #3316's first
 * measurement used.
 */
export const CLOUDFLARE_LIST_RATES: readonly { effectiveFrom: string; rates: readonly ListRate[] }[] = [
  {
    effectiveFrom: '2000-01-01',
    rates: [
      { dimension: 'requests', usd: '0.30', per: 1_000_000, unit: 'requests' },
      { dimension: 'cpu', usd: '0.02', per: 1_000_000, unit: 'CPU ms' },
      { dimension: 'do-requests', usd: '0.15', per: 1_000_000, unit: 'Durable Object requests' },
      { dimension: 'duration', usd: '12.50', per: 1_000_000, unit: 'GB-s' },
      { dimension: 'rows-read', usd: '0.001', per: 1_000_000, unit: 'rows read' },
      { dimension: 'rows-written', usd: '1.00', per: 1_000_000, unit: 'rows written' },
      { dimension: 'storage', usd: '0.20', per: 1_000_000_000, unit: 'bytes per month' },
      // Containers (#3316): $0.000020 per vCPU-s, $0.0000025 per GiB-s, $0.00000007 per GB-s, and
      // egress at the North America and Europe rate, $0.025 per GB, where the platform runs them.
      { dimension: 'container-cpu', usd: '20.00', per: 1_000_000, unit: 'container vCPU-s' },
      { dimension: 'container-memory', usd: '2.50', per: 1_000_000, unit: 'container GiB-s' },
      { dimension: 'container-disk', usd: '0.07', per: 1_000_000, unit: 'container disk GB-s' },
      { dimension: 'container-egress', usd: '0.025', per: 1_000_000_000, unit: 'container egress bytes' },
    ],
  },
];

/** The list rates in force on `day`, or none before the first entry. */
export function listRatesOn(day: string): readonly ListRate[] {
  let found: readonly ListRate[] = [];
  let from = '';
  for (const entry of CLOUDFLARE_LIST_RATES) {
    if (entry.effectiveFrom <= day && entry.effectiveFrom >= from) {
      found = entry.rates;
      from = entry.effectiveFrom;
    }
  }
  return found;
}

/**
 * The billed dimension each rollup dimension is charged as, or null for one Cloudflare does not
 * bill on SQLite-backed objects: their writes are billed as rows written, so the storage write
 * units the analytics also report would count them twice. The observability dimensions (#3358) are
 * null too, for another reason: not billed yet, said beside them.
 */
export const COST_DIMENSION_BILLED: Readonly<Record<CostDimension, PlatformUsageDimension | null>> = {
  worker_cpu_us: 'cpu',
  do_requests: 'do-requests',
  do_rows_read: 'rows-read',
  do_rows_written: 'rows-written',
  do_storage_write_units: null,
  do_duration_gb_s: 'duration',
  container_cpu_s: 'container-cpu',
  container_memory_gib_s: 'container-memory',
  container_disk_gb_s: 'container-disk',
  container_egress_bytes: 'container-egress',
  // #3358: measured and attributed, and NOT yet billed. Who pays for a listed app's lines (its
  // publisher, or the tenant that installed it) is a pricing decision still open, so these map to
  // no billed dimension until it is taken; the rows carry both the installing tenant and the vertical.
  log_events: null,
  log_bytes: null,
  span_events: null,
  span_bytes: null,
  // A count of scripts, billed per month (`wfpScriptFeeOf`), not a usage quantity.
  dispatch_scripts: null,
  // The namespace's script count: Cloudflare bills it and no tenant is charged for it yet, so it is
  // cost the platform carries (`UNBILLED_LIST_RATES`), not a line any price or allowance reads.
  wfp_script_days: null,
  // The catalog's own count: compared with Cloudflare's, never priced. It keeps a script deleted outside the platform.
  wfp_catalog_script_days: null,
  // R2 (#3316): measured and costed (`UNBILLED_LIST_RATES`), and NOT billed: no tenant's price,
  // allowance or gate counts it until the owner decides whether and how a tenant pays for its files.
  r2_storage_bytes: null,
  r2_class_a_ops: null,
  r2_class_b_ops: null,
  // The day's R2 was read (#3316): a marker, never a quantity.
  r2_read: null,
};

/** Workers for Platforms: the scripts the plan includes, and the price of each one beyond them, per month. */
export const WFP_SCRIPTS_INCLUDED = 1_000;
export const WFP_SCRIPT_USD_PER_MONTH = '0.02';

/**
 * One day's share of Workers for Platforms' script fee: each script beyond the {@link WFP_SCRIPTS_INCLUDED}
 * the plan includes costs {@link WFP_SCRIPT_USD_PER_MONTH} a month, charged here a day at a time over the
 * month's days. The plan's flat fee is not in it. Cloudflare's invoice is the judge of how it counts
 * scripts over a month; this is the list price at the count the rollup read.
 */
export function wfpScriptFeeOf(scripts: number, day: string): string {
  return mulDivDecimal(String(Math.max(0, scripts - WFP_SCRIPTS_INCLUDED)), WFP_SCRIPT_USD_PER_MONTH, daysInMonth(day));
}


/** One unbilled rate: `usd` per `per` units, a MONTH when `monthly` (charged per day over the month's days, as storage is). */
export interface UnbilledRate {
  usd: string;
  per: number;
  unit: string;
  monthly: boolean;
}

/**
 * A rollup dimension no tenant is billed on but Cloudflare charges the account for, with its list
 * rate: how the staff reading shows "cost we do not charge for" (`unbilled`). Dated like the other
 * list rates, per dimension: an entry names only the rates it changes, and each dimension takes the
 * latest entry in force that names it. The account's first 1,000 scripts are free: this per-script
 * rate does not subtract them, the fold that reads a day's count does (`unbilledOf`).
 *
 * R2 (#3316), Standard storage, at list price before the account's monthly free tier (10 GB-month
 * of storage, 1 million class A and 10 million class B operations, account-wide), which is not taken
 * off, as no allowance is (#3316's cost basis). A GB is 10^9 bytes, as for Durable Object storage.
 * A day's storage is its peak bytes at the month's share of a GB-month (Cloudflare averages each day's
 * peak over the billing period). Each day's cost is rounded half-up at 6 places; Cloudflare's invoice
 * rounds the month's total up to the next whole GB-month and million operations, which this does not.
 */
export const UNBILLED_LIST_RATES: readonly { effectiveFrom: string; rates: Readonly<Partial<Record<CostDimension, UnbilledRate>>> }[] = [
  {
    effectiveFrom: '2000-01-01',
    rates: {
      // Cloudflare's own count is the basis, since it is what Cloudflare bills. The catalog's
      // (`wfp_catalog_script_days`) has no rate: it is only compared with it.
      wfp_script_days: { usd: '0.02', per: 1, unit: 'scripts per month', monthly: true },
      r2_storage_bytes: { usd: '0.015', per: 1_000_000_000, unit: 'R2 Standard bytes per month', monthly: true },
      r2_class_a_ops: { usd: '4.50', per: 1_000_000, unit: 'R2 class A operations', monthly: false },
      r2_class_b_ops: { usd: '0.36', per: 1_000_000, unit: 'R2 class B operations', monthly: false },
    },
  },
  // Cloudflare's announced change for a pay-as-you-go subscription that began before 2027-01-01:
  // R2 Standard storage from $0.015 to $0.0185 per GB-month on 2027-03-15. Operations are unchanged.
  { effectiveFrom: '2027-03-15', rates: { r2_storage_bytes: { usd: '0.0185', per: 1_000_000_000, unit: 'R2 Standard bytes per month', monthly: true } } },
];

/** A cost dimension's list cost where no tenant is billed on it, USD; null when it has none or no rate is in force. */
export function unbilledListCostOf(dimension: CostDimension, quantity: string, day: string): string | null {
  let rate: UnbilledRate | undefined;
  let from = '';
  for (const entry of UNBILLED_LIST_RATES) {
    const r = entry.rates[dimension];
    if (r && entry.effectiveFrom <= day && entry.effectiveFrom >= from) {
      rate = r;
      from = entry.effectiveFrom;
    }
  }
  if (!rate) return null;
  return mulDivDecimal(quantity, rate.usd, rate.monthly ? BigInt(rate.per) * BigInt(daysInMonth(day)) : rate.per);
}

/** A rollup quantity in its billed unit: CPU µs become ms; every other unit is kept. */
export function platformQuantityOf(dimension: CostDimension, quantity: string): string {
  return dimension === 'worker_cpu_us' ? mulDivDecimal(quantity, '1', 1000) : quantity;
}

function daysInMonth(day: string): number {
  const [y, m] = day.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** A quantity's cost at list price on `day`, USD; null when no rate is in force for it. */
export function listCostOf(dimension: PlatformUsageDimension, quantity: string, day: string): string | null {
  const rate = listRatesOn(day).find((r) => r.dimension === dimension);
  if (!rate) return null;
  const per = dimension === 'storage' ? BigInt(rate.per) * BigInt(daysInMonth(day)) : rate.per;
  return mulDivDecimal(quantity, rate.usd, per);
}

/**
 * D-85: what each container instance type provisions, as Cloudflare's instance-type table states it:
 * vCPU, memory in GiB and disk in GB. What a pass's list cost is read from (`containerPassCostOf`).
 * Cloudflare decides these, so a change there is a change here, said in the changelog.
 */
export const CONTAINER_INSTANCE_SPECS: Readonly<
  Record<(typeof CONTAINER_INSTANCES)[number], { vcpu: string; memoryGib: string; diskGb: string }>
> = {
  lite: { vcpu: '0.0625', memoryGib: '0.25', diskGb: '2' },
  'standard-1': { vcpu: '0.5', memoryGib: '4', diskGb: '8' },
  'standard-2': { vcpu: '1', memoryGib: '6', diskGb: '12' },
  'standard-3': { vcpu: '2', memoryGib: '8', diskGb: '16' },
  'standard-4': { vcpu: '4', memoryGib: '12', diskGb: '20' },
};

/** The billed dimensions a pass is costed on: what its instance holds for the seconds it ran. */
export const CONTAINER_PASS_DIMENSIONS = ['container-cpu', 'container-memory', 'container-disk'] as const;
export type ContainerPassDimension = (typeof CONTAINER_PASS_DIMENSIONS)[number];

/** One dimension of a pass's cost: its quantity in the dimension's billed unit, at list price. */
export interface ContainerPassCostLine {
  dimension: ContainerPassDimension;
  /** vCPU-seconds, GiB-seconds or GB-seconds. */
  quantity: string;
  costUsd: string;
}

/**
 * D-85: a container pass's cost at Cloudflare's list price (`CLOUDFLARE_LIST_RATES`, the rates the
 * #3316 rollup prices containers at), on the UTC day it started: the vCPU, memory and disk its
 * instance type provisions (`CONTAINER_INSTANCE_SPECS`) for its duration. Null for an instance type
 * no spec names, or a day with no container rate in force.
 *
 * Memory and disk are what Cloudflare bills, since it bills them as provisioned while the container
 * runs. CPU is an upper bound: Cloudflare bills active CPU only, which a pass record cannot see, so a
 * pass is costed as if its vCPU were busy the whole time. Egress is left out: the container has no
 * network of its own, and what it reads through its door reaches it, which Cloudflare does not bill as
 * container egress.
 */
export function containerPassCostOf(instanceType: string, durationMs: number, day: string): ContainerPassCostLine[] | null {
  if (!Number.isSafeInteger(durationMs) || durationMs < 0) throw new RangeError(`a pass's duration is whole milliseconds, got ${durationMs}`);
  if (!(CONTAINER_INSTANCES as readonly string[]).includes(instanceType)) return null;
  const spec = CONTAINER_INSTANCE_SPECS[instanceType as (typeof CONTAINER_INSTANCES)[number]];
  const per = { 'container-cpu': spec.vcpu, 'container-memory': spec.memoryGib, 'container-disk': spec.diskGb } as const;
  const lines: ContainerPassCostLine[] = [];
  for (const dimension of CONTAINER_PASS_DIMENSIONS) {
    const quantity = mulDivDecimal(String(durationMs), per[dimension], 1000);
    const costUsd = listCostOf(dimension, quantity, day);
    if (costUsd === null) return null;
    lines.push({ dimension, quantity, costUsd });
  }
  return lines;
}

/** Whose pass, of which kind: what the markup in force is read for. */
export interface ContainerPassPricing {
  schedule: readonly MarkupRow[];
  tenantId: string;
  /** `preview` for a pass in a preview scope (a fork, or a clean-room preview). */
  kind: UsageKind;
}

/** A pass's cost and price: each dimension at the markup in force for it. */
export interface ContainerPassPrice {
  costUsd: string;
  /** Null when the schedule has no row in force for one of its dimensions: unknown, never guessed. */
  priceUsd: string | null;
  lines: (ContainerPassCostLine & { markupPercent: number | null; priceUsd: string | null })[];
}

/**
 * D-85: what a container pass costs a tenant. Owner decision 2026-12-08 (B3): Cloudflare's list price
 * times the markup schedule's rate, which is #3316's default of 100 % and 0 % for a preview, as it is
 * for every other preview usage. So each dimension is priced like the rollup prices the same
 * dimension, and a change to the schedule reprices passes with everything else from the day it takes
 * effect. Null when the pass cannot be costed (`containerPassCostOf`).
 *
 * This is a per-pass reading of usage the #3316 rollup already attributes to the tenant from
 * Cloudflare's own figures, and it is never added to that: the rollup stays what a tenant's platform
 * usage sums, and the pass's price is what it shows per run, per job and per app.
 */
export function containerPassPriceOf(
  instanceType: string,
  durationMs: number,
  day: string,
  pricing: ContainerPassPricing,
): ContainerPassPrice | null {
  const cost = containerPassCostOf(instanceType, durationMs, day);
  if (!cost) return null;
  let costUsd = '0';
  let priceUsd: string | null = '0';
  const lines = cost.map((line) => {
    const markupPercent = markupPercentFor(pricing.schedule, { tenantId: pricing.tenantId, dimension: line.dimension, kind: pricing.kind, day });
    const linePrice = markupPercent === null ? null : priceOf(line.costUsd, markupPercent);
    costUsd = addDecimal(costUsd, line.costUsd);
    priceUsd = priceUsd === null || linePrice === null ? null : addDecimal(priceUsd, linePrice);
    return { ...line, markupPercent, priceUsd: linePrice };
  });
  return { costUsd, priceUsd, lines };
}

const usd = costQuantity;

/** One figure per reported dimension, keyed by `QUANTITY_KEY`, and the scheduled wakes broken out of the rows. */
function perDimension<T extends z.ZodTypeAny>(value: T) {
  return z.object({
    rowsWritten: value,
    rowsRead: value,
    storage: value,
    requests: value,
    cpu: value,
    doRequests: value,
    duration: value,
    containerMemory: value,
    containerCpu: value,
    containerDisk: value,
    containerEgress: value,
    /**
     * K-69, owner decisions 2026-12-08 and 2026-12-10 (#3316): the rows an app's fixed cadence ran
     * (`isFixedCadenceWork`), written and read together, broken out of `rowsWritten` and `rowsRead`,
     * which no longer hold them. A carve-out, never an extra charge: each part is priced as the rows it
     * came from, so the figures still sum to the same total. Absent where the cadence's share was not
     * read (`scheduledWakesCounted`), and then the rows lines hold every row.
     */
    scheduledWakes: value.optional(),
  });
}

/** The key each dimension's figure has in a quantities object: an identifier, so a generated client can name it bare. */
export const QUANTITY_KEY = {
  'rows-written': 'rowsWritten',
  'rows-read': 'rowsRead',
  storage: 'storage',
  requests: 'requests',
  cpu: 'cpu',
  'do-requests': 'doRequests',
  duration: 'duration',
  'container-memory': 'containerMemory',
  'container-cpu': 'containerCpu',
  'container-disk': 'containerDisk',
  'container-egress': 'containerEgress',
} as const satisfies Record<PlatformUsageDimension, string>;

/**
 * The quantities behind a figure, in each dimension's billed unit (`ListRate.unit`). `storage` is
 * bytes stored on a day; over several days it is their sum, byte-days, which a reader divides by
 * the days read for the average stored.
 */
export const platformQuantities = perDimension(costQuantity);
export type PlatformQuantities = z.infer<typeof platformQuantities>;

/**
 * What each dimension's quantities would cost at the platform's price, USD, keyed like
 * `platformQuantities`: the answer to "which usage made this day cost what it did". A price per
 * dimension, never a cost or a markup.
 */
export const platformPrices = perDimension(usd);
export type PlatformPrices = z.infer<typeof platformPrices>;

/**
 * How much of the window the cost rollup has read. `not-read`: no day yet (the daily pass has
 * not run, or has not reached these days), so an empty page says nothing about usage. `empty`:
 * days were read and the team used nothing on them. `partial`: some days are still unread.
 */
export const platformUsageState = z.enum(['not-read', 'empty', 'partial', 'complete']);
export type PlatformUsageState = z.infer<typeof platformUsageState>;

const coverage = {
  since: utcDay,
  until: utcDay,
  readAt: instant,
  state: platformUsageState,
  /** Days in the window the cost rollup has read. Only those are counted. */
  readDays: z.number().int().nonnegative(),
  totalDays: z.number().int().positive(),
  /** The latest successful read of a day in the window. */
  lastReadAt: instant.nullable(),
};

/** One app (a vertical, or none for usage that names none) of one kind. */
const appKey = { vertical: z.string().min(1).nullable(), kind: usageKind };

/**
 * `GET /tenants/:tenantId/platform-usage` (#3316): what the team's apps used of the platform,
 * per closed UTC day, and what it would cost at the platform's price. PRICE ONLY: neither the
 * platform's cost nor its markup is in this shape. Nothing is charged yet (`chargedUsd` is 0).
 */
export const tenantPlatformUsage = z.object({
  ...coverage,
  /** What the window would cost at the platform's price. */
  wouldCostUsd: usd,
  liveWouldCostUsd: usd,
  previewWouldCostUsd: usd,
  /** What is charged for it: nothing, while platform usage is shown before it is billed. */
  chargedUsd: z.literal('0'),
  quantities: platformQuantities,
  /** Per app and kind over the window, costliest first. */
  apps: z.array(
    z.object({
      ...appKey,
      wouldCostUsd: usd,
      quantities: platformQuantities,
    }),
  ),
  /** Every day of the window, oldest first. An unread day carries nulls, never zeros. */
  days: z.array(
    z.object({
      day: utcDay,
      read: z.boolean(),
      wouldCostUsd: usd.nullable(),
      liveWouldCostUsd: usd.nullable(),
      previewWouldCostUsd: usd.nullable(),
      quantities: platformQuantities.nullable(),
      /** The day's price per dimension; null on an unread day. */
      wouldCostByDimension: platformPrices.nullable(),
      /** Costliest first, each with its own price per dimension. */
      byApp: z.array(z.object({ ...appKey, wouldCostUsd: usd, wouldCostByDimension: platformPrices })),
    }),
  ),
  /** A source capped its rows, so request or storage figures are a lower bound. */
  truncated: z.boolean(),
  /**
   * Whether the fixed cadence's share of the rows was read (K-69), so `scheduledWakes` is a count
   * rather than absent: false where this plane reads no scope work, the read failed, or it hit its cap.
   * Absent from a plane from before the line.
   */
  scheduledWakesCounted: z.boolean().optional(),
});
export type TenantPlatformUsage = z.infer<typeof tenantPlatformUsage>;

/** Cost, markup (price − cost) and price side by side. Markup and price are null where no markup row is in force. */
const priced = {
  costUsd: usd,
  markupUsd: usd.nullable(),
  priceUsd: usd.nullable(),
  /** The part of `costUsd` that previews ran up. */
  previewCostUsd: usd,
};

/** What is in the rollup but charged to no tenant, by why (`costAttribution`). */
const residualSplit = {
  unmapped: usd,
  platform: usd,
  unknown: usd,
  /** The other environment's scripts (`test`). Absent from a plane from before the split. */
  test: usd.optional(),
};

/**
 * How an attributed cost was attributed (`costAttribution`), and the part no tenant is billed for
 * (`UNBILLED_ATTRIBUTIONS`): cost at list price, which `priceUsd` and `markupUsd` leave out. Absent
 * from a plane from before the split.
 */
const attributed = {
  /** Costliest first; only attributions with cost. */
  byAttribution: z.array(z.object({ attribution: costAttribution, costUsd: usd })).optional(),
  unbilledCostUsd: usd.optional(),
};

/**
 * `GET /meters/platform-costs` (#3316), staff only: per tenant and per day, the attributed cost,
 * the markup and the price; each tenant's costliest verticals and its preview share; and the
 * unattributed residual (`unmapped`, `platform`, `unknown`), which has a cost and no price.
 */
export const staffPlatformCosts = z.object({
  ...coverage,
  /** The cost rollup's record of each day in the window that it tried. */
  days: z.array(
    z.object({
      day: utcDay,
      read: z.boolean(),
      readAt: instant.nullable(),
      error: z.string().nullable(),
    }),
  ),
  /** The list rates in force on `until`, the basis of every cost here. */
  rates: z.array(z.object({ dimension: billedDimension, usd, per: z.number().int().positive(), unit: z.string() })),
  totals: z.object({ ...priced, residualCostUsd: usd, ...attributed }),
  /** Costliest first. */
  tenants: z.array(
    z.object({
      tenantId,
      ...priced,
      ...attributed,
      /** The tenant's costliest verticals over the window, at most five. */
      topVerticals: z.array(z.object({ vertical: z.string().min(1).nullable(), ...priced })),
      /** The days it used anything, oldest first. */
      days: z.array(z.object({ day: utcDay, ...priced })),
    }),
  ),
  residual: z.object({
    costUsd: usd,
    ...residualSplit,
    days: z.array(z.object({ day: utcDay, costUsd: usd, ...residualSplit })),
    /** The `unknown` and `test` cost by script, costliest first, at most `RESIDUAL_SCRIPTS_MAX`. Absent from a plane from before the cut. */
    scripts: z.array(z.object({ script: z.string().min(1), attribution: costAttribution, costUsd: usd })).optional(),
  }),
  /** A source capped its rows, so request or storage figures are a lower bound. */
  truncated: z.boolean(),
  /** The scripts in the dispatch namespace: Cloudflare's count, which the fee is on, and the catalog's to compare. Absent from a plane from before the count. */
  scripts: z
    .object({
      /** The scripts the plan includes: the count's first this many cost nothing. */
      included: z.number().int(),
      /**
       * Per read day: the scripts the catalog holds live (null: the day was read without the catalog's count), and the dispatch namespace's own count when
       * Cloudflare was asked (null: it was not, no token or no namespace, so nothing was reconciled), and
       * the day's list-price fee on Cloudflare's count beyond `included` (`wfpScriptFeeOf`; null without that count).
       */
      days: z.array(z.object({ day: utcDay, catalog: z.number().int().nonnegative().nullable(), cloudflare: z.number().int().nonnegative().nullable(), feeUsd: usd.nullable() })),
    })
    .optional(),
  /**
   * Cost Cloudflare charges the account that no tenant is billed on (`UNBILLED_LIST_RATES`): the
   * dispatch namespace's scripts, and R2 (#3316: a tenant's own file buckets under it, the rest with
   * no tenant). List price, per dimension and per tenant (null: no tenant), the
   * reading's answer to "what do we pay and not charge". Absent from a plane from before the line.
   */
  unbilled: z
    .object({
      costUsd: usd,
      byDimension: z.array(z.object({ dimension: costDimension, costUsd: usd })),
      tenants: z.array(z.object({ tenantId: tenantId.nullable(), costUsd: usd })),
    })
    .optional(),
  /**
   * R2 per read day of the window (#3316): whether the day's R2 was read (its `r2_read` marker), and
   * its list cost when it was; null when it was not, so a day whose R2 is unknown never reads as $0.
   * `unbilled` and `series.unbilled` count R2 on the read days only. Absent from a plane from before R2.
   */
  r2: z
    .object({
      days: z.array(z.object({ day: utcDay, read: z.boolean(), costUsd: usd.nullable() })),
    })
    .optional(),
  /**
   * The same cost cut two more ways per day, for the console's chart: by billed dimension and by app
   * (the cuts `tenants[].days` and `residual.days` do not carry), over attributed and residual lines
   * alike. `unbilled` is the dispatch-namespace cost per day, dimension and tenant, which no line
   * carries and no price covers. Absent from a plane from before the cut.
   */
  series: z
    .object({
      days: z.array(
        z.object({
          day: utcDay,
          byDimension: z.array(z.object({ dimension: z.enum(PLATFORM_USAGE_DIMENSIONS), costUsd: usd, priceUsd: usd })),
          byVertical: z.array(z.object({ vertical: z.string().min(1).nullable(), costUsd: usd, priceUsd: usd })),
        }),
      ),
      unbilled: z.array(z.object({ day: utcDay, dimension: costDimension, tenantId: tenantId.nullable(), costUsd: usd })),
    })
    .optional(),
});
export type StaffPlatformCosts = z.infer<typeof staffPlatformCosts>;

/**
 * What flags a Durable Object class's day on `GET /meters/cost-anomalies` (#3316): the day's rows
 * read or written against the day before, or against an absolute ceiling. The ratio flag needs a
 * floor under the day's own figure, so a class going from nothing to a few thousand rows is not one.
 * The ratio is the owner's decision of 2026-12-21 (3x the day before, or a ceiling); the floors and
 * ceilings are read off Cloudflare's own list rates, the 2026-12-19 incident and a month near $600.
 */
export const COST_ANOMALY_THRESHOLDS = {
  ratio: 3,
  /** A class, script or day whose cost is under this many USD never trips the ratio flag. */
  minUsd: '2.00',
  /** A class, a script or the whole day over this many USD is flagged whatever the day before did. */
  absUsd: { class: '20.00', script: '20.00', total: '60.00' },
  /** A day under this many rows read never trips the ratio flag. */
  minRowsRead: 100_000_000,
  /** A day under this many rows written never trips the ratio flag. */
  minRowsWritten: 1_000_000,
  /** A class-day over this many rows read is flagged whatever the day before did: 2 billion, about $2 at list rate. */
  absRowsRead: 2_000_000_000,
  /** A class-day over this many rows written is flagged whatever the day before did. */
  absRowsWritten: 40_000_000,
} as const;

/** The days one anomaly read covers, at most; the first is only what the second is compared with. */
export const COST_ANOMALY_DAYS_MAX = 31;

/**
 * `GET /meters/cost-anomalies` (#3316), staff only: per Durable Object class and UTC day, the rows
 * read and written, the day before's, their ratio, and which thresholds the day crossed. Quantities
 * only: the same inputs as the cost rollup, summed over every script and object of the class. A day
 * the rollup has not read has no row; a day compared with an unread day has no ratio (`previous`
 * null), and can still trip the ceiling.
 */
export const costAnomalies = z.object({
  since: utcDay,
  until: utcDay,
  readAt: instant,
  thresholds: z.object({
    ratio: z.number().positive(),
    minUsd: usd,
    absUsd: z.object({ class: usd, script: usd, total: usd }),
    minRowsRead: z.number().int().nonnegative(),
    minRowsWritten: z.number().int().nonnegative(),
    absRowsRead: z.number().int().positive(),
    absRowsWritten: z.number().int().positive(),
  }),
  /** The rollup's record of each day in the window. */
  days: z.array(z.object({ day: utcDay, read: z.boolean(), truncated: z.boolean(), error: z.string().nullable() })),
  /** Every (class, day, dimension) with rows, oldest day first, then the largest figure first. */
  rows: z.array(
    z.object({
      day: utcDay,
      /** The class; null for objects Cloudflare no longer lists a class for. */
      objectClass: z.string().min(1).nullable(),
      dimension: z.enum(['do_rows_read', 'do_rows_written']),
      quantity: z.number().nonnegative(),
      /** The day before's figure; null when that day was not read. A read day with no rows is 0. */
      previous: z.number().nonnegative().nullable(),
      /** quantity / previous; null when there is no previous figure or it is 0. */
      ratio: z.number().nonnegative().nullable(),
      /** `ratio`: over the ratio and the floor. `absolute`: over the ceiling. `new`: previous 0, over the floor. */
      flags: z.array(z.enum(['ratio', 'absolute', 'new'])),
    }),
  ),
  /**
   * What a class, a script or the whole day cost at list price, flagged against the day before and a
   * ceiling in USD (`thresholds`). Only flagged ones are listed, newest day first.
   */
  jumps: z.array(
    z.object({
      day: utcDay,
      subject: z.enum(['class', 'script', 'total']),
      /** The class or script; null for the day's total, and for objects with no class. */
      name: z.string().nullable(),
      costUsd: usd,
      previousUsd: usd.nullable(),
      ratio: z.number().nonnegative().nullable(),
      flags: z.array(z.enum(['ratio', 'absolute'])).min(1),
    }),
  ),
  /** The day's whole cost at list price, per read day, oldest first: the line the jumps are read against. */
  totals: z.array(z.object({ day: utcDay, costUsd: usd })),
  /**
   * Workers for Platforms: the scripts in the dispatch namespace when each day was read, and that
   * day's share of the script fee beyond the plan's included scripts (`wfpScriptFeeOf`). Null count:
   * the day was not read, or the reader named no namespace.
   */
  scripts: z.array(z.object({ day: utcDay, count: z.number().int().nonnegative().nullable(), feeUsd: usd.nullable() })),
  /** A day's rows hit the read cap: its figures are a lower bound. */
  truncated: z.boolean(),
});
export type CostAnomalies = z.infer<typeof costAnomalies>;

/** The most scripts the residual's per-script cut lists. */
export const RESIDUAL_SCRIPTS_MAX = 50;

/** Re-exported for the fold: the attributions a residual splits by. */
export const RESIDUAL_ATTRIBUTIONS = ['unmapped', 'platform', 'unknown', 'test'] as const satisfies readonly z.infer<typeof costAttribution>[];

/**
 * D-85: the most passes one page of the pass ledger returns. The page is one lake read, and R2 SQL caps
 * a response at 4 MiB. A pass's payload keeps up to 101 egress rows, each host cut to 255 characters,
 * so one row of the read can reach about 35 KB (names at 256 characters each), and the read asks for
 * one row past the page. 65 such rows are about 2.2 MiB: half the cap, the rest headroom for names
 * longer than that.
 */
export const CONTAINER_PASS_LEDGER_LIMIT_MAX = 64;

/** D-85: what a pass ledger read takes: a window of UTC days, inclusive, and a page. */
export const containerPassLedgerInput = z
  .object({
    since: utcDay,
    until: utcDay,
    /** The last event id of the previous page: the read goes on below it (newest first). */
    cursor: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/).optional(),
    limit: z.coerce.number().int().min(1).max(CONTAINER_PASS_LEDGER_LIMIT_MAX).default(50),
  })
  .strict();
export type ContainerPassLedgerInput = z.infer<typeof containerPassLedgerInput>;

/**
 * D-85: one container pass on the usage ledger: the `job.pass-ended` its scope wrote, as the lake
 * keeps it, priced (`containerPassPriceOf`) on the day it started. `costUsd` is staff's only: a tenant
 * sees the price, never the cost behind it, as on platform usage.
 */
export const containerPassLedgerEntry = z.object({
  passId: z.string().min(1),
  runId: z.string().min(1),
  scopeId: z.string().min(1),
  /** The app the deployment that ran it serves, and its version; null where the scope did not know them. */
  app: z.string().min(1).nullable(),
  version: z.string().min(1).nullable(),
  module: z.string().min(1),
  job: z.string().min(1),
  instance: z.string().min(1),
  runtime: z.string().min(1),
  instanceType: z.string().min(1),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  outcome: z.enum(['committed', 'failed', 'lost']),
  /**
   * `preview` for a pass in a preview scope (a fork, or a clean-room preview): priced at its own markup.
   * Null when the directory no longer names the scope (a deleted preview's row is gone, its passes are
   * not), so its kind cannot be read; such a pass is not priced.
   */
  kind: usageKind.nullable(),
  /** Response bytes its public reads carried to the container, over every host. Not priced. */
  egressBytes: z.number().int().nonnegative(),
  /** Null when no markup row is in force, the instance type cannot be costed, or the kind is unknown. */
  priceUsd: usd.nullable(),
  costUsd: usd.nullable().optional(),
});
export type ContainerPassLedgerEntry = z.infer<typeof containerPassLedgerEntry>;

/**
 * `GET /tenants/:tenantId/container-passes` (D-85): one page of a tenant's container passes, newest
 * first. `consistency` is `eventual`: the lake trails the scope by the drain's cadence and the sink's
 * file roll, so a pass that just ended may not be here yet.
 */
export const containerPassLedger = z.object({
  since: utcDay,
  until: utcDay,
  passes: z.array(containerPassLedgerEntry),
  /** The cursor for the next page, or null on the last. */
  nextCursor: z.string().nullable(),
  consistency: z.literal('eventual'),
});
export type ContainerPassLedger = z.infer<typeof containerPassLedger>;
