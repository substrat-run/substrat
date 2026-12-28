/**
 * THROWAWAY. The far end for the inbound hosts' tests and the bridge's trial: one IMAP handler
 * (`imap.ts`) served two ways, the way the app is expected to be. docs/rfc/region-tcp-bridge.md
 * §5 and §14.
 *
 *   fetch:   the region bridge's signed WebSocket upgrade → Session (one per connection), which
 *            runs the handler under `WebSocketHost` and may hibernate between events
 *   connect: a raw socket, as Spectrum or workerd hands it → the handler under `serveSocket`,
 *            in this invocation, which lasts as long as the connection
 *   Mailbox (one per account): holds the messages, and tells subscribers about new mail — a
 *            Session by RPC, a `connect()` invocation over a WebSocket it opened to `/watch`
 */
import { DurableObject } from 'cloudflare:workers';
import { WebSocketHost } from '@substrat-run/inbound-connection/host-websocket';
import { requestDrain, serveSocket } from '../../src/host-socket.js';
import type { InboundInfo } from '@substrat-run/inbound-connection/inbound';
import { importVerifyKey, verifyClaim } from '@substrat-run/inbound-connection/wire';
import { ImapHandler, type ImapDeps, type ImapState, type MailStore, type MessageMeta } from './imap.js';

interface Env {
  SESSION: DurableObjectNamespace<Session>;
  MAILBOX: DurableObjectNamespace<Mailbox>;
  /** JSON: [{ "keyId": "...", "jwk": { "kty": "OKP", "crv": "Ed25519", "x": "..." } }] */
  BRIDGE_PUBLIC_KEYS: string;
  /** The URL the bridge is configured to call, exactly. */
  TARGET_URL: string;
  TEST_USER: string;
  /** Hex SHA-256 of the test account's app-specific password. A secret. */
  TEST_PASSWORD_SHA256: string;
  /** The server name a `connect()` socket serves; the socket itself carries none. */
  SERVER_NAME?: string;
  /** "true" when workerd or Spectrum ended TLS before `connect()`. */
  CONNECT_TLS_ENDED?: string;
  /** "true" in tests only: POST /__drain asks `connect()` connections to close, POST /__evict?connection=… drops a Session's memory as an eviction would. */
  TEST_HOOKS?: string;
  /** Milliseconds a connection may stay unauthenticated, and a literal go without a byte; 60 s each by default. */
  PREAUTH_MS?: string;
  LITERAL_MS?: string;
  /** "true" in tests: the Session behaves as if it hibernated at every release. */
  SLEEP_ON_RELEASE?: string;
}

const enc = new TextEncoder();

let keyCache: { raw: string; keys: Map<string, CryptoKey> } | undefined;

