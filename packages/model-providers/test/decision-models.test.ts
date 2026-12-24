/**
 * The decision models (#4821) and their prices. Like pricing.test.ts this pins the table: a
 * changed price fails here, so it is a reviewed diff.
 */
import { describe, expect, it } from 'vitest';
import { DECISION_MODELS, decisionModelFor, listCostOfSteps, rateFor } from '../src/index.js';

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
});
