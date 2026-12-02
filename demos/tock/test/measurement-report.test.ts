/**
 * Final ad-insertion counts read back by campaign, flight, creative, episode and show (#3712,
 * concept section 14).
 *
 * The fixture day (`tenant-a`, 2026-12-01) is the one `measurement-source.test.ts` counts: one
 * download of ep-114 (lk-a), and two impressions — lk-a's pre-roll (fl-1, cr-1) and lk-b's
 * mid-roll (fl-2, cr-2). Its records name no show and no campaign, so those report as null.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { manualClock } from '@substrat-run/kernel';
import { IAB_DEFAULT_THRESHOLDS, ruleHashOf, ruleStatesOf, type CoverageRule } from '../src/measurement.js';
import { runDueMeasurements, type SchedulePolicy } from '../src/measurement-schedule.js';
import { buildHost, seed } from '../src/seed.js';
import { bucket, fixtureObjects } from './dai-bucket.js';

const rule: CoverageRule = {
  identifier: 'dai-2026-12',
  botList: { identifier: 'bots-2026-12', uaFamilies: ['CrawlerBot'] },
  ...IAB_DEFAULT_THRESHOLDS,
};
const HOUR = 60 * 60_000;
const policy: SchedulePolicy = { settleMs: 2 * HOUR, provisionalEveryMs: HOUR, lookbackDays: 1 };

interface Report {
  finalDays: string[];
  undimensionedDays: string[];
  rows: { day: string; key: string | null; downloads: number | null; impressions: number }[];
  totals: { downloads: number; impressions: number };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Tomas records; Wren (viewer) reads; Petra is an admin of another tenant and nobody here. */
async function workspace(start: string) {
  const clock = manualClock(start);
  const dir = mkdtempSync(join(tmpdir(), 'tock-report-'));
  dirs.push(dir);
  const host = buildHost(dir, clock.read);
  const world = await seed(host);
  const as = (p: typeof world.tomas) => host.getScope(p.principal, world.tenant, world.scope);
  return { clock, tomas: await as(world.tomas), wren: await as(world.wren), petra: await as(world.petra) };
}

