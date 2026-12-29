import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { insertOf, NOW } from './directory-split-fixture.js';
import { countRowsWritten, useStorage } from './rows-written.js';

/**
 * K-68 step 3f: a connection grant's grant and revoke, and a connection's release selection, name the
 * connection's tenant, as every other connection call does (#4418), so the directory is held to it before
 * anything is written and 3f can route them by the name, without the copy's row of the connection.
 */
type Directory = DurableObjectStub<ControlPlaneDO>;
const entry = (tenantId: string, action: string, scopeId: string | null = null) => ({
  id: ulid(), actor: 'staff:test', action, tenantId, scopeId, vertical: null, before: null, after: null, at: NOW,
});

describe('connection grants name their tenant (K-68 step 3f)', () => {
  it('refuses another tenant before anything is written, writes the same rows as before for its own, and logs no unnamed call', async () => {
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`conn-named-${ulid()}`)) as Directory;
    const [own, other, scope, connection] = [ulid(), ulid(), ulid(), `conn-${ulid()}`];
    await runInDurableObject(directory, (_i, { storage }) => {
      for (const id of [own, other]) insertOf(storage.sql, 'tenants', { tenant_id: id, slug: `c-${id.toLowerCase()}`, name: 'C', status: 'active', created_at: NOW });
      insertOf(storage.sql, 'scopes', { scope_id: scope, tenant_id: own, status: 'active', vertical: 'meridian', created_at: NOW });
      insertOf(storage.sql, '_substrat_connections', { id: connection, tenant_id: own, vertical: 'meridian', provider: 'fortnox', revoked_at: null });
    });
    const grant = (t: string) => directory.grantConnectionInDirectory(
      { connectionId: connection, tenantId: t, permission: 'tickets:read', scopeId: scope, expiresAt: null, grantedBy: 'staff:test', grantedAt: NOW },
      entry(t, 'grantToConnection', scope) as never,
    );
    const revoke = (t: string) => directory.revokeConnectionGrantInDirectory(
      { connectionId: connection, tenantId: t, permission: 'tickets:read', scopeId: scope, revokedAt: NOW, tupleChanged: false },
      entry(t, 'revokeFromConnection', scope) as never,
    );
    const select = (t: string) => directory.selectConnectorReleaseAndAudit(connection, 'release-a', 'release-b', entry(t, 'selectOutsideConnectorRelease') as never);

    await runInDurableObject(directory, (_i, state) => useStorage(state.storage));
    const warn = vi.spyOn(console, 'warn');
    const rows = countRowsWritten();
    try {
      for (const call of [grant, revoke, select]) {
        rows.take();
        await expect(() => call(other)).rejects.toThrow(/does not belong to tenant/);
        expect(rows.take()).toEqual({});
      }
      // Budget: what one grant and one revoke write, per table (index entries included), the same as before they
      // named the tenant, which only reads. (The plain directory holds no mirror outbox, so it counts as `other`.)
      rows.take();
      expect(await grant(own)).toEqual({ vertical: 'meridian' });
      expect(rows.take()).toEqual({ 'other _substrat_admin_log': 8, 'other _substrat_connection_grants': 3 });
      expect(await revoke(own)).toEqual({ changed: true });
      expect(rows.take()).toEqual({ 'other _substrat_admin_log': 8, 'other _substrat_connection_grants': 1 });
      expect(await select(own)).toBe(false);
      expect(rows.take()).toEqual({});
      const unnamed = warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes('named no tenant'));
      expect(unnamed).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
