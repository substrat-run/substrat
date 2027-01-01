import type { StudioBuilderLogin } from './studio-builder.js';
import { z } from 'zod';
import { admissionStatus, versionOrigin } from './registry.js';
import type { HostedChanges } from './changes.js';

export const SOURCE_BYTES_MAX = 48 * 1024 * 1024;
export const SOURCE_FILES_MAX = 20_000;

/**
 * The platform's build installs with pnpm and nothing else (#2959), so a tree without its lockfile
 * could only fail there. The CLI says this before the upload and the builder before the install.
 */
export const PNPM_LOCKFILE_REQUIRED =
  'this source has no pnpm-lock.yaml at its root, and the platform installs with pnpm: run `pnpm import` to convert a package-lock.json or yarn.lock, or `pnpm install` to write a new one, then commit it';

/** Canonical relative paths only. Also used before writing a submitted tree to disk. */
export const sourcePath = z.string().min(1).max(1024).refine(
  (p) => !/[\\\x00-\x1f\x7f]/.test(p) && !p.startsWith('/') &&
    p.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && s.toLowerCase() !== '.git'),
  'expected a repository-relative path without traversal or .git',
);

export function excludedSourcePath(path: string): boolean {
  return path.split('/').some((s) => /^(?:\.git|\.aws|\.ssh|\.codex|\.agents|\.builder|node_modules|dist|dist-worker|coverage|\.wrangler|secrets)$/i.test(s) ||
    /^(?:\.env|\.dev\.vars)(?:\.|$)/i.test(s) || /^(?:\.npmrc|\.netrc|credentials)$/i.test(s) || /\.(?:pem|key|p12|pfx)$/i.test(s));
}

/** A file's content as its SHA-256, lowercase hex: how a held file is named (#4196). */
export const sourceSha256 = z.string().regex(/^[0-9a-f]{64}$/, 'expected a lowercase hex SHA-256');

/**
 * One file of a submitted tree. Its content travels inline as `base64`, or, when the platform's
 * builder already holds a file with that content, as its `sha256` alone (#4196): a held file. The
 * builder's image keeps every file of the platform checkout it was built from, named by content
 * (`apps/builder/held-store.mjs`), and writes a held file from there, checking the hash again, so the
 * tree it builds is byte for byte the tree an inline snapshot would have staged. A client offers a
 * held file only for a hash the plane listed (`GET /source-builds/held-files`, `heldSourceIndex`):
 * for an in-repo app that is nearly all the platform's own packages, which are most of its snapshot.
 */
export const sourceFile = z.object({
  path: sourcePath.refine((p) => !excludedSourcePath(p), 'credential or generated path is excluded'),
  base64: z.string().max(SOURCE_BYTES_MAX).refine((s) => s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s), 'invalid base64').optional(),
  sha256: sourceSha256.optional(),
  executable: z.boolean().default(false),
}).strict().refine((f) => (f.base64 === undefined) !== (f.sha256 === undefined), 'a source file carries exactly one of base64 or sha256');
export type SourceFile = z.infer<typeof sourceFile>;

/** The bytes a snapshot's files carry inline, as `SOURCE_BYTES_MAX` counts them: a held file carries none. */
export function inlineSourceBytes(files: readonly { path: string; base64?: string }[]): number {
  return files.reduce((bytes, file) => bytes + (file.base64?.length ?? 0), 0);
}

/**
 * The file contents the platform's builder holds (#4196), as `GET /source-builds/held-files` answers:
 * each a SHA-256 in lowercase hex. A client may send any of its files whose content hashes to one of
 * these as `{ path, sha256 }` instead of its base64. `id` names the index (a hash of the sorted
 * list), so a client and a log can say which one a push was cut against.
 */
export const heldSourceIndex = z.object({
  id: z.string().min(1).max(100),
  files: z.array(sourceSha256).max(200_000),
});
export type HeldSourceIndex = z.infer<typeof heldSourceIndex>;

/**
 * How every refusal of a held file the builder does not hold begins. A builder rolled over between
 * a client reading the index and its build staging the tree can meet one; a client that sent held
 * files and is refused in these words sends the same tree again with every file inline.
 */
export const HELD_SOURCE_UNRESOLVED = 'the builder does not hold';

