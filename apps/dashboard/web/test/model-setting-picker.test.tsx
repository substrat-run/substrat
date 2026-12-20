import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ModelSettingPicker } from '../src/views/ModelSettingPicker';

it('renders an existing unlisted value beside priced catalog choices', () => {
  const html = renderToStaticMarkup(
    <ModelSettingPicker
      purpose="chat"
      value="cloudflare:@cf/meta/llama-3.1-8b-instruct-fast"
      onChange={() => {}}
      catalog={[{
        id: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8',
        label: 'Llama 3.1 8B Instruct fp8', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'chat', dimensions: null, sunset: null,
        tiers: [{ upToInputTokens: null, inputPer1M: '0.1', outputPer1M: '0.2', cacheReadPer1M: null, cacheWritePer1M: null }],
      }]}
    />,
  );
  expect(html).toContain('Unlisted: cloudflare:@cf/meta/llama-3.1-8b-instruct-fast');
  expect(html).toContain('Llama 3.1 8B Instruct fp8');
  expect(html).toContain('Cloudflare Workers AI');

  const singleTier = renderToStaticMarkup(
    <ModelSettingPicker
      purpose="chat"
      value="cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8"
      onChange={() => {}}
      catalog={[{
        id: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8',
        label: 'Llama 3.1 8B Instruct fp8', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'chat', dimensions: null, sunset: null,
        tiers: [{ upToInputTokens: null, inputPer1M: '0.1', outputPer1M: '0.2', cacheReadPer1M: null, cacheWritePer1M: null }],
      }]}
    />,
  );
  expect(singleTier).toContain('List price from $0.1 input / $0.2 output per 1M tokens');

  const tiered = renderToStaticMarkup(
    <ModelSettingPicker
      purpose="chat"
      value="qwen:qwen3.6-flash"
      onChange={() => {}}
      catalog={[{
        id: 'qwen:qwen3.6-flash',
        label: 'Qwen 3.6 Flash', status: 'active', servedBy: 'Alibaba Cloud Model Studio', purpose: 'chat', dimensions: null, sunset: null,
        tiers: [
          { upToInputTokens: 256_000, inputPer1M: '0.25', outputPer1M: '1.5', cacheReadPer1M: '0.025', cacheWritePer1M: '0.3125' },
          { upToInputTokens: null, inputPer1M: '1', outputPer1M: '4', cacheReadPer1M: '0.1', cacheWritePer1M: '1.25' },
        ],
      }]}
    />,
  );
  expect(tiered).toContain('One tier bills all input and output in each request, chosen by its total input tokens (including cached input)');
  expect(tiered).toContain('up to 256k total input: $0.25 input / $1.5 output');
  expect(tiered).toContain('above 256k total input: $1 input / $4 output');
});

it('lists only the models of its own purpose, and shows an embedding model’s dimensions', () => {
  const catalog = [
    { id: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8', label: 'Llama 3.1 8B Instruct fp8', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'chat', dimensions: null, sunset: null,
      tiers: [{ upToInputTokens: null, inputPer1M: '0.1', outputPer1M: '0.2', cacheReadPer1M: null, cacheWritePer1M: null }] },
    { id: 'cloudflare:@cf/baai/bge-m3', label: 'BGE M3', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'embeddings', dimensions: 1024, sunset: null, tiers: [] },
    { id: 'cloudflare:@cf/baai/bge-old', label: 'BGE Old', status: 'replaced', servedBy: 'Cloudflare Workers AI', purpose: 'embeddings', dimensions: 768, sunset: '2027-03-12', tiers: [] },
  ] as const;

  const chat = renderToStaticMarkup(<ModelSettingPicker purpose="chat" value="" onChange={() => {}} catalog={catalog} />);
  expect(chat).toContain('Llama 3.1 8B Instruct fp8');
  expect(chat).not.toContain('BGE M3');

  const embeddings = renderToStaticMarkup(<ModelSettingPicker purpose="embeddings" value="" onChange={() => {}} catalog={catalog} />);
  expect(embeddings).toContain('BGE M3 (1024 dimensions)');
  expect(embeddings).not.toContain('Llama 3.1 8B Instruct fp8');
  expect(embeddings).not.toContain('BGE Old');

  const chosen = renderToStaticMarkup(<ModelSettingPicker purpose="embeddings" value="cloudflare:@cf/baai/bge-m3" onChange={() => {}} catalog={catalog} />);
  expect(chosen).toContain('1024 dimensions per vector');
});

