import { isTenantRoleTuple, type ScopeSeatResult } from '@substrat-run/kernel';

/**
 * Step 3 of the dashboard directory's retirement (#1343, K-82): the one-time conversion that seats
 * every person's team role in the team's dashboard scope, so the scope can hold its roles itself.
 *
 * With `DASHBOARD_SCOPE_MEMBERSHIP` on, the dashboard scope declares its roles its own, and a role
 * a person holds at the TENANT node confers nothing there (K-82's read rule). Each person's role
 * therefore has to be in the scope before the switch goes on, or they lose the team. This walk
 * puts it there: for each tenant-node role a person holds, the same role at the scope node, unless
 * the scope already holds it. It never removes anything. The tenant-node row stays where it is, as
 * the rollback copy K-82 keeps in step from then on, so turning the switch off again leaves every
 * person where they were.
 *
 * Idempotent: a second run seats nothing, and says so. The owner runs it; nothing calls it on its
 * own. It runs once before the switch goes on and once more after, as the catch-up: an invite
 * accepted between a team's first pass and the switch wrote its role at the tenant node only, and
 * the second pass seats it. Once the switch is on the scope speaks for itself, so a pass never
 * seats a person whose latest scope membership record took their roles (a removal at the scope):
 * the tenant-node row it would read is the rollback copy, which may not have caught up yet. The
 * seat itself decides that (`HostAdmin.seatScopeRoleUnlessRemoved`), in the scope's own unit, so a
 * removal that commits between the pass's read and its seat is not undone; the read before it only
 * lets a dry run report the same person. With the switch off a removal records no such take, so
 * after a team's seats the pass reads the tenant node again and takes back each seat whose role
 * has gone since: a removal that took the tenant role between the pass's read and its seat. The
 * removal's executor reads the scope again after its own unit, so whichever of the two runs second
 * sees the other's write. `dryRun` writes nothing and answers the same table, so the before and after can be read
 * before anything moves. Role definitions, entitlements and every other tenant tuple (a grant of
 * one key, an org membership) are listed and left as they are.
 */

/** One team the walk may reach: its id, and whether it is active. */
export interface ConvertTeam {
  readonly id: string;
  readonly status: string;
}

/** A directory tuple as the dashboard's directory dumps it (`dumpTenantTuples`), tombstones included. */
export interface ConvertTuple {
  readonly subject: string;
  readonly relation: string;
  readonly object: string;
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
}

export interface ScopeMembershipConvertDeps {
  /** Whether the dashboard scope's roles are its own in this deployment (`DASHBOARD_SCOPE_MEMBERSHIP`). */
  readonly switchOn: boolean;
  readonly now: () => string;
  /** A page of teams, oldest id first, after `cursor`. */
  teams(page: { limit: number; cursor?: string }): Promise<readonly ConvertTeam[]>;
  /** The team's dashboard scope, or null when it has none. */
  dashboardScope(teamId: string): Promise<string | null>;
  /** Every tenant-node tuple the team's directory holds, tombstones included. */
  tenantTuples(teamId: string): Promise<readonly ConvertTuple[]>;
  /** The live scope-node roles the dashboard scope holds. */
  scopeRoles(teamId: string, scopeId: string): Promise<readonly { principal: string; roleKey: string }[]>;
  /** The team's role definitions, by key. */
  roleDefinitions(teamId: string): Promise<readonly string[]>;
  /** The team's live entitlements, by key. */
  entitlements(teamId: string): Promise<readonly string[]>;
  /**
   * The id of the scope's latest membership record for `principal` when that record took their
   * roles (a removal at the scope), or null: no record, or the latest one granted.
   */
  takenAt(teamId: string, scopeId: string, principal: string): Promise<string | null>;
  /**
   * Seat `roleKey` for `principal` at the scope node, unless their latest scope membership record
   * took their roles, judged in the scope's own unit with the write.
   */
  seat(teamId: string, scopeId: string, principal: string, roleKey: string): Promise<ScopeSeatResult>;
  /** Take back a seat this pass wrote at the scope node (see `convertTeam`'s re-read). */
  unseat(teamId: string, scopeId: string, principal: string, roleKey: string): Promise<void>;
}

/** A person's role, where it was before the walk and where it is after. */
export interface ConvertedRole {
  readonly principal: string;
  readonly roleKey: string;
  /**
   * Held at the tenant node. The walk removes nothing there, so before and after alike, except for
   * a role a removal took while the pass ran, whose seat the pass took back.
   */
  readonly tenantNode: boolean;
  readonly scopeBefore: boolean;
  readonly scopeAfter: boolean;
  /** Why a tenant-node role was not seated, when it was not. */
  readonly skipped?: string;
}

export interface ConvertedTeam {
  readonly teamId: string;
  readonly scopeId: string;
  /** Unchanged: still defined at the team's tenant node and projected into the scope. */
  readonly roleDefinitions: readonly string[];
  /** Unchanged: still the team's, projected into the scope. */
  readonly entitlements: readonly string[];
  /** Every live tenant-node tuple that is not a person's role, unchanged and still conferring. */
  readonly otherTenantTuples: readonly { subject: string; relation: string; object: string }[];
  /** Every person's role, at either node. */
  readonly roles: readonly ConvertedRole[];
  /** How many roles this run seated (or, in a dry run, would seat). */
  readonly seated: number;
}

