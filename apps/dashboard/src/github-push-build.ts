/**
 * A push to a connected GitHub repository, accepted as a platform build of the pushed commit
 * (#2955, the GitHub half). The pure acceptance boundary: the App webhook calls it through the
 * repository's link object, behind `GITHUB_PUSH_BUILDS`, off (`github-build-deliveries.ts`).
 *
 * What it decides, in order, for one App webhook delivery:
 *
 * 1. **Authenticated.** The delivery's `X-Hub-Signature-256` is the App webhook secret's HMAC over
 *    the raw body (`verifyGithubSignature`), checked before anything is parsed.
 * 2. **Switched on.** Off by default: with the switch off a `push` is acknowledged and ignored,
 *    which is what the webhook does with one today.
 * 3. **A push of a branch.** Tags, deleted branches and malformed payloads build nothing.
 * 4. **Opted in.** A repository whose own workflow runs `substrat push` would otherwise build twice,
 *    so a push builds only for a vertical that explicitly consented, naming the branch it consented
 *    to (`PushBuildOptIn`). A link alone, or a project alone, is not consent.
 * 5. **Exactly the linked repository, branch and project.** The delivery's repository is the one
 *    the repo's link names, and the vertical's project repository (#2953) is a `github` one for that
 *    same repository, whose branch is the pushed ref and the opted-in branch. A pushed commit is
 *    built as the pinned revision `after`, from that project, and from nothing else.
 * 6. **Not the platform's own push.** The platform commits to a connected repository through its
 *    App (one-click setup's workflow, the studio), and the build those pushes would start is
 *    already somebody else's. A push whose sender is one of `platformActors` builds nothing.
 * 7. **Touches the vertical.** In a monorepo, a push that changes nothing under the project's
 *    directory, nor the files the generated workflow's `paths:` filter also watches, builds
 *    nothing, as it would start no workflow. A file list GitHub may have cut short, or a push
 *    listing no commits (a rollback that moved the tip), counts as a touch: an opted-in vertical
 *    missing a release is worse than one extra build.
 * 8. **Once per project and commit, while the ledger remembers it.** Deliveries repeat, a
 *    redelivery from the App's settings among them, and GitHub states no ordering. The commit is claimed in a ledger keyed by project and
 *    commit before the build is accepted; a claim that is held, or settled with a build, answers
 *    `duplicate`. A failed accept releases its claim, so a redelivery can try again, under the same
 *    build id (`buildIdFor`): if the failed one was accepted after all, that build answers. A claim carries
 *    a token, and only its holder settles or releases it: a holder whose stale claim was taken over
 *    changes nothing. The memory is bounded: a claim left `PUSH_CLAIM_STALE_MS` is taken over, and
 *    a build settled `PUSH_LEDGER_RETAIN_MS` ago is forgotten, after which the commit can be
 *    accepted again. Acceptance is deduplicated that far; publication further, by the label below.
 *
 * Forks: a fork's push is a delivery for the fork, a repository no link of this vertical names,
 * and a pull request (a fork's included) starts nothing here, so a fork's code is never built
 * by a push event. Building a pull request is a maintainer's action, not this boundary's.
 *
 * Accepting uses the queue #2951 built: the result is a `SourceBuildRequest` pinning `revision`,
 * handed to `accept`, whose implementation is the builder's accepted build. The version label is
 * the whole commit (`pushBuildVersion`), and a label is unique per vertical, so an accept repeated
 * past the ledger (a claim gone stale after a lost answer) still publishes no second version.
 *
 * Wired off: the webhook route calls this behind a switch that is off, the team owner's consent is
 * the link's `pushBuilds` (#4214), and the accept is `push-build-accept.ts`, on a credential that
 * starts this one build (the dashboard's tenant credential is deliberately kept off `.../deploy` and
 * `.../builds`).
 *
 * Kept free of Cloudflare imports, like `github-webhook.ts`, so it compiles and tests under node.
 */
