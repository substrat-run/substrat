/**
 * A suspended or archived scope runs no pending migration. The platform copies a held scope before it makes
 * it active, so a migration that ran while it was held would have changed the data before that copy. What a
 * held scope still answers it answers unmigrated, its alarm stands still, and once it is active again the
 * first call migrates it and its alarm does what it left. `due_reminders` is the pending migration's table.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  capabilityId, dataSubjectId, permissionKey, platformActorId, principalId, scopeId, tenantId, SCOPE_DUE_HOST_KEY, type ScopeId, type ScopeLifecycle,
} from '@substrat-run/contracts';
import { DUE_MODULE_ID, TBOX_PURGE_DAYS } from '@substrat-run/contract-tests';
import { scopeNotHeldRefusal, ulid } from '@substrat-run/kernel';
import { MIGRATION_PROOF_KEY } from '../src/migration-proof.js';
import { OUTBOX_PRUNE_ALARM_KEY } from '../src/outbox-prune-alarm.js';
import { PURGE_ALARM_KEY, type PurgeAlarmState } from '../src/scope-do.js';
import { SCOPE_SWEEPER_NAME, type ScopeSweeperDo } from '../src/scope-sweeper-do.js';
import { purgeDueHost } from './worker.js';
import { warmDurableObject } from './do-warmup.js';

const DAY = 86_400_000;
const host = purgeDueHost(env.PURGE_DUE_SCOPE);
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const staff = platformActorId.parse(ulid());
const sweeper = () => env.PURGE_DUE_SWEEPER.get(env.PURGE_DUE_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo;
// A fresh stub each time: a restart poisons the one it was made through.
const scopeDo = (s: ScopeId) => env.PURGE_DUE_SCOPE.get(env.PURGE_DUE_SCOPE.idFromName(s));
/** The object's own calls, past the host's door: that one refuses a held scope before it asks the object. */
type Direct = Record<'attachmentTextRecheckPage' | 'revokeScopeRolesBoundedFor' | 'applyScopeMembershipFor' | 'revokeBecomeCapabilityFor' | 'unbindEntityHolderBoundedFor', (...args: unknown[]) => Promise<{ revoked?: string[] }>>;
const direct = (s: ScopeId) => scopeDo(s) as unknown as Direct;
const storage = <T>(s: ScopeId, run: (state: DurableObjectState) => T | Promise<T>): Promise<T> =>
  runInDurableObject(scopeDo(s), (_i, state) => run(state));
const migrated = (s: ScopeId) =>
  storage(s, ({ storage: { sql } }) => sql.exec('SELECT 1 FROM _substrat_migrations WHERE module_id = ?', DUE_MODULE_ID).toArray().length > 0);
const boxes = (s: ScopeId) => storage(s, ({ storage: { sql } }) => sql.exec('SELECT id FROM trash_boxes').toArray().length);

let revision = 0;
const deliver = (s: ScopeId, scope: ScopeLifecycle['scope'], team: ScopeLifecycle['tenant'] = 'active') => {
  revision += 1;
  return host.setLifecycleLocal(s, { scope, tenant: team, at: new Date().toISOString() as ScopeLifecycle['at'], revision: { epoch: 1, scope: revision, tenant: revision } });
};

