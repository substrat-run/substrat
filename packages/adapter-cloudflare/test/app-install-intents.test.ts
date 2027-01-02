import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { appInstallIndexStub, INSTALL_INTENT_LEASE_MS, INSTALL_INTENTS_TABLE, type AppInstallIndexDO, type IntentSettleAsk, type IntentTruth } from '../src/app-install-index.js';

/**
 * K-68 step 3f, option A: an install is registered in its app's index before the scope row that adds it
 * commits (`DIRECTORY_INSTALL_INTENTS`, off unless a deployment sets it). The test environment switches
 * nothing on, so these inject.
 */
const index = (vertical: string) => appInstallIndexStub(env.APP_INSTALL_INDEX, vertical);
const app = () => `app-${ulid().toLowerCase()}`;
const INTENTS_ON = { DIRECTORY_INSTALL_INDEX: 'on', DIRECTORY_INSTALL_INTENTS: 'on' };

const scopeRecord = (slug: string, vertical: string) =>
  ({ slug, kind: 'app', name: slug, vertical, storageShape: 'sqlite', jurisdiction: null, forkedFrom: null, forkedAt: null, expiresAt: null }) as never;

/** The scope ids of the index's open intents. */
const intentScopes = (vertical: string) =>
  runInDurableObject(index(vertical), (_i, state) =>
    state.storage.sql.exec(`SELECT scope_id FROM ${INSTALL_INTENTS_TABLE} ORDER BY scope_id`).toArray().map((r) => String(r.scope_id)));

/** A directory with one active tenant, created with every switch off. */
async function directoryWithTenant(): Promise<{ cp: DurableObjectStub<ControlPlaneDO>; tenantId: string; name: string }> {
  const name = `install-intents-${ulid()}`;
  const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)) as DurableObjectStub<ControlPlaneDO>;
  const tenantId = `t-${ulid()}`;
  await runInDurableObject(cp, (instance) => instance.createTenant(tenantId, `intents-${ulid().toLowerCase()}`, 'Intents', new Date().toISOString()));
  return { cp, tenantId, name };
}

