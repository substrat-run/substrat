import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, kickCoalescerName, SCOPE_WAKE_LAKE_HOLD_MS } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { outboxPruneHour, ulid } from '@substrat-run/kernel';
import { noteLakeRefusedOnly } from '../src/lake-refused-only.js';
import { LAKE_REFUSED_ONLY_KEY } from '../src/scope-wake.js';
import { BROKER_LIVE_HOLD_MS } from '../src/delivery-broker-switch.js';
import { LAKE_BEHIND_KEY, type LakeBehindState } from '../src/lake-behind.js';
import { SCHEDULED_PASS_OBJECT } from '../src/scheduled-pass.js';
import worker, { delegateLakeToDrainObject, drainScopeAnswer, passEnvOf } from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-69 (#3540), `LAKE_PASS_NET=compare`, through the real scheduled handler: the pass visits and prunes
 * every scope as before, asks only a scope whose lake the broker owns to judge its alarm prune beside it,
 * and writes one line counting what a pass leaving such scopes to their alarms would have skipped. Under
 * `on` (#3540 c), an owned scope whose version carries the push mark is called in its own hour only.
 */
const staff = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const tail = tenant.toLowerCase().slice(-10);
// `owned`: its lake the broker's and its version recorded as handing off. `unmarked`: its lake switched
// to the broker, its version not recorded (a rollback to one looks the same). `unselected`: not named.
// `handIn` and `handOut`: owned, and their version carries the push mark that lets the pass hand over the
// prune; `handIn`'s prune hour is now, `handOut`'s is not.
const apps = {
  owned: `acme/lake-${tail}`,
  unmarked: `acme/unmarked-${tail}`,
  unselected: `acme/other-${tail}`,
  handIn: `acme/hand-in-${tail}`,
  handOut: `acme/hand-out-${tail}`,
};
const DAY = 86_400_000;
const scopes = {} as Record<keyof typeof apps, ScopeId>;

beforeAll(async () => {
  // `handIn` and `handOut` are told apart by the hour now running: frozen a day ahead at its half hour, no run crosses the turn of one.
  { const n = new Date(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), n.getUTCHours(), 30, 0, 0) + 86_400_000); }
  await warmControlPlane(env.CONTROL_PLANE);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
  for (const [kind, slug] of Object.entries(apps) as [keyof typeof apps, string][]) {
    const versionId = ulid();
    await host.admin.registerVertical(staff, { slug, name: kind, source: 'cli', ownerTenant: tenant });
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: `m-${versionId}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${kind}-${versionId.toLowerCase()}`,
      manifestJson: JSON.stringify({
        platformBroker: true,
        ...(kind === 'unmarked' ? {} : { platformBrokerSweepHandOff: true }),
        ...(kind === 'handIn' || kind === 'handOut' ? { platformLakePruneHandOff: true, platformLakePruneJudged: true } : {}),
        // The older mark alone: a version pushed before the scope checked that its own alarm had judged stays with the pass.
        ...(kind === 'owned' ? { platformLakePruneHandOff: true } : {}),
      }),
    });
    await host.admin.setVerticalServing(staff, slug, { versionId, ref: `${kind}-${tail}`, doClasses: [], migrationTag: 'v1' });
    let s = scopeId.parse(ulid());
    if (kind === 'handIn' || kind === 'handOut') {
      while ((outboxPruneHour(s) === new Date().getUTCHours()) !== (kind === 'handIn')) s = scopeId.parse(ulid());
    }
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, tenant, s);
    scopes[kind] = s;
  }
});
afterEach(() => void vi.restoreAllMocks());
afterAll(() => void vi.useRealTimers());

/** The behind set the pass keeps in the scheduled pass's instance: each test starts it from what it says. */
const kickNs = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
const passObject = () => kickNs.get(kickNs.idFromName(SCHEDULED_PASS_OBJECT));
const keepBehind = (state: Partial<LakeBehindState> | undefined) =>
  runInDurableObject(passObject(), async (_o, st) => {
    if (state === undefined) await st.storage.delete(LAKE_BEHIND_KEY);
    else await st.storage.put(LAKE_BEHIND_KEY, { day: new Date().toISOString().slice(0, 10), scopes: [], full: false, hours: [], ...state });
  });
