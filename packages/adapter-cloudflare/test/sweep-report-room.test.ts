import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MAX_PENDING_PLATFORM_REQUESTS,
  MAX_PENDING_SWEEP_RUNS,
  moduleId,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type ScopeId,
} from '@substrat-run/contracts';
import {
  listMod,
  PURGE_REQUEST_DAYS,
  PURGE_REQUEST_MODULE_ID,
  purgeRequestMod,
  QUIET_PURGE_ROW,
} from '@substrat-run/contract-tests';
import { CONNECTOR_DISPATCH_REQUESTED_BY, ulid, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The sweeper's `sweep-runs` reports have a room of their own (`MAX_PENDING_SWEEP_RUNS`), apart from the
 * module intents' `MAX_PENDING_PLATFORM_REQUESTS`: a scope whose module intents fill theirs still reports
 * how its schedules ran, and the reports take no place a module intent needs. And `purgeRequests`, what a
 * later purge head is deferred by, counts the module intents the purges enqueued, never the deliveries
 * their events route, which have a room of their own too.
 */
describe('the sweeper reports in a room of its own', () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const t = tenantId.parse(ulid());
  let host: CloudflareScopeHost;

  const freshScope = async (): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'room-vertical' });
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  const inScope = <R>(s: ScopeId, fn: (sql: SqlStorage, instance: unknown) => R | Promise<R>) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (instance, state) => fn(state.storage.sql, instance));

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, checker: UNSAFE_allowAllChecker });
    host.registerModule(listMod);
    host.registerModule(purgeRequestMod);
    await host.admin.createTenant(staff, { id: t, slug: `report-room-${ulid().toLowerCase()}`, name: 'Report room' });
    await host.admin.grantEntitlement(staff, t, 'list');
    await host.admin.grantEntitlement(staff, t, 'sched');
    const keys = ['purgereq:write', 'purgereq:trash'].map((k) => permissionKey.parse(k));
    await host.admin.defineRole(staff, t, { key: 'purger', permissions: keys, source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: alice, roleKey: 'purger', node: { tenantId: t, scopeId: null } });
  });
  afterAll(() => host.close());

  it('a scope whose module intents are one short of full still files every report, and keeps its last place', async () => {
    const s = await freshScope();
    await inScope(s, (sql) => {
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_PENDING_PLATFORM_REQUESTS - 1})
         INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at)
         SELECT ? || printf('%016d', i), 'provision-sibling', '{}', '{}', 'pending', 0, ? FROM n`,
        ulid().slice(0, 10),
        new Date().toISOString(),
      );
    });
    const filed = await inScope(s, async (_sql, instance) => {
      const scope = instance as { enqueueSweepRuns(payload: string, by: string): Promise<string | null> };
      const out: boolean[] = [];
      for (let i = 0; i <= MAX_PENDING_SWEEP_RUNS; i++) out.push((await scope.enqueueSweepRuns('{}', '{}')) !== null);
      return out;
    });
    // Every report up to its own room, then the next is dropped, whatever the module intents hold.
    expect(filed).toEqual([...Array<boolean>(MAX_PENDING_SWEEP_RUNS).fill(true), false]);
    // The reports took none of the module intents' places: the last one is still free, and then full.
    const caller = await host.getScope(alice, t, s);
    await expect(caller.invoke('platform/request', { kind: 'provision-sibling', payload: {} })).resolves.toEqual(expect.any(String));
    await expect(() => caller.invoke('platform/request', { kind: 'provision-sibling', payload: {} })).rejects.toThrow(
      `too many pending platform requests (${MAX_PENDING_PLATFORM_REQUESTS})`,
    );
  });

  it('a routed row is told apart by more than its requester, and no module may take the routing\'s name', async () => {
    const forged = { ...listMod, manifest: { ...listMod.manifest, id: 'connector-dispatch' } } as typeof listMod;
    const other = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, checker: UNSAFE_allowAllChecker });
    expect(() => other.registerModule(forged)).toThrow(/module id 'connector-dispatch' is reserved/);
    await other.close();
    // 30 module intents, one row under the routing's requester with another kind, and two routed deliveries.
    const s = await freshScope();
    const now = new Date().toISOString();
    await inScope(s, (sql) => {
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_PENDING_PLATFORM_REQUESTS - 2})
         INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at)
         SELECT ? || printf('%016d', i), 'provision-sibling', '{}', '{}', 'pending', 0, ? FROM n`,
        ulid().slice(0, 10),
        now,
      );
      const row = (kind: string) =>
        sql.exec(
          `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, attempts, requested_at)
           VALUES (?, ?, '{}', ?, 'pending', 0, ?)`,
          ulid(), kind, CONNECTOR_DISPATCH_REQUESTED_BY, now,
        );
      row('provision-sibling');
      row('connector:scrive');
      row('connector:scrive');
    });
    // The row of another kind takes a module place; the routed ones do not. One place left, then full.
    const caller = await host.getScope(alice, t, s);
    await expect(caller.invoke('platform/request', { kind: 'provision-sibling', payload: {} })).resolves.toEqual(expect.any(String));
    await expect(() => caller.invoke('platform/request', { kind: 'provision-sibling', payload: {} })).rejects.toThrow(
      `too many pending platform requests (${MAX_PENDING_PLATFORM_REQUESTS})`,
    );
  });

  it('a purge whose events route deliveries counts them for the drain, not in purgeRequests', async () => {
    const s = await freshScope();
    const stub = await host.getScope(alice, t, s);
    const id = `row-${ulid()}`;
    await stub.invoke('purgereq/add', { id, name: QUIET_PURGE_ROW });
    await stub.invoke('purgereq/trash', { rowId: id });
    const aged = new Date(Date.now() - (PURGE_REQUEST_DAYS + 1) * 86_400_000).toISOString();
    await inScope(s, (sql) => {
      sql.exec(`INSERT INTO _substrat_state_moves (entity_type, entity_id) VALUES (?, ?)`, 'preq', id);
      sql.exec(`UPDATE purgereq_rows SET _substrat_trashed_at = ? WHERE id = ?`, aged, id);
      sql.exec(`DELETE FROM _substrat_state_moves WHERE entity_type = ? AND entity_id = ?`, 'preq', id);
    });
    // The purge's event, as a connector consumer's delivery routed to the platform: two of them.
    const seam = host as unknown as { drainExecutors: (...args: unknown[]) => Promise<{ routedToPlatform?: number }> };
    const real = seam.drainExecutors.bind(host);
    seam.drainExecutors = async (...args: unknown[]) => ({ ...(await real(...args)), routedToPlatform: 2 });
    try {
      const report = await host.runDueSchedules(moduleId.parse(PURGE_REQUEST_MODULE_ID), t, s);
      expect(report).toMatchObject({ failed: 0, platformRequests: 2 });
      expect(report.purgeRequests).toBeUndefined();
    } finally {
      seam.drainExecutors = real;
    }
  });
});
