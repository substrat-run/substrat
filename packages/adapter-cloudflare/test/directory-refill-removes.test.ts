import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { DirectoryBackfill, parseDirectoryRefillRemove } from '../src/directory-mirror-backfill.js';
import { MIRROR_REMOVE_MAX, MIRROR_REMOVE_READ_CHUNK } from '../src/directory-mirror-apply.js';
import type { MirrorBatch, MirrorChange, MirrorRange } from '../src/directory-mirror.js';
import { countRowsWritten, useStorage } from './rows-written.js';
import { insertOf, seed } from './directory-split-fixture.js';

/**
 * K-68 step 3c: a refill's page names the key ranges it read whole (`MirrorBatch.ranges`), and a tenant's
 * directory object removes the keys it holds there that the page lacks, at the page's version: a row the
 * directory deleted while the dual-write was stopped, which no change will ever carry. It deletes copies only,
 * and never a key the object took at the page's version or after it, never in a family the tenant writes first,
 * never in the shared registry, and never from a page the directory could not read.
 */
const ROLES = '_substrat_roles';
const tenantObject = (t: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, t, 'global');
const keyOf = (t: string, role: string) => JSON.stringify([t, role]);
const roleChange = (t: string, role: string, permissions = '["a:read"]'): MirrorChange => ({
  table: ROLES, key: keyOf(t, role), row: { tenant_id: t, role_key: role, permissions, source: 'vertical', holder: 'person' },
});
const deleted = (t: string, role: string): MirrorChange => ({ table: ROLES, key: keyOf(t, role), row: null });
const apply = (t: string, batch: MirrorBatch) => tenantObject(t).applyMirror(`tenant:${t}`, 'global', batch);
const whole = (table = ROLES): MirrorRange => ({ table, after: null, upTo: null });
/** The object's own count of the copies its ranges removed, per table. */
const removedIn = async (t: string) => (await tenantObject(t).mirrorStatus()).removed;
const rolesOf = async (t: string, stub: DurableObjectStub = tenantObject(t)) =>
  (await runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT role_key FROM ${ROLES} WHERE tenant_id = ? ORDER BY role_key`, t).toArray() as { role_key: string }[])).map((r) => r.role_key);

/** A trigger in the object refusing to delete one role (a removal that cannot be written parks), or its removal. */
const refuseDelete = (t: string, role: string, on: boolean) =>
  runInDurableObject(tenantObject(t), (_i, state) =>
    void state.storage.sql.exec(on
      ? `CREATE TRIGGER refuse_delete BEFORE DELETE ON ${ROLES} WHEN old.role_key = '${role}' BEGIN SELECT RAISE(ABORT, 'refused'); END`
      : `DROP TRIGGER refuse_delete`));

/** An object holding `roles`, each taken at version 1. */
async function holding(roles: string[]): Promise<string> {
  const t = ulid();
  expect(await apply(t, { version: 1, changes: roles.map((r) => roleChange(t, r)) })).toMatchObject({ applied: roles.length });
  return t;
}

describe('a refill page removes what the directory no longer holds (K-68 step 3c)', () => {
  it('removes the keys a range lacks, up to where the page read and no further, as deletes that stay deleted', async () => {
    const t = await holding(['a', 'b', 'c', 'd']);
    // The page read the roles from the start up to `c` and found only `a`; `d` is past where it stopped.
    const r = await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [{ table: ROLES, after: null, upTo: keyOf(t, 'c') }] , removes: true });
    expect(r).toMatchObject({ removed: 2 });
    expect(r.rangesCut).toBeUndefined();
    expect(await rolesOf(t)).toEqual(['a', 'd']);
    expect(await removedIn(t)).toEqual({ [ROLES]: 2 });
    // The same page again (its answer lost on the way back, and the directory resending it) removes and counts nothing more.
    const again = await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [{ table: ROLES, after: null, upTo: keyOf(t, 'c') }] , removes: true });
    expect(again.removed).toBeUndefined();
    expect(await removedIn(t)).toEqual({ [ROLES]: 2 });
    // A tombstone at the page's version: an older copy of a removed key arriving late does not bring it back.
    expect(await apply(t, { version: 5, changes: [roleChange(t, 'b')] })).toMatchObject({ applied: 0, stale: 1 });
    expect(await rolesOf(t)).toEqual(['a', 'd']);
  });

  it('a delete flushed during the refill, before or after the page, leaves the key deleted and removes nothing twice', async () => {
    const t = await holding(['a', 'b']);
    // After: the page removed `b`, then the flush of the directory's delete arrives.
    expect(await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [whole()] , removes: true })).toMatchObject({ removed: 1 });
    expect(await apply(t, { version: 11, changes: [deleted(t, 'b')] })).not.toMatchObject({ removed: expect.anything() });
    expect(await rolesOf(t)).toEqual(['a']);
    // Before: the flush deleted `c` first, so the page finds nothing of it to remove.
    const u = await holding(['a', 'c']);
    await apply(u, { version: 11, changes: [deleted(u, 'c')] });
    expect((await apply(u, { version: 10, changes: [roleChange(u, 'a')], ranges: [whole()] , removes: true })).removed).toBeUndefined();
    expect(await rolesOf(u)).toEqual(['a']);
  });

  it('a row written again with the same key during the refill is kept, whichever arrives first', async () => {
    // The flush first: the directory wrote `b` again after the page was read, so the object holds it at a newer version.
    const t = await holding(['a', 'b']);
    await apply(t, { version: 11, changes: [roleChange(t, 'b', '["b:read"]')] });
    expect((await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [whole()] , removes: true })).removed).toBeUndefined();
    expect(await rolesOf(t)).toEqual(['a', 'b']);
    // The page first: it removes the old copy, and the newer write lands over the tombstone.
    const u = await holding(['a', 'b']);
    expect(await apply(u, { version: 10, changes: [roleChange(u, 'a')], ranges: [whole()] , removes: true })).toMatchObject({ removed: 1 });
    expect(await apply(u, { version: 11, changes: [roleChange(u, 'b', '["b:read"]')] })).toMatchObject({ applied: 1 });
    expect(await rolesOf(u)).toEqual(['a', 'b']);
  });

  it('a removal that parks obeys the switch at its retry: off drops it and the copy stays; on again, it is removed and counted once', async () => {
    const t = await holding(['a', 'b', 'c']);
    // The object refuses to delete `b` for now: its removal parks, marked as one.
    await refuseDelete(t, 'b', true);
    const r = await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [whole()], removes: true });
    expect(r).toMatchObject({ removed: 1, parked: 1 });
    await refuseDelete(t, 'b', false);
    expect(await removedIn(t)).toEqual({ [ROLES]: 1 });
    // A batch from a directory with the switch off: the retry drops the parked removal and applies nothing.
    expect(await apply(t, { version: 11, changes: [roleChange(t, 'a', '["x:read"]')] })).toMatchObject({ applied: 1, droppedRemovals: 1 });
    expect(await rolesOf(t)).toEqual(['a', 'b']);
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0, removed: { [ROLES]: 1 } });
    // The switch on again: the next page removes it once, and a page sent again removes and counts nothing more.
    const page = { version: 12, changes: [roleChange(t, 'a', '["x:read"]')], ranges: [whole()], removes: true as const };
    expect(await apply(t, page)).toMatchObject({ removed: 1 });
    expect((await apply(t, page)).removed).toBeUndefined();
    expect(await rolesOf(t)).toEqual(['a']);
    expect(await removedIn(t)).toEqual({ [ROLES]: 2 });
  });

  it('a removal that parks never replaces a change the dual-write parked for the same key', async () => {
    const t = await holding(['a', 'b']);
    await refuseDelete(t, 'b', true);
    // The dual-write's delete of `b` parks first; then a refill page's removal of `b` parks too.
    expect(await apply(t, { version: 5, changes: [deleted(t, 'b')] })).toMatchObject({ parked: 1 });
    expect(await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [whole()], removes: true })).toMatchObject({ parked: 1 });
    await refuseDelete(t, 'b', false);
    // The switch off: the dual-write's own delete is retried and applies; nothing is dropped and nothing counted.
    const r = await apply(t, { version: 11, changes: [roleChange(t, 'a', '["x:read"]')] });
    expect(r).toMatchObject({ applied: 1, healed: 1 });
    expect(r.droppedRemovals).toBeUndefined();
    expect(await rolesOf(t)).toEqual(['a']);
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0, removed: {} });
  });

  it('a removal parked and retried while the switch is on is applied and counted once', async () => {
    const t = await holding(['a', 'b']);
    await refuseDelete(t, 'b', true);
    expect(await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [whole()], removes: true })).toMatchObject({ parked: 1 });
    await refuseDelete(t, 'b', false);
    expect(await apply(t, { version: 11, changes: [roleChange(t, 'a', '["x:read"]')], removes: true })).toMatchObject({ applied: 1, healed: 1 });
    expect(await apply(t, { version: 12, changes: [roleChange(t, 'a', '["y:read"]')], removes: true })).toMatchObject({ applied: 1, healed: 0 });
    expect(await rolesOf(t)).toEqual(['a']);
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0, removed: { [ROLES]: 1 } });
  });

  it('ranges from a batch that does not say the switch is on remove nothing', async () => {
    const t = await holding(['a', 'b']);
    expect((await apply(t, { version: 10, changes: [roleChange(t, 'a')], ranges: [whole()] })).removed).toBeUndefined();
    expect(await rolesOf(t)).toEqual(['a', 'b']);
  });

  it('leaves a family the tenant writes first untouched', async () => {
    const t = await holding(['a', 'b']);
    const r = await apply(t, { version: 10, changes: [], first: true, firstTables: [ROLES], ranges: [whole()] , removes: true });
    expect(r.removed).toBeUndefined();
    expect(await rolesOf(t)).toEqual(['a', 'b']);
    expect(await removedIn(t)).toEqual({});
  });

  it('the shared registry ignores ranges', async () => {
    const registry = registryStub(env.DIRECTORY_REGISTRY);
    const id = `zz-refill-${ulid()}`;
    const row = { tenant_id: id, slug: id, name: 'acme', status: 'active', created_at: '2026-11-29T00:00:00.000Z', deleting_at: null, provisioned_by_tenant: null };
    await registry.applyMirror('registry', 'global', { version: 1, changes: [{ table: 'tenants', key: JSON.stringify([id]), row }] });
    const held = () => runInDurableObject(registry, (_i, state) => state.storage.sql.exec(`SELECT tenant_id FROM tenants WHERE tenant_id = ?`, id).toArray());
    expect(await held()).toHaveLength(1);
    // A range over this one id only, so nothing else in the file's one registry could be touched were it honoured.
    const r = await registry.applyMirror('registry', 'global', {
      version: 10, changes: [], ranges: [{ table: 'tenants', after: JSON.stringify([id.slice(0, -1)]), upTo: JSON.stringify([id]) }], removes: true,
    });
    expect(r.removed).toBeUndefined();
    expect(await held()).toHaveLength(1);
  });

  it(`removes at most ${MIRROR_REMOVE_MAX} keys a page and says it stopped, and reaches an extra past more than a chunk of the page's own keys`, async () => {
    const t = ulid();
    await apply(t, { version: 1, changes: [] });
    // Rows the object holds and never took through a change: as a stop that outlived the tombstones leaves them.
    const extras = MIRROR_REMOVE_MAX * 2 + 50;
    await runInDurableObject(tenantObject(t), (_i, state) => {
      for (let i = 0; i < extras; i++) insertOf(state.storage.sql, ROLES, { tenant_id: t, role_key: `x${String(i).padStart(4, '0')}`, permissions: '[]', source: 'vertical', holder: 'person' });
    });
    const removed: (number | undefined)[] = [];
    for (let version = 10; version < 15; version++) {
      const r = await apply(t, { version, changes: [], ranges: [whole()], removes: true });
      removed.push(r.removed);
      if (!r.rangesCut) break;
    }
    expect(removed).toEqual([MIRROR_REMOVE_MAX, MIRROR_REMOVE_MAX, 50]);
    expect(await rolesOf(t)).toEqual([]);

    // More of the page's own keys in the range than one chunk reads, and one extra after them all.
    const own = Array.from({ length: MIRROR_REMOVE_READ_CHUNK + 20 }, (_, i) => `k${String(i).padStart(4, '0')}`);
    const u = await holding([...own, 'zzz']);
    const r = await apply(u, { version: 10, changes: own.map((k) => roleChange(u, k)), ranges: [whole()] , removes: true });
    expect(r).toMatchObject({ removed: 1 });
    expect(r.rangesCut).toBeUndefined();
    expect((await rolesOf(u)).includes('zzz')).toBe(false);
  });

  it('budget: a page removing one key writes its row and the tombstone, and a page removing nothing writes nothing', async () => {
    const t = await holding(['a', 'b']);
    await runInDurableObject(tenantObject(t), (_i, state) => useStorage(state.storage));
    const rows = countRowsWritten();
    await apply(t, { version: 10, changes: [], ranges: [{ table: ROLES, after: keyOf(t, 'a'), upTo: keyOf(t, 'a') }] , removes: true });
    expect(rows.take()).toEqual({});
    expect(await apply(t, { version: 11, changes: [], ranges: [{ table: ROLES, after: keyOf(t, 'a'), upTo: null }] , removes: true })).toMatchObject({ removed: 1 });
    const report = rows.take();
    // The row, and its version mark turned into a tombstone (the row and the tombstone index's entry).
    expect(Object.fromEntries(Object.entries(report).filter(([k]) => k.startsWith('tenant-object')))).toEqual({
      'tenant-object _substrat_roles': 1,
      'tenant-object directory_mirror_rows': 2,
      // The object's own count of what it removed, in the same transaction.
      'tenant-object directory_mirror_removed': 1,
    });
  });
});

