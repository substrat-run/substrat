/**
 * Reading a day of ad-insertion records from object storage (#3712), over checked-in fixtures.
 *
 * `test/fixtures/dai` is a bucket laid out as the producer writes one:
 * `<tenantId>/logs/<yyyy>/<mm>/<dd>/<hh>/<batch>.ndjson`. Tenant `tenant-a` has three batches
 * on 2026-12-01 and one on 2026-12-02; `tenant-b` has one on 2026-12-01. The hashes below
 * are `shasum -a 256` of the fixture files, taken outside the code under test.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IAB_DEFAULT_THRESHOLDS, measure, type CoverageRule } from '../src/measurement.js';
import { measureDay, readDay, SourceRefusal, type ObjectSource, type SourceRefusalCode } from '../src/measurement-source.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/dai', import.meta.url));

const rule: CoverageRule = {
  identifier: 'dai-2026-12',
  botList: { identifier: 'bots-2026-12', uaFamilies: ['CrawlerBot'] },
  ...IAB_DEFAULT_THRESHOLDS,
};

const A_08_1 = 'tenant-a/logs/2026/12/01/08/batch-0001.ndjson';
const A_08_2 = 'tenant-a/logs/2026/12/01/08/batch-0002.ndjson';
const A_09_1 = 'tenant-a/logs/2026/12/01/09/batch-0001.ndjson';
const HASH: Record<string, string> = {
  [A_08_1]: 'sha256:1677ce722737e39522d19d0e4b82d3097e82274f7e2ba005359bed0349e690e6',
  [A_08_2]: 'sha256:6766789215ba1881165f7811b0ff290e8ec9972ae1f0b970f47d8de00a301776',
  [A_09_1]: 'sha256:710dca72fef1ac107a19298fa51b4a51fb5e4f8850fc721f53b7c34fd557c35e',
};

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/**
 * A bucket over a map of key → bytes, listing in key order `pageSize` at a time as R2 does,
 * and counting the objects it was asked for.
 */
function bucket(objects: Map<string, Uint8Array>, pageSize = 2) {
  const fetched: string[] = [];
  const source: ObjectSource = {
    async list({ prefix, cursor, limit }) {
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const end = start + Math.min(pageSize, limit ?? pageSize);
      return {
        objects: keys.slice(start, end).map((key) => ({ key, size: objects.get(key)!.byteLength })),
        truncated: end < keys.length,
        cursor: end < keys.length ? String(end) : undefined,
      };
    },
    async get(key) {
      fetched.push(key);
      const bytes = objects.get(key);
      return bytes ? { arrayBuffer: async () => bytes.slice().buffer } : null;
    },
  };
  return { source, fetched, objects };
}

const fixtureBucket = (pageSize?: number) =>
  bucket(new Map(filesUnder(FIXTURES).map((p) => [relative(FIXTURES, p), new Uint8Array(readFileSync(p))])), pageSize);

async function refusal(p: Promise<unknown>): Promise<{ code: SourceRefusalCode; key?: string }> {
  const e = await p.then(
    () => null,
    (err: unknown) => err,
  );
  if (!(e instanceof SourceRefusal)) throw new Error(`expected a SourceRefusal, got ${String(e)}`);
  return { code: e.code, key: e.key };
}

