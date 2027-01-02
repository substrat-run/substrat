/**
 * K-73 for a connection's own sweep (K-69 step 4.2): everything the sweep reads as the sweep actor,
 * including the scope read its landing makes through the connector delegation, joins the one
 * `summarizedReads` row the sweep writes. The sweep is run as its object's alarm, over the worker's own
 * `ConnectionSweepDO`, against an app-defined connector that sweeps the whole connection and lands one
 * input in one bound scope. Rows are counted as a Durable Object counts them, index entries included
 * (`tools/vitest/rows-written.mjs`).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { PLATFORM_SWEEP_ACTOR } from '@substrat-run/control-plane-api';
import { connectionId, platformActorId, scopeId, tenantId, verticalConnectorBindingKey } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { ConnectionSweepDO } from '../src/worker.js';
import { secretBoxFor } from '../src/secret-box.js';
import { warmControlPlane } from './do-warmup.js';
import { countRowsWritten } from '../../../tools/vitest/rows-written.mjs';

const staff = platformActorId.parse(ulid());
const PROVIDER = 'acme.box';
const declaration = {
  provider: PROVIDER,
  label: 'Box',
  description: '',
  fields: [{ key: 'apiKey', label: 'API key', secret: true }],
  grants: [],
  events: [],
  sweeps: true,
  sweepsConnection: true,
  binds: false,
  dispatches: false,
};
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
const sweeps = Reflect.get(env, 'CONNECTION_SWEEP') as DurableObjectNamespace;

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
});

async function world() {
  const slug = `box-${ulid().toLowerCase()}`;
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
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
  return { slug, t, s, conn };
}

it("writes one access row for its sweep, its landing's scope read included", async () => {
  const w = await world();
  const invoked: unknown[] = [];
  const bindings = {
    ...env,
    DIRECTORY_BACKUPS: undefined,
    CONNECTOR_SWEEP_OWNER: 'connection',
    CONNECTOR_SWEEP_CHECK: undefined,
    WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
    CONNECTOR_CALLS: {
      call: async (_target: unknown, request: { role: string }) => ({
        status: 200,
        body: { ok: true, result: request.role === 'sweep-connection' ? { scopes: [{ scopeId: w.s, land: [{ n: 1 }] }], more: false } : null, state: [], uses: [] },
      }),
    },
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const req = new Request(input as string, init);
          if (new URL(req.url).pathname === '/internal/connector-invoke') {
            invoked.push(await req.json());
            return Response.json({ result: null });
          }
          return new Response('not here', { status: 404 });
        },
      }),
    },
  };

  let storage!: { sql: SqlStorage; put: unknown };
  await runInDurableObject(directory(), async (_i, state) => {
    storage = state.storage as never;
  });
  const from = await runInDurableObject(directory(), (_i, state) =>
    (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
  const rows = countRowsWritten(() => storage);
  try {
    await runInDurableObject(sweeps.get(sweeps.idFromName(w.conn)), async (_i, state) => {
      const sweep = new ConnectionSweepDO(state, bindings as never);
      await sweep.ensure({ id: w.conn, tenantId: w.t, vertical: w.slug, provider: PROVIDER });
      await sweep.alarm!();
    });
  } finally {
    rows.stop();
  }

  // The landing reached the scope's deployment, so the delegation read the scope's record.
  expect(invoked).toMatchObject([{ connectionId: w.conn, tenantId: w.t, scopeId: w.s, operation: 'box/land', input: { n: 1 } }]);
  const logged = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql.exec('SELECT actor, method, params FROM _substrat_access_log WHERE id > ? ORDER BY id', from).toArray());
  const swept = logged.filter((r) => r.actor === PLATFORM_SWEEP_ACTOR);
  expect(swept.map((r) => r.method), 'the sweep actor writes one access row: its summary').toEqual(['summarizedReads']);
  const summary = JSON.parse(String(swept[0]!.params)) as { tenants: number; scopes: number; reads: Record<string, number> };
  // The summary counts the scopes it read rather than naming them: the one bound scope, once.
  expect(summary).toMatchObject({ tenants: 1, scopes: 1 });
  expect(summary.reads.getScopeRecord, "the landing's scope read is in the summary").toBeGreaterThanOrEqual(1);
  // The budget: one access row, three rows with its indexes now the actor index is gone (`_substrat_access_log` is named in a failure).
  expect({ '_substrat_access_log': rows.total()['control-plane:_substrat_access_log'] }, JSON.stringify(rows.statements(40))).toEqual({ '_substrat_access_log': 3 });
});