/** The drain objects, with one scope's kick failing as an unreachable object does. */
const losingKicksOf = (s: ScopeId) => {
  const lost = kickNs.idFromName(kickCoalescerName(tenant, s));
  return {
    idFromName: (name: string) => kickNs.idFromName(name),
    get: (id: DurableObjectId) => {
      const stub = kickNs.get(id);
      if (!id.equals(lost)) return stub;
      return new Proxy(stub, { get: (t, k) => (k === 'kick' ? async () => { kicksLost += 1; throw new Error('unreachable'); } : (...args: unknown[]) => (Reflect.get(t, k) as (...a: unknown[]) => unknown).apply(t, args)) });
    },
  };
};
let kicksLost = 0;
const keptBehind = () => runInDurableObject(passObject(), (_o, st) => st.storage.get<LakeBehindState>(LAKE_BEHIND_KEY));
/** Every hour of today had a pass, so no scope is visited for a missed one. */
const EVERY_HOUR = Array.from({ length: 24 }, (_, h) => h);
/** Every other hour of today had a pass, and this one has had none yet, so a scope in its hour is called. */
const BUT = (hour: number) => EVERY_HOUR.filter((h) => h !== hour);
const OTHER_HOURS = () => BUT(new Date().getUTCHours());
beforeEach(() => keepBehind(undefined));

/** The settings every call here runs with: the four broker-owned apps' lakes switched to their brokers. */
const baseEnv = (settings: Record<string, unknown>) => ({
  ...env,
  DIRECTORY_BACKUPS: undefined,
  WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
  SUBSTRAT_OUTBOX_STREAM: { send: async () => {} },
  DELIVERY_BROKER_LAKE: [apps.owned, apps.unmarked, apps.handIn, apps.handOut].map((app) => `${tenant}:${app}`).join(','),
  ...settings,
});

/** The pass, with every vertical's deployment answering its prune; the bodies it was sent, by scope. */
/** A scope whose plain prune answers what its alarm deleted, and the acknowledgements the pass sent. */
let reportFrom: { scope: string; report: Record<string, unknown> } | undefined;
const acks: Record<string, unknown>[] = [];
/** What each scope answers about its settled mail in its hour; unset, as a deployment from before it. */
let mailAnswer: Record<string, unknown> | undefined;
/** What every compared visit answers; unset, a prune that left no lap open. */
let compareAnswer: Record<string, unknown> | undefined;
/** The drain objects whose kick is lost, by name. */
let kickLostFor: ScopeId | undefined;
const pass = async (settings: Record<string, string>, handOffAnswer: Record<string, unknown> | (() => Response | Promise<Response>) = { pruned: 0, handedOver: true }) => {
  const prunes = new Map<string, Record<string, unknown>[]>();
  const b = {
    ...baseEnv(settings),
    ...(kickLostFor ? { PLATFORM_DRAIN_KICK: losingKicksOf(kickLostFor) } : {}),
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const { pathname } = new URL(request.url);
          if (pathname === '/internal/platform-requests') return Response.json({ requests: [], next: null, pending: 0 });
          if (pathname === '/internal/undrained-events') {
            const failing = (settings as Record<string, string>).FAIL_DRAIN_OF;
            if (failing && new URL(request.url).searchParams.get('scopeId') === failing) return new Response('down', { status: 500 });
            return Response.json([]);
          }
          if (pathname === '/internal/prune-drained') {
            const body = (await request.json()) as Record<string, unknown>;
            prunes.set(body.scopeId as string, [...(prunes.get(body.scopeId as string) ?? []), body]);
            if (compareAnswer && body.alarmCompare) return Response.json(compareAnswer);
            if (body.scopeId === (settings as Record<string, string>).FAIL_PRUNE_OF) return new Response('down', { status: 500 });
            if (body.handOff) return typeof handOffAnswer === 'function' ? handOffAnswer() : Response.json(handOffAnswer);
            if (mailAnswer) return Response.json({ pruned: 0, ...(body.due ? { settledMail: mailAnswer } : {}) });
            const planted = reportFrom;
            if (planted && body.scopeId === planted.scope) return Response.json({ pruned: 0, alarmPruned: planted.report });
            // `none`: a deployment that answers no compare (read as no answer); `batch`: a visit that took a whole batch.
            if (body.alarmCompare && body.scopeId === (settings as Record<string, string>).COMPARE_ANSWER_OF) {
              if (settings.COMPARE_ANSWER === 'none') return new Response('not here', { status: 404 });
              return Response.json({ pruned: body.limit, alarm: { state: 'ran' } });
            }
            return Response.json(body.alarmCompare ? { pruned: 3, alarm: { state: 'ran' } } : { pruned: 3 });
          }
          if (pathname === '/internal/prune-report-ack') {
            acks.push((await request.json()) as Record<string, unknown>);
            return Response.json({ acknowledged: true });
          }
          return new Response('not here', { status: 404 });
        },
      }),
    },
  };
  const logged: unknown[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logged.push(args));
  const errors: unknown[] = [];
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args));
  await worker.scheduled({} as ScheduledController, b as never);
  const lines = (from: unknown[], name = 'lake-pass-net') =>
    from.flatMap((args) => {
      const first = (args as unknown[])[0];
      if (typeof first !== 'string' || !first.includes(`"${name}"`)) return [];
      return [JSON.parse(first) as Record<string, unknown>];
    });
  return { prunes, line: lines(logged), refused: lines(errors), mail: lines(logged, 'settled-mail') };
};

