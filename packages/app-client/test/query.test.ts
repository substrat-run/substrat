import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, type Connection, type LiveState, type ReadOf, type Store, type Watch } from '../src/index.js';
import { queryStore } from '../src/query.js';
import { count, fakeApp, list, wait, type Row } from './fake-app.js';

let app: ReturnType<typeof fakeApp>;
let connection: Connection;
let store: Store;
let ends: (() => void)[];
beforeEach(() => {
  vi.useFakeTimers();
  app = fakeApp();
  connection = connect(app);
  store = queryStore(connection, { retryAfterMs: 1 });
  ends = [];
});
afterEach(() => {
  for (const end of ends) end();
  connection.close();
  vi.useRealTimers();
});

/** Shows a read, and keeps every state the page would have drawn. */
const show = <T>(read: ReadOf<T>): { watch: Watch<T>; frames: LiveState<T>[]; now: () => LiveState<T> } => {
  const watch = store.watch(read);
  const frames: LiveState<T>[] = [watch.state()];
  ends.push(watch.subscribe(() => frames.push(watch.state())));
  return { watch, frames, now: () => frames.at(-1)! };
};
const ids = (state: LiveState<Row[]>) => state.data?.map((r) => r.id);
const add = (id: string) => [list(), (rows: Row[]) => [...rows, { id, text: 'draft' }]] as const;
const later = () => new Promise((r) => setTimeout(r, 5));
/** Lets the clock run until a write this long is through. */
const through = async <T>(write: Promise<T>) => (await wait(5), write);
const save = (row: Row) => async () => {
  await later();
  app.set([...app.rows(), row]);
};

it('shows two reads from one request, and another person’s change in both', async () => {
  const rows = show(list());
  const n = show(count);
  expect(rows.now().status).toBe('loading');
  await wait();
  app.set([...app.rows(), { id: '2', text: 'Eggs' }]);
  connection.stale();
  await wait();
  expect(ids(rows.now())).toEqual(['1', '2']);
  expect(n.now().data).toEqual({ n: 2 });
  expect(app.requests).toEqual([['list', 'count'], ['list', 'count']]);
});

it('two parts of a page that show one read share its request and its answer', async () => {
  const a = show(list());
  const b = show(list());
  await wait();
  connection.stale();
  await wait();
  expect(a.now().data).toBe(b.now().data);
  expect(app.requests).toEqual([['list'], ['list']]);
});

it('one part of a page that shows more of a read leaves the other as it is', async () => {
  app.set(['1', '2', '3'].map((id) => ({ id, text: id })));
  const a = show(list());
  const b = show(list());
  await wait();
  b.watch.more();
  await wait();
  connection.stale();
  await wait();
  expect([ids(a.now()), ids(b.now())]).toEqual([['1', '2'], ['1', '2', '3']]);
});

it('an answer that did not change is the same data, so nothing is drawn from it again', async () => {
  const rows = show(list());
  await wait();
  const before = rows.now().data;
  connection.stale();
  await wait();
  expect(app.same).toBe(1);
  expect(rows.now().data).toBe(before);
});

