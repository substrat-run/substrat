/**
 * Contract suite for K-74's handoff (rfc/broker-and-tenant-isolation.md §4.1): after a commit a scope
 * hands its broker every event it emitted and every intent it raised, once each, and the broker
 * delivers each once, retrying a failure.
 *
 * Driven against a real scope on both adapters, because the Durable Object hands off across an RPC
 * hop and retries from its alarm, and the pure host does neither: the place a message is lost or
 * doubled is exactly that difference. The fixture owns what differs — how the broker is made to
 * refuse, and how a retry or a delivery pass is run — and the suite only says what must hold.
 *
 * The fixture's host runs `contractTestBareOps` (`test/emit-event`, `platform/request`) and registers
 * `orderedSenderMod` (#3488, `ordered/place`, keyed on `orderId`), with a receiver that records what it
 * is given and whose subscription asks for order.
 *
 * #3484 adds subject erasure: a scope's `shredSubject` reaches every copy its broker holds (delivered,
 * retrying, an intent carrying the event), a handoff read before the erasure and arriving after it is
 * stored redacted, and a broker that cannot erase refuses the erasure before the key goes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid, type BrokerMessage, type ScopeHost } from '@substrat-run/kernel';

export interface DeliveryBrokerFixture {
  host: ScopeHost;
  /** Every message the receiver was given, in order, failed attempts excluded. */
  received(): readonly BrokerMessage[];
  /** The broker refuses the next `n` handoffs, as an unreachable broker would. */
  refuseHandoffs(n: number): void;
  /** The receiver fails the next `n` deliveries. */
  failDeliveries(n: number): void;
  /** Run the scope's handoff retry: the pure host's `retryHandoffs`, the Durable Object's alarm. */
  retryHandoffs(tenant: TenantId, scope: ScopeId): Promise<void>;
  /** Run one delivery pass for the tenant's broker, with every retry already due. */
  deliverDue(tenant: TenantId): Promise<void>;
  /** #3484: every batch a refused handoff carried, as the scope read it. */
  refusedHandoffs(): readonly BrokerMessage[][];
  /** #3484: hand messages straight to the tenant's broker, as a handoff read earlier arrives late. */
  lateHandoff(tenant: TenantId, messages: readonly BrokerMessage[]): Promise<void>;
  /** #3484: the broker refuses the next `n` subject erasures, as an unreachable one would. */
  refuseErasures(n: number): void;
  /**
   * #3484: the receiver refuses the next `n` deliveries permanently, so each is dead-lettered at once,
   * with an error text that echoes the message's body.
   */
  rejectDeliveries(n: number): void;
  /** #3484: what the tenant's broker stores, read off its own tables: each body, and every receiver's error text. */
  stored(tenant: TenantId): Promise<readonly { id: string; scopeId: string; body: string; lastError: string | null }[]>;
  cleanup(): Promise<void>;
}