async function bridgeKeys(env: Env): Promise<Map<string, CryptoKey>> {
  if (keyCache?.raw === env.BRIDGE_PUBLIC_KEYS) return keyCache.keys;
  const list = JSON.parse(env.BRIDGE_PUBLIC_KEYS) as { keyId: string; jwk: JsonWebKey }[];
  const keys = new Map<string, CryptoKey>();
  for (const k of list) keys.set(k.keyId, await importVerifyKey(k.jwk));
  keyCache = { raw: env.BRIDGE_PUBLIC_KEYS, keys };
  return keys;
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function imapDeps(env: Env): ImapDeps {
  return {
    store: (user) => {
      const box = env.MAILBOX.get(env.MAILBOX.idFromName(user));
      return {
        uids: () => box.uids(),
        uidNext: () => box.uidNext(),
        meta: (uids) => box.meta(uids) as Promise<MessageMeta[]>,
        chunk: (uid, seq) => box.chunk(uid, seq),
        append: (parts, flags) => box.append(parts, flags),
      } satisfies MailStore;
    },
    async checkLogin(user, password) {
      const digest = hex(await crypto.subtle.digest('SHA-256', enc.encode(password)));
      return user === env.TEST_USER && sameText(digest, env.TEST_PASSWORD_SHA256);
    },
    preAuthMs: env.PREAUTH_MS ? Number(env.PREAUTH_MS) : undefined,
    literalMs: env.LITERAL_MS ? Number(env.LITERAL_MS) : undefined,
  };
}

/** `mailbox:<user>` → the user's Mailbox object. */
function mailboxOf(env: Env, topic: string) {
  if (!topic.startsWith('mailbox:')) throw new Error(`unknown topic ${topic}`);
  return env.MAILBOX.get(env.MAILBOX.idFromName(topic.slice('mailbox:'.length)));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (env.TEST_HOOKS === 'true' && req.method === 'POST') {
      if (url.pathname === '/__drain') {
        requestDrain();
        return new Response('draining');
      }
      const connection = url.searchParams.get('connection');
      if (url.pathname === '/__evict' && connection) {
        await env.SESSION.get(env.SESSION.idFromName(connection)).evict();
        return new Response('evicted');
      }
      if (url.pathname === '/__frame' && connection) {
        await env.SESSION.get(env.SESSION.idFromName(connection)).sendFrame(url.searchParams.get('text') ?? '');
        return new Response('sent');
      }
    }
    if (url.pathname !== new URL(env.TARGET_URL).pathname) return new Response('not found', { status: 404 });
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('upgrade required', { status: 426 });
    const v = await verifyClaim(req.headers, env.TARGET_URL, await bridgeKeys(env), Date.now());
    if (!v.ok) {
      console.log(JSON.stringify({ event: 'refused', reason: v.reason }));
      return new Response('forbidden', { status: 403 });
    }
    const stub = env.SESSION.get(env.SESSION.idFromName(v.claim.connection));
    const inner = new Request('https://session/accept', {
      headers: {
        upgrade: 'websocket',
        'x-connection': v.claim.connection,
        'x-client': v.claim.client,
        'x-listener': v.claim.listener,
        'x-features': req.headers.get('x-bridge-features') ?? '',
      },
    });
    return stub.fetch(inner);
  },

  async connect(socket: Socket, env: Env): Promise<void> {
    await serveSocket<ImapState>(socket, {
      factory: () => new ImapHandler(imapDeps(env)),
      serverName: env.SERVER_NAME ?? 'imap',
      tlsEnded: env.CONNECT_TLS_ENDED === 'true',
      topics: {
        async open(topic, deliver) {
          const res = await mailboxOf(env, topic).fetch('https://mailbox/watch', { headers: { upgrade: 'websocket' } });
          const ws = res.webSocket;
          if (!ws) throw new Error(`watch refused: ${res.status}`);
          ws.accept();
          ws.addEventListener('message', (e) => deliver(JSON.parse(String(e.data))));
          return () => ws.close(1000, 'unsubscribed');
        },
      },
    });
  },
};

// ---------------------------------------------------------------- mailbox