/** A scope with a box overdue for its purge and its alarm set, then, when `behind`, on code one migration ahead of it. */
const world = async ({ behind = true } = {}) => {
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: tenant, scopeId: s, owner, ownerRoleKey: 'boxer',
    roles: [{ key: 'boxer', permissions: ['box:write', 'box:trash', 'box:delete'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
  });
  await sweeper().noteScope(tenant, s);
  const stub = await host.getScope(owner, tenant, s);
  const id = ulid();
  await stub.invoke('trash/add-box', { id, name: 'box' });
  await stub.invoke('trash/trash-box', { boxId: id });
  await storage(s, async ({ storage: held }) => {
    held.sql.exec(`INSERT INTO _substrat_state_moves (entity_type, entity_id) VALUES ('tbox', ?)`, id);
    held.sql.exec('UPDATE trash_boxes SET _substrat_trashed_at = ? WHERE id = ?', new Date(Date.now() - (TBOX_PURGE_DAYS + 1) * DAY).toISOString(), id);
    held.sql.exec(`DELETE FROM _substrat_state_moves WHERE entity_type = 'tbox'`);
    await held.put(PURGE_ALARM_KEY, { tenantId: tenant, scopeId: s } satisfies PurgeAlarmState);
    // Far enough that only the test runs it.
    await held.setAlarm(Date.now() + 365 * DAY);
    if (!behind) return;
    held.sql.exec('DELETE FROM _substrat_migrations WHERE module_id = ?', DUE_MODULE_ID);
    held.sql.exec('DROP TABLE due_reminders');
  });
  return s;
};
const restart = async (s: ScopeId) => {
  await storage(s, (state) => state.abort('new code')).catch(() => undefined);
};

beforeAll(() => warmDurableObject(() => runInDurableObject(sweeper() as unknown as DurableObjectStub, (_i, state) => state.storage.getAlarm())));

describe('a held scope runs no pending migration', () => {
  it.each(['suspended', 'archived'] as const)('%s: refused or answered unmigrated, its alarm standing still, until it is active again', async (status) => {
    const s = await world();
    await deliver(s, status);
    await restart(s);

    // What needs the app's own tables is refused in the lifecycle's words…
    await expect(() => direct(s).attachmentTextRecheckPage(null)).rejects.toThrow(`scope not active (status: ${status}); its data waits to be migrated`);
    // …and what needs only the platform's own goes on: an operator's reads, a settle's gate, a revoke.
    expect((await host.listCapabilitiesLocal(s)).entries).toEqual([]);
    expect(await host.revokeCapabilityLocal(s, capabilityId.parse(ulid()), staff)).toBeNull();
    expect(await host.listPlatformRequests(tenant, s)).toEqual([]);
    expect(await host.jobRuns(tenant, s)).toEqual([]);
    expect(await host.importStateLocal(tenant, s)).toMatchObject({ cursors: [] });
    // No error is logged for it: there is nothing to arm until it is active.
    const logged = vi.spyOn(console, 'error');
    vi.stubGlobal(Symbol.for(SCOPE_DUE_HOST_KEY) as never, () => host);
    expect(await host.noteServedLocal(tenant, s)).toEqual({ noted: true });
    vi.unstubAllGlobals();
    expect(logged.mock.calls).toEqual([]);
    logged.mockRestore();
    expect(await migrated(s)).toBe(false);

    // Its daily prune is due as well as its purge.
    await storage(s, ({ storage: held }) => held.put(OUTBOX_PRUNE_ALARM_KEY, { armedFor: 1 }));
    expect(await runDurableObjectAlarm(scopeDo(s))).toBe(true);
    expect(await migrated(s)).toBe(false);
    expect(await boxes(s)).toBe(1);
    // Standing still: nothing tried, nothing armed for a next try, and what it was armed for still recorded.
    expect(await storage(s, ({ storage: held }) => held.getAlarm())).toBeNull();
    expect(await storage(s, ({ storage: held }) => held.get(PURGE_ALARM_KEY))).toEqual({ tenantId: tenant, scopeId: s });

    // Active again: nothing calls it here but its own alarm, armed by the delivery.
    await deliver(s, 'active');
    await vi.waitFor(async () => expect([await migrated(s), await boxes(s)]).toEqual([true, 0]), { timeout: 10_000, interval: 50 });
  }, 30_000);

  // The refusal a held scope's pending migration gives is its own, never the one a moved copy gives.
  it('a held scope with a migration pending keeps its own refusal, not the moved one', async () => {
    const s = await world();
    await deliver(s, 'suspended');
    await restart(s);
    // This door throws the bare error, so its words are what it carries.
    const refused = await direct(s).attachmentTextRecheckPage(null).then(() => undefined, (e: unknown) => (e as Error).message);
    expect(refused).toBe('Substrat.conflict: scope not active (status: suspended); its data waits to be migrated to this version until the scope is active again');
  });

  it('with nothing pending a held scope answers, and its alarm runs as it did', async () => {
    const s = await world({ behind: false });
    await deliver(s, 'suspended');
    // As on a version this scope has not met: no pass of it is on record, and it is looked up, not assumed.
    await storage(s, ({ storage: held }) => held.sql.exec('DELETE FROM _substrat_meta WHERE key = ?', MIGRATION_PROOF_KEY));
    await restart(s);
    expect(await direct(s).attachmentTextRecheckPage(null)).toBeDefined();
    expect((await host.readSubjectLocal(s, dataSubjectId.parse(ulid()))).events).toEqual([]);
    expect(await runDurableObjectAlarm(scopeDo(s))).toBe(true);
    // The run met the lifecycle at the host's door and waits its cadence: it was not stood still.
    expect((await storage(s, ({ storage: held }) => held.get<PurgeAlarmState>(PURGE_ALARM_KEY)))?.notBefore).toBeGreaterThan(Date.now());
  });

  it.each(['gone', 'standing 40 s past'] as const)('an arm that fails as it is made active again is made good by the next delivery of the same lifecycle (alarm %s)', async (alarm) => {
    const s = await world();
    await deliver(s, 'archived');
    await restart(s);
    await runDurableObjectAlarm(scopeDo(s));
    await storage(s, ({ storage: held }) => {
      vi.spyOn(held, 'setAlarm').mockRejectedValueOnce(new Error('no alarm now'));
    });
    await expect(deliver(s, 'active')).rejects.toThrow('no alarm now');
    expect(await storage(s, ({ storage: held }) => held.getAlarm())).toBeNull();
    // One left standing past, where the runtime will not fire it, is no alarm either (read so until the object sets one).
    let undo = () => {};
    if (alarm !== 'gone') {
      await storage(s, ({ storage: held }) => {
        const methods = held as unknown as Record<string, (...a: unknown[]) => unknown>;
        const realGet = methods['getAlarm']!.bind(held);
        const realSet = methods['setAlarm']!.bind(held);
        let set = false;
        methods['getAlarm'] = (...a: unknown[]) => (set ? realGet(...a) : Promise.resolve(Date.now() - 40_000));
        methods['setAlarm'] = (...a: unknown[]) => {
          set = true;
          return realSet(...a);
        };
        undo = () => {
          delete methods['getAlarm'];
          delete methods['setAlarm'];
        };
      });
    }
    try {
      // The lifecycle was stored all the same, so the platform's next delivery of it is no news.
      revision -= 1;
      expect(await deliver(s, 'active')).toMatchObject({ changed: false });
      await vi.waitFor(async () => expect([await migrated(s), await boxes(s)]).toEqual([true, 0]), { timeout: 10_000, interval: 50 });
    } finally {
      undo();
    }
  }, 30_000);

  it("a person's access is taken away while it is held, with nothing migrated; giving it waits", async () => {
    const s = await world();
    const person = principalId.parse(ulid());
    await host.assignScopeRole(s, person, 'boxer');
    const box = () => host.getScope(person, tenant, s).then((stub) => stub.invoke('trash/add-box', { id: ulid(), name: 'theirs' }));
    await box();
    await deliver(s, 'archived');
    await restart(s);

    expect((await direct(s).revokeScopeRolesBoundedFor(tenant, s, owner, person)).revoked).toEqual(['boxer']);
    const change = { principal: person, roleKey: 'boxer', boundedBy: owner, request: ulid(), door: 'test', actor: 'test' } as const;
    expect(await direct(s).applyScopeMembershipFor(tenant, s, { ...change, op: 'remove' })).toBeDefined();
    await expect(() => direct(s).applyScopeMembershipFor(tenant, s, { ...change, op: 'add' })).rejects.toThrow('its data waits to be migrated');
    expect(await direct(s).revokeBecomeCapabilityFor(tenant, s, ulid(), owner)).toBeDefined();
    // An unbind clears a column of the app's own table, so it alone waits, and says so.
    await expect(() => direct(s).unbindEntityHolderBoundedFor(tenant, s, owner, { entityType: 'tbox', entityId: ulid() })).rejects.toThrow(
      'scope not active (status: archived); nothing was unbound: ask again once the scope is active',
    );
    expect(await migrated(s)).toBe(false);

    await deliver(s, 'active');
    await expect(box()).rejects.toThrow(/denied|not allowed|permission/i);
  }, 30_000);

  it('an active scope with nothing pending pays no read for being asked whether it is held', async () => {
    const s = await world({ behind: false });
    await deliver(s, 'active');
    await restart(s);
    const asked = await storage(s, ({ storage: { sql } }) => vi.spyOn(sql, 'exec'));
    await host.listCapabilitiesLocal(s);
    expect(asked.mock.calls.length).toBeGreaterThan(0);
    expect(asked.mock.calls.filter((bound) => bound.includes('scope_lifecycle'))).toEqual([]);
    asked.mockRestore();
  });

  it("a person's access read migrates a held scope and reads", async () => {
    const s = await world();
    await deliver(s, 'archived');
    await restart(s);
    expect((await host.readSubjectLocal(s, dataSubjectId.parse(ulid()))).events).toEqual([]);
    expect(await migrated(s)).toBe(true);
  });

  it("a person's erasure migrates a held scope and runs, and so do the erasures a load left owing", async () => {
    const erased = await world();
    await deliver(erased, 'archived');
    await restart(erased);
    expect((await host.redactSubjectLocal(erased, dataSubjectId.parse(ulid()))).events).toBe(0);
    expect(await migrated(erased)).toBe(true);

    const owing = await world();
    await deliver(owing, 'suspended');
    await storage(owing, ({ storage: { kv } }) => {
      kv.put('owed-erasures', new Date().toISOString());
      kv.put(`owed-erasure:${ulid()}`, new Date().toISOString());
    });
    await restart(owing);
    await host.listCapabilitiesLocal(owing);
    expect(await migrated(owing)).toBe(true);
    expect(await storage(owing, ({ storage: { kv } }) => kv.get('owed-erasures'))).toBeUndefined();
  });

  // What the control plane does with an archived scope before it brings it back: asks what it holds, then copies it.
  it('its ledger, its tables and a whole copy are read with nothing migrated', async () => {
    const s = await world();
    await deliver(s, 'archived');
    await restart(s);
    expect((await host.appliedMigrationsLocal(s)).map((m) => m.moduleId)).not.toContain(DUE_MODULE_ID);
    expect((await host.introspectScopeTables(s)).map((t) => t.name)).toContain('trash_boxes');
    const copy = scopeId.parse(ulid());
    await host.snapshotScopeLocal(s, copy, tenant);
    expect(await boxes(copy)).toBe(1);
    expect(await migrated(s)).toBe(false);
  });

  it.each(['warm', 'restarted'] as const)('one whose storage was wiped says it is not held, never that nothing is owed (%s)', async (after) => {
    const s = await world();
    await deliver(s, 'archived');
    await host.deleteScopeLocal(s, tenant);
    if (after === 'restarted') await restart(s);
    await expect(host.appliedMigrationsLocal(s)).rejects.toThrow(scopeNotHeldRefusal(s));
    await expect(host.introspectScopeTables(s)).rejects.toThrow(scopeNotHeldRefusal(s));
  });

  it("a suspended team's active scope migrates, since a promote copies it as any other", async () => {
    const s = await world();
    await deliver(s, 'active', 'suspended');
    await restart(s);
    await host.listCapabilitiesLocal(s);
    expect(await migrated(s)).toBe(true);
  });
});
