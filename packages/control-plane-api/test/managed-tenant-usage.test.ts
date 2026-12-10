// D-80: a manager lists the tenants it provisioned and reads the usage of each, as amounts only,
// behind `managedTenantList` and `managedTenantUsage`. The manager is the path's pin; the managed
// tenant is judged against the directory's `provisionedByTenant`.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

const secret = 'managed-tenant-usage-secret';
const BUILDER_HEADER = 'x-test-builder';
const actor = platformActorId.parse(ulid());
const serviceActor = platformActorId.parse(ulid());
const builderActor = platformActorId.parse(ulid());
const manager = tenantId.parse(ulid());
const managed = tenantId.parse(ulid());
const unrelated = tenantId.parse(ulid());
const scope = scopeId.parse(ulid());
let dir: string;
let host: SqliteScopeHost;
const apiWith = (on: boolean) => createControlPlaneApi({
  host,
  authenticate: UNSAFE_devPlatformActorAuth(),
  authenticateTenantService: tenantTokenAuth(secret, serviceActor),
  authenticateBuilder: (req: Request) => {
    const pinned = req.headers.get(BUILDER_HEADER);
    return pinned ? { actor: builderActor, tenantId: tenantId.parse(pinned), tenantSlug: 'acme' } : null;
  },
  ...(on ? { managedTenantUsage: 'on' as const, managedTenantList: 'on' as const } : {}),
});
const credential = async (tenant: string) => ({ [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: tenantId.parse(tenant) }) });
const usagePath = (pin: string, of: string) => `/tenants/${pin}/managed-tenants/${of}/metered-usage`;
const listPath = (pin: string) => `/tenants/${pin}/managed-tenants`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-managed-usage-'));
  host = new SqliteScopeHost({ dir });
  await host.admin.createTenant(actor, { id: manager, slug: 'acme', name: 'Acme' });
  await host.admin.createTenant(actor, { id: managed, slug: 'tenant-a', name: 'Tenant A', provisionedByTenant: manager });
  await host.admin.createTenant(actor, { id: unrelated, slug: 'tenant-b', name: 'Tenant B' });
  await host.provisionScope(actor, { tenantId: managed, scopeId: scope, vertical: null });
  await host.admin.activateScope(actor, managed, scope);
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const at = `${day}T12:00:00.000Z`;
  await host.admin.recordScopeStorage!(actor, [{ tenantId: managed, scopeId: scope, bytes: 4_096, readAt: at }]);
  await host.admin.recordRequestDay!(actor, { day, attemptedAt: at, counts: [{ tenantId: managed, vertical: 'field-notes', scopeId: scope, requests: 5, class2xx: 5, class3xx: 0, class4xx: 0, class5xx: 0, rateLimited: 0, sampled: true }] });
  await host.admin.recordModelUsage({ requestId: 'managed-model-1', line: {
    attribution: { tenant: managed, scope, vertical: 'field-notes', version: '1', operation: 'ask' },
    model: 'provider:secret-model', provider: 'provider', modelId: 'secret-model', reported: true,
    inputTokens: 20, outputTokens: 4, cachedInputTokens: 0, cacheWriteTokens: 0,
    listUsd: '1.00', at, elapsedMs: 10,
  } });
  await host.admin.recordBuildUsage({ buildId: 'managed-build-1', tenantId: managed, vertical: 'field-notes', ms: 30_000, at });
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it('answers 501 while the setting is off, to the manager and to staff alike', async () => {
  const off = apiWith(false);
  expect((await off.request(usagePath(manager, managed), { headers: await credential(manager) })).status).toBe(501);
  expect((await off.request(usagePath(manager, managed), { headers: { [DEV_ACTOR_HEADER]: actor } })).status).toBe(501);
  expect((await off.request(listPath(manager), { headers: await credential(manager) })).status).toBe(501);
});

it('lists the manager\'s provisioned tenants, and only those, to the manager and staff', async () => {
  const on = apiWith(true);
  const response = await on.request(listPath(manager), { headers: await credential(manager) });
  expect(response.status, await response.clone().text()).toBe(200);
  const body = await response.json();
  expect(body.entries).toEqual([{ id: managed, slug: 'tenant-a', name: 'Tenant A', status: 'active', createdAt: expect.any(String) }]);
  expect(body.nextCursor).toBeNull();
  const cases: [string, string, Record<string, string>, number][] = [
    ['staff', listPath(manager), { [DEV_ACTOR_HEADER]: actor }, 200],
    ['the managed tenant naming its manager\'s path', listPath(manager), await credential(managed), 403],
    ['the manager\'s builder', listPath(manager), { [BUILDER_HEADER]: manager }, 403],
  ];
  for (const [who, path, headers, status] of cases) {
    expect((await on.request(path, { headers })).status, who).toBe(status);
  }
  const own = await on.request(listPath(managed), { headers: await credential(managed) });
  expect((await own.json()).entries, 'a tenant that provisioned none lists none').toEqual([]);
});

it('gives the manager its managed tenant\'s amounts per meter and per day, naming no app, model or scope', async () => {
  const response = await apiWith(true).request(usagePath(manager, managed), { headers: await credential(manager) });
  expect(response.status, await response.clone().text()).toBe(200);
  const body = await response.json();
  expect(body.tenant).toEqual({ id: managed, slug: 'tenant-a', name: 'Tenant A' });
  expect(body.storage).toMatchObject({ bytes: 4_096, sampled: 1, total: 1 });
  expect(body.requests).toMatchObject({ requests: 5, coveredDays: 1 });
  expect(body.models).toMatchObject({ state: 'complete', calls: 1, reportedCalls: 1, inputTokens: 20, outputTokens: 4 });
  expect(body.builds).toMatchObject({ state: 'complete', builds: 1, ms: 30_000 });
  expect(body.days).toHaveLength(30);
  expect(body.days.at(-1)).toEqual({ day: body.days.at(-1).day, requests: 5, modelCalls: 1, tokens: 24, storedBytes: 4_096, storedScopes: 1 });
  const text = JSON.stringify(body);
  for (const leaked of ['field-notes', 'secret-model', scope, 'byVertical', 'Usd', 'excluded']) expect(text).not.toContain(leaked);
});

it('refuses every caller but the manager and staff, and every tenant the manager did not provision', async () => {
  const on = apiWith(true);
  const cases: [string, string, Record<string, string>, number][] = [
    ['staff', usagePath(manager, managed), { [DEV_ACTOR_HEADER]: actor }, 200],
    ['a tenant the manager did not provision', usagePath(manager, unrelated), await credential(manager), 404],
    ['an id no tenant has', usagePath(manager, ulid()), await credential(manager), 404],
    ['the managed tenant asking of its own manager', usagePath(managed, manager), await credential(managed), 404],
    ['the managed tenant naming its manager\'s path', usagePath(manager, managed), await credential(managed), 403],
    ['an unrelated tenant naming the manager\'s path', usagePath(manager, managed), await credential(unrelated), 403],
    ['the manager\'s builder', usagePath(manager, managed), { [BUILDER_HEADER]: manager }, 403],
  ];
  for (const [who, path, headers, status] of cases) {
    expect((await on.request(path, { headers })).status, who).toBe(status);
  }
});