// -- the directory's half: the refill after a resume ----------------------------------------------------

const directoryOf = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`refill-removes-${ulid()}`));
type Directory = ReturnType<typeof directoryOf>;

async function refilled(directory: Directory): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if ((await directory.settleDirectoryBackfill())?.length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the backfill did not finish');
}

async function compared(directory: Directory, tenantId: string) {
  await runInDurableObject(directory, (_i, state) => {
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
  });
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus({ owner: `tenant:${tenantId}` });
    if (status.enabled && status.phase === 'done') return status.owners[0]!.result;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the comparison did not finish');
}

/** A world with two roles for its tenant, backfilled and drained, its dual-write then stopped and both roles deleted in the directory. */
async function deletedWhileStopped(): Promise<{ directory: Directory; t: string }> {
  const directory = directoryOf();
  const t = await runInDurableObject(directory, (_i, state) => {
    const sql = state.storage.sql;
    const w = seed(sql);
    for (const role of ['viewer', 'editor']) insertOf(sql, ROLES, { tenant_id: w.t, role_key: role, permissions: '["tickets:read"]', source: 'vertical', holder: 'person' });
    sql.exec(`DELETE FROM directory_mirror_outbox`);
    return w.t;
  });
  await refilled(directory);
  await directory.settleDirectoryMirror();
  expect(await rolesOf(t)).toEqual(['editor', 'viewer']);
  expect(await directory.setDirectoryMirrorStopped(true, 'staff:test')).toMatchObject({ enabled: false });
  await runInDurableObject(directory, (_i, state) => void state.storage.sql.exec(`DELETE FROM ${ROLES} WHERE tenant_id = ?`, t));
  return { directory, t };
}