import {
  BUILD_ID_REUSE_MS,
  fileMatchesWorkflowPaths,
  sourceBuildRequest,
  z,
  type ProjectRepositoryStatus,
  type SourceBuildRequest,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { verifyGithubSignature } from './github-webhook.js';

const commitSha = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * GitHub's push payload lists at most this many commits; a push of more says nothing about the
 * rest, so its file list is incomplete.
 */
export const PUSH_PAYLOAD_COMMITS_MAX = 2048;

const pushPayload = z.object({
  ref: z.string().min(1),
  before: commitSha,
  after: commitSha,
  created: z.boolean().default(false),
  deleted: z.boolean().default(false),
  repository: z.object({ full_name: z.string().regex(/^[^/\s]+\/[^/\s]+$/) }),
  installation: z.object({ id: z.union([z.number().int(), z.string()]) }),
  sender: z.object({ login: z.string().min(1) }).optional(),
  commits: z.array(z.object({
    added: z.array(z.string()).default([]),
    removed: z.array(z.string()).default([]),
    modified: z.array(z.string()).default([]),
  })).default([]),
  head_commit: z.object({ id: commitSha }).nullable().optional(),
});

/** The slice of one `push` delivery the decision reads. */
export interface PushEvent {
  /** `owner/name`, exactly as GitHub reports it. */
  repo: string;
  /** The branch pushed, or `null` for any other ref (a tag). */
  branch: string | null;
  /** The pushed commit: the branch's new tip. All zeros on a deleted branch. */
  after: string;
  deleted: boolean;
  installationId: string;
  /** Who pushed, as GitHub names the sender; `null` when the payload names nobody. */
  sender: string | null;
  /**
   * Every file the listed commits add, remove or modify; `null` when the list says nothing about
   * what the push changed: GitHub listed as many commits as it ever does, or none at all (a push
   * that moved the tip without introducing a commit, a rollback among them).
   */
  files: string[] | null;
}

/**
 * Parse a webhook delivery into a push, or `null` for anything else (another event, a payload
 * that does not parse, a head commit that is not the pushed tip). `null` is "acknowledge and
 * ignore", as `parsePullRequestWebhook`'s is.
 */
export function parsePushWebhook(eventName: string, rawBody: string): PushEvent | null {
  if (eventName !== 'push') return null;
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const parsed = pushPayload.safeParse(json);
  if (!parsed.success) return null;
  const p = parsed.data;
  if (p.head_commit && p.head_commit.id !== p.after) return null;
  // No listed commits is not "nothing changed": a force push rewinding the branch, or a branch
  // created at an existing commit, moves the tip and introduces no commit, so GitHub lists none.
  const files = p.commits.length === 0 || p.commits.length >= PUSH_PAYLOAD_COMMITS_MAX
    ? null
    : [...new Set(p.commits.flatMap((c) => [...c.added, ...c.removed, ...c.modified]))];
  return {
    repo: p.repository.full_name,
    branch: p.ref.startsWith('refs/heads/') ? p.ref.slice('refs/heads/'.length) : null,
    after: p.after,
    deleted: p.deleted,
    installationId: String(p.installation.id),
    sender: p.sender?.login ?? null,
    files,
  };
}

/**
 * A vertical's explicit consent to have pushes build (#2955: opt-in per project). It names the
 * vertical and the branch consented to, so a project later moved to another branch does not carry
 * the consent with it. D-66: the team owner gives it, stored with the repository's link
 * (`push-build-consent.ts`); the link's `pushBuilds` is read as `{ slug: link.slug, branch }`.
 */
export interface PushBuildOptIn {
  slug: string;
  branch: string;
}

/** What one repository's push is judged against. */
export interface PushBuildTarget {
  /** The repo's link (`GithubRepoLinkDO`): the tenant and vertical it deploys. */
  link: { tenantId: string; slug: string; repo: string };
  /** The vertical's consent; `null` when it gave none. */
  optIn: PushBuildOptIn | null;
  /** Which repository the vertical's project builds from (#2953). */
  project: ProjectRepositoryStatus;
}

export type PushSkipReason =
  | 'not-a-branch'
  | 'branch-deleted'
  | 'not-opted-in'
  | 'other-repository'
  | 'not-a-github-project'
  | 'other-branch'
  | 'platform-push'
  | 'outside-directory';

/** A push to build: which project, at which commit, for which tenant and vertical. */
export interface PushBuild {
  tenantId: string;
  slug: string;
  projectId: string;
  repo: string;
  branch: string;
  revision: string;
}

const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A vertical's project that builds from a GitHub repository. */
export type GithubProject = Extract<ProjectRepositoryStatus, { state: 'github' }>;

/**
 * The `github` project pushes to `repo` can build, or why there is none. Its `branch` is the one
 * branch whose pushes build: the project's, whatever branch the workflow or a consent names. The
 * setup card reads this too, so what it promises is what the boundary does.
 */
export function buildableProject(
  repo: string,
  project: ProjectRepositoryStatus,
): { project: GithubProject } | { skip: 'other-repository' | 'not-a-github-project' } {
  if (project.state !== 'github') return { skip: 'not-a-github-project' };
  if (!sameRepo(`${project.owner}/${project.repo}`, repo)) return { skip: 'other-repository' };
  return { project };
}

/**
 * What any build started from a delivery for `repo` asks of the vertical, whichever event started
 * it: its consent, for the branch its project builds; the repo's link naming that repository; and
 * a `github` project for the same repository. Answers the project, or why not.
 */
export function consentedProject(
  repo: string,
  target: PushBuildTarget,
): { project: GithubProject } | { skip: 'not-opted-in' | 'other-repository' | 'not-a-github-project' | 'other-branch' } {
  const { link, optIn, project } = target;
  if (!optIn || optIn.slug !== link.slug) return { skip: 'not-opted-in' };
  if (!sameRepo(repo, link.repo)) return { skip: 'other-repository' };
  const buildable = buildableProject(repo, project);
  if ('project' in buildable && optIn.branch !== buildable.project.branch) return { skip: 'other-branch' };
  return buildable;
}

/** The whole policy, pure: build this push, or why not. */
export function decidePushBuild(
  evt: PushEvent,
  target: PushBuildTarget,
  platformActors: readonly string[],
): { build: PushBuild } | { skip: PushSkipReason } {
  const { link } = target;
  if (evt.branch === null) return { skip: 'not-a-branch' };
  if (evt.deleted) return { skip: 'branch-deleted' };
  const consent = consentedProject(evt.repo, target);
  if ('skip' in consent) return consent;
  const { project } = consent;
  if (evt.branch !== project.branch) return { skip: 'other-branch' };
  if (evt.sender !== null && platformActors.some((a) => a.toLowerCase() === evt.sender!.toLowerCase())) {
    return { skip: 'platform-push' };
  }
  if (project.directory !== '.' && evt.files !== null && !evt.files.some((f) => fileMatchesWorkflowPaths(f, project.directory))) {
    return { skip: 'outside-directory' };
  }
  return {
    build: { tenantId: link.tenantId, slug: link.slug, projectId: project.projectId, repo: evt.repo, branch: evt.branch, revision: evt.after },
  };
}

/**
 * The version label a push build releases as: the whole commit, so it is the same for every
 * delivery of one push and never collides with another commit's (never a cut of it). A semver
 * prerelease of `0.0.0`, so a CLI's next patch bump never reads it as the highest release. A
 * placeholder for the release policy #2958 owns.
 */
export const pushBuildVersion = (revision: string): string => `0.0.0-git-${revision}`;

/** The pinned revision build a push asks for, as the accepted-build queue (#2951) takes it. */
export function pushBuildRequest(build: PushBuild): SourceBuildRequest {
  return sourceBuildRequest.parse({
    version: pushBuildVersion(build.revision),
    revision: build.revision,
    tenant: build.tenantId,
    origin: { source: 'git', gitRepo: build.repo, gitCommit: build.revision, gitRef: build.branch },
  });
}

/** One project and commit, as the ledger knows it. A claim names its holder by `token`. */
export type PushLedgerEntry =
  /** `replaced`: the build a rerun claim stands in for (`claimRerun`), so a claim left by a reset can be taken over. */
  | { state: 'claimed'; at: number; token: string; replaced?: PushLedgerAccepted }
  | PushLedgerAccepted;

/** A project and commit settled with the build it became. */
export type PushLedgerAccepted = { state: 'accepted'; at: number; buildId: string };

/** A claim taken (`claimed`, the token its holder settles or releases it with), or the entry holding the key. */
export type PushClaim = { claimed: string } | { held: PushLedgerEntry };

/** The ledger's key: the project and the commit, which is what a build is once per. */
export const pushLedgerKey = (projectId: string, revision: string): string => `push-build:${projectId}:${revision}`;

/** The id a key's next build starts under, the app it is for (`tenant/slug`), and when it was made. */
interface PushBuildName { buildId: string; app: string; at: number }
const NAME_PREFIX = 'push-build-id:';
const nameKey = (key: string): string => `${NAME_PREFIX}${key}`;

/** A claim older than this is taken to have lost its accept to a reset, and may be claimed again. */
export const PUSH_CLAIM_STALE_MS = 15 * 60_000;
/** How long a settled build is remembered: past GitHub's three days of redeliverable deliveries. */
export const PUSH_LEDGER_RETAIN_MS = 7 * 24 * 60 * 60_000;

/** The slice of Durable Object storage the ledger needs. */
export interface PushLedgerStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

/**
 * The ledger over the repo link object's storage. Every claim, settle and release runs one at a
 * time through this instance, so each reads and writes the key with no other ledger change in
 * between, whatever the storage interleaves: two deliveries of one commit cannot both claim it, and
 * a holder's check of its token is the state its write lands on. One instance per object.
 */
export class PushLedger {
  #tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: PushLedgerStorage,
    private readonly opts: { staleMs?: number; retainMs?: number; token?: () => string } = {},
  ) {}

  #serial<T>(step: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(step);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  /** Whether the key is still the claim `token` holds. */
  async #heldBy(key: string, token: string): Promise<boolean> {
    const entry = await this.storage.get<PushLedgerEntry>(key);
    return entry?.state === 'claimed' && entry.token === token;
  }

  /** Claims the key, or answers the entry holding it. A claim gone stale may be taken over. */
  claim(key: string, now: number): Promise<PushClaim> {
    return this.#serial(async () => {
      const held = await this.storage.get<PushLedgerEntry>(key);
      if (held && !(held.state === 'claimed' && now - held.at > (this.opts.staleMs ?? PUSH_CLAIM_STALE_MS))) return { held };
      const token = (this.opts.token ?? (() => crypto.randomUUID()))();
      await this.storage.put(key, { state: 'claimed', at: now, token } satisfies PushLedgerEntry);
      return { claimed: token };
    });
  }

  /**
   * Records the build the claim `token` holds became, and forgets settled builds past their
   * retention. Answers false, writing nothing, when that claim was taken over since.
   */
  settle(key: string, token: string, buildId: string, now: number): Promise<boolean> {
    return this.#serial(async () => {
      if (!(await this.#heldBy(key, token))) return false;
      // Together, with no await between them: the id is this build's, and the next build gets its own.
      await Promise.all([
        this.storage.put(key, { state: 'accepted', at: now, buildId } satisfies PushLedgerEntry),
        this.storage.delete(nameKey(key)),
      ]);
      const retain = this.opts.retainMs ?? PUSH_LEDGER_RETAIN_MS;
      for (const [k, entry] of await this.storage.list<PushLedgerEntry>({ prefix: 'push-build:' })) {
        if (entry.state === 'accepted' && now - entry.at > retain) await this.storage.delete(k);
      }
      for (const [k, name] of await this.storage.list<PushBuildName>({ prefix: NAME_PREFIX })) {
        if (now - name.at > BUILD_ID_REUSE_MS) await this.storage.delete(k);
      }
      return true;
    });
  }

  /**
   * The id the build `token` claimed at `key` starts under, the same until one is settled: a start whose answer
   * was lost may have been accepted, so a redelivery, a stale claim's taker and a rerun pressed again
   * ask for that build, which the builder accepts once, and not for another. Another app's, or one past
   * the time an id may be sent again, is replaced. So is the id of the build a rerun repeats.
   */
  buildIdFor(key: string, token: string, app: string, now: number): Promise<string> {
    return this.#serial(async () => {
      const entry = await this.storage.get<PushLedgerEntry>(key);
      if (entry?.state !== 'claimed' || entry.token !== token) throw new Error('another delivery of this commit took the build over');
      const repeated = entry.replaced?.buildId;
      const named = await this.storage.get<PushBuildName>(nameKey(key));
      if (named && named.app === app && named.buildId !== repeated && now - named.at <= BUILD_ID_REUSE_MS) return named.buildId;
      const buildId = ulid();
      await this.storage.put(nameKey(key), { buildId, app, at: now } satisfies PushBuildName);
      return buildId;
    });
  }

  /** Gives the claim `token` holds up, so a redelivery may claim it again; nothing once taken over. */
  release(key: string, token: string): Promise<boolean> {
    return this.#serial(async () => (await this.#heldBy(key, token)) && this.storage.delete(key));
  }

  /**
   * Claims the key for a rerun of `buildId` (github-check-rerun.ts), only while it is settled with
   * that build: a commit the ledger has no build for, one claimed now, or one a later build has
   * superseded is answered with the entry holding it (`null` for none). The claim records the entry
   * it replaced and answers it, which `restore` puts back if the rerun is not accepted. A rerun claim
   * of the same build gone stale (a reset between the claim and its settle or restore) is taken
   * over, as `claim` takes over a push's, answering the entry the first claim replaced.
   */
  claimRerun(key: string, buildId: string, now: number): Promise<{ claimed: string; previous: PushLedgerAccepted } | { held: PushLedgerEntry | null }> {
    return this.#serial(async () => {
      const held = await this.storage.get<PushLedgerEntry>(key);
      const previous = held?.state === 'accepted'
        ? held
        : held?.state === 'claimed' && now - held.at > (this.opts.staleMs ?? PUSH_CLAIM_STALE_MS)
          ? held.replaced
          : undefined;
      if (!previous || previous.buildId !== buildId) return { held: held ?? null };
      const token = (this.opts.token ?? (() => crypto.randomUUID()))();
      await this.storage.put(key, { state: 'claimed', at: now, token, replaced: previous } satisfies PushLedgerEntry);
      return { claimed: token, previous };
    });
  }

  /** Puts `previous` back under the claim `token` holds, so a rerun not accepted leaves the build it would have repeated; nothing once taken over. */
  restore(key: string, token: string, previous: PushLedgerEntry): Promise<boolean> {
    return this.#serial(async () => {
      if (!(await this.#heldBy(key, token))) return false;
      await this.storage.put(key, previous);
      return true;
    });
  }
}