export const sourceSnapshot = z.object({
  files: z.array(sourceFile).min(1).max(SOURCE_FILES_MAX),
  directory: sourcePath.or(z.literal('.')).default('.'),
}).strict().superRefine((tree, ctx) => {
  const allPaths = new Set(tree.files.map((f) => f.path.toLowerCase()));
  const paths = new Set<string>();
  let bytes = 0;
  for (const file of tree.files) {
    const folded = file.path.toLowerCase();
    if (paths.has(folded)) ctx.addIssue({ code: 'custom', message: 'duplicate source path' });
    paths.add(folded);
    bytes += file.base64?.length ?? 0;
    const parent = file.path.split('/');
    while (parent.length > 1) {
      parent.pop();
      if (allPaths.has(parent.join('/').toLowerCase())) {
        ctx.addIssue({ code: 'custom', message: 'source file conflicts with a directory' });
        break;
      }
    }
  }
  if (bytes > SOURCE_BYTES_MAX) ctx.addIssue({ code: 'custom', message: 'source snapshot exceeds upload limit' });
  const pkg = tree.directory === '.' ? 'package.json' : `${tree.directory}/package.json`;
  if (!paths.has(pkg.toLowerCase())) ctx.addIssue({ code: 'custom', message: 'build directory has no package.json' });
});
export type SourceSnapshot = z.infer<typeof sourceSnapshot>;

export const projectRepository = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('artifacts'), name: z.string().regex(/^[a-zA-Z0-9_-]+$/), remote: z.string().url(), branch: z.string().default('main') }).strict(),
  z.object({ kind: z.literal('github'), owner: z.string().regex(/^[\w-]+$/), repo: z.string().regex(/^[\w.-]+$/), branch: z.string().min(1).max(200).default('main'), directory: sourcePath.or(z.literal('.')).default('.') }).strict(),
]);
export type ProjectRepository = z.infer<typeof projectRepository>;

/**
 * A connected GitHub repository named as a vertical's project repository (#2953): the dashboard's
 * CI setup sends the branch and package directory it set the workflow up with, so the project a
 * pinned revision build fetches from is the repository the tenant connected.
 */
export const repositoryAssociation = z.object({
  owner: z.string().regex(/^[\w-]+$/),
  repo: z.string().regex(/^[\w.-]+$/),
  branch: z.string().min(1).max(200),
  directory: sourcePath.or(z.literal('.')).default('.'),
}).strict();
export type RepositoryAssociation = z.infer<typeof repositoryAssociation>;

/**
 * An association as it is asked for. Without `replaces`, a project that exists is kept as it is.
 * `replaces` is the team owner's explicit answer to that (D-66, #2953): the id of the hosted project
 * they were shown, which then builds from the named repository instead. It says nothing about a
 * project that already builds from a GitHub repository, which stays refused.
 */
export const repositoryAssociationRequest = repositoryAssociation.extend({ replaces: z.string().min(1).max(100).optional() }).strict();
export type RepositoryAssociationRequest = z.infer<typeof repositoryAssociationRequest>;

/**
 * Whether the app was made or worked on in the builder, answered only when asked for. For a hosted
 * project it is that project's own fact. With no project, or a `github` one, it is given only as `true`:
 * a project of the app's that was worked on there has been removed.
 */
const madeInBuilder = z.boolean().optional();

/**
 * Which repository a vertical's project builds from. `none`: the vertical has no project yet, and a
 * submitted source's first build would create a hosted one. `github`: the team's own repository.
 * `artifacts`: a hosted repository, which a connected GitHub repository does not replace.
 */
export const projectRepositoryStatus = z.discriminatedUnion('state', [
  z.object({ state: z.literal('none'), madeInBuilder }),
  z.object({ state: z.literal('github'), projectId: z.string().min(1), owner: z.string(), repo: z.string(), branch: z.string(), directory: z.string(), madeInBuilder }),
  z.object({ state: z.literal('artifacts'), projectId: z.string().min(1), branch: z.string(), madeInBuilder }),
]);
export type ProjectRepositoryStatus = z.infer<typeof projectRepositoryStatus>;

/**
 * What an association did. `created`: the vertical had no project, and now has a `github` one.
 * `unchanged`: its project already builds from that repository, branch and directory. `repointed`:
 * its hosted project builds from that repository from now on, which only a request naming the project
 * (`replaces`) does. `refused`: its project is kept as it is; `reason` says why.
 */
export const repositoryAssociationResult = z.object({
  outcome: z.enum(['created', 'unchanged', 'repointed', 'refused']),
  status: projectRepositoryStatus,
  reason: z.string().optional(),
});
export type RepositoryAssociationResult = z.infer<typeof repositoryAssociationResult>;

const sourceBuildFields = {
  version: z.string().min(1).max(100),
  name: z.string().min(1).max(200).optional(),
  origin: versionOrigin.optional(),
  revision: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  tenant: z.string().min(1).optional(),
  allowFork: z.boolean().default(false),
  allowUnservedUi: z.boolean().default(false),
  allowUnsweptSchedules: z.boolean().default(false),
  requireDataLossCheck: z.boolean().default(false),
};

export const sourceBuildRequest = z.object({ ...sourceBuildFields, snapshot: sourceSnapshot.optional() })
  .strict().refine((v) => Boolean(v.snapshot) !== Boolean(v.revision), 'supply exactly one of snapshot or revision');