it('reads a stored model the catalog keeps but no setting newly takes as replaced or deprecated, and an id it does not hold as unlisted', () => {
  const tiers = [{ upToInputTokens: null, inputPer1M: '0.1', outputPer1M: '0.2', cacheReadPer1M: null, cacheWritePer1M: null }];
  const catalog = [
    { id: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8', label: 'Llama 3.1 8B Instruct fp8', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'chat', dimensions: null, sunset: null, tiers },
    { id: 'cloudflare:@cf/meta/llama-old', label: 'Llama Old', status: 'deprecated', servedBy: 'Cloudflare Workers AI', purpose: 'chat', dimensions: null, sunset: null, tiers },
    { id: 'cloudflare:@cf/baai/bge-m3', label: 'BGE M3', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'embeddings', dimensions: 1024, sunset: null, tiers: [] },
    { id: 'cloudflare:@cf/baai/bge-old', label: 'BGE Old', status: 'replaced', servedBy: 'Cloudflare Workers AI', purpose: 'embeddings', dimensions: 768, sunset: '2027-03-12', tiers: [] },
  ] as const;
  const picked = (purpose: string, value: string, now = Date.UTC(2026, 11, 12)) =>
    renderToStaticMarkup(<ModelSettingPicker purpose={purpose} value={value} onChange={() => {}} catalog={catalog} now={now} />);

  const replaced = picked('embeddings', 'cloudflare:@cf/baai/bge-old');
  expect(replaced).toContain('Replaced, answers until 2027-03-12: BGE Old');
  expect(replaced).toContain('Replaced, answers until 2027-03-12. Choose a current model to move to.');
  expect(replaced).not.toContain('Unlisted');

  // From the UTC day of its sunset the model no longer answers.
  for (const now of [Date.UTC(2027, 2, 12), Date.UTC(2027, 5, 1)]) {
    const retired = picked('embeddings', 'cloudflare:@cf/baai/bge-old', now);
    expect(retired).toContain('Retired on 2027-03-12: BGE Old');
    expect(retired).toContain('Retired on 2027-03-12. Choose a current model to move to.');
    expect(retired).not.toContain('answers until');
  }
  expect(picked('embeddings', 'cloudflare:@cf/baai/bge-old', Date.UTC(2027, 2, 11, 23, 59))).toContain('Replaced, answers until 2027-03-12: BGE Old');

  const deprecated = picked('chat', 'cloudflare:@cf/meta/llama-old');
  expect(deprecated).toContain('Deprecated: Llama Old');
  expect(deprecated).not.toContain('Unlisted');

  // An id the catalog holds only for the other purpose is unlisted for this setting.
  expect(picked('chat', 'cloudflare:@cf/baai/bge-old')).toContain('Unlisted: cloudflare:@cf/baai/bge-old');
  expect(picked('embeddings', 'cloudflare:@cf/unknown/model')).toContain('Unlisted: cloudflare:@cf/unknown/model');
});

it('lists no choice for a model setting whose purpose the dashboard does not know', () => {
  const html = renderToStaticMarkup(<ModelSettingPicker purpose="images" value="" onChange={() => {}} catalog={[
    { id: 'cloudflare:@cf/baai/bge-m3', label: 'BGE M3', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'embeddings', dimensions: 1024, sunset: null, tiers: [] },
  ]} />);
  expect(html).not.toContain('BGE M3');
});
