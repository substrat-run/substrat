/**
 * Track B (scope-facets.md §7): what a script answers once `SCOPE` binds the supervisor class and nothing
 * binds `SCOPE_SUPERVISED`, over the fixture's two classes, and the read the platform makes before it.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { facetMoveState, scopeId, switchHolds, tenantId, type ScopeId } from '@substrat-run/contracts';
import { brokerName, ulid, type BrokerCountDay, type BrokerMessage } from '@substrat-run/kernel';
import { DUE_MODULE_ID } from '../../contract-tests/dist/schedule-due-module.js';
import { DELIVERY_HANDOFF_KEY } from '../src/delivery-handoff.js';
import { CloudflareScopeHost, SWITCH_HOLDS_NAME } from '../src/host.js';
import { supervisedScopesFrom } from '../src/index.js';
import { shipLakeFromScript } from '../src/lake-writer.js';
import { SCOPE_SWEEPER_NAME, type ScopeSweeperDo } from '../src/scope-sweeper-do.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { PIN_OWNER_ROLE, PIN_ROLES } from './fixture/pin-module.js';
import { pinHost, type PinEnv, type SignedRelayEnv } from './fixture/worker.js';
import { count, e, eventually, existingScope, facetOnly, invoke, objectOnly, owner, routed } from './move-fixture.js';
import { exportCall, FOR_NOW, signed } from './signed-support.js';

const fresh = () => ({ t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) });
const noneHere = { class: 'none', registration: null };
/** The bindings of the script after the change: `SCOPE` is the supervisor class, and nothing else names a scope. */
const endEnv = { SCOPE: e.SCOPE };
const hostOf = (env: { SCOPE: DurableObjectNamespace }) => {
  const h = new CloudflareScopeHost({ scope: env.SCOPE, permissions, ...supervisedScopesFrom(env) });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
const moved = async () => {
  const at = await existingScope();
  await routed.moveScopeIntoFacetLocal(at.s);
  return at;
};
/** Run `work` on an object whose env has no `SCOPE_SUPERVISED`, as the object form's is after the change. */
const unbound = (ns: DurableObjectNamespace, s: ScopeId, work: (state: DurableObjectState) => Promise<void>) =>
  runInDurableObject(ns.get(ns.idFromName(s)), async (i, state) => {
    delete (i as unknown as { env: { SCOPE_SUPERVISED?: unknown } }).env.SCOPE_SUPERVISED;
    await work(state);
  });

describe('a script whose SCOPE is the supervisor class', () => {
  it('says which scopes a facet serves, and that it holds nothing of any other', async () => {
    const { s } = await moved();
    for (const opts of [{}, { wakeRoute: true }] as { wakeRoute?: boolean }[]) {
      // The staff read says too that no rollback by wakes is registered: with no object form there can be none.
      expect(facetMoveState.parse(await facetOnly.facetMoveStateLocal(s, opts))).toEqual({ class: 'supervised', registration: null, ...(opts.wakeRoute ? { rollback: null } : {}) });
    }
    // One its object form still serves, one nothing ever provisioned, and one rolled back out of its facet.
    expect(facetMoveState.parse(await facetOnly.facetMoveStateLocal((await existingScope()).s))).toEqual(noneHere);
    expect(await facetOnly.facetMoveStateLocal(fresh().s)).toEqual(noneHere);
    await routed.rollbackScopeFromFacetLocal(s);
    expect(await facetOnly.facetMoveStateLocal(s)).toEqual(noneHere);
    expect(await routed.facetMoveStateLocal(s)).toMatchObject({ class: 'object' });
  });

  it('refuses the read on an object that holds rows of its own, as every call on it', async () => {
    const { s } = fresh();
    const supervisor = e.SCOPE.get(e.SCOPE.idFromName(s));
    await runInDurableObject(supervisor, (_i, state) => {
      state.storage.sql.exec('DROP TABLE IF EXISTS _substrat_supervisor');
      state.storage.sql.exec('CREATE TABLE _substrat_outbox (id TEXT PRIMARY KEY)');
      state.storage.sql.exec(`INSERT INTO _substrat_outbox (id) VALUES ('x')`);
    });
    await runInDurableObject(supervisor, (_i, state) => state.abort('end-form test: fenced from now on')).catch(() => undefined);
    await expect(facetOnly.facetMoveStateLocal(s)).rejects.toThrow(/ScopeFacetFenced/);
  });

  it('provisions no scope afresh that the caller says exists, and runs the same call where it does', async () => {
    const end = hostOf(endEnv);
    const unmoved = await existingScope();
    const again = (t: typeof unmoved.t, s: ScopeId) =>
      end.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY, existing: true });
    await expect(again(unmoved.t, unmoved.s)).rejects.toMatchObject({ code: 'conflict' });
    await expect(end.seatScopeLocal({ tenantId: unmoved.t, scopeId: unmoved.s })).rejects.toThrow();
    // Refused before anything was written: the class still holds nothing of it, and its rows are where they were.
    expect(await end.facetMoveStateLocal(unmoved.s)).toEqual(noneHere);
    expect(await count(routed, unmoved.t, unmoved.s)).toBe(2);

    const { t, s } = await moved();
    await again(t, s);
    expect(await count(end, t, s)).toBe(2);
    // Said of an app that runs both classes too, where the scope's own record is followed.
    await expect(routed.provisionScopeLocal({ tenantId: unmoved.t, scopeId: fresh().s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY, existing: true })).rejects.toMatchObject({ code: 'conflict' });
    // Nor does one whose new scopes start in a facet put the scope on record there before it refuses.
    const starts = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, ...supervisedScopesFrom({ SCOPE_SUPERVISED: e.SCOPE }) });
    for (const m of MODULES) starts.registerModule(m);
    const lost = fresh();
    const call = { tenantId: lost.t, scopeId: lost.s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY };
    await expect(starts.provisionScopeLocal({ ...call, existing: true })).rejects.toMatchObject({ code: 'conflict' });
    expect(await starts.scopeClassLocal(lost.s)).toBe('object');
    await starts.provisionScopeLocal(call);
    expect(await starts.scopeClassLocal(lost.s)).toBe('supervised');
  });

  it.each<[string, (h: CloudflareScopeHost, tenant: ReturnType<typeof fresh>['t'], scope: ScopeId) => Promise<unknown>]>([
    ['a reconcile', (h, tenant, scope) => h.provisionScopeLocal({ tenantId: tenant, scopeId: scope, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY })],
    // The reconcile of an app with no owner of record, and of a named environment's scope.
    ['a seat', (h, tenant, scope) => h.seatScopeLocal({ tenantId: tenant, scopeId: scope })],
  ])('hands a scope begun there back to both forms, with its data, by %s', async (_name, again) => {
    const { t, s } = fresh();
    const end = hostOf(endEnv);
    await end.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await invoke(end, t, s, 'facets/touch', { noteId: 'kept' });
    // The binding is back: the object form has never heard of the scope.
    const both = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, ...supervisedScopesFrom({ SCOPE_SUPERVISED: e.SCOPE }) });
    for (const m of MODULES) both.registerModule(m);
    expect(await both.scopeClassLocal(s)).toBe('object');
    // Nor does it take a caller's word for it, until a call without the word has put it on record.
    const known = () => both.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY, existing: true });
    await expect(known()).rejects.toMatchObject({ code: 'conflict' });
    await again(both, t, s);
    await known();
    expect(await both.facetMoveStateLocal(s)).toMatchObject({ class: 'supervised', registration: null });
    expect(await count(both, t, s)).toBe(1);
  });

  it('seats no scope neither form holds, nor one of another tenant', async () => {
    const both = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, ...supervisedScopesFrom({ SCOPE_SUPERVISED: e.SCOPE }) });
    for (const m of MODULES) both.registerModule(m);
    const { t, s } = fresh();
    await expect(both.seatScopeLocal({ tenantId: t, scopeId: s })).rejects.toMatchObject({ code: 'not_found' });
    await hostOf(endEnv).provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await expect(both.seatScopeLocal({ tenantId: fresh().t, scopeId: s })).rejects.toMatchObject({ code: 'not_found' });
    expect(await both.scopeClassLocal(s)).toBe('object');
  });

  it('still starts a new scope, and loads a restore into an empty one', async () => {
    const end = hostOf(endEnv);
    const source = await moved();
    const made = fresh();
    await end.provisionScopeLocal({ tenantId: made.t, scopeId: made.s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    expect(await count(end, made.t, made.s)).toBe(0);
    const into = fresh().s;
    await end.restoreScopeLocal(into, await end.exportScopeLocal(source.s), { tenantId: source.t, sourceScopeId: source.s });
    expect(await count(end, source.t, into)).toBe(2);
    for (const s of [made.s, into]) expect(await end.facetMoveStateLocal(s)).toEqual({ class: 'supervised', registration: null });
  });

  it("leaves a moved scope's old object asleep: its alarm runs none of the work it still has on record", async () => {
    const { s } = await moved();
    const due = Date.now() + 3_600_000;
    let before = '';
    const kept = (state: DurableObjectState) => JSON.stringify([...state.storage.kv.list()]);
    await unbound(e.OBJECT_SCOPE, s, async (state) => {
      await state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: ulid(), scopeId: s, marks: {}, retries: 1, due });
      await state.storage.setAlarm(Date.now() + 60_000);
      before = kept(state);
    });
    const old = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
    expect(await runDurableObjectAlarm(old)).toBe(true);
    await unbound(e.OBJECT_SCOPE, s, async (state) => {
      expect(await state.storage.getAlarm()).toBeNull();
      expect(kept(state)).toBe(before);
    });
    // One its object form serves runs its alarm as it did, the binding gone or never there. One carried to another script runs it
    // too, and forgets the retry it was armed for, as it does in every script (#1722).
    const [own, carried] = [(await existingScope()).s, (await existingScope()).s];
    expect(await objectOnly.wipeCarriedLocal(carried, null, { to: 'another-script', at: new Date().toISOString() })).toBe(true);
    for (const at of [own, carried]) {
      await unbound(e.OBJECT_SCOPE, at, async (state) => {
        await state.storage.put(DELIVERY_HANDOFF_KEY, { tenantId: ulid(), scopeId: at, marks: {}, retries: 1, due });
        await state.storage.setAlarm(Date.now() + 60_000);
      });
      expect(await runDurableObjectAlarm(e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(at)))).toBe(true);
      await unbound(e.OBJECT_SCOPE, at, async (state) => {
        expect({ alarm: (await state.storage.getAlarm()) !== null, retry: (await state.storage.get<{ due?: number }>(DELIVERY_HANDOFF_KEY))?.due !== undefined }).toEqual({ alarm: at === own, retry: at === own });
      });
    }
  });
});

