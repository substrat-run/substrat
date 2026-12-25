import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { exportedTables } from '../src/directory-object-export.js';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import {
  appInstallIndexStub,
  ensureInstallProjection,
  forceInstallProjectionIn,
  readInstallProjectionState,
  runInstallProjection,
  INSTALL_PROJECTION_TABLES,
  type InstallProjectionConfig,
  resetInstallDiffLog,
  type TenantInstalls,
} from '../src/app-install-index.js';

/**
 * K-68 step 3f, part B (owner decision 2026-12-21): a tenant's directory object projects its installs
 * into each app's install index from its alarm, and the directory answers one app's fleet reads from it
 * where `DIRECTORY_INSTALL_INDEX_READS` is on. The test environment switches neither on, so these inject.
 */
const MINUTE = 60_000;
const index = (vertical: string) => appInstallIndexStub(env.APP_INSTALL_INDEX, vertical);
const app = () => `app-${ulid().toLowerCase()}`;

function crossingOf(tenantId: string): Parameters<TenantDirectoryDO['recordCrossing']>[2] {
  return { crossingId: ulid(), kind: 'install-test', namespace: 'hostname', key: `${ulid().toLowerCase()}.example`, holder: tenantOwnerOf(tenantId) };
}

/** A tenant object with the projection on, sending to the test's indexes, counting each send. */
function withInstalls(instance: TenantDirectoryDO, sql: SqlStorage, intervalMs: number): TenantInstalls[] {
  ensureInstallProjection(sql);
  const sent: TenantInstalls[] = [];
  const send: InstallProjectionConfig['send'] = (input) => {
    sent.push(input);
    return index(input.vertical).applyTenantInstalls(input);
  };
  Object.assign(instance, { installConfig: { send, intervalMs, retryMs: MINUTE } satisfies InstallProjectionConfig });
  return sent;
}

/**
 * One run of the object's alarm, by hand. The write before it armed the real alarm for now, and the
 * runtime, which runs one of its own `alarm()` at a time, would run that one beside this call and send
 * everything twice. So it is cancelled first. Call with no `await` since the write: an alarm already
 * delivered cannot be cancelled.
 */
async function runAlarm(instance: TenantDirectoryDO, storage: DurableObjectStorage): Promise<void> {
  const cancelled = storage.deleteAlarm();
  await instance.alarm();
  await cancelled;
}

const scopeIds = (rows: { scope_id: string }[]) => rows.map((r) => r.scope_id).sort();

