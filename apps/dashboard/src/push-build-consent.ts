/**
 * The team owner's consent to have pushes to a connected repository build the app (D-66, owner
 * decision 2026-12-08; #2955). It is a dashboard setting stored with the repository's link
 * (`GithubRepoLinkDO`), beside the preview mode, and only the team owner gives or withdraws it.
 *
 * Consent is what `github-push-build.ts` will read as `PushBuildOptIn` (the link's app, and the
 * branch consented to), so a project later moved to another branch does not carry it. Storing it
 * starts nothing: the push boundary reads it behind `GITHUB_PUSH_BUILDS`, which stays off until the
 * build-only credential D-66 also decides exists.
 */

/** What the link stores: the branch whose pushes build, who consented, and when (ISO 8601). */
export interface PushBuildConsent {
  branch: string;
  by: string;
  at: string;
}

/** The part of a repository's link consent is read from and written to. */
export interface ConsentLink {
  slug: string;
  pushBuilds?: PushBuildConsent | null;
}

/** A refusal of a consent change, with the status its route answers. */
export class ConsentRefused extends Error {
  constructor(readonly status: 400 | 403 | 404, message: string) {
    super(message);
  }
}

/** Whether a team role gives and withdraws the consent: the team owner's alone (D-66). */
export const mayChangeConsent = (role: string | null): boolean => role === 'owner';

/**
 * The consent a change leaves the link with: the caller's, for `branch`, when turning it on; none
 * when turning it off. Only the team owner changes it, and only on a repository this team linked.
 * Turning it on again for the branch already consented to keeps the consent as it was given.
 */
export function changedConsent(
  change: { on: boolean; branch?: string },
  at: { role: string | null; link: ConsentLink | null; principal: string; now: string },
): PushBuildConsent | null {
  if (change.on && !change.branch) throw new ConsentRefused(400, 'Name the branch whose pushes should build.');
  if (!mayChangeConsent(at.role)) throw new ConsentRefused(403, 'Only the team owner can turn building on push on or off.');
  if (!at.link) throw new ConsentRefused(404, 'This repository is not linked to this team. Set up deployment first.');
  if (!change.on) return null;
  const kept = at.link.pushBuilds;
  const branch = change.branch as string;
  if (kept?.branch === branch) return kept;
  return { branch, by: at.principal, at: at.now };
}

/**
 * A link written again (setup's re-run) as the store keeps it: the consent the stored link holds
 * stays when the new one is for the same team and app, and goes otherwise. It is read from what is
 * stored at the write, never from the writer, whose copy may predate an owner's change.
 */
export function linkKeepingConsent<L extends { tenantId: string; slug: string }>(
  current: (L & { pushBuilds?: PushBuildConsent | null }) | null,
  next: L,
): L & { pushBuilds?: PushBuildConsent | null } {
  const kept = current && current.tenantId === next.tenantId && current.slug === next.slug ? current.pushBuilds : null;
  return kept ? { ...next, pushBuilds: kept } : next;
}

/**
 * The consent the store writes for a change: a consent already stored for the same branch is kept
 * as it was given, judged against what is stored at the write rather than the route's earlier read,
 * so two owners turning it on for one branch at once keep the first time. A withdrawal, or another
 * branch, replaces it.
 */
export function storedConsent(
  current: PushBuildConsent | null | undefined,
  next: PushBuildConsent | null,
): PushBuildConsent | null {
  return next && current?.branch === next.branch ? current : next;
}
