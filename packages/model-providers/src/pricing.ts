/**
 * List-price math over the generated rate card — QUANTITIES × LIST RATES, and
 * nothing more. Margin is vocabulary: the builder studio charges list × 1.2
 * for its own spend, the platform will charge list × (1 + its margin) for
 * inference it provides (#1054), and the metering engine owns neither (D-E).
 * Each of those is a one-line wrapper over `listCostOfSteps`; the tier and
 * cache semantics below are the part that must not be re-derived twice.
 *
 * The rate card itself is GENERATED (rate-card.generated.ts) from models.dev ×
 * LiteLLM with a failing cross-check, and reviewed as a PR diff — the billing
 * checkpoint of docs/architecture/builder/harness.md §2.2. This file owns the math:
 *
 *   - Tier selection is ALL-OR-NOTHING by a request's total input tokens
 *     (DashScope/Anthropic threshold semantics): the whole request bills at
 *     the tier its input lands in. That makes pricing inherently PER-STEP — a
 *     turn is dozens of requests, and summing them before selecting a tier
 *     would land the sum in a tier no single request reached. `listCostOfSteps`
 *     is the correct path; `listCostOf` over totals is the legacy fallback for
 *     entries recorded before per-step usage existed.
 *   - Cache reads/writes bill at their own rates when the card has them; a
 *     missing cache rate bills that slice at the plain input rate — the
 *     provider's own behavior when it publishes no cache pricing. A discount
 *     is only ever applied when a catalog actually states one.
 *
 * Decimal strings end to end (K-14). Token counts convert to exact millions
 * (an integer / 1e6 is at most 6 dp), so mulDecimal's 6 dp micro-unit scale
 * never truncates — which is also why rates are multiplied per-MILLION, never
 * pre-divided to a per-token rate ($0.19/1M per-token would be 1.9e-7, below
 * the 6 dp floor).
 */
import { addDecimal, mulDecimal, mulDivDecimal, type ModelUsageUnit } from '@substrat-run/contracts';
import { RATE_CARD } from './rate-card.generated.js';
import { UNIT_RATE_CARD } from './unit-rate-card.generated.js';
import { parseModelSpec } from './spec.js';

export interface RateTier {
	/**
	 * Inclusive upper bound on the request's total input tokens for this tier;
	 * null = top (or only) tier. Tiers are ordered ascending.
	 */
	readonly upToInputTokens: number | null;
	/** Provider list price in USD per 1M tokens, decimal strings. */
	readonly inputPer1M: string;
	readonly outputPer1M: string;
	/** null = provider publishes no cache pricing; that slice bills at input rate. */
	readonly cacheReadPer1M: string | null;
	readonly cacheWritePer1M: string | null;
}

export interface ModelRate {
	readonly provider: string;
	/** Longest-prefix match on the model id, so dated snapshots (`qwen3.8-max-2026-01-01`) price as their base model. */
	readonly idPrefix: string;
	readonly label: string;
	/** Smallest context both catalogs agree on; null when neither reports one. */
	readonly contextTokens: number | null;
	readonly tiers: readonly RateTier[];
	/** Where the numbers came from, for the audit trip back to the price page. */
	readonly sources: readonly string[];
}

/**
 * One provider request's token counts. `inputTokens` is the TOTAL input the
 * provider reported, INCLUDING the cached slices — the AI SDK's usage shape —
 * so the non-cached remainder is computed here, in one place.
 */
export interface StepTokens {
	readonly inputTokens: number;
	readonly outputTokens: number;
	readonly cachedInputTokens?: number;
	readonly cacheWriteTokens?: number;
}

/** The card entry for a `provider:model`, by longest id prefix; null = unpriced. */
export function rateFor(model: string): ModelRate | null {
	if (model.indexOf(':') === -1) return null;
	const { provider, modelId } = parseModelSpec(model);
	let best: ModelRate | null = null;
	for (const rate of RATE_CARD) {
		if (rate.provider !== provider || !modelId.startsWith(rate.idPrefix)) continue;
		if (!best || rate.idPrefix.length > best.idPrefix.length) best = rate;
	}
	return best;
}

/** An integer token count as an exact millions decimal (12_345 → '0.012345'). */
function tokensInMillions(tokens: number): string {
	const s = String(Math.max(0, Math.round(tokens))).padStart(7, '0');
	const frac = s.slice(-6).replace(/0+$/, '');
	return `${s.slice(0, -6)}${frac ? `.${frac}` : ''}`;
}

