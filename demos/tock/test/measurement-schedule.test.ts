/**
 * Final and provisional ad-insertion counts, recorded as a schedule would (#3712, concept
 * section 13), over the checked-in bucket in `test/fixtures/dai` and a manual clock.
 *
 * `tenant-a` has three batches on 2026-12-01 (08:00 twice, 09:00) and one on 2026-12-02. The
 * expected counts are the ones `measurement-source.test.ts` asserts for the same day: one
 * download, two impressions, one bot delivery.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { manualClock } from '@substrat-run/kernel';
import { IAB_DEFAULT_THRESHOLDS, type CoverageRule } from '../src/measurement.js';
import { dueRuns, runDueMeasurements, type SchedulePolicy } from '../src/measurement-schedule.js';
import { buildHost, seed } from '../src/seed.js';
import { bucket, fixtureObjects } from './dai-bucket.js';

const rule: CoverageRule = {
  identifier: 'dai-2026-12',
  botList: { identifier: 'bots-2026-12', uaFamilies: ['CrawlerBot'] },
  ...IAB_DEFAULT_THRESHOLDS,
};
const HOUR = 60 * 60_000;
const policy: SchedulePolicy = { settleMs: 2 * HOUR, provisionalEveryMs: HOUR, lookbackDays: 1 };

const A_08_1 = 'tenant-a/logs/2026/12/01/08/batch-0001.ndjson';
const A_08_2 = 'tenant-a/logs/2026/12/01/08/batch-0002.ndjson';
const A_09_1 = 'tenant-a/logs/2026/12/01/09/batch-0001.ndjson';
const A_0202 = 'tenant-a/logs/2026/12/02/00/batch-0001.ndjson';

interface Measured {
  id: string;
  day: string;
  rule_hash: string;
  input_hash: string;
  objects_json: string;
  downloads: number;
  impressions: number;
  findings_json: string;
  recorded_at: string;
  recorded?: boolean;
}
interface Page {
  entries: Measured[];
  nextCursor: string | null;
  total: number;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A seeded workspace on its own clock. Tomas runs the schedule; Wren only reads. */
async function workspace(start: string) {
  const clock = manualClock(start);
  const dir = mkdtempSync(join(tmpdir(), 'tock-schedule-'));
  dirs.push(dir);
  const host = buildHost(dir, clock.read);
  const world = await seed(host);
  const tomas = await host.getScope(world.tomas.principal, world.tenant, world.scope);
  const wren = await host.getScope(world.wren.principal, world.tenant, world.scope);
  return { clock, tomas, wren };
}

