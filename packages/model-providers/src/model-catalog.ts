/**
 * The reviewed, priced models the platform offers: chat models a hosted vertical may newly select,
 * and embedding models the model gate answers with (D-102).
 */
import type { EmbedRefusalCode, Jurisdiction } from '@substrat-run/contracts';
import { DEFAULT_EMBEDDING_MODEL, MODEL_CATALOG } from './model-catalog.generated.js';
import { RATE_CARD } from './rate-card.generated.js';
import type { ModelRate, TextUnitRate, UnitRate } from './pricing.js';
import { UNIT_RATE_CARD } from './unit-rate-card.generated.js';

interface CatalogRow {
	/** The catalog id: the provider's name, a colon, and the provider's own model id. */
	readonly id: string;
	readonly label: string;
	readonly servedBy: string;
}

/** A chat model, priced by the tokens it reports. */
export interface ChatCatalogEntry extends CatalogRow {
	readonly purpose: 'chat';
	/** `deprecated`: kept for a setting that already holds it, never newly selectable. */
	readonly status: 'active' | 'deprecated';
	/** Index into the token rate card emitted beside it. */
	readonly rateCardIndex: number;
}

interface EmbeddingRow extends CatalogRow {
	readonly purpose: 'embeddings';
	/** The length of every vector the model answers. */
	readonly dimensions: number;
	/** Where a scope may be for its texts to be sent to this model (K-84). */
	readonly jurisdictions: readonly Jurisdiction[];
}

/**
 * How an embedding model is priced. `text-byte`: it reports no tokens, so the model gate counts the
 * bytes of text it sent and prices them from the unit rate card (D-101). `tokens`: it reports its
 * input tokens, priced from the token rate card; a call to it that reports no usage the gate must
 * price from its bytes at the row's bytes-per-token basis, or refuse, and never record unpriced.
 */
type EmbeddingPricing =
	| { readonly pricedBy: 'text-byte'; /** Index into the unit rate card. */ readonly unitRateCardIndex: number }
	| { readonly pricedBy: 'tokens'; /** Index into the token rate card. */ readonly rateCardIndex: number };

/**
 * A replaced model answers a call that names it until its sunset, a UTC day at least 90 days after
 * the day it was `replaced` and never moved earlier, unless the provider withdraws it sooner (D-102).
 * It was replaced by an active model.
 */
type EmbeddingStatus =
	| { readonly status: 'active' }
	| { readonly status: 'replaced'; readonly replaced: string; readonly sunset: string; readonly replacedBy: string };

/** An embedding model the model gate answers with (D-102). */
export type EmbeddingCatalogEntry = EmbeddingRow & EmbeddingPricing & EmbeddingStatus;

export type ModelCatalogEntry = ChatCatalogEntry | EmbeddingCatalogEntry;

export interface PricedModelCatalogEntry extends ChatCatalogEntry {
	readonly rate: ModelRate;
}

export { DEFAULT_EMBEDDING_MODEL };

/** The chat models a chat setting may hold, with their rates: the dashboard's picker. */
export function pricedModelCatalog(): PricedModelCatalogEntry[] {
	return MODEL_CATALOG.filter((entry): entry is ChatCatalogEntry => entry.purpose === 'chat').map((entry) => ({
		...entry,
		rate: RATE_CARD[entry.rateCardIndex]!,
	}));
}

/** What a model setting's model is for (D-102). */
export type ModelPurpose = ModelCatalogEntry['purpose'];

/**
 * Whether a team's choice for a setting of `purpose` may newly take `id`: an active catalog model of
 * that purpose. A replaced embedding model still answers a call that names it until its sunset, but
 * no setting newly takes it, as no setting newly takes a deprecated chat model.
 */
export function selectableModel(id: string, purpose: ModelPurpose): boolean {
	return selectableModelIn(MODEL_CATALOG, id, purpose);
}

/** `selectableModel` over a given catalog. Not exported from the package. */
export function selectableModelIn(catalog: readonly ModelCatalogEntry[], id: string, purpose: ModelPurpose): boolean {
	return catalog.some((entry) => entry.purpose === purpose && entry.id === id && entry.status === 'active');
}

/** The ids a team's choice for a setting of `purpose` may newly take, in catalog order. */
export function selectableModelIds(purpose: ModelPurpose): string[] {
	return MODEL_CATALOG.filter((entry) => entry.purpose === purpose && entry.status === 'active').map((entry) => entry.id);
}

/**
 * Whether an app's declared default for a setting of `purpose` may name `id` at `now` (ms since the
 * epoch): a model the catalog lists for that purpose (D-102). The catalog lists a deprecated chat model,
 * and a replaced embedding model until the UTC day of its sunset, when a call naming it is refused, so
 * a declared default may name either until then. A team's new choice is held to `selectableModel`.
 */
export function listedModel(id: string, purpose: ModelPurpose, now: number): boolean {
	return listedModelIn(MODEL_CATALOG, id, purpose, now);
}