export type SourceBuildRequest = z.infer<typeof sourceBuildRequest>;

/**
 * Every field of a build request but its snapshot: what the control plane decides a push by (who
 * it acts for, which app, which version) and judges without holding the snapshot when the client
 * sends the snapshot last (`SOURCE_SNAPSHOT_HEADER`).
 */
export const sourceBuildScalars = z.object(sourceBuildFields).strict();
export type SourceBuildScalars = z.infer<typeof sourceBuildScalars>;

/** A parsed request's scalars, in the shape `sourceBuildScalars` parses to. */
export function sourceBuildScalarsOf(request: SourceBuildRequest): SourceBuildScalars {
  const { snapshot: _snapshot, ...scalars } = request;
  return scalars;
}

/** Whether two sets of scalars say the same thing, key order aside. */
export function sameSourceBuildScalars(a: SourceBuildScalars, b: SourceBuildScalars): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).map(([k, v]) => [k, canonical(v)]));
    }
    return value;
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

/**
 * A client that writes `snapshot` as the request's last key says so with this header set to
 * `SOURCE_SNAPSHOT_LAST`. The control plane then parses only the scalars before the snapshot and
 * streams the body on to the builder, checking its shape as it passes, instead of holding the
 * snapshot, which runs to tens of MB, parsed. A request without the header is read whole, as before.
 */
export const SOURCE_SNAPSHOT_HEADER = 'x-substrat-snapshot';
export const SOURCE_SNAPSHOT_LAST = 'last';

/**
 * The largest request body streamed on with its snapshot last: the snapshot's own cap
 * (`SOURCE_BYTES_MAX`, its files' base64) and room for its paths, the JSON around them and the
 * scalars. The builder still holds the base64 to `SOURCE_BYTES_MAX` when it parses the request.
 */
export const SOURCE_REQUEST_BYTES_MAX = SOURCE_BYTES_MAX + 8 * 1024 * 1024;

/**
 * How the control plane sends the builder a snapshot to accept without either of them holding it
 * (`SourceBuildService.acceptStream`): one line of JSON, `{ slug, scalars }`, then the snapshot's JSON
 * byte for byte as the client sent it, then `SOURCE_STREAM_END`. JSON holds no raw NUL, so a body cut
 * short, its client gone or refused midway, is told from a whole one by its last byte.
 */
export const SOURCE_STREAM_TYPE = 'application/x-substrat-source';
export const SOURCE_STREAM_END = 0x00;

/** The indexes and triggers the app's migrations lose. For a warning only, so a list that is no list is read as none. */
const lostObjects = z
  .array(z.object({ key: z.string(), type: z.enum(['index', 'trigger']), unique: z.boolean(), name: z.string(), table: z.string() }))
  .optional()
  .catch(undefined);

/** What a build's data-loss replay (#2321) came to, as a release reports it. */
export const sourceDataLossCheck = z.discriminatedUnion('status', [
  z.object({ status: z.literal('passed'), authored: z.number().int().nonnegative(), lostObjects }),
  z.object({ status: z.literal('skipped'), why: z.string() }),
  z.object({
    status: z.literal('incomplete'),
    authored: z.number().int().nonnegative(),
    notReplayed: z.number().int().nonnegative(),
    key: z.string(),
    message: z.string(),
    /** Migrations passed over, the ones after them judged. A builder older than this names none. */
    skipped: z.array(z.object({ key: z.string(), message: z.string() })).optional(),
    lostObjects,
  }),
]);

/**
 * The most a hosted build's release may hold, as bytes summed over its parts (#2931). The builder refuses a larger one, and it
 * decodes each release in memory several times over, so a release near it is the one a memory reset takes.
 */
export const RELEASE_BYTES_MAX = 24 * 1024 * 1024;
/** The size from which the platform files a finding on a release, before the builder would refuse it: half of {@link RELEASE_BYTES_MAX}. */
export const RELEASE_BYTES_WARN = RELEASE_BYTES_MAX / 2;

export const sourceBuildResult = z.object({
  projectId: z.string().min(1),
  revision: z.string().regex(/^[0-9a-f]{40}$/),
  dataLoss: sourceDataLossCheck,
  /**
   * The heap the app's module scope leaves after a collection, in MB, when the build could measure it. It only feeds a warning,
   * so a value that is no size is read as none and never refuses the release.
   */
  startupHeapMB: z.number().positive().optional().catch(undefined),
  /** The release's bytes, summed over its parts (#2931). Feeds a staff finding only, so a value that is no size is read as none. */
  releaseBytes: z.number().int().positive().optional().catch(undefined),
  /** What the build's meter records (#2946): the time it worked, queue left out. A builder older than this sends none. */
  usage: z.object({ buildId: z.string().min(1), ms: z.number().int().nonnegative() }).optional(),
});