/** All-or-nothing: first tier whose bound holds the request's total input. */
function tierFor(rate: ModelRate, inputTokens: number): RateTier {
	for (const tier of rate.tiers) {
		if (tier.upToInputTokens === null || inputTokens <= tier.upToInputTokens) return tier;
	}
	// Unreachable for a well-formed card (last tier is unbounded); the generator
	// guarantees it, but a fallback beats a throw in the billing path.
	return rate.tiers[rate.tiers.length - 1] as RateTier;
}

/**
 * Price a turn from its per-request steps — the correct path (see header).
 * USD list price as a decimal string; null when the model has no rate card
 * entry — unpriced, never guessed.
 */
export function listCostOfSteps(model: string, steps: readonly StepTokens[]): string | null {
	const rate = rateFor(model);
	if (!rate) return null;
	let listUsd = '0';
	for (const step of steps) {
		const tier = tierFor(rate, step.inputTokens);
		const cacheRead = Math.min(step.cachedInputTokens ?? 0, step.inputTokens);
		const cacheWrite = Math.min(step.cacheWriteTokens ?? 0, step.inputTokens - cacheRead);
		const plainInput = step.inputTokens - cacheRead - cacheWrite;
		listUsd = addDecimal(listUsd, mulDecimal(tokensInMillions(plainInput), tier.inputPer1M));
		listUsd = addDecimal(listUsd, mulDecimal(tokensInMillions(step.outputTokens), tier.outputPer1M));
		if (cacheRead > 0) {
			listUsd = addDecimal(listUsd, mulDecimal(tokensInMillions(cacheRead), tier.cacheReadPer1M ?? tier.inputPer1M));
		}
		if (cacheWrite > 0) {
			listUsd = addDecimal(
				listUsd,
				mulDecimal(tokensInMillions(cacheWrite), tier.cacheWritePer1M ?? tier.inputPer1M),
			);
		}
	}
	return listUsd;
}

/**
 * Legacy totals path: ledger entries recorded before per-step usage carry only
 * turn totals, with no step split and no cache breakdown. Priced as ONE
 * pseudo-request — for a single-tier card this equals the per-step price
 * exactly; for a tiered card it can only over-select the tier, so a read side
 * uses recorded costs whenever they exist and falls back here only for old rows.
 */
export function listCostOf(model: string, inputTokens: number, outputTokens: number): string | null {
	return listCostOfSteps(model, [{ inputTokens, outputTokens }]);
}

interface UnitRateRow {
	readonly provider: string;
	/** Exact model id — never a prefix, so a sibling model is unpriced rather than mispriced. */
	readonly modelId: string;
	readonly label: string;
	readonly unit: ModelUsageUnit;
	readonly sources: readonly string[];
}

/**
 * Speech-to-text (#3321). The provider bills per second of audio; the host counts the bytes it
 * sent (`unit: 'audio-byte'`), and the price is an estimate of the duration at `bytesPerSecond`.
 */
export interface AudioUnitRate extends UnitRateRow {
	readonly unit: 'audio-byte';
	/** Provider list price in USD per 1M seconds of audio, a decimal string. */
	readonly perMillionAudioSeconds: string;
	/** Bytes of audio taken as one second when the price is estimated from bytes. */
	readonly bytesPerSecond: number;
}

/**
 * An embedding model that reports no token count (D-101). The provider bills per input token; the
 * model gate counts the UTF-8 bytes of the texts it sent (`unit: 'text-byte'`), and the price is an
 * estimate of the tokens at `bytesPerToken`, reconciled daily against the provider's statistics.
 */
export interface TextUnitRate extends UnitRateRow {
	readonly unit: 'text-byte';
	/** Provider list price in USD per 1M input tokens, a decimal string. */
	readonly perMillionInputTokens: string;
	/** Bytes of UTF-8 text taken as one token when the price is estimated from bytes. */
	readonly bytesPerToken: number;
}

/**
 * A model billed by something other than the tokens it reports (#3321, D-101): the host counts the
 * bytes it sent, and the price is an estimate at a basis the generator states and a reviewer reads
 * beside the rate.
 */
export type UnitRate = AudioUnitRate | TextUnitRate;

/** The unit card entry for a `provider:model`, by exact id; null = unpriced. */
export function unitRateFor(model: string): UnitRate | null {
	if (model.indexOf(':') === -1) return null;
	const { provider, modelId } = parseModelSpec(model);
	return UNIT_RATE_CARD.find((r) => r.provider === provider && r.modelId === modelId) ?? null;
}

/** A unit rate's basis: USD per 1M of what the provider bills, and the bytes taken as one of it. */
const basisOf = (rate: UnitRate): [perMillion: string, bytesPerOne: number] =>
	rate.unit === 'audio-byte' ? [rate.perMillionAudioSeconds, rate.bytesPerSecond] : [rate.perMillionInputTokens, rate.bytesPerToken];

