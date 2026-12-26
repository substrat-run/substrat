/**
 * The IMAP trial: five made-up messages, read-only, behind the TCP bridge. Off unless every setting is
 * present (`settings.ts`).
 *
 *   one GET at one exact URL   off or another URL: 404 · no upgrade: 426 · the bridge's signature
 *                              refused: 403 · else the upgrade goes to the connection's `ImapSession`
 *   ImapSession (per connection)   the IMAP handler under `WebSocketHost`; may sleep between commands
 *   TrialState (one)           wrong-password counts and the open sessions: at most five
 *
 * Ending it: clear or change a setting. Changing or clearing the password's hash closes every session
 * signed in with the old one within seconds: each session asks, before each command and every few
 * seconds while it waits, whether its account is still the current one.
 */
import { DurableObject } from 'cloudflare:workers';
import { Hono } from 'hono';
import { invocationLog } from '@substrat-run/vertical-host';
import { ImapHandler, type AttemptChange, type AttemptRow, type ImapState } from '@substrat-run/imap-server';
import { WebSocketHost } from '../../tcp-bridge/src/host-websocket.js';
import type { InboundInfo } from '../../tcp-bridge/src/inbound.js';
import { importVerifyKey, verifyClaim } from '../../tcp-bridge/src/wire.js';
import { trialDeps } from './deps.js';
import { SqlSessions, migrateSessions } from './sessions.js';
import { SqlAttemptStore, migrateAttempts } from './sql-attempts.js';
import { readSettings, type Settings } from './settings.js';

interface Env {
  SESSION: DurableObjectNamespace<ImapSession>;
  TRIAL: DurableObjectNamespace<TrialState>;
  [setting: string]: unknown;
}

let keyCache: { keys: Settings['keys']; imported: Map<string, CryptoKey> } | undefined;

async function bridgeKeys(s: Settings): Promise<Map<string, CryptoKey>> {
  if (keyCache && JSON.stringify(keyCache.keys) === JSON.stringify(s.keys)) return keyCache.imported;
  const imported = new Map<string, CryptoKey>();
  for (const k of s.keys) imported.set(k.keyId, await importVerifyKey(k.jwk));
  keyCache = { keys: s.keys, imported };
  return imported;
}

const refuse = (status: number, reason: string): Response => {
  console.log(JSON.stringify({ event: 'refused', status, reason }));
  return new Response(status === 426 ? 'upgrade required' : status === 403 ? 'forbidden' : 'not found', { status });
};

async function route(req: Request, env: Env): Promise<Response> {
  const s = readSettings(env);
  if (!s) return new Response('not found', { status: 404 });
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.pathname !== s.path || url.search !== '') return new Response('not found', { status: 404 });
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return refuse(426, 'no upgrade');
  const v = await verifyClaim(req.headers, s.url, await bridgeKeys(s), Date.now());
  if (!v.ok) return refuse(403, v.reason);
  const stub = env.SESSION.get(env.SESSION.idFromName(v.claim.connection));
  return stub.fetch(
    new Request('https://session/accept', {
      headers: {
        upgrade: 'websocket',
        'x-connection': v.claim.connection,
        'x-client': v.claim.client,
        'x-listener': v.claim.listener,
        'x-features': req.headers.get('x-bridge-features') ?? '',
      },
    }),
  );
}

const app = new Hono<{ Bindings: Env }>();

// FIRST: Hono composes in registration order, so a route above this line would go unlogged.
app.use(
  '*',
  invocationLog<Env>({
    routerSecret: (env) => env.ROUTER_SECRET as string | undefined,
    allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',
  }),
);

// Whatever the settings say, the one route is decided in `route`, so a change of setting needs no new route table.
app.all('*', (c) => route(c.req.raw, c.env));

export default app;

function trialOf(env: Env): DurableObjectStub<TrialState> {
  return env.TRIAL.get(env.TRIAL.idFromName('trial'));
}

/** What an IMAP handler is given, read afresh from the settings, so a changed setting is seen at the next event. */
const depsOf = (env: Env) => trialDeps(() => readSettings(env), trialOf(env), { log: (e) => console.log(JSON.stringify(e)) });

/** One per bridged connection: the hibernatable WebSocket, the IMAP handler under `WebSocketHost`. */
export class ImapSession extends DurableObject<Env> {
  private host: WebSocketHost<ImapState>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.host = new WebSocketHost<ImapState>({
      ctx,
      factory: () => new ImapHandler(depsOf(env)),
      topics: {
        // The session's claim is given back when the connection's topic is removed, as the handler asks of its app.
        add: async () => {},
        remove: async (_topic, connection) => {
          await trialOf(env).release(connection);
        },
      },
    });
  }

  async fetch(req: Request): Promise<Response> {
    const m = /^\[?(.*?)\]?:(\d+)$/.exec(req.headers.get('x-client') ?? '');
    const info: InboundInfo = {
      id: req.headers.get('x-connection') ?? '',
      serverName: req.headers.get('x-listener') ?? '',
      client: { address: m?.[1] ?? '', port: Number(m?.[2] ?? 0), vouchedBy: 'bridge-signature' },
      tlsEnded: true,
    };
    const features = (req.headers.get('x-features') ?? '').split(',').map((f) => f.trim()).filter(Boolean);
    return this.host.accept(info, features);
  }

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

  async alarm(): Promise<void> {
    await this.host.alarm();
  }
}

/** The one small object: wrong-password counts and the sessions open. */
export class TrialState extends DurableObject<Env> {
  private readonly attemptStore: SqlAttemptStore;
  private readonly sessions: SqlSessions;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateAttempts(ctx.storage.sql);
    migrateSessions(ctx.storage.sql);
    this.attemptStore = new SqlAttemptStore(ctx.storage.sql);
    this.sessions = new SqlSessions(ctx.storage.sql);
  }

  /** The login limits' counts, applied in one step. */
  async attempts(changes: readonly AttemptChange[], now: number): Promise<(AttemptRow | null)[]> {
    const rows = this.attemptStore.addSync(changes, now);
    await this.sweepSoon(now);
    return rows;
  }

  async claim(account: string, connection: string, max: number, now: number, ttlMs: number): Promise<boolean> {
    const ok = this.sessions.claim(account, connection, max, now, ttlMs);
    if (ok) await this.sweepSoon(now + ttlMs);
    return ok;
  }

  async touch(connection: string, now: number, ttlMs: number): Promise<boolean> {
    return this.sessions.touch(connection, now, ttlMs);
  }

  async release(connection: string): Promise<void> {
    this.sessions.release(connection);
  }

  /** Places held now. */
  async open(now: number): Promise<number> {
    return this.sessions.open(now);
  }

  /** An alarm to forget what has run out without another call to do it: a name tried once is not kept. */
  private async sweepSoon(from: number): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Math.max(from, Date.now()) + 60_000);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    this.attemptStore.sweep(now);
    if (this.sessions.sweep(now) || this.attemptStore.any()) await this.ctx.storage.setAlarm(now + 5 * 60_000);
  }
}
