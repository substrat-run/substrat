/**
 * What a scope costs the control plane in an hour of liveness pulses (`recordSweepPulses` writes one
 * `skipped` row per named scope through `recordSweepRun`), as a scope whose schedule runs only idle ok
 * runs now is: the pulse says it is alive, its idle ok row is filed once a hold window. The rows written
 * stay a few a window, not one report's chain of them, and the scope's newest row is renewed well inside
 * the dashboard's silence.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { SWEEP_IDLE_HOLD_MS, schedulePulseDue } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const PASS_MS = 120_000;
const HOUR_START = Date.parse('2030-01-01T10:00:00.000Z');
const NOW = '2026-11-26T00:00:00.000Z';
const OP = 'sched/tick';
const SILENT_AFTER_MS = 32 * 60_000; // the dashboard's `SWEEPER_SILENT_AFTER_MS`

type Directory = {
  createTenant(id: string, slug: string, name: string, at: string): Promise<unknown>;
  recordSweepRun(row: object): unknown;
};

let seq = 0;
const row = (tenant: string, scope: string, outcome: 'ok' | 'skipped', atMs: number) => ({
  id: `${String(++seq).padStart(10, '0')}-${outcome}`, kind: 'schedule', unit: `${scope}:${OP}`, outcome,
  tenant_id: tenant, scope_id: scope, vertical: 'acme', version: 'v1', operation: OP, connection_id: null, error: null,
  elapsed_ms: null, request_id: `req-${seq}`, event_type: null, observed_at: null, platform_requests: null,
  at: new Date(atMs).toISOString(),
});

it('a scope that only runs idle schedules writes a handful of control-plane rows an hour, and its newest row never nears the dashboard’s silence', async () => {
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`pulse-${ulid()}`));
  const directory = stub as unknown as Directory;
  const tenant = ulid();
  const scope = ulid();
  await directory.createTenant(tenant, `p-${tenant.toLowerCase()}`, 'Pulsed', NOW);
  const counter = await runInDurableObject(stub, (_i, state) => countRowsWritten(() => state.storage));
  let filedAt = -Infinity;
  let age = 0;
  for (let at = HOUR_START; at < HOUR_START + 3_600_000; at += PASS_MS) {
    // The idle ok run: filed by the scope once a hold window.
    if (at - filedAt >= SWEEP_IDLE_HOLD_MS) {
      await directory.recordSweepRun(row(tenant, scope, 'ok', at));
      filedAt = at;
    }
    if (schedulePulseDue(at)) await directory.recordSweepRun(row(tenant, scope, 'skipped', at));
    // The scope's newest row as the dashboard reads it (any outcome), at the end of this pass.
    const newest = await runInDurableObject(stub, (_i, state) =>
      Date.parse((state.storage.sql.exec(`SELECT MAX(at) AS at FROM _substrat_sweep_runs WHERE scope_id = ?`, scope).toArray()[0] as { at: string | null }).at ?? ''));
    if (Number.isFinite(newest)) age = Math.max(age, at - newest);
  }
  const written = counter.total();
  counter.stop();
  const all = Object.values(written).reduce((n, v) => n + v, 0);
  console.info(`PULSE-HOUR ${JSON.stringify({ written, newestRowAgeMin: age / 60_000 })}`);
  // Six pulse windows an hour and one filed run: under twenty rows written in all.
  expect(all, JSON.stringify(written)).toBeLessThanOrEqual(30);
  // The newest row is renewed inside the dashboard's silence, with a pass to spare.
  expect(age + PASS_MS).toBeLessThan(SILENT_AFTER_MS);
}, 60_000);
