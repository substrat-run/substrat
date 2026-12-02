/**
 * The ad-insertion measurement rule (#3712), over synthetic DECISION and DELIVERY records.
 *
 * Every record and every expectation is a literal, written from the counting rules in the
 * issue rather than from the code: one minute is 240 000 bytes here (4 000 bytes a second),
 * content starts at byte 1 000, so a download needs bytes 1 000–240 999 without a gap.
 */
import { describe, expect, it } from 'vitest';
import { tockOperations } from '../spec/model.js';
import {
  breakdownOf,
  decisionRecordSchema,
  deliveryRecordSchema,
  IAB_DEFAULT_THRESHOLDS,
  measure,
  ruleStatesOf,
  type CoverageRule,
  type DecisionRecord,
  type DeliveryRecord,
} from '../src/measurement.js';

const rule: CoverageRule = {
  identifier: 'dai-2026-12',
  botList: { identifier: 'bots-2026-12', uaFamilies: ['CrawlerBot', 'Feedfetcher'] },
  ...IAB_DEFAULT_THRESHOLDS,
};

/** Pre-roll 1 000–120 999 (half is 60 000 bytes), mid-roll 500 000–559 999 (half is 30 000). */
const decision = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  kind: 'DECISION',
  occurredAt: '2026-12-01T08:00:00.000Z',
  combo: 'ep-114.v2+c1',
  episodeId: 'ep-114',
  listenerKey: 'lk-a',
  subscriberToken: null,
  country: 'SE',
  uaHash: 'ua-1',
  uaFamily: 'Podcatcher',
  fileBytes: 1_000_000,
  contentStartByte: 1_000,
  bytesPerSecond: 4_000,
  creatives: [
    { slotId: 'pre', flightId: 'fl-1', creativeId: 'cr-1', firstByte: 1_000, lastByte: 120_999 },
    { slotId: 'mid', flightId: 'fl-2', creativeId: 'cr-2', firstByte: 500_000, lastByte: 559_999 },
  ],
  ...over,
});

/** A 206 that sent every byte it promised, unless told otherwise. */
const delivery = (rangeStart: number, rangeEnd: number, over: Partial<DeliveryRecord> = {}): DeliveryRecord => ({
  kind: 'DELIVERY',
  occurredAt: '2026-12-01T08:00:05.000Z',
  combo: 'ep-114.v2+c1',
  rangeStart,
  rangeEnd,
  bytesSent: rangeEnd - rangeStart + 1,
  status: 206,
  listenerKey: 'lk-a',
  uaHash: 'ua-1',
  uaFamily: 'Podcatcher',
  ...over,
});

const slots = (m: ReturnType<typeof measure>) => m.impressions.map((i) => `${i.listenerKey}:${i.slotId}`);

