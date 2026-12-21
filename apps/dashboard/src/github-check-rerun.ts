/**
 * A rerun asked for on GitHub, accepted as a new platform build of the same commit (#2957, the
 * rerun half). The pure acceptance boundary: the App webhook calls it through the repository's
 * link object, behind `GITHUB_PUSH_BUILDS`, off (`github-build-deliveries.ts`).
 *
 * A platform build reported as check runs (apps/builder/src/check-runs.ts) shows a **Re-run**
 * button on each run, and pressing it sends the App a `check_run` delivery with the action
 * `rerequested`. The run's `external_id` is the build and stage it reports (`<buildId>:<stage>`,
 * `checkRunExternalId`), and its `head_sha` the commit, so the delivery links back to the build it
 * would repeat without anything on GitHub's side holding a request open.
 *
 * What it decides, in order, for one delivery:
 *
 * 1. **Authenticated**, as a push is: the App webhook secret's HMAC over the raw body, before
 *    anything is parsed.
 * 2. **Switched on.** Off by default: with the switch off the delivery is acknowledged and ignored.
 * 3. **A rerun of the platform's own failed check.** The run is the platform App's (`app.id`), its
 *    `external_id` names a build and a stage the builder writes, and it completed as a failure: a
 *    passed check is not built again, since a released commit's version label is taken and a
 *    second build of it would only be refused at publish.
 * 4. **The vertical still consents**, as a push is judged (`consentedProject`): its opt-in for its
 *    project's branch, the repo's link naming the repository, a `github` project for it. A suite
 *    GitHub names a branch for must name that one.
 * 5. **A build the push boundary started, and the latest for its commit.** The push ledger keyed by
 *    project and commit must hold that same build as accepted. So a rerun repeats only a build a
 *    push of the opted-in branch started, never one a client started (a CLI's accepted build is
 *    reported too, and its starter reruns it), and never a commit the ledger has forgotten: past
 *    `PUSH_LEDGER_RETAIN_MS` a rerun is skipped. A run whose build was already repeated, a
 *    redelivery among them, is answered with the build that superseded it.
 *
 * Accepting claims the ledger entry, accepts the same pinned revision build a push of that commit
 * asks for (`pushBuildRequest`, labelled with the whole commit), and settles the entry with the new
 * build; an accept that fails puts the old entry back, so a redelivery can try again. A rerun claim
 * records the build it replaced, so one an object reset left (between the claim and its settle or
 * restore) is taken over by a later press or redelivery once `PUSH_CLAIM_STALE_MS` old, as a push's
 * is; a fresh one answers `duplicate`.
 *
 * Wired off, as the push boundary is (github-push-build.ts): the switch is off. It also needs the App
 * to receive `check_run` deliveries, an App setting beside the `Checks: write` that reporting the runs already needs.
 *
 * Kept free of Cloudflare imports, like `github-webhook.ts`, so it compiles and tests under node.
 */
import { parseCheckRunExternalId, z, type CheckRunStage, type SourceBuildRequest } from '@substrat-run/contracts';
import { verifyGithubSignature } from './github-webhook.js';
import {
  consentedProject,
  pushBuildRequest,
  pushLedgerKey,
  type PushBuildTarget,
  type PushDelivery,
  type PushLedger,
} from './github-push-build.js';

const commitSha = z.string().regex(/^[0-9a-f]{40}$/);

const rerequestPayload = z.object({
  action: z.literal('rerequested'),
  check_run: z.object({
    external_id: z.string().nullable().optional(),
    head_sha: commitSha,
    status: z.string(),
    conclusion: z.string().nullable().optional(),
    app: z.object({ id: z.union([z.number().int(), z.string()]) }),
    check_suite: z.object({ head_branch: z.string().nullable().optional() }).nullable().optional(),
  }),
  repository: z.object({ full_name: z.string().regex(/^[^/\s]+\/[^/\s]+$/) }),
  installation: z.object({ id: z.union([z.number().int(), z.string()]) }),
});

/** The slice of one `check_run` `rerequested` delivery the decision reads. */
export interface CheckRunRerequest {
  /** `owner/name`, exactly as GitHub reports it. */
  repo: string;
  /** The App that created the run. */
  appId: string;
  /** The build and stage its `external_id` names, or `null` when the platform did not write it. */
  build: { buildId: string; stage: CheckRunStage } | null;
  /** The commit the run is on. */
  headSha: string;
  /** Whether the run completed as a failure: the only run a rerun repeats. */
  failed: boolean;
  /** The branch GitHub names for the run's suite, or `null` when it names none. */
  headBranch: string | null;
  installationId: string;
}

/**
 * Parse a delivery into a rerun request, or `null` for anything else (another event, another
 * `check_run` action, a payload that does not parse). `null` is "acknowledge and ignore".
 */
export function parseCheckRunRerequest(eventName: string, rawBody: string): CheckRunRerequest | null {
  if (eventName !== 'check_run') return null;
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const parsed = rerequestPayload.safeParse(json);
  if (!parsed.success) return null;
  const p = parsed.data;
  return {
    repo: p.repository.full_name,
    appId: String(p.check_run.app.id),
    build: p.check_run.external_id ? parseCheckRunExternalId(p.check_run.external_id) : null,
    headSha: p.check_run.head_sha,
    failed: p.check_run.status === 'completed' && p.check_run.conclusion === 'failure',
    headBranch: p.check_run.check_suite?.head_branch ?? null,
    installationId: String(p.installation.id),
  };
}

