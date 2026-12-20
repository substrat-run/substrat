import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EMBED_MODEL_ID_MAX } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { allowlistModels, catalogFromAllowlist } from '../scripts/model-catalog.mjs';
import { DEFAULT_EMBEDDING_MODEL, MODEL_CATALOG } from '../src/model-catalog.generated.ts';
import { RATE_CARD } from '../src/rate-card.generated.ts';
import { UNIT_RATE_CARD } from '../src/unit-rate-card.generated.ts';

const file = JSON.parse(readFileSync(fileURLToPath(new URL('../model-catalog.allowlist.json', import.meta.url)), 'utf8'));
const models = allowlistModels(file);

const BGE_M3 = 'cloudflare:@cf/baai/bge-m3';
const OLD = 'cloudflare:@cf/baai/bge-old';
const OLDER = 'cloudflare:@cf/baai/bge-older';
const bge = models.find((entry) => entry.id === BGE_M3);
const { default: _isDefault, ...plainBge } = bge;
const bgeRate = UNIT_RATE_CARD.find((row) => `${row.provider}:${row.modelId}` === BGE_M3);
/** The unit card plus two retired BGE rows, so a replaced row has a price to join. */
const unitRows = [
	...UNIT_RATE_CARD,
	{ ...bgeRate, modelId: '@cf/baai/bge-old', label: 'BGE Old' },
	{ ...bgeRate, modelId: '@cf/baai/bge-older', label: 'BGE Older' },
];
/** A replaced embedding row, 90 days of notice from 2026-12-12. */
const replaced = (over = {}) => ({
	...plainBge,
	id: OLD,
	status: 'replaced',
	replaced: '2026-12-12',
	sunset: '2027-03-12',
	replacedBy: BGE_M3,
	...over,
});
const emit = (list, rows = RATE_CARD, units = unitRows) => catalogFromAllowlist(list, rows, units);
/** The allow-list with `entry` in place of the row of the same id, or added. */
const withEntry = (entry) => [...models.filter((other) => other.id !== entry.id), entry];

it('generates the reviewed catalog and its default deterministically from exact priced card rows', () => {
	const emitted = catalogFromAllowlist(models, RATE_CARD, UNIT_RATE_CARD);
	expect(emitted).toEqual({ catalog: MODEL_CATALOG, defaultEmbeddingModel: DEFAULT_EMBEDDING_MODEL });
	expect(DEFAULT_EMBEDDING_MODEL).toBe(BGE_M3);
	expect(catalogFromAllowlist(models, RATE_CARD, UNIT_RATE_CARD)).toEqual(emitted);
	expect(() => emit([...models, { id: 'cloudflare:missing', purpose: 'chat', status: 'active', servedBy: 'Cloudflare Workers AI' }]))
		.toThrow(/no exact rate-card entry/);
});

it('reads the allow-list file as a comment and a list of models, nothing else', () => {
	expect(file.$comment.join(' ')).toMatch(/sunset.*reviewed billing-contract change.*never shortened/);
	expect(() => allowlistModels({ ...file, extra: true })).toThrow(/allow-list file/);
	expect(() => allowlistModels({ $comment: file.$comment })).toThrow(/allow-list file/);
	expect(() => allowlistModels(models)).toThrow(/allow-list file/);
});

describe('the default embedding model', () => {
	it('is exactly one active embedding row', () => {
		expect(() => emit(withEntry(plainBge))).toThrow(/exactly one default embedding model/);
		expect(() => emit([...models, { ...plainBge, id: OLD, default: true }])).toThrow(/exactly one default embedding model/);
		expect(() => emit([...withEntry(plainBge), replaced({ default: true })])).toThrow(/default embedding model must be active/);
		expect(() => emit(withEntry({ ...bge, default: false }))).toThrow(/default is true on the default row, and absent on every other/);
	});
});

describe('the price joined to an embedding row', () => {
	it('joins the unit card by text bytes, or the token card by input tokens, as the row says', () => {
		const { catalog } = emit(models);
		expect(catalog.find((entry) => entry.id === BGE_M3)).toMatchObject({
			pricedBy: 'text-byte',
			unitRateCardIndex: unitRows.indexOf(bgeRate),
		});
		const embedRow = {
			provider: 'mistral',
			idPrefix: 'mistral-embed',
			label: 'Mistral Embed',
			contextTokens: 8000,
			tiers: [{ upToInputTokens: null, inputPer1M: '0.1', outputPer1M: null, cacheReadPer1M: null, cacheWritePer1M: null }],
			sources: ['models.dev:mistral/mistral-embed'],
		};
		const mistral = { id: 'mistral:mistral-embed', purpose: 'embeddings', status: 'active', servedBy: 'Mistral AI', pricedBy: 'tokens', dimensions: 1024, jurisdictions: ['eu'] };
		const tokenRows = [...RATE_CARD, embedRow];
		expect(emit([...models, mistral], tokenRows).catalog.at(-1)).toEqual({
			id: 'mistral:mistral-embed',
			label: 'Mistral Embed',
			purpose: 'embeddings',
			status: 'active',
			servedBy: 'Mistral AI',
			pricedBy: 'tokens',
			rateCardIndex: tokenRows.length - 1,
			dimensions: 1024,
			jurisdictions: ['eu'],
		});
		expect(() => emit([...models, mistral])).toThrow(/no exact rate-card entry/);
		const unpriced = { ...embedRow, tiers: [{ ...embedRow.tiers[0], inputPer1M: null }] };
		expect(() => emit([...models, mistral], [...RATE_CARD, unpriced])).toThrow(/no input price/);
	});

	it('refuses a row that does not say how it is priced, or names a price the card does not hold', () => {
		for (const [why, entry, refusal] of [
			['no pricedBy', { ...bge, pricedBy: undefined }, /pricedBy/],
			['an unknown basis', { ...bge, pricedBy: 'requests' }, /pricedBy/],
			['no unit-card row', { ...plainBge, id: 'cloudflare:@cf/baai/bge-large-en-v1.5' }, /no text-byte unit-rate-card entry/],
			['priced by audio bytes', { ...plainBge, id: 'cloudflare:@cf/openai/whisper' }, /no text-byte unit-rate-card entry/],
		]) {
			expect(() => emit(withEntry(entry)), why).toThrow(refusal);
		}
	});
});

