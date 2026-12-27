/**
 * The access-log rows one credential resolve writes (D-91, K-24): the egress asks the resolver once per
 * provider fetch that names a credential, each a call of its own with no summary around it. A resolve
 * reads a scope caller's record once; everything else (the scope, the serving pointer, the version row,
 * the connection and the credential) is read on every fetch, so a revoke, a promote and a suspension act
 * on the next one. The budget counts the access log's rows themselves, not its index entries.
 */
import { createExecutionContext, env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { connectionId, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CredentialResolverCalls } from '../src/worker.js';
import { secretBoxFor } from '../src/secret-box.js';
import { warmControlPlane } from './do-warmup.js';

const staff = platformActorId.parse(ulid());
const PROVIDER = 'acme.box';
const declaration = {
  provider: PROVIDER,
  label: 'Box',
  description: '',
  fields: [{ key: 'apiKey', label: 'API key', secret: true, sentTo: { hosts: ['api.box.example'] }, injectAs: { as: 'bearer' } }],
  grants: [],
  events: [],
  sweeps: true,
  sweepsConnection: true,
  binds: false,
  dispatches: false,
};
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBoxFor(env) });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
const resolver = () => new CredentialResolverCalls(createExecutionContext(), { ...env, CREDENTIAL_RESOLVER: 'on' } as never);
const REF = { provider: PROVIDER, field: 'apiKey' };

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
  return { slug, t, s, conn, scopeCaller: { vertical: slug, tenantId: t, scopeId: s }, connectionCaller: { vertical: slug, tenantId: t, connectionId: conn } };
}

/** One resolve: its answer, and the methods of the access-log rows it wrote, one per row. */
async function resolved(caller: object) {
  const from = await runInDurableObject(directory(), (_i, state) =>
    (state.storage.sql.exec('SELECT max(id) AS id FROM _substrat_access_log').one() as { id: string | null }).id ?? '');
  const answer = (await resolver().resolve(caller, REF)) as { ok: boolean; reason?: string };
  const logged = await runInDurableObject(directory(), (_i, state) =>
    state.storage.sql.exec('SELECT method FROM _substrat_access_log WHERE id > ? ORDER BY id', from).toArray().map((r) => String(r.method)));
  return { answer, logged };
}

it("logs three access rows per fetch: the scope's record once (it was twice), the serving pointer and the version", async () => {
  const w = await world();
  // The budget, rows of _substrat_access_log per fetch: a scope caller was 4, a connection caller 3.
  for (let i = 0; i < 2; i++) {
    const scoped = await resolved(w.scopeCaller);
    expect(scoped.answer.ok).toBe(true);
    expect(scoped.logged, '_substrat_access_log rows of a scope caller').toEqual(['getScopeRecord', 'verticalServing', 'getVersion']);
  }
  const connected = await resolved(w.connectionCaller);
  expect(connected.answer.ok).toBe(true);
  expect(connected.logged, '_substrat_access_log rows of a connection caller').toEqual(['listConnections', 'verticalServing', 'getVersion']);
});

it('refuses the next fetch once the connection is revoked', async () => {
  const w = await world();
  expect((await resolved(w.scopeCaller)).answer.ok).toBe(true);
  await host().admin.revokeConnection(staff, w.conn, { tenantId: w.t });
  expect((await resolved(w.scopeCaller)).answer).toMatchObject({ ok: false, status: 404 });
  expect((await resolved(w.connectionCaller)).answer).toMatchObject({ ok: false, status: 403 });
});

it('runs the next fetch on the version a promote serves', async () => {
  const w = await world();
  expect((await resolved(w.connectionCaller)).answer.ok).toBe(true);
  const h = host();
  const v2 = ulid();
  await h.admin.publishVersion(staff, { id: v2, verticalSlug: w.slug, version: `1.0.${v2.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${w.slug}-v2`, manifestJson: JSON.stringify({ connectors: [] }) });
  await h.admin.setVerticalServing(staff, w.slug, { versionId: v2, ref: `${w.slug}-serving`, doClasses: [], migrationTag: 'v1' });
  // The promoted version declares no such connector, so neither caller is answered a credential.
  expect((await resolved(w.connectionCaller)).answer).toMatchObject({ ok: false, reason: expect.stringContaining('does not declare') });
  expect((await resolved(w.scopeCaller)).answer).toMatchObject({ ok: false, reason: expect.stringContaining('does not declare') });
});

it("reads a suspended scope's record again on the next fetch", async () => {
  const w = await world();
  expect((await resolved(w.scopeCaller)).answer.ok).toBe(true);
  await host().admin.suspendScope(staff, w.t, w.s);
  // Whatever the target does with a scope that is not active, it decides it from this fetch's read.
  const next = await resolved(w.scopeCaller);
  expect(next.logged[0]).toBe('getScopeRecord');
  expect(next.logged.filter((m) => m === 'getScopeRecord')).toHaveLength(1);
});
