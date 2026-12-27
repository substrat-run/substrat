/**
 * The page's half of the signal socket (RFC live-client §4 and §5, #4361 row 6). One socket per
 * connection, which is one app and so one scope. It carries no data: the scope says which read to ask
 * for again (`stale`) and how far the socket may be trusted for each (`watching`), and the page says
 * which reads it shows (`watch`) and the token of each answer it holds (`have`).
 *
 * Each value has one owner. The token is the page's, and `have` tells the scope. The mark is the scope's,
 * and `watching` tells the page. A read the socket has confirmed (`full`) is left off the interval until
 * it owes an answer; everything else is polled as if there were no socket, so a lost signal costs time
 * and never correctness.
 */
import type { ReadOf } from './types.js';

/** What the scope says of a watched read: `full` is trusted, `partly` and `poll` are polled too. */
export type LiveMark = 'full' | 'partly' | 'poll';

/** The close codes the scope uses; kernel's `READ_SIGNAL_CLOSE`. */
const CLOSE = { again: 4000, poll: 4001, reload: 4002, tooMany: 4429 } as const;
const VERSION = 1;
/** Most watches one message names; the scope reads no more. */
const PER_MESSAGE = 64;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 60_000;
/**
 * A socket the scope closed with `poll` after it had opened is tried once more on the next poll tick,
 * after up to this long at random, so pages closed together after a restart do not reopen together.
 */
const RETRY_SPREAD_MS = 15_000;

/** What a page needs of a socket: the browser's `WebSocket` has it. */
export interface SignalSocket {
  send(data: string): void;
  close(code?: number): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { readonly data: unknown }) => void) | null;
  onclose: ((ev: { readonly code: number }) => void) | null;
}

export interface SignalOptions {
  /** Where the socket is: `/api/reads` on the page's own origin unless said. `false` turns it off. */
  readonly signals?: string | false;
  /** For a test: how a socket is opened. The browser's `WebSocket` by default. */
  readonly openSocket?: (url: string) => SignalSocket;
}

interface Watched {
  readonly id: string;
  readonly read: ReadOf<unknown>;
  readonly fns: Set<() => void>;
  pages: number;
  /** The token of the answer the page holds, for `pages`. */
  token: string | undefined;
  /** The latest ask whose answer counts: of two on their way, the one asked for last. */
  answered: number;
  mark: LiveMark | undefined;
  /** Something may have changed since the last answer: a `stale`, the person's own write, an ask that failed. */
  owedSince: number | undefined;
}

export interface Signals {
  /** A part of the page shows `read`, and `fn` is how it is asked for again. */
  watch(read: ReadOf<unknown>, key: string, fn: () => void): () => void;
  /** An ask for `key` is on its way: its number, to hand back with the answer. */
  asking(key: string, pages: number): number;
  /** The answer to ask `n` came, with its token; `undefined` when it has none, or failed. */
  answered(key: string, n: number, token: string | undefined, failed: boolean): void;
  /** Everything shown is owed an answer: the person's own write. */
  owe(): void;
  /** The callbacks to call: on `everything`, all of them; else those the socket does not vouch for. */
  due(everything: boolean): (() => void)[];
  /** The tab is looked at again: a socket that gave up may try once more. */
  lookedAt(): void;
  /** The poll interval ticked with the tab shown: a socket closed with `poll` after it opened tries once more. */
  tick(): void;
  /**
   * Whether the app answered a batch. No socket opens before one has: an app that serves no batch
   * at `/api/reads` serves no socket there either, so it is never asked for one.
   */
  served(batch: boolean): void;
  close(): void;
}