// What reaches a scope besides the app's own host, each with the bindings of the script after the change.
describe('the rest of the script, once SCOPE is the supervisor class', () => {
  it("delivers a moved scope's intent through the platform's broker", async () => {
    const { t, s } = await moved();
    const end = hostOf(endEnv);
    const id = (await invoke(end, t, s, 'facets/request', { slug: 'after-the-change' })) as string;
    const asked: unknown[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      asked.push((JSON.parse(String((init as RequestInit).body)) as { scopeId?: unknown }).scopeId);
      return Response.json({ broker: 'declined' });
    });
    try {
      const stub = e.TWO_CLASS_BROKER.get(e.TWO_CLASS_BROKER.idFromName(brokerName(t, 'facets-fixture')));
      await runInDurableObject(stub, (i) => {
        const env = (i as unknown as { env: { SCOPE: unknown; SCOPE_SUPERVISED?: unknown } }).env;
        env.SCOPE = e.SCOPE;
        delete env.SCOPE_SUPERVISED;
      });
      const broker = stub as unknown as { handOff(messages: BrokerMessage[], options: { mode: 'live' }): Promise<unknown>; counts(): Promise<BrokerCountDay[]> };
      await broker.handOff([{ id, kind: 'intent', tenantId: t, scopeId: s, type: 'provision-sibling', body: '{}', committedAt: new Date().toISOString() }], { mode: 'live' });
      await eventually(async () => expect(await broker.counts()).toContainEqual(expect.objectContaining({ receiver: 'live', outcome: 'delivered', n: 1 })));
      expect(asked).toEqual([s]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("ships a moved scope's events to the lake", async () => {
    const { t, s } = await moved();
    await invoke(hostOf(endEnv), t, s, 'facets/touch', { noteId: 'after-the-change' });
    const rows: unknown[] = [];
    const marked: string[] = [];
    const answer = await shipLakeFromScript(
      {
        ...endEnv,
        SUBSTRAT_OUTBOX_LAKE: { send: async (batch: unknown[]) => void rows.push(...batch) },
        SUBSTRAT_LAKE_SEALER: {
          seal: async (_t, _s, items) => ({ ok: true, seal: 'on', cells: items.map(() => null) }),
          markShipped: async (_t, _s, ids) => (marked.push(...ids), { ok: true, drained: ids.length }),
        },
      },
      { id: ulid(), tenantId: t, scopeId: s },
    );
    expect([answer, rows.length, marked.length]).toEqual(['shipping', 3, 3]);
  });

  it("pushes a moved scope's next event to a live page", async () => {
    const { t, s } = await moved();
    const end = hostOf(endEnv);
    const response = await end.liveReads.subscribe({
      tenantId: t,
      scopeId: s,
      principal: owner,
      request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
    });
    expect(response.status).toBe(101);
    const ws = response.webSocket!;
    const heard: string[] = [];
    ws.accept();
    ws.addEventListener('message', (event) => heard.push(String((event as MessageEvent).data)));
    await invoke(end, t, s, 'facets/touch', { noteId: 'seen-live' });
    await eventually(() => expect(heard.join()).toContain('seen-live'));
    ws.close();
  });

  it("runs a moved scope's due schedule, with nobody calling it", async () => {
    const p = e as unknown as PinEnv;
    const both = pinHost(p.PIN_OBJECT_SCOPE, p.PIN_SCOPE);
    const end = pinHost(p.PIN_SCOPE);
    const { t, s } = fresh();
    await both.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PIN_ROLES, ownerRoleKey: PIN_OWNER_ROLE });
    await both.moveScopeIntoFacetLocal(s);
    // The sweeper's host is over the supervisor class alone, as the script's is after the change.
    await (p.PIN_SWEEPER.get(p.PIN_SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo).noteScope(t, s);
    await end.runDueSchedules(DUE_MODULE_ID as never, t, s, { alarmRunsPurges: true, alarmRunsDue: true });
    await (await end.getScope(owner, t, s)).invoke('due/add', { id: 'r', at: new Date(Date.now() + 300).toISOString() });
    const facet = p.PIN_SCOPE.get(p.PIN_SCOPE.idFromName(s)) as unknown as { fixtureSql(q: string, a: unknown[]): Promise<{ fires: number }[]> };
    await eventually(async () => expect((await facet.fixtureSql(`SELECT fires FROM due_reminders WHERE id = 'r'`, []))[0]!.fires).toBe(1));
  });

  it("takes the control plane's signed call on a moved scope, and no unsigned one", async () => {
    const r = e as unknown as SignedRelayEnv & { SIGNED_MOVE_OBJECT_SCOPE: DurableObjectNamespace; SIGNED_MOVE_SCOPE: DurableObjectNamespace };
    const both = hostOf({ SCOPE: r.SIGNED_MOVE_OBJECT_SCOPE, SCOPE_SUPERVISED: r.SIGNED_MOVE_SCOPE } as { SCOPE: DurableObjectNamespace });
    const end = hostOf({ SCOPE: r.SIGNED_MOVE_SCOPE });
    const { t, s } = fresh();
    await hostOf({ SCOPE: r.SIGNED_MOVE_OBJECT_SCOPE }).provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await invoke(both, t, s, 'facets/touch', { noteId: 'a' });
    await both.moveScopeIntoFacetLocal(s);
    await expect(end.exportScopeLocal(s)).rejects.toThrow(FOR_NOW);
    const tables = await end.withPlatformProof(await signed(t, s, exportCall(s))).exportScopeLocal(s);
    expect(tables.find((x) => x.name === 'fixture_notes')?.rows).toHaveLength(1);
    // The reconcile the platform sends, its word that the scope exists included, needs no proof of its own.
    await end.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY, existing: true });
  });
});

