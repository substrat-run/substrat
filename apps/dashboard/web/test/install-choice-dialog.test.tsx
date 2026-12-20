import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractChoices, PeopleMasterChoices } from '../src/lib/api';
import { InstallChoiceDialog, installChoiceOwed } from '../src/components/InstallChoiceDialog';
import { button, choose, disabled } from './wa';

const [a, b, other] = ['01JTODOA00000000000000000A', '01JTODOB00000000000000000B', '01JTEAM00000000000000000C'];
const candidates = [{ scopeId: a, name: 'Todo' }, { scopeId: b, name: 'Todo' }];
const people: PeopleMasterChoices = { master: 'todo', candidates };
const plugin: ContractChoices = { plugin: true, hosts: [...candidates, { scopeId: other, name: 'Team' }], uses: [], refusal: null, hostUses: [] };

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

const pickerOf = (label: string) => [...document.querySelectorAll('wa-select')].find((s) => s.getAttribute('label') === label);
const render = async (people: PeopleMasterChoices | null, contracts: ContractChoices | null) => {
  const onAnswer = vi.fn();
  await act(async () => root.render(<InstallChoiceDialog verb="Retry" appName="Notes" people={people} contracts={contracts} onAnswer={onAnswer} />));
  return onAnswer;
};

it('asks a plugin for its host, holds the confirm until it is chosen, and sends the host as where its people come from', async () => {
  const onAnswer = await render(people, plugin);
  expect(pickerOf('People from')).toBeUndefined();
  expect(disabled(button('Retry')!)).toBe(true);
  await act(async () => choose(pickerOf('Host')!, b));
  await act(async () => button('Retry')!.click());
  expect(onAnswer).toHaveBeenCalledWith({ peopleMaster: b, contracts: { host: b } });
});

it('asks the people alone when no contract choice is owed, and may leave them for later', async () => {
  const onAnswer = await render(people, { plugin: true, hosts: [], uses: [], refusal: 'no active install offers it' });
  expect(pickerOf('Host')).toBeUndefined();
  expect(pickerOf('People from')).toBeDefined();
  await act(async () => button('Retry')!.click());
  expect(onAnswer).toHaveBeenCalledWith({});
});

it('is not opened where neither choice is owed', () => {
  expect(installChoiceOwed(null, null)).toBe(false);
  expect(installChoiceOwed({ master: 'todo', candidates: candidates.slice(0, 1) }, { ...plugin, hosts: plugin.hosts.slice(0, 1) })).toBe(false);
  expect(installChoiceOwed(people, null)).toBe(true);
  expect(installChoiceOwed(null, plugin)).toBe(true);
});
