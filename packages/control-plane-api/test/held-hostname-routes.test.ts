import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { KEPT_ADDRESS_LIMIT, ulid } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/** `/hostnames` over an archived app's platform address, which is kept for its team. */
const secret = 'held-hostname-secret';
const actor = platformActorId.parse(ulid());
const staff = { [DEV_ACTOR_HEADER]: actor };
const mine = tenantId.parse(ulid());
const theirs = tenantId.parse(ulid());
const app = scopeId.parse(ulid());
const name = `crm-${ulid().toLowerCase()}.held.example.com`;

let dir: string;
let host: SqliteScopeHost;
let api: ReturnType<typeof createControlPlaneApi>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-held-hostname-'));
  host = new SqliteScopeHost({ dir });
  api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, platformActorId.parse(ulid())) });
  for (const [id, slug] of [[mine, 'mine'], [theirs, 'theirs']] as const) {
    await host.admin.createTenant(actor, { id, slug: `held-${slug}`, name: slug });
  }
  await host.provisionScope(actor, { tenantId: mine, scopeId: app, jurisdiction: 'eu' });
  await host.admin.activateScope(actor, mine, app);
  await host.admin.bindHostname(actor, { hostname: name, tenantId: mine, scopeId: app, surface: 'app', region: null, canonical: false });
  await host.admin.setHostnameStatus(actor, name, 'active');
  await host.admin.archiveScope(actor, mine, app);
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('/hostnames over a kept name', () => {
  const as = async (tenant: typeof mine) => ({ [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: tenant }) });
  const names = async (query: string, headers: Record<string, string>): Promise<string[]> => {
    const res = await api.request(`/hostnames${query}`, { headers });
    expect(res.status, await res.clone().text()).toBe(200);
    return ((await res.json()) as { entries: { hostname: string }[] }).entries.map((h) => h.hostname);
  };
  const del = async (query: string, headers: Record<string, string>) => {
    const res = await api.request(`/hostnames/${name}${query}`, { method: 'DELETE', headers });
    return { status: res.status, body: await res.json() };
  };

  it('lists it only when asked, answers a delete with `kept`, and hides it from another team', async () => {
    expect(await names(`?tenantId=${mine}`, await as(mine))).toEqual([]);
    expect(await names(`?held=only&tenantId=${mine}`, await as(mine))).toEqual([name]);
    expect(await names(`?held=only&tenantId=${theirs}`, await as(theirs))).toEqual([]);
    expect(await del('', await as(mine))).toEqual({ status: 200, body: { kept: name } });
    expect(await del('', staff)).toEqual({ status: 200, body: { kept: name } });
    expect((await del('', await as(theirs))).status).toBe(404);
  });

  it('takes no status, so the hold cannot end without naming the holder', async () => {
    const patch = async (headers: Record<string, string>) => (await api.request(`/hostnames/${name}/status`, {
      method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'failed' }),
    })).status;
    expect([await patch(staff), await patch(await as(mine))]).toEqual([409, 404]);
    expect(await names('?held=only', staff)).toEqual([name]);
  });

  it('answers how many a team keeps to that team, what an archive would release, and what it did (#5796)', async () => {
    const kept = async (tenant: typeof mine, query: string, headers: Record<string, string>) => {
      const res = await api.request(`/tenants/${tenant}/kept-addresses${query}`, { headers });
      return res.status === 200 ? res.json() : res.status;
    };
    expect(await kept(mine, '', await as(mine))).toEqual({ kept: 1, limit: 20, releases: [] });
    expect(await kept(mine, '', await as(theirs))).toBe(403);
    expect(await kept(mine, '?archiving=nope', staff)).toBe(400);

    // A full team: planted in one batch, the longest archived first.
    const full = tenantId.parse(ulid());
    await host.admin.createTenant(actor, { id: full, slug: 'held-full', name: 'full' });
    const db = new Database(join(dir, '_directory.sqlite'));
    db.transaction(() => {
      for (let i = 0; i < KEPT_ADDRESS_LIMIT; i++) {
        const [scope, at] = [ulid(), new Date(Date.UTC(2026, 0, 1 + i)).toISOString()];
        db.prepare(`INSERT INTO scopes (scope_id, tenant_id, jurisdiction, status, created_at, archived_at) VALUES (?, ?, 'eu', 'archived', ?, ?)`).run(scope, full, at, at);
        db.prepare(`INSERT INTO hostnames (hostname, tenant_id, scope_id, surface, status, created_at) VALUES (?, ?, ?, 'app', 'active', ?)`).run(`full-${i}.held.example.com`, full, scope, at);
      }
    })();
    db.close();
    const next = scopeId.parse(ulid());
    await host.provisionScope(actor, { tenantId: full, scopeId: next, jurisdiction: 'eu' });
    await host.admin.activateScope(actor, full, next);
    await host.admin.bindHostname(actor, { hostname: 'next.held.example.com', tenantId: full, scopeId: next, surface: 'app', region: null, canonical: false });
    await host.admin.setHostnameStatus(actor, 'next.held.example.com', 'active');
    expect(await kept(full, `?archiving=${next}`, await as(full))).toEqual({ kept: 20, limit: 20, releases: ['full-0.held.example.com'] });
    const archived = await api.request(`/tenants/${full}/scopes/${next}/archive`, { method: 'POST', headers: await as(full) });
    expect(await archived.json()).toMatchObject({ status: 'archived', releasedAddresses: ['full-0.held.example.com'] });
  });

  it('is released by staff alone, naming the holder they saw', async () => {
    const holder = `?free=true&tenantId=${mine}&scopeId=${app}`;
    expect((await del(holder, await as(mine))).status).toBe(403);
    expect((await del('?free=true', staff)).status).toBe(400);
    expect((await del(`?free=true&tenantId=${theirs}&scopeId=${app}`, staff)).status).toBe(409);
    expect(await names(`?held=only&tenantId=${mine}`, staff)).toEqual([name]);
    expect(await del(holder, staff)).toEqual({ status: 200, body: { deleted: name } });
    expect(await names(`?held=include&tenantId=${mine}`, staff)).toEqual([]);
    expect((await del(holder, staff)).status).toBe(409);
  });
});
