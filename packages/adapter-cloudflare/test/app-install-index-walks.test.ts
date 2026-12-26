import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import {
  appInstallIndexStub,
  INSTALL_INTENTS_TABLE,
  resetInstallDiffLog,
  type AppInstallIndexDO,
  type IntentSettleAsk,
  type IntentTruth,
} from '../src/app-install-index.js';
import { RouteReadModelPublisher, type RouteKvWriter } from '../src/route-read-model-publisher.js';

/**
 * K-68 step 3f: the two walks over one app's installs that #5145 left on the copy, the app delete's
 * refusal and the peer re-evaluation, read the app's install index behind `DIRECTORY_INSTALL_INDEX_WALKS`
 * (off unless a deployment sets it), beside the copy and compared with it; and the two conditions the
 * target-architecture row sets before the index may answer alone. The test environment switches nothing
 * on, so these inject.
 */
const index = (vertical: string) => appInstallIndexStub(env.APP_INSTALL_INDEX, vertical);
const app = () => `app-${ulid().toLowerCase()}`;
const NOW = () => new Date().toISOString();
const WALKS_ON = { DIRECTORY_INSTALL_INDEX_WALKS: 'on' };
const INTENTS_ON = { DIRECTORY_INSTALL_INDEX: 'on', DIRECTORY_INSTALL_INTENTS: 'on' };

const scopeRecord = (slug: string, vertical: string) =>
  ({ slug, kind: 'app', name: slug, vertical, storageShape: 'sqlite', jurisdiction: null, forkedFrom: null, forkedAt: null, expiresAt: null }) as never;
const indexRow = (tenantId: string, vertical: string, scopeId: string, status = 'active') =>
  ({ scope_id: scopeId, tenant_id: tenantId, vertical, status, created_at: NOW() });

