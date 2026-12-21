/**
 * The App webhook's `push` and `check_run` deliveries, routed to the push boundary
 * (`github-push-build.ts`, #2955) and the rerun boundary (`github-check-rerun.ts`, #2957), behind
 * `GITHUB_PUSH_BUILDS`, off by default (D-66).
 *
 * What is wired here: the route hands each delivery to the repository's link object
 * (`GithubRepoLinkDO`), which judges it against what it already stores (the link and the team
 * owner's consent, `pushBuilds`) and the app's project repository (#2953, read from the control
 * plane with the dashboard's tenant credential), and keeps the boundary's ledger in its own
 * storage, one ledger per repository, keyed by project and commit.
 *
 * A delivery that passes every rule is accepted with the build-only credential D-66 decides
 * (`push-build-accept.ts`), since the dashboard's tenant credential is kept off the deploy and build
 * routes. An accept that fails releases its claim and is answered with a 5xx GitHub can redeliver.
 *
 * Kept free of Cloudflare imports, like `github-webhook.ts`, so it compiles and tests under node.
 */
import type { ProjectRepositoryStatus } from '@substrat-run/contracts';
import { parseCheckRunRerequest, type CheckRerunOutcome } from './github-check-rerun.js';
import { parsePushWebhook, type PushBuildOutcome, type PushBuildTarget } from './github-push-build.js';
import type { PushBuildConsent } from './push-build-consent.js';

/** The two App events a build can start from. */
export type BuildDeliveryEvent = 'push' | 'check_run';

export const buildDeliveryEvent = (eventName: string): BuildDeliveryEvent | null =>
  eventName === 'push' || eventName === 'check_run' ? eventName : null;

/** The switch: `GITHUB_PUSH_BUILDS=on`; anything else, unset included, is off. */
export const pushBuildsOn = (env: { GITHUB_PUSH_BUILDS?: string }): boolean => env.GITHUB_PUSH_BUILDS === 'on';

/** The login the platform pushes to a connected repository as: its App's bot. */
export const platformActorsOf = (appSlug: string | undefined): string[] => (appSlug ? [`${appSlug}[bot]`] : []);

/**
 * The repository a delivery is for, which names the link object that judges it; `null` for a
 * delivery neither boundary would act on (another action, a payload that does not parse).
 */
export function deliveryRepo(event: BuildDeliveryEvent, rawBody: string): string | null {
  return event === 'push' ? parsePushWebhook(event, rawBody)?.repo ?? null : parseCheckRunRerequest(event, rawBody)?.repo ?? null;
}

/** The part of a repository's link a delivery is judged against. */
export interface DeliveryLink {
  tenantId: string;
  /** The bare app slug; the control plane keys the app `<tenantSlug>/<slug>`. */
  slug: string;
  repo: string;
  pushBuilds?: PushBuildConsent | null;
}

/**
 * What the boundaries judge a delivery against: the link, the owner's consent for the branch it
 * names, and the app's project repository. Without consent the project is not read, since nothing
 * is built either way: a push to a linked repository whose owner never turned building on costs no
 * call to the control plane.
 */
export async function deliveryTarget(
  link: DeliveryLink,
  readProject: (vertical: string) => Promise<ProjectRepositoryStatus>,
  tenantSlug: () => Promise<string | null>,
): Promise<PushBuildTarget> {
  const base = { link: { tenantId: link.tenantId, slug: link.slug, repo: link.repo } };
  if (!link.pushBuilds) return { ...base, optIn: null, project: { state: 'none' } };
  const slug = await tenantSlug();
  if (!slug) throw new Error(`team ${link.tenantId} has no slug in the directory yet`);
  return { ...base, optIn: { slug: link.slug, branch: link.pushBuilds.branch }, project: await readProject(`${slug}/${link.slug}`) };
}

/**
 * The status a delivery's outcome is answered with: a 401 unauthenticated, a 502 when the target
 * or the accept failed (so GitHub shows the delivery failed and it can be redelivered), and a 200
 * for everything else, which is a delivery handled.
 */
export function deliveryStatus(outcome: PushBuildOutcome | CheckRerunOutcome): 200 | 401 | 502 {
  if (outcome.outcome === 'unauthenticated') return 401;
  if (outcome.outcome === 'failed') return 502;
  return 200;
}
