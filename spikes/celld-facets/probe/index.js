import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";

// One token per HOST isolate (the supervisor's), to correlate with facet isolates.
const HOST = crypto.randomUUID().slice(0, 8);

// The facet's code travels inert, as Track B has it. Module scope = one per loaded isolate.
const PROBE = `
import { DurableObject } from "cloudflare:workers";
const TOKEN = crypto.randomUUID().slice(0, 8);
let calls = 0;
export class Probe extends DurableObject {
  whoami() {
    calls++;
    return { token: TOKEN, calls, leak: globalThis.__leak ?? null,
      proto: ({}).__polluted ?? null, arrayTag: [].tag ?? null,
      envKeys: Object.keys(this.env), id: String(this.ctx.id) };
  }
  pollute(tag) {
    globalThis.__leak = tag;
    Object.prototype.__polluted = tag;
    Object.defineProperty(Array.prototype, "tag", { value: tag, configurable: true, writable: true });
    return true;
  }
  write(tag) {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS t(v TEXT)");
    sql.exec("INSERT INTO t VALUES (?)", tag);
    return sql.exec("SELECT v FROM t").toArray().map((r) => r.v);
  }
  tables() {
    return this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table'").toArray().map((r) => r.name);
  }
  attach() {
    try { this.ctx.storage.sql.exec("ATTACH DATABASE '/tmp/x.db' AS x"); return "attached"; }
    catch (e) { return String(e.message ?? e); }
  }
  async egress(url) {
    try { const r = await fetch(url); return { status: r.status, body: (await r.text()).slice(0, 300) }; }
    catch (e) { return { error: String(e.message ?? e) }; }
  }
  async alarm_() {
    try { await this.ctx.storage.setAlarm(Date.now() + 60000); return "set"; }
    catch (e) { return String(e.message ?? e); }
  }
  spin(n) { let x = 0; for (let i = 0; i < n; i++) x += Math.sqrt(i); return x > 0 ? "done" : "zero"; }
  globals() { return Object.getOwnPropertyNames(globalThis).filter((k) => /env|LOADER|SUP|celld|Deno|host/i.test(k)); }
}`;

export class Gate extends WorkerEntrypoint {
  fetch(req) {
    return Response.json({ gate: true, tenant: this.ctx.props.tenant, scope: this.ctx.props.scope, url: req.url });
  }
}

export class Supervisor extends DurableObject {
  facet(tenant, scope, mode, outbound, cpuMs) {
    const isolateId = mode === "release" ? "rel1" : `rel1:${tenant}:app`;
    const globalOutbound = outbound === "null" ? null
      : outbound === "inherit" ? undefined
      : this.ctx.exports.Gate({ props: { tenant, scope } });
    const worker = this.env.LOADER.get(isolateId + (cpuMs ? `:cpu${cpuMs}` : ""), () => ({
      compatibilityDate: "2026-01-01",
      compatibilityFlags: ["js_rpc"],
      mainModule: "probe.js",
      modules: { "probe.js": PROBE },
      env: {},
      ...(globalOutbound === undefined ? {} : { globalOutbound }),
      ...(cpuMs ? { limits: { cpuMs } } : {}),
    }));
    return { isolateId, stub: this.ctx.facets.get("scope", () => ({ class: worker.getDurableObjectClass("Probe") })) };
  }
  async run(op, tenant, scope, mode, arg, outbound, cpuMs) {
    const { isolateId, stub } = this.facet(tenant, scope, mode, outbound, cpuMs);
    const t0 = Date.now();
    let result;
    try {
      switch (op) {
        case "whoami": result = await stub.whoami(); break;
        case "pollute": result = await stub.pollute(arg); break;
        case "write": result = await stub.write(arg); break;
        case "tables": result = { facet: await stub.tables(),
          supervisor: this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table'").toArray().map((r) => r.name) }; break;
        case "attach": result = await stub.attach(); break;
        case "egress": result = await stub.egress(arg); break;
        case "alarm": result = await stub.alarm_(); break;
        case "spin": result = await stub.spin(Number(arg)); break;
        case "suptable": {
          const out = {};
          const q = { count: "SELECT COUNT(*) AS n FROM " + arg, select: "SELECT * FROM " + arg + " LIMIT 1", drop: "DROP TABLE " + arg };
          for (const k of Object.keys(q)) { try { out[k] = JSON.stringify(this.ctx.storage.sql.exec(q[k]).toArray()); } catch (e) { out[k] = "refused: " + (e.message ?? e); } }
          out.listed = this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map((r) => r.name).includes(arg);
          result = out; break;
        }
        case "globals": result = await stub.globals(); break;
        default: result = "unknown op";
      }
    } catch (e) { result = { threw: String(e.message ?? e) }; }
    return { host: HOST, isolateId, ms: Date.now() - t0, result };
  }
  // Load N distinct isolate ids from ONE supervisor: where does the cap bite?
  async cap(n) {
    const held = [];
    for (let i = 0; i < n; i++) {
      try {
        const w = this.env.LOADER.get(`cap:${i}`, () => ({ compatibilityDate: "2026-01-01", mainModule: "p.js",
          modules: { "p.js": "export default { fetch() { return new Response('ok') } }" } }));
        const r = await w.getEntrypoint().fetch("http://x/");
        await r.text();
        held.push(w);
      } catch (e) { return { loaded: i, error: String(e.message ?? e) }; }
    }
    return { loaded: n };
  }
}

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const q = (k, d) => u.searchParams.get(k) ?? d;
    if (u.pathname === "/cap") return Response.json(await env.SUP.getByName(`cap:${q("name", "x")}`).cap(Number(q("n", "300"))));
    const tenant = q("tenant", "a"), scope = q("scope", "1"), mode = q("mode", "tenant");
    const sup = env.SUP.getByName(`${tenant}:${scope}:${mode}`);
    return Response.json(await sup.run(q("op", "whoami"), tenant, scope, mode, q("arg", ""), q("outbound", "gate"), Number(q("cpu", "0")) || 0));
  },
};