describe('ad-insertion measurement', () => {
  it('breaks the counts down by the show and campaign the records name, and by none where they name none', () => {
    const named = decision({
      showId: 'show-harbour',
      creatives: [
        { slotId: 'pre', campaignId: 'cmp-spring', flightId: 'fl-1', creativeId: 'cr-1', firstByte: 1_000, lastByte: 120_999 },
        { slotId: 'mid', flightId: 'fl-2', creativeId: 'cr-2', firstByte: 500_000, lastByte: 559_999 },
      ],
    });
    // lk-a takes the whole file of the named decision; lk-b only the pre-roll of an unnamed one.
    const m = measure({
      decisions: [named, decision({ listenerKey: 'lk-b' })],
      deliveries: [delivery(0, 999_999), delivery(1_000, 70_000, { listenerKey: 'lk-b' })],
      rule,
    });
    expect(breakdownOf(m)).toEqual({
      downloads: [{ showId: 'show-harbour', episodeId: 'ep-114', count: 1 }],
      impressions: [
        { showId: null, episodeId: 'ep-114', campaignId: null, flightId: 'fl-1', creativeId: 'cr-1', count: 1 },
        { showId: 'show-harbour', episodeId: 'ep-114', campaignId: null, flightId: 'fl-2', creativeId: 'cr-2', count: 1 },
        { showId: 'show-harbour', episodeId: 'ep-114', campaignId: 'cmp-spring', flightId: 'fl-1', creativeId: 'cr-1', count: 1 },
      ],
    });
    // Disagreeing on the labels alone is not a conflict about the file.
    expect(m.findings.conflictedDeliveries).toBe(0);
  });

  it('unions the ranges a listener was sent, and counts what the union covers', () => {
    const m = measure({
      decisions: [decision()],
      // Two adjoining ranges and a repeat of part of the first: one covered span, 0–260 000.
      deliveries: [delivery(0, 100_000), delivery(100_001, 260_000), delivery(50_000, 60_000)],
      rule,
    });
    expect(m.coverage).toEqual([
      {
        day: '2026-12-01',
        listenerKey: 'lk-a',
        combo: 'ep-114.v2+c1',
        episodeId: 'ep-114',
        ranges: [[0, 260_000]],
        coveredBytes: 260_001,
      },
    ]);
    expect(m.downloads).toEqual([{ day: '2026-12-01', listenerKey: 'lk-a', episodeId: 'ep-114', combo: 'ep-114.v2+c1' }]);
    // The mid-roll was never reached.
    expect(m.impressions).toEqual([
      {
        day: '2026-12-01',
        listenerKey: 'lk-a',
        episodeId: 'ep-114',
        combo: 'ep-114.v2+c1',
        slotId: 'pre',
        flightId: 'fl-1',
        creativeId: 'cr-1',
      },
    ]);
  });

  it('holds a threshold to its exact byte, and a gap anywhere before it to nothing', () => {
    const m = measure({
      decisions: [
        decision({ listenerKey: 'lk-a' }),
        decision({ listenerKey: 'lk-b' }),
        decision({ listenerKey: 'lk-c' }),
        decision({ listenerKey: 'lk-d' }),
        // A three-byte slot: half of it rounds UP to two bytes, 1 000–1 001.
        ...['lk-e', 'lk-f'].map((listenerKey) =>
          decision({
            listenerKey,
            creatives: [{ slotId: 'odd', flightId: 'fl-3', creativeId: 'cr-3', firstByte: 1_000, lastByte: 1_002 }],
          }),
        ),
      ],
      deliveries: [
        // a: the minute's last byte, 240 999, and the mid-roll's half, through 529 999.
        delivery(0, 240_999, { listenerKey: 'lk-a' }),
        delivery(500_000, 529_999, { listenerKey: 'lk-a' }),
        // b: one byte short of each.
        delivery(0, 240_998, { listenerKey: 'lk-b' }),
        delivery(500_000, 529_998, { listenerKey: 'lk-b' }),
        // c: everything except byte 150 001 — past the pre-roll's half, inside the minute.
        delivery(0, 150_000, { listenerKey: 'lk-c' }),
        delivery(150_002, 999_999, { listenerKey: 'lk-c' }),
        // d: asked for the whole file and dropped the connection after 200 000 bytes.
        delivery(0, 999_999, { listenerKey: 'lk-d', status: 200, bytesSent: 200_000 }),
        delivery(1_000, 1_001, { listenerKey: 'lk-e' }),
        delivery(1_000, 1_000, { listenerKey: 'lk-f' }),
      ],
      rule,
    });
    expect(m.downloads.map((d) => d.listenerKey)).toEqual(['lk-a']);
    expect(slots(m)).toEqual(['lk-a:mid', 'lk-a:pre', 'lk-b:pre', 'lk-c:mid', 'lk-c:pre', 'lk-d:pre', 'lk-e:odd']);
    expect(m.coverage.find((c) => c.listenerKey === 'lk-d')?.ranges).toEqual([[0, 199_999]]);
  });

  it('a file shorter than the minute is a download when all of it was sent', () => {
    const short = decision({ fileBytes: 100_000, creatives: [] });
    const m = measure({
      decisions: [short, { ...short, listenerKey: 'lk-b' }],
      deliveries: [delivery(0, 99_999), delivery(0, 99_998, { listenerKey: 'lk-b' })],
      rule,
    });
    expect(m.downloads.map((d) => d.listenerKey)).toEqual(['lk-a']);
  });

  it('counts each at most once per listener, episode and UTC day, in any record order', () => {
    const decisions = [
      decision(),
      // The same listener and episode through a second stitched file, the same day.
      decision({ combo: 'ep-114.v3+c1', occurredAt: '2026-12-01T20:00:00.000Z' }),
      // And the next day, under the same key string: a new day counts again.
      decision({ occurredAt: '2026-12-02T09:00:00.000Z' }),
    ];
    const deliveries = [
      delivery(0, 999_999),
      delivery(0, 999_999, { occurredAt: '2026-12-01T12:00:00.000Z' }),
      delivery(0, 999_999, { combo: 'ep-114.v3+c1', occurredAt: '2026-12-01T20:00:01.000Z' }),
      delivery(0, 999_999, { occurredAt: '2026-12-02T09:00:01.000Z' }),
    ];
    const m = measure({ decisions, deliveries, rule });
    expect(m.downloads.map((d) => `${d.day}:${d.combo}`)).toEqual(['2026-12-01:ep-114.v2+c1', '2026-12-02:ep-114.v2+c1']);
    expect(m.impressions.map((i) => `${i.day}:${i.slotId}`)).toEqual([
      '2026-12-01:mid',
      '2026-12-01:pre',
      '2026-12-02:mid',
      '2026-12-02:pre',
    ]);
    expect(measure({ decisions: [...decisions].reverse(), deliveries: [...deliveries].reverse(), rule })).toEqual(m);
  });

  it('reports every delivery it does not count, by reason', () => {
    const m = measure({
      decisions: [
        decision(),
        decision({ occurredAt: '2026-12-01T23:59:59.000Z', listenerKey: 'lk-late' }),
        // Two decisions for one combo, listener and day that disagree on where a slot is.
        decision({ listenerKey: 'lk-x' }),
        decision({
          listenerKey: 'lk-x',
          creatives: [{ slotId: 'pre', flightId: 'fl-1', creativeId: 'cr-1', firstByte: 2_000, lastByte: 121_999 }],
        }),
      ],
      deliveries: [
        delivery(0, 999_999, { uaFamily: 'CRAWLERBOT' }),
        delivery(0, 999_999, { status: 304, bytesSent: 0 }),
        delivery(0, 999_999, { status: 416, bytesSent: 0 }),
        // Past midnight UTC: the decision was yesterday's, so this one has none.
        delivery(0, 999_999, { listenerKey: 'lk-late', occurredAt: '2026-12-02T00:00:01.000Z' }),
        delivery(0, 999_999, { listenerKey: 'lk-x' }),
        // A range past the file's end: counted to the last byte, and named.
        delivery(900_000, 1_200_000),
      ],
      rule,
    });
    expect(m.findings).toEqual({
      botDeliveries: 1,
      nonAudioStatus: 2,
      unmatchedDeliveries: 1,
      conflictedDeliveries: 1,
      beyondFile: 1,
    });
    expect(m.downloads).toEqual([]);
    expect(m.coverage.map((c) => c.ranges)).toEqual([[[900_000, 999_999]]]);
  });

  it('refuses records whose day or bytes cannot be trusted', () => {
    const refused = [
      decisionRecordSchema.safeParse({ ...decision(), occurredAt: '2026-12-01T08:00:00+01:00' }),
      decisionRecordSchema.safeParse({ ...decision(), contentStartByte: 1_000_000 }),
      decisionRecordSchema.safeParse(
        decision({ creatives: [{ slotId: 'pre', flightId: 'f', creativeId: 'c', firstByte: 10, lastByte: 1_000_000 }] }),
      ),
      decisionRecordSchema.safeParse(
        decision({
          creatives: [
            { slotId: 'pre', flightId: 'f', creativeId: 'c', firstByte: 10, lastByte: 20 },
            { slotId: 'pre', flightId: 'g', creativeId: 'd', firstByte: 30, lastByte: 40 },
          ],
        }),
      ),
      deliveryRecordSchema.safeParse(delivery(500, 499)),
      deliveryRecordSchema.safeParse(delivery(-1, 499)),
    ];
    expect(refused.map((r) => r.success)).toEqual([false, false, false, false, false, false]);
    expect(decisionRecordSchema.safeParse(decision()).success).toBe(true);
    expect(deliveryRecordSchema.safeParse(delivery(0, 99)).success).toBe(true);
  });

  it('records the rule as the bot list and threshold rows a counted run already accepts', async () => {
    const states = await ruleStatesOf(rule);
    expect(states.map((s) => [s.kind, s.identifier])).toEqual([
      ['bot_list', 'bots-2026-12'],
      ['threshold', 'dai-2026-12'],
    ]);
    // The same list reordered and re-cased is the same list; an edit under the same name is not.
    const reordered = await ruleStatesOf({ ...rule, botList: { ...rule.botList, uaFamilies: ['feedfetcher', 'CrawlerBot'] } });
    const edited = await ruleStatesOf({ ...rule, botList: { ...rule.botList, uaFamilies: ['CrawlerBot'] } });
    const stricter = await ruleStatesOf({ ...rule, impressionPercent: 75 });
    expect(reordered).toEqual(states);
    expect(edited[0]!.contentHash).not.toBe(states[0]!.contentHash);
    expect(stricter[0]).toEqual(states[0]);
    expect(stricter[1]!.contentHash).not.toBe(states[1]!.contentHash);
    expect(tockOperations['tock/count-run'].input.safeParse({ runId: 'run-1', rules: states }).success).toBe(true);
  });
});
