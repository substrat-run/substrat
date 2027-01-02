import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { brokerName, ulid } from '@substrat-run/kernel';
import {
  BROKER_COUNTS_KEPT,
  BROKER_MOVE_MOST,
  BROKER_MOVE_USUAL,
  brokerMoveAudit,
  brokerMoveStep,
  platformActorId,
  scopeId,
  tenantId,
  type BrokerCountRef,
  type BrokerErasureRef,
  type BrokerMoveCall,
  type BrokerMoveStanding,
  type BrokerMoveView,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { BROKER_MOVE_HOLD_MS, BROKER_MOVE_LAST_MOMENT_MS, BROKER_SCRIPT_HOLD_MS, BROKER_SHUT_HOLD_MS, brokerMoveHolder, brokerScriptHoldKey, brokerShutHolder, brokerShutLockKey } from '../src/broker-script-hold.js';

/**
 * Track B, step B (broker RFC §6.2, #3466): staff's calls on where a delivery broker lives, over the pure host and
 * a broker that keeps the real one's rules (adapter-cloudflare's own door suite holds those). What is held here is
 * the platform's half: the hold on the script, the rows, the erasures, and what is believed of a lost answer.
 */
const DAY = 86_400_000;
/** The fake broker's facet always holds two messages it took since. */
const ACCEPTED = { losesTaken: 2 };
const START = Date.parse('2027-01-10T10:00:00.000Z');

/** A broker in two forms, with a facet whose own rows a recovery may take back or not. */
class FakeBroker {
  state: BrokerMoveStanding = { form: 'object', moving: null, last: null, shut: null };
  calls: BrokerMoveCall[] = [];
  counters = [{ name: 'broker_deliveries', seq: 41 }];
  erased: BrokerErasureRef[] = [];
  scopes: { tenantId: string; scopeId: string }[] = [];
  /** None: a broker built before it said them. */
  counts: BrokerCountRef[] | undefined;
  /** Per call, once: throws before the broker takes it, or after. */
  lose: Partial<Record<BrokerMoveCall['do'], 'before' | 'after'>> = {};
  onRecovery: (() => void) | undefined;
  /** It shuts, and then refuses. */
  shutRefuses = false;
  meanwhile: ((call: BrokerMoveCall) => Promise<void>) | undefined;
  readonly #refuse = (why: string) => new ControlPlaneError(409, `broker move refused: ${why}`);

  asFacet(): this {
    this.state = { form: 'facet', moving: null, shut: null, last: { to: 'facet', result: 'moved', why: null, rows: 3, bytes: 90, attempts: 1, askedAt: 1, endedAt: 2, stoppedMs: 1, point: { bookmark: 'before-the-switch', deadline: 1, switchedAt: Date.now() } } };
    return this;
  }
  brokerMove = async (_t: string, call: BrokerMoveCall): Promise<{ answer: unknown }> => {
    const lost = this.lose[call.do];
    delete this.lose[call.do];
    if (lost === 'before') throw new ControlPlaneError(502, 'the connection was lost');
    await this.meanwhile?.(call);
    if (call.do !== 'state') this.calls.push(call);
    const answer = this.#take(call);
    if (lost === 'after') throw new ControlPlaneError(502, 'the connection was lost');
    return { answer: structuredClone(answer) ?? null };
  };
  #take(call: BrokerMoveCall): unknown {
    const { state } = this;
    const shutFacet = state.shut !== null && state.form === 'facet';
    switch (call.do) {
      case 'state': return state;
      case 'scopes': return this.scopes;
      case 'ask':
        if (state.form === call.to) throw this.#refuse('this broker already runs as that');
        return (this.state = { ...state, moving: { to: call.to, deadline: call.lastMoment, attempts: 0 } });
      case 'shut':
        if (state.form !== 'facet') throw this.#refuse('this broker is not a facet');
        this.state = { ...state, shut: state.shut ?? { why: 'it is being put back', since: Date.now(), next: 'put back, or cancel' } };
        if (this.shutRefuses) throw this.#refuse('the facet did not answer; it stays shut');
        return { since: this.state.shut!.since, bookmark: 'before-the-switch', undo: 'as-shut', counters: this.counters, erased: this.erased, taken: ['m1', 'm2'], ...(this.counts ? { counts: this.counts } : {}) };
      case 'put-back':
        if (!shutFacet) throw this.#refuse('this broker is not shut to be put back');
        if (call.since !== state.shut!.since) throw this.#refuse('it answered and was shut again since');
        this.state = { form: 'object', moving: null, last: null, shut: { why: 'a move into the facet stopped at its switch', since: Date.now(), next: 'open again' } };
        this.onRecovery?.();
        return undefined;
      case 'undo':
        if (!state.shut || state.form !== 'object') throw this.#refuse('this broker was not put back');
        this.asFacet().state = { ...this.state, shut: { why: 'it is being put back', since: Date.now(), next: 'put back, or cancel' } };
        this.onRecovery?.();
        return undefined;
      case 'cancel':
        if (!shutFacet) throw this.#refuse('this broker is not shut to be put back');
        this.state = { ...state, shut: null };
        return undefined;
      case 'open':
        if (!state.shut || state.form !== 'object') throw this.#refuse('this broker is not shut');
        this.state = { form: 'object', moving: null, last: null, shut: null };
        return undefined;
    }
  }
  /** What it was asked for since, the state's reads left out. */
  done = () => this.calls.map((c) => c.do);
}

