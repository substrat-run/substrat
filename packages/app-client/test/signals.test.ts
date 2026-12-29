// @vitest-environment jsdom
/**
 * The page's half of the signal socket (#4361 row 6), against a socket the test plays the scope on.
 * What the scope says is held in workerd (adapter-cloudflare's `read-signals.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connect, type Connection, type SignalSocket } from '../src/index.js';
import { count, fakeApp, list, wait } from './fake-app.js';

let connection: Connection;
let sockets: FakeSocket[];
beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
});
afterEach(() => {
  connection.close();
  vi.useRealTimers();
});

class FakeSocket implements SignalSocket {
  said: Record<string, unknown>[] = [];
  closedWith: number | undefined;
  onopen: SignalSocket['onopen'] = null;
  onmessage: SignalSocket['onmessage'] = null;
  onclose: SignalSocket['onclose'] = null;
  constructor(readonly url: string) {}
  send(data: string) {
    this.said.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(code?: number) {
    this.closedWith = code;
  }
  open() {
    this.onopen?.({});
  }
  tell(message: object) {
    this.onmessage?.({ data: JSON.stringify({ v: 1, ...message }) });
  }
  end(code: number) {
    this.onclose?.({ code });
  }
}

const look = (as: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: as, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};
const start = (app = fakeApp(), pollEveryMs = 1_000) => {
  connection = connect(app, {
    pollEveryMs,
    openSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
  });
  return app;
};
/** A part of the page that shows `read`: it asks when told to, with the token it holds, as an adapter does. */
const show = (read: ReturnType<typeof list> | typeof count, pages = 1) => {
  const live = connection.live(read);
  const shown = { asks: 0, token: undefined as string | undefined, end: () => {} };
  const ask = async () => {
    shown.asks++;
    try {
      const got = await live.read({ pages, have: shown.token });
      shown.token = got.token;
    } catch {
      // A refusal or a lost request: the page shows it, and the socket is told what the core saw.
    }
  };
  shown.end = live.onStale(() => void ask());
  void ask();
  return shown;
};

