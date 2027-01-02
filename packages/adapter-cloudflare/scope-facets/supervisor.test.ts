/**
 * Track B (broker RFC §6, #3466): a scope served by the supervisor, its code a facet loaded inert.
 * In local workerd, through the platform's own `CloudflareScopeHost`, which addresses the
 * supervisor exactly as it addresses a scope object today.
 *
 * What it holds:
 *   - the host's calls reach the facet unchanged, and the scope's rows are the facet's, not the
 *     supervisor's;
 *   - the facet has no network and an empty env, and two tenants never share its isolate;
 *   - a call in flight keeps the alarm armed before it, whatever another call settles meanwhile;
 *   - the facet restarts under its tenant's isolate only when no call is inside it, and the tenant
 *     is pinned from the platform's own call, never from what the facet claims;
 *   - a reset with a call in flight still wakes the scope, and a live reader that opens again
 *     from the last event it heard is told what committed while it was gone;
 *   - pushes go out in commit order, never for a rolled-back write, and the sockets outlive a
 *     facet restart (a rollout);
 *   - the forward fence (an object holding a scope's rows is refused) and the rollback fence (the
 *     scope class as an object refuses an object a supervisor served).
 *
 * Every scope is fresh: storage carries across `it`s in this pool. Each is on `HELD_SCOPE`, whose
 * alarm fires only when a test runs it. A test that reads the supervisor's side while a call is in
 * flight holds that call until it releases it, not for a span of time.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { defineScopeDO } from '../src/scope-do.js';
import {
  servedBySupervisor,
  ScopeFacetFenced,
  ScopeSupervisedFenced,
  LIVE_RESUME_HEADER,
  SUPERVISOR_MARKER_TABLE,
} from '../src/scope-facets.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { ScopeDO, HELD_PREARM_MS, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());

interface Probe {
  isolate: string;
  instance: string;
  alarms: number;
  ambientEnvKeys: string[];
  envKeys: string[];
  fetched: string;
  tables: string[];
}
interface SupervisedStub {
  probe(): Promise<Probe>;
  holdUntilReleased(): Promise<void>;
  release(): Promise<void>;
  claimTenant(tenant: string): Promise<void>;
}

const host = new CloudflareScopeHost({ scope: e.HELD_SCOPE, permissions });
for (const m of MODULES) host.registerModule(m);

const stub = (s: ScopeId) => e.HELD_SCOPE.get(e.HELD_SCOPE.idFromName(s)) as DurableObjectStub & SupervisedStub;

async function freshScope(t: TenantId = tenantId.parse(ulid())): Promise<{ t: TenantId; s: ScopeId }> {
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  return { t, s };
}

const invoke = async (t: TenantId, s: ScopeId, op: string, input: unknown) =>
  (await host.getScope(owner, t, s)).invoke(op, input);

/** The supervisor's own side of the object: its alarm, its tables, its record. */
const supervisorSide = (s: ScopeId) =>
  runInDurableObject(stub(s) as DurableObjectStub, async (_instance, state) => ({
    alarm: await state.storage.getAlarm(),
    tables: (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table'`).toArray() as { name: string }[])
      .map((r) => r.name)
      .filter((n) => !n.startsWith('_cf_')),
    record: Object.fromEntries(
      (state.storage.sql.exec(`SELECT key, value FROM ${SUPERVISOR_MARKER_TABLE}`).toArray() as { key: string; value: string }[]).map(
        (r) => [r.key, r.value],
      ),
    ),
  }));

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 1_500): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

interface Frame {
  kind: string;
  id: string;
  entityId: string;
}
interface Watcher {
  readonly frames: Frame[];
  readonly closes: number[];
  close(): void;
}

