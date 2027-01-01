/**
 * An opt-in measurement, never part of the gate: what an hour of use costs a scope as one object and as a facet,
 * and what moving a scope into a facet and back costs. Counts only, by the idle day's counter and clock.
 *
 *   SUBSTRAT_PROBE_FACET_COST=<object|facet|facet-kept|move> \
 *     pnpm --filter @substrat-run/control-plane exec vitest run -c vitest.idle-day.config.ts facet-cost
 *
 * One form a run, since a run is one world. `facet-kept` is `facet` with the app's script isolate kept between
 * visits, the cheaper end of what Cloudflare may do. Each prints one line a count: what was measured, the object,
 * and its rows read and written, alarms fired, wakes and requests.
 */
import { runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bindings, endDays, HOUR, install, INSTALLED, measured, meter, MIDNIGHT, MINUTE, run, type Installed, type Use } from './day.js';
import { appEnvOf, hostFor } from './worker.js';

declare const __PROBE_FACET_COST__: string;
const PROBE = __PROBE_FACET_COST__;

const lines: string[] = [];
let installed: Installed;

/** Count what `work` does, and keep it under `name`. */
async function count(name: string, work: () => Promise<unknown>): Promise<void> {
  meter.clear();
  meter.counting = count.on = true;
  await work();
  meter.counting = count.on = false;
  const { objects, requests } = measured();
  for (const [owner, t] of Object.entries(objects)) {
    lines.push(`${name} | ${owner} | ${t.read} | ${t.written} | ${t.alarms} | ${t.wakes} | ${requests[owner] ?? 0}`);
  }
}

count.on = false;

const invoke = async (operation: string) =>
  (await hostFor(appEnvOf(bindings)).getScope(installed.owner, installed.tenant, installed.scope)).invoke(operation, {});

/** One person, three short visits in the hour: three writes and three reads. */
const visits = (hour: number): Use[] => [
  { at: hour + 7 * MINUTE, act: () => invoke('idle/list') },
  { at: hour + 7 * MINUTE + 5_000, act: () => invoke('idle/add') },
  { at: hour + 31 * MINUTE, act: () => invoke('idle/list') },
  { at: hour + 31 * MINUTE + 4_000, act: () => invoke('idle/add') },
  { at: hour + 52 * MINUTE, act: () => invoke('idle/list') },
  { at: hour + 52 * MINUTE + 9_000, act: () => invoke('idle/add') },
];

let planted = 0;
/** `n` more items in the object form, each with the shipped event that announced it: the scope's own one, copied. */
const plant = (n: number) => {
  const scopes = bindings.APP_SCOPE as DurableObjectNamespace;
  return runInDurableObject(scopes.get(scopes.idFromName(installed.scope)), (_i, { storage: { sql } }) => {
    const columns = (sql.exec(`SELECT name FROM pragma_table_info('_substrat_outbox')`).toArray() as { name: string }[]).map((c) => c.name);
    const id = `substr(o.id, 1, 20) || printf('%06d', n.i)`;
    const made: Record<string, string> = { id, entity_id: id, drained_at: 'o.occurred_at' };
    const rows = `WITH RECURSIVE n(i) AS (SELECT ${planted + 1} UNION ALL SELECT i + 1 FROM n WHERE i < ${planted + n})`;
    planted += n;
    sql.exec(
      `INSERT INTO _substrat_outbox (${columns.join(', ')}) ${rows}
       SELECT ${columns.map((c) => made[c] ?? `o.${c}`).join(', ')} FROM n, (SELECT * FROM _substrat_outbox WHERE type = 'idle.added' LIMIT 1) o`,
    );
    sql.exec(`INSERT INTO idle_items (id, expires_at) SELECT entity_id, NULL FROM _substrat_outbox WHERE entity_id NOT IN (SELECT id FROM idle_items) AND type = 'idle.added'`);
    return sql.exec('SELECT COUNT(*) AS n FROM idle_items').one().n as number;
  });
};

const quiet = () => {
  for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {});
};

describe.skipIf(PROBE === '')(`what a facet costs: ${PROBE}`, () => {
  beforeAll(async () => {
    installed = await install(PROBE === 'move' ? 'both' : PROBE === 'object' ? 'object' : 'facet', { keepScript: PROBE === 'facet-kept' });
  }, 120_000);
  afterAll(() => {
    endDays();
    console.log(`measured | object | read | written | alarms | wakes | requests\n${lines.join('\n')}`);
  });

  it.skipIf(PROBE === 'move')('an idle hour, and one somebody uses', async () => {
    quiet();
    await run(INSTALLED, MIDNIGHT);
    await count('idle hour', () => run(MIDNIGHT, MIDNIGHT + HOUR));
    await count('hour in use', () => run(MIDNIGHT + HOUR, MIDNIGHT + 2 * HOUR, visits(MIDNIGHT + HOUR)));
    expect(await invoke('idle/list')).toHaveLength(3);
  }, 300_000);

  it.skipIf(PROBE !== 'move')('a move into a facet and back, of a small and a medium scope', async () => {
    quiet();
    await run(INSTALLED, MIDNIGHT);
    let now = MIDNIGHT;
    /** One act in an instant of its own, between two visits of the sweeper, the scope's objects idle before it. */
    const once = async (act: () => Promise<unknown>) => {
      const at = Math.ceil((now + 1) / (2 * MINUTE)) * 2 * MINUTE + 75_000;
      meter.counting = false;
      await run(now + 1, at);
      meter.counting = count.on;
      await run(at, at + 1, [{ at, act }]);
      now = at;
    };
    const host = () => hostFor(appEnvOf(bindings));
    await once(() => invoke('idle/add'));
    for (const [size, more] of [['small', 19], ['medium', 1_980]] as const) {
      const items = await plant(more);
      await once(() => invoke('idle/list'));
      await count(`${size} (${items} items): move`, () => once(() => host().moveScopeIntoFacetLocal(installed.scope)));
      expect(await host().scopeClassLocal(installed.scope)).toBe('supervised');
      await count(`${size}: an idle hour after the move`, () => run(now + 1, now + HOUR));
      now += HOUR;
      await count(`${size}: rollback`, () => once(() => host().rollbackScopeFromFacetLocal(installed.scope)));
      expect(await host().scopeClassLocal(installed.scope)).toBe('object');
      await count(`${size}: an idle hour after the rollback`, () => run(now + 1, now + HOUR));
      now += HOUR;
      expect(await invoke('idle/list')).toHaveLength(20);
    }
  }, 300_000);
});
