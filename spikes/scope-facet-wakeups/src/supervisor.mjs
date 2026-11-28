// The script: the only code it executes is the platform's. The entry is "generated" (a route table
// as the model would emit it, no app import), the Supervisor holds the alarm and the WebSockets,
// and the scope (kernel + modules) runs as a facet loaded from inert Text modules. A throwaway for
// #3466: its name, namespace and token belong to the spike, never to a real environment.
import { DurableObject } from 'cloudflare:workers';
import SCOPE_SRC from './loaded/scope.js';
import APP_SRC from './loaded/app.js';

const COMPAT = '2026-03-01';
let instance; // one per isolate evaluation of this module, drawn lazily (no randomness at global scope)
const INSTANCE_ID = () => (instance ??= crypto.randomUUID());
let constructed = 0;

const json = (value, status = 200) => Response.json(value, { status });
const err = (e) => String(e?.message ?? e).slice(0, 200);

// ---- the generated entry: what `model.json` would emit, and nothing the app wrote ----
const ROUTES = [
  { method: 'POST', path: '/api/items', operation: 'write' },
  { method: 'GET', path: '/api/items', operation: 'state' },
];

function scopeCode(version, net) {
  return {
    compatibilityDate: COMPAT,
    mainModule: 'scope.js',
    modules: { 'scope.js': SCOPE_SRC, 'version.js': `export default ${JSON.stringify(version)};` },
    env: {},
    ...(net === 'open' ? {} : { globalOutbound: null }),
  };
}

export class Sink extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/hit') {
      this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS hits (label TEXT)');
      this.ctx.storage.sql.exec('INSERT INTO hits (label) VALUES (?)', url.searchParams.get('label') ?? '');
    }
    return json({ ok: true });
  }
}