/**
 * The builder's answer to a build it accepted without a waiting client (#2951): the id its record
 * is read by. The build then runs by itself to an outcome on that record.
 */
export const sourceBuildAccepted = z.object({ buildId: z.string().min(1) });
export type SourceBuildAccepted = z.infer<typeof sourceBuildAccepted>;

/**
 * The version an accepted build's release became, as the control plane answered the builder's
 * hand-over (#2951): its id, and its admission when published. A private vertical's version admits
 * itself; any other waits for the admit checkpoint, as a waited-for push's does.
 */
export const sourceBuildPublished = z.object({
  versionId: z.string().min(1),
  admission: admissionStatus,
  /**
   * What the release's data-loss replay came to, and the deploy's advisory warnings, as the
   * control plane answered them: what `substrat push` prints after a waited-for deploy, kept so a
   * push following an accepted build prints the same. Absent from a builder older than that.
   */
  dataLoss: sourceDataLossCheck.optional(),
  warnings: z.array(z.string()).optional(),
});
export type SourceBuildPublished = z.infer<typeof sourceBuildPublished>;

/**
 * The `Prefer` token a deploy client sends to have `POST /verticals/:slug/deploy` accept the build
 * and answer at once (RFC 7240), instead of answering once it has built and published. A control
 * plane that cannot accept one ignores it and answers as it always has, which is what keeps a
 * client asking for it working against an older one; it says it honoured it in `Preference-Applied`.
 */
export const RESPOND_ASYNC = 'respond-async';

/**
 * The header a deploy client names itself in on `POST /verticals/:slug/deploy` (D-66): `cli/<version>`
 * from `substrat push`, `studio` from the builder studio. The control plane records it beside whether
 * the build was waited for or accepted, which is what tells when a waited-for build is still asked
 * for and by which CLI: the CLI's default changes, and the waited-for path is retired, on that count.
 * A CLI released before the header sends none, so a push without it is read as one of those. It is
 * a label the client chooses, never an authority: nothing is decided on it.
 */
export const DEPLOY_CLIENT_HEADER = 'x-substrat-deploy-client';

/** Who sent a deploy, as its header says; `unnamed` without one, `unrecognised` for any other value. */
export type DeployClient =
  | { client: 'cli'; version: string | null }
  | { client: 'studio' | 'unnamed' | 'unrecognised'; version: null };

/** The header's value for a deploy client. */
export const deployClientHeader = (client: 'cli' | 'studio', version?: string): string =>
  version ? `${client}/${version}` : client;

/** Reads `DEPLOY_CLIENT_HEADER`. A version is kept only in a semver's characters, at most 64 of them. */
export function deployClientOf(value: string | null | undefined): DeployClient {
  if (value === null || value === undefined || value.trim() === '') return { client: 'unnamed', version: null };
  const m = /^(cli|studio)(?:\/([0-9A-Za-z.+-]{1,64}))?$/.exec(value.trim());
  if (!m) return { client: 'unrecognised', version: null };
  return m[1] === 'cli' ? { client: 'cli', version: m[2] ?? null } : { client: 'studio', version: null };
}

/**
 * The deploy route's 202 when it accepted the build (#2951): the build's id, the registry id it
 * deploys as, and `status`, the path (from the API root) its progress is read at.
 */
export const sourceDeployAccepted = z.object({
  buildId: z.string().min(1),
  slug: z.string().min(1),
  status: z.string().min(1),
});
export type SourceDeployAccepted = z.infer<typeof sourceDeployAccepted>;

/**
 * Where an accepted deploy has got to, as `GET /verticals/:slug/deploy/:buildId` answers it: what a
 * client following the build reads, never the build's own record, whose output is staff's.
 * `publishing` is a build that built and whose release is being handed to the control plane;
 * `published` carries the version as a waited-for deploy answers it; `failed` carries the sentence a
 * waited-for deploy would have refused with.
 */
export const sourceDeployProgress = z.discriminatedUnion('state', [
  z.object({ state: z.literal('building'), buildId: z.string().min(1) }),
  z.object({ state: z.literal('publishing'), buildId: z.string().min(1) }),
  z.object({
    state: z.literal('published'),
    buildId: z.string().min(1),
    release: z.object({
      id: z.string().min(1),
      verticalSlug: z.string().min(1),
      version: z.string().min(1),
      admission: admissionStatus,
      deploymentRef: z.string().nullable(),
      dataLoss: sourceDataLossCheck.optional(),
      warnings: z.array(z.string()).optional(),
    }).passthrough(),
  }),
  z.object({ state: z.literal('failed'), buildId: z.string().min(1), detail: z.string().min(1) }),
]);
export type SourceDeployProgress = z.infer<typeof sourceDeployProgress>;

