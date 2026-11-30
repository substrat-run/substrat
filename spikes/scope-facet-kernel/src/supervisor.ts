// The supervisor: the only class the script executes, platform code (RFC §6.2). One object per scope,
// named `<tenant>:<scope>`. The scope's code (kernel + todo modules) travels inert as a Text module and
// is loaded through the Worker Loader under the id (release, tenant, app) — RFC §6.3 — then run as a
// facet with storage of its own, `globalOutbound: null` and an env of plain values only.
//
// The platform's own host (CloudflareScopeHost, CP-less) drives the facet exactly as it drives a scope
// DO today, through a one-object namespace shim whose get() is this object's facet.
//
// Every route needs `x-spike-token` (a random value set at deploy).
//   POST /provision?tenant=&scope=&release=          provision the scope, owner seated
//   POST /invoke?tenant=&scope=&release=&op=         one operation as the owner (body = input JSON)
//   POST /warm?tenant=&scope=&release=&n=            n create-list invokes, timed one by one
//   POST /probe?tenant=&scope=&release=              the facet's isolate facts
//   POST /concurrency?tenant=&scope=&release=&ms=    facet busy for ms, supervisor timed meanwhile
//   POST /ping                                       the supervisor alone
import { DurableObject } from 'cloudflare:workers';
import { CloudflareScopeHost } from '../../../packages/adapter-cloudflare/dist/index.js';
import { principalId, scopeId, tenantId } from '../../../packages/contracts/dist/index.js';
import { ROLES, ENTITY_GRANTS, permissions } from '../../../demos/todo/src/provision.js';
// The inert scope bundle. Never imported as code by this script.
import SCOPE_BUNDLE from './scope-bundle.txt';

const COMPATIBILITY_DATE = '2026-07-01';
const APP = 'todo';
const OWNER = '01HZ0000000000000000000000';

interface Env {
  SUPERVISOR: DurableObjectNamespace;
  LOADER: { get(id: string, code: () => unknown): { getDurableObjectClass(name: string): unknown } };
  SPIKE_TOKEN: string;
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

export class Supervisor extends DurableObject<Env> {
  private loadedRelease: string | null = null;
  private loads: Record<string, number> = {};

  private loaderId(release: string, tenant: string): string {
    return `${release}:${tenant}:${APP}`;
  }

  /** The facet under the (release, tenant, app) id; a new release aborts the old facet first. */
  private facet(release: string, tenant: string): any {
    const ctx = this.ctx as any;
    if (this.loadedRelease !== null && this.loadedRelease !== release) {
      ctx.facets.abort('scope', new Error(`release ${this.loadedRelease} -> ${release}`));
    }
    this.loadedRelease = release;
    const id = this.loaderId(release, tenant);
    const worker = this.env.LOADER.get(id, () => {
      this.loads[id] = (this.loads[id] ?? 0) + 1;
      return {
        compatibilityDate: COMPATIBILITY_DATE,
        compatibilityFlags: ['nodejs_compat'],
        mainModule: 'scope.js',
        modules: { 'scope.js': SCOPE_BUNDLE },
        env: { SUBSTRAT_VERSION_ID: release },
        globalOutbound: null,
      };
    });
    return ctx.facets.get('scope', () => ({ class: worker.getDurableObjectClass('Scope') }));
  }

