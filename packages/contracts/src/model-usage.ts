import { z } from 'zod';
import { instant, scopeId, tenantId } from './ids.js';
import { compareDecimal, mulDivDecimal } from './money.js';

/**
 * Model usage — the kernel-owned half of "the governance is kernel, the model is not"
 * (master plan §5.7 / D-18, built as #1054).
 *
 * Every call a host makes to a language model on the platform's behalf yields exactly one
 * of these. It is provider-neutral by construction: quantities come from the AI SDK usage
 * shape whichever provider ran, and `listUsd` is computed on OUR side from the generated
 * rate card — a provider's own cost field is a reconciliation source, never the ledger.
 *
 * `attribution` is FIXED at five keys, because the smallest per-request metadata limit
 * among the providers we route through is five. Pick once, never drift: a sixth key
 * silently drops on the wire and the reconciliation join breaks for that provider only.
 */
export const modelAttribution = z
  .object({
    tenant: tenantId,
    scope: scopeId,
    /**
     * The vertical's package name — `@substrat-run/demo-ticket0`. A drained line is filed
     * under the scope's own vertical slug instead, which the platform knows without asking.
     */
    vertical: z.string().min(1),
    /** The vertical version that made the call — what a cost change correlates with. */
    version: z.string().min(1),
    /** The operation or job on whose behalf the model ran — `ticket0/answer`. */
    operation: z.string().min(1),
  })
  .strict();
export type ModelAttribution = z.infer<typeof modelAttribution>;

/**
 * What a non-token line counts (#3321). A model that is not a language model is billed by
 * something other than tokens: Workers AI bills speech-to-text per minute of input audio,
 * embeddings per input token of another kind, images per image.
 *
 * - `audio-byte` — the bytes of audio the host SENT to a speech-to-text model. A count the
 *   host made of its own request, exact; the duration the provider bills for is not reported
 *   by every model (`@cf/openai/whisper` reports none), so the price is an ESTIMATE made from
 *   the bytes at a bytes-per-second basis the rate card states beside the rate.
 *
 * - `request-byte` — the bytes of the request the host SENT to a decision model whose reply
 *   reported no token usage (#4821). The count is exact and the host's own; the price is an
 *   ESTIMATE of the input tokens at a bytes-per-token basis stated beside the decision models'
 *   prices. A reply that reports its tokens is a token line, as for any other model.
 *
 * Additive: a new unit is a new value, never a renamed one.
 */
export const modelUsageUnit = z.enum(['audio-byte', 'request-byte']);
export type ModelUsageUnit = z.infer<typeof modelUsageUnit>;

/**
 * USD list price of `quantity` units at a rate quoted per 10^12 of them, half-up at 6 dp and
 * rounded once. The one definition: a line's own price and the price of many lines' summed
 * quantity both come from here (#4724). Per 10^12, because a byte of audio costs less than the
 * 6 dp a rate can carry at any smaller count.
 */
export const listUsdOfUnits = (quantity: number | bigint, listUsdPer1TUnits: string): string =>
  mulDivDecimal(String(quantity), listUsdPer1TUnits, 1_000_000_000_000n);

const modelUsageLineFields = z.object({
  attribution: modelAttribution,
  /** Normalized `provider:modelId`. */
  model: z.string().min(1),
  provider: z.string().min(1),
  modelId: z.string().min(1),
  /**
   * Token counts as the provider REPORTED them. `reported: false` means it reported
   * none and the counts are zero — never an estimate that quietly became a bill.
   */
  reported: z.boolean(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  /**
   * USD list price from the rate card; null = the card does not know this model.
   *
   * Shaped like `moneyAmount` (6 dp, K-14) because it IS money: the fold adds it with
   * `addDecimal`, and an empty string or a stray word would survive a bare `z.string()`
   * and land in the ledger as a price.
   */
  listUsd: z
    .string()
    .regex(/^-?\d+(\.\d{1,6})?$/, 'listUsd must be a decimal string with at most 6 decimal places')
    .nullable(),
  /** ISO 8601, from the host's clock. */
  at: instant,
  elapsedMs: z.number().int().nonnegative(),
  /**
   * A line that counts something other than tokens (#3321): the unit, and how many of it. Both
   * absent (or null) on a token line, the only kind before #3321, so a line written before then
   * parses unchanged; both present on a unit line, whose token counts are then all zero.
   */
  unit: modelUsageUnit.nullable().optional(),
  quantity: z.number().int().nonnegative().nullable().optional(),
  /**
   * The list rate a unit line was priced at, in USD per 10^12 units (#4724). `listUsd` is this
   * line alone, rounded to 6 dp, so a short clip is $0 and a sum of such lines is not the price of
   * what was sent. A reader that sums lines sums `quantity` per rate and prices that once.
   * Absent (or null) on a token line, on an unpriced one, and on a unit line from before #4724,
   * which counts at its recorded `listUsd`.
   */
  listUsdPer1TUnits: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/, 'listUsdPer1TUnits must be a non-negative decimal string with at most 6 decimal places')
    .nullable()
    .optional(),
});

