/**
 * #3540: schedules due by an event on the pure host. It has no alarm, so its pass is the one runner:
 * a `due: 'event'` schedule that has run under that form runs when the date its work wrote has come
 * by the host's clock (`purgeDue: 'event'`), and `dueAlarmAt` is the instant a Durable Object would
 * arm its alarm for. The shared suite holds both adapters to the rest.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { moduleId, permissionKey, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { scheduleDueByEventContractSuite, dueMod, DUE_MODULE_ID } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const MODULE = moduleId.parse(DUE_MODULE_ID);
const KEYS = ['due:write', 'due:read'].map((k) => permissionKey.parse(k));

scheduleDueByEventContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-schedule-due-'));
  const host = new SqliteScopeHost({ dir, purgeDue: 'event' });
  host.registerModule(dueMod);
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const owner = principalId.parse(ulid());
  await host.admin.createTenant(staff, { id: tenant, slug: `due-${tenant.slice(-10).toLowerCase()}`, name: 'Due' });
  await host.admin.grantEntitlement(staff, tenant, 'due');
  await host.admin.defineRole(staff, tenant, { key: 'reminder', permissions: KEYS, source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: owner, roleKey: 'reminder', node: { tenantId: tenant, scopeId: null } });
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
      const at = await host.dueAlarmAt(t, s);
      return at === null ? null : Date.parse(at);
    },
    // No alarm here: what a Durable Object's alarm asks its sweeper's `runScopeDue` for.
    fireAlarm: async (t, s) => {
      await host.runDueSchedules(MODULE, t, s, { dueAlarm: true });
    },
    pass: (t, s) => host.runDueSchedules(MODULE, t, s),
    // Nothing is armed here: the due date is read from the row every time.
    forgetAlarm: async () => {},
    passRunsDue: true,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
