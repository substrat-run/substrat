/**
 * @substrat-run/model-providers — the model-provider seam (#1054).
 *
 * One `provider:model` grammar, one table of providers, one disclosure per row,
 * one generated rate card and the list-price math over it. Hosts differ only in
 * where credentials come from and how direct-provider packages get loaded, and
 * both of those are parameters. Cloudflare is one row.
 */
export { DEFAULT_PROVIDER, normalizeModelSpec, parseModelSpec, providerOf, type ModelSpec } from './spec.js';
export {
	PROVIDERS,
	credentialEnvVar,
	knownProviders,
	providerRow,
	ollamaLocation,
	qwenLocation,
	type CompatibleProvider,
	type DirectProvider,
	type HostingSpec,
	type ProviderSpec,
} from './providers.js';
export {
	ProviderError,
	createModel,
	credentialsFrom,
	providerSpec,
	type CreateModelOptions,
	type CredentialEnv,
	type DirectFactories,
	type DirectFactory,
	type ProviderCredentials,
	type ResolvedModel,
} from './resolve.js';
export { listModels } from './list-models.js';
export { hostOf, isLoopbackHost } from './host.js';
export {
	bindingGatewayFor,
	requestHeadersFor,
	type BindingGateway,
	type RequestExtrasInput,
	type WireAttribution,
} from './request.js';
export {
	hostingInfo,
	providerCatalog,
	type CatalogOptions,
	type HostingInfo,
	type ProviderCatalogEntry,
} from './catalog.js';
export { MODEL_PAIRS, pairFor, resolveAutoSpec, samplingFor, type ModelPair, type PairTier } from './model-pairs.js';
export {
	listCostOf,
	listCostOfSteps,
	listCostOfUnits,
	listRateOfUnits,
	rateFor,
	unitRateFor,
	type ModelRate,
	type RateTier,
	type StepTokens,
	type UnitRate,
} from './pricing.js';
export { DECISION_BYTES_PER_TOKEN, DECISION_MODELS, decisionModelFor, type DecisionModel } from './decision-models.js';
export { RATE_CARD, RATE_CARD_GENERATED_AT } from './rate-card.generated.js';
export { UNIT_RATE_CARD, UNIT_RATE_CARD_GENERATED_AT } from './unit-rate-card.generated.js';
export { MODEL_CATALOG } from './model-catalog.generated.js';
export { pricedModelCatalog, selectableModel, type ModelCatalogEntry, type PricedModelCatalogEntry } from './model-catalog.js';
export { errorFacts, explainProviderFailure, type ErrorFacts } from './provider-errors.js';
export { qwenCacheFetch, withQwenCacheMarkers } from './qwen-cache.js';
