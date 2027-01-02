/**
 * Contract suite for D-90's queue on the broker (K-74, target-architecture §3 and §5): a queued peer
 * call (`peer-invoke`) handed off live with `peer` is delivered by the broker itself, through the
 * platform's delivery seam (`peerIntentReceiver`), and settled in its scope; every other intent, and
 * every peer call handed off without `peer`, stays the drain's.
 *
 * Driven against a real scope on both adapters, with the platform's broker wiring. The suite plays the
 * platform twice over, with no I/O inside the broker: the **peer seam** (`setPeer`) is a target that
 * records one effect per idempotency key and answers what it recorded, as a target's door does; and the
 * **drain** (`setDrive`, run after the pass, as the mode suite runs it) calls the same target, keyed by
 * the intent's id, and settles what it answered. So a call made twice, by one path or by both, shows as
 * a second effect if anything runs it twice.
 *
 * What must hold:
 * - **the three outcomes**: a call is a pending intent (the receipt) the moment the caller commits; the
 *   broker settles it done with `peer-call.done`, or refused with its code and `peer-call.refused`,
 *   once each; a transient answer is journaled pending and retried;
 * - **a crash at every step** loses nothing and runs nothing twice: before the call, between the call
 *   and the settle, and after the settle (the intent found settled);
 * - **order**: calls committed in order are delivered in that order;
 * - **a switch flipped with deliveries in flight**, either way: what was handed off keeps the receiver
 *   it was owed, and every call has exactly one effect and one outcome, whichever path ran it, the drain
 *   and the broker both reaching for it included;
 * - **the way back**: where the seam says the platform will not deliver it here, the call is the
 *   drain's, through the live receiver.
 *
 * The authority re-check is the seam's, so it is held where the platform's own seam runs end to end
 * (`packages/control-plane-api/test/broker-peer-delivery.test.ts`), not here.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  isUndecodablePlatformRequest,
  PEER_CALL_DONE,
  PEER_CALL_REFUSED,
  PEER_INVOKE_KIND,
  PLATFORM_REQUEST_ENTITY_TYPE,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type DrainedEvent,
  type PlatformRequest,
  type PlatformRequestEntry,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { messagesOf, ulid, type BrokerMessage, type HandOffOptions, type PeerIntentAnswer, type PlatformRequestSettle, type ScopeHost } from '@substrat-run/kernel';
import type { DriveHandler } from './broker-mode-suite.js';

/** The platform's delivery of one queued peer call, as the broker's seam asks it. Must do no I/O. */
export type PeerDeliverHandler = (ask: { tenantId: string; scopeId: string; request: PlatformRequestEntry }) => Promise<PeerIntentAnswer>;

export interface BrokerPeerFixture {
  host: ScopeHost;
  /** Tell a scope it is live, with its peer calls the broker's (`peer`) or the drain's. */
  applyMode(tenant: TenantId, scope: ScopeId, peer: boolean): Promise<void>;
  /** Hand messages to the tenant's broker directly, under whatever mode `options` says (none: no mode). */
  handOff(tenant: TenantId, messages: BrokerMessage[], options?: HandOffOptions): Promise<void>;
  /** One delivery pass of the tenant's broker with every retry already due; then the live receiver's asks, answered by the drive. */
  deliverDue(tenant: TenantId): Promise<void>;
  setDrive(handler: DriveHandler): void;
  setPeer(handler: PeerDeliverHandler): void;
  cleanup(): Promise<void>;
}

type Answer = { refuse?: string; pendingFor?: number };

