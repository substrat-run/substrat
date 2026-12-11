import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connect, start, type Connection } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';

/**
 * One list, open on a screen (#4361). The server half is `demos/todo/test/live-pages.test.ts`; what is
 * pinned here is what the person sees: a write at once, a refused one taken back with a reason, and
 * nothing left of a list whose share was withdrawn.
 */
const client = vi.hoisted(() => ({ setItemDone: vi.fn(), addItem: vi.fn() }));
vi.mock('../src/api.js', async (original) => ({ ...(await original<typeof import('../src/api.js')>()), api: client }));
const { ListView } = await import('../src/App.js');

const item = (id: string, text: string, done = 0) => ({ id, list_id: 'l1', text, done, added_by: 'o1', created_at: '2026-12-01T00:00:00.000Z' });
let items = [item('i1', 'Milk')];
let shared = true;
const refusal = { status: 403, detail: 'not your list' };
const askReads = async (body: unknown) => {
  const { reads } = body as { reads: { id: string; operation: string }[] };
  const answers = reads.map(({ id, operation }) =>
    shared && operation === 'todo/list-items'
      ? { id, result: items, more: false, total: items.length, token: JSON.stringify(items) }
      : { id, problem: refusal });
  return new Response(JSON.stringify({ v: 1, answers }));
};

let container: HTMLDivElement;
let root: Root;
let connection: Connection;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));

beforeEach(async () => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  items = [item('i1', 'Milk')];
  shared = true;
  connection = connect({ askReads });
  start(queryStore(connection));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<ListView listId="l1" notesOn={false} />));
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  connection.close();
  container.remove();
  vi.useRealTimers();
});
const shown = () => container.textContent;
const tick = () => act(async () => void container.querySelector('wa-checkbox')!.dispatchEvent(new Event('input', { bubbles: true })));

it('shows a tick at once, and takes it back with the reason when it is refused', async () => {
  let refuse = (_: Error) => {};
  client.setItemDone.mockReturnValue(new Promise((_, no) => (refuse = no)));
  await tick();
  expect(client.setItemDone).toHaveBeenCalledWith({ itemId: 'i1', done: true });
  expect(container.querySelector('.done')?.textContent).toBe('Milk');
  await act(async () => refuse(new Error('the list is archived')));
  expect(container.querySelector('.done')).toBeNull();
  expect(shown()).toContain('the list is archived');
});

it('leaves nothing of the list when the share is withdrawn', async () => {
  expect(shown()).toContain('1 of 1');
  expect(shown()).not.toContain('Shared with');
  shared = false;
  connection.stale();
  await settle();
  expect(shown()).toContain('Not allowed. not your list');
  expect(shown()).not.toContain('Milk');
});
