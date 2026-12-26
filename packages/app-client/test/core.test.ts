// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { connect, type Connection, type ReadOf } from '../src/index.js';
import { count, fakeApp, list, wait } from './fake-app.js';

let connection: Connection;
afterEach(() => connection.close());

const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i), text: 'x' }));
const look = (as: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: as, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('asking together', () => {
  it('sends what is asked for in one tick as one request, and the same read once', async () => {
    const app = fakeApp();
    connection = connect(app);
    const twoFields = (input: Record<string, unknown>): ReadOf<unknown> => ({ operation: 'count', method: 'count', input });
    // A part of the page that draws after another has finished drawing.
    const nested = async () => {
      for (let i = 0; i < 5; i++) await null;
      return await connection.live(twoFields({ b: 2, a: 1 })).read();
    };
    const [rows, n] = await Promise.all([connection.live(list()).read(), connection.live(twoFields({ a: 1, b: 2 })).read(), nested()]);
    expect(app.requests).toEqual([['list', 'count']]);
    expect(rows).toMatchObject({ data: [{ id: '1' }], hasMore: false });
    expect(n).toMatchObject({ data: { n: 1 } });
  });

  it("says a failed batch with the problem's detail, and does not read the deprecated `error` twin", async () => {
    const app = fakeApp();
    connection = connect(app);
    app.askReads = async () => Response.json({ title: undefined, detail: 'the desk is closed', error: 'the desk is closed' }, { status: 500 });
    await expect(connection.live(list()).read()).rejects.toMatchObject({ status: 500, message: 'the desk is closed' });
    app.askReads = async () => Response.json({ error: 'only the twin' }, { status: 500 });
    await expect(connection.live(list('2')).read()).rejects.toMatchObject({ status: 500, message: 'the app answered 500' });
  });

  it('splits more reads than one request may carry', async () => {
    const app = fakeApp();
    connection = connect(app);
    await Promise.all(Array.from({ length: 40 }, (_, i) => connection.live(list(String(i))).read()));
    expect(app.requests.map((r) => r.length)).toEqual([32, 8]);
  });

  it('asks again for what did not fit, and by its own route when nothing did', async () => {
    const app = fakeApp();
    app.instead.set('count', { later: true });
    connection = connect(app);
    const [, n] = await Promise.all([connection.live(list()).read(), connection.live(count).read()]);
    expect(n).toMatchObject({ data: { n: 1 } });
    expect(app.requests).toEqual([['list', 'count'], ['count'], 'count']);
  });
});

describe('a read by its own route', () => {
  it('goes there when the client has to see the headers, and when the app says so', async () => {
    const app = fakeApp();
    app.instead.set('count', { alone: true });
    connection = connect(app);
    await Promise.all([connection.live({ ...list(), alone: true }).read(), connection.live(count).read()]);
    expect(app.requests).toEqual(['list L', ['count'], 'count']);
  });

  it('follows as many pages as were asked for', async () => {
    const app = fakeApp();
    app.set(rowsOf(5));
    connection = connect(app);
    const read = connection.live({ ...list(), alone: true });
    expect(await read.read({ pages: 2 })).toMatchObject({ data: rowsOf(4), hasMore: true });
    expect(await read.read({ pages: 9 })).toMatchObject({ data: rowsOf(5), hasMore: false });
  });

  it('is what is left when the app does not serve the batch, and the batch is not tried again', async () => {
    const app = fakeApp();
    app.status = 404;
    connection = connect(app);
    expect(await connection.live(list()).read()).toMatchObject({ data: [{ id: '1' }] });
    await connection.live(list()).read();
    expect(app.requests).toEqual([['list'], 'list L', 'list L']);
  });

  it('is not taken when the connection went in the middle of an answer', async () => {
    const app = fakeApp();
    const cut = new Response(new ReadableStream({ start: (c) => c.error(new TypeError('terminated')) }));
    connection = connect({ askReads: async (body) => (await app.askReads(body), cut) });
    await expect(connection.live(list()).read()).rejects.toThrow('terminated');
    expect(app.requests).toEqual([['list']]);
  });

  it('carries one request the app could not read, and the next one is a batch again', async () => {
    const app = fakeApp();
    app.status = 400;
    connection = connect(app);
    await connection.live(list()).read();
    app.status = 200;
    await connection.live(list()).read();
    expect(app.requests).toEqual([['list'], 'list L', ['list']]);
  });
});

describe('what is refused', () => {
  it('one read, and the others are answered', async () => {
    const app = fakeApp();
    app.instead.set('count', { problem: { status: 403, detail: 'not yours' } });
    connection = connect(app);
    const [rows, n] = await Promise.allSettled([connection.live(list()).read(), connection.live(count).read()]);
    expect(rows.status).toBe('fulfilled');
    expect(n).toMatchObject({ reason: { status: 403, message: 'not yours' } });
  });

  it('every read, when the request was: no route is tried behind a session that ended', async () => {
    const app = fakeApp();
    app.status = 401;
    connection = connect(app);
    await expect(connection.live(list()).read()).rejects.toMatchObject({ status: 401 });
    expect(app.requests).toEqual([['list']]);
  });
});

it('says stale on the clock while the tab is looked at, and once when it is looked at again', async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  connection = connect(fakeApp(), { pollEveryMs: 20 });
  let stale = 0;
  const end = connection.live(list()).onStale(() => stale++);
  await wait(50);
  expect(stale).toBeGreaterThan(0);
  look('hidden');
  const before = stale;
  await wait(50);
  expect(stale).toBe(before);
  look('visible');
  expect(stale).toBe(before + 1);
  end();
  await wait(50);
  expect(stale).toBe(before + 1);
});
