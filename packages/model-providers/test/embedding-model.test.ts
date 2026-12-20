/**
 * The embedding half of the model catalog (D-102, K-84): which model answers a call and at what
 * price, until when a replaced one still does, and which jurisdictions a row serves. Over the REAL
 * generated catalog and cards where they hold the case, so a regenerated catalog that drops the
 * default or its price fails here first.
 */
import { describe, expect, it } from 'vitest';
import {
	DEFAULT_EMBEDDING_MODEL,
	MODEL_CATALOG,
	RATE_CARD,
	UNIT_RATE_CARD,
	embeddingModel,
	listedModel,
	pricedModelCatalog,
	selectableModel,
	selectableModelIds,
	servesJurisdiction,
	type EmbeddingCatalogEntry,
	type TextUnitRate,
} from '../src/index.js';
import { embeddingModelIn, listedModelIn, selectableModelIn, servesJurisdictionIn, type CatalogTables } from '../src/model-catalog.js';

const BGE_M3 = 'cloudflare:@cf/baai/bge-m3';
const NOW = Date.UTC(2026, 11, 12, 12);
const bgeRate = UNIT_RATE_CARD.find((rate) => `${rate.provider}:${rate.modelId}` === BGE_M3) as TextUnitRate;
const bge = MODEL_CATALOG.find((entry) => entry.id === BGE_M3) as EmbeddingCatalogEntry;

/** The generated tables plus a replaced BGE row with its own unit-card row. */
const oldRate: TextUnitRate = { ...bgeRate, modelId: '@cf/baai/bge-old', label: 'BGE Old' };
const old: EmbeddingCatalogEntry = {
	id: 'cloudflare:@cf/baai/bge-old',
	label: 'BGE Old',
	purpose: 'embeddings',
	servedBy: 'Cloudflare Workers AI',
	pricedBy: 'text-byte',
	unitRateCardIndex: UNIT_RATE_CARD.length,
	dimensions: 1024,
	jurisdictions: ['global'],
	status: 'replaced',
	replaced: '2026-12-11',
	sunset: '2027-03-12',
	replacedBy: BGE_M3,
};
const tables: CatalogTables = {
	catalog: [...MODEL_CATALOG, old],
	rateCard: RATE_CARD,
	unitRateCard: [...UNIT_RATE_CARD, oldRate],
};

describe('embeddingModel', () => {
	it('answers with the platform default when the call names none, and with a named active model, priced', () => {
		for (const named of [undefined, null, BGE_M3]) {
			expect(embeddingModel(named, NOW), String(named)).toEqual({ ok: true, model: bge, price: { pricedBy: 'text-byte', rate: bgeRate } });
		}
		expect(DEFAULT_EMBEDDING_MODEL).toBe(BGE_M3);
	});

	it('refuses a model the catalog does not offer for embeddings, a chat model included', () => {
		for (const named of ['cloudflare:@cf/baai/bge-large-en-v1.5', 'anthropic:claude-opus-5']) {
			expect(embeddingModel(named, NOW), named).toMatchObject({ ok: false, code: 'unknown-model' });
		}
	});

	it('answers a replaced model until its sunset, a UTC day, and from then refuses it naming its replacement', () => {
		const before = Date.UTC(2027, 2, 11, 23, 59, 59, 999);
		expect(embeddingModelIn(tables, old.id, before)).toEqual({ ok: true, model: old, price: { pricedBy: 'text-byte', rate: oldRate } });
		for (const at of [Date.UTC(2027, 2, 12), Date.UTC(2027, 2, 13, 12)]) {
			expect(embeddingModelIn(tables, old.id, at), new Date(at).toISOString()).toEqual({
				ok: false,
				code: 'model-sunset',
				detail: `${old.id} was replaced by ${BGE_M3}, and its sunset was 2027-03-12`,
				replacedBy: BGE_M3,
			});
		}
	});

	it('never answers with a model whose rate the card does not hold, since an unpriced line bills nothing (D-88)', () => {
		for (const [why, unitRateCard] of [
			['no unit-card row', UNIT_RATE_CARD],
			['a row of another model', [...UNIT_RATE_CARD, bgeRate]],
			['an audio row', [...UNIT_RATE_CARD, UNIT_RATE_CARD.find((rate) => rate.unit === 'audio-byte')!]],
		] as const) {
			expect(() => embeddingModelIn({ ...tables, unitRateCard }, old.id, NOW), why).toThrow(/has no text-byte rate/);
		}
		const tokens: EmbeddingCatalogEntry = { ...bge, id: 'mistral:mistral-embed', pricedBy: 'tokens', rateCardIndex: 0 };
		expect(() => embeddingModelIn({ ...tables, catalog: [...MODEL_CATALOG, tokens] }, tokens.id, NOW)).toThrow(/has no tokens rate/);
	});
});

