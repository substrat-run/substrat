/**
 * A team's month against its free allowance (D-88, #3186), folded from two readings the plane already
 * makes: the tenant's platform usage over the month's closed days (`foldTenantPlatformUsage`, the cost
 * rollup, router requests and stored bytes) and its model usage over the month so far
 * (`summarizeModelUsage`, the model ledger). Both are already at the platform's price; this adds them
 * up and compares the sum with the month's allowance (`teamAllowanceFor`). Nothing is stored.
 */
import {
  addDecimal,
  compareDecimal,
  PLATFORM_USAGE_DIMENSIONS,
  QUANTITY_KEY,
  teamAllowanceFor,
  type ModelUsageSummary,
  type PlatformPrices,
  type teamBillingAllowance,
  type tenantPlatformUsage,
  type z,
} from '@substrat-run/contracts';
import { utcDaysBetween } from './metered-usage-days.js';

type TeamBillingAllowance = z.input<typeof teamBillingAllowance>;
type TenantPlatformUsage = z.input<typeof tenantPlatformUsage>;

/**
 * How many months before the current one may be read. The platform reads at most 92 closed days
 * (`PLATFORM_USAGE_DAYS_MAX`, the analytics' window), so the third month back is the last one still
 * whole in it.
 */
export const ALLOWANCE_MONTHS_BACK = 2;

/** The first month the overage charge admits (D-88, amended 2026-12-11): usage before it is never charged. */
export const OVERAGE_FIRST_MONTH = '2027-01';

const DAY_MS = 86_400_000;
const monthOf = (day: string) => day.slice(0, 7);
const dayBefore = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
function monthsBefore(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 7);
}
const nextMonthStart = (month: string) => `${monthsBefore(month, -1)}-01`;

/** The days and instants one month's reading covers, as of `now`. */
export interface AllowanceWindow {
  month: string;
  firstDay: string;
  /** The month's latest closed UTC day, or null on the first day of the current month. */
  lastClosedDay: string | null;
  /** The model ledger's half-open window: the month's start to now, or to the month's end. */
  modelsSince: string;
  modelsUntil: string;
  current: boolean;
}

/**
 * The window for `month` as of `now`, or a sentence saying why it cannot be read: a month that has
 * not begun, or one older than `ALLOWANCE_MONTHS_BACK`. The ledger's bounds carry milliseconds, since
 * it compares `at` as text and a line's `at` carries them.
 */
export function allowanceWindow(month: string, now: Date): AllowanceWindow | string {
  const today = now.toISOString().slice(0, 10);
  const current = monthOf(today);
  if (month > current) return `${month} has not begun`;
  if (month < monthsBefore(current, ALLOWANCE_MONTHS_BACK)) return `${month} is older than the platform keeps whole`;
  const firstDay = `${month}-01`;
  const isCurrent = month === current;
  const lastClosedDay = isCurrent ? (today === firstDay ? null : dayBefore(today)) : dayBefore(nextMonthStart(month));
  return {
    month,
    firstDay,
    lastClosedDay,
    modelsSince: `${firstDay}T00:00:00.000Z`,
    modelsUntil: isCurrent ? now.toISOString() : `${nextMonthStart(month)}T00:00:00.000Z`,
    current: isCurrent,
  };
}

/** `a - b`, exact. `addDecimal` takes a signed operand, so `b` is negated as text. */
const sub = (a: string, b: string): string => addDecimal(a, b === '0' ? '0' : b.startsWith('-') ? b.slice(1) : `-${b}`);
const atLeastZero = (value: string): string => (compareDecimal(value, '0') < 0 ? '0' : value);

function zeroPrices(): PlatformPrices {
  return Object.fromEntries(PLATFORM_USAGE_DIMENSIONS.map((d) => [QUANTITY_KEY[d], '0'])) as PlatformPrices;
}

/**
 * The most managed tenants one read of a team's month folds (D-80). Each is a reading of its own, so a
 * team past it is counted for the first ones only and its figure marked a lower bound, which never
 * refuses a change early.
 */
export const MANAGED_MONTHS_MAX = 50;

