/**
 * D-90 (§5): the staff read of the queued peer calls that would still need the drain. The directory, the
 * journal and the broker's lists are fakes; the read over a real broker is `idle-day/queued-calls.test.ts`.
 */
import { SELF } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { PEER_INVOKE_KIND, platformActorId, type PlatformRequestEntry, type Scope, type TenantId } from '@substrat-run/contracts';
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER } from '@substrat-run/control-plane-api';
import { LIVE_RECEIVER, PEER_RECEIVER, ulid } from '@substrat-run/kernel';
import { ReadinessNotFound } from '../src/delivery-readiness-read.js';
import { readPeerRetirement, YOUNG_CALL_MS, type PeerRetirementDeps } from '../src/peer-retirement-read.js';

const tenantId = ulid() as TenantId;
const APP = 'acme/shop';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const at = (ms: number) => new Date(NOW - ms).toISOString();
const OWNED = { mode: 'live' as const, peer: true as const };

const install = (over: Partial<Scope> = {}): Scope =>
  ({ id: ulid(), tenantId, vertical: APP, status: 'active', kind: 'install', forkedFrom: null, slug: 'shop', servingRef: 'shop-serving', ...over }) as Scope;
const call = (over: object = {}) =>
  ({ id: ulid(), kind: PEER_INVOKE_KIND, status: 'pending', attempts: 2, requestedAt: at(3_600_000), payload: {}, result: null, lastError: null, ...over }) as unknown as PlatformRequestEntry;

/** What a broker's lists answer for these calls, per receiver. */
interface Lists { queued?: Record<string, PlatformRequestEntry[]>; dead?: Record<string, PlatformRequestEntry[]> }
const delivery = (scope: Scope, c: PlatformRequestEntry, receiver: string) =>
  ({ messageId: c.id, receiver, kind: 'intent', type: PEER_INVOKE_KIND, scopeId: scope.id, committedAt: at(0), key: null, attempts: 1, lastStatus: null, traceId: null, invocationId: null });

const read = (scopes: Scope[], journal: PlatformRequestEntry[], lists: Lists = {}, over: Partial<PeerRetirementDeps> & { settledSince?: string[]; down?: boolean } = {}, scopeIds?: string[]) =>
  readPeerRetirement({
    admin: { listScopes: async () => scopes } as never,
    actor: platformActorId.parse(ulid()),
    now: NOW,
    deliveryOf: async () => OWNED,
    finishesOf: async () => true,
    handsOverOf: async () => false,
    environmentOf: async () => null,
    clientFor: async (s) => ({
      listPlatformRequestPage: async () => {
        if (over.down) throw new Error('unreachable');
        return { requests: journal, next: null };
      },
      getPendingPlatformRequest: async (_t, _s, id) => (over.settledSince?.includes(id) ? null : journal.find((c) => c.id === id)!),
      brokerQueue: async (_t, { receiver }) => ({
        totals: { depth: 0, oldestAt: null, pausedReceivers: 0, deadLetters: 0 }, held: 0, receivers: [],
        deliveries: (lists.queued?.[receiver] ?? []).map((c) => ({ ...delivery(s, c, receiver), receivedAt: at(0), wait: 'retry', nextAt: at(0), ttlEndsAt: null, repeatSafe: true })),
      }),
      brokerDeadLetters: async (_t, { receiver }) => ({
        entries: (lists.dead?.[receiver] ?? []).map((c) => ({ ...delivery(s, c, receiver), deadAt: at(0), expiresAt: at(-1), resends: 0 })),
      }),
    }),
    ...over,
  }, { tenantId, app: APP, ...(scopeIds ? { scopeIds } : {}) } as never);

