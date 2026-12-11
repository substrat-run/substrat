import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  PAYMENT_METHOD_ENTITLEMENT,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  SET_PAYMENT_STANDING_KIND,
  tenantId,
  type PlatformRequest,
} from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { drainScopePlatformRequests, setPaymentStandingHandler, type PlatformRequestContext } from '../src/index.js';

/**
 * `set-payment-standing` (D-88, #3186): the billing app's word on a team's card becomes that team's
 * `payment-method` entitlement, and no other app's word does.
 */
describe('setPaymentStandingHandler', () => {
  const staff = platformActorId.parse(ulid());
  const PLATFORM = tenantId.parse(ulid());
  const TEAM = tenantId.parse(ulid());
  const OTHER = tenantId.parse(ulid());
  const BILLING = 'platform/billing';
  let dir: string;
  let host: SqliteScopeHost;
  let handler: ReturnType<typeof setPaymentStandingHandler>;

  const ask = (ctx: Partial<PlatformRequestContext>, payload: unknown) =>
    handler(
      { tenantId: PLATFORM, scopeId: scopeId.parse(ulid()), vertical: BILLING, ...ctx },
      { id: ulid(), kind: SET_PAYMENT_STANDING_KIND, payload } as unknown as PlatformRequest,
    );
  /** A standing grant: present and with no expiry, which is what the change gate reads as a card. */
  const hasKey = async () =>
    (await host.admin.listEntitlements(staff, TEAM)).some((g) => g.entitlementKey === PAYMENT_METHOD_ENTITLEMENT && g.expiresAt == null);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-payment-standing-'));
    host = new SqliteScopeHost({ dir });
    for (const [id, slug] of [[PLATFORM, 'platform'], [TEAM, 'acme'], [OTHER, 'tenant-b']] as const) await host.admin.createTenant(staff, { id, slug, name: slug });
    await host.admin.registerVertical(staff, { slug: BILLING, name: 'billing', source: 'cli', ownerTenant: PLATFORM });
    await host.admin.registerVertical(staff, { slug: 'tenant-b/shop', name: 'shop', source: 'cli', ownerTenant: OTHER });
    handler = setPaymentStandingHandler({ admin: host.admin, actor: staff, billingApp: BILLING });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("grants the team's key on a card and revokes it when the card is gone, each time it is told", async () => {
    // An earlier grant that expired (a staff grant, say) is replaced by a standing one, not kept.
    await host.admin.grantEntitlement(staff, TEAM, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: '2026-01-01T00:00:00.000Z' });
    expect(await ask({}, { tenantId: TEAM, hasCard: true })).toMatchObject({ status: 'done', result: { tenantId: TEAM, hasCard: true } });
    expect(await ask({}, { tenantId: TEAM, hasCard: true })).toMatchObject({ status: 'done' });
    expect(await hasKey()).toBe(true);
    expect(await ask({}, { tenantId: TEAM, hasCard: false })).toMatchObject({ status: 'done', result: { hasCard: false } });
    expect(await ask({}, { tenantId: TEAM, hasCard: false })).toMatchObject({ status: 'done' });
    expect(await hasKey()).toBe(false);
  });

  it('ends the serving hold of a team held at the ceiling once its card is reported (D-88)', async () => {
    const holdOf = () => host.admin.servingHoldOf!(staff, TEAM);
    // A hold that lapses long after the test: only the card can be what ends it.
    await host.admin.setServingHold!(staff, TEAM, '2999-01-01T00:00:00.000Z');
    // A card gone leaves the team held.
    expect(await ask({}, { tenantId: TEAM, hasCard: false })).toMatchObject({ status: 'done' });
    expect(await holdOf()).toBe('2999-01-01T00:00:00.000Z');
    expect(await ask({}, { tenantId: TEAM, hasCard: true })).toMatchObject({ status: 'done' });
    expect(await holdOf()).toBeNull();
    // Left as the first test leaves it: no card, for the refusals below to grant nothing on.
    expect(await ask({}, { tenantId: TEAM, hasCard: false })).toMatchObject({ status: 'done' });
  });

  it.each([
    ['another app', { tenantId: OTHER, vertical: 'tenant-b/shop' }],
    ["the billing app installed in another team's tenant", { tenantId: OTHER }],
  ] as const)('refuses %s and grants nothing', async (_, ctx) => {
    expect(await ask(ctx, { tenantId: TEAM, hasCard: true })).toMatchObject({ status: 'failed', failure: { origin: 'platform', code: 'forbidden' } });
    expect(await hasKey()).toBe(false);
  });

  it("waits while an earlier standing for the same team is open, and not for another team's", async () => {
    const earlier = (team: string) => [{ kind: SET_PAYMENT_STANDING_KIND, payload: { tenantId: team, hasCard: true } } as unknown as PlatformRequest];
    expect(await ask({ unsettledBefore: earlier(TEAM) }, { tenantId: TEAM, hasCard: false })).toEqual({ status: 'deferred' });
    expect(await ask({ unsettledBefore: earlier(OTHER) }, { tenantId: TEAM, hasCard: false })).toMatchObject({ status: 'done' });
  });

  it('applies standings in the order the app raised them, when the earlier one is retried after the later', async () => {
    // The app saw a card, then saw it removed: grant, then revoke. The grant's first pass throws.
    let refuseGrant = true;
    const admin = new Proxy(host.admin, {
      get(target, prop) {
        if (prop === 'grantEntitlement' && refuseGrant) {
          return async () => {
            refuseGrant = false;
            throw new Error('directory busy');
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as HostAdmin;
    const raised = (hasCard: boolean): PlatformRequest => ({
      id: platformRequestId.parse(ulid()),
      kind: SET_PAYMENT_STANDING_KIND,
      payload: { tenantId: TEAM, hasCard },
      requestedBy: principalId.parse(ulid()),
      impersonation: null,
      status: 'pending',
      attempts: 0,
      lastError: null,
      failure: null,
      result: null,
      requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'],
      settledAt: null,
    });
    const journal = [raised(true), raised(false)];
    const client = {
      listPlatformRequests: async () => journal.filter((r) => r.status === 'pending').map((r) => ({ ...r })),
      settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: PlatformRequest['status'] }) => {
        const row = journal.find((r) => r.id === id)!;
        Object.assign(row, { status: o.status, attempts: row.attempts + 1 });
      },
    };
    const drain = () =>
      drainScopePlatformRequests(
        client,
        { tenantId: PLATFORM, scopeId: scopeId.parse(ulid()), vertical: BILLING, scope: { kind: 'app', forkedFrom: null }, lifecycle: { scope: 'active', tenant: 'active' } },
        { [SET_PAYMENT_STANDING_KIND]: setPaymentStandingHandler({ admin, actor: staff, billingApp: BILLING }) },
      );
    // First pass: the grant stays pending, and the revoke waits for it without spending an attempt.
    expect(await drain()).toMatchObject({ drained: 2, done: 0, pending: 2 });
    expect(journal.map((r) => [r.status, r.attempts])).toEqual([['pending', 1], ['pending', 0]]);
    // Second pass: the grant lands, then the revoke, so the team ends with no card.
    expect(await drain()).toMatchObject({ drained: 2, done: 2, pending: 0 });
    expect(await hasKey()).toBe(false);
  });

  it.each([
    ['a payload that is not a standing', { tenantId: TEAM, hasCard: 'yes' }],
    ['an unknown team', { tenantId: tenantId.parse(ulid()), hasCard: true }],
  ] as const)('fails %s', async (_, payload) => {
    expect(await ask({}, payload)).toMatchObject({ status: 'failed' });
  });
});