export interface ProjectRecord {
  id: string;
  slug: string;
  name: string;
  repository: ProjectRepository;
  directory: string;
  revision?: string;
  createdAt: string;
  updatedAt: string;
}

/** Private service result: these parts never come from a public release upload. */
export interface BuiltSource {
  form: FormData;
  projectId: string;
  revision: string;
  dataLoss: z.infer<typeof sourceBuildResult>['dataLoss'];
  startupHeapMB?: z.infer<typeof sourceBuildResult>['startupHeapMB'];
  releaseBytes?: z.infer<typeof sourceBuildResult>['releaseBytes'];
  usage?: z.infer<typeof sourceBuildResult>['usage'];
}

/**
 * A hosted build's own record, as the builder stores it (#2931). `interrupted` is a build the
 * agent never answered for; `slug` is null when it stopped before writing a record of its own.
 */
export const sourceBuildRecord = z.object({
  buildId: z.string().min(1),
  slug: z.string().nullable(),
  outcome: z.enum(['building', 'built', 'failed', 'interrupted']),
  steps: z.array(z.object({
    step: z.string(),
    startedAt: z.string(),
    commands: z.array(z.object({ command: z.string(), exitCode: z.number(), ms: z.number(), output: z.string().optional() })),
  })),
  detail: z.string().optional(),
  interruption: z.string().optional(),
  /** An accepted build's release, once the control plane published it. Absent on a waited-for build. */
  published: sourceBuildPublished.optional(),
});
export type SourceBuildRecord = z.infer<typeof sourceBuildRecord>;

/**
 * One build as its own team reads it (D-66, #2957): what a check run's link opens. It is the record
 * without what is the platform's: what stopped an `interrupted` build is said by the outcome alone,
 * and a step that keeps no output shows how long it took and not its commands, since those are the
 * platform's own work on the repository. `detail` and a command's `output` carry what the team's
 * code printed, so a reader who may not see that is given neither.
 */
export const teamBuild = z.object({
  buildId: z.string().min(1),
  slug: z.string().nullable(),
  outcome: z.enum(['building', 'built', 'failed', 'interrupted']),
  startedAt: z.string().nullable(),
  steps: z.array(z.object({
    step: z.string(),
    startedAt: z.string(),
    ms: z.number(),
    failed: z.boolean(),
    commands: z.array(z.object({ command: z.string(), exitCode: z.number(), ms: z.number(), output: z.string().nullable() })),
  })),
  /** Why a failed build failed, as the push that asked for it was told. */
  detail: z.string().nullable(),
  /** The version the build was published as, once it was. */
  version: z.object({ id: z.string(), admitted: z.boolean() }).nullable(),
});
export type TeamBuild = z.infer<typeof teamBuild>;

/** A build's record as its team reads it. */
export function teamBuildOf(record: SourceBuildRecord): TeamBuild {
  return {
    buildId: record.buildId,
    slug: record.slug,
    outcome: record.outcome,
    startedAt: record.steps[0]?.startedAt ?? null,
    steps: record.steps.map(({ step, startedAt, commands }) => ({
      step,
      startedAt,
      ms: commands.reduce((ms, c) => ms + c.ms, 0),
      failed: commands.some((c) => c.exitCode !== 0),
      commands: commands.flatMap(({ command, exitCode, ms, output }) => (output === undefined ? [] : [{ command, exitCode, ms, output }])),
    })),
    detail: record.outcome === 'failed' ? record.detail ?? null : null,
    version: record.published ? { id: record.published.versionId, admitted: record.published.admission === 'admitted' } : null,
  };
}

/** The dashboard path a build's page is at: what a check run links to, and the dashboard's router reads back. */
export const BUILD_PAGE = 'build';
export const buildPagePath = (tenantId: string, buildId: string): string =>
  `/${BUILD_PAGE}?${new URLSearchParams({ team: tenantId, id: buildId }).toString()}`;

/**
 * The packages a hosted build runs with (#3503). A source build runs the CLI and contracts the
 * builder was deployed with, never the ones in the commit it builds, so what the build decides —
 * the compatibility date, the platform entry, the push gates — is theirs. A deploy that must be
 * built by the release it ships compares these with its own checkout before it pushes.
 */
export const sourceBuilderToolchain = z.object({
  cli: z.string().min(1),
  contracts: z.string().min(1),
});
export type SourceBuilderToolchain = z.infer<typeof sourceBuilderToolchain>;

/**
 * The platform's own switches a build depends on, in the order each needs the one before it
 * (scope-facets.md §9): the supervised scopes, the routes facet, the platform's own host. The control
 * plane and the build service each hold them in their own environment, and a release is built by one
 * and uploaded by the other, so they have to agree.
 */
