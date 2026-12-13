import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { requestLoading, requestOk, type RequestState } from '@substrat-run/ui/wa';
import type { CatalogEntry } from '../src/lib/api';
import { CreateApp, preselectedIn } from '../src/views/CreateApp';
import { button } from './wa';

const entry = (slug: string, installable = true): CatalogEntry =>
  ({ slug, name: slug, listed: false, owned: true, installable, envSpec: [], provides: [], requires: [] }) as unknown as CatalogEntry;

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

const render = (catalog: RequestState<CatalogEntry[]>, preselect: string) =>
  act(async () => root.render(<CreateApp catalog={catalog} authServers={[]} onCancel={() => {}} onCreate={async () => {}} preselect={preselect} />));

it('opens on the Configure step of the app ?app= names once the catalog answers, and Back shows the picker (#4599)', async () => {
  await render(requestLoading(), 'board');
  expect(button('Create app')).toBeUndefined();
  await render(requestOk([entry('acme/board'), entry('todo')]), 'board');
  expect(button('Create app')).toBeDefined();
  await act(async () => button('Back')!.click());
  expect(button('Create app')).toBeUndefined();
  expect(container.textContent).toContain('acme/board');
});

it('names an entry by its exact slug, else by one team-prefixed match, and only when it is installable', () => {
  const catalog = [entry('board'), entry('acme/board'), entry('acme/notes'), entry('other/notes'), entry('acme/draft', false)];
  expect(preselectedIn(catalog, 'board')?.slug).toBe('board');
  expect(preselectedIn(catalog, 'notes')).toBeUndefined();
  expect(preselectedIn(catalog, 'draft')).toBeUndefined();
  expect(preselectedIn(catalog, 'missing')).toBeUndefined();
});