export type RerunSkipReason =
  | 'other-app'
  | 'not-a-platform-check'
  | 'not-failed'
  | 'not-opted-in'
  | 'other-repository'
  | 'not-a-github-project'
  | 'other-branch'
  | 'not-a-push-build';

/** A rerun to accept: the build it repeats, and the commit it builds again. */
export interface CheckRerun {
  tenantId: string;
  slug: string;
  projectId: string;
  repo: string;
  branch: string;
  revision: string;
  rerunOf: string;
}

/** The policy before the ledger, pure: which build of which commit a rerun would repeat, or why not. */
export function decideCheckRerun(
  evt: CheckRunRerequest,
  target: PushBuildTarget,
  appId: string,
): { rerun: CheckRerun } | { skip: Exclude<RerunSkipReason, 'not-a-push-build'> } {
  if (evt.appId !== appId) return { skip: 'other-app' };
  if (!evt.build) return { skip: 'not-a-platform-check' };
  if (!evt.failed) return { skip: 'not-failed' };
  const consent = consentedProject(evt.repo, target);
  if ('skip' in consent) return consent;
  const { project } = consent;
  if (evt.headBranch !== null && evt.headBranch !== project.branch) return { skip: 'other-branch' };
  return {
    rerun: {
      tenantId: target.link.tenantId,
      slug: target.link.slug,
      projectId: project.projectId,
      repo: evt.repo,
      branch: project.branch,
      revision: evt.headSha,
      rerunOf: evt.build.buildId,
    },
  };
}

export interface CheckRerunDeps {
  /** The switch: off by default, and off acknowledges a rerun request and starts nothing. */
  enabled: boolean;
  /** The App webhook secret. */
  secret: string;
  /** The platform's GitHub App id: only its own check runs are rerun. */
  appId: string;
  /** The repository's link, opt-in and project, or `null` when no link names the repository. */
  target(repo: string): Promise<PushBuildTarget | null>;
  /** The push boundary's ledger: which build each project's commit last became. */
  ledger: PushLedger;
  /** Accepts a pinned revision build (#2951) for the tenant's vertical; answers its id. */
  accept(tenantId: string, slug: string, request: SourceBuildRequest, buildId: string): Promise<{ buildId: string }>;
  now?: () => number;
}

export type CheckRerunOutcome =
  | { outcome: 'unauthenticated' }
  | { outcome: 'ignored'; reason: 'off' | 'not-a-rerun' | 'unlinked' }
  | { outcome: 'skipped'; reason: RerunSkipReason }
  | { outcome: 'duplicate'; buildId: string | null }
  | { outcome: 'accepted'; buildId: string; rerunOf: string; revision: string; version: string }
  | { outcome: 'failed'; stage: 'target' | 'accept'; detail: string };

/**
 * One delivery, through every rule above to an accepted build or the reason there is none. As for
 * a push, only `unauthenticated` (401) and `failed` (a 5xx, so the delivery can be redelivered) are
 * not a 2xx.
 */
export async function receiveCheckRerunDelivery(delivery: PushDelivery, deps: CheckRerunDeps): Promise<CheckRerunOutcome> {
  if (!(await verifyGithubSignature(deps.secret, delivery.rawBody, delivery.signature))) return { outcome: 'unauthenticated' };
  if (!deps.enabled) return { outcome: 'ignored', reason: 'off' };
  const evt = parseCheckRunRerequest(delivery.eventName, delivery.rawBody);
  if (!evt) return { outcome: 'ignored', reason: 'not-a-rerun' };
  let target: PushBuildTarget | null;
  try {
    target = await deps.target(evt.repo);
  } catch (e) {
    return { outcome: 'failed', stage: 'target', detail: e instanceof Error ? e.message : String(e) };
  }
  if (!target) return { outcome: 'ignored', reason: 'unlinked' };
  const decision = decideCheckRerun(evt, target, deps.appId);
  if ('skip' in decision) return { outcome: 'skipped', reason: decision.skip };
  const { rerun } = decision;
  const now = deps.now ?? Date.now;
  const key = pushLedgerKey(rerun.projectId, rerun.revision);
  const claim = await deps.ledger.claimRerun(key, rerun.rerunOf, now());
  if ('held' in claim) {
    if (claim.held === null) return { outcome: 'skipped', reason: 'not-a-push-build' };
    return { outcome: 'duplicate', buildId: claim.held.state === 'accepted' ? claim.held.buildId : null };
  }
  const request = pushBuildRequest(rerun);
  let buildId: string;
  try {
    const named = await deps.ledger.buildIdFor(key, claim.claimed, `${rerun.tenantId}/${rerun.slug}`, now());
    ({ buildId } = await deps.accept(rerun.tenantId, rerun.slug, request, named));
  } catch (e) {
    await deps.ledger.restore(key, claim.claimed, claim.previous);
    return { outcome: 'failed', stage: 'accept', detail: e instanceof Error ? e.message : String(e) };
  }
  await deps.ledger.settle(key, claim.claimed, buildId, now());
  return { outcome: 'accepted', buildId, rerunOf: rerun.rerunOf, revision: rerun.revision, version: request.version };
}
