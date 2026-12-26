import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PlatformDrainKickDO } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.js';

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
  const at = () => new Date(Date.now() - (Date.now() % 600_000) + 1000).toISOString();
  const bindings = () => ({
    ...env, DIRECTORY_BACKUPS: undefined, PLATFORM_SECRET: 'test-secret', SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
    DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
      const url = new URL(new Request(input as string, init).url);
      if (url.pathname === '/internal/platform-requests') {
        return Response.json({ requests: [{ id: ulid(), kind: 'sweep-runs', payload: { version: null, entries: [{ kind: 'schedule', operation: 'x/tick', outcome: 'skipped', at: at() }] }, requestedBy: { system: 'scope-sweeper' }, impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: at(), settledAt: null }], next: null, pending: 1 });
      }
      if (url.pathname === '/internal/platform-requests/settle') return Response.json({ ok: true });
      if (url.pathname === '/internal/undrained-events') return Response.json([]);
      if (url.pathname === '/internal/prune-drained') return Response.json({ pruned: 0 });
      return new Response('not here', { status: 404 });
    } }) },
  });
  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(drains.get(drains.idFromName('probe')), async (_i, state) => { storage = state.storage as never; });
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    const { t, s } = world[i * 7]!;
    const c = countRowsWritten(() => storage);
    await runInDurableObject(drains.get(drains.idFromName(`kick-${s}`)), async (_i, state) => {
      const drain = new PlatformDrainKickDO(state, bindings() as never);
      await drain.kick(t, s, ['intents']);
      await state.storage.setAlarm(Date.now() + 60_000);
      await drain.alarm!();
    });
    out.push(`PROBE one pulse report, drained (#${i}), scopes in world: ${world.length}\n` + JSON.stringify(c.total()) + '\nWRITES\n' + c.statements(10).map((x) => `  ${x.rows}\t${x.table}\t${x.sql.slice(0, 100)}`).join('\n') + '\nREADS\n' + c.reads(8).map((x) => `  ${x.rowsRead} rows in ${x.calls} calls\t${x.sql.slice(0, 120)}`).join('\n'));
    c.stop();
  }
  throw new Error('\n' + out.join('\n'));
}, 300000);
