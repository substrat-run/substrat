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
import type { BridgeConfig, Limits } from './config.js';
import { MAX_FRAME, PING, WINDOW, importSigningKey, parseControl, signClaim } from './wire.js';

export type { BridgeConfig, Limits, Listener } from './config.js';

interface Env {
  CONFIG: BridgeConfig;
  SIGNING_KEY: string;
}

const DEFAULT_LIMITS: Limits = {
  perAddress: 20,
  newPerAddressPerMinute: 30,
  total: 1000, // about 160 KB each, under the unit's 256 MB cap (RFC §12)
  idleMs: 31 * 60_000,
  stallMs: 60_000,
  upgradeMs: 10_000,
  pingMs: 5 * 60_000,
  drainMs: 10_000,
};

type CloseReason = 'client' | 'app' | 'idle' | 'stall' | 'drain' | 'error' | 'protocol';

interface Conn {
  address: string;
}

// One isolate serves every connection on the node, so module state is the node's state.
const open = new Map<string, Conn>();
const perAddress = new Map<string, number>();
const recent = new Map<string, number[]>();
let draining = false;
let signingKey: Promise<CryptoKey> | undefined;
let seq = 0;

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

/** Admits a new connection from `address`, or says why not. */
function admit(address: string, limits: Limits, now: number): string | null {
  if (draining) return 'draining';
  if (open.size >= limits.total) return 'total';
  if ((perAddress.get(address) ?? 0) >= limits.perAddress) return 'per-address';
  const times = (recent.get(address) ?? []).filter((t) => now - t < 60_000);
  if (times.length >= limits.newPerAddressPerMinute) {
    recent.set(address, times);
    return 'rate';
  }
  times.push(now);
  recent.set(address, times);
  return null;
}

function connectionId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

async function closeSocket(socket: Socket): Promise<void> {
  try {
    await socket.close();
  } catch {
    // already closed
  }
}

async function handle(socket: Socket, env: Env): Promise<void> {
  const cfg = env.CONFIG;
  const limits = { ...DEFAULT_LIMITS, ...cfg.limits };
  const info = await socket.opened;
  const client = info.remoteAddress ?? 'unknown';
  const address = hostOf(client);
  const listener = cfg.listeners[portOf(info.localAddress ?? '')];
  const base = { node: cfg.node, client };

  if (!listener || !targetAllowed(cfg, listener.target)) {
    log({ ...base, event: 'refused', reason: 'no listener' });
    return closeSocket(socket);
  }
  const refusal = admit(address, limits, Date.now());
  if (refusal) {
    log({ ...base, listener: listener.name, event: 'refused', reason: refusal });
    return closeSocket(socket);
  }

  const id = connectionId();
  perAddress.set(address, (perAddress.get(address) ?? 0) + 1);
  const started = Date.now();
  let bytesIn = 0;
  let bytesOut = 0;
  let reason: CloseReason = 'error';
  const ctx = { ...base, listener: listener.name, connection: id };

  try {
    signingKey ??= importSigningKey(JSON.parse(env.SIGNING_KEY) as JsonWebKey);
    const headers = await signClaim(
      { keyId: cfg.keyId, timestamp: Date.now(), connection: id, listener: listener.name, target: listener.target, client },
      await signingKey,
    );
    // A timer cleared once the upgrade answers: a signal from AbortSignal.timeout() stays tied to
    // the response, and so to the WebSocket, and would close a healthy connection when it fires.
    const upgrade = new AbortController();
    const timeout = setTimeout(() => upgrade.abort(), limits.upgradeMs);
    const res = await fetch(listener.target, {
      headers: { ...headers, Upgrade: 'websocket' },
      signal: upgrade.signal,
    }).finally(() => clearTimeout(timeout));
    const ws = res.webSocket;
    if (!ws) {
      log({ ...ctx, event: 'refused', reason: 'upgrade', status: res.status });
      await res.body?.cancel();
      return closeSocket(socket);
    }
    // workerd hands binary frames over as Blobs unless told otherwise.
    ws.binaryType = 'arraybuffer';
    ws.accept();
    open.set(id, { address });
    log({ ...ctx, event: 'open' });

    reason = await pump(socket, ws, limits, {
      in: (n) => (bytesIn += n),
      out: (n) => (bytesOut += n),
    });
  } catch (e) {
    log({ ...ctx, event: 'error', error: String(e).slice(0, 200) });
  } finally {
    open.delete(id);
    const left = (perAddress.get(address) ?? 1) - 1;
    if (left > 0) perAddress.set(address, left);
    else perAddress.delete(address);
    log({ ...ctx, event: 'close', reason, bytesIn, bytesOut, ms: Date.now() - started });
    await closeSocket(socket);
  }
}