describe('servesJurisdiction', () => {
	it('serves a scope in a jurisdiction the row names', () => {
		expect(servesJurisdiction(bge, 'global')).toEqual({ ok: true });
	});

	it('refuses a scope in eu or us, which no row serves yet, and says so (K-84)', () => {
		for (const jurisdiction of ['eu', 'us'] as const) {
			expect(servesJurisdiction(bge, jurisdiction)).toEqual({
				ok: false,
				code: 'jurisdiction',
				detail: `no embedding model the platform offers serves a scope in ${jurisdiction}`,
			});
		}
	});

	it('names the model that does not serve a jurisdiction when another one does', () => {
		const eu: EmbeddingCatalogEntry = { ...bge, id: 'mistral:mistral-embed', label: 'Mistral Embed', servedBy: 'Mistral AI', jurisdictions: ['eu'] };
		expect(servesJurisdictionIn([...MODEL_CATALOG, eu], bge, 'eu')).toEqual({
			ok: false,
			code: 'jurisdiction',
			detail: `${BGE_M3} does not serve a scope in eu`,
		});
	});
});

describe('the catalog and the card hold the default embedding model', () => {
	it('lists bge-m3 for embeddings, prices its text bytes at a stated basis, and keeps it out of the chat picker', () => {
		expect(bge).toMatchObject({
			purpose: 'embeddings',
			status: 'active',
			pricedBy: 'text-byte',
			dimensions: 1024,
			jurisdictions: ['global'],
		});
		expect(bgeRate).toMatchObject({ unit: 'text-byte', perMillionInputTokens: '0.0118', bytesPerToken: 4 });
		// A chat setting offers and accepts chat models only (D-102).
		expect(selectableModel(BGE_M3, 'chat')).toBe(false);
		expect(pricedModelCatalog().map((entry) => entry.id)).not.toContain(BGE_M3);
		expect(pricedModelCatalog().every((entry) => entry.purpose === 'chat')).toBe(true);
	});
});

describe('a setting’s purpose decides which models it may newly take (D-102)', () => {
	const chatId = pricedModelCatalog()[0]!.id;

	it('holds an embedding model to embedding settings, and a chat model to chat settings', () => {
		expect(selectableModel(BGE_M3, 'chat')).toBe(false);
		expect(selectableModel(BGE_M3, 'embeddings')).toBe(true);
		expect(selectableModel(chatId, 'embeddings')).toBe(false);
		expect(selectableModel(chatId, 'chat')).toBe(true);
	});

	it('never offers an embedding model to a chat setting, or a chat model to an embedding one', () => {
		const chat = selectableModelIds('chat');
		const embeddings = selectableModelIds('embeddings');
		expect(chat).not.toContain(BGE_M3);
		expect(chat).toEqual(pricedModelCatalog().filter((entry) => entry.status === 'active').map((entry) => entry.id));
		expect(embeddings).toContain(BGE_M3);
		expect(embeddings.every((id) => MODEL_CATALOG.some((entry) => entry.id === id && entry.purpose === 'embeddings'))).toBe(true);
	});

	it('names nothing that is not in the catalog', () => {
		expect(selectableModel('cloudflare:@cf/unlisted/embedder', 'embeddings')).toBe(false);
	});
});

describe('a declared default names a model the catalog lists for its purpose, a team’s new choice an active one (D-102)', () => {
	const chat = pricedModelCatalog()[0]!;
	const deprecated = { ...chat, id: 'cloudflare:@cf/meta/llama-old', status: 'deprecated' as const };
	const catalog = [...MODEL_CATALOG, old, deprecated];
	const afterSunset = [Date.UTC(2027, 2, 12), Date.UTC(2027, 2, 13, 12)];

	it('lists an active model for its own purpose only', () => {
		expect(listedModel(BGE_M3, 'embeddings', NOW)).toBe(true);
		expect(listedModel(BGE_M3, 'chat', NOW)).toBe(false);
		expect(listedModel(chat.id, 'chat', NOW)).toBe(true);
		expect(listedModel(chat.id, 'embeddings', NOW)).toBe(false);
		expect(listedModel('cloudflare:@cf/unlisted/embedder', 'embeddings', NOW)).toBe(false);
	});

	it('lists a deprecated chat model for a declared default, which a team’s new choice never takes', () => {
		expect(listedModelIn(catalog, deprecated.id, 'chat', NOW)).toBe(true);
		expect(listedModelIn(catalog, deprecated.id, 'embeddings', NOW)).toBe(false);
		expect(selectableModelIn(catalog, deprecated.id, 'chat')).toBe(false);
	});

	it('lists a replaced embedding model for a declared default until the UTC day of its sunset, and a team’s new choice never takes it', () => {
		for (const at of [NOW, Date.UTC(2027, 2, 11, 23, 59, 59, 999)]) {
			expect(listedModelIn(catalog, old.id, 'embeddings', at), new Date(at).toISOString()).toBe(true);
			expect(selectableModelIn(catalog, old.id, 'embeddings')).toBe(false);
		}
		for (const at of afterSunset) {
			expect(listedModelIn(catalog, old.id, 'embeddings', at), new Date(at).toISOString()).toBe(false);
		}
		expect(listedModelIn(catalog, old.id, 'chat', NOW)).toBe(false);
	});

	it('lists an active model for a declared default whatever the day, and a team’s new choice takes it for its own purpose only', () => {
		expect(selectableModelIn(catalog, BGE_M3, 'embeddings')).toBe(true);
		expect(selectableModelIn(catalog, BGE_M3, 'chat')).toBe(false);
		for (const at of afterSunset) expect(listedModelIn(catalog, BGE_M3, 'embeddings', at)).toBe(true);
	});
});
