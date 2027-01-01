/**
 * The TCP bridge: a workerd worker whose `connect()` handler carries one accepted connection to
 * the app over one signed outbound WebSocket. It moves bytes and knows no mail protocol; the app
 * decides everything a protocol decides. It keeps no state beyond counters for its limits, so it
 * runs on each region node as a plain `workerd serve`, without the cluster.
 * docs/rfc/region-tcp-bridge.md.
 *
 * Bindings: CONFIG (json, see `BridgeConfig`), SIGNING_KEY (text: the node's Ed25519 private
 * key as a JWK). The admin `fetch()` is served on a loopback socket only: GET /health,
 * POST /drain.
 */
import { Admission, type Ticket } from './admission.js';
import { BufferBudget } from './budget.js';
import { DEFAULT_LIMITS, configProblems, type BridgeConfig, type Limits } from './config.js';
import { HEADER, MAX_FRAME, OFFERED_FEATURES, PING, WINDOW, importSigningKey, parseControl, signClaim } from './wire.js';

export type { BridgeConfig, Limits, Listener } from './config.js';

interface Env {
  CONFIG: BridgeConfig;
  SIGNING_KEY: string;
}

type CloseReason = 'client' | 'app' | 'app lost' | 'idle' | 'stall' | 'drain' | 'error' | 'protocol' | 'budget' | 'evicted';

// One isolate serves every connection on the node, so module state is the node's state.
/** Open connections by id → listener name, for /health. Counted from admission, as `admission` counts them. */
const open = new Map<string, string>();
let admission: Admission | undefined;
let budget: BufferBudget | undefined;
let lastSweep = 0;
let draining = false;
let signingKey: Promise<CryptoKey> | undefined;

/**
 * The node's key, imported once. A parse error would quote part of the key in its message, so
 * the error is replaced with a fixed one before anything can log it.
 */
function nodeKey(env: Env): Promise<CryptoKey> {
  signingKey ??= (async () => {
    try {
      return await importSigningKey(JSON.parse(env.SIGNING_KEY) as JsonWebKey);
    } catch {
      throw new Error('signing key unreadable');
    }
  })();
  return signingKey;
}
/**
 * No stack traces are captured, so that nothing of a connection is left open after it ends: an error the runtime
 * makes itself when a socket ends under a write would otherwise carry the pump's frames. Clearing the stack in every
 * `catch` of the pump would do the same, but only for as long as no catch is missed. The limit is the isolate's,
 * and its cost is that an uncaught error is reported without file and line. Nothing here logs a stack: `log` is given
 * `String(e)`.
 */
(Error as unknown as { stackTraceLimit: number }).stackTraceLimit = 0;
let seq = 0;
/** Frames from the app this version does not know, ignored. */
let unknownFrames = 0;
const loggedNone = new Set<string>();
const roomLog = { count: 0, at: -Infinity };

function log(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...fields }));
}

function hostOf(addr: string): string {
  // "1.2.3.4:5678" or "[::1]:5678"
  const i = addr.lastIndexOf(':');
  const h = i < 0 ? addr : addr.slice(0, i);
  return h.startsWith('[') ? h.slice(1, -1) : h;
}

function portOf(addr: string): string {
  return addr.slice(addr.lastIndexOf(':') + 1);
}

function targetAllowed(cfg: BridgeConfig, target: string): boolean {
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    return false;
  }
  if (!cfg.allowedTargetHosts.includes(u.hostname)) return false;
  if (u.protocol === 'https:') return true;
  return !!cfg.allowLoopbackHttp && u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
}


let configChecked: boolean | undefined;
/** A configuration out of range refuses every connection, said once: a mistyped limit is never no limit. */
function configBad(cfg: BridgeConfig): boolean {
  if (configChecked === undefined) {
    const problems = configProblems(cfg);
    configChecked = problems.length === 0;
    if (problems.length) log({ event: 'refused', reason: 'configuration', problems });
  }
  return !configChecked;
}

