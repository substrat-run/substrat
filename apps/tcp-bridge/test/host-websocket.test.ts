/** The inbound host answers the bridge's close at once, whatever its handler does with the news. */
import { describe, expect, it, vi } from 'vitest';
// Loaded by a path in a variable: the host is typed for workerd, and this suite for node.
const SOURCE = '../src/host-websocket.js';

describe('WebSocketHost.closed', () => {
  it('closes its end before a handler that never returns has been awaited, and always with 1000', async () => {
    const { WebSocketHost } = await import(/* @vite-ignore */ SOURCE);
    (globalThis as { WebSocketRequestResponsePair?: unknown }).WebSocketRequestResponsePair ??= class {};
    const ctx = {
      setWebSocketAutoResponse: () => {},
      storage: { get: async () => undefined, put: async () => {}, setAlarm: async () => {} },
    };
    const host = new WebSocketHost({
      ctx: ctx as never,
      factory: () => ({ initial: () => ({}), closed: () => new Promise<void>(() => {}) }) as never,
      topics: { add: async () => {}, remove: async () => {} },
    });
    const ws = {
      close: vi.fn(),
      deserializeAttachment: () => ({ info: { id: 'c' }, state: {}, topics: [], out: 0, held: false }),
    };
    void host.closed(ws as never, 'peer'); // never settles: the handler hangs
    expect(ws.close).toHaveBeenCalledTimes(1);
    expect(ws.close).toHaveBeenCalledWith(1000, 'closed');
  });
});
