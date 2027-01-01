import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PAYMENT_METHOD_ENTITLEMENT, platformActorId, principalId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createControlPlaneApi, DEV_ACTOR_HEADER, gateAllowanceCache, GATE_ALLOWANCE_TTL_MS, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/**
 * D-88's gate (#3186): a team past its month's free allowance with no card on file is refused changes,
 * a team with a card or under its allowance is not, a managed tenant is judged by the team that
 * provisioned it (D-80), and with the switch off nothing is refused.
 */
describe('the change gate (D-88)', () => {
  const secret = 'billing-gate-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  /** Over, no card. */
  const OVER = tenantId.parse(ulid());
  /** No usage. */
  const UNDER = tenantId.parse(ulid());
  /** Over, with a card. */
  const CARD = tenantId.parse(ulid());
  /** Over, provisioned by OVER (D-80): counted in OVER's month and judged by OVER. */
  const MANAGED = tenantId.parse(ulid());
  /** Over, provisioned by CARD (D-80): judged by CARD's card. */
  const MANAGED_BY_CARD = tenantId.parse(ulid());
  /** Provisioned by MANAGED_BY_CARD, which holds no card: judged by the root, CARD. */
  const NESTED_BY_CARD = tenantId.parse(ulid());
  /** The person a team's credential acts for: a new site's owner is the person asking for it. */
  const PERSON = principalId.parse(ulid());
  // The first instant of the current month: inside the month the gate reads, whatever day this runs.
  const MONTH_START = `${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const as = async (t: TenantId) => ({ [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: t, principal: PERSON }), 'content-type': 'application/json' });
  /** A CLI session for the team its header names, as `substrat push` signs in. */
  const slugs: Record<string, string> = { [OVER]: 'acme', [UNDER]: 'tenant-b', [CARD]: 'tenant-c' };
  const authenticateBuilder = (req: Request) => {
    const t = req.headers.get('x-test-builder');
    return t && slugs[t] ? { actor: service, tenantId: tenantId.parse(t), tenantSlug: slugs[t]! } : null;
  };
  const plane = (billingGate?: 'on', more: Pick<Parameters<typeof createControlPlaneApi>[0], 'billingGateCache'> & { host?: SqliteScopeHost } = {}) =>
    createControlPlaneApi({
      host: more.host ?? host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service), authenticateBuilder,
      ...(billingGate ? { billingGate } : {}),
      ...(more.billingGateCache ? { billingGateCache: more.billingGateCache } : {}),
    });
  /** $5 at list on the tenant's month: $6.50 at the model-calls markup, past the $5 allowance. */
  const spendFive = (tenant: TenantId) =>
    host.admin.recordModelUsage({ requestId: ulid(), line: {
      attribution: { tenant, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
      model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
      inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd: '5', at: MONTH_START, elapsedMs: 10,
    } });
  /** The directory reads the gate makes. */
  const READS = new Set(['getTenant', 'listEntitlements', 'listTenants', 'listMarkup', 'listCostRollupDays', 'sumCostDays', 'listRequestDays', 'listScopeStorage', 'summarizeModelUsage']);
  /**
   * `host` with each of its gate reads held for a macrotask and counted: a read is in the round after
   * the latest one finished before it started, so reads made side by side share a round and reads
   * made one after another do not. `rounds` is the gate's longest chain of reads.
   */
  const counting = () => {
    const seen = { rounds: 0, done: 0, calls: {} as Record<string, number> };
    const admin = new Proxy(host.admin, {
      get(target, key, receiver) {
        const value: unknown = Reflect.get(target, key, receiver);
        if (typeof key !== 'string' || !READS.has(key) || typeof value !== 'function') return value;
        return async (...args: unknown[]) => {
          const round = seen.done + 1;
          seen.rounds = Math.max(seen.rounds, round);
          seen.calls[key] = (seen.calls[key] ?? 0) + 1;
          await new Promise((r) => setTimeout(r, 0));
          try {
            return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          } finally {
            seen.done = Math.max(seen.done, round);
          }
        };
      },
    });
    const view = new Proxy(host, {
      get(target, key) {
        if (key === 'admin') return admin;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    return { view: view as SqliteScopeHost, seen };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-billing-gate-'));
    host = new SqliteScopeHost({ dir });
    app = plane('on');
    for (const [id, slug] of [[OVER, 'acme'], [UNDER, 'tenant-b'], [CARD, 'tenant-c']] as const) {
      await host.admin.createTenant(staff, { id, slug, name: slug });
      await host.admin.registerVertical(staff, { slug: `${slug}/desk`, name: 'desk', source: 'cli', ownerTenant: id });
    }
    await host.admin.createTenant(staff, { id: MANAGED, slug: 'tenant-m', name: 'tenant-m', provisionedByTenant: OVER });
    await host.admin.createTenant(staff, { id: MANAGED_BY_CARD, slug: 'tenant-n', name: 'tenant-n', provisionedByTenant: CARD });
    await host.admin.createTenant(staff, { id: NESTED_BY_CARD, slug: 'tenant-o', name: 'tenant-o', provisionedByTenant: MANAGED_BY_CARD });
    await host.admin.grantEntitlement(staff, CARD, PAYMENT_METHOD_ENTITLEMENT, {});
    // $5 at list each: $6.50 at the model-calls markup, past the $5 allowance.
    for (const tenant of [OVER, CARD, MANAGED, MANAGED_BY_CARD]) await spendFive(tenant);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const standing = (t: TenantId, on = app) => on.request(`/tenants/${t}/billing/change-standing`, { headers: asStaff });

  it('refuses a team past its allowance with no card, counting its managed tenant, saying what it used and where to add one', async () => {
    const res = await standing(OVER);
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toContain('application/problem+json');
    const body = (await res.json()) as { reason?: string; detail?: string };
    expect(body.reason).toBe('payment_required');
    // $6.50 of its own and $6.50 of the tenant it provisioned (D-80).
    expect(body.detail).toContain('has used at least $13.00 of its $5.00 free allowance');
    expect(body.detail).toContain('add a card in Billing');
  });

  it("refuses a managed tenant by its manager's month and card, naming the team that pays (D-80)", async () => {
    const res = await standing(MANAGED);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { reason?: string; detail?: string };
    expect(body.reason).toBe('payment_required');
    expect(body.detail).toContain('the team that manages this tenant has used at least $13.00');
  });

  it.each([
    ['a team under its allowance', UNDER],
    ['a team with a card on file', CARD],
    ['a managed tenant whose manager has a card', MANAGED_BY_CARD],
    ['a nested tenant whose root has a card', NESTED_BY_CARD],
  ] as const)('lets %s change', async (_, t) => {
    const res = await standing(t);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ open: true });
  });

  it('lets every team change with the switch off', async () => {
    expect((await standing(OVER, plane())).status).toBe(200);
  });

  it("refuses a team's credential asking about another team, without the gate's reason", async () => {
    const res = await app.request(`/tenants/${UNDER}/billing/change-standing`, { headers: await as(OVER) });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { reason?: string }).reason).toBeUndefined();
  });

  it.each([
    ['an install', (t: TenantId) => ({ path: '/scopes', body: { tenantId: t, scopeId: ulid(), vertical: 'acme/desk', install: true } })],
    ['a new site', (t: TenantId) => ({ path: `/tenants/${t}/scopes`, body: { scopeId: ulid(), parentScopeId: ulid(), owner: PERSON, slug: 'site', name: 'Site' } })],
  ] as const)("refuses %s on a team's own credential, and lets a team under its allowance past it", async (_, door) => {
    const ask = async (t: TenantId) => {
      const { path, body } = door(t);
      return app.request(path, { method: 'POST', headers: await as(t), body: JSON.stringify(body) });
    };
    const refused = await ask(OVER);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { reason?: string }).reason).toBe('payment_required');
    const passed = await ask(UNDER);
    expect(passed.status).not.toBe(403);
  });

  it("refuses a change on a team's own CLI session, and lets a team under its allowance past it", async () => {
    const define = (t: TenantId) =>
      app.request('/verticals/desk/environments', { method: 'POST', headers: { 'x-test-builder': t, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'staging' }) });
    const refused = await define(OVER);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { reason?: string }).reason).toBe('payment_required');
    // Past the gate, the route's own answer: this world has no preview tagged `staging` to name.
    const passed = await define(UNDER);
    expect(passed.status).toBe(404);
    expect(((await passed.json()) as { reason?: string }).reason).toBeUndefined();
  });
  it("reads a team's month in as many rounds with twelve managed tenants as with one", async () => {
    const SMALL = tenantId.parse(ulid());
    const LARGE = tenantId.parse(ulid());
    for (const [team, n] of [[SMALL, 1], [LARGE, 12]] as const) {
      await host.admin.createTenant(staff, { id: team, slug: `team-${n}`, name: `team-${n}` });
      for (let i = 0; i < n; i++) {
        await host.admin.createTenant(staff, { id: tenantId.parse(ulid()), slug: `team-${n}-m${i}`, name: `m${i}`, provisionedByTenant: team });
      }
    }
    const read = async (team: TenantId) => {
      const { view, seen } = counting();
      expect((await standing(team, plane('on', { host: view }))).status).toBe(200);
      return seen;
    };
    const small = await read(SMALL);
    const large = await read(LARGE);
    // Every month is read, the team's and each managed tenant's…
    expect(small.calls.summarizeModelUsage).toBe(2);
    expect(large.calls.summarizeModelUsage).toBe(13);
    // …in the same chain of reads: the tenant, its card, the walk's two levels beside the shared
    // readings, then every month at once.
    expect(large.rounds).toBe(small.rounds);
    expect(small.rounds).toBeLessThanOrEqual(5);
  });

  it("keeps a team's month for the TTL: a team crossing its allowance is let through until it lapses, a card counts at once", async () => {
    const TEAM = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: TEAM, slug: 'tenant-d', name: 'tenant-d' });
    let clock = 0;
    const { view, seen } = counting();
    const cached = plane('on', { host: view, billingGateCache: gateAllowanceCache({ now: () => clock }) });
    expect((await standing(TEAM, cached)).status).toBe(200);
    const reads = seen.calls.summarizeModelUsage;
    await spendFive(TEAM);
    // Within the TTL the month is the one read before the spend: no read, still open.
    clock += GATE_ALLOWANCE_TTL_MS - 1;
    expect((await standing(TEAM, cached)).status).toBe(200);
    expect(seen.calls.summarizeModelUsage).toBe(reads);
    clock += 1;
    expect((await standing(TEAM, cached)).status).toBe(403);
    // The card is read on every change, so a card added now opens the team before the refusal lapses.
    await host.admin.grantEntitlement(staff, TEAM, PAYMENT_METHOD_ENTITLEMENT, {});
    expect((await standing(TEAM, cached)).status).toBe(200);
  });
  it('keeps only a settled month: a read left pending holds up no other ask, and a failed read keeps nothing', async () => {
    const cache = gateAllowanceCache({ now: () => 0 });
    // A read whose request was cancelled, never settling.
    void cache.read('team month', () => new Promise<string>(() => {}));
    expect(await cache.read('team month', async () => 'read')).toBe('read');
    expect(await cache.read('team month', async () => 'again')).toBe('read');
    await expect(cache.read('other month', async () => { throw new Error('read failed'); })).rejects.toThrow('read failed');
    expect(await cache.read('other month', async () => 'read')).toBe('read');
  });
});
