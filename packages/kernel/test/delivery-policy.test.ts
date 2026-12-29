/**
 * K-74 (A4): the platform's reading of a receiver's failure, the backoff a policy gives, and the
 * production defaults every broker runs with unless a host passes its own (the shared suite in
 * contract-tests runs both adapters on small ones).
 */
import { describe, expect, it } from 'vitest';
import {
  BROKER_TIMING,
  DEFAULT_DELIVERY_POLICY,
  DeliveryFailure,
  backoffMs,
  classifyFailure,
  resolvePolicy,
} from '../src/delivery-policy.js';

const DAY = 24 * 60 * 60_000;

describe('delivery policy (K-74, A4)', () => {
  it('runs production on these defaults: 8 attempts from 1 s growing to 10 min, a pause after 5, dead letter kept 14 days', () => {
    expect(DEFAULT_DELIVERY_POLICY).toEqual({
      attempts: 8,
      backoff: { initialMs: 1_000, multiplier: 4, maxMs: 600_000 },
      jitter: 0.2,
      ordered: false,
    });
    expect(BROKER_TIMING).toEqual({
      pauseAfterFailures: 5,
      pauseMs: 30_000,
      maxPauseMs: 600_000,
      slowDownMs: 5_000,
      minSlowDownMs: 1_000,
      maxSlowDownMs: 3_600_000,
      deadLetterRetentionMs: 14 * DAY,
      deliveredRetentionMs: DAY,
      heldRetentionMs: 7 * DAY,
    });
  });

  it('retries 5xx, 408 and silent throws; fails 4xx and schema errors at once; slows down on 429 or Retry-After', () => {
    const kind = (err: unknown) => classifyFailure(err).kind;
    expect(kind(new DeliveryFailure('x', { status: 500 }))).toBe('retry');
    expect(kind(new DeliveryFailure('x', { status: 408 }))).toBe('retry');
    expect(kind(new Error('socket hang up'))).toBe('retry');
    expect(kind('a string')).toBe('retry');
    expect(kind(new DeliveryFailure('x', { status: 404 }))).toBe('fail');
    expect(kind(new DeliveryFailure('x', { permanent: true }))).toBe('fail');
    expect(kind(Object.assign(new Error('bad'), { name: 'ZodError' }))).toBe('fail');
    expect(classifyFailure(new DeliveryFailure('x', { status: 429 }))).toEqual({ kind: 'slow', error: 'x', status: 429 });
    expect(classifyFailure(new DeliveryFailure('x', { status: 503, retryAfterMs: 7_000 }))).toEqual({
      kind: 'slow',
      error: 'x',
      status: 503,
      afterMs: 7_000,
    });
    // Read by shape, so a failure that crossed an RPC hop as a plain object still says what it was.
    expect(kind({ message: 'x', status: 410 })).toBe('fail');
    // A throw that cannot even be turned into text is still read, and its status still counts.
    const unreadable = Object.assign(Object.create(null) as object, { status: 503 });
    expect(classifyFailure(unreadable)).toEqual({ kind: 'retry', error: 'delivery failed (the error could not be read)', status: 503 });
  });

  it('reads a receiver that keeps a message and asks again later as a wait, whatever else it carries', () => {
    expect(classifyFailure(new DeliveryFailure('following', { waitMs: 30_000 }))).toEqual({ kind: 'wait', error: 'following', afterMs: 30_000 });
    expect(classifyFailure(new DeliveryFailure('following', { waitMs: 30_000, status: 503 }))).toMatchObject({ kind: 'wait', afterMs: 30_000 });
  });

  it('grows the backoff to its cap, and jitter only ever shortens a wait', () => {
    const p = resolvePolicy({ backoff: { initialMs: 100, multiplier: 3, maxMs: 1_000 }, jitter: 0.5 });
    expect([1, 2, 3, 4].map((n) => backoffMs(p, n, () => 0))).toEqual([100, 300, 900, 1_000]);
    expect(backoffMs(p, 2, () => 0.999)).toBe(150);
    expect(resolvePolicy({ ordered: true })).toEqual({ ...DEFAULT_DELIVERY_POLICY, ordered: true });
  });
});