/**
 * The most managed tenants the overage charge folds for one team (D-88). A charged month is closed, so
 * the charge reads every tenant below the team rather than the view's `MANAGED_MONTHS_MAX`; this is
 * only a safety ceiling on one request's directory reads. A team past it reads `too-many-managed` and
 * is charged by hand.
 */
export const OVERAGE_MANAGED_MAX = 500;

/** How many of one manager's tenants one directory read lists while the team's month is walked. */
export const MANAGED_LIST_PAGE = 50;

/** One managed tenant's month, as the team that provisioned it is billed for it (D-80). */
export interface ManagedMonth {
  id: string;
  slug: string;
  name: string;
  usedUsd: string;
  lowerBound: boolean;
}

export interface AllowanceInputs {
  window: AllowanceWindow;
  readAt: string;
  /** The month's closed days, priced; null when it has none yet. */
  platform: TenantPlatformUsage | null;
  models: ModelUsageSummary['totals'];
  /** D-80: the tenants this team provisioned, each one's month; counted in the team's `usedUsd`. */
  managed?: { tenants: readonly ManagedMonth[]; truncated: boolean };
  /** D-80: this tenant was provisioned by that team, which pays for it, so it has no allowance of its own. */
  billedThrough?: string;
}

/** One tenant's own readings for a month, before any allowance is applied. */
export type OwnMonth = Pick<AllowanceInputs, 'platform' | 'models'>;

/** The team's month: what it used at the platform's price, against the allowance in force for it. */
export function foldTeamAllowance({ window, readAt, platform, models, managed, billedThrough }: AllowanceInputs): TeamBillingAllowance {
  const byDimension = zeroPrices();
  let through: string | null = null;
  for (const day of platform?.days ?? []) {
    if (!day.read) continue;
    if (through === null || day.day > through) through = day.day;
    for (const [key, price] of Object.entries(day.wouldCostByDimension ?? {})) {
      if (price === undefined) continue;
      const k = key as keyof PlatformPrices;
      byDimension[k] = addDecimal(byDimension[k] ?? '0', price);
    }
  }
  const closedDays = window.lastClosedDay === null ? 0 : utcDaysBetween(window.firstDay, window.lastClosedDay).length;
  const readDays = platform?.readDays ?? 0;
  const truncated = platform?.truncated ?? false;
  const platformUsed = platform?.wouldCostUsd ?? '0';
  const managedUsed = (managed?.tenants ?? []).reduce((total, t) => addDecimal(total, t.usedUsd), '0');
  const usedUsd = addDecimal(addDecimal(platformUsed, models.billedUsd), managedUsed);
  const allowanceUsd = billedThrough === undefined ? teamAllowanceFor(window.month) : null;
  const managedLowerBound = managed !== undefined && (managed.truncated || managed.tenants.some((t) => t.lowerBound));
  return {
    month: window.month,
    readAt,
    allowanceUsd,
    usedUsd,
    remainingUsd: allowanceUsd === null ? null : atLeastZero(sub(allowanceUsd, usedUsd)),
    overUsd: allowanceUsd === null ? null : atLeastZero(sub(usedUsd, allowanceUsd)),
    lowerBound: window.current || readDays < closedDays || truncated || managedLowerBound,
    platform: {
      usedUsd: platformUsed,
      liveUsd: platform?.liveWouldCostUsd ?? '0',
      previewUsd: platform?.previewWouldCostUsd ?? '0',
      closedDays,
      readDays,
      through,
      state: platform?.state ?? 'not-read',
      byDimension,
      truncated,
    },
    models: {
      usedUsd: models.billedUsd,
      calls: models.calls,
      unpriced: models.unpriced,
      zeroRatedCalls: models.zeroRatedCalls,
      until: window.modelsUntil,
    },
    ...(managed === undefined ? {} : {
      managed: {
        usedUsd: managedUsed,
        tenants: managed.tenants.map(({ id, slug, name, usedUsd: used, lowerBound }) => ({ id, slug, name, usedUsd: used, lowerBound })),
        truncated: managed.truncated,
      },
    }),
    ...(billedThrough === undefined ? {} : { billedThrough }),
  };
}

/**
 * The `reason` a change refused by D-88's gate carries, on a `forbidden` problem: the taxonomy is
 * closed (`errorCode`), so the gate narrows an existing code rather than adding `payment_required`.
 */
