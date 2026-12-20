import { isTenantRoleTuple, type ScopeSeatResult } from '@substrat-run/kernel';

/**
 * Step 3 of the dashboard directory's retirement (#1343, K-82): the one-time conversion that seats
 * every person's team role in the team's dashboard scope, so the scope can hold its roles itself.
 *
 * With `DASHBOARD_SCOPE_MEMBERSHIP` on, the dashboard scope declares its roles its own, and a role
 * a person holds at the TENANT node confers nothing there (K-82's read rule). Each person's role
 * therefore has to be in the scope before the switch goes on, or they lose the team. This walk
 * puts it there: for each tenant-node role a person holds, the same role at the scope node, unless
 * the scope already holds it. The tenant-node row stays where it is, as the rollback copy K-82 keeps in
 * step from then on, so turning the switch off again leaves every person where they were.
 *
 * Idempotent: a second run seats nothing, and says so. The owner runs it; nothing calls it on its
 * own. It runs once before the switch goes on and once more after, as the catch-up: an invite
 * accepted between a team's first pass and the switch wrote its role at the tenant node only, and
 * the second pass seats it. Once the switch is on the scope speaks for itself, so a pass never
 * seats a person whose latest scope membership record took their roles (a removal at the scope):
 * the tenant-node row it would read is the rollback copy, which may not have caught up yet. The
 * seat itself decides that (`HostAdmin.seatScopeRoleUnlessRemoved`), in the scope's own unit, so a
 * removal that commits between the pass's read and its seat is not undone; the read before it only
 * lets a dry run report the same person.
 *
 * A seat must not outlive the membership it copies. A person is a member while they hold a live
 * tenant-node role and a login in the team: a removal takes both, and leaving severs the login and
 * leaves the tenant-node row, so the row alone does not say they are still here, and the pass seats
 * nobody without a login. Each pass ends by reading the scope's roles, the tenant node and the
 * logins again and comparing them, also when a seat of the team failed:
 *
 * - A seat THIS pass asked for whose person is no longer a member was overtaken (with the switch off
 *   the scope has no record of it for the conditional seat to see), and is taken back. The removal's
 *   executor reads the scope again after its own unit, so whichever runs second sees the other's write.
 * - Any OTHER seat that no member's tenant-node role answers for is named in `unmatched`, with why,
 *   and left: one an earlier pass wrote before it stopped looks the same in the admin log as one
 *   somebody meant, so a person decides. `takeUnmatchedSeat` takes one that was reviewed.
 *
 * A team whose pass stopped before the comparison is in `failed`. So the switch waits for a pass over
 * every page with `failed` empty and every row of `unmatched` gone or reviewed, whatever stopped
 * where. `dryRun` writes nothing and answers the same table, so the before and after can be read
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
  /** The principals with a login linked to the team. Leaving and being removed both sever it. */
  logins(teamId: string): Promise<readonly string[]>;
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
  /** Take a role at the scope node: a seat this pass was overtaken on, or one a person reviewed. */
  unseat(teamId: string, scopeId: string, principal: string, roleKey: string): Promise<void>;
}

/** A person's role, where it was before the walk and where it is after. */
export interface ConvertedRole {
  readonly principal: string;
  readonly roleKey: string;
  /**
   * Held at the tenant node. The walk removes nothing there, so before and after alike, except for
   * a seat the pass took back because the person was no longer a member after it.
   */
  readonly tenantNode: boolean;
  readonly scopeBefore: boolean;
  readonly scopeAfter: boolean;
  /** Why a tenant-node role is not in the scope after the walk, when it is not. */
  readonly skipped?: string;
}

/** A role the dashboard scope holds for a person whose membership does not answer for it. */
export interface UnmatchedSeat {
  readonly teamId: string;
  readonly principal: string;
  readonly roleKey: string;
  readonly why: string;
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
  /** Every person's tenant-node role. One only the scope holds is in the answer's `unmatched`. */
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
  /**
   * Every scope role, after the walk, that no member's tenant-node role answers for. Empty, or each
   * row reviewed, before the switch goes on. With the switch on the scope decides and the tenant node
   * is its copy, so a row there may be a seat whose copy has not landed.
   */
  readonly unmatched: readonly UnmatchedSeat[];
  /** The cursor of the next page, or null when this page was the last. */
  readonly nextCursor: string | null;
}