describe('install intents (K-68 step 3f, option A)', () => {
  it('an install is registered before its row, so a stop leaves only an extra intent; neither is listed, and both settle', async () => {
    const vertical = app();
    const { cp, tenantId, name } = await directoryWithTenant();
    const [committed, stopped] = [ulid(), ulid()];
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, ...INTENTS_ON } });
      // The row committed; the feed has not sent it yet. The index holds it as an open intent.
      expect(await instance.provisionScope(tenantId, committed, scopeRecord('committed', vertical), new Date().toISOString())).toBe(true);
    });
    // A stop between the intent and the row: registered, and the row never written.
    await index(vertical).registerInstallIntent({ intentId: ulid(), tenantId, scopeId: stopped, vertical });

    // Every committed install is a row or an open intent: none is missing. The stop left one extra intent.
    expect(await intentScopes(vertical)).toEqual([committed, stopped].sort());
    // An intent is never listed as an install, nor counted.
    expect(await index(vertical).listScopes({ vertical })).toEqual([]);
    expect(await index(vertical).provisionedVersionsOf(vertical, null, tenantId)).toEqual([]);
    expect(await index(vertical).status()).toMatchObject({ installs: 0 });
    expect(await index(vertical).intentStatus()).toMatchObject({ open: 2, overdue: 0 });
    // The directory's reads, with the index read in shadow (#5144): the copy answers alone, so the committed
    // install is listed before the index has its row, and the stopped intent is listed nowhere.
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, ...INTENTS_ON, DIRECTORY_INSTALL_INDEX_READS: 'on' } });
      expect((await instance.listScopes({ vertical })).map((r) => r.scope_id)).toEqual([committed]);
    });

    // The tenant's projection holding the row settles its intent; the stopped one is not overdue yet.
    const row = { scope_id: committed, tenant_id: tenantId, vertical, status: 'provisioning', created_at: new Date().toISOString() };
    await index(vertical).applyTenantInstalls({ tenantId, vertical, version: 1, asOf: new Date().toISOString(), scopes: [row] });
    expect(await intentScopes(vertical)).toEqual([stopped]);

    // Past its lease, the index's alarm asks the directory, which reads the tenant's rows where they are true:
    // the scope is not the app's, so the extra intent is settled. Nothing was ever listed for it.
    await runInDurableObject(index(vertical), async (instance: AppInstallIndexDO, state) => {
      state.storage.sql.exec(`UPDATE ${INSTALL_INTENTS_TABLE} SET settle_after = ?`, new Date(Date.now() - 1).toISOString());
      const asked: string[] = [];
      const ask: IntentSettleAsk = async (t, v, ids) => {
        asked.push(t);
        return (env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(name)) as DurableObjectStub<ControlPlaneDO>).installIntentTruth(t, v, ids) as Promise<IntentTruth>;
      };
      Object.assign(instance, { settleAsk: ask });
      await state.storage.deleteAlarm();
      await instance.alarm();
      expect(asked).toEqual([tenantId]);
    });
    expect(await intentScopes(vertical)).toEqual([]);
    expect((await index(vertical).listScopes({ vertical })).map((r) => r.scope_id)).toEqual([committed]);
  });

  it('a new intent sets the alarm where the one standing will not fire: an hour past, never run', async () => {
    const vertical = app();
    const stub = index(vertical);
    const sets: number[] = [];
    await runInDurableObject(stub, (_i, state) => {
      const storage = state.storage as unknown as Record<string, (...a: unknown[]) => unknown>;
      const realSet = storage['setAlarm']!.bind(state.storage);
      storage['getAlarm'] = () => Promise.resolve(sets.length > 0 ? sets.at(-1)! : Date.now() - 3_600_000);
      storage['setAlarm'] = (at: unknown) => {
        sets.push(Number(at));
        return realSet(at);
      };
    });
    try {
      const before = Date.now();
      await stub.registerInstallIntent({ intentId: ulid(), tenantId: `t-${ulid()}`, scopeId: ulid(), vertical });
      // Set again for now, which runs what is due and arms the next.
      expect(sets).toHaveLength(1);
      expect(sets[0]).toBeGreaterThanOrEqual(before);
    } finally {
      await runInDurableObject(stub, (_i, state) => {
        const storage = state.storage as unknown as Record<string, unknown>;
        delete storage['getAlarm'];
        delete storage['setAlarm'];
      });
    }
  });

  it('an overdue intent the directory cannot answer for is kept and says why; a projection settles it only by holding it', async () => {
    const vertical = app();
    const tenantId = `t-${ulid()}`;
    const scopeId = ulid();
    const before = new Date(Date.now() - 1000).toISOString();
    await index(vertical).registerInstallIntent({ intentId: ulid(), tenantId, scopeId, vertical });
    // A send read before the intent was registered that holds the scope: it says nothing of the write
    // behind the intent (the scope may have left the app since and be coming back), so it settles nothing.
    const row = { scope_id: scopeId, tenant_id: tenantId, vertical, status: 'active', created_at: before };
    await index(vertical).applyTenantInstalls({ tenantId, vertical, version: 1, asOf: before, scopes: [row] });
    expect(await intentScopes(vertical)).toEqual([scopeId]);
    // A send read before the lease ends that lacks the scope: the write may still be in flight.
    await index(vertical).applyTenantInstalls({ tenantId, vertical, version: 2, asOf: new Date().toISOString(), scopes: [] });
    expect(await intentScopes(vertical)).toEqual([scopeId]);
    // Past the lease, an ask the directory cannot answer keeps it, and says why.
    const late = new Date(Date.now() + INSTALL_INTENT_LEASE_MS + 1).toISOString();
    await runInDurableObject(index(vertical), async (instance: AppInstallIndexDO, state) => {
      state.storage.sql.exec(`UPDATE ${INSTALL_INTENTS_TABLE} SET settle_after = ?`, new Date(Date.now() - 1).toISOString());
      Object.assign(instance, { settleAsk: (async () => { throw new Error('directory unreachable'); }) satisfies IntentSettleAsk });
      await state.storage.deleteAlarm();
      await instance.alarm();
    });
    expect(await index(vertical).intentStatus()).toMatchObject({ open: 1, overdue: 1, lastOutcome: 'failed: directory unreachable' });
    // A send read past `settle_after` that lacks the scope settles nothing either (it may be a mirror behind);
    // one holding it does.
    await index(vertical).applyTenantInstalls({ tenantId, vertical, version: 3, asOf: late, scopes: [] });
    expect(await intentScopes(vertical)).toEqual([scopeId]);
    await index(vertical).applyTenantInstalls({ tenantId, vertical, version: 4, asOf: late, scopes: [{ ...row, created_at: late }] });
    expect(await intentScopes(vertical)).toEqual([]);
  });

  it('a write that wrote nothing gives its intent up at once: refused, or answered false', async () => {
    const [vertical, other] = [app(), app()];
    const { cp, tenantId } = await directoryWithTenant();
    const scopeId = ulid();
    await runInDurableObject(cp, async (instance) => {
      expect(await instance.provisionScope(tenantId, scopeId, scopeRecord('elsewhere', other), new Date().toISOString())).toBe(true);
      Object.assign(instance, { env: { ...env, ...INTENTS_ON } });
      await expect(instance.provisionScope(`t-${ulid()}`, ulid(), scopeRecord('nobody', vertical), new Date().toISOString())).rejects.toThrow(/unknown tenant/);
      // A move onto the app whose compare-and-set fails: registered, then answered false.
      expect(await instance.bindScopeVersion(scopeId, ulid(), vertical, 'not-the-version-it-serves')).toBe(false);
    });
    expect(await intentScopes(vertical)).toEqual([]);
    expect(await index(vertical).intentStatus()).toMatchObject({ open: 0 });
  });

  it('an unreachable index refuses a new install, writing nothing, and leaves what is installed running and moving within its app', async () => {
    const vertical = app();
    const { cp, tenantId } = await directoryWithTenant();
    const [installed, refused] = [ulid(), ulid()];
    await runInDurableObject(cp, async (instance, state) => {
      expect(await instance.provisionScope(tenantId, installed, scopeRecord('installed', vertical), new Date().toISOString())).toBe(true);
      const unreachable = {
        idFromName: () => ({}),
        get: () => ({ registerInstallIntent: () => Promise.reject(new Error('index unreachable')) }),
      };
      Object.assign(instance, { env: { ...env, ...INTENTS_ON, APP_INSTALL_INDEX: unreachable } });

      await expect(instance.provisionScope(tenantId, refused, scopeRecord('refused', vertical), new Date().toISOString())).rejects.toMatchObject({
        code: 'unavailable',
        message: expect.stringMatching(/install index of app .* could not be reached.*nothing was written/),
      });
      expect(state.storage.sql.exec('SELECT 1 FROM scopes WHERE scope_id = ?', refused).toArray()).toEqual([]);

      // Provisioned again, it writes nothing and needs no index: answered as without the switch.
      expect(await instance.provisionScope(tenantId, installed, scopeRecord('installed', vertical), new Date().toISOString())).toBe(false);
      // Switched on with no index bound: refused the same way, never written without an intent.
      Object.assign(instance, { env: { ...env, ...INTENTS_ON, APP_INSTALL_INDEX: undefined } });
      await expect(instance.provisionScope(tenantId, refused, scopeRecord('refused', vertical), new Date().toISOString())).rejects.toMatchObject({ code: 'unavailable' });
      expect(state.storage.sql.exec('SELECT 1 FROM scopes WHERE scope_id = ?', refused).toArray()).toEqual([]);
      Object.assign(instance, { env: { ...env, ...INTENTS_ON, APP_INSTALL_INDEX: unreachable } });

      // The installed scope is still read, and a version bind within its app registers nothing and lands.
      expect(await instance.getScopeRecord(tenantId, installed)).toMatchObject({ scope_id: installed, vertical });
      const versionId = ulid();
      expect(await instance.bindScopeVersion(installed, versionId, vertical)).toBe('judged');
      expect(state.storage.sql.exec('SELECT vertical_version_id FROM scopes WHERE scope_id = ?', installed).one()).toEqual({ vertical_version_id: versionId });
    });
  });
});