describe('a replaced embedding row (D-102)', () => {
	it('is emitted with the day it was replaced, its sunset and its replacement', () => {
		expect(emit([...models, replaced()]).catalog.at(-1)).toEqual({
			id: OLD,
			label: 'BGE Old',
			purpose: 'embeddings',
			status: 'replaced',
			servedBy: 'Cloudflare Workers AI',
			pricedBy: 'text-byte',
			unitRateCardIndex: unitRows.length - 2,
			dimensions: 1024,
			jurisdictions: ['global'],
			replaced: '2026-12-12',
			sunset: '2027-03-12',
			replacedBy: BGE_M3,
		});
	});

	it('gives 90 days of notice, unless the provider withdraws the model sooner and the row names the source', () => {
		expect(() => emit([...models, replaced({ sunset: '2027-03-11' })])).toThrow(/90 days/);
		const withdrawn = replaced({ sunset: '2027-01-15', providerSunset: { source: 'https://developers.cloudflare.com/workers-ai/changelog/' } });
		expect(emit([...models, withdrawn]).catalog.at(-1)).toMatchObject({ sunset: '2027-01-15' });
		expect(() => emit([...models, { ...withdrawn, providerSunset: { source: '' } }])).toThrow(/providerSunset/);
		expect(() => emit([...models, { ...withdrawn, providerSunset: { source: 'x', note: 'y' } }])).toThrow(/providerSunset/);
		expect(() => emit([...models, { ...withdrawn, sunset: '2026-12-11' }])).toThrow(/before the day it was replaced/);
	});

	it('names real days', () => {
		for (const [why, over] of [
			['no replaced day', { replaced: undefined }],
			['no sunset', { sunset: undefined }],
			['30 February', { sunset: '2027-02-30', providerSunset: { source: 'x' } }],
			['month 13', { replaced: '2026-13-01' }],
			['not a day', { sunset: 'soon' }],
		]) {
			expect(() => emit([...models, replaced(over)]), why).toThrow(/YYYY-MM-DD/);
		}
	});

	it('is replaced by an active embedding row: no chat model, no unknown id, no self-reference, chain or cycle', () => {
		const older = replaced({ id: OLDER, replacedBy: OLD });
		for (const [why, list] of [
			['a chat model', [...models, replaced({ replacedBy: 'anthropic:claude-opus-5' })]],
			['an unknown id', [...models, replaced({ replacedBy: 'cloudflare:@cf/baai/bge-next' })]],
			['itself', [...models, replaced({ replacedBy: OLD })]],
			['a chain through a replaced row', [...models, replaced(), older]],
			['a cycle', [...models, replaced({ replacedBy: OLDER }), older]],
		]) {
			expect(() => emit(list), why).toThrow(/replacedBy must name an active embedding model/);
		}
	});
});

describe('the allow-list row', () => {
	it('refuses a key its purpose and status do not take', () => {
		const opus = models.find((entry) => entry.id === 'anthropic:claude-opus-5');
		for (const [why, entry] of [
			['jurisdictions on a chat row', { ...opus, jurisdictions: ['global'] }],
			['default on a chat row', { ...opus, default: true }],
			['a sunset on an active embedding row', { ...bge, sunset: '2027-03-12' }],
			['replacedBy on an active embedding row', { ...bge, replacedBy: OLD }],
			['a misspelt key', { ...bge, dimension: 1024 }],
		]) {
			expect(() => emit(withEntry(entry)), why).toThrow(/does not take/);
		}
	});

	it('names an embedding model by an id a request can name: provider:model, at most EMBED_MODEL_ID_MAX characters', () => {
		const named = (id) => {
			const [provider, modelId] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
			return emit([...models, { ...plainBge, id }], RATE_CARD, [...unitRows, { ...bgeRate, provider, modelId }]);
		};
		const longest = `cloudflare:${'x'.repeat(EMBED_MODEL_ID_MAX - 'cloudflare:'.length)}`;
		expect(named(longest).catalog.at(-1)).toMatchObject({ id: longest });
		for (const id of [`${longest}x`, 'Cloudflare:@cf/baai/bge-x', 'cloudflare:@cf/baai/bge x', '9cf:bge-x']) {
			expect(() => named(id), id).toThrow(/catalog id a request can name/);
		}
	});

	it('refuses an embedding row that says less than D-102 and K-84 ask', () => {
		for (const [why, entry, refusal] of [
			['no dimensions', { ...bge, dimensions: undefined }, /dimensions/],
			['no jurisdiction', { ...bge, jurisdictions: [] }, /jurisdictions/],
			['an unknown jurisdiction', { ...bge, jurisdictions: ['mars'] }, /jurisdictions/],
			['a chat status', { ...bge, status: 'deprecated' }, /invalid model catalog allow-list entry/],
			['no purpose', { ...bge, purpose: undefined }, /invalid model catalog allow-list entry/],
		]) {
			expect(() => emit(withEntry(entry)), why).toThrow(refusal);
		}
	});
});