/** A tuple that still confers: not tombstoned, and not expired at `now`. */
const live = (t: ConvertTuple, now: string): boolean => t.revoked_at === null && (t.expires_at === null || t.expires_at > now);

const key = (principal: string, roleKey: string): string => `${principal}\u0000${roleKey}`;

/** A team's memberships at its tenant node, as the comparison reads them. */
interface Standing {
  /** Why no membership answers for this person holding this role at the scope for good, or null when one does. */
  readonly against: (principal: string, roleKey: string) => string | null;
}

/** The tenant node and the logins as they are now. */
async function standingOf(deps: ScopeMembershipConvertDeps, teamId: string): Promise<Standing> {
  const rows = (await deps.tenantTuples(teamId)).filter(isTenantRoleTuple);
  const byKey = new Map(rows.map((t) => [key(t.subject.slice('principal:'.length), t.relation.slice('role:'.length)), t]));
  const logins = new Set(await deps.logins(teamId));
  const now = deps.now();
  return {
    against: (principal, roleKey) => {
      const t = byKey.get(key(principal, roleKey));
      if (!t) return 'never held at the tenant node';
      if (t.revoked_at !== null) return `taken at the tenant node (${t.revoked_at})`;
      if (t.expires_at !== null) return `${live(t, now) ? 'expires' : 'expired'} at the tenant node (${t.expires_at}); the seat has no expiry`;
      return logins.has(principal) ? null : NO_LOGIN;
    },
  };
}

const NO_LOGIN = 'no login in this team: the person left or was removed, or is still accepting an invite';

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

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
  const unmatched: UnmatchedSeat[] = [];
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
      const done = await convertTeam(deps, team.id, scopeId, opts.dryRun);
      converted.push(done.team);
      unmatched.push(...done.unmatched);
    } catch (err) {
      failed.push({ teamId: team.id, detail: reason(err) });
    }
  }
  return {
    dryRun: opts.dryRun,
    switchOn: deps.switchOn,
    teams: converted,
    inactive,
    noScope,
    failed,
    unmatched,
    nextCursor: teams.length === page.limit ? teams[teams.length - 1]!.id : null,
  };
}

