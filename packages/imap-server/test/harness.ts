/**
 * A node host for the inbound contract, enough to run a handler against a real client over a real
 * socket: no TLS (the contract says it was ended before the bytes arrive), a deadline, hold/release,
 * topics, and — like the bridge's Durable Object — a handler that is dropped and rebuilt from its saved
 * state whenever nothing is held, so a field that should have been saved is a failing test.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import type { Connection, ConnectionInfo, Handler } from '../src/index.js';

const MAX_STATE = 8 * 1024;

export interface TestHost {
  port: number;
  /** How many handler objects were made: one per connection, and one more per sleep. */
  made(): number;
  /** Connections still open. */
  open(): number;
  stop(): Promise<void>;
}

export async function serve<S>(factory: () => Handler<S>, o: { sleep?: boolean; tlsEnded?: boolean; /** Called with the size of every write the handler makes. */ onWrite?: (bytes: number) => void } = {}): Promise<TestHost> {
  let made = 0;
  const sockets = new Set<Socket>();
  const make = () => (made++, factory());
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    void run(socket);
  });

  async function run(socket: Socket): Promise<void> {
    let handler = make();
    const info: ConnectionInfo = {
      id: randomBytes(16).toString('hex'),
      serverName: 'test',
      client: { address: socket.remoteAddress ?? '', port: socket.remotePort ?? 0, vouchedBy: 'socket' },
      tlsEnded: o.tlsEnded ?? true,
    };
    let saved = JSON.stringify(handler.initial(info));
    let holds = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let chain: Promise<void> = Promise.resolve();

    const conn: Connection<S> = {
      ...info,
      get state() {
        return JSON.parse(saved) as S;
      },
      save(state) {
        const json = JSON.stringify(state);
        if (new TextEncoder().encode(json).byteLength > MAX_STATE) throw new Error('state too large');
        saved = json;
      },
      write(data) {
        // As the real host does: a write after close is dropped, not an error, so a handler that kept going would run on.
        if (closed || socket.destroyed) return Promise.resolve();
        o.onWrite?.(typeof data === 'string' ? data.length : data.byteLength);
        return new Promise((resolve) => {
          if (socket.write(data)) resolve();
          else socket.once('drain', () => resolve());
        });
      },
      close() {
        closed = true;
        clearTimeout(timer);
        socket.end();
      },
      deadline(ms) {
        clearTimeout(timer);
        if (ms !== null) timer = setTimeout(() => event((h, c) => h.timeout(c)), ms);
      },
      hold() {
        holds++;
      },
      release() {
        holds = Math.max(0, holds - 1);
      },
      async subscribe() {},
      async unsubscribe() {},
    };

    function event(f: (h: Handler<S>, c: Connection<S>) => Promise<void>): void {
      chain = chain.then(async () => {
        if (closed && !socket.writable) return;
        await f(handler, conn);
        // A host that sleeps drops the handler once nothing is held: what it kept in fields is gone.
        if (o.sleep && holds === 0) handler = make();
      });
      chain = chain.catch(() => void socket.destroy());
    }

    socket.on('data', (b) => event((h, c) => h.data(c, new Uint8Array(b))));
    socket.on('end', () => event((h, c) => h.end(c)));
    socket.on('close', () => clearTimeout(timer));
    event((h, c) => h.open(c));
  }

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('no port');
  return {
    port: addr.port,
    made: () => made,
    open: () => sockets.size,
    stop: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A bare socket for the cases a real client library would never send. */
export async function raw(port: number): Promise<{
  send(data: string | Uint8Array): void;
  /** Everything received so far, as text. */
  text(): string;
  /** Resolves with the text once `pattern` has arrived. */
  until(pattern: RegExp, ms?: number): Promise<string>;
  closed(): Promise<void>;
  destroy(): void;
}> {
  const { connect } = await import('node:net');
  const socket = connect(port, '127.0.0.1');
  socket.on('error', () => {});
  let received = '';
  let wake: (() => void)[] = [];
  socket.on('data', (b) => {
    received += b.toString('latin1');
    wake.forEach((w) => w());
  });
  const closed = new Promise<void>((r) => socket.on('close', () => r()));
  await new Promise<void>((r) => socket.once('connect', () => r()));
  return {
    send: (d) => void socket.write(d),
    text: () => received,
    until: (pattern, ms = 3000) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timed out waiting for ${pattern}; got ${JSON.stringify(received)}`)), ms);
        const check = () => {
          if (pattern.test(received)) {
            clearTimeout(t);
            resolve(received);
          }
        };
        wake.push(check);
        check();
      }),
    closed: () => closed,
    destroy: () => socket.destroy(),
  };
}