describe('what would still need the drain for an app\'s queued peer calls', () => {
  it('names each call its broker does not hold, and why; one it holds, one on its way and one just settled need nothing', async () => {
    const [held, back, dead, lost, young, settled] = [call(), call(), call(), call(), call({ requestedAt: at(YOUNG_CALL_MS - 1) }), call()];
    const bad = { undecodable: true, id: ulid(), kind: PEER_INVOKE_KIND, status: null, attempts: 'x', requestedAt: null, decodeError: 'status' } as unknown as PlatformRequestEntry;
    const scope = install();
    const r = await read([scope], [held!, back!, dead!, lost!, young!, settled!, bad, call({ kind: 'provision-reconcile' })], {
      queued: { [PEER_RECEIVER]: [held!], [LIVE_RECEIVER]: [back!] }, dead: { [PEER_RECEIVER]: [dead!] },
    }, { settledSince: [settled!.id!] });
    expect(r).toMatchObject({
      ready: false, gaps: [], needs: { 'handed-back': 1, 'dead-letter': 1, 'not-at-broker': 1, undecodable: 1, 'not-the-brokers': 0 },
      scopes: [{ scopeId: scope.id, owner: 'broker', retired: false, pending: 6, atBroker: 1, young: 1 }],
    });
    expect(r.scopes[0]!.needs.map((n) => [n.id, n.why])).toEqual([[back!.id, 'handed-back'], [dead!.id, 'dead-letter'], [lost!.id, 'not-at-broker'], [bad.id, 'undecodable']]);
  });

  it('is ready only where every install\'s calls are its broker\'s and everything was read', async () => {
    expect(await read([install()], [])).toMatchObject({ ready: true, gaps: [] });
    // A named environment's count as an install's do; a copy no environment names has none to deliver.
    const staging = install({ kind: 'preview', slug: 'shop--staging' } as never);
    expect(await read([staging], [], {}, { environmentOf: async () => 'staging' })).toMatchObject({ ready: true, scopes: [{ owner: 'broker', environment: 'staging' }] });
    expect(await read([staging], [], {}, { environmentOf: async () => 'staging', deliveryOf: async () => ({ mode: 'live' }) })).toMatchObject({ ready: false, scopes: [{ owner: 'not-named' }] });
    expect(await read([install(), install({ kind: 'fork', forkedFrom: ulid() } as never)], [])).toMatchObject({ ready: true });
    expect(await read([install()], [call()], {}, { deliveryOf: async () => ({ mode: 'live' }) })).toMatchObject({ ready: false, needs: { 'not-the-brokers': 1 }, scopes: [{ owner: 'not-named' }] });
    expect(await read([install()], [], {}, { deliveryOf: async () => ({ mode: 'off' }) })).toMatchObject({ ready: false, scopes: [{ owner: 'version-not-proven' }] });
    // An older broker may hand a call back without naming it, so the drain stays its backstop.
    expect(await read([install()], [], {}, { finishesOf: async () => false })).toMatchObject({ ready: false, scopes: [{ owner: 'broker', brokerFinishes: false }] });
    // A suspended install's calls wait for it; an archived one's are not read.
    expect(await read([install({ status: 'suspended' }), install({ status: 'archived' })], [call()])).toMatchObject({ ready: false, needs: { 'not-at-broker': 1 }, scopes: [{ pending: 1 }] });
    expect(await read([install()], [], {}, { down: true })).toMatchObject({ ready: false, gaps: [expect.stringContaining('unreachable')] });
    expect(await read([], [])).toMatchObject({ ready: false });
    await expect(read([install()], [], {}, {}, [ulid()])).rejects.toThrow(ReadinessNotFound);
  });

  it('is staff only, and refuses a query it cannot read', async () => {
    const url = `https://cp.test/api/delivery-broker/peer-retirement?tenantId=${tenantId}&app=${APP}`;
    const staff = { [DEV_ACTOR_HEADER]: ulid() };
    expect((await SELF.fetch(url)).status).toBe(401);
    expect((await SELF.fetch(url, { headers: { [SERVICE_TOKEN_HEADER]: 'test-service-token' } })).status).toBe(403);
    expect((await SELF.fetch(`https://cp.test/api/delivery-broker/peer-retirement?app=${APP}`, { headers: staff })).status).toBe(400);
  });
});
