/**
 * The replay marker of `WebSocketHost` (host-websocket.ts): a second upgrade with the same connection
 * id is refused for as long as its signature could be replayed, even when the handler's deadline
 * alarm fires while `closed()` is still running, and the object's storage is empty once that time
 * has passed. The Durable Object state is a fake; the time is set, never waited for.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocketHost } from '../src/host-websocket.js';
import type { InboundHandler, InboundInfo } from '../src/inbound.js';
import { MAX_SKEW_MS } from '../src/wire.js';

class FakeSocket {
  private att: unknown;
  serializeAttachment(v: unknown): void {
    this.att = structuredClone(v);
  }
  deserializeAttachment(): unknown {
    return structuredClone(this.att);
  }
  send(): void {}
  close(): void {}
}

/** What the host uses of a Durable Object's state: storage, its alarm, and the accepted sockets. */
function fakeState() {
  const data = new Map<string, unknown>();
  const sockets: FakeSocket[] = [];
  let alarm: number | null = null;
  const ctx = {
    setWebSocketAutoResponse() {},
    acceptWebSocket: (ws: FakeSocket) => void sockets.push(ws),
    getWebSockets: () => sockets,
    storage: {
      get: async (k: string) => data.get(k),
      put: async (k: string, v: unknown) => void data.set(k, v),
      deleteAll: async () => data.clear(),
      setAlarm: async (t: number) => void (alarm = t),
    },
  };
  return { ctx, data, sockets, alarm: () => alarm };
}

const info: InboundInfo = { id: '0'.repeat(32), serverName: 'imap-test', client: { address: '192.0.2.10', port: 1, vouchedBy: 'bridge-signature' }, tlsEnded: true };
const DEADLINE_MS = 1_000;

let closing: (() => void) | undefined;
const handler = (): InboundHandler<object> => ({
  initial: () => ({}),
  open: async (c) => c.deadline(DEADLINE_MS),
  data: async () => {},
  end: async () => {},
  drain: async () => {},
  notify: async () => {},
  timeout: async () => {},
  closed: () => new Promise<void>((r) => (closing = r)),
});

beforeEach(() => {
  closing = undefined;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  // Node's own Response refuses status 101, and it has no WebSocketPair.
  vi.stubGlobal('WebSocketRequestResponsePair', class {});
  vi.stubGlobal('WebSocketPair', class { 0 = new FakeSocket(); 1 = new FakeSocket(); });
  vi.stubGlobal('Response', class { constructor(_b: unknown, readonly init: { status: number }) {} get status() { return this.init.status; } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function closedWhileDeadlineFires() {
  const s = fakeState();
  const host = new WebSocketHost({ ctx: s.ctx as unknown as DurableObjectState, factory: handler, topics: { add: async () => {}, remove: async () => {} } });
  expect((await host.accept(info)).status).toBe(101);
  await vi.waitFor(() => expect(s.alarm()).toBe(DEADLINE_MS)); // the handler's deadline is the object's alarm
  // The peer closes: the runtime no longer lists the socket, and the handler's `closed` is still running.
  const ws = s.sockets.pop()!;
  vi.setSystemTime(DEADLINE_MS);
  const ending = host.closed(ws as unknown as WebSocket);
  await vi.waitFor(() => expect(closing).toBeTypeOf('function'));
  await host.alarm(); // the deadline alarm, meanwhile
  return { s, host, ending };
}

it('refuses a second upgrade of the same connection when the deadline alarm fired during closed()', async () => {
  const { host, ending } = await closedWhileDeadlineFires();
  expect((await host.accept(info)).status).toBe(409);
  closing!();
  await ending;
});

it('leaves the object empty once the marker has outlived the signature, and not before', async () => {
  const { s, host, ending } = await closedWhileDeadlineFires();
  closing!();
  await ending;
  vi.setSystemTime(3 * MAX_SKEW_MS - 1); // an alarm before the marker's time keeps it, and comes back
  await host.alarm();
  expect(s.data.has('used')).toBe(true);
  vi.setSystemTime(s.alarm()!);
  await host.alarm();
  expect(s.data.size).toBe(0);
});
