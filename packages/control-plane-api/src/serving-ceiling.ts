/**
 * D-88's serving ceiling (amended 2026-12-09, #3186): a team with no card on file stops serving once
 * its month reaches the ceiling (50 USD by default), until a card is added or the month turns.
 *
 * The check is event-driven, never an unbounded walk over teams (K-69): it runs for a team when that
 * team's usage is written (each model-usage line, and the cost rollup recording a day the team has
 * usage on), at most once per 15 minutes per team (`HostAdmin.claimServingCheck`). The cost rollup's
 * hook runs inside the scheduled pass, so it is a BOUNDED walk over the payers with cost on the day it
 * recorded: at most `SERVING_DAY_PAYERS_MAX` of them in `SERVING_DAY_BUDGET_MS`, the biggest spenders
 * that day first, with every fifth visit (the first included) the payer checked longest ago
 * (`servingWalkOrder`), so the payers a day's lag lets go furthest are not the ones the bounds leave out,
 * and every payer is still reached in a bounded number of days. A team it leaves out is also checked at
 * its next model-usage write.
 * It acts on the PAYER,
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
 *
 * D-88's hard cap at the free allowance (2026-12-21), the same check behind its own switch
 * (`pauseAtAllowance`): at the allowance a payer with no card has its background work paused until the
 * next month's first instant (`setBackgroundPause`, on every tenant it pays for), and its owners are
 * told once (`'pause'`). Its apps keep serving reads and nothing is deleted. The pause's notice is not
 * kept in `serving_notice`, which holds one value a month: a pause recorded there would overwrite a
 * warning or a stop, and the next check would send that one again. The pause's own lapse instant
 * names its month instead, so the check tells the owners when it writes it: the claim lets one check
 * at a time run for a payer, so a month's pause is told once each time it is set (one a card lifted
 * and the month reached again is told again). A card lifts it, as it lifts the hold, and so does a
 * staff clear, whose `cleared` keeps the check from pausing the team again that month.
 */
import {
  addDecimal,
  COST_DIMENSION_BILLED,
  compareDecimal,
  listCostOf,
  mulDecimal,
  platformQuantityOf,
  readPayerStanding,
  UNBILLED_ATTRIBUTIONS,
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
 * The most payers the cost rollup's hook checks for one recorded day: each is a claim, its card and its
 * month. The pass records at most `COST_ROLLUP_DAYS_PER_PASS` days.
 */
export const SERVING_DAY_PAYERS_MAX = 100;
/** How long the cost rollup's hook may spend on one recorded day, inside the scheduled pass. */
export const SERVING_DAY_BUDGET_MS = 10_000;
/**
 * The day's walk visits the payers by the day's cost, largest first, except every this-many-th visit, the
 * first included, which takes the payer checked longest ago (`servingWalkOrder`).
 */
export const SERVING_WALK_OLDEST_EVERY = 5;

/**
 * The order the cost rollup's hook visits a recorded day's payers in. `due` is every due payer with one of
 * its tenants, in `servingPayersDueOf`'s order (the longest unchecked first); `costOf` is a tenant's cost
 * that day at list price.
 *
 * Visits 1, 1 + n, 1 + 2n, … (n = `SERVING_WALK_OLDEST_EVERY`) take the payer checked longest ago that is not
 * yet in the order; every other visit takes the payer whose tenants cost the most that day (ties: the longest
 * unchecked). So the payers spending fastest, the ones a day's lag lets go furthest past their ceiling, come
 * before the walk's bounds cut it short, and a payer that spends little is not left out for ever.
 *
 * The longest a payer can wait: the walk makes at least one visit whenever it has a payer and a time budget
 * above zero (a visit, once begun, is finished), and that visit is
 * the payer checked longest ago, which the check then moves to the back. So a payer with cost on a recorded
 * day is reached within as many recorded days as there are due payers ahead of it in the oldest-first order,
 * and within ⌈ahead ÷ (visits ÷ n)⌉ days when the bounds allow `visits` a day (100 visits, n = 5: 20 of the
 * oldest a day). Its next model-usage write checks it sooner.
 */
export function servingWalkOrder(due: readonly { tenantId: string; payer: TenantId }[], costOf: (tenantId: string) => string): TenantId[] {
  const oldest: TenantId[] = [];
  const cost = new Map<TenantId, string>();
  for (const { tenantId, payer } of due) {
    if (!cost.has(payer)) oldest.push(payer);
    cost.set(payer, addDecimal(cost.get(payer) ?? '0', costOf(tenantId)));
  }
  // A stable sort: payers of equal cost keep the oldest-first order.
  const biggest = [...oldest].sort((a, b) => compareDecimal(cost.get(b)!, cost.get(a)!));
  const order: TenantId[] = [];
  const taken = new Set<TenantId>();
  const next = (from: TenantId[], at: { i: number }): void => {
    while (at.i < from.length && taken.has(from[at.i]!)) at.i += 1;
    if (at.i < from.length) {
      taken.add(from[at.i]!);
      order.push(from[at.i]!);
    }
  };
  const [o, b] = [{ i: 0 }, { i: 0 }];
  // Both lists hold every payer, so each step adds one.
  while (order.length < oldest.length) {
    if (order.length % SERVING_WALK_OLDEST_EVERY === 0) next(oldest, o);
    else next(biggest, b);
  }
  return order;
}

/** A tenant's cost on the day of `totals` at list price, USD: the billed dimensions only, as a sum of decimals. */
function dayCostByTenant(totals: readonly { tenantId: string | null; attribution: string; dimension: string; quantity: string }[], day: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of totals) {
    if (!t.tenantId || UNBILLED_ATTRIBUTIONS.has(t.attribution as never)) continue;
    const billed = COST_DIMENSION_BILLED[t.dimension as keyof typeof COST_DIMENSION_BILLED];
    const usd = billed && typeof t.quantity === 'string' ? listCostOf(billed, platformQuantityOf(t.dimension as never, t.quantity), day) : null;
    out.set(t.tenantId, addDecimal(out.get(t.tenantId) ?? '0', usd ?? '0'));
  }
  return out;
}

