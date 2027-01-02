import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CloudflareScopeHost, kickCoalescerName, SCOPE_DUE_CALLS_PER_DAY, SCOPE_DUE_DAY_SOURCE, SCOPE_DUE_WRITES_PER_DAY, TENANT_DUE_INDEX_NAME, type TenantDueIndexDo,
} from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { scopeScriptKey } from '@substrat-run/control-plane-api';
import { outboxPruneHour, ulid } from '@substrat-run/kernel';
import { intentNetUnwoken } from '../src/intent-net-unwoken.js';
import worker from '../src/worker.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-69 (#3540), `INTENT_DRAIN_NET=on`, through the real scheduled handler against the real directory and
 * tenant due index: a scope of an app it names is asked for its intents only when the index lists it as
 * overdue past the hour. The rest are neither read nor called for their intents; `compare` still walks
 * every scope. One app with many scopes, each served by a deployment that counts the calls it is sent.
 */
const staff = platformActorId.parse(ulid());
const tenant = tenantId.parse(ulid());
const tail = tenant.toLowerCase().slice(-10);
const app = `acme/net-${tail}`;
const other = `acme/other-${tail}`;
const MANY = 24;
const scopes: { id: ScopeId; script: string }[] = [];
let unselected: ScopeId;
const HOUR = 60 * 60_000;

