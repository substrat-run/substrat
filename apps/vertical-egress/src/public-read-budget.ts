/**
 * D-86: the daily budget of public reads per `(tenant, app)`. One Durable Object per pair
 * (`idFromName('<tenant>/<app>')`) holds today's count of reads and bytes, and nothing older: a new
 * UTC day starts from zero, so the object never grows.
 *
 * A read is admitted against the count before it is sent, and it reserves its maximum then: the
 * day's bytes rise by the most it may carry, and a read whose maximum does not fit in what is left
 * is refused. The admission is a one-shot hold, stored under its own id with what it reserved. When
 * the read's body ends, is cut off or is cancelled, it is settled by that id, and the part of the
 * reservation it did not use is given back; the hold is gone after, so a settle with an id the
 * object never handed out, or one already settled, gives back nothing. Whoever calls `/record`
 * cannot say what was reserved: a pass box's binding sits in the app's own script (D-86). So both the requests and the bytes are held exactly, reads running in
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

/**
 * What asking a `(tenant, app)`'s budget for one more read came to: admitted, with the day it was
 * counted on, the bytes it reserved and the hold it is settled by; refused for the day's budget; or no verdict at all, because
 * the budget could not be reached or answered none. A failure is never read as a spent budget.
 */
export type BudgetAdmission =
  | { readonly kind: 'admitted'; readonly day: string; readonly reserved: number; readonly hold: string }
  | { readonly kind: 'spent'; readonly used: BudgetDay; readonly limits: BudgetLimits; readonly reserved: number; readonly retryAfter: number }
  | { readonly kind: 'unreachable' };

/** The object that holds one `(tenant, app)`'s budget: the only place its name is built. */
const budgetOf = (ns: DurableObjectNamespace, tenant: string, app: string) => ns.get(ns.idFromName(`${tenant}/${app}`));

/**
 * Admit one read of at most `maxBytes` against `(tenant, app)`'s budget for today, reserving its
 * maximum within the day's (`reservationOf`). Shared by the worker's public reads and a container
 * pass's (`pass-public-reads.ts`), so both are counted the same way in the same object.
 */
export async function admitOnBudget(
  ns: DurableObjectNamespace,
  tenant: string,
  app: string,
  maxBytes: number,
  limits: BudgetLimits,
  now: Date = new Date(),
): Promise<BudgetAdmission> {
  const day = utcDay(now);
  const reserved = reservationOf(maxBytes, limits);
  let verdict: { ok: boolean; used: BudgetDay; hold?: string };
  try {
    const res = await budgetOf(ns, tenant, app).fetch('https://public-read-budget/admit', {
      method: 'POST',
      body: JSON.stringify({ day, limits, reserve: reserved }),
    });
    if (!res.ok) throw new Error(`the budget answered ${res.status}`);
    const answer = (await res.json()) as Partial<{ ok: unknown; used: Partial<BudgetDay>; hold: unknown }>;
    if (
      typeof answer.ok !== 'boolean' ||
      typeof answer.used?.requests !== 'number' ||
      typeof answer.used.bytes !== 'number' ||
      (answer.ok && typeof answer.hold !== 'string')
    ) {
      throw new Error('the budget answered no verdict');
    }
    verdict = answer as { ok: boolean; used: BudgetDay; hold?: string };
  } catch {
    return { kind: 'unreachable' };
  }
  if (!verdict.ok) return { kind: 'spent', used: verdict.used, limits, reserved, retryAfter: secondsToUtcMidnight(now) };
  return { kind: 'admitted', day, reserved, hold: verdict.hold! };
}

/**
 * Settle the read `hold` admitted on `day`: it carried `bytes` of what it reserved, and the rest is
 * given back. Never throws: a lost settle leaves the read counted at its maximum, and never fails a read
 * that already went out.
 */
export async function settleOnBudget(
  ns: DurableObjectNamespace,
  tenant: string,
  app: string,
  day: string,
  hold: string,
  bytes: number,
): Promise<void> {
  try {
    const res = await budgetOf(ns, tenant, app).fetch('https://public-read-budget/record', {
      method: 'POST',
      body: JSON.stringify({ day, hold, bytes }),
    });
    await res.body?.cancel();
  } catch {
    // Counted at its maximum, as a read nobody finishes is.
  }
}

/** The refusal a spent budget answers, in words a builder can act on. */
export function spentDetail(app: string, spent: Extract<BudgetAdmission, { kind: 'spent' }>, declaredHint: string): string {
  return (
    `the public reads of '${app}' for this tenant have used today's budget: ${spent.used.requests} of ` +
    `${spent.limits.requests} reads, ${spent.used.bytes} of ${spent.limits.bytes} bytes (a read still running counts at its ` +
    `${spent.reserved}-byte maximum until it ends). It opens again at 00:00 UTC, in ` +
    `${spent.retryAfter} seconds. ${declaredHint} (D-86).`
  );
}

const KEY = 'day';
/** Where an admitted read's reservation is held until it is settled. */
const HOLD = 'hold:';

/** Anything but the two calls the egress worker makes. */
const notABudgetCall = (): Response =>
  new Response(JSON.stringify(problemForStatus(404, 'a budget answers POST /admit and POST /record, each naming a day')), {
    status: 404,
    headers: { 'content-type': PROBLEM_CONTENT_TYPE },
  });

/** A whole number of bytes from a call's body, or 0. */
const wholeBytes = (raw: unknown): number => (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0 ? raw : 0);

/**
 * The Durable Object: `POST /admit {day, limits, reserve}` → `{ ok, used, hold? }`;
 * `POST /record {day, hold, bytes}` → 204. A day holds its own reads' holds and nothing older: the
 * first read admitted on a new day clears the last one's, settled or not.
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
      const reserve = wholeBytes(body?.['reserve']);
      const verdict = admitRead(stored, day, limits, reserve);
      if (!verdict.ok) return Response.json(verdict);
      // A new day: yesterday's count and every hold it left go.
      if (stored !== undefined && stored.day !== day) await this.state.storage.deleteAll();
      const hold = crypto.randomUUID();
      await this.state.storage.put({ [KEY]: verdict.used, [`${HOLD}${hold}`]: reserve });
      return Response.json({ ...verdict, hold });
    }
    if (path === '/record') {
      const hold = body?.['hold'];
      // Only a hold this object handed out, once: an unknown or settled one gives nothing back.
      const reserved = typeof hold === 'string' ? await this.state.storage.get<number>(`${HOLD}${hold}`) : undefined;
      if (reserved === undefined) return new Response(null, { status: 204 });
      await this.state.storage.delete(`${HOLD}${hold}`);
      const next = recordBytes(stored, day, wholeBytes(body?.['bytes']), reserved);
      if (next !== stored && next !== undefined) await this.state.storage.put(KEY, next);
      return new Response(null, { status: 204 });
    }
    return notABudgetCall();
  }
}
