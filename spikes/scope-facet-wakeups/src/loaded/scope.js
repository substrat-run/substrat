// The facet: a stand-in for the kernel's scope class plus an app's module. It travels inert (a Text
// module) and the supervisor loads it through the Worker Loader. It has its own SQLite: items, an
// outbox (what an alarm must deliver), a commit sequence (what live reads follow).
import { DurableObject } from 'cloudflare:workers';
import VERSION from './version.js';

let instance; // one per isolate evaluation of this module, drawn lazily (no randomness at global scope)
const INSTANCE_ID = () => (instance ??= crypto.randomUUID());
let constructed = 0;

export class Scope extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    constructed += 1;
    this.born = `${INSTANCE_ID()}:${constructed}`;
    const sql = ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, v TEXT, seq INTEGER)');
    sql.exec('CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, due_at INTEGER, delivered_at INTEGER, by TEXT)');
    sql.exec('CREATE TABLE IF NOT EXISTS runs (n INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, at INTEGER, born TEXT)');
    sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER)');
    sql.exec("INSERT OR IGNORE INTO meta (k, v) VALUES ('seq', 0), ('drain_failures', 0)");
  }

  #seq() {
    return this.ctx.storage.sql.exec("SELECT v FROM meta WHERE k = 'seq'").one().v;
  }

  nextDue() {
    const row = this.ctx.storage.sql.exec('SELECT MIN(due_at) AS d FROM outbox WHERE delivered_at IS NULL').one();
    return row.d ?? null;
  }

  /** One operation: an item, its outbox row and (optionally) the facet's own alarm, in one transaction. */
  write({ id, dueInMs = 200, nativeAlarm = false, throwAfter = false }) {
    let alarmError = null;
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec("UPDATE meta SET v = v + 1 WHERE k = 'seq'");
      const seq = this.#seq();
      sql.exec('INSERT INTO items (id, v, seq) VALUES (?, ?, ?)', id, VERSION, seq);
      sql.exec('INSERT INTO outbox (id, due_at) VALUES (?, ?)', id, now + dueInMs);
      if (nativeAlarm) {
        try {
          // setAlarm returns a promise; inside transactionSync it is queued with the transaction.
          const p = this.ctx.storage.setAlarm(now + dueInMs);
          p?.catch?.(() => {});
        } catch (err) {
          alarmError = String(err?.message ?? err);
        }
      }
      if (throwAfter) throw new Error('the operation failed after writing');
    });
    return { seq: this.#seq(), nextDue: this.nextDue(), alarmError, born: this.born, version: VERSION };
  }

  /** Called by the supervisor's alarm: deliver what is due, say what is next. */
  drain({ by = 'supervisor', failFirst = 0 } = {}) {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    sql.exec('INSERT INTO runs (kind, at, born) VALUES (?, ?, ?)', `drain:${by}`, now, this.born);
    const failures = sql.exec("SELECT v FROM meta WHERE k = 'drain_failures'").one().v;
    if (failures < failFirst) {
      sql.exec("UPDATE meta SET v = v + 1 WHERE k = 'drain_failures'");
      throw new Error(`drain failing on purpose (${failures + 1} of ${failFirst})`);
    }
    const due = sql.exec('SELECT id FROM outbox WHERE delivered_at IS NULL AND due_at <= ?', now).toArray().map((r) => r.id);
    for (const id of due) sql.exec('UPDATE outbox SET delivered_at = ?, by = ? WHERE id = ?', now, by, id);
    return { delivered: due, nextDue: this.nextDue(), born: this.born, version: VERSION };
  }

  /** The facet's own alarm, if the runtime ever calls it. */
  async alarm() {
    this.drain({ by: 'facet-alarm' });
    this.ctx.storage.sql.exec('INSERT INTO runs (kind, at, born) VALUES (?, ?, ?)', 'facet-alarm', Date.now(), this.born);
    const next = this.nextDue();
    if (next) await this.ctx.storage.setAlarm(next);
  }

  async state() {
    const sql = this.ctx.storage.sql;
    let alarm = null;
    let alarmError = null;
    try {
      alarm = await this.ctx.storage.getAlarm();
    } catch (err) {
      alarmError = String(err?.message ?? err);
    }
    return {
      items: sql.exec('SELECT id, seq, v FROM items ORDER BY seq').toArray(),
      outbox: sql.exec('SELECT id, delivered_at IS NOT NULL AS delivered, by FROM outbox ORDER BY id').toArray(),
      runs: sql.exec('SELECT kind, born FROM runs ORDER BY n').toArray(),
      seq: this.#seq(),
      alarm,
      alarmError,
      born: this.born,
      version: VERSION,
      sockets: this.ctx.getWebSockets().length,
    };
  }

  /** Live reads: everything committed after `seq`. */
  since(seq) {
    return this.ctx.storage.sql.exec('SELECT id, seq FROM items WHERE seq > ? ORDER BY seq', seq).toArray();
  }

  ping() {
    return { born: this.born, at: Date.now() };
  }

  /** Synchronous CPU, to see what else may run meanwhile. */
  busy(ms) {
    const end = performance.now() + ms;
    let n = 0;
    // performance.now() advances under CPU in workerd only coarsely; count iterations as well.
    while (performance.now() < end || n < ms * 20000) n += 1;
    return { n, born: this.born };
  }

  /** Asynchronous wait (a timer, no storage), to see whether calls interleave. */
  async slow(ms) {
    await new Promise((r) => setTimeout(r, ms));
    return { born: this.born };
  }

  /** The network, closed or not (globalOutbound). */
  async network() {
    try {
      await fetch('https://example.com/');
      return { fetch: 'reached' };
    } catch (err) {
      return { fetch: String(err?.message ?? err).slice(0, 120) };
    }
  }

  // ---- WebSockets owned by the facet (the alternative to the supervisor holding them) ----

  async fetch(request) {
    if (request.headers.get('upgrade') !== 'websocket') return new Response('facet', { status: 200 });
    const [client, server] = Object.values(new WebSocketPair());
    let mode = 'hibernation';
    try {
      this.ctx.acceptWebSocket(server, ['facet-live']);
      server.serializeAttachment({ since: this.#seq() });
    } catch (err) {
      mode = `acceptWebSocket threw: ${String(err?.message ?? err)}`;
      server.accept();
      server.addEventListener('message', (e) => this.#onMessage(server, e.data));
    }
    this.ctx.storage.sql.exec('INSERT INTO runs (kind, at, born) VALUES (?, ?, ?)', `facet-ws-accept:${mode}`, Date.now(), this.born);
    return new Response(null, { status: 101, webSocket: client });
  }

  #onMessage(ws, data) {
    const msg = JSON.parse(data);
    if (msg.op === 'write') {
      const r = this.write({ id: msg.id, dueInMs: 60_000 });
      ws.send(JSON.stringify({ ack: msg.id, seq: r.seq, born: this.born, version: VERSION }));
      for (const other of this.ctx.getWebSockets('facet-live')) other.send(JSON.stringify({ change: msg.id, seq: r.seq }));
    } else {
      ws.send(JSON.stringify({ pong: true, born: this.born, version: VERSION }));
    }
  }

  webSocketMessage(ws, data) {
    this.#onMessage(ws, data);
  }

  webSocketClose(ws, code) {
    try {
      ws.close(code, 'closing');
    } catch {}
  }
}
