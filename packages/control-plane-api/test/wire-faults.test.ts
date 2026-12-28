import { createControlPlaneApi } from './setup/build-fixtures.js';
/**
 * The `wire` faults by script and kind (RFC wire-signing §8), beside the readiness report: the one query
 * it asks, what it says of an estimate, a cut answer and one it did not get, and what each kind did to
 * its call.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { OBSERVABILITY_RETENTION_DAYS, platformActorId } from '@substrat-run/contracts';
import { WIRE_FAULTS } from '@substrat-run/contracts/wire-signing';
import { ulid } from '@substrat-run/kernel';
import { createCfObservabilityReader } from '../src/cf-observability.js';
import { DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import type { ObservabilityReader } from '../src/observability.js';
import { readWireFaults, wireFaultAnswerOf, WIRE_FAULT_REASONS as R, WIRE_FAULT_ROWS_MAX, type WireFaultPoint, type WireFaultReport } from '../src/wire-faults.js';
import { WIRE_DOWN_CHANNEL_HOLDS } from '../src/wire-down-channel.js';

const UNTIL = new Date('2026-12-02T06:00:00.000Z');
const at = (hour: number) => `2026-12-02T0${hour}:00:00.000Z`;
const point = (over: Partial<WireFaultPoint> = {}): WireFaultPoint => ({
  at: at(1),
  deploymentRef: 'acme-a',
  versionId: 'v1',
  state: 'dual',
  fault: 'nonce-store',
  legacy: 'valid',
  count: 1,
  ...over,
});
const fleet = async () => new Set(['acme-a', ...Array.from({ length: WIRE_FAULT_ROWS_MAX + 3 }, (_, i) => `acme-${i}`)]);
const held = async (points: WireFaultPoint[], over = {}) =>
  (await readWireFaults(async () => ({ points, sampled: false, complete: true, ...over }), UNTIL, 6, fleet)) as WireFaultReport;

afterEach(() => vi.unstubAllGlobals());

describe('what a fault did to its call, as the entry answers it', () => {
  it.each([
    ['dual', 'keys', 'absent', 'handed-on'],
    ['dual', 'no-nonce-store', 'absent', 'handed-on'],
    ['dual', 'unscoped', 'invalid', 'handed-on'],
    ['dual', 'nonce-store', 'valid', 'handed-on'],
    ['dual', 'nonce-store', 'absent', '503'],
    ['dual', 'nonce-store', 'invalid', '503'],
    ['dual', 'verifier', 'valid', '503'],
    ['signed-only', 'keys', 'valid', '503'],
    ['dual', 'a-later-kind', 'valid', 'unknown'],
    [null, 'verifier', 'valid', 'unknown'],
  ] as const)('%s, %s, legacy %s: %s', (state, fault, legacy, answer) => expect(wireFaultAnswerOf({ state, fault, legacy })).toBe(answer));

  it('places every kind an entry writes: a kind appended to the list is placed here too', () => {
    for (const fault of WIRE_FAULTS) expect(wireFaultAnswerOf({ state: 'dual', fault, legacy: 'valid' }), fault).not.toBe('unknown');
  });
});

describe('the faults, grouped', () => {
  it('one row per script, version, state, kind and legacy credential, dated by bucket, the largest first', async () => {
    const r = await held([point({ at: at(3), count: 2 }), point({ count: 1 }), point({ fault: 'verifier', count: 5 }), point({ versionId: 'v2', legacy: 'absent', count: 4 }), point({ fault: 'later', count: 1 })]);
    expect(r).toMatchObject({ since: at(0), until: UNTIL.toISOString(), bucketMinutes: 15, sampled: false, complete: true, unlisted: 0, totals: { handedOn: 3, answered503: 9, unknown: 1 } });
    expect(r.rows.map((x) => [x.versionId, x.fault, x.answer, x.count])).toEqual([
      ['v1', 'verifier', '503', 5],
      ['v2', 'nonce-store', '503', 4],
      ['v1', 'nonce-store', 'handed-on', 3],
      ['v1', 'later', 'unknown', 1],
    ]);
    expect(r.rows[2]!.series).toEqual([{ at: at(1), count: 1 }, { at: at(3), count: 2 }]);
  });

  it('puts every time in the step it falls in, counted from the start of the window, whatever the log store cut', async () => {
    const until = new Date('2026-12-02T06:05:30.000Z');
    const points = ['05:05:28', '05:05:30', '05:20:28', '05:20:30', '05:20:32', '06:05:28'].map((t) => point({ at: `2026-12-02T${t}.000Z` }));
    const r = (await readWireFaults(async () => ({ points: [...points, point({ at: null })], sampled: false, complete: true }), until, 1, fleet)) as WireFaultReport;
    // A step the log store began just before the window is the window's first; a time it did not give stays unknown.
    expect(r.rows[0]!.series).toEqual([
      { at: null, count: 1 },
      { at: '2026-12-02T05:05:30.000Z', count: 3 },
      { at: '2026-12-02T05:20:30.000Z', count: 2 },
      { at: '2026-12-02T05:50:30.000Z', count: 1 },
    ]);
    expect(r).toMatchObject({ bucketMinutes: 15, totals: { handedOn: 7 }, rows: [{ count: 7 }] });
  });

  it('lists a bounded number of rows and says how many it left out; the totals count them', async () => {
    const r = await held(Array.from({ length: WIRE_FAULT_ROWS_MAX + 3 }, (_, i) => point({ deploymentRef: `acme-${i}` })));
    expect([r.rows.length, r.unlisted, r.totals.handedOn]).toEqual([WIRE_FAULT_ROWS_MAX, 3, WIRE_FAULT_ROWS_MAX + 3]);
  });

  it('counts only the scripts of this fleet: the rest, and a line naming no script, are counted apart, and an unreadable fleet is unread', async () => {
    const r = await held([point({ count: 2 }), point({ deploymentRef: 'elsewhere', count: 5 }), point({ deploymentRef: null, count: 1 })]);
    expect(r).toMatchObject({ notThisFleet: 6, totals: { handedOn: 2, answered503: 0, unknown: 0 } });
    expect(r.rows.map((x) => [x.deploymentRef, x.count])).toEqual([['acme-a', 2]]);
    const reader = async () => ({ points: [point()], sampled: false, complete: true });
    expect(await readWireFaults(reader, UNTIL, 6, async () => Promise.reject(new Error('down')))).toEqual({ unread: R.fleetUnread });
  });

  it('with no reader it is unread, never none', async () => {
    expect(await readWireFaults(undefined, UNTIL, 24, fleet)).toEqual({ unread: R.noReader });
  });
});

describe('the one query the log store is asked', () => {
  type Body = { timeframe: { from: number; to: number }; granularity: number; parameters: { filters: Array<{ key: string; value: string }>; groupBys: Array<{ value: string }>; limit: number } };
  const store = (answer: () => Response) => {
    const asked: Body[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        asked.push(JSON.parse(init.body) as Body);
        return answer();
      }),
    );
    const reader = createCfObservabilityReader({ accountId: 'acct', apiToken: 't' });
    return { asked, read: (hours = 24) => readWireFaults(reader.wireFaults!.bind(reader), UNTIL, hours, fleet) };
  };
  const ok = (result: unknown) => () => new Response(JSON.stringify({ success: true, result }), { status: 200 });
  const datum = (over: Record<string, string | null> = {}, value = 3, more = {}) => ({
    value,
    ...more,
    groups: Object.entries({ '$metadata.service': 'acme-a', versionId: 'v1', state: 'dual', fault: 'nonce-store', legacy: 'absent', ...over }).map(([key, v]) => ({ key, value: v })),
  });
  const series = (...data: unknown[]) => [{ series: [{ time: at(1), data }] }];

  it('asks only for fault lines, by fields every one of them carries, in at most 24 buckets and one page', async () => {
    const { asked, read } = store(ok({ calculations: series(datum()), statistics: { abr_level: 1 } }));
    expect(await read()).toMatchObject({ bucketMinutes: 60, sampled: false, complete: true, totals: { answered503: 3 }, rows: [{ deploymentRef: 'acme-a', series: [{ at: at(1), count: 3 }] }] });
    await read(1);
    expect(asked).toHaveLength(2);
    expect(asked.map((b) => b.granularity)).toEqual([24, 4]);
    expect(asked[0]!.timeframe.to - asked[0]!.timeframe.from).toBe(24 * 3_600_000);
    expect(asked[0]!.parameters.filters.map((f) => [f.key, f.value])).toEqual([['substrat', 'wire'], ['outcome', 'fault']]);
    // `reason` is null on every fault, and a group-by over a null field drops the line.
    expect(asked[0]!.parameters.groupBys.map((g) => g.value)).toEqual(['$metadata.service', 'versionId', 'state', 'fault', 'legacy']);
  });

  it.each([
    ['a point from a sample', { calculations: series(datum({}, 30, { sampleInterval: 10 })) }],
    ['a level above 1', { calculations: series(datum()), statistics: { abr_level: 2 } }],
    ['a level above 1 and nothing in the sample', { calculations: [], statistics: { abr_level: 2 } }],
  ])('an answer with %s is marked an estimate, and not asked again', async (_, result) => {
    const { asked, read } = store(ok(result));
    expect(await read()).toMatchObject({ sampled: true });
    expect(asked).toHaveLength(1);
  });

  it('a page is full by its groups, however many buckets each is in', async () => {
    const limit = 2000;
    const groups = Array.from({ length: limit / 20 }, (_, i) => datum({ versionId: `v${i}` }, 1));
    const { read } = store(ok({ calculations: [{ series: Array.from({ length: 24 }, (_, h) => ({ time: new Date(UNTIL.getTime() - (24 - h) * 3_600_000).toISOString(), data: groups })) }] }));
    expect(await read()).toMatchObject({ complete: true, totals: { answered503: groups.length * 24 } });
  });

  it('a full page is marked cut short, and not asked again', async () => {
    const { asked, read } = store(() => ok({ calculations: series(...Array.from({ length: asked[0]!.parameters.limit }, (_, i) => datum({ versionId: `v${i}` }, 1))) })());
    expect(await read()).toMatchObject({ complete: false });
    expect(asked).toHaveLength(1);
  });

  it.each([
    [429, 'the log store was busy'],
    [403, 'the log store refused the query (HTTP 403)'],
    [504, 'the log store timed out'],
  ])('HTTP %s is unread, with no number and none of the store’s own text, and not asked again', async (status, why) => {
    const { asked, read } = store(() => new Response(JSON.stringify({ errors: [{ message: 'upstream detail' }] }), { status }));
    expect(await read()).toEqual({ unread: `${R.unread}: ${why}` });
    expect(asked).toHaveLength(1);
  });
});

describe('on the readiness route', () => {
  const person = platformActorId.parse(ulid());
  const withApp = async (observability: Partial<ObservabilityReader>, run: (post: (body: unknown, actor?: string) => Promise<Response>) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-wire-faults-'));
    const host = new SqliteScopeHost({ dir });
    try {
      const app = createControlPlaneApi({
        host,
        observability: observability as ObservabilityReader,
        authenticate: UNSAFE_devPlatformActorAuth(),
        humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
        wireUpload: { cutoverWindowHours: '48' },
      });
      await run(async (body, actor = person) =>
        app.request('/wire-auth/readiness', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: actor, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      );
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const counts = (over = {}) => vi.fn(async ({ since, until }: { since: string; until: string }) => ({ since, until, rows: [], sampled: false, complete: true, ...over }));
  const faults = () => vi.fn(async (_window: { since: string; until: string; buckets: number }) => ({ points: [point()], sampled: false, complete: true }));

  // The test fleet lists no script, so the one fault the log store gives is another service's: counted apart.
  it('the report carries them over its window, at most a day, from one query', async () => {
    const wireFaults = faults();
    await withApp({ wireCounts: counts(), wireFaults }, async (post) => {
      const res = await post({});
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).toMatchObject({ scripts: [], blockers: {}, faults: { totals: { handedOn: 0 }, notThisFleet: 1 } });
      expect(wireFaults).toHaveBeenCalledTimes(1);
      const [{ since, until }] = wireFaults.mock.calls[0]!;
      expect(Date.parse(until) - Date.parse(since)).toBe(24 * 3_600_000);
      // A later page repeats nothing fleet-wide the log store would have to be asked for again.
      const later = await post({ cursor: 'acme|' });
      expect(later.status, await later.clone().text()).toBe(200);
      expect(await later.json()).not.toHaveProperty('faults');
      expect(wireFaults).toHaveBeenCalledTimes(1);
    });
  });

  it('another script’s signed lines do not lift the hold that no signed call of this fleet was accepted', async () => {
    const rows = [{ deploymentRef: 'elsewhere', versionId: 'v1', outcome: 'signed-accepted', reason: null, legacy: 'absent', count: 9 }];
    await withApp({ wireCounts: counts({ rows }), wireFaults: faults() }, async (post) => {
      const body = (await (await post({})).json()) as { blockers: { signedOnly: Array<{ reason: string }> }; counts: { tally: { signedAccepted: number } } };
      expect(body.blockers.signedOnly.map((b) => b.reason)).toContain(WIRE_DOWN_CHANNEL_HOLDS.noSigned);
      expect(body.counts.tally.signedAccepted).toBe(0);
    });
  });

  it('a log store that would not answer for the counts is not asked again for the faults, which read as unread', async () => {
    const wireFaults = faults();
    const busy = vi.fn(async () => Promise.reject(Object.assign(new Error('busy'), { status: 503 })));
    await withApp({ wireCounts: busy, wireFaults }, async (post) => {
      expect(await (await post({})).json()).toMatchObject({ faults: { unread: expect.stringMatching(/the log store was busy$/) } });
      expect(wireFaults).not.toHaveBeenCalled();
    });
  });

  it('asked for by window, they are the whole answer and the only query', async () => {
    const wireFaults = faults();
    const wireCounts = counts();
    await withApp({ wireCounts, wireFaults }, async (post) => {
      const until = new Date(Date.now() - 86_400_000).toISOString();
      const answer = (await (await post({ faults: { hours: 1, until } })).json()) as Record<string, unknown>;
      expect(Object.keys(answer)).toEqual(['faults']);
      expect(answer.faults).toMatchObject({ until, bucketMinutes: 15 });
      expect(wireFaults).toHaveBeenCalledTimes(1);
      expect(wireCounts).not.toHaveBeenCalled();
    });
  });

  it('refuses a window out of range, or one asked for with a page; staff only, as the report is; none of them reaches the log store', async () => {
    const wireFaults = faults();
    await withApp({ wireFaults }, async (post) => {
      for (const hours of [0, 25, 1.5]) expect((await post({ faults: { hours } })).status, String(hours)).toBe(400);
      for (const until of ['soon', new Date(Date.now() + 3_600_000).toISOString(), new Date(Date.now() - OBSERVABILITY_RETENTION_DAYS * 86_400_000).toISOString()])
        expect((await post({ faults: { hours: 1, until } })).status, until).toBe(422);
      expect((await post({ faults: {}, limit: 1 })).status).toBe(422);
      expect((await post({ faults: {} }, platformActorId.parse(ulid()))).status).toBe(403);
      expect(wireFaults).not.toHaveBeenCalled();
    });
  });
});
