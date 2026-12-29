/**
 * Which platform packages each running app version was built with, for staff: the active production
 * scopes of every app, grouped by the version they run, oldest version first. A deployed app keeps
 * the packages it was built with until it is pushed again, so this is the list that says which apps
 * still run code from before a fix. Read-only: the directory's scope list, the apps' serving pointers
 * and one stored version per distinct version id.
 *
 * The version a scope RUNS, not the one it is bound to: on a serving script it runs the version that
 * script serves (`runningVersionOf`, as the route read resolves it), whatever its binding says.
 *
 * A hint for staff, not proof that an app is or is not fixed: the packages are what the build reported
 * (see `versionOrigin.packages`), and `packages: null` means unknown for any reason. Only active
 * scopes are listed; one that is suspended or archived serves nothing and is left out.
 */
import { isPrimaryScope, runningVersionOf, type ServingPointer } from '@substrat-run/kernel';
import type { BuildPackages, Scope, VerticalVersion } from '@substrat-run/contracts';

export interface BuildPackagesRow {
  app: string;
  /** Null: the scope is bound to no registered version. */
  versionId: string | null;
  version: string | null;
  pushedAt: string | null;
  /** Absent: the version recorded none (a client or build from before the record). */
  packages: BuildPackages | null;
  scopes: number;
}

export async function buildPackagesList(
  scopes: readonly Scope[],
  serving: ReadonlyMap<string, ServingPointer>,
  versionOf: (app: string, versionId: string) => Promise<VerticalVersion | null | undefined>,
): Promise<BuildPackagesRow[]> {
  const groups = new Map<string, { app: string; versionId: string | null; scopes: number }>();
  for (const scope of scopes) {
    if (scope.status !== 'active' || scope.vertical === null || !isPrimaryScope(scope)) continue;
    const versionId = runningVersionOf(
      { verticalVersionId: scope.verticalVersionId as never, servingRef: (scope.servingRef ?? null) as never },
      serving.get(scope.vertical) ?? null,
    ) as string | null;
    const key = `${scope.vertical}\u0000${versionId ?? ''}`;
    const group = groups.get(key);
    if (group) group.scopes++;
    else groups.set(key, { app: scope.vertical, versionId, scopes: 1 });
  }
  const rows: BuildPackagesRow[] = [];
  for (const g of groups.values()) {
    const v = g.versionId ? await versionOf(g.app, g.versionId).catch(() => null) : null;
    rows.push({
      app: g.app,
      versionId: g.versionId,
      version: v?.version ?? null,
      pushedAt: v?.createdAt ?? null,
      packages: v?.origin?.packages ?? null,
      scopes: g.scopes,
    });
  }
  // Oldest first; a version we cannot read has no date and goes first, where it is looked at.
  return rows.sort((a, b) => (a.pushedAt ?? '').localeCompare(b.pushedAt ?? '') || a.app.localeCompare(b.app) || (a.versionId ?? '').localeCompare(b.versionId ?? ''));
}
