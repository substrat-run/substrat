import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestOk } from '@substrat-run/ui/wa';
import type { CatalogEntry, InstallReview } from '../src/lib/api';
import { CreateApp } from '../src/views/CreateApp';
import { button } from './wa';

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry =>
  ({ slug: 'notes', name: 'Notes', listed: true, owned: false, installable: true, envSpec: [], provides: [], requires: [], ...over });

const review: InstallReview = {
  versionId: 'v1', version: '1.4.0', major: 1, digest: 'd',
  permissionsMd: ['## 1. Registry — keys', '', '| Key | Description | Declared by |', '| --- | --- | --- |', '| `note:read` | Read a note \\| a list | `notes` |', ''].join('\n'),
  registry: [], ownerGrants: ['note:read'], outbound: ['files.example.com'], connectors: [], publicReadMaxBytes: null,
  apps: [], dependencies: [], contracts: [], migrations: 2, unreadable: [],
};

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

const configure = async (catalog: CatalogEntry, loadInstallReview: (slug: string) => Promise<InstallReview | null>) => {
  const onCreate = vi.fn(async () => {});
  await act(async () => {
    root.render(<CreateApp catalog={requestOk([catalog])} authServers={[]} onCancel={() => {}} onCreate={onCreate} loadInstallReview={loadInstallReview} />);
  });
  await act(async () => button('Install')!.click());
  return onCreate;
};

it('shows what somebody else’s app asks for before it is created, and asks for no consent (#3614)', async () => {
  const load = vi.fn(async () => review);
  const onCreate = await configure(entry(), load);
  expect(load).toHaveBeenCalledWith('notes');
  const shown = container.querySelector('[data-testid="install-review"]')!.textContent;
  // The escaped pipe is read back as the description wrote it.
  for (const fact of ['1.4.0', 'Read a note | a list', 'note:read', 'files.example.com', '2 migrations']) expect(shown).toContain(fact);
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalled();
});

it('still creates the app when the review cannot be read, saying so', async () => {
  const onCreate = await configure(entry(), async () => {
    throw new Error('plane down');
  });
  expect(container.textContent).toContain('This could not be read now');
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalled();
});

it('reviews nothing for an app the team pushes itself', async () => {
  const load = vi.fn(async () => review);
  await configure(entry({ owned: true }), load);
  expect(load).not.toHaveBeenCalled();
  expect(container.querySelector('[data-testid="install-review"]')).toBeNull();
});
