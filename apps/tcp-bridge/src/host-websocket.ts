/**
 * The inbound contract (`inbound.ts`) over the region bridge's WebSocket, inside a Durable Object
 * that accepts it with the Hibernation API. The object may sleep whenever the handler has called
 * `release()`; state saved with `save()` rides in the WebSocket's attachment and comes back when an
 * event wakes it. docs/rfc/region-tcp-bridge.md §5, §6 and §14.
 *
 * The owning Durable Object forwards to this: `fetch` → `accept`, `webSocketMessage` → `message`,
 * `webSocketClose` and `webSocketError` → `closed`, its notification RPC → `notify`, `alarm` →
 * `alarm`. The handler's deadline is the object's alarm, so it holds across a sleep.
 *
 * An eviction can also come while the handler holds unsaved bytes (a runtime update, memory
 * pressure, the 15 minutes a timer keeps an object). Whether it was holding is in the attachment,
 * and a wake that finds it was closes the connection ("state lost") rather than parse the rest of
 * a literal as commands.
 */
import type { HandlerFactory, Inbound, InboundHandler, InboundInfo } from './inbound.js';
import { checkStateSize } from './inbound.js';
import { MAX_FRAME, MAX_SKEW_MS, PING, PONG, WINDOW, parseControl } from './wire.js';

export interface Topics {
  /** Arrange for what is published to `topic` to reach this object's `notify`. */
  add(topic: string, connection: string): Promise<void>;
  remove(topic: string, connection: string): Promise<void>;
}

export interface WebSocketHostOptions<S> {
  ctx: DurableObjectState;
  factory: HandlerFactory<S>;
  topics: Topics;
  /** Tests: behave as if the object slept after every event that left nothing held, so a handler that kept state in memory fails. */
  sleepOnRelease?: boolean;
}

interface Attachment<S> {
  info: InboundInfo;
  state: S;
  topics: string[];
  /** Bytes sent to the bridge and not yet credited, as of the last event: the window survives a sleep. */
  out: number;
  /** Whether the handler holds unsaved bytes: a wake that finds this set cannot rebuild it. */
  held: boolean;
  /** When the handler's `timeout` is due, and when the object's alarm is set for (epoch ms). */
  deadline?: number;
  alarmAt?: number;
  /** What the bridge offered on the upgrade (`x-bridge-features`); `signedIn()` sends only what was offered. */
  features?: string[];
  /** Counts `deadline()` calls, so a `timeout` queued behind a busy handler can tell it went stale. */
  deadlineGen?: number;
}

/** What lives only while the object is awake. Gone after a sleep, rebuilt by `memory()`. */
interface Awake<S> {
  handler: InboundHandler<S>;
  sent: number;
  credited: number;
  waiters: (() => void)[];
  chain: Promise<void>;
  /** Events queued or running; the handler is dropped only when none are. */
  pending: number;
  held: number;
  closed: boolean;
  keepAwake?: ReturnType<typeof setInterval>;
}

/** The replay marker's key; its value is the time (epoch ms) it must be kept until. */
const USED = 'used';

export class WebSocketHost<S> {
  private awake = new Map<WebSocket, Awake<S>>();

