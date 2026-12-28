import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { tenantDirectoryStub } from '../src/directory-objects.js';
import { bookmarkBeforeSchema, recordDirectorySchema, rewindDirectoryObjectStorage } from '../src/directory-object-rewind.js';
import { insertOf, NOW } from './directory-split-fixture.js';

/**
 * D-78: point-in-time restore of a directory object, the first recovery tool. workerd implements no
 * point-in-time recovery, so each test replaces the storage's PITR calls on the live instance (as
 * `pitr-emulation.ts` does for a scope) and holds the abort; everything else is the real path.
 */
const HOUR = 3_600_000;

function emulatePitr(state: DurableObjectState): { restored: string[]; aborted: () => number } {
  const restored: string[] = [];
  let aborts = 0;
  Object.assign(state.storage, {
    getCurrentBookmark: async () => 'bm-now',
    getBookmarkForTime: async (t: number) => `bm-at-${t}`,
    onNextSessionRestoreBookmark: async (bookmark: string) => {
      restored.push(bookmark);
      return 'bm-undo';
    },
  });
  Object.assign(state, { abort: () => void aborts++ });
  return { restored, aborted: () => aborts };
}

describe('directory object point-in-time restore (D-78)', () => {
  it('records a bookmark before its schema changes, and none while the schema is unchanged', async () => {
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, `t-${ulid()}`, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      emulatePitr(state);
      expect(await bookmarkBeforeSchema(state.storage, 'digest-a')).toBe('bm-now');
      recordDirectorySchema(state.storage.sql, 'digest-a', 'bm-now', NOW);
      expect(await bookmarkBeforeSchema(state.storage, 'digest-a')).toBeNull();
      expect(await bookmarkBeforeSchema(state.storage, 'digest-b')).toBe('bm-now');
      expect(await instance.bookmarks()).toEqual({ recorded: [{ bookmark: 'bm-now', takenAt: NOW, reason: 'schema' }], current: 'bm-now' });
    });
  });

  it('without force, rewinds only to a recorded bookmark within 24 hours; with it, to a time; and answers how to undo it', async () => {
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, `t-${ulid()}`, 'global');
    await runInDurableObject(stub, async (_instance, state) => {
      const pitr = emulatePitr(state);
      const now = Date.now();
      recordDirectorySchema(state.storage.sql, 'digest-a', 'bm-old', new Date(now - 25 * HOUR).toISOString());
      recordDirectorySchema(state.storage.sql, 'digest-b', 'bm-new', new Date(now - HOUR).toISOString());
      const rewind = (input: Parameters<typeof rewindDirectoryObjectStorage>[1]) => rewindDirectoryObjectStorage(state, input, now);

      await expect(rewind({ bookmark: 'bm-unknown' })).rejects.toThrow('not a bookmark this object recorded');
      await expect(rewind({ bookmark: 'bm-old' })).rejects.toThrow('the bookmark is 25h old');
      await expect(rewind({ at: new Date(now - HOUR).toISOString() })).rejects.toThrow('rewinding to one needs force');
      await expect(rewind({ bookmark: 'bm-new', at: new Date(now).toISOString() })).rejects.toThrow('name exactly one');
      await expect(rewind({ at: new Date(now + HOUR).toISOString(), force: true })).rejects.toThrow('in the future');
      await expect(rewind({ at: new Date(now - 31 * 24 * HOUR).toISOString(), force: true })).rejects.toThrow('older than the 30 days');
      expect(pitr.restored).toEqual([]);

      expect(await rewind({ bookmark: 'bm-new' })).toEqual({ rewindingTo: 'bm-new', recordedAt: new Date(now - HOUR).toISOString(), undo: 'bm-undo' });
      expect(await rewind({ bookmark: 'bm-old', force: true })).toEqual({ rewindingTo: 'bm-old', recordedAt: new Date(now - 25 * HOUR).toISOString(), undo: 'bm-undo' });
      // A rewind to a time is held, forced or not: the read for the time shows the bookmark to name instead.
      await expect(rewind({ at: new Date(now - 26 * HOUR).toISOString(), force: true })).rejects.toThrow('a rewind to a time is held');
      expect(pitr.restored).toEqual(['bm-new', 'bm-old']);
      // The restore completes on the restart the rewind schedules after answering.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(pitr.aborted()).toBe(2);
    });
  });

  it('a time whose bookmark sorts before one recorded at or before it is shown by the read, and the rewind to a time is held', async () => {
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, `t-${ulid()}`, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const pitr = emulatePitr(state);
      const now = Date.now();
      const takenAt = new Date(now - 3 * HOUR).toISOString();
      // Cloudflare's answer for a time is `bm-at-…`, which sorts before `bm-z`: it lies earlier than that recording.
      recordDirectorySchema(state.storage.sql, 'digest-a', 'bm-z', takenAt);
      const at = new Date(now - 2 * HOUR).toISOString();

      expect(await instance.bookmarks(at)).toEqual({
        recorded: [{ bookmark: 'bm-z', takenAt, reason: 'schema' }],
        current: 'bm-now',
        forTime: { at, bookmark: `bm-at-${now - 2 * HOUR}`, earlierThanRecorded: [{ bookmark: 'bm-z', takenAt, reason: 'schema' }] },
      });
      await expect(rewindDirectoryObjectStorage(state, { at, force: true }, now)).rejects.toThrow('a rewind to a time is held');
      expect(pitr.restored).toEqual([]);
    });
  });

  it('workerd carries the point-in-time calls and throws from them: the read for a time and the rewind to a bookmark refuse', async () => {
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, `t-${ulid()}`, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const at = new Date(Date.now() - HOUR).toISOString();
      await expect(instance.bookmarks(at)).rejects.toThrow('point-in-time recovery is not available on this host');
      await expect(rewindDirectoryObjectStorage(state, { bookmark: 'bm', force: true }, Date.now())).rejects.toThrow('point-in-time recovery is not available on this host');
    });
  });

  it('the directory audits a rewind before it acts, and refuses an unknown tenant and, without force, one cut over', async () => {
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`rewind-${ulid()}`));
    await runInDurableObject(directory, async (object, state) => {
      // The test namespace is untyped; the class it is bound to is the directory.
      const instance = object as unknown as ControlPlaneDO;
      const sql = state.storage.sql;
      const tenantId = ulid();
      insertOf(sql, 'tenants', { tenant_id: tenantId, slug: `r-${tenantId.toLowerCase()}`, name: 'R', status: 'active', created_at: NOW });
      const audits = () => sql.exec(`SELECT tenant_id, after FROM _substrat_admin_log WHERE action = 'rewindDirectoryObject'`).toArray();

      expect(await instance.rewindDirectoryObject(ulid(), { bookmark: 'bm' }, 'staff')).toEqual({ refused: expect.stringContaining('unknown tenant') });

      // The cut-over flag as the directory keeps it (`directory-cutover.ts`).
      sql.exec(`CREATE TABLE IF NOT EXISTS directory_mirror_cutover (
        tenant_id TEXT PRIMARY KEY, state TEXT NOT NULL CHECK (state IN ('on', 'draining', 'off')), since_version INTEGER NOT NULL,
        applied_seq INTEGER NOT NULL DEFAULT 0, verified_at TEXT, changed_at TEXT NOT NULL, changed_by TEXT NOT NULL,
        recorded_version INTEGER, tables TEXT)`);
      sql.exec(`INSERT INTO directory_mirror_cutover (tenant_id, state, since_version, changed_at, changed_by) VALUES (?, 'on', 1, ?, 'staff')`, tenantId, NOW);
      expect(await instance.rewindDirectoryObject(tenantId, { bookmark: 'bm' }, 'staff')).toEqual({ refused: expect.stringContaining('is cut over (on)') });
      // A time is held before anything runs, forced or not: no audit row for a rewind that cannot happen.
      expect(await instance.rewindDirectoryObject(tenantId, { at: new Date().toISOString(), force: true }, 'staff')).toEqual({ refused: expect.stringContaining('a rewind to a time is held') });
      expect(audits()).toEqual([]);

      // Off: audited, then the object judges it (this host has no point-in-time recovery, or no such bookmark).
      sql.exec(`UPDATE directory_mirror_cutover SET state = 'off' WHERE tenant_id = ?`, tenantId);
      const result = await instance.rewindDirectoryObject(tenantId, { bookmark: 'bm' }, 'staff');
      expect(result).toEqual({ refused: expect.stringMatching(/point-in-time recovery is not available|not a bookmark this object recorded/) });
      expect(audits()).toEqual([{ tenant_id: tenantId, after: JSON.stringify({ object: 'tenant', bookmark: 'bm', at: null, force: false }) }]);
    });
  });
});