export interface PushDelivery {
  /** `X-GitHub-Event`. */
  eventName: string;
  /** `X-Hub-Signature-256`. */
  signature: string | null | undefined;
  rawBody: string;
}

export interface PushBuildDeps {
  /** The switch: off by default, and off acknowledges a push as the webhook does today. */
  enabled: boolean;
  /** The App webhook secret. */
  secret: string;
  /** The logins the platform pushes as: its GitHub App's bot (`<app-slug>[bot]`). */
  platformActors: readonly string[];
  /** The repository's link, opt-in and project, or `null` when no link names the repository. */
  target(repo: string): Promise<PushBuildTarget | null>;
  ledger: PushLedger;
  /** Accepts a pinned revision build (#2951) for the tenant's vertical under `buildId`; answers its id. */
  accept(tenantId: string, slug: string, request: SourceBuildRequest, buildId: string): Promise<{ buildId: string }>;
  now?: () => number;
}

export type PushBuildOutcome =
  | { outcome: 'unauthenticated' }
  | { outcome: 'ignored'; reason: 'off' | 'not-a-push' | 'unlinked' }
  | { outcome: 'skipped'; reason: PushSkipReason }
  | { outcome: 'duplicate'; buildId: string | null }
  | { outcome: 'accepted'; buildId: string; revision: string; version: string }
  | { outcome: 'failed'; stage: 'target' | 'accept'; detail: string };