  constructor(private readonly o: WebSocketHostOptions<S>) {
    o.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  /** Accepts the bridge's WebSocket for a connection whose upgrade was already verified. */
  async accept(info: InboundInfo, features: readonly string[] = []): Promise<Response> {
    // The connection id names this object, so a replayed upgrade lands here and is refused.
    if (await this.o.ctx.storage.get(USED)) return new Response('replayed', { status: 409 });
    // The marker holds the time it must be kept until. The upgrade's signed time is within
    // ±MAX_SKEW_MS of now, so a replay of it is accepted for at most 2 × MAX_SKEW_MS from here;
    // the third is margin. Nothing clears the marker before then, whatever else ends.
    await this.o.ctx.storage.put(USED, Date.now() + 3 * MAX_SKEW_MS);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.o.ctx.acceptWebSocket(server);
    const handler = this.o.factory();
    const att: Attachment<S> = { info, state: handler.initial(info), topics: [], out: 0, held: false, features: [...features] };
    server.serializeAttachment(att);
    this.awake.set(server, this.fresh(handler));
    this.run(server, (h, c) => h.open(c));
    return new Response(null, { status: 101, webSocket: client });
  }

  async message(ws: WebSocket, msg: string | ArrayBuffer): Promise<void> {
    const m = this.memory(ws);
    if (typeof msg === 'string') {
      const c = parseControl(msg);
      if (!c) {
        this.shut(m);
        return ws.close(1002, 'protocol');
      }
      if (c.t === 'credit') {
        // Outside the event queue, so a handler waiting for credit can resume.
        m.credited += c.n;
        this.persistWindow(ws, m);
        this.wake(m);
      } else if (c.t === 'eof') {
        await this.run(ws, (h, cn) => h.end(cn));
      } else if (c.t === 'drain') {
        await this.run(ws, (h, cn) => h.drain(cn));
      }
      return;
    }
    const bytes = new Uint8Array(msg);
    await this.run(ws, async (h, c) => {
      await h.data(c, bytes);
      // Credit once the handler has taken the bytes, so frames queued behind a blocked handler
      // stay within the bridge's window.
      if (!m.closed) ws.send(JSON.stringify({ t: 'credit', n: bytes.byteLength }));
    });
  }

  async closed(ws: WebSocket, reason = 'peer'): Promise<void> {
    // Answers the close before anything is awaited, so a handler that hangs cannot delay it. Always 1000: 1005 and 1006 are never sent.
    try {
      ws.close(1000, 'closed');
    } catch {
      // already closed
    }
    const att = ws.deserializeAttachment() as Attachment<S>;
    const m = this.awake.get(ws);
    if (m) this.shut(m);
    // At most once, though a close and an error may both arrive: the marker is in storage, so it holds across a sleep.
    if (!(await this.o.ctx.storage.get('ended'))) {
      await this.o.ctx.storage.put('ended', true);
      const mem = m ?? this.fresh(this.o.factory(), att.out);
      mem.closed = true;
      try {
        await mem.chain; // events still running finish first
        await mem.handler.closed?.(this.view(ws, mem), reason);
      } catch (e) {
        log({ event: 'inbound-error', via: 'bridge', connection: att.info.id, error: `closed: ${errorName(e)}` });
      }
    }
    try {
      await Promise.all(att.topics.map((t) => this.o.topics.remove(t, att.info.id)));
    } catch (e) {
      log({ event: 'inbound-error', via: 'bridge', connection: att.info.id, error: `unsubscribe: ${errorName(e)}` });
    } finally {
      if (m?.keepAwake) clearInterval(m.keepAwake);
      this.awake.delete(ws);
      log({ event: 'inbound-close', via: 'bridge', connection: att.info.id, reason: 'peer' });
      // Keep the replay marker well past the signature's freshness window (±MAX_SKEW_MS), then
      // forget the connection.
      await this.o.ctx.storage.setAlarm(Date.now() + 3 * MAX_SKEW_MS);
    }
  }

  async notify(topic: string, payload: unknown): Promise<void> {
    const ws = this.o.ctx.getWebSockets()[0];
    if (!ws) throw new Error('gone');
    await this.run(ws, (h, c) => h.notify(c, topic, payload));
  }

  async alarm(): Promise<void> {
    const ws = this.o.ctx.getWebSockets()[0];
    if (!ws) {
      // No socket: the connection ended, or is ending (a deadline alarm can fire while `closed`
      // runs). Forget it only once the marker's time has passed, or a replay would be accepted.
      const until = await this.o.ctx.storage.get<number | boolean>(USED);
      if (typeof until === 'number' && until > Date.now()) return this.o.ctx.storage.setAlarm(until);
      return this.o.ctx.storage.deleteAll();
    }
    const a = ws.deserializeAttachment() as Attachment<S>;
    if (a.deadline === undefined) return;
    if (a.deadline > Date.now()) {
      // Moved later since the alarm was set: sleep until then.
      a.alarmAt = a.deadline;
      ws.serializeAttachment(a);
      return this.o.ctx.storage.setAlarm(a.deadline);
    }
    a.deadline = a.alarmAt = undefined;
    ws.serializeAttachment(a);
    const gen = a.deadlineGen;
    // Queued behind any event in progress: one that set or cleared the deadline meanwhile wins.
    await this.run(ws, (h, c) => ((ws.deserializeAttachment() as Attachment<S>).deadlineGen === gen ? h.timeout(c) : Promise.resolve()));
  }

  /** Tests: forget everything in memory, as an eviction does, whether or not the handler holds. */
  evict(): void {
    for (const m of this.awake.values()) if (m.keepAwake) clearInterval(m.keepAwake);
    this.awake.clear();
  }

  private fresh(handler: InboundHandler<S>, out = 0): Awake<S> {
    return { handler, sent: out, credited: 0, waiters: [], chain: Promise.resolve(), pending: 0, held: 0, closed: false };
  }

  private wake(m: Awake<S>): void {
    const w = m.waiters;
    m.waiters = [];
    w.forEach((f) => f());
  }

  /** No more writes: pending ones fail rather than wait for credit that will not come. */
  private shut(m: Awake<S>): void {
    m.closed = true;
    this.wake(m);
  }

  private persistWindow(ws: WebSocket, m: Awake<S>): void {
    const a = ws.deserializeAttachment() as Attachment<S>;
    const out = Math.max(0, m.sent - m.credited);
    if (a.out !== out) {
      a.out = out;
      ws.serializeAttachment(a);
    }
  }

  /** The awake part for `ws`, rebuilt with a new handler if the object slept since the last event. */
  private memory(ws: WebSocket): Awake<S> {
    let m = this.awake.get(ws);
    if (!m) {
      const a = ws.deserializeAttachment() as Attachment<S>;
      m = this.fresh(this.o.factory(), a.out);
      this.awake.set(ws, m);
      if (a.held) {
        // The bytes it held are gone: anything that follows would be parsed out of context.
        log({ event: 'inbound-close', via: 'bridge', connection: a.info.id, reason: 'state lost' });
        this.shut(m);
        ws.close(1011, 'state lost');
      } else {
        log({ event: 'inbound-wake', via: 'bridge', connection: a.info.id });
      }
    }
    return m;
  }

  /** Runs one handler event, after the previous one, with a view of the connection. */
  private run(ws: WebSocket, f: (h: InboundHandler<S>, c: Inbound<S>) => Promise<void>): Promise<void> {
    const m = this.memory(ws);
    m.pending++;
    m.chain = m.chain
      .then(() => (m.closed ? undefined : f(m.handler, this.view(ws, m))))
      .catch((e) => {
        if (m.closed) return;
        // The error's name only: its message may quote protocol text.
        log({ event: 'inbound-error', via: 'bridge', connection: this.info(ws).id, error: errorName(e) });
        this.shut(m);
        ws.close(1011, 'error');
      })
      .finally(() => {
        m.pending--;
        if (!m.closed) this.persistWindow(ws, m);
        // A simulated sleep: once the queue is empty and nothing is held, as a real hibernation may.
        if (this.o.sleepOnRelease && m.pending === 0 && m.held === 0 && this.awake.get(ws) === m) this.awake.delete(ws);
      });
    return m.chain;
  }

  private markHeld(ws: WebSocket, held: boolean): void {
    const a = ws.deserializeAttachment() as Attachment<S>;
    a.held = held;
    ws.serializeAttachment(a);
  }

  private info(ws: WebSocket): InboundInfo {
    return (ws.deserializeAttachment() as Attachment<S>).info;
  }

  private view(ws: WebSocket, m: Awake<S>): Inbound<S> {
    const host = this;
    const att = () => ws.deserializeAttachment() as Attachment<S>;
    const info = att().info;
    const write = async (data: Uint8Array | string) => {
      const b = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      for (let i = 0; i < b.byteLength; i += MAX_FRAME) {
        const part = b.subarray(i, Math.min(i + MAX_FRAME, b.byteLength));
        while (!m.closed && m.sent - m.credited + part.byteLength > WINDOW) await new Promise<void>((r) => m.waiters.push(r));
        if (m.closed) throw new Error('connection closed');
        ws.send(part);
        m.sent += part.byteLength;
      }
    };
    return {
      ...info,
      get state() {
        return att().state;
      },
      save(state: S) {
        checkStateSize(state);
        const a = att();
        a.state = state;
        ws.serializeAttachment(a);
      },
      write,
      close(reason: string) {
        if (m.closed) return;
        host.shut(m);
        log({ event: 'inbound-close', via: 'bridge', connection: info.id, reason });
        // Every write already went out with ws.send, so the bridge has them before the close frame.
        ws.close(1000, reason.slice(0, 120));
      },
      deadline(ms: number | null) {
        const a = att();
        const now = Date.now();
        a.deadline = ms === null ? undefined : now + ms;
        a.deadlineGen = (a.deadlineGen ?? 0) + 1;
        // An alarm already due no later than the new deadline will find it; only an earlier one is set.
        if (a.deadline !== undefined && (a.alarmAt === undefined || a.alarmAt < now || a.alarmAt > a.deadline)) {
          a.alarmAt = a.deadline;
          void host.o.ctx.storage.setAlarm(a.deadline);
        }
        ws.serializeAttachment(a);
      },
      hold() {
        // A pending interval keeps a Durable Object from hibernating.
        if (m.held++ === 0) {
          m.keepAwake = setInterval(() => {}, 30_000);
          host.markHeld(ws, true);
        }
      },
      release() {
        if (m.held === 0) return;
        if (--m.held === 0) {
          if (m.keepAwake) clearInterval(m.keepAwake);
          m.keepAwake = undefined;
          host.markHeld(ws, false);
        }
      },
      signedIn() {
        // Idempotent at the bridge, so a handler that wakes and says it again does no harm.
        if (!m.closed && att().features?.includes('auth')) ws.send(JSON.stringify({ t: 'auth' }));
      },
      async subscribe(topic: string) {
        const a = att();
        if (!a.topics.includes(topic)) {
          a.topics.push(topic);
          ws.serializeAttachment(a);
        }
        await host.o.topics.add(topic, info.id);
      },
      async unsubscribe(topic: string) {
        const a = att();
        a.topics = a.topics.filter((t) => t !== topic);
        ws.serializeAttachment(a);
        await host.o.topics.remove(topic, info.id);
      },
    };
  }
}

function errorName(e: unknown): string {
  return e instanceof Error ? e.name : 'unknown';
}

function log(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...fields }));
}
