import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectionId, connectorConnectionSweepResult, moduleManifest, permissionKey, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { assertAllowed, ulid, undeclaredOperations, webCryptoSecretBox, type FetchLike, type ModuleRegistration, type OperationHandler } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PLANIMA_PASS_MS, PlanimaMock, bindPlanimaScope, listPlanimaBindings, planimaConnectionActivity, planimaConnectionBindings, runPlanimaCall, type PlanimaPlanPage } from '../src/index.js';
import { bindingDoorOn, stateOn, sweepOn } from './on-host.js';

/**
 * A plan too large for one pass. The consumer here is one that swaps on `final`, as the page's own
 * documentation tells it to: it stages pages by `syncId` and, on the last, replaces its plan with them.
 * What it holds between two passes is therefore what a half-read plan did to it.
 */
describe('a plan that takes several passes', () => {
  const PLAN_RECORD = permissionKey.parse('plan:record');
  const OPERATION = 'maintenance/record-plan';
  const FACILITIES = 7;

  let dir: string;
  let host: SqliteScopeHost;
  let planima: PlanimaMock;
  let clock: number;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const other = scopeId.parse(ulid());
  const conn = connectionId.parse(ulid());

  /** Per scope: the pages staged, and the action ids of the plan in force. */
  let staged: Map<string, Map<number, PlanimaPlanPage>>;
  let inForce: Map<string, number[]>;
  let landings: { scope: string; page: PlanimaPlanPage }[];
  let refuse: (page: PlanimaPlanPage, scope: string) => boolean;

  const module: ModuleRegistration = {
    manifest: moduleManifest.parse({
      id: '@test/plan',
      version: '1.0.0',
      kernelContract: '^0.0.1',
      permissions: [{ key: 'plan:record', description: 'land an external maintenance plan' }],
      events: { emits: [], consumes: [] },
      migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
      attachmentTargets: [],
      entitlementKey: 'plan',
    }),
    ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
      [OPERATION]: (async (ctx, page: PlanimaPlanPage) => {
        assertAllowed(await ctx.check(PLAN_RECORD));
        if (refuse(page, ctx.scopeId)) throw new Error('the consumer refused the page');
        landings.push({ scope: ctx.scopeId, page });
        const key = `${ctx.scopeId}:${page.syncId}`;
        const pages = page.page === 0 ? new Map<number, PlanimaPlanPage>() : (staged.get(key) ?? new Map<number, PlanimaPlanPage>());
        staged.set(key, pages.set(page.page, page));
        if (page.final) {
          if (pages.size !== page.pageCount) throw new Error(`${pages.size} of ${page.pageCount} pages are here`);
          inForce.set(ctx.scopeId, [...pages.values()].flatMap((p) => p.actions.map((a) => a.id)).sort((a, b) => a - b));
        }
        return { ok: true };
      }) as OperationHandler<never, unknown>,
    }),
  };

  const action = (facility: number, name = `Åtgärd ${facility}`) => ({ id: 1000 + facility, name, facility_id: facility, year: 2028, status: 'planned', total_price: 1000 });
  const ALL = Array.from({ length: FACILITIES }, (_, i) => 1001 + i);
  const plan = () =>
    new PlanimaMock({
      facilities: Array.from({ length: FACILITIES }, (_, i) => ({ id: i + 1, name: `Kvarteret ${i + 1}`, organizationId: 1 })),
      actions: Array.from({ length: FACILITIES }, (_, i) => action(i + 1)),
    });

  /** Every request takes a second, so a pass of 7 s is the facility list and two facilities. */
  const pass = (passMs = 7_000, over: FetchLike = planima.fetch) =>
    sweepOn(host, conn, {
      apiBase: planima.apiBase,
      fetch: async (input, init) => {
        clock += 1_000;
        return over(input, init);
      },
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
      passMs,
    });
  const bind = (scope = s) =>
    bindPlanimaScope(bindingDoorOn(host, conn), { tenantId: t, scopeId: scope, vertical: 'maintenance', operation: OPERATION, permission: PLAN_RECORD, window: { fromYear: 2026, toYear: 2030 } });
  const cursor = async (scope = s) => (await listPlanimaBindings(stateOn(host, conn))).find((b) => b.scopeId === scope)!.lastSync;
  /** Sweep until a pass leaves nothing unfinished, and say how many it took. */
  const finish = async (each: () => void = () => {}) => {
    for (let n = 1; n <= 30; n += 1) {
      const swept = await pass();
      expect(swept.failed).toEqual([]);
      if (swept.unfinished.length === 0) return n;
      each();
    }
    throw new Error('the plan was not finished in 30 passes');
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-planima-passes-'));
    planima = plan();
    clock = Date.parse('2026-09-08T00:00:00Z');
    staged = new Map();
    inForce = new Map();
    landings = [];
    refuse = () => false;
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(7)), fetch: planima.fetch });
    host.registerModule(module);
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'plan');
    await host.admin.createConnection(staff, { id: conn, tenantId: t, vertical: 'maintenance', provider: 'planima', label: 'Planima', secret: { token: 'planima-test-token' } });
    for (const scope of [s, other]) {
      await host.provisionScope(staff, { tenantId: t, scopeId: scope, jurisdiction: 'eu', vertical: 'maintenance' });
      await host.admin.activateScope(staff, t, scope);
      await host.admin.grantToConnection(staff, { connectionId: conn, permission: PLAN_RECORD, node: { tenantId: t, scopeId: scope }, grantedBy: staff });
    }
    await bind();
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('stops short of the limit the platform ends a sweep at', () => {
    expect(PLANIMA_PASS_MS).toBe(8 * 60_000);
    // The kernel's CONNECTOR_SWEEP_MAX_MS, which it does not export.
    expect(PLANIMA_PASS_MS).toBeLessThan(10 * 60_000);
  });

  it('goes on where the last pass stopped, and lands the plan as one sync', async () => {
    const first = await pass();
    expect(first).toMatchObject({ synced: [], unchanged: 0, failed: [], unfinished: [{ scopeId: s, facilities: 7, read: 2, landed: 0 }] });
    expect(landings).toEqual([]);
    expect(await cursor()).toBeUndefined();
    expect((await planimaConnectionActivity(stateOn(host, conn))).entries[0]).toMatchObject({
      status: 'reading — not yet synced',
      facts: expect.arrayContaining([{ label: 'Read so far', value: '2 of 7 facilities' }]),
    });
    const before = planima.requests.length;
    await pass();
    // The list, then facilities 3 and 4: nothing the first pass read is asked for again.
    expect(planima.requests.slice(before).filter((r) => r.includes('/buildings'))).toEqual([expect.stringContaining('/facilities/3/'), expect.stringContaining('/facilities/4/')]);

    await finish(() => expect(inForce.get(s)).toBeUndefined());
    expect(inForce.get(s)).toEqual(ALL);
    expect(landings.map((l) => l.page.page)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(new Set(landings.map((l) => l.page.syncId)).size).toBe(1);
    expect(landings.map((l) => l.page.final)).toEqual([false, false, false, false, false, false, true]);
    expect(await cursor()).toMatchObject({ facilities: 7, actions: 7, contentHash: landings[0]!.page.syncId });

    // The next round reads it all again, over passes, and lands nothing.
    await finish();
    expect(landings).toHaveLength(7);
  });

  it('keeps the plan in force until the whole of the next one landed, a removed facility included', async () => {
    await finish();
    planima.setAction(action(2, 'Ny åtgärd'));
    const without = new PlanimaMock({
      facilities: Array.from({ length: FACILITIES - 1 }, (_, i) => ({ id: i + 1, name: `Kvarteret ${i + 1}`, organizationId: 1 })),
      actions: Array.from({ length: FACILITIES }, (_, i) => action(i + 1)),
    });
    planima = without;
    await finish(() => expect(inForce.get(s)).toEqual(ALL));
    expect(inForce.get(s)).toEqual(ALL.slice(0, -1));
  });

  it('drops a sync whose plan changed while it was landing, and lands the plan as it now is', async () => {
    while (landings.length === 0) await pass();
    const abandoned = landings[0]!.page.syncId;
    // A facility already fingerprinted, and not landed yet.
    planima.setAction(action(7, 'Tidigarelagd'));
    await finish(() => expect(inForce.get(s)).toBeUndefined());
    const last = landings.at(-1)!.page;
    expect(last.syncId).not.toBe(abandoned);
    expect(landings.some((l) => l.page.syncId === abandoned && l.page.final)).toBe(false);
    expect(last.actions.map((a) => a.name)).toEqual(['Tidigarelagd']);
    expect(inForce.get(s)).toEqual(ALL);
  });

  it('lands the same pages again when the consumer refused one, and never past it', async () => {
    refuse = (p) => p.page === 3;
    let refused = 0;
    for (let i = 0; i < 12; i += 1) refused += (await pass()).failed.length;
    expect(refused).toBeGreaterThan(1);
    expect(Math.max(...landings.map((l) => l.page.page))).toBe(2);
    expect(await cursor()).toBeUndefined();
    refuse = () => false;
    await finish();
    expect(inForce.get(s)).toEqual(ALL);
  });

  it.each([
    ['a failed read, which it reports', () => new Error('Planima is down'), 1],
    ["the platform's own limit, which is no failure", () => Object.assign(new Error('the share is spent'), { name: 'SweepBudgetSpent' }), 0],
  ])('keeps what it read before %s', async (_, error, failures) => {
    const cut: FetchLike = async (input, init) => {
      if (String(input).includes('/facilities/3/')) throw error();
      return planima.fetch(input, init);
    };
    const swept = await pass(60_000, cut);
    expect(swept.failed).toHaveLength(failures);
    expect(swept.unfinished).toMatchObject([{ read: 2 }]);
    // One that gets nowhere is a failure whatever stopped it.
    expect((await pass(60_000, cut)).failed).toHaveLength(1);
  });

  it('reads one facility however long it takes, so a pass always gets further', async () => {
    expect((await pass(1)).unfinished).toMatchObject([{ read: 1 }]);
    expect((await pass(1)).unfinished).toMatchObject([{ read: 2 }]);
  });

  it('starts over when the binding reads through something else', async () => {
    await pass();
    clock += 1_000;
    await bindPlanimaScope(bindingDoorOn(host, conn), { tenantId: t, scopeId: s, vertical: 'maintenance', operation: OPERATION, permission: PLAN_RECORD, window: { fromYear: 2026, toYear: 2031 }, now: () => clock });
    expect((await pass()).unfinished).toMatchObject([{ read: 2 }]);
  });

  it('takes turns between two bindings that both need several passes', async () => {
    await bind(other);
    const turns = [];
    for (let i = 0; i < 4; i += 1) turns.push((await pass()).unfinished[0]!.scopeId);
    expect(turns).toEqual([turns[0], turns[1], turns[0], turns[1]]);
    expect(turns[0]).not.toBe(turns[1]);
  });

  it.each([
    ['while it lands a plan of several passes', 7_000],
    // Each plan fits a pass, but not both of them, so there is no progress to tell whose turn it was.
    ['when it has no progress of its own', 20_000],
  ])('does not let a scope whose landing is refused keep the other from syncing, %s', async (_, passMs) => {
    await bind(other);
    // Whichever goes first when nothing says whose turn it is.
    const [stuck, synced] = (await planimaConnectionBindings(stateOn(host, conn))).map((b) => b.binding.scopeId) as [string, string];
    refuse = (_page, scope) => scope === stuck;
    let refused = 0;
    for (let i = 0; i < 20; i += 1) refused += (await pass(passMs)).failed.length;
    expect(refused).toBeGreaterThan(1);
    expect(inForce.get(synced)).toEqual(ALL);
    // Its turn moved, and nothing else did: once its consumer takes the pages, it lands from page 0.
    expect(landings.some((l) => l.scope === stuck)).toBe(false);
    refuse = () => false;
    for (let i = 0; i < 20; i += 1) await pass(passMs);
    expect(inForce.get(stuck)).toEqual(ALL);
  });

  it('answers a hop in the wire\'s shape, over calls', async () => {
    const [carried] = await planimaConnectionBindings(stateOn(host, conn));
    const rows = new Map<string, unknown>(carried!.state.map((e) => [e.key, e.value]));
    const pages: PlanimaPlanPage[] = [];
    let calls = 0;
    for (let more = true; more; calls += 1) {
      const answer = await runPlanimaCall(
        {
          role: 'sweep-connection',
          provider: 'planima',
          connection: { id: conn, tenantId: t, vertical: 'maintenance', provider: 'planima', externalAccountRef: null, expiresAt: null, secret: { token: 'planima-test-token' } },
          bindings: [carried!.binding],
          state: [...rows].map(([key, value]) => ({ key, value })),
          config: { apiBase: planima.apiBase },
        },
        { hop: true, fetch: async (i, init) => ((clock += 1_000), planima.fetch(i, init)), clocks: { now: () => clock, sleep: async (ms) => void (clock += ms), passMs: 7_000 } },
      );
      if (answer.status !== 200 || !answer.body.ok) throw new Error(JSON.stringify(answer.body));
      const result = connectorConnectionSweepResult.parse(answer.body.result);
      for (const scope of result.scopes) {
        pages.push(...(scope.land as PlanimaPlanPage[]));
        for (const w of scope.state) rows.set(w.key, w.value);
      }
      more = result.more;
    }
    expect(calls).toBeGreaterThan(2);
    expect(pages.map((p) => p.page)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});
