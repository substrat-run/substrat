/**
 * Whether the platform bills a payer, as one rule every judge asks (D-88, #3186).
 *
 * A payer is the root of a tenant's provisioning chain (D-80, the kernel's `payerOf`). Its standing is
 * read off its entitlement grants, the control plane's own:
 *
 * - `not-billable`: staff marked it (`NOT_BILLABLE_ENTITLEMENT`). It is never refused a change, never
 *   held or paused, never asked for a card and never charged, card or no card.
 * - `card`: a `payment-method` grant that has not expired. Not refused, held or paused. The billing
 *   app's grant never ends (`until: null`) and is charged for its month past the allowance; one with an
 *   end date is an older staff exemption with no card behind it, and is not charged.
 * - `none`: billed, with no card: the gate, the ceiling and the pause apply.
 * - `unreadable`: the grants could not be read. Every judge reads it as never charge and never refuse.
 *
 * **A mark covers whole UTC months.** It covers a month when it was held at any instant from that
 * month's first instant to now, so the month it is set in is not billed from its first day, and the
 * month it ends in (an end date, or staff removing it) is not billed to its last. Removing a mark ends
 * it rather than deleting it, so the grant row stays to say so (`NOT_BILLABLE_ENTITLEMENT`'s route).
 * A month charged after it ended is judged at the charge's instant, so a team marked before its last
 * month is charged is not charged for that month either.
 */
import { NOT_BILLABLE_ENTITLEMENT, PAYMENT_METHOD_ENTITLEMENT } from './entitlement-namespace.js';

/** The longest reason a mark carries. */
export const NOT_BILLABLE_REASON_MAX = 500;

/** The grant fields the standing reads; `EntitlementGrant` has them all. */
export interface StandingGrant {
  entitlementKey: string;
  expiresAt?: string | null;
}

/**
 * What a judge knows of a payer's mark: only when it ends and whether it is held. The grant carries
 * nothing else (its `plan` is null), because every grant is copied into the team's scopes.
 */
export interface NotBillableSpan {
  /** When it ends (or ended); null while open-ended. */
  until: string | null;
  /** Whether it is held now. An ended mark still covers the month it ended in. */
  live: boolean;
}

/**
 * Staff's record of a mark, for staff only: the span, plus why it was set, who set it and when, and who
 * ended it and when. Read from the admin log's rows for the key (`notBillableMarkOf`), never from the grant.
 */
export interface NotBillableMark extends NotBillableSpan {
  reason: string | null;
  setBy: string | null;
  setAt: string | null;
  endedBy: string | null;
  endedAt: string | null;
}

/** `PUT /tenants/:tenantId/billing/not-billable`: why, and an optional end instant. */
export interface NotBillableInput {
  reason: string;
  until?: string | null;
}

/** What the mark routes answer: the tenant's mark covering this month, or null. */
export interface NotBillableReading {
  tenantId: string;
  mark: NotBillableMark | null;
}

export type PayerStanding =
  | { kind: 'not-billable'; span: NotBillableSpan; card: boolean }
  | { kind: 'card'; until: string | null }
  | { kind: 'none' }
  | { kind: 'unreadable'; error: string };

/** The first instant of the UTC month `YYYY-MM`. */
const monthStart = (month: string): string => `${month}-01T00:00:00.000Z`;

/** The payer's mark when one covers `month` (default: `at`'s), else null. */
export function notBillableSpanOf(grants: readonly StandingGrant[], at: string, month: string = at.slice(0, 7)): NotBillableSpan | null {
  const grant = grants.find((g) => g.entitlementKey === NOT_BILLABLE_ENTITLEMENT);
  if (!grant) return null;
  const until = grant.expiresAt ?? null;
  if (until !== null && until <= monthStart(month)) return null;
  return { until, live: until === null || until > at };
}

/** One admin-log row of a grant of the key, oldest first: who, when, and its `after`. */
export interface MarkLogRow {
  actor: string;
  at: string;
  after: unknown;
}

/**
 * Staff's record of `span` from the key's admin-log rows, oldest first. A row with a note set the mark
 * (the note is its reason); a later row without one ended it. Ending never touches who set it.
 */
export function notBillableMarkOf(span: NotBillableSpan, rows: readonly MarkLogRow[]): NotBillableMark {
  const mark: NotBillableMark = { ...span, reason: null, setBy: null, setAt: null, endedBy: null, endedAt: null };
  for (const row of rows) {
    const after = row.after as { entitlementKey?: unknown; note?: unknown } | null;
    if (after?.entitlementKey !== NOT_BILLABLE_ENTITLEMENT) continue;
    if (typeof after.note === 'string') Object.assign(mark, { reason: after.note, setBy: row.actor, setAt: row.at, endedBy: null, endedAt: null });
    else Object.assign(mark, { endedBy: row.actor, endedAt: row.at });
  }
  return mark;
}

/**
 * The payer's standing at `at`, from its grants. `month` is the month judged (default: `at`'s), which
 * the overage charge sets to the closed month it charges.
 */
export function payerStandingOf(grants: readonly StandingGrant[], at: string, month?: string): Exclude<PayerStanding, { kind: 'unreadable' }> {
  const card = grants.find((g) => g.entitlementKey === PAYMENT_METHOD_ENTITLEMENT && (g.expiresAt == null || g.expiresAt > at));
  const span = notBillableSpanOf(grants, at, month);
  if (span) return { kind: 'not-billable', span, card: card !== undefined };
  return card ? { kind: 'card', until: card.expiresAt ?? null } : { kind: 'none' };
}

/**
 * The payer's standing from a read of its grants that may fail. The one door every judge goes through
 * (`packages/contracts/test/payer-judges.test.ts` lists them): a failed read is `unreadable`, never a
 * throw, so no judge can turn it into a refusal or a charge by accident.
 */
export async function readPayerStanding(
  readGrants: () => Promise<readonly StandingGrant[]>,
  at: string,
  month?: string,
): Promise<PayerStanding> {
  try {
    return payerStandingOf(await readGrants(), at, month);
  } catch (e) {
    return { kind: 'unreadable', error: e instanceof Error ? e.message : String(e) };
  }
}

/** Whether a judge may refuse, hold or pause this payer: only a billed payer with no card. */
export const payerMayBeStopped = (standing: PayerStanding): boolean => standing.kind === 'none';

/**
 * Whether the overage charge may charge this payer: only a billed payer with a card the billing app
 * reported, never one staff exempted with an end date.
 */
export const payerMayBeCharged = (standing: PayerStanding): boolean => standing.kind === 'card' && standing.until === null;

/**
 * Whether the payer holds a card (or staff's older exemption). A mark is not a card: what a card unlocks
 * beyond the payer's own standing, such as a second team, a mark does not.
 */
export const payerHoldsCard = (standing: PayerStanding): boolean =>
  standing.kind === 'card' || (standing.kind === 'not-billable' && standing.card);
