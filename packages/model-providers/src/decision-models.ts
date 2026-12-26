/**
 * Decision models (#4821): an input state and typed questions in, a probability per allowed
 * answer out. Not language models — a `run` on one is refused, and `decide` runs only these.
 *
 * Hand-kept, not generated: neither catalogue the rate card is generated from lists them. Like
 * the rate card, this table is a billing checkpoint, read as a diff and pinned by
 * test/decision-models.test.ts. Prices and limits from each model's page and its
 * `schema-input.json` (read 2026-12-24); output tokens are not charged.
 */
import { parseModelSpec } from './spec.js';

export interface DecisionModel {
	readonly provider: string;
	/** Exact model id — never a prefix, so a sibling the table does not know is not a decision model. */
	readonly modelId: string;
	readonly label: string;
	/** The `model` selector the provider's input requires beside the id (`clef-2`). */
	readonly wireModel: string;
	/** Context window: the questions and the state share it, and a longer text state is cut to fit. */
	readonly contextTokens: number;
	/** USD list price per 1M input tokens, a decimal string. Output is free. */
	readonly inputPer1M: string;
	readonly sources: readonly string[];
}

/**
 * Bytes of request taken as one input token when a reply reports no usage and the price is
 * estimated from the request the host sent (`unit: 'request-byte'`). An estimate, stated here
 * so a reviewer reads it beside the prices: about four bytes of English text or JSON a token.
 */
export const DECISION_BYTES_PER_TOKEN = 4;

const page = (id: string) => `https://developers.cloudflare.com/ai/models/${id}/`;

export const DECISION_MODELS: readonly DecisionModel[] = [
	{ provider: 'cloudflare', modelId: '@cf/cloudflare/clef-2', label: 'Clef 2', wireModel: 'clef-2', contextTokens: 65_536, inputPer1M: '0.24', sources: [page('@cf/cloudflare/clef-2')] },
	{ provider: 'cloudflare', modelId: '@cf/cloudflare/clef', label: 'Clef', wireModel: 'clef', contextTokens: 65_536, inputPer1M: '0.24', sources: [page('@cf/cloudflare/clef')] },
	{ provider: 'cloudflare', modelId: '@cf/cloudflare/clef-flash', label: 'Clef Flash', wireModel: 'clef-flash', contextTokens: 24_576, inputPer1M: '0.038', sources: [page('@cf/cloudflare/clef-flash')] },
	{ provider: 'cloudflare', modelId: '@cf/cloudflare/clef-omni', label: 'Clef Omni', wireModel: 'clef-omni', contextTokens: 64_000, inputPer1M: '0.15', sources: [page('@cf/cloudflare/clef-omni')] },
];

/** The decision model a `provider:model` names, by exact id; null when it names none. */
export function decisionModelFor(model: string): DecisionModel | null {
	if (model.indexOf(':') === -1) return null;
	const { provider, modelId } = parseModelSpec(model);
	return DECISION_MODELS.find((m) => m.provider === provider && m.modelId === modelId) ?? null;
}
