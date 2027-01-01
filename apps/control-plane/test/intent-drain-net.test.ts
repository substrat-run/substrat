import { env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, SCOPE_DUE_DAY_SOURCE, TENANT_DUE_INDEX_NAME, type TenantDueIndexDo } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { scopeScriptKey } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import { INTENT_DRAIN_NET_CLEARS } from '../src/constants.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * K-69 (#3540), `INTENT_DRAIN_NET=compare`, through the worker's real `scheduled` handler against the real
 * directory and the real tenant due index: the walk drains what it drains with the setting off, the index
 * is read beside it, and a row no drain object will clear (its scope gone, archived or moved, its app no
 * longer selected, or the setting off) is dropped by the reader instead of standing for ever. The directory and the index persist across this pool's files, so each case reads only
 * its own rows and the newest pass row.
 */
describe('INTENT_DRAIN_NET=compare in the scheduled pass', () => {
  const staff = platformActorId.parse(ulid());
  const hostOf = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const indexes = (env as unknown as { TENANT_DUE_INDEX: DurableObjectNamespace }).TENANT_DUE_INDEX;
  const index = () => indexes.get(indexes.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
  const newestPass = async () => (await hostOf().admin.listSweepRuns(staff, { kind: 'platform-request', unit: 'fleet', limit: 1 }))[0]!;
  const compare = { ...env, INTENT_DRAIN_NET: 'compare:all' };
  const lines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((c) => c[0]).filter((l): l is string => typeof l === 'string' && l.includes('"intent-drain-net"')).map((l) => JSON.parse(l) as Record<string, unknown>);

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });
  afterEach(() => vi.restoreAllMocks());

  it('drains the same scopes as a pass with the setting off, and logs the comparison only when it is set', async () => {
    const log = vi.spyOn(console, 'log');
    await worker.scheduled({} as ScheduledController, env as never);
    const off = (await newestPass()).platformRequests;
    expect(lines(log).filter((l) => l.mode === 'compare')).toEqual([]);
    await worker.scheduled({} as ScheduledController, compare as never);
    const compared = (await newestPass()).platformRequests;
    // Who the walk reached is the setting's to leave alone: the same scopes, reached and unreached alike.
    expect({ scopes: compared?.scopes, unreachable: compared?.unreachable, skipped: compared?.skipped })
      .toEqual({ scopes: off?.scopes, unreachable: off?.unreachable, skipped: off?.skipped });
    expect(lines(log).filter((l) => l.mode === 'compare')).toEqual([
      expect.objectContaining({ mode: 'compare', capped: false, missed: expect.any(Number), forwarded: expect.any(Number), gone: expect.any(Number) }),
    ]);
  });

  it('drops a row whose scope the directory does not hold, through that scope’s drain object', async () => {
    const ref = { tenantId: ulid(), scopeId: ulid(), script: 'serve-gone|v1' };
    await index().noteScope(ref, Date.now(), Date.now() - 3 * 60 * 60_000);
    const mine = async () => (await index().overdueScopes({ now: Date.now() })).scopes.some((s) => s.scopeId === ref.scopeId);
    expect(await mine()).toBe(true);
    const log = vi.spyOn(console, 'log');
    await worker.scheduled({} as ScheduledController, compare as never);
    expect(await mine()).toBe(false);
    expect(lines(log)[0]).toMatchObject({ gone: expect.any(Number) });
    expect((lines(log)[0]!.gone as number) >= 1).toBe(true);
  });

  // The race `on` waits on: the pass decides a clear from its read of the index and the directory, and a note
  // written after that read (the scope made active again and drained, leaving an intent) must not go with it.
  it('a clear decided from a read keeps a note written after it', async () => {
    const ref = { tenantId: ulid(), scopeId: ulid(), script: 'serve-gone|v1' };
    await index().noteScope(ref, Date.now() - 60_000, Date.now() - 3 * 60 * 60_000);
    const newer = Date.now() - 2 * 60 * 60_000;
    // The index the pass reads from: right after its overdue read, the scope's drain notes again, newer.
    const real = indexes;
    const racing = {
      idFromName: (name: string) => real.idFromName(name),
      get: (id: DurableObjectId) => {
        const stub = real.get(id) as unknown as TenantDueIndexDo;
        return new Proxy(stub, {
          get(target, key) {
            if (key !== 'overdueScopes') return (target as unknown as Record<string | symbol, unknown>)[key];
            return async (query: Parameters<TenantDueIndexDo['overdueScopes']>[0]) => {
              const page = await target.overdueScopes(query);
              if (page.scopes.some((r) => r.scopeId === ref.scopeId)) await target.noteScope(ref, Date.now(), newer);
              return page;
            };
          },
        });
      },
    };
    await worker.scheduled({} as ScheduledController, { ...compare, TENANT_DUE_INDEX: racing } as never);
    const row = (await index().overdueScopes({ now: Date.now(), overdueAfterMs: 0, limit: 200 })).scopes.find((r) => r.scopeId === ref.scopeId);
    expect(row?.oldestAt).toBe(newer);
  });

  // The cost bounds: a pass clears at most `INTENT_DRAIN_NET_CLEARS` rows, and with the setting off reads no
  // more than that. Rows older than any other case's sort first, so the cap falls on this case's own rows.
  it('clears at most its cap of rows a pass, compared or off, and holds the rest for the next', async () => {
    const plant = async () => {
      const refs = Array.from({ length: INTENT_DRAIN_NET_CLEARS + 5 }, () => ({ tenantId: ulid(), scopeId: ulid(), script: 'serve-gone|v1' }));
      const ancient = Date.now() - 400 * 24 * 60 * 60_000;
      for (const [i, ref] of refs.entries()) await index().noteScope(ref, Date.now(), ancient + i);
      return async () => {
        const rows = (await index().overdueScopes({ now: Date.now(), overdueAfterMs: 0, limit: 100 })).scopes;
        return refs.filter((r) => rows.some((row) => row.scopeId === r.scopeId)).length;
      };
    };
    const compared = await plant();
    let log = vi.spyOn(console, 'log');
    await worker.scheduled({} as ScheduledController, compare as never);
    expect(await compared()).toBe(5);
    expect(lines(log).find((l) => l.mode === 'compare')).toMatchObject({ gone: INTENT_DRAIN_NET_CLEARS });
    expect((lines(log).find((l) => l.mode === 'compare')!.clearsHeld as number) >= 5).toBe(true);
    vi.restoreAllMocks();
    await worker.scheduled({} as ScheduledController, compare as never);
    expect(await compared()).toBe(0);

    const off = await plant();
    // With the setting off the clears are not counted in the day's index writes.
    const today = new Date().toISOString().slice(0, 10);
    const counted = async () => (await index().evidence({ since: today })).totals[SCOPE_DUE_DAY_SOURCE];
    const before = await counted();
    log = vi.spyOn(console, 'log');
    await worker.scheduled({} as ScheduledController, env as never);
    expect(await off()).toBe(5);
    expect(lines(log)).toEqual([expect.objectContaining({ mode: 'off', rows: INTENT_DRAIN_NET_CLEARS, capped: true, cleared: INTENT_DRAIN_NET_CLEARS })]);
    vi.restoreAllMocks();
    await worker.scheduled({} as ScheduledController, env as never);
    expect(await off()).toBe(0);
    expect(await counted()).toEqual(before);
  });

  it('drops the row of an archived scope, of a moved one and of an app no longer selected, and with the setting off any row left', async () => {
    const host = hostOf();
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `net-${t.toLowerCase()}`, name: 'Net' });
    const provision = async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'acme/crm' });
      await host.admin.activateScope(staff, t, s);
      return { s, script: scopeScriptKey((await host.admin.getScopeRecord(staff, t, s))!) };
    };
    const archived = await provision();
    await host.admin.archiveScope(staff, t, archived.s);
    const moved = await provision();
    const deselected = await provision();
    const old = Date.now() - 3 * 60 * 60_000;
    await index().noteScope({ tenantId: t, scopeId: archived.s, script: archived.script }, Date.now(), old);
    await index().noteScope({ tenantId: t, scopeId: moved.s, script: `${moved.script}-before-the-move` }, Date.now(), old);
    await index().noteScope({ tenantId: t, scopeId: deselected.s, script: deselected.script }, Date.now(), old);
    const held = async () => {
      const rows = (await index().overdueScopes({ now: Date.now(), overdueAfterMs: 0 })).scopes;
      return [archived.s, moved.s, deselected.s].filter((s) => rows.some((r) => r.scopeId === s));
    };
    expect(await held()).toEqual([archived.s, moved.s, deselected.s]);
    // The setting selects another app: none of the three is walked, and each row goes, the moved one as deselected.
    const log = vi.spyOn(console, 'log');
    await worker.scheduled({} as ScheduledController, { ...env, INTENT_DRAIN_NET: 'compare:acme/other' } as never);
    expect(await held()).toEqual([]);
    const line = lines(log).find((l) => l.mode === 'compare')!;
    expect((line.gone as number) >= 1 && (line.deselected as number) >= 2).toBe(true);
    // Off: a row a setting left is cleared all the same, a few a pass.
    await index().noteScope({ tenantId: t, scopeId: deselected.s, script: deselected.script }, Date.now(), old);
    log.mockClear();
    await worker.scheduled({} as ScheduledController, env as never);
    expect(await held()).toEqual([]);
    expect(lines(log)).toEqual([expect.objectContaining({ mode: 'off', cleared: expect.any(Number) })]);
  });
});
