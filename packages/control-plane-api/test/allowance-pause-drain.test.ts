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
  const add = (kind: string) => {
    const id = platformRequestId.parse(ulid());
    rows.set(id, {
      id, kind, payload: {}, requestedBy: principalId.parse(ulid()), status: 'pending', attempts: 0,
      lastError: null, result: null, requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'], settledAt: null,
    });
  };
  for (const kind of kinds) add(kind);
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
  return { rows, add, client, ran, handlers, attempts: () => [...rows.values()].map((r) => r.attempts) };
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

const actor = 'platform:sweep' as never;

/** The directory's tenant row, counting the reads `drainAllowancePause` makes of it. */
function directory(initial: string | null) {
  let until = initial;
  let reads = 0;
  return {
    backgroundPauseOf: async () => {
      reads += 1;
      return until;
    },
    set: (to: string | null) => {
      until = to;
    },
    reads: () => reads,
  };
}

/** The drain options the control plane builds for one drain, with the switch on. */
const pauseOf = (dir: ReturnType<typeof directory>) => {
  const backgroundPause = drainAllowancePause(dir, actor, ctx.tenantId, 'demo-vert', { on: true, now: () => new Date('2026-12-24T12:00:00.000Z') });
  return backgroundPause ? { backgroundPause } : {};
};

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

  it('holds the rest of a drain when the pause is written before the drain first asks, and runs each once after', async () => {
    // The usage line that tips the month over runs first; the mails behind it are what the drain asks about.
    const j = journalOf([MODEL_USAGE_KIND, SEND_EMAIL_KIND, SEND_EMAIL_KIND]);
    const dir = directory(null);
    const handlers = {
      ...j.handlers,
      [MODEL_USAGE_KIND]: (async (c, r) => {
        const out = await j.handlers[MODEL_USAGE_KIND]!(c, r);
        dir.set('2027-01-01T00:00:00.000Z');
        return out;
      }) satisfies PlatformRequestHandler,
    };
    const drain = (h: Record<string, PlatformRequestHandler>) =>
      drainScopePlatformRequests(j.client, ctx, h, { rounds: 3, ...pauseOf(dir) });
    expect(await drain(handlers)).toMatchObject({ drained: 3, done: 1, pending: 2, paused: 2 });
    expect(j.ran).toEqual([MODEL_USAGE_KIND]);
    dir.set(null);
    expect(await drain(j.handlers)).toEqual({ drained: 2, done: 2, failed: 0, pending: 0 });
    expect(await drain(j.handlers)).toEqual({ drained: 0, done: 0, failed: 0, pending: 0 });
    expect(j.ran).toEqual([MODEL_USAGE_KIND, SEND_EMAIL_KIND, SEND_EMAIL_KIND]);
    expect(j.attempts()).toEqual([1, 1, 1]);
  });

  it('keeps one answer for a drain: a pause written after it asked holds from the next drain, never re-running what was sent', async () => {
    const j = journalOf([SEND_EMAIL_KIND, SEND_EMAIL_KIND]);
    const dir = directory(null);
    const handlers = {
      [SEND_EMAIL_KIND]: (async (c, r) => {
        const out = await j.handlers[SEND_EMAIL_KIND]!(c, r);
        dir.set('2027-01-01T00:00:00.000Z');
        return out;
      }) satisfies PlatformRequestHandler,
    };
    expect(await drainScopePlatformRequests(j.client, ctx, handlers, pauseOf(dir))).toEqual({ drained: 2, done: 2, failed: 0, pending: 0 });
    // A reconcile enqueues mail while the pause lasts: the next drain holds it.
    j.add(SEND_EMAIL_KIND);
    expect(await drainScopePlatformRequests(j.client, ctx, handlers, pauseOf(dir))).toMatchObject({ drained: 1, done: 0, pending: 1, paused: 1 });
    dir.set(null);
    expect(await drainScopePlatformRequests(j.client, ctx, j.handlers, pauseOf(dir))).toEqual({ drained: 1, done: 1, failed: 0, pending: 0 });
    expect(j.ran).toEqual([SEND_EMAIL_KIND, SEND_EMAIL_KIND, SEND_EMAIL_KIND]);
    expect(j.attempts()).toEqual([1, 1, 1]);
  });

  it('reads the directory once per drain for a team that is not paused, and never with the switch off', async () => {
    const j = journalOf([...HELD, ...HELD, ...ALWAYS]);
    const dir = directory(null);
    expect(await drainScopePlatformRequests(j.client, ctx, j.handlers, pauseOf(dir))).toMatchObject({ drained: 11, done: 11, pending: 0 });
    expect(dir.reads()).toBe(1);
    const k = journalOf(HELD);
    const off = directory('2027-01-01T00:00:00.000Z');
    const unswitched = drainAllowancePause(off, actor, ctx.tenantId, 'demo-vert', { on: false });
    expect(unswitched).toBeUndefined();
    expect(await drainScopePlatformRequests(k.client, ctx, k.handlers, {})).toMatchObject({ drained: 3, done: 3 });
    expect(off.reads()).toBe(0);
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
  const now = () => new Date('2026-12-24T12:00:00.000Z');

  it('reads the tenant’s own pause, fails open, and lets a lapsed one go', async () => {
    const paused = drainAllowancePause(admin('2027-01-01T00:00:00.000Z'), actor, ctx.tenantId, 'demo-vert', { on: true, now });
    expect(await paused!.pausedUntil()).toBe('2027-01-01T00:00:00.000Z');
    expect(await drainAllowancePause(admin('2026-12-01T00:00:00.000Z'), actor, ctx.tenantId, 'demo-vert', { on: true, now })!.pausedUntil()).toBeNull();
    expect(await drainAllowancePause(admin(new Error('directory down')), actor, ctx.tenantId, 'demo-vert', { on: true, now })!.pausedUntil()).toBeNull();
    expect(drainAllowancePause({}, actor, ctx.tenantId, 'demo-vert', { on: true, now })).toBeUndefined();
  });

  it("reads a team's serving hold with its pause, in the one read, so a held team's mail and calls wait too (#4280)", async () => {
    const asked: string[] = [];
    const held = {
      backgroundHoldOf: async () => (asked.push('hold'), '2027-01-01T00:00:00.000Z'),
      backgroundPauseOf: async () => (asked.push('pause'), null),
    };
    expect(await drainAllowancePause(held, actor, ctx.tenantId, 'demo-vert', { on: true, now })!.pausedUntil()).toBe('2027-01-01T00:00:00.000Z');
    expect(asked).toEqual(['hold']);
  });

  it('never reaches the sign-in issuer or the billing app', () => {
    const a = admin('2027-01-01T00:00:00.000Z');
    const exempt = (app: string) => app === 'acme/billing' || app.split('/').at(-1) === 'auth-server';
    expect(drainAllowancePause(a, actor, ctx.tenantId, 'acme/auth-server', { on: true, now, exempt })).toBeUndefined();
    expect(drainAllowancePause(a, actor, ctx.tenantId, 'acme/billing', { on: true, now, exempt })).toBeUndefined();
    expect(drainAllowancePause(a, actor, ctx.tenantId, 'acme/shop', { on: true, now, exempt })).toBeDefined();
  });

  it('holds exactly the app’s mail, connector calls and peer calls', () => {
    expect(HELD.every(allowancePauseHolds)).toBe(true);
    expect(allowancePauseHolds(connectorDispatchKind('acme.media'))).toBe(true);
    expect(ALWAYS.some(allowancePauseHolds)).toBe(false);
  });
});
