#!/usr/bin/env node
/**
 * Unit rate-card generator (#3321, D-101) — the models billed by something other than the tokens
 * they report.
 *
 * Regenerates `src/unit-rate-card.generated.ts`, then re-emits the model catalog over it. Separate
 * from `update-rate-card.mjs` on purpose: that script rewrites the whole token card from two live
 * catalogs, so a unit-rate change made through it would carry whatever the token catalogs moved
 * that day into the same billing diff. Each card is regenerated, and reviewed, on its own; the
 * catalog joins the token card as checked in (Node 22.18 or later, which reads the generated .ts
 * as is).
 *
 * Speech-to-text (`audio-byte`). Workers AI bills it per minute of input audio, and not every
 * model reports the duration it billed (`@cf/openai/whisper` reports none), so the host counts the
 * one thing it knows exactly — the bytes of audio it sent — and the price is an ESTIMATE of the
 * duration from those bytes at `AUDIO_BYTES_PER_SECOND`. Owner decision, 2026-11-27: charge on
 * bytes and estimate, rather than leave the calls unpriced.
 *
 * The audio basis is 128 kb/s, a common bitrate for compressed speech (MP3, browser Opus/WebM at
 * its higher settings). Uncompressed 16 kHz 16-bit mono PCM is 32 000 B/s, so a WAV upload prices
 * at about twice its real duration, and a 32 kb/s Opus clip at about a quarter of it.
 *
 * Embeddings (`text-byte`). Workers AI bills them per input token, and `@cf/baai/bge-m3` reports
 * no token count, so the model gate counts the UTF-8 bytes of the texts it sent and the price is
 * an ESTIMATE of the tokens at `TEXT_BYTES_PER_TOKEN` (D-101). The basis is 4 bytes a token, the
 * figure D-101's own arithmetic rests on (4 GB a day at the list price is about USD 12); the gate's
 * daily totals are reconciled against the provider's usage statistics, and the basis is adjusted
 * here when they diverge.
 *
 * Changing a basis reprices every later line and nothing already recorded: it is part of the
 * reviewed diff, like a rate.
 *
 * Every row is single-source and printed as such: verify against the provider's price page. The
 * speech rates come from LiteLLM (models.dev lists no Workers AI speech model). The embedding rate
 * comes from Cloudflare's own model record, the file its model page is built from, because neither
 * models.dev nor LiteLLM lists `@cf/baai/bge-m3`. Matched by EXACT id, not prefix:
 * `@cf/openai/whisper` is a prefix of `@cf/openai/whisper-tiny-en`, which this card does not price.
 *
 * Run manually (`pnpm --filter @substrat-run/model-providers update-unit-rate-card`), never in CI
 * and never at runtime. Env overrides for an offline run: LITELLM_JSON = a file path,
 * CLOUDFLARE_MODELS_DIR = a directory holding the model records as `<name>.json`.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { allowlistModels, catalogFromAllowlist, writeModelCatalog } from './model-catalog.mjs';

const LITELLM_URL =
	'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const CLOUDFLARE_MODELS_URL =
	'https://raw.githubusercontent.com/cloudflare/cloudflare-docs/production/src/content/workers-ai-models';

const AUDIO_BYTES_PER_SECOND = 16_000;
const TEXT_BYTES_PER_TOKEN = 4;

/**
 * One row per model, by exact id. `litellm` names the LiteLLM key and the field read; `cloudflare`
 * names Cloudflare's model record and the price unit read from it.
 */
const SERVED_UNITS = [
	{ provider: 'cloudflare', id: '@cf/openai/whisper', label: 'Whisper', unit: 'audio-byte', litellm: { key: 'cloudflare/@cf/openai/whisper', per: 'input_cost_per_second' } },
	{ provider: 'cloudflare', id: '@cf/openai/whisper-large-v3-turbo', label: 'Whisper Large v3 Turbo', unit: 'audio-byte', litellm: { key: 'cloudflare/@cf/openai/whisper-large-v3-turbo', per: 'input_cost_per_second' } },
	{ provider: 'cloudflare', id: '@cf/baai/bge-m3', label: 'BGE M3', unit: 'text-byte', cloudflare: { record: 'bge-m3', per: 'per M input tokens' } },
];

/** A USD float as a decimal string, float noise washed out as the token card does. */
const dec = (n) => String(Number(Number(n).toPrecision(12)));

async function loadJson(url, localPath) {
	if (localPath) return JSON.parse(await readFile(localPath, 'utf8'));
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
	return res.json();
}

