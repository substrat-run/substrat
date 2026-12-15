import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { requestLoading, requestOk, type RequestState } from '@substrat-run/ui/wa';
import type { CatalogEntry } from '../src/lib/api';
import { CreateApp, preselectedIn } from '../src/views/CreateApp';
import { button, type as enter } from './wa';

const entry = (slug: string, installable = true, owned = true): CatalogEntry =>
  ({ slug, name: slug, listed: !owned, owned, installable, envSpec: [], provides: [], requires: [] }) as unknown as CatalogEntry;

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

it('names an entry by its exact slug, else by the team’s own prefixed one, and only when it is installable', () => {
  const listed = (slug: string) => entry(slug, true, false);
  const catalog = [entry('board'), entry('acme/board'), entry('acme/notes'), listed('other/notes'), listed('other/x'), entry('acme/draft', false)];
  expect(preselectedIn(catalog, 'board')?.slug).toBe('board');
  expect(preselectedIn(catalog, 'notes')?.slug).toBe('acme/notes');
  // Another publisher's listed app never answers to a bare name, even as the only match.
  expect(preselectedIn(catalog, 'x')).toBeUndefined();
  expect(preselectedIn(catalog, 'draft')).toBeUndefined();
  expect(preselectedIn(catalog, 'missing')).toBeUndefined();
});

it('seeds only newly added fields when the catalog refreshes on Configure', async () => {
  const catalog = (fields: Record<string, string>) => requestOk([{
    ...entry('board'),
    envSpec: Object.entries(fields).map(([key, value]) => ({ key, label: key, required: true, secret: false, default: value })),
  } as CatalogEntry]);
  const value = (label: string) => container.querySelector<HTMLInputElement>(`wa-input[label="${label}"]`)?.value;
  await render(catalog({ FIRST: 'original' }), 'board');
  await render(catalog({ FIRST: 'changed', SECOND: 'new' }), 'board');
  expect(value('FIRST')).toBe('original');
  expect(value('SECOND')).toBe('new');
});

it('drops private input before a refresh makes the same field public', async () => {
  const catalog = (secret: boolean) => requestOk([{
    ...entry('board'),
    envSpec: [{ key: 'FIELD', label: 'Field', required: true, secret }],
  } as CatalogEntry]);
  const field = () => container.querySelector<HTMLInputElement>('wa-input[label="Field"]')!;
  await render(catalog(true), 'board');
  await act(async () => enter(field(), 'private input'));
  expect(field().value).toBe('private input');
  await render(catalog(false), 'board');
  expect(field().value).toBe('');
});
