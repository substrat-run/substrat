import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { INERT_SCOPE_REASON, ulid } from '@substrat-run/kernel';
import {
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  platformRequestId,
  type PlatformRequest,
  type PlatformRequestEntry,
  type UndecodablePlatformRequest,
  type EntitlementGrant,
  type ScopeId,
  type TenantId,
  ARCHIVE_SCOPE_KIND,
  connectorDispatchKind,
  MODEL_USAGE_KIND,
  SEND_EMAIL_KIND,
  PEER_INVOKE_KIND,
  PROVISION_SIBLING_KIND,
  PROVISION_TENANT_KIND,
  SET_ENTITLEMENTS_KIND,
  SWEEP_RUNS_KIND,
  substratError,
  z,
  modelUsageLine,
  SCHEDULE_PULSE_MINUTES,
} from '@substrat-run/contracts';
import {
  drainScopePlatformRequests,
  MAX_PLATFORM_REQUEST_ATTEMPTS,
  provisionSiblingHandler,
  provisionChildHandler,
  archiveScopeHandler,
  provisionTenantHandler,
  setEntitlementsHandler,
  CarriedStateBusy,
  connectorDispatchHandler,
  modelUsageHandler,
  modelBackstopAt,
  modelBackstopRequestId,
  MODEL_BACKSTOP_OPERATION,
  sweepRunsHandler,
  type PlatformDrainOptions,
  type PlatformRequestHandler,
  type PlatformRequestOutcome,
  ControlPlaneError,
  VerticalClient,
} from '../src/index.js';
import { PLATFORM_REQUEST_HOLD_CEILING, UNSETTLEABLE_IDS } from '../src/platform-drain.js';

/** A primary install's kind and lineage, and a clean-room preview's (#2005). */
const INSTALL = { kind: 'app', forkedFrom: null };
const PREVIEW = { kind: 'preview', forkedFrom: null };
/** A live scope under a live tenant (#1713); the drain defers anything else. */
const LIVE = { scope: 'active', tenant: 'active' } as const;

/** A minimal well-formed intent row for the dispatcher tests. */
function intent(kind: string, over: Partial<PlatformRequest> = {}): PlatformRequest {
  return {
    id: platformRequestId.parse(ulid()),
    kind,
    payload: {},
    requestedBy: principalId.parse(ulid()),
    status: 'pending',
    attempts: 0,
    lastError: null,
    result: null,
    requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'],
    settledAt: null,
    ...over,
  };
}

/** A fake VerticalClient transport that records settlements. */
function fakeTransport(pending: PlatformRequestEntry[]) {
  const settled: Array<{ id: string; status: string; result?: unknown; lastError?: string | null }> = [];
  const client = {
    listPlatformRequests: async () => pending,
    settlePlatformRequest: async (
      _t: unknown,
      _s: unknown,
      id: string,
      outcome: { status: string; result?: unknown; lastError?: string | null },
    ) => {
      settled.push({ id, ...outcome });
    },
  } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>;
  return { client, settled };
}

/**
 * #3365: a vertical whose room for routed deliveries is smaller than its backlog. The journal holds
 * at most `room` pending intents; the rest of the backlog waits as due deliveries, and the vertical's
 * refill (`routeDueDeliveries`) routes them into whatever room the drain's settles made.
 */
function verticalWithBacklog(room: number, backlog: number) {
  const KIND = connectorDispatchKind('acme.media');
  const journal = new Map<string, PlatformRequest>();
  const due = Array.from({ length: backlog }, (_, i) => `event-${i}`);
  let refills = 0;
  const route = () => {
    let routed = 0;
    while (due.length > 0 && [...journal.values()].filter((r) => r.status === 'pending').length < room) {
      const row = intent(KIND, { payload: { event: due.shift() } });
      journal.set(row.id, row);
      routed += 1;
    }
    return { routed, awaitingRoom: due.length };
  };
  route();
  const client = {
    listPlatformRequests: async () => [...journal.values()].filter((r) => r.status === 'pending').map((r) => ({ ...r })),
    settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: PlatformRequest['status']; lastError?: string | null }) => {
      const row = journal.get(id)!;
      journal.set(id, { ...row, status: o.status, attempts: row.attempts + 1, lastError: o.lastError ?? null });
    },
    routeDueDeliveries: async () => {
      refills += 1;
      return route();
    },
  };
  return { KIND, journal, due, client, refills: () => refills };
}

describe('drainScopePlatformRequests — a backlog larger than the room (#3365)', () => {
  const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE };

  it('drains it in one drain: each round settles, the refill routes into the room made, and the next round runs them', async () => {
    const v = verticalWithBacklog(3, 8);
    const delivered: unknown[] = [];
    const handler: PlatformRequestHandler = async (_ctx, request) => {
      delivered.push((request.payload as { event: string }).event);
      return { status: 'done' };
    };
    const report = await drainScopePlatformRequests(v.client, ctx, { [v.KIND]: handler }, { rounds: 10 });
    expect(delivered).toEqual(Array.from({ length: 8 }, (_, i) => `event-${i}`));
    expect(report).toEqual({ drained: 8, done: 8, failed: 0, pending: 0 });
    expect(v.due).toEqual([]);
    // One drain is still one listing when the caller asks for one, as the sweep does.
    const single = verticalWithBacklog(3, 8);
    expect(await drainScopePlatformRequests(single.client, ctx, { [single.KIND]: handler })).toEqual({ drained: 3, done: 3, failed: 0, pending: 0 });
    expect(single.refills()).toBe(0);
  });

  it('a refusal of the refill is logged with its scope and does not fail the pass; a deployment without the route is skipped quietly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const run = async (refill: () => Promise<unknown>) => {
        const v = verticalWithBacklog(3, 4);
        const client = { ...v.client, routeDueDeliveries: refill };
        const handler: PlatformRequestHandler = async () => ({ status: 'done' });
        return drainScopePlatformRequests(client as never, ctx, { [v.KIND]: handler }, { rounds: 2 });
      };
      expect(await run(async () => { throw new ControlPlaneError(403, 'refused'); })).toMatchObject({ done: 3 });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.parse(warn.mock.calls[0]![0] as string)).toMatchObject({ event: 'route-due.failed', tenantId: ctx.tenantId, scopeId: ctx.scopeId, status: 403 });
      // The client turns 404 and 501 into null before it reaches the drain: nothing to log.
      warn.mockClear();
      expect(await run(async () => null)).toMatchObject({ done: 3 });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('a failing endpoint is tried once per drain, gives up visibly at the ceiling, and a re-drive delivers it', async () => {
    const v = verticalWithBacklog(3, 3);
    let up = false;
    const calls: string[] = [];
    const handler: PlatformRequestHandler = async (_ctx, request) => {
      calls.push(request.id);
      if (!up) throw new Error("no live 'acme.media' connection");
      return { status: 'done' };
    };
    const failures: unknown[] = [];
    const opts = { rounds: 10, maxAttempts: 2, recordFailure: (f: unknown) => failures.push(f) };
    // Nothing settled out of pending, so no room was made and the re-list finds nothing new: no loop.
    expect(await drainScopePlatformRequests(v.client, ctx, { [v.KIND]: handler }, opts)).toEqual({ drained: 3, done: 0, failed: 0, pending: 3 });
    expect(calls).toHaveLength(3);
    expect(v.refills()).toBe(0);
    // The second drain reaches the ceiling: failed, each with an operator's row.
    expect(await drainScopePlatformRequests(v.client, ctx, { [v.KIND]: handler }, opts)).toMatchObject({ failed: 3 });
    expect(failures).toHaveLength(3);
    expect(failures[0]).toMatchObject({ operation: `intent.${v.KIND}`, stage: 'attempt-ceiling' });
    // The re-drive (`retryPlatformRequest`): back to pending with a fresh ceiling, and delivered.
    const [first] = [...v.journal.values()];
    v.journal.set(first!.id, { ...first!, status: 'pending', attempts: 0 });
    up = true;
    expect(await drainScopePlatformRequests(v.client, ctx, { [v.KIND]: handler }, opts)).toMatchObject({ done: 1, failed: 0 });
  });

  it('stops at its deadline between intents and says there is more', async () => {
    const v = verticalWithBacklog(3, 3);
    let now = 1_000;
    const handler: PlatformRequestHandler = async () => {
      now += 600;
      return { status: 'done' };
    };
    const report = await drainScopePlatformRequests(v.client, ctx, { [v.KIND]: handler }, {
      rounds: 10,
      deadline: 2_000,
      now: () => new Date(now),
    });
    expect(report).toEqual({ drained: 2, done: 2, failed: 0, pending: 0, more: true });
  });
});

/**
 * #4183: a vertical that answers its pending intents a page of `size` at a time, as a paged
 * deployment does: oldest first, with the scope's whole pending count on every page.
 */
function pagedVertical(rows: PlatformRequest[], size: number) {
  const journal = new Map(rows.map((r) => [r.id, r]));
  const pages: number[] = [];
  const client = {
    listPlatformRequests: async () => {
      throw new Error('a paged drain never reads the whole list');
    },
    listPlatformRequestPage: async (_t: unknown, _s: unknown, after: string | null) => {
      const pending = [...journal.values()].filter((r) => r.status === 'pending');
      const from = after === null ? 0 : rows.findIndex((r) => r.id === after) + 1;
      const rest = rows.slice(from).filter((r) => journal.get(r.id)!.status === 'pending');
      const requests = rest.slice(0, size);
      pages.push(requests.length);
      return { requests, next: rest.length > size ? requests.at(-1)!.id : null, pending: pending.length };
    },
    settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: PlatformRequest['status'] }) => {
      journal.set(id, { ...journal.get(id)!, status: o.status });
    },
  };
  return { client, pages };
}

describe('drainScopePlatformRequests — the pending read in pages (#4183)', () => {
  const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE };
  const done: PlatformRequestHandler = async () => ({ status: 'done' });

  it('drains a backlog larger than a page in one drain, and no read carries more than a page', async () => {
    const v = pagedVertical(Array.from({ length: 5 }, () => intent('k')), 2);
    expect(await drainScopePlatformRequests(v.client, ctx, { k: done })).toEqual({ drained: 5, done: 5, failed: 0, pending: 0 });
    expect(v.pages).toEqual([2, 2, 1]);
  });

  it('stops at its deadline before reading a later page', async () => {
    const v = pagedVertical(Array.from({ length: 5 }, () => intent('k')), 2);
    let now = 1_000;
    const slow: PlatformRequestHandler = async () => ((now += 600), { status: 'done' });
    const report = await drainScopePlatformRequests(v.client, ctx, { k: slow }, { deadline: 2_000, now: () => new Date(now) });
    expect(report).toEqual({ drained: 2, done: 2, failed: 0, pending: 0, more: true });
    expect(v.pages).toEqual([2]);
  });

  it('ends a walk whose cursor does not advance, and stops at the page cap with more', async () => {
    const rows = [intent('k'), intent('k')];
    let reads = 0;
    const stuck = {
      listPlatformRequests: async () => [],
      listPlatformRequestPage: async () => (reads++, { requests: rows, next: rows[1]!.id, pending: 9 }),
      settlePlatformRequest: async () => {},
    };
    expect(await drainScopePlatformRequests(stuck, ctx, { k: done })).toMatchObject({ drained: 2 });
    expect(reads).toBe(2);
    const v = pagedVertical(Array.from({ length: 5 }, () => intent('k')), 1);
    expect(await drainScopePlatformRequests(v.client, ctx, { k: done }, { maxPages: 2 })).toEqual({ drained: 2, done: 2, failed: 0, pending: 0, more: true });
    expect(v.pages).toEqual([1, 1]);
  });

  it("judges a crowded scope by its whole pending count, not by one page's", async () => {
    const young = new Date().toISOString() as PlatformRequest['requestedAt'];
    const v = pagedVertical(Array.from({ length: PLATFORM_REQUEST_HOLD_CEILING }, () => intent('k', { requestedAt: young })), 2);
    const report = await drainScopePlatformRequests(v.client, ctx, { k: done }, { holdFrom: '2000-01-01T00:00:00.000Z' });
    // The first page is judged by the scope's 16 and run; its settles leave the scope below the
    // ceiling, so the later pages are held as any uncrowded scope's are.
    expect(report).toMatchObject({ drained: 2, crowded: 2, leftToScope: PLATFORM_REQUEST_HOLD_CEILING - 2 });
  });

  // D-90 (§5): `brokerPeerHold.retired`, as `brokerPeerHoldOf` gives it where the drain runs no peer call any more.
  describe('a scope whose queued peer calls the drain runs no more', () => {
    const old = '2026-12-01T10:00:00.000Z' as PlatformRequest['requestedAt'];
    const overdueBefore = '2026-12-01T11:00:00.000Z';
    const hold = (returned: readonly string[] = []) =>
      ({ from: '1970-01-01T00:00:00.000Z', returned: new Set(returned), retired: { overdueBefore } });

    it('leaves each to the broker whatever its age, counts the old ones, and runs one handed back and every other kind', async () => {
      const [late, young, back, other] = [
        intent(PEER_INVOKE_KIND, { requestedAt: old }), intent(PEER_INVOKE_KIND), intent(PEER_INVOKE_KIND), intent('k', { requestedAt: old }),
      ];
      const ran: string[] = [];
      const run: PlatformRequestHandler = async (_c, r) => (ran.push(r.id), { status: 'done' });
      const v = pagedVertical([late!, young!, back!, other!], 10);
      // A kick's own hold beside it neither judges a peer call nor keeps the one handed back.
      const report = await drainScopePlatformRequests(v.client, ctx, { k: run, [PEER_INVOKE_KIND]: run }, {
        brokerHoldFrom: overdueBefore, brokerPeerHold: hold([back!.id]),
      });
      expect(ran).toEqual([back!.id, other!.id]);
      expect(report).toMatchObject({ done: 2, pending: 2, peerLeftToBroker: 2, leftToBroker: 2, peerOverdue: 1 });
    });

    it('says which calls its caller follows by name have settled, and nothing of it when it did not read them all', async () => {
      const gone = intent(PEER_INVOKE_KIND);
      const [back, left] = [intent(PEER_INVOKE_KIND), intent(PEER_INVOKE_KIND)];
      const named = (opts: PlatformDrainOptions) => drainScopePlatformRequests(pagedVertical([back!, left!], 1).client, ctx, { [PEER_INVOKE_KIND]: done }, {
        brokerPeerHold: hold([back!.id]), peerNames: [gone!.id, back!.id, left!.id], ...opts,
      });
      expect((await named({})).peerNamesSettled).toEqual([gone!.id, back!.id]);
      expect(await named({ maxPages: 1 })).toMatchObject({ more: true });
      expect((await named({ maxPages: 1 })).peerNamesSettled).toBeUndefined();
    });

    it('leaves them to the broker in a scope near the pending cap too', async () => {
      const v = pagedVertical(Array.from({ length: PLATFORM_REQUEST_HOLD_CEILING }, () => intent(PEER_INVOKE_KIND, { requestedAt: old })), 2);
      const report = await drainScopePlatformRequests(v.client, ctx, { [PEER_INVOKE_KIND]: done }, { brokerPeerHold: hold() });
      expect(report).toMatchObject({ done: 0, peerLeftToBroker: PLATFORM_REQUEST_HOLD_CEILING });
    });
  });

  it('reads a deployment from before pages, which answers its whole list, as one last page', async () => {
    const rows = [intent('k'), intent('k')];
    const asked: string[] = [];
    const client = new VerticalClient({
      fetch: (async (input: RequestInfo) => (asked.push(String(input)), Response.json(rows))) as typeof fetch,
      platformSecret: 'secret',
    });
    expect(await client.listPlatformRequestPage(ctx.tenantId, ctx.scopeId, null)).toEqual({ requests: rows, next: null, pending: 2 });
    expect(asked[0]).toContain('page=1');
  });
});