describe('reading a day of ad-insertion records from object storage', () => {
  it("reads only the tenant's own day, names each object by key and hash, and counts it as measure() does", async () => {
    const { source, fetched } = fixtureBucket();
    const { measurement, provenance } = await measureDay({ source, tenantId: 'tenant-a', day: '2026-12-01', rule });

    // Three objects across two list pages; tenant-b and 2026-12-02 are never fetched.
    expect(fetched).toEqual([A_08_1, A_08_2, A_09_1]);
    expect(provenance.objects).toEqual([
      { key: A_08_1, contentHash: HASH[A_08_1], byteSize: 1_139, decisions: 2, deliveries: 1, malformed: 0, malformedLines: [], outsideDay: 0 },
      // Line 2 is blank; 4 is cut short, 5 is a kind the producer does not write; 6 is 2026-11-30.
      { key: A_08_2, contentHash: HASH[A_08_2], byteSize: 726, decisions: 0, deliveries: 2, malformed: 2, malformedLines: [4, 5], outsideDay: 1 },
      { key: A_09_1, contentHash: HASH[A_09_1], byteSize: 213, decisions: 0, deliveries: 1, malformed: 0, malformedLines: [], outsideDay: 0 },
    ]);
    expect(provenance.inputHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(provenance.rules.map((r) => r.kind)).toEqual(['bot_list', 'threshold']);

    // lk-a's download and pre-roll join a decision in one object to deliveries in two; lk-b's
    // mid-roll is reached an hour later in another. The bot's mid-roll for lk-a counts nothing.
    const counted = { day: '2026-12-01', episodeId: 'ep-114', combo: 'ep-114.v2+c1' };
    expect(measurement.downloads).toEqual([{ ...counted, listenerKey: 'lk-a' }]);
    expect(measurement.impressions).toEqual([
      { ...counted, listenerKey: 'lk-a', slotId: 'pre', flightId: 'fl-1', creativeId: 'cr-1' },
      { ...counted, listenerKey: 'lk-b', slotId: 'mid', flightId: 'fl-2', creativeId: 'cr-2' },
    ]);
    expect(measurement.findings).toEqual({
      botDeliveries: 1,
      nonAudioStatus: 0,
      unmatchedDeliveries: 0,
      conflictedDeliveries: 0,
      beyondFile: 0,
    });

    // The reader adds no rule: the same records handed to measure() directly give the same count.
    const read = await readDay({ source: fixtureBucket().source, tenantId: 'tenant-a', day: '2026-12-01' });
    expect(measure({ decisions: read.decisions, deliveries: read.deliveries, rule })).toEqual(measurement);
  });

  it('re-reads a recorded set by key and hash, and refuses one that changed or went missing', async () => {
    const recorded = await readDay({ source: fixtureBucket().source, tenantId: 'tenant-a', day: '2026-12-01' });
    const objects = recorded.objects.map(({ key, contentHash }) => ({ key, contentHash }));

    // A batch that arrived late is not in the recorded set, so the replay does not read it.
    const later = fixtureBucket();
    later.objects.set('tenant-a/logs/2026/12/01/23/batch-0009.ndjson', new TextEncoder().encode('\n'));
    // Named in any order, the set is read, and hashed, in key order.
    const replay = await readDay({ source: later.source, tenantId: 'tenant-a', day: '2026-12-01', objects: [...objects].reverse() });
    expect(replay.inputHash).toBe(recorded.inputHash);
    expect(later.fetched).toEqual([A_08_1, A_08_2, A_09_1]);
    // The listed day did change, and its input hash says so.
    const relisted = await readDay({ source: later.source, tenantId: 'tenant-a', day: '2026-12-01' });
    expect(relisted.inputHash).not.toBe(recorded.inputHash);

    // A day with no objects reads as none, and its input is still named by tenant and day.
    const empty = await Promise.all(
      (['tenant-a', 'tenant-b'] as const).map((tenantId) => readDay({ source: fixtureBucket().source, tenantId, day: '2026-12-03' })),
    );
    expect(empty.map((d) => d.objects)).toEqual([[], []]);
    expect(empty[0]!.inputHash).not.toBe(empty[1]!.inputHash);

    const changed = fixtureBucket();
    changed.objects.set(A_09_1, new TextEncoder().encode('{}\n'));
    expect(await refusal(readDay({ source: changed.source, tenantId: 'tenant-a', day: '2026-12-01', objects }))).toEqual({
      code: 'hash_mismatch',
      key: A_09_1,
    });

    const gone = fixtureBucket();
    gone.objects.delete(A_08_2);
    expect(await refusal(readDay({ source: gone.source, tenantId: 'tenant-a', day: '2026-12-01', objects }))).toEqual({
      code: 'missing_object',
      key: A_08_2,
    });
  });

  it("refuses a key outside the tenant's layout for the day, before fetching anything", async () => {
    const cases: [string, Parameters<typeof readDay>[0]['objects'] | 'list', string, SourceRefusalCode][] = [
      ['another tenant', [{ key: 'tenant-b/logs/2026/12/01/08/batch-0001.ndjson', contentHash: 'x' }], 'tenant-a', 'unauthorized_key'],
      ['another day', [{ key: 'tenant-a/logs/2026/12/02/00/batch-0001.ndjson', contentHash: 'x' }], 'tenant-a', 'unauthorized_key'],
      ['a way out', [{ key: 'tenant-a/logs/2026/12/01/08/../../../../../tenant-b/x.ndjson', contentHash: 'x' }], 'tenant-a', 'unauthorized_key'],
      ['an hour that is not one', [{ key: 'tenant-a/logs/2026/12/01/24/batch-0001.ndjson', contentHash: 'x' }], 'tenant-a', 'unauthorized_key'],
      ['a tenant that is a path', 'list', 'tenant-a/logs/2026/12/01/08/..', 'invalid_request'],
      ['a tenant that climbs', 'list', '..', 'invalid_request'],
    ];
    for (const [why, objects, tenantId, code] of cases) {
      const { source, fetched } = fixtureBucket();
      const got = await refusal(readDay({ source, tenantId, day: '2026-12-01', objects: objects === 'list' ? undefined : objects }));
      expect(got.code, why).toBe(code);
      expect(fetched, why).toEqual([]);
    }

    for (const day of ['2026-02-30', '2026-13-01', '2026-12-1']) {
      expect((await refusal(readDay({ source: fixtureBucket().source, tenantId: 'tenant-a', day }))).code, day).toBe('invalid_request');
    }

    // Under the day's own prefix, an object without the layout's shape stops the day.
    for (const stray of ['tenant-a/logs/2026/12/01/08/notes.txt', 'tenant-a/logs/2026/12/01/08/deeper/batch.ndjson']) {
      const b = fixtureBucket();
      b.objects.set(stray, new Uint8Array(1));
      expect(await refusal(readDay({ source: b.source, tenantId: 'tenant-a', day: '2026-12-01' }))).toEqual({
        code: 'unexpected_key',
        key: stray,
      });
      expect(b.fetched).toEqual([]);
    }
  });

  it('refuses a day over any bound rather than counting part of it', async () => {
    // The day is 3 objects, 1 139 + 726 + 213 = 2 078 bytes, 6 records in range.
    const cases: [Parameters<typeof readDay>[0]['limits'], SourceRefusalCode, number][] = [
      [{ maxObjects: 2 }, 'too_many_objects', 0],
      [{ maxObjectBytes: 1_138 }, 'object_too_large', 0],
      [{ maxTotalBytes: 2_077 }, 'too_many_bytes', 0],
      [{ maxRecords: 5 }, 'too_many_records', 3],
    ];
    for (const [limits, code, fetches] of cases) {
      const { source, fetched } = fixtureBucket();
      expect((await refusal(readDay({ source, tenantId: 'tenant-a', day: '2026-12-01', limits }))).code).toBe(code);
      expect(fetched.length, code).toBe(fetches);
    }
    // Exactly at every bound, the day is read.
    const at = await readDay({
      source: fixtureBucket().source,
      tenantId: 'tenant-a',
      day: '2026-12-01',
      limits: { maxObjects: 3, maxObjectBytes: 1_139, maxTotalBytes: 2_078, maxRecords: 6 },
    });
    expect(at.objects).toHaveLength(3);

    // A replay names its objects instead of listing them, so the bytes are judged as they arrive.
    const objects = at.objects.map(({ key, contentHash }) => ({ key, contentHash }));
    for (const [limits, code] of [
      [{ maxObjectBytes: 1_138 }, 'object_too_large'],
      [{ maxTotalBytes: 2_077 }, 'too_many_bytes'],
    ] as const) {
      expect((await refusal(readDay({ source: fixtureBucket().source, tenantId: 'tenant-a', day: '2026-12-01', objects, limits }))).code).toBe(code);
    }
  });

  it('refuses an object that is not UTF-8 text', async () => {
    const b = fixtureBucket();
    b.objects.set(A_09_1, new Uint8Array([0x7b, 0xff, 0x7d, 0x0a]));
    expect(await refusal(readDay({ source: b.source, tenantId: 'tenant-a', day: '2026-12-01' }))).toEqual({
      code: 'unreadable_object',
      key: A_09_1,
    });
  });
});