it('asks only an owned scope to compare, prunes every scope once as before, and counts it on one line', async () => {
  const { prunes, line } = await pass({ LAKE_PASS_NET: `compare:${apps.owned},${apps.unmarked}` });
  for (const kind of Object.keys(apps) as (keyof typeof apps)[]) {
    const sent = prunes.get(scopes[kind]) ?? [];
    expect(sent, kind).toHaveLength(1);
    expect(sent[0]!.alarmCompare, kind).toBe(kind === 'owned' ? true : undefined);
  }
  expect(line).toEqual([
    expect.objectContaining({
      mode: 'compare',
      scopes: 2,
      owned: 1,
      wouldSkip: 1,
      versionsRead: 2,
      alarm: expect.objectContaining({ ran: 1, noAnswer: 0 }),
    }),
  ]);
});

it('compares nothing and writes no line unset, and reads `on` without the owner\'s day as compare, with a line that says so', async () => {
  for (const [settings, compared] of [[{}, false], [{ LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10) }, false], [{ LAKE_PASS_NET: `on:${apps.owned},${apps.handIn}`, LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - DAY).toISOString().slice(0, 10) }, true]] as const) {
    const { prunes, line, refused } = await pass(settings);
    expect([...prunes.values()].flat().some((body) => 'handOff' in body)).toBe(false);
    // Off (unset, whatever else is set): every scope pruned exactly once as before, no pass state kept, nothing handed over.
    if (!compared) {
      for (const scope of Object.values(scopes)) {
        const sent = prunes.get(scope) ?? [];
        expect(sent).toHaveLength(1);
        expect('handOff' in sent[0]! || 'alarmCompare' in sent[0]!).toBe(false);
      }
      expect(await keptBehind()).toBeUndefined();
    }
    expect(prunes.get(scopes.owned)).toEqual([expect.objectContaining({ ...(compared ? { alarmCompare: true } : {}) })]);
    expect(line).toEqual(compared ? [expect.objectContaining({ mode: 'compare' })] : []);
    expect(refused).toEqual(compared ? [expect.objectContaining({ refused: expect.stringMatching(/LAKE_PASS_NET_COMPARED_SINCE/) })] : []);
  }
});

const onSettings = () => ({
  LAKE_PASS_NET: `on:${apps.owned},${apps.handIn},${apps.handOut}`,
  LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 8 * DAY).toISOString().slice(0, 10),
});

it('under `on`, hands a marked scope its prune in its own hour, calls none outside it, and compares an unmarked one', async () => {
  await keepBehind({ hours: OTHER_HOURS() });
  const { prunes, line, refused } = await pass({
    LAKE_PASS_NET: `on:${apps.owned},${apps.handIn},${apps.handOut}`,
    LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 8 * DAY).toISOString().slice(0, 10),
  });
  expect(refused).toEqual([]);
  expect(prunes.get(scopes.handIn)).toEqual([expect.objectContaining({ due: true, handOff: { versionId: expect.any(String), leaseMs: 26 * 3_600_000, retentionDays: 90 } })]);
  expect(prunes.get(scopes.handOut)).toBeUndefined();
  expect(prunes.get(scopes.owned)).toEqual([expect.objectContaining({ alarmCompare: true })]);
  expect(line).toEqual([
    expect.objectContaining({
      mode: 'on',
      owned: 3,
      // The marked scope outside its hour: neither its prune nor its drain object's kick.
      on: expect.objectContaining({ skipped: 1, kicksSkipped: 1, unmarked: 1, taken: 1, refused: 0, failed: 0, refusals: {} }),
      behindSet: { size: 0, full: false, hours: 24, added: 0, removed: 1 },
    }),
  ]);
});

it('under `on`, visits a scope outside its hour while it is behind today, and keeps one that refused in its hour behind', async () => {
  await keepBehind({ scopes: [scopes.handOut], hours: OTHER_HOURS() });
  const { prunes, line } = await pass(onSettings(), { pruned: 4, handedOver: false, reason: 'another version runs than the one handed over' });
  expect(prunes.get(scopes.handOut)).toEqual([expect.objectContaining({ alarmCompare: true })]);
  expect(line).toEqual([
    expect.objectContaining({
      on: expect.objectContaining({ refused: 1, visitedBehind: { behind: 1, 'missed-hour': 0, full: 0, unreadable: 0 } }),
      behindSet: expect.objectContaining({ size: 1, added: 1, removed: 1 }),
    }),
  ]);
  // The refusing one stays behind; the behind one, its visit pruned with nothing left, is caught up for the day.
  expect((await keptBehind())?.scopes).toEqual([scopes.handIn]);
});

