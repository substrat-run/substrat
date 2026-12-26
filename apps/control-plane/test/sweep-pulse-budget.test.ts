import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';
import { warmControlPlane } from './do-warmup.js';

// What an adapter older than the pulse window sends for a scope with nothing due: after the platform's
// own filter (`sweepRunsHandler`), one `skipped` schedule entry per request, every pass inside the
// first three minutes of each ten, and passes are two minutes apart, so a scope pulses twice a window.
const SCOPES = 256;
const PASS_MS = 120_000;
const HOUR_START = Date.parse('2030-01-01T10:00:00.000Z');
const scopes = Array.from({ length: SCOPES }, (_, i) => `01SCOPE${String(i).padStart(19, '0')}`);

type Cp = { recordSweepRun(row: object): unknown };
const inCp = <T>(f: (cp: Cp, state: DurableObjectState) => Promise<T> | T): Promise<T> =>
  runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (i, s) => f(i as unknown as Cp, s));

const pulse = (scope: string, atMs: number) => ({
  id: `${atMs}-${scope}`, kind: 'schedule', unit: `${scope}:tick`, outcome: 'skipped', tenant_id: null, scope_id: scope,
  vertical: 'acme', version: 'v1', operation: 'tick', connection_id: null, error: null, elapsed_ms: null,
  request_id: `req-${atMs}-${scope}`, event_type: null, observed_at: null, platform_requests: null, at: new Date(atMs).toISOString(),
});

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

it('an hour of idle pulses from 256 scopes, as an older adapter sends them, writes one row and then its time moved on once a window, not one row per pulse', async () => {
  const out = await inCp(async (cp, state) => {
    const counter = countRowsWritten(() => state.storage);
    let sent = 0;
    for (let at = HOUR_START; at < HOUR_START + 3_600_000; at += PASS_MS) {
      if (at % 600_000 >= 180_000) continue; // `schedulePulseDue`
      for (const scope of scopes) { sent += 1; await cp.recordSweepRun(pulse(scope, at)); }
    }
    const written = counter.total();
    counter.stop();
    return { sent, written };
  });
  expect(out.sent).toBe(SCOPES * 12);
  // Before: a row for every pulse, 12 a scope, 6 rows each (the table and its five indexes): 18,432. Then one row a window:
  // 36 a scope. Now the first is written and the other five windows move its time on, 2 rows each (the row and its time's index): 16.
  const sweepRows = Object.entries(out.written).filter(([t]) => t.includes('_substrat_sweep_runs')).reduce((n, [, v]) => n + v, 0);
  expect(sweepRows, `rows written per table: ${JSON.stringify(out.written)}`).toBeLessThanOrEqual(SCOPES * 16);
}, 120_000);

it('a pulse a window on moves its row’s time on only while it is the scope’s newest row; a reason, a failure or another version is a row of its own', async () => {
  const out = await inCp(async (cp, state) => {
    const scope = '01SCOPEREASON0000000000001';
    const t = HOUR_START + 4 * 3_600_000;
    await cp.recordSweepRun(pulse(scope, t));
    await cp.recordSweepRun(pulse(scope, t + 2 * 60_000)); // held back
    await cp.recordSweepRun(pulse(scope, t + 10 * 60_000)); // a window on: the first row's time moves
    await cp.recordSweepRun({ ...pulse(scope, t + 11 * 60_000), error: 'switched off or held on this scope' });
    await cp.recordSweepRun({ ...pulse(scope, t + 12 * 60_000), outcome: 'failed', error: 'x' });
    await cp.recordSweepRun(pulse(scope, t + 20 * 60_000)); // rows came in after it: a row of its own
    await cp.recordSweepRun({ ...pulse(scope, t + 30 * 60_000), version: 'v2' }); // another version: its own row
    return state.storage.sql.exec(`SELECT outcome, error IS NULL AS plain, version, at FROM _substrat_sweep_runs WHERE scope_id = ? ORDER BY id`, scope).toArray();
  });
  const at = (ms: number) => new Date(HOUR_START + 4 * 3_600_000 + ms).toISOString();
  expect(out).toEqual([
    { outcome: 'skipped', plain: 1, version: 'v1', at: at(10 * 60_000) },
    { outcome: 'skipped', plain: 0, version: 'v1', at: at(11 * 60_000) },
    { outcome: 'failed', plain: 0, version: 'v1', at: at(12 * 60_000) },
    { outcome: 'skipped', plain: 1, version: 'v1', at: at(20 * 60_000) },
    { outcome: 'skipped', plain: 1, version: 'v2', at: at(30 * 60_000) },
  ]);
});

it('a replay of an older pulse after the row moved on writes nothing new', async () => {
  const out = await inCp(async (cp, state) => {
    const scope = '01SCOPEREPLAY0000000000001';
    const t = HOUR_START + 5 * 3_600_000;
    await cp.recordSweepRun(pulse(scope, t));
    await cp.recordSweepRun(pulse(scope, t + 10 * 60_000));
    await cp.recordSweepRun(pulse(scope, t)); // the first again: its request is on the row already
    return state.storage.sql.exec(`SELECT at FROM _substrat_sweep_runs WHERE scope_id = ?`, scope).toArray();
  });
  expect(out).toHaveLength(1);
});

