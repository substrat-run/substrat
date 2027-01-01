import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, TENANT_DUE_INDEX_NAME, type TenantDueIndexDo } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { scopeScriptKey } from '@substrat-run/control-plane-api';
import { outboxPruneHour, ulid } from '@substrat-run/kernel';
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
async function pass(settings: Record<string, unknown>, pending: (s: string) => unknown[] = () => []) {
  const asked = new Map<string, number>();
  const b = {
    ...env,
    DIRECTORY_BACKUPS: undefined,
    PLATFORM_SECRET: 'test-secret',
    ...settings,
    DISPATCH: {
      get: () => ({
        fetch: async (input: string | Request, init?: RequestInit) => {
          const request = new Request(input as string, init);
          const url = new URL(request.url);
          if (url.pathname === '/internal/platform-requests') {
            const s = url.searchParams.get('scopeId') ?? '';
            asked.set(s, (asked.get(s) ?? 0) + 1);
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
  const lines = (from: unknown[]) => from.flatMap((args) => {
    const first = (args as unknown[])[0];
    return typeof first === 'string' && first.includes('"intent-drain-net"') ? [JSON.parse(first) as Record<string, unknown>] : [];
  });
  return {
    asked: (s: string) => asked.get(s) ?? 0, mine: scopes.reduce((n, s) => n + (asked.get(s.id) ?? 0), 0), line: lines(logged), errorLine: lines(errors),
  };
}

describe('INTENT_DRAIN_NET=on in the scheduled pass', () => {
  it("an idle pass asks none of the app's scopes for intents, where compare asks every one, and writes the same rows", async () => {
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
    await pass({ INTENT_DRAIN_NET: `compare:${app}` });
    const compare = await measure(`compare:${app}`);
    const on = await measure(`on:${app}`);
    expect({ compare: compare.mine, on: on.mine }).toEqual({ compare: MANY, on: 0 });
    // An app it does not name is walked as before.
    expect(on.asked(unselected)).toBe(1);
    expect(on.line).toEqual([expect.objectContaining({ mode: 'on', leftToNet: MANY })]);
    // Rows written per idle pass, per table, the same both ways: the walk's reads were already one access row a pass
    // (K-73), and an idle scope notes nothing. What `on` takes away is the call into the app's deployment per scope.
    const rows = { directory: { _substrat_access_log: 3, _substrat_cost_day_reads: 6, _substrat_sweep_runs: 6 }, index: { tenant_due_evidence: 2 } };
    expect({ directory: compare.directoryRows, index: compare.indexRows }, 'compare').toEqual(rows);
    expect({ directory: on.directoryRows, index: on.indexRows }, 'on').toEqual(rows);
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

