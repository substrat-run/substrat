/**
 * Contract suite for A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7): the broker in shadow
 * beside the drain, a tenant switched to the broker as its real path, and switched back.
 *
 * Driven against a real scope on both adapters, with the platform's own broker wiring: the recorder
 * and the live receiver for intents. The suite plays the drain itself — it lists a scope's pending
 * intents and settles each, counting every run — and answers the live receiver's ask of the
 * platform (`setDrive`), as the control plane would: it runs the scope's drain for a tenant that is
 * live, and declines for one that is not. What must hold:
 *
 * - **in shadow nothing real is delivered**: the live receiver is never asked, the intent stays
 *   pending, and the recorder holds the messages and nothing else;
 * - **no loss and no double run** across a cut-over (shadow → live) and a cut-back (live → shadow)
 *   with messages in flight: every intent runs exactly once, whichever path asked;
 * - the comparison pairs the drain's deliveries with the recorder's.
 *
 * The fixture owns what differs: how a scope is told its mode (the hosted scope learns it on its
 * wake's answer), and how a delivery pass runs.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { isUndecodablePlatformRequest, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type DeliveryComparison, type DeliveryMode, type DriveAnswer, type ScopeHost } from '@substrat-run/kernel';

/** The platform's answer to the live receiver's ask for one scope's drain. */
export type DriveHandler = (ask: { tenantId: string; scopeId: string; intentId: string }) => Promise<DriveAnswer>;

export interface BrokerShadowFixture {
  host: ScopeHost;
  /** Tell a scope its tenant's mode, as its control plane's answer does. */
  applyMode(tenant: TenantId, scope: ScopeId, mode: DeliveryMode): Promise<void>;
  /** Run one delivery pass for the tenant's broker. */
  deliverDue(tenant: TenantId): Promise<void>;
  /** How the live receiver's ask of the platform is answered. */
  setDrive(handler: DriveHandler): void;
  /** The message ids the tenant's recorder holds. */
  recorded(tenant: TenantId): Promise<readonly string[]>;
  /** The tenant's comparison, with no grace: everything committed is compared. */
  comparison(tenant: TenantId): Promise<DeliveryComparison | null>;
  cleanup(): Promise<void>;
}

export function brokerShadowContractSuite(adapterName: string, makeFixture: () => Promise<BrokerShadowFixture>): void {
  describe(`delivery broker shadow and switch (A5): ${adapterName}`, () => {
    let fixture: BrokerShadowFixture;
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
      await host.admin.createTenant(staff, { id: t, slug: `shadow-${t.slice(-6).toLowerCase()}`, name: 'Shadow' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'broker-vertical' });
      await host.admin.activateScope(staff, t, s);
      return { t, s };
    };
    const raise = async (t: TenantId, s: ScopeId) =>
      (await host.getScope(alice, t, s)).invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
    const pending = async (t: TenantId, s: ScopeId) =>
      (await host.listPlatformRequests(t, s)).filter((r) => !isUndecodablePlatformRequest(r) && r.status === 'pending').map((r) => String(r.id));
    const timesRun = (id: string) => runs.filter((r) => r === id).length;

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

    it('hands off nothing while off, and once on, starts after what the scope already held', async () => {
      const { t, s } = await fresh();
      const before = await raise(t, s);
      await fixture.deliverDue(t);
      expect(await fixture.recorded(t)).toEqual([]);

      await fixture.applyMode(t, s, 'shadow');
      const after = await raise(t, s);
      await fixture.deliverDue(t);
      expect(await fixture.recorded(t)).toEqual([after]);
      expect(before < after).toBe(true);
    });

    it('in shadow, delivers nothing real: the platform is never asked, the intent stays pending, the recorder holds it', async () => {
      const { t, s } = await fresh();
      await fixture.applyMode(t, s, 'shadow');
      // Live at the platform too: only the mode a message was handed off under may decide.
      live.add(t);
      const stub = await host.getScope(alice, t, s);
      await stub.invoke('test/emit-event', {});
      const id = await raise(t, s);
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);

      expect(asks.filter((a) => a.tenantId === t)).toEqual([]);
      expect(timesRun(id)).toBe(0);
      expect(await pending(t, s)).toEqual([id]);
      expect(await fixture.recorded(t)).toHaveLength(2);
      expect(await fixture.recorded(t)).toContain(id);
    });

    it('live, asks the platform for each intent it owes, and each runs once', async () => {
      const { t, s } = await fresh();
      live.add(t);
      await fixture.applyMode(t, s, 'live');
      const stub = await host.getScope(alice, t, s);
      await stub.invoke('test/emit-event', {});
      const id = await raise(t, s);
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);

      expect(asks.filter((a) => a.tenantId === t).map((a) => a.intentId)).toEqual([id]);
      expect(timesRun(id)).toBe(1);
      expect(await pending(t, s)).toEqual([]);
      // The event is recorded, never handed to the real receiver.
      expect(await fixture.recorded(t)).toHaveLength(2);
    });

    it('cut over with an intent in flight: what was handed off in shadow stays the drain’s, nothing is lost or run twice', async () => {
      const { t, s } = await fresh();
      await fixture.applyMode(t, s, 'shadow');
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
      await fixture.applyMode(t, s, 'shadow');
      await fixture.applyMode(t, s2, 'shadow');
      // One scope's drain runs before the broker's pass: the broker finds it settled and asks nothing.
      await drain(t, s);
      // The other's pass runs first: the platform declines, the broker hands it back, the drain runs it.
      await fixture.deliverDue(t);
      await drain(t, s2);
      await fixture.deliverDue(t);

      expect([timesRun(drainFirst), timesRun(brokerFirst)]).toEqual([1, 1]);
      expect(asks.filter((a) => a.tenantId === t).map((a) => a.intentId)).toEqual([brokerFirst]);
      expect([...(await pending(t, s)), ...(await pending(t, s2))]).toEqual([]);
      // What follows the cut-back is handed off in shadow: never asked for.
      const later = await raise(t, s);
      await fixture.deliverDue(t);
      expect(asks.filter((a) => a.intentId === later)).toEqual([]);
    });

    it('compares what the drain delivered with what the broker recorded, with the latency of each', async () => {
      const { t, s } = await fresh();
      await fixture.applyMode(t, s, 'shadow');
      const settled = await raise(t, s);
      await fixture.deliverDue(t);
      await drain(t, s);
      const waiting = await raise(t, s);
      await fixture.deliverDue(t);

      const out = await fixture.comparison(t);
      expect(out).not.toBeNull();
      expect(out!.scopes).toBe(1);
      expect(out!.intent).toMatchObject({ compared: 2, both: 1, brokerOnly: 1, drainOnly: 0, brokerOnlyIds: [waiting] });
      expect(out!.intent.latencyMs.drain?.n).toBe(1);
      expect(out!.intent.latencyMs.broker?.n).toBe(2);
      expect(settled < waiting).toBe(true);
    });
  });
}
