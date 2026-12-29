import { describe, it, expect } from 'vitest';
import { substratError, type DirectoryDump, type DirectoryDumpPage, type PlatformActorId, type ScopeDumpTable } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { backupDirectoryIfDue, parseDirectoryCopyByReference, referenceFaults } from '../src/directory-backup.js';
import { createR2DirectoryBackupStore } from '../src/r2-backups.js';
import type { DirectoryBackupStore } from '../src/backups.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * The scheduled directory backup (#40) — the cadence guard and the retention window.
 *
 * Driven against fakes, because the behaviour worth pinning is the SCHEDULE, not the
 * bytes: a quarter-hourly cron must take one copy a day (not ninety-six), a missed tick
 * must be caught up rather than skipped, a failed capture must never be the thing that
 * deletes the last good copy, and the window must actually bound the bucket.
 */

const ACTOR = 'act_1' as PlatformActorId;

/** The R2 directory store over a fake bucket, recording what the schedule holds and deletes. */
function fakeStore(bucketOpts?: Parameters<typeof fakeBucket>[1]) {
  const { bucket, objects } = fakeBucket(100, bucketOpts);
  const r2 = createR2DirectoryBackupStore(bucket);
  const deleted: string[] = [];
  const store: DirectoryBackupStore = {
    ...r2,
    delete: async (input) => {
      deleted.push(input.capturedAt);
      await r2.delete(input);
    },
  };
  const held = async () => (await r2.list()).map((b) => b.capturedAt).sort();
  return { store, objects, deleted, held };
}

const TENANTS: ScopeDumpTable = {
  name: 'tenants',
  ddl: 'CREATE TABLE tenants (tenant_id TEXT)',
  columns: ['tenant_id'],
  rows: [['t1']],
};

/** A `HostAdmin` that only knows how to export the whole directory. */
function fakeAdmin(clock: () => Date, onExport?: () => void): HostAdmin {
  return {
    exportDirectory: async (): Promise<DirectoryDump> => {
      onExport?.();
      return { capturedAt: clock().toISOString(), tables: [TENANTS] };
    },
  } as unknown as HostAdmin;
}

/**
 * A `HostAdmin` that exports in pages: `tenants` spread over the first two, `verticals` in the third.
 * `extra` decorates a page by its sequence number, and every call's options are kept in `calls`.
 */
function pagedAdmin(
  clock: () => Date,
  extra?: (seq: number) => Partial<DirectoryDumpPage>,
  calls: unknown[] = [],
): HostAdmin {
  const pages: ScopeDumpTable[][] = [
    [{ ...TENANTS, rows: [['t1'], ['t2']] }],
    [{ ...TENANTS, rows: [['t3']] }],
    [{ name: 'verticals', ddl: 'CREATE TABLE verticals (slug TEXT)', columns: ['slug'], rows: [['todo']] }],
  ];
  let capturedAt = '';
  return {
    exportDirectoryPage: async (_actor: PlatformActorId, cursor: string | null, opts?: unknown): Promise<DirectoryDumpPage> => {
      calls.push(opts);
      const seq = cursor === null ? 0 : Number(cursor);
      if (seq === 0) capturedAt = clock().toISOString();
      return { capturedAt, tables: pages[seq]!, next: seq + 1 < pages.length ? String(seq + 1) : null, ...extra?.(seq) };
    },
  } as unknown as HostAdmin;
}