describe('the signal socket', () => {
  it('names the reads a page shows, says which answer it holds, and asks again when the scope says so', async () => {
    const app = start();
    const items = show(list(), 2);
    await wait();
    const [socket] = sockets;
    expect(socket!.url).toBe('ws://localhost:3000/api/reads');
    socket!.open();
    expect(socket!.said).toEqual([{ v: 1, watch: [{ id: 'r1', operation: 'list', input: { listId: 'L' }, pages: 2, have: items.token }] }]);
    app.set([...app.rows(), { id: '2', text: 'Eggs' }]);
    socket!.tell({ stale: ['r1'] });
    await wait();
    expect(items.asks).toBe(2);
    expect(socket!.said.at(-1)).toEqual({ v: 1, have: [{ id: 'r1', token: items.token }] });
    // A re-read that comes back with the answer the page already holds (a change undone before it) is
    // still named: the scope holds the watch until it hears the page has read again (#4577).
    socket!.tell({ stale: ['r1'] });
    await wait();
    expect(items.asks).toBe(3);
    expect(socket!.said.slice(2)).toEqual([{ v: 1, have: [{ id: 'r1', token: items.token }] }]);
    items.end();
    expect(socket!.said.at(-1)).toEqual({ v: 1, unwatch: ['r1'] });
  });

  it('leaves off the clock a read the socket vouches for, until it owes an answer', async () => {
    start();
    const items = show(list());
    const n = show(count);
    await wait();
    sockets[0]!.open();
    sockets[0]!.tell({ watching: [{ id: 'r1', live: 'full' }, { id: 'r2', live: 'partly' }] });
    await wait(1_000);
    expect([items.asks, n.asks]).toEqual([1, 2]);
    // The person's own write: everything is asked for, and owed until an answer asked after it comes.
    connection.stale();
    await wait(1_000);
    expect([items.asks, n.asks]).toEqual([2, 4]);
    // Its socket gone, a read is polled as if there had never been one.
    sockets[0]!.end(1006);
    await wait(1_000);
    expect(items.asks).toBe(3);
  });

  it('holds a refusal’s token, and only the answer asked for last', async () => {
    const app = start();
    app.instead.set('count', { problem: { status: 403, detail: 'not yours' }, token: 'refused-1' });
    show(count);
    await wait();
    sockets[0]!.open();
    expect(sockets[0]!.said.at(-1)).toMatchObject({ watch: [{ id: 'r1', have: 'refused-1' }] });
    // Two asks on their way: the first answers last, and its token is not the page's.
    app.instead.delete('count');
    let release!: () => void;
    app.reply = () => new Promise<void>((r) => (release = r));
    const live = connection.live(count);
    const first = live.read();
    await wait();
    const releaseFirst = release;
    app.reply = async () => {};
    app.set([]);
    const second = live.read();
    await wait();
    await second;
    releaseFirst();
    await first;
    expect(sockets[0]!.said.filter((m) => m['have'])).toEqual([{ v: 1, have: [{ id: 'r1', token: JSON.stringify({ result: { n: 0 } }) }] }]);
  });

  it('opens again, rests or stops as the scope closes it', async () => {
    start();
    show(count);
    await wait();
    // Refused at the handshake: polled until the tab is looked at again.
    sockets[0]!.end(1006);
    await wait(120_000);
    expect(sockets).toHaveLength(1);
    look('visible');
    sockets[1]!.open();
    sockets[1]!.end(4000);
    expect(sockets).toHaveLength(3);
    sockets[2]!.open();
    sockets[2]!.end(1011);
    await wait(999);
    expect(sockets).toHaveLength(3);
    await wait(1);
    sockets[3]!.open();
    sockets[3]!.end(4001);
    look('visible');
    sockets[4]!.open();
    sockets[4]!.end(4002);
    look('visible');
    expect(sockets).toHaveLength(5);
  });

  it('tries once more on the next poll tick after poll closed an open socket, at a random point of the spread', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    look('visible');
    start(fakeApp(), 60_000);
    show(count);
    await wait();
    sockets[0]!.open();
    sockets[0]!.end(4001);
    // Polled meanwhile; the try comes on the tick (60 s from the start, 10 ms of it gone), half of the 15 s spread after it.
    await wait(59_990 + 7_499);
    expect(sockets).toHaveLength(1);
    await wait(1);
    expect(sockets).toHaveLength(2);
    // Refused this time: it rests until the tab is looked at again, whatever the ticks.
    sockets[1]!.end(1006);
    await wait(180_000);
    expect(sockets).toHaveLength(2);
    // Looked at while a tick's try is queued (ticks fall every 60 s from the start; 247.5 s are gone): it opens
    // now, and the queued try goes with the rest it ended, so a later socket's rest waits for its own tick.
    look('visible');
    sockets[2]!.open();
    sockets[2]!.end(4001);
    await wait(52_500);
    expect(sockets).toHaveLength(3);
    look('visible');
    expect(sockets).toHaveLength(4);
    sockets[3]!.open();
    sockets[3]!.end(4001);
    await wait(7_500);
    expect(sockets).toHaveLength(4);
    // A hidden tab does not try on its tick.
    look('hidden');
    await wait(180_000);
    expect(sockets).toHaveLength(4);
    random.mockRestore();
  });

  it('asks for no socket where the app serves no batch, even when the tab is looked at again', async () => {
    const app = fakeApp();
    app.status = 404;
    start(app);
    show(count);
    await wait();
    look('visible');
    await wait();
    expect([sockets.length, app.requests.at(-1)]).toEqual([0, 'count']);
  });

  it('owes a stale read in a hidden tab, and asks for it when it is looked at', async () => {
    start(fakeApp(), 60_000);
    const n = show(count);
    await wait();
    sockets[0]!.open();
    look('hidden');
    sockets[0]!.tell({ stale: ['r1'] });
    await wait();
    expect(n.asks).toBe(1);
    look('visible');
    await wait();
    expect(n.asks).toBe(2);
  });
});