describe('drainScopePlatformRequests — the kind→handler dispatcher', () => {
  const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE };

  it('dispatches to the handler for each kind and settles its outcome', async () => {
    const done = intent('provision-sibling');
    const { client, settled } = fakeTransport([done]);
    const handler: PlatformRequestHandler = async () => ({ status: 'done', result: { scopeId: 'NEW' } });

    const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': handler });

    expect(report).toEqual({ drained: 1, done: 1, failed: 0, pending: 0 });
    // `failure: null` on a success — nothing refused, so there is nothing to attribute (#841).
    expect(settled).toEqual([
      { id: done.id, status: 'done', result: { scopeId: 'NEW' }, lastError: null, failure: null },
    ]);
  });

  it('a second drain in a pass skips what the first tried, and says what it tried (#2431)', async () => {
    const tried = intent('provision-sibling');
    const fresh = intent('provision-sibling');
    const { client, settled } = fakeTransport([tried, fresh]);
    const runs: string[] = [];
    const handler: PlatformRequestHandler = async (_ctx, request) => {
      runs.push(request.id);
      return { status: 'pending', error: 'still waiting' };
    };
    const attempted: string[] = [];
    const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': handler }, {
      skip: new Set([tried.id]),
      attempted,
    });
    // The skipped intent is neither run nor settled, so it spends no attempt and is not counted.
    expect(runs).toEqual([fresh.id]);
    expect(settled.map((s) => s.id)).toEqual([fresh.id]);
    expect(report).toEqual({ drained: 1, done: 0, failed: 0, pending: 1 });
    expect(attempted).toEqual([fresh.id]);
  });

  it('K-69 check mode: leaves an intent younger than the hold to its scope and runs an older one', async () => {
    const hold = '2026-11-25T10:00:00.000Z';
    const old = intent('provision-sibling', { requestedAt: '2026-11-25T08:00:00.000Z' as never });
    const young = intent('provision-sibling', { requestedAt: '2026-11-25T10:00:01.000Z' as never });
    const { client, settled } = fakeTransport([old, young]);
    const handler: PlatformRequestHandler = async () => ({ status: 'done', result: null });
    const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': handler }, { holdFrom: hold });
    expect(settled.map((s) => s.id)).toEqual([old.id]);
    expect(report).toEqual({ drained: 1, done: 1, failed: 0, pending: 1, leftToScope: 1 });
  });

  describe('#3461: the hold can only delay an intent, never fail an operation', () => {
    const hold = '2026-11-25T10:00:00.000Z';
    const at = (minute: number) => `2026-11-25T10:${String(minute).padStart(2, '0')}:00.000Z` as never;
    const done: PlatformRequestHandler = async () => ({ status: 'done', result: null });

    it("holds only what the scope's own wake asked about since; the rest is the pass's, and an old one it was told of is overdue", async () => {
      const told = intent('provision-sibling', { requestedAt: at(5) });
      const newer = intent('provision-sibling', { requestedAt: at(20) });
      const old = intent('provision-sibling', { requestedAt: '2026-11-25T08:00:00.000Z' as never });
      const { client, settled } = fakeTransport([old, told, newer]);
      const asked = vi.fn(async () => at(10));
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, { holdFrom: hold, scopeWokeAt: asked });
      expect(settled.map((s) => s.id)).toEqual([old.id, newer.id]);
      expect(report).toEqual({ drained: 2, done: 2, failed: 0, pending: 1, leftToScope: 1, unwoken: 1, overdue: 1 });
      expect(asked).toHaveBeenCalledTimes(1);
    });

    it('a scope whose wake never asked (an older adapter) is drained whole, 20 young intents and all', async () => {
      const young = Array.from({ length: 20 }, (_, i) => intent('provision-sibling', { requestedAt: at(i + 1) }));
      const { client, settled } = fakeTransport(young);
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, { holdFrom: hold, scopeWokeAt: async () => null });
      expect(settled).toHaveLength(20);
      expect(report).toEqual({ drained: 20, done: 20, failed: 0, pending: 0, unwoken: 20 });
    });

    it('says apart how many its wake never asked about for longer than the caller allows, and when the oldest was', async () => {
      const listed = [intent('provision-sibling', { requestedAt: at(5) }), intent('provision-sibling', { requestedAt: at(20) }), intent('provision-sibling', { requestedAt: at(25) }), intent('provision-sibling', { requestedAt: at(40) })];
      const run = (unwokenPast: string) => drainScopePlatformRequests(fakeTransport(listed).client, ctx, { 'provision-sibling': done }, { holdFrom: hold, scopeWokeAt: async () => at(10), unwokenPast });
      // The first was asked about, so it is no lost wake however old it is.
      expect(await run(at(30))).toMatchObject({ unwoken: 3, unwokenPast: { count: 2, oldestAt: at(20) } });
      expect(await run(at(20))).not.toHaveProperty('unwokenPast');
    });

    it('a waking scope at half the cap is not held, whichever hold asks', async () => {
      const young = Array.from({ length: PLATFORM_REQUEST_HOLD_CEILING }, (_, i) => intent('provision-sibling', { requestedAt: at(i + 1) }));
      for (const options of [{ holdFrom: hold, scopeWokeAt: async () => at(59) }, { brokerHoldFrom: hold }]) {
        const { client, settled } = fakeTransport(young);
        const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, options);
        expect(settled).toHaveLength(PLATFORM_REQUEST_HOLD_CEILING);
        expect(report).toEqual({ drained: 16, done: 16, failed: 0, pending: 0, crowded: 16 });
      }
      // One fewer is held whole: the twin that says the ceiling, not the reader, decided.
      const { client, settled } = fakeTransport(young.slice(1));
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, { holdFrom: hold, scopeWokeAt: async () => at(59) });
      expect(settled).toEqual([]);
      expect(report).toMatchObject({ drained: 0, leftToScope: 15 });
    });

    it('keeps new live intents with the broker even when the scope wake has never asked', async () => {
      const young = intent('provision-sibling', { requestedAt: at(20) });
      const older = intent('provision-sibling', { requestedAt: at(5) });
      const { client, settled } = fakeTransport([older, young]);
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, {
        holdFrom: hold, brokerHoldFrom: at(10), scopeWokeAt: async () => null,
      });
      expect(settled.map((row) => row.id)).toEqual([older.id]);
      expect(report).toEqual({ drained: 1, done: 1, failed: 0, pending: 1, leftToBroker: 1, unwoken: 1 });
    });

    it('holds only mail after the issuer acknowledges its live fence, otherwise drains it', async () => {
      const before = intent(SEND_EMAIL_KIND, { requestedAt: at(20) });
      const after = intent(SEND_EMAIL_KIND, { requestedAt: at(21) });
      const other = intent('provision-sibling', { requestedAt: at(22) });
      const { client, settled } = fakeTransport([before, after, other]);
      const options = { issuerMailBroker: true, brokerHoldFrom: hold };
      const handlers = { [SEND_EMAIL_KIND]: done, 'provision-sibling': done };
      // Old issuer scripts never acknowledge the fence.
      expect((await drainScopePlatformRequests(client, ctx, handlers, options)).done).toBe(3);
      settled.length = 0;
      const acknowledged = {
        ...client,
        listPlatformRequests: async (
          _tenant: TenantId, _scope: ScopeId, _broker: unknown, ready?: (after: string) => void,
        ) => {
          ready?.(before.id);
          return [before, after, other];
        },
      };
      const report = await drainScopePlatformRequests(acknowledged, ctx, handlers, options);
      expect(settled.map((row) => row.id)).toEqual([before.id, other.id]);
      expect(report).toMatchObject({ done: 2, leftToBroker: 1 });
    });

    it('G: a retired hold leaves old and young to the broker, counting the old ones it would have run', async () => {
      const young = intent('provision-sibling', { requestedAt: at(20) });
      const older = intent('provision-sibling', { requestedAt: at(5) });
      const { client, settled } = fakeTransport([older, young]);
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, {
        holdFrom: hold, brokerHoldFrom: new Date(0).toISOString(), brokerOverdueBefore: at(10), scopeWokeAt: async () => null,
      });
      expect(settled).toEqual([]);
      expect(report).toEqual({ drained: 0, done: 0, failed: 0, pending: 2, leftToBroker: 2, brokerOverdue: 1 });
    });

    it('keeps the scope-wake hold for an intent older than the broker window', async () => {
      const young = intent('provision-sibling', { requestedAt: at(20) });
      const older = intent('provision-sibling', { requestedAt: at(5) });
      const { client, settled } = fakeTransport([older, young]);
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, {
        holdFrom: hold, brokerHoldFrom: at(10), scopeWokeAt: async () => at(7),
      });
      expect(settled).toEqual([]);
      expect(report).toEqual({ drained: 0, done: 0, failed: 0, pending: 2, leftToScope: 1, leftToBroker: 1 });
    });

    it('a reader that fails runs the intent', async () => {
      const young = intent('provision-sibling', { requestedAt: at(1) });
      const { client, settled } = fakeTransport([young]);
      const failing = async (): Promise<string | null> => {
        throw new Error('drain object overloaded');
      };
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, { holdFrom: hold, scopeWokeAt: failing });
      expect(settled.map((s) => s.id)).toEqual([young.id]);
      expect(report).toMatchObject({ unwoken: 1 });
    });

    it('a held intent stays held in every round of a kicked drain, and is counted once', async () => {
      const young = intent('provision-sibling', { requestedAt: at(1) });
      const { client, settled } = fakeTransport([young]);
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': done }, { holdFrom: hold, rounds: 3 });
      expect(settled).toEqual([]);
      expect(report).toEqual({ drained: 0, done: 0, failed: 0, pending: 1, leftToScope: 1 });
    });
  });

  it('settles an unknown kind as failed — never a silent drop', async () => {
    const unknown = intent('mystery');
    const { client, settled } = fakeTransport([unknown]);
    const report = await drainScopePlatformRequests(client, ctx, {});
    expect(report.failed).toBe(1);
    expect(settled[0]!.status).toBe('failed');
    expect(settled[0]!.lastError).toMatch(/no handler for platform-request kind 'mystery'/);
  });

  it('a thrown handler settles pending (transient — retried next drain)', async () => {
    const req = intent('provision-sibling');
    const { client, settled } = fakeTransport([req]);
    const boom: PlatformRequestHandler = async () => {
      throw new Error('app unreachable');
    };
    const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': boom });
    expect(report.pending).toBe(1);
    expect(settled[0]!.status).toBe('pending');
    expect(settled[0]!.lastError).toMatch(/app unreachable/);
  });

  it('the attempt ceiling (#570): a pending outcome at the ceiling settles failed + records an ops-failure', async () => {
    // 577 attempts into the acme incident, `pending` was a lie only the spine table knew.
    const stuck = intent('provision-tenant', { attempts: MAX_PLATFORM_REQUEST_ATTEMPTS - 1 });
    const { client, settled } = fakeTransport([stuck]);
    const failures: Array<{ operation: string; stage?: string | null; message: string }> = [];
    const refusing: PlatformRequestHandler = async () => ({
      status: 'pending',
      result: { tenantId: 'T', scopeId: 'S' },
      error: 'app refused provisioning (503): no tenant store attached',
    });

    const report = await drainScopePlatformRequests(
      client,
      ctx,
      { 'provision-tenant': refusing },
      { recordFailure: (e) => failures.push(e) },
    );

    expect(report).toEqual({ drained: 1, done: 0, failed: 1, pending: 0 });
    expect(settled[0]!.status).toBe('failed');
    // The proposer reads the truth: how long the platform tried, and the last real error.
    expect(settled[0]!.lastError).toMatch(new RegExp(`gave up after ${MAX_PLATFORM_REQUEST_ATTEMPTS} drain attempts`));
    expect(settled[0]!.lastError).toMatch(/no tenant store attached/);
    // Two-phase idempotency survives the give-up: the proposed ids stay persisted.
    expect(settled[0]!.result).toEqual({ tenantId: 'T', scopeId: 'S' });
    // …and the operator gets a durable #559 row instead of a spine-table archaeology find.
    expect(failures).toEqual([
      expect.objectContaining({
        operation: 'intent.provision-tenant',
        stage: 'attempt-ceiling',
        tenantId: ctx.tenantId,
        scopeId: ctx.scopeId,
        vertical: ctx.vertical,
        message: expect.stringMatching(stuck.id),
      }),
    ]);
  });

  it('below the ceiling a pending outcome stays pending — no give-up, no ops-failure row', async () => {
    const req = intent('provision-tenant', { attempts: MAX_PLATFORM_REQUEST_ATTEMPTS - 2 });
    const { client, settled } = fakeTransport([req]);
    const failures: unknown[] = [];
    const refusing: PlatformRequestHandler = async () => ({ status: 'pending', error: 'still warming up' });

    const report = await drainScopePlatformRequests(
      client,
      ctx,
      { 'provision-tenant': refusing },
      { recordFailure: (e) => failures.push(e) },
    );

    expect(report.pending).toBe(1);
    expect(settled[0]!.status).toBe('pending');
    expect(failures).toEqual([]);
  });
});

/**
 * #1588: the read is tolerant so one malformed row cannot hide the queue — which means the
 * drain now RECEIVES that row, with empty stand-ins wherever it did not decode. Strict where
 * work happens: a row carrying `decodeError` must never reach a handler.
 */
describe('drainScopePlatformRequests — an undecodable row is refused, never executed (#1588)', () => {
  const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE };

  /** A handler that records every request it was handed — the thing that must stay clean. */
  const recording = () => {
    const seen: string[] = [];
    const handler: PlatformRequestHandler = async (_ctx, request) => {
      seen.push(request.id);
      return { status: 'done' };
    };
    return { seen, handler };
  };

  it('settles the bad row failed without calling its handler, and drains the healthy one behind it', async () => {
    const broken = intent('provision-sibling', { payload: null, decodeError: 'payload: Unexpected token' });
    const healthy = intent('provision-sibling');
    const { client, settled } = fakeTransport([broken, healthy]);
    const { seen, handler } = recording();
    const failures: Array<{ stage?: string | null; origin?: string | null; message: string }> = [];

    const report = await drainScopePlatformRequests(
      client,
      ctx,
      { 'provision-sibling': handler },
      { recordFailure: (e) => failures.push(e) },
    );

    // The handler saw the healthy row and ONLY the healthy row.
    expect(seen).toEqual([healthy.id]);
    expect(report).toEqual({ drained: 2, done: 1, failed: 1, pending: 0 });
    const refused = settled.find((s) => s.id === broken.id)!;
    expect(refused.status).toBe('failed');
    expect(refused.lastError).toBe('not executed: the intent row could not be decoded (payload: Unexpected token)');
    // Ours, raised before anything reached a provider — never captioned as their answer (#841).
    expect((refused as { failure?: unknown }).failure).toEqual({
      origin: 'platform',
      code: 'validation_failed',
      permission: null,
    });
    // Terminal, so it is an operator's headline, not a row nobody reads.
    expect(failures).toEqual([
      expect.objectContaining({ stage: 'terminal', origin: 'platform', message: expect.stringMatching(broken.id) }),
    ]);
  });

  it('refuses before the kind is looked at — an undecodable row of an unregistered kind is not "no handler"', async () => {
    const broken = intent('mystery', { decodeError: 'result: Unexpected end of JSON input' });
    const { client, settled } = fakeTransport([broken]);
    await drainScopePlatformRequests(client, ctx, {});
    expect(settled[0]!.lastError).toMatch(/could not be decoded \(result: /);
  });

  /**
   * #1634 review: a refused row's settle is an ordinary settle. A transient failure — the
   * vertical answering 503 — must surface exactly as it does for a healthy row, not be
   * swallowed into a row that stays pending while each pass re-records a terminal failure
   * and the outage goes unreported. The pair differs ONLY in whether the settle works.
   */
  describe("the refusal's settle is an ordinary settle", () => {
    const outage = (client: ReturnType<typeof fakeTransport>['client']) => {
      client.settlePlatformRequest = async () => {
        throw new ControlPlaneError(503, 'app unreachable');
      };
    };

    it('a transient settle failure on a refused row propagates — the outage is not swallowed', async () => {
      const broken = intent('provision-sibling', { payload: null, decodeError: 'payload: Unexpected token' });
      const { client } = fakeTransport([broken]);
      outage(client);
      const { seen, handler } = recording();
      await expect(drainScopePlatformRequests(client, ctx, { 'provision-sibling': handler })).rejects.toThrow(
        /app unreachable/,
      );
      // Still refused: an outage on the way back does not turn into running the handler.
      expect(seen).toEqual([]);
    });

    it('…and a healthy row under the same outage propagates the same way', async () => {
      const healthy = intent('provision-sibling');
      const { client } = fakeTransport([healthy]);
      outage(client);
      const { handler } = recording();
      await expect(drainScopePlatformRequests(client, ctx, { 'provision-sibling': handler })).rejects.toThrow(
        /app unreachable/,
      );
    });

    it('the positive twin: the same refused row with a working settle lands failed, and the pass completes', async () => {
      const broken = intent('provision-sibling', { payload: null, decodeError: 'payload: Unexpected token' });
      const { client, settled } = fakeTransport([broken]);
      const { seen, handler } = recording();
      const report = await drainScopePlatformRequests(client, ctx, { 'provision-sibling': handler });
      expect(seen).toEqual([]);
      expect(report).toEqual({ drained: 1, done: 0, failed: 1, pending: 0 });
      expect(settled).toEqual([expect.objectContaining({ id: broken.id, status: 'failed' })]);
    });
  });

  it('end to end on a real host: a restored bad row never reaches its handler, and lands failed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-drain-1588-'));
    const host = new SqliteScopeHost({ dir });
    try {
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, t, s);

      // Planted by a restore, the only road to such a row: `importDump` replays verbatim.
      const brokenId = '00000000000000000000000000';
      const healthyId = ulid();
      const row = (id: string, payload: string) => ({
        id,
        kind: 'provision-sibling',
        payload,
        requested_by: JSON.stringify({ system: 'scope-sweeper' }),
        status: 'pending',
        attempts: 0,
        requested_at: '2026-09-01T00:00:00.000Z',
      });
      const backup = await host.admin.exportScope(staff, t, s);
      const journal = backup.tables.find((x) => x.name === '_substrat_platform_requests')!;
      expect(journal).toBeDefined();
      await host.restoreScope(staff, t, s, {
        ...backup,
        tables: backup.tables.map((x) =>
          x === journal
            ? {
                ...x,
                rows: [row(brokenId, '{"slug":'), row(healthyId, JSON.stringify({ slug: 'padel' }))].map(
                  (r: Record<string, unknown>) => x.columns.map((c) => r[c] ?? null),
                ),
              }
            : x,
        ),
      });

      const { seen, handler } = recording();
      // The host IS the drain's transport here: the same two calls `VerticalClient` makes.
      const report = await drainScopePlatformRequests(
        host as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
        { tenantId: t, scopeId: s, vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE },
        { 'provision-sibling': handler },
      );

      expect(seen).toEqual([healthyId]);
      expect(report).toEqual({ drained: 2, done: 1, failed: 1, pending: 0 });
      expect(await host.listPlatformRequests(t, s)).toEqual([]);
      const refused = (await host.listPlatformRequestHistory(t, s)).find((r) => r.id === brokenId)!;
      expect(refused.status).toBe('failed');
      expect(refused.lastError).toMatch(/^not executed: the intent row could not be decoded \(payload: /);
      // The evidence survives the settle: the stored payload is untouched, so the row still says so.
      expect(refused.decodeError).toMatch(/^payload: /);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * #1713: a held scope's intents WAIT. A scope that is not active, or whose tenant is not, has its
 * intents listed (the backlog still counts them) and never dispatched or settled, so no attempt is
 * burned toward the ceiling and the first drain after the scope is live again runs each one once.
 * Against a real host, so "untouched" is read back from the journal rather than from a fake.
 */
/**
 * #1637: a row whose IDENTITY did not decode reaches the drain as the variant — no kind to
 * dispatch on, nothing a handler may be shown. Whether it can be refused is decided on its stored
 * id ITSELF, because the settle route parses that id as a ULID: an id still an id is settled
 * `failed`; one that is not is reported, never settled and never run.
 */
describe('drainScopePlatformRequests — a row whose identity did not decode (#1637)', () => {
  const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE };
  const variant = (over: Partial<UndecodablePlatformRequest> = {}): UndecodablePlatformRequest => ({
    undecodable: true,
    id: ulid(),
    kind: '',
    status: 'pending',
    attempts: '0',
    requestedAt: new Date().toISOString(),
    decodeError: 'kind: Too small: expected string to have >=1 characters',
    ...over,
  });
  /** A handler for every kind that records what it was handed — which must stay healthy-only. */
  const everyKind = () => {
    const seen: string[] = [];
    const handler: PlatformRequestHandler = async (_ctx, request) => {
      seen.push(request.id);
      return { status: 'done' };
    };
    return { seen, handlers: new Proxy({}, { get: () => handler }) as Record<string, PlatformRequestHandler> };
  };

  it('(a) a stored id that is still an id: settled failed, attributed to us, no handler — and the queue behind it drains', async () => {
    const broken = variant({ kind: 'provision-sibling', attempts: '-1', decodeError: 'attempts: Too small: expected number to be >=0' });
    const healthy = intent('provision-sibling');
    const { client, settled } = fakeTransport([broken, healthy]);
    const { seen, handlers } = everyKind();
    const failures: Array<{ operation?: string; stage?: string | null; origin?: string | null; code?: string | null; message: string }> = [];

    const report = await drainScopePlatformRequests(client, ctx, handlers, { recordFailure: (e) => failures.push(e) });

    expect(seen).toEqual([healthy.id]);
    expect(report).toEqual({ drained: 2, done: 1, failed: 1, pending: 0 });
    expect(settled.find((s) => s.id === broken.id)).toEqual({
      id: broken.id,
      status: 'failed',
      result: undefined,
      lastError: 'not executed: the intent row could not be decoded (attempts: Too small: expected number to be >=0)',
      failure: { origin: 'platform', code: 'validation_failed', permission: null },
    });
    expect(failures).toEqual([
      expect.objectContaining({
        operation: 'intent.undecodable',
        stage: 'terminal',
        origin: 'platform',
        code: 'validation_failed',
        message: expect.stringContaining(broken.id!),
      }),
    ]);
  });

  for (const [why, id] of [
    ['not a ULID', 'not-a-ulid'],
    ['SQL NULL', null],
  ] as const) {
    it(`(b) a stored id that is ${why}: never settled, never run, reported — and the queue behind it drains`, async () => {
      const broken = variant({ id, decodeError: 'id: Invalid string' });
      const healthy = intent('provision-sibling');
      const { client, settled } = fakeTransport([broken, healthy]);
      const { seen, handlers } = everyKind();
      const failures: unknown[] = [];

      const report = await drainScopePlatformRequests(client, ctx, handlers, { recordFailure: (e) => failures.push(e) });

      expect(seen).toEqual([healthy.id]);
      // No settle names it: the route would refuse the id, and a caught refusal is not a decision.
      expect(settled.map((s) => s.id)).toEqual([healthy.id]);
      // Not drained, not an ops failure (it would be re-recorded every pass) — counted, by name.
      expect(report).toEqual({ drained: 1, done: 1, failed: 0, pending: 0, unsettleable: { count: 1, ids: [id] } });
      expect(failures).toEqual([]);
    });
  }

  it('(b) counts every unsettleable row exactly, and names the first of them', async () => {
    const many = Array.from({ length: UNSETTLEABLE_IDS + 3 }, (_, n) => variant({ id: `bad-${n}` }));
    const { client, settled } = fakeTransport(many);
    const report = await drainScopePlatformRequests(client, ctx, everyKind().handlers);
    expect(settled).toEqual([]);
    expect(report.unsettleable).toEqual({ count: UNSETTLEABLE_IDS + 3, ids: many.slice(0, UNSETTLEABLE_IDS).map((v) => v.id) });
    expect(report.drained).toBe(0);
  });

  it('(b) a held scope reports it the same way, and counts only what could run as waiting', async () => {
    const { client, settled } = fakeTransport([variant({ id: 'not-a-ulid' }), intent('provision-sibling')]);
    const report = await drainScopePlatformRequests(
      client,
      { ...ctx, lifecycle: { scope: 'suspended', tenant: 'active' } as never },
      everyKind().handlers,
    );
    expect(settled).toEqual([]);
    expect(report).toEqual({ drained: 0, done: 0, failed: 0, pending: 1, held: true, unsettleable: { count: 1, ids: ['not-a-ulid'] } });
  });

  it('a healthy queue reports no unsettleable at all (the positive twin)', async () => {
    const { client } = fakeTransport([intent('provision-sibling'), intent('provision-sibling')]);
    const report = await drainScopePlatformRequests(client, ctx, everyKind().handlers);
    expect(report).toEqual({ drained: 2, done: 2, failed: 0, pending: 0 });
    expect(report).not.toHaveProperty('unsettleable');
  });

  it("(a)'s settle is an ordinary settle: a vertical answering 503 surfaces, never swallowed", async () => {
    const { client } = fakeTransport([variant()]);
    const down = {
      ...client,
      settlePlatformRequest: async () => {
        throw new ControlPlaneError(503, 'app unreachable');
      },
    } as typeof client;
    await expect(drainScopePlatformRequests(down, ctx, everyKind().handlers)).rejects.toThrow();
  });
});

describe('drainScopePlatformRequests — a held scope\'s intents wait (#1713)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  const transport = () => host as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>;

  /** A live scope holding one pending intent, planted by a restore as the #1588 suite does. */
  const withIntent = async (): Promise<{ s: ReturnType<typeof scopeId.parse>; id: string }> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, s);
    const id = ulid();
    const backup = await host.admin.exportScope(staff, t, s);
    const journal = backup.tables.find((x) => x.name === '_substrat_platform_requests')!;
    const row: Record<string, unknown> = {
      id,
      kind: 'provision-sibling',
      payload: JSON.stringify({ slug: 'padel' }),
      requested_by: JSON.stringify({ system: 'scope-sweeper' }),
      status: 'pending',
      attempts: 0,
      requested_at: '2026-10-01T00:00:00.000Z',
    };
    await host.restoreScope(staff, t, s, {
      ...backup,
      tables: backup.tables.map((x) => (x === journal ? { ...x, rows: [x.columns.map((c) => row[c] ?? null)] } : x)),
    });
    return { s, id };
  };
  const drain = (s: ReturnType<typeof scopeId.parse>, lifecycle: { scope: string; tenant: string }, ran: string[]) =>
    drainScopePlatformRequests(
      transport(),
      { tenantId: t, scopeId: s, vertical: 'demo-vert', scope: INSTALL, lifecycle: lifecycle as never },
      { 'provision-sibling': async (_ctx, r) => (ran.push(r.id), { status: 'done' }) },
    );
  const journalOf = async (s: ReturnType<typeof scopeId.parse>, id: string) =>
    (await host.listPlatformRequestHistory(t, s)).find((r) => r.id === id)!;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-drain-1713-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme-held', name: 'Acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['a suspended scope', { scope: 'suspended', tenant: 'active' }],
    ['an archived scope', { scope: 'archived', tenant: 'active' }],
    ['a scope under a suspended tenant', { scope: 'active', tenant: 'suspended' }],
    ['a scope under a deleting tenant', { scope: 'active', tenant: 'deleting' }],
  ])('%s: its intent is listed as pending, never run, never settled — attempts unchanged', async (_name, lifecycle) => {
    const { s, id } = await withIntent();
    const ran: string[] = [];
    expect(await drain(s, lifecycle, ran)).toEqual({ drained: 0, done: 0, failed: 0, pending: 1, held: true });
    expect(await drain(s, lifecycle, ran)).toEqual({ drained: 0, done: 0, failed: 0, pending: 1, held: true });
    expect(ran).toEqual([]);
    expect(await journalOf(s, id)).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
  });

  it('the attempt ceiling never meets a held intent: a hundred held passes burn nothing', async () => {
    const { s, id } = await withIntent();
    for (let i = 0; i < MAX_PLATFORM_REQUEST_ATTEMPTS; i++) await drain(s, { scope: 'suspended', tenant: 'active' }, []);
    expect(await journalOf(s, id)).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('resumes: once the scope is live again, the next drain runs the intent once and settles it', async () => {
    const { s, id } = await withIntent();
    const ran: string[] = [];
    await drain(s, { scope: 'suspended', tenant: 'active' }, ran);
    await drain(s, { scope: 'active', tenant: 'suspended' }, ran);
    expect(ran).toEqual([]);
    expect(await drain(s, { scope: 'active', tenant: 'active' }, ran)).toEqual({ drained: 1, done: 1, failed: 0, pending: 0 });
    expect(ran).toEqual([id]);
    expect(await journalOf(s, id)).toMatchObject({ status: 'done' });
    expect(await drain(s, { scope: 'active', tenant: 'active' }, ran)).toEqual({ drained: 0, done: 0, failed: 0, pending: 0 });
    expect(ran).toEqual([id]);
  });

  it('twin: a live scope drains its intent on the first pass', async () => {
    const { s, id } = await withIntent();
    const ran: string[] = [];
    expect(await drain(s, { scope: 'active', tenant: 'active' }, ran)).toMatchObject({ done: 1 });
    expect(ran).toEqual([id]);
  });

  /** K-73: the lifecycle read on demand (`lifecycleOf`), with the held value `drainContextOf` gives until it is. */
  const drainAsking = (s: ReturnType<typeof scopeId.parse>, tenant: string, asks: string[], seen: string[]) =>
    drainScopePlatformRequests(
      transport(),
      {
        tenantId: t, scopeId: s, vertical: 'demo-vert', scope: INSTALL,
        lifecycle: { scope: 'active', tenant: 'reaped' } as never,
        lifecycleOf: async () => (asks.push(tenant), { scope: 'active', tenant } as never),
      },
      { 'provision-sibling': async (ctx, r) => (seen.push(`${r.id}:${ctx.lifecycle.tenant}`), { status: 'done' }) },
    );

  it.each([['suspended'], ['deleting']])('K-73: a %s tenant read on demand holds a listed intent exactly as a given one', async (tenant) => {
    const { s, id } = await withIntent();
    const asks: string[] = [];
    const seen: string[] = [];
    expect(await drainAsking(s, tenant, asks, seen)).toEqual({ drained: 0, done: 0, failed: 0, pending: 1, held: true });
    expect({ asks, seen }).toEqual({ asks: [tenant], seen: [] });
    expect(await journalOf(s, id)).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
  });

  it('K-73: a live tenant read on demand is read once, and its handler is handed what was read', async () => {
    const { s, id } = await withIntent();
    const asks: string[] = [];
    const seen: string[] = [];
    expect(await drainAsking(s, 'active', asks, seen)).toEqual({ drained: 1, done: 1, failed: 0, pending: 0 });
    expect({ asks, seen }).toEqual({ asks: ['active'], seen: [`${id}:active`] });
  });

  it('K-73: a first page that lists nothing but counts some pending asks, and a suspended tenant holds them', async () => {
    const asks: string[] = [];
    const client = {
      listPlatformRequests: async () => [],
      listPlatformRequestPage: async () => ({ requests: [], next: null, pending: 2 }),
      settlePlatformRequest: async () => { throw new Error('nothing is settled'); },
    } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>;
    const report = await drainScopePlatformRequests(
      client,
      {
        tenantId: t, scopeId: scopeId.parse(ulid()), vertical: 'demo-vert', scope: INSTALL,
        lifecycle: { scope: 'active', tenant: 'reaped' } as never,
        lifecycleOf: async () => (asks.push('suspended'), { scope: 'active', tenant: 'suspended' } as never),
      },
      {},
    );
    expect({ report, asks }).toEqual({ report: { drained: 0, done: 0, failed: 0, pending: 2, held: true }, asks: ['suspended'] });
  });

  it('K-73: a drain with nothing pending never asks for the tenant, and is not held', async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, s);
    const asks: string[] = [];
    expect(await drainAsking(s, 'suspended', asks, [])).toEqual({ drained: 0, done: 0, failed: 0, pending: 0 });
    expect(asks).toEqual([]);
  });
});