export const PLATFORM_SWITCHES = ['SCOPE_FACETS', 'ROUTES_FACETS', 'PLATFORM_HOST'] as const;
export type PlatformSwitch = (typeof PLATFORM_SWITCHES)[number];

/**
 * Sent by the control plane with every request to the build service: which of `PLATFORM_SWITCHES` are
 * on in the control plane's own environment for the app the request builds, comma-separated, empty when none
 * is (`SCOPE_FACETS` may name apps there). The build service
 * refuses a request whose switches it does not share before anything is built, naming the setting
 * (`platformSwitchesDisagreement`). Absent, a control plane from before it, nothing is compared.
 */
export const PLATFORM_SWITCHES_HEADER = 'x-substrat-platform-switches';

/** The header's value for an environment: the switches that are `on`, in `PLATFORM_SWITCHES` order. */
export function platformSwitchesHeaderValue(env: Partial<Record<PlatformSwitch, string | undefined>>): string {
  return PLATFORM_SWITCHES.filter((name) => env[name] === 'on').join(',');
}

/**
 * Where the control plane's switches (the header's value) and the build service's own part company, one
 * sentence for the platform's operator for each switch that does, none for one that agrees. `setOn` is
 * what the build service has `on`, as it was set (a prerequisite is judged by its own switch, since an
 * app that declares the form needs it declares the prerequisite too). A switch the control plane has
 * off and the build service has on is a disagreement for the two the platform has set in no
 * environment before (`ROUTES_FACETS`, `PLATFORM_HOST`), whose release would be refused at upload.
 * `SCOPE_FACETS` is judged one way only: a build service has long been set for it beside a plane that
 * is not, and a build of supervised scopes it ships is refused at upload by the plane all the same.
 */
export function platformSwitchDisagreements(
  header: string,
  setOn: Readonly<Record<PlatformSwitch, boolean>>,
): Partial<Record<PlatformSwitch, string>> {
  const plane = new Set(header.split(',').map((name) => name.trim()).filter((name) => name !== ''));
  const found: Partial<Record<PlatformSwitch, string>> = {};
  for (const name of PLATFORM_SWITCHES) {
    if (plane.has(name) && !setOn[name]) {
      found[name] = `${name} is on in the control plane and not in the build service: set it in both, or turn it off in both.`;
    } else if (name !== 'SCOPE_FACETS' && setOn[name] && !plane.has(name)) {
      found[name] = `${name} is on in the build service and not in the control plane: set it in both, or turn it off in both.`;
    }
  }
  return found;
}

/**
 * The scope a build or a read of one is for (D-94), where the caller may build for that scope alone.
 * The studio keeps such a person's projects apart from their tenant's, in a workspace of the scope's
 * own, so the builder has to be told which one holds the source.
 */
export const BUILT_FOR_SCOPE_HEADER = 'x-substrat-built-for-scope';

/**
 * Sent with a build its caller waits for, by a control plane that says when it is over
 * (`SourceBuildService.over`): the builder starts no newer build of the same vertical until then, so
 * one whose publish waits on the app's answer (#4443) is not overtaken. Absent, a build's place ends
 * with its answer.
 */
export const KEEPS_PLACE_HEADER = 'x-substrat-keeps-place';

/**
 * The audited actor whose push an accepted build is: sent by the control plane that verified it, kept
 * with the build, and named back at the hand-over, so the release is recorded as published by them
 * and not by the builder. The control plane takes it from the platform's own service actor alone.
 */
export const PUSHED_BY_HEADER = 'x-substrat-pushed-by';

/**
 * The id a build is known by. The control plane sends it when the caller's credential names the one
 * build it starts (D-66): the builder accepts an id once and answers a repeat with the same build.
 * Absent, the builder names the build itself.
 */
export const BUILD_ID_HEADER = 'x-substrat-build-id';

/**
 * How long after naming a build its id may be sent again: what the caller that named it holds itself
 * to, and what the builder remembers an accepted id past, so an id never starts a second build.
 */
export const BUILD_ID_REUSE_MS = 7 * 24 * 60 * 60_000;

/** Whose push an accepted build is, as the control plane judged it when it accepted the build. */
export interface SourcePush {
  actor: string;
  /** The one scope the pusher may build for (D-94); absent for anybody else. */
  builtForScope?: string;
  /** With `builtForScope`: the login the app is asked about again before the release is published (#4443). */
  login?: StudioBuilderLogin;
  /** The id to accept the build under (D-66), so accepting it again starts nothing; absent, the builder picks one. */
  buildId?: string;
}

