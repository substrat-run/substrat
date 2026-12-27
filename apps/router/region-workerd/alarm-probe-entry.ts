/**
 * Test entry for the opt-in cluster proof only: the region bundle, plus one Durable Object that sets an alarm, because an app
 * running as a facet can not ("Facets currently cannot set alarms") and no class of the region uses one. Answers `/__alarm/arm`
 * and `/__alarm/count` itself and hands every other request to the region.
 */
import { DurableObject } from 'cloudflare:workers';
import region from '../src/region.js';

export * from '../src/region.js';

export class AlarmProbe extends DurableObject {
  async alarm() {
    this.ctx.storage.sql.exec('create table if not exists fired (n integer)');
    this.ctx.storage.sql.exec('insert into fired values (1)');
  }
  async arm(ms: number) { await this.ctx.storage.setAlarm(Date.now() + ms); }
  async count() {
    this.ctx.storage.sql.exec('create table if not exists fired (n integer)');
    return this.ctx.storage.sql.exec('select count(*) as c from fired').one().c as number;
  }
}

/** An object that counts its calls, can take its time, and holds a socket: what a planned stop is measured against (`REGION_CLUSTER_PLANNED`). */
export class LoadProbe extends DurableObject {
  async fetch(request: Request) {
    if (request.headers.get('upgrade') === 'websocket') {
      const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
      server.accept();
      server.addEventListener('message', (e) => server.send(String(e.data)));
      server.addEventListener('close', () => server.close());
      return new Response(null, { status: 101, webSocket: client });
    }
    const sql = this.ctx.storage.sql;
    sql.exec('create table if not exists hits (n integer)');
    sql.exec('insert into hits values (1)');
    const ms = Number(new URL(request.url).searchParams.get('ms') ?? 0);
    if (ms > 0) await new Promise((r) => setTimeout(r, ms));
    return Response.json({ hits: sql.exec('select count(*) as c from hits').one().c });
  }
}

export default {
  async fetch(request: Request, env: { PROBE: DurableObjectNamespace<AlarmProbe>; LOAD: DurableObjectNamespace<LoadProbe> }, ctx: ExecutionContext) {
    const { pathname, searchParams } = new URL(request.url);
    const object = /^\/__obj\/([^/]+)\//.exec(pathname);
    if (object) return env.LOAD.get(env.LOAD.idFromName(object[1]!)).fetch(request);
    const probe = env.PROBE.get(env.PROBE.idFromName('probe'));
    if (pathname === '/__alarm/arm') { await probe.arm(Number(searchParams.get('ms'))); return Response.json({ armed: true }); }
    if (pathname === '/__alarm/count') return Response.json({ fired: await probe.count() });
    return (region as unknown as { fetch(r: Request, e: unknown, c: ExecutionContext): Promise<Response> }).fetch(request, env, ctx);
  },
};