export const PAYMENT_REQUIRED_REASON = 'payment_required';

/**
 * The generic entitlement routes' refusal of the `not-billable` mark: it has one door, where a reason
 * is required and ending it keeps the month it ended in unbilled (`/tenants/:tenantId/billing/not-billable`).
 */
export const NOT_BILLABLE_ELSEWHERE =
  "staff mark a team not billable, with a reason, at /tenants/:tenantId/billing/not-billable (`substrat billing not-billable`), not as a plain entitlement";

/** A decimal string as dollars and cents, cut rather than rounded: a usage that is a lower bound is never overstated. */
function dollars(usd: string): string {
  const [whole = '0', frac = ''] = usd.split('.');
  return `$${whole}.${frac.padEnd(2, '0').slice(0, 2)}`;
}

/**
 * The gate's sentence for a team past its month's allowance, or null when it is not past it (or the
 * month has no allowance). It says what was used, that apps keep serving up to the ceiling, and where to add a card.
 * `managed` words it for a change made for a tenant the team provisioned (D-80).
 */
export function paymentRequiredDetail(allowance: TeamBillingAllowance, managed = false): string | null {
  if (allowance.allowanceUsd == null || allowance.overUsd == null) return null;
  if (compareDecimal(allowance.overUsd, '0') <= 0) return null;
  const used = `${allowance.lowerBound ? 'at least ' : ''}${dollars(allowance.usedUsd)}`;
  // D-80: a managed tenant's change is judged by the team that provisioned it and pays for it.
  if (managed) {
    return (
      `the team that manages this tenant has used ${used} of its ${dollars(allowance.allowanceUsd)} free allowance for ` +
      `${allowance.month} and has no card on file, so changes are paused until that team adds a card in its Billing. ` +
      'Apps already running keep serving, up to the limit for teams with no card on file.'
    );
  }
  return (
    `this team has used ${used} of its ${dollars(allowance.allowanceUsd)} free allowance for ${allowance.month} ` +
    'and has no card on file, so changes are paused: add a card in Billing to make changes again. ' +
    'Apps already running keep serving, up to the limit for teams with no card on file.'
  );
}

/**
 * How long D-88's gate trusts a team's month once read (#3186): 60 seconds. The month is a lower bound
 * that only grows (closed days and calls so far), so a stale figure can only be lower than the truth.
 * What a stale read can allow: a team that crosses its allowance keeps making changes for up to this
 * long after the read that found it under. What it cannot do: refuse a team early, or refuse a team
 * that has just added a card, since the card (`payment-method`) is read fresh on every change and is
 * never cached. A new month is a new key, so a month's refusal never outlives its month.
 */
export const GATE_ALLOWANCE_TTL_MS = 60_000;

/** The most teams one isolate keeps a month for; past it the oldest read is dropped first. */
export const GATE_ALLOWANCE_CACHE_MAX = 1000;

/**
 * A short-lived memory of each team's month for D-88's gate, one per isolate (#3186): the control
 * plane builds its API per request, so the worker holds one of these for the isolate's life and hands
 * it in. It keeps settled figures only, never a read in flight: a read's I/O belongs to the request
 * that started it, and a cancelled request can leave it pending for good, so sharing it would hang every
 * change the team asks about until the TTL ran out. Two changes that miss at once therefore each read.
 * A read that throws keeps nothing, so the next change asks again (the gate lets a change through on a
 * failed read).
 */
export interface GateAllowanceCache {
  /** The team's month under `key`, read by `load` when absent or older than the TTL. */
  read<T>(key: string, load: () => Promise<T>): Promise<T>;
}

export function gateAllowanceCache({
  ttlMs = GATE_ALLOWANCE_TTL_MS,
  max = GATE_ALLOWANCE_CACHE_MAX,
  now = Date.now,
}: { ttlMs?: number; max?: number; now?: () => number } = {}): GateAllowanceCache {
  const held = new Map<string, { at: number; value: unknown }>();
  return {
    async read<T>(key: string, load: () => Promise<T>): Promise<T> {
      // Stamped when the read began, so the TTL counts from when the figure was read.
      const at = now();
      const hit = held.get(key);
      if (hit && at - hit.at < ttlMs) return hit.value as T;
      const value = await load();
      held.delete(key);
      held.set(key, { at, value });
      while (held.size > max) held.delete(held.keys().next().value!);
      return value;
    },
  };
}