describe('scheduled directory backup (#40)', () => {
  it('takes the first copy when the store is empty — a new deployment is covered at once', async () => {
    const { store, held } = fakeStore();
    const now = new Date('2026-08-06T00:00:00.000Z');
    const result = await backupDirectoryIfDue({
      admin: fakeAdmin(() => now),
      store,
      actor: ACTOR,
      now: () => now,
    });

    expect(result.taken?.capturedAt).toBe('2026-08-06T00:00:00.000Z');
    expect(result.skippedFor).toBeNull();
    expect(await held()).toEqual(['2026-08-06T00:00:00.000Z']);
  });

  it('skips inside the cadence window — a quarter-hourly cron takes ONE copy a day', async () => {
    const { store, held } = fakeStore();
    let exports = 0;
    // 96 passes across 24h, exactly what the deployed `*/15` cron does.
    for (let tick = 0; tick < 96; tick++) {
      const now = new Date(Date.UTC(2026, 7, 6, 0, 0, 0) + tick * 15 * 60_000);
      await backupDirectoryIfDue({
        admin: fakeAdmin(() => now, () => (exports += 1)),
        store,
        actor: ACTOR,
        now: () => now,
      });
    }
    // One capture, not ninety-six — and the directory was exported exactly once, so the
    // guard is refusing the WORK, not merely discarding its result.
    expect(exports).toBe(1);
    expect(await held()).toHaveLength(1);
  });

  it('takes the next copy once the window has elapsed', async () => {
    const { store, held } = fakeStore();
    const first = new Date('2026-08-06T00:00:00.000Z');
    await backupDirectoryIfDue({ admin: fakeAdmin(() => first), store, actor: ACTOR, now: () => first });

    const justInside = new Date('2026-08-06T23:59:00.000Z');
    const skipped = await backupDirectoryIfDue({
      admin: fakeAdmin(() => justInside),
      store,
      actor: ACTOR,
      now: () => justInside,
    });
    expect(skipped.taken).toBeNull();
    expect(skipped.skippedFor).toBe('2026-08-06T00:00:00.000Z');

    const due = new Date('2026-08-07T00:00:01.000Z');
    const taken = await backupDirectoryIfDue({
      admin: fakeAdmin(() => due),
      store,
      actor: ACTOR,
      now: () => due,
    });
    expect(taken.taken?.capturedAt).toBe('2026-08-07T00:00:01.000Z');
    expect(await held()).toHaveLength(2);
  });

  it('catches up a missed window rather than skipping the day — late, never never', async () => {
    const { store } = fakeStore();
    const first = new Date('2026-08-01T00:00:00.000Z');
    await backupDirectoryIfDue({ admin: fakeAdmin(() => first), store, actor: ACTOR, now: () => first });

    // The cron did not run for three days (a deploy, an outage). The next pass to
    // arrive takes a copy immediately — the schedule is derived from the newest stored
    // copy, so there is no missed slot to have forgotten.
    const late = new Date('2026-08-04T09:13:00.000Z');
    const result = await backupDirectoryIfDue({
      admin: fakeAdmin(() => late),
      store,
      actor: ACTOR,
      now: () => late,
    });
    expect(result.taken?.capturedAt).toBe('2026-08-04T09:13:00.000Z');
  });

  it('force ignores the cadence — the operator\'s pre-migration checkpoint', async () => {
    const { store, held } = fakeStore();
    const first = new Date('2026-08-06T00:00:00.000Z');
    await backupDirectoryIfDue({ admin: fakeAdmin(() => first), store, actor: ACTOR, now: () => first });

    const minutesLater = new Date('2026-08-06T00:05:00.000Z');
    const forced = await backupDirectoryIfDue({
      admin: fakeAdmin(() => minutesLater),
      store,
      actor: ACTOR,
      force: true,
      now: () => minutesLater,
    });
    expect(forced.taken?.capturedAt).toBe('2026-08-06T00:05:00.000Z');
    expect(await held()).toHaveLength(2);
  });

  it('prunes to the retention window, keeping the NEWEST copies', async () => {
    const { store, held, deleted } = fakeStore();
    // 35 daily passes against a window of 30.
    for (let day = 1; day <= 35; day++) {
      const now = new Date(Date.UTC(2026, 6, 1) + (day - 1) * 86_400_000);
      await backupDirectoryIfDue({
        admin: fakeAdmin(() => now),
        store,
        actor: ACTOR,
        retain: 30,
        now: () => now,
      });
    }
    const kept = await held();
    expect(kept).toHaveLength(30);
    // The oldest five are gone and the newest is kept — the window slides forward.
    expect(kept[0]).toBe('2026-07-06T00:00:00.000Z');
    expect(kept.at(-1)).toBe('2026-08-04T00:00:00.000Z');
    expect(deleted).toHaveLength(5);
  });

  it('never prunes when the capture failed — a broken backup cannot delete the last good one', async () => {
    const { store, held, deleted } = fakeStore();
    const first = new Date('2026-08-06T00:00:00.000Z');
    await backupDirectoryIfDue({ admin: fakeAdmin(() => first), store, actor: ACTOR, retain: 1, now: () => first });
    expect(await held()).toHaveLength(1);

    const broken = {
      exportDirectory: async () => {
        throw new Error('directory unreachable');
      },
    } as unknown as HostAdmin;
    const later = new Date('2026-08-07T00:00:00.000Z');
    await expect(
      backupDirectoryIfDue({ admin: broken, store, actor: ACTOR, retain: 1, now: () => later }),
    ).rejects.toThrow('directory unreachable');

    // The copy that existed before the failure is still there — prune runs only after a
    // successful put, so the worst case is a stale copy, never no copy.
    expect(await held()).toEqual(['2026-08-06T00:00:00.000Z']);
    expect(deleted).toEqual([]);
  });

  it('stores a paged copy as pages under a manifest and reads it back whole', async () => {
    const { store, objects } = fakeStore();
    // Pages no commit reached: one copy cut off two days ago, one still being written an hour ago.
    const abandoned = 'directory/2026-08-04T00:00:00.000Z/stage/0.json';
    const inFlight = 'directory/2026-08-05T23:00:00.000Z/stage/0.json';
    for (const key of [abandoned, inFlight]) objects.set(key, { key, body: '{"tables":[]}' });
    const now = new Date('2026-08-06T00:00:00.000Z');
    const result = await backupDirectoryIfDue({ admin: pagedAdmin(() => now), store, actor: ACTOR, now: () => now });

    expect(result.taken).toMatchObject({ capturedAt: '2026-08-06T00:00:00.000Z', tables: 2 });
    // The commit swept the abandoned copy's pages, and left the one a day has not passed on.
    expect(objects.has(abandoned)).toBe(false);
    expect(objects.delete(inFlight)).toBe(true);
    // Three pages and the manifest, all under the store's own prefix; only the manifest is listed.
    const keys = [...objects.keys()].filter((k) => k.startsWith('directory/'));
    expect(keys.filter((k) => k.startsWith('directory/2026-08-06T00:00:00.000Z/'))).toHaveLength(3);
    expect(await store.list()).toEqual([expect.objectContaining({ capturedAt: '2026-08-06T00:00:00.000Z', tables: 2 })]);
    // The restore source joins a table's fragments in page order.
    const dump = await store.get({ capturedAt: '2026-08-06T00:00:00.000Z' });
    expect(dump?.tables.map((t) => [t.name, t.rows])).toEqual([
      ['tenants', [['t1'], ['t2'], ['t3']]],
      ['verticals', [['todo']]],
    ]);

    // Pruning a copy takes its pages with it.
    await store.delete({ capturedAt: '2026-08-06T00:00:00.000Z' });
    expect([...objects.keys()].filter((k) => k.startsWith('directory/'))).toEqual([]);
  });

  it('asks for the by-reference mode on the first page, keeps its PITR bookmark, and returns a verify report (#3325)', async () => {
    const { store } = fakeStore();
    const now = new Date('2026-11-25T00:00:00.000Z');
    const check = {
      table: '_substrat_admin_log', kind: 'append-only' as const, snapshotRows: 6, missing: 0, changed: 1,
      changedColumns: { after: 1 }, extra: 0, ddlChanged: false,
    };
    const calls: unknown[] = [];
    const admin = pagedAdmin(() => now, (seq) => (seq === 0 ? { bookmark: 'bm-1' } : seq === 2 ? { referenceCheck: [check] } : {}), calls);
    const result = await backupDirectoryIfDue({ admin, store, actor: ACTOR, byReference: 'verify', now: () => now });

    expect(calls).toEqual([{ byReference: 'verify' }, undefined, undefined]);
    expect(result.taken).toMatchObject({ capturedAt: now.toISOString(), bookmark: 'bm-1' });
    expect(await store.list()).toEqual([expect.objectContaining({ capturedAt: now.toISOString(), bookmark: 'bm-1' })]);
    expect(result.referenceCheck).toEqual([check]);
    // An append-only table that would have differed is a fault; a log table's drift is not.
    expect(referenceFaults([check, { ...check, table: '_substrat_access_log', kind: 'log' }])).toEqual([check]);
  });

  it('reads the by-reference switch as off unless it says verify or on (#3325)', () => {
    expect([undefined, '', 'off', ' Verify ', 'on'].map((v) => parseDirectoryCopyByReference(v).mode)).toEqual([
      'off', 'off', 'off', 'verify', 'on',
    ]);
    expect(parseDirectoryCopyByReference('yes')).toMatchObject({ mode: 'off', invalid: expect.stringContaining('"yes"') });
  });

  it('keeps a committed copy when the sweep after its manifest fails', async () => {
    const { bucket } = fakeBucket(100);
    // The sweep is the one list with no delimiter; the store's own listing passes one.
    const flaky = {
      ...bucket,
      list: async (opts?: Parameters<typeof bucket.list>[0]) => {
        if (!opts?.delimiter) throw new Error('bucket unavailable');
        return bucket.list(opts);
      },
    };
    const store = createR2DirectoryBackupStore(flaky);
    const now = new Date('2026-08-06T00:00:00.000Z');
    const result = await backupDirectoryIfDue({ admin: pagedAdmin(() => now), store, actor: ACTOR, now: () => now });

    expect(result.taken).toMatchObject({ capturedAt: '2026-08-06T00:00:00.000Z' });
    expect((await store.get({ capturedAt: '2026-08-06T00:00:00.000Z' }))?.tables).toHaveLength(2);
  });

  it('leaves no listed copy and no pages when a page cannot be stored', async () => {
    const { store, objects, held } = fakeStore({ failOn: (key) => key.endsWith('/1.json') });
    const now = new Date('2026-08-06T00:00:00.000Z');
    await expect(backupDirectoryIfDue({ admin: pagedAdmin(() => now), store, actor: ACTOR, now: () => now })).rejects.toThrow(
      'bucket unavailable',
    );
    expect(await held()).toEqual([]);
    expect([...objects.keys()].filter((k) => k.startsWith('directory/'))).toEqual([]);
  });

  it('still reads a copy written whole, before copies were paged', async () => {
    const { store, objects } = fakeStore();
    const capturedAt = '2026-08-01T00:00:00.000Z';
    objects.set(`directory/${capturedAt}.json`, {
      key: `directory/${capturedAt}.json`,
      body: JSON.stringify({ capturedAt, tables: [TENANTS] }),
      customMetadata: { capturedAt, tables: '1' },
    });
    expect(await store.list()).toEqual([expect.objectContaining({ capturedAt, tables: 1 })]);
    expect(await store.get({ capturedAt })).toEqual({ capturedAt, tables: [TENANTS] });
  });

  it('hands a copy out a page at a time for a paged restore (#3494), and fails at the page that is missing', async () => {
    const { store, objects } = fakeStore();
    const now = new Date('2026-08-06T00:00:00.000Z');
    await backupDirectoryIfDue({ admin: pagedAdmin(() => now), store, actor: ACTOR, now: () => now });
    const capturedAt = now.toISOString();
    const read: ScopeDumpTable[][] = [];
    for await (const page of (await store.pages!({ capturedAt }))!) read.push(page);
    // As stored: `tenants` spans two pages, and nothing is joined.
    expect(read.map((p) => p.map((t) => [t.name, t.rows]))).toEqual([
      [['tenants', [['t1'], ['t2']]]],
      [['tenants', [['t3']]]],
      [['verticals', [['todo']]]],
    ]);
    expect(await store.pages!({ capturedAt: '2020-01-01T00:00:00.000Z' })).toBeNull();

    objects.delete([...objects.keys()].find((k) => k.startsWith(`directory/${capturedAt}/`) && k.endsWith('/1.json'))!);
    const pages = (await store.pages!({ capturedAt }))!;
    const seen: string[] = [];
    await expect(async () => {
      for await (const page of pages) seen.push(...page.map((t) => t.name));
    }).rejects.toThrow(`directory backup ${capturedAt} is missing page 1`);
    // Page 0 was read before the missing one was reached; a restore staging it never commits.
    expect(seen).toEqual(['tenants']);
  });

  it('waits a failed copy out instead of trying again every pass', async () => {
    const { store } = fakeStore();
    let exports = 0;
    const broken = {
      exportDirectory: async () => {
        exports += 1;
        throw new Error("Durable Object's isolate exceeded its memory limit and was reset.");
      },
    } as unknown as HostAdmin;
    // A day of the deployed `*/15` cron against a directory that cannot be copied.
    for (let tick = 0; tick < 96; tick++) {
      const now = new Date(Date.UTC(2026, 7, 6) + tick * 15 * 60_000);
      await backupDirectoryIfDue({ admin: broken, store, actor: ACTOR, now: () => now }).catch(() => undefined);
    }
    // Every six hours, not ninety-six times.
    expect(exports).toBe(4);

    const now = new Date(Date.UTC(2026, 7, 6, 23, 50));
    const waiting = await backupDirectoryIfDue({ admin: fakeAdmin(() => now), store, actor: ACTOR, now: () => now });
    expect(waiting).toMatchObject({ taken: null, waitingOutAttempt: '2026-08-06T18:00:00.000Z' });
    // The operator's "back up now" does not wait.
    const forced = await backupDirectoryIfDue({ admin: fakeAdmin(() => now), store, actor: ACTOR, force: true, now: () => now });
    expect(forced.taken?.capturedAt).toBe(now.toISOString());
  });

  it('pauses a copy at its budget and resumes it next pass into the copy an unbudgeted pass takes (#3422)', async () => {
    const { store, objects } = fakeStore();
    // Every reading of the clock is a minute later, so a budget of one minute holds one page.
    let minutes = 0;
    const clock = () => new Date(Date.UTC(2026, 10, 25, 12) + minutes++ * 60_000);
    const cursors: unknown[] = [];
    const admin = pagedAdmin(clock);
    const exportPage = admin.exportDirectoryPage!.bind(admin);
    admin.exportDirectoryPage = (actor, cursor, opts) => (cursors.push(cursor), exportPage(actor, cursor, opts));
    const pass = () => backupDirectoryIfDue({ admin, store, actor: ACTOR, budgetMs: 60_000, now: clock });

    const first = await pass();
    expect(first).toMatchObject({ taken: null, waitingOutAttempt: null, paused: { entries: 1 } });
    expect(await store.list()).toEqual([]);
    expect(await pass()).toMatchObject({ taken: null, resumed: true, paused: { entries: 2 } });
    const last = await pass();
    expect(last).toMatchObject({ resumed: true, taken: { capturedAt: first.paused!.capturedAt, tables: 2 } });
    // Each page read once, in order, from the one snapshot.
    expect(cursors).toEqual([null, '1', '2']);
    expect((await store.get({ capturedAt: first.paused!.capturedAt }))?.tables.map((t) => [t.name, t.rows])).toEqual([
      ['tenants', [['t1'], ['t2'], ['t3']]],
      ['verticals', [['todo']]],
    ]);
    expect([...objects.keys()].filter((k) => k.startsWith('directory/') && k.endsWith('/0.json'))).toHaveLength(1);
  });

  it('reports a resumed copy as cut off only when it did not finish (#3460)', async () => {
    // Paused in one pass, resumed in the next, and that pass's outcome judged by a pass a day on.
    const resumedThen = async (outcome: 'commit' | 'cut off' | 'throw') => {
      const { store: r2 } = fakeStore();
      // A pass cut off at its wall limit writes nothing after the note it made on resuming.
      let dead = false;
      const store: DirectoryBackupStore = { ...r2, markAttempt: async (a) => (dead ? undefined : r2.markAttempt(a)) };
      let at = Date.UTC(2026, 10, 27, 13, 45);
      const clock = () => new Date((at += 60_000));
      const admin = pagedAdmin(clock);
      const exportPage = admin.exportDirectoryPage!.bind(admin);
      const paused = await backupDirectoryIfDue({ admin, store, actor: ACTOR, budgetMs: 60_000, now: clock });
      at += 15 * 60_000;
      if (outcome === 'commit') {
        expect(await backupDirectoryIfDue({ admin, store, actor: ACTOR, now: clock })).toMatchObject({
          resumed: true, taken: { capturedAt: paused.paused!.capturedAt },
        });
      } else {
        admin.exportDirectoryPage = async () => {
          dead = outcome === 'cut off';
          throw new Error('SQLITE_NOMEM');
        };
        await expect(backupDirectoryIfDue({ admin, store, actor: ACTOR, now: clock })).rejects.toThrow('SQLITE_NOMEM');
        admin.exportDirectoryPage = exportPage;
        dead = false;
      }
      at += 24 * 3_600_000;
      return backupDirectoryIfDue({ admin, store, actor: ACTOR, now: clock });
    };
    expect((await resumedThen('commit')).unfinishedAttempt).toBeUndefined();
    // A thrown copy was reported where it threw; only the cut-off one is reported here.
    expect((await resumedThen('throw')).unfinishedAttempt).toBeUndefined();
    expect((await resumedThen('cut off')).unfinishedAttempt).toEqual(expect.any(String));
  });

  it('starts again when the host no longer holds a paused copy, and drops its pages (#3422)', async () => {
    const { store, objects } = fakeStore();
    let minutes = 0;
    const clock = () => new Date(Date.UTC(2026, 10, 25, 12) + minutes++ * 60_000);
    const admin = pagedAdmin(clock);
    const paused = await backupDirectoryIfDue({ admin, store, actor: ACTOR, budgetMs: 60_000, now: clock });
    const exportPage = admin.exportDirectoryPage!.bind(admin);
    // A later copy replaced the host's snapshot: the paused cursor is refused, a new copy is not.
    let refused = false;
    admin.exportDirectoryPage = async (actor, cursor, opts) => {
      if (cursor === '1' && !refused) {
        refused = true;
        throw substratError('conflict', 'this directory copy is gone');
      }
      return exportPage(actor, cursor, opts);
    };
    const next = await backupDirectoryIfDue({ admin, store, actor: ACTOR, now: clock });
    expect(next.resumed).toBeUndefined();
    expect(next.taken?.capturedAt).not.toBe(paused.paused!.capturedAt);
    expect([...objects.keys()].filter((k) => k.startsWith(`directory/${paused.paused!.capturedAt}/`))).toEqual([]);
  });

  it('reports a copy whose pass was cut off when the next copy starts, and a thrown one only where it threw (#3422)', async () => {
    const { store } = fakeStore();
    const t0 = new Date('2026-11-25T12:00:00.000Z');
    // A pass killed at its wall limit leaves only the attempt it noted.
    await store.markAttempt({ attemptedAt: t0.toISOString() });
    // The production failure: the first page, which takes the snapshot, throws.
    const broken = {
      exportDirectoryPage: async () => {
        throw new Error('SQLITE_NOMEM');
      },
    } as unknown as HostAdmin;
    const sixHoursOn = new Date(t0.getTime() + 6 * 3_600_000);
    await expect(backupDirectoryIfDue({ admin: broken, store, actor: ACTOR, now: () => sixHoursOn })).rejects.toThrow('SQLITE_NOMEM');
    // The copy that threw was reported by its caller; the copy after it reports nothing more.
    const twelveHoursOn = new Date(t0.getTime() + 12 * 3_600_000);
    const after = await backupDirectoryIfDue({ admin: fakeAdmin(() => twelveHoursOn), store, actor: ACTOR, now: () => twelveHoursOn });
    expect(after.taken).not.toBeNull();
    expect(after.unfinishedAttempt).toBeUndefined();

    const { store: other } = fakeStore();
    await other.markAttempt({ attemptedAt: t0.toISOString() });
    const found = await backupDirectoryIfDue({ admin: fakeAdmin(() => sixHoursOn), store: other, actor: ACTOR, now: () => sixHoursOn });
    expect(found).toMatchObject({ unfinishedAttempt: t0.toISOString(), taken: { capturedAt: sixHoursOn.toISOString() } });
  });
});

