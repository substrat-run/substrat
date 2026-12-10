import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PAYMENT_METHOD_ENTITLEMENT, platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { readTeamAllowanceOf } from '../src/api.js';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { checkServingCeiling, servingCeilingCheck, type ServingNotice } from '../src/serving-ceiling.js';

/**
 * D-88's serving ceiling (#3186) on the real directory: a team with no card is told once past 80% of
 * the ceiling, and held at it with every tenant its payer pays for until the month turns; a card, a
 * staff clear and the 15-minute throttle are the ways it does not hold. Each test makes its own team.
 */
describe('the serving ceiling (D-88)', () => {
  const secret = 'serving-ceiling-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse(ulid());
  const CEILING = '10';
  const month = new Date().toISOString().slice(0, 7);
  const MONTH_START = `${month}-01T00:00:00.000Z`;
  const [y, m] = month.split('-').map(Number) as [number, number];
  const NEXT_MONTH = new Date(Date.UTC(y, m, 1)).toISOString();

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const sent: ServingNotice[] = [];
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };

  /** A team whose month is `listUsd` at list, which the allowance bills at 1.3×; under `parent`, a managed one. */
  const team = async (listUsd: string | null, parent?: TenantId): Promise<TenantId> => {
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id, slug: `t-${id.slice(-8).toLowerCase()}`, name: 't', provisionedByTenant: parent ?? null });
    if (listUsd !== null) {
      await host.admin.recordModelUsage({ requestId: ulid(), line: {
        attribution: { tenant: id, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
        model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
        inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd, at: MONTH_START, elapsedMs: 10,
      } });
    }
    return id;
  };
  /** One check, past any throttle (`intervalMs: 0`) unless one is given. */
  const check = (t: TenantId, intervalMs = 0) =>
    checkServingCeiling(
      {
        ceilingUsd: CEILING,
        intervalMs,
        readAllowance: (admin, actor, payer, window, now) => readTeamAllowanceOf({}, admin, actor, payer, window, now),
        notify: async (n) => { sent.push(n); },
      },
      host.admin, staff, t, new Date(),
    );
  const notices = (payer: TenantId) => sent.filter((n) => n.payer === payer).map((n) => n.kind);
  const hold = (t: TenantId) => host.admin.servingHoldOf!(staff, t);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-serving-ceiling-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
      billingAllowance: 'on', billingServingCeiling: 'on', billingServingCeilingUsd: CEILING,
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves a team under 80% alone and tells it nothing', async () => {
    const t = await team('1');
    expect(await check(t)).toEqual({ outcome: 'under', payer: t });
    expect(notices(t)).toEqual([]);
    expect(await hold(t)).toBeNull();
  });

  it('warns a team past 80% once a month, however many checks see it', async () => {
    const t = await team('7'); // $9.10 of $10
    expect((await check(t)).outcome).toBe('warned');
    expect((await check(t)).outcome).toBe('warned');
    expect(sent.filter((n) => n.payer === t)).toEqual([{ payer: t, kind: 'warn', month, usedUsd: '9.1', ceilingUsd: CEILING, heldUntil: null }]);
    expect(await hold(t)).toBeNull();
  });

  it("holds every tenant the payer pays for until next month, from a managed tenant's usage, and stops it once", async () => {
    const root = await team('8'); // $10.40 of $10
    const managed = await team(null, root);
    expect(await check(managed)).toEqual({ outcome: 'held', payer: root });
    expect(await check(root)).toEqual({ outcome: 'held', payer: root });
    expect([await hold(root), await hold(managed)]).toEqual([NEXT_MONTH, NEXT_MONTH]);
    expect(notices(root)).toEqual(['stop']);
    expect(sent.find((n) => n.payer === root)?.heldUntil).toBe(NEXT_MONTH);
  });

  it('holds and records the stop with no sender bound, and logs it unsent once', async () => {
    const t = await team('8');
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const unbound = () => checkServingCeiling(
        { ceilingUsd: CEILING, intervalMs: 0, readAllowance: (admin, actor, payer, window, now) => readTeamAllowanceOf({}, admin, actor, payer, window, now) },
        host.admin, staff, t, new Date(),
      );
      expect((await unbound()).outcome).toBe('held');
      expect((await unbound()).outcome).toBe('held');
      expect(await hold(t)).toBe(NEXT_MONTH);
      const unsent = log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('serving-ceiling.notice-unsent'));
      expect(unsent).toHaveLength(1);
      expect(JSON.parse(unsent[0]!)).toMatchObject({ payer: t, kind: 'stop', month });
    } finally {
      log.mockRestore();
    }
  });

  it('never holds a team with a card, and a card releases a hold it already has', async () => {
    const t = await team('8');
    expect((await check(t)).outcome).toBe('held');
    await host.admin.grantEntitlement(staff, t, PAYMENT_METHOD_ENTITLEMENT, {});
    expect((await check(t)).outcome).toBe('card');
    expect(await hold(t)).toBeNull();
  });

  it('checks a payer at most once in the interval', async () => {
    const t = await team('8');
    expect((await check(t, 60_000)).outcome).toBe('held');
    expect((await check(t, 60_000)).outcome).toBe('throttled');
  });

  it('lets staff clear a hold for the rest of the month, and no one else', async () => {
    const root = await team('8');
    const managed = await team(null, root);
    await check(root);
    const token = await mintTenantToken(secret, { tenantId: root });
    const refused = await app.request(`/tenants/${root}/billing/serving-hold/clear`, { method: 'POST', headers: { [SERVICE_TOKEN_HEADER]: token } });
    expect(refused.status).toBe(403);
    const res = await app.request(`/tenants/${managed}/billing/serving-hold/clear`, { method: 'POST', headers: asStaff });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ payer: root, tenants: [root, managed].sort() });
    expect([await hold(root), await hold(managed)]).toEqual([null, null]);
    expect(await check(root)).toEqual({ outcome: 'cleared', payer: root });
    expect(await hold(root)).toBeNull();
  });

  it("releases a held team's hold when its card is granted", async () => {
    const t = await team('8');
    await check(t);
    const res = await app.request(`/tenants/${t}/entitlements/${PAYMENT_METHOD_ENTITLEMENT}`, { method: 'PUT', headers: asStaff, body: '{}' });
    expect(res.status).toBe(200);
    expect(await hold(t)).toBeNull();
  });

  it("shows Billing the ceiling and the hold, and nothing of it to a team with a card", async () => {
    const held = await team('8');
    await check(held);
    const carded = await team('1');
    await host.admin.grantEntitlement(staff, carded, PAYMENT_METHOD_ENTITLEMENT, {});
    const read = async (t: TenantId) =>
      ((await (await app.request(`/tenants/${t}/billing/allowance`, { headers: asStaff })).json()) as { servingCeiling?: unknown }).servingCeiling;
    expect(await read(held)).toEqual({ ceilingUsd: CEILING, heldUntil: NEXT_MONTH });
    expect(await read(carded)).toBeUndefined();
  });
});

