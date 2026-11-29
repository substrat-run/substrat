/**
 * K-69, step 4: the switch that hands the intent and lake drains to the scopes' own wakes, and what
 * a scope's kick is answered (`src/scope-wake.ts`).
 */
import { describe, expect, it, vi } from 'vitest';
import { MAX_PENDING_PLATFORM_REQUESTS, platformRequestId, principalId, scopeId, tenantId, type PlatformRequest } from '@substrat-run/contracts';
import { drainScopePlatformRequests, type PlatformRequestHandler } from '@substrat-run/control-plane-api';
import { ulid } from '@substrat-run/kernel';
import { SCOPE_WAKE_CHECK_GRACE_MS, intentCheckTally, scopeWakeAnswerOf, scopeWakeCheckLogOf, scopeWakePhasesOf } from '../src/scope-wake.js';

describe('SCOPE_WAKE_PHASES', () => {
  it('names nothing by default, and a word it does not know leaves that phase with the pass', () => {
    expect(scopeWakePhasesOf(undefined)).toEqual({ platformRequests: false, events: false });
    expect(scopeWakePhasesOf(' platform-requests , events ')).toEqual({ platformRequests: true, events: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(scopeWakePhasesOf('event,platform-requests')).toEqual({ platformRequests: true, events: false });
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('hands a phase to the scope only when this deployment can run it from the drain object', () => {
    const both = { platformRequests: true, events: true };
    expect(scopeWakeAnswerOf(both, { kick: true, ship: true })).toEqual({ platformRequests: 'scope', events: 'scope' });
    expect(scopeWakeAnswerOf(both, { kick: true, ship: false })).toEqual({ platformRequests: 'scope', events: 'pass' });
    expect(scopeWakeAnswerOf(both, { kick: false, ship: true })).toEqual({ platformRequests: 'pass', events: 'pass' });
    expect(scopeWakeAnswerOf({ platformRequests: false, events: false }, { kick: true, ship: true })).toEqual({
      platformRequests: 'pass',
      events: 'pass',
    });
  });
});

describe('the pass check', () => {
  it('counts each kind of scope apart, and logs only the phases it checked, zeros included', () => {
    const tally = intentCheckTally();
    tally.add({});
    tally.add({ leftToScope: 2 });
    tally.add({ leftToScope: 1, overdue: 1, unwoken: 3 });
    tally.add({ crowded: 16 });
    expect(scopeWakeCheckLogOf(tally, null)).toEqual({
      platformRequests: { held: 2, heldIntents: 3, rescued: 1, rescuedIntents: 1, unwoken: 1, unwokenIntents: 3, crowded: 1, crowdedIntents: 16 },
    });
    expect(scopeWakeCheckLogOf(null, { held: 0, heldEvents: 0, rescued: 0 })).toEqual({ events: { held: 0, heldEvents: 0, rescued: 0 } });
    expect(scopeWakeCheckLogOf(null, undefined)).toBeNull();
  });
});

/**
 * #3461, the production shape: a fleet where most installs run an adapter that never wakes itself,
 * a few that do, one busy scope of each kind, and passes every 15 minutes for two hours. Each scope's
 * journal refuses a new intent at the cap, as `ctx.requestPlatform` does. Driven through the real
 * drain engine and the pass's real tally; what stands in is only each scope's journal and its wake.
 */
describe('check mode over a mixed fleet (#3461)', () => {
  const PASS_MS = 15 * 60_000;
  const KIND = 'demo';
  type Wake = 'none' | 'drains' | 'lost-drain';
  interface Scope {
    name: string;
    wake: Wake;
    /** Intents each 15 minutes, made outside any router-served request (schedules, consumers). */
    perPass: number;
    /** An intent whose first try fails, so a working wake leaves it pending on its back-off. */
    failsFirst?: (n: number) => boolean;
    /** Every try fails: a wake that keeps asking and never finishes it. */
    stuck?: boolean;
    journal: Map<string, PlatformRequest>;
    wokeAt: string | null;
    made: number;
    refused: number;
  }
  const scope = (name: string, wake: Wake, perPass: number, over: Partial<Scope> = {}): Scope => ({
    name, wake, perPass, journal: new Map(), wokeAt: null, made: 0, refused: 0, ...over,
  });
  const fleet = () => [
    ...Array.from({ length: 30 }, (_, i) => scope(`quiet-${i}`, 'none', 1)),
    // The issue's scope: on an older adapter, adding more than 8 a pass.
    scope('busy-old', 'none', 10),
    // A busy scope that wakes itself; the last intent of each 15 minutes fails once, so the pass
    // finds it pending, and the next ask of its wake runs it.
    scope('busy-waking', 'drains', 20, { failsFirst: (n) => n % 20 === 19 }),
    // A wake whose asks land and whose drains never run: the hold's worst case.
    scope('lost-drain', 'lost-drain', 12),
    // One intent its wake keeps asking about, and that never succeeds.
    scope('stuck', 'drains', 0, { stuck: true }),
  ];
  const ctxOf = (s: Scope) => ({
    tenantId: tenantId.parse(ulid()),
    scopeId: scopeId.parse(ulid()),
    vertical: s.name,
    scope: { kind: 'app', forkedFrom: null },
    lifecycle: { scope: 'active', tenant: 'active' } as const,
  });
  const clientOf = (s: Scope) => ({
    listPlatformRequests: async () => [...s.journal.values()].filter((r) => r.status === 'pending'),
    settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, outcome: { status: 'done' | 'failed' | 'pending' }) => {
      const row = s.journal.get(id)!;
      s.journal.set(id, { ...row, status: outcome.status, attempts: row.attempts + 1 });
    },
  });
  const handlerOf = (s: Scope): PlatformRequestHandler => async (_ctx, r) =>
    s.stuck || (r.attempts === 0 && s.failsFirst?.(Number((r.payload as { n: number }).n))) ? { status: 'pending', error: 'try again' } : { status: 'done', result: null };
  const drain = (s: Scope, opts?: Parameters<typeof drainScopePlatformRequests>[3]) =>
    drainScopePlatformRequests(clientOf(s) as never, ctxOf(s), { [KIND]: handlerOf(s) }, opts);

  /** One scope makes an intent at `at`, and its wake (if it has one) asks two seconds later. */
  const make = async (s: Scope, at: number) => {
    const pending = [...s.journal.values()].filter((r) => r.status === 'pending').length;
    if (pending >= MAX_PENDING_PLATFORM_REQUESTS) return void (s.refused += 1);
    const id = platformRequestId.parse(ulid());
    s.journal.set(id, {
      id, kind: KIND, payload: { n: s.made++ }, requestedBy: principalId.parse(ulid()), impersonation: null, status: 'pending',
      attempts: 0, lastError: null, failure: null, result: null, requestedAt: new Date(at).toISOString() as never, settledAt: null,
    });
    if (s.wake === 'none') return;
    s.wokeAt = new Date(at + 2_000).toISOString();
    // The drain the wake asked for: unheld, every pending intent (`PlatformDrainKickDO`).
    if (s.wake === 'drains') await drain(s);
  };

  /** Two hours of passes, each in check mode as the pass runs it. */
  const run = async () => {
    const scopes = fleet();
    const start = Date.parse('2026-11-27T10:00:00.000Z');
    await make(scopes.find((s) => s.name === 'stuck')!, start);
    const tallies = [];
    for (let pass = 1; pass <= 8; pass++) {
      for (const s of scopes) {
        for (let i = 0; i < s.perPass; i++) await make(s, start + (pass - 1) * PASS_MS + Math.floor(((i + 0.5) * PASS_MS) / s.perPass));
      }
      const at = start + pass * PASS_MS;
      const holdFrom = new Date(at - SCOPE_WAKE_CHECK_GRACE_MS).toISOString();
      const tally = intentCheckTally();
      for (const s of scopes) {
        tally.add(await drain(s, { holdFrom, scopeWokeAt: async () => s.wokeAt }));
      }
      tallies.push(scopeWakeCheckLogOf(tally, null)!.platformRequests as Record<string, number>);
    }
    return { scopes, tallies, refused: Object.fromEntries(scopes.filter((s) => s.refused > 0).map((s) => [s.name, s.refused])) };
  };

  it('refuses no operation anywhere, holds only waking scopes, and says which scopes do not wake', async () => {
    const { scopes, tallies, refused } = await run();
    expect(refused).toEqual({});
    // The thirty quiet installs and the busy one on the older adapter are drained every pass.
    for (const t of tallies) expect(t).toMatchObject({ unwoken: 31, unwokenIntents: 40 });
    // The waking scope's few failed-once intents are left to its wake, which runs them next time it asks.
    expect(tallies.every((t) => (t.held ?? 0) >= 1)).toBe(true);
    expect([...scopes.find((s) => s.name === 'busy-waking')!.journal.values()].filter((r) => r.status === 'pending')).toHaveLength(1);
    // The lost drain is held until half the cap, then the pass takes it: never near the cap.
    expect(tallies.map((t) => t.crowded)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    // The intent the wake never finished is rescued once it is older than the grace, every pass after.
    expect(tallies.map((t) => t.rescued)).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
  });
});