describe('connectorDispatchHandler — executes a routed connector delivery (#574 phase 3)', () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const ctx = { tenantId: t, scopeId: s, vertical: 'meridian', scope: INSTALL, lifecycle: LIVE };

  /** A kernel-stamped event as the routing host embeds it — JSON-shaped, parsed at drain. */
  const routedEvent = (over: Record<string, unknown> = {}) => ({
    id: ulid(),
    type: 'protocol.signatures-requested',
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    tenantId: t,
    scopeId: s,
    actor: { system: 'protocol' },
    entity: { entityType: 'protocol', entityId: '01JPROTO000000000000000000' },
    piiClass: 'none',
    payload: { instanceId: 'i1' },
    ...over,
  });

  /**
   * A fake host recording `dispatchConnector` calls; `boom` makes it throw instead. `status`
   * attaches an HTTP status to that throw the way every connector's error type does
   * (`ScriveApiError`) — which is exactly what the drain now classifies on (#618).
   */
  function recordingHost(boom?: string, status?: number) {
    const dispatched: Array<{ tenantId: string; scopeId: string; eventId: string }> = [];
    const host = {
      dispatchConnector: async (
        tenant: string,
        scope: string,
        _handler: unknown,
        event: { id: string },
      ) => {
        if (boom) throw Object.assign(new Error(boom), status === undefined ? {} : { status });
        dispatched.push({ tenantId: tenant, scopeId: scope, eventId: event.id });
      },
    } as unknown as Parameters<typeof connectorDispatchHandler>[0]['host'];
    return { host, dispatched };
  }
  const connector = async () => undefined;

  it('dispatches the embedded event through the host and settles done', async () => {
    const event = routedEvent();
    const req = intent('connector:scrive', { payload: { executorId: 'scrive', event } });
    const { client, settled } = fakeTransport([req]);
    const { host, dispatched } = recordingHost();

    const report = await drainScopePlatformRequests(client, ctx, {
      'connector:scrive': connectorDispatchHandler({ host, connector }),
    });

    expect(report).toEqual({ drained: 1, done: 1, failed: 0, pending: 0 });
    expect(dispatched).toEqual([{ tenantId: t, scopeId: s, eventId: event.id }]);
    expect(settled[0]).toEqual({
      id: req.id,
      status: 'done',
      result: { eventId: event.id },
      lastError: null,
      failure: null,
    });
  });

  it('records the drain trigger from platform context instead of the routed event', async () => {
    const event = routedEvent({ payload: { deliveryPath: 'drain' } });
    const req = intent('connector:scrive', { payload: { executorId: 'scrive', event } });
    const { client, settled } = fakeTransport([req]);
    const { host } = recordingHost();

    await drainScopePlatformRequests(client, { ...ctx, deliveryPath: 'broker-kick' }, {
      'connector:scrive': connectorDispatchHandler({ host, connector }),
    });

    expect(settled[0]).toMatchObject({
      status: 'done',
      result: { eventId: event.id, deliveryPath: 'broker-kick' },
    });
  });

  it('refuses an event whose kernel stamps disagree with the drained scope — terminal, no dispatch', async () => {
    const forged = routedEvent({ tenantId: tenantId.parse(ulid()) });
    const req = intent('connector:scrive', { payload: { executorId: 'scrive', event: forged } });
    const { client, settled } = fakeTransport([req]);
    const { host, dispatched } = recordingHost();

    const report = await drainScopePlatformRequests(client, ctx, {
      'connector:scrive': connectorDispatchHandler({ host, connector }),
    });

    expect(report.failed).toBe(1);
    expect(dispatched).toEqual([]);
    expect(settled[0]!.status).toBe('failed');
    expect(settled[0]!.lastError).toMatch(/not the drained scope/);
  });

  it('a throwing dispatch (provider down, no live connection yet) settles pending and retries', async () => {
    const req = intent('connector:scrive', {
      payload: { executorId: 'scrive', event: routedEvent() },
    });
    const { client, settled } = fakeTransport([req]);
    const { host } = recordingHost("no live 'scrive' connection for tenant");

    const report = await drainScopePlatformRequests(client, ctx, {
      'connector:scrive': connectorDispatchHandler({ host, connector }),
    });

    expect(report.pending).toBe(1);
    expect(settled[0]!.status).toBe('pending');
    expect(settled[0]!.lastError).toMatch(/no live 'scrive' connection/);
  });

  // #3377: a carried call that finds its rows' lease held (a reconcile of the same signing instance) sent
  // nothing, so it spends no attempt, even the last one, which would settle a withdrawal failed.
  it('defers a delivery whose carried state another call holds, settling nothing and counting no attempt', async () => {
    const req = intent('connector:scrive', { attempts: MAX_PLATFORM_REQUEST_ATTEMPTS - 1, payload: { executorId: 'scrive', event: routedEvent() } });
    const { client, settled } = fakeTransport([req]);
    const { host } = recordingHost();
    host.dispatchConnector = async () => {
      throw new CarriedStateBusy("another call holds the state of 'scrive:dispatch:i1'");
    };

    const report = await drainScopePlatformRequests(client, ctx, { 'connector:scrive': connectorDispatchHandler({ host, connector }) });

    expect(report).toEqual({ drained: 1, done: 0, failed: 0, pending: 1 });
    expect(settled).toEqual([]);
  });

  // #618. The production case: three signature requests failed on a permanent 409 since
  // 9 August, were retried 100 times each over two days, and never reached a counterparty.
  // A 4xx is the provider telling the CALLER its request is wrong; attempt 101 sends the
  // identical bytes, so the only thing the retries bought was two days of silence.
  it("settles a provider's 4xx terminal on the FIRST attempt — a refused request is not transient", async () => {
    const req = intent('connector:scrive', { payload: { executorId: 'scrive', event: routedEvent() } });
    const { client, settled } = fakeTransport([req]);
    const { host } = recordingHost(
      'scrive start failed: HTTP 409 Authentication to sign for participant #1 requires valid personal number field.',
      409,
    );
    const failures: Array<{ operation: string; stage?: string | null; message: string }> = [];

    const report = await drainScopePlatformRequests(
      client,
      ctx,
      { 'connector:scrive': connectorDispatchHandler({ host, connector }) },
      { recordFailure: (e) => failures.push(e) },
    );

    expect(report).toEqual({ drained: 1, done: 0, failed: 1, pending: 0 });
    expect(settled[0]!.status).toBe('failed');
    // The provider's own sentence survives into the journal — the whole diagnosis, not "HTTP 409".
    expect(settled[0]!.lastError).toMatch(/requires valid personal number field/);
    expect(settled[0]!.lastError).toMatch(/not retried/);
    // …and a terminal settle is an operator's headline, not a spine-table archaeology find.
    expect(failures).toEqual([
      expect.objectContaining({ operation: 'intent.connector:scrive', stage: 'terminal' }),
    ]);
  });

  /**
   * #841, end to end and in the shape it actually happened: the connector's call back into the
   * VERTICAL is refused by our own permission check, arrives as a `ControlPlaneError`, and the
   * delivery was journaled as "a client error the provider will refuse identically on retry".
   * Scrive never saw the request. The operator audited their Scrive account and pressed **Test
   * connection**, which passed, because the credential was fine all along.
   */
  it('attributes a refusal raised on OUR side of egress to the platform, never to the provider', async () => {
    const req = intent('connector:scrive', { payload: { executorId: 'scrive', event: routedEvent() } });
    const { client, settled } = fakeTransport([req]);
    const { host, dispatched } = recordingHost();
    // What `dispatchConnector` really throws when the vertical refuses `openAttachment`.
    host.dispatchConnector = async () => {
      throw new ControlPlaneError(403, 'permission denied: protocol:read');
    };

    const report = await drainScopePlatformRequests(client, ctx, {
      'connector:scrive': connectorDispatchHandler({ host, connector }),
    });

    // Still terminal — a refused check refuses the retry identically. That was never the bug.
    expect(report).toEqual({ drained: 1, done: 0, failed: 1, pending: 0 });
    expect(dispatched).toEqual([]); // nothing was ever sent

    // The attribution is a VALUE now, not a sentence a reader has to parse.
    expect(settled[0]!.failure).toEqual({
      origin: 'platform',
      code: null,
      permission: 'protocol:read',
    });

    // …and the sentence beside it names us, clears the credential, and does not blame scrive.
    expect(settled[0]!.lastError).toMatch(/permission denied: protocol:read/);
    expect(settled[0]!.lastError).toMatch(/refused by this platform/);
    expect(settled[0]!.lastError).toMatch(/scrive never saw this request/);
    expect(settled[0]!.lastError).not.toMatch(/will refuse identically/);
  });

  it("still attributes a real provider refusal to the provider, and quotes it as their answer", async () => {
    const req = intent('connector:scrive', { payload: { executorId: 'scrive', event: routedEvent() } });
    const { client, settled } = fakeTransport([req]);
    const { host } = recordingHost('scrive start failed: HTTP 409 requires valid personal number field', 409);

    await drainScopePlatformRequests(client, ctx, {
      'connector:scrive': connectorDispatchHandler({ host, connector }),
    });

    expect(settled[0]!.failure).toEqual({ origin: 'provider', code: null, permission: null });
    expect(settled[0]!.lastError).toMatch(/scrive will refuse identically on retry/);
  });

  it('keeps a 5xx, a timeout and a rate limit retryable — those say nothing about the request', async () => {
    for (const status of [500, 502, 408, 429]) {
      const req = intent('connector:scrive', { payload: { executorId: 'scrive', event: routedEvent() } });
      const { client, settled } = fakeTransport([req]);
      const { host } = recordingHost(`scrive start failed: HTTP ${status}`, status);
      const report = await drainScopePlatformRequests(client, ctx, {
        'connector:scrive': connectorDispatchHandler({ host, connector }),
      });
      expect({ status, pending: report.pending }).toEqual({ status, pending: 1 });
      expect(settled[0]!.status).toBe('pending');
    }
  });
});

/**
 * #3473: the readiness read attributes a provision-family receipt by its `deliveryPath` alone, so a
 * settled one carries exactly the drain context's, and none without one (not broker-live).
 */
const DELIVERY_PATHS = ['broker-kick', 'drain', undefined] as const;
const pathCtx = (deliveryPath: (typeof DELIVERY_PATHS)[number]) => (deliveryPath ? { deliveryPath } : {});
function expectReceiptPath(outcome: PlatformRequestOutcome, deliveryPath: (typeof DELIVERY_PATHS)[number]): void {
  expect(outcome.status).toBe('done');
  if (deliveryPath) expect(outcome.result).toMatchObject({ deliveryPath });
  else expect(outcome.result).not.toHaveProperty('deliveryPath');
}

