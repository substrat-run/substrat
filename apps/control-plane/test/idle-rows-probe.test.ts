import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import { SCHEDULED_PASS_OBJECT } from '../src/scheduled-pass.js';
import { warmControlPlane } from './do-warmup.js';
import { tenantDueWorkName, TENANT_DUE_INDEX_NAME } from '@substrat-run/adapter-cloudflare';
import { runDurableObjectAlarm } from 'cloudflare:test';
import { countRowsWritten } from '../../../tools/vitest/rows-written.js';

const OLD = new Set([1]);
const staff = platformActorId.parse(ulid());
const plain = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;

const TENANTS_PER_APP = 2; // 16 apps x 2 = 32 tenant rows
const SCOPES_PER_TENANT = __N__;
const tenants: string[] = [];
const oldAdapter = new Set<string>();
beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = plain();
  for (let a = 0; a < 16; a++) {
    const slug = `app${a}-${ulid().toLowerCase()}`;
    const versionId = ulid();
    await host.admin.registerVertical(staff, { slug, name: `App ${a}`, source: 'cli' });
    await host.admin.publishVersion(staff, { id: versionId, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}' });
    await host.admin.setVerticalServing(staff, slug, { versionId, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
    for (let t = 0; t < TENANTS_PER_APP; t++) {
      const tenant = tenantId.parse(ulid());
      tenants.push(tenant);
      await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
      for (let s = 0; s < SCOPES_PER_TENANT; s++) {
        const sc = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: sc, vertical: slug, kind: 'served' } as never);
        await host.admin.activateScope(staff, tenant, sc);
      }
    }
  }
}, 120000);

const bindings = () => ({
  ...env,
  DIRECTORY_BACKUPS: undefined,
  PLATFORM_SECRET: 'test-secret',
  SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
  DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
    const { pathname } = new URL(new Request(input as string, init).url);
    if (pathname === '/internal/database-size' || pathname === '/internal/attachment-size') return Response.json({ bytes: 4096 });
    if (pathname === '/internal/platform-requests') {
      const q = new URL(new Request(input as string, init).url).searchParams;
      const sc = q.get('scopeId')!;
      if (!OLD.has(sc.charCodeAt(sc.length - 1) % 2 ? 1 : 0)) return Response.json({ requests: [], next: null, pending: 0 });
      const id = ulid();
      return Response.json({ requests: [{ id, kind: 'sweep-runs', payload: { version: null, entries: [{ kind: 'schedule', operation: 'x/tick', outcome: 'skipped', at: new Date().toISOString() }, { kind: 'schedule', operation: 'x/other', outcome: 'skipped', at: new Date().toISOString() }] }, requestedBy: { system: 'scope-sweeper' }, impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: new Date().toISOString(), settledAt: null }], next: null, pending: 1 });
    }
    if (pathname === '/internal/platform-requests/settle') return Response.json({ ok: true });
    if (pathname === '/internal/undrained-events') return Response.json([]);
    if (pathname === '/internal/prune-drained') return Response.json({ pruned: 0 });
    return new Response('not here', { status: 404 });
  } }) },
});

it('probe', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  await env.AUTH_DB.exec('CREATE TABLE IF NOT EXISTS fleet_regions (id TEXT, base_domain TEXT, platform_secret_ref TEXT)');
  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(drains.get(drains.idFromName(SCHEDULED_PASS_OBJECT)), async (_i, state) => { storage = state.storage as never; });
  const out: string[] = [];
  const measure = async (label: string, fn: () => Promise<unknown>) => {
    const c = countRowsWritten(() => storage);
    await fn();
    out.push(`PROBE ${label}\n` + JSON.stringify(c.total()) + '\n' + c.statements(6).map((x) => `  ${x.rows}\t${x.table}\t${x.sql.slice(0, 110)}`).join('\n'));
    c.stop();
  };
  const t0 = Date.now();
  const cron = (c: string, at: number) => worker.scheduled({ cron: c, scheduledTime: at } as ScheduledController, bindings() as never);
  await cron('*/15 * * * *', t0 - 7200_000);
  const alarmAll = async () => { for (const t of tenants) { const ns = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace; const stub = ns.get(ns.idFromName(tenantDueWorkName(t as never))); if ((await runInDurableObject(stub, (_i, st) => st.storage.getAlarm())) !== null) await runDurableObjectAlarm(stub); } };
  await alarmAll();
  await cron('*/15 * * * *', t0 - 3600_000);
  await alarmAll();
  for (let i = 0; i < 3; i++) await measure(`*/15 pass ${i}`, () => cron('*/15 * * * *', t0 + i * 900_000));
  for (let i = 0; i < 2; i++) await measure(`*/3 pass ${i}`, () => cron('*/3 * * * *', t0 + i * 180_000));
  // alarms of the objects the passes armed
  const armed: string[] = [];
  const alarmOf = async (label: string, ns: DurableObjectNamespace, name: string) => {
    const stub = ns.get(ns.idFromName(name));
    const at = await runInDurableObject(stub, (_i, st) => st.storage.getAlarm());
    if (at === null) return;
    armed.push(label);
    await measure(`alarm ${label}`, () => runDurableObjectAlarm(stub));
  };
  await alarmOf('control-plane', env.CONTROL_PLANE as never, 'control-plane');
  await alarmOf('tenant-due-index', Reflect.get(env, 'TENANT_DUE_INDEX') as DurableObjectNamespace, TENANT_DUE_INDEX_NAME);
  await measure('alarm all tenant-due-work (30)', alarmAll);
  out.push('armed: ' + armed.join(', '));
  throw new Error('\n' + out.join('\n'));
}, 240000);
