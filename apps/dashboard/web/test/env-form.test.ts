import { expect, it } from 'vitest';
import type { AppEnvView } from '../src/lib/api';
import { envInputsOf, envSaveEntries } from '../src/views/env-form';

const BGE_OLD = 'cloudflare:@cf/baai/bge-old';
const BGE_M3 = 'cloudflare:@cf/baai/bge-m3';
const view: Pick<AppEnvView, 'spec' | 'values'> = {
  spec: [
    { key: 'EMBEDDING_MODEL', description: 'Search model', required: false, secret: false, kind: 'model', purpose: 'embeddings', default: BGE_OLD },
    { key: 'CHAT_MODEL', description: 'Assistant model', required: false, secret: false, kind: 'model' },
    { key: 'EMAIL_FROM', description: 'Sender address', required: false, secret: false },
  ],
  values: [
    { key: 'CHAT_MODEL', isSecret: false, hasValue: true, value: 'cloudflare:@cf/meta/llama-old', updatedAt: '' },
    { key: 'EMAIL_FROM', isSecret: false, hasValue: true, value: 'old@acme.com', updatedAt: '' },
  ],
};

it('saves an edit of another key without sending a model setting the team did not change', () => {
  const inputs = envInputsOf(view);
  // The replaced default and the stored deprecated chat model are prefilled, so the picker shows the current state.
  expect(inputs).toMatchObject({ EMBEDDING_MODEL: BGE_OLD, CHAT_MODEL: 'cloudflare:@cf/meta/llama-old', EMAIL_FROM: 'old@acme.com' });
  expect(envSaveEntries(view, { ...inputs, EMAIL_FROM: 'mail@acme.com' })).toEqual([{ key: 'EMAIL_FROM', value: 'mail@acme.com', secret: false }]);
});

it('sends a model setting the team changed', () => {
  const inputs = { ...envInputsOf(view), EMBEDDING_MODEL: BGE_M3 };
  expect(envSaveEntries(view, inputs).map((e) => e.key)).toEqual(['EMBEDDING_MODEL', 'EMAIL_FROM']);
});