describe('provisionSiblingHandler — provisions a sibling of the drained scope', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const parent = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());

  let captured: { scopeId?: string; owner?: string; parentScopeId?: string; entitlements?: EntitlementGrant[] } | undefined;
  const fakeVertical = {
    // A retry meets the scope its first pass activated, and that pass seated its owner.
    ownerSeat: async () => ({ state: 'unclaimed', owner: null, firstSignIn: null, claimLink: null }),
    provisionInstance: async (input: { scopeId: string; owner: string; parentScopeId?: string; entitlements?: EntitlementGrant[] }) => {
      captured = input;
      return { tenantId: t, scopeId: input.scopeId, owner };
    },
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-drain-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, parent);
    await host.admin.grantEntitlement(staff, t, 'demo-vert', { quota: 5, plan: 'pro' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('makes one scope of a request however often it runs, and none again once that scope is gone', async () => {
    let held = false;
    const slug = `once-${ulid().toLowerCase()}`;
    const handler = provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical, scopeBackups: { holds: async () => held } });
    const request = intent('provision-sibling', { payload: { slug, name: 'Once', owner } });
    const run = (over: Partial<PlatformRequest> = {}) => handler({ tenantId: t, scopeId: parent, vertical: 'demo-vert' }, { ...request, ...over });
    const made = async () => (await host.admin.listScopes(staff, { tenantId: t })).filter((x) => x.slug === slug).map((x) => x.id);

    // The first run's answer never reached the request, so the second starts with none.
    const first = await run();
    expect([first, await run()]).toEqual([first, { status: 'done', result: first.result }]);
    const { scopeId: id } = first.result as { scopeId: string };
    expect([await made(), id.slice(0, 10)]).toEqual([[id], request.id.slice(0, 10)]);

    // An id an earlier release recorded is kept, and refused where its scope was removed.
    const recorded = ulid();
    held = true;
    expect(await run({ result: { scopeId: recorded } })).toMatchObject({ status: 'failed', result: { scopeId: recorded }, failure: { code: 'conflict' } });

    await host.admin.suspendScope(staff, t, scopeId.parse(id));
    expect(await run()).toMatchObject({ status: 'done', result: { scopeId: id, note: expect.stringMatching(/is suspended/) } });
    await host.admin.archiveScope(staff, t, scopeId.parse(id));
    expect(await run()).toMatchObject({ status: 'failed', result: { scopeId: id }, error: expect.stringMatching(/is archived/), failure: { code: 'conflict' } });
    expect(await made()).toEqual([id]);
  });

  it.each(['provisioning', 'active'] as const)("refuses the id of another app's scope (%s), and changes nothing", async (status) => {
    const taken = scopeId.parse(ulid());
    const slug = `taken-${taken.toLowerCase()}`;
    await host.provisionScope(staff, { tenantId: t, scopeId: taken, slug, vertical: 'other-vert' });
    if (status === 'active') await host.admin.activateScope(staff, t, taken);
    const before = await host.admin.getScopeRecord(staff, t, taken);
    const resolveVerticalForScope = vi.fn(async () => fakeVertical);
    const handler = provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope });
    const req = intent('provision-sibling', { payload: { slug, name: 'Taken', owner }, result: { scopeId: taken } });

    expect(await handler({ tenantId: t, scopeId: parent, vertical: 'demo-vert' }, req)).toMatchObject({ status: 'failed', failure: { code: 'conflict' } });
    expect(resolveVerticalForScope).not.toHaveBeenCalled();
    expect(await host.admin.getScopeRecord(staff, t, taken)).toEqual(before);
  });

  it('makes a scope of its own for a fork that carries the same request', async () => {
    const handler = provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical });
    const fork = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: fork, vertical: 'demo-vert', forkedFrom: parent });
    await host.admin.activateScope(staff, t, fork);
    const request = intent('provision-sibling', { payload: { name: 'Fork', owner } });
    const ids = [];
    for (const [i, asker] of [parent, fork].entries()) {
      const payload = { ...(request.payload as object), slug: `fork-${i}-${ulid().toLowerCase()}` };
      const made = await handler({ tenantId: t, scopeId: asker, vertical: 'demo-vert' }, { ...request, payload });
      expect(made).toMatchObject({ status: 'done' });
      const { scopeId: id } = made.result as { scopeId: string };
      expect(await host.admin.getScopeRecord(staff, t, scopeId.parse(id))).toMatchObject({ status: 'active', slug: payload.slug });
      ids.push(id);
    }
    expect(new Set(ids).size).toBe(2);
  });

  it('provisions + activates the sibling under the parent tenant, seating the owner', async () => {
    const handler = provisionSiblingHandler({
      host,
      actor: staff,
      resolveVerticalForScope: async () => fakeVertical,
    });
    const req = intent('provision-sibling', { payload: { slug: 'padel', name: 'Padel Club', owner } });

    const outcome = await handler({ tenantId: t, scopeId: parent, vertical: 'demo-vert' }, req);

    expect(outcome.status).toBe('done');
    const newScopeId = (outcome.result as { scopeId: string }).scopeId;
    // The sibling exists, is active, and inherited the parent's vertical.
    const record = await host.admin.getScopeRecord(staff, t, scopeId.parse(newScopeId));
    expect(record?.status).toBe('active');
    expect(record?.vertical).toBe('demo-vert');
    // The vertical materialized the instance with the seated owner + the platform-gathered plan.
    expect(captured?.scopeId).toBe(newScopeId);
    expect(captured?.owner).toBe(owner);
    // #2773: the vertical is told which scope asked, so it binds the seat to that login.
    expect(captured?.parentScopeId).toBe(parent);
    expect(captured?.entitlements?.find((e) => e.entitlementKey === 'demo-vert')).toMatchObject({ quota: 5 });
  });

  it.each([
    ['a whitespace-only name, refused by the payload', { slug: 'courts', name: '   ' }, /^provision-sibling payload is malformed: name: /],
    ['a slug provisioning does not admit, refused by the provision', { slug: 'Not A Slug', name: 'Courts' }, /./],
    ['an owner that is not a principal, refused by the payload', { slug: 'courts', name: 'Courts', owner: 'not-a-principal' }, /^provision-sibling payload is malformed: owner: /],
  ])('settles %s failed at once, as validation_failed, creating nothing', async (_case, fields, error) => {
    const req = intent('provision-sibling', { payload: { owner, ...fields } });
    const { client, settled } = fakeTransport([req]);
    const before = (await host.admin.listScopes(staff, { tenantId: t })).length;

    const report = await drainScopePlatformRequests(client, { tenantId: t, scopeId: parent, vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE }, {
      'provision-sibling': provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical }),
    });

    // Terminal on the first pass: not left pending to be retried every pass up to the ceiling.
    expect(report).toEqual({ drained: 1, done: 0, failed: 1, pending: 0 });
    expect(settled).toEqual([
      expect.objectContaining({
        id: req.id,
        status: 'failed',
        lastError: expect.stringMatching(error),
        failure: { origin: 'platform', code: 'validation_failed', permission: null },
      }),
    ]);
    expect(await host.admin.listScopes(staff, { tenantId: t })).toHaveLength(before);
  });

  // Past the pre-write check, a throw keeps its old classification whatever it says: only that
  // check's refusal is terminal, so a failure once the sibling's provision has begun is retried.
  it.each([
    ['a validation_failed refusal', substratError('validation_failed', 'provisionScope: name must not be empty or whitespace')],
    ['a parse failure', new z.ZodError([{ code: 'custom', path: ['vertical'], message: 'stored row does not parse', input: '' }])],
    ['any other throw', new Error('directory unavailable')],
  ] as const)('a sibling provision failing with %s stays pending, and the next pass finishes it', async (_case, thrown) => {
    const req = intent('provision-sibling', { payload: { slug: `site-${ulid().slice(-8).toLowerCase()}`, name: 'Site', owner } });
    const handler = { 'provision-sibling': provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical }) };
    const drainCtx = { tenantId: t, scopeId: parent, vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE };
    const first = fakeTransport([req]);
    const provision = vi.spyOn(host, 'provisionScope').mockRejectedValueOnce(thrown);
    try {
      expect(await drainScopePlatformRequests(first.client, drainCtx, handler)).toMatchObject({ pending: 1, failed: 0 });
    } finally {
      provision.mockRestore();
    }
    expect(first.settled[0]).toMatchObject({ id: req.id, status: 'pending' });
    const next = fakeTransport([{ ...req, attempts: 1 }]);
    expect(await drainScopePlatformRequests(next.client, drainCtx, handler)).toMatchObject({ done: 1 });
  });

  it('a re-drain over the sibling it already activated runs no install without an owner of record', async () => {
    let calls = 0;
    let unreadable = false;
    let seatless = false;
    const vertical = {
      ownerSeat: async () => {
        if (seatless) throw new ControlPlaneError(501, 'this app keeps no owner seat');
        if (unreadable) throw new ControlPlaneError(503, 'the app did not answer');
        return { state: 'unknown', owner: null, firstSignIn: null, claimLink: null };
      },
      provisionInstance: async (input: { scopeId: string; owner: string }) => {
        calls += 1;
        return { tenantId: t, scopeId: input.scopeId, owner: input.owner };
      },
    } as unknown as VerticalClient;
    const handler = provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => vertical });
    const req = intent('provision-sibling', { payload: { slug: `held-${ulid().slice(-8).toLowerCase()}`, name: 'Held', owner } });
    const drained = { tenantId: t, scopeId: parent, vertical: 'demo-vert' };
    const first = await handler(drained, req);
    expect(first.status).toBe('done');
    expect(await handler(drained, { ...req, result: first.result })).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/Do not run it again/),
    });
    // Only a seat that could not be read is retried; an app that answers it holds none settles the request.
    unreadable = true;
    expect(await handler(drained, { ...req, result: first.result })).toMatchObject({ status: 'pending' });
    // An app that keeps no seat at all: the scope is up, so the request is done, with nothing provisioned.
    seatless = true;
    expect(await handler(drained, { ...req, result: first.result })).toMatchObject({
      status: 'done',
      result: { note: expect.stringMatching(/not provisioned again/) },
    });
    expect(calls).toBe(1);
  });

  it.each(DELIVERY_PATHS)('a provisioned sibling records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const handler = provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical });
    const req = intent('provision-sibling', { payload: { slug: `path-${ulid().slice(-8).toLowerCase()}`, name: 'Path', owner } });
    expectReceiptPath(await handler({ tenantId: t, scopeId: parent, vertical: 'demo-vert', ...pathCtx(deliveryPath) }, req), deliveryPath);
  });
});

