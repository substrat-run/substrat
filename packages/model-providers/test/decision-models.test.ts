/**
 * The decision models (#4821) and their prices. Like pricing.test.ts this pins the table: a
 * changed price fails here, so it is a reviewed diff.
 */
import { describe, expect, it } from 'vitest';
import { DECISION_BYTES_PER_TOKEN, DECISION_MODELS, decisionModelFor, listCostOfSteps, listCostOfUnits, listRateOfUnits, rateFor } from '../src/index.js';

describe('decision models', () => {
	it('names each Clef row by its exact id, with the selector its input must carry', () => {
		expect(decisionModelFor('cloudflare:@cf/cloudflare/clef-2')).toMatchObject({ wireModel: 'clef-2', contextTokens: 65_536 });
		expect(decisionModelFor('cloudflare:@cf/cloudflare/clef-flash')).toMatchObject({ wireModel: 'clef-flash', contextTokens: 24_576 });
		// Exact, never a prefix: a sibling the table does not know is no decision model.
		expect(decisionModelFor('cloudflare:@cf/cloudflare/clef-3')).toBeNull();
		expect(decisionModelFor('cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8')).toBeNull();
		expect(decisionModelFor('no-colon')).toBeNull();
		expect(new Set(DECISION_MODELS.map((m) => m.modelId)).size).toBe(DECISION_MODELS.length);
	});

	it('prices input tokens only: output is free', () => {
		expect(listCostOfSteps('cloudflare:@cf/cloudflare/clef-2', [{ inputTokens: 1_000_000, outputTokens: 0 }])).toBe('0.24');
		expect(listCostOfSteps('cloudflare:@cf/cloudflare/clef-2', [{ inputTokens: 12_345, outputTokens: 500_000 }])).toBe('0.002963');
		expect(listCostOfSteps('cloudflare:@cf/cloudflare/clef-flash', [{ inputTokens: 1_000_000, outputTokens: 7 }])).toBe('0.038');
		// One tier, so the platform's backstop prices an unrecorded call the same way.
		expect(rateFor('cloudflare:@cf/cloudflare/clef-2')?.tiers).toHaveLength(1);
		expect(rateFor('cloudflare:@cf/cloudflare/clef-3')).toBeNull();
	});

	it('prices the request bytes of a call that reported no usage at the stated bytes-per-token basis', () => {
		expect(DECISION_BYTES_PER_TOKEN).toBe(4);
		// $0.24 per 1M tokens at 4 bytes a token: $60 000 per 10^12 bytes.
		expect(listRateOfUnits('cloudflare:@cf/cloudflare/clef-2', 'request-byte')).toBe('60000');
		expect(listCostOfUnits('cloudflare:@cf/cloudflare/clef-2', 'request-byte', 4_000_000)).toBe('0.24');
		expect(listCostOfUnits('cloudflare:@cf/cloudflare/clef-flash', 'request-byte', 4_000_000)).toBe('0.038');
		// Each unit belongs to its own kind of model: never priced across.
		expect(listRateOfUnits('cloudflare:@cf/openai/whisper', 'request-byte')).toBeNull();
		expect(listRateOfUnits('cloudflare:@cf/cloudflare/clef-2', 'audio-byte')).toBeNull();
		expect(listRateOfUnits('cloudflare:@cf/cloudflare/clef-3', 'request-byte')).toBeNull();
	});
});
