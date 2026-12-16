/**
 * Contract suite for A6 (#3472, rfc/broker-and-tenant-isolation.md §9.2): the lake as one subscriber
 * of the delivery broker, beside the drain, on both adapters.
 *
 * Driven against a real scope with the platform's own broker wiring: the recorder, the live receiver
 * and the lake receiver. The suite plays the control plane. Its drain (`drain`) is the pass: it ships
 * a scope's undrained events through `drainScopeEvents`, sealing as the hosted drain does. It answers
 * the lake receiver's ask (`setShip`) as the control plane's drain runner would: for a tenant whose
 * lake it holds for the broker it ships that scope's events, through the same function, and says
 * `shipping`; for any other it says `not-owned`. What must hold:
 *
 * - **the gate**: an event is owed the lake only when its scope handed it off live with the lake on.
 *   Off, or live without the lake, the event is not handed off (K-74), the platform is never asked,
 *   and the event stays the drain's;
 * - **once, and sealed**: an event the broker owes reaches the lake once, its payload sealed under its
 *   subject's key, and the scope stamps it shipped, so the drain then ships nothing for it;
 * - **one owner**: an event the drain shipped first is found stamped, and the platform is never asked;
 * - **the lever**: a platform that no longer holds the lake for the broker (a cut-back, or a control
 *   plane from before A6) is answered `not-owned`; the event is the drain's again, and reaches the lake
 *   once all the same.
 *
 * The fixture owns what differs: how a scope is told its mode, and how a delivery pass runs.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  dataSubjectId,
  lakeSealedPayload,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type DrainedEvent,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { drainScopeEvents, ulid, type DeliveryMode, type LakeShipAnswer, type ScopeHost } from '@substrat-run/kernel';

/** What the lake receiver asked the platform for: one scope's ship, for one event it owes. */
export interface LakeShipAsk {
  tenantId: string;
  scopeId: string;
  eventId: string;
}

/**
 * The platform's side of the lake receiver's ask, in two halves: `answer` decides at once, with no
 * I/O, whether the platform holds this scope's lake for the broker (the receiver's answer); `ship`
 * is the ship the platform then runs for an ask it answered `shipping`. A fixture runs `ship` inline
 * or after the pass, as its runtime allows.
 */
export interface LakeShipHandler {
  answer(ask: LakeShipAsk): LakeShipAnswer;
  ship(ask: LakeShipAsk): Promise<void>;
}

export interface BrokerLakeFixture {
  host: ScopeHost;
  /**
   * Tell a scope its tenant's mode, and whether the lake is the broker's, as its control plane's answer
   * does; and (K-74) whether its events go to the relay as well.
   */
  applyMode(tenant: TenantId, scope: ScopeId, mode: DeliveryMode, lake: boolean, relay?: boolean): Promise<void>;
  /** Run one delivery pass for the tenant's broker, and answer the asks it made. */
  deliverDue(tenant: TenantId): Promise<void>;
  /** How the lake receiver's ask of the platform is answered. */
  setShip(handler: LakeShipHandler): void;
  /** The receivers the tenant's broker owes one message, by name. */
  owed(tenant: TenantId, messageId: string): Promise<readonly string[]>;
  /** The mode the tenant's broker stored one message with (`broker_messages.handoff_mode`). */
  handoffMode(tenant: TenantId, messageId: string): Promise<string | null>;
  cleanup(): Promise<void>;
}

