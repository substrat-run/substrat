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

it('an hour of idle pulses from 256 scopes, as an older adapter sends them, writes one row a window per scope, not one per pulse', async () => {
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
  // Before: a row for every pulse, 12 a scope, 6 rows each (the table and its five indexes): 18,432.
  const sweepRows = Object.entries(out.written).filter(([t]) => t.includes('_substrat_sweep_runs')).reduce((n, [, v]) => n + v, 0);
  expect(sweepRows, `rows written per table: ${JSON.stringify(out.written)}`).toBeLessThanOrEqual(SCOPES * 6 * 6);
}, 120_000);

it('a pulse is written again once the scope’s newest is a window old, and a pulse with a reason or a failure is never held back', async () => {
  const out = await inCp(async (cp, state) => {
    const scope = '01SCOPEREASON0000000000001';
    const t = HOUR_START + 4 * 3_600_000;
    await cp.recordSweepRun(pulse(scope, t));
    await cp.recordSweepRun(pulse(scope, t + 2 * 60_000)); // held back
    await cp.recordSweepRun({ ...pulse(scope, t + 3 * 60_000), error: 'switched off or held on this scope' });
    await cp.recordSweepRun({ ...pulse(scope, t + 4 * 60_000), outcome: 'failed', error: 'x' });
    await cp.recordSweepRun(pulse(scope, t + 10 * 60_000)); // a window on
    return state.storage.sql.exec(`SELECT outcome, error IS NULL AS plain FROM _substrat_sweep_runs WHERE scope_id = ? ORDER BY id`, scope).toArray();
  });
  expect(out).toEqual([
    { outcome: 'skipped', plain: 1 },
    { outcome: 'skipped', plain: 0 },
    { outcome: 'failed', plain: 0 },
    { outcome: 'skipped', plain: 1 },
  ]);
});

it('the same hour from an adapter that reports its idle scopes once a window is six calls into the control plane, with the rows of the scopes of its own vertical only', async () => {
  const out = await inCp(async (cp, state) => {
    const add = (id: string, vertical: string) =>
      state.storage.sql.exec(`INSERT OR IGNORE INTO scopes (scope_id, tenant_id, vertical, created_at) VALUES (?, 'TENANT-A', ?, '2030-01-01T00:00:00.000Z')`, id, vertical);
    for (const s of scopes) add(s, 'acme');
    add('01SCOPEOTHER00000000000001', 'other');
    const counter = countRowsWritten(() => state.storage);
    const t0 = HOUR_START + 8 * 3_600_000;
    let calls = 0;
    let named = 0;
    for (let at = t0; at < t0 + 3_600_000; at += 600_000) {
      calls += 1;
      named += (await cp.recordSweepPulses({
        vertical: 'acme', version: 'v1', at: new Date(at + 30_000).toISOString(),
        pulses: [...scopes, '01SCOPEOTHER00000000000001'].map((scopeId) => ({ scopeId, operation: 'tick' })),
      })).held;
    }
    const written = counter.total();
    counter.stop();
    const other = state.storage.sql.exec(`SELECT COUNT(*) AS n FROM _substrat_sweep_runs WHERE scope_id = '01SCOPEOTHER00000000000001'`).toArray()[0] as { n: number };
    return { calls, named, written, other: other.n };
  });
  expect(out.calls).toBe(6);
  expect(out.named).toBe(SCOPES * 6); // the other vertical's scope is not named in the count
  const sweepRows = Object.entries(out.written).filter(([t]) => t.includes('_substrat_sweep_runs')).reduce((n, [, v]) => n + v, 0);
  expect(sweepRows, JSON.stringify(out.written)).toBeLessThanOrEqual(SCOPES * 6 * 6);
  expect(out.other).toBe(0);
}, 120_000);
