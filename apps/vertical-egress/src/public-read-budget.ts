/**
 * D-86: the daily budget of public reads per `(tenant, app)`. One Durable Object per pair
 * (`idFromName('<tenant>/<app>')`) holds today's count of reads and bytes, and nothing older: a new
 * UTC day starts from zero, so the object never grows.
 *
 * A read is admitted against the count before it is sent, and it reserves its maximum then: the
 * day's bytes rise by the most it may carry, and a read whose maximum does not fit in what is left
 * is refused. When its body ends, is cut off or is cancelled, the part of the reservation it did
 * not use is given back. So both the requests and the bytes are held exactly, reads running in
 * parallel included, and a read nobody finishes stays counted at its maximum.
 *
 * Addressed by `fetch`, not RPC, so this file imports nothing from `cloudflare:workers` and the
 * worker's node suites can import the entry that exports it.
 */
import {
  PROBLEM_CONTENT_TYPE,
  problemForStatus,
  PUBLIC_READ_DAILY_BYTES_DEFAULT,
  PUBLIC_READ_DAILY_REQUESTS_DEFAULT,
} from '@substrat-run/contracts';

/** What a `(tenant, app)` may read in a day. */
export interface BudgetLimits {
  readonly requests: number;
  readonly bytes: number;
}

/** One UTC day's use. */
export interface BudgetDay {
  readonly day: string;
  readonly requests: number;
  readonly bytes: number;
}

/** The UTC day `at` falls on, as `YYYY-MM-DD`. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** Seconds from `at` to the next UTC midnight: when a refused budget opens again. */
export function secondsToUtcMidnight(at: Date): number {
  const next = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - at.getTime()) / 1000));
}

/** The limits a deployment sets, each a positive whole number, or the platform's default. */
export function budgetLimitsOf(env: { PUBLIC_READ_DAILY_REQUESTS?: string; PUBLIC_READ_DAILY_BYTES?: string }): BudgetLimits {
  const whole = (raw: string | undefined, fallback: number): number => {
    const n = Number(raw);
    return raw !== undefined && raw.trim() !== '' && Number.isSafeInteger(n) && n > 0 ? n : fallback;
  };
  return {
    requests: whole(env.PUBLIC_READ_DAILY_REQUESTS, PUBLIC_READ_DAILY_REQUESTS_DEFAULT),
    bytes: whole(env.PUBLIC_READ_DAILY_BYTES, PUBLIC_READ_DAILY_BYTES_DEFAULT),
  };
}

/**
 * What one read reserves of the day's bytes: its maximum, never more than the whole day's budget,
 * so a version declaring more than a deployment's daily bytes is still admitted on a fresh day.
 * The read is then cut off at this, not at its declared maximum.
 */
export const reservationOf = (maxBytes: number, limits: BudgetLimits): number => Math.max(0, Math.min(maxBytes, limits.bytes));

/** Today's use as stored, or a fresh day when what is stored is another day's. */
const today = (stored: BudgetDay | undefined, day: string): BudgetDay =>
  stored?.day === day ? stored : { day, requests: 0, bytes: 0 };

/**
 * Admit one more read on `day`, reserving `reserve` bytes, or refuse it. A refusal changes nothing,
 * so a refused read is never counted against tomorrow's budget or today's.
 */
export function admitRead(
  stored: BudgetDay | undefined,
  day: string,
  limits: BudgetLimits,
  reserve: number,
): { ok: boolean; used: BudgetDay } {
  const used = today(stored, day);
  if (used.requests >= limits.requests || used.bytes >= limits.bytes || used.bytes + reserve > limits.bytes) return { ok: false, used };
  return { ok: true, used: { ...used, requests: used.requests + 1, bytes: used.bytes + reserve } };
}

/**
 * Settle a read on the day it was admitted on: it carried `bytes` of the `reserved` it held, so the
 * rest is given back. It never adds more than it reserved, and a day already over settles nothing
 * on the next.
 */
export function recordBytes(stored: BudgetDay | undefined, day: string, bytes: number, reserved: number): BudgetDay | undefined {
  if (stored?.day !== day) return stored;
  const carried = Math.min(Math.max(0, Number.isFinite(bytes) ? bytes : 0), reserved);
  if (carried === reserved) return stored;
  return { ...stored, bytes: Math.max(0, stored.bytes - (reserved - carried)) };
}

const KEY = 'day';

/** Anything but the two calls the egress worker makes. */
const notABudgetCall = (): Response =>
  new Response(JSON.stringify(problemForStatus(404, 'a budget answers POST /admit and POST /record, each naming a day')), {
    status: 404,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE },
  });

/** A whole number of bytes from a call's body, or 0. */
const wholeBytes = (raw: unknown): number => (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : 0);

/**
 * The Durable Object: `POST /admit {day, limits, reserve}` → `{ ok, used }`;
 * `POST /record {day, bytes, reserved}` → 204.
 */
export class PublicReadBudget {
  constructor(private readonly state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const day = typeof body?.['day'] === 'string' ? body['day'] : null;
    if (request.method !== 'POST' || day === null) return notABudgetCall();
    const stored = await this.state.storage.get<BudgetDay>(KEY);
    if (path === '/admit') {
      const limits = body?.['limits'] as BudgetLimits;
      const verdict = admitRead(stored, day, limits, wholeBytes(body?.['reserve']));
      if (verdict.ok) await this.state.storage.put(KEY, verdict.used);
      return Response.json(verdict);
    }
    if (path === '/record') {
      const next = recordBytes(stored, day, wholeBytes(body?.['bytes']), wholeBytes(body?.['reserved']));
      if (next !== stored && next !== undefined) await this.state.storage.put(KEY, next);
      return new Response(null, { status: 204 });
    }
    return notABudgetCall();
  }
}