export function brokerLakeContractSuite(adapterName: string, makeFixture: () => Promise<BrokerLakeFixture>): void {
  describe(`delivery broker: the lake as a subscriber (A6): ${adapterName}`, () => {
    let fixture: BrokerLakeFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());
    /** The tenants whose lake the platform holds for the broker; the ship is declined for the rest. */
    const owned = new Set<string>();
    /** Everything that reached the lake, by whichever path shipped it. */
    const lake: DrainedEvent[] = [];
    const asks: LakeShipAsk[] = [];
    const sink = { ship: async (_scope: unknown, batch: DrainedEvent[]) => (lake.push(...batch), { ref: 'lake' }) };

    /** One scope's ship, as the control plane's runner and its pass both run it: read, seal, ship, stamp. */
    const ship = (t: TenantId, s: ScopeId) => drainScopeEvents(host, { actor: staff, sealEventPayloads: true }, sink, { tenantId: t, scopeId: s, budget: 200 });
    /** The pass: the drain, shipping whatever is still unshipped. */
    const drain = async (t: TenantId, s: ScopeId) => (await ship(t, s)).shipped;
    const shippedTimes = (id: string) => lake.filter((e) => e.id === id).length;
    const asked = (t: TenantId) => asks.filter((a) => a.tenantId === t).map((a) => a.eventId);

    /** A fresh tenant and scope per case: one broker per tenant, so no case reads another's. */
    const fresh = async (): Promise<{ t: TenantId; s: ScopeId }> => {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `lake-${t.slice(-6).toLowerCase()}`, name: 'Lake' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'broker-vertical' });
      await host.admin.activateScope(staff, t, s);
      return { t, s };
    };
    /** One event about a subject, with a secret in its payload; its id from the scope's timeline. */
    const emit = async (t: TenantId, s: ScopeId, secret = 'held-in-the-scope'): Promise<string> => {
      const before = new Set(((await host.admin.readUndrainedEvents(staff, t, s, 500)) as DrainedEvent[]).map((e) => e.id));
      await (await host.getScope(alice, t, s)).invoke('test/emit-event', { subject: dataSubjectId.parse(ulid()), secret });
      const added = ((await host.admin.readUndrainedEvents(staff, t, s, 500)) as DrainedEvent[]).filter((e) => !before.has(e.id));
      expect(added).toHaveLength(1);
      return added[0]!.id;
    };

    /** The control plane: it ships for a tenant whose lake it holds for the broker, and declines the rest. */
    const platform: LakeShipHandler = {
      answer: (ask) => (asks.push(ask), owned.has(ask.tenantId) ? 'shipping' : 'not-owned'),
      ship: async (ask) => void (await ship(tenantId.parse(ask.tenantId), scopeId.parse(ask.scopeId))),
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      fixture.setShip(platform);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('gate off: off, or live without the lake, no event is handed off and the platform is never asked', async () => {
      for (const [mode, lakeOn] of [['off', true], ['live', false]] as const) {
        const { t, s } = await fresh();
        // Owned at the platform too: only what the handoff carried may decide.
        owned.add(t);
        await fixture.applyMode(t, s, mode, lakeOn);
        const id = await emit(t, s);
        await fixture.deliverDue(t);
        await fixture.deliverDue(t);
        expect(await fixture.owed(t, id)).toEqual([]);
        expect(asked(t)).toEqual([]);
        expect(shippedTimes(id)).toBe(0);
        // The drain is the lake's path, as before A6.
        expect(await drain(t, s)).toBe(1);
        expect(shippedTimes(id)).toBe(1);
      }
    });

    it('K-74: a scope told the relay hands its events off owing it beside live', async () => {
      for (const [mode, lakeOn, stored] of [
        ['live', false, 'live+relay'],
        ['live', true, 'live+lake+relay'],
      ] as const) {
        const { t, s } = await fresh();
        await fixture.applyMode(t, s, mode, lakeOn, true);
        const id = await emit(t, s);
        await fixture.deliverDue(t);
        expect(await fixture.handoffMode(t, id)).toBe(stored);
        // This broker has no relay, so the event is owed no more than it was.
        expect(await fixture.owed(t, id)).not.toContain('relay');
      }
    });

    it('live with the lake: the event reaches the lake once, sealed, and the drain then ships nothing for it', async () => {
      const { t, s } = await fresh();
      owned.add(t);
      await fixture.applyMode(t, s, 'live', true);
      const id = await emit(t, s, 'only-sealed-in-the-lake');
      expect(await fixture.owed(t, id)).toEqual(['lake']);
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);

      expect(asked(t)).toContain(id);
      expect(shippedTimes(id)).toBe(1);
      const shipped = lake.find((e) => e.id === id)!;
      expect(JSON.stringify(shipped)).not.toContain('only-sealed-in-the-lake');
      expect(lakeSealedPayload.safeParse(shipped.payload).success).toBe(true);
      // The scope stamped it: the pass has nothing of this scope's to ship.
      expect(await drain(t, s)).toBe(0);
      expect(shippedTimes(id)).toBe(1);
    });

    it('one owner: an event the drain shipped first is found stamped, and the broker asks nothing', async () => {
      const { t, s } = await fresh();
      owned.add(t);
      await fixture.applyMode(t, s, 'live', true);
      const id = await emit(t, s);
      expect(await drain(t, s)).toBe(1);
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);
      expect(asked(t)).toEqual([]);
      expect(shippedTimes(id)).toBe(1);
    });

    it('the lever: a platform that no longer holds the lake for the broker leaves it to the drain, and nothing is lost or shipped twice', async () => {
      const { t, s } = await fresh();
      owned.add(t);
      await fixture.applyMode(t, s, 'live', true);
      const handedOff = await emit(t, s);
      // Switched back before the broker's pass: the platform declines, as a control plane from
      // before A6 does too, and the scope learns it.
      owned.delete(t);
      await fixture.applyMode(t, s, 'live', false);
      await fixture.deliverDue(t);
      expect(asked(t)).toEqual([handedOff]);
      expect(shippedTimes(handedOff)).toBe(0);
      const after = await emit(t, s);
      // Live without the lake, the event is not handed off at all (K-74): the drain's alone.
      expect(await fixture.owed(t, after)).toEqual([]);
      expect(await drain(t, s)).toBe(2);
      await fixture.deliverDue(t);
      expect([shippedTimes(handedOff), shippedTimes(after)]).toEqual([1, 1]);
      // Asked once, for the one it was owed, and never again.
      expect(asked(t)).toEqual([handedOff]);
    });

    it('an ask the platform took but did not act on leaves the event owed and unshipped; the drain’s backstop ships it once', async () => {
      const { t, s } = await fresh();
      await fixture.applyMode(t, s, 'live', true);
      const id = await emit(t, s);
      // The platform says it is shipping, and ships nothing: the receiver sees no stamp.
      fixture.setShip({ answer: (ask) => (asks.push(ask), 'shipping'), ship: async () => {} });
      try {
        await fixture.deliverDue(t);
        expect(asked(t)).toEqual([id]);
        expect(shippedTimes(id)).toBe(0);
        expect(await drain(t, s)).toBe(1);
        await fixture.deliverDue(t);
        expect(shippedTimes(id)).toBe(1);
      } finally {
        fixture.setShip(platform);
      }
    });
  });
}