async function convertTeam(
  deps: ScopeMembershipConvertDeps,
  teamId: string,
  scopeId: string,
  dryRun: boolean,
): Promise<{ team: ConvertedTeam; unmatched: readonly UnmatchedSeat[] }> {
  const now = deps.now();
  const tuples = (await deps.tenantTuples(teamId)).filter((t) => live(t, now));
  const logins = new Set(await deps.logins(teamId));
  const held = new Set((await deps.scopeRoles(teamId, scopeId)).map((h) => key(h.principal, h.roleKey)));
  const roles: ConvertedRole[] = [];
  const named = new Set<string>();
  /** Every seat this pass asked for, noted before it asks: one that committed may still answer an error. */
  const asked = new Set<string>();
  const seatAll = async (): Promise<void> => {
    for (const t of tuples.filter(isTenantRoleTuple).sort((a, b) => a.subject.localeCompare(b.subject) || a.relation.localeCompare(b.relation))) {
      const principal = t.subject.slice('principal:'.length);
      const roleKey = t.relation.slice('role:'.length);
      const k = key(principal, roleKey);
      if (named.has(k)) continue;
      named.add(k);
      const row = { principal, roleKey, tenantNode: true, scopeBefore: held.has(k) };
      const skip = (skipped: string) => void roles.push({ ...row, scopeAfter: false, skipped });
      if (row.scopeBefore) {
        roles.push({ ...row, scopeAfter: true });
        continue;
      }
      // A scope seat carries no expiry, so seating an expiring role would outlive it.
      if (t.expires_at !== null) {
        skip(`expires at ${t.expires_at}; a scope seat would not`);
        continue;
      }
      // Somebody who left still has the row: leaving severs the login, not the tenant-node role.
      if (!logins.has(principal)) {
        skip(NO_LOGIN);
        continue;
      }
      // The scope's own word stands: a removal there is not undone from a copy that has not caught up.
      const taken = await deps.takenAt(teamId, scopeId, principal);
      if (taken !== null) {
        skip(`removed at the scope (record ${taken}); invite again to restore`);
        continue;
      }
      if (!dryRun) {
        asked.add(k);
        const result = await deps.seat(teamId, scopeId, principal, roleKey);
        if (!result.seated) {
          asked.delete(k);
          skip(`removed at the scope (record ${result.removedAt}); invite again to restore`);
          continue;
        }
      }
      roles.push({ ...row, scopeAfter: true });
    }
  };
  /**
   * The comparison every pass ends with: what the scope holds now against the memberships now. With
   * the switch off, a seat this pass asked for is taken back when no membership answers for it, each
   * tried whatever the others answer. Every other such seat is answered, never taken.
   */
  const compare = async (): Promise<{ gone: ReadonlySet<string>; unmatched: readonly UnmatchedSeat[] }> => {
    const seats = await deps.scopeRoles(teamId, scopeId);
    const standing = await standingOf(deps, teamId);
    // Asked for and not there: the removal's own executor took it first.
    const there = new Set(seats.map((h) => key(h.principal, h.roleKey)));
    const gone = new Set([...asked].filter((k) => !there.has(k)));
    const unmatched: UnmatchedSeat[] = [];
    const left: string[] = [];
    for (const { principal, roleKey } of seats) {
      const why = standing.against(principal, roleKey);
      if (why === null) continue;
      if (deps.switchOn || !asked.has(key(principal, roleKey))) {
        unmatched.push({ teamId, principal, roleKey, why });
        continue;
      }
      try {
        await deps.unseat(teamId, scopeId, principal, roleKey);
        gone.add(key(principal, roleKey));
      } catch (err) {
        left.push(`${principal}/${roleKey}: ${reason(err)}`);
      }
    }
    if (left.length > 0) throw new Error(`seated by this pass, no longer a member, and not taken back (${left.join('; ')})`);
    return { gone, unmatched };
  };
  try {
    await seatAll();
  } catch (err) {
    // The seats before this one stand, so they are still compared. The team is run again either way.
    const also = await compare().then(() => null, reason);
    throw also === null ? err : new Error(`${reason(err)}; ${also}`);
  }
  const { gone, unmatched } = await compare();
  const after = roles.map((role) =>
    gone.has(key(role.principal, role.roleKey))
      ? { ...role, tenantNode: false, scopeAfter: false, skipped: 'no longer a member once seated; the seat was taken' }
      : role);
  return {
    team: {
      teamId,
      scopeId,
      roleDefinitions: [...(await deps.roleDefinitions(teamId))].sort(),
      entitlements: [...(await deps.entitlements(teamId))].sort(),
      otherTenantTuples: tuples.filter((t) => !isTenantRoleTuple(t)).map(({ subject, relation, object }) => ({ subject, relation, object })),
      roles: after,
      seated: after.filter((role) => !role.scopeBefore && role.scopeAfter).length,
    },
    unmatched,
  };
}

/**
 * Take one seat the owner reviewed in `unmatched`. It is compared again first, so a person who is a
 * member by now keeps theirs. Refused with the switch on: the scope decides then, its tenant-node
 * copy may not have landed, and a role is taken by removing the person.
 */
export async function takeUnmatchedSeat(
  deps: ScopeMembershipConvertDeps,
  { teamId, principal, roleKey }: { teamId: string; principal: string; roleKey: string },
): Promise<{ taken: boolean; why: string }> {
  if (deps.switchOn) return { taken: false, why: 'the switch is on: the scope decides, so remove the person instead' };
  const scopeId = await deps.dashboardScope(teamId);
  const seated = scopeId !== null && (await deps.scopeRoles(teamId, scopeId)).some((h) => h.principal === principal && h.roleKey === roleKey);
  if (!seated) return { taken: false, why: 'the team\'s dashboard scope holds no such role' };
  const why = (await standingOf(deps, teamId)).against(principal, roleKey);
  if (why === null) return { taken: false, why: 'the person is a member who holds this role' };
  await deps.unseat(teamId, scopeId, principal, roleKey);
  return { taken: true, why };
}