/** LiteLLM's per-second rate, as USD per 1M seconds; missing unless it carries a positive one. */
function fromLiteLlm(liteLlm, { key, per }) {
	const raw = liteLlm[key];
	const perSecond = raw?.[per];
	if (typeof perSecond !== 'number' || !(perSecond > 0)) return { missing: `LiteLLM '${key}' has no positive ${per}` };
	return { perMillion: dec(perSecond * 1e6), sources: [`litellm:${key}`, raw.source ?? null].filter(Boolean) };
}

/** Cloudflare's own price for a model, in USD per the unit its record names; missing unless it lists a positive one. */
async function fromCloudflare(id, { record, per }) {
	const dir = process.env.CLOUDFLARE_MODELS_DIR;
	const model = await loadJson(`${CLOUDFLARE_MODELS_URL}/${record}.json`, dir && join(dir, `${record}.json`));
	if (model?.name !== id) return { missing: `Cloudflare model record '${record}' names ${model?.name ?? 'no model'}` };
	const prices = model.properties?.find((p) => p?.property_id === 'price')?.value;
	const price = Array.isArray(prices) ? prices.find((p) => p?.unit === per && p?.currency === 'USD')?.price : undefined;
	if (typeof price !== 'number' || !(price > 0)) return { missing: `Cloudflare model record '${record}' has no positive USD price ${per}` };
	return {
		perMillion: dec(price),
		sources: [`cloudflare-docs:workers-ai-models/${record}.json`, `https://developers.cloudflare.com/workers-ai/models/${record}/`],
	};
}

const liteLlm = await loadJson(LITELLM_URL, process.env.LITELLM_JSON);
const rows = [];
const missing = [];
for (const u of SERVED_UNITS) {
	const name = `${u.provider}:${u.id}`;
	const priced = u.litellm ? fromLiteLlm(liteLlm, u.litellm) : await fromCloudflare(u.id, u.cloudflare);
	if (priced.missing) {
		missing.push(`${name}: ${priced.missing}`);
		continue;
	}
	console.warn(`note: ${name}: only in ${u.litellm ? 'LiteLLM' : "Cloudflare's model record"} — single-source, verify against the provider price page`);
	const head = { provider: u.provider, modelId: u.id, label: u.label, unit: u.unit };
	rows.push(
		u.unit === 'audio-byte'
			? { ...head, perMillionAudioSeconds: priced.perMillion, bytesPerSecond: AUDIO_BYTES_PER_SECOND, sources: priced.sources }
			: { ...head, perMillionInputTokens: priced.perMillion, bytesPerToken: TEXT_BYTES_PER_TOKEN, sources: priced.sources },
	);
}
if (missing.length) {
	console.error('\nMISSING RATES — a served model would bill nothing:');
	for (const m of missing) console.error(`  ✗ ${m}`);
	process.exit(1);
}

const generatedAt = new Date().toISOString().slice(0, 10);
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..');
// Joined before anything is written, so a refused join leaves both files as they were.
const allowlist = allowlistModels(JSON.parse(await readFile(join(srcDir, 'model-catalog.allowlist.json'), 'utf8')));
const { RATE_CARD } = await import('../src/rate-card.generated.ts');
const joined = catalogFromAllowlist(allowlist, RATE_CARD, rows);
await writeFile(
	join(srcDir, 'src', 'unit-rate-card.generated.ts'),
	`/**
 * GENERATED by scripts/update-unit-rate-card.mjs from LiteLLM model_prices_and_context_window.json and Cloudflare's model records — DO NOT EDIT.
 *
 * Regenerate: pnpm --filter @substrat-run/model-providers update-unit-rate-card
 * (review the diff — like rate-card.generated.ts, this file is a billing checkpoint).
 *
 * The models billed by something other than the tokens they report (#3321, D-101), by exact id,
 * each single-source. Speech-to-text: USD list price per 1M seconds of audio, charged on the bytes
 * the host sent at \`bytesPerSecond\`. Embeddings: USD list price per 1M input tokens, charged on the
 * UTF-8 bytes of text the model gate sent at \`bytesPerToken\`. Each basis is an ESTIMATE, stated
 * beside the rate.
 */
import type { UnitRate } from './pricing.js';

export const UNIT_RATE_CARD_GENERATED_AT = '${generatedAt}';

export const UNIT_RATE_CARD: readonly UnitRate[] = ${JSON.stringify(rows, null, '\t')};
`,
);
await writeModelCatalog(srcDir, joined);
console.log(`wrote unit rate card (${rows.length} models) and model catalog (${joined.catalog.length} models), generated ${generatedAt}`);
