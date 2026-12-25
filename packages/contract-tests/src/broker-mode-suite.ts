/**
 * Contract suite for A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7) and K-74: a scope switched
 * to the broker as its real path, and switched back.
 *
 * Driven against a real scope on both adapters, with the platform's own broker wiring: the live
 * receiver for intents, and the lake receiver for events. The suite plays the drain itself — it
 * lists a scope's pending intents and settles each, counting every run — and answers the live
 * receiver's ask of the platform (`setDrive`), as the control plane would: it runs the scope's drain
 * for a tenant that is live, and declines for one that is not. What must hold:
 *
 * - **off hands off nothing**, and going live starts after what the scope already held;
 * - **live owes each intent the real receiver**, and each runs once;
 * - **an event is handed off only where it is owed something** (K-74): live with neither the lake nor
 *   the relay, the broker is handed no event, so it holds nothing more; with the lake, each event is
 *   handed off and delivered to it, and only what follows the lake going on;
 * - **no loss and no double run** across a cut-over (off → live) and a cut-back (live → off) with
 *   messages in flight: every intent runs exactly once, whichever path asked.
 *
 * The fixture owns what differs: how a scope is told its mode (the hosted scope learns it on its
 * wake's answer), and how a delivery pass runs.
 *
 * #3639 (D-83) adds a broker per environment: the scope of a named environment given connections of
 * its own hands off to that environment's broker and never production's, whose name is unchanged; a
 * preview, and an environment nobody gave connections, hand off nothing; and a subject's erasure in
 * the environment reaches the environment's broker. The suite tells each scope what the control plane
 * would (`deliveryEnvironmentOf` over the scope's record and its connection reach). A hosted scope
 * acts on what it is told; the pure host also decides from its own directory, and must agree.
 *
 * B18 (K-74, owner decision 2026-12-08): both fixtures run with the intent-caps switch on
 * (`SUBSTRAT_INTENT_CAPS=broker`, `intentCaps: 'broker'`), so a scope told `live` for production's
 * broker refuses at nothing rather than at `MAX_PENDING_PLATFORM_REQUESTS` (the drain pages, #4183),
 * while one that is off, and one of a named environment even when live, keeps the refusal as it
 * always read. What the lift drops is the count alone: a lifted scope still refuses a kind past
 * `MAX_PLATFORM_REQUEST_KIND_BYTES` and a kind the platform authors. A scope whose app the switch
 * does not name is each adapter's own test, since the switch is a host option there.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  dataSubjectId,
  isUndecodablePlatformRequest,
  MAX_PENDING_PLATFORM_REQUESTS,
  MAX_PLATFORM_REQUEST_KIND_BYTES,
  platformActorId,
  PRODUCTION_ENVIRONMENT,
  PROVISION_RECONCILE_KIND,
  SWEEP_RUNS_KIND,
  principalId,
  scopeId,
  tenantId,
  type DrainedEvent,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  deliveryEnvironmentOf,
  isPrimaryScope,
  previewScopeSlug,
  ulid,
  type DeliveryMode,
  type DriveAnswer,
  type ScopeHost,
} from '@substrat-run/kernel';

/** The platform's answer to the live receiver's ask for one scope's drain. */
export type DriveHandler = (ask: { tenantId: string; scopeId: string; intentId: string }) => Promise<DriveAnswer>;

export interface BrokerModeFixture {
  host: ScopeHost;
  /**
   * Tell a scope its mode, as its control plane's answer does, and (#3639) the named environment
   * whose broker it hands off to; none is production's. `lake` (A6): the lake is the broker's.
   */
  applyMode(tenant: TenantId, scope: ScopeId, mode: DeliveryMode, environment?: string, lake?: boolean): Promise<void>;
  /** Run one delivery pass for the tenant's broker, of `environment` (#3639; production's when none). */
  deliverDue(tenant: TenantId, environment?: string): Promise<void>;
  /** How the live receiver's ask of the platform is answered. */
  setDrive(handler: DriveHandler): void;
  /** #3639: each message the tenant's broker of `environment` stores (production's when none): its id, scope and body. */
  stored(tenant: TenantId, environment?: string): Promise<readonly { id: string; scopeId: string; body: string }[]>;
  /** A6: the event ids the lake receiver of the tenant's production broker was handed, in order. */
  lakeDelivered(tenant: TenantId): Promise<readonly string[]>;
  cleanup(): Promise<void>;
}