describe('provisionChildHandler — provisions a child of the drained scope (#2995)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const parent = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const drainCtx = () => ({ tenantId: t, scopeId: parent, vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE });
  let captured: { parentScopeId?: string; scopeType?: string; childOf?: string } | undefined;
  const fakeVertical = {
    // A retry meets the scope its first pass activated, and that pass seated its owner.
    ownerSeat: async () => ({ state: 'unclaimed', owner: null, firstSignIn: null, claimLink: null }),
    provisionInstance: async (input: { scopeId: string; parentScopeId?: string; scopeType?: string; childOf?: string }) => {
      captured = input;
      return { tenantId: t, scopeId: input.scopeId, owner };
    },
  } as unknown as VerticalClient;
  const handlers = () => ({
    'provision-child': provisionChildHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical }),
    'provision-sibling': provisionSiblingHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical }),
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-drain-child-'));
    // A typed surface with no module: `home` holds `record` and `note` children.
    host = new SqliteScopeHost({
      dir,
      permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record', 'note'] }, { name: 'record', modules: [] }, { name: 'note', modules: [] }] },
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, parent);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('binds a child to what the script serves when its parent has no version to hand on', async () => {
    const vertical = `unbound-${ulid().toLowerCase()}`;
    const version = ulid();
    await host.admin.registerVertical(staff, { slug: vertical, name: 'Unbound', source: 'cli' });
    await host.admin.publishVersion(staff, { id: version, verticalSlug: vertical, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${vertical}-v1` });
    await host.admin.admitVersion(staff, version);
    await host.admin.setVerticalServing(staff, vertical, { ref: `${vertical}-serving`, versionId: version, doClasses: [], migrationTag: 'v1' });
    const unbound = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: unbound, vertical });
    await host.admin.activateScope(staff, t, unbound);
    const outcome = await handlers()['provision-child']({ ...drainCtx(), scopeId: unbound, vertical }, intent('provision-child', { payload: { scopeType: 'record', slug: 'p-unbound', name: 'Patient', owner } }));
    expect(await host.admin.getScopeRecord(staff, t, scopeId.parse((outcome.result as { scopeId: string }).scopeId)))
      .toMatchObject({ status: 'active', servingRef: `${vertical}-serving`, verticalVersionId: version });

    // A parent that has one hands it on, and the child keeps it: the two are one deployment, whatever the script serves.
    const next = ulid();
    await host.admin.publishVersion(staff, { id: next, verticalSlug: vertical, version: '1.1.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${vertical}-v2` });
    await host.admin.admitVersion(staff, next);
    await host.admin.bindScopeVersion(staff, t, unbound, next);
    const beside = await handlers()['provision-child']({ ...drainCtx(), scopeId: unbound, vertical }, intent('provision-child', { payload: { scopeType: 'record', slug: 'p-beside', name: 'Patient', owner } }));
    expect((await host.admin.getScopeRecord(staff, t, scopeId.parse((beside.result as { scopeId: string }).scopeId)))?.verticalVersionId).toBe(next);
  });

  it('seats a child in the version its parent is served per, and records it before the child is seated', async () => {
    const vertical = `per-version-${ulid().toLowerCase()}`;
    const version = ulid();
    await host.admin.registerVertical(staff, { slug: vertical, name: 'Per version', source: 'cli' });
    await host.admin.publishVersion(staff, { id: version, verticalSlug: vertical, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${vertical}-v1` });
    await host.admin.admitVersion(staff, version);
    const above = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: above, vertical });
    await host.admin.activateScope(staff, t, above);
    await host.admin.bindScopeVersion(staff, t, above, version);
    const reached: unknown[] = [];
    let down = true;
    const handler = provisionChildHandler({
      host, actor: staff,
      resolveVerticalForScope: async (at) => {
        reached.push([at.verticalVersionId, at.servingRef ?? null]);
        return { ...fakeVertical, provisionInstance: async (...args: Parameters<VerticalClient['provisionInstance']>) => {
          if (down) throw new ControlPlaneError(503, 'not now');
          return fakeVertical.provisionInstance(...args);
        } } as VerticalClient;
      },
    });
    const req = intent('provision-child', { payload: { scopeType: 'record', slug: 'p-per-version', name: 'Patient', owner } });
    const pass = async () => {
      const outcome = await handler({ ...drainCtx(), scopeId: above, vertical }, req);
      req.result = outcome.result ?? null;
      return host.admin.getScopeRecord(staff, t, scopeId.parse((outcome.result as { scopeId: string }).scopeId));
    };
    expect(await pass()).toMatchObject({ status: 'provisioning', verticalVersionId: version });
    down = false;
    expect(await pass()).toMatchObject({ status: 'active', verticalVersionId: version });
    expect(reached).toEqual([[version, null], [version, null]]);
  });

  it('provisions and activates the child under the drained scope, and tells the vertical its parent and type', async () => {
    const req = intent('provision-child', { payload: { scopeType: 'record', slug: 'p-1', name: 'Patient 1', owner } });
    const { client, settled } = fakeTransport([req]);
    expect(await drainScopePlatformRequests(client, drainCtx(), handlers())).toMatchObject({ done: 1 });
    const child = scopeId.parse((settled[0]!.result as { scopeId: string }).scopeId);
    expect(await host.admin.getScopeRecord(staff, t, child)).toMatchObject({ status: 'active', parentScopeId: parent, scopeType: 'record' });
    // The link the vertical fixes in the child's own storage, named apart from the scope that asked.
    expect(captured).toMatchObject({ parentScopeId: parent, scopeType: 'record', childOf: parent });

    // A child provisions no sibling: its parent does, through provision-child.
    const sibling = intent('provision-sibling', { payload: { slug: 'p-2', name: 'Patient 2', owner } });
    const fromChild = fakeTransport([sibling]);
    await drainScopePlatformRequests(fromChild.client, { ...drainCtx(), scopeId: child }, handlers());
    expect(fromChild.settled[0]).toMatchObject({ status: 'failed', lastError: expect.stringMatching(/provisioned by its parent, through provision-child/) });
  });

  it('makes one scope of a request however often it runs, and none again once that scope is gone', async () => {
    let held = false;
    const slug = `once-${ulid().toLowerCase()}`;
    const handler = provisionChildHandler({ host, actor: staff, resolveVerticalForScope: async () => fakeVertical, scopeBackups: { holds: async () => held } });
    const request = intent('provision-child', { payload: { scopeType: 'record', slug, name: 'Once', owner } });
    const run = (over: Partial<PlatformRequest> = {}) => handler(drainCtx(), { ...request, ...over });
    const made = async () => (await host.admin.listScopes(staff, { tenantId: t })).filter((x) => x.slug === slug).map((x) => x.id);

    // The first run's answer never reached the request, so the second starts with none.
    const first = await run();
    expect([first, await run()]).toEqual([first, { status: 'done', result: first.result }]);
    const { scopeId: id } = first.result as { scopeId: string };
    expect([await made(), id.slice(0, 10)]).toEqual([[id], request.id.slice(0, 10)]);

    // An id an earlier release recorded is kept, and refused where its scope was removed.
    const recorded = ulid();
    held = true;
    expect(await run({ result: { scopeId: recorded } })).toMatchObject({ status: 'failed', result: { scopeId: recorded }, failure: { code: 'conflict' } });

    await host.admin.suspendScope(staff, t, scopeId.parse(id));
    expect(await run()).toMatchObject({ status: 'done', result: { scopeId: id, note: expect.stringMatching(/is suspended/) } });
    await host.admin.archiveScope(staff, t, scopeId.parse(id));
    expect(await run()).toMatchObject({ status: 'failed', result: { scopeId: id }, error: expect.stringMatching(/is archived/), failure: { code: 'conflict' } });
    expect(await made()).toEqual([id]);
  });

  it.each([
    ["another app's scope", { vertical: 'other-vert' }],
    ['a scope of the app with no parent', { vertical: 'demo-vert' }],
    ["another parent's child", { vertical: 'demo-vert', child: 'under another' }],
    ['a child of another type', { vertical: 'demo-vert', child: 'of another type' }],
  ])('refuses the id of %s, and changes nothing', async (_what, row: { vertical: string; child?: 'under another' | 'of another type' }) => {
    const taken = scopeId.parse(ulid());
    const slug = `taken-${taken.toLowerCase()}`;
    let link = {};
    if (row.child === 'of another type') link = { parentScopeId: parent, scopeType: 'note' };
    if (row.child === 'under another') {
      const other = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: other, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, t, other);
      link = { parentScopeId: other, scopeType: 'record' };
    }
    await host.provisionScope(staff, { tenantId: t, scopeId: taken, slug, vertical: row.vertical, ...link });
    const before = await host.admin.getScopeRecord(staff, t, taken);
    const resolveVerticalForScope = vi.fn(async () => fakeVertical);
    const handler = provisionChildHandler({ host, actor: staff, resolveVerticalForScope });
    const req = intent('provision-child', { payload: { scopeType: 'record', slug, name: 'Taken', owner }, result: { scopeId: taken } });

    expect(await handler(drainCtx(), req)).toMatchObject({ status: 'failed', failure: { code: 'conflict' } });
    expect(resolveVerticalForScope).not.toHaveBeenCalled();
    expect(await host.admin.getScopeRecord(staff, t, taken)).toEqual(before);
  });

  it('settles a link the host refuses failed at once, attributed to the platform, creating nothing', async () => {
    // `home` is never a child (refused by the payload), and a `record` holds none (refused by the host).
    const refusedByHost = intent('provision-child', { payload: { scopeType: 'record', slug: 'p-3', name: 'Patient 3', owner } });
    const child = (await host.admin.listScopes(staff, { tenantId: t })).find((x) => x.parentScopeId === parent)!.id;
    const before = (await host.admin.listScopes(staff, { tenantId: t })).length;
    const { client, settled } = fakeTransport([refusedByHost]);
    expect(await drainScopePlatformRequests(client, { ...drainCtx(), scopeId: child }, handlers())).toMatchObject({ failed: 1, pending: 0 });
    expect(settled[0]).toMatchObject({
      status: 'failed',
      lastError: expect.stringMatching(/one level deep/),
      failure: { origin: 'platform', code: 'validation_failed', permission: null },
    });
    expect(await host.admin.listScopes(staff, { tenantId: t })).toHaveLength(before);
  });

  it("with parent 'home', provisions the child under the app's home scope, whichever install asked (#3625)", async () => {
    // A second install from before #3625: an ordinary home-type scope, not the home.
    const later = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: later, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, later);
    const req = intent('provision-child', { payload: { scopeType: 'record', slug: 'p-home', name: 'Patient H', owner, parent: 'home' } });
    const { client, settled } = fakeTransport([req]);
    expect(await drainScopePlatformRequests(client, { ...drainCtx(), scopeId: later }, handlers())).toMatchObject({ done: 1 });
    const child = scopeId.parse((settled[0]!.result as { scopeId: string }).scopeId);
    expect(await host.admin.getScopeRecord(staff, t, child)).toMatchObject({ parentScopeId: parent, scopeType: 'record' });
    expect(captured).toMatchObject({ parentScopeId: parent, childOf: parent });
  });

  it('settles a sibling beside the home scope of a typed app failed at once, creating nothing (#2993)', async () => {
    const before = (await host.admin.listScopes(staff, { tenantId: t })).length;
    const req = intent('provision-sibling', { payload: { slug: 'second-clinic', name: 'Second clinic', owner } });
    const { client, settled } = fakeTransport([req]);
    expect(await drainScopePlatformRequests(client, drainCtx(), handlers())).toMatchObject({ failed: 1, pending: 0 });
    expect(settled[0]).toMatchObject({
      status: 'failed',
      lastError: expect.stringMatching(/a new scope is a child of it \(provision-child\)/),
      failure: { origin: 'platform', code: 'conflict', permission: null },
    });
    expect(await host.admin.listScopes(staff, { tenantId: t })).toHaveLength(before);
  });

  it.each(DELIVERY_PATHS)('a provisioned child records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const req = intent('provision-child', { payload: { scopeType: 'record', slug: `path-${ulid().slice(-8).toLowerCase()}`, name: 'Path', owner } });
    const outcome = await handlers()['provision-child']({ tenantId: t, scopeId: parent, vertical: 'demo-vert', ...pathCtx(deliveryPath) }, req);
    expectReceiptPath(outcome, deliveryPath);
  });
});

describe('setting a scope up again after a move of it took its data to the script the app is served from, or away from there', () => {
  const staff = platformActorId.parse(ulid());
  const owner = principalId.parse(ulid());
  const SERVING = 'demo-vert-serving';
  let dir: string;
  let host: SqliteScopeHost;
  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([
    ['provision-sibling', 'destination'], ['provision-child', 'destination'], ['provision-tenant', 'destination'],
    ['provision-sibling', 'source'], ['provision-child', 'source'],
  ] as const)('%s leaves it where it is, and ends: that script is the %s of the move', async (kind, role) => {
    dir = mkdtempSync(join(tmpdir(), 'cp-drain-loaded-'));
    host = new SqliteScopeHost({
      dir,
      ...(kind === 'provision-child' ? { permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] } } : {}),
    });
    const [t, parent, managed, proposed] = [tenantId.parse(ulid()), scopeId.parse(ulid()), ulid(), ulid()];
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.registerVertical(staff, { slug: 'demo-vert', name: 'Demo', source: 'cli' });
    await host.admin.setVerticalTenantProvisioner(staff, 'demo-vert', true);
    const version = ulid();
    await host.admin.publishVersion(staff, {
      id: version, verticalSlug: 'demo-vert', version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: 'demo-vert-v1',
    });
    await host.admin.admitVersion(staff, version);
    await host.provisionScope(staff, { tenantId: t, scopeId: parent, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, parent);
    await host.admin.bindScopeVersion(staff, t, parent, version);

    let calls = 0;
    const vertical = { provisionInstance: async () => { calls++; throw new ControlPlaneError(503, 'not yet'); } } as unknown as VerticalClient;
    const deps = { host, actor: staff, resolveVerticalForScope: async () => vertical };
    const payload = {
      'provision-sibling': { slug: 'next', name: 'Next', owner },
      'provision-child': { scopeType: 'record', slug: 'next', name: 'Next', owner },
      'provision-tenant': { tenant: { id: managed, slug: 'customer', name: 'Customer' }, instance: { vertical: 'demo-vert', scopeId: proposed, slug: 'main', name: 'Main', owner }, entitlements: [] },
    }[kind];
    const handler = { 'provision-sibling': provisionSiblingHandler, 'provision-child': provisionChildHandler, 'provision-tenant': provisionTenantHandler }[kind](deps);
    const run = (result: PlatformRequest['result']) =>
      handler({ tenantId: t, scopeId: parent, vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE }, intent(kind, { payload, result }));

    const first = await run(null);
    expect([first.status, calls], JSON.stringify(first)).toEqual(['pending', 1]);
    const at = kind === 'provision-tenant'
      ? { t: tenantId.parse(managed), s: scopeId.parse(proposed) }
      : { t, s: scopeId.parse((first.result as { scopeId: string }).scopeId) };
    await host.admin.setVerticalServing(staff, 'demo-vert', { ref: SERVING, versionId: version, doClasses: [], migrationTag: 'g' });
    await host.admin.setScopeServingRef(staff, t, parent, SERVING);
    const moveId = ulid();
    await host.admin.recordScopeScriptCopy(staff, at.t, at.s, SERVING, moveId, { role, ...(role === 'destination' ? { loadStamp: ulid() } : {}) });
    await host.admin.settleScopeScriptCopy(staff, at.t, at.s, SERVING, moveId, ...(role === 'source' ? ['eligible', { loadStamp: ulid(), revision: '1' }] as const : ['retained'] as const));
    const before = await host.admin.getScopeRecord(staff, at.t, at.s);

    const { client, settled } = fakeTransport([intent(kind, { payload, result: first.result as PlatformRequest['result'] })]);
    const filed: unknown[] = [];
    const report = await drainScopePlatformRequests(client, { tenantId: t, scopeId: parent, vertical: 'demo-vert', scope: INSTALL, lifecycle: LIVE }, { [kind]: handler }, { recordFailure: (row) => void filed.push(row) });
    expect([report.failed, calls, await host.admin.getScopeRecord(staff, at.t, at.s)]).toEqual([1, 1, before]);
    expect(settled[0]).toMatchObject({ status: 'failed', lastError: expect.stringContaining('with its data') });
    // Staff learn of it, and of which scope to move: the row itself names the one that asked.
    expect(filed).toEqual([expect.objectContaining({ operation: `intent.${kind}`, stage: 'terminal', detail: expect.stringMatching(new RegExp(`scope ${at.s} .*with its data`)) })]);
  });
});

describe('archiveScopeHandler — archives a sibling named in the intent', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const current = scopeId.parse(ulid()); // the scope the intent was drained from
  const target = scopeId.parse(ulid()); // the sibling to archive

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-archive-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    for (const s of [current, target]) {
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'demo-vert' });
      await host.admin.activateScope(staff, t, s);
    }
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const handler = () => archiveScopeHandler({ host, actor: staff });
  const ctx = { tenantId: t, scopeId: current, vertical: 'demo-vert' };

  it('archives the target scope, and is idempotent on a re-run', async () => {
    const outcome = await handler()(ctx, intent('archive-scope', { payload: { scopeId: target } }));
    expect(outcome.status).toBe('done');
    expect((await host.admin.getScopeRecord(staff, t, target))?.status).toBe('archived');

    // Idempotent: an already-archived target is a no-op success (a retry never wedges).
    const again = await handler()(ctx, intent('archive-scope', { payload: { scopeId: target } }));
    expect(again.status).toBe('done');
  });

  it('refuses a target running a different vertical (bounded to the drained scope\'s vertical)', async () => {
    const foreign = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: foreign, vertical: 'other-vert' });
    await host.admin.activateScope(staff, t, foreign);

    const outcome = await handler()(ctx, intent('archive-scope', { payload: { scopeId: foreign } }));
    expect(outcome.status).toBe('failed');
    expect((await host.admin.getScopeRecord(staff, t, foreign))?.status).toBe('active'); // untouched
  });

  it.each(DELIVERY_PATHS)('an archive, and its idempotent re-run, record the drain context’s delivery path (%s)', async (deliveryPath) => {
    const own = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: own, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, t, own);
    const drained = { ...ctx, ...pathCtx(deliveryPath) };
    expectReceiptPath(await handler()(drained, intent('archive-scope', { payload: { scopeId: own } })), deliveryPath);
    expectReceiptPath(await handler()(drained, intent('archive-scope', { payload: { scopeId: own } })), deliveryPath);
  });
});

describe('provisionTenantHandler — a manager vertical creates a NEW customer tenant (#412)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const managerTenant = tenantId.parse(ulid());
  const managerScope = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const ctx = { tenantId: managerTenant, scopeId: managerScope, vertical: 'manager-console' };

  let provisioned: { scopeId?: string; owner?: string; ownerEmail?: string; entitlements?: EntitlementGrant[] } | undefined;
  let configured: { entries?: Array<{ key: string; value: string }> } | undefined;
  /** How the fake deployment answers an `ownerEmail` (#3202): reserved, dropped as an older one does, or refused. */
  let addressed: 'reserved' | 'dropped' | 'refused' = 'reserved';
  const fakeVertical = {
    provisionInstance: async (input: {
      tenantId: string;
      scopeId: string;
      owner: string;
      ownerEmail?: string;
      entitlements?: EntitlementGrant[];
    }) => {
      provisioned = input;
      if (input.ownerEmail && addressed === 'refused') throw new ControlPlaneError(501, 'no owner seat to reserve');
      const reserved = input.ownerEmail && addressed === 'reserved' ? { ownerAddressReserved: true } : {};
      return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner, ...reserved };
    },
    configureInstance: async (input: { entries: Array<{ key: string; value: string }> }) => {
      configured = input;
    },
    // What an installed app answers on a re-drain: the record its first provision wrote.
    ownerSeat: async () => ({ state: 'unclaimed', owner: null, firstSignIn: null, claimLink: null }),
  } as unknown as VerticalClient;

  const deps = () => ({
    host,
    actor: staff,
    resolveVerticalForScope: async () => fakeVertical,
  });

  /** A well-formed provision-tenant payload; ids proposed by the caller (idempotent join keys). */
  const payloadFor = (t: string, s: string) => ({
    tenant: { id: t, slug: `customer-${t.slice(-8).toLowerCase()}`, name: 'Customer One' },
    instance: { vertical: 'managed-product', scopeId: s, slug: 'main', name: 'Main', owner },
    entitlements: [{ key: 'flows', plan: 'pro' }],
    config: { ISSUER_DOMAIN: 'auth.customer-1.example' },
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-provtenant-'));
    host = new SqliteScopeHost({ dir });
    // The manager's registration carries its declared SKU universe (invariant 3's bound).
    await host.admin.registerVertical(staff, {
      slug: 'manager-console',
      name: 'Manager Console',
      source: 'builtin',
      entitlements: ['flows', 'vault'],
    });
    // The capability is a staff GRANT on the registry row (#444), not deployment config.
    await host.admin.setVerticalTenantProvisioner(staff, 'manager-console', true);
    await host.admin.createTenant(staff, { id: managerTenant, slug: 'manager', name: 'Manager' });
    await host.provisionScope(staff, { tenantId: managerTenant, scopeId: managerScope, vertical: 'manager-console' });
    await host.admin.activateScope(staff, managerTenant, managerScope);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('settles a create under a scope id with held copies and no row, and not a retry that finds its row', async () => {
    const newTenant = ulid();
    const newScope = ulid();
    const request = intent('provision-tenant', { payload: payloadFor(newTenant, newScope) });
    const held = { ...deps(), scopeBackups: { holds: async () => true } };

    expect(await provisionTenantHandler(held)(ctx, request)).toMatchObject({ status: 'failed', failure: { code: 'conflict' } });
    expect(await host.admin.getScopeRecord(staff, tenantId.parse(newTenant), scopeId.parse(newScope))).toBeUndefined();

    expect(await provisionTenantHandler(deps())(ctx, request)).toMatchObject({ status: 'done' });
    expect(await provisionTenantHandler(held)(ctx, request)).toMatchObject({ status: 'done' });
  });

  it("settles a create under the id of another app's scope, and changes nothing", async () => {
    const managed = tenantId.parse(ulid());
    await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: { ...payloadFor(managed, ulid()), entitlements: [] } }));
    const taken = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: managed, scopeId: taken, slug: 'second', vertical: 'other-vert' });
    const before = await host.admin.getScopeRecord(staff, managed, taken);
    const grants = await host.admin.listEntitlements(staff, managed);
    const resolveVerticalForScope = vi.fn(async () => fakeVertical);
    const p = payloadFor(managed, taken);
    const request = intent('provision-tenant', { payload: { ...p, instance: { ...p.instance, slug: 'second' } } });

    expect(await provisionTenantHandler({ ...deps(), resolveVerticalForScope })(ctx, request)).toMatchObject({ status: 'failed', failure: { code: 'conflict' } });
    expect(resolveVerticalForScope).not.toHaveBeenCalled();
    expect(await host.admin.listEntitlements(staff, managed)).toEqual(grants);
    expect(await host.admin.getScopeRecord(staff, managed, taken)).toEqual(before);
  });

  it('creates the tenant + first scope of the PAYLOAD vertical, grants + projects, delivers config, activates', async () => {
    const newTenant = ulid();
    const newScope = ulid();
    const outcome = await provisionTenantHandler(deps())(
      ctx,
      intent('provision-tenant', { payload: payloadFor(newTenant, newScope) }),
    );

    expect(outcome).toMatchObject({ status: 'done', result: { tenantId: newTenant, scopeId: newScope } });
    const record = await host.admin.getScopeRecord(staff, tenantId.parse(newTenant), scopeId.parse(newScope));
    expect(record?.status).toBe('active');
    expect(record?.vertical).toBe('managed-product'); // the payload's vertical, never the manager's
    // Provenance (#412): the customer tenant is stamped with the MANAGER's tenant id
    // (from ctx, host-derived), so the fleet can tell it from a direct staff create.
    const created = (await host.admin.listTenants(staff)).find((t) => t.id === newTenant);
    expect(created?.provisionedByTenant).toBe(managerTenant);
    // The instance was materialized with the granted plan projected (#310) and config delivered.
    expect(provisioned?.scopeId).toBe(newScope);
    expect(provisioned?.owner).toBe(owner);
    expect(provisioned?.entitlements?.find((e) => e.entitlementKey === 'flows')).toMatchObject({ plan: 'pro' });
    expect(configured?.entries).toEqual([{ key: 'ISSUER_DOMAIN', value: 'auth.customer-1.example' }]);
    expect(provisioned).not.toHaveProperty('ownerEmail');
    // No domain configured (a self-host): no address is bound, as before #3202.
    expect(outcome).toMatchObject({ result: { hostname: null } });
    expect(await host.admin.listHostnames(staff, { scopeId: scopeId.parse(newScope) })).toEqual([]);
  });

  it('refuses a staff-only key in config before the tenant is created (K-71)', async () => {
    const refusedTenant = ulid();
    const payload = { ...payloadFor(refusedTenant, ulid()), config: { 'substrat:partitions': '256' } };
    const outcome = await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload }));
    expect(outcome).toMatchObject({ status: 'failed', error: "'substrat:partitions' is set by staff only", failure: { code: 'validation_failed' } });
    expect(await host.admin.getTenant(staff, tenantId.parse(refusedTenant))).toBeUndefined();
  });

  it('refuses a provisioner already PAYER_ANCESTORS_MAX levels deep, and lets one a level higher provision (D-80)', async () => {
    // manager → l1 → l2 → l3: l3 has three ancestors, l2 two.
    const chain = [managerTenant];
    for (const name of ['l1', 'l2', 'l3']) {
      const next = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: next, slug: `${name}-${next.slice(-6).toLowerCase()}`, name, provisionedByTenant: chain.at(-1)! });
      chain.push(next);
    }
    const refusedTenant = ulid();
    const refused = await provisionTenantHandler(deps())(
      { ...ctx, tenantId: chain[3]! },
      intent('provision-tenant', { payload: payloadFor(refusedTenant, ulid()) }),
    );
    expect(refused).toMatchObject({ status: 'failed', error: expect.stringContaining('at most 3 are allowed') });
    expect(await host.admin.getTenant(staff, tenantId.parse(refusedTenant))).toBeUndefined();
    const allowed = await provisionTenantHandler(deps())(
      { ...ctx, tenantId: chain[2]! },
      intent('provision-tenant', { payload: payloadFor(ulid(), ulid()) }),
    );
    expect(allowed).toMatchObject({ status: 'done' });
  });

  it('binds the default hostname <tenant>-<vertical> and keeps that one name on a retry (#3202)', async () => {
    const p = payloadFor(ulid(), ulid());
    const req = intent('provision-tenant', { payload: p });
    const handler = provisionTenantHandler({ ...deps(), hostnameDomain: 'substrat.test' });
    const expected = `${p.tenant.slug}-managed-product.global.substrat.test`;
    expect(await handler(ctx, req)).toMatchObject({ status: 'done', result: { hostname: expected } });
    expect(await handler(ctx, req)).toMatchObject({ status: 'done', result: { hostname: expected } });
    expect(await host.admin.listHostnames(staff, { scopeId: scopeId.parse(p.instance.scopeId) })).toEqual([
      expect.objectContaining({ hostname: expected, surface: 'app', canonical: true, status: 'active' }),
    ]);
  });

  it('a retry finishes the activation of a name an earlier pass bound but left pending (#3202)', async () => {
    const p = payloadFor(ulid(), ulid());
    const req = intent('provision-tenant', { payload: p });
    const handler = provisionTenantHandler({ ...deps(), hostnameDomain: 'substrat.test' });
    const expected = `${p.tenant.slug}-managed-product.global.substrat.test`;
    // The first pass binds the name, then stops before the status flip.
    const flip = vi.spyOn(host.admin, 'setHostnameStatus').mockRejectedValueOnce(new Error('worker stopped'));
    try {
      expect(await handler(ctx, req)).toMatchObject({ status: 'pending' });
      expect(await handler(ctx, req)).toMatchObject({ status: 'done', result: { hostname: expected } });
    } finally {
      flip.mockRestore();
    }
    expect(await host.admin.listHostnames(staff, { scopeId: scopeId.parse(p.instance.scopeId) })).toEqual([
      expect.objectContaining({ hostname: expected, surface: 'app', canonical: true, status: 'active' }),
    ]);
  });

  it("takes the scope-tailed name when another scope holds <tenant>-<vertical> (#3202)", async () => {
    const p = payloadFor(ulid(), ulid());
    const taken = `${p.tenant.slug}-managed-product.global.substrat.test`;
    await host.admin.bindHostname(staff, { hostname: taken, tenantId: managerTenant, scopeId: managerScope, surface: 'app', region: null, canonical: false });
    const outcome = await provisionTenantHandler({ ...deps(), hostnameDomain: 'substrat.test' })(
      ctx,
      intent('provision-tenant', { payload: p }),
    );
    const tail = p.instance.scopeId.slice(-6).toLowerCase();
    expect(outcome).toMatchObject({
      status: 'done',
      result: { hostname: `${p.tenant.slug}-managed-product-${tail}.global.substrat.test` },
    });
  });

  it("hands the vertical the requester's address, so the owner seat is reserved for it (#3202)", async () => {
    const p = payloadFor(ulid(), ulid());
    const outcome = await provisionTenantHandler(deps())(
      ctx,
      intent('provision-tenant', { payload: { ...p, instance: { ...p.instance, ownerEmail: 'founder@example.com' } } }),
    );
    expect(outcome).toMatchObject({ status: 'done' });
    expect(provisioned).toMatchObject({ owner, ownerEmail: 'founder@example.com' });
  });

  it.each(['dropped', 'refused'] as const)(
    'fails, and never activates the scope, when the deployment %s the address (#3202)',
    async (answer) => {
      const [t, sc] = [ulid(), ulid()];
      const p = payloadFor(t, sc);
      addressed = answer;
      try {
        const outcome = await provisionTenantHandler(deps())(
          ctx,
          intent('provision-tenant', { payload: { ...p, instance: { ...p.instance, ownerEmail: 'founder@example.com' } } }),
        );
        expect(outcome).toMatchObject({ status: 'failed', error: expect.stringMatching(/did not reserve the owner seat/) });
        const record = await host.admin.getScopeRecord(staff, tenantId.parse(t), scopeId.parse(sc));
        expect(record?.status).not.toBe('active');
      } finally {
        addressed = 'reserved';
      }
    },
  );

  type Payload = ReturnType<typeof payloadFor>;
  it.each([
    ['vertical Crm', (p: Payload) => ({ ...p, instance: { ...p.instance, vertical: 'Crm' } }), /^provision-tenant payload is malformed: instance\.vertical: /],
    ["vertical ''", (p: Payload) => ({ ...p, instance: { ...p.instance, vertical: '' } }), /^provision-tenant payload is malformed: instance\.vertical: /],
    ['vertical a/b/c', (p: Payload) => ({ ...p, instance: { ...p.instance, vertical: 'a/b/c' } }), /^provision-tenant payload is malformed: instance\.vertical: /],
    ['a whitespace-only instance name', (p: Payload) => ({ ...p, instance: { ...p.instance, name: '   ' } }), /^provision-tenant payload is malformed: instance\.name: /],
    ['an owner that is not a principal', (p: Payload) => ({ ...p, instance: { ...p.instance, owner: 'not-a-principal' } }), /^provision-tenant payload is malformed: instance\.owner: /],
    ['an ownerEmail that is not an address', (p: Payload) => ({ ...p, instance: { ...p.instance, ownerEmail: 'founder' } }), /^provision-tenant payload is malformed: instance\.ownerEmail: /],
    // These parse as a payload; the writes below them would refuse them, so the check before
    // any write does.
    ['an instance slug provisioning does not admit', (p: Payload) => ({ ...p, instance: { ...p.instance, slug: 'Main Site' } }), /./],
    ['a tenant slug createTenant does not admit', (p: Payload) => ({ ...p, tenant: { ...p.tenant, slug: 'Customer One' } }), /./],
    ['a tenant id that is not one', (p: Payload) => ({ ...p, tenant: { ...p.tenant, id: 'not-a-tenant-id' } }), /./],
  ])('settles a payload with %s failed at once, as validation_failed, creating and granting nothing', async (_case, change, error) => {
    const newTenant = ulid();
    const req = intent('provision-tenant', { payload: change(payloadFor(newTenant, ulid())) });
    const { client, settled } = fakeTransport([req]);

    const report = await drainScopePlatformRequests(client, { ...ctx, scope: INSTALL, lifecycle: LIVE }, {
      'provision-tenant': provisionTenantHandler(deps()),
    });

    // Terminal on the first pass: not left pending to be retried every pass up to the ceiling.
    expect(report).toEqual({ drained: 1, done: 0, failed: 1, pending: 0 });
    expect(settled).toEqual([
      expect.objectContaining({
        id: req.id,
        status: 'failed',
        lastError: expect.stringMatching(error),
        failure: { origin: 'platform', code: 'validation_failed', permission: null },
      }),
    ]);
    expect((await host.admin.listTenants(staff)).some((t) => t.id === newTenant)).toBe(false);
    expect(await host.admin.listEntitlements(staff, tenantId.parse(newTenant))).toEqual([]);
    expect(await host.admin.listScopes(staff, { tenantId: tenantId.parse(newTenant) })).toEqual([]);
  });

  // Once the tenant is written, a throw keeps its old classification whatever it says: a refusal
  // settled terminal there would leave a tenant no later pass finishes. The pre-write check above
  // is the only place an input refusal is terminal.
  it.each([
    ['a validation_failed refusal', substratError('validation_failed', 'provisionScope: name must not be empty or whitespace')],
    ['a parse failure', new z.ZodError([{ code: 'custom', path: ['vertical'], message: 'stored row does not parse', input: '' }])],
    ['any other throw', new Error('directory unavailable')],
  ] as const)('a scope provision failing after the tenant exists with %s stays pending, and the next pass finishes it', async (_case, thrown) => {
    const newTenant = ulid();
    const newScope = ulid();
    const req = intent('provision-tenant', { payload: payloadFor(newTenant, newScope) });
    const handler = { 'provision-tenant': provisionTenantHandler(deps()) };
    const first = fakeTransport([req]);
    const provision = vi.spyOn(host, 'provisionScope').mockRejectedValueOnce(thrown);
    try {
      expect(await drainScopePlatformRequests(first.client, { ...ctx, scope: INSTALL, lifecycle: LIVE }, handler)).toMatchObject({ pending: 1, failed: 0 });
    } finally {
      provision.mockRestore();
    }
    expect(first.settled[0]).toMatchObject({ id: req.id, status: 'pending' });
    expect((await host.admin.listTenants(staff)).some((t) => t.id === newTenant)).toBe(true);
    const next = fakeTransport([{ ...req, attempts: 1 }]);
    expect(await drainScopePlatformRequests(next.client, { ...ctx, scope: INSTALL, lifecycle: LIVE }, handler)).toMatchObject({ done: 1 });
  });

  it('drains a payload whose vertical is a slug to done', async () => {
    const newTenant = ulid();
    const newScope = ulid();
    const req = intent('provision-tenant', { payload: payloadFor(newTenant, newScope) });
    const { client, settled } = fakeTransport([req]);
    const report = await drainScopePlatformRequests(client, { ...ctx, scope: INSTALL, lifecycle: LIVE }, {
      'provision-tenant': provisionTenantHandler(deps()),
    });
    expect(report).toEqual({ drained: 1, done: 1, failed: 0, pending: 0 });
    expect(settled[0]).toMatchObject({ id: req.id, status: 'done' });
  });

  it('converges on a re-drain: same proposed ids, every step an idempotent no-op', async () => {
    const newTenant = ulid();
    const newScope = ulid();
    const run = () =>
      provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: payloadFor(newTenant, newScope) }));
    expect((await run()).status).toBe('done');
    const again = await run();
    expect(again).toMatchObject({ status: 'done', result: { tenantId: newTenant, scopeId: newScope } });
  });

  // #2564: an existing id makes the create a no-op, so ownership is what stops the writes after it.
  it.each([
    ['a tenant created another way', null],
    ["another manager's tenant", 'other'],
  ] as const)('refuses %s with the ownership sentence, granting and provisioning nothing', async (_case, by) => {
    const other = tenantId.parse(ulid());
    const otherManager = tenantId.parse(ulid());
    if (by) await host.admin.createTenant(staff, { id: otherManager, slug: `m-${otherManager.slice(-8).toLowerCase()}`, name: 'M' });
    await host.admin.createTenant(staff, {
      id: other,
      slug: `o-${other.slice(-8).toLowerCase()}`,
      name: 'Other',
      provisionedByTenant: by ? otherManager : null,
    });
    const outcome = await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: payloadFor(other, ulid()) }));
    expect(outcome).toEqual({
      status: 'failed',
      error: "the payload's tenant was not provisioned by this app's tenant",
      failure: { origin: 'platform', code: 'permission_denied', permission: null },
    });
    expect(await host.admin.listEntitlements(staff, other)).toEqual([]);
    expect(await host.admin.listScopes(staff, { tenantId: other })).toEqual([]);
  });

  it('refuses a vertical without the provisioner capability — terminal, with a reason', async () => {
    // Unregistered entirely…
    const outcome = await provisionTenantHandler(deps())(
      { ...ctx, vertical: 'some-other-vertical' },
      intent('provision-tenant', { payload: payloadFor(ulid(), ulid()) }),
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/tenant-provisioner capability/);

    // …and registered but UNGRANTED: registration (a push) is not the grant. With no
    // declared `provisions` either, the refusal points at the manifest fix (#455).
    await host.admin.registerVertical(staff, { slug: 'pushed-console', name: 'Pushed', source: 'cli' });
    const ungranted = await provisionTenantHandler(deps())(
      { ...ctx, vertical: 'pushed-console' },
      intent('provision-tenant', { payload: payloadFor(ulid(), ulid()) }),
    );
    expect(ungranted.status).toBe('failed');
    expect(ungranted.error).toMatch(/tenant-provisioner capability/);
    expect(ungranted.error).toMatch(/declares no `provisions`/);
  });

  it.each([
    ['an instance slug provisioning does not admit', (p: ReturnType<typeof payloadFor>) => ({ ...p, instance: { ...p.instance, slug: 'Main Site' } })],
    ['a tenant slug createTenant does not admit', (p: ReturnType<typeof payloadFor>) => ({ ...p, tenant: { ...p.tenant, slug: 'Customer One' } })],
  ])('answers an ungranted manager with the capability refusal (#455), not %s', async (_case, change) => {
    await host.admin.registerVertical(staff, { slug: 'ungranted-console', name: 'Ungranted', source: 'cli' });
    const outcome = await provisionTenantHandler(deps())(
      { ...ctx, vertical: 'ungranted-console' },
      intent('provision-tenant', { payload: change(payloadFor(ulid(), ulid())) }),
    );
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringMatching(/tenant-provisioner capability/) });
    expect(outcome.failure).toBeUndefined();
  });

  it('distinguishes declared-but-ungranted (#455): the request awaits the staff grant', async () => {
    await host.admin.registerVertical(staff, {
      slug: 'requested-console',
      name: 'Requested',
      source: 'cli',
      provisions: ['managed-product'],
    });
    const outcome = await provisionTenantHandler(deps())(
      { ...ctx, vertical: 'requested-console' },
      intent('provision-tenant', { payload: payloadFor(ulid(), ulid()) }),
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/declares provisions \[managed-product\] but the tenant-provisioner capability has not been granted/);
  });

  it('bounds a granted manager to its DECLARED targets (#412 invariant 4) — and only when it declares', async () => {
    await host.admin.registerVertical(staff, {
      slug: 'bounded-console',
      name: 'Bounded',
      source: 'cli',
      entitlements: ['flows'],
      provisions: ['managed-product'],
    });
    await host.admin.setVerticalTenantProvisioner(staff, 'bounded-console', true);

    // A payload naming a vertical OUTSIDE the declaration settles failed, naming both sides.
    const outside = payloadFor(ulid(), ulid());
    outside.instance.vertical = 'some-other-product';
    const refused = await provisionTenantHandler(deps())(
      { ...ctx, vertical: 'bounded-console' },
      intent('provision-tenant', { payload: outside }),
    );
    expect(refused.status).toBe('failed');
    expect(refused.error).toMatch(/does not include the payload's app 'some-other-product'/);

    // A declared target passes the bound end-to-end.
    const inside = payloadFor(ulid(), ulid());
    inside.tenant.slug = `bounded-${inside.tenant.id.slice(-8).toLowerCase()}`;
    const admitted = await provisionTenantHandler(deps())(
      { ...ctx, vertical: 'bounded-console' },
      intent('provision-tenant', { payload: inside }),
    );
    expect(admitted.status).toBe('done');
    // The suite's main manager ('manager-console') declares nothing and stays UNBOUNDED —
    // the pre-declaration behavior every other test in this file exercises.
  });

  it('refuses an entitlement key outside the manager\'s declared SKUs', async () => {
    const payload = { ...payloadFor(ulid(), ulid()), entitlements: [{ key: 'not-declared', plan: null }] };
    const outcome = await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload }));
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/'not-declared' is not among the SKUs/);
  });

  it("ignores a declared SKU that is another vertical's slug or a platform key, even for a manager (#2388)", async () => {
    await host.admin.registerVertical(staff, { slug: 'crm', name: 'Crm', source: 'cli' });
    await host.admin.registerVertical(staff, {
      slug: 'legacy-console',
      name: 'Legacy',
      source: 'cli',
      entitlements: ['crm', 'builder', 'flows'],
    });
    await host.admin.setVerticalTenantProvisioner(staff, 'legacy-console', true);
    for (const key of ['crm', 'builder']) {
      const payload = { ...payloadFor(ulid(), ulid()), entitlements: [{ key, plan: null }] };
      const outcome = await provisionTenantHandler(deps())(
        { ...ctx, vertical: 'legacy-console' },
        intent('provision-tenant', { payload }),
      );
      expect(outcome.status).toBe('failed');
      expect(outcome.error).toMatch(new RegExp(`'${key}' is not among the SKUs 'legacy-console' declares`));
    }
  });

  it('a tenant slug owned by a DIFFERENT id settles failed (a retry can never converge)', async () => {
    const first = payloadFor(ulid(), ulid());
    expect((await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: first }))).status).toBe(
      'done',
    );
    // Same slug, different proposed tenant id — the fail-closed slug check, surfaced terminal.
    const clash = payloadFor(ulid(), ulid());
    clash.tenant.slug = first.tenant.slug;
    const outcome = await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: clash }));
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/slugs are unique/);
  });

  it('an unbound target vertical settles failed, naming it', async () => {
    const unbound = { ...deps(), resolveVerticalForScope: async () => undefined };
    const payload = { ...payloadFor(ulid(), ulid()), tenant: { id: ulid(), slug: 'customer-2', name: 'Two' } };
    const outcome = await provisionTenantHandler(unbound)(ctx, intent('provision-tenant', { payload }));
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/no deployment is bound for app 'managed-product'/);
  });

  it('adopts a still-provisioning scope onto the serving script between passes (#570)', async () => {
    // The acme incident in miniature: the first pass runs while the scope has no serving
    // pointer to inherit, so its client resolves via the pinned version's script — and the
    // vertical refuses (its tenant store is bound to the SERVING script, not that one).
    const vId = ulid();
    await host.admin.registerVertical(staff, { slug: 'managed-product', name: 'Managed', source: 'cli' });
    await host.admin.publishVersion(staff, {
      id: vId,
      verticalSlug: 'managed-product',
      version: '1.0.0',
      manifestDigest: 'm',
      permissionDigest: 'p',
      migrationDigest: 'g',
      deploymentRef: 'managed-product-v1',
    });
    await host.admin.admitVersion(staff, vId);

    const newTenant = ulid();
    const newScope = ulid();
    const refusing = {
      ...deps(),
      resolveVerticalForScope: async () =>
        ({
          provisionInstance: async () => {
            throw new ControlPlaneError(503, 'no tenant store attached — provision first');
          },
        }) as unknown as VerticalClient,
    };
    const first = await provisionTenantHandler(refusing)(
      ctx,
      intent('provision-tenant', { payload: payloadFor(newTenant, newScope) }),
    );
    expect(first.status).toBe('pending'); // transient by the handler's contract — retried
    const stranded = await host.admin.getScopeRecord(staff, tenantId.parse(newTenant), scopeId.parse(newScope));
    expect(stranded?.servingRef ?? null).toBeNull();

    // The vertical now serves in place. The retry must stamp the scope's serving pointer
    // BEFORE resolving the client, so provisioning, the store-binding patch, and the
    // router all target the one serving script — the #570 convergence.
    await host.admin.setVerticalServing(staff, 'managed-product', {
      ref: 'managed-product-serving',
      versionId: vId,
      doClasses: [],
      migrationTag: 'g',
    });
    let resolvedWith: { servingRef?: string | null } | undefined;
    const capture = {
      ...deps(),
      resolveVerticalForScope: async (scope: { servingRef?: string | null }) => {
        resolvedWith = scope;
        return fakeVertical;
      },
    };
    const retry = await provisionTenantHandler(capture)(
      ctx,
      intent('provision-tenant', { payload: payloadFor(newTenant, newScope) }),
    );
    expect(retry.status).toBe('done');
    expect(resolvedWith?.servingRef).toBe('managed-product-serving');
    const adopted = await host.admin.getScopeRecord(staff, tenantId.parse(newTenant), scopeId.parse(newScope));
    expect(adopted?.servingRef).toBe('managed-product-serving');
    expect(adopted?.verticalVersionId).toBe(vId);
    expect(adopted?.status).toBe('active');
  });

  it('a provisioning scope waits while its serving pointer cannot be read, and comes up on the script it names', async () => {
    const served = `served-${ulid().toLowerCase()}`;
    const vId = ulid();
    await host.admin.registerVertical(staff, { slug: served, name: 'Served', source: 'cli' });
    await host.admin.publishVersion(staff, {
      id: vId, verticalSlug: served, version: '1.0.0', manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${served}-v1`,
    });
    await host.admin.admitVersion(staff, vId);
    const ids = { tenant: ulid(), scope: ulid() };
    const payload = payloadFor(ids.tenant, ids.scope);
    payload.instance.vertical = served;
    payload.tenant.slug = served;
    const resolved: Array<string | null> = [];
    const pass = () => provisionTenantHandler({
      ...deps(),
      resolveVerticalForScope: async (scope: { servingRef?: string | null }) => (resolved.push(scope.servingRef ?? null), fakeVertical),
    })(ctx, intent('provision-tenant', { payload }));
    // Born before its app serves in place, so the row inherited no script.
    const unread = vi.spyOn(host.admin, 'verticalServing').mockRejectedValue(new Error('the directory is unavailable'));
    const first = await pass().finally(() => unread.mockRestore());
    expect([first.status, first.error, resolved]).toEqual(['pending', expect.stringContaining('the directory is unavailable'), []]);

    await host.admin.setVerticalServing(staff, served, { ref: `${served}-serving`, versionId: vId, doClasses: [], migrationTag: 'g' });
    expect((await pass()).status).toBe('done');
    expect(new Set(resolved)).toEqual(new Set([`${served}-serving`]));
  });

  it('a re-drain over the tenant it already activated runs no install without an owner of record', async () => {
    const req = intent('provision-tenant', { payload: payloadFor(ulid(), ulid()) });
    expect((await provisionTenantHandler(deps())(ctx, req)).status).toBe('done');
    let calls = 0;
    const emptied = {
      ...deps(),
      resolveVerticalForScope: async () =>
        ({
          ownerSeat: async () => ({ state: 'unknown', owner: null, firstSignIn: null, claimLink: null }),
          provisionInstance: async () => {
            calls += 1;
          },
        }) as unknown as VerticalClient,
    };
    expect(await provisionTenantHandler(emptied)(ctx, req)).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/Do not run it again/),
    });
    expect(calls).toBe(0);
  });

  it('a re-drain over an active tenant whose app keeps no owner seat provisions nothing again and says so', async () => {
    const payload = payloadFor(ulid(), ulid());
    const req = intent('provision-tenant', { payload });
    expect((await provisionTenantHandler(deps())(ctx, req)).status).toBe('done');
    let calls = 0;
    const seatless = {
      ...deps(),
      resolveVerticalForScope: async () =>
        ({
          ownerSeat: async () => {
            throw new ControlPlaneError(501, 'this app keeps no owner seat');
          },
          provisionInstance: async () => {
            calls += 1;
          },
          configureInstance: async () => {
            calls += 1;
          },
        }) as unknown as VerticalClient,
    };
    expect(await provisionTenantHandler(seatless)(ctx, req)).toMatchObject({
      status: 'done',
      result: { scopeId: payload.instance.scopeId, note: expect.stringMatching(/not provisioned again/) },
    });
    expect(calls).toBe(0);
  });

  it.each(DELIVERY_PATHS)('a provisioned tenant records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const outcome = await provisionTenantHandler(deps())(
      { ...ctx, ...pathCtx(deliveryPath) },
      intent('provision-tenant', { payload: payloadFor(ulid(), ulid()) }),
    );
    expectReceiptPath(outcome, deliveryPath);
  });
});