export class Supervisor extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    constructed += 1;
    this.born = `${INSTANCE_ID()}:${constructed}`;
    const sql = ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS s_runs (n INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, at INTEGER, born TEXT)');
    sql.exec('CREATE TABLE IF NOT EXISTS s_rows (id TEXT PRIMARY KEY)');
    sql.exec('CREATE TABLE IF NOT EXISTS s_flags (k TEXT PRIMARY KEY, v TEXT)');
    try {
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    } catch {}
  }

  #flag(k, fallback) {
    const row = this.ctx.storage.sql.exec('SELECT v FROM s_flags WHERE k = ?', k).toArray()[0];
    return row ? row.v : fallback;
  }

  #setFlag(k, v) {
    this.ctx.storage.sql.exec('INSERT OR REPLACE INTO s_flags (k, v) VALUES (?, ?)', k, String(v));
  }

  #run(kind) {
    this.ctx.storage.sql.exec('INSERT INTO s_runs (kind, at, born) VALUES (?, ?, ?)', kind, Date.now(), this.born);
  }

  #facet(name = 'scope', loaderId) {
    const version = this.#flag('version', 'v1');
    const net = this.#flag('net', 'closed');
    const id = loaderId ?? `scope:${version}:${net}`;
    const worker = this.env.LOADER.get(id, () => scopeCode(version, net));
    return this.ctx.facets.get(name, () => ({ class: worker.getDurableObjectClass('Scope') }));
  }

  /** The one alarm, moved only earlier (scope-do.ts's rule). */
  async #arm(at) {
    if (at == null) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  /** A crash: optionally after a real outbound message, so earlier writes are flushed first. */
  async #crash(io) {
    if (io) await this.env.SINK.get(this.env.SINK.idFromName('sink')).fetch('https://sink/hit?label=before-crash');
    this.ctx.abort(new Error('spike crash'));
    throw new Error('unreachable after abort');
  }

  async alarm(info) {
    this.#run(`alarm:retry=${info?.retryCount ?? 0}`);
    const failFirst = Number(this.#flag('failFirst', '0'));
    const r = await this.#facet().drain({ by: 'supervisor-alarm', failFirst });
    this.#run(`alarm-delivered:${r.delivered.join(',')}`);
    await this.#arm(r.nextDue);
  }

  async fetch(request) {
    const url = new URL(request.url);
    const q = (k, d) => url.searchParams.get(k) ?? d;
    const op = url.pathname.replace(/^\/(x|api)\//, '');

    if (request.headers.get('upgrade') === 'websocket') {
      if (q('owner', 'supervisor') === 'facet') return this.#facet().fetch(request);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, ['live']);
      server.serializeAttachment({ subscribed: Date.now() });
      return new Response(null, { status: 101, webSocket: client });
    }

    switch (op) {
      case 'flag':
        this.#setFlag(q('k'), q('v'));
        return json({ ok: true });
      case 'items':
      case 'write': {
        if (request.method === 'GET') return json(await this.#facet().state());
        const [mode, crash, io, due] = [q('mode', 'prearm-sync'), q('crash', 'none'), q('io', '0') === '1', Number(q('due', '300'))];
        const id = q('id', crypto.randomUUID());
        if (mode.startsWith('prearm')) {
          await this.#arm(Date.now() + due);
          if (mode === 'prearm-sync') await this.ctx.storage.sync();
        }
        if (crash === 'before-facet') await this.#crash(io);
        let r;
        try {
          r = await this.#facet().write({ id, dueInMs: due, nativeAlarm: mode === 'native', throwAfter: q('throw', '0') === '1' });
        } catch (e) {
          r = { threw: err(e) };
        }
        if (crash === 'after-facet') await this.#crash(io);
        if (mode === 'naive' && r.nextDue) await this.#arm(r.nextDue);
        if (crash === 'after-arm') await this.#crash(io);
        return json(r);
      }
      case 'cross': {
        // A supervisor write and a facet write, then a crash: which survive?
        const id = q('id');
        const order = q('order', 'supervisor-first');
        const sup = () => this.ctx.storage.sql.exec('INSERT INTO s_rows (id) VALUES (?)', id);
        if (order === 'supervisor-first') sup();
        await this.#facet().write({ id, dueInMs: 3_600_000 });
        if (order === 'facet-first') sup();
        await this.#crash(q('io', '0') === '1');
        return json({});
      }
      case 'state': {
        const sql = this.ctx.storage.sql;
        return json({
          supervisor: {
            born: this.born,
            alarm: await this.ctx.storage.getAlarm(),
            runs: sql.exec('SELECT kind FROM s_runs ORDER BY n').toArray().map((r) => r.kind),
            rows: sql.exec('SELECT id FROM s_rows').toArray().map((r) => r.id),
            sockets: this.ctx.getWebSockets().length,
          },
          facet: await this.#facet().state(),
        });
      }
      case 'ping':
        return json({ born: this.born });
      case 'facet-ping':
        return json(await this.#facet().ping());
      case 'busy':
        return json(await this.#facet().busy(Number(q('ms', '500'))));
      case 'slow':
        return json(await this.#facet().slow(Number(q('ms', '500'))));
      case 'parallel': {
        // Two facets of one object, under one loader id or two, each busy at once.
        const same = q('same', '1') === '1';
        const a = this.#facet('par-a', 'par:x');
        const b = this.#facet('par-b', same ? 'par:x' : 'par:y');
        const ms = Number(q('ms', '400'));
        const [ra, rb] = await Promise.all([a.busy(ms), b.busy(ms)]);
        return json({ a: ra.born, b: rb.born });
      }
      case 'restart-facet':
        if (q('version')) this.#setFlag('version', q('version'));
        this.ctx.facets.abort('scope', new Error('restarted by the spike'));
        return json({ aborted: true });
      case 'network':
        return json(await this.#facet().network());
      case 'crash':
        await this.#crash(q('io', '0') === '1');
        return json({});
      default:
        return json({ error: `unknown ${op}` }, 404);
    }
  }

  async webSocketMessage(ws, data) {
    const msg = JSON.parse(data);
    const facet = this.#facet();
    if (msg.op === 'write' || msg.op === 'write-throw' || msg.op === 'write-crash') {
      let r;
      try {
        r = await facet.write({ id: msg.id, dueInMs: 3_600_000, throwAfter: msg.op === 'write-throw' });
      } catch (e) {
        ws.send(JSON.stringify({ failed: msg.id, error: err(e) }));
        return;
      }
      if (msg.op === 'write-crash') await this.#crash(false); // committed in the facet, never broadcast
      ws.send(JSON.stringify({ ack: msg.id, seq: r.seq, facet: r.born, version: r.version, supervisor: this.born }));
      // Live reads: the change goes out after the facet's commit, in commit order.
      for (const s of this.ctx.getWebSockets('live')) s.send(JSON.stringify({ change: msg.id, seq: r.seq }));
      return;
    }
    if (msg.op === 'since') {
      ws.send(JSON.stringify({ since: msg.seq, rows: await facet.since(msg.seq) }));
      return;
    }
    const p = await facet.ping();
    ws.send(JSON.stringify({ who: true, supervisor: this.born, facet: p.born, attachment: ws.deserializeAttachment() }));
  }

  webSocketClose(ws, code) {
    try {
      ws.close(code, 'closing');
    } catch {}
  }
}

export default {
  async fetch(request, env) {
    if (!env.SPIKE_TOKEN || (request.headers.get('x-spike-token') ?? new URL(request.url).searchParams.get('token')) !== env.SPIKE_TOKEN) {
      return json({ error: 'token' }, 401);
    }
    const url = new URL(request.url);
    if (url.pathname === '/entry-isolate') {
      // Has any app code run in this, the script's own isolate?
      return json({
        appModuleRan: globalThis.__APP_MODULE_RAN__ === true,
        prototypePolluted: {}.__appPolluted !== undefined,
        jsonParseNative: /\[native code\]/.test(JSON.parse.toString()),
        born: INSTANCE_ID(),
      });
    }
    if (url.pathname.startsWith('/app/')) {
      // The app's own routes run in a loaded isolate: no bindings, no network.
      const app = env.LOADER.get(`app:v1`, () => ({ compatibilityDate: COMPAT, mainModule: 'app.js', modules: { 'app.js': APP_SRC }, env: {}, globalOutbound: null }));
      return app.getEntrypoint().fetch(request);
    }
    const object = url.searchParams.get('object');
    if (!object) return json({ error: 'object' }, 400);
    const route = ROUTES.find((r) => r.method === request.method && r.path === url.pathname);
    if (!route && !url.pathname.startsWith('/x/') && !url.pathname.startsWith('/ws')) return json({ error: 'no route' }, 404);
    try {
      return await env.SUPERVISOR.get(env.SUPERVISOR.idFromName(object)).fetch(request);
    } catch (e) {
      return json({ error: err(e) }, 500);
    }
  },
};