describe('a write', () => {
  it('is shown at once, and no frame has the row twice or not at all', async () => {
    const rows = show(list());
    await wait();
    const from = rows.frames.length;
    const done = store.act(save({ id: '2', text: 'Eggs' }), { show: [add('draft')] });
    expect(ids(rows.now())).toEqual(['1', 'draft']);
    await through(done);
    await wait();
    expect(ids(rows.now())).toEqual(['1', '2']);
    expect(new Set(rows.frames.slice(from).map((s) => String(ids(s))))).toEqual(new Set(['1,draft', '1,2']));
  });

  it('leaves nothing behind when it is refused, and tells who called', async () => {
    const rows = show(list());
    await wait();
    await expect(store.act(() => Promise.reject(new Error('no')), { show: [add('draft')] })).rejects.toThrow('no');
    expect(ids(rows.now())).toEqual(['1']);
  });

  it('does not undo another that is on its way', async () => {
    const rows = show(list());
    await wait();
    app.set([]);
    const first = store.act(() => later().then(() => Promise.reject(new Error('no'))), { show: [add('a')] });
    const second = store.act(save({ id: '2', text: 'Eggs' }), { show: [add('b')] });
    expect(ids(rows.now())).toEqual(['1', 'a', 'b']);
    await through(Promise.allSettled([first, second]));
    await wait();
    expect(ids(rows.now())).toEqual(['2']);
  });

  it('stays on the page through an answer that was asked for before it was saved', async () => {
    const rows = show(list());
    await wait();
    let answer = () => {};
    app.reply = () => new Promise((r) => (answer = r));
    connection.stale();
    await wait(2);
    const done = store.act(save({ id: '2', text: 'Eggs' }), { show: [add('draft')] });
    answer();
    await wait(2);
    expect(ids(rows.now())).toEqual(['1', 'draft']);
    app.reply = async () => {};
    await through(done);
    await wait();
    expect(ids(rows.now())).toEqual(['1', '2']);
  });

  it('stays on the page until the answer that includes it, whatever else is drawn meanwhile', async () => {
    const rows = show(list());
    await wait();
    app.reply = () => new Promise(() => {});
    await through(store.act(save({ id: '2', text: 'Eggs' }), { show: [add('saved')] }));
    await wait();
    void store.act(() => new Promise(() => {}), { show: [add('pending')] });
    expect(ids(rows.now())).toEqual(['1', 'saved', 'pending']);
  });

  it('that ends while the page is still loading is in what the page then shows', async () => {
    let answer = () => {};
    app.reply = () => new Promise((r) => (answer = r));
    const rows = show(list());
    await wait(2);
    await through(store.act(save({ id: '2', text: 'Eggs' })));
    app.reply = async () => {};
    answer();
    await wait();
    expect(ids(rows.now())).toEqual(['1', '2']);
    expect(rows.frames.map((s) => s.status)).not.toContain('refused');
    expect(rows.frames.filter((s) => s.status === 'ready').map(ids)).toEqual([['1', '2']]);
  });
});

describe('when there is no answer', () => {
  it('drops what the page had when access is withdrawn, and shows it again when it is given back', async () => {
    app.set(['1', '2', '3'].map((id) => ({ id, text: id })));
    const rows = show(list());
    await wait();
    rows.watch.more();
    await wait();
    app.refuse = 403;
    connection.stale();
    await wait();
    expect(rows.now()).toMatchObject({ status: 'refused', data: undefined, error: { status: 403 } });
    // Opened again, it starts at the first page, which was held apart from the two on the screen.
    expect(store.watch(list()).state().data).toBeUndefined();
    app.refuse = undefined;
    connection.stale();
    await wait();
    expect(ids(rows.now())).toEqual(['1', '2', '3']);
  });

  it.each([503, 429])('keeps what the page had when the app answers %i, says so, and recovers', async (status) => {
    const rows = show(list());
    await wait();
    app.status = status;
    connection.stale();
    await wait(30);
    expect(rows.now()).toMatchObject({ status: 'ready', data: [{ id: '1' }], error: { status } });
    app.status = 200;
    connection.stale();
    await wait();
    expect(rows.now()).toMatchObject({ status: 'ready', error: undefined });
  });

  it('tries a lost first request again before it says the read failed', async () => {
    app.status = 503;
    const rows = show(list());
    await wait(30);
    expect(app.requests).toHaveLength(3);
    expect(rows.now()).toMatchObject({ status: 'failed', error: { status: 503 } });
  });
});

it('keeps the rows while one page more is on its way, and through a page that failed', async () => {
  app.set(['1', '2', '3', '4', '5'].map((id) => ({ id, text: 'x' })));
  const rows = show(list());
  await wait();
  app.status = 503;
  rows.watch.more();
  rows.watch.more();
  await wait(30);
  expect(rows.now()).toMatchObject({ status: 'ready', hasMore: true, error: { status: 503 } });
  app.status = 200;
  connection.stale();
  await wait();
  expect(ids(rows.now())).toEqual(['1', '2', '3', '4']);
  expect(rows.frames.slice(2).every((s) => ids(s as LiveState<Row[]>)!.length >= 2)).toBe(true);
});

it('asks again when a part of the page that showed a read comes back', async () => {
  show(list());
  await wait();
  ends.pop()!();
  app.set([]);
  const rows = show(list());
  expect(ids(rows.frames[0] as LiveState<Row[]>)).toEqual(['1']);
  await wait();
  expect(ids(rows.now())).toEqual([]);
});