export interface SourceBuildService {
  /**
   * The package versions the builder builds with; null when the builder does not say (one from
   * before #3503). Optional for the same reason on the control plane's side.
   */
  toolchain?(): Promise<SourceBuilderToolchain | null>;
  /**
   * The file contents the builder holds (#4196), which a push may name by SHA-256 instead of
   * sending; null when the builder lists none (switched off, or from before #4196). Optional: a
   * service without it lists none, and a client then sends every file inline.
   */
  heldFiles?(): Promise<HeldSourceIndex | null>;
  /**
   * `received` is the request JSON exactly as the client sent it, `request` being what it parsed to.
   * Given it, the service forwards those bytes rather than serialising `request` again, and reads
   * `request` for its `revision` alone, so a caller may leave the parsed snapshot out of it. A
   * snapshot runs to tens of MB, and the control plane holding it parsed, serialised again and
   * encoded all at once went over its isolate's memory limit on a push.
   *
   * `builtForScope` (here and on the reads below) names the scope whose workspace holds the source,
   * for a caller that may build for that scope alone (D-94).
   */
  build(tenantId: string, slug: string, request: SourceBuildRequest, received?: string, builtForScope?: string): Promise<BuiltSource>;
  /**
   * Accepts a build of a pinned revision or a submitted snapshot and answers at once; the build runs
   * to an outcome on its record (`record`) with nobody waiting (#2951). A snapshot is kept by the
   * builder before it answers, so every start, a restart after a reset included, builds the same
   * tree. Once built, the builder keeps the release and hands it to the control plane, which
   * publishes it as a deploy does and meters its minutes. Optional: a service from before it has
   * none, and one from before snapshots were accepted refuses a snapshot with a 400.
   *
   * Whose `push` it is stays with the build and is named at the hand-over: the release is recorded as
   * that actor's and, with a scope, judged within its bounds (D-94). A builder that would lose the
   * scope refuses the build.
   */
  accept?(tenantId: string, slug: string, request: SourceBuildRequest, push: SourcePush): Promise<SourceBuildAccepted>;
  /**
   * `accept` for a snapshot the caller has not parsed, of any size the contract allows: `snapshot` is
   * its JSON as the client sent it, checked by the caller as it streams (one it refuses errors the
   * stream, and nothing is accepted), and `scalars` the rest of the request. The builder keeps it as
   * it arrives and parses it in the build, so a snapshot the contract refuses fails the build rather
   * than the accept. Optional: without it, only what `accept` takes is accepted.
   */
  acceptStream?(tenantId: string, slug: string, scalars: SourceBuildScalars, snapshot: ReadableStream<Uint8Array>, push: SourcePush): Promise<SourceBuildAccepted>;
  /**
   * A build of a request whose snapshot the caller has not parsed: `body` is the request JSON as the
   * client sent it, snapshot last, checked by the caller as it streams (a body it refuses errors the
   * stream, so the builder never reads a whole one), and `scalars` what the caller parsed from the
   * bytes before the snapshot and judged the push by. The builder parses the same bytes and refuses
   * a request whose scalars differ from these. Optional: a service without it is sent the body read
   * whole (`build`).
   */
  buildStream?(tenantId: string, slug: string, scalars: SourceBuildScalars, body: ReadableStream<Uint8Array>, builtForScope?: string): Promise<BuiltSource>;
  /**
   * Says a build made for a scope with `build` or `buildStream` is published, or ended without it
   * (`KEEPS_PLACE_HEADER`). Optional: a service without it keeps no place past a build's answer.
   */
  over?(tenantId: string, buildId: string, builtForScope: string): Promise<void>;
  projects(tenantId: string, request: Request): Promise<Response>;
  /** Null when the tenant's builder, or the named scope's workspace, holds no record of that build. */
  record(tenantId: string, buildId: string, builtForScope?: string): Promise<SourceBuildRecord | null>;
  /** The tenant's studio project for `slug` and its open chat branches; `repository: null` when it keeps none. */
  changes(tenantId: string, slug: string): Promise<HostedChanges>;
  /** One tenant's project repository metadata, without access credentials or chat history. */
  repositories?(tenantId: string): Promise<Array<{ slug: string; status: ProjectRepositoryStatus }> | undefined>;
  /**
   * Which repository the tenant's project for `slug` builds from (#2953), and, given an
   * association, the `github` project created for it when there was none. An existing project is
   * never re-pointed. Optional: a control plane given a service without it answers 501.
   */
  repository?(
    tenantId: string, slug: string, association?: RepositoryAssociationRequest,
    /** `madeInBuilder` asks for that field of the status, which costs the builder a read of the project's chats. */
    asks?: { madeInBuilder?: boolean },
  ): Promise<RepositoryAssociationResult>;
  /**
   * The studio workspace kept for one scope (D-94), which is deleted when the scope is reaped. Both
   * refuse while a turn or a build runs in it, for the caller to repeat, and a workspace that holds
   * nothing answers as any other. Optional: a service without it keeps no such workspace.
   */
  scopeWorkspace?: {
    /** Refuse while anything runs in it, changing nothing: asked before the scope's data goes. */
    assertIdle(tenantId: string, scopeId: string): Promise<void>;
    /** Delete it, its source and chats included. */
    remove(tenantId: string, scopeId: string): Promise<void>;
  };
  /**
   * #4379: a tenant's own studio workspace, which goes once the tenant is reaped. The builder asks the
   * control plane itself whether the tenant is reaped and refuses any other, so a wrong or replayed
   * call deletes nothing. Absent where the control plane was given no build service, which then keeps
   * no workspace to delete.
   */
  tenantWorkspace?: {
    /** The dry run: what a removal would take, read and nothing else. Any tenant. */
    contents(tenantId: string): Promise<unknown>;
    /** Delete it, its source and chats included. Throws while anything runs there, or the builder refuses or cannot be reached. */
    remove(tenantId: string): Promise<void>;
  };
}

