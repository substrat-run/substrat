/**
 * List-price math over the REAL generated rate card (rate-card.generated.ts) —
 * these double as a regression pin on the card itself: a regenerated card
 * that moves a served model's price fails here first, which is the point
 * (builder-harness.md §2.2 — a price change must be a reviewed diff, and a
 * reviewed diff includes the expected values below).
 */
import { describe, expect, it } from 'vitest';
import { addDecimal } from '@substrat-run/contracts';
import { listCostCarried, listCostOf, listCostOfSteps, listCostOfUnits, normalizeModelSpec, rateFor, uncarriedListCost, UNIT_RATE_CARD, type UnitCostCarry } from '../src/index.js';

describe('rateFor', () => {
	it('longest-prefix matches dated snapshots to their base model', () => {
		expect(rateFor('qwen:qwen3.8-max-2026-01-01')?.label).toBe('Qwen 3.8 Max');
	});

	it('returns null for unknown models and bare specs', () => {
		expect(rateFor('qwen:qwen99-ultra')).toBeNull();
		expect(rateFor('no-colon')).toBeNull();
	});

	it("matches a Workers AI id whole, slashes and all", () => {
		// `@cf/vendor/model` is the one served id shape that carries slashes and an
		// `@` — the parse splits on the FIRST colon for exactly this reason, and a
		// split that got greedy would silently unprice every Cloudflare model.
		expect(rateFor('cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast')?.provider).toBe('cloudflare');
		expect(rateFor('cloudflare:@cf/zai-org/glm-5.2')?.label).toBe('Glm 5.2');
	});

	it('leaves a partner-served id unpriced — the catalog we expand is Cloudflare\'s own', () => {
		// A bare `vendor/model` runs on the partner's infrastructure under Cloudflare's
		// unified billing; the hosted picker excludes it and the card keeps it unpriced.
		expect(rateFor('cloudflare:deepseek/deepseek-v4-pro')).toBeNull();
	});
});

describe('normalizeModelSpec', () => {
	it('defaults the provider to anthropic', () => {
		expect(normalizeModelSpec('claude-opus-5')).toBe('anthropic:claude-opus-5');
		expect(normalizeModelSpec('qwen:qwen3.8-max')).toBe('qwen:qwen3.8-max');
	});
});

describe('listCostOfSteps — real card', () => {
	it('prices qwen3.8-max input+output at list', () => {
		// 1M in × $2/1M + 100k out × $6/1M = 2 + 0.6
		expect(listCostOfSteps('qwen:qwen3.8-max', [{ inputTokens: 1_000_000, outputTokens: 100_000 }])).toBe('2.6');
	});

	it('bills qwen3.8-max cache reads at the cache-read rate, not input rate', () => {
		// 1M input of which 800k cached: 200k × $2/1M + 800k × $0.25/1M = 0.4 + 0.2
		expect(
			listCostOfSteps('qwen:qwen3.8-max', [{ inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 800_000 }]),
		).toBe('0.6');
	});

	it('bills claude-opus-5 cache writes at 1.25× input', () => {
		// 50k plain × $5/1M + 50k write × $6.25/1M + 10k out × $25/1M = 0.25 + 0.3125 + 0.25
		expect(
			listCostOfSteps('anthropic:claude-opus-5', [
				{ inputTokens: 100_000, outputTokens: 10_000, cacheWriteTokens: 50_000 },
			]),
		).toBe('0.8125');
	});

	it('bills cache slices at the input rate when the card has no cache rate', () => {
		// The Workers AI Llama 3.1 row publishes no cache_read rate: a cached slice must cost
		// exactly what a plain slice costs — a discount is never invented.
		const plain = listCostOfSteps('cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8', [{ inputTokens: 1_000_000, outputTokens: 0 }]);
		const cached = listCostOfSteps('cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8', [
			{ inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 500_000 },
		]);
		expect(cached).toBe(plain);
	});

	it('sums steps exactly like separate calls', () => {
		const steps = [
			{ inputTokens: 123_456, outputTokens: 7_890 },
			{ inputTokens: 500_000, outputTokens: 0, cachedInputTokens: 400_000 },
		];
		const together = listCostOfSteps('anthropic:claude-sonnet-5', steps);
		const apart = steps.map((s) => listCostOfSteps('anthropic:claude-sonnet-5', [s])!);
		// Exact: the same decimal fold the function uses, compared as the canonical string.
		expect(together).toBe(apart.reduce((acc, c) => addDecimal(acc, c), '0'));
	});

	it('prices a Workers AI turn at Cloudflare list', () => {
		// @cf/meta/llama-3.3-70b-instruct-fp8-fast: $0.293/1M in, $2.253/1M out.
		// 1M in + 100k out = 0.293 + 0.2253.
		expect(
			listCostOfSteps('cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast', [
				{ inputTokens: 1_000_000, outputTokens: 100_000 },
			]),
		).toBe('0.5183');
	});

	it('returns null for unpriced models — never a guessed $0', () => {
		expect(listCostOfSteps('ollama:qwen3-coder', [{ inputTokens: 1000, outputTokens: 10 }])).toBeNull();
	});
});

describe('listCostOf — legacy totals fallback', () => {
	it('equals the single-pseudo-step price', () => {
		expect(listCostOf('qwen:qwen3.8-max', 1_000_000, 100_000)).toBe(
			listCostOfSteps('qwen:qwen3.8-max', [{ inputTokens: 1_000_000, outputTokens: 100_000 }]),
		);
	});
});

