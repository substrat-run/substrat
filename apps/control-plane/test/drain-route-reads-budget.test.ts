/**
 * The directory rows one drain prompt through its route (`/internal/drain-scope`) writes, per table,
 * counted as a Durable Object counts them, index entries included (`tools/vitest/rows-written.mjs`). The
 * check of the presented value asks which script serves the scope, from the scope's record; the
 * drain reads the same record to decide the run. The two take one read between them (`RoutedScopeRead`),
 * so the access log holds one `getScopeRecord` row for the call.
 */
import { createExecutionContext, env, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';
import { givenOwnValue } from './own-value.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const staff = platformActorId.parse(ulid());
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

it('a drain prompt on its script’s own value reads the routed scope record once, for the check of the value and for the drain', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
  const slug = `route-${ulid().toLowerCase()}`;
  const v = ulid();
  await host.admin.registerVertical(staff, { slug, name: 'Route', source: 'cli' });
  await host.admin.publishVersion(staff, { id: v, verticalSlug: slug, version: `1.0.${v.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: '{}' });
  await host.admin.setVerticalServing(staff, slug, { versionId: v, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
  await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  await host.admin.activateScope(staff, t, s);
  const value = await givenOwnValue(host, staff, { vertical: slug, versionId: v, deploymentRef: `${slug}-serving` });

  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(directory(), (_i, state) => {
    storage = state.storage as never;
  });
  const from = await runInDurableObject(directory(), (_i, state) =>
    (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
  const lines: string[] = [];
  const log = console.log;
  console.log = (line?: unknown) => void lines.push(String(line));
  const rows = countRowsWritten(() => storage);
  try {
    const ctx = createExecutionContext();
    // A public origin, on which the line names the serving script; the drain object is asked to run and runs nothing here.
    const res = await worker.fetch(
      new Request('https://cp.test/internal/drain-scope', { method: 'POST', headers: { 'content-type': 'application/json', 'x-substrat-platform': value }, body: JSON.stringify({ tenantId: t, scopeId: s }) }),
      { ...env, WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY, PLATFORM_DRAIN_KICK: { idFromName: () => ({}), get: () => ({ kick: async () => 'ran' }) } } as never,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
  } finally {
    rows.stop();
    console.log = log;
  }
  const logged = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql.exec('SELECT method FROM _substrat_access_log WHERE id > ? ORDER BY id', from).toArray().map((r) => r.method));
  const line = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((l) => l?.substrat === 'up-call');
  expect({ logged, rows: rows.total(), line: { vertical: line?.vertical, deploymentRef: line?.deploymentRef } }).toEqual({
    // The held digests, which an isolate reads once a minute, then the one read of the scope.
    logged: ['listWireAuth', 'getScopeRecord'],
    // Each access-log row, its key and its index by tenant.
    rows: { 'control-plane:_substrat_access_log': 6 },
    line: { vertical: slug, deploymentRef: `${slug}-serving` },
  });
});