export function deliveryBrokerContractSuite(adapterName: string, makeFixture: () => Promise<DeliveryBrokerFixture>): void {
  describe(`delivery broker handoff (K-74): ${adapterName}`, () => {
    let fixture: DeliveryBrokerFixture;
    let host: ScopeHost;
    const t1 = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());

    /** A fresh scope per case, so no case reads another's messages. */
    const freshScope = async (): Promise<ScopeId> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'broker-vertical' });
      await host.admin.activateScope(staff, t1, s);
      return s;
    };
    const of = (scope: ScopeId) => fixture.received().filter((m) => m.scopeId === scope);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      await host.admin.createTenant(staff, { id: t1, slug: 'broker-tenant', name: 'Broker Tenant' });
      await host.admin.grantEntitlement(staff, t1, 'ordered-sender');
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('hands off an emitted event and a raised intent, and the broker delivers each once', async () => {
      const s = await freshScope();
      const stub = await host.getScope(alice, t1, s);
      await stub.invoke('test/emit-event', {});
      const intentId = await stub.invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
      await fixture.deliverDue(t1);

      const got = of(s);
      expect(got.map((m) => m.kind).sort()).toEqual(['event', 'intent']);
      expect(got.find((m) => m.kind === 'event')).toMatchObject({ tenantId: t1, scopeId: s, type: 'test.happened' });
      const intent = got.find((m) => m.kind === 'intent')!;
      expect(intent).toMatchObject({ id: intentId, type: 'provision-sibling' });
      expect(JSON.parse(intent.body)).toMatchObject({ id: intentId, kind: 'provision-sibling' });

      // A later commit hands off only what is new: nothing already held goes again.
      await stub.invoke('test/emit-event', {});
      await fixture.deliverDue(t1);
      expect(of(s).map((m) => m.kind).sort()).toEqual(['event', 'event', 'intent']);
      expect(new Set(of(s).map((m) => m.id)).size).toBe(3);
    });

    it('carries the invocation that wrote an event to its delivery, and none for an intent (#3474)', async () => {
      const s = await freshScope();
      const stub = await host.getScope(alice, t1, s);
      const invocationId = ulid();
      await stub.invoke('test/emit-event', {}, { invocationId });
      await stub.invoke('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
      await fixture.deliverDue(t1);
      const event = of(s).find((m) => m.kind === 'event')!;
      expect((JSON.parse(event.body) as { invocation_id: string | null }).invocation_id).toBe(invocationId);
      expect(event.invocationId).toBe(invocationId);
      expect(of(s).find((m) => m.kind === 'intent')!.invocationId).toBeUndefined();
    });

    it('retries a refused handoff, and the message arrives once', async () => {
      const s = await freshScope();
      const stub = await host.getScope(alice, t1, s);
      fixture.refuseHandoffs(1);
      await stub.invoke('test/emit-event', {});
      await fixture.deliverDue(t1);
      expect(of(s)).toHaveLength(0);

      await fixture.retryHandoffs(t1, s);
      await fixture.retryHandoffs(t1, s);
      await fixture.deliverDue(t1);
      expect(of(s).map((m) => m.kind)).toEqual(['event']);
    });

    it('retries a failed delivery until it lands, and delivers it once', async () => {
      const s = await freshScope();
      const stub = await host.getScope(alice, t1, s);
      fixture.failDeliveries(2);
      await stub.invoke('test/emit-event', {});
      await fixture.deliverDue(t1);
      await fixture.deliverDue(t1);
      expect(of(s)).toHaveLength(0);

      await fixture.deliverDue(t1);
      await fixture.deliverDue(t1);
      expect(of(s).map((m) => m.kind)).toEqual(['event']);
    });

    it('hands off a backlog larger than one batch, with nothing doubled', async () => {
      const s = await freshScope();
      const stub = await host.getScope(alice, t1, s);
      fixture.refuseHandoffs(1);
      // HANDOFF_BATCH + 10 events (not intents: a scope holds at most 32 pending, the cap A7 removes),
      // the first committed while the broker refused it.
      for (let i = 0; i < 60; i++) await stub.invoke('test/emit-event', {});
      await fixture.retryHandoffs(t1, s);
      for (let i = 0; i < 3; i++) await fixture.deliverDue(t1);
      const got = of(s).map((m) => m.id);
      expect(got).toHaveLength(60);
      expect(new Set(got).size).toBe(60);
      expect(of(s).every((m) => m.kind === 'event')).toBe(true);
    });

    it("delivers one declared key's messages in commit order past a failed head, and another key beside them (#3488)", async () => {
      const s = await freshScope();
      const stub = await host.getScope(alice, t1, s);
      fixture.failDeliveries(1);
      for (const orderId of ['o-1', 'o-1', 'o-2']) await stub.invoke('ordered/place', { orderId });
      await fixture.deliverDue(t1);
      // The first o-1 failed, so the second waits behind it at this receiver; o-2 is its own lane.
      expect(of(s).map((m) => m.key)).toEqual(['o-2']);

      await fixture.deliverDue(t1);
      const got = of(s);
      expect(got.map((m) => m.key)).toEqual(['o-2', 'o-1', 'o-1']);
      const o1 = got.filter((m) => m.key === 'o-1').map((m) => m.id);
      expect(o1).toEqual([...o1].sort());
    });

    describe('subject erasure (#3484)', () => {
      /** Every stored body and error of one scope, as one text: what a reader of the broker could see. */
      const held = async (scope: ScopeId) =>
        (await fixture.stored(t1))
          .filter((r) => r.scopeId === scope)
          .map((r) => `${r.body} ${r.lastError ?? ''}`)
          .join('\n');

      it('reaches every copy the broker holds: delivered, retrying, dead-lettered, and an intent carrying the event', async () => {
        const s = await freshScope();
        const stub = await host.getScope(alice, t1, s);
        const subject = ulid();
        await stub.invoke('test/emit-event', { subject, secret: 'erased-delivered' });
        await stub.invoke('platform/request', {
          kind: 'provision-sibling',
          payload: { event: { subjectId: subject, piiClass: 'pseudonymous', payload: { secret: 'erased-carried' } } },
        });
        await stub.invoke('test/emit-event', { subject: ulid(), secret: 'kept-other-subject' });
        await fixture.deliverDue(t1);
        fixture.rejectDeliveries(1);
        await stub.invoke('test/emit-event', { subject, secret: 'erased-dead' });
        await fixture.deliverDue(t1);
        // Last, so no later pass retries it before the erasure.
        fixture.failDeliveries(1);
        await stub.invoke('test/emit-event', { subject, secret: 'erased-retrying' });
        await fixture.deliverDue(t1);
        expect(of(s)).toHaveLength(3);
        expect(await held(s)).toContain('erased-retrying');
        // The dead letter's error text echoes its payload.
        const { id: deadId, lastError } = (await fixture.stored(t1)).find((r) => r.scopeId === s && r.body.includes('erased-dead'))!;
        expect(lastError).toContain('erased-dead');

        await host.admin.shredSubject(staff, t1, s, dataSubjectId.parse(subject));

        const after = await held(s);
        expect(after).not.toContain('erased-');
        expect(after).toContain('kept-other-subject');
        // The dead letter is still there, redacted, and its error text is the note.
        const dead = (await fixture.stored(t1)).find((r) => r.id === deadId)!;
        expect(dead.lastError).toContain('redacted by subject erasure');
        // The retry delivers what the broker now holds.
        await fixture.deliverDue(t1);
        expect(of(s)).toHaveLength(4);
        expect(of(s).at(-1)!.body).not.toContain('erased-');
      });

      it('stores a handoff read before the erasure and arriving after it redacted', async () => {
        const s = await freshScope();
        const stub = await host.getScope(alice, t1, s);
        const subject = ulid();
        const before = fixture.refusedHandoffs().length;
        fixture.refuseHandoffs(1);
        await stub.invoke('test/emit-event', { subject, secret: 'erased-late' });
        const stale = fixture.refusedHandoffs().slice(before).flat().filter((m) => m.scopeId === s);
        expect(stale.map((m) => m.body).join()).toContain('erased-late');

        await host.admin.shredSubject(staff, t1, s, dataSubjectId.parse(subject));
        await fixture.lateHandoff(t1, stale);
        await fixture.retryHandoffs(t1, s);

        const rows = (await fixture.stored(t1)).filter((r) => r.scopeId === s);
        expect(rows.map((r) => r.id)).toEqual(stale.map((m) => m.id));
        expect(await held(s)).not.toContain('erased-');
      });

      it('refuses the erasure before the key when the broker cannot erase, and a retry converges', async () => {
        const s = await freshScope();
        const stub = await host.getScope(alice, t1, s);
        const subject = dataSubjectId.parse(ulid());
        await stub.invoke('test/emit-event', { subject, secret: 'erased-after-retry' });
        fixture.refuseErasures(1);
        await expect(host.admin.shredSubject(staff, t1, s, subject)).rejects.toThrow();
        // The key is not tombstoned: the irreversible half was never reached.
        const [sealed] = await host.admin.sealSubjectPayloads(staff, t1, s, [{ subjectId: subject, plaintext: 'probe' }]);
        expect(sealed).not.toBeNull();

        await host.admin.shredSubject(staff, t1, s, subject);
        expect(await held(s)).not.toContain('erased-');
      });
    });
  });
}
