import { describe, it, expect } from 'vitest';
import { platformActorId, type AccessLogEntry, type ScopeDump } from '@substrat-run/contracts';
import {
  createR2AccessLogSink,
  createR2EventSink,
  createR2BackupStore,
  pruneAccessLogBatches,
  pruneEndedScopeBackups,
  pruneScopeBackups,
} from '../src/r2-backups.js';
import type { ScopeBackupStore } from '../src/backups.js';
import { fakeBucket } from './fake-r2-bucket.js';

/**
 * The R2 half of the scope-backup seam (#493). Driven against a fake bucket rather than
 * live R2: what is worth pinning here is the store's own logic — the key scheme a scope's
 * copies are listed by, the paginated walk, and the metadata a listing answers from
 * without fetching megabytes of dump.
 */

/** Store a whole dump as a backup of one entry, as a backup of a scope that fits one page lands. */
async function putDump(store: ScopeBackupStore, vertical: string | null, dump: ScopeDump) {
  const { tables, ...header } = dump;
  const writer = store.begin({ vertical, header });
  await writer.put('stage', 0, { kind: 'page', tables });
  return writer.commit({ stageId: 'stage', entries: 1, tables: tables.length, storeEntries: [] });
}

const dumpAt = (capturedAt: string, tenantId = 'ten1', scopeId = 'sc1'): ScopeDump => ({
  tenantId,
  scopeId,
  capturedAt,
  stores: [],
  tables: [
    {
      name: 'customers',
      ddl: 'CREATE TABLE customers (id TEXT, email TEXT)',
      columns: ['id', 'email'],
      rows: [['c1', 'anna@example.com']],
    },
  ],
});