export function brokerModeContractSuite(adapterName: string, makeFixture: () => Promise<BrokerModeFixture>): void {
  describe(`delivery broker modes (A5, K-74): ${adapterName}`, () => {
    let fixture: BrokerModeFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());
    /** The tenants the platform holds live; the drive declines for the rest. */
    const live = new Set<string>();
    /** Every run of an intent, by whichever path ran it. */
    const runs: string[] = [];
    const asks: { tenantId: string; scopeId: string; intentId: string }[] = [];

    /** The drain: every pending intent of the scope runs once and settles. */
    const drain = async (t: TenantId, s: ScopeId): Promise<void> => {
      for (const r of await host.listPlatformRequests(t, s)) {
        if (isUndecodablePlatformRequest(r) || r.status !== 'pending') continue;
        runs.push(r.id);
        await host.settlePlatformRequest(t, s, r.id, { status: 'done' });
      }
    };

    /** A fresh tenant and scope per case: one broker per tenant, so no case reads another's. */
    const fresh = async (): Promise<{ t: TenantId; s: ScopeId }> => {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `modes-${t.slice(-6).toLowerCase()}`, name: 'Modes' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'broker-vertical' });
      await host.admin.activateScope(staff, t, s);
      return { t, s };
    };
    const raise = async (t: TenantId, s: ScopeId) =>
      (await host.getScope(alice, t, s)).invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
    /** One event, and its id from the scope's own rows. */
    const emitted = async (t: TenantId, s: ScopeId): Promise<string> => {
      const before = new Set(((await host.admin.readUndrainedEvents(staff, t, s, 500)) as DrainedEvent[]).map((e) => e.id));
      await (await host.getScope(alice, t, s)).invoke('test/emit-event', {});
      const added = ((await host.admin.readUndrainedEvents(staff, t, s, 500)) as DrainedEvent[]).filter((e) => !before.has(e.id));
      expect(added).toHaveLength(1);
      return added[0]!.id;
    };
    const pending = async (t: TenantId, s: ScopeId) =>
      (await host.listPlatformRequests(t, s)).filter((r) => !isUndecodablePlatformRequest(r) && r.status === 'pending').map((r) => String(r.id));
    const storedIds = async (t: TenantId) => (await fixture.stored(t)).map((m) => m.id);
    const timesRun = (id: string) => runs.filter((r) => r === id).length;
    /** B18: raise `n` intents in the scope, none of them delivered, and answer their ids. */
    const fill = async (t: TenantId, s: ScopeId, n: number): Promise<string[]> => {
      const ids: string[] = [];
      for (let i = 0; i < n; i++) ids.push(await raise(t, s));
      return ids;
    };
    /** The refusal a full scope answers, byte for byte as it always read. */
    const FULL = `too many pending platform requests (${MAX_PENDING_PLATFORM_REQUESTS}); retry once some have drained`;

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      fixture.setDrive(async (ask) => {
        asks.push(ask);
        if (!live.has(ask.tenantId)) return 'not-live';
        await drain(tenantId.parse(ask.tenantId), scopeId.parse(ask.scopeId));
        return 'driven';
      });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('hands off nothing while off, and once live, starts after what the scope already held', async () => {
      const { t, s } = await fresh();
      const before = await raise(t, s);
      await fixture.deliverDue(t);
      expect(await storedIds(t)).toEqual([]);

      await fixture.applyMode(t, s, 'live');
      const after = await raise(t, s);
      await fixture.deliverDue(t);
      expect(await storedIds(t)).toEqual([after]);
      expect(before < after).toBe(true);
    });

    it('live, asks the platform for each intent it owes, each runs once, and an event owed nothing is never handed off', async () => {
      const { t, s } = await fresh();
      live.add(t);
      await fixture.applyMode(t, s, 'live');
      await emitted(t, s);
      const id = await raise(t, s);
      await emitted(t, s);
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);

      expect(asks.filter((a) => a.tenantId === t).map((a) => a.intentId)).toEqual([id]);
      expect(timesRun(id)).toBe(1);
      expect(await pending(t, s)).toEqual([]);
      // K-74: neither the lake nor the relay is the broker's, so the events stay the drain's: the
      // broker holds the intent and nothing else, and no event waits there owed nothing.
      expect(await storedIds(t)).toEqual([id]);
      expect(await fixture.lakeDelivered(t)).toEqual([]);
    });

    it('live with the lake, hands each event off and delivers it to the lake, and only what follows the lake going on', async () => {
      const { t, s } = await fresh();
      await fixture.applyMode(t, s, 'live');
      const drains = await emitted(t, s);
      await raise(t, s);
      await fixture.applyMode(t, s, 'live', undefined, true);
      const ships = await emitted(t, s);
      await fixture.deliverDue(t);

      expect(await fixture.lakeDelivered(t)).toEqual([ships]);
      // The event committed before the lake went on was the drain's: never handed off afterwards.
      expect(await storedIds(t)).toContain(ships);
      expect(await storedIds(t)).not.toContain(drains);
    });

    it('live for production, admits an intent past the cap: the broker, not the drain, owns its back-pressure (B18)', async () => {
      const { t, s } = await fresh();
      live.add(t);
      await fixture.applyMode(t, s, 'live');
      const ids = await fill(t, s, MAX_PENDING_PLATFORM_REQUESTS + 1);
      expect(new Set(ids).size).toBe(MAX_PENDING_PLATFORM_REQUESTS + 1);
      expect(await pending(t, s)).toHaveLength(MAX_PENDING_PLATFORM_REQUESTS + 1);
    });

    it('live for production, past the cap, still refuses an over-long kind and a platform-authored one: the lift drops the count and nothing else (B18)', async () => {
      const { t, s } = await fresh();
      live.add(t);
      await fixture.applyMode(t, s, 'live');
      await fill(t, s, MAX_PENDING_PLATFORM_REQUESTS + 1);
      const ask = async (kind: string) => (await host.getScope(alice, t, s)).invoke<string>('platform/request', { kind, payload: {} });
      await expect(() => ask('k'.repeat(MAX_PLATFORM_REQUEST_KIND_BYTES + 1))).rejects.toThrow(
        `kind is at most ${MAX_PLATFORM_REQUEST_KIND_BYTES} UTF-8 bytes`,
      );
      await expect(() => ask(SWEEP_RUNS_KIND)).rejects.toThrow(/platform authors that intent kind/);
      await expect(() => ask(PROVISION_RECONCILE_KIND)).rejects.toThrow(/platform authors that intent kind/);
      // Refused before the insert: the drain's journal holds what the lifted scope admitted, and no more.
      expect(await pending(t, s)).toHaveLength(MAX_PENDING_PLATFORM_REQUESTS + 1);
    });

    it('off, still refuses past the cap: the drain is still its delivery (B18)', async () => {
      const { t, s } = await fresh();
      await fill(t, s, MAX_PENDING_PLATFORM_REQUESTS);
      await expect(() => raise(t, s)).rejects.toThrow(FULL);
      expect(await pending(t, s)).toHaveLength(MAX_PENDING_PLATFORM_REQUESTS);
    });

    it('cut over with an intent in flight: what was committed while off stays the drain’s, nothing is lost or run twice', async () => {
      const { t, s } = await fresh();
      const inFlight = await raise(t, s);
      live.add(t);
      await fixture.applyMode(t, s, 'live');
      const owned = await raise(t, s);
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);
      // The broker asked only for the one it owns; the drain it asked for ran the scope's backlog too.
      expect(asks.filter((a) => a.tenantId === t).map((a) => a.intentId)).toEqual([owned]);
      // The pass, as the backstop it stays: nothing left.
      await drain(t, s);
      expect([timesRun(inFlight), timesRun(owned)]).toEqual([1, 1]);
      expect(await pending(t, s)).toEqual([]);
    });

    it('cut back with intents the broker still owed: the drain takes them, and nothing runs twice', async () => {
      const { t, s } = await fresh();
      const s2 = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s2, vertical: 'broker-vertical' });
      await host.admin.activateScope(staff, t, s2);
      live.add(t);
      await fixture.applyMode(t, s, 'live');
      await fixture.applyMode(t, s2, 'live');
      const drainFirst = await raise(t, s);
      const brokerFirst = await raise(t, s2);
      // The lever: the platform no longer holds the tenant live, and the scopes learn it.
      live.delete(t);
      await fixture.applyMode(t, s, 'off');
      await fixture.applyMode(t, s2, 'off');
      // One scope's drain runs before the broker's pass: the broker finds it settled and asks nothing.
      await drain(t, s);
      // The other's pass runs first: the platform declines, the broker hands it back, the drain runs it.
      await fixture.deliverDue(t);
      await drain(t, s2);
      await fixture.deliverDue(t);

      expect([timesRun(drainFirst), timesRun(brokerFirst)]).toEqual([1, 1]);
      expect(asks.filter((a) => a.tenantId === t).map((a) => a.intentId)).toEqual([brokerFirst]);
      expect([...(await pending(t, s)), ...(await pending(t, s2))]).toEqual([]);
      // What follows the cut-back is not handed off: never asked for.
      const later = await raise(t, s);
      await fixture.deliverDue(t);
      expect(asks.filter((a) => a.intentId === later)).toEqual([]);
      expect(await storedIds(t)).not.toContain(later);
    });

    describe('a broker per environment (D-83, #3639)', () => {
      const app = 'broker-vertical';

      /** What the control plane tells a scope: the kernel's rule over its record and its connection reach. */
      const tell = async (t: TenantId, s: ScopeId): Promise<string | null> => {
        const rec = await host.admin.getScopeRecord(staff, t, s);
        const reach = rec && !isPrimaryScope(rec) ? await host.admin.connectionReach(staff, t, s) : undefined;
        const environment = deliveryEnvironmentOf(rec, reach);
        const named = environment === null || environment === PRODUCTION_ENVIRONMENT ? undefined : environment;
        // Events are owed the lake, so the broker is handed them: what this block reads is what it holds.
        await fixture.applyMode(t, s, environment === null ? 'off' : 'live', named, true);
        return environment;
      };

      /**
       * A tenant with an install, a named environment given connections of its own (`staging`), one
       * nobody gave any (`sandbox`), and a plain preview (`qa`), each told what the platform tells it.
       */
      const world = async () => {
        const { t, s: install } = await fresh();
        const preview = async (tag: string): Promise<ScopeId> => {
          const p = scopeId.parse(ulid());
          await host.provisionScope(staff, {
            tenantId: t,
            scopeId: p,
            vertical: app,
            kind: 'preview',
            slug: previewScopeSlug(app, tag),
            forkedFrom: install,
            forkedAt: new Date().toISOString(),
          });
          await host.admin.activateScope(staff, t, p);
          return p;
        };
        const staging = await preview('staging');
        const sandbox = await preview('sandbox');
        const qa = await preview('qa');
        await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'staging' });
        await host.admin.defineEnvironment(staff, { tenantId: t, vertical: app, name: 'sandbox' });
        await host.admin.setEnvironmentEffects(staff, { tenantId: t, vertical: app, name: 'staging' }, 'own-connections');
        expect([await tell(t, install), await tell(t, staging), await tell(t, sandbox), await tell(t, qa)]).toEqual([
          PRODUCTION_ENVIRONMENT,
          'staging',
          null,
          null,
        ]);
        return { t, install, staging, sandbox, qa };
      };
      const emit = async (t: TenantId, s: ScopeId, secret: string, subject = ulid()) =>
        (await host.getScope(alice, t, s)).invoke('test/emit-event', { subject, secret });
      const deliverEverywhere = async (t: TenantId) => {
        for (const env of [undefined, 'staging', 'sandbox', 'qa']) await fixture.deliverDue(t, env);
      };

      it("hands a named environment's messages to its own broker, never production's, whose name and messages are unchanged", async () => {
        const w = await world();
        for (const [s, secret] of [[w.install, 'from-prod'], [w.staging, 'from-staging'], [w.sandbox, 'from-sandbox'], [w.qa, 'from-qa']] as const) {
          await emit(w.t, s, secret);
        }
        await deliverEverywhere(w.t);

        const scopesIn = async (env?: string) => (await fixture.stored(w.t, env)).map((m) => m.scopeId);
        // Production's broker holds the install's message alone, as before.
        expect(await scopesIn()).toEqual([w.install]);
        // The environment's broker holds its own, and nothing of production's.
        expect(await scopesIn('staging')).toEqual([w.staging]);
        expect((await fixture.stored(w.t, 'staging')).map((m) => m.body).join()).toContain('from-staging');
        // An environment nobody gave connections, and a plain preview, hand off nothing anywhere.
        for (const env of [undefined, 'staging', 'sandbox', 'qa']) {
          const held = (await fixture.stored(w.t, env)).map((m) => m.scopeId);
          expect(held).not.toContain(w.sandbox);
          expect(held).not.toContain(w.qa);
        }
      });

      it("reaches the environment's broker with a subject's erasure in the environment", async () => {
        const w = await world();
        const subject = ulid();
        await emit(w.t, w.staging, 'erased-staging', subject);
        await emit(w.t, w.staging, 'kept-staging');
        await fixture.deliverDue(w.t, 'staging');
        const bodies = async () => (await fixture.stored(w.t, 'staging')).map((m) => m.body).join('\n');
        expect(await bodies()).toContain('erased-staging');

        await host.admin.shredSubject(staff, w.t, w.staging, dataSubjectId.parse(subject));

        expect(await bodies()).not.toContain('erased-staging');
        expect(await bodies()).toContain('kept-staging');
      });

      it("still refuses past the cap in a named environment's scope, even live (B18)", async () => {
        const w = await world();
        await fixture.applyMode(w.t, w.staging, 'live', 'staging', true);
        await fill(w.t, w.staging, MAX_PENDING_PLATFORM_REQUESTS);
        await expect(() => raise(w.t, w.staging)).rejects.toThrow(FULL);
      });

      it('hands off nothing once the environment is taken back to no effects, and keeps what its broker took', async () => {
        const w = await world();
        await emit(w.t, w.staging, 'before');
        await host.admin.setEnvironmentEffects(staff, { tenantId: w.t, vertical: app, name: 'staging' }, 'none');
        expect(await tell(w.t, w.staging)).toBeNull();
        await emit(w.t, w.staging, 'after');
        await deliverEverywhere(w.t);
        const held = (await fixture.stored(w.t, 'staging')).map((m) => m.body).join();
        expect(held).toContain('before');
        expect(held).not.toContain('after');
        expect((await fixture.stored(w.t)).map((m) => m.scopeId)).not.toContain(w.staging);
      });
    });
  });
}
