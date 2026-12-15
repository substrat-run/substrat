import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { connectionId, PAYMENT_METHOD_ENTITLEMENT, platformActorId, scopeId, tenantId, type ConnectionId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ConnectionBinder } from '@substrat-run/kernel';
import { ConnectionRelayError, createControlPlaneApi, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth, type BillingCardDoors } from '../src/index.js';

/**
 * D-88 (#3186): a team's card is saved through the billing app's own Stripe connection, the one bound
 * to a running install of the app in the team that owns it. The doors stand in for the Stripe
 * connector; the binder for the one the landing pass keeps.
 */
describe("a team's card on file (D-88)", () => {
  const secret = 'billing-card-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  const APP = 'platform/billing';
  /** The platform's own team, which owns the billing app. */
  const OWNER = tenantId.parse(ulid());
  const TEAM = tenantId.parse(ulid());
  const OTHER = tenantId.parse(ulid());
  const MANAGED = tenantId.parse(ulid());

  let dir: string;
  let host: SqliteScopeHost;
  let install: ScopeId;
  const bound = new Map<ConnectionId, ScopeId[]>();
  const binder: ConnectionBinder = {
    list: async (_h, c) => (bound.get(c.id as ConnectionId) ?? []).map((s) => ({ scopeId: s, operation: 'billing/land-card', permission: 'billing:land-card' })),
    bind: async () => undefined,
    unbind: async () => undefined,
    options: () => ({}),
    exclusive: true,
  };
  const asked: unknown[] = [];
  let failWith: Error | null = null;
  const doors: BillingCardDoors = {
    setup: async (_h, c, s, req) => {
      if (failWith) throw failWith;
      asked.push(['setup', c.id, s, req]);
      return { url: 'https://checkout.example.com/c/pay/cs_test_1', live: false };
    },
    portal: async (_h, c, s, req) => {
      asked.push(['portal', c.id, s, req]);
      return { url: 'https://billing.example.com/p/session/test_1' };
    },
    refresh: async (_h, c, s, holder) => {
      asked.push(['refresh', c.id, s, holder]);
      return holder === TEAM ? { hasCard: true } : null;
    },
    charge: async () => {
      throw new Error('not asked here');
    },
  };
  const plane = (on: boolean) =>
    createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
      connectionLandings: { read: (slug, v) => host.versionConnectionLandings(slug, v), binders: { stripe: binder } },
      ...(on ? { billingCard: { app: APP, doors } } : {}),
    });
  let app: ReturnType<typeof createControlPlaneApi>;
  const call = async (t: TenantId, method: string, path: string, body?: unknown, on = app) =>
    on.request(`/tenants/${t}/billing/card${path}`, {
      method,
      headers: { [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: t }), 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const connect = async (account: string) => {
    const id = connectionId.parse(ulid());
    await host.admin.createConnection(staff, { id, tenantId: OWNER, vertical: APP, provider: 'stripe', label: account, externalAccountRef: account, secret: { key: account } });
    return id;
  };
  const back = { successUrl: 'https://dash.example.com/billing?card=saved', cancelUrl: 'https://dash.example.com/billing' };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-billing-card-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    app = plane(true);
    for (const [id, slug] of [[OWNER, 'platform'], [TEAM, 'acme'], [OTHER, 'tenant-b']] as const) await host.admin.createTenant(staff, { id, slug, name: slug });
    await host.admin.createTenant(staff, { id: MANAGED, slug: 'tenant-m', name: 'tenant-m', provisionedByTenant: TEAM });
    await host.admin.registerVertical(staff, { slug: APP, name: 'Billing', source: 'cli', ownerTenant: OWNER });
    install = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: OWNER, scopeId: install, vertical: APP });
    await host.admin.activateScope(staff, OWNER, install);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is off by default, and reads a team its own standing', async () => {
    expect((await call(TEAM, 'GET', '', undefined, plane(false))).status).toBe(501);
    expect(await (await call(TEAM, 'GET', '')).json()).toEqual({ hasCard: false });
    await host.admin.grantEntitlement(staff, TEAM, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
    expect(await (await call(TEAM, 'GET', '')).json()).toEqual({ hasCard: true });
    // Another team's token reaches no other team's card, and a managed team keeps none.
    const outside = await app.request(`/tenants/${TEAM}/billing/card`, { headers: { [SERVICE_TOKEN_HEADER]: await mintTenantToken(secret, { tenantId: OTHER }) } });
    expect(outside.status).toBe(403);
    expect((await call(MANAGED, 'POST', '', back)).status).toBe(409);
  });

  it("opens the card pages through the one connection bound to the billing app's running install", async () => {
    // No connection yet: the platform's setup is incomplete, which no team can fix.
    expect((await call(TEAM, 'POST', '', back)).status).toBe(503);
    const live = await connect('acct_platform');
    expect((await call(TEAM, 'POST', '', back)).status).toBe(503);
    bound.set(live, [install]);

    const setup = await call(TEAM, 'POST', '', { ...back, email: 'billing@acme.example' });
    expect([setup.status, await setup.json()]).toEqual([200, { url: 'https://checkout.example.com/c/pay/cs_test_1', live: false }]);
    expect((await call(TEAM, 'POST', '/portal', { returnUrl: back.cancelUrl })).status).toBe(200);
    expect(await (await call(TEAM, 'POST', '/refresh')).json()).toEqual({ saved: true, hasCard: true });
    expect(await (await call(OTHER, 'POST', '/refresh')).json()).toEqual({ saved: false, hasCard: false });
    // The team is the holder, whatever the body says, and every page goes through the bound connection.
    expect(asked).toEqual([
      ['setup', live, install, { holder: TEAM, ...back, email: 'billing@acme.example' }],
      ['portal', live, install, { holder: TEAM, returnUrl: back.cancelUrl }],
      ['refresh', live, install, TEAM],
      ['refresh', live, install, OTHER],
    ]);
    expect((await call(TEAM, 'POST', '', { ...back, holder: OTHER })).status).toBe(400);
    expect((await call(TEAM, 'POST', '', { ...back, successUrl: 'javascript:alert(1)' })).status).toBe(400);

    // The connector's refusal is the answer; a second bound connection is refused rather than guessed.
    failWith = new ConnectionRelayError('connection is not bound to this scope', 409);
    expect((await call(TEAM, 'POST', '', back)).status).toBe(409);
    failWith = null;
    const second = await connect('acct_second');
    bound.set(second, [install]);
    expect((await call(TEAM, 'POST', '', back)).status).toBe(503);
  });
});
