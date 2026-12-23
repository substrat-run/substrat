import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, start, type Connection } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';

/**
 * #119: your lists in three views, each its own read, and the moves between them.
 *
 * The reads go through the library's one request (`POST /api/reads`, faked here by what a scope
 * would answer), so what is pinned is the screen's half: which read each view makes, which move each
 * button sends for which list, that a move asks again whatever way it ends, that a refused move is a
 * sentence above the rows and not a wall in place of them, and that the screen holds no timer of its
 * own (#4361). What the server does with the moves is the scenario suite's
 * (`demos/todo/test/archive-trash.test.ts`).
 */
const client = vi.hoisted(() => ({
  archiveList: vi.fn(),
  unarchiveList: vi.fn(),
  trashList: vi.fn(),
  restoreList: vi.fn(),
  deleteList: vi.fn(),
  listShares: vi.fn(),
  createList: vi.fn(),
}));

vi.mock('../src/api.js', async (original) => ({
  ...(await original<typeof import('../src/api.js')>()),
  api: client,
}));

const { Lists } = await import('../src/App.js');
const { ApiError } = await import('../src/api.js');

const list = (id: string, name: string) => ({ id, owner_id: 'o1', name, created_at: '2026-10-01T00:00:00.000Z' });
type Row = ReturnType<typeof list>;
const moved = (id: string, state: string) => ({ id, state });

/** What the scope holds for each view, and the reads it was asked. */
let held: { 'todo/my-lists': Row[]; archived: Row[]; 'todo/trashed-lists': Row[] };
let asked: { operation: string; input?: unknown }[];
let refuseReads = false;
const askReads = async (body: unknown) => {
  const { reads } = body as { reads: { id: string; operation: string; input?: { view?: string } }[] };
  asked.push(...reads.map(({ operation, input }) => ({ operation, input })));
  const answers = reads.map(({ id, operation, input }) => {
    if (refuseReads) return { id, problem: { status: 403, detail: 'denied' } };
    const rows = operation === 'todo/my-lists' && input?.view === 'archived' ? held.archived : held[operation as 'todo/my-lists'];
    return { id, result: rows, more: false, token: JSON.stringify(rows) };
  });
  return new Response(JSON.stringify({ v: 1, answers }));
};
const asks = (operation: string) => asked.filter((a) => a.operation === operation);