  private host(release: string, tenant: string, scope: string): CloudflareScopeHost {
    const facet = () => this.facet(release, tenant);
    const ns = {
      idFromName: (name: string) => {
        if (name !== scope) throw new Error(`spike shim: this supervisor holds ${scope}, not ${name}`);
        return { name, toString: () => name, equals: (o: { name?: string }) => o?.name === name };
      },
      get: () => facet(),
    };
    return new CloudflareScopeHost({ scope: ns as unknown as DurableObjectNamespace, permissions });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const q = url.searchParams;
    if (url.pathname === '/ping') return json({ pong: Date.now() });
    const tenant = tenantId.parse(q.get('tenant'));
    const scope = scopeId.parse(q.get('scope'));
    const release = q.get('release') ?? 'r1';
    const owner = principalId.parse(OWNER);
    const host = this.host(release, tenant, scope);
    const timed = async <T>(f: () => Promise<T>) => {
      const t = Date.now();
      const value = await f();
      return { ms: Date.now() - t, value };
    };

    if (url.pathname === '/provision') {
      const r = await timed(() =>
        host.provisionScopeLocal({ tenantId: tenant, scopeId: scope, owner, roles: ROLES, ownerRoleKey: 'admin', entityGrants: ENTITY_GRANTS }),
      );
      return json({ ms: r.ms, loads: this.loads });
    }
    if (url.pathname === '/invoke') {
      const op = q.get('op') ?? 'todo/create-list';
      const input = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
      const r = await timed(async () => (await host.getScope(owner, tenant, scope, { verifiedEmail: 'owner@example.com' } as never)).invoke(op, input));
      return json({ ms: r.ms, value: r.value, loads: this.loads });
    }
    if (url.pathname === '/warm') {
      const n = Number(q.get('n') ?? 20);
      const s = await host.getScope(owner, tenant, scope);
      const ms: number[] = [];
      for (let i = 0; i < n; i += 1) {
        const t = Date.now();
        await s.invoke('todo/create-list', { name: `warm ${i}` });
        ms.push(Date.now() - t);
      }
      const reads: number[] = [];
      for (let i = 0; i < n; i += 1) {
        const t = Date.now();
        await s.invoke('todo/my-lists', {});
        reads.push(Date.now() - t);
      }
      return json({ writes: ms, reads, loads: this.loads });
    }
    if (url.pathname === '/probe') {
      const r = await timed(() => this.facet(release, tenant).probe());
      return json({ ms: r.ms, ...(r.value as object), loaderId: this.loaderId(release, tenant), loads: this.loads });
    }
    if (url.pathname === '/concurrency') {
      // Is the parent free while its facet computes? Facet spins for ms with no I/O; meanwhile the
      // supervisor answers a self-ping through its own namespace (a second request to this object).
      const ms = Number(q.get('ms') ?? 300);
      await this.facet(release, tenant).probe(); // loaded first, so the spin is all that is timed
      // On the edge Date.now() does not advance during pure computation, so completion ORDER is
      // what is measured: each promise takes the next number when it settles. Pings first warmed.
      const self = this.env.SUPERVISOR.get(this.ctx.id);
      const otherObj = this.env.SUPERVISOR.get(this.env.SUPERVISOR.idFromName('concurrency-control'));
      const h = { headers: { 'x-spike-token': this.env.SPIKE_TOKEN } };
      await self.fetch('https://supervisor/ping', h); await otherObj.fetch('https://supervisor/ping', h);
      let seq = 0;
      const t0 = Date.now();
      const spin = this.facet(release, tenant).busy(ms).then((r) => ({ order: ++seq, ms: Date.now() - t0, spun: r.spun }));
      const ping = self.fetch('https://supervisor/ping', h).then(() => ({ order: ++seq, ms: Date.now() - t0 }));
      const other = otherObj.fetch('https://supervisor/ping', h).then(() => ({ order: ++seq, ms: Date.now() - t0 }));
      const [s, p, o] = await Promise.all([spin, ping, other]);
      return json({ spinOrder: s.order, pingOrder: p.order, otherOrder: o.order, spun: s.spun, spinDoneMs: s.ms, pingDoneMs: p.ms, otherDoneMs: o.ms });
    }
    return json({ error: 'no such route' }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.SPIKE_TOKEN || request.headers.get('x-spike-token') !== env.SPIKE_TOKEN) return new Response('no', { status: 404 });
    const url = new URL(request.url);
    const object = url.pathname === '/ping' ? (url.searchParams.get('object') ?? 'ping') : `${url.searchParams.get('tenant')}:${url.searchParams.get('scope')}`;
    return env.SUPERVISOR.get(env.SUPERVISOR.idFromName(object)).fetch(request);
  },
};
