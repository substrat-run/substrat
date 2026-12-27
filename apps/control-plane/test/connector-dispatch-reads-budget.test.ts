/**
 * The directory rows one routed event to an app-defined connector writes (K-24), per table, counted as a
 * Durable Object counts them, index entries included (`tools/vitest/rows-written.mjs`). The drain's
 * dispatch (`verticalConnectorDispatchHandler`, as the sweep actor) reads the scope's own connections
 * and the tenant's in one `listConnections`, whether the event names its connection or not, so each
 * read it makes leaves one access-log row.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { PLATFORM_SWEEP_ACTOR, verticalConnectorDispatchHandler } from '@substrat-run/control-plane-api';
import { connectionId, platformActorId, scopeId, tenantId, verticalConnectorBindingKey } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { verticalConnectorDepsFor } from '../src/vertical-connectors.js';
import { secretBoxFor } from '../src/secret-box.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const staff = platformActorId.parse(ulid());
const PROVIDER = 'acme.box';
const declaration = {
  provider: PROVIDER, label: 'Box', description: '', fields: [{ key: 'apiKey', label: 'API key', secret: true }],
  grants: [], events: ['box.push-requested'], sweeps: false, binds: false, dispatches: true,
};
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
const calls = {
  call: async () => ({ status: 200, body: { ok: true, result: null, state: [], uses: [] } }),
};

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

it('a routed event reads its connections once, named or not, and writes one access-log row per read', async () => {
  const slug = `box-${ulid().toLowerCase()}`;
  const [t, s, other] = [tenantId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
  const conn = connectionId.parse(ulid());
  const v = ulid();
  const h = host();
  await h.admin.registerVertical(staff, { slug, name: 'Box', source: 'cli' });
  await h.admin.publishVersion(staff, { id: v, verticalSlug: slug, version: `1.0.${v.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-v`, manifestJson: JSON.stringify({ connectors: [declaration] }) });
  await h.admin.setVerticalServing(staff, slug, { versionId: v, ref: `${slug}-serving`, doClasses: [], migrationTag: 'v1' });
  await h.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
  await h.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug, kind: 'served' } as never);
  await h.admin.activateScope(staff, t, s);
  await h.admin.createConnection(staff, { id: conn, tenantId: t, vertical: slug, provider: PROVIDER, label: 'Box', secret: { apiKey: 'synthetic' } });
  // Another scope's own connection, on the same account: never one the call may use.
  await h.admin.createConnection(staff, { id: connectionId.parse(ulid()), tenantId: t, vertical: slug, provider: PROVIDER, label: 'Other', secret: { apiKey: 'synthetic' }, ownerScopeId: other });
  await h.admin.putConnectorState(conn, verticalConnectorBindingKey(s), { scopeId: s, operation: 'box/land', permission: 'box:land', options: {}, declared: {}, boundAt: new Date().toISOString() }, { tenantId: t });

  const handler = verticalConnectorDispatchHandler(verticalConnectorDepsFor({ ...env, CONNECTOR_CALLS: calls } as never, h, PLATFORM_SWEEP_ACTOR));
  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(directory(), (_i, state) => {
    storage = state.storage as never;
  });
  const dispatch = async (payload: Record<string, unknown>) => {
    const from = await runInDurableObject(directory(), (_i, state) =>
      (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
    const event = { id: ulid(), type: 'box.push-requested', schemaVersion: 1, tenantId: t, scopeId: s, actor: { system: 'test' }, occurredAt: new Date().toISOString(), entity: { entityType: 'box', entityId: '1' }, piiClass: 'none', payload };
    const rows = countRowsWritten(() => storage);
    let outcome: unknown;
    try {
      outcome = await handler({ tenantId: t, scopeId: s, vertical: slug }, { id: ulid(), kind: `connector:${PROVIDER}`, payload: { executorId: 'x', event } } as never);
    } finally {
      rows.stop();
    }
    const logged = await runInDurableObject(directory(), (_i, state) =>
      state.storage.sql.exec('SELECT method FROM _substrat_access_log WHERE id > ? ORDER BY id', from).toArray().map((r) => r.method));
    return { outcome, logged, accessLogRows: rows.total()['control-plane:_substrat_access_log'] };
  };

  const reads = ['listConnections', 'getScopeRecord', 'verticalServing', 'getVersion'];
  const done = { status: 'done', result: expect.anything() };
  expect(await dispatch({})).toEqual({ outcome: done, logged: reads, accessLogRows: reads.length * 3 });
  expect(await dispatch({ connectionId: conn })).toEqual({ outcome: done, logged: reads, accessLogRows: reads.length * 3 });
});