describe('the measurement report', () => {
  it('reads a scheduled final by each dimension, and never a provisional', async () => {
    const { clock, tomas, wren, petra } = await workspace('2026-12-02T03:00:00.000Z');
    const { source } = bucket(fixtureObjects());
    const ran = await runDueMeasurements({ scope: tomas, source, tenantId: 'tenant-a', rule, now: clock.now(), policy });
    expect(ran.map(({ kind, day, status }) => [kind, day, status])).toEqual([
      ['final', '2026-12-01', 'recorded'],
      ['provisional', '2026-12-02', 'recorded'],
    ]);

    const ruleHash = await ruleHashOf(await ruleStatesOf(rule));
    const report = (by: string) =>
      wren.invoke<Report>('tock/measurement-report', { ruleHash, from: '2026-11-30', to: '2026-12-02', by });
    const rowsBy = async (by: string) => (await report(by)).rows.map((r) => [r.day, r.key, r.downloads, r.impressions]);

    // 2026-12-02 has a provisional count and no final: it is in no row and not a final day.
    const byFlight = await report('flight');
    expect(byFlight).toMatchObject({ finalDays: ['2026-12-01'], undimensionedDays: [], totals: { downloads: 1, impressions: 2 } });
    expect(await rowsBy('flight')).toEqual([
      ['2026-12-01', 'fl-1', null, 1],
      ['2026-12-01', 'fl-2', null, 1],
    ]);
    expect(await rowsBy('creative')).toEqual([
      ['2026-12-01', 'cr-1', null, 1],
      ['2026-12-01', 'cr-2', null, 1],
    ]);
    expect(await rowsBy('episode')).toEqual([['2026-12-01', 'ep-114', 1, 2]]);
    // The fixture's records name no show and no campaign, so nothing is attributed to one.
    expect(await rowsBy('show')).toEqual([['2026-12-01', null, 1, 2]]);
    expect(await rowsBy('campaign')).toEqual([['2026-12-01', null, null, 2]]);

    // A principal of another tenant reads nothing here, and a viewer records nothing.
    await expect(
      petra.invoke('tock/measurement-report', { ruleHash, from: '2026-12-01', to: '2026-12-01', by: 'flight' }),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('holds a breakdown to its totals, and names finals recorded without one', async () => {
    const { tomas, wren } = await workspace('2026-12-10T12:00:00.000Z');
    const rules = [
      { kind: 'bot_list', identifier: 'bots-2026-12', contentHash: 'b1' },
      { kind: 'threshold', identifier: 'dai-2026-12', contentHash: 't1' },
    ];
    const ruleHash = await ruleHashOf(rules as Parameters<typeof ruleHashOf>[0]);
    const counted = (day: string, downloads: number, impressions: number, hash: string) => ({
      day,
      inputHash: `sha256:${hash.repeat(64)}`,
      objects: [],
      rules,
      downloads,
      impressions,
      findings: { botDeliveries: 0, nonAudioStatus: 0, unmatchedDeliveries: 0, conflictedDeliveries: 0, beyondFile: 0 },
    });
    const final = (input: object) => tomas.invoke<{ recorded: boolean }>('tock/record-final-measurement', input);
    const breakdown = {
      downloads: [
        { showId: 'show-harbour', episodeId: 'ep-114', count: 2 },
        { showId: null, episodeId: 'ep-200', count: 1 },
      ],
      impressions: [
        { showId: 'show-harbour', episodeId: 'ep-114', campaignId: 'cmp-spring', flightId: 'fl-1', creativeId: 'cr-1', count: 3 },
        { showId: 'show-harbour', episodeId: 'ep-114', campaignId: 'cmp-spring', flightId: 'fl-1', creativeId: 'cr-9', count: 1 },
        { showId: null, episodeId: 'ep-200', campaignId: null, flightId: 'fl-2', creativeId: 'cr-2', count: 2 },
      ],
    };

    // A breakdown that is not the totals beside it, or names an entry twice, records nothing.
    await expect(final({ ...counted('2026-12-04', 3, 5, 'a'), breakdown })).rejects.toMatchObject({ code: 'validation_failed' });
    const twice = { ...breakdown, downloads: [breakdown.downloads[0], { ...breakdown.downloads[0], count: 1 }] };
    await expect(final({ ...counted('2026-12-04', 3, 6, 'a'), breakdown: twice })).rejects.toMatchObject({
      code: 'validation_failed',
    });
    // A viewer records no breakdown either.
    await expect(
      wren.invoke('tock/record-final-measurement', { ...counted('2026-12-04', 3, 6, 'a'), breakdown }),
    ).rejects.toMatchObject({ code: 'permission_denied' });

    expect((await final({ ...counted('2026-12-04', 3, 6, 'a'), breakdown })).recorded).toBe(true);
    // A final without a breakdown keeps its totals; one with nothing counted is missing nothing.
    expect((await final(counted('2026-12-05', 4, 7, 'b'))).recorded).toBe(true);
    expect((await final(counted('2026-12-06', 0, 0, 'c'))).recorded).toBe(true);
    // Another rule's final on the same day is not this rule's number.
    const other = rules.map((r) => (r.kind === 'threshold' ? { ...r, contentHash: 't2' } : r));
    expect((await final({ ...counted('2026-12-04', 3, 6, 'a'), rules: other, breakdown })).recorded).toBe(true);

    const report = (by: string, from = '2026-12-01', to = '2026-12-09') =>
      wren.invoke<Report>('tock/measurement-report', { ruleHash, from, to, by });
    const byCampaign = await report('campaign');
    expect(byCampaign).toMatchObject({
      finalDays: ['2026-12-04', '2026-12-05', '2026-12-06'],
      undimensionedDays: ['2026-12-05'],
      totals: { downloads: 7, impressions: 13 },
    });
    expect(byCampaign.rows).toEqual([
      { day: '2026-12-04', key: null, downloads: null, impressions: 2 },
      { day: '2026-12-04', key: 'cmp-spring', downloads: null, impressions: 4 },
    ]);
    expect((await report('show')).rows).toEqual([
      { day: '2026-12-04', key: null, downloads: 1, impressions: 2 },
      { day: '2026-12-04', key: 'show-harbour', downloads: 2, impressions: 4 },
    ]);
    expect((await report('creative')).rows.map((r) => [r.key, r.impressions])).toEqual([
      ['cr-1', 3],
      ['cr-2', 2],
      ['cr-9', 1],
    ]);
    // The range is inclusive at both ends, and one that ends before it starts is refused.
    expect((await report('episode', '2026-12-05', '2026-12-05')).finalDays).toEqual(['2026-12-05']);
    await expect(report('episode', '2026-12-05', '2026-12-04')).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
