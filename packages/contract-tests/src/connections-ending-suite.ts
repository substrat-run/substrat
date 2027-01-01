import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connectionId, platformActorId, scopeId, tenantId, type ConnectionId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { BEFORE_CONNECTIONS_END_MS, judgedBindingsOf, ulid, type BeforeConnectionsEnd, type ConnectionsEnding, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { SCOPE_TYPE_CLINIC_ROLE, SCOPE_TYPE_READ_NOTE, SCOPE_TYPE_RECORD_ROLE } from './scope-types-module.js';

/** What the suite hands the host it asks for: the hook, and how long a change waits for it (absent: the default). */
export interface ConnectionsEndingHostOptions {
  beforeConnectionsEnd: BeforeConnectionsEnd;
  beforeConnectionsEndMs?: number;
}

/**
 * #4315 (source-item-presign.md §5.8): a revoke, a team's delete and a scope's archive first run the
 * host's `beforeConnectionsEnd`, while the connection's credential is still stored and the team still
 * opens it — the platform aborts the open uploads it started there, and abort needs the credential that
 * a revoke deletes. A hook that throws or hangs never holds up or undoes the change, and a change the
 * directory refuses runs none. The host registers `SCOPE_TYPE_MODULES` under `SCOPE_TYPE_PERMISSIONS`,
 * so an archive can hold a child (#2995).
 */
export function connectionsEndingContractSuite(
  adapterName: string,
  makeFixture: (options: ConnectionsEndingHostOptions) => Promise<ScopeHostFixture>,
): void {
  describe(`work done as a connection before it ends (#4315 §5.8): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const vertical = 'ending-app';
    const provider = 'ending-storage';
    /** What the hook does in the test that runs; each test sets it. */
    let behave: (ending: ConnectionsEnding, host: ScopeHost) => Promise<void> = async () => undefined;
    const seen: { ending: ConnectionsEnding; credential: boolean; tenantStatus: string | undefined; scopeStatus: string | undefined }[] = [];

    beforeAll(async () => {
      fixture = await makeFixture({
        beforeConnectionsEnd: async (ending, h) => {
          const open = await h.admin.openConnection(ending.tenantId, vertical, provider);
          const tenant = await h.admin.getTenant(staff, ending.tenantId);
          const scope = ending.scopeId ? await h.admin.getScopeRecord(staff, ending.tenantId, ending.scopeId) : undefined;
          seen.push({ ending, credential: open !== undefined, tenantStatus: tenant?.status, scopeStatus: scope?.status });
          await behave(ending, h);
        },
      });
      host = fixture.host;
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    const team = async (host: ScopeHost): Promise<{ t: TenantId; c: ConnectionId }> => {
      const t = tenantId.parse(ulid());
      const c = connectionId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `ce-${t.slice(-10).toLowerCase()}`, name: 'Ending' });
      await host.admin.createConnection(staff, { id: c, tenantId: t, vertical, provider, label: 'Storage', secret: { accessKey: 'k' } });
      seen.length = 0;
      return { t, c };
    };
    const revoked = async (host: ScopeHost, t: TenantId, c: ConnectionId) =>
      (await host.admin.listConnections(staff, { tenantId: t, includeRevoked: true })).find((r) => r.id === c)?.status;

    it('a revoke runs the hook first, with the credential still there, then revokes', async () => {
      const { t, c } = await team(host);
      await host.admin.revokeConnection(staff, c, { tenantId: t });
      expect(seen).toEqual([{ ending: { tenantId: t, connectionId: c }, credential: true, tenantStatus: 'active', scopeStatus: undefined }]);
      expect(await revoked(host, t, c)).toBe('revoked');
      // A revoke of a revoked connection has nothing left to end.
      await host.admin.revokeConnection(staff, c, { tenantId: t });
      expect(seen).toHaveLength(1);
    });

    it('a hook that throws does not stop the revoke', async () => {
      behave = async () => { throw new Error('the provider refused'); };
      try {
        const { t, c } = await team(host);
        await host.admin.revokeConnection(staff, c, { tenantId: t });
        expect(seen).toHaveLength(1);
        expect(await revoked(host, t, c)).toBe('revoked');
      } finally {
        behave = async () => undefined;
      }
    });

    // A host of its own: only this hook may meet a short bound. Under one, the other hooks' reads raced it.
    it('a hook that hangs past its bound does not stop the revoke', async () => {
      expect(BEFORE_CONNECTIONS_END_MS).toBe(15_000);
      let ran = 0;
      const hanging = await makeFixture({
        beforeConnectionsEnd: () => {
          ran++;
          return new Promise<void>(() => undefined);
        },
        beforeConnectionsEndMs: 100,
      });
      try {
        const { t, c } = await team(hanging.host);
        await hanging.host.admin.revokeConnection(staff, c, { tenantId: t });
        expect(ran).toBe(1);
        expect(await revoked(hanging.host, t, c)).toBe('revoked');
      } finally {
        await hanging.cleanup();
      }
    });

    it("a team's delete runs it for every connection while the team still opens them, then turns it deleting", async () => {
      const { t } = await team(host);
      behave = async () => { throw new Error('the provider refused'); };
      try {
        await host.admin.setTenantStatus(staff, t, 'deleting');
      } finally {
        behave = async () => undefined;
      }
      expect(seen).toEqual([{ ending: { tenantId: t }, credential: true, tenantStatus: 'active', scopeStatus: undefined }]);
      expect((await host.admin.getTenant(staff, t))?.status).toBe('deleting');
    });

    it('a delete or an archive the directory refuses runs nothing: the uploads stay for a team that carries on', async () => {
      const { t } = await team(host);
      const managed = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: managed, slug: `ce-${managed.slice(-10).toLowerCase()}`, name: 'Managed', provisionedByTenant: t });
      await expect(host.admin.setTenantStatus(staff, t, 'deleting')).rejects.toThrow(/manages/);
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
      await host.admin.archiveScope(staff, t, s);
      seen.length = 0;
      await expect(host.admin.archiveScope(staff, t, s)).rejects.toThrow();
      await expect(host.admin.archiveScope(staff, t, scopeId.parse(ulid()))).rejects.toThrow();
      expect(seen).toEqual([]);
      expect((await host.admin.getTenant(staff, t))?.status).toBe('active');
    });

    it("an app's archive runs it for that scope and each child archived with it, while they are served, then archives them", async () => {
      const { t } = await team(host);
      // A home scope with a `record` child (#2995), set up as the child-scopes suite sets one up.
      for (const key of ['scope-types', 'scope-type-clinic', 'scope-type-record']) await host.admin.grantEntitlement(staff, t, key);
      for (const key of [SCOPE_TYPE_CLINIC_ROLE, SCOPE_TYPE_RECORD_ROLE]) {
        await host.admin.defineRole(staff, t, { key, permissions: [SCOPE_TYPE_READ_NOTE], source: 'vertical' });
      }
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'scope-types' });
      await host.admin.activateScope(staff, t, s); // a child is provisioned under an active scope only
      const child = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: child, vertical: 'scope-types', scopeType: 'record', parentScopeId: s });
      seen.length = 0;
      await host.admin.archiveScope(staff, t, s);
      // The scope and the child archived with it, each still served when the hook ran: not yet archived
      // (a bare provision leaves the child `provisioning`).
      expect(seen.sort((x, y) => (x.ending.scopeId === s ? -1 : y.ending.scopeId === s ? 1 : 0))).toEqual([
        { ending: { tenantId: t, scopeId: s }, credential: true, tenantStatus: 'active', scopeStatus: 'active' },
        { ending: { tenantId: t, scopeId: child }, credential: true, tenantStatus: 'active', scopeStatus: 'provisioning' },
      ]);
      expect((await host.admin.getScopeRecord(staff, t, s))?.status).toBe('archived');
      expect((await host.admin.getScopeRecord(staff, t, child))?.status).toBe('archived');
    });

    // #4401: the archive route judges who is bound to the install, then archives. `judgedBindings` is what it
    // read, and the archive's own transaction refuses a bind made after that read.
    it('an archive given the bindings its guard read refuses a later one, into the scope or a child, and runs nothing for one it can see', async () => {
      const { t } = await team(host);
      for (const key of ['scope-types', 'scope-type-clinic', 'scope-type-record']) await host.admin.grantEntitlement(staff, t, key);
      for (const key of [SCOPE_TYPE_CLINIC_ROLE, SCOPE_TYPE_RECORD_ROLE]) {
        await host.admin.defineRole(staff, t, { key, permissions: [SCOPE_TYPE_READ_NOTE], source: 'vertical' });
      }
      const target = scopeId.parse(ulid());
      const child = scopeId.parse(ulid());
      const [first, second] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
      const provision = async (s: ScopeId, app: string, extra: { scopeType?: string; parentScopeId?: ScopeId } = {}) => {
        await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: app, ...extra });
        await host.admin.activateScope(staff, t, s);
      };
      await provision(target, 'scope-types');
      await provision(child, 'scope-types', { scopeType: 'record', parentScopeId: target });
      await provision(first, 'ending-caller');
      await provision(second, 'ending-caller');
      const bind = (caller: ScopeId, to: ScopeId) => host.admin.setPeerBinding(staff, t, caller, 'scope-types', to, ['@acme/ending.notes@1']);
      const read = async () =>
        (await Promise.all([target, child].map(async (s) => judgedBindingsOf(s, await host.admin.contractBindingsTo(staff, t, s))))).flat();
      const archive = async (judgedBindings: Awaited<ReturnType<typeof read>>) => host.admin.archiveScope(staff, t, target, { judgedBindings });
      const statuses = async () => Promise.all([target, child].map(async (s) => (await host.admin.getScopeRecord(staff, t, s))?.status));

      const before = await read();
      await bind(first, target);
      seen.length = 0;
      await expect(archive(before)).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining(`install_bound: ${first} was bound`) });
      expect(seen).toEqual([]);

      // Bound while the hook runs, so only the archive's write can see it.
      const judged = await read();
      let late: Promise<unknown> | undefined;
      behave = async () => { await (late ??= bind(second, child)); };
      try {
        await expect(archive(judged)).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining(`install_bound: ${second} was bound`) });
      } finally {
        behave = async () => undefined;
      }
      expect(seen).not.toEqual([]);
      expect(await statuses()).toEqual(['active', 'active']);
      expect(await host.admin.peerBinding(staff, t, second, 'scope-types')).toMatchObject({ targetScopeId: child, invalidated: false });

      // Every binding read: the archive goes through, as it does when the guard admits them.
      await archive(await read());
      expect(await statuses()).toEqual(['archived', 'archived']);
      expect(await host.admin.peerBinding(staff, t, first, 'scope-types')).toMatchObject({ targetScopeId: target, invalidated: true });
    });
  });
}
