import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PAYMENT_METHOD_ENTITLEMENT, platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { readTeamAllowanceOf } from '../src/api.js';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';
import { checkServingCeiling, servingCeilingCheck, servingWalkOrder, type ServingCeilingOptions, type ServingNotice } from '../src/serving-ceiling.js';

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

  /** `listUsd` more of the month at list, which the allowance bills at 1.3×. */
  const spend = (id: TenantId, listUsd: string) =>
    host.admin.recordModelUsage({ requestId: ulid(), line: {
      attribution: { tenant: id, scope: scopeId.parse(ulid()), vertical: 'acme/desk', version: '1', operation: 'ask' },
      model: 'provider:model', provider: 'provider', modelId: 'model', reported: true,
      inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, cacheWriteTokens: 0, listUsd, at: MONTH_START, elapsedMs: 10,
    } });
  /** A team whose month is `listUsd` at list; under `parent`, a managed one. */
  const team = async (listUsd: string | null, parent?: TenantId): Promise<TenantId> => {
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id, slug: `t-${id.slice(-8).toLowerCase()}`, name: 't', provisionedByTenant: parent ?? null });
    if (listUsd !== null) await spend(id, listUsd);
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
  /** One check with the pause at the allowance switched on (5 USD this month), past any throttle. */
  const pauseCheck = (t: TenantId, options: Partial<ServingCeilingOptions> = {}) =>
    checkServingCeiling(
      {
        ceilingUsd: CEILING,
        intervalMs: 0,
        pauseAtAllowance: true,
        readAllowance: (admin, actor, payer, window, now) => readTeamAllowanceOf({}, admin, actor, payer, window, now),
        notify: async (n) => { sent.push(n); },
        ...options,
      },
      host.admin, staff, t, new Date(),
    );
  const notices = (payer: TenantId) => sent.filter((n) => n.payer === payer).map((n) => n.kind);
  const hold = (t: TenantId) => host.admin.servingHoldOf!(staff, t);
  const pause = (t: TenantId) => host.admin.backgroundPauseOf!(staff, t);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-serving-ceiling-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(secret, service),
      billingAllowance: 'on', billingServingCeiling: 'on', billingServingCeilingUsd: CEILING, billingAllowancePause: 'on',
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

  it('leaves the hold and the pause when staff grant a card that has already expired', async () => {
    const t = await team('8'); // past the $5 allowance and the $10 ceiling
    await pauseCheck(t);
    expect([await hold(t), await pause(t)]).toEqual([NEXT_MONTH, NEXT_MONTH]);
    const body = JSON.stringify({ expiresAt: '2020-01-01T00:00:00.000Z' });
    const res = await app.request(`/tenants/${t}/entitlements/${PAYMENT_METHOD_ENTITLEMENT}`, { method: 'PUT', headers: asStaff, body });
    expect(res.status).toBe(200);
    expect([await hold(t), await pause(t)]).toEqual([NEXT_MONTH, NEXT_MONTH]);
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

  // D-88's hard cap at the free allowance (2026-12-21): the same check, behind its own switch.
  it('pauses every tenant the payer pays for at its allowance until next month, holds nothing, and tells it once', async () => {
    const root = await team('4'); // $5.20 of the $5 allowance, under 80% of the $10 ceiling
    const managed = await team(null, root);
    expect(await pauseCheck(managed)).toEqual({ outcome: 'paused', payer: root });
    expect(await pauseCheck(root)).toEqual({ outcome: 'paused', payer: root });
    expect([await pause(root), await pause(managed), await hold(root)]).toEqual([NEXT_MONTH, NEXT_MONTH, null]);
    expect(sent.filter((n) => n.payer === root)).toEqual([
      { payer: root, kind: 'pause', month, usedUsd: '5.2', ceilingUsd: CEILING, allowanceUsd: '5', heldUntil: NEXT_MONTH },
    ]);
  });

  it('pauses at the allowance itself, and not under it, in a month with no allowance, or with the switch off', async () => {
    const under = await team('3'); // $3.90
    const over = await team('4');
    const allowanceOf = (allowanceUsd: (used: string) => string | null) => ({
      readAllowance: async (...a: Parameters<ServingCeilingOptions['readAllowance']>) => {
        const read = await readTeamAllowanceOf({}, ...a);
        return read && { ...read, allowanceUsd: allowanceUsd(read.usedUsd) };
      },
    });
    const noAllowance = allowanceOf(() => null);
    expect((await pauseCheck(await team('3'), allowanceOf((used) => used))).outcome).toBe('paused');
    expect((await pauseCheck(under)).outcome).toBe('under');
    expect((await pauseCheck(over, noAllowance)).outcome).toBe('under');
    expect((await check(over)).outcome).toBe('under');
    expect([await pause(under), await pause(over), notices(under), notices(over)]).toEqual([null, null, [], []]);
  });

  it('pauses with the ceiling switched off, and neither warns nor holds', async () => {
    const t = await team('8'); // $10.40, past the ceiling
    expect(await pauseCheck(t, { holdAtCeiling: false })).toEqual({ outcome: 'paused', payer: t });
    expect([await pause(t), await hold(t), notices(t)]).toEqual([NEXT_MONTH, null, ['pause']]);
  });

  it('tells a warning, the pause and the stop once each as a month passes all three', async () => {
    const t = await team('3.7'); // $4.81: past 80% of a $6 ceiling, under the allowance
    const sixDollars = { ceilingUsd: '6' };
    expect((await pauseCheck(t, sixDollars)).outcome).toBe('warned');
    await spend(t, '0.3'); // $5.20
    expect((await pauseCheck(t, sixDollars)).outcome).toBe('paused');
    await spend(t, '0.7'); // $6.11
    expect((await pauseCheck(t, sixDollars)).outcome).toBe('held');
    expect((await pauseCheck(t, sixDollars)).outcome).toBe('held');
    expect(notices(t)).toEqual(['warn', 'pause', 'stop']);
  });

  it('lifts the pause on a card, in the check and when the card is granted', async () => {
    const [checked, granted] = [await team('4'), await team('4')];
    for (const t of [checked, granted]) await pauseCheck(t);
    await host.admin.grantEntitlement(staff, checked, PAYMENT_METHOD_ENTITLEMENT, {});
    expect((await pauseCheck(checked)).outcome).toBe('card');
    const res = await app.request(`/tenants/${granted}/entitlements/${PAYMENT_METHOD_ENTITLEMENT}`, { method: 'PUT', headers: asStaff, body: '{}' });
    expect(res.status).toBe(200);
    expect([await pause(checked), await pause(granted)]).toEqual([null, null]);
  });

  it("lets staff lift a team's pause with the hold's clear, for the rest of the month", async () => {
    const root = await team('4');
    const managed = await team(null, root);
    await pauseCheck(root);
    const res = await app.request(`/tenants/${managed}/billing/serving-hold/clear`, { method: 'POST', headers: asStaff });
    expect(res.status).toBe(200);
    expect([await pause(root), await pause(managed)]).toEqual([null, null]);
    expect(await pauseCheck(root)).toEqual({ outcome: 'cleared', payer: root });
    expect(await pause(root)).toBeNull();
  });

  it('shows Billing the pause, and nothing of it to a team with a card', async () => {
    const paused = await team('4');
    await pauseCheck(paused);
    const carded = await team('1');
    await host.admin.grantEntitlement(staff, carded, PAYMENT_METHOD_ENTITLEMENT, {});
    const read = async (t: TenantId) =>
      ((await (await app.request(`/tenants/${t}/billing/allowance`, { headers: asStaff })).json()) as { backgroundPause?: unknown }).backgroundPause;
    expect(await read(paused)).toEqual({ pausedUntil: NEXT_MONTH });
    expect(await read(carded)).toBeUndefined();
  });
});

