/**
 * The pacing read-back (#3712): impressions so far per flight and campaign, a day that has
 * not closed kept apart from the days that are final.
 *
 * Counts are invoiced against, so two things are held here. A number is `final` only through
 * a recorded final, which the module refuses before its day has ended; and a read answers from
 * what is stored, never from the clock, so asking twice gives the same answer.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { manualClock } from '@substrat-run/kernel';
import { IAB_DEFAULT_THRESHOLDS, ruleHashOf, ruleStatesOf, type CoverageRule } from '../src/measurement.js';
import { runDueMeasurements } from '../src/measurement-schedule.js';
import { bucket, fixtureObjects } from './dai-bucket.js';
import { buildHost, seed } from '../src/seed.js';

interface Pacing {
  final: { days: string[]; undimensionedDays: string[]; rows: unknown[]; totals: { impressions: number } };
  provisional: {
    days: { day: string; asOf: string }[];
    undimensionedDays: string[];
    rows: unknown[];
    totals: { impressions: number };
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const rules = [
  { kind: 'bot_list', identifier: 'bots-2026-12', contentHash: 'b1' },
  { kind: 'threshold', identifier: 'dai-2026-12', contentHash: 't1' },
];
const findings = { botDeliveries: 0, nonAudioStatus: 0, unmatchedDeliveries: 0, conflictedDeliveries: 0, beyondFile: 0 };
const counted = (day: string, impressions: number, hash: string) => ({
  day,
  inputHash: `sha256:${hash.repeat(64)}`,
  objects: [],
  rules,
  downloads: 0,
  impressions,
  findings,
});
const imp = (campaignId: string | null, flightId: string, count: number) => ({
  showId: null,
  episodeId: 'ep-1',
  campaignId,
  flightId,
  creativeId: `cr-${flightId}`,
  count,
});

async function workspace(start: string) {
  const clock = manualClock(start);
  const dir = mkdtempSync(join(tmpdir(), 'tock-pacing-'));
  dirs.push(dir);
  const host = buildHost(dir, clock.read);
  const world = await seed(host);
  const as = (p: typeof world.tomas) => host.getScope(p.principal, world.tenant, world.scope);
  const left = (day: string) => {
    const db = new Database(join(dir, `${world.tenant}__${world.scope}.sqlite`), { readonly: true });
    try {
      return (db.prepare('SELECT COUNT(*) AS n FROM tock_provisional_measurement_counts WHERE day = ?').get(day) as { n: number }).n;
    } finally {
      db.close();
    }
  };
  return { clock, tomas: await as(world.tomas), wren: await as(world.wren), left };
}

describe('the pacing read', () => {
  it('reads the newest count of an open day, apart from the days that are final', async () => {
    const { clock, tomas, wren, left } = await workspace('2026-12-10T08:00:00.000Z');
    const ruleHash = await ruleHashOf(rules as Parameters<typeof ruleHashOf>[0]);
    const provisional = (input: object) => tomas.invoke<{ recorded: boolean }>('tock/record-provisional-measurement', input);
    const pacing = (by: string, from = '2026-12-08', to = '2026-12-10') =>
      wren.invoke<Pacing>('tock/pacing-read', { ruleHash, from, to, by });

    // Yesterday: counted provisionally at 23:00, then closed and made final.
    expect(
      (await provisional({ ...counted('2026-12-09', 3, 'a'), breakdown: { downloads: [], impressions: [imp('cmp-1', 'fl-1', 3)] } })).recorded,
    ).toBe(true);
    // Today: an early count, then a later one that saw more.
    await provisional({ ...counted('2026-12-10', 2, 'b'), breakdown: { downloads: [], impressions: [imp('cmp-1', 'fl-1', 2)] } });
    clock.set('2026-12-10T10:00:00.000Z');
    await provisional({
      ...counted('2026-12-10', 5, 'c'),
      breakdown: { downloads: [], impressions: [imp('cmp-1', 'fl-1', 3), imp('cmp-2', 'fl-2', 1), imp(null, 'fl-3', 1)] },
    });
    // The same read again adds nothing and moves nothing.
    expect(
      (await provisional({ ...counted('2026-12-10', 5, 'c'), breakdown: { downloads: [], impressions: [imp('cmp-1', 'fl-1', 3), imp('cmp-2', 'fl-2', 1), imp(null, 'fl-3', 1)] } })).recorded,
    ).toBe(false);

    const open = await pacing('flight');
    expect(open.final).toEqual({ days: [], undimensionedDays: [], rows: [], totals: { impressions: 0 } });
    expect(open.provisional.days).toEqual([
      { day: '2026-12-09', asOf: '2026-12-10T08:00:00.000Z' },
      { day: '2026-12-10', asOf: '2026-12-10T10:00:00.000Z' },
    ]);
    // Only the newest count of a day is read: fl-1 is 3 so far today, not 2 and not 5.
    expect(open.provisional.rows).toEqual([
      { day: '2026-12-09', key: 'fl-1', impressions: 3 },
      { day: '2026-12-10', key: 'fl-1', impressions: 3 },
      { day: '2026-12-10', key: 'fl-2', impressions: 1 },
      { day: '2026-12-10', key: 'fl-3', impressions: 1 },
    ]);
    expect(open.provisional.totals).toEqual({ impressions: 8 });
    expect((await pacing('campaign')).provisional.rows).toEqual([
      { day: '2026-12-09', key: 'cmp-1', impressions: 3 },
      { day: '2026-12-10', key: null, impressions: 1 },
      { day: '2026-12-10', key: 'cmp-1', impressions: 3 },
      { day: '2026-12-10', key: 'cmp-2', impressions: 1 },
    ]);

    // Today cannot be made final, so no open day can reach `final`.
    await expect(
      tomas.invoke('tock/record-final-measurement', { ...counted('2026-12-10', 5, 'c'), breakdown: { downloads: [], impressions: [] } }),
    ).rejects.toMatchObject({ code: 'precondition_failed' });

    // Yesterday closes and is made final with a higher count: from then on it is read as final
    // alone, and its provisional is in no row.
    const finalInput = { ...counted('2026-12-09', 4, 'd'), breakdown: { downloads: [], impressions: [imp('cmp-1', 'fl-1', 4)] } };
    expect((await tomas.invoke<{ recorded: boolean }>('tock/record-final-measurement', finalInput)).recorded).toBe(true);
    const settled = await pacing('flight');
    expect(settled.final).toEqual({
      days: ['2026-12-09'],
      undimensionedDays: [],
      rows: [{ day: '2026-12-09', key: 'fl-1', impressions: 4 }],
      totals: { impressions: 4 },
    });
    expect(settled.provisional.days.map((d) => d.day)).toEqual(['2026-12-10']);
    // The final took its day's provisional breakdown with it; today's is untouched.
    expect(left('2026-12-09')).toBe(0);
    expect(left('2026-12-10')).toBeGreaterThan(0);
    expect(settled.provisional.totals).toEqual({ impressions: 5 });

    // A repeated read gives the same answer, later in the day and the day after.
    clock.set('2026-12-11T01:00:00.000Z');
    expect(await pacing('flight')).toEqual(settled);
  });

  it('names a count recorded without a breakdown, and refuses one that disagrees with its totals', async () => {
    const { tomas, wren } = await workspace('2026-12-10T08:00:00.000Z');
    const ruleHash = await ruleHashOf(rules as Parameters<typeof ruleHashOf>[0]);
    const provisional = (input: object) => tomas.invoke('tock/record-provisional-measurement', input);

    await expect(
      provisional({ ...counted('2026-12-10', 4, 'a'), breakdown: { downloads: [], impressions: [imp('cmp-1', 'fl-1', 3)] } }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(
      wren.invoke('tock/record-provisional-measurement', counted('2026-12-10', 0, 'a')),
    ).rejects.toMatchObject({ code: 'permission_denied' });

    await provisional(counted('2026-12-10', 4, 'a'));
    const read = await wren.invoke<Pacing>('tock/pacing-read', { ruleHash, from: '2026-12-10', to: '2026-12-10', by: 'flight' });
    expect(read.provisional).toMatchObject({ days: [{ day: '2026-12-10' }], undimensionedDays: ['2026-12-10'], rows: [], totals: { impressions: 4 } });
    await expect(
      wren.invoke('tock/pacing-read', { ruleHash, from: '2026-12-10', to: '2026-12-09', by: 'flight' }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it("is fed by the schedule's provisional run, from the day's own records", async () => {
    // Evening of the fixture day: it has not ended, so the schedule counts it provisionally.
    const { clock, tomas, wren } = await workspace('2026-12-01T20:00:00.000Z');
    const rule: CoverageRule = {
      identifier: 'dai-2026-12',
      botList: { identifier: 'bots-2026-12', uaFamilies: ['CrawlerBot'] },
      ...IAB_DEFAULT_THRESHOLDS,
    };
    const { source } = bucket(fixtureObjects());
    const policy = { settleMs: 2 * 60 * 60_000, provisionalEveryMs: 60 * 60_000, lookbackDays: 1 };
    const ran = await runDueMeasurements({ scope: tomas, source, tenantId: 'tenant-a', rule, now: clock.now(), policy });
    expect(ran.filter((r) => r.kind === 'provisional').map((r) => r.day)).toEqual(['2026-12-01']);

    const ruleHash = await ruleHashOf(await ruleStatesOf(rule));
    const read = await wren.invoke<Pacing>('tock/pacing-read', { ruleHash, from: '2026-12-01', to: '2026-12-01', by: 'flight' });
    expect(read.final.days).toEqual([]);
    expect(read.provisional.rows).toEqual([
      { day: '2026-12-01', key: 'fl-1', impressions: 1 },
      { day: '2026-12-01', key: 'fl-2', impressions: 1 },
    ]);
    expect(read.provisional.totals).toEqual({ impressions: 2 });
  });
});
