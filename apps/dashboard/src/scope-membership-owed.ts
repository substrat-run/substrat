import type { ExecutorOwed } from '@substrat-run/kernel';

/**
 * K-82's switch-off check (#1343 step 3): which dashboard-scope membership writes the local directory
 * has not been handed a copy of yet, a page of teams at a time.
 *
 * With `DASHBOARD_SCOPE_MEMBERSHIP` on, the dashboard scope decides who holds which role, and each
 * write's rollback copy goes to the team's tenant node. With it off the tenant node counts again, so
 * a removal whose copy has not landed would give the person their role back. The switch goes off only
 * when this answers no `owed` and no `failed` over every page.
 *
 * It answers with the switch off too. A write can commit between the last read and the deploy that
 * switches off, and nothing delivers its copy from then on: the copy is mounted only while the switch
 * is on. So the walk is run once more after switching off, and a row there says to switch on again,
 * let it land, and repeat.
 */

/** One team the walk may reach: its id, and whether it is active. */
export interface OwedTeam {
  readonly id: string;
  readonly status: string;
}

export interface MembershipCopiesOwedDeps {
  /** Whether the dashboard scope's roles are its own in this deployment (`DASHBOARD_SCOPE_MEMBERSHIP`). */
  readonly switchOn: boolean;
  /** A page of teams, oldest id first, after `cursor`. */
  teams(page: { limit: number; cursor?: string }): Promise<readonly OwedTeam[]>;
  /** The team's dashboard scope, or null when it has none. */
  dashboardScope(teamId: string): Promise<string | null>;
  /** The scope's membership writes whose copy has not landed (`membershipCopiesOwed`). */
  owed(teamId: string, scopeId: string): Promise<readonly ExecutorOwed[]>;
}

/** A membership write whose copy the directory does not hold. */
export interface OwedCopy extends ExecutorOwed {
  readonly teamId: string;
  readonly scopeId: string;
  /**
   * `waiting`: never tried, the sweeper's next pass takes it. `retrying`: failed, and due again at
   * `nextAttemptAt`. `gave-up`: refused or out of attempts, so waiting does not clear it.
   */
  readonly state: 'waiting' | 'retrying' | 'gave-up';
}

export interface MembershipCopiesOwedAnswer {
  readonly switchOn: boolean;
  /** Active teams whose scope answered. */
  readonly checked: number;
  /** Teams not active (deleting, suspended…). Their scopes are not read, so nothing is said of them. */
  readonly inactive: number;
  /** Active teams with no dashboard scope: nothing there to copy. */
  readonly noScope: readonly string[];
  /** The teams whose scope did not answer, each with the reason. Not the same as owing nothing. */
  readonly failed: readonly { teamId: string; detail: string }[];
  readonly owed: readonly OwedCopy[];
  /** The cursor of the next page, or null when this page was the last. */
  readonly nextCursor: string | null;
}

const stateOf = (row: ExecutorOwed): OwedCopy['state'] =>
  row.nextAttemptAt !== null ? 'retrying' : row.error !== null ? 'gave-up' : 'waiting';

/** One page of the walk. */
export async function membershipCopiesOwedPage(
  deps: MembershipCopiesOwedDeps,
  page: { limit: number; cursor?: string },
): Promise<MembershipCopiesOwedAnswer> {
  const teams = await deps.teams(page);
  let checked = 0;
  let inactive = 0;
  const noScope: string[] = [];
  const failed: { teamId: string; detail: string }[] = [];
  const owed: OwedCopy[] = [];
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
      for (const row of await deps.owed(team.id, scopeId)) owed.push({ teamId: team.id, scopeId, ...row, state: stateOf(row) });
      checked++;
    } catch (err) {
      failed.push({ teamId: team.id, detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return {
    switchOn: deps.switchOn,
    checked,
    inactive,
    noScope,
    failed,
    owed,
    nextCursor: teams.length === page.limit ? teams[teams.length - 1]!.id : null,
  };
}

export interface RedriveCopyDeps extends Pick<MembershipCopiesOwedDeps, 'switchOn' | 'dashboardScope' | 'owed'> {
  /**
   * Put one dead copy back as due, its attempts at zero, for the sweeper to deliver. Whether a row
   * moved: only a dead one does, so a second ask moves nothing.
   */
  redrive(teamId: string, scopeId: string, eventId: string): Promise<boolean>;
}

/**
 * Try one copy again that gave up (`state: 'gave-up'`), named by the walk above. It decides nothing
 * about who holds a role: the copy's handler reads the person's roles in the scope when it runs, and
 * the directory takes them only at a later position than the one it holds. So an old copy re-driven
 * after a newer one landed is delivered and changes nothing.
 *
 * Refused with the switch off, when no copy is mounted and the row would wait for good, and for a copy
 * that is still being tried, whose attempts this would start over.
 */
export async function redriveOwedCopy(
  deps: RedriveCopyDeps,
  { teamId, eventId }: { teamId: string; eventId: string },
): Promise<{ moved: boolean; why: string }> {
  if (!deps.switchOn) return { moved: false, why: 'the switch is off, so nothing delivers a copy: switch on first' };
  const scopeId = await deps.dashboardScope(teamId);
  if (scopeId === null) return { moved: false, why: 'the team has no dashboard scope' };
  const row = (await deps.owed(teamId, scopeId)).find((r) => r.eventId === eventId);
  if (!row) return { moved: false, why: 'the team owes no copy of that write' };
  if (stateOf(row) !== 'gave-up') return { moved: false, why: `the copy is ${stateOf(row)}: the sweeper delivers it` };
  return (await deps.redrive(teamId, scopeId, eventId))
    ? { moved: true, why: 'due again: the sweeper delivers it on its next pass' }
    : { moved: false, why: 'the copy moved while this was asked: read what is owed again' };
}