async function watch(t: TenantId, s: ScopeId, resumeFrom?: string): Promise<Watcher> {
  const headers: Record<string, string> = { upgrade: 'websocket', connection: 'Upgrade' };
  if (resumeFrom) headers[LIVE_RESUME_HEADER] = resumeFrom;
  const response = await host.liveReads.subscribe({
    tenantId: t,
    scopeId: s,
    principal: owner,
    request: new Request('https://app.test/live', { headers }),
  });
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  const frames: Frame[] = [];
  const closes: number[] = [];
  ws.accept();
  ws.addEventListener('message', (event) => {
    const data = String((event as MessageEvent).data);
    if (data !== 'pong') frames.push(JSON.parse(data) as Frame);
  });
  ws.addEventListener('close', (event) => {
    closes.push((event as CloseEvent).code);
  });
  return {
    frames,
    closes,
    close: () => {
      try {
        ws.close(1000, 'test over');
      } catch {
        // Already closed.
      }
    },
  };
}

/** Reset the whole object, facet included, as a crash or an eviction mid-call would. */
const reset = (s: ScopeId) =>
  runInDurableObject(stub(s) as DurableObjectStub, (_instance, state) => {
    state.abort('scope-facets test: reset');
  }).catch(() => undefined);

describe('a scope served by its supervisor (Track B)', () => {
  it('takes the host\'s calls unchanged, and keeps the scope\'s rows in the facet', async () => {
    const { t, s } = await freshScope();
    await invoke(t, s, 'facets/touch', { noteId: 'n1' });
    await invoke(t, s, 'facets/touch', { noteId: 'n1' });
    expect(await invoke(t, s, 'facets/count', {})).toBe(1);

    const side = await supervisorSide(s);
    expect(side.tables).toEqual([SUPERVISOR_MARKER_TABLE]);
    expect(side.record.tenant).toBe(t);
    // Nothing wanted a wake: the pre-arm stays until the wake it set has run, which clears it.
    expect(side.alarm).toBeLessThanOrEqual(Date.now() + HELD_PREARM_MS);
    expect(await runDurableObjectAlarm(stub(s) as DurableObjectStub)).toBe(true);
    expect((await supervisorSide(s)).alarm).toBeNull();
    expect((await stub(s).probe()).tables).toEqual(expect.arrayContaining(['fixture_notes', '_substrat_outbox']));
  });

  it('gives the facet no network and an empty env, and each tenant an isolate of its own', async () => {
    const a = await freshScope();
    const b = await freshScope();
    await invoke(a.t, a.s, 'facets/touch', { noteId: 'n1' });
    await invoke(b.t, b.s, 'facets/touch', { noteId: 'n1' });
    const [pa, pb] = [await stub(a.s).probe(), await stub(b.s).probe()];
    expect(pa.fetched).toMatch(/not permitted to access the internet/);
    expect(pa.ambientEnvKeys).toEqual([]);
    // The release and the app arrive as constants in code, not as bindings.
    expect(pa.envKeys.sort()).toEqual(['SUBSTRAT_VERSION_ID', 'SUBSTRAT_VERTICAL']);
    expect(pa.isolate).not.toBe(pb.isolate);
  });

  it('keeps the alarm armed before a call in flight when another call settles', async () => {
    const { t, s } = await freshScope();
    const holding = stub(s).holdUntilReleased();
    await until(() => supervisorSide(s), (side) => side.alarm !== null);
    await invoke(t, s, 'facets/touch', { noteId: 'n1' });
    expect((await supervisorSide(s)).alarm).not.toBeNull();
    await stub(s).release();
    await holding;
    // Settling never takes the alarm back: the wake it set runs, and clears it.
    expect((await supervisorSide(s)).alarm).not.toBeNull();
    expect(await runDurableObjectAlarm(stub(s) as DurableObjectStub)).toBe(true);
    expect((await supervisorSide(s)).alarm).toBeNull();
  });

  it("is pinned by a directory fan-out naming the tenant its receipt does, and by none naming another", async () => {
    const { t, s } = await freshScope();
    // As a scope provisioned before a provision pinned its tenant: its receipt written, no pin.
    await runInDurableObject(stub(s) as DurableObjectStub, (_i, state) => {
      state.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'tenant'`);
    });
    await reset(s);
    // What the directory's fan-out sends each scope (`applyProjectionReply`), for `tenant`.
    const fanOut = (tenant: TenantId) =>
      (stub(s) as unknown as { applyProjectionReply(...args: unknown[]): Promise<unknown> }).applyProjectionReply(tenant, [], [], undefined, undefined, undefined, undefined);

    await fanOut(tenantId.parse(ulid()));
    expect((await supervisorSide(s)).record.tenant).toBeUndefined();
    await fanOut(t);
    expect((await supervisorSide(s)).record.tenant).toBe(t);
  });

  it('restarts the facet under its tenant only once no call is inside it, a catch-up included', async () => {
    const { t, s } = await freshScope();
    // As a scope provisioned before a provision pinned its tenant: no pin, so the facet runs unbound.
    await runInDurableObject(stub(s) as DurableObjectStub, (_i, state) => {
      state.storage.sql.exec(`DELETE FROM _substrat_supervisor WHERE key = 'tenant'`);
    });
    await reset(s);
    expect((await supervisorSide(s)).record.tenant).toBeUndefined();
    const w = await watch(t, s);
    const before = await stub(s).probe();
    let held = 'running';
    const holding = stub(s).holdUntilReleased().then(
      () => (held = 'done'),
      () => (held = 'aborted'),
    );
    await until(() => supervisorSide(s), (side) => side.alarm !== null);
    // This invoke pins the tenant, and its catch-up reaches the facet while the held call is still inside.
    await invoke(t, s, 'facets/touch', { noteId: 'n1' });
    expect((await supervisorSide(s)).record.tenant).toBe(t);
    const frames = await until(async () => w.frames, (f) => f.length >= 1);
    expect(frames.map((f) => f.entityId)).toEqual(['n1']);
    await stub(s).release();
    await holding;
    expect(held).toBe('done');
    // Nothing is inside now: the next call restarts the facet under the tenant's isolate.
    const after = await stub(s).probe();
    expect(after.instance).not.toBe(before.instance);
    expect(after.isolate).not.toBe(before.isolate);
    w.close();
  });

  it("pins the tenant from the platform's own call, never from what the facet claims", async () => {
    const victim = await freshScope();
    await invoke(victim.t, victim.s, 'facets/touch', { noteId: 'n1' });
    const victimIsolate = (await stub(victim.s).probe()).isolate;

    // A hostile bundle claims the victim's tenant in every reply, before and after the platform
    // names its own, in the provision and in a call: nothing is pinned, nothing restarts, and it never
    // loads in the victim's isolate.
    const hostile = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
    await stub(hostile.s).claimTenant(victim.t);
    await host.provisionScopeLocal({ tenantId: hostile.t, scopeId: hostile.s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    const before = await stub(hostile.s).probe();
    await invoke(hostile.t, hostile.s, 'facets/touch', { noteId: 'n1' });
    const after = await stub(hostile.s).probe();
    expect((await supervisorSide(hostile.s)).record.tenant).toBeUndefined();
    expect(after.instance).toBe(before.instance);
    expect(after.isolate).not.toBe(victimIsolate);

    // A tenant pinned first stays pinned, whatever the facet claims after.
    const pinned = await freshScope();
    expect((await supervisorSide(pinned.s)).record.tenant).toBe(pinned.t);
    await stub(pinned.s).claimTenant(victim.t);
    await invoke(pinned.t, pinned.s, 'facets/touch', { noteId: 'n2' });
    expect((await supervisorSide(pinned.s)).record.tenant).toBe(pinned.t);
    expect((await stub(pinned.s).probe()).isolate).not.toBe(victimIsolate);
  });

  it('wakes the scope after a reset mid-call, and resumes a reader from the last event it heard', async () => {
    const { t, s } = await freshScope();
    const first = await watch(t, s);
    await invoke(t, s, 'facets/touch', { noteId: 'n1' });
    const heard = await until(async () => first.frames, (f) => f.length === 1);
    expect(heard.map((f) => f.entityId)).toEqual(['n1']);

    // A call in flight, a write that commits beside it, then the object resets before it settles.
    const holding = stub(s).holdUntilReleased().catch(() => 'reset');
    await until(() => supervisorSide(s), (side) => side.alarm !== null);
    await invoke(t, s, 'facets/touch', { noteId: 'n2' });
    await until(async () => first.frames, (f) => f.length === 2);
    first.close();
    await invoke(t, s, 'facets/touch', { noteId: 'n3' });
    await reset(s);
    expect(await holding).toBe('reset');

    // The alarm armed before the calls survived the reset, and when it runs it reaches the facet.
    const armed = (await supervisorSide(s)).alarm;
    expect(armed).not.toBeNull();
    expect(armed!).toBeLessThanOrEqual(Date.now() + HELD_PREARM_MS);
    expect(await runDurableObjectAlarm(stub(s) as DurableObjectStub)).toBe(true);
    expect((await stub(s).probe()).alarms).toBe(1);

    // n3 committed while nobody listened. Opened again from the last event heard, it is told.
    const again = await watch(t, s, first.frames[1]!.id);
    const caught = await until(async () => again.frames, (f) => f.length >= 1);
    expect(caught.map((f) => f.entityId)).toEqual(['n3']);
    again.close();
  });

  it('pushes in commit order, never a rolled-back write, and keeps its sockets across a facet restart', async () => {
    const { t, s } = await freshScope();
    const w = await watch(t, s);
    await invoke(t, s, 'facets/touch', { noteId: 'a' });
    await invoke(t, s, 'facets/touch', { noteId: 'b' });
    await expect(invoke(t, s, 'facets/fail', { noteId: 'c' })).rejects.toThrow(/rolls back/);
    await invoke(t, s, 'facets/touch', { noteId: 'd' });
    await until(async () => w.frames, (f) => f.length >= 3);

    // A rollout restarts the facet under new code; the supervisor and its sockets stay.
    await runInDurableObject(stub(s) as DurableObjectStub, (_instance, state) => {
      state.facets.abort('scope', new Error('scope-facets test: rollout'));
    });
    await invoke(t, s, 'facets/touch', { noteId: 'e' });
    const frames = await until(async () => w.frames, (f) => f.length >= 4);
    expect(frames.map((f) => f.entityId)).toEqual(['a', 'b', 'd', 'e']);
    expect(w.closes).toEqual([]);
    w.close();
  });

  it('refuses an object whose own storage holds a scope, and writes nothing to it', async () => {
    await runInDurableObject(e.SCRATCH.get(e.SCRATCH.idFromName(ulid())), async (_instance, state) => {
      state.storage.sql.exec('CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY)');
      state.storage.sql.exec(`INSERT INTO _substrat_outbox (id) VALUES ('01JTESTOLDEVENT00000000000')`);
      const supervisor = new ScopeDO(state, e) as unknown as { invoke(...args: unknown[]): Promise<unknown> };
      await expect(supervisor.invoke('facets/count', {})).rejects.toThrow(ScopeFacetFenced);
      expect(servedBySupervisor(state.storage)).toBe(false);
    });
  });

  it('refuses to run the scope class as an object on storage a supervisor served', async () => {
    const { s } = await freshScope();
    const LegacyScope = defineScopeDO(MODULES, {}, { permissions });
    await runInDurableObject(stub(s) as DurableObjectStub, (_instance, state) => {
      expect(() => new LegacyScope(state, {})).toThrow(ScopeSupervisedFenced);
    });
  });

  it.runIf(__PROBE_HIBERNATION__)(
    'PROBE: keeps a socket and its cursor through an idle eviction, then pushes again',
    // 15 s idle, the interval the wakeups spike saw local workerd evict in.
    { timeout: 60_000 },
    async () => {
      const { t, s } = await freshScope();
      const w = await watch(t, s);
      const before = await stub(s).probe();
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      await invoke(t, s, 'facets/touch', { noteId: 'after-idle' });
      const after = await stub(s).probe();
      const frames = await until(async () => w.frames, (f) => f.length >= 1);
      console.log(`hibernation probe: facet revived=${before.instance !== after.instance}`);
      expect(frames.map((f) => f.entityId)).toEqual(['after-idle']);
      expect(w.closes).toEqual([]);
      w.close();
    },
  );
});

declare const __PROBE_HIBERNATION__: boolean;
