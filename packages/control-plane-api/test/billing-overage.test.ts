import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { connectionId, PAYMENT_METHOD_ENTITLEMENT, platformActorId, scopeId, tenantId, type CloudflareUsageDay, type TenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ConnectionBinder } from '@substrat-run/kernel';
import { MANAGED_MONTHS_MAX } from '../src/billing-allowance.js';
import { centsDown, ConnectionRelayError, createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth, type BillingCardDoors } from '../src/index.js';

/**
 * D-88 (#3186): staff charge a closed month's overage. Only a team holding a card, whose month is
 * settled and over its allowance, is charged, the amount over cut to whole cents, and a month run
 * twice charges nobody twice. The doors stand in for the Stripe connector, which keeps that promise.
 */
describe("charging a closed month's overage (D-88)", () => {
  const secret = 'billing-overage-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  const APP = 'platform/billing';
  const OWNER = tenantId.parse(ulid());
  /** Over, with a card. */
  const CARD = tenantId.parse(ulid());
  /** Over, no card. */
  const NOCARD = tenantId.parse(ulid());
  /** No usage, with a card. */
  const UNDER = tenantId.parse(ulid());
  /** Over, provisioned by CARD (D-80). */
  const MANAGED = tenantId.parse(ulid());
  // The plane's clock: mid-February 2027, so January 2027, the first month charged, has ended.
  const NOW = new Date('2027-02-15T12:00:00.000Z');
  const MONTH = '2027-01';
  const DAYS = 31;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  // Each connection keeps its own record of what it charged, as the Stripe connector does.
  const charged = new Map<string, { invoiceId: string; amountUsd: string; finalized: boolean }>();
  const asked: unknown[] = [];
  const doors: BillingCardDoors = {
    setup: async () => ({ url: 'https://checkout.example.com/x', live: false }),
    portal: async () => ({ url: 'https://billing.example.com/x' }),
    refresh: async () => null,
    charge: async (_h, conn, _s, req) => {
      asked.push(req);
      const key = `${conn.id}:${req.holder}:${req.period}`;
      const held = charged.get(key);
      if (held) return { invoiceId: held.invoiceId, already: true, live: false };
      charged.set(key, { invoiceId: `in_${charged.size + 1}`, amountUsd: req.amountUsd, finalized: true });
      return { invoiceId: `in_${charged.size}`, already: false, live: false };
    },
    chargeRecords: async (_h, conn, holder, period) => {
      const held = charged.get(`${conn.id}:${holder}:${period}`);
      return held ? [{ scopeId: install, invoiceId: held.invoiceId, amountMinor: Number(held.amountUsd.replace('.', '')), finalized: held.finalized, live: false }] : [];
    },
  };
  /** The one connection bound to the billing app's install: the one cards are saved and charged through. */
  let boundTo: string;
  const binder: ConnectionBinder = {
    list: async (_h, conn) => (conn.id === boundTo ? [{ scopeId: install, operation: 'billing/land-card', permission: 'billing:land-card' }] : []),
    bind: async () => undefined,
    unbind: async () => undefined,
    options: () => ({}),
    exclusive: true,
  };
  let install: ReturnType<typeof scopeId.parse>;
  const plane = (on: boolean, binders: Record<string, ConnectionBinder> = { stripe: binder }) =>
    createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
      connectionLandings: { read: (slug, v) => host.versionConnectionLandings(slug, v), binders },
      billingCard: { app: APP, doors },
      ...(on ? { billingOverage: { now: () => NOW } } : {}),
    });
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const run = (month = MONTH, on = app) => on.request(`/billing/overage/${month}?limit=50`, { method: 'POST', headers: asStaff });
  const outcomes = async (res: Response) => {
    const body = (await res.json()) as { results: { tenantId: TenantId; outcome: string; amountUsd?: string }[] };
    return Object.fromEntries(body.results.filter((r) => r.tenantId !== OWNER).map((r) => [r.tenantId, r.amountUsd ? `${r.outcome} ${r.amountUsd}` : r.outcome]));
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-billing-overage-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    app = plane(true);
    for (const [id, slug] of [[OWNER, 'platform'], [CARD, 'acme'], [NOCARD, 'tenant-b'], [UNDER, 'tenant-c']] as const) await host.admin.createTenant(staff, { id, slug, name: slug });
    await host.admin.createTenant(staff, { id: MANAGED, slug: 'tenant-m', name: 'tenant-m', provisionedByTenant: CARD });
    await host.admin.registerVertical(staff, { slug: APP, name: 'Billing', source: 'cli', ownerTenant: OWNER });
    install = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: OWNER, scopeId: install, vertical: APP });
    await host.admin.activateScope(staff, OWNER, install);
    boundTo = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id: connectionId.parse(boundTo), tenantId: OWNER, vertical: APP, provider: 'stripe', label: 'platform', externalAccountRef: 'acct_platform', secret: { key: 'k' } });
    for (const t of [CARD, UNDER]) await host.admin.grantEntitlement(staff, t, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
    // $5.123 at list each: $6.6599 at the model-calls markup. CARD's month counts MANAGED's too (D-80,
    // the owner on 2026-12-09): $13.3198, so $8.3198 past the allowance, charged to CARD's card.
    for (const tenant of [CARD, NOCARD, MANAGED]) {
      await host.admin.recordModelUsage({ requestId: ulid(), line: {
        attribution: { tenant, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
        model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
        inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd: '5.123', at: `${MONTH}-02T00:00:00.000Z`, elapsedMs: 10,
      } });
    }
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is off by default, staff-only, and charges only a month that has ended', async () => {
    expect((await run(MONTH, plane(false))).status).toBe(501);
    const asTeam = await app.request(`/billing/overage/${MONTH}`, { method: 'POST', headers: { [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: CARD }) } });
    expect(asTeam.status).toBe(403);
    expect((await run('2027-02')).status).toBe(400);
    // Ended, and still whole in the window, but before the first month charged.
    const early = await run('2026-12');
    expect(early.status).toBe(400);
    expect(await early.json()).toMatchObject({ detail: expect.stringContaining('never charged') });
    expect(asked).toEqual([]);
  });

  it('charges each card-holding team the settled amount over, in whole cents, once', async () => {
    // Until the rollup has read every day of the month, nobody is charged.
    expect(await outcomes(await run())).toEqual({ [CARD]: 'not-settled', [NOCARD]: 'no-card', [UNDER]: 'not-settled', [MANAGED]: 'managed' });
    for (let d = 1; d <= DAYS; d += 1) {
      const day: CloudflareUsageDay = { day: `${MONTH}-${String(d).padStart(2, '0')}`, workers: [], doInvocations: [], doObjects: [], namespaces: [] };
      // Planted as the daily pass records it: the route refuses a day that has not ended on the wall clock.
      await host.admin.recordCostDay!(staff, { day: day.day, attemptedAt: `${day.day}T23:30:00.000Z`, usage: day });
    }
    const settled = await outcomes(await run());
    expect(settled).toEqual({ [CARD]: 'charged 8.31', [NOCARD]: 'no-card', [UNDER]: 'within', [MANAGED]: 'managed' });
    // D-80: the invoice names what the team's own month and MANAGED's each used, $6.6599 apiece: 1331
    // cents between them, the cent left over to the first, less the $5.00 allowance.
    expect(asked).toEqual([{
      holder: CARD, period: MONTH, amountUsd: '8.31', description: 'Usage past the free allowance, January 2027',
      lines: [
        { key: 'own', description: "This team's own usage, January 2027", amountMinor: 666 },
        { key: `managed:${MANAGED}`, description: 'Managed tenant tenant-m (tenant-m), January 2027', amountMinor: 665 },
        { key: 'allowance', description: 'Free allowance, January 2027', amountMinor: -500 },
      ],
    }]);
    // Run again: the connector answers `already`, and nothing new is charged.
    expect((await outcomes(await run()))[CARD]).toBe('already 8.31');
    expect(charged.size).toBe(1);
  });

  it('stops a page whose card connection cannot be found, carrying the teams it reached first', async () => {
    // A full page, in the order the route walks teams.
    const order = ((await (await run()).json()) as { results: { tenantId: TenantId }[] }).results.map((r) => r.tenantId);
    // The page has to reach other teams before the first one owing a charge, or there is nothing to carry.
    expect(order.indexOf(CARD)).toBeGreaterThan(0);
    const before = asked.length;
    const res = await run(MONTH, plane(true, {}));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { month: string; results: { tenantId: TenantId }[] };
    expect(body.month).toBe(MONTH);
    // Every team ahead of the first one owing a charge, and none from it on.
    expect(body.results.map((r) => r.tenantId)).toEqual(order.slice(0, order.indexOf(CARD)));
    expect(asked.length).toBe(before);
  });

  it('charges nothing to a team staff exempted, and charges it once it saves a card', async () => {
    const EXEMPT = tenantId.parse(ulid());
    const until = '2027-06-30T23:59:59.000Z';
    await host.admin.createTenant(staff, { id: EXEMPT, slug: 'tenant-x', name: 'tenant-x' });
    await host.admin.recordModelUsage({ requestId: ulid(), line: {
      attribution: { tenant: EXEMPT, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
      model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
      inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd: '5.123', at: `${MONTH}-03T00:00:00.000Z`, elapsedMs: 10,
    } });
    const outcomeOf = async () => ((await (await run()).json()) as { results: { tenantId: TenantId; outcome: string }[] }).results.find((r) => r.tenantId === EXEMPT);
    await host.admin.grantEntitlement(staff, EXEMPT, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: until });
    const before = asked.length;
    expect(await outcomeOf()).toEqual({ tenantId: EXEMPT, outcome: 'exempt', detail: expect.stringContaining(until) });
    expect(asked.slice(before).filter((r) => (r as { holder: TenantId }).holder === EXEMPT)).toEqual([]);
    // The billing app's grant for a saved card has no end, and replaces the exemption.
    await host.admin.grantEntitlement(staff, EXEMPT, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
    expect(await outcomeOf()).toMatchObject({ outcome: 'charged', amountUsd: '1.65' });
  });

  it('charges nothing for a month that began after the team was deleted, unless it has managed tenants to pay for', async () => {
    const ids = { before: tenantId.parse(ulid()), within: tenantId.parse(ulid()), manager: tenantId.parse(ulid()) };
    const child = tenantId.parse(ulid());
    for (const [slug, id] of Object.entries(ids)) await host.admin.createTenant(staff, { id, slug: `tenant-gone-${slug}`, name: slug });
    await host.admin.createTenant(staff, { id: child, slug: 'tenant-gone-child', name: 'child', provisionedByTenant: ids.manager });
    for (const id of Object.values(ids)) await host.admin.grantEntitlement(staff, id, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
    for (const tenant of [ids.before, ids.within, child]) {
      await host.admin.recordModelUsage({ requestId: ulid(), line: {
        attribution: { tenant, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
        model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
        inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd: '5.123', at: `${MONTH}-02T00:00:00.000Z`, elapsedMs: 10,
      } });
    }
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime('2026-12-31T23:59:00.000Z');
      for (const id of [ids.before, child, ids.manager]) await host.admin.setTenantStatus(staff, id, 'deleting');
      vi.setSystemTime(`${MONTH}-15T00:00:00.000Z`);
      await host.admin.setTenantStatus(staff, ids.within, 'deleting');
    } finally {
      vi.useRealTimers();
    }
    const got = await outcomes(await run());
    expect(got).toMatchObject({ [ids.before]: 'deleted', [ids.within]: 'charged 1.65', [ids.manager]: 'charged 1.65', [child]: 'managed' });
  });

  it("charges a team for every managed tenant below it, not only the first ones a view reads", async () => {
    // One more than a view folds: its month is closed, so the charge reads them all, two directory pages.
    const BIG = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: BIG, slug: 'tenant-big', name: 'tenant-big' });
    await host.admin.grantEntitlement(staff, BIG, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
    const below: TenantId[] = [];
    for (let i = 0; i <= MANAGED_MONTHS_MAX; i += 1) {
      const id = tenantId.parse(ulid());
      below.push(id);
      await host.admin.createTenant(staff, { id, slug: `tenant-big-${i}`, name: `tenant-big-${i}`, provisionedByTenant: BIG });
    }
    // The usage sits on the tenant a view leaves out: the last in the registry's order.
    const last = [...below].sort().at(-1)!;
    await host.admin.recordModelUsage({ requestId: ulid(), line: {
      attribution: { tenant: last, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
      model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
      inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd: '5.123', at: `${MONTH}-03T00:00:00.000Z`, elapsedMs: 10,
    } });
    for (let d = 1; d <= DAYS; d += 1) {
      const day: CloudflareUsageDay = { day: `${MONTH}-${String(d).padStart(2, '0')}`, workers: [], doInvocations: [], doObjects: [], namespaces: [] };
      await host.admin.recordCostDay!(staff, { day: day.day, attemptedAt: `${day.day}T23:30:00.000Z`, usage: day });
    }
    const outcomeOf = async (on = app) => {
      const res = await on.request(`/billing/overage/${MONTH}?limit=200`, { method: 'POST', headers: asStaff });
      const body = (await res.json()) as { results: { tenantId: TenantId; outcome: string; amountUsd?: string; detail?: string }[] };
      return body.results.find((r) => r.tenantId === BIG);
    };
    // $6.6599 at the model-calls markup, $1.6599 past the allowance.
    expect(await outcomeOf()).toMatchObject({ outcome: 'charged', amountUsd: '1.65' });
    // A team that used nothing itself reads no line of its own.
    expect(asked.at(-1)).toMatchObject({ holder: BIG, amountUsd: '1.65', lines: [{ key: `managed:${last}`, amountMinor: 665 }, { key: 'allowance', amountMinor: -500 }] });
    // Past the charge's own ceiling it is named, never left waiting to settle, and nothing is asked.
    const before = asked.length;
    const capped = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
      connectionLandings: { read: (slug, v) => host.versionConnectionLandings(slug, v), binders: { stripe: binder } },
      billingCard: { app: APP, doors }, billingOverage: { now: () => NOW, managedMax: MANAGED_MONTHS_MAX },
    });
    expect(await outcomeOf(capped)).toEqual({ tenantId: BIG, outcome: 'too-many-managed', detail: expect.stringContaining('charge it by hand') });
    expect(asked.slice(before).filter((r) => (r as { holder: TenantId }).holder === BIG)).toEqual([]);
  });

  it('charges a month once for the team when staff move the billing app to another Stripe connection', async () => {
    const first = boundTo;
    const second = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id: second, tenantId: OWNER, vertical: APP, provider: 'stripe', label: 'platform-2', externalAccountRef: 'acct_platform_2', secret: { key: 'k2' } });
    const cardOutcome = async (on = app) => {
      const body = (await (await run(MONTH, on)).json()) as { results: { tenantId: TenantId; outcome: string; invoiceId?: string; detail?: string }[] };
      return body.results.find((r) => r.tenantId === CARD);
    };
    boundTo = second;
    try {
      const before = asked.length;
      // January went through the first connection: it is charged, on the invoice made there.
      expect(await cardOutcome()).toMatchObject({ outcome: 'already', invoiceId: charged.get(`${first}:${CARD}:${MONTH}`)!.invoiceId });
      expect(asked.length).toBe(before);
      // Started there and never finished: refused until staff move back or void the draft.
      charged.get(`${first}:${CARD}:${MONTH}`)!.finalized = false;
      expect(await cardOutcome()).toMatchObject({ outcome: 'failed', detail: expect.stringContaining(`started through connection ${first}`) });
      // A plane whose doors cannot read the other connection charges nobody while it exists.
      const blind = createControlPlaneApi({
        host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
        connectionLandings: { read: (slug, v) => host.versionConnectionLandings(slug, v), binders: { stripe: binder } },
        billingCard: { app: APP, doors: { ...doors, chargeRecords: undefined } }, billingOverage: { now: () => NOW },
      });
      expect(await cardOutcome(blind)).toMatchObject({ outcome: 'failed', detail: expect.stringContaining('charge it by hand') });
      expect(asked.length).toBe(before);
    } finally {
      charged.get(`${first}:${CARD}:${MONTH}`)!.finalized = true;
      boundTo = first;
    }
  });

  it("answers a refused charge in the relay's words and logs its status", async () => {
    const refusing = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
      connectionLandings: { read: (slug, v) => host.versionConnectionLandings(slug, v), binders: { stripe: binder } },
      billingCard: { app: APP, doors: { ...doors, chargeRecords: async () => [], charge: async () => { throw new ConnectionRelayError('Stripe refused to charge: buyer@example.com', 400); } } },
      billingOverage: { now: () => NOW },
    });
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const body = (await (await run(MONTH, refusing)).json()) as { results: { tenantId: TenantId; outcome: string; amountUsd?: string; detail?: string }[] };
      const refused = body.results.find((r) => r.tenantId === CARD)!;
      expect(refused).toMatchObject({ outcome: 'failed', detail: 'Stripe refused to charge: buyer@example.com' });
      const lines = log.mock.calls.map(([line]) => JSON.parse(String(line)) as { tenantId: string }).filter((l) => l.tenantId === CARD);
      expect(lines).toEqual([{ event: 'billing-overage.failed', tenantId: CARD, month: MONTH, amountUsd: refused.amountUsd, status: 400 }]);
    } finally {
      log.mockRestore();
    }
  });

  it('cuts an amount down to whole cents, never up', () => {
    expect([centsDown('1.6599'), centsDown('2'), centsDown('0.009'), centsDown('10.5')]).toEqual(['1.65', '2.00', '0.00', '10.50']);
  });
});
