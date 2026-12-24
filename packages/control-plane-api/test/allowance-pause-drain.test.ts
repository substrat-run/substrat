/**
 * D-88 (owner, 2026-12-21): a team past its free allowance with no card has its background work
 * paused. The platform requests its app's own writes enqueued before the pause are background work
 * too: the app's mail, its connector calls and its queued peer calls wait, unsettled and spending no
 * attempt, and run once each when the pause ends. What D-88 never stops still goes out: metering,
 * the billing app's word, sign-out and the platform's own passes.
 */
import { describe, it, expect } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import {
  connectorDispatchKind,
  DELIVER_LOGOUT_KIND,
  MODEL_USAGE_KIND,
  PEER_INVOKE_KIND,
  platformRequestId,
  principalId,
  PROVISION_RECONCILE_KIND,
  scopeId,
  SEND_EMAIL_KIND,
  SET_PAYMENT_STANDING_KIND,
  SWEEP_RUNS_KIND,
  tenantId,
  type PlatformRequest,
} from '@substrat-run/contracts';
import {
  allowancePauseHolds,
  drainScopePlatformRequests,
  drainAllowancePause,
  MAX_PLATFORM_REQUEST_ATTEMPTS,
  type PlatformRequestHandler,
} from '../src/index.js';

const ctx = {
  tenantId: tenantId.parse(ulid()),
  scopeId: scopeId.parse(ulid()),
  vertical: 'demo-vert',
  scope: { kind: 'app', forkedFrom: null },
  lifecycle: { scope: 'active', tenant: 'active' },
} as const;

const HELD = [SEND_EMAIL_KIND, connectorDispatchKind('scrive'), PEER_INVOKE_KIND];
const ALWAYS = [MODEL_USAGE_KIND, SET_PAYMENT_STANDING_KIND, DELIVER_LOGOUT_KIND, PROVISION_RECONCILE_KIND, SWEEP_RUNS_KIND];

/** A scope's journal: settles count attempts and leave the row as the settle says, as a deployment does. */
function journalOf(kinds: readonly string[]) {
  const rows = new Map<string, PlatformRequest>();
  for (const kind of kinds) {
    const id = platformRequestId.parse(ulid());
    rows.set(id, {
      id, kind, payload: {}, requestedBy: principalId.parse(ulid()), status: 'pending', attempts: 0,
      lastError: null, result: null, requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'], settledAt: null,
    });
  }
  const client = {
    listPlatformRequests: async () => [...rows.values()].filter((r) => r.status === 'pending').map((r) => ({ ...r })),
    settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: PlatformRequest['status']; lastError?: string | null }) => {
      const row = rows.get(id)!;
      rows.set(id, { ...row, status: o.status, attempts: row.attempts + 1, lastError: o.lastError ?? null });
    },
  };
  const ran: string[] = [];
  const handler: PlatformRequestHandler = async (_c, r) => {
    ran.push(r.kind);
    return { status: 'done' };
  };
  const handlers = Object.fromEntries([...HELD, ...ALWAYS].map((k) => [k, handler]));
  return { rows, client, ran, handlers, attempts: () => [...rows.values()].map((r) => r.attempts) };
}

/** A tenant's pause as the directory holds it: paused until `until`, or not paused at all. */
function pauseSwitch() {
  let until: string | null = '2027-01-01T00:00:00.000Z';
  let reads = 0;
  return {
    pausedUntil: async () => {
      reads += 1;
      return until;
    },
    lift: () => {
      until = null;
    },
    set: (to: string) => {
      until = to;
    },
    reads: () => reads,
  };
}

