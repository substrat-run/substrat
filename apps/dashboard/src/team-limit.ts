import { payerHoldsCard, readPayerStanding, type EntitlementGrant, type IdentityMembership, type PlatformActorId } from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { VERTICAL } from './provision.js';

/**
 * D-88's team limit (#3186): a person may create a team when they own none yet, or when a team
 * they own has a card on file. Owner decision of 2026-12-09: one card is enough for any number of
 * teams, and each new team still has its own free allowance and is refused changes past it until
 * it has a card of its own (the plane's gate, `billingGate`). Behind `BILLING_TEAM_LIMIT=on`.
 *
 * "Owns" is the team's roster: the login's member row says `owner`, which `dashboard/my-role`
 * answers. A team a manager provisioned (`provisionedByTenant`, D-80) is billed through its
 * manager and is not counted. A card is an unexpired `payment-method` grant on the team, the fact
 * the billing app records through `set-payment-standing`. A team staff marked not billable is not one:
 * the mark lifts that team's own gate, never the card a second team needs (D-88 amendment, proposed). That grant is on the CONTROL PLANE's
 * directory and is never copied to the dashboard's own, so it is read from the plane.
 *
 * A soft check, read when a team is created and held by no lock: two creations at the same moment
 * can both pass. Each such team is still held by its own allowance, so what slips through is a team,
 * never usage past 5 USD.
 */

/** The `reason` a refused team carries, the same one the plane's change gate refuses with. */
export const TEAM_LIMIT_REASON = 'payment_required';

export const TEAM_LIMIT_DETAIL =
  'You already own a team with no card on file. Add a card in Billing on a team you own to create another team; ' +
  'each team keeps its own free monthly allowance.';

/** Thrown by `createTeam`'s route; the worker's `onError` renders it as a 403 carrying `reason`. */
export class TeamLimitRefused extends Error {
  readonly reason = TEAM_LIMIT_REASON;
  constructor() {
    super(TEAM_LIMIT_DETAIL);
    this.name = 'TeamLimitRefused';
  }
}

/**
 * Whether this login may create another team: null to go ahead, or the refusal. `memberships` is
 * the login's directory answer (`loginMemberships`), and `grantsOf` one owned team's entitlements as
 * the control plane holds them. A failed read lets the team through: a person is never refused on a
 * fact the platform could not read.
 */
export async function teamLimitRefusal(
  host: ScopeHost,
  staff: PlatformActorId,
  memberships: readonly IdentityMembership[],
  grantsOf: (team: IdentityMembership) => Promise<readonly EntitlementGrant[]>,
  now: string,
): Promise<TeamLimitRefused | null> {
  try {
    const owned = (
      await Promise.all(
        memberships
          .filter((m) => m.tenant.status === 'active' && !m.tenant.provisionedByTenant)
          .map(async (m) => ((await ownsTeam(host, staff, m)) ? m : null)),
      )
    ).filter((m) => m !== null);
    if (owned.length === 0) return null;
    // The one rule every judge asks: an owned team with a card, or one whose standing cannot be read,
    // lets the login through. A mark alone does not.
    const standings = await Promise.all(owned.map((m) => readPayerStanding(() => grantsOf(m), now)));
    if (standings.some((s) => s.kind === 'unreadable' || payerHoldsCard(s))) return null;
    return new TeamLimitRefused();
  } catch (e) {
    console.warn(JSON.stringify({ event: 'team-limit.read-failed', error: e instanceof Error ? e.message : String(e) }));
    return null;
  }
}

async function ownsTeam(host: ScopeHost, staff: PlatformActorId, m: IdentityMembership): Promise<boolean> {
  const scopeId =
    m.scope?.vertical === VERTICAL
      ? m.scope.id
      : (await host.admin.listScopes(staff, { tenantId: m.tenant.id, vertical: VERTICAL }))[0]?.id;
  if (!scopeId) return false;
  const scope = await host.getScope(m.principal, m.tenant.id, scopeId);
  return (await scope.invoke<string | null>('dashboard/my-role', {})) === 'owner';
}