describe('the rewind holds', () => {
  it('are read whole from the object form, before the class behind SCOPE changes', async () => {
    const scope = scopeId.parse(ulid());
    const holds = e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(SWITCH_HOLDS_NAME)) as unknown as {
      switchHoldToken(): Promise<number>;
      switchHoldClaim(scopeId: string, moduleIds: string[], claimId: string, token: number): Promise<void>;
    };
    expect(await objectOnly.switchHoldsLocal()).toEqual({ class: 'object', holds: [] });
    await holds.switchHoldClaim(scope, ['facets', 'vertical:sibling'], ulid(), await holds.switchHoldToken());
    const read = switchHolds.parse(await objectOnly.switchHoldsLocal());
    expect(read.holds.sort((a, b) => a.moduleId.localeCompare(b.moduleId))).toEqual([
      { scopeId: scope, moduleId: 'facets' },
      { scopeId: scope, moduleId: 'vertical:sibling' },
    ]);
    // The host of an app that runs both classes reads the same object.
    expect((await routed.switchHoldsLocal()).holds).toHaveLength(2);
    // Asked after the change, the other class has none of them, and says that it is the other class.
    expect(switchHolds.parse(await hostOf(endEnv).switchHoldsLocal())).toEqual({ class: 'supervised', holds: [] });
  });
});