describe('the platform requests of a paused team (D-88)', () => {
  it('holds the app mail, connector calls and peer calls, unsettled, and runs what D-88 never stops', async () => {
    const j = journalOf([...HELD, ...ALWAYS]);
    const pause = pauseSwitch();
    const report = await drainScopePlatformRequests(j.client, ctx, j.handlers, { backgroundPause: { pausedUntil: pause.pausedUntil } });
    expect(j.ran.sort()).toEqual([...ALWAYS].sort());
    expect(report).toMatchObject({ drained: 8, done: 5, pending: 3, paused: 3, pausedUntil: '2027-01-01T00:00:00.000Z' });
    expect(report.more).toBeUndefined();
    // Never settled, so none of them spent an attempt toward its give-up.
    const held = [...j.rows.values()].filter((r) => HELD.includes(r.kind));
    expect(held.map((r) => [r.status, r.attempts])).toEqual(HELD.map(() => ['pending', 0]));
  });

  it('spends no attempt however long the pause lasts, and runs each held request exactly once after it ends', async () => {
    const j = journalOf(HELD);
    const pause = pauseSwitch();
    const opts = { backgroundPause: { pausedUntil: pause.pausedUntil } };
    for (let pass = 0; pass < MAX_PLATFORM_REQUEST_ATTEMPTS + 2; pass++) await drainScopePlatformRequests(j.client, ctx, j.handlers, opts);
    expect(j.ran).toEqual([]);
    expect(j.attempts()).toEqual([0, 0, 0]);
    pause.lift();
    expect(await drainScopePlatformRequests(j.client, ctx, j.handlers, opts)).toEqual({ drained: 3, done: 3, failed: 0, pending: 0 });
    expect(await drainScopePlatformRequests(j.client, ctx, j.handlers, opts)).toEqual({ drained: 0, done: 0, failed: 0, pending: 0 });
    expect(j.ran.sort()).toEqual([...HELD].sort());
  });

  it('holds what is left when the pause lands in the middle of a drain, and never runs the sent one again', async () => {
    const j = journalOf([SEND_EMAIL_KIND, SEND_EMAIL_KIND, SEND_EMAIL_KIND]);
    const pause = pauseSwitch();
    pause.lift();
    // The first mail's send is what tips the month over: the pause is written while it runs.
    const handlers = {
      [SEND_EMAIL_KIND]: (async (c, r) => {
        const out = await j.handlers[SEND_EMAIL_KIND]!(c, r);
        pause.set('2027-01-01T00:00:00.000Z');
        return out;
      }) satisfies PlatformRequestHandler,
    };
    const opts = { rounds: 3, backgroundPause: { pausedUntil: pause.pausedUntil } };
    expect(await drainScopePlatformRequests(j.client, ctx, handlers, opts)).toMatchObject({ drained: 3, done: 1, pending: 2, paused: 2 });
    expect(j.ran).toEqual([SEND_EMAIL_KIND]);
    pause.lift();
    expect(await drainScopePlatformRequests(j.client, ctx, j.handlers, opts)).toEqual({ drained: 2, done: 2, failed: 0, pending: 0 });
    expect(await drainScopePlatformRequests(j.client, ctx, j.handlers, opts)).toEqual({ drained: 0, done: 0, failed: 0, pending: 0 });
    expect(j.ran).toEqual([SEND_EMAIL_KIND, SEND_EMAIL_KIND, SEND_EMAIL_KIND]);
    expect(j.attempts()).toEqual([1, 1, 1]);
  });

  it('asks nothing and holds nothing without the option, and asks only for a kind it would hold', async () => {
    const j = journalOf([...HELD, ...ALWAYS]);
    expect(await drainScopePlatformRequests(j.client, ctx, j.handlers)).toMatchObject({ drained: 8, done: 8, failed: 0, pending: 0 });
    expect(j.ran.length).toBe(8);
    const k = journalOf(ALWAYS);
    const pause = pauseSwitch();
    await drainScopePlatformRequests(k.client, ctx, k.handlers, { backgroundPause: { pausedUntil: pause.pausedUntil } });
    expect(pause.reads()).toBe(0);
    expect(k.ran.length).toBe(ALWAYS.length);
  });
});

describe('drainAllowancePause: whose requests the pause reaches', () => {
  const admin = (until: string | null | Error) => ({
    backgroundPauseOf: async () => {
      if (until instanceof Error) throw until;
      return until;
    },
  });
  const actor = 'platform:sweep' as never;
  const now = () => new Date('2026-12-24T12:00:00.000Z');

  it('reads the tenant’s own pause, fails open, and lets a lapsed one go', async () => {
    const paused = drainAllowancePause(admin('2027-01-01T00:00:00.000Z'), actor, ctx.tenantId, 'demo-vert', { now });
    expect(await paused!.pausedUntil()).toBe('2027-01-01T00:00:00.000Z');
    expect(await drainAllowancePause(admin('2026-12-01T00:00:00.000Z'), actor, ctx.tenantId, 'demo-vert', { now })!.pausedUntil()).toBeNull();
    expect(await drainAllowancePause(admin(new Error('directory down')), actor, ctx.tenantId, 'demo-vert', { now })!.pausedUntil()).toBeNull();
    expect(drainAllowancePause({}, actor, ctx.tenantId, 'demo-vert', { now })).toBeUndefined();
  });

  it('never reaches the sign-in issuer or the billing app', () => {
    const a = admin('2027-01-01T00:00:00.000Z');
    const exempt = (app: string) => app === 'acme/billing' || app.split('/').at(-1) === 'auth-server';
    expect(drainAllowancePause(a, actor, ctx.tenantId, 'acme/auth-server', { now, exempt })).toBeUndefined();
    expect(drainAllowancePause(a, actor, ctx.tenantId, 'acme/billing', { now, exempt })).toBeUndefined();
    expect(drainAllowancePause(a, actor, ctx.tenantId, 'acme/shop', { now, exempt })).toBeDefined();
  });

  it('holds exactly the app’s mail, connector calls and peer calls', () => {
    expect(HELD.every(allowancePauseHolds)).toBe(true);
    expect(allowancePauseHolds(connectorDispatchKind('acme.media'))).toBe(true);
    expect(ALWAYS.some(allowancePauseHolds)).toBe(false);
  });
});
