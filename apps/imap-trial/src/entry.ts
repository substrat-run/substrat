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
import { invocationLog, readRoutedNode, RouterAssertionError } from '@substrat-run/vertical-host';
import { ImapHandler, type AttemptChange, type AttemptRow, type ImapState } from '@substrat-run/imap-server';
import { WebSocketHost } from '@substrat-run/inbound-connection/host-websocket';
import type { InboundInfo } from '@substrat-run/inbound-connection/inbound';
import { importVerifyKey, verifyClaim } from '@substrat-run/inbound-connection/wire';
import { trialDeps } from './deps.js';
import { SqlSessions, migrateSessions } from './sessions.js';
import { SqlAttemptStore, migrateAttempts } from './sql-attempts.js';
import { Delivered } from './delivered.js';
import { mountInternal } from './internal.js';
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
  // Which install this is comes from the router's signed assertion, never from the request's own words.
  let node;
  try {
    node = readRoutedNode(req.headers, { expectedSecret: env.ROUTER_SECRET as string | undefined, allowUnsigned: env.ALLOW_DEV_NODE === 'true' });
  } catch (e) {
    if (e instanceof RouterAssertionError) return refuse(403, 'router assertion');
    throw e;
  }
  // No install named, or none with all five settings: the same answer as the switch being off.
  const s = node ? readSettings(await trialOf(env).settingsOf(node.scopeId)) : null;
  if (!s || !node) return new Response('not found', { status: 404 });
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
        'x-scope': node.scopeId,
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

mountInternal(app, {
  platformSecret: (env) => env.PLATFORM_SECRET as string | undefined,
  configure: (env, scope, entries) => trialOf(env).configure(scope, entries),
  forget: (env, scope) => trialOf(env).forget(scope),
});

// Whatever the settings say, the one route is decided in `route`, so a change of setting needs no new route table.
app.all('*', (c) => route(c.req.raw, c.env));

export default app;

function trialOf(env: Env): DurableObjectStub<TrialState> {
  return env.TRIAL.get(env.TRIAL.idFromName('trial'));
}

/** What an IMAP handler is given, read afresh from the settings, so a changed setting is seen at the next event. */
const depsOf = (env: Env, scopeOf: () => string | undefined) =>
  trialDeps(async () => {
    const scope = scopeOf();
    return scope ? readSettings(await trialOf(env).settingsOf(scope)) : null;
  }, trialOf(env), { log: (e) => console.log(JSON.stringify(e)) });

/** One per bridged connection: the hibernatable WebSocket, the IMAP handler under `WebSocketHost`. */
export class ImapSession extends DurableObject<Env> {
  private host: WebSocketHost<ImapState>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.host = new WebSocketHost<ImapState>({
      ctx,
      factory: () => new ImapHandler(depsOf(env, () => ctx.storage.kv.get<string>('scope'))),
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
    // The install this connection belongs to, kept for the handler that is rebuilt after every sleep.
    const scope = req.headers.get('x-scope');
    if (scope) this.ctx.storage.kv.put('scope', scope);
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
  private readonly delivered: Delivered;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateAttempts(ctx.storage.sql);
    migrateSessions(ctx.storage.sql);
    this.attemptStore = new SqlAttemptStore(ctx.storage.sql);
    this.sessions = new SqlSessions(ctx.storage.sql);
    this.delivered = new Delivered(ctx.storage);
  }

  /** What the platform delivered for one install (the Env tab); an empty value leaves a setting as it is. */
  async configure(scope: string, entries: { key: string; value: string }[]): Promise<number> {
    return this.delivered.apply(scope, entries);
  }

  /** The install is uninstalled: what was delivered for it goes. */
  async forget(scope: string): Promise<void> {
    await this.delivered.forget(scope);
  }

  /** The five settings of one install, as delivered. Read by the route and by each session's checks. */
  async settingsOf(scope: string): Promise<Record<string, string>> {
    return this.delivered.of(scope);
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