describe('what a copy by reference holds of the tables it refers to (#3389)', () => {
  const NOW = new Date('2026-12-27T00:00:00.000Z');
  const reference = (rows: number, kind: 'append-only' | 'log' = 'append-only') => (seq: number): Partial<DirectoryDumpPage> =>
    seq === 0 ? { referenceTables: [{ table: 'tenants', kind, rows }] } : {};
  /** `tenants` as a log table of `rows` at the start, `remaining` of them still there when page 1 read it to its end. */
  const log = (rows: number, remaining: number) => (seq: number): Partial<DirectoryDumpPage> =>
    seq === 1 ? { referenceRemaining: [{ table: 'tenants', rows: remaining }] } : reference(rows, 'log')(seq);

  it('a whole copy carries its verdict, listed beside it, and a copy that read nothing by reference carries none', async () => {
    const { store } = fakeStore();
    const result = await backupDirectoryIfDue({ admin: pagedAdmin(() => NOW, reference(3)), store, actor: ACTOR, byReference: 'on', now: () => NOW });
    const verdict = { tables: [{ table: 'tenants', kind: 'append-only', expected: 3, read: 3 }], whole: true, problems: [] };
    expect(result.taken?.reference).toEqual(verdict);
    expect((await store.list())[0]!.reference).toEqual(verdict);

    const plain = fakeStore();
    const off = await backupDirectoryIfDue({ admin: pagedAdmin(() => NOW), store: plain.store, actor: ACTOR, now: () => NOW });
    expect(off.taken?.reference).toBeUndefined();
  });

  it('a missing referred part is not stored as a whole copy', async () => {
    const lost = fakeStore();
    await expect(
      backupDirectoryIfDue({ admin: pagedAdmin(() => NOW, reference(4)), store: lost.store, actor: ACTOR, byReference: 'on', now: () => NOW }),
    ).rejects.toThrow(/tenants lost 1 row\(s\)/);
    expect(await lost.held()).toEqual([]);
  });

  // The pages carry three rows of `tenants`.
  it.each([
    ['rows left before they were read', 5, 3, 2],
    ['rows left after they were read too', 5, 1, 4],
    ['a prune took nearly all of a large table', 1_000_000, 2, 999_998],
  ])('stores a copy whose log table was pruned while it was read, with how many left: %s', async (_name, rows, remaining, left) => {
    const { store } = fakeStore();
    const result = await backupDirectoryIfDue({ admin: pagedAdmin(() => NOW, log(rows, remaining)), store, actor: ACTOR, byReference: 'on', now: () => NOW });
    const verdict = { whole: true, problems: [], tables: [{ table: 'tenants', kind: 'log', expected: rows, read: 3, left }] };
    expect(result.taken?.reference).toEqual(verdict);
    expect((await store.list())[0]!.reference).toEqual(verdict);
  });

  it('refuses a copy that skipped a page of a log table, keeps the copy before it, and takes a new one within hours', async () => {
    const { store, held } = fakeStore();
    const run = (admin: HostAdmin, at: Date) => backupDirectoryIfDue({ admin, store, actor: ACTOR, byReference: 'on', now: () => at });
    const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
    await run(pagedAdmin(() => NOW, log(3, 3)), NOW);
    const before = await held();

    // A row left meanwhile (4 at the start, 3 at the end), so fewer rows than at the start is not itself the fault.
    const skipping = pagedAdmin(() => hours(24), log(4, 3));
    const page = skipping.exportDirectoryPage!.bind(skipping);
    skipping.exportDirectoryPage = async (actor, cursor, opts) => {
      const p = await page(actor, cursor, opts);
      return cursor === '1' ? { ...p, tables: p.tables.map((t) => ({ ...t, rows: [] })) } : p;
    };
    await expect(run(skipping, hours(24))).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining('tenants lacks 1 row(s)') });
    expect(await held()).toEqual(before);

    expect(await run(pagedAdmin(() => hours(25), log(3, 3)), hours(25))).toMatchObject({ taken: null, waitingOutAttempt: hours(24).toISOString() });
    expect((await run(pagedAdmin(() => hours(30), log(3, 3)), hours(30))).taken?.reference?.whole).toBe(true);
    expect(await held()).toHaveLength(2);
  });

  it('refuses a copy whose log table nobody counted at its end', async () => {
    const { store, held } = fakeStore();
    await expect(
      backupDirectoryIfDue({ admin: pagedAdmin(() => NOW, reference(3, 'log')), store, actor: ACTOR, byReference: 'on', now: () => NOW }),
    ).rejects.toThrow(/tenants was not counted/);
    expect(await held()).toEqual([]);
  });

  it('keeps counting across a pause, so a copy resumed in a later pass is judged on all its pages', async () => {
    const { store } = fakeStore();
    let clock = NOW;
    const admin = pagedAdmin(() => clock, log(5, 3));
    // Paused after each of the first two pages: the second read the table to its end and counted it.
    for (let pass = 0; pass < 2; pass++) {
      expect((await backupDirectoryIfDue({ admin, store, actor: ACTOR, byReference: 'on', budgetMs: 0, now: () => clock })).paused).toBeDefined();
      clock = new Date(clock.getTime() + 60_000);
    }
    const done = await backupDirectoryIfDue({ admin, store, actor: ACTOR, byReference: 'on', budgetMs: 1e9, now: () => clock });
    expect(done.resumed).toBe(true);
    expect(done.taken?.reference).toEqual({ tables: [{ table: 'tenants', kind: 'log', expected: 5, read: 3, left: 2 }], whole: true, problems: [] });
  });
});

