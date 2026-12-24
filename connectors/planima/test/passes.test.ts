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
  let landings: { scope: string; page: PlanimaPlanPage; pass: number }[];
  /** Which pass a landing came from. */
  let passes: number;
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
        landings.push({ scope: ctx.scopeId, page, pass: passes });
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
  const pass = (passMs = 7_000, over: FetchLike = planima.fetch) => {
    passes += 1;
    return sweepOn(host, conn, {
      apiBase: planima.apiBase,
      fetch: async (input, init) => {
        clock += 1_000;
        return over(input, init);
      },
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
      passMs,
    });
  };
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
    passes = 0;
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
    // Landed over several passes, so under an identity of that landing's own; the cursor is the plan's hash.
    expect(await cursor()).toMatchObject({ facilities: 7, actions: 7, contentHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect((await cursor())!.contentHash).not.toBe(landings[0]!.page.syncId);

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

  /** Per sync: the pages landed, in order. Each sync's pages land once each, from 0, and only one of them is final. */
  const bySync = () => {
    const syncs = new Map<string, number[]>();
    for (const { page } of landings) syncs.set(page.syncId, [...(syncs.get(page.syncId) ?? []), page.page]);
    for (const pages of syncs.values()) expect(pages).toEqual(pages.map((_, i) => pages[0]! + i));
    return syncs;
  };
  const planOf = (ids: number[]) =>
    new PlanimaMock({
      facilities: ids.map((id) => ({ id, name: `Kvarteret ${id}`, organizationId: 1 })),
      actions: ids.map((id) => action(id)),
    });

  /** Every (syncId, page) that was delivered with two different contents: none, ever. */
  const contentsOnce = () => {
    const seen = new Map<string, string>();
    const twice: string[] = [];
    for (const { page } of landings) {
      const key = `${page.syncId}:${page.page}`;
      const content = JSON.stringify(page);
      if (seen.has(key) && seen.get(key) !== content) twice.push(key);
      seen.set(key, content);
    }
    return twice;
  };
  /**
   * The plan in force (action id → name) at two consumers of what landed, each staging by `syncId`
   * and swapping on `final`: one skips a (syncId, page) it already holds, the other a sync it already
   * swapped in.
   */
  const consumers = () => {
    const run = (skip: (page: PlanimaPlanPage, held: Set<string>, done: Set<string>) => boolean) => {
      const held = new Set<string>();
      const done = new Set<string>();
      const stagedBy = new Map<string, Map<number, PlanimaPlanPage>>();
      let plan = new Map<number, string>();
      for (const { page } of landings) {
        if (skip(page, held, done)) continue;
        held.add(`${page.syncId}:${page.page}`);
        const pages = stagedBy.get(page.syncId) ?? new Map<number, PlanimaPlanPage>();
        stagedBy.set(page.syncId, pages.set(page.page, page));
        if (page.final && pages.size === page.pageCount) {
          plan = new Map([...pages.values()].flatMap((p) => p.actions.map((a) => [a.id, a.name] as const)));
          done.add(page.syncId);
        }
      }
      return Object.fromEntries([...plan].sort(([a], [b]) => a - b));
    };
    return {
      byPage: run((page, held) => held.has(`${page.syncId}:${page.page}`)),
      bySync: run((page, _held, done) => done.has(page.syncId)),
    };
  };
  const named = (names: Record<number, string> = {}) => Object.fromEntries(ALL.map((id) => [id, names[id] ?? `Åtgärd ${id - 1000}`]));

  it('never re-sends a page it may have landed with other rows: a landing refused partway, then an edit', async () => {
    // Refuse a page once, in a pass that landed the page before it: the consumer holds that one.
    let edited: number | undefined;
    refuse = (page) => {
      if (edited !== undefined || !landings.some((l) => l.pass === passes && l.page.page === page.page - 1)) return false;
      edited = landings.find((l) => l.pass === passes && l.page.page === page.page - 1)!.page.facility!.id;
      return true;
    };
    while (edited === undefined) await pass();
    refuse = () => false;
    planima.setAction(action(edited, 'Ändrad'));
    await finish();
    expect(contentsOnce()).toEqual([]);
    const plan = named({ [1000 + edited]: 'Ändrad' });
    expect(consumers()).toEqual({ byPage: plan, bySync: plan });
  });

  it('never lands a later sync under an earlier one\'s id: an edit made while it lands, then reverted', async () => {
    while (landings.length === 0) await pass();
    planima.setAction(action(7, 'Tidigarelagd'));
    await finish();
    expect(consumers().bySync).toEqual(named({ 1007: 'Tidigarelagd' }));
    planima.setAction(action(7));
    await finish();
    expect(new Set(landings.filter((l) => l.page.final).map((l) => l.page.syncId)).size).toBe(2);
    expect(contentsOnce()).toEqual([]);
    expect(consumers()).toEqual({ byPage: named(), bySync: named() });
  });

  it('finishes the sync it started when a facility changes while it lands, and lands the change with it', async () => {
    while (landings.length === 0) await pass();
    const started = landings[0]!.page.syncId;
    // A facility already fingerprinted, and not landed yet.
    planima.setAction(action(7, 'Tidigarelagd'));
    await finish(() => expect(inForce.get(s)).toBeUndefined());
    expect([...bySync()]).toEqual([[started, [0, 1, 2, 3, 4, 5, 6]]]);
    expect(landings.at(-1)!.page).toMatchObject({ final: true, actions: [{ name: 'Tidigarelagd' }] });
    expect(inForce.get(s)).toEqual(ALL);
    // The cursor is what landed, so the next round finds the plan unchanged and lands nothing.
    expect((await cursor())!.contentHash).not.toBe(started);
    await finish();
    expect(landings).toHaveLength(7);
  });

  it('finishes a sync while the plan changes on every pass', async () => {
    let n = 0;
    while (landings.length === 0) await pass();
    await finish(() => planima.setAction(action(7, `Ändrad ${(n += 1)}`)));
    expect(n).toBeGreaterThan(1);
    expect([...bySync().values()]).toEqual([[0, 1, 2, 3, 4, 5, 6]]);
    expect(landings.filter((l) => l.page.final)).toHaveLength(1);
    expect(inForce.get(s)).toEqual(ALL);
    expect(contentsOnce()).toEqual([]);
  });

  it('leaves a facility added while it lands to the next sync', async () => {
    while (landings.length === 0) await pass();
    planima = planOf([...ALL.map((a) => a - 1000), 8]);
    await finish();
    expect(inForce.get(s)).toEqual(ALL);
    await finish();
    expect(inForce.get(s)).toEqual([...ALL, 1008]);
    const syncs = bySync();
    expect([...syncs.values()]).toEqual([[0, 1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4, 5, 6, 7]]);
  });

  it('drops the sync it started when a facility it holds is removed, and lands the plan without it', async () => {
    while (landings.length === 0) await pass();
    const abandoned = landings[0]!.page.syncId;
    planima = planOf(ALL.slice(0, -1).map((a) => a - 1000));
    await finish(() => expect(inForce.get(s)).toBeUndefined());
    const syncs = bySync();
    expect(syncs.get(abandoned)).not.toContain(6);
    expect(landings.at(-1)!.page).toMatchObject({ final: true, pageCount: 6 });
    expect(inForce.get(s)).toEqual(ALL.slice(0, -1));
  });

  it('drops the sync it started when a facility outgrows the pages it announced', async () => {
    while (landings.length === 0) await pass();
    const abandoned = landings[0]!.page.syncId;
    // 500 actions ride one page: facility 7 now needs two.
    for (let i = 0; i < 500; i += 1) planima.setAction({ ...action(7), id: 5000 + i });
    await finish();
    expect(bySync().get(abandoned)).not.toContain(6);
    expect(landings.at(-1)!.page).toMatchObject({ final: true, pageCount: 8, page: 7 });
    expect(inForce.get(s)).toHaveLength(FACILITIES + 500);
  });

  /** The walk row the version before this one left mid-landing, put in place; answers that landing's `syncId`. */
  const upgradeMidLanding = async () => {
    // The row the version before this one wrote after landing page 0 of this plan, captured from it.
    const SYNC = '4b1099b1f51bdd7a3a040d6d321ec2c89625a899b101355a0894fc900310698c';
    const ROW = {
      boundAt: '2026-09-01T00:00:00.000Z',
      window: { fromYear: 2026, toYear: 2030 },
      currency: 'SEK',
      organizationId: null,
      at: '2026-09-08T00:00:22.000Z',
      facilities: 7,
      read: {
        '1': ['892490a87cea01d958c47e1d06166565', 1, 1],
        '2': ['41245c995b2602659762968419b5e7cc', 1, 1],
        '3': ['e6b2260f52ac3ee4a90705a0e0cfae1c', 1, 1],
        '4': ['015d744b7f6bf1df0e9dbb581d6b004a', 1, 1],
        '5': ['739061528627a94e99a293bb90de14c1', 1, 1],
        '6': ['5e36b654b38183d391d220b77b7920c0', 1, 1],
        '7': ['16479ca8b636a8cd13b01224da9cbe3f', 1, 1],
      },
      landing: { syncId: SYNC, next: 1 },
    };
    await bindPlanimaScope(bindingDoorOn(host, conn), { tenantId: t, scopeId: s, vertical: 'maintenance', operation: OPERATION, permission: PLAN_RECORD, window: { fromYear: 2026, toYear: 2030 }, now: () => Date.parse(ROW.boundAt) });
    await stateOn(host, conn).put(`planima:walk:${s}`, ROW);
    staged.set(`${s}:${SYNC}`, new Map([[0, { syncId: SYNC, page: 0, pageCount: 7, final: false, actions: [{ id: 1001 }] } as PlanimaPlanPage]]));
    return SYNC;
  };

  it('finishes a landing the previous version left half done', async () => {
    const SYNC = await upgradeMidLanding();
    await finish();
    expect([...bySync()]).toEqual([[SYNC, [1, 2, 3, 4, 5, 6]]]);
    expect(inForce.get(s)).toEqual(ALL);
    expect(contentsOnce()).toEqual([]);
  });

  it('starts a landing the previous version left half done over once, under a new identity, when a facility it holds changed', async () => {
    const SYNC = await upgradeMidLanding();
    // Its identity is the plan's content hash, so it cannot carry the changed facility.
    planima.setAction(action(7, 'Tidigarelagd'));
    await finish();
    const syncs = [...bySync()];
    expect(syncs.map(([id]) => id)).toEqual([SYNC, expect.not.stringMatching(SYNC)]);
    expect(syncs[1]![1]).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(landings.at(-1)!.page).toMatchObject({ final: true, actions: [{ name: 'Tidigarelagd' }] });
    expect(inForce.get(s)).toEqual(ALL);
    expect(contentsOnce()).toEqual([]);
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
