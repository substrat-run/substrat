import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { tenantDirectoryStub, type TenantDirectoryDO } from '../src/directory-objects.js';
import { directoryObjectExportReaderOf } from '../src/directory-object-restore.js';
import {
  armDirectoryObjectExport,
  directoryObjectExportConfigOf,
  ensureDirectoryObjectExport,
  expireDirectoryObjectExports,
  expiredExportKeys,
  exportedTables,
  readDirectoryObjectExportState,
  retryDelayMs,
  runDirectoryObjectExport,
  s3CompatibleSink,
  exportDestinationOf,
  signV4,
  type DirectoryObjectExportConfig,
  type ExportSink,
  type ExportStore,
} from '../src/directory-object-export.js';

/**
 * D-78: a directory object exports itself from its alarm when it changed, at most once an interval, to
 * the copy in the account and, where one is configured, the copy outside it. The test environment does
 * not switch the export on, so these drive the object's own functions with an injected configuration.
 */
const HOUR = 3_600_000;

function memorySink(older: string[] = []): ExportStore & { puts: { key: string; body: ArrayBuffer }[]; keys: () => string[] } {
  const puts: { key: string; body: ArrayBuffer }[] = [];
  let keys = [...older];
  return {
    puts,
    keys: () => keys,
    put: async (key, body) => void (puts.push({ key, body }), keys.push(key)),
    list: async (prefix) => keys.filter((k) => k.startsWith(prefix)),
    delete: async (gone) => void (keys = keys.filter((k) => !gone.includes(k))),
  };
}

const refusing: ExportSink = { put: async () => Promise.reject(new Error('refused')) };

async function bodyOf(buf: ArrayBuffer): Promise<{ format: string; changeSeq: number; tables: { name: string; rows: unknown[][] }[] }> {
  const text = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(text);
}

function crossingOf(tenantId: string): Parameters<TenantDirectoryDO['recordCrossing']>[2] {
  return { crossingId: ulid(), kind: 'export-test', namespace: 'hostname', key: `${ulid().toLowerCase()}.example`, holder: tenantOwnerOf(tenantId) };
}

