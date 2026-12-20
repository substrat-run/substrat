import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EMBED_MODEL_ID_MAX, EMBED_MODEL_ID_PATTERN, jurisdiction } from '@substrat-run/contracts';

/** The notice a replaced embedding model gets before its sunset, unless its provider withdraws it sooner (D-102). */
const SUNSET_NOTICE_DAYS = 90;
const DAY_MS = 86_400_000;

const CHAT_KEYS = ['id', 'purpose', 'status', 'servedBy'];
const EMBEDDING_KEYS = ['id', 'purpose', 'status', 'servedBy', 'pricedBy', 'dimensions', 'jurisdictions', 'default'];
const REPLACED_KEYS = [...EMBEDDING_KEYS, 'replaced', 'sunset', 'replacedBy', 'providerSunset'];

/** The models of `model-catalog.allowlist.json`: a reviewer's comment and the list, nothing else. */
export function allowlistModels(file) {
	const keys = file && typeof file === 'object' && !Array.isArray(file) ? Object.keys(file) : [];
	if (!Array.isArray(file?.models) || keys.some((key) => key !== '$comment' && key !== 'models')) {
		throw new Error('the allow-list file is an object with a $comment and a models list, nothing else');
	}
	return file.models;
}

/**
 * Join the reviewed allow-list to exact rows of the two cards emitted beside it. A chat model is
 * priced by the tokens it reports, so it joins the token card. An embedding model names how it is
 * priced: by the bytes of text sent (`text-byte`, the unit card) when it reports no tokens (D-101),
 * or by the input tokens it reports (`tokens`, the token card). Each entry says what it is for, and
 * an embedding entry also its dimensions, the jurisdictions it serves (K-84) and, once replaced, the
 * day it was replaced, its sunset and the active model that replaced it (D-102). Exactly one active
 * embedding row is the default, the model that answers a call naming none.
 */
export function catalogFromAllowlist(allowlist, rows, unitRows) {
	const seen = new Set();
	const catalog = allowlist.map((entry) => {
		if (!entry || typeof entry.id !== 'string' || !entry.servedBy) throw new Error('invalid model catalog allow-list entry');
		if (seen.has(entry.id)) throw new Error(`duplicate model catalog id: ${entry.id}`);
		seen.add(entry.id);
		if (entry.purpose === 'chat') return chatEntry(entry, rows);
		if (entry.purpose === 'embeddings') return embeddingEntry(entry, rows, unitRows);
		throw new Error('invalid model catalog allow-list entry');
	});
	const active = new Set(catalog.filter((entry) => entry.purpose === 'embeddings' && entry.status === 'active').map((entry) => entry.id));
	for (const entry of catalog) {
		if (entry.status === 'replaced' && !active.has(entry.replacedBy)) {
			throw new Error(`${entry.id}: replacedBy must name an active embedding model in the catalog`);
		}
	}
	const defaults = allowlist.filter((entry) => entry.default === true);
	if (defaults.length !== 1) throw new Error(`the catalog names exactly one default embedding model, not ${defaults.length}`);
	const [defaultEntry] = defaults;
	if (defaultEntry.status !== 'active') throw new Error(`${defaultEntry.id}: the default embedding model must be active`);
	return { catalog, defaultEmbeddingModel: defaultEntry.id };
}

function refuseOtherKeys(entry, allowed) {
	const other = Object.keys(entry).find((key) => !allowed.includes(key));
	if (other !== undefined) throw new Error(`${entry.id}: a ${entry.purpose} row that is ${entry.status} does not take ${other}`);
}

/** The token card row for `id`, by exact id, that prices every tier's input. */
function tokenRateIndex(id, rows) {
	const index = rows.findIndex((row) => `${row.provider}:${row.idPrefix}` === id);
	if (index < 0) throw new Error(`model catalog id has no exact rate-card entry: ${id}`);
	if (!rows[index].tiers.length || rows[index].tiers.some((tier) => tier.inputPer1M == null)) {
		throw new Error(`model catalog id has no input price: ${id}`);
	}
	return index;
}

function chatEntry(entry, rows) {
	if (!['active', 'deprecated'].includes(entry.status)) throw new Error('invalid model catalog allow-list entry');
	refuseOtherKeys(entry, CHAT_KEYS);
	const rateCardIndex = tokenRateIndex(entry.id, rows);
	const rate = rows[rateCardIndex];
	if (rate.tiers.some((tier) => tier.outputPer1M == null)) throw new Error(`model catalog id has no complete price: ${entry.id}`);
	return { id: entry.id, label: rate.label, purpose: 'chat', status: entry.status, servedBy: entry.servedBy, rateCardIndex };
}