export class Mailbox extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      uid INTEGER PRIMARY KEY AUTOINCREMENT, size INTEGER NOT NULL, internaldate TEXT NOT NULL,
      flags TEXT NOT NULL, chunks INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks (uid INTEGER NOT NULL, seq INTEGER NOT NULL,
      data BLOB NOT NULL, PRIMARY KEY (uid, seq))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS watchers (conn TEXT PRIMARY KEY, topic TEXT NOT NULL)`);
  }

  uids(): number[] {
    return this.sql.exec<{ uid: number }>('SELECT uid FROM messages ORDER BY uid').toArray().map((r) => r.uid);
  }

  uidNext(): number {
    const r = this.sql.exec<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'messages'").toArray();
    return (r[0]?.seq ?? 0) + 1;
  }

  meta(uids: number[]): { uid: number; size: number; internaldate: string; flags: string; chunks: number }[] {
    if (!uids.length) return [];
    const out = [];
    for (const uid of uids) {
      const r = this.sql
        .exec<{ uid: number; size: number; internaldate: string; flags: string; chunks: number }>(
          'SELECT uid, size, internaldate, flags, chunks FROM messages WHERE uid = ?',
          uid,
        )
        .toArray();
      if (r[0]) out.push(r[0]);
    }
    return out;
  }

  chunk(uid: number, seq: number): ArrayBuffer {
    const r = this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM chunks WHERE uid = ? AND seq = ?', uid, seq).one();
    return r.data;
  }

  async append(parts: ArrayBuffer[], flags: string): Promise<{ uid: number; exists: number }> {
    const size = parts.reduce((n, p) => n + p.byteLength, 0);
    const uid = this.sql
      .exec<{ uid: number }>(
        'INSERT INTO messages (size, internaldate, flags, chunks) VALUES (?, ?, ?, ?) RETURNING uid',
        size,
        new Date().toISOString(),
        flags,
        parts.length,
      )
      .one().uid;
    parts.forEach((p, seq) => this.sql.exec('INSERT INTO chunks (uid, seq, data) VALUES (?, ?, ?)', uid, seq, p));
    const exists = this.uids().length;
    const payload = { exists };
    for (const ws of this.ctx.getWebSockets()) ws.send(JSON.stringify(payload));
    const watchers = this.sql.exec<{ conn: string; topic: string }>('SELECT conn, topic FROM watchers').toArray();
    await Promise.all(
      watchers.map(async ({ conn, topic }) => {
        try {
          await this.env.SESSION.get(this.env.SESSION.idFromName(conn)).notify(topic, payload);
        } catch {
          this.sql.exec('DELETE FROM watchers WHERE conn = ?', conn);
        }
      }),
    );
    return { uid, exists };
  }

  /** A `connect()` invocation's subscription: a hibernatable WebSocket that new-mail counts are sent on. */
  async fetch(): Promise<Response> {
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  watch(conn: string, topic: string): void {
    this.sql.exec('INSERT OR REPLACE INTO watchers (conn, topic) VALUES (?, ?)', conn, topic);
  }

  unwatch(conn: string): void {
    this.sql.exec('DELETE FROM watchers WHERE conn = ?', conn);
  }
}

// ---------------------------------------------------------------- session

/** One per bridged connection: the hibernatable WebSocket, the IMAP handler under `WebSocketHost`. */
export class Session extends DurableObject<Env> {
  private host: WebSocketHost<ImapState>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.host = new WebSocketHost<ImapState>({
      ctx,
      factory: () => new ImapHandler(imapDeps(env)),
      topics: {
        add: (topic, conn) => mailboxOf(env, topic).watch(conn, topic),
        remove: (topic, conn) => mailboxOf(env, topic).unwatch(conn),
      },
      sleepOnRelease: env.SLEEP_ON_RELEASE === 'true',
    });
  }

  async fetch(req: Request): Promise<Response> {
    const [address = '', port = '0'] = splitPeer(req.headers.get('x-client') ?? '');
    const info: InboundInfo = {
      id: req.headers.get('x-connection') ?? '',
      serverName: req.headers.get('x-listener') ?? '',
      client: { address, port: Number(port), vouchedBy: 'bridge-signature' },
      tlsEnded: true,
    };
    const features = (req.headers.get('x-features') ?? '').split(',').map((f) => f.trim()).filter(Boolean);
    return this.host.accept(info, features);
  }

  /** Called by a mailbox when something is published to a topic this connection subscribed to. */
  async notify(topic: string, payload: unknown): Promise<void> {
    await this.host.notify(topic, payload);
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer): Promise<void> {
    await this.host.message(ws, msg);
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.host.closed(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.host.closed(ws, 'error');
  }

  /** Tests only: a raw text frame to the bridge, as a newer app might send one this bridge does not know. */
  sendFrame(text: string): void {
    this.ctx.getWebSockets()[0]?.send(text);
  }

  /** Tests only, through the TEST_HOOKS route. */
  evict(): void {
    this.host.evict();
  }

  async alarm(): Promise<void> {
    await this.host.alarm();
  }
}

function splitPeer(s: string): [string, string] {
  const m = /^\[?(.*?)\]?:(\d+)$/.exec(s);
  return m ? [m[1]!, m[2]!] : [s, '0'];
}
