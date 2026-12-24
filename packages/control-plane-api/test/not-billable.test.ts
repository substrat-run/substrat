import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  connectionId,
  NOT_BILLABLE_ENTITLEMENT,
  PAYMENT_METHOD_ENTITLEMENT,
  platformActorId,
  scopeId,
  SET_PAYMENT_STANDING_KIND,
  tenantId,
  type CloudflareUsageDay,
  type PlatformRequest,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid, type ConnectionBinder, webCryptoSecretBox } from '@substrat-run/kernel';
import { readTeamAllowanceOf } from '../src/api.js';
import {
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  mintTenantToken,
  SERVICE_TOKEN_HEADER,
  setPaymentStandingHandler,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  type BillingCardDoors,
} from '../src/index.js';
import { checkServingCeiling } from '../src/serving-ceiling.js';

/**
 * Staff mark a team not billable (D-88 amendment, proposed, #3186): the team, and every tenant it pays
 * for, is never refused a change, held, paused, asked for a card or charged, card or no card, for every
 * month the mark touches. Only staff set and end it, with a reason. A standing that cannot be read is
 * never a refusal and never a charge.
 */
describe('a team staff marked not billable (D-88)', () => {
  const secret = 'not-billable-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  const APP = 'platform/billing';
  const month = new Date().toISOString().slice(0, 7);
  const MONTH_START = `${month}-01T00:00:00.000Z`;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const as = async (t: TenantId) => ({ [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: t }), 'content-type': 'application/json' });

  /** `listUsd` at list on `id`'s month, at `at`: billed at 1.3×, so '5' is past the $5 allowance. */
  const spend = (id: TenantId, listUsd: string, at = MONTH_START) =>
    host.admin.recordModelUsage({ requestId: ulid(), line: {
      attribution: { tenant: id, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
      model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
      inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd, at, elapsedMs: 10,
    } });
  const team = async (listUsd: string | null, parent?: TenantId, at?: string): Promise<TenantId> => {
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id, slug: `t-${id.slice(-8).toLowerCase()}`, name: 't', provisionedByTenant: parent ?? null });
    if (listUsd !== null) await spend(id, listUsd, at);
    return id;
  };
  const mark = (t: TenantId, body: unknown, headers: Record<string, string> = asStaff) =>
    app.request(`/tenants/${t}/billing/not-billable`, { method: 'PUT', headers, body: JSON.stringify(body) });
  const standing = (t: TenantId) => app.request(`/tenants/${t}/billing/change-standing`, { headers: asStaff });
  const grantOf = async (t: TenantId) => (await host.admin.listEntitlements(staff, t)).find((g) => g.entitlementKey === NOT_BILLABLE_ENTITLEMENT);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-not-billable-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
      billingGate: 'on', billingAllowance: 'on', billingServingCeiling: 'on', billingServingCeilingUsd: '10', billingAllowancePause: 'on',
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps staff's reason on the admin-log row only: the grant every scope copies carries none, and a tenant reads its log without it", async () => {
    const t = await team(null);
    expect((await mark(t, {})).status).toBe(400);
    expect((await mark(t, { reason: '  ' })).status).toBe(400);
    expect((await mark(t, { reason: 'x', until: '2020-01-01T00:00:00.000Z' })).status).toBe(400);
    const res = await mark(t, { reason: 'internal demo team', until: '2999-01-01T00:00:00.000Z' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ tenantId: t, mark: { reason: 'internal demo team', setBy: staff, until: '2999-01-01T00:00:00.000Z', live: true, endedBy: null } });
    const log = await host.admin.auditLog(staff, { tenantId: t, action: 'grantEntitlement' });
    expect(log.map((e) => [e.actor, e.after])).toEqual([[staff, expect.objectContaining({ entitlementKey: NOT_BILLABLE_ENTITLEMENT, plan: null, note: 'internal demo team' })]]);
    expect(JSON.stringify(await host.admin.listEntitlements(staff, t))).not.toContain('internal demo team');
    const theirs = await app.request(`/admin-log?tenantId=${t}&action=grantEntitlement`, { headers: await as(t) });
    expect(theirs.status).toBe(200);
    expect(JSON.stringify(await theirs.json())).not.toContain('internal demo team');
  });

  it('is neither set nor removed by a tenant credential, nor through the generic entitlement routes', async () => {
    const t = await team(null);
    await mark(t, { reason: 'partner' });
    expect((await mark(t, { reason: 'mine' }, await as(t))).status).toBe(403);
    expect((await app.request(`/tenants/${t}/billing/not-billable`, { method: 'DELETE', headers: await as(t) })).status).toBe(403);
    expect((await app.request(`/tenants/${t}/entitlements/${NOT_BILLABLE_ENTITLEMENT}`, { method: 'PUT', headers: await as(t) })).status).toBe(409);
    expect((await app.request(`/tenants/${t}/entitlements/${NOT_BILLABLE_ENTITLEMENT}`, { method: 'DELETE', headers: await as(t) })).status).toBe(403);
    for (const method of ['PUT', 'DELETE']) {
      expect((await app.request(`/tenants/${t}/entitlements/${NOT_BILLABLE_ENTITLEMENT}`, { method, headers: asStaff })).status).toBe(409);
    }
    expect(await grantOf(t)).toMatchObject({ expiresAt: null });
  });

  it("is not removed by the billing app's word on a card", async () => {
    const t = await team(null);
    await mark(t, { reason: 'partner' });
    const handler = setPaymentStandingHandler({ admin: host.admin, actor: staff, billingApp: APP });
    const owner = await team(null);
    await host.admin.registerVertical(staff, { slug: APP, name: 'billing', source: 'cli', ownerTenant: owner });
    for (const hasCard of [true, false]) {
      const out = await handler(
        { tenantId: owner, scopeId: scopeId.parse(ulid()), vertical: APP },
        { id: ulid(), kind: SET_PAYMENT_STANDING_KIND, payload: { tenantId: t, hasCard } } as unknown as PlatformRequest,
      );
      expect(out).toMatchObject({ status: 'done' });
    }
    expect(await grantOf(t)).toMatchObject({ expiresAt: null });
  });

  it('refuses to mark a managed tenant: the team that pays is the one to mark', async () => {
    const root = await team(null);
    const managed = await team(null, root);
    expect((await mark(managed, { reason: 'x' })).status).toBe(409);
  });

  it('opens the gate for a marked team past its allowance with no card, and for the tenants it pays for', async () => {
    const root = await team('5');
    const managed = await team('5', root);
    expect((await standing(root)).status).toBe(403);
    await mark(root, { reason: 'internal demo team' });
    for (const t of [root, managed]) expect(await (await standing(t)).json()).toEqual({ open: true });
  });

  it('keeps the month a mark ended in unbilled, and records who ended it beside who set it', async () => {
    const t = await team('5');
    await mark(t, { reason: 'trial' });
    const other = platformActorId.parse(ulid());
    const ended = await app.request(`/tenants/${t}/billing/not-billable`, { method: 'DELETE', headers: { ...asStaff, [DEV_ACTOR_HEADER]: other } });
    expect(await ended.json()).toMatchObject({ mark: { reason: 'trial', setBy: staff, endedBy: other, live: false } });
    expect(await grantOf(t)).toMatchObject({ plan: null });
    expect(await (await standing(t)).json()).toEqual({ open: true });
  });

  it("tells Billing it is not billed, never why, and offers no ceiling or pause", async () => {
    const t = await team('5');
    await mark(t, { reason: 'internal demo team', until: '2999-01-01T00:00:00.000Z' });
    const body = (await (await app.request(`/tenants/${t}/billing/allowance`, { headers: await as(t) })).json()) as Record<string, unknown>;
    expect(body.notBilled).toEqual({ until: '2999-01-01T00:00:00.000Z' });
    expect(body).not.toHaveProperty('servingCeiling');
    expect(body).not.toHaveProperty('backgroundPause');
    expect(JSON.stringify(body)).not.toContain('internal demo team');
  });

  it('never holds or pauses a marked payer, and marking one releases its hold and pause', async () => {
    const root = await team('10'); // $13 of a $10 ceiling, past the $5 allowance
    const check = () => checkServingCeiling(
      { ceilingUsd: '10', intervalMs: 0, pauseAtAllowance: true, readAllowance: (a, actor, p, w, n) => readTeamAllowanceOf({}, a, actor, p, w, n) },
      host.admin, staff, root, new Date(),
    );
    expect((await check()).outcome).toBe('held');
    expect(await host.admin.servingHoldOf!(staff, root)).not.toBeNull();
    expect(await host.admin.backgroundPauseOf!(staff, root)).not.toBeNull();
    await mark(root, { reason: 'internal demo team' });
    expect([await host.admin.servingHoldOf!(staff, root), await host.admin.backgroundPauseOf!(staff, root)]).toEqual([null, null]);
    expect(await check()).toEqual({ outcome: 'not-billable', payer: root });
    expect(await host.admin.servingHoldOf!(staff, root)).toBeNull();
  });

  it("releases the tenants a marked payer pays for even when the payer's own row already reads clear", async () => {
    const root = await team('10');
    const managed = await team(null, root);
    const opts = { ceilingUsd: '10', intervalMs: 0, pauseAtAllowance: true, readAllowance: readTeamAllowanceOf.bind(null, {}) } as const;
    expect((await checkServingCeiling(opts, host.admin, staff, root, new Date())).outcome).toBe('held');
    expect(await host.admin.servingHoldOf!(staff, managed)).not.toBeNull();
    // Marked without the route's release, and a claim that reads the payer's row as already cleared: what a
    // write that failed on the managed tenant, after clearing the payer's row, leaves behind.
    await host.admin.grantEntitlement(staff, root, NOT_BILLABLE_ENTITLEMENT, { expiresAt: null, plan: null });
    const cleared = new Proxy(host.admin, {
      get: (target, key) =>
        key === 'claimServingCheck'
          ? async (...args: Parameters<NonNullable<typeof target.claimServingCheck>>) => {
              const claim = await target.claimServingCheck!(...args);
              return claim && { ...claim, heldUntil: null, pausedUntil: null };
            }
          : Reflect.get(target, key),
    });
    expect(await checkServingCeiling(opts, cleared, staff, managed, new Date())).toEqual({ outcome: 'not-billable', payer: root });
    expect([await host.admin.servingHoldOf!(staff, managed), await host.admin.backgroundPauseOf!(staff, managed)]).toEqual([null, null]);
  });

  it('neither holds nor refuses a payer whose standing cannot be read', async () => {
    const root = await team('10');
    const failing = new Proxy(host.admin, {
      get: (target, key, receiver) => (key === 'listEntitlements' ? async () => { throw new Error('directory down'); } : Reflect.get(target, key, receiver)),
    });
    const out = await checkServingCeiling(
      { ceilingUsd: '10', intervalMs: 0, pauseAtAllowance: true, readAllowance: (a, actor, p, w, n) => readTeamAllowanceOf({}, a, actor, p, w, n) },
      failing, staff, root, new Date(),
    );
    expect(out).toEqual({ outcome: 'unread', payer: root });
    expect([await host.admin.servingHoldOf!(staff, root), await host.admin.backgroundPauseOf!(staff, root)]).toEqual([null, null]);
  });
});