it('a scope that pulses on after one real run is never read as silent: its newest row by id is a pulse of the last window', async () => {
  const out = await inCp(async (cp, state) => {
    const scope = '01SCOPELIVENESS0000000001';
    const t = HOUR_START + 6 * 3_600_000;
    await cp.recordSweepRun(pulse(scope, t));
    await cp.recordSweepRun({ ...pulse(scope, t + 60_000), id: `${t + 60_000}-${scope}-run`, outcome: 'ok', unit: `${scope}:other`, operation: 'other' });
    for (let m = 10; m <= 40; m += 10) await cp.recordSweepRun(pulse(scope, t + m * 60_000));
    // What the dashboard's liveness read asks: the scope's newest schedule row by id.
    return state.storage.sql.exec(`SELECT at FROM _substrat_sweep_runs WHERE kind = 'schedule' AND scope_id = ? ORDER BY id DESC LIMIT 1`, scope).toArray()[0] as { at: string };
  });
  expect(out.at).toBe(new Date(HOUR_START + 6 * 3_600_000 + 40 * 60_000).toISOString());
});

it('a scope with a tenant that pulses on after one real run is never read as silent: its newest row by id is a pulse of the last window', async () => {
  const out = await inCp(async (cp, state) => {
    const scope = '01SCOPELIVENESS0000000002';
    const t = HOUR_START + 6 * 3_600_000;
    await cp.recordSweepRun({ ...pulse(scope, t), tenant_id: 't1' });
    await cp.recordSweepRun({ ...pulse(scope, t + 60_000), tenant_id: 't1', id: `${t + 60_000}-${scope}-run`, outcome: 'ok', unit: `${scope}:other`, operation: 'other' });
    for (let m = 10; m <= 40; m += 10) await cp.recordSweepRun({ ...pulse(scope, t + m * 60_000), tenant_id: 't1' });
    // What the dashboard's liveness read asks: the scope's newest schedule row by id.
    return state.storage.sql.exec(`SELECT at FROM _substrat_sweep_runs WHERE kind = 'schedule' AND scope_id = ? ORDER BY id DESC LIMIT 1`, scope).toArray()[0] as { at: string };
  });
  expect(out.at).toBe(new Date(HOUR_START + 6 * 3_600_000 + 40 * 60_000).toISOString());
});

const LATER_ROW_SQL = `WITH RECURSIVE u(unit) AS (
  SELECT MIN(unit) FROM _substrat_sweep_runs WHERE kind = 'schedule' AND unit >= ?1 AND unit < ?2
  UNION ALL
  SELECT (SELECT MIN(unit) FROM _substrat_sweep_runs WHERE kind = 'schedule' AND unit > u.unit AND unit < ?2) FROM u WHERE u.unit IS NOT NULL)
SELECT 1 FROM u WHERE u.unit IS NOT NULL AND EXISTS (SELECT 1 FROM _substrat_sweep_runs r WHERE r.kind = 'schedule' AND r.unit = u.unit AND r.id > ?3) LIMIT 1`;

// The statement `recordSweepRunIn` runs, written out here: a change to the one means the other. The scope is resting, so its
// pulse's id is old; its tenant's other scopes (and its own earlier runs) write rows after it. Neither may be read.
const seen: number[] = [];
it.each([300, 900])('the look for a later row of the scope reads about one row per operation, whatever the scope\'s history or its tenant\'s other scopes wrote since: %i rows', async (history) => {
  const out = await inCp(async (cp, state) => {
    const scope = `01SCOPEBUSY${history}00000000000`.slice(0, 26);
    const t = HOUR_START + 7 * 3_600_000;
    for (let i = 0; i < history; i++) {
      await cp.recordSweepRun({ ...pulse(scope, t - (history + 100 - i) * 60_000), tenant_id: 't1', id: `${t - (history + 100 - i) * 60_000}-${scope}-run`, outcome: 'ok', unit: `${scope}:other${i % 3}`, operation: 'other' });
    }
    await cp.recordSweepRun({ ...pulse(scope, t), tenant_id: 't1' });
    // The tenant's five other scopes write `history` rows AFTER the pulse's id.
    for (let i = 0; i < history; i++) {
      const other = `01OTHER${history}${i % 5}0000000000000`.slice(0, 26);
      await cp.recordSweepRun({ ...pulse(other, t + (i + 1) * 1000), tenant_id: 't1', id: `${t + (i + 1) * 1000}-${other}`, outcome: 'ok', unit: `${other}:op${i % 2}` });
      // and its connectors' runs, another kind in the same tenant
      await cp.recordSweepRun({ ...pulse(other, t + (i + 1) * 1000 + 500), tenant_id: 't1', id: `${t + (i + 1) * 1000 + 500}-${other}-c`, kind: 'connector', outcome: 'ok', unit: `conn${i % 4}`, scope_id: null });
    }
    const args = [`${scope}:`, `${scope};`, `${t}-${scope}`];
    const cursor = state.storage.sql.exec(LATER_ROW_SQL, ...args);
    const found = cursor.toArray().length;
    const tenantIndex = state.storage.sql.exec(`SELECT 1 FROM _substrat_sweep_runs WHERE tenant_id = ? AND id > ? AND +kind = 'schedule' AND +unit >= ? AND +unit < ? LIMIT 1`, 't1', args[2], args[0], args[1]);
    tenantIndex.toArray();
    return { found, rowsRead: cursor.rowsRead, tenantIndexRows: tenantIndex.rowsRead };
  });
  expect(out.found).toBe(0);
  expect(out.rowsRead, `the tenant's own index would have read ${out.tenantIndexRows}`).toBeLessThanOrEqual(20);
  // The same constant at both sizes: it is not a number that grows with the history.
  seen.push(out.rowsRead);
  if (seen.length === 2) expect(seen[0]).toBe(seen[1]);
});