export function brokerPeerContractSuite(adapterName: string, makeFixture: () => Promise<BrokerPeerFixture>): void {
  describe(`a queued peer call delivered by the broker (D-90, K-74): ${adapterName}`, () => {
    let fixture: BrokerPeerFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());

    /** The target: one effect per key, in the order they ran, and the answer each key recorded. */
    const effects: string[] = [];
    const recorded = new Map<string, Answer>();
    /** Every call that reached the target, by whichever path, in order. */
    const calls: { key: string; path: 'broker' | 'drain' }[] = [];
    /** Steps that crash: before the call reaches the target, and after it ran but before its answer came back. */
    const crash = { before: 0, after: 0 };
    /** The seam's answer for the next calls, before the target is reached: the platform has the call back. */
    let notOwned = false;
    /** The platform's delivery answers held (a paused team, a held scope or tenant). */
    let held = false;
    /** How many more times a key's call answers pending before it answers done. */
    const pendingLeft = new Map<string, number>();

    const target = (key: string, payload: unknown, path: 'broker' | 'drain'): Answer => {
      calls.push({ key, path });
      if (!recorded.has(key)) {
        effects.push(key);
        const input = (payload as { input?: Answer }).input ?? {};
        recorded.set(key, input);
        if (input.pendingFor) pendingLeft.set(key, input.pendingFor);
      }
      return recorded.get(key)!;
    };
    /** What the platform settles for an answer, as `peerInvokeHandler` would. */
    const settleOf = (request: PlatformRequest, answer: Answer): PlatformRequestSettle => {
      const payload = request.payload as { vertical: string; operation: string };
      const left = pendingLeft.get(request.id) ?? 0;
      if (left > 0) {
        pendingLeft.set(request.id, left - 1);
        return { status: 'pending', lastError: 'the target answered 503' };
      }
      const refused = answer.refuse !== undefined;
      return {
        status: refused ? 'failed' : 'done',
        ...(refused ? { lastError: 'refused at the door', failure: { origin: 'platform', code: answer.refuse as never, permission: null } } : { result: { invoked: payload.operation } }),
        event: {
          type: refused ? PEER_CALL_REFUSED : PEER_CALL_DONE,
          entity: { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id },
          payload: {
            request: request.id,
            vertical: payload.vertical,
            operation: payload.operation,
            attempts: request.attempts + 1,
            code: refused ? (answer.refuse ?? null) : null,
            gaveUp: false,
          },
        },
      } as PlatformRequestSettle;
    };

    /** The drain: every pending peer call of the scope, through the same target, settled. */
    const drain = async (t: TenantId, s: ScopeId): Promise<void> => {
      for (const r of await host.listPlatformRequests(t, s)) {
        if (isUndecodablePlatformRequest(r) || r.status !== 'pending' || r.kind !== PEER_INVOKE_KIND) continue;
        await host.settlePlatformRequest(t, s, r.id, settleOf(r, target(r.id, r.payload, 'drain')));
      }
    };

    /** `peer: null`: no mode at all, so the scope hands nothing off itself. */
    const fresh = async (peer: boolean | null): Promise<{ t: TenantId; s: ScopeId }> => {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `peer-${t.slice(-6).toLowerCase()}`, name: 'Peer' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'broker-vertical' });
      await host.admin.activateScope(staff, t, s);
      if (peer !== null) await fixture.applyMode(t, s, peer);
      return { t, s };
    };
    /** Queue one call in the caller's own transaction: its id is the receipt. */
    const queue = async (t: TenantId, s: ScopeId, input: Answer = {}) =>
      (await host.getScope(alice, t, s)).invoke<string>('platform/request', {
        kind: PEER_INVOKE_KIND,
        payload: { vertical: 'answering-app', operation: 'doc/write', input },
      });
    const status = async (t: TenantId, s: ScopeId, id: string) =>
      (await host.listPlatformRequestHistory(t, s, { kind: PEER_INVOKE_KIND })).find((r) => r.id === id);
    /** The outcome events in the calling scope: [type, request, code]. */
    const outcomes = async (t: TenantId, s: ScopeId) =>
      ((await host.admin.readUndrainedEvents(staff, t, s, 500)) as DrainedEvent[])
        .filter((e) => e.type === PEER_CALL_DONE || e.type === PEER_CALL_REFUSED)
        .map((e) => [e.type, (e.payload as { request: string }).request, (e.payload as { code: string | null }).code]);

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      fixture.setDrive(async (ask) => {
        await drain(tenantId.parse(ask.tenantId), scopeId.parse(ask.scopeId));
        return 'driven';
      });
      fixture.setPeer(async ({ request }) => {
        // The suite queues no row that fails to decode; the platform's step refuses one (control-plane-api's suite).
        if (isUndecodablePlatformRequest(request) || request.decodeError !== undefined) return { owned: false };
        if (notOwned) return { owned: false };
        if (held) return { deferred: true, reason: 'the team is paused' };
        if (crash.before > 0) {
          crash.before--;
          throw new Error('the broker stopped before the call left');
        }
        const answer = target(request.id, request.payload, 'broker');
        if (crash.after > 0) {
          crash.after--;
          throw new Error('the broker stopped after the target ran, before its answer was settled');
        }
        return { settle: settleOf(request, answer) };
      });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('a call is a receipt at commit, then done once with its outcome event, by the broker alone', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s);
      expect(await status(t, s, id)).toMatchObject({ status: 'pending' });
      await fixture.deliverDue(t);
      expect(await status(t, s, id)).toMatchObject({ status: 'done', result: { invoked: 'doc/write' } });
      expect(calls.filter((c) => c.key === id)).toEqual([{ key: id, path: 'broker' }]);
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, id, null]]);
      // Delivered: a later pass asks nothing more.
      await fixture.deliverDue(t);
      expect(calls.filter((c) => c.key === id)).toHaveLength(1);
    });

    it('a refusal settles at once with its code, and is not retried', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s, { refuse: 'permission_denied' });
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);
      expect(await status(t, s, id)).toMatchObject({ status: 'failed', failure: { code: 'permission_denied' } });
      expect(calls.filter((c) => c.key === id)).toHaveLength(1);
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_REFUSED, id, 'permission_denied']]);
    });

    it('a transient answer is journaled pending and retried, and settles once', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s, { pendingFor: 1 });
      await fixture.deliverDue(t);
      expect(await status(t, s, id)).toMatchObject({ status: 'pending', attempts: 1, lastError: 'the target answered 503' });
      expect(await outcomes(t, s)).toEqual([]);
      await fixture.deliverDue(t);
      expect(await status(t, s, id)).toMatchObject({ status: 'done', attempts: 2 });
      expect(effects.filter((k) => k === id)).toHaveLength(1);
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, id, null]]);
    });

    it('a crash before the call, and one between the call and the settle, run the call once', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s);
      crash.before = 1;
      await fixture.deliverDue(t);
      expect(effects.filter((k) => k === id)).toHaveLength(0);
      expect(await status(t, s, id)).toMatchObject({ status: 'pending', attempts: 0 });
      crash.after = 1;
      await fixture.deliverDue(t);
      // The target ran; its answer never came back, so nothing is settled.
      expect(effects.filter((k) => k === id)).toHaveLength(1);
      expect(await status(t, s, id)).toMatchObject({ status: 'pending', attempts: 0 });
      await fixture.deliverDue(t);
      // Called again under the same key: the target's recorded answer, and no second effect.
      expect(calls.filter((c) => c.key === id)).toHaveLength(2);
      expect(effects.filter((k) => k === id)).toHaveLength(1);
      expect(await status(t, s, id)).toMatchObject({ status: 'done' });
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, id, null]]);
    });

    it('after a settle another path made, the broker calls nothing and writes no second outcome', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s);
      // The drain's backstop reaches it first (or the broker settled and stopped before it recorded so).
      await drain(t, s);
      await fixture.deliverDue(t);
      expect(calls.filter((c) => c.key === id)).toEqual([{ key: id, path: 'drain' }]);
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, id, null]]);
    });

    it('delivers calls in the order they were committed', async () => {
      const { t, s } = await fresh(true);
      const ids = [await queue(t, s), await queue(t, s), await queue(t, s)];
      await fixture.deliverDue(t);
      expect(calls.filter((c) => ids.includes(c.key)).map((c) => c.key)).toEqual(ids);
    });

    it('a switch flipped off with calls in flight: each keeps its path, each runs once', async () => {
      const { t, s } = await fresh(true);
      const before = await queue(t, s);
      await fixture.applyMode(t, s, false);
      const after = await queue(t, s);
      await fixture.deliverDue(t);
      expect(calls.filter((c) => c.key === before)).toEqual([{ key: before, path: 'broker' }]);
      expect(calls.filter((c) => c.key === after).map((c) => c.path)).toEqual(['drain']);
      expect(effects.filter((k) => k === before || k === after)).toEqual([before, after]);
      expect((await outcomes(t, s)).map((o) => o[1]).sort()).toEqual([before, after].sort());
    });

    it('a switch flipped on with calls in flight: each keeps its path, each runs once', async () => {
      const { t, s } = await fresh(false);
      const before = await queue(t, s);
      await fixture.applyMode(t, s, true);
      const after = await queue(t, s);
      await fixture.deliverDue(t);
      // The drain the live receiver asked for runs every pending call; the broker's settled first, so only `before` is the drain's.
      expect(calls.filter((c) => c.key === after)).toEqual([{ key: after, path: 'broker' }]);
      expect(calls.filter((c) => c.key === before)).toEqual([{ key: before, path: 'drain' }]);
      expect(effects.filter((k) => k === before || k === after).sort()).toEqual([before, after].sort());
      expect((await outcomes(t, s)).map((o) => o[1]).sort()).toEqual([before, after].sort());
    });

    it('going live, a scope hands over the calls it already held, and each is the broker’s, once', async () => {
      const { t, s } = await fresh(null);
      // One settled before, which stays as it is; two the drain never got to, with another kind between them.
      const settled = await queue(t, s);
      await drain(t, s);
      const held = await queue(t, s);
      const other = await (await host.getScope(alice, t, s)).invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
      const next = await queue(t, s);
      await fixture.applyMode(t, s, true);
      await fixture.deliverDue(t);
      expect(calls.filter((c) => [settled, held, next, other].includes(c.key))).toEqual([
        { key: settled, path: 'drain' }, { key: held, path: 'broker' }, { key: next, path: 'broker' },
      ]);
      expect((await outcomes(t, s)).map((o) => o[1])).toEqual([settled, held, next]);
    });

    it('the drain and the broker both running one call make one effect and one outcome', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s);
      // The broker's call lands at the target and its answer is lost; the drain then runs the call and settles it.
      crash.after = 1;
      await fixture.deliverDue(t);
      await drain(t, s);
      await fixture.deliverDue(t);
      expect(calls.filter((c) => c.key === id).map((c) => c.path)).toEqual(['broker', 'drain']);
      expect(effects.filter((k) => k === id)).toHaveLength(1);
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, id, null]]);
    });

    it('a call the platform will not deliver here is the drain’s, through the live receiver', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s);
      notOwned = true;
      try {
        await fixture.deliverDue(t);
      } finally {
        notOwned = false;
      }
      expect(calls.filter((c) => c.key === id)).toEqual([{ key: id, path: 'drain' }]);
      expect(await status(t, s, id)).toMatchObject({ status: 'done' });
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, id, null]]);
    });

    it('with the switch off, a call handed off with no mode, or a mode the broker cannot read, is the drain’s alone', async () => {
      const { t, s } = await fresh(null);
      const bare = await queue(t, s);
      const unread = await queue(t, s);
      const asOf = (id: string) =>
        messagesOf('intent', [{ id, kind: PEER_INVOKE_KIND, payload: JSON.stringify({ vertical: 'answering-app', operation: 'doc/write', input: {} }), requested_at: new Date().toISOString() }], { tenantId: t, scopeId: s })[0]!;
      await fixture.handOff(t, [asOf(bare)]);
      // A mode no live spelling reads (as a writer from another release could store): cast, since the type allows only `live`.
      await fixture.handOff(t, [asOf(unread)], { mode: 'live+peer+lake' } as unknown as HandOffOptions);
      const asked: string[] = [];
      fixture.setDrive(async (ask) => {
        asked.push(ask.intentId);
        await drain(tenantId.parse(ask.tenantId), scopeId.parse(ask.scopeId));
        return 'driven';
      });
      await fixture.deliverDue(t);
      await fixture.deliverDue(t);
      // The peer receiver never ran either: each was called once, by the drain, and the drain asked once each.
      expect(calls.filter((c) => c.key === bare || c.key === unread)).toEqual([
        { key: bare, path: 'drain' },
        { key: unread, path: 'drain' },
      ]);
      const mine = asked.filter((id) => id === bare || id === unread);
      expect(new Set(mine).size).toBe(mine.length);
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, bare, null], [PEER_CALL_DONE, unread, null]]);
    });

    it('a held call (a paused team, a held scope) waits at the broker, spending nothing, and goes once the hold lifts', async () => {
      const { t, s } = await fresh(true);
      const id = await queue(t, s);
      held = true;
      try {
        await fixture.deliverDue(t);
        await fixture.deliverDue(t);
      } finally {
        held = false;
      }
      expect(calls.filter((c) => c.key === id)).toEqual([]);
      expect(await status(t, s, id)).toMatchObject({ status: 'pending', attempts: 0 });
      await fixture.deliverDue(t);
      expect(calls.filter((c) => c.key === id)).toEqual([{ key: id, path: 'broker' }]);
      expect(await status(t, s, id)).toMatchObject({ status: 'done', attempts: 1 });
      expect(await outcomes(t, s)).toEqual([[PEER_CALL_DONE, id, null]]);
    });

    it('any other intent of a scope with peer on stays the drain’s', async () => {
      const { t, s } = await fresh(true);
      const other = await (await host.getScope(alice, t, s)).invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
      let asked = 0;
      fixture.setDrive(async (ask) => {
        if (ask.intentId === other) asked++;
        await drain(tenantId.parse(ask.tenantId), scopeId.parse(ask.scopeId));
        return 'driven';
      });
      await fixture.deliverDue(t);
      expect(asked).toBeGreaterThan(0);
      expect(calls.some((c) => c.key === other)).toBe(false);
    });
  });
}
