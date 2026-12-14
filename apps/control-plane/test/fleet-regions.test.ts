import { SELF, env } from 'cloudflare:test';
import { beforeAll, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type FleetRegistry } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { mintSession, type OidcEnv } from '@substrat-run/oidc-rp';

declare const __REGION_DDL__: string;
const actor = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const id = scopeId.parse(ulid());
const email = 'regional-staff@example.test';
const endpoint = 'https://storage.example.test';
const region = (key: string) => ({
  id: key, provider: 'example', zone: 'eu-1', bucket: 'fleet-' + key, bucketRegion: 'eu',
  endpoint, baseDomain: key + '.example.test', nodes: ['node-a', 'node-b'],
});
const placement = { regionId: 'west', tenantId: tenant, scopeId: id, vertical: 'acme/crm' };
const pinned = { ...placement, scopeId: scopeId.parse(ulid()), vertical: 'acme/pinned' };
const second = { ...placement, regionId: 'south', scopeId: scopeId.parse(ulid()), vertical: 'acme/shop' };
let headers: Record<string, string>;
const request = (path = '', body?: unknown, auth = headers) => SELF.fetch('https://cp.test/api/regions' + path, {
  headers: { ...auth, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
});

beforeAll(async () => {
  const db = env.AUTH_DB;
  await db.exec('CREATE TABLE IF NOT EXISTS staff_actor (email TEXT PRIMARY KEY, actor TEXT NOT NULL, name TEXT, added_at TEXT NOT NULL, added_by TEXT, revoked_at TEXT)');
  await db.prepare('INSERT INTO staff_actor (email, actor, added_at) VALUES (?, ?, CURRENT_TIMESTAMP)').bind(email, actor).run();
  await db.batch(__REGION_DDL__.split(';').filter(sql => sql.trim()).map(sql => db.prepare(sql)));
  const token = await mintSession({ SESSION_SECRET: env.SESSION_SECRET } as OidcEnv, { id: ulid(), email, emailVerified: true });
  headers = { authorization: 'Bearer ' + token };
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  await host.admin.createTenant(actor, { id: tenant, slug: 'region-team', name: 'Team' });
  for (const { scopeId, vertical } of [placement, second, pinned]) {
    await host.provisionScope(actor, { tenantId: tenant, scopeId, vertical, jurisdiction: scopeId === pinned.scopeId ? 'us' : 'global' });
    await host.admin.activateScope(actor, tenant, scopeId);
  }
});

it('requires a rostered person even for a service or dev actor', async () => {
  expect((await request('', undefined, {})).status).toBe(401);
  expect((await request('', region('east'), { [SERVICE_TOKEN_HEADER]: 'test-service-token' })).status).toBe(401);
  expect((await request('/placements', placement, { [DEV_ACTOR_HEADER]: actor })).status).toBe(401);
  expect((await request('/west/health', undefined, {})).status).toBe(401);
  expect((await request('/west/deploy', {}, { [SERVICE_TOKEN_HEADER]: 'test-service-token' })).status).toBe(401);
});

it('rejects credentials in either the registration or the storage URL', async () => {
  const withUser = endpoint.replace('://', `://${actor}@`);
  for (const extra of [{ platformSecret: 'value' }, { endpoint: withUser }, { endpoint: endpoint + '?signature=x' }]) {
    expect((await request('', { ...region('private'), ...extra })).status).toBe(400);
  }
});

it('records nodes and derived secret references, preserving the original registration on conflict', async () => {
  const input = region('north');
  expect((await request('', input)).status).toBe(201);
  expect((await request('', { ...input, nodes: ['replacement'] })).status).toBe(409);
  const health = await request('/north/health');
  expect(health.headers.get('cache-control')).toBe('no-store');
  expect(await health.json()).toEqual({ state: 'unconfigured' });
  const { regions } = await (await request()).json<FleetRegistry>();
  expect(regions.find(r => r.id === input.id)).toEqual({
    ...input, status: 'registered', bucketKeyRef: 'REGION_NORTH_BUCKET_KEY', platformSecretRef: 'REGION_NORTH_PLATFORM_SECRET',
  });
});

it('only places an installed app and keeps the first region pin under competing writes', async () => {
  for (const key of ['west', 'south']) expect((await request('', region(key))).status).toBe(201);
  expect((await request('/placements', pinned)).status).toBe(409);
  expect((await request('/placements', { ...placement, vertical: 'other' })).status).toBe(404);
  expect((await request('/placements', { ...placement, regionId: 'unknown' })).status).toBe(409);
  const replies = await Promise.all([placement, second].map(input => request('/placements', input)));
  expect(replies.map(r => r.status).sort()).toEqual([201, 409]);
  const { placements } = await (await request()).json<FleetRegistry>();
  const [winner, other] = replies[0]!.ok ? [placement, second] : [second, placement];
  expect(placements).toEqual([{ tenantId: tenant, vertical: winner.vertical, regionId: winner.regionId }]);
  expect((await request('/placements', { ...other, regionId: winner.regionId })).status).toBe(201);
  expect(await env.AUTH_DB.prepare('SELECT added_by FROM fleet_app_placements WHERE tenant_id = ?').bind(tenant).first('added_by')).toBe(actor);
});
