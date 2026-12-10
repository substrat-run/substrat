/**
 * The billing app, replayed from its concept (`spec/concept.md`): the Stripe connection lands each
 * team's card standing, the newer read stands, the control plane hears of a team's first landing
 * and of every change to whether it has a card, and the platform team's staff read the rows.
 *
 * The connection is granted `billing:land-card` by hand here. On the platform the same grant is
 * made by the connector pass, from the manifest's landing declaration (#2316).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { isPlatformRequest, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox, type ScopeStub } from '@substrat-run/kernel';
import { MODULES, ROLES, permissions } from '../src/provision.js';

interface CardRow {
  id: string;
  holder: string;
  has_card: number;
  brand: string | null;
  last4: string | null;
  exp_month: number | null;
  exp_year: number | null;
  live: number;
  observed_at: string;
  reported_at: string;
}
type Landed = CardRow & { landed: boolean; reported: boolean };

const TEAM_A = '01JTEAMA00000000000000000A';
const TEAM_B = '01JTEAMB00000000000000000B';

describe('billing: a team’s card on file', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let connection: ScopeStub;
  let staffer: ScopeStub;
  let nobody: ScopeStub;
  const staff = platformActorId.parse(ulid());
  const tenant = tenantId.parse(ulid());
  const scope = scopeId.parse(ulid());
  const connId = ulid();

  const landing = (over: Partial<Record<string, unknown>>) => ({
    record: 'card',
    change: 'upsert',
    connectionId: connId,
    holder: TEAM_A,
    customerId: 'cus_team_a',
    hasCard: true,
    card: { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
    live: false,
    observedAt: '2026-12-10T10:00:00.000Z',
    ...over,
  });
  const land = (over: Partial<Record<string, unknown>> = {}) =>
    connection.invoke<Landed, unknown>('billing/land-card', landing(over));
  const standings = async () =>
    (await host.listPlatformRequests(tenant, scope))
      .filter(isPlatformRequest)
      .filter((r) => r.kind === 'set-payment-standing')
      .map((r) => r.payload);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-billing-'));
    // A sealed credential needs a box; the key is a fixture's, and the connection never calls out.
    host = new SqliteScopeHost({ dir, permissions, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)) });
    for (const m of MODULES) host.registerModule(m);
    await host.admin.createTenant(staff, { id: tenant, slug: `platform-${tenant.slice(-6).toLowerCase()}`, name: 'Platform' });
    await host.admin.grantEntitlement(staff, tenant, 'billing');
    await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'billing' });
    await host.admin.activateScope(staff, tenant, scope);
    for (const role of ROLES) await host.admin.defineRole(staff, tenant, role);

    const support = principalId.parse(ulid());
    await host.admin.assignRole(staff, { principalId: support, roleKey: 'owner', node: { tenantId: tenant, scopeId: scope } });
    staffer = await host.getScope(support, tenant, scope);
    nobody = await host.getScope(principalId.parse(ulid()), tenant, scope);

    await host.admin.createConnection(staff, {
      id: connId as never,
      tenantId: tenant,
      vertical: 'billing',
      provider: 'stripe',
      label: 'Stripe (test mode)',
      secret: { accessToken: 'test-key' },
    });
    await host.admin.grantToConnection(staff, {
      connectionId: connId,
      permission: 'billing:land-card' as never,
      node: { tenantId: tenant, scopeId: scope },
      grantedBy: staff,
    });
    connection = await host.getConnectorScope(connId as never, scope);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lands a team’s first card and reports the team’s standing once', async () => {
    const first = await land();
    expect(first).toMatchObject({
      holder: TEAM_A,
      has_card: 1,
      brand: 'visa',
      last4: '4242',
      exp_month: 12,
      exp_year: 2030,
      live: 0,
      observed_at: '2026-12-10T10:00:00.000Z',
      landed: true,
      reported: true,
    });
    expect(await standings()).toEqual([{ tenantId: TEAM_A, hasCard: true }]);
  });

  it('writes a replacement card without reporting a standing that did not change', async () => {
    const before = (await land({ observedAt: '2026-12-10T10:00:00.000Z' })) as Landed;
    const replaced = await land({
      customerId: 'cus_team_a',
      card: { brand: 'mastercard', last4: '5555', expMonth: 3, expYear: 2031 },
      observedAt: '2026-12-10T11:00:00.000Z',
    });
    expect(replaced).toMatchObject({ has_card: 1, brand: 'mastercard', last4: '5555', landed: true, reported: false });
    expect(replaced.reported_at).toBe(before.reported_at);
    expect(await standings()).toHaveLength(1);
  });

  it('keeps the newer read when a delivery arrives late or twice', async () => {
    const late = await land({ hasCard: false, card: null, observedAt: '2026-12-10T09:00:00.000Z' });
    expect(late).toMatchObject({ has_card: 1, brand: 'mastercard', landed: false, reported: false });
    const repeat = await land({ hasCard: false, card: null, observedAt: '2026-12-10T11:00:00.000Z' });
    expect(repeat).toMatchObject({ has_card: 1, landed: false });
    expect(await standings()).toHaveLength(1);
  });

  it('reports a removed card, and clears what the row knew about it', async () => {
    const removed = await land({ hasCard: false, card: null, observedAt: '2026-12-10T12:00:00.000Z' });
    expect(removed).toMatchObject({ has_card: 0, brand: null, last4: null, exp_month: null, exp_year: null, landed: true, reported: true });
    expect(await standings()).toEqual([
      { tenantId: TEAM_A, hasCard: true },
      { tenantId: TEAM_A, hasCard: false },
    ]);
  });

  it('gives the platform team’s staff every team’s row, filtered by standing', async () => {
    await land({ holder: TEAM_B, customerId: 'cus_team_b', observedAt: '2026-12-10T13:00:00.000Z' });
    const all = await staffer.invoke<{ entries: CardRow[] }, unknown>('billing/list-cards', {});
    expect(all.entries.map((r) => [r.holder, r.has_card]).sort()).toEqual([
      [TEAM_A, 0],
      [TEAM_B, 1],
    ]);
    const carded = await staffer.invoke<{ entries: CardRow[] }, unknown>('billing/list-cards', { has_card: 1 });
    expect(carded.entries.map((r) => r.holder)).toEqual([TEAM_B]);
  });

  it('lets no person land a card, and no connection or stranger read the rows', async () => {
    await expect(staffer.invoke('billing/land-card', landing({ observedAt: '2026-12-10T14:00:00.000Z' }))).rejects.toThrow(
      /billing:land-card/,
    );
    await expect(nobody.invoke('billing/list-cards', {})).rejects.toThrow(/billing:read/);
    await expect(connection.invoke('billing/list-cards', {})).rejects.toThrow(/billing:read/);
    // The doors beside them stay open: the connection still lands, the staff still read.
    expect((await land({ observedAt: '2026-12-10T14:00:00.000Z' })).landed).toBe(true);
    expect((await staffer.invoke<{ entries: CardRow[] }, unknown>('billing/list-cards', {})).entries).toHaveLength(2);
  });
});
