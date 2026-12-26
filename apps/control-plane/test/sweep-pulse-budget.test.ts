import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { countRowsWritten } from '../../../tools/vitest/rows-written.js';
import { warmControlPlane } from './do-warmup.js';

// What an adapter older than the pulse window sends for a scope with nothing due: after the platform's
// own filter (`sweepRunsHandler`), one `skipped` schedule entry per request, every pass inside the
// first three minutes of each ten, and passes are two minutes apart, so a scope pulses twice a window.
const SCOPES = 256;
const PASS_MS = 120_000;
const HOUR_START = Date.parse('2030-01-01T10:00:00.000Z');
const scopes = Array.from({ length: SCOPES }, (_, i) => `01SCOPE${String(i).padStart(19, '0')}`);

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

it('an hour of idle pulses from 256 scopes writes at most one key-value row per scope per window, and no sweep-run row', async () => {
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
  const result = await runInDurableObject(stub, async (instance, state) => {
    const cp = instance as unknown as { recordSweepRun(row: object): unknown; listSweepRuns(q: object): unknown[] };
    const counter = countRowsWritten(() => state.storage);
    const kvPuts: string[] = [];
    const kv = state.storage.kv;
    const put = kv.put.bind(kv);
    (kv as { put: unknown }).put = (key: string, value: unknown) => { kvPuts.push(key); return put(key, value); };
    let sent = 0;
    for (let at = HOUR_START; at < HOUR_START + 3_600_000; at += PASS_MS) {
      if (at % 600_000 >= 180_000) continue; // `schedulePulseDue`
      for (const scope of scopes) {
        sent += 1;
        await cp.recordSweepRun({
          id: `${at}-${scope}`, kind: 'schedule', unit: `${scope}:tick`, outcome: 'skipped', tenant_id: null, scope_id: scope,
          vertical: 'acme', version: null, operation: 'tick', connection_id: null, error: null, elapsed_ms: null,
          request_id: `req-${at}-${scope}`, event_type: null, observed_at: null, platform_requests: null, at: new Date(at).toISOString(),
        });
      }
    }
    const written = counter.total();
    counter.stop();
    (kv as { put: unknown }).put = put;
    const readback = cp.listSweepRuns({ kind: 'schedule', limit: 1000 });
    return { sent, written, kvPuts: kvPuts.length, readback: readback.length };
  });
  // Twelve requests a scope an hour arrive; the held stamp takes six.
  expect(result.sent).toBe(SCOPES * 12);
  const sweepRows = Object.entries(result.written).filter(([table]) => table.includes('_substrat_sweep_runs'));
  expect(sweepRows, `rows written per table: ${JSON.stringify(result.written)}`).toEqual([]);
  expect(result.kvPuts).toBeLessThanOrEqual(SCOPES * 6);
  // The readers still see every scope, newest first, as the skipped schedule row it was.
  expect(result.readback).toBe(SCOPES);
}, 120_000);