describe('scheduled ad-insertion counts', () => {
  it('counts a day provisionally as it fills, then once as final after it settles', async () => {
    const { clock, tomas, wren } = await workspace('2026-12-01T08:30:00.000Z');
    const all = fixtureObjects();
    const live = new Map<string, Uint8Array>();
    const arrive = (...keys: string[]) => keys.forEach((k) => live.set(k, all.get(k)!));
    const { source } = bucket(live);
    const run = () => runDueMeasurements({ scope: tomas, source, tenantId: 'tenant-a', rule, now: clock.now(), policy });

    // 08:30 — yesterday closed 8½ hours ago with nothing in it, and today has one batch.
    arrive(A_08_1);
    const first = await run();
    expect(first.map(({ kind, day, status }) => [kind, day, status])).toEqual([
      ['final', '2026-11-30', 'recorded'],
      ['provisional', '2026-12-01', 'recorded'],
    ]);

    // 09:00 — the provisional is half an hour old and yesterday is final: nothing is read.
    clock.set('2026-12-01T09:00:00.000Z');
    expect(await run()).toEqual([]);

    // 09:45 — two more batches; a new provisional beside the first, not in place of it.
    arrive(A_08_2, A_09_1);
    clock.set('2026-12-01T09:45:00.000Z');
    const [fuller] = await run();
    expect(fuller).toMatchObject({ kind: 'provisional', day: '2026-12-01', status: 'recorded' });

    // 10:50 — due again, nothing new arrived: the same input answers the stored row.
    clock.set('2026-12-01T10:50:00.000Z');
    expect(await run()).toEqual([{ ...fuller, status: 'unchanged' }]);

    // 01:00 the next day — 2026-12-01 has ended but is still settling, so it stays provisional.
    arrive(A_0202);
    clock.set('2026-12-02T01:00:00.000Z');
    expect((await run()).map(({ kind, day, status }) => [kind, day, status])).toEqual([
      ['provisional', '2026-12-02', 'recorded'],
    ]);

    // 02:00, exactly settled — final, from the same three objects the last provisional read.
    clock.set('2026-12-02T02:00:00.000Z');
    const settled = await run();
    expect(settled.map(({ kind, day, status }) => [kind, day, status])).toEqual([
      ['final', '2026-12-01', 'recorded'],
      ['provisional', '2026-12-02', 'unchanged'],
    ]);
    expect(settled[0]).toMatchObject({ inputHash: (fuller as { inputHash: string }).inputHash });

    // A batch for 2026-12-01 that lands after its final changes nothing: the day is not read again.
    live.set('tenant-a/logs/2026/12/01/23/batch-late.ndjson', all.get(A_09_1)!);
    clock.set('2026-12-02T03:30:00.000Z');
    expect((await run()).map(({ kind, day }) => [kind, day])).toEqual([['provisional', '2026-12-02']]);

    // The finals: one per closed day, the empty day named by its input all the same.
    const finals = await wren.invoke<Page>('tock/list-final-measurements', { sort: 'day' });
    expect(finals.total).toBe(2);
    expect(finals.entries.map((f) => [f.day, JSON.parse(f.objects_json).length, f.downloads, f.impressions])).toEqual([
      ['2026-11-30', 0, 0, 0],
      ['2026-12-01', 3, 1, 2],
    ]);
    expect(JSON.parse(finals.entries[1]!.findings_json)).toMatchObject({ botDeliveries: 1 });

    // The provisionals for 2026-12-01 are kept, apart from its final: one per distinct read.
    const provisional = await wren.invoke<Page>('tock/list-provisional-measurements', { day: '2026-12-01' });
    expect(provisional.entries.map((p) => [p.recorded_at, JSON.parse(p.objects_json).length])).toEqual([
      ['2026-12-01T08:30:00.000Z', 1],
      ['2026-12-01T09:45:00.000Z', 3],
    ]);
    expect(provisional.entries.map((p) => p.id)).not.toContain(finals.entries[1]!.id);
  });

  it('records a final once per day and rule, refuses a changed input, and keeps provisionals off a final day', async () => {
    const { tomas, wren } = await workspace('2026-12-05T12:00:00.000Z');
    const counted = {
      day: '2026-12-04',
      inputHash: `sha256:${'a'.repeat(64)}`,
      objects: [],
      rules: [
        { kind: 'bot_list', identifier: 'bots-2026-12', contentHash: 'b1' },
        { kind: 'threshold', identifier: 'dai-2026-12', contentHash: 't1' },
      ],
      downloads: 3,
      impressions: 5,
      findings: { botDeliveries: 0, nonAudioStatus: 0, unmatchedDeliveries: 0, conflictedDeliveries: 0, beyondFile: 0 },
    };
    const final = (input: object) => tomas.invoke<Measured>('tock/record-final-measurement', input);
    const provisional = (input: object) => tomas.invoke<Measured>('tock/record-provisional-measurement', input);

    const first = await final(counted);
    expect(first.recorded).toBe(true);
    // The same input again — and under renamed rules that count the same — is the stored row.
    const renamed = counted.rules.map((r) => ({ ...r, identifier: `${r.identifier}-renamed` }));
    expect(await final(counted)).toEqual({ ...first, recorded: false });
    expect(await final({ ...counted, rules: renamed })).toEqual({ ...first, recorded: false });
    // Another input for a day already final is refused; another rule is a final of its own.
    await expect(final({ ...counted, inputHash: `sha256:${'b'.repeat(64)}`, downloads: 4 })).rejects.toMatchObject({ code: 'conflict' });
    const stricter = [counted.rules[0]!, { ...counted.rules[1]!, contentHash: 't2' }];
    expect((await final({ ...counted, rules: stricter })).recorded).toBe(true);
    expect((await wren.invoke<Page>('tock/list-final-measurements', { day: '2026-12-04' })).total).toBe(2);

    // Today has not ended, a rule naming one kind twice is no rule, and a viewer records nothing.
    await expect(final({ ...counted, day: '2026-12-05' })).rejects.toMatchObject({ code: 'precondition_failed' });
    await expect(final({ ...counted, rules: [counted.rules[0], counted.rules[0]] })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(wren.invoke('tock/record-final-measurement', { ...counted, day: '2026-12-03' })).rejects.toMatchObject({
      code: 'permission_denied',
    });

    // A provisional for a final day, or for tomorrow, is refused; today's is kept per input.
    await expect(provisional(counted)).rejects.toMatchObject({ code: 'precondition_failed' });
    await expect(provisional({ ...counted, day: '2026-12-06' })).rejects.toMatchObject({ code: 'precondition_failed' });
    const today = { ...counted, day: '2026-12-05' };
    const morning = await provisional(today);
    expect(await provisional(today)).toEqual({ ...morning, recorded: false });
    expect((await provisional({ ...today, inputHash: `sha256:${'c'.repeat(64)}` })).recorded).toBe(true);
    // None of it reached the finals.
    expect((await wren.invoke<Page>('tock/list-final-measurements', {})).total).toBe(2);
  });

  it('reports a day the reader refuses, records nothing for it, and counts it on a later call', async () => {
    const { clock, tomas } = await workspace('2026-12-02T03:00:00.000Z');
    const { source } = bucket(fixtureObjects());
    const run = (limits?: { maxObjects: number }) =>
      runDueMeasurements({ scope: tomas, source, tenantId: 'tenant-a', rule, now: clock.now(), policy, ...(limits ? { limits } : {}) });

    // 2026-12-01 has three objects, over a budget of two; 2026-12-02 has one.
    expect(await run({ maxObjects: 2 })).toEqual([
      { kind: 'final', day: '2026-12-01', status: 'refused', code: 'too_many_objects' },
      expect.objectContaining({ kind: 'provisional', day: '2026-12-02', status: 'recorded' }),
    ]);
    clock.set('2026-12-02T03:05:00.000Z');
    expect((await run()).map(({ kind, day, status }) => [kind, day, status])).toEqual([['final', '2026-12-01', 'recorded']]);

    // Another rule has nothing recorded yet: the same days are due under it, counted on its own.
    const stricter: CoverageRule = { ...rule, identifier: 'dai-2026-12-strict', impressionPercent: 100 };
    const underStricter = await runDueMeasurements({ scope: tomas, source, tenantId: 'tenant-a', rule: stricter, now: clock.now(), policy });
    expect(underStricter.map(({ kind, day, status }) => [kind, day, status])).toEqual([
      ['final', '2026-12-01', 'recorded'],
      ['provisional', '2026-12-02', 'recorded'],
    ]);
  });

  it('plans finals inside the look-back window only, and holds a day until it has settled', () => {
    const none = { finalDays: [], latestProvisional: null };
    const wide = { ...policy, lookbackDays: 3 };
    expect(dueRuns('2026-12-04T01:59:59.999Z', none, wide)).toEqual([
      { kind: 'final', day: '2026-12-01' },
      { kind: 'final', day: '2026-12-02' },
      { kind: 'provisional', day: '2026-12-04' },
    ]);
    expect(dueRuns('2026-12-04T02:00:00.000Z', { finalDays: ['2026-12-02'], latestProvisional: null }, wide)).toEqual([
      { kind: 'final', day: '2026-12-01' },
      { kind: 'final', day: '2026-12-03' },
      { kind: 'provisional', day: '2026-12-04' },
    ]);
    // A provisional from yesterday does not stand for today.
    expect(
      dueRuns('2026-12-04T00:10:00.000Z', { finalDays: [], latestProvisional: { day: '2026-12-03', recordedAt: '2026-12-03T23:50:00.000Z' } }, { ...policy, lookbackDays: 0 }),
    ).toEqual([{ kind: 'provisional', day: '2026-12-04' }]);
    expect(() => dueRuns('2026-12-04T00:10:00+01:00', none)).toThrow(/UTC instant/);
  });
});