describe("provisionTenantHandler — a managed tenant signs in at the manager's team auth-server, and is a place there (#3202, D-72)", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const managerTenant = tenantId.parse(ulid());
  const managerScope = scopeId.parse(ulid());
  /** The manager's own team auth-server, and an app of the same tenant that is no issuer. */
  const issuerScope = scopeId.parse(ulid());
  const crmScope = scopeId.parse(ulid());
  /** Another team's auth-server: a real issuer, but not the manager's to name. */
  const otherTenant = tenantId.parse(ulid());
  const otherIssuerScope = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const ctx = { tenantId: managerTenant, scopeId: managerScope, vertical: 'manager-console' };
  const ISSUER = 'https://auth.manager.test';

  /** Everything the platform did outside the directory, in order: ensures at the issuer and deliveries. */
  let calls: Array<
    | { kind: 'ensure'; issuerTenant: string; issuerScope: string; appTenantId: string; appScopeId: string; hostname: string; clientName: string }
    | { kind: 'configure'; scopeId: string; tenantId: string; entries: Array<{ key: string; value: string }> }
  >;
  /**
   * The issuer's `managed_client` record, as the auth-server keeps it (#3261): one client per
   * managed app scope, and a new secret on every ensure.
   */
  let recorded: Map<string, string>;
  let minted = 0;
  let secrets = 0;
  let ensureFails = false;
  let failConfigureOf: string | null = null;
  let unconfigurable: string | null = null;
  let addressed: 'reserved' | 'dropped' = 'reserved';
  const ensureManagedClient = async (input: { tenantId: string; scopeId: string; appTenantId: string; appScopeId: string; hostname: string; clientName: string }) => {
    calls.push({
      kind: 'ensure',
      issuerTenant: input.tenantId,
      issuerScope: input.scopeId,
      appTenantId: input.appTenantId,
      appScopeId: input.appScopeId,
      hostname: input.hostname,
      clientName: input.clientName,
    });
    if (ensureFails) throw new Error('issuer unreachable');
    secrets += 1;
    const known = recorded.get(input.appScopeId);
    if (known) return { clientId: known, clientSecret: `secret-${secrets}`, registered: false };
    minted += 1;
    recorded.set(input.appScopeId, `client-${minted}`);
    return { clientId: `client-${minted}`, clientSecret: `secret-${secrets}`, registered: true };
  };
  /** One fake deployment per scope, recording what it is told. */
  const verticalFor = (scope: string) =>
    ({
      provisionInstance: async (input: { tenantId: string; scopeId: string; owner: string; ownerEmail?: string }) => ({
        tenantId: input.tenantId,
        scopeId: input.scopeId,
        owner: input.owner,
        ...(input.ownerEmail && addressed === 'reserved' ? { ownerAddressReserved: true } : {}),
      }),
      // What an installed app answers on a re-drain: the record its first provision wrote.
      ownerSeat: async () => ({ state: 'unclaimed', owner: null, firstSignIn: null, claimLink: null }),
      configureInstance: async (input: { tenantId: string; scopeId: string; entries: Array<{ key: string; value: string }> }) => {
        calls.push({ kind: 'configure', scopeId: input.scopeId, tenantId: input.tenantId, entries: input.entries });
        if (failConfigureOf === input.scopeId) throw new Error('deployment unreachable');
        if (unconfigurable === input.scopeId) throw new ControlPlaneError(501, 'this deployment takes no delivered configuration');
      },
      ensureManagedClient,
      removeManagedClient: async (input: { appScopeId: string }) => {
        const removed = recorded.get(input.appScopeId) ?? null;
        recorded.delete(input.appScopeId);
        return { removed, unlisted: false };
      },
    }) as unknown as VerticalClient;

  const deps = () => ({
    host,
    actor: staff,
    resolveVerticalForScope: async (rec: { scopeId?: string } & Record<string, unknown>) => verticalFor(String(rec.scopeId)),
    hostnameDomain: 'substrat.test',
  });

  const payloadFor = (t: string, s: string, issuer = ISSUER) => ({
    tenant: { id: t, slug: `biz-${t.slice(-8).toLowerCase()}`, name: 'Corner Shop' },
    instance: { vertical: 'managed-product', scopeId: s, slug: 'main', name: 'Main', owner, signIn: { issuer } },
    entitlements: [],
  });

  async function app(t: TenantId, s: ScopeId, vertical: string, hostname: string) {
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: true });
    await host.admin.setHostnameStatus(staff, hostname, 'active');
  }

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-managed-signin-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.registerVertical(staff, { slug: 'manager-console', name: 'Manager Console', source: 'builtin', entitlements: [] });
    await host.admin.setVerticalTenantProvisioner(staff, 'manager-console', true);
    await host.admin.registerVertical(staff, { slug: 'team-auth', name: 'Team Auth', source: 'builtin', provides: ['oidc-issuer'] });
    await host.admin.registerVertical(staff, { slug: 'crm', name: 'CRM', source: 'builtin' });
    await host.admin.createTenant(staff, { id: managerTenant, slug: 'manager', name: 'Manager' });
    await host.provisionScope(staff, { tenantId: managerTenant, scopeId: managerScope, vertical: 'manager-console' });
    await host.admin.activateScope(staff, managerTenant, managerScope);
    await app(managerTenant, issuerScope, 'team-auth', 'auth.manager.test');
    await app(managerTenant, crmScope, 'crm', 'crm.manager.test');
    await host.admin.createTenant(staff, { id: otherTenant, slug: 'other', name: 'Other' });
    await app(otherTenant, otherIssuerScope, 'team-auth', 'auth.other.test');
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const fresh = () => {
    calls = [];
    recorded = new Map();
    minted = 0;
    ensureFails = false;
    failConfigureOf = null;
    unconfigurable = null;
    addressed = 'reserved';
  };
  const placeDeliveries = () =>
    calls.filter((c) => c.kind === 'configure' && c.entries.some((e) => e.key.startsWith('substrat:places:')));
  const tenantExists = async (t: string) => (await host.admin.listTenants(staff)).some((x) => x.id === t);

  it("registers the tenant's own client at the manager's issuer, hands it to the scope, and registers the place last", async () => {
    fresh();
    const [t, s] = [ulid(), ulid()];
    const p = payloadFor(t, s);
    const outcome = await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: p }));
    const hostname = `${p.tenant.slug}-managed-product.global.substrat.test`;
    expect(outcome).toMatchObject({ status: 'done', result: { tenantId: t, scopeId: s, hostname, signIn: { issuer: ISSUER, clientId: 'client-1' } } });
    expect(calls).toEqual([
      // The client is ensured at the MANAGER's issuer instance, keyed by the tenant's own scope,
      // for the tenant's own address, under the tenant's own name (#3261).
      { kind: 'ensure', issuerTenant: managerTenant, issuerScope: issuerScope, appTenantId: t, appScopeId: s, hostname, clientName: 'Corner Shop' },
      // The scope signs in as that client, at that issuer, as a team auth-server's client does.
      {
        kind: 'configure',
        tenantId: t,
        scopeId: s,
        entries: [
          { key: 'substrat:auth', value: JSON.stringify({ mode: 'oidc', issuer: ISSUER, clientId: 'client-1', clientSecret: `secret-${secrets}` }) },
          { key: 'substrat:auth:shared-issuer', value: 'true' },
        ],
      },
      // In one delivery to the MANAGER's issuer instance: the client's hostnames, which turns
      // end-session on so the person can sign out (#2904), and the place, under the managed
      // tenant's own key: exactly this app, so one tenant's delivery never touches another's.
      {
        kind: 'configure',
        tenantId: managerTenant,
        scopeId: issuerScope,
        entries: [
          { key: `substrat:redirects:${s}`, value: JSON.stringify({ clientId: 'client-1', hostnames: [hostname] }) },
          {
            key: `substrat:places:${t}`,
            value: JSON.stringify([{ appScopeId: s, clientId: 'client-1', hostname, name: 'Corner Shop' }]),
          },
        ],
      },
    ]);
  });

  /** The host as the hosted one marks: `marked` and `released` list each scope, `beforeMark` runs before the nth mark is given. */
  const marking = (beforeMark: (nth: number) => Promise<void> = async () => {}) => {
    const marked: string[] = [];
    const released: string[] = [];
    // As the hosted directory answers: a scope it does not hold cannot be marked.
    const admin = new Proxy(host.admin, {
      get(target, name) {
        if (name === 'markScopeSettings') {
          return async (actor: typeof staff, tenant: TenantId, scope: ScopeId) => {
            await beforeMark(marked.length + 1);
            const row = await target.getScopeRecord(actor, tenant, scope);
            if (!row) throw Object.assign(new Error(`no scope ${scope}`), { code: 'not_found' });
            marked.push(scope);
            return { mark: `m${marked.length}`, versionId: row.verticalVersionId ?? null, servingRef: row.servingRef ?? null };
          };
        }
        if (name === 'releaseScopeSettings') return async (_a: unknown, _t: unknown, scope: string) => void released.push(scope);
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const markingHost = new Proxy(host, {
      get(target, name) {
        if (name === 'admin') return admin;
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return { markingHost, marked, released };
  };

  it('delivers the config to the script the scope is bound to as its mark is given, not the one it was provisioned on', async () => {
    fresh();
    const p = { ...payloadFor(ulid(), ulid()), config: { 'app:theme': 'dark' } };
    const versionId = ulid();
    await host.admin.registerVertical(staff, { slug: 'managed-product', name: 'Managed', source: 'cli' });
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: 'managed-product', version: '1.0.0',
      manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: 'managed-product-v1',
    });
    await host.admin.admitVersion(staff, versionId);
    const received: string[] = [];
    const { markingHost } = marking(async (nth) => {
      // The first mark is the provision's, the second the config's.
      if (nth === 2) await host.admin.bindScopeVersion(staff, tenantId.parse(p.tenant.id), scopeId.parse(p.instance.scopeId), versionId);
    });
    const outcome = await provisionTenantHandler({
      ...deps(),
      host: markingHost,
      resolveVerticalForScope: async (rec: { id: string; verticalVersionId?: string | null }) => {
        const script = rec.verticalVersionId === versionId ? 'new' : 'old';
        return {
          ...verticalFor(rec.id),
          provisionInstance: async (input: { owner: string }) => (received.push(`${script}: provision`), input),
          configureInstance: async (input: { entries: { key: string }[] }) => void received.push(`${script}: ${input.entries[0]!.key}`),
        } as unknown as VerticalClient;
      },
    })(ctx, intent('provision-tenant', { payload: { ...p, instance: { ...p.instance, signIn: undefined } } }));
    expect(outcome).toMatchObject({ status: 'done' });
    expect(received).toEqual(['old: provision', 'new: app:theme']);
  });

  it('marks each instance it delivers to, and only once the directory holds its scope', async () => {
    fresh();
    const { markingHost, marked, released } = marking();
    const p = { ...payloadFor(ulid(), ulid()), config: { 'app:theme': 'dark' } };
    const outcome = await provisionTenantHandler({ ...deps(), host: markingHost })(ctx, intent('provision-tenant', { payload: p }));
    expect(outcome).toMatchObject({ status: 'done' });
    // The new scope for its provision, its config and its sign-in, and the manager's issuer for the client and then its addresses.
    const app = p.instance.scopeId;
    expect(marked).toEqual([app, app, app, issuerScope, issuerScope]);
    // The app's sign-in is marked for as long as its client is ensured.
    expect(released).toEqual([app, app, issuerScope, app, issuerScope]);
  });

  type Payload = ReturnType<typeof payloadFor>;
  it.each([
    ["another team's auth-server", (p: Payload) => payloadFor(p.tenant.id, p.instance.scopeId, 'https://auth.other.test'), /not an active team auth-server/],
    ["an app of the manager's tenant that provides no issuer", (p: Payload) => payloadFor(p.tenant.id, p.instance.scopeId, 'https://crm.manager.test'), /not an active team auth-server/],
    ['a hostname nothing answers on', (p: Payload) => payloadFor(p.tenant.id, p.instance.scopeId, 'https://nobody.manager.test'), /not an active team auth-server/],
    ['an issuer with a path', (p: Payload) => payloadFor(p.tenant.id, p.instance.scopeId, `${ISSUER}/tenant-a`), /https origin/],
    ['an http issuer', (p: Payload) => payloadFor(p.tenant.id, p.instance.scopeId, 'http://auth.manager.test'), /https origin/],
    ['a sign-in in config as well', (p: Payload) => ({ ...p, config: { 'substrat:auth': '{"mode":"oidc"}' } }), /both name a sign-in/],
    ['a tenant name no place can carry', (p: Payload) => ({ ...p, tenant: { ...p.tenant, name: 'x'.repeat(121) } }), /cannot name a place/],
  ])('refuses %s before any write: no tenant, no client, no place', async (_case, change, error) => {
    fresh();
    const p = change(payloadFor(ulid(), ulid()));
    const outcome = await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: p }));
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringMatching(error) });
    expect(calls).toEqual([]);
    expect(await tenantExists(p.tenant.id)).toBe(false);
  });

  it('refuses a sign-in on a platform that binds no address to register a client for, before any write', async () => {
    fresh();
    const p = payloadFor(ulid(), ulid());
    const { hostnameDomain: _absent, ...without } = deps();
    const outcome = await provisionTenantHandler(without)(ctx, intent('provision-tenant', { payload: p }));
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringMatching(/does not register sign-in clients/) });
    expect(calls).toEqual([]);
    expect(await tenantExists(p.tenant.id)).toBe(false);
  });

  it('a provision that fails registers nothing: no client and no place', async () => {
    fresh();
    addressed = 'dropped';
    const p = payloadFor(ulid(), ulid());
    const outcome = await provisionTenantHandler(deps())(
      ctx,
      intent('provision-tenant', { payload: { ...p, instance: { ...p.instance, ownerEmail: 'founder@example.com' } } }),
    );
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringMatching(/did not reserve the owner seat/) });
    expect(calls.filter((c) => c.kind === 'ensure')).toEqual([]);
    expect(placeDeliveries()).toEqual([]);
  });

  it('a registration that fails leaves no place, and the retry registers the client and its place', async () => {
    fresh();
    const p = payloadFor(ulid(), ulid());
    const req = intent('provision-tenant', { payload: p });
    ensureFails = true;
    expect(await provisionTenantHandler(deps())(ctx, req)).toMatchObject({ status: 'pending' });
    expect(placeDeliveries()).toEqual([]);
    ensureFails = false;
    const retried = await provisionTenantHandler(deps())(ctx, req);
    expect(retried).toMatchObject({ status: 'done', result: { signIn: { clientId: 'client-1' } } });
    const places = placeDeliveries();
    expect(places).toHaveLength(1);
    const placeEntry = (places[0] as { entries: Array<{ key: string; value: string }> }).entries.find((e) => e.key.startsWith('substrat:places:'));
    expect(JSON.parse(placeEntry!.value)).toEqual([expect.objectContaining({ appScopeId: p.instance.scopeId, clientId: 'client-1' })]);
  });

  it('a tenant whose hostname step failed, on an app that keeps no owner seat: the re-drain binds its address and registers its client, provisioning nothing', async () => {
    fresh();
    const p = payloadFor(ulid(), ulid());
    const req = intent('provision-tenant', { payload: p });
    const list = host.admin.listHostnames.bind(host.admin);
    const unreachable = vi.spyOn(host.admin, 'listHostnames').mockImplementation(async (actor, filter) => {
      if (filter?.scopeId === p.instance.scopeId) throw new Error('directory unreachable');
      return list(actor, filter);
    });
    expect(await provisionTenantHandler(deps())(ctx, req)).toMatchObject({ status: 'pending' });
    unreachable.mockRestore();
    expect(minted).toBe(0);

    let provisions = 0;
    const seatless = {
      ...deps(),
      resolveVerticalForScope: async (rec: { scopeId?: string } & Record<string, unknown>) =>
        ({
          ...verticalFor(String(rec.scopeId)),
          ownerSeat: async () => {
            throw new ControlPlaneError(501, 'this app keeps no owner seat');
          },
          provisionInstance: async () => {
            provisions += 1;
          },
        }) as unknown as VerticalClient,
    };
    const hostname = `${p.tenant.slug}-managed-product.global.substrat.test`;
    expect(await provisionTenantHandler(seatless)(ctx, req)).toMatchObject({
      status: 'done',
      result: { hostname, signIn: { clientId: 'client-1' }, note: expect.stringMatching(/not provisioned again/) },
    });
    expect(provisions).toBe(0);
    expect((await host.admin.listHostnames(staff, { scopeId: p.instance.scopeId })).map((h) => [h.hostname, h.status])).toEqual([[hostname, 'active']]);
    expect(placeDeliveries()).toHaveLength(1);
  });

  it("a deployment that takes no configuration fails the request and leaves no client at the issuer, and no place", async () => {
    fresh();
    const p = payloadFor(ulid(), ulid());
    unconfigurable = p.instance.scopeId;
    const outcome = await provisionTenantHandler(deps())(ctx, intent('provision-tenant', { payload: p }));
    expect(outcome).toMatchObject({ status: 'failed', error: expect.stringMatching(/takes no delivered configuration/) });
    expect(minted).toBe(1);
    expect(recorded.size).toBe(0);
    expect(placeDeliveries()).toEqual([]);
  });

  // #3261: the gap D-72 left. A pass that registered the client and stopped before the place used
  // to orphan that client, and its retry registered another.
  it.each([
    ["the scope's own delivery", 'scope'],
    ["the place's delivery to the issuer", 'issuer'],
  ] as const)('a retry after %s failed ends with exactly one client, its newest secret in the scope', async (_case, failing) => {
    fresh();
    const p = payloadFor(ulid(), ulid());
    const req = intent('provision-tenant', { payload: p });
    failConfigureOf = failing === 'scope' ? p.instance.scopeId : issuerScope;
    expect(await provisionTenantHandler(deps())(ctx, req)).toMatchObject({ status: 'pending' });
    failConfigureOf = null;
    expect(await provisionTenantHandler(deps())(ctx, req)).toMatchObject({ status: 'done', result: { signIn: { clientId: 'client-1' } } });

    expect(minted).toBe(1);
    expect([...recorded.values()]).toEqual(['client-1']);
    expect(calls.filter((c) => c.kind === 'ensure')).toHaveLength(2);
    // The scope's last delivery carries the secret the last ensure answered, so it signs in.
    const auths = calls.filter((c) => c.kind === 'configure' && c.scopeId === p.instance.scopeId);
    const last = JSON.parse((auths.at(-1) as { entries: Array<{ value: string }> }).entries[0]!.value) as { clientId: string; clientSecret: string };
    expect(last).toMatchObject({ clientId: 'client-1', clientSecret: `secret-${secrets}` });
    // Every place delivered names that one client.
    for (const d of placeDeliveries() as Array<{ entries: Array<{ key: string; value: string }> }>) {
      const place = d.entries.find((e) => e.key.startsWith('substrat:places:'))!;
      expect(JSON.parse(place.value)).toEqual([expect.objectContaining({ clientId: 'client-1' })]);
    }
  });

  it.each(DELIVERY_PATHS)('a provisioned tenant with its sign-in records the drain context’s delivery path (%s)', async (deliveryPath) => {
    fresh();
    const outcome = await provisionTenantHandler(deps())(
      { ...ctx, ...pathCtx(deliveryPath) },
      intent('provision-tenant', { payload: payloadFor(ulid(), ulid()) }),
    );
    expect(outcome).toMatchObject({ result: { signIn: { clientId: expect.any(String) } } });
    expectReceiptPath(outcome, deliveryPath);
  });
});

