import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PlatformDrainKickDO } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';
import { ControlPlaneDO } from '@substrat-run/adapter-cloudflare';
import worker from '../src/worker.js';
import { SCHEDULED_PASS_OBJECT } from '../src/scheduled-pass.js';

const staff = platformActorId.parse(ulid());
const plain = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
const world: { t: TenantId; s: ScopeId }[] = [];
beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = plain();
  for (let a = 0; a < 16; a++) {
    const slug = `app${a}-${ulid().toLowerCase()}`;
    const versionId = ulid();
    await host.admin.registerVertical(staff, { slug, name: `App ${a}`, source: 'cli' });
    await host.admin.publishVersion(staff, { id: versionId, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}' });
    await host.admin.setVerticalServing(staff, slug, { versionId, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
    for (let t = 0; t < 2; t++) {
      const tenant = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
      for (let s = 0; s < 8; s++) {
        const sc = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: sc, vertical: slug, kind: 'served' } as never);
        await host.admin.activateScope(staff, tenant, sc);
        world.push({ t: tenant, s: sc });
      }
    }
  }
}, 300000);


it('probe', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await env.AUTH_DB.exec('CREATE TABLE IF NOT EXISTS fleet_regions (id TEXT, base_domain TEXT, platform_secret_ref TEXT)');
  const at = () => new Date(Date.now() - (Date.now() % 600_000) + 1000).toISOString();
  const served = new Set<string>();
  const bindings = () => ({
    ...env, DIRECTORY_BACKUPS: undefined, PLATFORM_SECRET: 'test-secret', SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
    DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
      const url = new URL(new Request(input as string, init).url);
      if (url.pathname === '/internal/database-size' || url.pathname === '/internal/attachment-size') return Response.json({ bytes: 4096 });
      if (url.pathname === '/internal/platform-requests') {
        const sc = url.searchParams.get('scopeId')!;
        if (served.has(sc)) return Response.json({ requests: [], next: null, pending: 0 });
        served.add(sc);
        return Response.json({ requests: [{ id: ulid(), kind: 'sweep-runs', payload: { version: null, entries: [{ kind: 'schedule', operation: 'x/tick', outcome: 'skipped', at: at() }] }, requestedBy: { system: 'scope-sweeper' }, impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: at(), settledAt: null }], next: null, pending: 0 });
      }
      if (url.pathname === '/internal/platform-requests/settle') return Response.json({ ok: true });
      if (url.pathname === '/internal/undrained-events') return Response.json([]);
      if (url.pathname === '/internal/prune-drained') return Response.json({ pruned: 0 });
      return new Response('not here', { status: 404 });
    } }) },
  });
  let storage!: { sql: SqlStorage };
  await runInDurableObject(drains.get(drains.idFromName(SCHEDULED_PASS_OBJECT)), async (_i, state) => { storage = state.storage as never; });
  const sqlProto = Object.getPrototypeOf(storage.sql) as { exec: (...a: unknown[]) => { rowsWritten: number; rowsRead: number } };
  const origExec = sqlProto.exec;
  let current = '(outside)';
  const calls = new Map<string, number>();
  const stm: { m: string; c: { rowsWritten: number; rowsRead: number } }[] = [];
  sqlProto.exec = function (this: unknown, ...a: unknown[]) { const c = origExec.apply(this, a); stm.push({ m: current, c }); return c; } as never;
  const P = ControlPlaneDO.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const restore: [string, unknown][] = [];
  for (const name of Object.getOwnPropertyNames(P)) {
    const f = P[name];
    if (name === 'constructor' || typeof f !== 'function') continue;
    restore.push([name, f]);
    P[name] = function (this: unknown, ...a: unknown[]) {
      const prev = current; current = name; calls.set(name, (calls.get(name) ?? 0) + 1);
      const r = f.apply(this, a);
      if (r && typeof (r as Promise<unknown>).then === 'function') return (r as Promise<unknown>).finally(() => { current = prev; });
      current = prev; return r;
    };
  }
  const report = (label: string, scopesN: number) => {
    const by = new Map<string, { n: number; w: number; r: number }>();
    for (const k of stm) { const e = by.get(k.m) ?? { n: 0, w: 0, r: 0 }; e.n++; e.w += k.c.rowsWritten; e.r += k.c.rowsRead; by.set(k.m, e); }
    const rows = [...new Set([...calls.keys(), ...by.keys()])].map((m) => ({ m, calls: calls.get(m) ?? 0, ...(by.get(m) ?? { n: 0, w: 0, r: 0 }) })).sort((x, y) => y.calls - x.calls).slice(0, 16);
    const out = `PROBE ${label}: ${scopesN} scopes\n` + rows.map((x) => `  ${x.m}\tcalls ${x.calls}\tstatements ${x.n}\twritten ${x.w}\tread ${x.r}`).join('\n');
    calls.clear(); stm.length = 0; return out;
  };
  const out: string[] = [];
  const N = 20;
  for (let i = 0; i < N; i++) {
    const { t, s } = world[i * 12]!;
    await runInDurableObject(drains.get(drains.idFromName(`kick-${s}`)), async (_i, state) => {
      const drain = new PlatformDrainKickDO(state, bindings() as never);
      await drain.kick(t, s, ['intents']);
      await state.storage.setAlarm(Date.now() + 60_000);
      await drain.alarm!();
    });
  }
  out.push(report('one kicked drain of one pulse (per scope: divide by 20)', N));
  const t0 = Date.now();
  await worker.scheduled({ cron: '*/15 * * * *', scheduledTime: t0 - 7200_000 } as ScheduledController, bindings() as never);
  calls.clear(); stm.length = 0;
  await worker.scheduled({ cron: '*/15 * * * *', scheduledTime: t0 } as ScheduledController, bindings() as never);
  out.push(report('*/15 pass', world.length));
  sqlProto.exec = origExec as never;
  for (const [n, f] of restore) P[n] = f as never;
  throw new Error('\n' + out.join('\n'));
}, 300000);