describe('app install index (K-68 step 3f, part B)', () => {
  it('a tenant object sends each app its rows whole, only an app that changed, and an app it left empty', async () => {
    const tenantId = `t-${ulid()}`;
    const [crm, board] = [app(), app()];
    const [s1, s2, s3] = [`s-${ulid()}`, `s-${ulid()}`, `s-${ulid()}`];
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      const sent = withInstalls(instance, sql, 4 * MINUTE);
      const at = new Date().toISOString();
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?)`,
        s1, tenantId, crm, at, s2, tenantId, crm, at, s3, tenantId, board, at);
      // A scope of no app is in no index.
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, created_at) VALUES (?, ?, ?)`, `s-${ulid()}`, tenantId, at);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      const armed = state.storage.getAlarm();
      await runAlarm(instance, state.storage);
      expect(await armed).not.toBeNull();
      expect(scopeIds(await index(crm).listScopes({ vertical: crm }))).toEqual([s1, s2].sort());
      expect(scopeIds(await index(board).listScopes({ vertical: board }))).toEqual([s3]);
      expect(await index(crm).status()).toMatchObject({ vertical: crm, tenants: 1, installs: 2 });
      const after = readInstallProjectionState(sql)!;
      expect(after).toMatchObject({ failures: 0, lastError: null, dueAt: null });
      expect(after.projectedSeq).toBe(after.changeSeq);
      for (const t of INSTALL_PROJECTION_TABLES) expect(exportedTables(sql)).not.toContain(t);

      // One app's change waits out the interval, then sends that app alone.
      sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, s1);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(Date.parse(readInstallProjectionState(sql)!.dueAt!)).toBe(Date.parse(after.projectedAt!) + 4 * MINUTE);
      Object.assign(instance, { installConfig: { ...(Reflect.get(instance, 'installConfig') as InstallProjectionConfig), intervalMs: 0 } });
      sent.length = 0;
      await runAlarm(instance, state.storage);
      expect(sent.map((s) => s.vertical)).toEqual([crm]);
      expect((await index(crm).listScopes({ vertical: crm, status: ['suspended'] })).map((r) => r.scope_id)).toEqual([s1]);

      // The tenant's last scope of an app goes: the app is sent empty, once, and kept as a tombstone.
      sql.exec(`DELETE FROM scopes WHERE scope_id = ?`, s3);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      sent.length = 0;
      await runAlarm(instance, state.storage);
      expect(sent).toEqual([expect.objectContaining({ vertical: board, scopes: [] })]);
      expect(await index(board).listScopes({ vertical: board })).toEqual([]);
      const [tomb] = await index(board).tenants([tenantId]);
      expect(tomb).toMatchObject({ tenantId, installs: 0 });
      // An older send, arriving late, cannot bring the rows back.
      expect(await index(board).applyTenantInstalls({ ...sent[0]!, version: tomb!.version - 1, scopes: [{ scope_id: s3, tenant_id: tenantId, vertical: board, created_at: at }] }))
        .toEqual({ applied: false });
    });
  });

  it('after a rewind takes its record back, a forced re-projection corrects every app, one it no longer knows of included', async () => {
    const tenantId = `t-${ulid()}`;
    const [crm, board] = [app(), app()];
    const [s1, s2] = [`s-${ulid()}`, `s-${ulid()}`];
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (instance, state) => {
      const sql = state.storage.sql;
      const sent = withInstalls(instance, sql, 0);
      const at = new Date().toISOString();
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES (?, ?, ?, ?)`, s1, tenantId, crm, at);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await runAlarm(instance, state.storage);
      // The bookmark: what a rewind restores, the projection's own record included.
      const bookmark = {
        state: sql.exec('SELECT * FROM _substrat_install_projection').one(),
        projected: sql.exec('SELECT * FROM _substrat_install_projected').toArray(),
      };

      sql.exec(`UPDATE scopes SET status = 'suspended' WHERE scope_id = ?`, s1);
      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES (?, ?, ?, ?)`, s2, tenantId, board, at);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      await runAlarm(instance, state.storage);
      const before = (await instance.installProjectionStatus())!.apps.map((a) => a.vertical);
      expect(before.sort()).toEqual([crm, board].sort());

      // The rewind, by hand: the rows and the projection's record as they were at the bookmark.
      sql.exec(`UPDATE scopes SET status = 'active' WHERE scope_id = ?`, s1);
      sql.exec(`DELETE FROM scopes WHERE scope_id = ?`, s2);
      sql.exec('DELETE FROM _substrat_install_projected');
      for (const r of bookmark.projected) {
        sql.exec('INSERT INTO _substrat_install_projected (vertical, version, digest, installs, sent_at) VALUES (?, ?, ?, ?, ?)', r.vertical, r.version, r.digest, r.installs, r.sent_at);
      }
      sql.exec('UPDATE _substrat_install_projection SET change_seq = ?, projected_seq = ?, projected_at = ?, due_at = NULL WHERE id = 1',
        bookmark.state.change_seq, bookmark.state.projected_seq, bookmark.state.projected_at);
      sent.length = 0;
      await runAlarm(instance, state.storage);
      expect(sent).toEqual([]);
      expect((await index(crm).listScopes({ vertical: crm }))[0]).toMatchObject({ scope_id: s1, status: 'suspended' });

      // Still the instance that answered the rewind: nothing changes, for the directory to ask again.
      expect(instance.reprojectInstalls(before, (await instance.rewindState()).session)).toEqual({ outcome: 'restarting' });
      expect(instance.reprojectInstalls(before, 'the-instance-before')).toEqual({ outcome: 'due' });
      await runAlarm(instance, state.storage);
      expect(sent.map((s) => s.vertical).sort()).toEqual([crm, board].sort());
      expect((await index(crm).listScopes({ vertical: crm }))[0]).toMatchObject({ scope_id: s1, status: 'active' });
      expect(await index(board).listScopes({ vertical: board })).toEqual([]);
    });
  });

  it('a forced re-projection that arrives while a pass is sending stays due, and the next pass sends what that one did not', async () => {
    const tenantId = `t-${ulid()}`;
    const [crm, board, gone] = [app(), app(), app()];
    const at = new Date().toISOString();
    // The passes are run by hand on a clock of their own: the object's projection is off, so no alarm is armed.
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global'), async (_instance, state) => {
      const sql = state.storage.sql;
      ensureInstallProjection(sql);
      const t0 = Date.now();
      let sent: string[] = [];
      let sending: (() => Promise<void>) | null = null;
      const pass = async (nowMs: number) => {
        sent = [];
        const outcome = await runInstallProjection(sql, { tenantId, jurisdiction: 'global' }, {
          send: async (input) => {
            sent.push(input.vertical);
            await sending?.();
            return index(input.vertical).applyTenantInstalls(input);
          },
          intervalMs: 4 * MINUTE,
          retryMs: MINUTE,
        }, nowMs);
        const { dueAt } = readInstallProjectionState(sql)!;
        return { outcome, sent: [...sent].sort(), dueIn: dueAt === null ? null : Date.parse(dueAt) - nowMs };
      };
      /** A pass held in its first send, `gone` forced meanwhile, and the send then let go or failed. */
      const forcedMidSend = async (nowMs: number, fail: boolean) => {
        let release!: () => void;
        const held = new Promise<void>((r) => { release = r; });
        let running!: ReturnType<typeof pass>;
        await new Promise<void>((entered) => {
          sending = async () => {
            entered();
            await held;
            if (fail) throw new Error('index away');
          };
          running = pass(nowMs);
        });
        forceInstallProjectionIn(sql, [gone], nowMs + 1);
        release();
        const done = await running;
        sending = null;
        return done;
      };

      sql.exec(`INSERT INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)`,
        `s-${ulid()}`, tenantId, crm, at, `s-${ulid()}`, tenantId, board, at);
      expect(await pass(t0)).toMatchObject({ sent: [crm, board].sort(), dueIn: null });

      // Only crm changed, so the pass that is held sends crm alone. The force it met is still due after it.
      sql.exec(`UPDATE scopes SET status = 'suspended' WHERE vertical = ?`, crm);
      const t1 = t0 + 4 * MINUTE;
      expect(await forcedMidSend(t1, false)).toMatchObject({ sent: [crm], dueIn: 1 });
      expect(await pass(t1 + 1)).toMatchObject({ outcome: { skipped: 'not-due' }, dueIn: 4 * MINUTE - 1 });
      // board, and the app the object did not know of, sent empty; crm's rows were really sent. Then at rest.
      const t2 = t1 + 4 * MINUTE;
      expect(await pass(t2)).toMatchObject({ sent: [board, gone].sort(), dueIn: null });
      expect(await index(gone).tenants([tenantId])).toEqual([expect.objectContaining({ tenantId, installs: 0 })]);

      // The held send fails, and keeps failing: retried after a growing wait, never at once, and nothing is lost.
      sql.exec(`UPDATE scopes SET status = 'active' WHERE vertical = ?`, crm);
      const t3 = t2 + 4 * MINUTE;
      expect(await forcedMidSend(t3, true)).toMatchObject({ sent: [crm], dueIn: MINUTE });
      sending = async () => { throw new Error('index away'); };
      expect(await pass(t3 + MINUTE)).toMatchObject({ outcome: { sent: 0 }, dueIn: 2 * MINUTE });
      sending = null;
      expect(await pass(t3 + 3 * MINUTE)).toMatchObject({ sent: [crm, board, gone].sort(), dueIn: null });
    });
  });

  it("the directory asks a restarting object again through a new stub each time, and stops at a projection that is off", async () => {
    const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`install-reproject-${ulid()}`)) as DurableObjectStub<ControlPlaneDO>;
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { installReprojectGapMs: () => 0, env: { ...env, DIRECTORY_INSTALL_INDEX: 'on' } });
      type Ask = (apps: readonly string[], notSession?: string) => Promise<{ outcome: string }>;
      const reproject = (stubOf: () => { reprojectInstalls: Ask }, apps: string[], notSession?: string) =>
        (Reflect.get(instance, 'reprojectInstalls') as (...a: unknown[]) => Promise<{ outcome: string; apps: string[] }>).call(instance, stubOf, apps, notSession);
      // The old instance, then a stub broken by the restart, then the restarted object.
      const answers: (() => Promise<{ outcome: string }>)[] = [
        async () => ({ outcome: 'restarting' }),
        async () => { throw new Error('Durable Object reset because its code was updated'); },
        async () => ({ outcome: 'due' }),
      ];
      const stubs: object[] = [];
      const stubOf = () => {
        const stub = { reprojectInstalls: (() => answers[stubs.length - 1]!()) as Ask };
        stubs.push(stub);
        return stub;
      };
      expect(await reproject(stubOf, ['crm'], 'old-session')).toEqual({ outcome: 'due', apps: ['crm'] });
      expect(new Set(stubs).size).toBe(3);

      // Every ask fails: the answer says so, for staff to repeat it.
      let asked = 0;
      const broken = () => ({ reprojectInstalls: (async () => { asked++; throw new Error('gone'); }) as Ask });
      expect(await reproject(broken, ['crm'], 'old-session')).toMatchObject({ outcome: 'failed', apps: ['crm'] });
      expect(asked).toBe(10);

      // Off in the deployment and nothing sent: not asked at all.
      Object.assign(instance, { env: { ...env } });
      asked = 0;
      expect(await reproject(broken, [], 'old-session')).toEqual({ outcome: 'off', apps: [] });
      expect(asked).toBe(0);
    });
  });

  it('a tenant object with the projection off answers off at once, even to the instance that answered the rewind', async () => {
    await runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, `t-${ulid()}`, 'global'), async (instance) => {
      expect(instance.reprojectInstalls(['crm'], (await instance.rewindState()).session)).toEqual({ outcome: 'off' });
    });
  });

  it('an index refuses a send for another app and a row of another tenant', async () => {
    const vertical = app();
    const tenantId = `t-${ulid()}`;
    const base = { tenantId, vertical, version: Date.now(), asOf: new Date().toISOString() };
    await index(vertical).applyTenantInstalls({ ...base, scopes: [] });
    await expect(() => index(vertical).applyTenantInstalls({ ...base, vertical: app(), version: base.version + 1, scopes: [] })).rejects.toThrow(/refuses a send for/);
    await expect(() => index(vertical).applyTenantInstalls({
      ...base, version: base.version + 2, scopes: [{ scope_id: `s-${ulid()}`, tenant_id: `t-${ulid()}`, vertical, created_at: base.asOf }],
    })).rejects.toThrow(/another tenant or app/);
  });

  it('the copy answers one app while it is kept, the index compared in shadow: a missing index row hides nothing, a stale one shows nothing', async () => {
    const vertical = app();
    const [tenantA, tenantB] = [`t-${ulid()}`, `t-${ulid()}`];
    // same: in both. missing: the copy's, not sent yet. moved: reconciled onto v2 in the copy, the index
    // still on v1 and an old type. removed: suspended in the copy, active in the index. deleted: a fork the
    // copy hard-deleted, still in the index.
    const [same, missing, moved, removed, deleted] = [ulid(), ulid(), ulid(), ulid(), ulid()].map((id) => `s-${id}`).sort();
    const at = new Date().toISOString();
    const row = (scopeId: string, tenantId: string, extra: Record<string, unknown> = {}) =>
      ({ scope_id: scopeId, tenant_id: tenantId, vertical, status: 'active', created_at: at, provisioned_version_id: 'v1', ...extra });
    await index(vertical).applyTenantInstalls({
      tenantId: tenantA, vertical, version: 1, asOf: at,
      scopes: [row(same!, tenantA), row(moved!, tenantA, { scope_type: 'legacy' }), row(deleted!, tenantA, { scope_type: 'forked' })],
    });
    await index(vertical).applyTenantInstalls({ tenantId: tenantB, vertical, version: 1, asOf: at, scopes: [row(removed!, tenantB)] });

    const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`install-index-${ulid()}`)) as DurableObjectStub<ControlPlaneDO>;
    await runInDurableObject(cp, async (instance, state) => {
      const sql = state.storage.sql;
      for (const [id, t, status, version, type] of [
        [same, tenantA, 'active', 'v1', null], [missing, tenantA, 'active', 'v0', 'site'],
        [moved, tenantA, 'active', 'v2', null], [removed, tenantB, 'suspended', 'v1', null],
      ] as const) {
        sql.exec(`INSERT INTO scopes (scope_id, tenant_id, vertical, status, created_at, provisioned_version_id, scope_type) VALUES (?, ?, ?, ?, ?, ?, ?)`, id!, t, vertical, status, at, version, type);
      }
      const copyIds = [same, missing, moved, removed].sort() as string[];
      const answers = async () => ({
        all: (await instance.listScopes({ vertical })).map((r) => r.scope_id),
        active: (await instance.listScopes({ vertical, status: ['active'] })).map((r) => r.scope_id),
        types: await instance.scopeTypesHeldBy(vertical),
        counted: await instance.provisionedVersionsOf(vertical, null, tenantA),
      });
      const off = await answers();

      Object.assign(instance, { env: { ...env, DIRECTORY_INSTALL_INDEX_READS: 'on' } });
      resetInstallDiffLog();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const on = await answers();
        // Exactly what the copy answers with the reads off.
        expect(on).toEqual(off);
        // The missing install is listed, and its type and older version reach the promote's gates. The
        // store-script retention (D-100) relies on this too: an app with an install the index lacks still
        // reads as installed, so its store script is never deleted for it.
        expect(on.all).toEqual(copyIds);
        expect(on.types).toEqual(['site']);
        expect(on.counted).toEqual(expect.arrayContaining([expect.objectContaining({ versionId: 'v0', installs: 1, example: missing })]));
        // The moved install counts on v2 alone, and its old type refuses nothing; the removed one is not
        // active; the deleted fork is listed nowhere, nor is its type held.
        expect(on.counted.map((g) => [g.versionId, g.installs]).sort()).toEqual([['v0', 1], ['v1', 1], ['v2', 1]]);
        expect(on.active).toEqual([same, missing, moved].sort());
        expect(on.all).not.toContain(deleted);

        // Paged: in order, the next page taken from the last row of the one before.
        const first = (await instance.listScopes({ vertical, limit: 2 })).map((r) => r.scope_id);
        expect(first).toEqual(copyIds.slice(0, 2));
        const second = (await instance.listScopes({ vertical, limit: 2, cursor: first.at(-1)! })).map((r) => r.scope_id);
        expect(second).toEqual(copyIds.slice(2));

        // A tenant named is still that tenant's read.
        expect((await instance.listScopes({ tenantId: tenantA, vertical })).map((r) => r.scope_id)).toEqual([same, missing, moved].sort());

        // Each read's difference is logged once a window, as counts naming no install, tenant or app.
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/install index: listScopes/), { copyOnly: 1, indexOnly: 1, notLogged: 0 });
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/install index: scopeTypesHeldBy/), { copyOnly: 1, indexOnly: 2, notLogged: 0 });
        expect(warn.mock.calls.filter(([m]) => /install index: listScopes/.test(String(m)))).toHaveLength(1);
        const logged = JSON.stringify(warn.mock.calls);
        for (const id of [same, missing, moved, removed, deleted, tenantA, tenantB, vertical]) expect(logged).not.toContain(id);
      } finally {
        warn.mockRestore();
      }

      const page = await instance.compareInstallIndex(vertical, { limit: 10 });
      expect(page).toMatchObject({
        compared: 4,
        missing: [{ scopeId: missing, tenantId: tenantA }],
        extra: [{ scopeId: deleted, tenantId: tenantA }],
        counts: { missing: 1, extra: 1, differing: 2 },
        next: null,
        index: { vertical, tenants: 2, installs: 4 },
      });
    });
  });
});
