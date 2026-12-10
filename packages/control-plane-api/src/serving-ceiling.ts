/**
 * D-88's serving ceiling (amended 2026-12-09, #3186): a team with no card on file stops serving once
 * its month reaches the ceiling (50 USD by default), until a card is added or the month turns.
 *
 * The check is event-driven, never an unbounded walk over teams (K-69): it runs for a team when that
 * team's usage is written (each model-usage line, and the cost rollup recording a day the team has
 * usage on), at most once per 15 minutes per team (`HostAdmin.claimServingCheck`). The cost rollup's
 * hook runs inside the scheduled pass, so it is a BOUNDED walk over the tenants with cost on the day it
 * recorded: at most `SERVING_DAY_TENANTS_MAX` of them in `SERVING_DAY_BUDGET_MS`, from a start that
 * moves with the day, so a fleet larger than one walk is covered across days. A team the walk leaves
 * out is checked at its next model-usage write or a later day's walk. It acts on the PAYER,
 * the root of the tenant's provisioning chain, and reads the payer's month as the allowance route
 * and the gate do (`readTeamAllowanceOf`). It never holds a team with a card, and it never holds
 * early: the month is read as a lower bound (closed days and calls so far), so a team can overshoot
 * by a day or two, which the owner accepted.
 *
 * Past 80% of the ceiling the team's owners are told once a month; at the ceiling every tenant the
 * payer pays for is held until the next month's first instant (`setServingHold`) and they are told
 * once more. Which notice went is the payer's `serving_notice` (`'YYYY-MM:warn'`, `'YYYY-MM:stop'`),
 * so each is sent once however many checks see it. A staff clear writes `'YYYY-MM:cleared'`, which
 * keeps the check from holding the team again before the month turns.
 */
import {
  compareDecimal,
  mulDecimal,
  PAYMENT_METHOD_ENTITLEMENT,
  type PlatformActorId,
  type teamBillingAllowance,
  type TenantId,
  type z,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { allowanceWindow, type AllowanceWindow } from './billing-allowance.js';

type TeamBillingAllowance = z.output<typeof teamBillingAllowance>;

/** The ceiling when `BILLING_SERVING_CEILING_USD` is unset. */
export const SERVING_CEILING_USD_DEFAULT = '50';
/** The share of the ceiling past which the owners are warned. */
export const SERVING_CEILING_WARN_SHARE = '0.8';
/** At most one check per payer in this window. */
export const SERVING_CHECK_INTERVAL_MS = 15 * 60_000;
/**
 * The most tenants the cost rollup's hook visits for one recorded day: each is a claim, and for a payer
 * not checked lately its card and its month. The pass records at most `COST_ROLLUP_DAYS_PER_PASS` days.
 */
export const SERVING_DAY_TENANTS_MAX = 100;
/** How long the cost rollup's hook may spend on one recorded day, inside the scheduled pass. */
export const SERVING_DAY_BUDGET_MS = 10_000;

/** What a team's owners are told, and why. */
export interface ServingNotice {
  payer: TenantId;
  kind: 'warn' | 'stop';
  month: string;
  /** The month's usage at the platform's price, at least this much while the month is not whole. */
  usedUsd: string;
  ceilingUsd: string;
  /** When serving resumes on its own: the next month's first instant. Set on a stop only. */
  heldUntil: string | null;
}

export interface ServingCeilingOptions {
  /** The ceiling in USD, a decimal string. */
  ceilingUsd: string;
  /** The payer's month against its allowance, or null when this plane cannot read it. */
  readAllowance(admin: HostAdmin, actor: PlatformActorId, payer: TenantId, window: AllowanceWindow, now: Date): Promise<TeamBillingAllowance | null>;
  /** Tells the payer's owners. A notice that fails is logged and not sent again this month. */
  notify?(notice: ServingNotice): Promise<void>;
  /** Defaults to `SERVING_CHECK_INTERVAL_MS`; a test passes less. */
  intervalMs?: number;
  /** The cost rollup hook's bounds per recorded day; default `SERVING_DAY_TENANTS_MAX` and `SERVING_DAY_BUDGET_MS`. */
  day?: { tenants?: number; budgetMs?: number };
}

export type ServingCheckOutcome =
  /** The host keeps no ceiling state. */
  | 'unsupported'
  /** This payer was checked within the interval. */
  | 'throttled'
  /** The payer holds a card: no ceiling (any hold it had is released). */
  | 'card'
  /** Staff released the hold this month. */
  | 'cleared'
  /** The month could not be read. */
  | 'unread'
  | 'under'
  | 'warned'
  | 'held';

const monthStartAfter = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1)).toISOString();
};

/** Whether `grants` hold a card at `at`: a `payment-method` grant that has not expired. */
export const holdsCard = (grants: readonly { entitlementKey: string; expiresAt?: string | null }[], at: string): boolean =>
  grants.some((g) => g.entitlementKey === PAYMENT_METHOD_ENTITLEMENT && (g.expiresAt == null || g.expiresAt > at));

/** The notice values `serving_notice` holds for `month`. */
export const servingNoticeFor = (month: string, kind: 'warn' | 'stop' | 'cleared'): string => `${month}:${kind}`;

/**
 * Run the check for the payer of `tenantId`, as of `now`. Throws what the host throws; the callers
 * that hang off a usage write go through `servingCeilingCheck`, which never does.
 */
