import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { AdminEntryInput, ControlPlaneDO } from '../src/control-plane-do.js';
import { CloudflareScopeHost } from '../src/host.js';
import { insertOf, NOW } from './directory-split-fixture.js';

/**
 * K-68, toward 3f: a directory write addressed by a scope id names the scope's tenant, in an argument or
 * in the admin row it carries, and the directory holds it to that name whichever store has the scope.
 */
describe('a directory write on a scope names its tenant (K-68)', () => {
  it('serves the scope’s own tenant and refuses another before anything is written', async () => {
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`scope-calls-${ulid()}`));
    const [own, other, scope] = [ulid(), ulid(), ulid()];
    await runInDurableObject(directory, async (instance, { storage }) => {
      const cp = instance as unknown as ControlPlaneDO;
      for (const id of [own, other]) insertOf(storage.sql, 'tenants', { tenant_id: id, slug: `s-${id.toLowerCase()}`, name: 'S', status: 'active', created_at: NOW });
      insertOf(storage.sql, 'scopes', { scope_id: scope, tenant_id: own, status: 'provisioning', vertical: 'acme', created_at: NOW });
      const audit = (t: string): AdminEntryInput => ({ id: ulid(), actor: 'staff:test', action: 'test', tenantId: t, scopeId: scope, vertical: null, before: null, after: null, at: NOW });
      const held = () => [storage.sql.exec('SELECT * FROM scopes WHERE scope_id = ?', scope).toArray(), storage.sql.exec('SELECT COUNT(*) AS n FROM _substrat_admin_log').toArray()];
      const calls: [string, (t: string) => unknown][] = [
        ['setMigrationState', (t) => cp.setMigrationState(scope, 'v2', null, t)],
        ['setScopeExpiresAt', (t) => cp.setScopeExpiresAt(scope, '2030-01-01T00:00:00.000Z', audit(t))],
        ['setScopeServingRef', (t) => cp.setScopeServingRef(scope, 'script', undefined, undefined, audit(t))],
        ['markScopeProvisioned', (t) => cp.markScopeProvisioned(scope, 'v2', false, undefined, audit(t))],
        ['deleteScopeDirectory', (t) => cp.deleteScopeDirectory(scope, 'provisioning', t)],
      ];
      for (const [method, call] of calls) {
        const before = held();
        await expect(async () => call(other), method).rejects.toThrow(/does not belong to tenant/);
        expect(held(), method).toEqual(before);
        await call(own);
        expect(held(), method).not.toEqual(before);
      }
    });
  });

  it('holds a scope’s erasure keys, lifecycle records and support sessions to its tenant', async () => {
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`scope-rows-${ulid()}`));
    const [own, other, scope, session] = [ulid(), ulid(), ulid(), ulid()];
    await runInDurableObject(directory, async (instance, { storage }) => {
      const cp = instance as unknown as ControlPlaneDO;
      for (const id of [own, other]) insertOf(storage.sql, 'tenants', { tenant_id: id, slug: `r-${id.toLowerCase()}`, name: 'R', status: 'active', created_at: NOW });
      insertOf(storage.sql, 'scopes', { scope_id: scope, tenant_id: own, status: 'active', vertical: 'acme', created_at: NOW });
      await cp.insertSubjectKey({ scopeId: scope, subjectId: 'sub', tenantId: own, keyId: 'k1', wrappedDek: 'w', createdAt: NOW });
      const held = () => ['scope_tenant_asks', 'scope_lifecycle_receipts', 'scope_lifecycle_failures'].map((t) => storage.sql.exec(`SELECT COUNT(*) AS n FROM ${t}`).one().n);
      const reads: ((t: string) => unknown)[] = [(t) => cp.readSubjectKey(scope, 'sub', t), (t) => cp.readSubjectKeys(scope, ['sub'], t)];
      for (const read of reads) {
        await expect(async () => read(other)).rejects.toThrow(/does not belong to tenant/);
        expect([read(own)].flat()).toMatchObject([{ keyId: 'k1' }]);
      }
      const calls: [string, (t: string) => unknown, number[]][] = [
        ['recordTenantAsks', (t) => cp.recordTenantAsks([scope], NOW, { [scope]: t }), [1, 0, 0]],
        ['recordLifecycleFailure', (t) => cp.recordLifecycleFailure(scope, 'r1', 'd1', 'no answer', NOW, t), [1, 0, 1]],
        ['recordLifecycleReceipt', (t) => cp.recordLifecycleReceipt(scope, 'r1', NOW, true, 'd1', t), [1, 1, 0]],
      ];
      for (const [method, call, after] of calls) {
        const before = held();
        await expect(async () => call(other), method).rejects.toThrow(/does not belong to tenant/);
        expect(held(), method).toEqual(before);
        await call(own);
        expect(held(), method).toEqual(after);
      }
      // A support session another tenant's door asks for is unknown to it, as it will be to that tenant's object.
      await cp.writeImpersonation([session, 'staff:test', 'p', own, scope, 'why', 'read', NOW, NOW, null]);
      expect([await cp.readImpersonation(session, other), (await cp.readImpersonation(session, own))?.id]).toEqual([undefined, session]);
    });
  });

  it('is named by the host through a scope’s life', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    const staff = platformActorId.parse(ulid());
    const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
    await host.admin.createTenant(staff, { id: t, slug: `h-${t.toLowerCase()}`, name: 'H' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'acme' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, 'script');
    await host.admin.markScopeProvisioned(staff, t, s, null);
    const fork = await host.snapshotScope(staff, t, s);
    await host.admin.setScopeExpiresAt(staff, t, fork, '2030-01-01T00:00:00.000Z');
    await host.deleteSnapshot(staff, t, fork);
    // The host's directory is the one object it names itself; nothing else in this file reaches it.
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    const seen = await runInDurableObject(directory, (cp, { storage }) => ({
      unnamed: [...(cp as unknown as { unnamedScopeCalls: Set<string> }).unnamedScopeCalls],
      migrated: storage.sql.exec('SELECT schema_version FROM scopes WHERE scope_id = ?', s).one().schema_version !== null,
    }));
    expect(seen).toEqual({ unnamed: [], migrated: true });
  });
});
