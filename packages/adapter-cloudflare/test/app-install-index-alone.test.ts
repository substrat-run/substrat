import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import type { ServingPointer } from '@substrat-run/kernel';
import { appInstallIndexStub, resetInstallDiffLog } from '../src/app-install-index.js';
import { tableOfStatement } from '../src/directory-placement.js';

/**
 * K-68 step 3f, `DIRECTORY_INSTALL_INDEX_READS=index`: one app's installs are answered by its install index
 * alone, as they will be once the directory's copy is no longer written. These run with the copy of one tenant's
 * rows gone, as the drop will leave it (directory-copy-gone.test.ts), so an answer the copy gave would lack them.
 * The test environment switches none of this on, so the switches are injected.
 */
const index = (vertical: string) => appInstallIndexStub(env.APP_INSTALL_INDEX, vertical);
const app = () => `app-${ulid().toLowerCase()}`;
/** The script both installs run on, so a promote's count reaches the tenant it does not own. */
const SERVING: ServingPointer = { ref: 'script-a', versionId: 'v1' };
const ALONE = { DIRECTORY_INSTALL_INDEX: 'on', DIRECTORY_INSTALL_INTENTS: 'on', DIRECTORY_INSTALL_INDEX_READS: 'index' };

/** A directory whose copy holds one tenant's install of `vertical`, and an index that also holds a tenant the copy has dropped. */
async function world() {
  const vertical = app();
  const [kept, dropped] = [`t-${ulid()}`, `t-${ulid()}`];
  const [inBoth, onlyIndexed] = [`s-${ulid()}`, `s-${ulid()}`].sort();
  const at = new Date().toISOString();
  const row = (scopeId: string, tenantId: string, extra: Record<string, unknown> = {}) =>
    ({ scope_id: scopeId, tenant_id: tenantId, vertical, status: 'active', created_at: at, provisioned_version_id: 'v1', serving_ref: SERVING.ref, ...extra });
  await index(vertical).applyTenantInstalls({ tenantId: kept, vertical, version: 1, asOf: at, scopes: [row(inBoth!, kept)] });
  await index(vertical).applyTenantInstalls({ tenantId: dropped, vertical, version: 1, asOf: at, scopes: [row(onlyIndexed!, dropped, { scope_type: 'site', provisioned_version_id: 'v0' })] });
  const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`install-index-alone-${ulid()}`)) as DurableObjectStub<ControlPlaneDO>;
  await runInDurableObject(cp, (_instance, state) => {
    state.storage.sql.exec(`INSERT INTO scopes (scope_id, tenant_id, vertical, status, created_at, provisioned_version_id) VALUES (?, ?, ?, 'active', ?, 'v1')`, inBoth!, kept, vertical, at);
  });
  return { vertical, kept, dropped, inBoth: inBoth!, onlyIndexed: onlyIndexed!, cp };
}

const reads = (instance: ControlPlaneDO, vertical: string, kept: string) => ({
  /** A display read, naming itself: answered as it stands. */
  list: async () => (await instance.listScopes({ vertical, unsettled: 'a display read' })).map((r) => r.scope_id),
  /** Every other read of one app's installs naming no tenant: settled by default. */
  settled: async () => (await instance.listScopes({ vertical })).map((r) => r.scope_id),
  mark: async () => instance.appInstallsMark(vertical),
  types: async () => instance.scopeTypesHeldBy(vertical),
  counted: async () => instance.provisionedVersionsOf(vertical, SERVING, kept),
});