it('under `on`, keeps a scope behind for the rest of the day whose hand-over call fails, or whose lap has run a day', async () => {
  for (const [label, answer, behind] of [
    ['a failing call', () => new Response('down', { status: 500 }), true],
    ['a lap open a day', { pruned: 500, handedOver: true, lapDays: 1 }, true],
    // Under a day, the alarm's hourly runs carry it.
    ['a lap opened today', { pruned: 500, handedOver: true, lapDays: 0 }, false],
  ] as const) {
    await keepBehind({ hours: OTHER_HOURS() });
    const { prunes } = await pass(onSettings(), answer);
    expect(prunes.get(scopes.handIn), label).toEqual([expect.objectContaining({ handOff: expect.anything() })]);
    expect((await keptBehind())?.scopes, label).toEqual(behind ? [scopes.handIn] : []);
  }
});

it('under `on`, records in the behind set the hour the pass judged `due` by, never one the clock or a scope not due gives', async () => {
  const taken = Object.values(scopes).map(outboxPruneHour);
  const free = Array.from({ length: 24 }, (_, h) => h).find((h) => !taken.includes(h))!;
  // At `handOut`'s hour its prune is due, while `new Date()` still reads the real one, `handIn`'s. At an hour
  // no scope here has, every visited scope is not due, so the pass records none.
  for (const [hour, recorded] of [[outboxPruneHour(scopes.handOut), [outboxPruneHour(scopes.handOut)]], [free, []]] as const) {
    await keepBehind({ hours: [] });
    const at = new Date();
    at.setUTCHours(hour, 30, 0, 0);
    vi.spyOn(Date, 'now').mockReturnValue(at.getTime());
    const { prunes } = await pass(onSettings());
    vi.mocked(Date.now).mockRestore();
    if (recorded.length) expect(prunes.get(scopes.handOut)).toEqual([expect.objectContaining({ due: true, handOff: expect.anything() })]);
    // Beside it, the earlier hours of the marked scopes this pass visited as missed, recorded covered.
    const covered = [scopes.handIn, scopes.handOut].map(outboxPruneHour).filter((h) => h < hour);
    expect((await keptBehind())?.hours, `at ${hour}`).toEqual([...new Set([...recorded, ...covered])].sort((x, y) => x - y));
  }
});

it("under `on`, kicks a scope's drain object in the hour its prune is due by the pass's one instant, whatever the clock reads by then", async () => {
  const kicked: string[] = [];
  const fake = {
    idFromName: (name: string) => name,
    get: (id: string) =>
      id === SCHEDULED_PASS_OBJECT
        ? { readLakeBehind: async () => ({ day: new Date().toISOString().slice(0, 10), scopes: [], full: false, hours: BUT(outboxPruneHour(scopes.handOut)) }) }
        : { kick: async () => (kicked.push(id), 'ran') },
  };
  const passEnv = passEnvOf(baseEnv({ ...onSettings(), PLATFORM_DRAIN_KICK: fake }) as never);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  // The pass's instant fell in `handOut`'s hour, which the clock has left by the time its delegate runs, and
  // before `handIn`'s, which the clock has reached: the kick follows the prune's `due`, never the clock.
  for (const [kind, due, kicks] of [['handOut', true, true], ['handIn', false, false]] as const) {
    kicked.length = 0;
    const rec = await host.admin.getScopeRecord(staff, tenant, scopes[kind]);
    expect(await delegateLakeToDrainObject(passEnv, rec!, { due }), kind).toBe(true);
    expect(kicked.length, kind).toBe(kicks ? 1 : 0);
  }
});

it('under `on`, calls a marked scope in its hour once a day: a later pass of the hour leaves it out, unless it is behind', async () => {
  // Budget: the lake's calls into a resting marked scope, per pass of its hour. The first pass hands it its prune and
  // records the hour; every later pass of the hour makes no call and kicks nothing, so 4 passes of 96 become 1.
  await keepBehind({ hours: OTHER_HOURS() });
  const first = await pass(onSettings());
  expect(first.prunes.get(scopes.handIn)).toEqual([expect.objectContaining({ handOff: expect.anything() })]);
  expect((await keptBehind())?.hours).toEqual(EVERY_HOUR);
  const later = await pass(onSettings());
  expect(later.prunes.get(scopes.handIn)).toBeUndefined();
  expect(later.prunes.get(scopes.handOut)).toBeUndefined();
  expect(later.line).toEqual([expect.objectContaining({ on: expect.objectContaining({ hourTaken: 1, skipped: 1, taken: 0, kicksSkipped: 2 }) })]);
  // One whose call in the hour failed is in today's set, so the next pass of the hour calls it again.
  await keepBehind({ scopes: [scopes.handIn], hours: EVERY_HOUR });
  const again = await pass(onSettings());
  expect(again.prunes.get(scopes.handIn)).toEqual([expect.objectContaining({ handOff: expect.anything() })]);
});