describe('/tenants/:tenantId/scopes/:scopeId/broker/move (#3466)', () => {
  const staff = platformActorId.parse(ulid());
  const SECRET = 'test-tenant-token-secret';
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let appOff: ReturnType<typeof createControlPlaneApi>;
  const brokers = new Map<string, FakeBroker>();

  interface World { t: TenantId; s: ScopeId; slug: string; ref: string; broker: FakeBroker }
  /** One app of a tenant that is there, with its serving script and the version on it. */
  const appOf = async (t: TenantId, name: string, recorded = true) => {
    const tenant = `t-${t.toLowerCase()}`;
    const [slug, ref] = [`${tenant}/${name}`, `${tenant}--${name}`];
    await host.admin.registerVertical(staff, { slug, name, source: 'cli', ownerTenant: t });
    const id = ulid();
    const manifest = {
      version: '1.0.0', entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], bindings: [],
      digests: { manifest: 'm', permission: 'p', migration: 'g' }, ...(recorded ? { platformBrokerFacet: true } : {}),
    };
    await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${ref}-1`, manifestJson: JSON.stringify(manifest) });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    await host.admin.setVerticalServing(staff, slug, { ref, versionId: id, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    return { slug, ref, versionId: id };
  };
  /** One app of one tenant, its instance on the serving script. */
  const world = async (recorded = true): Promise<World> => {
    const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
    const { slug, ref } = await appOf(t, 'shop', recorded);
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, t, s);
    await host.admin.setScopeServingRef(staff, t, s, ref);
    const broker = new FakeBroker();
    broker.scopes = [{ tenantId: t, scopeId: s }];
    brokers.set(ref, broker);
    return { t, s, slug, ref, broker };
  };
  /** The instance moved to another app of its tenant, as a rebind does: `off` its script, with the copy that leaves, or not. */
  const leavesTheApp = async (w: World, s: ScopeId, off: boolean) => {
    const to = await appOf(w.t, 'office');
    if (off) await host.admin.recordScopeScriptCopy(staff, w.t, s, w.ref, ulid(), { role: 'source' });
    await host.admin.bindScopeVersion(staff, w.t, s, to.versionId, off ? { servingRef: to.ref } : {});
    expect(await host.admin.getScopeRecord(staff, w.t, s)).toMatchObject({ vertical: to.slug, servingRef: off ? to.ref : w.ref });
    brokers.set(to.ref, new FakeBroker());
  };
  const path = (w: World, step = '') => `/tenants/${w.t}/scopes/${w.s}/broker/move${step}`;
  const read = async (w: World) => {
    const res = await app.request(path(w), { headers: asStaff });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as BrokerMoveView;
  };
  const post = (w: World, step: string, body: unknown = {}, on = app) => on.request(path(w, step), { method: 'POST', headers: asStaff, body: JSON.stringify(body) });
  const ok = async (w: World, step: string, body?: unknown) => {
    const res = await post(w, step, body);
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as BrokerMoveView;
  };
  const refused = async (w: World, step: string, why: RegExp, body?: unknown, on = app) => {
    const res = await post(w, step, body, on);
    expect([res.status, await res.text()]).toEqual([409, expect.stringMatching(why)]);
  };
  const rows = async (w: World) =>
    (await host.admin.auditLog(staff, { tenantId: w.t, action: 'moveDeliveryBroker' })).map((r) => brokerMoveAudit.parse({ tenantId: r.tenantId, scopeId: r.scopeId, ...(r.after as object) }));
  const steps = async (w: World) => (await rows(w)).map((r) => `${r.step} ${r.outcome}`);
  /** What an upload meets on the script now. */
  const free = async (w: World) => {
    const held = { driver: brokerScriptHoldKey(w.ref), holder: ulid() };
    const got = await host.admin.holdStoreDriver(staff, { ...held, mode: 'shared', ttlMs: 60_000 });
    if (got) await host.admin.releaseStoreDriverHold(staff, held);
    return got;
  };
  const issueOf = async (w: World) => (await host.admin.listIssues(staff, { operation: 'broker.shut' })).find((i) => i.stage === `${brokerName(w.t, w.slug)} on ${w.ref}`);
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  /** Shut, and put back: an object with its old rows, answering nobody. */
  const putBack = async (w: World) => {
    w.broker.asFacet();
    await ok(w, '/shut');
    return ok(w, '/put-back', ACCEPTED);
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cp-broker-move-'));
    host = new SqliteScopeHost({ dir });
    const shared = {
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
      resolveVerticalRef: async (ref: string) => brokers.get(ref) as unknown as VerticalClient | undefined,
      brokerPeerCalls: () => true,
      brokerMoveAskAgainMs: 1,
    };
    app = createControlPlaneApi({ ...shared, brokerMoves: true });
    appOff = createControlPlaneApi(shared);
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  describe('a move', () => {
    it('is asked for under a hold no upload gets past, with its last moment well inside it, and written down twice', async () => {
      const w = await world();
      const moving = await ok(w, '', { to: 'facet' });
      expect(moving).toMatchObject({ form: 'object', moving: { to: 'facet' }, held: 'move' });
      expect(w.broker.calls).toEqual([{ do: 'ask', to: 'facet', peerCalls: true, limit: BROKER_MOVE_USUAL, lastMoment: START + BROKER_MOVE_LAST_MOMENT_MS }]);
      expect(await rows(w)).toEqual([
        expect.objectContaining({ step: 'move', outcome: 'asked', to: 'facet', limit: BROKER_MOVE_USUAL, script: w.ref, app: w.slug }),
        expect.objectContaining({ step: 'move', outcome: 'done' }),
      ]);
      expect(await free(w)).toBe(false);

      // The broker's own word that nothing moves ends the hold.
      w.broker.asFacet();
      expect(await read(w)).toMatchObject({ form: 'facet', moving: null, held: 'no', recoveryPoint: true, last: { result: 'moved' } });
      expect(await free(w)).toBe(true);
      vi.setSystemTime(START + 30 * 86_400_000);
      expect((await read(w)).recoveryPoint).toBe(false);
    });

    it('keeps its hold where no answer came, until a read after its last moment says nothing moves', async () => {
      const w = await world();
      w.broker.lose.ask = 'before';
      expect((await post(w, '', { to: 'facet' })).status).toBe(502);
      expect(await steps(w)).toEqual(['move asked', 'move unanswered']);
      expect(await read(w)).toMatchObject({ moving: null, held: 'move' });
      expect(await free(w)).toBe(false);
      later(BROKER_MOVE_LAST_MOMENT_MS + 1);
      expect(await read(w)).toMatchObject({ held: 'no' });
      expect(await free(w)).toBe(true);
    });

    it('lets go at once where the broker refused it, and by itself where nobody reads', async () => {
      const w = await world();
      await refused(w, '', /already runs as that/, { to: 'object' });
      expect([await steps(w), await free(w)]).toEqual([['move asked', 'move refused'], true]);
      await ok(w, '', { to: 'facet' });
      later(BROKER_MOVE_HOLD_MS - 1);
      expect(await free(w)).toBe(false);
      later(1);
      expect(await free(w)).toBe(true);
    });

    it('is refused beside an upload, with nothing asked of the broker and nothing written', async () => {
      const w = await world();
      await host.admin.holdStoreDriver(staff, { driver: brokerScriptHoldKey(w.ref), holder: ulid(), mode: 'shared', ttlMs: 60_000 });
      await refused(w, '', /is being uploaded or deleted/, { to: 'facet' });
      expect([w.broker.calls, await steps(w)]).toEqual([[], []]);
    });

    it.each([
      ['no direction', {}],
      ['one limit of the two', { to: 'facet', limit: { rows: 10 } }],
      ['more rows than the most', { to: 'facet', limit: { rows: BROKER_MOVE_MOST.rows + 1, bytes: 1 } }],
      ['more bytes than the most', { to: 'facet', limit: { rows: 1, bytes: BROKER_MOVE_MOST.bytes + 1 } }],
      ['a last moment of its own', { to: 'facet', lastMoment: 1 }],
    ])('is not one with %s', async (_what, body) => {
      const w = await world();
      expect((await post(w, '', body)).status).toBe(400);
      expect(w.broker.calls).toEqual([]);
    });

    it('begins nowhere the switch is off, no instance runs, or the version was pushed without both forms', async () => {
      const w = await world();
      await refused(w, '', /not switched on here/, { to: 'facet' }, appOff);
      w.broker.asFacet();
      await refused(w, '/shut', /not switched on here/, {}, appOff);
      await refused(await world(false), '', /not pushed with a delivery broker that has both forms/, { to: 'facet' });
      await host.admin.suspendScope(staff, w.t, w.s);
      await refused(w, '', /no active instance/, { to: 'object' });
      expect(w.broker.calls).toEqual([]);
    });

    it.each(['object', 'facet'] as const)('has no step that asks anything of a broker in the %s form where the switch is off', async (form) => {
      const w = await world();
      if (form === 'facet') w.broker.asFacet();
      const before = structuredClone(w.broker.state);
      const answers: Record<string, number> = {};
      for (const [step, body] of [['', { to: form === 'facet' ? 'object' : 'facet' }], ...brokerMoveStep.options.map((s) => [`/${s}`, {}] as const)] as const) {
        answers[step] = (await post(w, step, body, appOff)).status;
      }
      // An open broker is answered as it stands to the two calls that open one.
      expect(answers).toEqual({ '': 409, '/shut': 409, '/put-back': 409, '/undo': 409, '/open': 200, '/cancel': 200 });
      expect([w.broker.calls, w.broker.state, await rows(w), await free(w)]).toEqual([[], before, [], true]);
    });

    it("is staff's alone, the read too", async () => {
      const w = await world();
      const asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: w.t }), 'content-type': 'application/json' };
      for (const [method, step] of [['GET', ''], ['POST', ''], ['POST', '/shut']] as const) {
        const res = await app.request(path(w, step), { method, headers: asTenant, ...(method === 'POST' ? { body: '{"to":"facet"}' } : {}) });
        expect(res.status).toBe(403);
      }
      expect(w.broker.calls).toEqual([]);
    });
  });

  describe('a broker put back', () => {
    it('is shut, put back and opened, with every erasure run first and the numbering of the facet', async () => {
      const w = await world();
      w.broker.asFacet();
      // One the directory knows, one owed, one owed at a dependent app, and one only the facet knows.
      const [done, owed, dependent, alone] = [ulid(), ulid(), ulid(), ulid()];
      await host.admin.shredSubject(staff, w.t, w.s, done);
      await host.admin.holdOwedErasure!(staff, w.t, w.s, owed, null);
      await host.admin.holdDependentErasures!(staff, w.t, dependent, [{ vertical: w.slug, scopeId: w.s }]);
      w.broker.erased = [done, alone].map((subjectId) => ({ tenantId: w.t, scopeId: w.s, subjectId, at: '2027-01-01T00:00:00.000Z' }));

      const shut = await ok(w, '/shut');
      expect(shut).toMatchObject({ form: 'facet', held: 'shut', shut: { next: 'put back, or cancel' }, read: { erased: 2, missingInDirectory: 1, taken: 2 } });
      expect(shut.notes.join(' ')).toMatch(/not shown on TEST/);
      const row = (await rows(w)).at(-1)!;
      expect(row).toMatchObject({ step: 'shut', outcome: 'done', report: { bookmark: 'before-the-switch', undo: 'as-shut', erased: 2, taken: 2, takenIds: ['m1', 'm2'] } });
      expect(row.report!.missing.map((e) => e.subjectId)).toEqual([alone]);
      expect(JSON.stringify(row)).not.toContain(done);
      expect(await free(w)).toBe(false);
      expect(await issueOf(w)).toMatchObject({ status: 'new', lastMessage: expect.stringContaining(new Date(START + BROKER_SHUT_HOLD_MS).toISOString()) });

      expect(await ok(w, '/put-back', ACCEPTED)).toMatchObject({ form: 'object', held: 'shut', shut: { next: 'open again' } });
      expect(await ok(w, '/open')).toMatchObject({ form: 'object', held: 'no', shut: null, read: null });
      const open = w.broker.calls.at(-1) as Extract<BrokerMoveCall, { do: 'open' }>;
      expect(open.erasures.map((e) => e.subjectId).sort()).toEqual([done, owed, dependent, alone].sort());
      expect(open.counters).toEqual(w.broker.counters);
      expect(await free(w)).toBe(true);
      expect(await issueOf(w)).toMatchObject({ status: 'resolved', count: 1 });
    });

    it('is put back only by a call that says how many messages it loses, and the row keeps that it did', async () => {
      const w = await world();
      w.broker.asFacet();
      await ok(w, '/shut');
      for (const body of [{}, { losesTaken: 1 }, { ...ACCEPTED, more: 1 }]) {
        await refused(w, '/put-back', /restores none of the messages it took since the move, 2 by what 'shut' read/, body);
      }
      // Asked of nobody and written nowhere, so the way out that loses nothing is open.
      expect(w.broker.done()).toEqual(['shut']);
      expect(await steps(w)).toEqual(['shut asked', 'shut done']);
      await ok(w, '/put-back', ACCEPTED);
      expect((await rows(w)).find((r) => r.step === 'put-back' && r.outcome === 'asked')).toMatchObject({ accepted: ACCEPTED });
    });

    it('is not put back where it was opened and shut again after its loss was accepted', async () => {
      const w = await world();
      w.broker.asFacet();
      await ok(w, '/shut');
      w.broker.meanwhile = async (call) => {
        if (call.do !== 'put-back') return;
        w.broker.meanwhile = undefined;
        w.broker.state = { ...w.broker.state, shut: { ...w.broker.state.shut!, since: Date.now() + 1 } };
      };
      await refused(w, '/put-back', /shut again since/, ACCEPTED);
      expect(w.broker.state.form).toBe('facet');
    });

    it('keeps what shut read where a move is asked of it, though nothing more can be written', async () => {
      const w = await world();
      await putBack(w);
      const record = vi.spyOn(host.admin, 'recordBrokerMove' as never);
      const before = await steps(w);
      await refused(w, '', /is shut: 'open' it/, { to: 'facet' });
      expect(record).not.toHaveBeenCalled();
      record.mockRestore();
      expect(await steps(w)).toEqual(before);
      expect(await ok(w, '/open')).toMatchObject({ shut: null });
      expect(w.broker.calls.at(-1)).toMatchObject({ do: 'open', counters: w.broker.counters });
    });

    it('is still held after thirty days where it was shut by a call that then refused', async () => {
      const w = await world();
      w.broker.asFacet().shutRefuses = true;
      await refused(w, '/shut', /it stays shut/);
      expect(await steps(w)).toEqual(['shut asked', 'shut unanswered']);
      expect(await read(w)).toMatchObject({ held: 'shut', read: null });
      later(BROKER_SHUT_HOLD_MS + 1);
      expect(await free(w)).toBe(true);
      expect(await read(w)).toMatchObject({ held: 'shut' });
      expect(await free(w)).toBe(false);
    });

    it('goes on with the higher daily counts of all that shut read, and says what it cannot carry', async () => {
      const day = (scope: string, n: number, shipped: number, on = '2027-01-10'): BrokerCountRef =>
        ({ day: on, tenantId: 'x', scopeId: scope, channel: 'event', receiver: '', outcome: 'received', n, shipped });
      const opened = (w: World) => w.broker.calls.at(-1) as Extract<BrokerMoveCall, { do: 'open' }>;
      const w = await world();
      w.broker.asFacet().counts = [day('a', 5, 3), day('b', 1, 1)];
      await ok(w, '/shut');
      w.broker.counts = [day('a', 4, 4)];
      expect((await ok(w, '/shut')).notes.join(' ')).not.toMatch(/daily counts/);
      await ok(w, '/put-back', ACCEPTED);
      await ok(w, '/open');
      expect(opened(w).counts).toEqual([day('a', 5, 4), day('b', 1, 1)]);

      // An older broker is given no word it would refuse.
      const old = await world();
      expect((await putBack(old)).notes.join(' ')).toMatch(/The daily counts since the move are not carried over/);
      await ok(old, '/open');
      expect(opened(old)).not.toHaveProperty('counts');

      const many = await world();
      many.broker.counts = [day('old', 1, 1, '2027-01-08'), ...Array.from({ length: BROKER_COUNTS_KEPT }, (_, i) => day(`s${i}`, 1, 1))];
      expect((await putBack(many)).notes.join(' ')).toMatch(/1 of the daily counts since the move are not carried over/);
      await ok(many, '/open');
      expect(opened(many).counts).toHaveLength(BROKER_COUNTS_KEPT);
      expect(opened(many).counts!.some((c) => c.scopeId === 'old')).toBe(false);
    });

    it('is a facet again after cancel, as if nothing was asked', async () => {
      const w = await world();
      w.broker.asFacet();
      await ok(w, '/shut');
      expect(await ok(w, '/cancel')).toMatchObject({ form: 'facet', shut: null, held: 'no' });
      expect(w.broker.calls.at(-1)).toEqual({ do: 'cancel', erasures: [] });
      expect(await free(w)).toBe(true);
      // What was read then is no longer true of it. Nor where nobody knows whether a cancel was taken.
      await refused(w, '/put-back', /ask 'shut' first/);
      await ok(w, '/shut');
      w.broker.lose.cancel = 'before';
      expect(await ok(w, '/cancel')).toMatchObject({ shut: { next: 'put back, or cancel' }, held: 'shut', read: null });
      await refused(w, '/put-back', /ask 'shut' first/);
      expect(await ok(w, '/cancel')).toMatchObject({ form: 'facet', shut: null, held: 'no' });
      expect(w.broker.done()).toEqual(['shut', 'cancel', 'shut', 'cancel']);
    });

    it('is not put back on a shut whose row is not whole', async () => {
      const w = await world();
      w.broker.asFacet();
      w.broker.lose.shut = 'after';
      expect((await post(w, '/shut')).status).toBe(502);
      expect(await steps(w)).toEqual(['shut asked', 'shut unanswered']);
      expect(await read(w)).toMatchObject({ held: 'shut', shut: { next: 'put back, or cancel' }, read: null });
      await refused(w, '/put-back', /ask 'shut' first/);
      expect(w.broker.done()).toEqual(['shut']);
      // It was begun, so the switch no longer decides.
      expect((await post(w, '/shut', {}, appOff)).status).toBe(200);
      expect(await ok(w, '/put-back', ACCEPTED)).toMatchObject({ form: 'object' });
    });

    it('stays shut where an erasure cannot be read, or what shut read is gone, and opens after an ordinary stop without either', async () => {
      const w = await world();
      await putBack(w);
      const list = vi.spyOn(host.admin, 'listShreddedSubjects').mockRejectedValueOnce(new Error('the directory did not answer'));
      expect((await post(w, '/open')).status).toBe(500);
      list.mockRestore();
      const log = vi.spyOn(host.admin, 'auditLog').mockResolvedValue([]);
      await refused(w, '/open', /not in the admin log, or .* It stays shut/);
      log.mockRestore();
      expect(w.broker.done()).not.toContain('open');
      const pages = vi.spyOn(host.admin, 'listShreddedSubjects').mockImplementation(async (_a, _t, _s, cursor) => (cursor ? { subjects: ['second'], nextCursor: null } : { subjects: ['first'], nextCursor: 'first' }));
      expect((await ok(w, '/open')).shut).toBeNull();
      pages.mockRestore();
      expect(w.broker.calls.at(-1)).toMatchObject({ erasures: [{ subjectId: 'first' }, { subjectId: 'second' }] });

      // Nobody asked for this one: no hold and no row.
      const crashed = await world();
      crashed.broker.state = { form: 'object', moving: null, last: null, shut: { why: 'a move into the facet stopped at its switch', since: START, next: 'open again' } };
      expect((await read(crashed)).notes.join(' ')).toMatch(/probably a stop in the middle of a move/);
      expect(await issueOf(crashed)).toMatchObject({ status: 'new' });
      const gone = ulid();
      await host.admin.shredSubject(staff, crashed.t, crashed.s, gone);
      expect(await ok(crashed, '/open')).toMatchObject({ shut: null, held: 'no' });
      expect(crashed.broker.calls.at(-1)).toMatchObject({ do: 'open', counters: [], erasures: [{ subjectId: gone }] });
      expect(await issueOf(crashed)).toMatchObject({ status: 'resolved' });

      // The same without a hold, where the log says it was asked to go back.
      const half = await world();
      half.broker.state = { ...crashed.broker.state, shut: { why: 'a move into the facet stopped at its switch', since: START, next: 'open again' } };
      const call = { tenantId: half.t, scopeId: half.s, app: half.slug, script: half.ref, call: ulid(), step: 'put-back' as const };
      await host.admin.recordBrokerMove!(staff, { ...call, outcome: 'asked' });
      await refused(half, '/open', /not in the admin log, or .* It stays shut/);
      // Found open as a facet, it cannot be compared, and is not stopped for it.
      half.broker.asFacet();
      const res = await app.request(path(half), { headers: asStaff });
      expect([res.status, await res.text(), half.broker.done()]).toEqual([409, expect.stringMatching(/Nothing was asked/), []]);
      // Shut, as that says, reads it anew, and cancel runs every erasure in it before it answers.
      const erased = ulid();
      await host.admin.shredSubject(staff, half.t, half.s, erased);
      expect(await ok(half, '/shut')).toMatchObject({ shut: { next: 'put back, or cancel' }, held: 'shut' });
      expect(await ok(half, '/cancel')).toMatchObject({ form: 'facet', shut: null, held: 'no' });
      expect(half.broker.calls.at(-1)).toMatchObject({ do: 'cancel', erasures: [{ subjectId: erased }] });
      expect(await free(half)).toBe(true);
    });

    it('opens on cancel whatever failed inside shut', async () => {
      const w = await world();
      w.broker.asFacet().erased = [{ tenantId: w.t, scopeId: w.s, subjectId: ulid(), at: '2027-01-01T00:00:00.000Z' }];
      const list = vi.spyOn(host.admin, 'listShreddedSubjects').mockRejectedValueOnce(new Error('the directory did not answer'));
      expect((await post(w, '/shut')).status).toBe(500);
      list.mockRestore();
      expect(await read(w)).toMatchObject({ held: 'shut', shut: { next: 'put back, or cancel' }, read: null });
      expect(await ok(w, '/cancel')).toMatchObject({ form: 'facet', shut: null, held: 'no' });
      expect(w.broker.done()).toEqual(['shut', 'cancel']);
    });

    it.each([['and its script', true], ['but not its script', false]])('is put back and opened where an instance has left the app since, %s', async (_what, off) => {
      const w = await world();
      const moved = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: w.t, scopeId: moved, vertical: w.slug });
      await host.admin.activateScope(staff, w.t, moved);
      await host.admin.setScopeServingRef(staff, w.t, moved, w.ref);
      const [known, alone] = [ulid(), ulid()];
      await host.admin.shredSubject(staff, w.t, moved, known);
      await leavesTheApp(w, moved, off);
      w.broker.asFacet().scopes = [w.s, moved].map((s) => ({ tenantId: w.t, scopeId: s }));
      w.broker.erased = [{ tenantId: w.t, scopeId: moved, subjectId: alone, at: '2027-01-01T00:00:00.000Z' }];
      expect(await ok(w, '/shut')).toMatchObject({ read: { erased: 1, missingInDirectory: 1 } });
      await ok(w, '/put-back', ACCEPTED);
      expect(await ok(w, '/open')).toMatchObject({ form: 'object', shut: null, held: 'no' });
      const open = w.broker.calls.at(-1) as Extract<BrokerMoveCall, { do: 'open' }>;
      expect(open.erasures.map((e) => e.subjectId).sort()).toEqual([known, alone].sort());
    });

    it("asks the directory about this app's instances only, whatever the deployment names", async () => {
      const [w, other] = [await world(), await world()];
      await putBack(w);
      const neighbour = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: w.t, scopeId: neighbour, vertical: 'acme/other' });
      for (const named of [{ tenantId: other.t, scopeId: other.s }, { tenantId: w.t, scopeId: neighbour }]) {
        w.broker.scopes = [named];
        const res = await post(w, '/open');
        expect([res.status, await res.text()]).toEqual([502, expect.stringMatching(/not this app's/)]);
      }
      expect(await (await post(w, '/open')).text()).toContain(neighbour);
      expect(w.broker.done()).not.toContain('open');
    });

    describe('found open as a facet after put-back', () => {
      const cameBack = (w: World) => {
        w.broker.onRecovery = () => void w.broker.asFacet();
      };
      it('is shut again, and answers only after every erasure ran in it', async () => {
        const w = await world();
        w.broker.asFacet();
        const gone = ulid();
        await host.admin.shredSubject(staff, w.t, w.s, gone);
        await ok(w, '/shut');
        cameBack(w);
        expect(await ok(w, '/put-back', ACCEPTED)).toMatchObject({ form: 'facet', shut: null, held: 'no' });
        expect(w.broker.done()).toEqual(['shut', 'put-back', 'shut', 'cancel']);
        expect(w.broker.calls.at(-1)).toMatchObject({ erasures: [{ subjectId: gone }] });
        expect((await steps(w)).slice(-4)).toEqual(['shut asked', 'shut done', 'cancel asked', 'cancel done']);
      });

      it('says in the log that nobody knows whether it was shut again, and a read finishes it', async () => {
        const w = await world();
        w.broker.asFacet();
        await ok(w, '/shut');
        w.broker.onRecovery = () => (void w.broker.asFacet(), void (w.broker.lose.shut = 'before'));
        await post(w, '/put-back', ACCEPTED);
        expect(await steps(w)).toContain('shut unanswered');
        expect(await read(w)).toMatchObject({ form: 'facet', shut: null, held: 'no' });
        expect(w.broker.done()).toEqual(['shut', 'put-back', 'shut', 'cancel']);
      });

      it('is told of as what staff shut, also where the hold had run out', async () => {
        const w = await world();
        await putBack(w);
        await host.admin.setIssueStatus(staff, (await issueOf(w))!.fingerprint, 'resolved');
        w.broker.asFacet();
        later(30 * DAY + 1);
        w.broker.counters = [];
        expect((await app.request(path(w), { headers: asStaff })).status).toBe(409);
        expect(await issueOf(w)).toMatchObject({ status: 'regressed', lastMessage: expect.stringMatching(/Every upload to the script/) });
      });

      it.each<[string, (b: FakeBroker) => void]>([
        ['a lower number', (b) => void (b.counters = [{ name: 'broker_deliveries', seq: 40 }])],
        ['fewer erased people', (b) => void (b.erased = b.erased.slice(1))],
        ['another person than the one only it knew', (b) => void (b.erased = [b.erased[0]!, b.erased[0]!])],
      ])('stays shut with %s, however often it is asked', async (_what, older) => {
        const w = await world();
        const [known, alone] = [ulid(), ulid()];
        await host.admin.shredSubject(staff, w.t, w.s, known);
        w.broker.erased = [known, alone].map((subjectId) => ({ tenantId: w.t, scopeId: w.s, subjectId, at: '2027-01-01T00:00:00.000Z' }));
        w.broker.asFacet();
        await ok(w, '/shut');
        w.broker.onRecovery = () => (older(w.broker), void w.broker.asFacet());
        await refused(w, '/put-back', /own rows went back too/, ACCEPTED);
        await refused(w, '/cancel', /own rows went back too/);
        // Asked again, `shut` reads the older rows, and what it read first still counts.
        await ok(w, '/shut');
        await refused(w, '/cancel', /own rows went back too/);
        expect(w.broker.done()).not.toContain('cancel');
        expect(await read(w)).toMatchObject({ form: 'facet', held: 'shut' });
        expect(await issueOf(w)).toMatchObject({ status: 'new' });
        // The way that is left.
        w.broker.onRecovery = undefined;
        await ok(w, '/put-back', ACCEPTED);
        expect(await ok(w, '/open')).toMatchObject({ form: 'object', shut: null, held: 'no' });
      });
    });

    describe('after a cancel whose answer was lost, where it was asked to go back before', () => {
      /** One read compares and says so in the log; the next asks nothing but the state. */
      const settles = async (w: World) => {
        expect(await read(w)).toMatchObject({ form: 'facet', shut: null, held: 'no' });
        expect((await steps(w)).at(-1)).toBe('cancel done');
        const asked = w.broker.done();
        expect(await read(w)).toMatchObject({ form: 'facet', shut: null, held: 'no' });
        expect(w.broker.done()).toEqual(asked);
      };
      it('is open after undo, and stays open on a read', async () => {
        const w = await world();
        await putBack(w);
        await ok(w, '/undo');
        w.broker.lose.cancel = 'after';
        expect(await ok(w, '/cancel')).toMatchObject({ form: 'facet', shut: null, held: 'no' });
        await settles(w);
      });

      it('is open where put-back found a facet, and stays open on a read', async () => {
        const w = await world();
        w.broker.asFacet();
        await ok(w, '/shut');
        w.broker.onRecovery = () => void w.broker.asFacet();
        w.broker.lose.cancel = 'after';
        expect(await ok(w, '/put-back', ACCEPTED)).toMatchObject({ form: 'facet', shut: null });
        await settles(w);
      });

      it('is still compared with what was read first, where shut was asked again since', async () => {
        const w = await world();
        await putBack(w);
        await ok(w, '/undo');
        w.broker.lose.cancel = 'before';
        await post(w, '/cancel');
        w.broker.counters = [{ name: 'broker_deliveries', seq: 40 }];
        await ok(w, '/shut');
        await refused(w, '/cancel', /broker_deliveries counts 40, not 41/);
      });
    });

    it('is never asked to cancel as an object, so a lost answer closes no way', async () => {
      const w = await world();
      await putBack(w);
      w.broker.lose.cancel = 'before';
      await refused(w, '/cancel', /is an object now: 'open' opens it/);
      expect(w.broker.done()).toEqual(['shut', 'put-back']);
      expect(await ok(w, '/open')).toMatchObject({ shut: null, held: 'no' });
    });

    it('goes back to where shut left it on undo, and answers only once compared', async () => {
      const w = await world();
      await putBack(w);
      expect(await ok(w, '/undo')).toMatchObject({ form: 'facet', shut: { next: 'put back, or cancel' } });
      expect(w.broker.calls.at(-1)).toEqual({ do: 'undo', bookmark: 'as-shut' });
      w.broker.counters = [];
      await refused(w, '/cancel', /broker_deliveries counts 0, not 41/);
    });
  });

  describe('the hold of a broker that is shut', () => {
    it('stands for thirty days from the last read, is no hold a move uses, and ends with the opening', async () => {
      const w = await world();
      expect(BROKER_SHUT_HOLD_MS).toBe(30 * DAY);
      const holder = brokerShutHolder(brokerName(w.t, w.slug));
      expect(holder.startsWith(brokerMoveHolder(''))).toBe(false);
      w.broker.asFacet();
      await ok(w, '/shut');
      // Another team's broker on the same script, open and answering.
      const other = { ...w, t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), broker: new FakeBroker() };
      await host.admin.createTenant(staff, { id: other.t, slug: `t-${other.t.toLowerCase()}`, name: 'Acme' });
      await host.provisionScope(staff, { tenantId: other.t, scopeId: other.s, vertical: w.slug });
      await host.admin.activateScope(staff, other.t, other.s);
      await host.admin.setScopeServingRef(staff, other.t, other.s, w.ref);
      brokers.set(w.ref, other.broker);
      await refused(other, '', /another broker on it is being moved or put back/, { to: 'facet' });
      expect(other.broker.calls).toEqual([]);
      brokers.set(w.ref, w.broker);
      later(29 * DAY);
      await read(w);
      later(29 * DAY);
      expect(await free(w)).toBe(false);
      later(DAY);
      expect(await free(w)).toBe(true);
      // Run out unread: the next call that needs it takes it again.
      await ok(w, '/put-back', ACCEPTED);
      expect(await free(w)).toBe(false);
      later(30 * DAY);
      const during: boolean[] = [];
      w.broker.meanwhile = async (call) => void (call.do === 'open' && during.push(await free(w)));
      await ok(w, '/open');
      expect([during, await free(w)]).toEqual([[false], true]);
    });

    it('is taken again by the first read after it ran out, where nobody else has the script', async () => {
      const w = await world();
      await putBack(w);
      later(30 * DAY + 1);
      const upload = { driver: brokerScriptHoldKey(w.ref), holder: ulid() };
      await host.admin.holdStoreDriver(staff, { ...upload, mode: 'shared', ttlMs: 60_000 });
      expect(await read(w)).toMatchObject({ held: 'no', notes: expect.arrayContaining([expect.stringMatching(/Another call has the script/)]) });
      await host.admin.releaseStoreDriverHold(staff, upload);
      expect(await read(w)).toMatchObject({ held: 'shut' });
      expect(await free(w)).toBe(false);
      // One nobody asked to shut has none to take.
      const stopped = await world();
      stopped.broker.state = { ...stopped.broker.state, shut: { why: 'a move into the facet stopped at its switch', since: Date.now(), next: 'open again' } };
      expect([(await read(stopped)).held, await free(stopped)]).toEqual(['no', true]);
    });

    it.each(['before the read renews it', 'as the read lets go of it'])('is not dropped by a read that began before the shut: %s', async (when) => {
      const w = await world();
      w.broker.asFacet();
      const [hold, release] = [host.admin.holdStoreDriver.bind(host.admin), host.admin.releaseStoreDriverHold.bind(host.admin)];
      let shut: Promise<Response> | undefined;
      let refusedOnce = () => {};
      const waits = new Promise<void>((resolve) => (refusedOnce = resolve));
      const spies = [
        vi.spyOn(host.admin, 'holdStoreDriver').mockImplementation(async (actor, input) => {
          if (input.renew && !shut && when.startsWith('before')) await (shut = post(w, '/shut'));
          const got = await hold(actor, input);
          if (!got && input.driver === brokerShutLockKey(w.ref)) refusedOnce();
          return got;
        }),
        vi.spyOn(host.admin, 'releaseStoreDriverHold').mockImplementation(async (actor, input) => {
          // The read has judged: a shut begun now has to wait for it.
          if (input.holder === brokerShutHolder(brokerName(w.t, w.slug)) && !shut && when.startsWith('as')) {
            shut = post(w, '/shut');
            await Promise.race([shut, waits]);
          }
          return release(actor, input);
        }),
      ];
      try {
        if (when.startsWith('as')) {
          w.broker.lose.shut = 'before';
          await post(w, '/shut');
          shut = undefined;
          later(BROKER_SCRIPT_HOLD_MS + 1);
        }
        await read(w);
        expect((await shut)?.status).toBe(200);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      expect(w.broker.state.shut).not.toBeNull();
      expect(await free(w)).toBe(false);
    });

    it('stays where a shut got no answer and the broker is open, until it cannot arrive any more', async () => {
      const w = await world();
      w.broker.asFacet();
      w.broker.lose.shut = 'before';
      expect((await post(w, '/shut')).status).toBe(502);
      await refused(w, '/cancel', /may still be on its way/);
      later(BROKER_SCRIPT_HOLD_MS + 1);
      expect(await ok(w, '/cancel')).toMatchObject({ shut: null, held: 'no' });
      expect([await free(w), w.broker.done(), (await issueOf(w))?.status]).toEqual([true, [], 'resolved']);
    });

    it('is let go where the broker refused to be shut', async () => {
      const w = await world();
      w.broker.asFacet();
      w.broker.meanwhile = async (call) => {
        if (call.do === 'shut') throw new ControlPlaneError(409, 'broker move refused: the move is too recent');
      };
      await refused(w, '/shut', /too recent/);
      expect([await free(w), (await issueOf(w))?.status]).toEqual([true, 'resolved']);
      await refused(await world(), '/shut', /is an object: there is nothing to put back/);
    });

    it.each(['put-back', 'cancel', 'open'] as const)('is judged by the state where the answer to %s was lost', async (step) => {
      const w = await world();
      if (step === 'open') await putBack(w);
      else await ok({ ...w, broker: w.broker.asFacet() }, '/shut');
      w.broker.lose[step] = 'after';
      const view = await ok(w, `/${step}`, step === 'put-back' ? ACCEPTED : undefined);
      expect(view.shut === null).toBe(step !== 'put-back');
      expect((await steps(w)).at(-1)).toBe(`${step} unanswered`);
      expect(await free(w)).toBe(step !== 'put-back');
    });
  });

  it('is still reached on its script after the instance left it, on one a call was made on only', async () => {
    const w = await world();
    w.broker.asFacet();
    await ok(w, '/shut');
    brokers.set(`${w.ref}-2`, new FakeBroker());
    await host.admin.setScopeServingRef(staff, w.t, w.s, `${w.ref}-2`);
    expect(await read(w)).toMatchObject({ form: 'object', held: 'no' });
    expect((await app.request(`${path(w)}?script=other`, { headers: asStaff })).status).toBe(404);
    await refused(w, `?script=${w.ref}`, /no active instance/, { to: 'object' });
    expect(await ok(w, `/cancel?script=${w.ref}`)).toMatchObject({ script: w.ref, form: 'facet', shut: null });
  });

  it('is still reached through the instance it was shut through, after that one left the app', async () => {
    for (const off of [true, false]) {
      const w = await world();
      w.broker.asFacet();
      await ok(w, '/shut');
      await leavesTheApp(w, w.s, off);
      expect(await ok(w, `/cancel?script=${w.ref}`)).toMatchObject({ app: w.slug, script: w.ref, form: 'facet', shut: null, held: 'no' });
      expect(await issueOf(w)).toMatchObject({ status: 'resolved' });
    }
  });
});