/**
 * A platform build reported to GitHub as check runs (#2957): one run per stage, so a repository's
 * branch rule can require each. `build` is the release as a whole, the platform's own gates
 * included; `typecheck` and `test` are the project's own scripts, reported only once they ran
 * (#2956). Names are what a branch rule names, so they never change.
 */
export const CHECK_RUN_STAGES = ['build', 'typecheck', 'test'] as const;
export type CheckRunStage = (typeof CHECK_RUN_STAGES)[number];
export const checkRunName = (stage: CheckRunStage): string => `substrat/${stage}`;

/**
 * A check run's `external_id`: the build it reports and the stage, `<buildId>:<stage>`. The builder
 * writes it, so a repeated report updates the run the first created; and a rerun asked for on
 * GitHub carries it back, which is how the rerun finds the build it repeats (#2957).
 */
export const checkRunExternalId = (buildId: string, stage: CheckRunStage): string => `${buildId}:${stage}`;

/**
 * The build and stage an `external_id` names, or `null` for one the builder did not write: no
 * build, or a stage that is not one of `CHECK_RUN_STAGES`. The stage follows the last `:`, so a
 * build id holding one is read whole.
 */
export function parseCheckRunExternalId(externalId: string): { buildId: string; stage: CheckRunStage } | null {
  const cut = externalId.lastIndexOf(':');
  if (cut <= 0) return null;
  const stage = externalId.slice(cut + 1);
  if (!(CHECK_RUN_STAGES as readonly string[]).includes(stage)) return null;
  return { buildId: externalId.slice(0, cut), stage: stage as CheckRunStage };
}

/** GitHub's own cap on a check run's `output.text` and `output.summary`. */
export const CHECK_RUN_TEXT_MAX = 65_535;

/**
 * One stage's state, as the builder maps it from a build's record. `summary` and `title` are the
 * platform's own sentences and never a command's output: a public repository's checks are read by
 * anyone. `logTail` is the stage's kept output, which the control plane writes to `output.text`
 * only for a private repository. `externalId` (`<buildId>:<stage>`) is what makes a report an
 * upsert: a repeat updates the run the first created.
 */
export const githubCheckRunReport = z.object({
  stage: z.enum(CHECK_RUN_STAGES),
  externalId: z.string().min(1).max(100),
  status: z.enum(['queued', 'in_progress', 'completed']),
  conclusion: z.enum(['success', 'failure']).optional(),
  startedAt: z.string().datetime().optional(),
  completedAt: z.string().datetime().optional(),
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(4000),
  logTail: z.string().max(CHECK_RUN_TEXT_MAX).optional(),
}).strict().refine((r) => (r.status === 'completed') === (r.conclusion !== undefined), 'a completed run carries a conclusion, and only a completed one');
export type GithubCheckRunReport = z.infer<typeof githubCheckRunReport>;

/** What the builder asks the control plane to report on one commit of a tenant's connected repository. */
export const githubCheckRunsRequest = z.object({
  tenantId: z.string().min(1),
  owner: z.string().regex(/^[\w-]+$/),
  repo: z.string().regex(/^[\w.-]+$/),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
  runs: z.array(githubCheckRunReport).min(1).max(CHECK_RUN_STAGES.length),
}).strict();
export type GithubCheckRunsRequest = z.infer<typeof githubCheckRunsRequest>;

/**
 * The control plane's answer. `reported`: each run created or updated, with GitHub's id.
 * `needs-permission`: the installation was approved before the App asked for `Checks: write`, so a
 * token naming it is refused; retrying cannot fix that until the tenant re-approves the App.
 */
export const githubCheckRunsAnswer = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('reported'),
    runs: z.array(z.object({ stage: z.enum(CHECK_RUN_STAGES), id: z.number().int(), action: z.enum(['created', 'updated']) })),
  }),
  z.object({ outcome: z.literal('needs-permission'), detail: z.string() }),
]);
export type GithubCheckRunsAnswer = z.infer<typeof githubCheckRunsAnswer>;