export function signalsFor(options: SignalOptions): Signals {
  const byKey = new Map<string, Watched>();
  const byId = new Map<string, Watched>();
  let asks = 0;
  let ids = 0;
  let socket: SignalSocket | undefined;
  let open = false;
  /**
   * Why no socket is opened now: `later` until the tab is looked at again, `retry` until the next poll tick
   * too, `never` for this page's life.
   */
  let resting: 'later' | 'retry' | 'never' | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retryMs = FIRST_RETRY_MS;
  let closed = false;
  /** Whether the app answered a batch; `undefined` until it has said either way. */
  let batch: boolean | undefined;

  const url = (() => {
    if (options.signals === false) return undefined;
    const at = typeof location === 'undefined' ? undefined : location.href;
    if (!at && !options.openSocket) return undefined;
    const target = new URL(options.signals ?? '/api/reads', at ?? 'http://localhost/');
    target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
    return target.href;
  })();
  const openSocket =
    options.openSocket ??
    (typeof WebSocket === 'undefined' ? undefined : (to: string) => new WebSocket(to) as unknown as SignalSocket);

  const say = (message: Record<string, unknown>) => socket?.send(JSON.stringify({ v: VERSION, ...message }));
  const watchOf = (w: Watched) => ({
    id: w.id,
    operation: w.read.operation,
    ...(w.read.input === undefined ? {} : { input: w.read.input }),
    ...(w.read.paged ? { pages: w.pages } : {}),
    ...(w.token === undefined ? {} : { have: w.token }),
  });
  const sendWatches = (list: readonly Watched[]) => {
    if (!open) return;
    for (let i = 0; i < list.length; i += PER_MESSAGE) say({ watch: list.slice(i, i + PER_MESSAGE).map(watchOf) });
  };

  const onMessage = (data: unknown) => {
    let message: { v?: unknown; watching?: unknown; stale?: unknown };
    try {
      message = JSON.parse(String(data)) as typeof message;
    } catch {
      return;
    }
    if (message.v !== VERSION) return;
    if (Array.isArray(message.watching)) {
      for (const item of message.watching as { id?: unknown; live?: unknown }[]) {
        const w = byId.get(String(item.id));
        if (w && (item.live === 'full' || item.live === 'partly' || item.live === 'poll')) w.mark = item.live;
      }
    }
    if (Array.isArray(message.stale)) {
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      for (const id of message.stale) {
        const w = byId.get(String(id));
        if (!w) continue;
        w.owedSince = asks;
        // A hidden tab asks for nothing; it owes, and asks when it is looked at.
        if (!hidden) for (const fn of [...w.fns]) fn();
      }
    }
  };

  const connect = () => {
    if (closed || socket || resting || batch !== true || !url || !openSocket || byKey.size === 0) return;
    let opened = false;
    const s = openSocket(url);
    socket = s;
    s.onopen = () => {
      if (socket !== s) return;
      open = opened = true;
      retryMs = FIRST_RETRY_MS;
      sendWatches([...byKey.values()].filter((w) => !w.read.alone));
    };
    s.onmessage = (ev) => {
      if (socket === s) onMessage(ev.data);
    };
    s.onclose = (ev) => {
      if (socket !== s) return;
      socket = undefined;
      open = false;
      // The marks were the socket's: without it, everything is polled.
      for (const w of byKey.values()) w.mark = undefined;
      if (closed) return;
      if (ev.code === CLOSE.reload) resting = 'never';
      // A scope that served the socket and then could not may be back soon (a restart): its pages poll, and
      // try once more on the next tick. A refused try rests until the tab is looked at again.
      else if (ev.code === CLOSE.poll && opened) resting = 'retry';
      else if (ev.code === CLOSE.poll || ev.code === CLOSE.tooMany || !opened) resting = 'later';
      else if (ev.code === CLOSE.again) connect();
      else {
        retry = setTimeout(() => {
          retry = undefined;
          connect();
        }, retryMs);
        retryMs = Math.min(retryMs * 2, LAST_RETRY_MS);
      }
    };
  };

  return {
    watch(read, key, fn) {
      let w = byKey.get(key);
      if (!w) {
        w = { id: `r${++ids}`, read, fns: new Set(), pages: 1, token: undefined, answered: 0, mark: undefined, owedSince: undefined };
        byKey.set(key, w);
        byId.set(w.id, w);
        if (!read.alone) sendWatches([w]);
        connect();
      }
      const own = () => fn();
      const mine = w;
      mine.fns.add(own);
      return () => {
        mine.fns.delete(own);
        if (mine.fns.size > 0 || byKey.get(key) !== mine) return;
        byKey.delete(key);
        byId.delete(mine.id);
        if (open && !read.alone) say({ unwatch: [mine.id] });
      };
    },
    asking(key, pages) {
      const n = ++asks;
      const w = byKey.get(key);
      if (w && w.pages !== pages) {
        // Another number of pages is another watch: what was kept for the old one says nothing of it.
        w.pages = pages;
        w.token = undefined;
        w.mark = undefined;
        if (!w.read.alone) sendWatches([w]);
      }
      return n;
    },
    answered(key, n, token, failed) {
      const w = byKey.get(key);
      if (!w || n < w.answered) return;
      if (failed) {
        w.owedSince ??= n;
        return;
      }
      w.answered = n;
      // The ask a `stale` (or an own write) was owed. The scope waits for a `have` after it even when
      // the answer came back the same (a change undone before the re-read), or it says nothing more (#4577).
      const owed = w.owedSince !== undefined && n > w.owedSince;
      if (owed) w.owedSince = undefined;
      if (token === undefined || (token === w.token && !owed)) return;
      w.token = token;
      if (open && !w.read.alone) say({ have: [{ id: w.id, token }] });
    },
    owe() {
      for (const w of byKey.values()) w.owedSince = asks;
    },
    due(everything) {
      const fns: (() => void)[] = [];
      for (const w of byKey.values()) {
        // Vouched for only while the scope knows the answer the page holds: one with no token it cannot compare.
        if (!everything && open && w.mark === 'full' && w.token !== undefined && w.owedSince === undefined) continue;
        fns.push(...w.fns);
      }
      return fns;
    },
    lookedAt() {
      if (resting === 'retry' && retry) {
        // The try a tick queued is this one: left queued, it would end a later socket's rest early.
        clearTimeout(retry);
        retry = undefined;
      }
      if (resting === 'later' || resting === 'retry') resting = undefined;
      connect();
    },
    tick() {
      if (resting !== 'retry' || retry) return;
      retry = setTimeout(() => {
        retry = undefined;
        if (resting === 'retry') resting = undefined;
        connect();
      }, Math.random() * RETRY_SPREAD_MS);
    },
    served(answered) {
      // Once only: a batch refused once is not asked for again (`together` in the core), so neither is a
      // socket, and a later answer must not cut a retry's wait short.
      if (batch !== undefined) return;
      batch = answered;
      connect();
    },
    close() {
      closed = true;
      if (retry) clearTimeout(retry);
      socket?.close(1000);
      socket = undefined;
      open = false;
    },
  };
}