describe('an app install index answering alone (K-68 step 3f)', () => {
  it('answers each read from the index, with the installs of a tenant the copy has dropped, and logs the copy as counts', async () => {
    const { vertical, kept, inBoth, onlyIndexed, cp } = await world();
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, ...ALONE } });
      resetInstallDiffLog();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const r = reads(instance, vertical, kept);
        expect(await r.list()).toEqual([inBoth, onlyIndexed].sort());
        expect(await r.settled()).toEqual([inBoth, onlyIndexed].sort());
        // The dropped tenant's type and older version reach a promote's gates.
        expect(await r.types()).toEqual(['site']);
        expect((await r.counted()).map((g) => [g.versionId, g.installs]).sort()).toEqual([['v0', 1], ['v1', 1]]);
        // The copy, compared after the index answered, lacks the dropped tenant's install: a count, naming nothing.
        expect(warn).toHaveBeenCalledWith(expect.stringMatching(/install index: listScopes/), { copyOnly: 0, indexOnly: 1, notLogged: 0 });
        expect(JSON.stringify(warn.mock.calls)).not.toContain(onlyIndexed);
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('refuses every read without the intents switch, and a read whose index cannot be reached, never answering from the copy', async () => {
    const { vertical, kept, cp } = await world();
    await runInDurableObject(cp, async (instance) => {
      const r = reads(instance, vertical, kept);
      Object.assign(instance, { env: { ...env, ...ALONE, DIRECTORY_INSTALL_INTENTS: undefined } });
      for (const read of [r.list, r.settled, r.types, r.counted, r.mark]) {
        await expect(read()).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('DIRECTORY_INSTALL_INTENTS') });
      }
      const unreachable = { idFromName: env.APP_INSTALL_INDEX.idFromName.bind(env.APP_INSTALL_INDEX), get: () => { throw new Error('index down'); } };
      Object.assign(instance, { env: { ...env, ...ALONE, APP_INSTALL_INDEX: unreachable } });
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        for (const read of [r.list, r.settled, r.types, r.counted, r.mark]) {
          await expect(read()).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('could not be read') });
        }
      } finally {
        error.mockRestore();
      }
    });
  });

  it('refuses every read of one app\'s installs while one is being added, by default, and answers a display read that names itself', async () => {
    const { vertical, kept, dropped, inBoth, onlyIndexed, cp } = await world();
    const intentId = ulid();
    await index(vertical).registerInstallIntent({ intentId, tenantId: dropped, scopeId: `s-${ulid()}`, vertical });
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, ...ALONE } });
      const r = reads(instance, vertical, kept);
      expect(await r.list()).toEqual([inBoth, onlyIndexed].sort());
      for (const read of [r.settled, r.types, r.counted]) {
        await expect(read()).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('1 install(s) being added') });
      }
      await index(vertical).abandonInstallIntent(intentId);
      expect(await r.settled()).toEqual([inBoth, onlyIndexed].sort());
    });
  });

  it('a walk in pages sees, by the mark, an install that started and landed between two pages before its cursor', async () => {
    const { vertical, kept, dropped, inBoth, onlyIndexed, cp } = await world();
    await runInDurableObject(cp, async (instance) => {
      Object.assign(instance, { env: { ...env, ...ALONE } });
      const page = async (cursor?: string) => (await instance.listScopes({ vertical, limit: 1, ...(cursor ? { cursor } : {}) })).map((r) => r.scope_id);
      const before = await instance.appInstallsMark(vertical);
      const first = await page();
      expect(first).toEqual([inBoth < onlyIndexed ? inBoth : onlyIndexed]);
      // Between the pages: an install is registered, lands in its tenant's object and is sent, with an id before
      // the cursor. No page holds it, and neither page saw it being added.
      const early = `s-${'0'.repeat(26)}`;
      const intentId = ulid();
      await index(vertical).registerInstallIntent({ intentId, tenantId: dropped, scopeId: early, vertical });
      const at = new Date().toISOString();
      await index(vertical).applyTenantInstalls({ tenantId: dropped, vertical, version: 2, asOf: at, scopes: [
        { scope_id: onlyIndexed, tenant_id: dropped, vertical, status: 'active', created_at: at, provisioned_version_id: 'v0', scope_type: 'site' },
        { scope_id: early, tenant_id: dropped, vertical, status: 'active', created_at: at, provisioned_version_id: 'v1' },
      ] });
      const second = await page(first[0]);
      expect([...first, ...second]).not.toContain(early);
      expect(await instance.appInstallsMark(vertical)).not.toBe(before);
    });
    void kept;
  });

  it('unset and on answer as before: the copy, whatever is being added, and no mark', async () => {
    const { vertical, kept, dropped, inBoth, cp } = await world();
    await index(vertical).registerInstallIntent({ intentId: ulid(), tenantId: dropped, scopeId: `s-${ulid()}`, vertical });
    await runInDurableObject(cp, async (instance) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        for (const reads_ of [undefined, 'on']) {
          Object.assign(instance, { env: { ...env, ...ALONE, DIRECTORY_INSTALL_INDEX_READS: reads_ } });
          const r = reads(instance, vertical, kept);
          expect(await r.settled()).toEqual([inBoth]);
          expect(await r.list()).toEqual([inBoth]);
          expect(await r.types()).toEqual([]);
          expect(await r.mark()).toBeNull();
        }
      } finally {
        warn.mockRestore();
      }
    });
  });

  it('budget: the reads write no row in the directory or the index, per table', async () => {
    const { vertical, kept, cp } = await world();
    const written = new Map<string, number>();
    /** Counts the rows each statement wrote (index entries included, as the cursor counts them), by its table. */
    const counting = (sql: SqlStorage): (() => void) => {
      const exec = sql.exec.bind(sql);
      const cursors: { stmt: string; cursor: SqlStorageCursor<Record<string, SqlStorageValue>> }[] = [];
      Object.assign(sql, { exec: (stmt: string, ...args: unknown[]) => { const cursor = exec(stmt, ...(args as SqlStorageValue[])); cursors.push({ stmt, cursor }); return cursor; } });
      return () => {
        for (const { stmt, cursor } of cursors) {
          if (cursor.rowsWritten > 0) written.set(tableOfStatement(stmt), (written.get(tableOfStatement(stmt)) ?? 0) + cursor.rowsWritten);
        }
        Object.assign(sql, { exec });
      };
    };
    const stopIndex = await runInDurableObject(index(vertical), (_i, state) => counting(state.storage.sql));
    await runInDurableObject(cp, async (instance, state) => {
      const stop = counting(state.storage.sql);
      Object.assign(instance, { env: { ...env, ...ALONE } });
      const r = reads(instance, vertical, kept);
      await r.list();
      await r.settled();
      await r.types();
      await r.counted();
      stop();
    });
    await runInDurableObject(index(vertical), () => stopIndex());
    expect(Object.fromEntries(written)).toEqual({});
  });
});