/**
 * `reported: false` means the provider reported NO usage — so the counts are zero and
 * there is nothing to price.
 *
 * Enforced rather than merely documented because this payload is parsed from a VERTICAL
 * at the platform boundary: without the check, `{ reported: false, inputTokens: 9_000_000 }`
 * is a well-formed line and the ledger would take it. That is an estimate becoming a
 * bill, which is the single thing the `reported` flag exists to prevent.
 */
export const unreportedIsEmpty = (line: z.infer<typeof modelUsageLineFields>): boolean =>
  line.reported ||
  (line.inputTokens === 0 &&
    line.outputTokens === 0 &&
    line.cachedInputTokens === 0 &&
    line.cacheWriteTokens === 0 &&
    (line.quantity ?? 0) === 0 &&
    line.listUsd === null);

export const UNREPORTED_MESSAGE =
  'reported: false means the provider reported no usage — every token count and the quantity must be 0 and listUsd null';

/**
 * A unit line is one thing counted: `unit` and `quantity` together or neither, and a line that
 * counts a unit counts no tokens. Without it a line could carry a quantity nothing says the unit
 * of, or bill the same call twice, once by tokens and once by its unit.
 */
export const unitIsWhole = (line: z.infer<typeof modelUsageLineFields>): boolean => {
  const unit = line.unit ?? null;
  const quantity = line.quantity ?? null;
  if (unit === null || quantity === null) return unit === null && quantity === null;
  return line.inputTokens === 0 && line.outputTokens === 0 && line.cachedInputTokens === 0 && line.cacheWriteTokens === 0;
};

export const UNIT_MESSAGE = 'unit and quantity come together or not at all, and a unit line counts no tokens';

/**
 * A rate is the rate of THIS line: it stands on a priced unit line, and prices that line's quantity
 * at exactly its `listUsd`. The payload comes from a vertical, and the sum is priced from the rate,
 * so without this a line could show one price and be billed at another.
 */
export const unitRateIsTheLines = (line: z.infer<typeof modelUsageLineFields>): boolean => {
  const rate = line.listUsdPer1TUnits ?? null;
  if (rate === null) return true;
  return typeof line.quantity === 'number' && line.listUsd !== null && compareDecimal(line.listUsd, listUsdOfUnits(line.quantity, rate)) === 0;
};

export const UNIT_RATE_MESSAGE = 'listUsdPer1TUnits stands on a priced unit line only, and must price its quantity at its listUsd';

/** Only once every field parsed: the check does arithmetic, which throws on a string that is no decimal. */
const UNIT_RATE_CHECK = { message: UNIT_RATE_MESSAGE, when: (p: { issues: readonly unknown[] }) => p.issues.length === 0 };

/** The line's own fields, unrefined — for schemas that extend it (a refined schema cannot). */
export { modelUsageLineFields };

export const modelUsageLine = modelUsageLineFields
  .refine(unreportedIsEmpty, { message: UNREPORTED_MESSAGE })
  .refine(unitIsWhole, { message: UNIT_MESSAGE })
  .refine(unitRateIsTheLines, UNIT_RATE_CHECK);
export type ModelUsageLine = z.infer<typeof modelUsageLine>;

/**
 * The platform intent a vertical raises to hand a line to the platform's ledger
 * (`ctx.requestPlatform({ kind: MODEL_USAGE_KIND, payload: line })`). The drain parses
 * the payload as `modelUsageLine`, refuses a line whose attribution names a different
 * tenant or scope than the one being drained, and records it under the intent's own id
 * — which is what makes a retried drain write nothing twice.
 */
