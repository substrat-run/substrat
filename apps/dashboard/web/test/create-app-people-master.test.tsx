import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestOk } from '@substrat-run/ui/wa';
import type { CatalogEntry, ContractChoices, PeopleMasterChoices } from '../src/lib/api';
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

const pickerOf = (label: string) => [...container.querySelectorAll('wa-select')].find((s) => s.getAttribute('label') === label);
const render = async (choices: PeopleMasterChoices, contracts?: ContractChoices) => {
  const onCreate = vi.fn(async () => {});
  const loadPeopleChoices = vi.fn(async () => choices);
  await act(async () => {
    root.render(
      <CreateApp catalog={requestOk([notes])} authServers={[]} onCancel={() => {}} onCreate={onCreate} loadPeopleChoices={loadPeopleChoices}
        {...(contracts ? { loadContractChoices: async () => contracts } : {})} />,
    );
  });
  await act(async () => button('Install')!.click());
  expect(loadPeopleChoices).toHaveBeenCalledWith('notes');
  return { onCreate, picker: pickerOf('People from') };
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

it('asks a plugin once where its host is also where its people come from, and for the people where it is not', async () => {
  const [a, b, other] = ['01JTODOA00000000000000000A', '01JTODOB00000000000000000B', '01JTEAM00000000000000000C'];
  const candidates = [{ scopeId: a, name: 'Todo' }, { scopeId: b, name: 'Todo' }];
  const { onCreate, picker } = await render(
    { master: 'todo', candidates },
    { plugin: true, hosts: [...candidates, { scopeId: other, name: 'Team' }], uses: [], refusal: null, hostUses: [] },
  );
  expect(picker).toBeUndefined();
  await act(async () => choose(pickerOf('Host')!, other));
  expect(pickerOf('People from')).toBeDefined();
  await act(async () => choose(pickerOf('Host')!, b));
  expect(pickerOf('People from')).toBeUndefined();
  await act(async () => button('Create app')!.click());
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ peopleMaster: b, contracts: { host: b } }));
});
