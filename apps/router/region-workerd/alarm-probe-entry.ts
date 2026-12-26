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

export default {
  async fetch(request: Request, env: { PROBE: DurableObjectNamespace<AlarmProbe> }, ctx: ExecutionContext) {
    const { pathname, searchParams } = new URL(request.url);
    const probe = env.PROBE.get(env.PROBE.idFromName('probe'));
    if (pathname === '/__alarm/arm') { await probe.arm(Number(searchParams.get('ms'))); return Response.json({ armed: true }); }
    if (pathname === '/__alarm/count') return Response.json({ fired: await probe.count() });
    return (region as unknown as { fetch(r: Request, e: unknown, c: ExecutionContext): Promise<Response> }).fetch(request, env, ctx);
  },
};
