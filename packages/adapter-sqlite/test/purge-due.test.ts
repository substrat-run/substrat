/**
 * #3540: purges due by event on the pure host. It has no alarm, so the pass is its one runner, due by
 * the host's clock from the trashed rows themselves (`purgeDue: 'event'`), and `purgeAlarmAt` is the
 * instant a Durable Object would arm its alarm for. The shared suite holds both adapters to the rest.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moduleId, permissionKey, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { purgeDueByEventContractSuite, trashMod, TRASH_MODULE_ID } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const MODULE = moduleId.parse(TRASH_MODULE_ID);
const KEYS = ['box:read', 'box:write', 'box:archive', 'box:trash', 'box:delete'].map((k) => permissionKey.parse(k));

purgeDueByEventContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-purge-due-'));
  const host = new SqliteScopeHost({ dir, purgeDue: 'event' });
  host.registerModule(trashMod);
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());
  await host.admin.createTenant(staff, { id: tenant, slug: `purge-due-${tenant.slice(-10).toLowerCase()}`, name: 'Purge due' });
  await host.admin.grantEntitlement(staff, tenant, 'trash');
  await host.admin.defineRole(staff, tenant, { key: 'boxer', permissions: KEYS, source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: owner, roleKey: 'boxer', node: { tenantId: tenant, scopeId: null } });
  const db = (t: TenantId, s: ScopeId) =>
    (host as unknown as { runtime(t: TenantId, s: ScopeId): { db: { prepare(q: string): { run(...a: unknown[]): unknown } } } }).runtime(t, s).db;
  return {
    host,
    freshScope: async () => {
      const scope = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: scope });
      await host.admin.activateScope(staff, tenant, scope);
      return { tenant, scope, owner };
    },
    raw: async (t, s, sql, params = []) => {
      db(t, s).prepare(sql).run(...params);
    },
    alarmAt: async (t, s) => {
      const at = await host.purgeAlarmAt(t, s);
      return at === null ? null : Date.parse(at);
    },
    // No alarm here: what a Durable Object's alarm asks its sweeper for, the purges alone.
    fireAlarm: async (t, s) => {
      await host.runDueSchedules(MODULE, t, s, { purgeAlarm: true });
    },
    pass: (t, s) => host.runDueSchedules(MODULE, t, s),
    // Nothing is armed here: the due date is read from the rows every time.
    forgetAlarm: async () => {},
    passRunsPurges: true,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
