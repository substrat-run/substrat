/**
 * The inbound contract (`inbound.ts`) over a raw socket handed to a Worker's `connect()` handler,
 * the way Cloudflare Spectrum calls it (traffic_type "worker") and the way workerd calls it for a
 * `tcp` socket in its config. docs/rfc/region-tcp-bridge.md §14.
 *
 * Nothing here sleeps: the invocation lasts as long as the connection, so `hold`/`release` cost
 * nothing and `save` is kept in memory. A topic subscription is whatever `topics.open` makes it;
 * the trial backend opens a WebSocket to the mailbox, from this invocation, so its messages arrive
 * in the context that owns the socket.
 *
 * Drain: neither Spectrum nor workerd tells a `connect()` invocation that it is about to end, so
 * the host offers `requestDrain()` for an operator path (the trial backend's admin route), and
 * each connection polls the flag from its own context, never another request's.
 */
import type { HandlerFactory, Inbound, InboundInfo } from '@substrat-run/inbound-connection/inbound';
import { checkStateSize } from '@substrat-run/inbound-connection/inbound';
import { MAX_FRAME } from '@substrat-run/inbound-connection/wire';

export interface SocketTopics {
  /** Starts delivering `topic`'s messages to `deliver`; returns what stops it. */
  open(topic: string, deliver: (payload: unknown) => void): Promise<() => void>;
}

export interface SocketHostOptions<S> {
  factory: HandlerFactory<S>;
  /** From the Spectrum application or the workerd socket this handler serves; the socket carries no SNI. */
  serverName: string;
  /** True when the edge or workerd ended TLS before `connect()` (Spectrum `tls: flexible`, workerd `tlsOptions`). */
  tlsEnded: boolean;
  topics: SocketTopics;
  /** How often a connection looks at the drain flag. */
  pollMs?: number;
}

let draining = false;

/** Asks every open connection to say goodbye in its protocol and close. */
export function requestDrain(): void {
  draining = true;
}

/** Splits `host:port`, `[v6]:port`, or nothing at all (Spectrum may not know the client). */
function peer(remote: string | undefined): { address: string; port: number } {
  if (!remote) return { address: '', port: 0 };
  const m = /^\[?(.*?)\]?:(\d+)$/.exec(remote);
  return m ? { address: m[1]!, port: Number(m[2]) } : { address: remote, port: 0 };
}

function newId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Serves one connection. Resolve the returned promise and the socket closes, so it lasts as long as the connection. */
export async function serveSocket<S>(socket: Socket, o: SocketHostOptions<S>): Promise<void> {
  const opened = await socket.opened;
  const info: InboundInfo = {
    id: newId(),
    serverName: o.serverName,
    client: { ...peer(opened.remoteAddress), vouchedBy: 'socket' },
    tlsEnded: o.tlsEnded,
  };
  const handler = o.factory();
  let state = handler.initial(info);
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const subs = new Map<string, () => void>();
  let closed = false;
  let chain = Promise.resolve();
  let closeReason = 'peer';
  let onClosed: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadlineGen = 0;
  const whenClosed = new Promise<void>((r) => (onClosed = r));

  const shut = (reason: string) => {
    if (closed) return;
    closed = true;
    closeReason = reason;
    onClosed();
    if (timer !== undefined) clearTimeout(timer);
    for (const stop of subs.values()) stop();
    subs.clear();
    reader.cancel().catch(() => {});
    // Let queued bytes (a BYE) out first, unless the connection already failed.
    const flushed = reason === 'error' ? Promise.resolve() : writer.close().catch(() => {});
    void flushed.finally(() => socket.close().catch(() => {}));
  };

  const c: Inbound<S> = {
    ...info,
    get state() {
      return state;
    },
    save(s: S) {
      checkStateSize(s);
      state = s;
    },
    async write(data) {
      if (closed) return;
      const b = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      // The stream's own back-pressure: each write resolves once the socket took it.
      for (let i = 0; i < b.byteLength; i += MAX_FRAME) await writer.write(b.subarray(i, Math.min(i + MAX_FRAME, b.byteLength)));
    },
    close: shut,
    deadline(ms) {
      // A timer that fired while the handler was busy queues its `timeout` behind that event; a
      // deadline set or cleared meanwhile makes it stale, so it checks the generation it was armed in.
      const gen = ++deadlineGen;
      if (timer !== undefined) clearTimeout(timer);
      timer = ms === null ? undefined : setTimeout(() => void run(() => (gen === deadlineGen ? handler.timeout(c) : Promise.resolve())), ms);
    },
    hold() {},
    release() {},
    async subscribe(topic) {
      if (subs.has(topic) || closed) return;
      const stop = await o.topics.open(topic, (payload) => run(() => handler.notify(c, topic, payload)));
      subs.set(topic, stop);
    },
    async unsubscribe(topic) {
      subs.get(topic)?.();
      subs.delete(topic);
    },
  };

  const run = (f: () => Promise<void>): Promise<void> => {
    chain = chain
      .then(() => (closed ? undefined : f()))
      .catch((e) => {
        // The error's name only: its message may quote protocol text.
        log({ event: 'inbound-error', via: 'connect', connection: info.id, error: e instanceof Error ? e.name : 'unknown' });
        shut('error');
      });
    return chain;
  };

  const poll = setInterval(() => {
    if (draining && !closed) {
      clearInterval(poll);
      void run(() => handler.drain(c));
    }
  }, o.pollMs ?? 1000);

  log({ event: 'inbound-open', via: 'connect', connection: info.id, client: info.client.address, serverName: info.serverName });
  try {
    await run(() => handler.open(c));
    while (!closed) {
      const r = await reader.read().catch(() => ({ done: true as const, value: undefined }));
      if (r.done) {
        if (!closed) await run(() => handler.end(c));
        // A half-close ends reading only: the handler may still write (a notification, its last
        // words), so the invocation lasts until it, or the socket, closes.
        if (!closed) await Promise.race([whenClosed, socket.closed.catch(() => {})]);
        break;
      }
      // The next read waits for this one: that is the back-pressure towards the client.
      await run(() => handler.data(c, r.value));
    }
    await chain;
  } finally {
    clearInterval(poll);
    shut(closeReason);
    try {
      await handler.closed?.(c, closeReason);
    } catch (e) {
      log({ event: 'inbound-error', via: 'connect', connection: info.id, error: `closed: ${e instanceof Error ? e.name : 'unknown'}` });
    }
    log({ event: 'inbound-close', via: 'connect', connection: info.id, reason: closeReason });
  }
}

function log(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...fields }));
}
