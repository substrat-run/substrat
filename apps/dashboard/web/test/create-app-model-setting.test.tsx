import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestOk } from '@substrat-run/ui/wa';
import type { CatalogEntry, ModelCatalogOption } from '../src/lib/api';
import { CreateApp } from '../src/views/CreateApp';
import { button, choose, type as enter } from './wa';

const LISTED = 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8';
const model = (id: string, label: string): ModelCatalogOption => ({
  id, label, status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'chat', dimensions: null, sunset: null,
  tiers: [{ upToInputTokens: null, inputPer1M: '0.1', outputPer1M: '0.2', cacheReadPer1M: null, cacheWritePer1M: null }],
});
const widgets = {
  slug: 'acme/widgets', name: 'Widgets', listed: true, owned: false, installable: true,
  envSpec: [{ key: 'MODEL', kind: 'model', label: 'Assistant model', required: true, secret: false, default: 'cloudflare:@cf/unlisted/default' }],
  provides: [], requires: [],
} as unknown as CatalogEntry;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('takes a model setting through the catalog picker on the install form (#1054)', async () => {
  const onCreate = vi.fn(async () => {});
  const loadModelCatalog = vi.fn(async () => [model(LISTED, 'Llama 3.1 8B Instruct fp8'), model('qwen:qwen3.6-flash', 'Qwen 3.6 Flash')]);
  await act(async () => {
    root.render(
      <CreateApp catalog={requestOk([widgets])} authServers={[]} onCancel={() => {}} onCreate={onCreate} loadModelCatalog={loadModelCatalog} />,
    );
  });
  await act(async () => button('Install')!.click());

  // A picker, not a text field: the catalog's models are its options, and an unlisted declared
  // default is not preselected (the install would refuse it).
  const picker = [...container.querySelectorAll('wa-select')].find((s) => s.textContent?.includes('Llama 3.1 8B Instruct fp8'));
  expect(picker).toBeDefined();
  expect(picker!.textContent).toContain('Choose a model');
  expect(container.querySelector('wa-input[label^="Assistant model"]')).toBeNull();
  expect(loadModelCatalog).toHaveBeenCalledOnce();

  await act(async () => choose(picker!, LISTED));
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ verticalSlug: 'acme/widgets', config: { MODEL: LISTED } }));
});

it('preselects a declared default only where the catalog lists it for the setting’s purpose (D-102)', async () => {
  const BGE_M3 = 'cloudflare:@cf/baai/bge-m3';
  const embedding: ModelCatalogOption = { id: BGE_M3, label: 'BGE M3', status: 'active', servedBy: 'Cloudflare Workers AI', purpose: 'embeddings', dimensions: 1024, sunset: null, tiers: [] };
  const assistant = {
    slug: 'acme/assistant', name: 'Assistant', listed: true, owned: false, installable: true,
    envSpec: [
      { key: 'MODEL', kind: 'model', label: 'Assistant model', required: false, secret: false, default: BGE_M3 },
      { key: 'EMBEDDING_MODEL', kind: 'model', purpose: 'embeddings', label: 'Search model', required: false, secret: false, default: BGE_M3 },
    ],
    provides: [], requires: [],
  } as unknown as CatalogEntry;
  const onCreate = vi.fn(async () => {});
  const loadModelCatalog = vi.fn(async () => [model(LISTED, 'Llama 3.1 8B Instruct fp8'), embedding]);
  await act(async () => {
    root.render(
      <CreateApp catalog={requestOk([assistant])} authServers={[]} onCancel={() => {}} onCreate={onCreate} loadModelCatalog={loadModelCatalog} />,
    );
  });
  await act(async () => button('Install')!.click());
  await act(async () => button('Create app')!.click());
  // The chat setting's default is an embedding model, so it stays unset; the embedding setting takes it.
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ config: { EMBEDDING_MODEL: BGE_M3 } }));
});

it('includes both installer settings for an issuer', async () => {
  const onCreate = vi.fn(async () => {});
  const issuer = { ...widgets, slug: 'auth-server', provides: ['oidc-issuer'], envSpec:
    ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].map((key) => ({ key, description: key, required: false, secret: key === 'ADMIN_PASSWORD' })) };
  await act(async () => {
    root.render(<CreateApp catalog={requestOk([issuer])} authServers={[]} onCancel={() => {}} onCreate={onCreate} />);
  });
  await act(async () => button('Install')!.click());
  const config = { ADMIN_EMAIL: 'root@acme.test', ADMIN_PASSWORD: 'eight-characters' };
  for (const [key, value] of Object.entries(config)) {
    await act(async () => enter(container.querySelector(`wa-input[label^="${key}"]`)!, value));
  }
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ config }));
});

it('checks live values on submit for required settings on any app', async () => {
  const onCreate = vi.fn(async () => {});
  const entry = { ...widgets, envSpec: [{ key: 'COLOR', description: 'Color', required: true, secret: false }] };
  await act(async () => {
    root.render(<CreateApp catalog={requestOk([entry])} preselect={entry.slug} authServers={[]} onCancel={() => {}} onCreate={onCreate} />);
  });
  await act(async () => button('Create app')!.click());
  expect(onCreate).not.toHaveBeenCalled();
  expect(container.querySelector('[role=alert]')?.textContent).toContain('COLOR');
  container.querySelector<HTMLInputElement>('wa-input[label="COLOR"]')!.value = 'blue';
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ config: { COLOR: 'blue' } }));
});

it('keeps ordinary settings optional for another app with the same short name', async () => {
  const onCreate = vi.fn(async () => {});
  const entry = { ...widgets, slug: 'other/auth-server', provides: [], envSpec:
    ['ADMIN_EMAIL', 'ADMIN_PASSWORD'].map((key) => ({ key, description: key, required: false, secret: false })) };
  await act(async () => {
    root.render(<CreateApp catalog={requestOk([entry])} authServers={[]} onCancel={() => {}} onCreate={onCreate} />);
  });
  await act(async () => button('Install')!.click());
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalledOnce();
});