describe('the refill after a resume removes a row deleted while the dual-write was stopped (K-68 step 3c)', () => {
  it('removes it, over as many sends of a page as it takes, counts it in the mirror status, and the comparison finds it extra before and nothing after', async () => {
    const { directory, t } = await deletedWhileStopped();
    // More than one page removes: the directory sends the page again before its cursor moves past the roles.
    const planted = MIRROR_REMOVE_MAX + 50;
    await runInDurableObject(tenantObject(t), (_i, state) => {
      for (let i = 0; i < planted; i++) insertOf(state.storage.sql, ROLES, { tenant_id: t, role_key: `x${String(i).padStart(4, '0')}`, permissions: '[]', source: 'vertical', holder: 'person' });
    });
    // Roles the directory still holds, written while stopped: the comparison reads the roles over several pages.
    const kept = ['k1', 'k2', 'k3', 'k4', 'k5'];
    await runInDurableObject(directory, (_i, state) => {
      for (const role of kept) insertOf(state.storage.sql, ROLES, { tenant_id: t, role_key: role, permissions: '[]', source: 'vertical', holder: 'person' });
    });
    // Before the refill: the comparison names the table the extra keys are in. The refill is held for this
    // tenant meanwhile (its reads fail), or the pass the resume kicks could reach the roles first.
    const proto = DirectoryBackfill.prototype as unknown as { readPage: (...args: unknown[]) => unknown };
    const readPage = proto.readPage;
    proto.readPage = function (this: unknown, ...args: unknown[]) {
      if (args[1] === `tenant:${t}`) throw new Error('held for the comparison before the refill');
      return readPage.apply(this, args);
    };
    try {
      expect(await directory.setDirectoryMirrorStopped(false, 'staff:test')).toMatchObject({ enabled: true });
      expect(await compared(directory, t)).toMatchObject({ extra: planted + 2, extraByTable: { [ROLES]: planted + 2 } });
    } finally {
      proto.readPage = readPage;
    }
    await runInDurableObject(directory, (_i, state) =>
      void state.storage.sql.exec(`UPDATE directory_mirror_fill SET retry_at = NULL WHERE owner = ?`, `tenant:${t}`));
    await refilled(directory);
    expect(await rolesOf(t)).toEqual(kept);
    expect(await removedIn(t)).toEqual({ [ROLES]: planted + 2 });
    // The comparison carries the object's own count, not a sum of the backfill's answers.
    expect(await compared(directory, t)).toMatchObject({ verified: true, extra: 0, extraByTable: {}, removedByTable: { [ROLES]: planted + 2 } });
  });

  it('is off unless DIRECTORY_REFILL_REMOVE is on', () => {
    expect([undefined, '', 'off', 'yes', 'ON', ' on', 'on ', true].map(parseDirectoryRefillRemove)).toEqual(Array(8).fill(false));
    expect(parseDirectoryRefillRemove('on')).toBe(true);
  });

  it('with the switch off, no refill removes anything, after a stop and resume, a table added or a restore, and the comparison reads what one would (the dry reading)', async () => {
    const { directory, t } = await deletedWhileStopped();
    await runInDurableObject(directory, (instance) => {
      (instance as unknown as { directoryBackfill: { options: { removes: boolean } } }).directoryBackfill.options.removes = false;
    });
    expect(await directory.directoryBackfillStatus()).toMatchObject({ removes: false });
    const sent: MirrorBatch[] = [];
    const proto = DirectoryBackfill.prototype as unknown as { readPage: (...args: unknown[]) => { ranges: MirrorRange[] } };
    const readPage = proto.readPage;
    proto.readPage = function (this: unknown, ...args: unknown[]) {
      const page = readPage.apply(this, args);
      sent.push(page as unknown as MirrorBatch);
      return page;
    };
    try {
      // A stop and resume.
      expect(await directory.setDirectoryMirrorStopped(false, 'staff:test')).toMatchObject({ enabled: true });
      await refilled(directory);
      // The roles' table switched off and on (a new `since`), then a restore of the directory: each a new run.
      const later = () => new Date(Date.now() + 1).toISOString();
      await runInDurableObject(directory, (_i, state) => void state.storage.sql.exec(`UPDATE directory_mirror_tables SET since = ? WHERE tbl = ?`, later(), ROLES));
      await refilled(directory);
      await runInDurableObject(directory, (_i, state) => void state.storage.sql.exec(`UPDATE directory_mirror_state SET restored_at = ? WHERE id = 1`, later()));
      await refilled(directory);
    } finally {
      proto.readPage = readPage;
    }
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.flatMap((p) => p.ranges ?? [])).toEqual([]);
    expect(await rolesOf(t)).toEqual(['editor', 'viewer']);
    expect(await removedIn(t)).toEqual({});
    expect(await compared(directory, t)).toMatchObject({ extra: 2, extraByTable: { [ROLES]: 2 }, removedByTable: {} });
  });

  it('a live flush says whether the switch is on: a parked removal is applied after it when on, dropped when off', async () => {
    const directory = directoryOf();
    const t = await runInDurableObject(directory, (_i, state) => {
      const w = seed(state.storage.sql);
      state.storage.sql.exec(`DELETE FROM directory_mirror_outbox`);
      return w.t;
    });
    await refilled(directory);
    await directory.settleDirectoryMirror();
    // Copies the directory does not hold, each with a removal parked in the object, as a refill page left them.
    const plant = (role: string) => runInDurableObject(tenantObject(t), (_i, state) => {
      insertOf(state.storage.sql, ROLES, { tenant_id: t, role_key: role, permissions: '[]', source: 'vertical', holder: 'person' });
      state.storage.sql.exec(
        `INSERT INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at) VALUES (?, ?, 1, ?, 'refused', ?)`,
        ROLES, keyOf(t, role), JSON.stringify({ ...deleted(t, role), removal: true }), new Date().toISOString(),
      );
    });
    const write = (role: string) => runInDurableObject(directory, (_i, state) =>
      insertOf(state.storage.sql, ROLES, { tenant_id: t, role_key: role, permissions: '[]', source: 'vertical', holder: 'person' }));
    // On (this test directory's switch): the flush that carries a write retries the removal, which is applied and counted.
    await plant('ghost-on');
    await write('fresh-on');
    await directory.settleDirectoryMirror();
    expect(await rolesOf(t)).toEqual(['fresh-on']);
    expect(await removedIn(t)).toEqual({ [ROLES]: 1 });
    // Off: the flush says nothing, so the removal is dropped and the copy stays.
    await runInDurableObject(directory, (instance) => {
      (instance as unknown as { directoryMirror: { refillRemoves: boolean } }).directoryMirror.refillRemoves = false;
    });
    await plant('ghost-off');
    await write('fresh-off');
    await directory.settleDirectoryMirror();
    expect(await rolesOf(t)).toEqual(['fresh-off', 'fresh-on', 'ghost-off']);
    expect(await tenantObject(t).mirrorStatus()).toMatchObject({ parked: 0, removed: { [ROLES]: 1 } });
  });

  it('a page the directory fails to read removes nothing, and the next one does', async () => {
    const { directory, t } = await deletedWhileStopped();
    // The directory cannot read this tenant's pages: every one fails before anything is sent.
    const proto = DirectoryBackfill.prototype as unknown as { readPage: (...args: unknown[]) => unknown };
    const readPage = proto.readPage;
    proto.readPage = function (this: unknown, ...args: unknown[]) {
      if (args[1] === `tenant:${t}`) throw new Error('the read failed');
      return readPage.apply(this, args);
    };
    try {
      expect(await directory.setDirectoryMirrorStopped(false, 'staff:test')).toMatchObject({ enabled: true });
      for (let i = 0; i < 5; i++) await directory.settleDirectoryBackfill();
      expect(await rolesOf(t)).toEqual(['editor', 'viewer']);
      expect(await removedIn(t)).toEqual({});
    } finally {
      proto.readPage = readPage;
    }
    // The failures were recorded against the owner; its next try is made now rather than after the back-off.
    await runInDurableObject(directory, (_i, state) => {
      const row = state.storage.sql.exec(`SELECT failures, error FROM directory_mirror_fill WHERE owner = ?`, `tenant:${t}`).one();
      expect(row).toMatchObject({ failures: expect.any(Number), error: expect.stringContaining('the read failed') });
      state.storage.sql.exec(`UPDATE directory_mirror_fill SET retry_at = NULL WHERE owner = ?`, `tenant:${t}`);
    });
    await refilled(directory);
    expect(await rolesOf(t)).toEqual([]);
    expect(await removedIn(t)).toEqual({ [ROLES]: 2 });
  });
});