it('under `on`, a scope met in its hour is behind until its prune call takes the hand-over, so a throw before that call keeps it called', async () => {
  // The kick runs before the prune in the lake phase. A drain that throws between the two never reaches the prune
  // call, so the scope must already be in this pass's additions to the set, or a later pass of the hour would skip it.
  const hourOf = outboxPruneHour(scopes.handIn);
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const rec = await host.admin.getScopeRecord(staff, tenant, scopes.handIn);
  for (const [label, hours, kicks] of [['first pass of the hour', BUT(hourOf), 1], ['the hour already taken', EVERY_HOUR, 0]] as const) {
    const kicked: string[] = [];
    const fake = {
      idFromName: (name: string) => name,
      get: (id: string) =>
        id === SCHEDULED_PASS_OBJECT
          ? { readLakeBehind: async () => ({ day: new Date().toISOString().slice(0, 10), scopes: [], full: false, hours }) }
          : { kick: async () => (kicked.push(id), 'ran') },
    };
    const passEnv = passEnvOf(baseEnv({ ...onSettings(), PLATFORM_DRAIN_KICK: fake }) as never);
    const netKey = Object.getOwnPropertySymbols(passEnv).find((k) => k.description === 'pass lake net')!;
    const net = (passEnv as unknown as Record<symbol, { behindAdd: Set<string> }>)[netKey]!;
    expect(await delegateLakeToDrainObject(passEnv, rec!, { due: true }), label).toBe(true);
    expect(kicked.length, label).toBe(kicks);
    expect([...net.behindAdd], label).toEqual(kicks ? [scopes.handIn] : []);
  }
});

it('under `on`, a scope whose hand-over call failed in its hour is called by the next pass of the hour, and not by a third once that one took it', async () => {
  const hour = outboxPruneHour(scopes.handOut);
  await keepBehind({ hours: BUT(hour) });
  const at = new Date();
  at.setUTCHours(hour, 10, 0, 0);
  vi.spyOn(Date, 'now').mockReturnValue(at.getTime());
  const threw = await pass({ ...onSettings(), FAIL_PRUNE_OF: scopes.handOut });
  const next = await pass(onSettings());
  const third = await pass(onSettings());
  vi.mocked(Date.now).mockRestore();
  expect(threw.prunes.get(scopes.handOut)).toEqual([expect.objectContaining({ handOff: expect.anything() })]);
  expect(next.prunes.get(scopes.handOut)).toEqual([expect.objectContaining({ handOff: expect.anything() })]);
  expect(third.prunes.get(scopes.handOut)).toBeUndefined();
});

it("under `on`, a scope's lake step that threw puts it behind only where the pass may leave it out", async () => {
  // Any other scope is called on every pass whatever the set says, and would fill its fixed number.
  await keepBehind({ hours: OTHER_HOURS() });
  const { line } = await pass({ ...onSettings(), FAIL_DRAIN_OF: scopes.unselected });
  expect((await keptBehind())?.scopes).toEqual([]);
  expect(line).toEqual([expect.objectContaining({ behindSet: expect.objectContaining({ added: 0 }) })]);
});

it("under `on`, a scope's own ask that puts it behind while the pass runs outlives that pass, and the next pass calls it", async () => {
  await keepBehind({ hours: OTHER_HOURS() });
  // The ask lands between the pass's read of the set and its write, as `/platform-drain/kick` and the prune ask make it.
  const asked = async () => {
    const store = passObject() as unknown as { applyLakeBehind(change: object): Promise<unknown> };
    await store.applyLakeBehind({ add: [scopes.handIn], remove: [], hour: -1 });
    return Response.json({ pruned: 0, handedOver: true });
  };
  await pass(onSettings(), asked);
  expect((await keptBehind())?.scopes).toEqual([scopes.handIn]);
  const next = await pass(onSettings());
  expect(next.prunes.get(scopes.handIn)).toHaveLength(1);
  expect((await keptBehind())?.scopes).toEqual([]);
  expect((await pass(onSettings())).prunes.get(scopes.handIn)).toBeUndefined();
});

it('under `on`, a scope that took its hand-over with settled mail left to clear is called again in its hour; mail only counted is not left', async () => {
  const stored = { mails: 9, erased: 0, unreadable: 0, oldest: null, more: true };
  for (const [settledMail, behind] of [
    [{ due: 1000, dueMore: true }, true],
    [{ due: 0, dueMore: false, stored: { ...stored, mode: 'clear' } }, true],
    [{ due: 0, dueMore: false, stored: { ...stored, mode: 'count' } }, false],
  ] as const) {
    await keepBehind({ hours: OTHER_HOURS() });
    await pass(onSettings(), { pruned: 0, handedOver: true, settledMail });
    expect((await keptBehind())?.scopes, JSON.stringify(settledMail)).toEqual(behind ? [scopes.handIn] : []);
  }
});