/** One line of a team-month's overage invoice, in whole cents; the free allowance is a negative line. */
export interface OverageLine {
  key: string;
  description: string;
  amountMinor: number;
}

/**
 * The most managed tenants an overage invoice names one by one; the rest share one line. The Stripe
 * connector takes at most 50 lines on one invoice, and this leaves room for the team's own line, that
 * shared line and the allowance.
 */
export const OVERAGE_MANAGED_LINES_MAX = 40;

/** A usage figure (at most six decimals) in whole micro-dollars. */
function microOf(usd: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(usd);
  if (!m) throw new Error(`'${usd}' is not a usage amount`);
  return BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0'));
}

/**
 * D-80: a team-month's overage itemised per managed tenant, as the invoice the team pays reads it. The
 * month's used cents are shared between the team's own usage and each tenant it provisioned, by
 * largest remainder, so the lines add up to the cents used exactly; the free allowance is one line
 * taken off them, and the whole is `amountUsd`, the cents the team is charged. A tenant whose share is
 * no cent gets no line, and past `OVERAGE_MANAGED_LINES_MAX` the smallest share one line between them.
 * Null for a team with no managed usage: its invoice keeps its one line.
 */
export function overageLines(
  allowance: Pick<TeamBillingAllowance, 'usedUsd' | 'platform' | 'models' | 'managed'>,
  amountUsd: string,
  label: string,
  max: number = OVERAGE_MANAGED_LINES_MAX,
): OverageLine[] | null {
  const parts = [
    { key: 'own', description: `This team's own usage, ${label}`, micro: microOf(allowance.platform.usedUsd) + microOf(allowance.models.usedUsd), name: '' },
    ...(allowance.managed?.tenants ?? []).map((t) => ({
      key: `managed:${t.id}`,
      description: `Managed tenant ${t.name.slice(0, 200)} (${t.slug}), ${label}`,
      micro: microOf(t.usedUsd),
      name: t.name,
    })),
  ];
  const usedCents = microOf(allowance.usedUsd) / 10_000n;
  const charged = microOf(amountUsd) / 10_000n;
  const cents = parts.map((p) => p.micro / 10_000n);
  // The cents the floors leave over, one each to the largest remainders, the earlier first on a tie.
  let short = usedCents - cents.reduce((a, b) => a + b, 0n);
  const byRemainder = parts.map((p, i) => ({ i, rest: p.micro % 10_000n })).sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1));
  for (const { i } of byRemainder) {
    if (short <= 0n) break;
    cents[i]! += 1n;
    short -= 1n;
  }
  if (short !== 0n) throw new Error(`the month's parts do not add up to ${allowance.usedUsd}`);
  const own = cents[0]!;
  const managed = parts
    .map((p, i) => ({ ...p, cents: cents[i]! }))
    .slice(1)
    .filter((p) => p.cents > 0n)
    .sort((a, b) => (a.cents === b.cents ? a.name.localeCompare(b.name) : a.cents > b.cents ? -1 : 1));
  if (managed.length === 0) return null;
  const named = managed.slice(0, max);
  const rest = managed.slice(max);
  const lines: OverageLine[] = [];
  if (own > 0n) lines.push({ key: 'own', description: parts[0]!.description, amountMinor: Number(own) });
  for (const p of named) lines.push({ key: p.key, description: p.description, amountMinor: Number(p.cents) });
  if (rest.length > 0) {
    lines.push({ key: 'managed:others', description: `${rest.length} more managed tenant${rest.length === 1 ? '' : 's'}, ${label}`, amountMinor: Number(rest.reduce((a, p) => a + p.cents, 0n)) });
  }
  const allowanceCents = usedCents - charged;
  if (allowanceCents > 0n) lines.push({ key: 'allowance', description: `Free allowance, ${label}`, amountMinor: -Number(allowanceCents) });
  return lines;
}
