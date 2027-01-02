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

it('writes on the notepad and shows the note, or says why it was not kept', async () => {
  const { Notepad } = await import('../src/notes-plugin.js');
  const kept = [{ id: 'n1', author_id: 'bjorn', text: 'Milk is out', created_at: '2027-01-02T08:00:00.000Z' }];
  let refuse = false;
  fetchMock.mockImplementation((async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({ entries: kept, nextCursor: null });
    if (refuse) return Response.json({ detail: 'you have no access' }, { status: 403 });
    kept.push({ id: 'n2', author_id: 'ada', text: (JSON.parse(String(init.body)) as { text: string }).text, created_at: '2027-01-02T08:01:00.000Z' });
    return Response.json(kept[1]);
  }) as never);
  await act(async () => root.render(<Notepad me="ada" />));
  await settle();
  const write = async (text: string) => {
    const input = container.querySelector('wa-input') as unknown as HTMLInputElement;
    await act(async () => {
      input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => void container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await settle();
  };
  await write(' Bought some ');
  expect([...container.querySelectorAll('.notepad .row')].map((n) => n.textContent)).toEqual([expect.stringMatching(/^Milk is out(?!You)/), expect.stringMatching(/^Bought someYou, /)]);
  refuse = true;
  await write('Not kept');
  expect(container.textContent).toContain('The note was not kept: you have no access');
  expect(container.querySelectorAll('.notepad .row')).toHaveLength(2);
});