describe('setEntitlementsHandler — reconcile a managed tenant to a plan\'s target set (#412)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const managerTenant = tenantId.parse(ulid());
  const managerScope = scopeId.parse(ulid());
  const customer = tenantId.parse(ulid());
  const authScope = scopeId.parse(ulid());
  const ctx = { tenantId: managerTenant, scopeId: managerScope, vertical: 'manager-console' };

  let reconciled: { scopeId?: string; entitlements?: EntitlementGrant[] } | undefined;
  const fakeVertical = {
    reconcileInstance: async (input: { scopeId: string; entitlements?: EntitlementGrant[] }) => {
      reconciled = input;
      return { tenantId: customer, scopeId: input.scopeId, repaired: false };
    },
  } as unknown as VerticalClient;

  const deps = () => ({
    host,
    actor: staff,
    resolveVerticalForScope: async () => fakeVertical,
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-setent-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.registerVertical(staff, {
      slug: 'manager-console',
      name: 'Manager Console',
      source: 'builtin',
      entitlements: ['flows', 'vault'],
    });
    await host.admin.setVerticalTenantProvisioner(staff, 'manager-console', true);
    await host.admin.createTenant(staff, { id: managerTenant, slug: 'manager', name: 'Manager' });
    // The customer is the manager's own (#2564), as a `provision-tenant` would have stamped it.
    await host.admin.createTenant(staff, { id: customer, slug: 'customer', name: 'Customer', provisionedByTenant: managerTenant });
    await host.provisionScope(staff, { tenantId: customer, scopeId: authScope, vertical: 'managed-product' });
    await host.admin.activateScope(staff, customer, authScope);
    // The state a downgrade reconciles away from: 'flows' held, plus a PLATFORM-granted
    // key outside the manager's declared universe that must survive untouched.
    await host.admin.grantEntitlement(staff, customer, 'flows', { plan: 'pro' });
    await host.admin.grantEntitlement(staff, customer, 'managed-product', { plan: 'base' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('grants the target, revokes declared-but-absent, leaves undeclared keys alone, re-projects', async () => {
    const outcome = await setEntitlementsHandler(deps())(
      ctx,
      intent('set-entitlements', {
        payload: {
          tenantId: customer,
          authScopeId: authScope,
          plan: 'enterprise',
          entitlements: [{ key: 'vault', plan: 'enterprise' }],
        },
      }),
    );

    expect(outcome).toMatchObject({ status: 'done', result: { tenantId: customer, plan: 'enterprise' } });
    const held = await host.admin.listEntitlements(staff, customer);
    const keys = held.map((e) => e.entitlementKey).sort();
    expect(keys).toEqual(['managed-product', 'vault']); // 'flows' revoked, platform grant untouched
    expect(held.find((e) => e.entitlementKey === 'vault')).toMatchObject({ plan: 'enterprise' });
    // Re-projected into the auth scope with the authoritative post-reconcile set.
    expect(reconciled?.scopeId).toBe(authScope);
    // #2263: an entitlements delivery needs the projection, so it never accepts the ownerless
    // reconcile: a vertical with no owner of record refuses it, and the drain retries, loudly.
    expect(reconciled).not.toHaveProperty('ownerless');
    expect(reconciled?.entitlements?.map((e) => e.entitlementKey).sort()).toEqual(['managed-product', 'vault']);
  });

  it('refuses a target key outside the declared universe before touching anything', async () => {
    const outcome = await setEntitlementsHandler(deps())(
      ctx,
      intent('set-entitlements', {
        payload: { tenantId: customer, authScopeId: authScope, plan: 'x', entitlements: [{ key: 'rogue', plan: null }] },
      }),
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/'rogue' is not among the SKUs/);
  });

  it('an unknown auth scope settles failed', async () => {
    const outcome = await setEntitlementsHandler(deps())(
      ctx,
      intent('set-entitlements', {
        payload: { tenantId: customer, authScopeId: ulid(), plan: 'x', entitlements: [] },
      }),
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/unknown scope for tenant/);
  });

  // #2564: one sentence whether the tenant exists or not, so the refusal tells nothing about it.
  it.each([
    ['a tenant created another way', async () => {
      const other = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: `other-${other.slice(-8).toLowerCase()}`, name: 'Other' });
      const scope = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: other, scopeId: scope, vertical: 'managed-product' });
      await host.admin.grantEntitlement(staff, other, 'flows', { plan: 'pro' });
      return { other, scope, held: ['flows'] };
    }],
    ['a tenant id that does not exist', async () => ({ other: tenantId.parse(ulid()), scope: ulid(), held: [] })],
  ])('refuses %s with the ownership sentence, touching nothing', async (_case, target) => {
    const { other, scope, held } = await target();
    const outcome = await setEntitlementsHandler(deps())(
      ctx,
      intent('set-entitlements', { payload: { tenantId: other, authScopeId: scope, plan: 'x', entitlements: [] } }),
    );
    expect(outcome).toEqual({
      status: 'failed',
      error: "the payload's tenant was not provisioned by this app's tenant",
      failure: { origin: 'platform', code: 'permission_denied', permission: null },
    });
    // The reconcile's revoke side never ran: a 'flows' grant the other tenant held is still held.
    expect((await host.admin.listEntitlements(staff, other)).map((e) => e.entitlementKey)).toEqual(held);
  });

  it.each(DELIVERY_PATHS)('a reconciled plan records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const outcome = await setEntitlementsHandler(deps())(
      { ...ctx, ...pathCtx(deliveryPath) },
      intent('set-entitlements', {
        payload: { tenantId: customer, authScopeId: authScope, plan: 'enterprise', entitlements: [{ key: 'vault', plan: 'enterprise' }] },
      }),
    );
    expectReceiptPath(outcome, deliveryPath);
  });
});

// Pass times are relative to the real clock, never literals: the host prunes a sweep run
// older than SWEEP_RUN_RETENTION_DAYS against Date.now(), so a fixed date is a fixture
// that expires (and did, 14 days after it was written). Offsets keep the order the
// literals had: `passAt(3)` is the earliest, `passAt(0)` the latest.
const PASS_BASE = Date.now();
const passAt = (hoursAgo: number) => new Date(PASS_BASE - hoursAgo * 3_600_000).toISOString();

