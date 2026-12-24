/**
 * A team's free allowance (D-88, #3186): 5 USD of usage per calendar month, in UTC, priced as #3316
 * prices it — Cloudflare's dated list rates and the model rate card, times the markup schedule.
 *
 * - **Dated, never edited.** A change is a new entry with the month it takes effect, so a past
 *   month keeps the allowance it was measured against (`TEAM_ALLOWANCES`).
 * - **Usage is what the platform already prices.** The month's platform usage (the cost rollup,
 *   router requests and stored bytes, `tenantPlatformUsage`) plus its platform-provided model calls
 *   (the model ledger), each at the markup in force on its own day. Build time is in the first as the
 *   container time it ran on, so it is not counted again; zero-rated calls (a code review in preview)
 *   count at nothing.
 * - **A lower bound.** The cost rollup reads a UTC day only after it has closed, so today's platform
 *   usage is never in the figure, and a closed day it has not read yet counts nothing.
 *
 * - **A team pays for its managed tenants (D-80).** A tenant a team provisioned has no allowance of its
 *   own: its month counts in its manager's team's `usedUsd`, against that team's one allowance, and
 *   its own read names the team it is billed through.
 *
 * Every figure is a decimal string computed with the contracts helpers, never a float.
 */
import { z } from 'zod';
import { costQuantity, utcDay } from './control-plane.js';
import { instant, slug, tenantId } from './ids.js';
import { platformPrices, platformUsageState } from './platform-usage.js';

/** A calendar month in UTC, `YYYY-MM`. */
export const utcMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'a UTC month, YYYY-MM');

/**
 * The free allowance per team, by the first month it applies to. The owner's decision of 2026-12-09
 * (D-88): 5 USD a month. Before the first entry no allowance is defined.
 */
export const TEAM_ALLOWANCES: readonly { effectiveFrom: string; usd: string }[] = [{ effectiveFrom: '2026-12', usd: '5' }];

/** The allowance in force for `month`, USD, or null before the first entry. */
export function teamAllowanceFor(month: string): string | null {
  let found: { effectiveFrom: string; usd: string } | null = null;
  for (const entry of TEAM_ALLOWANCES) {
    if (entry.effectiveFrom <= month && (found === null || entry.effectiveFrom >= found.effectiveFrom)) found = entry;
  }
  return found?.usd ?? null;
}

const usd = costQuantity;

/**
 * `GET /tenants/:tenantId/billing/allowance` (D-88): what a team has used of its monthly allowance,
 * at the platform's price. Price only, like platform usage: no cost and no markup.
 */
export const teamBillingAllowance = z.object({
  month: utcMonth,
  readAt: instant,
  /** The month's allowance; null for a month before allowances began. */
  allowanceUsd: usd.nullable(),
  /** Platform usage plus model calls, at the platform's price. */
  usedUsd: usd,
  /** What is left of the allowance, never below 0; null with no allowance. */
  remainingUsd: usd.nullable(),
  /** What is over the allowance, never below 0; null with no allowance. */
  overUsd: usd.nullable(),
  /**
   * The month is not fully counted: a closed day the cost rollup has not read, a capped source, or
   * the current month (today's platform usage is not read until it closes). Every figure is then a
   * lower bound.
   */
  lowerBound: z.boolean(),
  platform: z.object({
    usedUsd: usd,
    liveUsd: usd,
    previewUsd: usd,
    /** The month's closed UTC days so far, and how many of them the cost rollup has read. */
    closedDays: z.number().int().nonnegative(),
    readDays: z.number().int().nonnegative(),
    /** The latest closed day counted, or null when none is. */
    through: utcDay.nullable(),
    state: platformUsageState,
    /** The month's price per meter. */
    byDimension: platformPrices,
    truncated: z.boolean(),
  }),
  models: z.object({
    usedUsd: usd,
    calls: z.number().int().nonnegative(),
    /** Calls on a model the rate card does not price: counted at nothing, shown beside. */
    unpriced: z.number().int().nonnegative(),
    /** Calls priced at nothing for now (a code review in preview). */
    zeroRatedCalls: z.number().int().nonnegative(),
    /** The end of the window read: now for the current month, the month's end otherwise. */
    until: instant,
  }),
  /**
   * D-88's serving ceiling (amended 2026-12-09), present only while it is switched on and the read
   * is the current month: the ceiling, and the hold on the team's serving with when it lapses, or
   * null. A team with a card is never held, and reads `heldUntil: null`.
   */
  servingCeiling: z.object({ ceilingUsd: usd, heldUntil: instant.nullable() }).optional(),
  /**
   * D-88's hard cap at the free allowance (2026-12-21), present only while it is switched on and the
   * read is the current month: when the team's paused background work resumes on its own, or null
   * when it is not paused. Paused, its apps keep answering reads and nothing is deleted.
   */
  backgroundPause: z.object({ pausedUntil: instant.nullable() }).optional(),
  /**
   * Staff marked the team that pays (the team itself, or its manager, D-80) not billable for this month
   * (`NOT_BILLABLE_ENTITLEMENT`): it is not charged, refused, held or paused, and asked for no card.
   * `until` is when the mark ends, null while open-ended; why staff marked it is never answered here.
   * Absent for a billed team and from a plane that predates the mark.
   */
  notBilled: z.object({ until: instant.nullable() }).optional(),
  /**
   * D-80: the tenants this team provisioned, each one's month at the platform's price, already in
   * `usedUsd`. Amounts only: no app, model or scope. Absent from a plane that predates it, and from a
   * managed tenant's own read.
   */
  managed: z
    .object({
      usedUsd: usd,
      tenants: z.array(z.object({ id: tenantId, slug, name: z.string(), usedUsd: usd, lowerBound: z.boolean() })),
      /** More tenants than one read folds: `usedUsd` counts the first ones only, a lower bound. */
      truncated: z.boolean(),
    })
    .optional(),
  /**
   * D-80: set on a managed tenant's own read, the team that provisioned it and pays for its usage.
   * The tenant then has no allowance of its own: `allowanceUsd`, `remainingUsd` and `overUsd` are null.
   */
  billedThrough: tenantId.nullable().optional(),
});
export type TeamBillingAllowance = z.infer<typeof teamBillingAllowance>;