/**
 * The monthly charge, on a plane whose clock is mid-February 2027: January is charged. A marked team is
 * not charged for any month the mark touched, nor for the month charged after it was marked, card or no
 * card; a mark that ended before the month does not reach it; a standing that cannot be read is not charged.
 */
describe("the monthly charge skips a team marked not billable (D-88)", () => {
  const staff = platformActorId.parse(ulid());
  const APP = 'platform/billing';
  const NOW = new Date('2027-02-15T12:00:00.000Z');
  const MONTH = '2027-01';
  const OWNER = tenantId.parse(ulid());
  /** Marked now, with a card. */
  const MARKED = tenantId.parse(ulid());
  /** Its mark ended on 2027-01-20, with a card: January is still not charged. */
  const ENDED_IN = tenantId.parse(ulid());
  /** Its mark ended on 2026-12-20, with a card: January is charged. */
  const ENDED_BEFORE = tenantId.parse(ulid());
  /** Provisioned by MARKED (D-80). */
  const MANAGED = tenantId.parse(ulid());

  let dir: string;
  let host: SqliteScopeHost;
  const asked: string[] = [];
  const doors: BillingCardDoors = {
    setup: async () => ({ url: 'https://checkout.example.com/x', live: false }),
    portal: async () => ({ url: 'https://billing.example.com/x' }),
    refresh: async () => null,
    charge: async (_h, _c, _s, req) => {
      asked.push(req.holder);
      return { invoiceId: `in_${asked.length}`, already: false, live: false };
    },
    chargeRecords: async () => [],
  };
  let install: ReturnType<typeof scopeId.parse>;
  let boundTo: string;
  const binder: ConnectionBinder = {
    list: async (_h, conn) => (conn.id === boundTo ? [{ scopeId: install, operation: 'billing/land-card', permission: 'billing:land-card' }] : []),
    bind: async () => undefined,
    unbind: async () => undefined,
    options: () => ({}),
    exclusive: true,
  };
  const plane = (h = host) =>
    createControlPlaneApi({
      host: h, authenticate: UNSAFE_devPlatformActorAuth(),
      connectionLandings: { read: (slug, v) => host.versionConnectionLandings(slug, v), binders: { stripe: binder } },
      billingCard: { app: APP, doors },
      billingOverage: { now: () => NOW },
    });
  const run = async (h = host) => {
    const res = await plane(h).request(`/billing/overage/${MONTH}?limit=50`, { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff } });
    const body = (await res.json()) as { results: { tenantId: TenantId; outcome: string }[] };
    return Object.fromEntries(body.results.filter((r) => r.tenantId !== OWNER).map((r) => [r.tenantId, r.outcome]));
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-not-billable-charge-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    for (const [id, slug] of [[OWNER, 'platform'], [MARKED, 'acme'], [ENDED_IN, 'tenant-b'], [ENDED_BEFORE, 'tenant-c']] as const) {
      await host.admin.createTenant(staff, { id, slug, name: slug });
    }
    await host.admin.createTenant(staff, { id: MANAGED, slug: 'tenant-m', name: 'tenant-m', provisionedByTenant: MARKED });
    await host.admin.registerVertical(staff, { slug: APP, name: 'Billing', source: 'cli', ownerTenant: OWNER });
    install = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: OWNER, scopeId: install, vertical: APP });
    await host.admin.activateScope(staff, OWNER, install);
    boundTo = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id: connectionId.parse(boundTo), tenantId: OWNER, vertical: APP, provider: 'stripe', label: 'platform', externalAccountRef: 'acct_platform', secret: { key: 'k' } });
    for (const t of [MARKED, ENDED_IN, ENDED_BEFORE]) {
      await host.admin.grantEntitlement(staff, t, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
      await host.admin.recordModelUsage({ requestId: ulid(), line: {
        attribution: { tenant: t, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
        model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
        inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd: '10', at: `${MONTH}-02T00:00:00.000Z`, elapsedMs: 10,
      } });
    }
    // Planted as the stored rows the staff routes leave: a live mark, and two that have ended.
    await host.admin.grantEntitlement(staff, MARKED, NOT_BILLABLE_ENTITLEMENT, { expiresAt: null, plan: null });
    await host.admin.grantEntitlement(staff, ENDED_IN, NOT_BILLABLE_ENTITLEMENT, { expiresAt: `${MONTH}-20T00:00:00.000Z`, plan: null });
    await host.admin.grantEntitlement(staff, ENDED_BEFORE, NOT_BILLABLE_ENTITLEMENT, { expiresAt: '2026-12-20T00:00:00.000Z', plan: null });
    for (let d = 1; d <= 31; d += 1) {
      const day: CloudflareUsageDay = { day: `${MONTH}-${String(d).padStart(2, '0')}`, workers: [], doInvocations: [], doObjects: [], namespaces: [] };
      await host.admin.recordCostDay!(staff, { day: day.day, attemptedAt: `${day.day}T23:30:00.000Z`, usage: day });
    }
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('charges only the team whose mark ended before the month', async () => {
    expect(await run()).toEqual({ [MARKED]: 'not-billable', [ENDED_IN]: 'not-billable', [ENDED_BEFORE]: 'charged', [MANAGED]: 'managed' });
    expect(asked).toEqual([ENDED_BEFORE]);
  });

  it('charges no team whose standing cannot be read', async () => {
    asked.length = 0;
    const admin = new Proxy(host.admin, {
      get: (target, key, receiver) => (key === 'listEntitlements' ? async () => { throw new Error('directory down'); } : Reflect.get(target, key, receiver)),
    });
    const failing = new Proxy(host, {
      get(target, key) {
        if (key === 'admin') return admin;
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    }) as SqliteScopeHost;
    expect(Object.values(await run(failing))).toEqual(['unreadable', 'unreadable', 'unreadable', 'managed']);
    expect(asked).toEqual([]);
  });
});
