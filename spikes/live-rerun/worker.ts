import { DurableObject } from 'cloudflare:workers';
import entry, { ScopeDO as Base, IdentityDO, SweeperDO } from '../src/worker.generated.js';
export { IdentityDO, SweeperDO };
const B = Base as any;
export class ScopeDO extends B {
  last: any[] = [];
  async invoke(...a: any[]) { this.last = a; return super.invoke(...a); }
  /** the last invoke, n times inside the object: what a watched re-run costs with no new mechanism */
  async again(n: number, idx?: number) {
    const a = this.last; let bytes = 0;
    const t0 = Date.now();
    for (let i = 0; i < n; i++) { const r = await super.invoke(...a); if (i === 0) bytes = JSON.stringify(r.result).length; }
    await scheduler.wait(0);
    return { ms: Date.now() - t0, bytes };
  }
  async rows() {
    const sql: any = this.ctx.storage.sql; const real = sql.exec; const cs: any[] = []; const q: string[] = [];
    sql.exec = (...a: any[]) => { const c = real.apply(sql, a); cs.push(c); q.push(a[0]); return c; };
    await super.invoke(...this.last); delete sql.exec;
    return { rows: cs.reduce((n, c) => n + c.rowsRead, 0), statements: cs.length, top: cs.map((c, i) => [c.rowsRead, q[i]!.replace(/\s+/g, ' ').slice(0, 90)]).sort((a: any, b: any) => b[0] - a[0]).slice(0, 4) };
  }
  async digest(n: number) {
    const r = await super.invoke(...this.last); const b = new TextEncoder().encode(JSON.stringify(r.result));
    const t0 = Date.now(); for (let i = 0; i < n; i++) await crypto.subtle.digest('SHA-256', b); await scheduler.wait(0);
    return { ms: Date.now() - t0, bytes: b.length };
  }
  async stringify(n: number) {
    const r = await super.invoke(...this.last); let x = 0;
    const t0 = Date.now(); for (let i = 0; i < n; i++) x += JSON.stringify(r.result).length; await scheduler.wait(0);
    return { ms: Date.now() - t0 };
  }
}
export class SockDO extends DurableObject {
  async fetch(req: Request) {
    const p = new WebSocketPair(); this.ctx.acceptWebSocket(p[1]); p[1].serializeAttachment({ w: 'x'.repeat(15000) });
    return new Response(null, { status: 101, webSocket: p[0] });
  }
  async attach(bytes: number) { const s = this.ctx.getWebSockets()[0]!; try { s.serializeAttachment('x'.repeat(bytes)); return 'ok'; } catch (e) { return String(e); } }
  async cast(bytes: number, rounds: number) {
    const m = 'x'.repeat(bytes); const ws = this.ctx.getWebSockets(); const t0 = Date.now();
    for (let i = 0; i < rounds; i++) { for (const s of ws) s.send(m); await scheduler.wait(0); }
    return { n: ws.length, ms: Date.now() - t0 };
  }
}
export default entry;
