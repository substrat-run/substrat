import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, SCOPE_WAKE_LAKE_HOLD_MS } from '@substrat-run/adapter-cloudflare';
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
        ...(kind === 'handIn' || kind === 'handOut' ? { platformLakePruneHandOff: true } : {}),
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
const keptBehind = () => runInDurableObject(passObject(), (_o, st) => st.storage.get<LakeBehindState>(LAKE_BEHIND_KEY));
/** Every hour of today had a pass, so no scope is visited for a missed one. */
const EVERY_HOUR = Array.from({ length: 24 }, (_, h) => h);
beforeEach(() => keepBehind(undefined));

/** The settings every call here runs with: the four broker-owned apps' lakes switched to their brokers. */
const baseEnv = (settings: Record<string, unknown>) => ({
  ...env,
  DIRECTORY_BACKUPS: undefined,
  PLATFORM_SECRET: 'test-secret',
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
const pass = async (settings: Record<string, string>, handOffAnswer: Record<string, unknown> | (() => Response) = { pruned: 0, handedOver: true }) => {
  const prunes = new Map<string, Record<string, unknown>[]>();
  const b = {
    ...baseEnv(settings),
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const { pathname } = new URL(request.url);
          if (pathname === '/internal/platform-requests') return Response.json({ requests: [], next: null, pending: 0 });
          if (pathname === '/internal/undrained-events') return Response.json([]);
          if (pathname === '/internal/prune-drained') {
            const body = (await request.json()) as Record<string, unknown>;
            prunes.set(body.scopeId as string, [...(prunes.get(body.scopeId as string) ?? []), body]);
            if (body.handOff) return typeof handOffAnswer === 'function' ? handOffAnswer() : Response.json(handOffAnswer);
            if (mailAnswer) return Response.json({ pruned: 0, ...(body.due ? { settledMail: mailAnswer } : {}) });
            const planted = reportFrom;
            if (planted && body.scopeId === planted.scope) return Response.json({ pruned: 0, alarmPruned: planted.report });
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
  for (const [settings, compared] of [[{}, false], [{ LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10) }, false], [{ LAKE_PASS_NET: `on:${apps.owned},${apps.handIn}`, LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 6 * DAY).toISOString().slice(0, 10) }, true]] as const) {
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
  await keepBehind({ hours: EVERY_HOUR });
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
  await keepBehind({ scopes: [scopes.handOut], hours: EVERY_HOUR });
  const { prunes, line } = await pass(onSettings(), { pruned: 4, handedOver: false, reason: 'another version runs than the one handed over' });
  expect(prunes.get(scopes.handOut)).toEqual([expect.objectContaining({ alarmCompare: true })]);
  expect(line).toEqual([
    expect.objectContaining({
      on: expect.objectContaining({ refused: 1, visitedBehind: { behind: 1, 'missed-hour': 0, full: 0, unreadable: 0 } }),
      behindSet: expect.objectContaining({ size: 2, added: 1 }),
    }),
  ]);
  expect((await keptBehind())?.scopes.sort()).toEqual([scopes.handIn, scopes.handOut].sort());
});

it('under `on`, keeps a scope behind for the rest of the day whose hand-over call fails, or whose lap has run a day', async () => {
  for (const [label, answer, behind] of [
    ['a failing call', () => new Response('down', { status: 500 }), true],
    ['a lap open a day', { pruned: 500, handedOver: true, lapDays: 1 }, true],
    // Under a day, the alarm's hourly runs carry it.
    ['a lap opened today', { pruned: 500, handedOver: true, lapDays: 0 }, false],
  ] as const) {
    await keepBehind({ hours: EVERY_HOUR });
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
    expect((await keptBehind())?.hours, `at ${hour}`).toEqual(recorded);
  }
});

it("under `on`, kicks a scope's drain object in the hour its prune is due by the pass's one instant, whatever the clock reads by then", async () => {
  const kicked: string[] = [];
  const fake = {
    idFromName: (name: string) => name,
    get: (id: string) =>
      id === SCHEDULED_PASS_OBJECT
        ? { readLakeBehind: async () => ({ day: new Date().toISOString().slice(0, 10), scopes: [], full: false, hours: EVERY_HOUR }) }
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

it("under `on`, a scope whose drain is retired, or whose last lake run found only rows the lake refuses, is answered `pass`, so it does not ask for ever", async () => {
  const kicks: unknown[] = [];
  const drainObject = (refusedOnly: boolean) => ({
    idFromName: (name: string) => name,
    get: () => ({ kick: async (...a: unknown[]) => void kicks.push(a), lakeRefusedOnly: async () => refusedOnly }),
  });
  const ask = async (extra: Record<string, unknown>) =>
    ((await (await drainScopeAnswer(baseEnv({ ...onSettings(), ...extra }) as never, ownAsk(scopes.handOut))).json()) as { wake: { events: string } }).wake.events;
  expect(await ask({ PLATFORM_DRAIN_KICK: drainObject(false) })).toBe('scope');
  expect(await ask({ PLATFORM_DRAIN_KICK: drainObject(true) })).toBe('pass');
  expect(await ask({ PLATFORM_DRAIN_KICK: drainObject(false), DELIVERY_DRAIN_RETIRED: `${tenant}:${apps.handOut}` })).toBe('pass');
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
