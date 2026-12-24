/**
 * #3322: the rate card's half of the gateway backstop. The reconciliation pass (control-plane-api)
 * records a `gateway-only` key-day in the ledger from what AI Gateway counted; this says which row
 * that is and what it costs at list, from OUR rate card (D-59), never the gateway's cost.
 *
 * Only Workers AI (`workers-ai` at the gateway, the platform's `cloudflare` row) is billed this way:
 * it is the transport a vertical holds as `env.AI` and spends on the platform's account. A call to
 * any other provider through a gateway is a key the platform's own services carry, and is only flagged.
 *
 * The gateway counts a day's tokens per key, not per call. A rate with more than one tier prices a
 * call by its own input size, which a day's sum does not tell, so such a line is recorded unpriced
 * (`listUsd: null`: counted, never billed as $0 or at a higher tier) rather than guessed.
 */
import { listCostOfSteps, normalizeModelSpec, rateFor } from '@substrat-run/model-providers';
import type { ModelBackstop } from '@substrat-run/control-plane-api';

/** The switch: `on` records the gap; anything else only files it. Set in no environment. */
export const modelUsageBackstopOn = (env: { MODEL_USAGE_BACKSTOP?: string }): boolean => env.MODEL_USAGE_BACKSTOP === 'on';

export const backstopPriceOf: ModelBackstop['priceOf'] = ({ provider, modelId, inputTokens, outputTokens }) => {
  if (provider !== 'workers-ai') return null;
  const model = normalizeModelSpec(`cloudflare:${modelId}`);
  const rate = rateFor(model);
  const listUsd = rate && rate.tiers.length === 1 ? listCostOfSteps(model, [{ inputTokens, outputTokens }]) : null;
  return { model, provider: 'cloudflare', listUsd };
};