describe('a copy measures itself while it is written', () => {
  const NOW = new Date('2026-12-27T00:00:00.000Z');
  const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
  /** What the paged admin's three pages hold, table by table: tenants over pages 0 and 1, verticals on page 2. */
  const EXPECTED = [
    { table: 'tenants', rows: 3, bytes: bytes({ ...TENANTS, rows: [['t1'], ['t2']] }) + bytes({ ...TENANTS, rows: [['t3']] }) },
    { table: 'verticals', rows: 1, bytes: bytes({ name: 'verticals', ddl: 'CREATE TABLE verticals (slug TEXT)', columns: ['slug'], rows: [['todo']] }) },
  ];

  it('counts each table\'s rows and stored bytes over its pages into the manifest, and stores the same page text as before', async () => {
    const { store, objects } = fakeStore();
    const result = await backupDirectoryIfDue({ admin: pagedAdmin(() => NOW), store, actor: ACTOR, now: () => NOW });
    const capturedAt = result.taken!.capturedAt;
    expect(await store.tableSizes!({ capturedAt })).toEqual(EXPECTED);
    // The page is the text `JSON.stringify({ tables })` wrote, and the copy's size still counts it exactly.
    const pages = [...objects.values()].filter((o) => o.key.startsWith(`directory/${capturedAt}/`));
    for (const page of pages) expect(page.body).toBe(JSON.stringify(JSON.parse(page.body as string)));
    const manifest = objects.get(`directory/${capturedAt}.json`)!.body as string;
    const pageBytes = pages.reduce((n, p) => n + new TextEncoder().encode(p.body as string).length, 0);
    expect(result.taken!.size).toBe(new TextEncoder().encode(manifest).length + pageBytes);
  });

  it('goes on counting across pauses: a copy taken over three passes measures what one pass does', async () => {
    const { store, objects } = fakeStore();
    let minutes = 0;
    const clock = () => new Date(Date.UTC(2026, 11, 27, 12) + minutes++ * 60_000);
    const pass = () => backupDirectoryIfDue({ admin: pagedAdmin(clock), store, actor: ACTOR, budgetMs: 60_000, now: clock });
    await pass();
    // The pause note carries the sizes so far: one entry a table, never one a page.
    const note = JSON.parse(objects.get('directory-attempt.json')!.body as string) as { paused: { tableSizes: unknown } };
    expect(note.paused.tableSizes).toEqual([{ table: 'tenants', rows: 2, bytes: bytes({ ...TENANTS, rows: [['t1'], ['t2']] }) }]);
    await pass();
    const last = await pass();
    expect(await store.tableSizes!({ capturedAt: last.taken!.capturedAt })).toEqual(EXPECTED);
  });

  it('a copy resumed from a pause that carried no sizes is stored without them, and so is read an older copy', async () => {
    const { store, objects } = fakeStore();
    let minutes = 0;
    const clock = () => new Date(Date.UTC(2026, 11, 27, 12) + minutes++ * 60_000);
    const pass = () => backupDirectoryIfDue({ admin: pagedAdmin(clock), store, actor: ACTOR, budgetMs: 60_000, now: clock });
    await pass();
    // As the code before sizes wrote it.
    const attempt = objects.get('directory-attempt.json')!;
    const note = JSON.parse(attempt.body as string) as { paused: { tableSizes?: unknown } };
    delete note.paused.tableSizes;
    objects.set('directory-attempt.json', { ...attempt, body: JSON.stringify(note) });
    await pass();
    const last = await pass();
    expect(last.taken).toBeTruthy();
    expect(await store.tableSizes!({ capturedAt: last.taken!.capturedAt })).toBeNull();
    expect(await store.tableSizes!({ capturedAt: '2026-01-01T00:00:00.000Z' })).toBeNull();
  });
});