/**
 * The cost rollup's hook runs inside the scheduled pass, so it is bounded by a cap of payers and a time
 * budget per recorded day. On the real directory, since what a cut walk leaves out is its order's answer.
 * Each test makes its own fleet; a visit is a read of the payer's month, which answers nothing here.
 */
describe("the serving ceiling's cost-rollup hook (D-88)", () => {
  const actor = platformActorId.parse(ulid());
  const FIRST_DAY = Date.parse('2026-12-01T04:00:00Z');
  let dir: string;
  let host: SqliteScopeHost;

  const create = async (parent: TenantId | null = null): Promise<TenantId> => {
    const id = tenantId.parse(ulid());
    await host.admin.createTenant(actor, { id, slug: `f-${id.toLowerCase()}`, name: 'f', provisionedByTenant: parent });
    return id;
  };
  /**
   * One walk over `fleet` on day `n`, each visit taking `msPerVisit` and `failing`'s throwing: the payers
   * it read, in order. `unbilled` tenants have cost that day only under attributions that bill no one.
   */
  const walk = async (
    fleet: TenantId[], n: number, bounds?: { payers?: number; budgetMs?: number }, msPerVisit = 0, failing?: TenantId, unbilled: TenantId[] = [],
    rowsWritten: Partial<Record<TenantId, string>> = {}, extra: Partial<HostAdmin> = {},
  ): Promise<TenantId[]> => {
    const visited: TenantId[] = [];
    let ms = FIRST_DAY + n * 86_400_000;
    const admin: HostAdmin = {
      ...host.admin,
      sumCostDays: async () =>
        ({
          totals: [
            ...fleet.map((t) => ({ tenantId: t, attribution: 'scope', dimension: 'do_rows_written', quantity: rowsWritten[t] ?? '0' })),
            ...unbilled.flatMap((t) => [{ tenantId: t, attribution: 'object' }, { tenantId: t, attribution: 'installation' }]),
          ],
        }) as unknown as Awaited<ReturnType<NonNullable<HostAdmin['sumCostDays']>>>,
      ...extra,
    };
    const hook = servingCeilingCheck({
      ceilingUsd: '10',
      readAllowance: async (_admin, _actor, payer) => {
        visited.push(payer);
        ms += msPerVisit;
        if (payer === failing) throw new Error('the month could not be read');
        return null;
      },
      ...(bounds ? { day: bounds } : {}),
    }, () => new Date(ms));
    await hook.afterCostDay(admin, actor, new Date(ms).toISOString().slice(0, 10));
    return visited;
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-serving-hook-'));
    host = new SqliteScopeHost({ dir });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    // 10 ms a visit against 15 ms: the second visit ends past the budget, whatever the cap allows.
    ['its time budget', { budgetMs: 15 }, 10],
    ['its cap', { payers: 2 }, 0],
  ])('goes on the next day where %s stopped it, so every payer is reached', async (_name, bounds, msPerVisit) => {
    const payers = [await create(), await create(), await create(), await create(), await create()];
    const days = [];
    for (let day = 0; day < 3; day += 1) days.push(await walk(payers, day, bounds, msPerVisit));
    expect(days.map((d) => d.length)).toEqual([2, 2, 2]);
    expect(new Set(days.flat())).toEqual(new Set(payers));
  });

  it('moves a payer whose month cannot be read to the back, so it does not hold the head of the list', async () => {
    const [failing, other] = [await create(), await create()]; // Never checked, so in id order: the failing one first.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const days = [];
      for (let day = 0; day < 3; day += 1) days.push(await walk([failing, other], day, { payers: 1 }, 0, failing));
      expect(days).toEqual([[failing], [other], [failing]]);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('checks no tenant whose only cost that day bills nobody, so it takes no payer\'s place', async () => {
    // Never checked and created first, so a walk counting them would reach them before the payer.
    const idle = [await create(), await create()];
    const payer = await create();
    expect(await walk([payer], 0, { payers: 1 }, 0, undefined, idle)).toEqual([payer]);
  });

  it('visits the biggest spender of the day second, every day, whatever the cap leaves out', async () => {
    // Never checked, so oldest first in id order. The last one writes a million rows that day (1 USD at list).
    const fleet = [await create(), await create(), await create(), await create(), await create()];
    const runaway = fleet[4]!;
    const days = [];
    for (let day = 0; day < 4; day += 1) days.push(await walk(fleet, day, { payers: 2 }, 0, undefined, [], { [runaway]: '1000000' }));
    // The first visit of each day is the payer checked longest ago, so the others are reached one a day.
    expect(days).toEqual([[fleet[0], runaway], [fleet[1], runaway], [fleet[2], runaway], [fleet[3], runaway]]);
  });

  it('reaches the payer checked longest ago first even when the budget allows one visit, so none waits for ever', async () => {
    const fleet = [await create(), await create(), await create()];
    const spenders = { [fleet[1]!]: '5000000', [fleet[2]!]: '9000000' };
    const days = [];
    // 10 ms a visit against a 5 ms budget: one visit a day.
    for (let day = 0; day < 3; day += 1) days.push(await walk(fleet, day, { budgetMs: 5 }, 10, undefined, [], spenders));
    expect(days).toEqual([[fleet[0]], [fleet[1]], [fleet[2]]]);
  });

  it("ranks no payer by a cost the day bills nobody, however large", async () => {
    const [oldest, padded, bigger] = [await create(), await create(), await create()];
    const line = (tenantId: TenantId, attribution: string, quantity: string) => ({ tenantId, attribution, dimension: 'do_rows_written', quantity });
    // `padded` bills 0.1 USD at list and has a billion rows under attributions that bill no one; `bigger` bills 1 USD.
    const sumCostDays = (async () => ({
      totals: [
        line(oldest, 'scope', '0'), line(padded, 'scope', '100000'), line(bigger, 'scope', '1000000'),
        line(padded, 'object', '1000000000'), line(padded, 'installation', '1000000000'),
      ],
    })) as unknown as HostAdmin['sumCostDays'];
    expect(await walk([], 0, { payers: 2 }, 0, undefined, [], {}, { sumCostDays })).toEqual([oldest, bigger]);
  });

  it('walks the day in the old order, not skipping it, when the directory cannot answer who pays', async () => {
    const fleet = [await create(), await create(), await create()];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // A directory still on code without the method, mid-deploy: the call rejects.
      const older = { servingPayersDueOf: async () => { throw new Error('no such method'); } };
      expect(await walk(fleet, 0, { payers: 2 }, 0, undefined, [], { [fleet[2]!]: '9000000' }, older)).toEqual([fleet[0], fleet[1]]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('serving-ceiling.walk-order-failed'));
    } finally {
      warn.mockRestore();
    }
  });

  it("weighs a payer by every tenant it pays for, and asks the directory who pays", async () => {
    const [root, small] = [await create(), await create()];
    const [m1, m2] = [await create(root), await create(root)];
    const stranger = tenantId.parse(ulid());
    expect(new Set(await host.admin.servingPayersDueOf!(actor, [m1, m2, small, stranger, m1], new Date().toISOString())))
      .toEqual(new Set([{ tenantId: m1, payer: root }, { tenantId: m2, payer: root }, { tenantId: small, payer: small }]));
    // 0.6 + 0.6 at list for the root's two managed tenants outranks 1.0 for the single one.
    const cost: Record<string, string> = { [m1]: '0.6', [m2]: '0.6', [small]: '1.0' };
    const due = [{ tenantId: small, payer: small }, { tenantId: 'x', payer: stranger }, { tenantId: m1, payer: root }, { tenantId: m2, payer: root }];
    expect(servingWalkOrder(due, (t) => cost[t] ?? '0')).toEqual([small, root, stranger]);
  });

  it("reads a payer's month once however many of its tenants have cost", async () => {
    const root = await create();
    expect(await walk([await create(root), root, await create(root)], 0)).toEqual([root]);
  });
});
