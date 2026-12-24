import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * The Notes plugin's probe (#4579): an idle page asks nothing on a clock. It asks when it opens and
 * when the tab is looked at again, which is also how it recovers when it was off and an admin has
 * switched the person on.
 */
const { useNotesPlugin } = await import('../src/notes-plugin.js');

let installed = false;
const fetchMock = vi.fn(async () => new Response('{}', { status: installed ? 200 : 404 }));
let seen: boolean | undefined;
function Probe() {
  seen = useNotesPlugin();
  return null;
}

let container: HTMLDivElement;
let root: Root;
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));

beforeEach(async () => {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  installed = false;
  seen = undefined;
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<Probe />));
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('asks once while idle, and again when the tab is looked at', async () => {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(seen).toBe(false);
  await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  installed = true;
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await settle();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(seen).toBe(true);
});

it('asks again when the network comes back after a failed probe', async () => {
  fetchMock.mockRejectedValueOnce(new TypeError('offline'));
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await settle();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(seen).toBe(false);

  installed = true;
  await act(async () => void window.dispatchEvent(new Event('online')));
  await settle();
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(seen).toBe(true);
});

it('keeps the newest item-notes answer when an older load ends after it', async () => {
  const { useItemNotes } = await import('../src/notes-plugin.js');
  let shown: Map<string, unknown[]> | null | undefined;
  let reload = (_: unknown) => {};
  function Notes() {
    const [changed, setChanged] = useState(0);
    reload = (n) => setChanged(n as number);
    shown = useItemNotes('l1', true, changed).byItem;
    return null;
  }
  const answer = (text: string) => new Response(JSON.stringify({ entries: [{ id: text, item_id: text, author_id: 'a', text, created_at: '2026-12-01T00:00:00.000Z' }], capped: false }));
  let first!: (r: Response) => void;
  fetchMock.mockReset();
  fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (first = r)));
  fetchMock.mockImplementationOnce(async () => answer('new'));
  await act(async () => root.render(<Notes />));
  await act(async () => reload(1));
  await settle();
  await act(async () => first(answer('old')));
  await settle();
  expect([...(shown ?? new Map()).keys()]).toEqual(['new']);
});