describe('Lists — active, archived and trash (#119)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let connection: Connection;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    for (const fn of Object.values(client)) fn.mockReset();
    client.listShares.mockResolvedValue({ entries: [] });
    held = { 'todo/my-lists': [], archived: [], 'todo/trashed-lists': [] };
    asked = [];
    refuseReads = false;
    connection = connect({ askReads });
    start(queryStore(connection));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    connection.close();
    container.remove();
    vi.useRealTimers();
  });

  const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(10)));
  const draw = async (shown?: 'active' | 'archived' | 'trash') => {
    await act(async () => root.render(<Lists shown={shown} />));
    await settle();
  };
  const button = (label: string) => {
    const found = [...container.querySelectorAll('button, wa-button')].find((b) => b.textContent === label);
    if (!found) throw new Error(`no '${label}' button in: ${container.textContent}`);
    return found;
  };
  const press = async (label: string) => {
    await act(async () => button(label).click());
    await settle();
  };
  const labels = () => [...container.querySelectorAll('button, wa-button')].map((b) => b.textContent);

  it('the active view reads my-lists with no view, and offers archive and trash', async () => {
    held['todo/my-lists'] = [list('l1', 'Groceries')];
    await draw();
    expect(asks('todo/my-lists')[0]?.input).toEqual({});
    expect(container.textContent).toContain('Groceries');
    expect(labels()).toEqual(expect.arrayContaining(['archive', 'trash', 'Create']));
    expect(labels()).not.toContain('restore');
  });

  it('archive sends that list, and the view is asked for again', async () => {
    held['todo/my-lists'] = [list('l1', 'Groceries')];
    client.archiveList.mockImplementation(async () => {
      held['todo/my-lists'] = [];
      return moved('l1', 'archived');
    });
    await draw('active');
    await press('archive');
    expect(client.archiveList).toHaveBeenCalledWith({ listId: 'l1' });
    expect(asks('todo/my-lists')).toHaveLength(2);
    expect(container.textContent).not.toContain('Groceries');
  });

  it('the archived view reads my-lists?view=archived, and offers unarchive and trash', async () => {
    held.archived = [list('l2', 'Old trip')];
    client.unarchiveList.mockResolvedValue(moved('l2', 'active'));
    client.trashList.mockResolvedValue(moved('l2', 'trashed'));
    await draw('archived');
    expect(asks('todo/my-lists')[0]?.input).toEqual({ view: 'archived' });
    expect(labels()).not.toContain('archive');
    expect(labels()).not.toContain('Create');
    await press('unarchive');
    expect(client.unarchiveList).toHaveBeenCalledWith({ listId: 'l2' });
    await press('trash');
    expect(client.trashList).toHaveBeenCalledWith({ listId: 'l2' });
  });

  it('the trash reads trashed-lists, offers restore and delete for good, and links nowhere', async () => {
    held['todo/trashed-lists'] = [list('l3', 'Binned')];
    client.restoreList.mockResolvedValue(moved('l3', 'active'));
    client.deleteList.mockResolvedValue({ id: 'l3', deleted: true });
    await draw('trash');
    expect(asks('todo/trashed-lists')).toHaveLength(1);
    expect(asks('todo/my-lists')).toHaveLength(0);
    // A binned list answers not_found to everything but restore, so it is no link.
    expect(container.querySelector('a[href="#/list/l3"]')).toBeNull();
    expect(labels()).not.toContain('trash');
    await press('restore');
    expect(client.restoreList).toHaveBeenCalledWith({ listId: 'l3' });
    await press('delete for good');
    expect(client.deleteList).toHaveBeenCalledWith({ listId: 'l3' });
  });

  it('a refused move is said above the rows, which stay', async () => {
    held['todo/my-lists'] = [list('l4', 'Shared with me')];
    client.trashList.mockRejectedValue(new ApiError(403, 'list:trash denied', { error: 'denied' }));
    await draw('active');
    await press('trash');
    expect(container.textContent).toContain('Not allowed.');
    expect(container.textContent).toContain('Shared with me');
  });

  it.each([
    [409, 'archive', 'invalid_transition: list is archived', 'archiveList'],
    [404, 'trash', 'list not found: l5', 'trashList'],
  ] as const)(
    'a stale move (%i: moved or binned in another tab) keeps the message and asks again, so the stale row goes',
    async (status, label, detail, method) => {
      held['todo/my-lists'] = [list('l5', 'Moved elsewhere'), list('l6', 'Stays')];
      client[method].mockImplementation(async () => {
        held['todo/my-lists'] = [list('l6', 'Stays')];
        throw new ApiError(status, detail, { error: 'conflict' });
      });
      await draw('active');
      await act(async () => {
        [...container.querySelectorAll('.card')]
          .find((c) => c.textContent?.includes('Moved elsewhere'))!
          .querySelectorAll('wa-button')
          .forEach((b) => b.textContent === label && (b as HTMLElement).click());
      });
      await settle();
      expect(asks('todo/my-lists')).toHaveLength(2);
      expect(container.textContent).toContain(detail);
      expect(container.textContent).not.toContain('Moved elsewhere');
      expect(container.textContent).toContain('Stays');
    },
  );

  it('twin: a refused READ of the view is the wall — the rows go', async () => {
    refuseReads = true;
    await draw('active');
    expect(container.textContent).toContain('Not allowed.');
    expect(container.querySelectorAll('.card')).toHaveLength(0);
  });

  it('holds no timer of its own: an idle screen asks for nothing between the library\'s own asks', async () => {
    held['todo/my-lists'] = [list('l1', 'Groceries')];
    await draw();
    const before = asked.length;
    // Well inside the library's minute, past the 30 s the screen used to poll on.
    await act(async () => void (await vi.advanceTimersByTimeAsync(45_000)));
    expect(asked).toHaveLength(before);
  });

  it('the switch links to the three views (and the table prototype) and marks the one shown', async () => {
    await draw('trash');
    const links = [...container.querySelectorAll('nav.views a')];
    expect(links.map((a) => [a.getAttribute('href'), a.textContent])).toEqual([
      ['#/', 'Active'],
      ['#/archived', 'Archived'],
      ['#/trash', 'Trash'],
      ['#/table', 'Table'],
    ]);
    expect(links.filter((a) => a.getAttribute('aria-current') === 'page').map((a) => a.textContent)).toEqual(['Trash']);
    expect(container.textContent).toContain('The trash is empty.');
  });
});