/**
 * The cost rollup's hook runs inside the scheduled pass, so it is bounded: a cap of tenants and a time
 * budget per recorded day, from a start that moves with the day. Each claim here answers throttled, so
 * the walk's visits are exactly its claims.
 */
describe("the serving ceiling's cost-rollup hook (D-88)", () => {
  const actor = platformActorId.parse(ulid());
  const TENANTS = Array.from({ length: 7 }, () => tenantId.parse(ulid()));
  const walk = async (day: string, bounds?: { tenants?: number; budgetMs?: number }, msPerClaim = 0): Promise<TenantId[]> => {
    const claimed: TenantId[] = [];
    let ms = 0;
    const admin = {
      sumCostDays: async () => ({ totals: TENANTS.map((t) => ({ tenantId: t })) }),
      claimServingCheck: async (_: unknown, t: TenantId) => {
        claimed.push(t);
        ms += msPerClaim;
        return null;
      },
      recordServingNotice: async () => true,
      setServingHold: async () => undefined,
    } as unknown as HostAdmin;
    const hook = servingCeilingCheck({ ceilingUsd: '10', readAllowance: async () => null, ...(bounds ? { day: bounds } : {}) }, () => new Date(ms));
    await hook.afterCostDay(admin, actor, day);
    return claimed;
  };

  it('visits at most its cap a day, the next slice on each day after, and stops at its time budget', async () => {
    expect(new Set(await walk('2026-12-01'))).toEqual(new Set(TENANTS));
    const seen = new Set<TenantId>();
    for (const day of ['2026-12-01', '2026-12-02', '2026-12-03']) {
      const claimed = await walk(day, { tenants: 3 });
      expect(claimed).toHaveLength(3);
      for (const t of claimed) seen.add(t);
    }
    // Three days of three cover all seven.
    expect(seen.size).toBe(TENANTS.length);
    // 10 ms a claim against 25 ms: the third claim ends past the budget, so the walk stops there.
    expect(await walk('2026-12-01', { budgetMs: 25 }, 10)).toHaveLength(3);
  });
});
