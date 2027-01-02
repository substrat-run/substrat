/**
 * D-79: a tenant at rest costs storage only, held as numbers. An app nobody uses, on the code as it is:
 * both of the control plane's crons at every tick `wrangler.jsonc` gives them, every alarm any object sets,
 * and the app's own sweeper and scope. An object that belongs to one tenant, app or scope is evicted once
 * idle, so its next wake pays its constructor. The clock is faked and nothing is timed: every number is a
 * count.
 *
 * `BUDGET` is what it costs today. A change that makes any number larger fails here. A smaller one passes
 * and prints what to lower.
 *
 * To lower a budget, in the change that made the number smaller: `pnpm build`, then
 * `pnpm --filter @substrat-run/control-plane exec vitest run -c vitest.idle-day.config.ts`. The output
 * lists each smaller number as `name: budget → measured` (in CI it is also a warning on the run). Write the
 * measured number into `BUDGET`. A missing entry counts as 0, so delete a call that reached 0, and an
 * object whose four numbers all did. Lower it after merging main, so the number holds both changes.
 *
 * Counted: two hours, not a day (`COUNTED`). The hour after the install has the routine, and the clock
 * jumps to the hour a day after the install, when the once-a-day work is due. Nothing is multiplied: a
 * number is what those two hours did. The window was chosen by counting a whole day hour by hour, where
 * the other hours repeated the routine. A scope prunes its outbox at an hour of the day hashed from its id,
 * so the id is fixed to one that prunes in the second hour (`SCOPE_ID`, in `day.ts` with the clock itself). Not seen with two hours: work tied
 * to another hour of the day; the directory's routine counts moving by a few per cent over its first hours;
 * and the daily pass has two hours of history to work through here, not a day's.
 *
 * Switches: production's, as its deploy configuration states them. The control plane gets the top-level
 * `vars` of `wrangler.jsonc` (workerd reads the file) and the pipelines of `wrangler.deploy.json`. A switch
 * those leave out is off, among them the ones only `env.test` turns on, and so is one set as a secret. The
 * app gets what an upload binds on every script: `SUBSTRAT_PURGE_DUE=event`, `SUBSTRAT_CADENCE_DUE=alarm`,
 * the supplied sweeper and the drain prompt; no `SUBSTRAT_READ_SIGNALS`.
 *
 * Not measured (D-79). Local workerd has no figure for duration, CPU, memory, stored bytes, the edge, what
 * a binding costs behind a call, or the rows a D1 statement reads. This suite leaves out the number of
 * requests between Durable Objects, the start of the shared platform objects (`SHARED`), a delivery broker
 * (the app sends and receives no events and none is supplied), and whatever runs only with a production
 * secret. Eviction is its assumption too: it drops an object after the idle time Cloudflare documents, which
 * workerd does not do on a faked clock. The app's entry is a stand-in (`worker.ts`): of
 * `tools/platform-entry-emit.mts` it follows the sweeper's interval and option names, so another change to
 * that emitter is not seen. The meter does not count `getAlarm` or `deleteAll`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { behind, COUNTED, endDays, HOUR, install, INSTALLED, judge, measured, meter, MIDNIGHT, run, type Budget } from './day.js';
import { suppliedSweeper } from './worker.js';

/**
 * The two counted hours, per Durable Object class and per call that leaves the platform's own code.
 * `read`/`written` are rows, `alarms` alarms fired, `wakes` instants in which an object did anything.
 * A fleet of one tenant, one app and one scope; the platform's own fixed work is in these numbers too.
 * `app switch holds` is the app's one object for rewind holds, of the scope's class: one per app, not per scope.
 */
const BUDGET: Budget = {
  objects: {
    'app scope':        { read:   3356, written:  141, alarms: 13, wakes:  77 },
    'app sweeper':      { read:    144, written:   84, alarms: 60, wakes:  60 },
    'app switch holds': { read:    900, written:   60, alarms:  0, wakes:  60 },
    'directory':        { read: 53_704, written: 1026, alarms:  0, wakes:  17 },
    'drain kick':       { read:    124, written:  172, alarms: 24, wakes:  64 },
    'due index':        { read:     61, written:   27, alarms:  0, wakes:   9 },
    'tenant due work':  { read:     11, written:    9, alarms:  1, wakes:   2 },
  },
  calls: {
    'cron */15 * * * *': 8,
    'cron */3 * * * *': 40,
    'platform to app: GET /internal/attachment-size': 1,
    'platform to app: GET /internal/database-size': 1,
    'platform to app: GET /internal/platform-requests': 32,
    'platform to app: GET /internal/undrained-events': 8,
    'platform to app: POST /internal/platform-requests/route-due': 12,
    'platform to app: POST /internal/platform-requests/settle': 13,
    'platform to app: POST /internal/prune-drained': 8,
    'app to platform: drain prompt': 12,
    'app schedule idle/daily': 1,
    'AUTH_DB.all': 40,
    'DIRECTORY_BACKUPS.get': 1,
    'DIRECTORY_BACKUPS.list': 10,
    'DIRECTORY_BACKUPS.put': 11,
    'DIRECTORY_LAKE_STREAM.send': 8,
    'SCOPE_BACKUPS.list': 8,
    'REVIEW_SOURCES.list': 8,
    'PLATFORM_OBJECT_WORK.writeDataPoint': 248,
  },
};

beforeAll(() => install('object'), 120_000);
afterAll(endDays);

// Three hours of ticks are run one instant at a time, so this is over the two seconds a workerd test is
// allowed. The counts do not depend on how long it takes.
describe('an app nobody uses (D-79)', () => {
  it('reads, writes, wakes and calls no more than its budget', async ({ annotate }) => {
    // The supplied sweeper is built with these options; a new one there has to be mirrored in this world.
    expect(suppliedSweeper.options).toEqual(['intervalMs', 'scriptPulse', 'sleepToNet', 'versionId']);
    const quiet = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(console, 'info')];
    for (const spy of quiet) spy.mockImplementation(() => {});

    await run(INSTALLED, MIDNIGHT);
    meter.counting = true;
    meter.statements.clear();
    for (const from of COUNTED) await run(from, from + HOUR);
    meter.counting = false;
    for (const spy of quiet) spy.mockRestore();

    // Both hours happened, the daily work among them: a meter that counts nothing would be under every budget.
    expect(meter.calls.get('app schedule idle/daily')).toBe(1);
    for (const owner of ['app scope', 'directory']) expect(meter.objects.get(owner)?.read ?? 0, owner).toBeGreaterThan(0);

    const { objects, calls } = measured();
    console.log(`idle day: ${JSON.stringify({ objects, calls }, null, 2)}`);
    const { over, under } = judge(BUDGET);
    if (under.length > 0) {
      const ask = `The idle app costs less than its budget. Lower BUDGET in apps/control-plane/test/idle-day/idle-day.test.ts:\n${under.join('\n')}`;
      console.log(ask);
      await annotate(ask, 'warning');
    }
    expect(
      over,
      `An app nobody uses got more expensive. D-79: a change that adds a cost at rest says so in its PR, with the cost at 100,000 tenants, and needs the owner's approval before BUDGET is raised.\n${over.join('\n')}\n\n${behind(over)}`,
    ).toEqual([]);
  }, 180_000);
});
