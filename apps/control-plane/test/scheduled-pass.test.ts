import { env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { platformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import { SCHEDULED_PASS_CLAIM_MS, decideScheduledPass, type ScheduledPassState } from '../src/scheduled-pass.js';
import { warmControlPlane } from './do-warmup.js';

const MINUTE = 60_000;
const SLOT_EVERY_MS = 15 * MINUTE;

/** One pass at a time, each slot once (#4189): a slot delivered again beside a later one does nothing. */
describe('a claim on the scheduled pass', () => {
  const at = Date.parse('2026-12-10T20:00:28.000Z');
  const running = (from: number): ScheduledPassState => ({ slot: from, running: { holder: 'other', until: from + SCHEDULED_PASS_CLAIM_MS } });
  const ask = (state: ScheduledPassState | undefined, slot: number | null, now: number) => decideScheduledPass(state, { holder: 'me', slot, now }).claim;

  it.each([
    ['the first ever', undefined, at, at, 'claimed'],
    ['the next slot, after a pass that ended', { slot: at, running: null }, at + SLOT_EVERY_MS, at + SLOT_EVERY_MS, 'claimed'],
    ['the same slot again, after its pass ended', { slot: at, running: null }, at, at + 5 * MINUTE, 'slot-already-ran'],
    ['an older slot, after a newer one started', running(at), at - 5 * SLOT_EVERY_MS, at, 'slot-already-ran'],
    ['a newer slot, beside an older one that started first', running(at - SLOT_EVERY_MS), at, at - SLOT_EVERY_MS + 1, 'pass-running'],
    ['a delivery that names no slot, while one runs', running(at), null, at + MINUTE, 'pass-running'],
    // A pass that exhausted its isolate released nothing. It may have started half a minute late.
    ['the next slot, after a killed pass that started late', running(at + MINUTE / 2), at + SLOT_EVERY_MS, at + SLOT_EVERY_MS, 'claimed'],
  ] as const)('%s', (_, state, slot, now, claim) => {
    expect(ask(state as ScheduledPassState | undefined, slot, now)).toBe(claim);
  });
});

describe('the scheduled handler', () => {
  const staff = platformActorId.parse(ulid());
  const passes = async (since: string) =>
    (await new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE }).admin
      .listSweepRuns(staff, { kind: 'platform-request', unit: 'fleet', limit: 10 })).filter((r) => r.at >= since).length;
  const deliver = (scheduledTime: number, bindings: object = {}) =>
    worker.scheduled({ scheduledTime } as ScheduledController, { ...env, ...bindings } as never);
  const skips = (log: { mock: { calls: unknown[][] } }) =>
    log.mock.calls.map(([line]) => line).filter((line) => typeof line === 'string' && line.includes('"scheduledPass"'));

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
  });
  afterEach(() => void vi.restoreAllMocks());

  it('runs one pass for two slots delivered together, says so in one line, and runs the next slot', async () => {
    const log = vi.spyOn(console, 'log');
    const since = new Date().toISOString();
    const slot = Date.now();
    await Promise.all([deliver(slot), deliver(slot - 5 * SLOT_EVERY_MS)]);
    expect(await passes(since)).toBe(1);
    expect(skips(log)).toHaveLength(1);

    // Released when it ended, not when its claim would have.
    await deliver(slot + SLOT_EVERY_MS);
    expect(await passes(since)).toBe(2);
    expect(skips(log)).toHaveLength(1);
  });

  it('runs the pass when the claim cannot be asked for', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const since = new Date().toISOString();
    const down = async () => { throw new Error('unreachable'); };
    const PLATFORM_DRAIN_KICK = { idFromName: () => ({}), get: () => ({ claimScheduledPass: down, releaseScheduledPass: down }) };
    await deliver(Date.now(), { PLATFORM_DRAIN_KICK });
    expect(await passes(since)).toBe(1);
  });
});