function connectionId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Closes the socket, waiting at most `ms`: a close flushes first, and a client that reads nothing never lets it finish. */
async function closeSocket(socket: Socket, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([socket.close(), new Promise<void>((r) => (timer = setTimeout(r, ms)))]);
  } catch {
    // already closed
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function handle(socket: Socket, env: Env): Promise<void> {
  const cfg = env.CONFIG;
  if (configBad(cfg)) return closeSocket(socket, DEFAULT_LIMITS.closeMs);
  const limits = { ...DEFAULT_LIMITS, ...cfg.limits };
  const info = await socket.opened;
  const client = info.remoteAddress ?? 'unknown';
  const address = hostOf(client);
  const listener = cfg.listeners[portOf(info.localAddress ?? '')];
  const base = { node: cfg.node, client };

  if (!listener || !targetAllowed(cfg, listener.target)) {
    log({ ...base, event: 'refused', reason: 'no listener' });
    return closeSocket(socket, limits.closeMs);
  }
  admission ??= new Admission(limits);
  budget ??= new BufferBudget(limits.bufferBudget);
  admission.draining = draining;
  const now = Date.now();
  // Sources that stopped coming are forgotten here: the tables only grow on admission.
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    admission.sweep(now);
  }
  const needsSignal = (listener.signInSignal ?? 'required') === 'required';
  if (!needsSignal && !loggedNone.has(listener.name)) {
    loggedNone.add(listener.name);
    log({ event: 'sign-in-signal', listener: listener.name, note: 'signInSignal none: connections not yet signed in are not limited as a share here' });
  }
  const ticket = admission.admit(address, now, listener.name, needsSignal);
  if (admission.preAuthMadeRoom + admission.preAuthRefused > roomLog.count && now - roomLog.at >= 60_000) {
    // At most once a minute: a flood makes room constantly, and one line a minute is what an operator reads.
    roomLog.count = admission.preAuthMadeRoom + admission.preAuthRefused;
    roomLog.at = now;
    log({ event: 'pre-auth-room', madeRoom: admission.preAuthMadeRoom, refused: admission.preAuthRefused, freePlaces: admission.freePlaces, notSignedIn: admission.notSignedIn, open: admission.open });
  }
  if (admission.takeWarning())
    log({
      event: 'sign-in-signal',
      listener: listener.name,
      warning: 'the share for connections not yet signed in is full and no app has ever sent a sign-in signal: connections beyond it are refused or close the oldest of the source holding most. If this app does not send {"t":"auth"}, set signInSignal to none for this listener, or fix the app',
    });
  if (typeof ticket === 'string') {
    const refusal = ticket;
    log({ ...base, listener: listener.name, event: 'refused', reason: refusal });
    return closeSocket(socket, limits.closeMs);
  }

  const id = connectionId();
  // Counted from admission, before any await, so concurrent upgrades cannot pass the total together.
  open.set(id, listener.name);
  const started = Date.now();
  let bytesIn = 0;
  let bytesOut = 0;
  let reason: CloseReason = 'error';
  const ctx = { ...base, listener: listener.name, connection: id };

  try {
    const headers = await signClaim(
      { keyId: cfg.keyId, timestamp: Date.now(), connection: id, listener: listener.name, target: listener.target, client },
      await nodeKey(env),
    );
    // A timer cleared once the upgrade answers: a signal from AbortSignal.timeout() stays tied to
    // the response, and so to the WebSocket, and would close a healthy connection when it fires.
    const upgrade = new AbortController();
    const timeout = setTimeout(() => upgrade.abort(), limits.upgradeMs);
    const res = await fetch(listener.target, {
      headers: { ...headers, [HEADER.features]: OFFERED_FEATURES, Upgrade: 'websocket' },
      signal: upgrade.signal,
    }).finally(() => clearTimeout(timeout));
    const ws = res.webSocket;
    if (!ws) {
      log({ ...ctx, event: 'refused', reason: 'upgrade', status: res.status });
      await res.body?.cancel();
      return closeSocket(socket, limits.closeMs);
    }
    // workerd hands binary frames over as Blobs unless told otherwise.
    ws.binaryType = 'arraybuffer';
    ws.accept();
    log({ ...ctx, event: 'open' });

    reason = await pump(socket, ws, upgrade, limits, id, ticket, {
      in: (n) => (bytesIn += n),
      out: (n) => (bytesOut += n),
    });
  } catch (e) {
    log({ ...ctx, event: 'error', error: String(e).slice(0, 200) });
  } finally {
    log({ ...ctx, event: 'close', reason, bytesIn, bytesOut, ms: Date.now() - started });
    // The place is kept until the socket is closed, within `closeMs`: a client that has stopped reading holds
    // its descriptor, and the count and the limits must see it for as long as it does.
    await closeSocket(socket, limits.closeMs);
    open.delete(id);
    admission.release(ticket);
  }
}

/**
 * Moves bytes both ways under the credit window until either side ends, and says who ended it.
 * docs/rfc/region-tcp-bridge.md §6 and §7.
 */