function embeddingEntry(entry, rows, unitRows) {
	if (!['active', 'replaced'].includes(entry.status)) throw new Error('invalid model catalog allow-list entry');
	refuseOtherKeys(entry, entry.status === 'active' ? EMBEDDING_KEYS : REPLACED_KEYS);
	if (entry.id.length > EMBED_MODEL_ID_MAX || !EMBED_MODEL_ID_PATTERN.test(entry.id)) {
		throw new Error(`${entry.id}: an embedding model has a catalog id a request can name, provider:model in at most ${EMBED_MODEL_ID_MAX} characters`);
	}
	if ('default' in entry && entry.default !== true) throw new Error(`${entry.id}: default is true on the default row, and absent on every other`);
	let price;
	if (entry.pricedBy === 'text-byte') {
		const unitRateCardIndex = unitRows.findIndex((row) => `${row.provider}:${row.modelId}` === entry.id && row.unit === 'text-byte');
		if (unitRateCardIndex < 0) throw new Error(`model catalog id has no text-byte unit-rate-card entry: ${entry.id}`);
		price = { label: unitRows[unitRateCardIndex].label, pricedBy: 'text-byte', unitRateCardIndex };
	} else if (entry.pricedBy === 'tokens') {
		const rateCardIndex = tokenRateIndex(entry.id, rows);
		price = { label: rows[rateCardIndex].label, pricedBy: 'tokens', rateCardIndex };
	} else {
		throw new Error(`${entry.id}: an embedding model names how it is priced, pricedBy text-byte or tokens`);
	}
	if (!Number.isInteger(entry.dimensions) || entry.dimensions <= 0) {
		throw new Error(`${entry.id}: an embedding model names its dimensions, a positive integer`);
	}
	if (
		!Array.isArray(entry.jurisdictions) ||
		!entry.jurisdictions.length ||
		entry.jurisdictions.some((named) => !jurisdiction.options.includes(named))
	) {
		throw new Error(`${entry.id}: an embedding model names the jurisdictions it serves, of ${jurisdiction.options.join(', ')}`);
	}
	const { label, ...priced } = price;
	const row = {
		id: entry.id,
		label,
		purpose: 'embeddings',
		status: entry.status,
		servedBy: entry.servedBy,
		...priced,
		dimensions: entry.dimensions,
		jurisdictions: [...entry.jurisdictions],
	};
	if (entry.status === 'active') return row;
	const replaced = dayOf(entry, 'replaced');
	const sunset = dayOf(entry, 'sunset');
	if (sunset < replaced) throw new Error(`${entry.id}: a sunset never falls before the day it was replaced`);
	if ('providerSunset' in entry) {
		const { providerSunset } = entry;
		const keys = providerSunset && typeof providerSunset === 'object' ? Object.keys(providerSunset) : [];
		if (keys.length !== 1 || typeof providerSunset.source !== 'string' || !providerSunset.source) {
			throw new Error(`${entry.id}: providerSunset names the source of the provider's withdrawal, and only that`);
		}
	} else if (sunset < replaced + SUNSET_NOTICE_DAYS * DAY_MS) {
		throw new Error(`${entry.id}: a sunset falls at least ${SUNSET_NOTICE_DAYS} days after the day the model was replaced`);
	}
	return { ...row, replaced: entry.replaced, sunset: entry.sunset, replacedBy: entry.replacedBy };
}

/** `entry[key]` as a UTC midnight in ms, refused unless a real calendar day written YYYY-MM-DD. */
function dayOf(entry, key) {
	const value = entry[key];
	const at = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
	if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value) {
		throw new Error(`${entry.id}: ${key} is a real day, YYYY-MM-DD`);
	}
	return at;
}

/**
 * Write the catalog and its default. Both card generators call this after writing their own card,
 * with the other card as checked in, so regenerating one card never drags the other's live sources
 * into its diff.
 */
export async function writeModelCatalog(srcDir, { catalog, defaultEmbeddingModel }) {
	await writeFile(
		join(srcDir, 'src', 'model-catalog.generated.ts'),
		`/**
 * GENERATED by scripts/model-catalog.mjs from model-catalog.allowlist.json, the rate card and the unit rate card — DO NOT EDIT.
 *
 * Re-emitted by update-rate-card and update-unit-rate-card, each after writing its card.
 */
import type { ModelCatalogEntry } from './model-catalog.js';

export const MODEL_CATALOG: readonly ModelCatalogEntry[] = ${JSON.stringify(catalog, null, '\t')};

/** The platform's default embedding model (D-102): what answers a call that names none. */
export const DEFAULT_EMBEDDING_MODEL: string = ${JSON.stringify(defaultEmbeddingModel)};
`,
	);
}