describe('listCostOfUnits (#3321)', () => {
	it('prices audio bytes as an estimated duration, rounded once, and leaves an unknown model unpriced', () => {
		// 16 000 B/s at $7.5 per 1M seconds: one minute of 128 kb/s audio is $0.00045, Cloudflare's per-minute list price.
		expect(listCostOfUnits('cloudflare:@cf/openai/whisper', 'audio-byte', 960_000)).toBe('0.00045');
		expect(listCostOfUnits('cloudflare:@cf/openai/whisper-large-v3-turbo', 'audio-byte', 960_000)).toBe('0.00051');
		// A 10 KB clip is 0.625 s, $0.0000046875: half-up at 6 dp.
		expect(listCostOfUnits('cloudflare:@cf/openai/whisper', 'audio-byte', 10_000)).toBe('0.000005');
		expect(listCostOfUnits('cloudflare:@cf/openai/whisper', 'audio-byte', 0)).toBe('0');
		// Exact id, not prefix: a sibling the card does not list is unpriced, never priced as whisper.
		expect(listCostOfUnits('cloudflare:@cf/openai/whisper-tiny-en', 'audio-byte', 960_000)).toBeNull();
		expect(listCostOfUnits('cloudflare:@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'audio-byte', 960_000)).toBeNull();
		expect(() => listCostOfUnits('cloudflare:@cf/openai/whisper', 'audio-byte', 1.5)).toThrow(RangeError);
	});

	it('prices text bytes as estimated tokens at the stated basis, and leaves another unit or model unpriced (D-101)', () => {
		// 4 bytes a token at $0.0118 per 1M tokens: the 4 GB daily budget is about $12, as D-101 says.
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 4_000_000_000)).toBe('11.8');
		// One full call of 100 texts of 2 000 bytes is 50 000 tokens, $0.00059.
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 200_000)).toBe('0.00059');
		// 2 000 bytes is 500 tokens, $0.0000059: half-up at 6 dp.
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 2_000)).toBe('0.000006');
		// 169 bytes is $0.000000498..., too small to reach 6 dp: half-up makes it 0, as for audio; 170 bytes reach it.
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 169)).toBe('0');
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 170)).toBe('0.000001');
		expect(listCostOfUnits('cloudflare:@cf/openai/whisper', 'audio-byte', 1)).toBe('0');
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 0)).toBe('0');
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'audio-byte', 2_000)).toBeNull();
		expect(listCostOfUnits('cloudflare:@cf/openai/whisper', 'text-byte', 2_000)).toBeNull();
		expect(listCostOfUnits('cloudflare:@cf/baai/bge-large-en-v1.5', 'text-byte', 2_000)).toBeNull();
	});
});

describe('listCostCarried (D-101, D-88)', () => {
  const bge = UNIT_RATE_CARD.find((rate) => rate.modelId === '@cf/baai/bge-m3')!;
  /** Price `calls` lines of `bytes` each, carrying from one to the next; answers their prices summed and the carry left. */
  const run = (calls: number, bytes: number, carried?: UnitCostCarry) => {
    let sum = '0';
    for (let i = 0; i < calls; i += 1) {
      const priced = listCostCarried(bge, bytes, carried);
      sum = addDecimal(sum, priced.line.listUsd);
      carried = priced.carried;
    }
    return { sum, carried: carried! };
  };

  it('sums many small lines to what their bytes cost together, where each priced alone is 0', () => {
    // 50 bytes is 12.5 tokens, $0.0000001475: half-up on its own makes it 0.
    expect(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 50)).toBe('0');
    // 10 000 calls of 50 bytes are 500 000 bytes, $0.001475 exactly.
    const { sum, carried } = run(10_000, 50);
    expect(sum).toBe(listCostOfUnits('cloudflare:@cf/baai/bge-m3', 'text-byte', 500_000));
    expect(sum).toBe('0.001475');
    expect(carried.remainder).toBe('0');
    // 1 000 calls are $0.0001475: the lines charge 0.000147, and the half they carry is the next line's.
    const part = run(1_000, 50);
    expect(part.sum).toBe('0.000147');
    expect(listCostCarried(bge, 0, part.carried).line.listUsd).toBe('0');
    expect(run(4, 50, part.carried).sum).toBe('0.000001');
  });

  it('charges whole millionths rounded down and carries the rest, a large line included', () => {
    // 3 276 800 bytes is 819 200 tokens at $0.0118 per 1M: $0.00966656.
    const first = listCostCarried(bge, 3_276_800, undefined);
    expect(first.line.listUsd).toBe('0.009666');
    expect(listCostCarried(bge, 3_276_800, first.carried).line.listUsd).toBe('0.009667');
    expect(() => listCostCarried(bge, -1, undefined)).toThrow(RangeError);
  });

  it('takes a line back, so a call priced and never made charges nothing to the lines after it', () => {
    const before = run(3, 50).carried;
    const taken = listCostCarried(bge, 300, before);
    expect(taken.line.listUsd).toBe('0.000001');
    const back = uncarriedListCost(taken.line, taken.carried);
    expect(back).toEqual(before);
    // A line priced after the one taken back still counts toward the carry, whichever order they settle in.
    const a = listCostCarried(bge, 50, before);
    const b = listCostCarried(bge, 50, a.carried);
    const afterA = uncarriedListCost(a.line, b.carried);
    expect(run(1, 50, afterA).carried).toEqual(run(2, 50, before).carried);
  });

  it('rescales a carry kept under another basis, rounding toward zero', () => {
    const carried = { remainder: '3000000', per: '8000000' };
    expect(listCostCarried(bge, 0, carried).carried).toEqual({ remainder: '1500000', per: '4000000' });
  });
});