describe('directory object export (D-78)', () => {
  it('a write arms the alarm, and the alarm exports every table but the lake data sets', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const sink = memorySink();
      ensureDirectoryObjectExport(state.storage.sql);
      // The deployment's switch, as `directoryObjectExportConfigOf` would read it.
      Object.assign(instance, { exportConfig: { intervalMs: 24 * HOUR, retryMs: HOUR, inAccount: sink, outside: null } satisfies DirectoryObjectExportConfig });

      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      state.storage.sql.exec(`INSERT INTO _substrat_admin_log (id, at, actor, action) VALUES (?, ?, 'test', 'test')`, ulid(), new Date().toISOString());
      expect(await state.storage.getAlarm()).not.toBeNull();
      await state.storage.deleteAlarm();

      await instance.alarm();
      expect(sink.puts).toHaveLength(1);
      expect(sink.puts[0]!.key).toMatch(new RegExp(`^directory-objects/tenant/global/${tenantId}/\\d{8}T\\d{9}Z-\\d+\\.json\\.gz$`));
      const body = await bodyOf(sink.puts[0]!.body);
      const names = body.tables.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['_substrat_directory_crossings', '_substrat_directory_self', '_substrat_roles']));
      expect(names).not.toContain('_substrat_admin_log');
      expect(names).not.toContain('_substrat_access_log');
      expect(names).not.toContain('_substrat_directory_export');
      expect(body.tables.find((t) => t.name === '_substrat_directory_crossings')!.rows).toHaveLength(1);
      expect(instance.exportStatus()).toMatchObject({
        exportedSeq: body.changeSeq, outside: false, dueAt: null, failures: 0,
        lastError: 'no copy outside the account is configured',
      });
      // Nothing changed since: the next write-free alarm exports nothing.
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('neither carries nor counts the dual-write\'s bookkeeping, also in an object that counted it before', async () => {
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, `t-${ulid()}`, 'global');
    await runInDurableObject(stub, async (_instance, { storage: { sql } }) => {
      ensureDirectoryObjectExport(sql);
      expect(exportedTables(sql)).not.toContain('directory_mirror_rows');
      // An object whose triggers an earlier version built, bookkeeping included.
      sql.exec(`CREATE TRIGGER "_substrat_directory_export_insert_directory_mirror_rows" AFTER INSERT ON directory_mirror_rows
        BEGIN UPDATE _substrat_directory_export SET change_seq = change_seq + 1 WHERE id = 1; END`);
      sql.exec(`UPDATE _substrat_directory_export SET trigger_tables = 'directory_mirror_rows,' || trigger_tables`);
      const mirrored = () => sql.exec(`INSERT INTO directory_mirror_rows (tbl, row_key, version, deleted, at) VALUES ('_substrat_access_log', ?, 1, 0, '')`, ulid());
      const counted = () => readDirectoryObjectExportState(sql)!.changeSeq;
      const before = counted();
      mirrored();
      expect(counted()).toBe(before + 1);
      ensureDirectoryObjectExport(sql);
      mirrored();
      expect(counted()).toBe(before + 1);
    });
  });

  it('waits out the interval, retries a refused outside copy, and skips an object in a jurisdiction', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const { storage } = state;
      ensureDirectoryObjectExport(storage.sql);
      const inAccount = memorySink();
      const id = { kind: 'tenant' as const, tenantId, jurisdiction: 'global' as const };
      const config = (outside: ExportSink | null): DirectoryObjectExportConfig => ({ intervalMs: 24 * HOUR, retryMs: HOUR, inAccount, outside });
      const t0 = Date.now();

      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(await runDirectoryObjectExport(storage, id, config(memorySink()), t0)).toMatchObject({ exported: { outside: true } });
      expect(await runDirectoryObjectExport(storage, id, config(null), t0 + HOUR)).toEqual({ skipped: 'unchanged' });

      // A change an hour later is due a day after the last export, not at once.
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      armDirectoryObjectExport(storage, config(null), t0 + HOUR);
      expect(readDirectoryObjectExportState(storage.sql)!.dueAt).toBe(new Date(t0 + 24 * HOUR).toISOString());
      expect(await runDirectoryObjectExport(storage, id, config(null), t0 + 2 * HOUR)).toEqual({ skipped: 'not-due' });
      expect(readDirectoryObjectExportState(storage.sql)!.dueAt).toBe(new Date(t0 + 24 * HOUR).toISOString());

      // The outside copy refused: the export does not count, and is tried again an hour on, then two.
      const exportedSeq = readDirectoryObjectExportState(storage.sql)!.exportedSeq;
      expect(await runDirectoryObjectExport(storage, id, config(refusing), t0 + 24 * HOUR)).toEqual({ failed: 'export failed: refused' });
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({
        exportedSeq, failures: 1, dueAt: new Date(t0 + 25 * HOUR).toISOString(),
      });
      expect(await runDirectoryObjectExport(storage, id, config(refusing), t0 + 25 * HOUR)).toEqual({ failed: 'export failed: refused' });
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({ exportedSeq, failures: 2, dueAt: new Date(t0 + 27 * HOUR).toISOString() });
      expect(await runDirectoryObjectExport(storage, id, config(memorySink()), t0 + 27 * HOUR)).toMatchObject({ exported: { outside: true } });
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({ failures: 0, lastError: null, outside: true });
      expect(inAccount.puts).toHaveLength(4);
      // The back-off doubles per failure in a row and stops at the interval.
      expect([1, 2, 3, 4, 5, 6, 7].map((n) => retryDelayMs(config(null), n) / HOUR)).toEqual([1, 2, 4, 8, 16, 24, 24]);

      // A tenant in a jurisdiction has no destination configured: nothing is written, and nothing is re-armed.
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(await runDirectoryObjectExport(storage, { ...id, jurisdiction: 'eu' }, config(null), t0 + 52 * HOUR)).toEqual({ skipped: 'jurisdiction' });
      expect(inAccount.puts).toHaveLength(4);
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({ dueAt: null, lastError: 'not exported: no destination is configured for jurisdiction eu' });
      await storage.deleteAlarm();
    });
  });

  it('an alarm that ran with the switch off leaves nothing armed, and a stale armed time is armed again', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      const { storage } = state;
      const config: DirectoryObjectExportConfig = { intervalMs: 24 * HOUR, retryMs: HOUR, inAccount: memorySink(), outside: null };
      ensureDirectoryObjectExport(storage.sql);
      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      const t0 = Date.now() + HOUR;
      armDirectoryObjectExport(storage, config, t0);
      expect(readDirectoryObjectExportState(storage.sql)!.dueAt).toBe(new Date(t0).toISOString());
      // An object stuck before the fix: its armed time passed and nothing cleared it. A write arms it again.
      armDirectoryObjectExport(storage, config, t0 + HOUR);
      expect(readDirectoryObjectExportState(storage.sql)!.dueAt).toBe(new Date(t0 + HOUR).toISOString());
      // The switch turned off before the alarm ran: the alarm clears the armed time and exports nothing.
      await instance.alarm();
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({ dueAt: null, exportedAt: null });
      await storage.deleteAlarm();
    });
  });

  it('a write to an object in a jurisdiction arms nothing, so it is never woken for an export it would skip', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, state) => {
      ensureDirectoryObjectExport(state.storage.sql);
      Object.assign(instance, { exportConfig: { intervalMs: 24 * HOUR, retryMs: HOUR, inAccount: memorySink(), outside: null } satisfies DirectoryObjectExportConfig });
      // The first write binds the object to its owner in `eu`; neither it nor a later one arms the export.
      instance.recordCrossing(tenantOwnerOf(tenantId), 'eu', crossingOf(tenantId));
      instance.recordCrossing(tenantOwnerOf(tenantId), 'eu', crossingOf(tenantId));
      expect(await state.storage.getAlarm()).toBeNull();
      expect(readDirectoryObjectExportState(state.storage.sql)).toMatchObject({ dueAt: null, exportedAt: null });
    });
  });

  it('an object in a jurisdiction with destinations of its own exports there only, and deletes its expired exports there', async () => {
    const tenantId = `t-${ulid()}`;
    // Opened as the other jurisdiction tests open theirs: the first write binds the object to `eu`.
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, { storage }) => {
      ensureDirectoryObjectExport(storage.sql);
      const own = (stamp: string) => `directory-objects/tenant/eu/${tenantId}/${stamp}-1.json.gz`;
      const global = memorySink();
      const globalOutside = memorySink();
      const euBucket = memorySink([own('20200101T000000000Z'), own('20200102T000000000Z')]);
      const euOutside = memorySink();
      const config: DirectoryObjectExportConfig = {
        intervalMs: 24 * HOUR, retryMs: HOUR, inAccount: global, outside: globalOutside,
        jurisdictions: { eu: { inAccount: euBucket, outside: euOutside } },
      };
      Object.assign(instance, { exportConfig: config });
      // A write to the object, bound in `eu`, arms its export now that `eu` has somewhere to go.
      instance.recordCrossing(tenantOwnerOf(tenantId), 'eu', crossingOf(tenantId));
      expect(await storage.getAlarm()).not.toBeNull();

      const id = { kind: 'tenant' as const, tenantId, jurisdiction: 'eu' as const };
      const out = await runDirectoryObjectExport(storage, id, config, Date.now());
      expect(out).toMatchObject({ exported: { key: expect.stringMatching(new RegExp(`^directory-objects/tenant/eu/${tenantId}/`)), outside: true } });
      // Written to `eu`'s two destinations, and never to `global`'s, which are not placed in `eu`.
      expect(euOutside.puts.map((p) => p.key)).toEqual(euBucket.puts.map((p) => p.key));
      expect(euBucket.puts).toHaveLength(1);
      expect(global.puts).toEqual([]);
      expect(globalOutside.puts).toEqual([]);
      // The replaced export of 2020 is deleted from `eu`'s bucket, the bucket it was written to.
      expect(euBucket.keys()).toEqual([own('20200102T000000000Z'), euBucket.puts[0]!.key]);
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({ outside: true, lastError: null });

      // Its outside copy is its own or none: `global`'s is never borrowed for it.
      instance.recordCrossing(tenantOwnerOf(tenantId), 'eu', crossingOf(tenantId));
      const noOutside: DirectoryObjectExportConfig = { ...config, jurisdictions: { eu: { inAccount: euBucket, outside: null } } };
      expect(await runDirectoryObjectExport(storage, id, noOutside, Date.now() + 25 * HOUR)).toMatchObject({ exported: { outside: false } });
      expect(globalOutside.puts).toEqual([]);
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({
        outside: false, lastError: 'no copy outside the account is configured for jurisdiction eu',
      });
      // `us` has none, so a `us` object is still skipped and says why.
      expect(exportDestinationOf(config, 'us')).toBeNull();
      await storage.deleteAlarm();
    });
  });

  it('keeps an export 35 days after a newer one replaced it, and the newest whatever its age', () => {
    const at = (day: string, seq = 1) => `p/${day.replaceAll('-', '')}T000000000Z-${seq}.json.gz`;
    const now = Date.parse('2026-12-11T00:00:00.000Z'); // The cut is 2026-11-06.
    const keys = [at('2026-11-07', 4), at('2026-09-01'), at('2026-11-05', 3), at('2026-10-01', 2), 'p/note.txt', 'q/20260101T000000000Z-1.json.gz'];
    // 11-05 was replaced on 11-07, inside the 35 days; the two before it were replaced earlier.
    expect(expiredExportKeys('p/', keys, now)).toEqual([at('2026-09-01'), at('2026-10-01', 2)]);
    // An object at rest since September keeps its one export.
    expect(expiredExportKeys('p/', [at('2026-09-01')], now)).toEqual([]);
  });

  it('deletes its own expired exports after a new one, never another object\'s, and an export outlives a failed delete', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, { storage }) => {
      ensureDirectoryObjectExport(storage.sql);
      const own = (stamp: string) => `directory-objects/tenant/global/${tenantId}/${stamp}-1.json.gz`;
      const others = ['directory/2020-01-01.json', 'directory-objects/registry/20200101T000000000Z-1.json.gz', 'directory-objects/registry/20200102T000000000Z-1.json.gz'];
      const inAccount = memorySink([own('20200101T000000000Z'), own('20200102T000000000Z'), ...others]);
      const config: DirectoryObjectExportConfig = { intervalMs: 24 * HOUR, retryMs: HOUR, inAccount, outside: null };
      const id = { kind: 'tenant' as const, tenantId, jurisdiction: 'global' as const };
      const t0 = Date.now();

      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      expect(await runDirectoryObjectExport(storage, id, config, t0)).toHaveProperty('exported');
      // The second of 2020 was replaced only now, so it stays; the first was replaced the day after it.
      expect(inAccount.keys()).toEqual([own('20200102T000000000Z'), ...others, inAccount.puts[0]!.key]);

      instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      const broken = { ...config, inAccount: { ...inAccount, list: async () => Promise.reject(new Error('refused')) } };
      expect(await runDirectoryObjectExport(storage, id, broken, t0 + 24 * HOUR)).toHaveProperty('exported');
      expect(readDirectoryObjectExportState(storage.sql)).toMatchObject({ failures: 0 });
    });
  });

  it('an object gone quiet wakes once more for the exports it replaced, and a later export does not hold that back', async () => {
    const tenantId = `t-${ulid()}`;
    const stub = tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
    await runInDurableObject(stub, async (instance, { storage }) => {
      const DAY = 24 * HOUR;
      ensureDirectoryObjectExport(storage.sql);
      // A state row from before exports expired by themselves gets the column.
      storage.sql.exec('ALTER TABLE _substrat_directory_export DROP COLUMN expire_at');
      ensureDirectoryObjectExport(storage.sql);
      const inAccount = memorySink();
      const config: DirectoryObjectExportConfig = { intervalMs: DAY, retryMs: HOUR, inAccount, outside: null };
      const id = { kind: 'tenant' as const, tenantId, jurisdiction: 'global' as const };
      const write = () => instance.recordCrossing(tenantOwnerOf(tenantId), 'global', crossingOf(tenantId));
      const expireAt = () => storage.sql.exec('SELECT expire_at FROM _substrat_directory_export').one().expire_at;
      const t0 = Date.now() + HOUR;

      write();
      await runDirectoryObjectExport(storage, id, config, t0);
      // The only export replaced nothing: the object sleeps.
      expect(expireAt()).toBeNull();

      write();
      await runDirectoryObjectExport(storage, id, config, t0 + DAY);
      const due = t0 + 36 * DAY + 1_000;
      expect(expireAt()).toBe(new Date(due).toISOString());
      expect(await storage.getAlarm()).toBe(due);
      await expireDirectoryObjectExports(storage, id, config, due - 1);
      expect(inAccount.keys()).toHaveLength(2);

      // A write just before: the export is armed at once or later, and the alarm is the earlier of the two.
      write();
      armDirectoryObjectExport(storage, config, due - HOUR);
      expect(await storage.getAlarm()).toBe(due - HOUR);
      storage.sql.exec('UPDATE _substrat_directory_export SET due_at = ?', new Date(due + DAY).toISOString());

      // A list that fails is tried again an interval on; then the replaced export goes and the newest stays.
      await expireDirectoryObjectExports(storage, id, { ...config, inAccount: { ...inAccount, list: async () => Promise.reject(new Error('refused')) } }, due);
      expect(expireAt()).toBe(new Date(due + DAY).toISOString());
      await expireDirectoryObjectExports(storage, id, config, due + DAY);
      expect(inAccount.keys()).toEqual([inAccount.puts[1]!.key]);
      expect(expireAt()).toBeNull();
      await storage.deleteAlarm();
    });
  });

  it('is on only with the switch and the bucket, and copies outside only with a URL and both credentials', () => {
    const bucket = {} as R2Bucket;
    const outside = { DIRECTORY_OBJECT_EXPORT_OUTSIDE_URL: 'https://example.invalid/b', DIRECTORY_OBJECT_EXPORT_OUTSIDE_KEY_ID: 'k', DIRECTORY_OBJECT_EXPORT_OUTSIDE_SECRET: 's' };
    expect(directoryObjectExportConfigOf({ DIRECTORY_BACKUPS: bucket })).toBeNull();
    expect(directoryObjectExportConfigOf({ DIRECTORY_OBJECT_EXPORT: 'on' })).toBeNull();
    expect(directoryObjectExportConfigOf({ DIRECTORY_OBJECT_EXPORT: 'on', DIRECTORY_BACKUPS: bucket })).toMatchObject({ intervalMs: 24 * HOUR, outside: null });
    expect(directoryObjectExportConfigOf({ DIRECTORY_OBJECT_EXPORT: 'on', DIRECTORY_BACKUPS: bucket, DIRECTORY_OBJECT_EXPORT_HOURS: '6', ...outside, DIRECTORY_OBJECT_EXPORT_OUTSIDE_SECRET: undefined }))
      .toMatchObject({ intervalMs: 6 * HOUR, outside: null });
    expect(directoryObjectExportConfigOf({ DIRECTORY_OBJECT_EXPORT: 'on', DIRECTORY_BACKUPS: bucket, ...outside })!.outside).not.toBeNull();
  });

  it('a jurisdiction has destinations only where its own bucket is bound, and an outside copy only with its own settings', async () => {
    const bucket = {} as R2Bucket;
    const eu = {} as R2Bucket;
    const on = { DIRECTORY_OBJECT_EXPORT: 'on', DIRECTORY_BACKUPS: bucket };
    const outside = { DIRECTORY_OBJECT_EXPORT_OUTSIDE_URL: 'https://example.invalid/b', DIRECTORY_OBJECT_EXPORT_OUTSIDE_KEY_ID: 'k', DIRECTORY_OBJECT_EXPORT_OUTSIDE_SECRET: 's' };
    const euOutside = { DIRECTORY_OBJECT_EXPORT_OUTSIDE_EU_URL: 'https://example.invalid/eu', DIRECTORY_OBJECT_EXPORT_OUTSIDE_EU_KEY_ID: 'k', DIRECTORY_OBJECT_EXPORT_OUTSIDE_EU_SECRET: 's' };
    expect(directoryObjectExportConfigOf({ ...on, ...outside })!.jurisdictions).toEqual({});
    // `eu`'s bucket bound: `eu` has a destination; `global`'s outside copy is not lent to it.
    const euOnly = directoryObjectExportConfigOf({ ...on, ...outside, DIRECTORY_BACKUPS_EU: eu })!;
    expect(exportDestinationOf(euOnly, 'eu')).toMatchObject({ outside: null });
    expect(exportDestinationOf(euOnly, 'us')).toBeNull();
    expect(exportDestinationOf(directoryObjectExportConfigOf({ ...on, ...euOutside, DIRECTORY_BACKUPS_EU: eu })!, 'eu')!.outside).not.toBeNull();
    // Its own outside settings without its bucket give it nothing, and a jurisdiction is never on without the switch.
    expect(exportDestinationOf(directoryObjectExportConfigOf({ ...on, ...euOutside })!, 'eu')).toBeNull();
    expect(directoryObjectExportConfigOf({ DIRECTORY_BACKUPS_EU: eu })).toBeNull();

    // A restore reads a tenant's exports from its own jurisdiction's bucket, never another's.
    const listed = (name: string) => ({ list: async () => ({ objects: [{ key: name }] }), get: async () => null }) as unknown as R2Bucket;
    const both = { DIRECTORY_BACKUPS: listed('global-key'), DIRECTORY_BACKUPS_EU: listed('eu-key') };
    expect(await directoryObjectExportReaderOf(both, 'eu')!.list('')).toEqual(['eu-key']);
    expect(await directoryObjectExportReaderOf(both, 'global')!.list('')).toEqual(['global-key']);
    expect(directoryObjectExportReaderOf(both, 'us')).toBeNull();
  });

  it('signs as AWS publishes, and the outside sink sends a signed PUT and refuses a refusal', async () => {
    const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    // AWS's "GET Object" example for Signature Version 4 in S3.
    const authorization = await signV4({
      method: 'GET', path: '/test.txt', payloadHash: empty, region: 'us-east-1', service: 's3',
      keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': empty, 'x-amz-date': '20130524T000000Z' },
    });
    expect(authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );

    const sent: Request[] = [];
    let status = 200;
    const sink = s3CompatibleSink(
      { url: 'https://store.example.invalid/exports/', region: 'auto', keyId: 'KEY', secret: 'SECRET' },
      async (input, init) => {
        sent.push(new Request(input, init));
        return new Response(null, { status });
      },
      () => new Date('2026-12-07T10:00:00.000Z'),
    );
    const body = new TextEncoder().encode('x').buffer as ArrayBuffer;
    await sink.put('directory-objects/registry/20261207T100000000Z-3.json.gz', body, { contentType: 'application/json', contentEncoding: 'gzip' });
    expect(sent[0]!.method).toBe('PUT');
    expect(sent[0]!.url).toBe('https://store.example.invalid/exports/directory-objects/registry/20261207T100000000Z-3.json.gz');
    expect(sent[0]!.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=KEY\/20261207\/auto\/s3\/aws4_request, SignedHeaders=content-encoding;content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    expect(sent[0]!.headers.get('x-amz-date')).toBe('20261207T100000Z');
    status = 403;
    await expect(sink.put('k', body, { contentType: 'application/json', contentEncoding: 'gzip' })).rejects.toThrow('the outside copy answered 403');
  });
});