describe('sweepRunsHandler — a CP-less pass lands its schedule outcomes, idempotently (#1232)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const ctx = { tenantId: t, scopeId: s, vertical: 'demo-vert', versionId: '01JBOUNDATDRAINAAAAAAAAAAA' };
  const request = (payload: unknown, id = ulid()) =>
    ({ id, kind: 'sweep-runs', payload, attempts: 0, requestedAt: '2026-11-25T10:00:00.000Z' }) as never;
  const payload = {
    version: '01JPASSVERSIONAAAAAAAAAAAA',
    entries: [
      { operation: 'sched/tick', outcome: 'ok', at: passAt(3) },
      { operation: 'sched/rest', outcome: 'skipped', at: passAt(3), error: 'switched off or held on this scope' },
      { operation: 'sched/broken', outcome: 'failed', at: passAt(3), error: 'operation threw' },
    ],
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sweep-runs-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme-sweeps', name: 'Acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lands one row per entry — identity from the drained scope, pass time kept, version from the payload', async () => {
    const handler = sweepRunsHandler({ host });
    const outcome = await handler(ctx, request(payload, '01JSWEEPINTENTAAAAAAAAAAAA'));
    expect(outcome).toMatchObject({ status: 'done', result: { recorded: 3 } });

    const rows = await host.admin.listSweepRuns(staff, { kind: 'schedule', scopeId: s });
    expect(rows).toHaveLength(3);
    const byOp = new Map(rows.map((r) => [r.operation, r]));
    expect(byOp.get('sched/tick')).toMatchObject({
      unit: `${s}:sched/tick`,
      outcome: 'ok',
      tenantId: t,
      vertical: 'demo-vert',
      // The pass's own version wins over the drain's bound-version approximation.
      version: '01JPASSVERSIONAAAAAAAAAAAA',
      // Pass time, not drain time — the freshness read depends on it.
      at: passAt(3),
    });
    expect(byOp.get('sched/broken')).toMatchObject({ outcome: 'failed', error: 'operation threw' });
  });

  // #3473: the readiness read attributes a sweep-runs receipt by this field alone.
  it.each(['broker-kick', 'drain', undefined] as const)('records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const handler = sweepRunsHandler({ host });
    // A scope of its own: the tests below count the rows `s` holds.
    const own = { ...ctx, scopeId: scopeId.parse(ulid()), ...(deliveryPath ? { deliveryPath } : {}) };
    const outcome = await handler(own, request(payload));
    expect(outcome).toMatchObject({ status: 'done', result: { recorded: 3 } });
    if (deliveryPath) expect(outcome).toMatchObject({ result: { deliveryPath } });
    else expect((outcome as { result: object }).result).not.toHaveProperty('deliveryPath');
  });

  it('a script’s idle scopes, named in one report, are handed to the host as pulses for the drained scope’s vertical and version', async () => {
    const seen: unknown[] = [];
    const stub = { admin: { recordSweepRun: async () => {}, recordSweepPulses: async (i: unknown) => { seen.push(i); return { held: 2 }; } } } as never;
    const idle = [scopeId.parse(ulid()), scopeId.parse(ulid())];
    const outcome = await sweepRunsHandler({ host: stub })(
      ctx,
      request({ version: '01JPASSVERSIONAAAAAAAAAAAA', entries: [{ operation: 'sched/tick', outcome: 'skipped', at: passAt(3) }], pulses: idle.map((id) => ({ scopeId: id, operation: 'sched/tick' })) }),
    );
    expect(outcome).toMatchObject({ status: 'done', result: { pulsed: 2 } });
    // The vertical is the drained scope's, never the payload's: a script can vouch only for its own scopes.
    expect(seen).toEqual([{ carrierScopeId: ctx.scopeId, vertical: 'demo-vert', version: '01JPASSVERSIONAAAAAAAAAAAA', at: passAt(3), requestedAt: '2026-11-25T10:00:00.000Z', pulses: idle.map((id) => ({ scopeId: id, operation: 'sched/tick' })) }]);
  });

  it('a replayed drain writes nothing twice — idempotent on (intent id, kind, unit)', async () => {
    const handler = sweepRunsHandler({ host });
    const outcome = await handler(ctx, request(payload, '01JSWEEPINTENTAAAAAAAAAAAA'));
    expect(outcome.status).toBe('done');
    expect(await host.admin.listSweepRuns(staff, { kind: 'schedule', scopeId: s })).toHaveLength(3);
  });

  it('falls back to the drain-time version when the pass carried none', async () => {
    const handler = sweepRunsHandler({ host });
    await handler(
      ctx,
      request({ version: null, entries: [{ operation: 'sched/late', outcome: 'ok', at: passAt(2) }] }),
    );
    const [row] = await host.admin.listSweepRuns(staff, { unit: `${s}:sched/late` });
    expect(row!.version).toBe('01JBOUNDATDRAINAAAAAAAAAAA');
  });

  it('lands a freshness entry under its own kind — eventType and evidence, unit derived (#1232)', async () => {
    const handler = sweepRunsHandler({ host });
    const outcome = await handler(
      ctx,
      request({
        version: null,
        entries: [
          {
            kind: 'freshness',
            eventType: 'receipt.landed',
            outcome: 'failed',
            at: passAt(1),
            observedAt: '2026-09-06T09:00:00.000Z',
          },
        ],
      }),
    );
    expect(outcome.status).toBe('done');
    const [row] = await host.admin.listSweepRuns(staff, { kind: 'freshness', scopeId: s });
    expect(row).toMatchObject({
      kind: 'freshness',
      unit: `${s}:receipt.landed`,
      outcome: 'failed',
      // The event type rides its OWN dimension, never `operation` — and the
      // evidence survives beside the pass-time `at`.
      eventType: 'receipt.landed',
      operation: null,
      observedAt: '2026-09-06T09:00:00.000Z',
      at: passAt(1),
      tenantId: t,
      scopeId: s,
    });
  });

  it('drops a reason-less skipped schedule entry from an older scope, keeping one pulse, a reasoned skip and a freshness row', async () => {
    // Pulse starts are every SCHEDULE_PULSE_MINUTES from the epoch; the fixture sits on one, an hour back.
    const period = SCHEDULE_PULSE_MINUTES * 60_000;
    const pulse = new Date(Math.floor(PASS_BASE / period) * period - 3_600_000);
    const idle = new Date(pulse.getTime() + 5 * 60_000).toISOString();
    const only = scopeId.parse(ulid());
    const handler = sweepRunsHandler({ host });
    const outcome = await handler(
      { ...ctx, scopeId: only },
      request(
        {
          version: null,
          entries: [
            { operation: 'old/a', outcome: 'skipped', at: idle },
            { operation: 'old/b', outcome: 'skipped', at: pulse.toISOString() },
            { operation: 'old/c', outcome: 'skipped', at: pulse.toISOString() },
            { operation: 'old/d', outcome: 'skipped', at: idle, error: 'switched off or held on this scope' },
            { kind: 'freshness', eventType: 'old.e', outcome: 'skipped', at: idle, observedAt: null },
          ],
        },
        '01JOLDSCOPEIDLEINTENTAAAA',
      ),
    );
    expect(outcome).toMatchObject({ status: 'done', result: { recorded: 3 } });
    const rows = await host.admin.listSweepRuns(staff, { scopeId: only });
    expect(rows.map((r) => r.operation ?? r.eventType).sort()).toEqual(['old.e', 'old/b', 'old/d']);
  });

  it('lands both rows when a schedule and a freshness entry of one batch derive the same unit (#1572)', async () => {
    // `orders.placed` is an ordinary spelling for an operation AND an event type, and
    // the two derived units carry nothing else to tell them apart. Every entry of a
    // batch is written under the one intent id, so the old (intent id, unit) key
    // IGNOREd the second — `recorded: 2`, and one row.
    const handler = sweepRunsHandler({ host });
    const batch = {
      version: null,
      entries: [
        { kind: 'schedule', operation: 'orders.placed', outcome: 'skipped', at: passAt(0), error: 'switched off or held on this scope' },
        {
          kind: 'freshness',
          eventType: 'orders.placed',
          outcome: 'failed',
          at: passAt(0),
          observedAt: null,
        },
      ],
    };
    const outcome = await handler(ctx, request(batch, '01JSAMEUNITINTENTAAAAAAAAA'));
    expect(outcome).toMatchObject({ status: 'done', result: { recorded: 2 } });
    const rows = await host.admin.listSweepRuns(staff, { unit: `${s}:orders.placed` });
    expect(rows.map((r) => [r.kind, r.outcome]).sort()).toEqual([
      ['freshness', 'failed'],
      ['schedule', 'skipped'],
    ]);

    // Replayed, it is still two rows: the key grew, it did not stop deduping.
    await handler(ctx, request(batch, '01JSAMEUNITINTENTAAAAAAAAA'));
    expect(await host.admin.listSweepRuns(staff, { unit: `${s}:orders.placed` })).toHaveLength(2);
  });

  it('refuses a connector-kind entry outright — a scope-drained batch cannot carry scope-less rows', async () => {
    const handler = sweepRunsHandler({ host });
    const outcome = await handler(
      ctx,
      request({
        version: null,
        entries: [{ kind: 'connector', operation: 'sweep.connector:scrive', outcome: 'ok', at: passAt(1) }],
      }),
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/never through a scope-drained batch/);
  });

  it('refuses cross-kind fields — a freshness entry with an operation, a schedule entry with evidence', async () => {
    const handler = sweepRunsHandler({ host });
    const smuggledOp = await handler(
      ctx,
      request({
        version: null,
        entries: [{ kind: 'freshness', eventType: 'receipt.landed', operation: 'sneaky/op', outcome: 'ok', at: passAt(1) }],
      }),
    );
    expect(smuggledOp.status).toBe('failed');
    expect(smuggledOp.error).toMatch(/carries no operation/);
    const smuggledEvidence = await handler(
      ctx,
      request({
        version: null,
        entries: [{ kind: 'schedule', operation: 'sched/tick', eventType: 'x.y', outcome: 'ok', at: passAt(1) }],
      }),
    );
    expect(smuggledEvidence.status).toBe('failed');
    expect(smuggledEvidence.error).toMatch(/no freshness fields/);
  });

  it('refuses a payload whose entry names the wrong identity for its kind', async () => {
    const handler = sweepRunsHandler({ host });
    // A freshness entry with no eventType, and a schedule entry with none of its
    // operation: both malformed, both terminal.
    const bad = await handler(
      ctx,
      request({ version: null, entries: [{ kind: 'freshness', outcome: 'ok', at: passAt(1) }] }),
    );
    expect(bad.status).toBe('failed');
    expect(bad.error).toMatch(/event type/);
  });

  it('refuses a malformed payload terminally — never retried into a poison loop', async () => {
    const handler = sweepRunsHandler({ host });
    const outcome = await handler(ctx, request({ entries: 'nope' }));
    expect(outcome.status).toBe('failed');
    expect(outcome.error).toMatch(/malformed/);
  });
});

describe('modelUsageHandler — meter 3, idempotent on the intent id (#1054)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const ctx = { tenantId: t, scopeId: s, vertical: 'demo-vert' };
  const line = (over: Record<string, unknown> = {}) => ({
    attribution: { tenant: t, scope: s, vertical: 'demo-vert', version: '0.1.0', operation: 'demo/answer' },
    model: 'anthropic:claude-opus-5',
    provider: 'anthropic',
    modelId: 'claude-opus-5',
    reported: true,
    inputTokens: 100_000,
    outputTokens: 10_000,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    listUsd: '0.75',
    // Real-clock relative: model usage older than MODEL_USAGE_RETENTION_DAYS is pruned on write.
    at: passAt(3),
    elapsedMs: 250,
    ...over,
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-model-usage-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("records a well-formed line under the intent id, and a replay writes nothing twice nor checks the team's ceiling again", async () => {
    const checked: string[] = [];
    const handler = modelUsageHandler({ host, afterUsage: async (tenant) => { checked.push(tenant); } });
    const req = intent('model-usage', { payload: line() });
    const first = await handler(ctx, req);
    expect(first.status).toBe('done');
    expect(first.result).toEqual({ recorded: true, model: 'anthropic:claude-opus-5', listUsd: '0.75' });

    const again = await handler(ctx, req);
    expect(again.status).toBe('done');
    expect((again.result as { recorded: boolean }).recorded).toBe(false);

    const listed = await host.admin.listModelUsage(staff, { tenantId: t });
    expect(listed).toHaveLength(1);
    expect(listed[0]!.requestId).toBe(req.id);
    expect(checked).toEqual([t]);
  });

  // #3473: the readiness read attributes a model-usage receipt by this field alone. With no path in
  // the drain context (not broker-live) the receipt carries none, as the `toEqual` above pins.
  it.each(['broker-kick', 'drain'] as const)('records the drain context’s delivery path (%s) in its receipt', async (deliveryPath) => {
    const handler = modelUsageHandler({ host });
    const outcome = await handler({ ...ctx, deliveryPath }, intent('model-usage', { payload: line() }));
    expect(outcome).toEqual({
      status: 'done',
      result: { recorded: true, model: 'anthropic:claude-opus-5', listUsd: '0.75', deliveryPath },
    });
  });

  it('refuses, terminally, a line attributed to another tenant or scope — a vertical cannot bill its neighbour', async () => {
    const handler = modelUsageHandler({ host });
    const other = tenantId.parse(ulid());
    const out = await handler(
      ctx,
      intent('model-usage', { payload: line({ attribution: { tenant: other, scope: s, vertical: 'demo-vert', version: '0.1.0', operation: 'x' } }) }),
    );
    expect(out.status).toBe('failed');
    expect(out.error).toMatch(/not the drained scope/);
    expect(await host.admin.listModelUsage(staff, { tenantId: other })).toHaveLength(0);
  });

  it('files a line under the scope\'s own vertical, whatever label the host gave it', async () => {
    const handler = modelUsageHandler({ host });
    const tagged = await handler(
      ctx,
      intent('model-usage', { payload: line({ attribution: { tenant: t, scope: s, vertical: '@substrat-run/demo-ticket0', version: '0.1.0', operation: 'x' } }) }),
    );
    expect(tagged.status).toBe('done');
    const [filed] = await host.admin.listModelUsage(staff, { tenantId: t, vertical: ctx.vertical, limit: 1 });
    expect(filed!.attribution.vertical).toBe(ctx.vertical);
    expect(await host.admin.listModelUsage(staff, { tenantId: t, vertical: '@substrat-run/demo-ticket0' })).toHaveLength(0);
  });

  it('refuses, terminally, a payload that is not a usage line — a sixth attribution key included', async () => {
    const handler = modelUsageHandler({ host });
    const notALine = await handler(ctx, intent('model-usage', { payload: { hello: 'world' } }));
    expect(notALine.status).toBe('failed');
    expect(notALine.error).toMatch(/not a usage line/);
    const sixth = await handler(
      ctx,
      intent('model-usage', {
        payload: line({ attribution: { tenant: t, scope: s, vertical: 'demo-vert', version: '0.1.0', operation: 'x', install: 'i' } }),
      }),
    );
    expect(sixth.status).toBe('failed');
  });

  // #3322: a key-day the gateway backstop counted is never counted again by a line that drains late.
  it('settles a late line for a scope-day the gateway backstop already counted without recording it, whatever its model', async () => {
    const ts = scopeId.parse(ulid());
    const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
    const next = new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
    const tctx = { tenantId: t, scopeId: ts, vertical: 'demo-vert' };
    const at = (over: Record<string, unknown>) =>
      line({ attribution: { tenant: t, scope: ts, vertical: 'demo-vert', version: '0.1.0', operation: 'demo/answer' }, ...over });
    await host.admin.recordModelUsage({
      requestId: modelBackstopRequestId(day, t, ts, 'claude-opus-5'),
      line: modelUsageLine.parse(at({ at: modelBackstopAt(day), attribution: { tenant: t, scope: ts, vertical: 'demo-vert', version: 'gateway', operation: MODEL_BACKSTOP_OPERATION } })),
    });
    const handler = modelUsageHandler({ host, backstop: { actor: staff } });

    const late = await handler(tctx, intent('model-usage', { payload: at({ at: `${day}T15:00:00.000Z` }) }));
    // Started before midnight, finished after: the gateway may have counted it on either day.
    const straddling = await handler(tctx, intent('model-usage', { payload: at({ at: `${next}T00:00:01.000Z`, elapsedMs: 5_000 }) }));
    // Another model id is dropped too: one model may reach the ledger and the gateway under two names.
    const otherModel = await handler(
      tctx,
      intent('model-usage', { payload: at({ at: `${day}T15:00:00.000Z`, model: 'anthropic:claude-haiku-5', modelId: 'claude-haiku-5' }) }),
    );
    expect([late.result, straddling.result, otherModel.result]).toEqual([
      { recorded: false, backstopped: true, model: 'anthropic:claude-opus-5', listUsd: '0.75' },
      { recorded: false, backstopped: true, model: 'anthropic:claude-opus-5', listUsd: '0.75' },
      { recorded: false, backstopped: true, model: 'anthropic:claude-haiku-5', listUsd: '0.75' },
    ]);
    expect((await host.admin.listModelUsage(staff, { tenantId: t, scopeId: ts })).map((e) => e.requestId)).toEqual([
      modelBackstopRequestId(day, t, ts, 'claude-opus-5'),
    ]);
    // Another scope's line that day is its own report, and is recorded.
    const neighbour = scopeId.parse(ulid());
    const elsewhere = await handler(
      { ...tctx, scopeId: neighbour },
      intent('model-usage', {
        payload: at({ at: `${day}T15:00:00.000Z`, attribution: { tenant: t, scope: neighbour, vertical: 'demo-vert', version: '0.1.0', operation: 'demo/answer' } }),
      }),
    );
    expect((elsewhere.result as { recorded: boolean }).recorded).toBe(true);
  });
});

/**
 * #2005: a scope that is not primary — a fork, a snapshot, a preview of either kind — causes no
 * outbound effects. Its OWN intents are settled by the drain, never executed. (#2003 is the
 * complement: the source's intents a copy carried in are settled at load.)
 */
describe('drainScopePlatformRequests — a non-primary scope is inert (#2005)', () => {
  const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'demo-vert' };
  /** Every effect kind the control plane registers a handler for, plus a connector's. */
  const EFFECT_KINDS = [
    PROVISION_SIBLING_KIND,
    ARCHIVE_SCOPE_KIND,
    PEER_INVOKE_KIND,
    PROVISION_TENANT_KIND,
    SET_ENTITLEMENTS_KIND,
    connectorDispatchKind('scrive'),
  ];
  /** A handler per kind that records being called and would succeed. */
  const recording = (kinds: string[]) => {
    const ran: string[] = [];
    const handlers = Object.fromEntries(
      kinds.map((k) => [k, (async () => (ran.push(k), { status: 'done' as const })) as PlatformRequestHandler]),
    );
    return { ran, handlers };
  };

  it('settles every effect intent failed, platform-attributed, with the reason — and runs no handler', async () => {
    const pending = EFFECT_KINDS.map((k) => intent(k));
    const { client, settled } = fakeTransport(pending);
    const { ran, handlers } = recording(EFFECT_KINDS);
    const failures: unknown[] = [];
    const report = await drainScopePlatformRequests(client, { ...at, scope: PREVIEW, lifecycle: LIVE }, handlers, {
      recordFailure: (f) => void failures.push(f),
    });
    expect(ran).toEqual([]);
    expect(report).toEqual({ drained: EFFECT_KINDS.length, done: 0, failed: EFFECT_KINDS.length, pending: 0 });
    expect(settled).toEqual(
      pending.map((r) => ({
        id: r.id,
        status: 'failed',
        result: undefined,
        lastError: INERT_SCOPE_REASON,
        failure: { origin: 'platform', code: 'precondition_failed', permission: null },
      })),
    );
    // Expected behaviour, not an operator's headline: no fleet failure row for any of them.
    expect(failures).toEqual([]);
  });

  it('twin: the same intents on a primary scope run their handlers', async () => {
    const { client, settled } = fakeTransport(EFFECT_KINDS.map((k) => intent(k)));
    const { ran, handlers } = recording(EFFECT_KINDS);
    await drainScopePlatformRequests(client, { ...at, scope: INSTALL, lifecycle: LIVE }, handlers);
    expect(ran).toEqual(EFFECT_KINDS);
    expect(settled.every((s) => s.status === 'done')).toBe(true);
  });

  it('a RECORD of what already happened still lands: model usage and sweep runs', async () => {
    // Refusing these would not make a preview inert — the model call already ran in its
    // worker — only unmetered. So they reach their handlers, on a non-primary scope too.
    const kinds = [MODEL_USAGE_KIND, SWEEP_RUNS_KIND];
    const { client, settled } = fakeTransport(kinds.map((k) => intent(k)));
    const { ran, handlers } = recording(kinds);
    await drainScopePlatformRequests(client, { ...at, scope: PREVIEW, lifecycle: LIVE }, handlers);
    expect(ran).toEqual(kinds);
    expect(settled.map((s) => s.status)).toEqual(['done', 'done']);
  });

  it('a kind with no handler is still inert, not "no handler" — the scope is decided first', async () => {
    const { client, settled } = fakeTransport([intent('mystery')]);
    await drainScopePlatformRequests(client, { ...at, scope: PREVIEW, lifecycle: LIVE }, {});
    expect(settled[0]!.lastError).toBe(INERT_SCOPE_REASON);
  });

  it('an undecodable row on a non-primary scope keeps its own, more specific reason', async () => {
    const { client, settled } = fakeTransport([intent(MODEL_USAGE_KIND, { decodeError: 'payload: bad' })]);
    await drainScopePlatformRequests(client, { ...at, scope: PREVIEW, lifecycle: LIVE }, recording([MODEL_USAGE_KIND]).handlers);
    expect(settled[0]!.lastError).toMatch(/could not be decoded/);
  });
});

describe('drainScopePlatformRequests — the pending read names the delivery mode (#3695)', () => {
  it("tells the deployment its scope's mode and environment on the read, and names none when the context has none", async () => {
    const urls: string[] = [];
    const client = new VerticalClient({
      fetch: (async (input: RequestInfo | URL) => {
        urls.push(String(input));
        return Response.json([]);
      }) as typeof fetch,
      platformSecret: 'secret',
    });
    const ctx = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), vertical: 'auth-server', versionId: null, scope: INSTALL, lifecycle: LIVE } as never;
    await drainScopePlatformRequests(client, { ...(ctx as object), broker: { mode: 'live', environment: 'staging' } } as never, {});
    await drainScopePlatformRequests(client, ctx, {});
    const [told, silent] = urls.map((u) => new URL(u, 'http://vertical').searchParams);
    expect([told!.get('broker'), told!.get('brokerEnvironment')]).toEqual(['live', 'staging']);
    expect([silent!.has('broker'), silent!.has('brokerEnvironment')]).toEqual([false, false]);
  });
});