export async function checkServingCeiling(
  options: ServingCeilingOptions,
  admin: HostAdmin,
  actor: PlatformActorId,
  tenantId: TenantId,
  now: Date,
): Promise<{ outcome: ServingCheckOutcome; payer?: TenantId }> {
  if (!admin.claimServingCheck || !admin.recordServingNotice || !admin.setServingHold) return { outcome: 'unsupported' };
  const at = now.toISOString();
  const notBefore = new Date(now.getTime() - (options.intervalMs ?? SERVING_CHECK_INTERVAL_MS)).toISOString();
  const claim = await admin.claimServingCheck(actor, tenantId, at, notBefore);
  if (!claim) return { outcome: 'throttled' };
  const { payer } = claim;
  if (holdsCard(await admin.listEntitlements(actor, payer), at)) {
    if (claim.heldUntil !== null && claim.heldUntil > at) await admin.setServingHold(actor, payer, null);
    return { outcome: 'card', payer };
  }
  const window = allowanceWindow(at.slice(0, 7), now);
  if (typeof window === 'string') return { outcome: 'unread', payer };
  if (claim.notice === servingNoticeFor(window.month, 'cleared')) return { outcome: 'cleared', payer };
  const allowance = await options.readAllowance(admin, actor, payer, window, now);
  if (!allowance) return { outcome: 'unread', payer };
  const used = allowance.usedUsd;
  const tell = async (kind: 'warn' | 'stop', heldUntil: string | null): Promise<void> => {
    if (!(await admin.recordServingNotice!(actor, payer, servingNoticeFor(window.month, kind)))) return;
    if (!options.notify) {
      // No sender bound (the dashboard's `BillingNotices`): the notice is recorded, and goes nowhere.
      console.log(JSON.stringify({ event: 'serving-ceiling.notice-unsent', payer, kind, month: window.month, reason: 'no notice sender is bound' }));
      return;
    }
    try {
      await options.notify({ payer, kind, month: window.month, usedUsd: used, ceilingUsd: options.ceilingUsd, heldUntil });
    } catch (e) {
      console.warn(JSON.stringify({ event: 'serving-ceiling.notify-failed', payer, kind, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  if (compareDecimal(used, options.ceilingUsd) >= 0) {
    const until = monthStartAfter(window.month);
    if (claim.heldUntil !== until) await admin.setServingHold(actor, payer, until);
    await tell('stop', until);
    return { outcome: 'held', payer };
  }
  if (compareDecimal(used, mulDecimal(options.ceilingUsd, SERVING_CEILING_WARN_SHARE)) >= 0) {
    if (claim.notice !== servingNoticeFor(window.month, 'stop')) await tell('warn', null);
    return { outcome: 'warned', payer };
  }
  return { outcome: 'under', payer };
}

/** The check as a usage write calls it: never throws, and says in one line what it did. */
export interface ServingCeilingCheck {
  /** After a usage write for `tenantId`. */
  afterUsage(admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId): Promise<void>;
  /**
   * After the cost rollup recorded `day`: the tenants with usage on it, each one's payer checked once,
   * as many as the day's bounds allow (`ServingCeilingOptions.day`), starting where the day puts it.
   */
  afterCostDay(admin: HostAdmin, actor: PlatformActorId, day: string): Promise<void>;
}

export function servingCeilingCheck(options: ServingCeilingOptions, clock: () => Date = () => new Date()): ServingCeilingCheck {
  const afterUsage = async (admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId): Promise<void> => {
    try {
      const { outcome, payer } = await checkServingCeiling(options, admin, actor, tenantId, clock());
      if (outcome === 'warned' || outcome === 'held') console.log(JSON.stringify({ event: 'serving-ceiling.checked', payer, outcome }));
    } catch (e) {
      console.warn(JSON.stringify({ event: 'serving-ceiling.check-failed', tenantId, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  return {
    afterUsage,
    afterCostDay: async (admin, actor, day) => {
      if (!admin.sumCostDays) return;
      let tenants: TenantId[];
      try {
        const { totals } = await admin.sumCostDays(actor, { since: day, until: day });
        tenants = [...new Set(totals.flatMap((t) => (t.tenantId ? [t.tenantId as TenantId] : [])))];
      } catch (e) {
        console.warn(JSON.stringify({ event: 'serving-ceiling.day-read-failed', day, error: e instanceof Error ? e.message : String(e) }));
        return;
      }
      // Bounded, since it runs inside the scheduled pass: at most `cap` tenants in `budgetMs`. The start
      // moves by `cap` a day, so on a fleet larger than one walk each day takes the next slice. One payer's
      // tenants after the first are throttled by the claim, so a team is read once.
      tenants.sort();
      const cap = Math.min(options.day?.tenants ?? SERVING_DAY_TENANTS_MAX, tenants.length);
      const budgetMs = options.day?.budgetMs ?? SERVING_DAY_BUDGET_MS;
      const dayNumber = Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
      const start = tenants.length > cap ? (dayNumber * cap) % tenants.length : 0;
      const began = clock().getTime();
      let visited = 0;
      while (visited < cap && clock().getTime() - began < budgetMs) {
        await afterUsage(admin, actor, tenants[(start + visited) % tenants.length]!);
        visited += 1;
      }
      if (visited < tenants.length) {
        console.log(JSON.stringify({ event: 'serving-ceiling.day-bounded', day, visited, left: tenants.length - visited }));
      }
    },
  };
}

/**
 * A card on file ends the team's serving hold at once, when the card is the payer's own: a card
 * granted to a managed tenant does not release the team its manager pays for, since the check judges
 * the payer's card. A hold already lapsed is left as it is.
 */
export async function releaseServingHoldOnCard(admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId, now: Date = new Date()): Promise<void> {
  if (!admin.setServingHold || !admin.servingHoldOf) return;
  const tenant = await admin.getTenant(actor, tenantId);
  if (!tenant || tenant.provisionedByTenant) return;
  const until = await admin.servingHoldOf(actor, tenantId);
  if (until !== null && until > now.toISOString()) await admin.setServingHold(actor, tenantId, null);
}