export interface ScopeMembershipConvertAnswer {
  readonly dryRun: boolean;
  /** Whether the switch is on now. When it is, a person whose role is not yet in the scope has no role there. */
  readonly switchOn: boolean;
  readonly teams: readonly ConvertedTeam[];
  /** Teams not active (deleting, suspended…), which are left alone. */
  readonly inactive: number;
  /** Active teams with no dashboard scope, left alone. */
  readonly noScope: readonly string[];
  /** The teams the walk could not finish, each with the reason, to be run again. */
  readonly failed: readonly { teamId: string; detail: string }[];
  /** The cursor of the next page, or null when this page was the last. */
  readonly nextCursor: string | null;
}

/** A tuple that still confers: not tombstoned, and not expired at `now`. */
const live = (t: ConvertTuple, now: string): boolean => t.revoked_at === null && (t.expires_at === null || t.expires_at > now);

const key = (principal: string, roleKey: string): string => `${principal}\u0000${roleKey}`;

/** One page of the walk. Teams are converted one at a time: each is a write into a scope. */
export async function convertScopeMembership(
  deps: ScopeMembershipConvertDeps,
  page: { limit: number; cursor?: string },
  opts: { dryRun: boolean },
): Promise<ScopeMembershipConvertAnswer> {
  const teams = await deps.teams(page);
  const converted: ConvertedTeam[] = [];
  const noScope: string[] = [];
  const failed: { teamId: string; detail: string }[] = [];
  let inactive = 0;
  for (const team of teams) {
    if (team.status !== 'active') {
      inactive++;
      continue;
    }
    try {
      const scopeId = await deps.dashboardScope(team.id);
      if (scopeId === null) {
        noScope.push(team.id);
        continue;
      }
      converted.push(await convertTeam(deps, team.id, scopeId, opts.dryRun));
    } catch (err) {
      failed.push({ teamId: team.id, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return {
    dryRun: opts.dryRun,
    switchOn: deps.switchOn,
    teams: converted,
    inactive,
    noScope,
    failed,
    nextCursor: teams.length === page.limit ? teams[teams.length - 1]!.id : null,
  };
}

async function convertTeam(deps: ScopeMembershipConvertDeps, teamId: string, scopeId: string, dryRun: boolean): Promise<ConvertedTeam> {
  const now = deps.now();
  const tuples = (await deps.tenantTuples(teamId)).filter((t) => live(t, now));
  const held = new Set((await deps.scopeRoles(teamId, scopeId)).map((h) => key(h.principal, h.roleKey)));
  const roles: ConvertedRole[] = [];
  const named = new Set<string>();
  /** Where in `roles` each seat this pass wrote is, so a seat taken back can say so. */
  const wrote: number[] = [];
  let seated = 0;
  for (const t of tuples.filter(isTenantRoleTuple).sort((a, b) => a.subject.localeCompare(b.subject) || a.relation.localeCompare(b.relation))) {
    const principal = t.subject.slice('principal:'.length);
    const roleKey = t.relation.slice('role:'.length);
    const k = key(principal, roleKey);
    if (named.has(k)) continue;
    named.add(k);
    const scopeBefore = held.has(k);
    if (scopeBefore) {
      roles.push({ principal, roleKey, tenantNode: true, scopeBefore, scopeAfter: true });
      continue;
    }
    // A scope seat carries no expiry, so seating an expiring role would outlive it.
    if (t.expires_at !== null) {
      roles.push({ principal, roleKey, tenantNode: true, scopeBefore, scopeAfter: false, skipped: `expires at ${t.expires_at}; a scope seat would not` });
      continue;
    }
    // The scope's own word stands: a removal there is not undone from a copy that has not caught up.
    const taken = await deps.takenAt(teamId, scopeId, principal);
    if (taken !== null) {
      roles.push({ principal, roleKey, tenantNode: true, scopeBefore, scopeAfter: false, skipped: `removed at the scope (record ${taken}); invite again to restore` });
      continue;
    }
    if (!dryRun) {
      const result = await deps.seat(teamId, scopeId, principal, roleKey);
      if (!result.seated) {
        roles.push({ principal, roleKey, tenantNode: true, scopeBefore, scopeAfter: false, skipped: `removed at the scope (record ${result.removedAt}); invite again to restore` });
        continue;
      }
      wrote.push(roles.length);
    }
    seated++;
    roles.push({ principal, roleKey, tenantNode: true, scopeBefore, scopeAfter: true });
  }
  if (wrote.length > 0 && !deps.switchOn) {
    // Read again after the seats: a role removed at the tenant node since the read above.
    const still = new Set((await deps.tenantTuples(teamId)).filter((t) => live(t, deps.now()) && isTenantRoleTuple(t)).map((t) => key(t.subject.slice('principal:'.length), t.relation.slice('role:'.length))));
    for (const i of wrote) {
      const { principal, roleKey } = roles[i]!;
      if (still.has(key(principal, roleKey))) continue;
      await deps.unseat(teamId, scopeId, principal, roleKey);
      seated--;
      roles[i] = { principal, roleKey, tenantNode: false, scopeBefore: false, scopeAfter: false, skipped: 'removed while this pass ran; its seat was taken back' };
    }
  }
  for (const k of held) {
    if (named.has(k)) continue;
    const [principal, roleKey] = k.split('\u0000') as [string, string];
    roles.push({ principal, roleKey, tenantNode: false, scopeBefore: true, scopeAfter: true });
  }
  return {
    teamId,
    scopeId,
    roleDefinitions: [...(await deps.roleDefinitions(teamId))].sort(),
    entitlements: [...(await deps.entitlements(teamId))].sort(),
    otherTenantTuples: tuples.filter((t) => !isTenantRoleTuple(t)).map(({ subject, relation, object }) => ({ subject, relation, object })),
    roles,
    seated,
  };
}
