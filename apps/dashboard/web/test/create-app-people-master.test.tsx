import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestOk } from '@substrat-run/ui/wa';
import type { CatalogEntry, PeopleMasterChoices } from '../src/lib/api';
import { CreateApp } from '../src/views/CreateApp';
import { button, choose } from './wa';

const notes = {
  slug: 'notes', name: 'Notes', listed: true, owned: false, installable: true, envSpec: [], provides: [], requires: [],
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

const render = async (choices: PeopleMasterChoices) => {
  const onCreate = vi.fn(async () => {});
  const loadPeopleChoices = vi.fn(async () => choices);
  await act(async () => {
    root.render(
      <CreateApp catalog={requestOk([notes])} authServers={[]} onCancel={() => {}} onCreate={onCreate} loadPeopleChoices={loadPeopleChoices} />,
    );
  });
  await act(async () => button('Install')!.click());
  expect(loadPeopleChoices).toHaveBeenCalledWith('notes');
  return { onCreate, picker: [...container.querySelectorAll('wa-select')].find((s) => s.getAttribute('label') === 'People from') };
};

it('asks which master install an app takes its people from when the team has several, and sends the choice (K-63)', async () => {
  const { onCreate, picker } = await render({
    master: 'todo',
    candidates: [{ scopeId: '01JTODOA00000000000000000A', name: 'Todo' }, { scopeId: '01JTODOB00000000000000000B', name: 'Todo' }],
  });
  expect(picker).toBeDefined();
  await act(async () => choose(picker!, '01JTODOB00000000000000000B'));
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ verticalSlug: 'notes', peopleMaster: '01JTODOB00000000000000000B' }));
});

it('asks nothing when the team has one install of the master, and sends no choice', async () => {
  const { onCreate, picker } = await render({ master: 'todo', candidates: [{ scopeId: '01JTODOA00000000000000000A', name: 'Todo' }] });
  expect(picker).toBeUndefined();
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalledWith(expect.not.objectContaining({ peopleMaster: expect.anything() }));
});
