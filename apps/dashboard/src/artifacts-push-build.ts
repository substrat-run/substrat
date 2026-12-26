/**
 * A push to an app's hosted repository (Cloudflare Artifacts), accepted as a platform build of the
 * pushed commit (#2955, the Artifacts half). The pure acceptance boundary, the twin of the GitHub
 * half (`github-push-build.ts`): it ends in the same pinned revision build, under the same version
 * label, deduplicated by the same ledger keyed by project and commit, and started by the same
 * build-only credential (`push-build-accept.ts`).
 *
 * Unwired and off: nothing receives `cf.artifacts.repo.pushed` yet. Cloudflare delivers it to a
 * Queue through an event subscription, which is an account change this repository does not make,
 * and its `pushed` event is offered only by a subscription to one repository (`artifacts.repo`, a
 * namespace and a repository name), not to the account as a whole. The switch is
 * `ARTIFACTS_PUSH_BUILDS`, off unless `on`.
 *
 * The event is untrusted. What it decides, in order, for one queue message:
 *
 * 1. **Switched on.** Off acknowledges every message and reads nothing.
 * 2. **A push event.** Anything else, or a payload that does not parse, is acknowledged.
 * 3. **Ours.** The event's account and namespace are the platform's own; any other is not looked up.
 * 4. **A project our records hold.** The repository's name is only the key a lookup is made with
 *    (`target`): which team, which app, which project and which branch come from our records,
 *    never from the event, and a record that names another repository builds nothing.
 * 5. **A push of the project's branch.** Tags, a deleted branch and the studio's chat branches build
 *    nothing; neither does a project that now builds from GitHub, whose pushes are the GitHub half's.
 * 6. **Opted in.** The team owner's consent (D-66, owner decision 2026-12-08), for this app and the
 *    branch its project builds.
 * 7. **Not the platform's own push.** Studio turns, editor saves and a CLI snapshot all commit and
 *    push to the hosted repository, and each already has the build it wants (or wants none). The
 *    event names no pusher, so this cannot be read from it: `platformPushed` answers from our
 *    records whether the platform pushed that commit.
 * 8. **Once per project and commit.** Cloudflare states no ordering or delivery guarantee for these
 *    events, so the commit is claimed in the ledger before the build is accepted, exactly as a
 *    GitHub push is. A failed accept releases its claim and the message is retried; so is a message
 *    whose commit another delivery holds unsettled, until that claim settles or goes stale.
 *
 * Artifacts' push payload lists commits but not the files they change, so a monorepo's directory
 * cannot be judged here: a hosted project is the app's own repository, so any push of its branch counts.
 *
 * Kept free of Cloudflare imports, like `github-push-build.ts`, so it compiles and tests under node.
 */
import { z, type ProjectRepositoryStatus, type SourceBuildRequest, sourceBuildRequest } from '@substrat-run/contracts';
import { pushBuildVersion, pushLedgerKey, type PushBuildOptIn, type PushLedger } from './github-push-build.js';

const commitSha = z.string().regex(/^[0-9a-f]{40}$/);
const ZERO_SHA = '0'.repeat(40);

/** A `cf.artifacts.repo.pushed` message, as Cloudflare's event subscriptions deliver it to a Queue. */
const pushedEvent = z.object({
  type: z.literal('cf.artifacts.repo.pushed'),
  source: z.object({ type: z.literal('artifacts.repo'), namespace: z.string().min(1), repoName: z.string().min(1) }),
  payload: z.object({ ref: z.string().min(1), before: commitSha, after: commitSha }),
  metadata: z.object({ accountId: z.string().min(1) }),
});

/** The slice of one event the decision reads. */
export interface ArtifactsPushEvent {
  accountId: string;
  namespace: string;
  repoName: string;
  /** The branch pushed, or `null` for any other ref (a tag). */
  branch: string | null;
  after: string;
  deleted: boolean;
}

/** A queue message's body as a push, or `null` for anything else. */
export function parseArtifactsPush(body: unknown): ArtifactsPushEvent | null {
  const parsed = pushedEvent.safeParse(body);
  if (!parsed.success) return null;
  const { source, payload, metadata } = parsed.data;
  return {
    accountId: metadata.accountId,
    namespace: source.namespace,
    repoName: source.repoName,
    branch: payload.ref.startsWith('refs/heads/') ? payload.ref.slice('refs/heads/'.length) : null,
    after: payload.after,
    deleted: payload.after === ZERO_SHA,
  };
}

/** What a hosted repository's push is judged against, all of it read from our records. */
export interface ArtifactsPushTarget {
  tenantId: string;
  /** The bare app slug the project belongs to. */
  slug: string;
  /** The hosted repository the project's record names. */
  repository: string;
  /** Which repository the app's project builds from now. */
  project: ProjectRepositoryStatus;
  /** The team owner's consent; `null` when none was given. */
  optIn: PushBuildOptIn | null;
}

export type ArtifactsPushSkipReason =
  | 'not-a-branch'
  | 'branch-deleted'
  | 'not-opted-in'
  | 'not-a-hosted-project'
  | 'other-repository'
  | 'other-branch'
  | 'platform-push';

/** A push to build. */
export interface ArtifactsPushBuild {
  tenantId: string;
  slug: string;
  projectId: string;
  branch: string;
  revision: string;
}