const intentScopes = (vertical: string) =>
  runInDurableObject(index(vertical), (_i, state) =>
    state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name = ?`, INSTALL_INTENTS_TABLE).toArray().length === 0
      ? []
      : state.storage.sql.exec(`SELECT scope_id FROM ${INSTALL_INTENTS_TABLE} ORDER BY scope_id`).toArray().map((r) => String(r.scope_id)));

async function directoryWithTenant(): Promise<{ cp: DurableObjectStub<ControlPlaneDO>; tenantId: string; name: string }> {
  const name = `install-walks-${ulid()}`;
  const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)) as DurableObjectStub<ControlPlaneDO>;
  const tenantId = `t-${ulid()}`;
  await runInDurableObject(cp, (instance) => instance.createTenant(tenantId, `walks-${ulid().toLowerCase()}`, 'Walks', NOW()));
  return { cp, tenantId, name };
}

/** The deployment's ask, to one named test directory: a fresh stub per call, as `intentSettleAskOf` makes. */
const askDirectory = (name: string): IntentSettleAsk => (t, v, ids) =>
  (env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)) as DurableObjectStub<ControlPlaneDO>).installIntentTruth(t, v, ids) as Promise<IntentTruth>;

const addApp = (sql: SqlStorage, slug: string) =>
  sql.exec(`INSERT INTO verticals (slug, name, source, created_at) VALUES (?, ?, 'cli', ?)`, slug, slug, NOW());
const appExists = (sql: SqlStorage, slug: string) => sql.exec('SELECT 1 FROM verticals WHERE slug = ?', slug).toArray().length > 0;

afterEach(() => {
  vi.restoreAllMocks();
  resetInstallDiffLog();
});

describe('the app delete reads the install index (K-68 step 3f)', () => {
  it('is refused while the index holds an install or an install being added, or cannot be read; says when it differs from the copy', async () => {
    const [off, on] = [app(), app()];
    const other = `t-${ulid()}`;
    const { cp } = await directoryWithTenant();
    // An install the copy does not hold (another tenant's, fed to the index): the copy alone would delete both apps.
    for (const v of [off, on]) await index(v).applyTenantInstalls({ tenantId: other, vertical: v, version: 1, asOf: NOW(), scopes: [indexRow(other, v, ulid())] });
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await runInDurableObject(cp, async (instance, state) => {
      const sql = state.storage.sql;
      addApp(sql, off);
      addApp(sql, on);
      // Switched off, nothing changes: the copy decides alone.
      await instance.deleteVertical(off);
      expect(appExists(sql, off)).toBe(false);

      Object.assign(instance, { env: { ...env, ...WALKS_ON } });
      await expect(instance.deleteVertical(on)).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/install index holds 1 install/) });
      expect(appExists(sql, on)).toBe(true);
    });
    // The difference is logged as counts only, naming no app, tenant or install.
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('app delete differs'), { copyOnly: 0, indexOnly: 1, notLogged: 0 });
    expect(JSON.stringify(warned.mock.calls)).not.toContain(on);

    // The install left the app; another is being added (an open intent): still refused.
    await index(on).applyTenantInstalls({ tenantId: other, vertical: on, version: 2, asOf: NOW(), scopes: [] });
    const intentId = ulid();
    await index(on).registerInstallIntent({ intentId, tenantId: other, scopeId: ulid(), vertical: on });
    await runInDurableObject(cp, async (instance, state) => {
      await expect(instance.deleteVertical(on)).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/1 install\(s\) being added/) });
      // An index that cannot be read answers nothing: the delete is refused, never taken on the copy alone.
      const unreachable = { idFromName: () => ({}), get: () => ({ installsHeld: () => Promise.reject(new Error('index unreachable')) }) };
      Object.assign(instance, { env: { ...env, ...WALKS_ON, APP_INSTALL_INDEX: unreachable } });
      await expect(instance.deleteVertical(on)).rejects.toMatchObject({ code: 'unavailable' });
      expect(appExists(state.storage.sql, on)).toBe(true);
    });

    // Nothing held and nothing coming: deleted.
    await index(on).abandonInstallIntent(intentId);
    await runInDurableObject(cp, async (instance, state) => {
      Object.assign(instance, { env: { ...env, ...WALKS_ON } });
      await instance.deleteVertical(on);
      expect(appExists(state.storage.sql, on)).toBe(false);
    });
  });
});

describe('the peer re-evaluation reads the install index (K-68 step 3f)', () => {
  it('a version or serving change re-evaluates every tenant the index holds, the copy\'s too, and logs the difference', async () => {
    const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`install-walks-rrm-${ulid()}`));
    const vertical = app();
    const [copyTenant, indexTenant] = [`t-${ulid()}`, `t-${ulid()}`];
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await runInDurableObject(cp, async (_instance, state) => {
      const sql = state.storage.sql;
      const kv: RouteKvWriter = { get: async () => null, put: async () => {}, delete: async () => {} };
      const asked: string[] = [];
      const off = new RouteReadModelPublisher(sql, kv);
      off.install();
      const keys = () => sql.exec('SELECT DISTINCT key FROM route_read_model_outbox ORDER BY key').toArray().map((r) => String(r.key));
      sql.exec(`INSERT INTO tenants (tenant_id, slug, name, created_at) VALUES (?, ?, 'T', ?)`, copyTenant, `c-${ulid().toLowerCase()}`, NOW());
      sql.exec(
        `INSERT INTO scopes (scope_id, tenant_id, slug, kind, name, vertical, status, created_at) VALUES (?, ?, 's', 'install', 'S', ?, 'active', ?)`,
        ulid(), copyTenant, vertical, NOW(),
      );
      addApp(sql, vertical);
      const version = (id: string) => sql.exec(
        `INSERT INTO vertical_versions (id, vertical_slug, version, manifest_digest, permission_digest, migration_digest, admission, created_at, deployment_ref, manifest_json)
         VALUES (?, ?, ?, 'm', 'p', 'g', 'admitted', ?, ?, '{}')`, id, vertical, `1.0.${id.toLowerCase()}`, NOW(), id);
      // Switched off: the copy's walk alone, no re-check of the app queued.
      sql.exec('DELETE FROM route_read_model_outbox');
      version(ulid());
      expect(keys()).toEqual([`d:${copyTenant}`]);

      // Switched on: the change queues the app's re-check, which reads its index.
      const on = new RouteReadModelPublisher(sql, kv, undefined, { installTenants: async (v) => (asked.push(v), [indexTenant]) });
      on.install();
      sql.exec('DELETE FROM route_read_model_outbox');
      version(ulid());
      expect(keys()).toEqual([`d:${copyTenant}`, `i:${vertical}`]);
      sql.exec(`DELETE FROM route_read_model_outbox WHERE key NOT LIKE 'i:%'`);
      await on.flush(1);
      expect(asked).toEqual([vertical]);
      // The index's tenant the copy lacks is re-evaluated too; the copy's was already queued by its trigger.
      expect(keys()).toEqual([`d:${indexTenant}`]);

      // An index that cannot be read keeps the re-check queued, for the alarm's retry.
      const failing = new RouteReadModelPublisher(sql, kv, undefined, { installTenants: async () => { throw new Error('index unreachable'); } });
      failing.install();
      sql.exec('DELETE FROM route_read_model_outbox');
      sql.exec('UPDATE verticals SET earlier_majors = ? WHERE slug = ?', '[]', vertical);
      sql.exec(`DELETE FROM route_read_model_outbox WHERE key NOT LIKE 'i:%'`);
      await expect(failing.flush(1)).rejects.toThrow();
      expect(keys()).toEqual([`i:${vertical}`]);

      // Switched off again, the re-check's triggers go.
      new RouteReadModelPublisher(sql, kv).install();
      expect(sql.exec(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'rrm_install_index_*'`).one()['n']).toBe(0);
    });
    expect(warned).toHaveBeenCalledWith(expect.stringContaining('peer re-check differs'), { copyOnly: 1, indexOnly: 1, notLogged: 0 });
  });
});