it('under `on`, a scope whose hour had no pass is visited by the next pass only, which records the hour covered', async () => {
  // Without the record, every later pass that day visited it again for the same missed hour.
  const kind = outboxPruneHour(scopes.handOut) < 23 ? 'handOut' : 'handIn';
  const hour = outboxPruneHour(scopes[kind]);
  await keepBehind({ hours: BUT(hour) });
  const at = new Date();
  at.setUTCHours(hour + 1, 30, 0, 0);
  vi.spyOn(Date, 'now').mockReturnValue(at.getTime());
  const first = await pass(onSettings());
  const later = await pass(onSettings());
  vi.mocked(Date.now).mockRestore();
  expect(first.prunes.get(scopes[kind])).toEqual([expect.objectContaining({ alarmCompare: true })]);
  expect(first.line).toEqual([expect.objectContaining({ on: expect.objectContaining({ visitedBehind: expect.objectContaining({ 'missed-hour': 1 }) }) })]);
  expect((await keptBehind())?.hours).toContain(hour);
  expect((await keptBehind())?.scopes).not.toContain(scopes[kind]);
  expect(later.prunes.get(scopes[kind])).toBeUndefined();
});

it('under `on`, a missed-hour visit that failed, had no answer or took a whole batch keeps the scope behind, and all but a failed one record the hour covered', async () => {
  const kind = outboxPruneHour(scopes.handOut) < 23 ? 'handOut' : 'handIn';
  const hour = outboxPruneHour(scopes[kind]);
  const at = new Date();
  at.setUTCHours(hour + 1, 30, 0, 0);
  vi.spyOn(Date, 'now').mockReturnValue(at.getTime());
  for (const answer of ['fail', 'none', 'batch']) {
    await keepBehind({ hours: BUT(hour) });
    await pass({ ...onSettings(), ...(answer === 'fail' ? { FAIL_PRUNE_OF: scopes[kind] } : { COMPARE_ANSWER_OF: scopes[kind], COMPARE_ANSWER: answer }) });
    expect({ answer, hours: (await keptBehind())?.hours.includes(hour), behind: (await keptBehind())?.scopes.includes(scopes[kind]) })
      .toEqual({ answer, hours: answer !== 'fail', behind: true });
  }
  vi.mocked(Date.now).mockRestore();
});

it('under `on`, a behind scope whose visit pruned and left no backlog leaves the set; one whose visit failed, had no answer or took a whole batch stays', async () => {
  const visit = async (how: 'clean' | 'fail' | 'none' | 'batch') => {
    await keepBehind({ scopes: [scopes.handOut], hours: EVERY_HOUR });
    const answer: Record<string, string> = how === 'fail' ? { FAIL_PRUNE_OF: scopes.handOut } : how === 'clean' ? {} : { COMPARE_ANSWER_OF: scopes.handOut, COMPARE_ANSWER: how };
    const r = await pass({ ...onSettings(), ...answer });
    return { how, visited: r.prunes.get(scopes.handOut)?.length ?? 0, kept: (await keptBehind())?.scopes ?? [] };
  };
  expect(await visit('clean')).toEqual({ how: 'clean', visited: 1, kept: [] });
  // Caught up: the next pass leaves it to tomorrow's hour.
  expect((await pass(onSettings())).prunes.get(scopes.handOut)).toBeUndefined();
  // A failed visit, one with no answer and one that took a whole batch each keep it behind for the day.
  for (const how of ['fail', 'none', 'batch'] as const) expect(await visit(how)).toEqual({ how, visited: 1, kept: [scopes.handOut] });
});