/** What a team's owners are told, and why. */
export interface ServingNotice {
  payer: TenantId;
  /** A warning at 80% of the ceiling, the stop at it, or the pause at the free allowance. */
  kind: 'warn' | 'stop' | 'pause';
  month: string;
  /** The month's usage at the platform's price, at least this much while the month is not whole. */
  usedUsd: string;
  ceilingUsd: string;
  /** The month's free allowance. Set on a pause only. */
  allowanceUsd?: string;
  /**
   * When the stop or the pause lapses on its own: the next month's first instant. Null on a warning.
   */
  heldUntil: string | null;
}

export interface ServingCeilingOptions {
  /** The ceiling in USD, a decimal string. */
  ceilingUsd: string;
  /** Whether the check warns and holds at the ceiling. Default true; false while only the pause is switched on. */
  holdAtCeiling?: boolean;
  /** Whether the check pauses a payer's background work at its free allowance. Default false. */
  pauseAtAllowance?: boolean;
  /** The payer's month against its allowance, or null when this plane cannot read it. */
  readAllowance(admin: HostAdmin, actor: PlatformActorId, payer: TenantId, window: AllowanceWindow, now: Date): Promise<TeamBillingAllowance | null>;
  /** Tells the payer's owners. A notice that fails is logged and not sent again this month. */
  notify?(notice: ServingNotice): Promise<void>;
  /** Defaults to `SERVING_CHECK_INTERVAL_MS`; a test passes less. */
  intervalMs?: number;
  /** The cost rollup hook's bounds per recorded day; default `SERVING_DAY_PAYERS_MAX` and `SERVING_DAY_BUDGET_MS`. */
  day?: { payers?: number; budgetMs?: number };
}

export type ServingCheckOutcome =
  /** The host keeps no ceiling state. */
  | 'unsupported'
  /** This payer was checked within the interval. */
  | 'throttled'
  /** The payer holds a card: no ceiling (any hold it had is released). */
  | 'card'
  /** Staff marked the payer not billable: no ceiling and no pause (any it had are released). */
  | 'not-billable'
  /** Staff released the hold this month. */
  | 'cleared'
  /** The month, or whether the payer is billed, could not be read: nothing is held or paused. */
  | 'unread'
  | 'under'
  | 'warned'
  /** At the allowance: the payer's background work is paused (and it is under the ceiling). */
  | 'paused'
  | 'held';