describe('r2 scope-backup store (#493)', () => {
  it('names the text indexes a copy leaves out in the record, the listing and the manifest, and names none when it leaves none', async () => {
    const { bucket } = fakeBucket();
    const store = createR2BackupStore(bucket);
    const left = { name: 'app_idx', contentTable: 'app_src', error: 'no such table: main.app_src' };
    const taken = await putDump(store, null, { ...dumpAt('2026-08-06T10:00:00.000Z'), unreadableIndexes: [left] });
    await putDump(store, null, dumpAt('2026-08-06T11:00:00.000Z'));
    expect(taken.unreadableIndexes).toEqual(['app_idx']);
    const listed = await store.list({ tenantId: 'ten1', scopeId: 'sc1' });
    expect(listed.map((b) => b.unreadableIndexes)).toEqual([undefined, ['app_idx']]);
    const held = await store.get({ tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-08-06T10:00:00.000Z' });
    expect(held?.header.unreadableIndexes).toEqual([left]);
  });

  it('writes nothing of a copy holding a value that was lost before it got here', async () => {
    const { bucket, objects } = fakeBucket();
    const dump = dumpAt('2026-08-06T10:00:00.000Z');
    const lost = { ...dump, tables: [{ ...dump.tables[0]!, rows: [['c1', {}]] }] };
    await expect(putDump(createR2BackupStore(bucket), null, lost)).rejects.toThrow('table "customers", column "email" was read as a value no database column can hold');
    expect([...objects.keys()]).toEqual([]);
  });

  it('stores a backup as entries under a manifest written last, and reads each entry back (#2839)', async () => {
    const { bucket, objects } = fakeBucket();
    const store = createR2BackupStore(bucket);
    const at = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-08-06T10:00:00.000Z' };
    const { tables: [customers], ...header } = dumpAt(at.capturedAt);
    const writer = store.begin({ vertical: 'demo-vert', header });
    await writer.put('s1', 0, { kind: 'page', tables: [customers!] });
    await writer.put('s1', 1, { kind: 'changes', tables: [{ ...customers!, rows: [['c2', 'bo@example.com']], rowids: [2], deleted: [] }] });

    // Until the manifest lands there is no backup: nothing lists, nothing reads.
    expect(await store.list({ tenantId: 'ten1', scopeId: 'sc1' })).toEqual([]);
    expect(await store.get(at)).toBeNull();

    const meta = await writer.commit({ stageId: 's1', entries: 2, tables: 1, storeEntries: [] });
    expect([...objects.keys()].sort()).toEqual([
      'scopes/ten1/sc1/2026-08-06T10:00:00.000Z.json',
      'scopes/ten1/sc1/2026-08-06T10:00:00.000Z/s1/0.json',
      'scopes/ten1/sc1/2026-08-06T10:00:00.000Z/s1/1.json',
    ]);
    // One backup listed, sized as everything it holds, its entries never listed as copies.
    const listed = await store.list({ tenantId: 'ten1', scopeId: 'sc1' });
    expect(listed).toEqual([{ ...at, vertical: 'demo-vert', size: meta.size, tables: 1 }]);
    expect(meta.size).toBe([...objects.values()].reduce((n, o) => n + o.body.length, 0));

    const held = (await store.get(at))!;
    expect(held).toMatchObject({ header, entries: 2 });
    // Full fidelity, in order: a backup that cannot restore the real values is not a backup.
    expect((await held.entry(0)).tables[0]!.rows).toEqual([['c1', 'anna@example.com']]);
    expect(await held.entry(1)).toMatchObject({ kind: 'changes', tables: [{ rows: [['c2', 'bo@example.com']] }] });
  });

  it('lists a scope’s copies newest-first, walking every page, and never leaks another scope’s', async () => {
    // Page size 2 against 3 copies: the cursor walk must run, or the oldest goes missing
    // exactly when an operator is looking for the last good copy.
    const { bucket } = fakeBucket(2);
    const store = createR2BackupStore(bucket);
    for (const at of ['2026-08-01T00:00:00.000Z', '2026-08-03T00:00:00.000Z', '2026-08-02T00:00:00.000Z']) {
      await putDump(store, 'demo-vert', dumpAt(at));
    }
    // A different scope under the same tenant, and a same-id scope under another tenant —
    // both must stay out of the listing (the prefix is the isolation).
    await putDump(store, 'demo-vert', dumpAt('2026-08-04T00:00:00.000Z', 'ten1', 'sc2'));
    await putDump(store, 'demo-vert', dumpAt('2026-08-05T00:00:00.000Z', 'ten2', 'sc1'));

    const listed = await store.list({ tenantId: 'ten1', scopeId: 'sc1' });
    expect(listed.map((b) => b.capturedAt)).toEqual([
      '2026-08-03T00:00:00.000Z',
      '2026-08-02T00:00:00.000Z',
      '2026-08-01T00:00:00.000Z',
    ]);
    expect(listed.every((b) => b.tables === 1 && b.vertical === 'demo-vert')).toBe(true);
  });

  it('still lists an object written without custom metadata — the key is the fallback address', async () => {
    const { bucket } = fakeBucket();
    // A manual upload, or an object from before the metadata existed. It must not vanish
    // from the listing: a backup an operator cannot SEE is one they will not rely on.
    await bucket.put('scopes/ten1/sc1/2026-07-01T00:00:00.000Z.json', JSON.stringify(dumpAt('2026-07-01T00:00:00.000Z')));
    const store = createR2BackupStore(bucket);

    const listed = await store.list({ tenantId: 'ten1', scopeId: 'sc1' });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ capturedAt: '2026-07-01T00:00:00.000Z', vertical: null, tables: 0 });
    // And it restores: a whole dump from before #2839 reads as a backup of one entry, its tables.
    const at = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-07-01T00:00:00.000Z' };
    const held = (await store.get(at))!;
    expect(held).toMatchObject({ entries: 1, header: { scopeId: 'sc1' } });
    expect(await held.entry(0)).toEqual({ kind: 'page', tables: dumpAt(at.capturedAt).tables });
  });

  it('returns null for a copy that is not held, and throws on one that is not a dump', async () => {
    const { bucket } = fakeBucket();
    const store = createR2BackupStore(bucket);
    expect(await store.get({ tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-01-01T00:00:00.000Z' })).toBeNull();

    // A corrupted object fails HERE, loudly, rather than at the restore that trusted it.
    await bucket.put('scopes/ten1/sc1/2026-01-02T00:00:00.000Z.json', JSON.stringify({ nope: true }));
    await expect(
      store.get({ tenantId: 'ten1', scopeId: 'sc1', capturedAt: '2026-01-02T00:00:00.000Z' }),
    ).rejects.toThrow();
  });
});

/**
 * The R2 half of the access-log sink (K-24, control-plane.md §4.4) — the Tier 2 that
 * makes the log's retention window closable. What is worth pinning is the line format
 * (a truncated object must still parse up to its last newline), the self-describing key,
 * and the refusal to claim a write that never happened.
 */
describe("a copy of a plugin's data, filed under the scope it is inside (D-84)", () => {
  const NOW = () => new Date('2026-08-08T00:00:00.000Z');
  const home = { tenantId: 'ten1', scopeId: 'sc1' };
  const ended = '2026-08-07T00:00:00.000Z';
  const later = '2026-09-07T00:00:00.000Z';
  const day = (d: string) => `2026-07-${d}T00:00:00.000Z`;
  const keep = async (store: ScopeBackupStore, capturedAt: string, plugin: string, expiresAt?: string) => {
    const { tables, ...header } = dumpAt(capturedAt, 'ten1', 'plugin-scope');
    const writer = store.begin({ vertical: 'todo', header, inside: { home: 'sc1', plugin, version: '1.0.0' }, readBack: true, ...(expiresAt ? { expiresAt } : {}) });
    await writer.put('s', 0, { kind: 'page', tables });
    return writer.commit({ stageId: 's', entries: 1, tables: 1, storeEntries: [] });
  };

  it("is listed and read only when asked for that plugin, and counts as the home's", async () => {
    const { bucket } = fakeBucket(1);
    const store = createR2BackupStore(bucket, { now: NOW });
    const taken = await keep(store, day('01'), '@acme/notes@0', later);
    expect(taken).toMatchObject({ scopeId: 'plugin-scope', inside: { home: 'sc1', plugin: '@acme/notes@0', version: '1.0.0' }, expiresAt: later });
    expect(await store.list({ ...home, inside: '@acme/notes@0' })).toEqual([taken]);
    expect(await store.get({ ...home, inside: '@acme/notes@0', capturedAt: day('01') })).toMatchObject({ header: { scopeId: 'plugin-scope' }, inside: taken.inside });
    for (const other of [{}, { inside: 'notes@1' }]) {
      expect(await store.list({ ...home, ...other })).toEqual([]);
      expect(await store.get({ ...home, ...other, capturedAt: day('01') })).toBeNull();
    }
    expect(await store.holds(home)).toBe(true);
  });

  it('is not read where it says it is of another plugin, or of none', async () => {
    const { bucket, objects } = fakeBucket();
    const store = createR2BackupStore(bucket, { now: NOW });
    await keep(store, day('01'), 'notes@0');
    await putDump(store, null, dumpAt(day('01')));
    const [own, plugins] = [`scopes/ten1/sc1/${day('01')}.json`, `scopes/ten1/sc1/inside/notes%400/${day('01')}.json`];
    const [asOwn, asPlugins] = await Promise.all([own, plugins].map(async (key) => (await bucket.get(key))!.text()));
    await bucket.put(own, asPlugins!);
    await bucket.put(plugins, asOwn!);
    expect(objects.size).toBe(4);
    await expect(store.get({ ...home, capturedAt: day('01') })).rejects.toThrow("says it is of 'notes@0' inside sc1");
    await expect(store.get({ ...home, inside: 'notes@0', capturedAt: day('01') })).rejects.toThrow('says it is of no plugin');
  });

  it("goes at its own end, by age, and with the home's, each whole and no other", async () => {
    const { bucket, objects } = fakeBucket(1);
    const store = createR2BackupStore(bucket, { now: NOW });
    const left = async () => (await store.list({ ...home, inside: 'notes@0' })).map((b) => b.capturedAt);
    await keep(store, day('01'), 'notes@0', ended);
    await keep(store, day('02'), 'notes@0', later);
    expect(await pruneEndedScopeBackups(bucket, { now: NOW })).toBe(1);
    expect(await left()).toEqual([day('02')]);

    await keep(store, day('30'), 'notes@0');
    expect(await pruneScopeBackups(bucket, { olderThanDays: 30, now: NOW }), 'its manifest and its entry').toBe(2);
    expect(await left()).toEqual([day('30')]);

    await store.endAll({ ...home, expiresAt: ended });
    // One taken after the home's deletion was taken back is not among them.
    await keep(store, day('31'), 'notes@0');
    await pruneEndedScopeBackups(bucket, { now: NOW });
    expect(await left()).toEqual([day('31')]);
    expect([...objects.keys()].filter((k) => k.startsWith('scopes/'))).toHaveLength(2);
  });
});

describe('r2 access-log sink (K-24)', () => {
  // Hand-built ULIDs: 26 chars of Crockford base32 (no I/L/O/U), ordered by their tail
  // so the batch below is chronological the way a real drain's read would be.
  const ulidLike = (tail: string): string => `01J${'0'.repeat(23 - tail.length)}${tail}`;
  const actor = platformActorId.parse(ulidLike('ACTR'));

  const entry = (id: string, at: string): AccessLogEntry => ({
    id,
    actor,
    method: 'listTenants',
    tenantId: null,
    scopeId: null,
    params: null,
    resultCount: 3,
    drainedAt: null,
    at,
  });

  it('partitions events by tenant, scope and the day they HAPPENED (#1334)', async () => {
    const { bucket, objects } = fakeBucket();
    const sink = createR2EventSink(bucket);
    const scope = { tenantId: 'T1', scopeId: 'S1' } as never;
    const ev = (id: string, occurredAt: string) =>
      ({ id, type: 'thing.happened', occurredAt, operation: 'mod/op', version: null }) as never;

    // A batch that crosses midnight is SPLIT: each event files under the UTC day it
    // occurred, so a `day=` partition never holds another day's events — which is
    // what a period query reads it to mean.
    const batch = [ev(ulidLike('1'), '2026-08-01T23:30:00.000Z'), ev(ulidLike('2'), '2026-08-02T00:10:00.000Z')];
    await sink.ship(scope, batch);

    const first = `events/tenant=T1/scope=S1/day=2026-08-01/${ulidLike('1')}.ndjson`;
    const second = `events/tenant=T1/scope=S1/day=2026-08-02/${ulidLike('2')}.ndjson`;
    expect([...objects.keys()].sort()).toEqual([first, second].sort());
    for (const key of [first, second]) {
      const stored = objects.get(key)!;
      expect(stored.body.endsWith('\n')).toBe(true);
      expect(stored.body.trimEnd().split('\n')).toHaveLength(1);
      expect(stored.customMetadata).toMatchObject({ tenantId: 'T1', scopeId: 'S1', rows: '1' });
    }
  });

  it('a resend after a failed mark overwrites rather than overlapping (#1334)', async () => {
    // The drain ships before it stamps, so a failed mark resends from the SAME
    // first event — but with a different last one, once new events have landed or
    // the budget moved. A range-keyed object would leave both versions in the
    // bucket, overlapping, and a prefix scan would count the shared events twice.
    const { bucket, objects } = fakeBucket();
    const sink = createR2EventSink(bucket);
    const scope = { tenantId: 'T1', scopeId: 'S1' } as never;
    const ev = (id: string) =>
      ({ id, type: 't', occurredAt: '2026-08-01T00:00:00.000Z', operation: null, version: null }) as never;

    const a = await sink.ship(scope, [ev(ulidLike('1')), ev(ulidLike('2'))]);
    // The resend covers the same events plus two that arrived meanwhile.
    const b = await sink.ship(scope, [ev(ulidLike('1')), ev(ulidLike('2')), ev(ulidLike('3')), ev(ulidLike('4'))]);

    expect(b.ref).toBe(a.ref);
    expect(objects.size).toBe(1);
    // The superseding write holds everything; nothing is stranded in a sibling.
    expect(objects.get(b.ref)!.body.trimEnd().split('\n')).toHaveLength(4);
  });

  it('overwrites its own object when a batch is replayed, rather than duplicating it', async () => {
    // The drain is at-least-once by design — ship, then stamp — so a crash between
    // the two replays the batch. Keying by the group's FIRST event id is where that
    // stops being visible: the same events land on the same object. (The harder
    // case, a resend whose tail has grown, is the test below.)
    const { bucket, objects } = fakeBucket();
    const sink = createR2EventSink(bucket);
    const scope = { tenantId: 'T1', scopeId: 'S1' } as never;
    const batch = [
      ({ id: ulidLike('1'), type: 't', occurredAt: '2026-08-01T00:00:00.000Z', operation: null, version: null }) as never,
    ];
    const a = await sink.ship(scope, batch);
    const b = await sink.ship(scope, batch);
    expect(b.ref).toBe(a.ref);
    expect(objects.size).toBe(1);
  });

  it('refuses an empty batch rather than returning a ref to nothing', async () => {
    // A ref the caller records for an object that was never written would be a lie,
    // and the `drainedAt` stamp it licenses would be one too.
    const { bucket } = fakeBucket();
    await expect(createR2EventSink(bucket).ship({ tenantId: 'T1', scopeId: 'S1' } as never, [])).rejects.toThrow(
      /empty batch/,
    );
  });

  it('writes one JSON object per line, keyed by the batch it holds', async () => {
    const { bucket, objects } = fakeBucket();
    const sink = createR2AccessLogSink(bucket);

    const batch = [
      entry(ulidLike('1'), '2026-08-01T00:00:00.000Z'),
      entry(ulidLike('2'), '2026-08-01T00:05:00.000Z'),
    ];
    const { ref } = await sink.ship(batch);

    // The key is the batch's own id range — which is also its time range, since a ULID
    // sorts chronologically. "Which file holds this row" needs no manifest. The digest of
    // its ids after it makes the name this batch's alone.
    expect(ref).toMatch(new RegExp(`^access-log/${ulidLike('1')}-${ulidLike('2')}-[0-9a-f]{16}\\.ndjson$`));

    const stored = objects.get(ref)!;
    // Trailing newline included: every line is complete, so a truncated object still
    // parses up to its last one. A single JSON array would have to be whole to read.
    expect(stored.body.endsWith('\n')).toBe(true);
    const lines = stored.body.trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => JSON.parse(l) as AccessLogEntry)).toEqual(batch);

    // The span is mirrored into metadata so a listing answers "what covers August"
    // without fetching a single object.
    expect(stored.customMetadata).toMatchObject({
      firstId: batch[0]!.id,
      lastId: batch[1]!.id,
      rows: '2',
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-08-01T00:05:00.000Z',
    });
  });

  it('re-shipping the same batch overwrites in place rather than duplicating', async () => {
    const { bucket, objects } = fakeBucket();
    const sink = createR2AccessLogSink(bucket);
    const batch = [entry(ulidLike('1'), '2026-08-01T00:00:00.000Z')];

    const first = await sink.ship(batch);
    const second = await sink.ship(batch);

    // Idempotent by key: a retried pass (the sweep stamps only AFTER ship resolves, so
    // a crash in between means the next tick ships the same rows) leaves one object.
    expect(second.ref).toBe(first.ref);
    expect([...objects.keys()]).toHaveLength(1);
  });

  it('two overlapping passes with the same first and last id write two objects, so a late row is in one of them', async () => {
    const { bucket, objects } = fakeBucket();
    const sink = createR2AccessLogSink(bucket);
    const [a, late, c] = [entry(ulidLike('1'), '2026-08-01T00:00:00.000Z'), entry(ulidLike('2'), '2026-08-01T00:01:00.000Z'), entry(ulidLike('3'), '2026-08-01T00:02:00.000Z')];
    // One pass read before the late row landed, the other after; the smaller batch is written last.
    const larger = await sink.ship([a, late, c]);
    const smaller = await sink.ship([a, c]);
    expect(smaller.ref).not.toBe(larger.ref);
    expect(objects.size).toBe(2);
    const held = [...objects.values()].flatMap((o) => o.body.trimEnd().split('\n').map((l) => (JSON.parse(l) as AccessLogEntry).id));
    expect(held).toContain(late.id);
  });

  it('refuses an empty batch instead of returning a ref to nothing', async () => {
    const { bucket, objects } = fakeBucket();
    const sink = createR2AccessLogSink(bucket);
    // The stamp that licenses deletion is taken on the strength of this ref. Returning
    // one for an object that was never written would be the lie that loses evidence.
    await expect(sink.ship([])).rejects.toThrow(/empty batch/);
    expect([...objects.keys()]).toHaveLength(0);
  });
});

/**
 * The stored-copy lifecycle rule (#557). What is worth pinning: the cutoff is exact and
 * age comes from the copy's own address (so metadata-less objects still age out), each
 * prune stays inside its own prefix, and anything undatable is KEPT — deleting what
 * cannot be dated is not retention.
 */
describe('stored-copy retention (#557)', () => {
  const NOW = () => new Date('2026-08-08T00:00:00.000Z');
  /** A store's clock before every end these cases file, where what is listed is not the question. */
  const BEFORE_ENDS = () => new Date('2026-07-31T00:00:00.000Z');

  it('drops scope copies older than the window and keeps the rest', async () => {
    const { bucket, objects } = fakeBucket(2); // page size 2: the walk must paginate
    const store = createR2BackupStore(bucket);
    for (const at of [
      '2026-05-01T00:00:00.000Z', // stale
      '2026-07-08T23:59:59.000Z', // stale by a second at a 30-day window
      '2026-07-09T00:00:01.000Z', // fresh by a second
      '2026-08-07T00:00:00.000Z', // fresh
    ]) {
      await putDump(store, 'demo-vert', dumpAt(at));
    }
    await putDump(store, 'demo-vert', dumpAt('2026-01-01T00:00:00.000Z', 'ten2', 'sc9'));
    // An entry without metadata (a hand copy of a fresh one) is dated by the path segment after the
    // scope (#2839), never by its own name: '0' parses as the year 2000.
    await bucket.put('scopes/ten1/sc1/2026-08-07T00:00:00.000Z/s9/0.json', '{}');

    // Each stale copy is a manifest and its entry (#2839).
    expect(await pruneScopeBackups(bucket, { olderThanDays: 30, now: NOW })).toBe(6);
    // Age is per copy, across every tenant and scope — ten2's January copy went too.
    expect(await store.list({ tenantId: 'ten1', scopeId: 'sc1' })).toHaveLength(2);
    expect(await store.list({ tenantId: 'ten2', scopeId: 'sc9' })).toHaveLength(0);
    // Every object left is a fresh copy's manifest or entry.
    expect([...objects.keys()].every((k) => /^scopes\/ten1\/sc1\/2026-0[78]-/.test(k))).toBe(true);
    expect(objects.size).toBe(5);
  });

  it('keeps a scope copy it cannot date, and never reaches outside scopes/', async () => {
    const { bucket, objects } = fakeBucket();
    // A hand-renamed object: no metadata, no parsable capturedAt in the key.
    await bucket.put('scopes/ten1/sc1/latest-manual-copy.json', '{}');
    // An ancient object in a sibling prefix — the OTHER rule's business, never this one's.
    await bucket.put('access-log/old.ndjson', '{}\n');
    expect(await pruneScopeBackups(bucket, { olderThanDays: 0, now: NOW })).toBe(0);
    expect(objects.size).toBe(2);
  });

  describe('a copy born with an end (K-79)', () => {
    /** A safety copy of two entries, ending when told; `commit: false` is one cut off half-way. */
    const ending = async (store: ScopeBackupStore, capturedAt: string, expiresAt: string | undefined, commit = true, scopeId = 'sc1') => {
      const { tables, ...header } = dumpAt(capturedAt, 'ten1', scopeId);
      const writer = store.begin({ vertical: 'demo-vert', header, ...(expiresAt ? { expiresAt } : {}) });
      await writer.put('s', 0, { kind: 'page', tables });
      await writer.put('s', 1, { kind: 'page', tables });
      return commit ? writer.commit({ stageId: 's', entries: 2, tables: 1, storeEntries: [] }) : undefined;
    };

    it('goes at its own end, whole, and no copy without one is ever reached', async () => {
      const { bucket, objects } = fakeBucket(1); // page size 1: every walk must paginate
      const store = createR2BackupStore(bucket, { now: NOW });
      const kept = '2026-01-01T00:00:00.000Z'; // a person's backup or a reap's, older than anything here
      await ending(store, kept, undefined);
      const ended = await ending(store, '2026-07-08T00:00:00.000Z', '2026-08-07T00:00:00.000Z');
      const fresh = await ending(store, '2026-07-10T00:00:00.000Z', '2026-08-09T00:00:00.000Z');
      await ending(store, '2026-07-07T00:00:00.000Z', '2026-08-06T00:00:00.000Z', false);
      expect(ended).toMatchObject({ expiresAt: '2026-08-07T00:00:00.000Z' });
      expect((await store.list({ tenantId: 'ten1', scopeId: 'sc1' })).map((b) => [b.capturedAt, b.expiresAt])).toEqual([
        ['2026-07-10T00:00:00.000Z', '2026-08-09T00:00:00.000Z'],
        [kept, undefined],
      ]);
      // Past its end, the copy is not read either, though its bytes are there until the pass.
      const at = { tenantId: 'ten1', scopeId: 'sc1', capturedAt: ended!.capturedAt };
      expect(await store.get(at)).toBeNull();
      await expect(store.verify!(at)).rejects.toThrow('it has ended');
      expect(objects.has(`scopes/ten1/sc1/${at.capturedAt}.json`)).toBe(true);

      // Two ended: the finished copy and the one that never got its manifest.
      expect(await pruneEndedScopeBackups(bucket, { now: NOW })).toBe(2);
      expect((await store.list({ tenantId: 'ten1', scopeId: 'sc1' })).map((b) => b.capturedAt)).toEqual([fresh!.capturedAt, kept]);
      // What is left is the two copies, whole, and the one end still to come.
      expect(objects.size).toBe(2 * 3 + 1);
      expect(await pruneEndedScopeBackups(bucket, { now: NOW })).toBe(0);
    });

    it('holds a copy no reader is given, until its bytes are deleted', async () => {
      const { bucket } = fakeBucket(1);
      const store = createR2BackupStore(bucket, { now: NOW });
      const scope = { tenantId: 'ten1', scopeId: 'sc1' };
      expect(await store.holds(scope)).toBe(false);
      // It never got its manifest, and its end has passed.
      await ending(store, '2026-07-07T00:00:00.000Z', '2026-08-06T00:00:00.000Z', false);
      expect(await store.list(scope)).toEqual([]);
      expect(await store.holds(scope)).toBe(true);
      expect(await pruneEndedScopeBackups(bucket, { now: NOW })).toBe(1);
      expect(await store.holds(scope)).toBe(false);
    });

    it('a pass deletes at most its share, the oldest end first, and keeps a marker it cannot read', async () => {
      const { bucket, objects } = fakeBucket();
      const store = createR2BackupStore(bucket, { now: BEFORE_ENDS });
      await bucket.put('scope-backup-expiry/soon/ten1/sc1/x', '');
      for (const day of ['03', '01', '02']) await ending(store, `2026-07-${day}T00:00:00.000Z`, `2026-08-${day}T00:00:00.000Z`);
      expect(await pruneEndedScopeBackups(bucket, { now: NOW, limit: 2 })).toBe(2);
      expect((await store.list({ tenantId: 'ten1', scopeId: 'sc1' })).map((b) => b.capturedAt)).toEqual(['2026-07-03T00:00:00.000Z']);
      expect(await pruneEndedScopeBackups(bucket, { now: NOW, limit: 2 })).toBe(1);
      expect([...objects.keys()]).toEqual(['scope-backup-expiry/soon/ten1/sc1/x']);
    });

    it('writes nothing when its end cannot be filed, so no part of it is kept for good', async () => {
      const { bucket, objects } = fakeBucket(100, { failOn: (key) => key.startsWith('scope-backup-expiry/') });
      await expect(ending(createR2BackupStore(bucket), '2026-07-08T00:00:00.000Z', '2026-08-07T00:00:00.000Z')).rejects.toThrow('bucket unavailable');
      expect(objects.size).toBe(0);
    });
  });

  it('ends every copy of one scope: finished, cut off, or a legacy whole dump, and keeps a sooner end (K-84)', async () => {
    const { bucket, objects } = fakeBucket(1); // page size 1: the walk must paginate
    const store = createR2BackupStore(bucket, { now: BEFORE_ENDS });
    const [sooner, end, later] = ['2026-08-01T00:00:00.000Z', '2026-08-07T00:00:00.000Z', '2026-08-20T00:00:00.000Z'];
    const scope = { tenantId: 'ten1', scopeId: 'sc1' };
    const begin = (capturedAt: string, scopeId: string, expiresAt?: string) => {
      const { tables, ...header } = dumpAt(capturedAt, 'ten1', scopeId);
      const writer = store.begin({ vertical: null, header, ...(expiresAt ? { expiresAt } : {}) });
      return { writer, put: () => writer.put('s', 0, { kind: 'page', tables }) };
    };
    const commit = { stageId: 's', entries: 1, tables: 1, storeEntries: [] };
    for (const [day, own] of [['01', undefined], ['02', sooner], ['03', later]] as const) {
      const copy = begin(`2026-07-${day}T00:00:00.000Z`, 'sc1', own);
      await copy.put();
      await copy.writer.commit(commit);
    }
    await begin('2026-07-04T00:00:00.000Z', 'sc1').put();
    const legacy = dumpAt('2026-07-05T00:00:00.000Z');
    await bucket.put('scopes/ten1/sc1/2026-07-05T00:00:00.000Z.json', JSON.stringify(legacy));
    // A scope whose id starts with this one's is another scope.
    await putDump(store, null, dumpAt('2026-07-01T00:00:00.000Z', 'ten1', 'sc10'));

    await store.endAll({ ...scope, expiresAt: end });
    // Asked again, as a retried delete does: nothing moves later.
    await store.endAll({ ...scope, expiresAt: later });
    expect((await store.list(scope)).map((b) => [b.capturedAt.slice(8, 10), b.expiresAt])).toEqual([['05', end], ['03', end], ['02', sooner], ['01', end]]);
    // Written again with its end, a copy still reads as it did.
    expect((await store.get({ ...scope, capturedAt: legacy.capturedAt }))!.header.capturedAt).toBe(legacy.capturedAt);

    expect(await pruneEndedScopeBackups(bucket, { now: NOW })).toBe(5);
    expect([...objects.keys()].filter((k) => k.startsWith('scopes/')).sort()).toEqual([
      'scopes/ten1/sc10/2026-07-01T00:00:00.000Z.json',
      'scopes/ten1/sc10/2026-07-01T00:00:00.000Z/stage/0.json',
    ]);
  });

  it('an end whose marker could not be written is filed by the retry at the date the listing already names (K-84)', async () => {
    let down = true;
    const { bucket, objects } = fakeBucket(100, { failOn: (key) => down && key.startsWith('scope-backup-expiry/') });
    const store = createR2BackupStore(bucket, { now: BEFORE_ENDS });
    const at = { tenantId: 'ten1', scopeId: 'sc1' };
    await putDump(store, null, dumpAt('2026-07-01T00:00:00.000Z', at.tenantId, at.scopeId));
    await expect(store.endAll({ ...at, expiresAt: '2026-08-01T00:00:00.000Z' })).rejects.toThrow();
    down = false;
    await store.endAll({ ...at, expiresAt: '2026-08-09T00:00:00.000Z' });
    expect((await store.list(at)).map((b) => b.expiresAt)).toEqual(['2026-08-01T00:00:00.000Z']);
    expect([...objects.keys()].filter((k) => k.startsWith('scope-backup-expiry/'))).toEqual([
      'scope-backup-expiry/2026-08-01T00:00:00.000Z/ten1/sc1/2026-07-01T00:00:00.000Z',
    ]);
  });

  // The ULID alphabet (Crockford base32), used to mint ids whose timestamp is known.
  const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const ulidAt = (iso: string, tail: string): string => {
    let ms = new Date(iso).getTime();
    let time = '';
    for (let i = 0; i < 10; i++) {
      time = ALPHABET[ms % 32] + time;
      ms = Math.floor(ms / 32);
    }
    return `${time}${'0'.repeat(16 - tail.length)}${tail}`;
  };
  const actor = platformActorId.parse(ulidAt('2026-01-01T00:00:00.000Z', 'ACTR'));
  const entryAt = (iso: string, tail: string): AccessLogEntry => ({
    id: ulidAt(iso, tail),
    actor,
    method: 'listTenants',
    tenantId: null,
    scopeId: null,
    params: null,
    resultCount: 1,
    drainedAt: null,
    at: iso,
  });

  it('drops shipped batches whose newest row aged out, dating by metadata or by the key itself', async () => {
    const { bucket, objects } = fakeBucket();
    const sink = createR2AccessLogSink(bucket);
    // Stale by its `to` metadata; and a batch STRADDLING the cutoff, kept because its
    // newest row is still in-window — a batch is never dropped while it holds live rows.
    await sink.ship([entryAt('2025-01-01T00:00:00.000Z', 'A1'), entryAt('2025-01-02T00:00:00.000Z', 'A2')]);
    await sink.ship([entryAt('2026-06-01T00:00:00.000Z', 'B1'), entryAt('2026-08-01T00:00:00.000Z', 'B2')]);
    // No metadata (a re-uploaded object) — its age is decoded from the key's own lastId.
    const first = ulidAt('2025-03-01T00:00:00.000Z', 'C1');
    const last = ulidAt('2025-03-02T00:00:00.000Z', 'C2');
    await bucket.put(`access-log/${first}-${last}.ndjson`, '{}\n');
    // The same, in the form with the batch's digest after the range.
    const digestedFirst = ulidAt('2025-04-01T00:00:00.000Z', 'D1');
    const digestedLast = ulidAt('2025-04-02T00:00:00.000Z', 'D2');
    await bucket.put(`access-log/${digestedFirst}-${digestedLast}-0123456789abcdef.ndjson`, '{}\n');
    // A digest of another length is no name of either form: undatable, kept.
    await bucket.put(`access-log/${digestedFirst}-${digestedLast}-0123.ndjson`, '{}\n');
    // Undatable: no metadata and no ULID pair in the name. Kept.
    await bucket.put('access-log/manual-export.ndjson', '{}\n');

    expect(await pruneAccessLogBatches(bucket, { olderThanDays: 365, now: NOW })).toBe(3);
    const kept = [...objects.keys()];
    expect(kept).toContain('access-log/manual-export.ndjson');
    expect(kept).toContain(`access-log/${digestedFirst}-${digestedLast}-0123.ndjson`);
    expect(kept.some((k) => k.includes('B1'))).toBe(true);
    expect(kept.some((k) => k.includes('A1') || k.includes('C1') || k.endsWith('-0123456789abcdef.ndjson'))).toBe(false);
  });
});