/**
 * One delivery, through every rule above to an accepted build or the reason there is none. Only
 * `unauthenticated` (401) and `failed` (a 5xx, so the delivery shows as failed and can be
 * redelivered) are not a 2xx; everything else is a delivery handled.
 */
export async function receivePushDelivery(delivery: PushDelivery, deps: PushBuildDeps): Promise<PushBuildOutcome> {
  if (!(await verifyGithubSignature(deps.secret, delivery.rawBody, delivery.signature))) return { outcome: 'unauthenticated' };
  if (!deps.enabled) return { outcome: 'ignored', reason: 'off' };
  const evt = parsePushWebhook(delivery.eventName, delivery.rawBody);
  if (!evt) return { outcome: 'ignored', reason: 'not-a-push' };
  let target: PushBuildTarget | null;
  try {
    target = await deps.target(evt.repo);
  } catch (e) {
    return { outcome: 'failed', stage: 'target', detail: e instanceof Error ? e.message : String(e) };
  }
  if (!target) return { outcome: 'ignored', reason: 'unlinked' };
  const decision = decidePushBuild(evt, target, deps.platformActors);
  if ('skip' in decision) return { outcome: 'skipped', reason: decision.skip };
  const { build } = decision;
  const now = deps.now ?? Date.now;
  const key = pushLedgerKey(build.projectId, build.revision);
  const claim = await deps.ledger.claim(key, now());
  if ('held' in claim) return { outcome: 'duplicate', buildId: claim.held.state === 'accepted' ? claim.held.buildId : null };
  const request = pushBuildRequest(build);
  let buildId: string;
  try {
    const named = await deps.ledger.buildIdFor(key, claim.claimed, `${build.tenantId}/${build.slug}`, now());
    ({ buildId } = await deps.accept(build.tenantId, build.slug, request, named));
  } catch (e) {
    await deps.ledger.release(key, claim.claimed);
    return { outcome: 'failed', stage: 'accept', detail: e instanceof Error ? e.message : String(e) };
  }
  // A claim taken over while this accept ran keeps its own record: this build stays accepted, and a
  // second publish of the commit is refused by its version label.
  await deps.ledger.settle(key, claim.claimed, buildId, now());
  return { outcome: 'accepted', buildId, revision: build.revision, version: request.version };
}