export const MODEL_USAGE_KIND = 'model-usage';

/** A line as the platform's ledger holds it: the line plus the platform's two stamps. */
export const modelUsageEntry = modelUsageLineFields
  .extend({
    /** ULID, stamped platform-side; sortable = chronological in ledger order. */
    id: z.string().min(1),
    /** The intent it arrived as — the dedupe key. */
    requestId: z.string().min(1),
  })
  // Extends the FIELDS, not `modelUsageLine`: a refined schema cannot be extended. The
  // same invariant is re-applied so it also holds on the way back OUT of the ledger —
  // a row written before the check existed cannot be read as a priced one.
  .refine(unreportedIsEmpty, { message: UNREPORTED_MESSAGE })
  .refine(unitIsWhole, { message: UNIT_MESSAGE })
  .refine(unitRateIsTheLines, UNIT_RATE_CHECK);
export type ModelUsageEntry = z.infer<typeof modelUsageEntry>;

/**
 * Meter 3, at last computable — for model usage. D-30 said meters 3 and 4 were
 * uncomputable because the outbox has no cross-tenant fan-in; a line drained into the
 * directory is exactly that fan-in, for this one kind of usage.
 *
 * One row per (tenant, vertical, model). Token sums are integers; money is folded with
 * `addDecimal`, never floated, and `billedUsd` is `listUsd × marginFactor(percent)` applied at
 * READ time. With the markup schedule (#3316) each line is priced at the `model-calls` row in
 * force for its tenant on its own day, so a dated change never reprices the days before it. `unpriced` counts calls whose
 * model the rate card did not know: shown beside the money, never folded into it as $0.
 */
export const modelUsageSummaryRow = z.object({
  tenantId,
  vertical: z.string().min(1),
  model: z.string().min(1),
  provider: z.string().min(1),
  modelId: z.string().min(1),
  calls: z.number().int().nonnegative(),
  unpriced: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  listUsd: z.string(),
  billedUsd: z.string(),
  /**
   * Calls priced at zero for now (#2365: a code review, in the runner's preview phases), and what
   * they would cost at the platform's rate. Their list price stays in `listUsd`; `billedUsd`
   * leaves them out. Default 0, so a summary from a plane before this field still parses.
   */
  zeroRatedCalls: z.number().int().nonnegative().default(0),
  zeroRatedUsd: z.string().default('0'),
});
export type ModelUsageSummaryRow = z.infer<typeof modelUsageSummaryRow>;

export const modelUsageSummary = z.object({
  readAt: instant,
  since: instant,
  until: instant,
  /**
   * The platform's margin over list, whole percent, on the window's last day. A tenant's own
   * schedule row, or a change inside the window, prices its lines differently (#3316).
   */
  marginPercent: z.number().int().nonnegative(),
  rows: z.array(modelUsageSummaryRow),
  totals: z.object({
    calls: z.number().int().nonnegative(),
    unpriced: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    listUsd: z.string(),
    billedUsd: z.string(),
    zeroRatedCalls: z.number().int().nonnegative().default(0),
    zeroRatedUsd: z.string().default('0'),
  }),
});
export type ModelUsageSummary = z.infer<typeof modelUsageSummary>;

/**
 * `20` → `'1.2'`, `7` → `'1.07'`, `125` → `'2.25'`: a whole-percent margin as the exact
 * decimal factor `mulDecimal` takes. Whole percents only — a fractional margin would need
 * a factor the 6-dp decimal scale cannot always carry, and nobody prices at 12.5%.
 */