/** A unit rate's price as a fraction of one millionth of a dollar: `quantity` costs `quantity × perUnit ÷ per` of it. */
function unitFraction(rate: UnitRate): { perUnit: bigint; per: bigint } {
	const [perMillion, bytesPerOne] = basisOf(rate);
	// USD per 1M of what the provider bills, in millionths of a dollar: a whole number, since a rate has at most 6 dp.
	return { perUnit: BigInt(mulDecimal(perMillion, '1000000')), per: BigInt(bytesPerOne) * 1_000_000n };
}

const wholeQuantity = (quantity: number): bigint => {
	if (!Number.isInteger(quantity) || quantity < 0) throw new RangeError(`quantity must be a non-negative integer, got ${quantity}`);
	return BigInt(quantity);
};

/** A whole number of millionths of a dollar as a USD decimal string. */
const usdOfMicros = (micros: bigint): string => {
	const negative = micros < 0n;
	const abs = negative ? -micros : micros;
	const fraction = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
	return `${negative ? '-' : ''}${abs / 1_000_000n}${fraction ? `.${fraction}` : ''}`;
};

/**
 * USD list price of `quantity` of `unit` on `model`, one line on its own: bytes × (USD per 1M of what
 * the provider bills) ÷ (bytes per one of it × 1M), half-up at 6 dp. A line under half a millionth of
 * a dollar is 0 (169 bytes of text or fewer at bge-m3's rate). null when the card has no row for the
 * model, or its row counts another unit — unpriced, never guessed. A run of lines summed into one bill
 * is priced with `listCostCarried`, which loses nothing to rounding.
 */
export function listCostOfUnits(model: string, unit: ModelUsageUnit, quantity: number): string | null {
	const rate = unitRateFor(model);
	if (!rate || rate.unit !== unit) return null;
	const [perMillion, bytesPerOne] = basisOf(rate);
	return mulDivDecimal(String(wholeQuantity(quantity)), perMillion, BigInt(bytesPerOne) * 1_000_000n);
}

/**
 * What a run of lines priced at one unit rate has not charged yet: `remainder` ÷ `per` of one millionth
 * of a dollar, `per` being the rate's own divisor (bytes per one of what the provider bills × 1M).
 * Integers as decimal strings, so it is kept as JSON. Between lines it is under one millionth, and
 * below zero only after a line was taken back (`uncarriedListCost`).
 */
export interface UnitCostCarry {
	readonly remainder: string;
	readonly per: string;
}

/** One line `listCostCarried` priced: its price, and its exact cost in `per`ths of a millionth, to take it back by. */
export interface CarriedLineCost {
	readonly listUsd: string;
	readonly exact: string;
	readonly per: string;
}

/** `carried` at the divisor `per`: a carry kept under another basis is rescaled, rounding toward zero. */
const remainderAt = (carried: UnitCostCarry | undefined, per: bigint): bigint => {
	if (!carried) return 0n;
	const remainder = BigInt(carried.remainder);
	const kept = BigInt(carried.per);
	return kept === per ? remainder : (remainder * per) / kept;
};

/**
 * USD list price of `quantity` of a rate's own unit, for one line of a run whose prices are summed into
 * one bill (D-101, D-88): the line's exact cost added to what `carried` holds, charged in whole millionths
 * of a dollar, rounded down, and what is left carried to the next line. However small each line is,
 * the run's lines sum to its exact cost less a carry under one millionth, which the next line charges.
 * The caller holds the carry for its run (the model gate's budget object, one per `(tenant, app)`, per
 * model) and the rate, as the gate does from `embeddingModel`.
 */
export function listCostCarried(
	rate: UnitRate,
	quantity: number,
	carried: UnitCostCarry | undefined,
): { line: CarriedLineCost; carried: UnitCostCarry } {
	const { perUnit, per } = unitFraction(rate);
	const exact = wholeQuantity(quantity) * perUnit;
	const total = remainderAt(carried, per) + exact;
	const charged = total > 0n ? total / per : 0n;
	return {
		line: { listUsd: usdOfMicros(charged), exact: String(exact), per: String(per) },
		carried: { remainder: String(total - charged * per), per: String(per) },
	};
}

/**
 * `carried` with `line` taken back, as if it had never been priced: for a call priced before it was
 * made that was then not made, so its line is never recorded. What it charged returns to the carry,
 * and its exact cost leaves it, so the next line charges what the lines recorded cost and no more.
 */
export function uncarriedListCost(line: CarriedLineCost, carried: UnitCostCarry | undefined): UnitCostCarry {
	const per = BigInt(line.per);
	const charged = BigInt(mulDecimal(line.listUsd, '1000000'));
	return { remainder: String(remainderAt(carried, per) + charged * per - BigInt(line.exact)), per: line.per };
}
