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

type Cp = { recordSweepRun(row: object): unknown; recordSweepPulses(input: object): Promise<{ held: number }> };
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
  // 15 at both sizes, for the scope's four units (three operations and the pulse's): a number that does not grow with the history.
  expect(out.rowsRead, `the tenant's own index would have read ${out.tenantIndexRows}`).toBe(15);
});

it('the same hour from an adapter that reports its idle scopes once a window is six calls into the control plane, with the rows of the scopes of its own vertical only', async () => {
  const out = await inCp(async (cp, state) => {
    const add = (id: string, vertical: string, version = 'script-live') =>
      state.storage.sql.exec(`INSERT OR IGNORE INTO scopes (scope_id, tenant_id, vertical, vertical_version_id, serving_ref, created_at) VALUES (?, 'TENANT-A', ?, ?, ?, '2030-01-01T00:00:00.000Z')`, id, vertical, `bound-to-${id}`, version);
    for (const s of scopes) add(s, 'acme');
    add('01SCOPEOTHER00000000000001', 'other');
    add('01SCOPEOTHER00000000000002', 'acme', 'script-preview'); // the same app on another script (a preview's own)
    const counter = countRowsWritten(() => state.storage);
    // Pulse times are clamped to now, so the hour is a past one.
    const t0 = Math.floor((Date.now() - 24 * 3_600_000) / 600_000) * 600_000;
    let calls = 0;
    let named = 0;
    for (let at = t0; at < t0 + 3_600_000; at += 600_000) {
      calls += 1;
      named += (await cp.recordSweepPulses({
        carrierScopeId: scopes[0], vertical: 'acme', version: 'v1', at: new Date(at + 30_000).toISOString(), requestedAt: new Date(at + 40_000).toISOString(),
        pulses: [...scopes, '01SCOPEOTHER00000000000001', '01SCOPEOTHER00000000000002'].map((scopeId) => ({ scopeId, operation: 'tick' })),
      })).held;
    }
    const written = counter.total();
    counter.stop();
    const other = state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_sweep_runs WHERE scope_id LIKE '01SCOPEOTHER%'`).toArray()[0] as { n: number };
    return { calls, named, written, other: other.n };
  });
  expect(out.calls).toBe(6);
  expect(out.named).toBe(SCOPES * 6); // a scope of another vertical or another script is not named in the count
  const sweepRows = Object.entries(out.written).filter(([t]) => t.includes('_substrat_sweep_runs')).reduce((n, [, v]) => n + v, 0);
  expect(sweepRows, JSON.stringify(out.written)).toBeLessThanOrEqual(SCOPES * 6 * 6);
  expect(out.other).toBe(0);
}, 120_000);

it('a report covers only scopes its own script serves: a scope of another script or vertical is not vouched for, a carrier the directory does not hold names nobody, and a future time is stamped now', async () => {
  const out = await inCp(async (cp, state) => {
    const add = (id: string, vertical: string, version: string, tenant = 'TENANT-B') =>
      state.storage.sql.exec(`INSERT OR IGNORE INTO scopes (scope_id, tenant_id, vertical, vertical_version_id, serving_ref, created_at) VALUES (?, ?, ?, ?, ?, '2030-01-01T00:00:00.000Z')`, id, tenant, vertical, `bound-to-${id}`, version);
    add('01FORGE0CARRIER00000000001', 'acme', 'script-live');
    add('01FORGE0SAMEVER00000000001', 'acme', 'script-live', 'TENANT-C'); // another tenant on the same script, bound to an older version: named on purpose
    add('01FORGE0OTHERVER0000000001', 'acme', 'script-preview');
    add('01FORGE0OTHERVERT000000001', 'other', 'script-live');
    const pulses = ['01FORGE0SAMEVER00000000001', '01FORGE0OTHERVER0000000001', '01FORGE0OTHERVERT000000001'].map((scopeId) => ({ scopeId, operation: 'tick' }));
    const far = '2099-01-01T00:00:00.000Z';
    const unknown = await cp.recordSweepPulses({ carrierScopeId: '01FORGE0NOSUCH0000000000001', vertical: 'acme', version: 'v1', at: far, requestedAt: far, pulses });
    const ok = await cp.recordSweepPulses({ carrierScopeId: '01FORGE0CARRIER00000000001', vertical: 'acme', version: 'v1', at: far, requestedAt: far, pulses });
    const rows = state.storage.sql.exec(`SELECT scope_id, at FROM _substrat_sweep_runs WHERE scope_id LIKE '01FORGE0%'`).toArray() as { scope_id: string; at: string }[];
    return { unknown: unknown.held, ok: ok.held, rows };
  });
  expect(out.unknown).toBe(0);
  expect(out.ok).toBe(1);
  expect(out.rows.map((r) => r.scope_id)).toEqual(['01FORGE0SAMEVER00000000001']);
  expect(out.rows[0]!.at < '2090').toBe(true); // a time in the future is stamped now
}, 120_000);

it('a scope with no serving ref is on the script of the version it is bound to (`deployment_ref`): scopes bound to one deployment are named, one bound to another is not', async () => {
  const out = await inCp(async (cp, state) => {
    const version = (id: string, ref: string) =>
      state.storage.sql.exec(
        `INSERT OR IGNORE INTO vertical_versions (id, vertical_slug, version, manifest_digest, permission_digest, migration_digest, deployment_ref, admission, created_at) VALUES (?, 'acme', ?, 'm', 'p', 'g', ?, 'admitted', '2030-01-01T00:00:00.000Z')`,
        id, `1.0.${id.toLowerCase()}`, ref,
      );
    version('01DEPLOY0VERSION0000000001', 'script-a');
    version('01DEPLOY0VERSION0000000002', 'script-a'); // another version, the same deployment
    version('01DEPLOY0VERSION0000000003', 'script-b');
    const add = (id: string, versionId: string) =>
      state.storage.sql.exec(`INSERT OR IGNORE INTO scopes (scope_id, tenant_id, vertical, vertical_version_id, created_at) VALUES (?, 'TENANT-D', 'acme', ?, '2030-01-01T00:00:00.000Z')`, id, versionId);
    add('01DEPLOY0CARRIER00000000001', '01DEPLOY0VERSION0000000001');
    add('01DEPLOY0SAMEDEP00000000001', '01DEPLOY0VERSION0000000002');
    add('01DEPLOY0OTHERDEP0000000001', '01DEPLOY0VERSION0000000003');
    const pulses = ['01DEPLOY0SAMEDEP00000000001', '01DEPLOY0OTHERDEP0000000001'].map((scopeId) => ({ scopeId, operation: 'tick' }));
    await cp.recordSweepPulses({ carrierScopeId: '01DEPLOY0CARRIER00000000001', vertical: 'acme', version: 'v1', at: new Date(Date.now() - 1000).toISOString(), requestedAt: new Date().toISOString(), pulses });
    return state.storage.sql.exec(`SELECT scope_id FROM _substrat_sweep_runs WHERE scope_id LIKE '01DEPLOY0%'`).toArray().map((r) => r.scope_id);
  });
  expect(out).toEqual(['01DEPLOY0SAMEDEP00000000001']);
}, 120_000);
