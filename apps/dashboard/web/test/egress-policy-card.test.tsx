import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppRow } from '../src/lib/api';
import { EgressPolicyCard } from '../src/views/EgressPolicyCard';
import { button, disabled, type } from './wa';

/** D-91: the team's own list of outside hosts, which says before anything else that it is not in effect. */
const client = vi.hoisted(() => ({ appEgressPolicy: vi.fn(), setAppEgressPolicy: vi.fn() }));
vi.mock('../src/lib/api', async (original) => ({
  ...(await original<typeof import('../src/lib/api')>()), teamApi: () => client,
}));
const NONE = { vertical: 'crm', policy: null, unreadable: false, declared: ['api.example.com'], inEffect: 'none', mayManage: true };
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.resetAllMocks();
});
const render = async (view: object) => {
  client.appEgressPolicy.mockResolvedValue({ ...NONE, ...view });
  await act(async () => root.render(<EgressPolicyCard teamId="team" app={{ app_scope_id: 'scope' } as AppRow} />));
};
const boxes = () => [...container.querySelectorAll<HTMLElement & { value: string }>('wa-textarea')];
const save = () => button('Save list', container)!;

it('says the list is not in effect and what the app can still call, for all of its installations or for some, only while that is so', async () => {
  // A word this page does not know is no promise that the list holds.
  for (const inEffect of ['none', 'a word of a later platform']) {
    await render({ inEffect });
    expect(container.textContent).toMatch(/Not in effect yet.*can still call every host its version declares.*Once it does.*from the app’s next call.*api\.example\.com/);
    await act(async () => root.unmount());
    root = createRoot(container);
  }
  await render({ inEffect: 'some' });
  expect(container.textContent).toMatch(/In effect for some of this app’s installations.*from the app’s next call.*The others can still call every host/);
  expect(container.textContent).not.toMatch(/Not in effect|does not hold apps/);
  await act(async () => root.unmount());
  root = createRoot(container);
  await render({ inEffect: 'all' });
  expect(container.textContent).not.toMatch(/Not in effect|In effect for some/);
  expect(container.textContent).toContain('A change holds from the app’s next call.');
});

it('saves the hosts as typed, one per line, and clears the list with none', async () => {
  await render({});
  expect(disabled(save())).toBe(true);
  const policy = { deny: ['a.example.com', 'B.example.com'] };
  client.setAppEgressPolicy.mockResolvedValue({ ...NONE, policy });
  await act(async () => type(boxes()[0]!, 'a.example.com\n\n B.example.com '));
  await act(async () => save().click());
  expect(client.setAppEgressPolicy).toHaveBeenLastCalledWith({ scopeId: 'scope', policy });
  client.setAppEgressPolicy.mockResolvedValue(NONE);
  await act(async () => type(boxes()[0]!, ''));
  await act(async () => save().click());
  expect(client.setAppEgressPolicy).toHaveBeenLastCalledWith({ scopeId: 'scope', policy: null });
});

it('keeps what was typed and shows why when the list is refused', async () => {
  await render({});
  client.setAppEgressPolicy.mockRejectedValue(new Error('not a host'));
  await act(async () => type(boxes()[1]!, 'https://x'));
  await act(async () => save().click());
  expect([boxes()[1]!.value, container.querySelector('[role="alert"]')?.textContent]).toEqual(['https://x', 'not a host']);
});

it('shows the list, and no way to change it, to a person who may not', async () => {
  await render({ mayManage: false, policy: { deny: ['a.example.com'] } });
  expect([boxes().length, button('Save list', container)]).toEqual([0, undefined]);
  expect(container.textContent).toContain('Never call: a.example.com');
});

it('replaces an unreadable list by a saved one, clears it only by an act of its own, and says when neither worked', async () => {
  await render({ unreadable: true });
  expect(container.textContent).toContain('cannot be read. Saving one here replaces it.');
  const clear = () => button('Clear the saved list', container)!;
  expect([disabled(save()), disabled(clear())]).toEqual([true, false]);
  await act(async () => type(boxes()[0]!, 'a.example.com'));
  expect([disabled(save()), disabled(clear())]).toEqual([false, true]);
  client.setAppEgressPolicy.mockRejectedValue(new Error('no list can be saved or cleared'));
  await act(async () => save().click());
  expect(container.textContent).toContain('it is not confirmed that this one replaced it. What you typed is kept. Reload the page');
  expect(container.textContent).not.toContain('replaces it');
  await act(async () => type(boxes()[0]!, ''));
  client.setAppEgressPolicy.mockResolvedValue(NONE);
  await act(async () => clear().click());
  expect(client.setAppEgressPolicy).toHaveBeenLastCalledWith({ scopeId: 'scope', policy: null });
  expect([container.textContent?.includes('cannot be read'), clear()]).toEqual([false, undefined]);
});

it('keeps what is typed while a save is on its way, still to be saved', async () => {
  await render({});
  let answer!: (v: object) => void;
  client.setAppEgressPolicy.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  await act(async () => type(boxes()[0]!, 'b.example.com'));
  await act(async () => save().click());
  await act(async () => type(boxes()[0]!, 'b.example.com\nc.example.com'));
  await act(async () => answer({ ...NONE, policy: { deny: ['b.example.com'] } }));
  expect([boxes()[0]!.value, disabled(save())]).toEqual(['b.example.com\nc.example.com', false]);
});