export function marginFactor(percent: number): string {
  if (!Number.isInteger(percent) || percent < 0) {
    throw new RangeError(`margin percent must be a non-negative integer, got ${percent}`);
  }
  const whole = 1 + Math.floor(percent / 100);
  const frac = String(percent % 100)
    .padStart(2, '0')
    .replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/**
 * Reconciliation (#1054, #3316): the ledger above against what Cloudflare saw.
 *
 * The ledger is self-reported (D-59): a vertical's own model host builds the line, and only a
 * line raised as a `model-usage` intent reaches it. A call that went through AI Gateway carries
 * the same five attribution keys as gateway metadata, so the gateway's analytics are a second
 * account of the same calls, kept by someone other than the caller. A Workers AI call made
 * through the binding with no gateway carries no script, tenant or scope, so it is counted only
 * as a daily total nobody can attribute.
 *
 * One reconciled UTC day, per (tenant, scope, model id):
 *
 * - `matched`: both sides saw the calls, and the call counts and costs agree within tolerance;
 * - `discrepancy`: both sides saw calls, but the counts differ or the costs differ beyond it;
 * - `ledger-only`: lines for a gateway-routed provider that the gateway never saw — the model
 *   host ran through the binding, which bypasses the gateway, or the gateway dropped the call;
 * - `gateway-only`: calls the gateway attributed to a tenant and scope that no ledger line
 *   accounts for — the self-report gap: a model host whose `record` never raised the intent.
 *
 * Gateway cost is Cloudflare's own estimate from tokens and its price list, and its analytics are
 * sampled; the ledger prices from OUR rate card (D-59). So a cost difference is a finding to read,
 * not a correction to apply: the ledger stays the ledger.
 */
const usd = z.string().regex(/^-?\d+(\.\d{1,6})?$/, 'a decimal string with at most 6 decimal places');

export const modelReconciliationStatus = z.enum(['matched', 'discrepancy', 'ledger-only', 'gateway-only']);
export type ModelReconciliationStatus = z.infer<typeof modelReconciliationStatus>;

export const modelReconciliationRow = z.object({
  tenantId: z.string().min(1),
  scopeId: z.string().min(1),
  /** The ledger's vertical (the scope's slug); the gateway's metadata (the package name) when only it saw the calls. */
  vertical: z.string().nullable(),
  /** The model id both sides share: `@cf/zai-org/glm-5.2`, never the `provider:` prefix. */
  modelId: z.string().min(1),
  status: modelReconciliationStatus,
  /** Why a `discrepancy` is one. Empty otherwise. */
  differs: z.array(z.enum(['calls', 'cost'])),
  ledger: z.object({
    calls: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    /** Summed list price of the priced lines. */
    listUsd: usd,
    /** Lines the rate card could not price: never folded into `listUsd` as $0. */
    unpriced: z.number().int().nonnegative(),
  }),
  gateway: z.object({
    calls: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    costUsd: usd,
  }),
  /** `gateway.costUsd − ledger.listUsd`. */
  deltaUsd: usd,
});
export type ModelReconciliationRow = z.infer<typeof modelReconciliationRow>;

export const modelReconciliationDay = z.object({
  /** The UTC day, `YYYY-MM-DD`. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  readAt: instant,
  rows: z.array(modelReconciliationRow),
  /** Gateway calls with no `tenant` or `scope` metadata: a caller outside the platform's model hosts. */
  unattributedGateway: z.array(
    z.object({
      provider: z.string(),
      modelId: z.string(),
      calls: z.number().int().nonnegative(),
      costUsd: usd,
    }),
  ),
  /**
   * Workers AI calls that never passed through a gateway, by model and Cloudflare's `requestSource`.
   * Nothing names a tenant for them: this is the part of the Workers AI bill only the ledger, if
   * anyone raised it, can attribute. `estimatedUsd` is neurons at Workers AI's list price.
   */
  workersAiWithoutGateway: z.array(
    z.object({
      modelId: z.string(),
      requestSource: z.string(),
      calls: z.number().int().nonnegative(),
      neurons: usd,
      estimatedUsd: usd,
    }),
  ),
  /**
   * Gateway calls attributed to a tenant this directory does not hold. Environments share one
   * Cloudflare account, so another environment's calls land in the same analytics; they are
   * counted here and never reported as anyone's gap.
   */
  otherDirectoryGateway: z.object({ calls: z.number().int().nonnegative(), costUsd: usd }),
  /** Ledger lines of the day for a provider that does not route through the gateway: not reconcilable here. */
  offGatewayLedgerCalls: z.number().int().nonnegative(),
  totals: z.object({
    ledgerListUsd: usd,
    gatewayCostUsd: usd,
    workersAiWithoutGatewayUsd: usd,
  }),
});
export type ModelReconciliationDay = z.infer<typeof modelReconciliationDay>;

export const modelReconciliation = z.object({
  since: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  days: z.array(modelReconciliationDay),
});
export type ModelReconciliation = z.infer<typeof modelReconciliation>;