const hostOf = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const indexes = (env as unknown as { TENANT_DUE_INDEX: DurableObjectNamespace }).TENANT_DUE_INDEX;
const index = () => indexes.get(indexes.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;

beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  const host = hostOf();
  await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'T' });
  for (const slug of [app, other]) {
    const versionId = ulid();
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: tenant });
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: `m-${versionId}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `net-${versionId.toLowerCase()}`, manifestJson: JSON.stringify({}),
    });
    await host.admin.setVerticalServing(staff, slug, { versionId, ref: `${slug === app ? 'net' : 'other'}-${tail}`, doClasses: [], migrationTag: 'v1' });
    for (let i = 0; i < (slug === app ? MANY : 1); i++) {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, tenant, s);
      if (slug === other) unselected = s;
      else scopes.push({ id: s, script: scopeScriptKey((await host.admin.getScopeRecord(staff, tenant, s))!) });
    }
  }
  // Every scope measured a moment ago, so none is due for the storage gauge, which times the net's daily canary.
  await gaugeTried([...scopes.map((x) => x.id), unselected], new Date().toISOString());
});

/** Move one scope's last gauge attempt back to `at`, in the directory itself: a record keeps only the newest. */
async function ageGaugeAttempt(id: ScopeId, at: string) {
  const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
  await runInDurableObject(directory, (_i, state) => {
    state.storage.sql.exec(`UPDATE _substrat_scope_storage_attempts SET attempted_at = ? WHERE scope_id = ?`, at, id);
  });
}

/** Record a storage-gauge attempt at `at` for each scope, as the gauge does when it reads one. */
async function gaugeTried(ids: ScopeId[], at: string) {
  await hostOf().admin.recordScopeStorage!(staff, ids.map((scopeId) => ({ tenantId: tenant, scopeId, bytes: 4096, readAt: at })));
}
afterEach(() => void vi.restoreAllMocks());

/** An intent requested two hours ago, which the pass's check would rescue. */
const oldIntent = () => ({
  id: ulid(), kind: 'test.unknown-kind', payload: {}, requestedBy: ulid(), status: 'pending', attempts: 0,
  lastError: null, result: null, requestedAt: new Date(Date.now() - 2 * HOUR).toISOString(), settledAt: null,
});

/** Rows written per table in one Durable Object while `run` went on (`rowsWritten`, index entries included). */
async function writtenIn(stub: DurableObjectStub, key: string, run: () => Promise<unknown>): Promise<Record<string, number>> {
  const table = (q: string): string => /\b(?:INTO|UPDATE|FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(q)?.[1] ?? q.slice(0, 40);
  await runInDurableObject(stub, (_i, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec.bind(sql);
    const open: { q: string; c: { rowsWritten: number } }[] = [];
    Object.assign(globalThis, { [`__open${key}`]: open, [`__exec${key}`]: exec });
    sql.exec = ((q: string, ...b: unknown[]) => {
      const c = exec(q, ...b);
      open.push({ q, c });
      return c;
    }) as typeof sql.exec;
  });
  try {
    await run();
  } finally {
    // eslint-disable-next-line no-unsafe-finally
    return runInDurableObject(stub, (_i, state) => {
      const g = globalThis as unknown as Record<string, unknown>;
      state.storage.sql.exec = g[`__exec${key}`] as typeof state.storage.sql.exec;
      const per: Record<string, number> = {};
      for (const { q, c } of g[`__open${key}`] as { q: string; c: { rowsWritten: number } }[]) {
        if (c.rowsWritten) per[table(q)] = (per[table(q)] ?? 0) + c.rowsWritten;
      }
      return per;
    });
  }
}

/** One pass with `settings`; the intents calls each of this file's scopes was sent, and the net's line. */
async function pass(settings: Record<string, unknown>, pending: (s: string) => unknown[] = () => [], dead: readonly string[] = []) {
  const asked = new Map<string, number>();
  const b = {
    ...env,
    DIRECTORY_BACKUPS: undefined,
    WIRE_PLATFORM_KEY: env.TEST_PLATFORM_KEY,
    ...settings,
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const url = new URL(request.url);
          if (url.pathname === '/internal/platform-requests') {
            const s = url.searchParams.get('scopeId') ?? '';
            asked.set(s, (asked.get(s) ?? 0) + 1);
            if (dead.includes(s)) return new Response('down', { status: 503 });
            const requests = pending(s);
            return Response.json({ requests, next: null, pending: requests.length });
          }
          if (url.pathname === '/internal/undrained-events') return Response.json([]);
          // The pass runs an intent its scope's wake never asked about, and settles what the handler decided.
          if (url.pathname === '/internal/platform-requests/settle') return Response.json({ settled: true });
          return new Response('not here', { status: 404 });
        },
      }),
    },
  };
  const logged: unknown[] = [];
  const errors: unknown[] = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void logged.push(args));
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args));
  await worker.scheduled({} as ScheduledController, b as never);
  vi.restoreAllMocks();
  const lines = (from: unknown[], of = 'intent-drain-net') => from.flatMap((args) => {
    const first = (args as unknown[])[0];
    return typeof first === 'string' && first.includes(`"${of}"`) ? [JSON.parse(first) as Record<string, unknown>] : [];
  });
  return {
    asked: (s: string) => asked.get(s) ?? 0, mine: scopes.reduce((n, s) => n + (asked.get(s.id) ?? 0), 0), line: lines(logged), errorLine: lines(errors), unwoken: lines(logged, 'intent-net-unwoken'),
  };
}

describe('INTENT_DRAIN_NET=on in the scheduled pass', () => {
  it("an idle pass asks none of the app's scopes for intents, where compare asks every one, and writes two rows more for the day's count", async () => {
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    const idx = indexes.get(indexes.idFromName(TENANT_DUE_INDEX_NAME));
    const measure = async (setting: string) => {
      let result!: Awaited<ReturnType<typeof pass>>;
      let indexRows: Record<string, number> = {};
      const directoryRows = await writtenIn(directory, 'd', async () => {
        indexRows = await writtenIn(idx, 'i', async () => {
          result = await pass({ INTENT_DRAIN_NET: setting });
        });
      });
      return { ...result, directoryRows, indexRows };
    };
    // A first pass takes the day's once-a-day work (meter days, stale scopes); the two measured after it are like for like.
    // And an `on` pass the day's first count of the net's calls, which writes one row more than each after it.
    await pass({ INTENT_DRAIN_NET: `compare:${app}` });
    await pass({ INTENT_DRAIN_NET: `on:${app}` });
    const compare = await measure(`compare:${app}`);
    const on = await measure(`on:${app}`);
    expect({ compare: compare.mine, on: on.mine }).toEqual({ compare: MANY, on: 0 });
    // An app it does not name is walked as before.
    expect(on.asked(unselected)).toBe(1);
    expect(on.line).toEqual([expect.objectContaining({ mode: 'on', leftToNet: MANY })]);
    // Rows written per idle pass, per table: the walk's reads were already one access row a pass (K-73), and an idle scope
    // notes nothing. What `on` takes away is the call into the app's deployment per scope. It adds two rows in the index:
    // the calls it reserves, and the correction to what it made (`intent-net-day.ts`).
    const rows = { directory: { _substrat_access_log: 3, _substrat_cost_day_reads: 6, _substrat_sweep_runs: 6 }, index: { tenant_due_evidence: 2 } };
    expect({ directory: compare.directoryRows, index: compare.indexRows }, 'compare').toEqual(rows);
    expect({ directory: on.directoryRows, index: on.indexRows }, 'on').toEqual({ ...rows, index: { tenant_due_evidence: 4 } });
  });

  it('a scope with an old intent whose note was lost is not asked by the pass; a note, as its own wake leaves one, has it asked', async () => {
    const lost = scopes[0]!;
    const pending = (s: string) => (s === lost.id ? [oldIntent()] : []);
    // `compare` walks it and finds the intent: what the net would have missed, and why. Its own wake never asked
    // (no receipt), so it noted nothing. The miss is kept as evidence in the index, named with its tenant.
    const day = new Date().toISOString().slice(0, 10);
    const compared = await pass({ INTENT_DRAIN_NET: `compare:${app}` }, pending);
    expect(compared.asked(lost.id)).toBe(1);
    expect(compared.line).toEqual([expect.objectContaining({ mode: 'compare', missed: 1, missedScopes: [lost.id], missedWhy: { unwoken: 1, woke: 0, unchecked: 0 } })]);
    const evidence = await index().evidence({ since: day });
    expect(evidence.totals['intent-drain-net']).toEqual({ missed: 1, missedUnwoken: 1 });
    expect(evidence.named.filter((n) => n.source === 'intent-drain-net')).toEqual([
      expect.objectContaining({ tenantId: tenant, verdict: 'unwoken', indexedAt: 'absent', times: 1 }),
    ]);
    // `on`, no row: the pass leaves it, this pass and the next. Only its own wake, or its next call, reaches it.
    for (let i = 0; i < 2; i++) expect((await pass({ INTENT_DRAIN_NET: `on:${app}` }, pending)).asked(lost.id)).toBe(0);
    // Its wake's drain leaves the intent pending (a run that failed) and notes it: overdue past the hour, the next pass asks it.
    await index().noteScope({ tenantId: tenant, scopeId: lost.id, script: lost.script }, Date.now(), Date.now() - 2 * HOUR);
    const found = await pass({ INTENT_DRAIN_NET: `on:${app}` }, pending);
    expect(found.asked(lost.id)).toBe(1);
    expect(found.line).toEqual([expect.objectContaining({ mode: 'on', leftToNet: MANY - 1 })]);
  });

  it('a request no wake asked about is named with its scope past five minutes, for a named app alone', async () => {
    const [lost, soon] = [scopes[2]!, scopes[3]!];
    const made = (minutes: number) => ({ ...oldIntent(), requestedAt: new Date(Date.now() - minutes * 60_000).toISOString() });
    const [at6, at4] = [made(6), made(4)];
    const pending = (s: string) => (s === lost.id ? [at6] : s === soon.id ? [at4] : s === unselected ? [oldIntent()] : []);
    const kept = async () => (await index().evidence({ since: new Date().toISOString().slice(0, 10) })).totals['intent-net-unwoken'];
    const before = await kept();
    const compared = await pass({ INTENT_DRAIN_NET: `compare:${app}` }, pending);
    const named = { scopeId: lost.id, tenantId: tenant, requests: 1, oldestAt: at6.requestedAt };
    expect(compared.unwoken).toEqual([{ substrat: 'intent-net-unwoken', overMs: 300_000, apps: { [app]: { read: MANY, scopes: 1, requests: 1, young: 1, named: [named] } } }]);
    // What the comparison makes of the same pass: nothing, since neither is an hour old.
    expect(compared.line).toEqual([expect.objectContaining({ missed: 0 })]);
    expect(await kept()).toEqual({ scopes: (before?.scopes ?? 0) + 1, requests: (before?.requests ?? 0) + 1 });
    // Nothing found: the line says so, and the index is not written. Off: no line.
    expect((await pass({ INTENT_DRAIN_NET: `on:${app}` })).unwoken).toEqual([expect.objectContaining({ apps: { [app]: { read: 0, scopes: 0, requests: 0, young: 0, named: [] } } })]);
    expect(await kept()).toEqual({ scopes: (before?.scopes ?? 0) + 1, requests: (before?.requests ?? 0) + 1 });
    expect((await pass({})).unwoken).toEqual([]);
  });

  it('a scope held by its lifecycle is not counted as read, and a pass that found none keeps no evidence', () => {
    const r = intentNetUnwoken(new Set([app]));
    r.add(app, tenant, scopes[0]!.id, { held: true });
    r.add(app, tenant, scopes[1]!.id, {});
    expect(r.line().apps[app]).toMatchObject({ read: 1, scopes: 0 });
    expect(r.evidence(Date.now())).toBeNull();
  });

  it('the daily canary: a scope whose version never notes is drained at its gauge time and counted missed; the rest stay left', async () => {
    const silent = scopes[1]!;
    const pending = (s: string) => (s === silent.id ? [oldIntent()] : []);
    // Not due for the gauge: left, however old its intent, since nothing noted it.
    expect((await pass({ INTENT_DRAIN_NET: `on:${app}` }, pending)).asked(silent.id)).toBe(0);
    // Its last measurement a day and more ago: due, so this pass drains it as the walk would, and finds the miss.
    await ageGaugeAttempt(silent.id, new Date(Date.now() - 2 * 24 * HOUR).toISOString());
    const day = new Date().toISOString().slice(0, 10);
    // The evidence before it, so the canary's own miss is seen to be kept rather than an earlier test's.
    const kept = async () => {
      const e = await index().evidence({ since: day });
      const named = e.named.filter((n) => n.source === 'intent-drain-net' && n.tenantId === tenant && n.verdict === 'unwoken');
      return { tally: e.totals['intent-drain-net'] ?? {}, times: named.reduce((sum, n) => sum + n.times, 0) };
    };
    const before = await kept();
    const found = await pass({ INTENT_DRAIN_NET: `on:${app}` }, pending);
    expect(found.mine).toBe(1);
    expect(found.asked(silent.id)).toBe(1);
    expect(found.line).toEqual([
      expect.objectContaining({ mode: 'on', leftToNet: MANY - 1, canary: 1, missed: 1, missedScopes: [silent.id], missedWhy: { unwoken: 1, woke: 0, unchecked: 0 } }),
    ]);
    const after = await kept();
    expect(after.tally).toMatchObject({ missed: (before.tally.missed ?? 0) + 1, missedUnwoken: (before.tally.missedUnwoken ?? 0) + 1 });
    expect(after.times).toBe(before.times + 1);
    await gaugeTried([silent.id], new Date().toISOString());
  });

  it("walks every scope when the index cannot be read, and with on but no drain objects, as compare does", async () => {
    const unreadable = {
      idFromName: (n: string) => indexes.idFromName(n),
      get: (id: DurableObjectId) => {
        const real = indexes.get(id) as unknown as Record<string, unknown>;
        return new Proxy(real, { get: (t, k) => (k === 'overdueScopes' ? async () => { throw new Error('index away'); } : Reflect.get(t, k)) });
      },
    };
    const unread = await pass({ INTENT_DRAIN_NET: `on:${app}`, TENANT_DUE_INDEX: unreadable });
    expect(unread.mine).toBe(MANY);
    expect(unread.errorLine).toEqual([{ substrat: 'intent-drain-net', mode: 'on', fellBack: 'unread', walked: 'every scope' }]);
    expect((await pass({ INTENT_DRAIN_NET: `on:${app}`, PLATFORM_DRAIN_KICK: undefined })).mine).toBe(MANY);
  });

  it('walks every scope when the read stopped at its cap, since a scope past the cap is not listed', async () => {
    const capped = {
      idFromName: (n: string) => indexes.idFromName(n),
      get: (id: DurableObjectId) => {
        const real = indexes.get(id) as unknown as Record<string, (...a: unknown[]) => Promise<Record<string, unknown>>>;
        return new Proxy(real, {
          get: (t, k) => (k === 'overdueScopes' ? async (...a: unknown[]) => ({ ...(await t.overdueScopes!(...a)), capped: true }) : Reflect.get(t, k)),
        });
      },
    };
    const walked = await pass({ INTENT_DRAIN_NET: `on:${app}`, TENANT_DUE_INDEX: capped });
    expect(walked.mine).toBe(MANY);
    expect(walked.errorLine).toEqual([expect.objectContaining({ mode: 'on', fellBack: 'capped' })]);
    expect(walked.line).toEqual([expect.objectContaining({ mode: 'on', leftToNet: 0, fellBack: 'capped' })]);
  });

  it("never leaves the issuer's scopes to the net: the pending read is how it is told its delivery mode", async () => {
    const issuer = await pass({ INTENT_DRAIN_NET: `on:${app}`, AUTH_SERVER_MAIL_BROKER_APP: app });
    expect(issuer.line).toEqual([expect.objectContaining({ mode: 'on', leftToNet: 0 })]);
  });
});

it("with the lake's net on for the app, the canary takes a left scope in its own prune hour only, riding the lake's visit", async () => {
  // Two more scopes of the app, both due for the gauge: one whose prune hour is now, one whose hour is not.
  const host = hostOf();
  const hour = new Date().getUTCHours();
  const made: Record<'inHour' | 'outHour', ScopeId> = {} as never;
  for (const kind of ['inHour', 'outHour'] as const) {
    let s = scopeId.parse(ulid());
    while ((outboxPruneHour(s) === hour) !== (kind === 'inHour')) s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: app });
    await host.admin.activateScope(staff, tenant, s);
    await gaugeTried([s], new Date(Date.now() - 2 * 24 * HOUR).toISOString());
    made[kind] = s;
  }
  const lakeOn = {
    INTENT_DRAIN_NET: `on:${app}`,
    LAKE_PASS_NET: `on:${app}`,
    LAKE_PASS_NET_COMPARED_SINCE: new Date(Date.now() - 8 * 24 * HOUR).toISOString().slice(0, 10),
  };
  const run = await pass(lakeOn);
  expect(run.asked(made.inHour)).toBe(1);
  expect(run.asked(made.outHour)).toBe(0);
  // Without the lake's net, the canary takes both, as before.
  await gaugeTried([made.inHour], new Date(Date.now() - 2 * 24 * HOUR).toISOString());
  const plain = await pass({ INTENT_DRAIN_NET: `on:${app}` });
  expect([plain.asked(made.inHour), plain.asked(made.outHour)]).toEqual([1, 1]);
  // And at the full day, as before: one read 23.5 hours ago is not due without the lake's window.
  await gaugeTried([made.inHour], new Date(Date.now() - 23.5 * HOUR).toISOString());
  expect((await pass({ INTENT_DRAIN_NET: `on:${app}` })).asked(made.inHour)).toBe(0);
});


/**
 * The day's limits (`intent-net-day.ts`, `scope-due-day.ts` in adapter-cloudflare), on days of their own ahead of the real
 * clock. What a day has used is planted in its count, so the limits are the ones that ship. Last in the file: its days
 * leave gauge attempts in the future.
 */
describe('the net at its daily limits', () => {
  const on = { INTENT_DRAIN_NET: `on:${app}` };
  const DAY = 24 * HOUR;
  const first = Math.ceil(Date.now() / DAY) * DAY + 40 * DAY;
  afterAll(() => void vi.useRealTimers());

  /** Stand at `at`, with every scope measured just before, so none is the canary's. */
  async function standAt(at: number) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at);
    const mine = await hostOf().admin.listScopes(staff, { tenantId: tenant, status: 'active' });
    await gaugeTried(mine.map((s) => s.id), new Date(at - 60_000).toISOString());
  }
  const used = (counts: Record<string, number>) => index().record({ at: Date.now(), source: SCOPE_DUE_DAY_SOURCE, counts });
  const counted = async (at: number) => (await index().evidence({ since: new Date(at).toISOString().slice(0, 10) })).totals[SCOPE_DUE_DAY_SOURCE] ?? {};
  /** A note from the scope's own drain object and its storage, as its own drain sends one. */
  const noteOf = (s: { id: ScopeId; script: string }, oldestAt: number | null) => {
    const ns = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
    const stub = ns.get(ns.idFromName(kickCoalescerName(tenant, s.id))) as unknown as { forwardScopeDue(ref: object, oldestAt: number | null): Promise<string> };
    return stub.forwardScopeDue({ tenantId: tenant, scopeId: s.id, script: s.script }, oldestAt);
  };
  const fellBack = (p: Awaited<ReturnType<typeof pass>>) => p.errorLine.map((l) => l.fellBack);
  const renoted = (p: Awaited<ReturnType<typeof pass>>) => p.line.flatMap((l) => (l.renoted ? [l.renoted] : []));

  // Four real passes over the file's scopes: over the 2 s budget, and it is the one path that can lose work.
  it("a scope whose note was refused is drained by the walk that day and the next, and the net is trusted again only after it was noted", async () => {
    await standAt(first + 12 * HOUR);
    for (const s of scopes) await noteOf(s, null);
    const refused = scopes[2]!;
    // Its work is due and can be done; another's cannot be settled by any drain, so it is pending after every walk.
    const stuck = scopes[7]!;
    const pending = (s: string) => (s === refused.id ? [oldIntent()] : s === stuck.id ? [{ undecodable: true, id: 'not-an-id', kind: null, status: 'pending', attempts: '0', requestedAt: null, decodeError: 'no id' }] : []);
    await used({ indexWrites: SCOPE_DUE_WRITES_PER_DAY });
    for (const s of [refused, stuck]) expect(await noteOf(s, Date.now() - 2 * HOUR)).toBe('refused');
    expect((await index().overdueScopes({ now: Date.now() })).scopes.filter((s) => s.tenantId === tenant)).toEqual([]);
    // That day: every pass walks, and no walk can end it, since nothing can be noted.
    for (let i = 0; i < 2; i++) {
      const walked = await pass(on, pending);
      expect({ asked: walked.asked(refused.id), mine: walked.mine, fellBack: fellBack(walked), renoted: renoted(walked) })
        .toEqual({ asked: 1, mine: MANY, fellBack: ['incomplete'], renoted: [] });
    }
    // The next day has writes again. Its first pass still walks and drains both, and only then notes what is still pending.
    await standAt(first + DAY + HOUR);
    const again = await pass(on, pending);
    expect({ asked: again.asked(refused.id), mine: again.mine, fellBack: fellBack(again) }).toEqual({ asked: 1, mine: MANY, fellBack: ['incomplete'] });
    expect(renoted(again)).toEqual([{ complete: true, noted: 1, unknown: 0, unreadable: 0 }]);
    // Trusted: the pass asks the one scope the index now lists, and leaves the rest. None of the walks was counted as the net's.
    const trusted = await pass(on, pending);
    expect({ asked: trusted.asked(stuck.id), mine: trusted.mine, fellBack: fellBack(trusted) }).toEqual({ asked: 1, mine: 1, fellBack: [] });
    // Two calls: the note sent after the walk, and this ask.
    expect(await counted(Date.now())).toEqual({ calls: 2, indexWrites: 1, limitWalks: 1 });
    expect(await counted(first + 12 * HOUR)).toEqual({ incomplete: 1, indexWrites: SCOPE_DUE_WRITES_PER_DAY, limitWalks: 2 });
    await noteOf(stuck, null);
  }, 30_000);

  it('a scope silent for a day after the walk is asked by every pass, each ask counted, and once back is drained and left again', async () => {
    await standAt(first + 2 * DAY + HOUR);
    const dead = scopes[3]!;
    await used({ indexWrites: SCOPE_DUE_WRITES_PER_DAY });
    expect(await noteOf(scopes[4]!, Date.now())).toBe('refused');
    await standAt(first + 3 * DAY + HOUR);
    expect(renoted(await pass(on, undefined, [dead.id]))).toEqual([{ complete: true, noted: 1, unknown: 1, unreadable: 0 }]);
    const noted = (await counted(Date.now())).calls!;
    const work = (s: string) => (s === dead.id ? [oldIntent()] : []);
    // Silent for a day: passes early, late and on the next day, each asking it alone.
    for (const [day, hour, calls] of [[3, 2, noted + 1], [3, 23, noted + 2], [4, 2, 1]] as const) {
      await standAt(first + day * DAY + hour * HOUR);
      const silent = await pass(on, work, [dead.id]);
      expect({ asked: silent.asked(dead.id), mine: silent.mine, calls: (await counted(Date.now())).calls }).toEqual({ asked: 1, mine: 1, calls });
    }
    // It moves to another version while still silent. Its row, and an ordinary overdue one of a scope that does the same,
    // stand: the passes go on asking both. (A record's version is moved in the directory itself, as a promote moves it.)
    const other = scopes[9]!;
    await noteOf(other, Date.now() - 2 * HOUR);
    const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    const moved = ulid();
    await runInDurableObject(directory, (_i, state) => {
      state.storage.sql.exec(`UPDATE scopes SET vertical_version_id = ? WHERE scope_id IN (?, ?)`, moved, dead.id, other.id);
    });
    for (let i = 0; i < 2; i++) {
      const silent = await pass(on, work, [dead.id, other.id]);
      expect({ asked: [dead.id, other.id].map(silent.asked), gone: silent.line[0]!.gone }).toEqual({ asked: [1, 1], gone: 0 });
    }
    expect((await pass(on, work, [dead.id])).asked(other.id)).toBe(1);
    const before = (await counted(Date.now())).calls!;
    // Back, with the work that waited: this pass drains it, and its row is cleared (the ask, and the call that clears it).
    const back = await pass(on, work);
    expect(back.mine).toBe(1);
    expect(back.line).toEqual([expect.objectContaining({ staleRows: 1, forwarded: 1 })]);
    expect((await counted(Date.now())).calls).toBe(before + 2);
    // Left like the rest, and no longer counted.
    expect((await pass(on, work)).mine).toBe(0);
    expect((await counted(Date.now())).calls).toBe(before + 2);
  }, 30_000);

  it('at the calls limit, and when the day cannot be counted, the pass walks every scope and says why; at the limit it corrects no row either', async () => {
    await standAt(first + 5 * DAY + HOUR);
    await used({ calls: SCOPE_DUE_CALLS_PER_DAY - 1 });
    expect((await pass(on)).mine).toBe(0);
    await used({ calls: 1 });
    // A row whose scope has nothing pending, which a pass's correction would clear.
    const settled = scopes[8]!;
    await noteOf(settled, Date.now() - 2 * HOUR);
    const limited = await pass(on);
    expect({ mine: limited.mine, fellBack: fellBack(limited) }).toEqual({ mine: MANY, fellBack: ['calls-limit'] });
    expect(limited.line).toEqual([expect.objectContaining({ mode: 'on', leftToNet: 0, fellBack: 'calls-limit', forwarded: 0, correctionsHeld: 1 })]);
    expect((await counted(Date.now())).calls).toBe(SCOPE_DUE_CALLS_PER_DAY);
    // `compare` makes that call too, and counts it, the next day; its own walk is today's and is not counted.
    await standAt(first + 6 * DAY + HOUR);
    expect((await pass({ INTENT_DRAIN_NET: `compare:${app}` })).line).toEqual([expect.objectContaining({ mode: 'compare', forwarded: 1 })]);
    expect(await counted(Date.now())).toEqual({ calls: 1, indexWrites: 1 });
    const uncountable = {
      idFromName: (n: string) => indexes.idFromName(n),
      get: (id: DurableObjectId) => new Proxy(indexes.get(id) as unknown as Record<string, unknown>, {
        get: (t, k) => (k === 'beginScopeDuePass' ? async () => { throw new Error('storage full'); } : Reflect.get(t, k)),
      }),
    };
    const unread = await pass({ ...on, TENANT_DUE_INDEX: uncountable });
    expect({ mine: unread.mine, fellBack: fellBack(unread) }).toEqual({ mine: MANY, fellBack: ['uncounted'] });
  }, 30_000);

  it("counts the overdue row and the canary's scope it asked, and the call that clears the row, on the day the pass began though it ended on the next", async () => {
    const began = first + 8 * DAY - 60_000;
    await standAt(began);
    await ageGaugeAttempt(scopes[5]!.id, new Date(began - 2 * DAY).toISOString());
    await noteOf(scopes[6]!, began - 2 * HOUR);
    const writes = (await counted(began)).indexWrites;
    const run = await pass(on, (s) => {
      vi.setSystemTime(began + 5 * 60_000);
      return s === scopes[6]!.id ? [oldIntent()] : [];
    });
    expect(run.mine).toBe(2);
    expect(await counted(began)).toEqual({ calls: 3, indexWrites: writes });
    // The clear itself was written after midnight, and a write is counted when it happens.
    expect(await counted(began + 5 * 60_000)).toEqual({ indexWrites: 1 });
  });
});