it('under `on`, a behind or missed-hour visit that leaves a prune lap open, does not say, or whose kick was lost keeps the scope called until one settles it', { timeout: 15_000 }, async () => {
  // Two passes an answer: the first visits for the missed hour and records it covered, so the second visits because it is
  // behind. What settles a scope does not depend on the answer that kept it, so that is asked once, after the last one.
  // A prune stops at the rows it examines with fewer than its limit deleted, and the visit took back any hand-over.
  const kind = outboxPruneHour(scopes.handOut) < 23 ? 'handOut' : 'handIn';
  const hour = outboxPruneHour(scopes[kind]);
  const at = new Date();
  at.setUTCHours(hour + 1, 30, 0, 0);
  vi.spyOn(Date, 'now').mockReturnValue(at.getTime());
  const visited = async () => (await pass(onSettings())).prunes.get(scopes[kind])?.length ?? 0;
  try {
    for (const [label, answer, lost] of [
      ['lap open', { pruned: 3, alarm: { state: 'ran', lapDays: 0 } }, false],
      ['no alarm answer', { pruned: 3 }, false],
      ['an unreadable one', { pruned: 3, alarm: 'garbled' }, false],
      ['kick lost', undefined, true],
    ] as const) {
      await keepBehind({ hours: BUT(hour) });
      compareAnswer = answer;
      kickLostFor = lost ? scopes[kind] : undefined;
      for (const why of ['missed hour', 'behind']) {
        const calls = await visited();
        const kept = await keptBehind();
        expect({ calls, kept: kept?.scopes, covered: kept?.hours.includes(hour) }, `${label}, ${why}`).toEqual({ calls: 1, kept: [scopes[kind]], covered: true });
      }
    }
    compareAnswer = undefined;
    kickLostFor = undefined;
    expect([await visited(), await visited()]).toEqual([1, 0]);
  } finally {
    compareAnswer = undefined;
    kickLostFor = undefined;
    vi.mocked(Date.now).mockRestore();
  }
});

it("under `on`, a scope whose drain object's kick was lost in its hour is kicked by the next pass, though its prune took the hand-over", async () => {
  await keepBehind({ hours: OTHER_HOURS() });
  kicksLost = 0;
  kickLostFor = scopes.handIn;
  try {
    for (const n of [1, 2]) {
      expect((await pass(onSettings())).prunes.get(scopes.handIn)).toEqual([expect.objectContaining({ handOff: expect.anything() })]);
      expect({ kicksLost, kept: (await keptBehind())?.scopes }).toEqual({ kicksLost: n, kept: [scopes.handIn] });
    }
  } finally {
    kickLostFor = undefined;
  }
  await pass(onSettings());
  expect((await keptBehind())?.scopes).toEqual([]);
});

/** A scope's own wake asking for its lake, as `scope-wake.ts` sends it. */
const ownAsk = (s: ScopeId) => ({ tenantId: tenant, scopeId: s, platformRequests: false, events: true, source: 'scope', brokerEnvironments: true });

it("under `on`, a scope's own ask for its lake kicks its drain object, and under compare kicks nothing", async () => {
  for (const [settings, kicked] of [[onSettings(), true], [{ LAKE_PASS_NET: `compare:${apps.handOut}` }, false]] as const) {
    const answer = (await (await drainScopeAnswer(baseEnv(settings) as never, ownAsk(scopes.handOut))).json()) as Record<string, unknown>;
    expect(answer.lakeBackstop, JSON.stringify(settings)).toEqual(kicked ? expect.stringMatching(/^(ran|coalesced|deferred)$/) : undefined);
    // Under `on` the events stay the scope's to ask for on its back-off, since the pass no longer comes; else `pass`.
    expect(answer.wake).toMatchObject({ events: kicked ? 'scope' : 'pass' });
  }
});

it("under `on`, a scope whose last lake run found only rows the lake refuses is answered `pass`, so it does not ask for ever; a retired one goes on asking", async () => {
  const kicks: unknown[] = [];
  const drainObject = (refusedOnly: boolean) => ({
    idFromName: (name: string) => name,
    get: () => ({ kick: async (...a: unknown[]) => void kicks.push(a), lakeRefusedOnly: async () => refusedOnly }),
  });
  const ask = async (extra: Record<string, unknown>) =>
    ((await (await drainScopeAnswer(baseEnv({ ...onSettings(), ...extra }) as never, ownAsk(scopes.handOut))).json()) as { wake: { events: string } }).wake.events;
  expect(await ask({ PLATFORM_DRAIN_KICK: drainObject(false) })).toBe('scope');
  expect(await ask({ PLATFORM_DRAIN_KICK: drainObject(true) })).toBe('pass');
  expect(await ask({ PLATFORM_DRAIN_KICK: drainObject(false), DELIVERY_DRAIN_RETIRED: `${tenant}:${apps.handOut}` })).toBe('scope');
});

it("under `on`, a scope's ask whose kick cannot land puts it in today's behind set, so the pass kicks it as before", async () => {
  const applied: unknown[] = [];
  const fake = {
    idFromName: (name: string) => name,
    get: (id: string) =>
      id === SCHEDULED_PASS_OBJECT
        ? { applyLakeBehind: async (change: unknown) => void applied.push(change) }
        : { kick: async () => { throw new Error('unreachable'); } },
  };
  const answer = (await (await drainScopeAnswer(baseEnv({ ...onSettings(), PLATFORM_DRAIN_KICK: fake }) as never, ownAsk(scopes.handOut))).json()) as Record<string, unknown>;
  expect(answer.lakeBackstop).toBe('lost');
  expect(applied).toEqual([{ add: [scopes.handOut], remove: [], hour: -1 }]);
});

