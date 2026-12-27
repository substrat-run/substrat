/**
 * The directory rows one kicked drain writes when the scope's queue holds a routed event to an app-defined
 * connector (K-24), per table, counted as a Durable Object counts them, index entries included
 * (`tools/vitest/rows-written.mjs`). The drain reads the scope's record once and decides the run on it;
 * the dispatch it hands the event to resolves the scope's version on that same record, so the access log
 * holds one `getScopeRecord` row for the run.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName } from '@substrat-run/adapter-cloudflare';
import { PLATFORM_SWEEP_ACTOR } from '@substrat-run/control-plane-api';
import { connectionId, platformActorId, scopeId, tenantId, verticalConnectorBindingKey } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { PlatformDrainKickDO, drainScopeAnswer } from '../src/worker.js';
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
const drains = Reflect.get(env, 'PLATFORM_DRAIN_KICK') as DurableObjectNamespace;
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
const dispatched: string[] = [];
let listed = 0;

/** The scope's deployment, holding one routed event once, and the connector script answering it. */
const bindings = (t: string, s: string) => ({
  ...env,
  DIRECTORY_BACKUPS: undefined,
  PLATFORM_SECRET: 'test-secret',
  SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
  CONNECTOR_CALLS: { call: async (_target: unknown, request: { role: string }) => (dispatched.push(request.role), { status: 200, body: { ok: true, result: null, state: [], uses: [] } }) },
  DISPATCH: { get: () => ({ fetch: async (input: string | Request, init?: RequestInit) => {
    const { pathname } = new URL(new Request(input as string, init).url);
    const at = new Date().toISOString();
    if (pathname === '/internal/platform-requests' && listed++ === 0) {
      const event = { id: ulid(), type: 'box.push-requested', schemaVersion: 1, tenantId: t, scopeId: s, actor: { system: 'test' }, occurredAt: at, entity: { entityType: 'box', entityId: '1' }, piiClass: 'none', payload: {} };
      return Response.json({ requests: [{ id: ulid(), kind: `connector:${PROVIDER}`, payload: { executorId: 'x', event }, requestedBy: { system: 'outbox' }, impersonation: null, status: 'pending', attempts: 0, lastError: null, failure: null, result: null, requestedAt: at, settledAt: null }], next: null, pending: 1 });
    }
    if (pathname === '/internal/platform-requests') return Response.json({ requests: [], next: null, pending: 0 });
    if (pathname === '/internal/platform-requests/settle') return Response.json({ ok: true });
    if (pathname === '/internal/undrained-events') return Response.json([]);
    return new Response('not here', { status: 404 });
  } }) },
});

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

it('a kicked drain dispatching a routed event reads the scope record once', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const slug = `box-${ulid().toLowerCase()}`;
  const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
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
  await h.admin.putConnectorState(conn, verticalConnectorBindingKey(s), { scopeId: s, operation: 'box/land', permission: 'box:land', options: {}, declared: {}, boundAt: new Date().toISOString() }, { tenantId: t });

  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(directory(), (_i, state) => {
    storage = state.storage as never;
  });
  const from = await runInDurableObject(directory(), (_i, state) =>
    (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
  const rows = countRowsWritten(() => storage);
  try {
    expect((await drainScopeAnswer(bindings(t, s) as never, { tenantId: t, scopeId: s })).status).toBe(200);
    await runInDurableObject(drains.get(drains.idFromName(kickCoalescerName(t, s))), async (_i, state) => {
      await new PlatformDrainKickDO(state, bindings(t, s) as never).alarm!();
    });
  } finally {
    rows.stop();
  }
  const logged = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql.exec('SELECT actor, method FROM _substrat_access_log WHERE id > ? ORDER BY id', from).toArray()
      .filter((r) => r.actor === PLATFORM_SWEEP_ACTOR).map((r) => r.method));
  // The dispatch's own reads (its connections, the serving version) follow; at most six reads in all.
  expect(logged.length).toBeLessThanOrEqual(6);
  expect({ dispatched, scopeReads: logged.filter((m) => m === 'getScopeRecord'), rows: rows.total() }).toEqual({
    dispatched: ['dispatch'],
    scopeReads: ['getScopeRecord'],
    // Three rows per access-log row (the row, its key, its index by tenant); the binding's state; the drain object's own.
    rows: { 'control-plane:_substrat_access_log': logged.length * 3, 'control-plane:_substrat_connector_state': 3, 'kv:state': 2 },
  });
});