describe('the two conditions before the index may answer alone (K-68 step 3f)', () => {
  it('a projection lacking an install settles no intent; the directory, which holds the truth, settles only what it lacks', async () => {
    const vertical = app();
    const { cp, tenantId, name } = await directoryWithTenant();
    const [committed, stopped] = [ulid(), ulid()];
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, ...INTENTS_ON } });
      expect(await instance.provisionScope(tenantId, committed, scopeRecord('committed', vertical), NOW())).toBe(true);
    });
    await index(vertical).registerInstallIntent({ intentId: ulid(), tenantId, scopeId: stopped, vertical });
    // Past the lease, a mirror more than the lease behind sends rows lacking the committed install: before,
    // that settled its intent and the install was in neither the rows nor the intents.
    await runInDurableObject(index(vertical), (_i, state) =>
      state.storage.sql.exec(`UPDATE ${INSTALL_INTENTS_TABLE} SET settle_after = ?`, new Date(Date.now() - 1).toISOString()));
    await index(vertical).applyTenantInstalls({ tenantId, vertical, version: 1, asOf: NOW(), scopes: [] });
    expect(await intentScopes(vertical)).toEqual([committed, stopped].sort());

    // The index's alarm asks the directory, which reads the tenant's rows where they are true.
    const truth = askDirectory(name);
    await runInDurableObject(index(vertical), async (instance: AppInstallIndexDO, state) => {
      Object.assign(instance, { settleAsk: truth });
      await state.storage.deleteAlarm();
      await instance.alarm();
    });
    expect(await intentScopes(vertical)).toEqual([committed]);
    expect(await index(vertical).intentStatus()).toMatchObject({ open: 1, lastOutcome: expect.stringMatching(/^held/) });
    // The row arrives: settled by its presence.
    await index(vertical).applyTenantInstalls({ tenantId, vertical, version: 2, asOf: NOW(), scopes: [indexRow(tenantId, vertical, committed)] });
    expect(await intentScopes(vertical)).toEqual([]);
  });

  it('a rewind of a tenant not cut over registers its copy\'s installs first, and is refused when an index cannot be reached', async () => {
    const vertical = app();
    const { cp, tenantId } = await directoryWithTenant();
    const [installed, reaped] = [ulid(), ulid()];
    await runInDurableObject(cp, async (instance, state) => {
      expect(await instance.provisionScope(tenantId, installed, scopeRecord('installed', vertical), NOW())).toBe(true);
      expect(await instance.provisionScope(tenantId, reaped, scopeRecord('reaped', vertical), NOW())).toBe(true);
      state.storage.sql.exec(`UPDATE scopes SET status = 'reaped' WHERE scope_id = ?`, reaped);

      const unreachable = { idFromName: () => ({}), get: () => ({ registerInstallIntents: () => Promise.reject(new Error('index unreachable')) }) };
      Object.assign(instance, { env: { ...env, ...INTENTS_ON, APP_INSTALL_INDEX: unreachable } });
      expect(await instance.rewindDirectoryObject(tenantId, { bookmark: 'bm' }, 'staff')).toEqual({ refused: expect.stringMatching(/install index of app .* could not be reached/) });
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_admin_log WHERE action = 'rewindDirectoryObject'`).one()['n']).toBe(0);

      Object.assign(instance, { env: { ...env, ...INTENTS_ON } });
      // The object refuses the bookmark here (no point-in-time recovery in workerd); the intents came first.
      await instance.rewindDirectoryObject(tenantId, { bookmark: 'bm' }, 'staff');
    });
    expect(await intentScopes(vertical)).toEqual([installed]);
  });
});

describe('an app delete closes its install index to new installs first (K-68 step 3f)', () => {
  const CLOSURES_TABLE = '_substrat_install_index_closures';
  /** Every close row the index holds, live or lapsed, by id. */
  const closures = (vertical: string) =>
    runInDurableObject(index(vertical), (_i, state) =>
      state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name = ?`, CLOSURES_TABLE).toArray().length === 0
        ? []
        : state.storage.sql.exec(`SELECT closure_id FROM ${CLOSURES_TABLE} ORDER BY closure_id`).toArray().map((r) => String(r.closure_id)));
  const register = (vertical: string) =>
    index(vertical).registerInstallIntent({ intentId: ulid(), tenantId: `t-${ulid()}`, scopeId: ulid(), vertical });

  it('an install registered before the close is counted, and the refused delete reopens the index at once', async () => {
    const vertical = app();
    const { cp, tenantId } = await directoryWithTenant();
    await runInDurableObject(cp, (_instance, state) => addApp(state.storage.sql, vertical));
    // First the install's intent, then the delete: the close reads it in the same unit, so the delete is refused.
    const intentId = ulid();
    await index(vertical).registerInstallIntent({ intentId, tenantId, scopeId: ulid(), vertical });
    await runInDurableObject(cp, async (instance, state) => {
      Object.assign(instance, { env: { ...env, ...WALKS_ON, ...INTENTS_ON } });
      await expect(instance.deleteVertical(vertical)).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/being added/) });
      expect(appExists(state.storage.sql, vertical)).toBe(true);
    });
    // Reopened: the next install is taken at once, not after the lease.
    expect(await closures(vertical)).toEqual([]);
    const next = ulid();
    await runInDurableObject(cp, async (instance) => {
      expect(await instance.provisionScope(tenantId, next, scopeRecord('next', vertical), NOW())).toBe(true);
    });
    expect(await intentScopes(vertical)).toContain(next);
  });

  it('an install registered after the close is refused, readable and retryable, with nothing written; the delete goes through', async () => {
    const vertical = app();
    const { cp, tenantId } = await directoryWithTenant();
    await runInDurableObject(cp, (_instance, state) => addApp(state.storage.sql, vertical));
    // The delete has closed the index and not yet committed (its close, as the directory makes it).
    const held = await index(vertical).closeForDelete(ulid(), 60_000);
    expect(held).toMatchObject({ live: 0, archived: 0, adding: 0 });
    const late = ulid();
    await runInDurableObject(cp, async (instance, state) => {
      Object.assign(instance, { env: { ...env, ...WALKS_ON, ...INTENTS_ON } });
      await expect(instance.provisionScope(tenantId, late, scopeRecord('late', vertical), NOW())).rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringMatching(/app .* is being deleted.*nothing was written.*[Tt]ry again/),
      });
      expect(state.storage.sql.exec('SELECT 1 FROM scopes WHERE scope_id = ?', late).toArray()).toEqual([]);
      // Its own delete closes too (its own row) and goes through: nothing is lost, the install was refused.
      await instance.deleteVertical(vertical);
      expect(appExists(state.storage.sql, vertical)).toBe(false);
      // Repeated: unknown, and it leaves no close of its own behind.
      const kept = await closures(vertical);
      await expect(instance.deleteVertical(vertical)).rejects.toMatchObject({ code: 'not_found' });
      expect(await closures(vertical)).toEqual(kept);
    });
    expect(await intentScopes(vertical)).toEqual([]);
  });

  it('each close holds on its own: another delete lifting its close leaves this one closed, and a close that is never lifted lapses', async () => {
    const vertical = app();
    const [a, b] = [ulid(), ulid()];
    await index(vertical).closeForDelete(a, 60_000);
    await expect(() => register(vertical)).rejects.toThrow(/being deleted/);
    // A second delete closes, is refused and reopens: the first delete's close still holds.
    await index(vertical).closeForDelete(b, 60_000);
    expect(await index(vertical).reopenAfterDelete(b)).toEqual({ reopened: true });
    await expect(() => register(vertical)).rejects.toThrow(/being deleted/);
    // A late close of an earlier attempt adds its own row; it neither replaces nor shortens a.
    await index(vertical).closeForDelete(b, 1);
    await expect(() => register(vertical)).rejects.toThrow(/being deleted/);
    // The directory that closed with a never answers: past its lease, the index is open again.
    await runInDurableObject(index(vertical), (_i, state) =>
      state.storage.sql.exec(`UPDATE ${CLOSURES_TABLE} SET closed_until = ?`, new Date(Date.now() - 1).toISOString()));
    await register(vertical);
    expect(await index(vertical).intentStatus()).toMatchObject({ open: 1 });
  });

  it('a delete whose close answers too late for its own lease is refused, and the app remains', async () => {
    const vertical = app();
    const { cp } = await directoryWithTenant();
    // The lease is a host option: 60 s in production, with a sixth of it kept as the margin.
    await runInDurableObject(cp, (instance) => {
      expect((instance as unknown as { installCloseLeaseMs(): number }).installCloseLeaseMs()).toBe(60_000);
    });
    // The close lands at once in the index and its answer reaches the directory after 300 ms; the lease is 240 ms.
    const real = env.APP_INSTALL_INDEX;
    const slow = {
      idFromName: (n: string) => real.idFromName(n),
      get: (id: DurableObjectId) => {
        const stub = real.get(id);
        return {
          closeForDelete: async (c: string, l: number) => {
            const held = await stub.closeForDelete(c, l);
            await new Promise((r) => setTimeout(r, 300));
            return held;
          },
          reopenAfterDelete: (c: string) => stub.reopenAfterDelete(c),
        };
      },
    };
    await runInDurableObject(cp, async (instance, state) => {
      addApp(state.storage.sql, vertical);
      Object.assign(instance, { env: { ...env, ...WALKS_ON, ...INTENTS_ON, APP_INSTALL_INDEX: slow }, installCloseLeaseMs: () => 240 });
      await expect(instance.deleteVertical(vertical)).rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringMatching(/close .* took too long.*not deleted.*[Tt]ry again/),
      });
      expect(appExists(state.storage.sql, vertical)).toBe(true);
    });
    // Its close was lifted on the way out.
    expect(await closures(vertical)).toEqual([]);
  });

  it('a rewind of a tenant object while one of its apps is being deleted is refused, with nothing written', async () => {
    const vertical = app();
    const { cp, tenantId } = await directoryWithTenant();
    const installed = ulid();
    await runInDurableObject(cp, async (instance) => {
      expect(await instance.provisionScope(tenantId, installed, scopeRecord('installed', vertical), NOW())).toBe(true);
    });
    await index(vertical).closeForDelete(ulid(), 60_000);
    await runInDurableObject(cp, async (instance, state) => {
      Object.assign(instance, { env: { ...env, ...INTENTS_ON } });
      expect(await instance.rewindDirectoryObject(tenantId, { bookmark: 'bm' }, 'staff')).toEqual({
        refused: expect.stringMatching(/app .* is being deleted.*nothing was written.*[Tt]ry again/),
      });
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_admin_log WHERE action = 'rewindDirectoryObject'`).one()['n']).toBe(0);
    });
    // The batch registration was refused whole: no intent for the installed scope.
    expect(await intentScopes(vertical)).toEqual([]);
  });
});