/**
 * Moves bytes both ways under the credit window until either side ends, and says who ended it.
 * docs/rfc/region-tcp-bridge.md §6 and §7.
 */
function pump(
  socket: Socket,
  ws: WebSocket,
  limits: Limits,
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
    let writeStarted = 0; // when the oldest unfinished write began, 0 if none
    let drainSent = 0;

    const finish = (why: CloseReason, code = 1000) => {
      if (done) return;
      done = true;
      clearInterval(timer);
      clearInterval(pinger);
      wake?.();
      try {
        ws.close(code, why);
      } catch {
        // already closed
      }
      reader.cancel().catch(() => {});
      if (why === 'stall' || why === 'error' || why === 'client' || why === 'protocol') {
        writer.abort(why).catch(() => {});
        return resolve(why);
      }
      // A clean end: let queued writes reach the client, then send FIN, within the stall limit.
      const flushed = writes.then(() => writer.close());
      const limit = new Promise<void>((r) => setTimeout(r, limits.stallMs));
      Promise.race([flushed, limit])
        .catch(() => {})
        .finally(() => resolve(why));
    };

    // Every check runs here, in this connection's own context: a WebSocket may not be used from
    // another request's, so /drain only sets a flag that this timer acts on.
    const timer = setInterval(() => {
      const now = Date.now();
      if (draining && !drainSent) {
        drainSent = now;
        try {
          ws.send(JSON.stringify({ t: 'drain' }));
        } catch {
          return finish('drain');
        }
      }
      if (drainSent && now - drainSent > limits.drainMs) return finish('drain');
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
      if (done) return;
      if (typeof e.data === 'string') {
        const c = parseControl(e.data);
        if (!c) return finish('protocol', 1002);
        if (c.t === 'credit') {
          inFlight = Math.max(0, inFlight - c.n);
          const w = wake;
          wake = null;
          w?.();
        }
        // pong: nothing to do; drain and eof are frames the app receives, not sends
        return;
      }
      const chunk = new Uint8Array(e.data as ArrayBuffer);
      if (chunk.byteLength > MAX_FRAME || pendingOut + chunk.byteLength > WINDOW) return finish('protocol', 1009);
      lastActivity = Date.now();
      pendingOut += chunk.byteLength;
      writes = writes.then(async () => {
        writeStarted = Date.now();
        await writer.write(chunk);
        writeStarted = 0;
        lastActivity = Date.now();
        pendingOut -= chunk.byteLength;
        count.out(chunk.byteLength);
        creditDue += chunk.byteLength;
        // Return credit in batches, or at once when nothing else is queued.
        if (!done && (creditDue >= MAX_FRAME || pendingOut === 0)) {
          ws.send(JSON.stringify({ t: 'credit', n: creditDue }));
          creditDue = 0;
        }
      });
      writes.catch(() => finish('client'));
    });
    ws.addEventListener('close', () => {
      clearInterval(pinger);
      finish(draining ? 'drain' : 'app');
    });
    ws.addEventListener('error', () => {
      clearInterval(pinger);
      finish('error', 1011);
    });

    (async () => {
      for (;;) {
        while (inFlight >= WINDOW && !done) await new Promise<void>((r) => (wake = r));
        if (done) return;
        const { value, done: eof } = await reader.read();
        if (done) return;
        if (eof) {
          // Half-close: tell the app, and keep the WebSocket open for what it still writes.
          ws.send(JSON.stringify({ t: 'eof' }));
          return;
        }
        lastActivity = Date.now();
        for (let i = 0; i < value.byteLength; i += MAX_FRAME) {
          const part = value.subarray(i, Math.min(i + MAX_FRAME, value.byteLength));
          ws.send(part);
          inFlight += part.byteLength;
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

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/health') {
      return Response.json({ open: open.size, addresses: perAddress.size, draining, accepted: seq });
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
