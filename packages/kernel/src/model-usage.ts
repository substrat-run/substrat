/**
 * Meter 3's fold — model usage, summarised the one way (#1054).
 *
 * The rule lives here, not in either adapter, for the reason `foldMeterReading` does:
 * a billable number must have ONE definition, and an adapter that summed in SQL would
 * float the money. Adapters list the rows in a window; this folds them.
 */
import {
  addDecimal,
  listUsdOfUnits,
  marginFactor,
  markupPercentFor,
  modelUsageSummary,
  mulDecimal,
  type MarkupRow,
  type ModelUsageEntry,
  type ModelUsageLine,
  type ModelUsageSummary,
  type ModelUsageSummaryRow,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';

/**
 * How long a line stays in the directory. Thirteen months — a year of usage plus the
 * month being billed — because this ledger IS what an invoice reconciles against, and
 * a reconciliation older than that is an audit, which reads the invoice.
 */
export const MODEL_USAGE_RETENTION_DAYS = 400;

/** What the drain hands `recordModelUsage`. `id` is stamped by the adapter. */
export interface ModelUsageInput {
  /** The intent's id — the dedupe key. A second record under the same id writes nothing. */
  requestId: string;
  line: ModelUsageLine;
}

/** Filter for `listModelUsage` — cursor/order/limit exactly as `OpsFailureFilter`. */
export interface ModelUsageFilter {
  tenantId?: TenantId;
  scopeId?: ScopeId;
  vertical?: string;
  /** Normalized `provider:modelId`. */
  model?: string;
  since?: string;
  until?: string;
  limit?: number;
  cursor?: string;
  /** Default 'desc' — an operator asks "what ran lately". */
  order?: 'asc' | 'desc';
}

/** Narrow, bounded tenant meter projection; labels longer than the projection caps are omitted from breakdowns. */
export interface TenantModelUsageMeterRow {
  id: string;
  at: string;
  vertical: string;
  model: string;
  labelTruncated: boolean;
  reported: boolean;
  inputTokens: number;
  outputTokens: number;
}

export interface TenantModelUsageMeterFilter {
  tenantId: TenantId;
  since: string;
  until: string;
  limit: number;
  cursor?: { at: string; id: string };
}

/** The window `summarizeModelUsage` folds: half-open `[since, until)`, one tenant or the fleet. */
export interface ModelUsageWindow {
  tenantId?: TenantId;
  since: string;
  until: string;
}

/**
 * How a read prices what it folds, beyond the margin. `zeroRatedScopes`: lines filed under one of
 * these scopes are priced at zero, with what they would cost shown beside (#2365: a code review is
 * filed under the platform's review scope, and reviews are zero-rated until the runner's phase 3).
 * Which scopes, and for how long, is the caller's policy; the fold only applies it.
 *
 * `markup` (#3316): the markup schedule. Each line is then priced at the `model-calls` row in
 * force for its tenant on its own UTC day, so a tenant's override and a dated change both apply,
 * and `marginPercent` is only the rate for a line no row covers. A model line is read as `live`:
 * the ledger cannot tell a preview's call from a live one, and the dimension row outranks a kind
 * row anyway (`MARKUP_PRECEDENCE`).
 */
export interface ModelUsagePricing {
  zeroRatedScopes?: readonly string[];
  markup?: readonly MarkupRow[];
}

/** `a - b` on the fold's decimal strings, exact: `addDecimal` with the sign of `b` turned. */
const subtractDecimal = (a: string, b: string): string => addDecimal(a, b.startsWith('-') ? b.slice(1) : b === '0' ? '0' : `-${b}`);

const EMPTY_TOTALS = { calls: 0, unpriced: 0, inputTokens: 0, outputTokens: 0, listUsd: '0', zeroRatedCalls: 0 };

/**
 * A sum of list prices (#4724). A line that carries its rate is summed as a QUANTITY at that rate
 * and priced once, so however short each clip is, the sum is the price of everything sent; a line
 * that carries none (a token line, or a unit line recorded before #4724) adds its recorded
 * `listUsd`, unchanged. `row` keeps each summary row's quantity apart, so the totals round as the
 * rows do.
 */
class ListSum {
  private recorded = '0';
  private readonly quantities = new Map<string, { rate: string; quantity: bigint }>();

  add(row: string, e: ModelUsageEntry): void {
    if (e.listUsd === null) return;
    const rate = e.listUsdPer1TUnits ?? null;
    if (rate === null || typeof e.quantity !== 'number') {
      this.recorded = addDecimal(this.recorded, e.listUsd);
      return;
    }
    const key = `${row} ${rate}`;
    const held = this.quantities.get(key);
    this.quantities.set(key, { rate, quantity: (held?.quantity ?? 0n) + BigInt(e.quantity) });
  }

  usd(): string {
    let sum = this.recorded;
    for (const { rate, quantity } of this.quantities.values()) sum = addDecimal(sum, listUsdOfUnits(quantity, rate));
    return sum;
  }
}

/**
 * List price kept apart per markup percent: the margin is multiplied once per percent, never per
 * line, so a window priced at one rate rounds exactly as a single `list × factor` does.
 */
type ByPercent = Map<number, { list: ListSum; free: ListSum }>;

const addTo = (groups: ByPercent, percent: number, row: string, e: ModelUsageEntry, free: boolean): void => {
  const g = groups.get(percent) ?? { list: new ListSum(), free: new ListSum() };
  groups.set(percent, g);
  g.list.add(row, e);
  if (free) g.free.add(row, e);
};

/** `billedUsd` (the charged part) and `zeroRatedUsd` (what the free part would cost) of a group set. */
const priceGroups = (groups: ByPercent): { billedUsd: string; zeroRatedUsd: string } => {
  let billedUsd = '0';
  let zeroRatedUsd = '0';
  for (const [percent, g] of groups) {
    const factor = marginFactor(percent);
    const free = g.free.usd();
    billedUsd = addDecimal(billedUsd, mulDecimal(subtractDecimal(g.list.usd(), free), factor));
    zeroRatedUsd = addDecimal(zeroRatedUsd, mulDecimal(free, factor));
  }
  return { billedUsd, zeroRatedUsd };
};

export function foldModelUsage(
  entries: readonly ModelUsageEntry[],
  window: { readAt: string; since: string; until: string; marginPercent: number } & ModelUsagePricing,
): ModelUsageSummary {
  marginFactor(window.marginPercent); // refuses a bad fallback rate even when no line needs it
  const zeroRated = new Set(window.zeroRatedScopes ?? []);
  const percentOf = (e: ModelUsageEntry): number =>
    (window.markup &&
      markupPercentFor(window.markup, {
        tenantId: e.attribution.tenant,
        dimension: 'model-calls',
        kind: 'live',
        day: e.at.slice(0, 10),
      })) ??
    window.marginPercent;
  const rows = new Map<string, ModelUsageSummaryRow>();
  const rowLists = new Map<string, ListSum>();
  const rowGroups = new Map<string, ByPercent>();
  const totalGroups: ByPercent = new Map();
  for (const e of entries) {
    const key = `${e.attribution.tenant} ${e.attribution.vertical} ${e.model}`;
    const row: ModelUsageSummaryRow = rows.get(key) ?? {
      tenantId: e.attribution.tenant,
      vertical: e.attribution.vertical,
      model: e.model,
      provider: e.provider,
      modelId: e.modelId,
      calls: 0,
      unpriced: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      listUsd: '0',
      billedUsd: '0',
      zeroRatedCalls: 0,
      zeroRatedUsd: '0',
    };
    const free = zeroRated.has(e.attribution.scope);
    const list = rowLists.get(key) ?? new ListSum();
    rowLists.set(key, list);
    list.add(key, e);
    const groups: ByPercent = rowGroups.get(key) ?? new Map();
    rowGroups.set(key, groups);
    if (e.listUsd !== null) {
      const percent = percentOf(e);
      addTo(groups, percent, key, e, free);
      addTo(totalGroups, percent, key, e, free);
    }
    rows.set(key, {
      ...row,
      calls: row.calls + 1,
      unpriced: row.unpriced + (e.listUsd === null ? 1 : 0),
      inputTokens: row.inputTokens + e.inputTokens,
      outputTokens: row.outputTokens + e.outputTokens,
      cachedInputTokens: row.cachedInputTokens + e.cachedInputTokens,
      cacheWriteTokens: row.cacheWriteTokens + e.cacheWriteTokens,
      zeroRatedCalls: row.zeroRatedCalls + (free ? 1 : 0),
    });
  }
  // Priced after the last line, so each row's quantity is rounded once.
  const priced = [...rows].map(([key, row]) => ({ ...row, listUsd: rowLists.get(key)!.usd(), ...priceGroups(rowGroups.get(key)!) }));
  const sorted = priced.sort(
    (a, b) =>
      a.tenantId.localeCompare(b.tenantId) ||
      a.vertical.localeCompare(b.vertical) ||
      a.model.localeCompare(b.model),
  );
  const totals = sorted.reduce(
    (t, r) => ({
      calls: t.calls + r.calls,
      unpriced: t.unpriced + r.unpriced,
      inputTokens: t.inputTokens + r.inputTokens,
      outputTokens: t.outputTokens + r.outputTokens,
      listUsd: addDecimal(t.listUsd, r.listUsd),
      zeroRatedCalls: t.zeroRatedCalls + r.zeroRatedCalls,
    }),
    EMPTY_TOTALS,
  );
  return modelUsageSummary.parse({
    readAt: window.readAt,
    since: window.since,
    until: window.until,
    marginPercent: window.marginPercent,
    rows: sorted,
    totals: { ...totals, ...priceGroups(totalGroups) },
  });
}