function pump(
  socket: Socket,
  ws: WebSocket,
  upgrade: AbortController,
  limits: Limits,
  id: string,
  ticket: Ticket,
  count: { in: (n: number) => void; out: (n: number) => void },
): Promise<CloseReason> {
  return new Promise<CloseReason>((resolve) => {
    const reader = socket.readable.getReader();
    const writer = socket.writable.getWriter();
    let done = false;
    let lastActivity = Date.now();
    let inFlight = 0; // client bytes sent to the app, not yet credited
    let wake: (() => void) | null = null;
    let pendingOut = 0; // app bytes received, not yet written to the client
    let creditDue = 0;
    let writes: Promise<void> = Promise.resolve();
    // App bytes waiting for the client, in order. A list rather than a chain of promises, so the node's
    // buffer budget can empty it at once: a chain holds each chunk until the write before it ends.
    const queue: Uint8Array[] = [];
    let sending: Promise<void> | undefined;
    let clientFailed = false; // a write to the client failed
    const send = async () => {
      // Not `!done`: a clean end flushes what is queued before the FIN (`finish`); an abrupt one empties the queue and ends the writer, which fails the write in progress.
      while (queue.length && !evicted) {
        const chunk = queue.shift()!;
        writeStarted = Date.now();
        await writer.write(chunk);
        writeStarted = 0;
        lastActivity = Date.now();
        pendingOut -= chunk.byteLength;
        hold(-chunk.byteLength);
        count.out(chunk.byteLength);
        creditDue += chunk.byteLength;
        // Return credit in batches, or at once when nothing else is queued.
        if (!done && !evicted && (creditDue >= MAX_FRAME || pendingOut === 0)) {
          ws.send(JSON.stringify({ t: 'credit', n: creditDue }));
          creditDue = 0;
        }
      }
    };
    let writeStarted = 0; // when the oldest unfinished write began, 0 if none
    let drainSent = 0;
    let lastCredit = 0; // when the app last credited bytes, while some are in flight
    let evicted = false; // set by the node's buffer budget, from another connection's event; acted on by `timer`
    let counted = true; // false once the budget no longer counts this connection's bytes
    const held = () => pendingOut + inFlight;
    const hold = (n: number) => {
      if (counted && n !== 0) budget?.add(n, Date.now());
    };
    budget?.join(id, {
      buffered: held,
      slowSince: () => {
        const since = [writeStarted, inFlight > 0 ? lastCredit : 0].filter((t) => t > 0);
        return since.length ? Math.min(...since) : 0;
      },
      evict: () => {
        counted = false;
        evicted = true;
        queue.length = 0; // what it held is freed now; its own timer closes it within a second
      },
    });
    let settled = false;
    const settle = (why: CloseReason) => {
      if (settled) return;
      settled = true;
      reader.cancel().catch(() => {});
      clearInterval(timer);
      budget?.leave(id);
      counted = false;
      resolve(why);
    };

    let peerClosed = false; // the app has closed its end of the WebSocket
    let forceEnd: ReturnType<typeof setTimeout> | undefined;
    /** Ends the writer with the connection's own end and drops what is queued: a pending write fails and the loop in `send` stops. */
    const release = (why: string) => {
      queue.length = 0;
      writer.abort(why).catch(() => {});
    };
    /** An end that cut or may cut what the client was owed: the writer is aborted, so the client sees a cut and never a finished delivery. */
    const cutNow = (why: CloseReason) => {
      reader.cancel().catch(() => {});
      release(why);
      settle(why);
    };
    /**
     * After the last byte is written and before our own end: reads and discards what the client still sends, until it has sent
     * nothing for an eighth of `lingerMs`, `lingerMs` have passed, or `lingerBytes` have come. A socket closed with received
     * data unread is reset by the system, and the client then loses what it had been sent and not yet read (the end of the
     * last reply). The order is measured: a read after the write side has ended returns at once in the runtime, so the
     * reading has to come first. Discarded bytes are not forwarded or kept.
     */
    // The runtime allows one pending read: the loop below and the end's linger share it.
    let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | undefined;
    const nextRead = () =>
      (pendingRead ??= reader.read().finally(() => {
        pendingRead = undefined;
      }));
    const linger = async () => {
      const start = Date.now();
      let discarded = 0;
      let lastIn = start;
      const quiet = Math.max(1, Math.floor(limits.lingerMs / 8));
      while (!settled && discarded < limits.lingerBytes) {
        const wait = Math.min(quiet - (Date.now() - lastIn), limits.lingerMs - (Date.now() - start));
        if (wait <= 0) break;
        let t: ReturnType<typeof setTimeout> | undefined;
        let got: ReadableStreamReadResult<Uint8Array> | null;
        try {
          got = await Promise.race([nextRead(), new Promise<null>((r) => (t = setTimeout(() => r(null), wait)))]);
        } catch (e) {
          // A failed read ends the reading. It is said by the error's name alone, so noise can be told from a bug later.
          log({ event: 'linger-error', connection: id, error: e instanceof Error ? e.name : 'unknown' });
          return;
        } finally {
          if (t !== undefined) clearTimeout(t);
        }
        if (got === null) continue;
        if (got.done) break;
        discarded += got.value.byteLength;
        lastIn = Date.now();
      }
      if (!settled && (discarded >= limits.lingerBytes || Date.now() - start >= limits.lingerMs))
        log({ event: 'linger-bound', connection: id, by: discarded >= limits.lingerBytes ? 'bytes' : 'time', discarded });
    };
    /**
     * Ends the connection. An abrupt end releases the writer at once. Any other end first lets what is queued reach the
     * client, within the flush limit, and then closes the writer cleanly (FIN); `cut` ends it with an abort instead
     * (the app was lost, or the drain ran out with the app not closed), and so does the flush limit running out and an
     * eviction while it flushes: whatever stops a delivery short must look like it.
     */
    const finish = (why: CloseReason, code = 1000, cut = false) => {
      if (done) return;
      done = true;
      clearInterval(pinger);
      wake?.();
      try {
        ws.close(code, why);
      } catch {
        // already closed
      }
      // The app answers a close with its own. One that does not, or keeps sending, has its connection ended from here.
      if (!peerClosed) forceEnd = setTimeout(() => upgrade.abort(), limits.appCloseMs);
      if (why === 'stall' || why === 'error' || why === 'client' || why === 'protocol' || why === 'budget' || why === 'evicted') return cutNow(why);
      let flushLimit: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<'limit'>((r) => (flushLimit = setTimeout(() => r('limit'), limits.stallMs)));
      const stopped = () => cut || evicted || ticket.evicted;
      const cutBy = () => cutNow(evicted ? 'budget' : ticket.evicted ? 'evicted' : why);
      // The flush limit covers the flush: a slow but complete delivery is not cut by the reading that follows it.
      Promise.race([writes.then(() => 'flushed' as const), limit])
        .catch(() => 'flushed' as const)
        .then(async (outcome) => {
          if (flushLimit !== undefined) clearTimeout(flushLimit);
          if (settled) return;
          if (outcome === 'limit' || stopped()) return cutBy();
          if (clientFailed) return cutNow('client');
          await linger();
          if (settled) return;
          if (stopped()) return cutBy();
          // Our own end, within a limit of its own: a client that reads nothing never lets a close finish.
          let closeLimit: ReturnType<typeof setTimeout> | undefined;
          const closed = await Promise.race([
            writer.close().then(() => 'closed' as const),
            new Promise<'limit'>((r) => (closeLimit = setTimeout(() => r('limit'), limits.stallMs))),
          ]).catch(() => 'closed' as const);
          if (closeLimit !== undefined) clearTimeout(closeLimit);
          if (settled) return;
          if (closed === 'limit' || stopped()) return cutBy();
          settle(why);
        })
        .catch((e) => {
          // Whatever threw, the place and the timer are released: a cut settles, and settling twice is a no-op.
          log({ event: 'close-error', connection: id, error: e instanceof Error ? e.name : 'unknown' });
          if (!settled) cutBy();
        });
    };

    // Every check runs here, in this connection's own context: a WebSocket may not be used from
    // another request's, so /drain only sets a flag that this timer acts on.
    const timer = setInterval(() => {
      const now = Date.now();
      // A connection that is flushing its last bytes can still be evicted: it is cut at once, not at the flush limit.
      if (done) return !settled && (evicted || ticket.evicted) ? cutNow(evicted ? 'budget' : 'evicted') : undefined;
      if (evicted) return finish('budget', 1013);
      if (ticket.evicted) return finish('evicted', 1013);
      if (draining && !drainSent) {
        drainSent = now;
        try {
          ws.send(JSON.stringify({ t: 'drain' }));
        } catch {
          return finish('drain');
        }
      }
      // The app has not closed in time: whatever it still owed is not coming, so the end is a cut, always (an idle client sees one too).
      if (drainSent && now - drainSent > limits.drainMs) return finish('drain', 1000, true);
      // A write waiting on the client is a stall, never idleness.
      if (writeStarted) {
        if (now - writeStarted > limits.stallMs) finish('stall', 1011);
        return;
      }
      if (now - lastActivity > limits.idleMs) finish('idle');
    // Once a second: every idle connection runs this, so it is the bridge's idle CPU (RFC §12).
    }, Math.min(1000, limits.idleMs, limits.stallMs));

    const pinger = setInterval(() => {
      if (done) return clearInterval(pinger);
      try {
        ws.send(PING);
      } catch {
        clearInterval(pinger);
      }
    }, limits.pingMs);

    ws.addEventListener('message', (e: MessageEvent) => {
      if (done || evicted) return;
      if (typeof e.data === 'string') {
        const c = parseControl(e.data);
        if (!c) return finish('protocol', 1002);
        if (c.t === 'unknown') {
          unknownFrames++;
          return;
        }
        if (c.t === 'credit') {
          const before = inFlight;
          inFlight = Math.max(0, inFlight - c.n);
          lastCredit = Date.now();
          hold(inFlight - before);
          const w = wake;
          wake = null;
          w?.();
        }
        if (c.t === 'auth') {
          admission?.signIn(ticket);
          return;
        }
        // pong: nothing to do; drain and eof are frames the app receives, never sends (`auth` is the reverse: only the app sends it): the app
        // ends a connection by closing the WebSocket, and queued bytes reach the client first.
        return;
      }
      const chunk = new Uint8Array(e.data as ArrayBuffer);
      if (chunk.byteLength > MAX_FRAME || pendingOut + chunk.byteLength > WINDOW) return finish('protocol', 1009);
      lastActivity = Date.now();
      pendingOut += chunk.byteLength;
      hold(chunk.byteLength);
      if (evicted) return;
      queue.push(chunk);
      if (!sending) {
        sending = send()
          .catch(() => {
            clientFailed = true; // after the app's close `finish` is a no-op, so the end is cut with this reason below
            finish('client');
          })
          .finally(() => (sending = undefined));
        writes = sending;
      }
    });
    ws.addEventListener('close', (e: CloseEvent) => {
      peerClosed = true;
      if (forceEnd !== undefined) clearTimeout(forceEnd);
      clearInterval(pinger);
      // Only an app that closed on purpose (1000, or no code) ended its delivery; any other close, and a connection
      // lost without a close frame, is an app that failed halfway: what is queued is delivered, and the end is a cut.
      const deliberate = e.code === 1000 || e.code === 1005;
      if (deliberate) finish(draining ? 'drain' : 'app');
      else finish('app lost', 1000, true);
    });
    ws.addEventListener('error', () => {
      peerClosed = true;
      if (forceEnd !== undefined) clearTimeout(forceEnd);
      clearInterval(pinger);
      finish('error', 1011);
    });

    (async () => {
      for (;;) {
        while (inFlight >= WINDOW && !done) await new Promise<void>((r) => (wake = r));
        if (done) return;
        const { value, done: eof } = await nextRead();
        if (done) return;
        if (eof) {
          // Half-close: tell the app, and keep the WebSocket open for what it still writes.
          ws.send(JSON.stringify({ t: 'eof' }));
          return;
        }
        lastActivity = Date.now();
        for (let i = 0; i < value.byteLength; i += MAX_FRAME) {
          const part = value.subarray(i, Math.min(i + MAX_FRAME, value.byteLength));
          // Room for this frame, not only for some frame: a short read may land just under the window.
          while (inFlight + part.byteLength > WINDOW && !done) await new Promise<void>((r) => (wake = r));
          if (done) return;
          ws.send(part);
          if (inFlight === 0) lastCredit = Date.now();
          inFlight += part.byteLength;
          hold(part.byteLength);
          count.in(part.byteLength);
        }
      }
    })().catch(() => finish('client'));
  });
}

export default {
  connect(socket: Socket, env: Env): Promise<void> {
    seq++;
    return handle(socket, env);
  },

  async fetch(req: Request, env?: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/health') {
      const listeners: Record<string, number> = {};
      for (const name of open.values()) listeners[name] = (listeners[name] ?? 0) + 1;
      return Response.json({
        open: open.size,
        listeners,
        sources: admission?.sources ?? 0,
        notSignedIn: admission?.notSignedIn ?? 0,
        preAuthRefused: admission?.preAuthRefused ?? 0,
        preAuthMadeRoom: admission?.preAuthMadeRoom ?? 0,
        freePlaces: (admission ?? new Admission({ ...DEFAULT_LIMITS, ...env?.CONFIG?.limits })).freePlaces, // before the first connection: every place
        unknownFrames,
        buffered: budget?.used ?? 0,
        bufferEvicted: budget?.evicted ?? 0,
        draining,
        accepted: seq,
      });
    }
    if (req.method === 'POST' && url.pathname === '/drain') {
      // Each connection's own timer sends the drain frame (see `pump`).
      draining = true;
      log({ event: 'drain', open: open.size });
      return Response.json({ draining: true, open: open.size });
    }
    return new Response('not found', { status: 404 });
  },
};
