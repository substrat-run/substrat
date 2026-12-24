import { describe, expect, it } from 'vitest';
import { backstopPriceOf, modelUsageBackstopOn } from '../src/model-backstop.js';

// #3322: what the gateway backstop bills a gateway-only key-day at.
describe('the gateway backstop’s price', () => {
  it('prices a Workers AI day from the rate card as the cloudflare row, and leaves every other provider unbilled', () => {
    expect(
      backstopPriceOf({ provider: 'workers-ai', modelId: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b', inputTokens: 1_000_000, outputTokens: 1_000_000 }),
    ).toEqual({ model: 'cloudflare:@cf/deepseek-ai/deepseek-r1-distill-qwen-32b', provider: 'cloudflare', listUsd: '5.378' });
    expect(backstopPriceOf({ provider: 'workers-ai', modelId: '@cf/nobody/unknown-model', inputTokens: 10, outputTokens: 10 })).toMatchObject({ listUsd: null });
    expect(backstopPriceOf({ provider: 'anthropic', modelId: 'claude-opus-5', inputTokens: 10, outputTokens: 10 })).toBeNull();
  });

  it('is off unless the switch says on', () => {
    expect([modelUsageBackstopOn({}), modelUsageBackstopOn({ MODEL_USAGE_BACKSTOP: 'off' }), modelUsageBackstopOn({ MODEL_USAGE_BACKSTOP: 'on' })]).toEqual([false, false, true]);
  });
});