/** `listedModel` over a given catalog. Not exported from the package. */
export function listedModelIn(catalog: readonly ModelCatalogEntry[], id: string, purpose: ModelPurpose, now: number): boolean {
	const entry = catalog.find((row) => row.purpose === purpose && row.id === id);
	if (!entry) return false;
	return entry.purpose === 'chat' || entry.status === 'active' || new Date(now).toISOString().slice(0, 10) < entry.sunset;
}

/** The rate an embedding model's calls are priced at, as its row names it. */
export type EmbeddingPrice =
	| { readonly pricedBy: 'text-byte'; readonly rate: TextUnitRate }
	| { readonly pricedBy: 'tokens'; readonly rate: ModelRate };

/** Which embedding model answers a call and at what price, or why none does. */
export type EmbeddingModelChoice =
	| { readonly ok: true; readonly model: EmbeddingCatalogEntry; readonly price: EmbeddingPrice }
	| { readonly ok: false; readonly code: Extract<EmbedRefusalCode, 'unknown-model'>; readonly detail: string }
	| { readonly ok: false; readonly code: Extract<EmbedRefusalCode, 'model-sunset'>; readonly detail: string; readonly replacedBy: string };

/** Whether a model serves a scope's jurisdiction, or the detail the app can show (K-84). */
export type JurisdictionServed =
	| { readonly ok: true }
	| { readonly ok: false; readonly code: Extract<EmbedRefusalCode, 'jurisdiction'>; readonly detail: string };

/** The catalog and the two cards its rows index; the generated ones outside tests. */
export interface CatalogTables {
	readonly catalog: readonly ModelCatalogEntry[];
	readonly rateCard: readonly ModelRate[];
	readonly unitRateCard: readonly UnitRate[];
}

const GENERATED: CatalogTables = { catalog: MODEL_CATALOG, rateCard: RATE_CARD, unitRateCard: UNIT_RATE_CARD };

/**
 * The embedding model that answers a call naming `id` (or none: the platform's default) at `now`
 * (ms since the epoch), with the rate its calls are priced at. Refused: a model the catalog does not
 * offer for embeddings, and a replaced one from the UTC day of its sunset on. Never answers with an
 * unpriced model, since the ledger counts an unpriced line as free (D-88): a row whose rate the card
 * does not hold throws. For a `tokens` row, a call that reports no usage is priced by the gate from
 * its bytes at the row's bytes-per-token basis, or refused; it is never recorded unpriced.
 */
export function embeddingModel(id: string | null | undefined, now: number): EmbeddingModelChoice {
	return embeddingModelIn(GENERATED, id, now);
}

/** Whether `model` serves a scope in `jurisdiction`, and if not, the detail the app can show (K-84). */
export function servesJurisdiction(model: EmbeddingCatalogEntry, jurisdiction: Jurisdiction): JurisdictionServed {
	return servesJurisdictionIn(GENERATED.catalog, model, jurisdiction);
}

/** `embeddingModel` over given tables. Not exported from the package. */
export function embeddingModelIn(tables: CatalogTables, id: string | null | undefined, now: number): EmbeddingModelChoice {
	const named = id ?? DEFAULT_EMBEDDING_MODEL;
	const model = tables.catalog.find((entry): entry is EmbeddingCatalogEntry => entry.purpose === 'embeddings' && entry.id === named);
	if (!model) return { ok: false, code: 'unknown-model', detail: `${named} is not an embedding model the platform offers` };
	const day = new Date(now).toISOString().slice(0, 10);
	if (model.status === 'replaced' && day >= model.sunset) {
		return {
			ok: false,
			code: 'model-sunset',
			detail: `${named} was replaced by ${model.replacedBy}, and its sunset was ${model.sunset}`,
			replacedBy: model.replacedBy,
		};
	}
	return { ok: true, model, price: priceOf(tables, model) };
}

function priceOf(tables: CatalogTables, model: EmbeddingCatalogEntry): EmbeddingPrice {
	if (model.pricedBy === 'text-byte') {
		const rate = tables.unitRateCard[model.unitRateCardIndex];
		if (rate?.unit === 'text-byte' && `${rate.provider}:${rate.modelId}` === model.id) return { pricedBy: 'text-byte', rate };
	} else {
		const rate = tables.rateCard[model.rateCardIndex];
		if (rate && `${rate.provider}:${rate.idPrefix}` === model.id) return { pricedBy: 'tokens', rate };
	}
	throw new Error(`${model.id} has no ${model.pricedBy} rate on the card its catalog row names`);
}

/** `servesJurisdiction` over a given catalog. Not exported from the package. */
export function servesJurisdictionIn(
	catalog: readonly ModelCatalogEntry[],
	model: EmbeddingCatalogEntry,
	jurisdiction: Jurisdiction,
): JurisdictionServed {
	if (model.jurisdictions.includes(jurisdiction)) return { ok: true };
	const served = catalog.some((entry) => entry.purpose === 'embeddings' && entry.status === 'active' && entry.jurisdictions.includes(jurisdiction));
	return {
		ok: false,
		code: 'jurisdiction',
		detail: served ? `${model.id} does not serve a scope in ${jurisdiction}` : `no embedding model the platform offers serves a scope in ${jurisdiction}`,
	};
}