it("is one pass of the drain object when the scope's ask and the pass's kick come at once", async () => {
  const rec = await new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE }).admin.getScopeRecord(staff, tenant, scopes.handIn);
  const [ask, delegated] = await Promise.all([
    drainScopeAnswer(baseEnv(onSettings()) as never, ownAsk(scopes.handIn)).then((r) => r.json() as Promise<Record<string, unknown>>),
    delegateLakeToDrainObject(baseEnv({}) as never, rec!),
  ]);
  expect(delegated).toBe(true);
  // Neither ran a drain in its caller: both joined the object's one pending pass, run from its alarm, one at a time.
  expect(ask.lakeBackstop).toEqual(expect.stringMatching(/^(coalesced|deferred)$/));
});

it("records what a scope's alarm deleted as its own admin row and acknowledges it only after, whatever the setting", async () => {
  const report = { count: 4, through: '2026-09-01T00:00:00.000Z', at: '2026-09-17T03:00:00.000Z', upTo: 9 };
  reportFrom = { scope: scopes.unselected, report };
  acks.length = 0;
  try {
    await pass({});
  } finally {
    reportFrom = undefined;
  }
  expect(acks).toEqual([{ scopeId: scopes.unselected, upTo: 9 }]);
  const rows = await new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE }).admin.auditLog(staff, { tenantId: tenant, scopeId: scopes.unselected, action: 'pruneEvents' });
  expect(rows.map((r) => r.after)).toContainEqual({ pruned: 4, drainedBefore: report.through, by: 'scope-alarm', at: report.at, upTo: 9 });
});

it("the scope waits for its oldest event to reach the hold the broker's own kick leaves young events for", () => {
  expect(SCOPE_WAKE_LAKE_HOLD_MS).toBe(BROKER_LIVE_HOLD_MS);
});

it("the drain object keeps the refused-only key while a lake run finds only refused rows, and removes it when one ships, holds or throws", async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const s = scopes.handOut;
  const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`refused-only-${s}`));
  const refused = { shipped: 0, skipped: { count: 1, eventIds: ['e1'] } };
  const has = () => runInDurableObject(stub, async (_i, state) => (await state.storage.get(LAKE_REFUSED_ONLY_KEY)) !== undefined);
  const run = (outcome: Parameters<typeof noteLakeRefusedOnly>[2]) => runInDurableObject(stub, async (_i, state) => noteLakeRefusedOnly(state.storage, s, outcome));
  await run(refused);
  expect(await has()).toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  await run(refused); // still only refused: kept, and not logged again
  expect(await has()).toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  await run({ ...refused, shipped: 1 });
  expect(await has()).toBe(false);
  await run(refused);
  await run({ ...refused, held: 2 });
  expect(await has()).toBe(false);
  await run(refused);
  await run('threw');
  expect(await has()).toBe(false);
});

it('asks a scope about stored mail in its own hour alone, counting once in it unless CLEAR_STORED_MAIL is `on`, and says what they answered', async () => {
  const half = Date.now();
  vi.setSystemTime(half - 25 * 60_000);
  mailAnswer = { due: 1, dueMore: false, stored: { mode: 'count', mails: 2, erased: 0, unreadable: 0, oldest: null, more: false } };
  try {
    for (const [settings, asked] of [[{}, 'count'], [{ CLEAR_STORED_MAIL: 'on' }, 'clear'], [{ CLEAR_STORED_MAIL: 'yes' }, 'count']] as const) {
      const { prunes, mail } = await pass(settings);
      const sent = [...prunes.values()].flat();
      const due = sent.filter((body) => body.due === true);
      expect(due.length).toBeGreaterThan(0);
      expect(due.length).toBeLessThan(sent.length);
      for (const body of sent) expect(body.storedMail).toBe(body.due === true ? asked : undefined);
      expect(mail).toEqual([expect.objectContaining({ mode: asked, answered: due.length, due: due.length, stored: { mails: 2 * due.length, erased: 0, unreadable: 0 } })]);
    }
    // Later in the hour a count would read the same mails again; clearing goes on with the next ones.
    vi.setSystemTime(half);
    const later = await pass({});
    expect([...later.prunes.values()].flat().filter((body) => body.storedMail !== undefined)).toEqual([]);
    expect(later.mail).toEqual([]);
    expect((await pass({ CLEAR_STORED_MAIL: 'on' })).mail).toEqual([expect.objectContaining({ mode: 'clear' })]);
    vi.setSystemTime(half - 25 * 60_000);
    mailAnswer = undefined;
    const { mail } = await pass({});
    expect(mail).toEqual([expect.objectContaining({ answered: 0, unanswered: expect.any(Object) })]);
  } finally {
    mailAnswer = undefined;
    vi.setSystemTime(half);
  }
});