/** Every rule but the platform's own push and the ledger, pure: build this push, or why not. */
export function decideArtifactsPush(
  evt: ArtifactsPushEvent,
  target: ArtifactsPushTarget,
): { build: ArtifactsPushBuild } | { skip: Exclude<ArtifactsPushSkipReason, 'platform-push'> } {
  if (evt.branch === null) return { skip: 'not-a-branch' };
  if (evt.deleted) return { skip: 'branch-deleted' };
  const { project, optIn } = target;
  if (project.state !== 'artifacts') return { skip: 'not-a-hosted-project' };
  if (target.repository !== evt.repoName) return { skip: 'other-repository' };
  if (!optIn || optIn.slug !== target.slug) return { skip: 'not-opted-in' };
  if (evt.branch !== project.branch || optIn.branch !== project.branch) return { skip: 'other-branch' };
  return { build: { tenantId: target.tenantId, slug: target.slug, projectId: project.projectId, branch: evt.branch, revision: evt.after } };
}

/** The pinned revision build a hosted push asks for: the GitHub half's, without a GitHub repository. */
export function artifactsPushRequest(build: ArtifactsPushBuild): SourceBuildRequest {
  return sourceBuildRequest.parse({
    version: pushBuildVersion(build.revision),
    revision: build.revision,
    tenant: build.tenantId,
    origin: { source: 'git', gitCommit: build.revision, gitRef: build.branch },
  });
}

export interface ArtifactsPushDeps {
  /** `ARTIFACTS_PUSH_BUILDS=on`; off by default. */
  enabled: boolean;
  /** The platform's Cloudflare account, and the Artifacts namespace its projects' repositories are in. */
  accountId: string;
  namespace: string;
  /** Our records for the hosted repository named `repoName`, or `null` when none consented to build on push. */
  target(repoName: string): Promise<ArtifactsPushTarget | null>;
  /** Whether the platform itself pushed `revision` to the project's repository, from our records. */
  platformPushed(projectId: string, revision: string): Promise<boolean>;
  ledger: PushLedger;
  /** Accepts a pinned revision build for the tenant's app under `buildId`; answers its id. */
  accept(tenantId: string, slug: string, request: SourceBuildRequest, buildId: string): Promise<{ buildId: string }>;
  now?: () => number;
}

export const artifactsPushBuildsOn = (env: { ARTIFACTS_PUSH_BUILDS?: string }): boolean => env.ARTIFACTS_PUSH_BUILDS === 'on';

export type ArtifactsPushOutcome =
  | { outcome: 'ignored'; reason: 'off' | 'not-a-push' | 'foreign' | 'unlinked' }
  | { outcome: 'skipped'; reason: ArtifactsPushSkipReason }
  | { outcome: 'duplicate'; buildId: string }
  /** Another delivery claimed the commit and has not settled it: retried until it settles or its claim goes stale. */
  | { outcome: 'in-flight' }
  | { outcome: 'accepted'; buildId: string; revision: string; version: string }
  | { outcome: 'failed'; stage: 'target' | 'accept'; detail: string };

/**
 * A queue message is retried when reading our records or the accept failed, and while another
 * delivery holds the commit unsettled: unlike a GitHub delivery, which a person can redeliver, an
 * acknowledged message is gone, so a claim that never settles must not be acknowledged away. Its
 * retries take it over once it is stale. Every other outcome is handled.
 */
export const artifactsDeliveryAck = (outcome: ArtifactsPushOutcome): 'ack' | 'retry' =>
  outcome.outcome === 'failed' || outcome.outcome === 'in-flight' ? 'retry' : 'ack';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** One queue message, through every rule above to an accepted build or the reason there is none. */
export async function receiveArtifactsPush(body: unknown, deps: ArtifactsPushDeps): Promise<ArtifactsPushOutcome> {
  if (!deps.enabled) return { outcome: 'ignored', reason: 'off' };
  const evt = parseArtifactsPush(body);
  if (!evt) return { outcome: 'ignored', reason: 'not-a-push' };
  if (evt.accountId !== deps.accountId || evt.namespace !== deps.namespace) return { outcome: 'ignored', reason: 'foreign' };
  let decision: ReturnType<typeof decideArtifactsPush>;
  try {
    const target = await deps.target(evt.repoName);
    if (!target) return { outcome: 'ignored', reason: 'unlinked' };
    decision = decideArtifactsPush(evt, target);
    if ('build' in decision && (await deps.platformPushed(decision.build.projectId, decision.build.revision))) {
      return { outcome: 'skipped', reason: 'platform-push' };
    }
  } catch (e) {
    return { outcome: 'failed', stage: 'target', detail: message(e) };
  }
  if ('skip' in decision) return { outcome: 'skipped', reason: decision.skip };
  const { build } = decision;
  const now = deps.now ?? Date.now;
  const key = pushLedgerKey(build.projectId, build.revision);
  const claim = await deps.ledger.claim(key, now());
  if ('held' in claim) return claim.held.state === 'accepted' ? { outcome: 'duplicate', buildId: claim.held.buildId } : { outcome: 'in-flight' };
  const request = artifactsPushRequest(build);
  let buildId: string;
  try {
    const named = await deps.ledger.buildIdFor(key, claim.claimed, `${build.tenantId}/${build.slug}`, now());
    ({ buildId } = await deps.accept(build.tenantId, build.slug, request, named));
  } catch (e) {
    // A release that fails leaves the claim held; the retry answers `in-flight` until it goes stale.
    await deps.ledger.release(key, claim.claimed).catch(() => false);
    return { outcome: 'failed', stage: 'accept', detail: message(e) };
  }
  await deps.ledger.settle(key, claim.claimed, buildId, now());
  return { outcome: 'accepted', buildId, revision: build.revision, version: request.version };
}