const monthStartAfter = (month: string): string => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1)).toISOString();
};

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
  const holds = options.holdAtCeiling !== false;
  const pauses = options.pauseAtAllowance === true && admin.setBackgroundPause !== undefined;
  if (!holds && !pauses) return { outcome: 'unsupported' };
  const at = now.toISOString();
  const notBefore = new Date(now.getTime() - (options.intervalMs ?? SERVING_CHECK_INTERVAL_MS)).toISOString();
  const claim = await admin.claimServingCheck(actor, tenantId, at, notBefore);
  if (!claim) return { outcome: 'throttled' };
  const { payer } = claim;
  const pausedUntil = claim.pausedUntil ?? null;
  // The one rule every judge asks (`readPayerStanding`): a payer marked not billable or holding a card
  // is never held or paused, and one whose standing cannot be read is left as it is.
  const standing = await readPayerStanding(() => admin.listEntitlements(actor, payer), at);
  if (standing.kind === 'unreadable') return { outcome: 'unread', payer };
  if (standing.kind === 'card' || standing.kind === 'not-billable') {
    // Asked of the whole family, not only when the payer's own row is held: a write that failed on a managed
    // tenant after the payer's row was cleared is retried here. Each setter writes and audits nothing when
    // every row already matches, so a clear family costs one directory call per check.
    await admin.setServingHold(actor, payer, null);
    // Whether or not the pause is switched on now: a pause set before it was switched off still ends.
    if (admin.setBackgroundPause) await admin.setBackgroundPause(actor, payer, null);
    return { outcome: standing.kind, payer };
  }
  const window = allowanceWindow(at.slice(0, 7), now);
  if (typeof window === 'string') return { outcome: 'unread', payer };
  if (claim.notice === servingNoticeFor(window.month, 'cleared')) return { outcome: 'cleared', payer };
  const allowance = await options.readAllowance(admin, actor, payer, window, now);
  if (!allowance) return { outcome: 'unread', payer };
  const used = allowance.usedUsd;
  const send = async (notice: ServingNotice): Promise<void> => {
    const { kind } = notice;
    if (!options.notify) {
      // No sender bound (the dashboard's `BillingNotices`): the notice is recorded, and goes nowhere.
      console.log(JSON.stringify({ event: 'serving-ceiling.notice-unsent', payer, kind, month: window.month, reason: 'no notice sender is bound' }));
      return;
    }
    try {
      await options.notify(notice);
    } catch (e) {
      console.warn(JSON.stringify({ event: 'serving-ceiling.notify-failed', payer, kind, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  const tell = async (kind: 'warn' | 'stop', heldUntil: string | null): Promise<void> => {
    if (!(await admin.recordServingNotice!(actor, payer, servingNoticeFor(window.month, kind)))) return;
    await send({ payer, kind, month: window.month, usedUsd: used, ceilingUsd: options.ceilingUsd, heldUntil });
  };
  // The pause first: it is reached first (the allowance is below the ceiling), and a hold below does
  // not lift it. Never early: `used` is a lower bound.
  let paused = false;
  if (pauses && allowance.allowanceUsd !== null && compareDecimal(used, allowance.allowanceUsd) >= 0) {
    const until = monthStartAfter(window.month);
    if (pausedUntil !== until) {
      await admin.setBackgroundPause!(actor, payer, until);
      await send({ payer, kind: 'pause', month: window.month, usedUsd: used, ceilingUsd: options.ceilingUsd, allowanceUsd: allowance.allowanceUsd, heldUntil: until });
    }
    paused = true;
  }
  if (!holds) return { outcome: paused ? 'paused' : 'under', payer };
  if (compareDecimal(used, options.ceilingUsd) >= 0) {
    const until = monthStartAfter(window.month);
    if (claim.heldUntil !== until) await admin.setServingHold(actor, payer, until);
    await tell('stop', until);
    return { outcome: 'held', payer };
  }
  if (compareDecimal(used, mulDecimal(options.ceilingUsd, SERVING_CEILING_WARN_SHARE)) >= 0) {
    if (claim.notice !== servingNoticeFor(window.month, 'stop')) await tell('warn', null);
    return { outcome: paused ? 'paused' : 'warned', payer };
  }
  return { outcome: paused ? 'paused' : 'under', payer };
}

/** The check as a usage write calls it: never throws, and says in one line what it did. */
export interface ServingCeilingCheck {
  /** After a usage write for `tenantId`. */
  afterUsage(admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId): Promise<void>;
  /**
   * After the cost rollup recorded `day`: the payers with usage on it, in `servingWalkOrder`, as
   * many as the day's bounds allow (`ServingCeilingOptions.day`).
   */
  afterCostDay(admin: HostAdmin, actor: PlatformActorId, day: string): Promise<void>;
}

/**
 * The day's payers in `servingWalkOrder`: the day's cost decides the order, so the payers spending fastest are
 * not the ones the bounds leave out. Should that order fail (a cost row it cannot price, or a directory still on
 * code without `servingPayersDueOf` while a deploy rolls out), the walk runs in `servingPayersDue`'s order, as it
 * did before, rather than skipping the day.
 */
async function walkOrderOf(
  admin: HostAdmin, actor: PlatformActorId, tenants: TenantId[], notBefore: string,
  totals: readonly { tenantId: string | null; attribution: string; dimension: string; quantity: string }[], day: string,
): Promise<TenantId[]> {
  if (admin.servingPayersDueOf) {
    try {
      const costs = dayCostByTenant(totals, day);
      return servingWalkOrder(await admin.servingPayersDueOf(actor, tenants, notBefore), (t) => costs.get(t) ?? '0');
    } catch (e) {
      console.warn(JSON.stringify({ event: 'serving-ceiling.walk-order-failed', day, error: e instanceof Error ? e.message : String(e) }));
    }
  }
  return admin.servingPayersDue!(actor, tenants, notBefore);
}

export function servingCeilingCheck(options: ServingCeilingOptions, clock: () => Date = () => new Date()): ServingCeilingCheck {
  const afterUsage = async (admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId): Promise<void> => {
    try {
      const { outcome, payer } = await checkServingCeiling(options, admin, actor, tenantId, clock());
      if (outcome === 'warned' || outcome === 'held' || outcome === 'paused') console.log(JSON.stringify({ event: 'serving-ceiling.checked', payer, outcome }));
    } catch (e) {
      console.warn(JSON.stringify({ event: 'serving-ceiling.check-failed', tenantId, error: e instanceof Error ? e.message : String(e) }));
    }
  };
  return {
    afterUsage,
    afterCostDay: async (admin, actor, day) => {
      if (!admin.sumCostDays || !admin.servingPayersDue) return;
      let payers: TenantId[];
      try {
        const { totals } = await admin.sumCostDays(actor, { since: day, until: day });
        // Only a tenant the day bills is a payer to check: a cost attributed to a tenant without
        // billing it (`UNBILLED_ATTRIBUTIONS`, its directory object, an installation's sweeper) is in
        // no month the check reads, and would take the walk's places from payers that are.
        const tenants = [...new Set(totals.flatMap((t) => (t.tenantId && !UNBILLED_ATTRIBUTIONS.has(t.attribution) ? [t.tenantId as TenantId] : [])))];
        const notBefore = new Date(clock().getTime() - (options.intervalMs ?? SERVING_CHECK_INTERVAL_MS)).toISOString();
        payers = await walkOrderOf(admin, actor, tenants, notBefore, totals, day);
      } catch (e) {
        console.warn(JSON.stringify({ event: 'serving-ceiling.day-read-failed', day, error: e instanceof Error ? e.message : String(e) }));
        return;
      }
      // Bounded, since it runs inside the scheduled pass. Each visit stamps its payer as checked, which
      // moves it to the back of the next walk's order, so what either bound leaves out comes first then.
      const cap = Math.min(options.day?.payers ?? SERVING_DAY_PAYERS_MAX, payers.length);
      const budgetMs = options.day?.budgetMs ?? SERVING_DAY_BUDGET_MS;
      const began = clock().getTime();
      let visited = 0;
      while (visited < cap && clock().getTime() - began < budgetMs) {
        await afterUsage(admin, actor, payers[visited]!);
        visited += 1;
      }
      if (visited < payers.length) {
        console.log(JSON.stringify({ event: 'serving-ceiling.day-bounded', day, visited, left: payers.length - visited }));
      }
    },
  };
}

/**
 * A card on file, or staff marking the team not billable, ends the team's serving hold and its
 * background pause at once, when the team is the payer: a card granted to a managed tenant does not
 * release the team its manager pays for, since the check judges the payer's card. A hold or a pause
 * already lapsed is cleared with the rest; it held nothing.
 *
 * It asks the one rule the check asks (`readPayerStanding`) first, and releases only what the check would:
 * a card that has not expired, or a mark. A grant that ended before it was written (a staff PUT with an
 * `expiresAt` already past), or grants that cannot be read, leave the hold and the pause as they are.
 */
export async function releaseServingHoldOnCard(admin: HostAdmin, actor: PlatformActorId, tenantId: TenantId): Promise<void> {
  const hold = admin.setServingHold;
  const pause = admin.setBackgroundPause;
  if (!hold && !pause) return;
  const tenant = await admin.getTenant(actor, tenantId);
  if (!tenant || tenant.provisionedByTenant) return;
  const standing = await readPayerStanding(() => admin.listEntitlements(actor, tenantId), new Date().toISOString());
  if (standing.kind !== 'card' && standing.kind !== 'not-billable') return;
  // The whole family, whatever the payer's own row says: a write that failed on a managed tenant after the
  // payer's row was cleared is retried by the next grant. A setter writes and audits nothing when every row
  // already matches.
  if (hold) await admin.setServingHold!(actor, tenantId, null);
  if (pause) await admin.setBackgroundPause!(actor, tenantId, null);
}
