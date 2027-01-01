/**
 * D-79 for a scope that runs as a facet (`docs/architecture/scope-facets.md`): the idle day of `idle-day.test.ts`,
 * the same two hours, clock and counter, with the one app's scope started in a facet behind the platform's
 * supervisor. No deployed app runs this way by default; the budget holds what it would cost at rest, so a
 * change that wakes a facet scope for nothing fails here. How to read and lower it: `idle-day.test.ts`.
 *
 * The app runs both classes, as an entry declaring `scopes: "new-supervised"` does, so four objects are its own:
 *
 * - `app supervisor`: takes every call, and holds the one alarm. It is armed before anything commits, so a visit
 *   that commits costs an alarm written and, 30 s later, a wake. A visit that finds nothing to write costs neither:
 *   its calls are reads, or have the facet ask for the alarm before their first write (`SUPERVISED_ARMING`).
 * - `app facet`: the kernel, the app and the data. It never sets an alarm. Its `requests` are the supervisor's calls.
 * - `app scope`: the object form's object, which holds no data here, only which class serves the scope. A script
 *   isolate that just started asks it once, and here the isolate starts again whenever its objects are idle. Where
 *   Cloudflare keeps the isolate it is not asked at all (`SUBSTRAT_PROBE_FACET_COST=facet-kept`, `facet-cost.test.ts`).
 * - `app switch holds`: the app's own object for rewind holds, the same in both forms.
 *
 * Not measured, beside what `idle-day.test.ts` lists: the isolate the facet's code is loaded into (one per release,
 * tenant and app: how often it is loaded, and its startup's CPU), and when Cloudflare drops a facet from memory. It
 * is taken to go with its supervisor, which the suite does by hand, since the test runtime's eviction leaves it.
 * The facet's calls back to its supervisor are not counted.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { behind, COUNTED, endDays, HOUR, install, INSTALLED, judge, measured, meter, MIDNIGHT, run, type Budget } from './day.js';

/** As `idle-day.test.ts`'s: the two counted hours, per Durable Object class and per call that leaves the platform's own code. */
const BUDGET: Budget = {
  objects: {
    'app facet':        { read:   4111, written:  120, alarms:  0, wakes:  83 },
    'app scope':        { read:   1152, written:    0, alarms:  0, wakes:  64 },
    'app supervisor':   { read:    385, written:   54, alarms: 19, wakes:  83 },
    'app sweeper':      { read:    146, written:   84, alarms: 60, wakes:  60 },
    'app switch holds': { read:    900, written:   60, alarms:  0, wakes:  60 },
    'directory':        { read: 53_832, written: 1042, alarms:  0, wakes:  18 },
    'drain kick':       { read:    129, written:  178, alarms: 26, wakes:  66 },
    'due index':        { read:     61, written:   27, alarms:  0, wakes:   9 },
    'tenant due work':  { read:     11, written:    9, alarms:  1, wakes:   2 },
  },
  calls: {
    'app schedule idle/daily': 1,
    'app to platform: drain prompt': 13,
    'AUTH_DB.all': 40,
    'cron */15 * * * *': 8,
    'cron */3 * * * *': 40,
    'DIRECTORY_BACKUPS.get': 1,
    'DIRECTORY_BACKUPS.list': 10,
    'DIRECTORY_BACKUPS.put': 11,
    'DIRECTORY_LAKE_STREAM.send': 8,
    'platform to app: GET /internal/attachment-size': 1,
    'platform to app: GET /internal/database-size': 1,
    'platform to app: GET /internal/platform-requests': 34,
    'platform to app: GET /internal/undrained-events': 8,
    'platform to app: POST /internal/platform-requests/route-due': 13,
    'platform to app: POST /internal/platform-requests/settle': 13,
    'platform to app: POST /internal/prune-drained': 8,
    'PLATFORM_OBJECT_WORK.writeDataPoint': 252,
    'REVIEW_SOURCES.list': 8,
    'SCOPE_BACKUPS.list': 8,
    'SCOPE_LOADER.get': 69,
  },
  /** Calls made to each of the app's objects, its alarms among them. */
  requests: {
    'app facet': 652,
    'app scope': 64,
    'app supervisor': 652,
    'app sweeper': 61,
    'app switch holds': 60,
  },
};

beforeAll(() => install('facet'), 120_000);
afterAll(endDays);

// As long as `idle-day.test.ts`, for its reason: three hours of ticks, one instant at a time.
describe('an app nobody uses, its scope a facet (D-79)', () => {
  it('reads, writes, wakes and calls no more than its budget', async ({ annotate }) => {
    const quiet = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'info')];
    for (const spy of quiet) spy.mockImplementation(() => {});

    await run(INSTALLED, MIDNIGHT);
    meter.counting = true;
    for (const from of COUNTED) await run(from, from + HOUR);
    meter.counting = false;
    for (const spy of quiet) spy.mockRestore();

    // The facet's own counts came out of its isolate, its schedule among them, and it ran on the suite's clock.
    expect(meter.calls.get('app schedule idle/daily')).toBe(1);
    for (const owner of ['app facet', 'app supervisor']) expect(meter.objects.get(owner)?.read ?? 0, owner).toBeGreaterThan(0);

    console.log(`idle day, facet: ${JSON.stringify(measured(), null, 2)}`);
    const { over, under } = judge(BUDGET);
    if (under.length > 0) {
      const ask = `The idle facet scope costs less than its budget. Lower BUDGET in apps/control-plane/test/idle-day/facet-day.test.ts:\n${under.join('\n')}`;
      console.log(ask);
      await annotate(ask, 'warning');
    }
    expect(
      over,
      `A facet scope nobody uses got more expensive. D-79: a change that adds a cost at rest says so in its PR, and needs the owner's approval before BUDGET is raised.\n${over.join('\n')}\n\n${behind(over)}`,
    ).toEqual([]);
  }, 180_000);
});
