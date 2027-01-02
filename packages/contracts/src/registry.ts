import { z } from 'zod';
import { instant, permissionKey, scopeId, tenantId, verticalSlug } from './ids.js';
import { envVarSpec, capability, lifecycleHold } from './manifest.js';
import { declaredSurface } from './routing.js';
import { platformScriptCollision, platformScriptRefusal } from './script-names.js';
import { verticalConnectorDeclarations } from './vertical-connector.js';

/**
 * The vertical + version registry (#31 step 1; D-33's milestone one).
 *
 * Today a scope carries a nullable `vertical` STRING — a label nothing validates and
 * nothing can be pinned to. That is enough to say "this scope runs Callout" and not
 * enough to say *which Callout*, which is what dev/staging/prod and preview
 * deployments are: the same vertical at different versions.
 *
 * The registry makes a version a real record with digests, so promotion can compare
 * two of them, and an admission status, so **push is not live**.
 */

/**
 * One period of a vertical slug's ownership (#2501): who owned it, from when, until when. A slug is
 * registered with its owner and never changes owner in place (a re-registration under another owner
 * is refused), so a period opens when the slug is registered and closes when it is deleted; a slug
 * registered again after a delete, perhaps by another tenant, opens a new one. `until` null is the
 * registration that stands now. This is what bills a past period to the builder who owned the
 * vertical then: `verticals.owner_tenant` only says who owns it today.
 */
export const verticalOwnerPeriod = z.object({
  slug: verticalSlug,
  /** The owning tenant; null = platform-owned. */
  owner: tenantId.nullable(),
  since: instant,
  until: instant.nullable(),
});
export type VerticalOwnerPeriod = z.infer<typeof verticalOwnerPeriod>;

/** `GET /verticals/:slug/owners` (#2501): every period of the slug's ownership, oldest first. */
export const verticalOwnersReading = z.object({
  slug: verticalSlug,
  owners: z.array(verticalOwnerPeriod),
});
export type VerticalOwnersReading = z.infer<typeof verticalOwnersReading>;

/**
 * One earlier major of a listed app, still served beside the newer one (K-65, #3539). Its scopes
 * keep their data on `ref`, which runs `versionId`; `doClasses` and `migrationTag` are the base the
 * script's next upload diffs against, as `verticalServingState` is for the current major.
 *
 * `endsAt` is at least 90 days after `supersededAt`, the moment the next major was first served
 * (K-65), later when the publisher stated so. What happens to an install still on it at that date
 * is not decided (K-65, "Not decided here").
 *
 * `released` is the last release served into this major on its own script: the version the script
 * ran before it, and when it landed. It is what the notice to an install on this major names as its
 * update, with K-33's badge (K-65). Absent until a release lands into the major after it was
 * superseded, and on an entry written before the field was recorded.
 */
export const earlierMajor = z.object({
  major: z.number().int().nonnegative(),
  ref: z.string().min(1),
  versionId: z.string().min(1),
  doClasses: z.array(z.string().min(1)),
  migrationTag: z.string().min(1),
  supersededAt: instant,
  endsAt: instant,
  released: z.object({ fromVersionId: z.string().min(1), at: instant }).optional(),
});
export type EarlierMajor = z.infer<typeof earlierMajor>;
/** The `verticals.earlier_majors` column's shape: oldest first. */
export const earlierMajors = z.array(earlierMajor);

/** K-65: the least a major is served after the next one is released. */
export const MAJOR_END_MIN_DAYS = 90;

/** Where a vertical came from. `builtin` is one we ship; the others are a customer's. */
export const verticalSource = z.enum(['builtin', 'git', 'cli']);
export type VerticalSource = z.infer<typeof verticalSource>;

export const vertical = z.object({
  slug: verticalSlug, // stable, human-readable; `<tenantSlug>/<name>` for a builder, bare for platform
  name: z.string().min(1),
  source: verticalSource,
  /**
   * The tenant that OWNS this vertical (builder-plane.md). `null` = platform-owned —
   * a first-party vertical (Callout, the dashboard). A builder-pushed vertical is owned
   * by the pushing tenant, and its slug is prefixed `<tenant>/<name>`. Ownership is the
   * gate for who may push new versions of it + manage its non-prod channels (Phase 2).
   */
  ownerTenant: tenantId.nullable(),
  /**
   * The vertical's declared environment (its `moduleManifest.envSpec`), carried on the
   * registry so a host/console can render a config form for ANY registered vertical —
   * a bundled builtin or a pushed builder vertical — without loading its code. Optional
   * and additive (D-28): a vertical that declares no config omits it. This is what makes
   * "opt into a settings form by declaring `envSpec` in your manifest" flow automatically.
   */
  envSpec: z.array(envVarSpec).optional(),
  /**
   * Registry-driven install (marketplace-publish.md §3) — carried on push from the manifest,
   * so the dashboard installs a vertical without a hardcoded catalog entry. `entitlements` +
   * `ownerGrants` are what an install grants (scope-provisioning verticals); `provides` /
   * `requires` are the capabilities the connection store wires (§4). All additive (D-28);
   * stored as one `install_spec` json column adapter-side.
   */
  entitlements: z.array(z.string()).optional(),
  ownerGrants: z.array(permissionKey).optional(),
  provides: z.array(capability).optional(),
  requires: z.array(capability).optional(),
  /**
   * The vertical-defined connectors its latest push declared (vertical-connectors.md §7.2), as
   * `requires` is carried: what the dashboard renders a credential form from. The platform RUNS a
   * connector from the running version's stored manifest, never from this. Optional and additive.
   */
  connectors: verticalConnectorDeclarations.optional(),
  /**
   * The surfaces the vertical declares it serves (K-26 multi-surface; labels only —
   * nothing platform-side branches on them). Rides the same install_spec bag as the
   * fields above: a hostname-binding picker for the dashboard, and a push-time warning
   * when a bound surface vanishes from a new version's declaration. Optional and
   * additive (D-28); free-text surfaces stay valid for a vertical that declares none.
   */
  surfaces: z.array(declaredSurface).optional(),
  /**
   * Published to the PUBLIC marketplace (marketplace-publish.md §2/§5). `false` = private to
   * its `ownerTenant`. First-party verticals are seeded `true`; a builder vertical flips it via
   * the staff-reviewed publish action (a later phase). Its own column adapter-side — set on
   * insert, NEVER touched by a re-push refresh of a `git`/`cli` vertical, so re-pushing a
   * published vertical can't silently unpublish it (publish is a distinct action from push).
   * For a BUILTIN vertical it IS refreshed on re-registration: there `listed` is seed
   * metadata (derived from the catalog's `connected` flag), and the re-seed each boot must
   * be able to list a row first registered before it was listable.
   */
  listed: z.boolean().default(false),
  /**
   * A builder's pending PUBLISH REQUEST (marketplace-publish.md §5) — when the owner asked for
   * the vertical to be listed, awaiting staff review. `null` = no request (or already
   * resolved). Set by `requestPublish`; cleared when staff `setVerticalListed`.
   */
  publishRequestedAt: instant.nullish(),
  /**
   * New installs BLOCKED — the staff kill-switch for a vertical that should take no
   * more instances (deprecated, misbehaving, or being retired). Orthogonal to
   * `listed` (visibility): a blocked vertical is hidden from the install catalog AND
   * the control plane refuses to provision an instance of it, for everyone including
   * its owner. Existing scopes keep running untouched — this gates provisioning, not
   * serving. Never set at registration; flipped by staff (`setVerticalInstallsBlocked`).
   */
  installsBlocked: z.boolean().default(false),
  /**
   * The DECLARED provisioner intent (#455, the request half of #412's capability): the
   * target verticals this manager provisions tenants OF, carried on push from the
   * manifest's `provisions`. Declaration is a request, never a grant — it feeds the
   * console's review surface (declared-but-ungranted renders as *requested*, the same
   * shape as a publish request) and, once granted, bounds `provision-tenant` to the
   * declared targets (#412 invariant 4). Rides the install_spec bag: refreshed on every
   * re-push, exactly because it grants nothing by itself.
   */
  provisions: z.array(verticalSlug).optional(),
  /**
   * The DECLARED email-sender intent (#303, the request half of the `emailSender` capability):
   * this vertical wants to send transactional mail (reset/verification/invites), carried on push
   * from the manifest's `sendsEmail`. Declaration is a request, never a grant — it feeds the
   * console's review surface (declared-but-ungranted renders as *requested*, the same shape as
   * a publish request or a provisioner request). Rides the install_spec bag: refreshed on every
   * re-push, exactly because it grants nothing by itself.
   */
  sendsEmail: z.boolean().optional(),
  /**
   * Where the vertical's scope lifecycle is held (#1713), carried on push from the manifest's
   * `lifecycle` (`lifecycleHold`). `'router'` keeps its scopes out of the lifecycle delivery
   * and the heal sweep entirely. Rides the install_spec bag, refreshed on every re-push.
   */
  lifecycle: lifecycleHold.optional(),
  /**
   * D-84: the newest push's model declared `plugin: true` (app-contracts §4). A hint, refreshed on
   * every re-push like the rest of the install_spec bag: the install catalog asks the install
   * preflight only of a row carrying it, and the preflight, which reads the version an install would
   * bind, decides. Absent on a row registered before it was carried.
   */
  plugin: z.boolean().optional(),
  /**
   * Holds the EMAIL-SENDER capability (#303) — this vertical's scopes may POST to the control
   * plane's `/internal/email/send` relay and have transactional mail sent on their behalf. A
   * directory-backed owner-managed grant, not deployment config: flipped by `setVerticalEmailSender`,
   * audited, and read by the relay handler on every send. Like `tenantProvisioner`, never set at
   * registration and NEVER touched by a re-push refresh — pushing new code must not be able to
   * grant (or silently keep) outbound authority. The platform holds the actual Email Sending
   * credential; the grant only says "the relay will send for this vertical".
   */
  emailSender: z.boolean().default(false),
  /**
   * The head sampling rate (0–1) the app's OWNER asked for on its serving script's Workers traces
   * (#3358). Owner-managed, audited (`setVerticalTraceSampling`), never touched by a re-push. Read
   * by the uploader at the next upload of the serving script, so a change takes effect at the
   * app's next promote, not at once. The platform's default for the environment is a floor: the
   * upload traces at whichever is higher, so an app can ask for more than the default and never
   * for less. `0` asks for nothing beyond the default.
   */
  traceSampling: z.number().min(0).max(1).default(0),
  /**
   * The same, for the app's PREVIEW scripts — each version's own archive script, where its
   * previews and their forks run (#3358). Separate because a preview has little traffic and is
   * where an owner wants to see everything: `1` here costs little and leaves production alone.
   * Read when a version is pushed, since that is the one upload its archive script gets.
   */
  previewTraceSampling: z.number().min(0).max(1).default(0),
  /**
   * Holds the TENANT-PROVISIONER capability (#412, platform-intents.md) — this vertical's
   * scopes may enqueue `provision-tenant` / `set-entitlements` intents that the platform
   * executes (a manager console whose job is to add customer tenants). A directory-backed
   * staff grant, not deployment config: flipped by `setVerticalTenantProvisioner`, audited,
   * and read by the drain's `admitManager` at execution time. Like `installsBlocked`,
   * never set at registration and NEVER touched by a re-push refresh — pushing new code
   * must not be able to grant (or silently keep) platform authority. The grant's *scope*
   * is the declared `provisions` above: the flag says "may act as a manager", the
   * declaration says "of what".
   */
  tenantProvisioner: z.boolean().default(false),
  /**
   * The vertical's ONE stable serving script (#286). A Durable Object namespace
   * belongs to its script, so this unchanged name is what makes a promote carry every
   * scope's data forward: promote re-uploads the new version's bundle onto it in
   * place. `null` = nothing served in-place yet (legacy per-version dispatch).
   */
  servingRef: z.string().min(1).nullish(),
  /**
   * The version whose bundle the serving script currently runs. Normally the prod
   * channel's version; TRAILS it when a promote moved the channel but the serve
   * upload failed — visible state, retried by promoting again.
   */
  servingVersionId: z.string().min(1).nullish(),
  /**
   * K-65 (#3539): every EARLIER major of a listed app still served beside the current one, each
   * from a serving script of its own. `servingRef`/`servingVersionId` above are the newest major's;
   * a new major's first promote moves the major they named here, with its end date. Absent for an
   * app that never released a second major, which keeps its one script and name.
   */
  earlierMajors: earlierMajors.optional(),
  /**
   * D-94: the scope this app was built for, when a person the app holding that scope let build in
   * the studio pushed it (a plugin). Written at the app's registration by that push and never
   * changed by a later one; absent for every other app. A later push by such a builder is
   * admitted only for the scope recorded here, and an install into any other scope is refused.
   */
  builtForScope: scopeId.nullish(),
  createdAt: instant,
});
export type Vertical = z.infer<typeof vertical>;


/**
 * What the serving script currently declares (#286) — the base the NEXT in-place
 * upload diffs against. Directory-recorded at each successful serve, so no deploy
 * ever queries Cloudflare to guess live state: `doClasses` yields the DO-class
 * migration DELTA (re-declaring a live class is an upload error), `migrationTag`
 * the `old_tag` it rides under.
 */
export const verticalServingState = z.object({
  ref: z.string().min(1),
  versionId: z.string().min(1),
  doClasses: z.array(z.string().min(1)),
  migrationTag: z.string().min(1),
  /**
   * K-65 (#3539 part 2): the scripts of the vertical's earlier majors still served, with the version
   * each runs, so a reader can say what a scope on one of them runs (`runningVersionOf`). Read-only:
   * `setVerticalServing` ignores it, and an earlier major moves only through its `supersede`.
   */
  earlier: z.array(z.object({ ref: z.string().min(1), versionId: z.string().min(1) })).optional(),
});
export type VerticalServingState = z.infer<typeof verticalServingState>;

/**
 * An app's owner-set Workers trace rates (#3358): `serving` for its serving script, `previews` for
 * each version's own archive script. Each is a head sampling rate in 0–1, and each is a request
 * above the environment's default, never below it (`effectiveTraceSampling`).
 */
export const verticalTraceSampling = z.object({
  serving: z.number().min(0).max(1),
  previews: z.number().min(0).max(1),
}).strict();
export type VerticalTraceSampling = z.infer<typeof verticalTraceSampling>;

/**
 * `GET|POST /verticals/:slug/trace-sampling` (#3358): what the app's owner asked for, the
 * environment's defaults, and what an upload would declare now (`effective`, the higher of the two;
 * 0 is no `traces` block). The setting is stored, never applied at once: it reaches the serving
 * script at the next promote and a preview script at the push that creates it.
 */
export const verticalTraceSamplingReading = z.object({
  slug: z.string(),
  asked: verticalTraceSampling,
  defaults: verticalTraceSampling,
  effective: verticalTraceSampling,
});
export type VerticalTraceSamplingReading = z.infer<typeof verticalTraceSamplingReading>;

/**
 * The rate an upload traces at (#3358): the higher of what the app's owner asked for and the
 * environment's default, or undefined for no `traces` block at all, which is what a rate of 0
 * uploads. A per-script figure because Cloudflare samples per script (`head_sampling_rate`), so
 * it can follow an app but never a tenant: one serving script serves every tenant that installed
 * the app (K-33).
 */
export function effectiveTraceSampling(asked: number, platformDefault: number | undefined): number | undefined {
  const rate = Math.max(asked, platformDefault ?? 0);
  return rate > 0 ? rate : undefined;
}

export const registerVerticalInput = vertical
  .pick({ slug: true, name: true, source: true, envSpec: true, entitlements: true, ownerGrants: true, provides: true, requires: true, connectors: true, provisions: true, sendsEmail: true, lifecycle: true, plugin: true, surfaces: true, listed: true, builtForScope: true })
  .extend({
  /**
   * #1923: a slug that would deploy under one of the platform's own script names is refused
   * here, at the claim, because its logs would be indistinguishable from that worker's.
   * Refused on the INPUT only: a stored record is read back with the plain `vertical` schema.
   */
  slug: verticalSlug.superRefine((slug, ctx) => {
    const collision = platformScriptCollision(slug);
    if (collision) ctx.addIssue({ code: 'custom', message: platformScriptRefusal(slug, collision) });
  }),
  // Optional on input — a staff/platform push omits it (⇒ platform-owned).
  ownerTenant: tenantId.nullable().default(null),
});
// `z.input`, not `z.infer`: `ownerTenant` is optional for a caller (the default fills
// it), so an existing platform-owned registration keeps passing `{slug, name, source}`.
export type RegisterVerticalInput = z.input<typeof registerVerticalInput>;

/**
 * Whether a version may be bound to a scope.
 *
 * `pending` is what a push produces. The admission gates — boundary-lint, the
 * migration diff and the permission diff — decide the rest, and binding a scope is a
 * separate, reviewable step. That separation is the whole point: it is what stops a
 * push being a deploy, and it puts the two human checkpoints where the blast radius
 * is (promotion) rather than where the typing is (merge).
 */
export const admissionStatus = z.enum(['pending', 'admitted', 'rejected']);
export type AdmissionStatus = z.infer<typeof admissionStatus>;

/**
 * The `admissionNote` a PRIVATE vertical's version carries when it lands admitted
 * straight from a push (builder-plane.md §4-revised). A private vertical's blast
 * radius is its own tenant — the sandbox contract, not a staff read of an opaque
 * digest, is what protects the platform — so its versions self-admit. The note is
 * the distinction that matters at the ONE remaining staff seam: publish. Listing a
 * vertical exposes it to every tenant, so `setVerticalListed` refuses while prod
 * points at a version whose admission is only this note, and a staff `admitVersion`
 * clears it (the human vouch, recorded).
 */
// outward-words-allow: a value stored in vertical_versions.admission_note and compared by equality
export const AUTO_ADMISSION_NOTE = 'auto-admitted: private vertical';

/**
 * Owner decision 2026-12-21 (#3612, plugin-listing Q3): a release the platform itself built from a
 * source revision is admitted on publish, listed or not, and is noted so. Unlike
 * {@link AUTO_ADMISSION_NOTE} it does not hold a listed app's prod back: the platform built those
 * bytes from the revision the version names, and every later upload is held to them. A staff
 * `admitVersion` still upgrades it to a manual vouch.
 */
// outward-words-allow: a value stored in vertical_versions.admission_note and compared by equality
export const PLATFORM_BUILD_ADMISSION_NOTE = 'auto-admitted: built by the platform';

/**
 * Owner decision 2026-12-21: what a published version's admission rests on, set by the control
 * plane alone (never parsed from a request). `platform-build`: the release came from the platform's
 * own build of a source revision, so it is admitted. `upload`: anything else, whose bytes wait for a
 * staff approval of exactly those bytes, whoever owns the app. Absent: the rule before the decision,
 * where a private app's version admits itself (D-36) and a listed app's waits.
 */
export const versionAdmissionBasis = z.enum(['platform-build', 'upload']);
export type VersionAdmissionBasis = z.infer<typeof versionAdmissionBasis>;

/** The admission a version lands with, judged on its basis and the owning app as the insert reads it. */
export function publishedAdmission(
  basis: VersionAdmissionBasis | undefined,
  owning: { readonly ownerTenant: string | null; readonly listed: boolean },
): { admission: 'admitted' | 'pending'; note: string | null } {
  if (basis === 'platform-build') return { admission: 'admitted', note: PLATFORM_BUILD_ADMISSION_NOTE };
  if (basis === 'upload') return { admission: 'pending', note: null };
  return owning.ownerTenant !== null && !owning.listed
    ? { admission: 'admitted', note: AUTO_ADMISSION_NOTE }
    : { admission: 'pending', note: null };
}

/** Whether a staff `admitVersion` upgrades this admitted version's note to a manual vouch. */
export function isAutoAdmissionNote(note: string | null | undefined): boolean {
  return note === AUTO_ADMISSION_NOTE || note === PLATFORM_BUILD_ADMISSION_NOTE;
}

/**
 * #3612: what an admission adds to its admin-log line about the bytes it vouched for: the version
 * and its `bundleDigest`, the digest the control plane took of the module bytes it stores. The
 * line's actor and time say who and when. A version pushed before the digest was taken adds
 * nothing, so its admission reads as it always did.
 */
export const admittedBundleAudit = (
  versionId: string,
  bundleDigest: string | null | undefined,
): { versionId?: string; bundleDigest?: string } => (bundleDigest ? { versionId, bundleDigest } : {});

/**
 * One published version of a vertical.
 *
 * The three digests are what make promotion answerable. "Has the permission surface
 * changed between the version in prod and the one I am promoting?" is a string
 * comparison here, where today it is a person remembering to look — and per §4 of the
 * plan, a checkpoint that can be skipped is not a checkpoint.
 */
/** The platform packages a version's build records (see `versionOrigin.packages`). */
export const BUILD_PACKAGE_NAMES = [
  '@substrat-run/kernel',
  '@substrat-run/adapter-cloudflare',
  '@substrat-run/vertical-host',
  '@substrat-run/contracts',
] as const;
export type BuildPackageName = (typeof BUILD_PACKAGE_NAMES)[number];

const BUILD_PACKAGE_VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[0-9A-Za-z.-]{1,40})?(?:\+[0-9A-Za-z.-]{1,40})?$/;

/**
 * Lenient on purpose, like the rest of `origin`: a `packages` value that does not hold is read as
 * absent, whole, so a bad claim costs only itself and never fails the origin it rides in. Names come
 * from the fixed list and a version has a version's shape. Nothing here is a trust boundary; it keeps
 * the stored column to data a screen can show.
 */
export const buildPackages = z
  .array(z.object({ name: z.enum(BUILD_PACKAGE_NAMES), version: z.string().regex(BUILD_PACKAGE_VERSION) }).strict())
  .min(1)
  .max(BUILD_PACKAGE_NAMES.length)
  .refine((list) => new Set(list.map((p) => p.name)).size === list.length, 'a package is named once');
export type BuildPackages = z.infer<typeof buildPackages>;

/** What a screen shows for a version's build packages: `kernel 0.3.1 · vertical-host 0.3.1`, or `unknown` when none were recorded. */
export function buildPackagesLabel(packages: BuildPackages | null | undefined): string {
  return packages && packages.length > 0 ? packages.map((p) => `${p.name.replace('@substrat-run/', '')} ${p.version}`).join(' · ') : 'unknown';
}

/**
 * Where ONE pushed version's code came from — self-reported by the CLI at push time.
 * `git` is a push from CI (the generated deploy workflow runs `substrat push` inside
 * GitHub Actions, so the CLI detects the runner and attaches the repo/commit/ref it
 * built from); `cli` is a person's terminal. Informational labeling, never authority:
 * both transports are the same authenticated push, and nothing gates on this — it
 * exists so the dashboard can answer "where did this code come from".
 */
export const versionOrigin = z.object({
  source: z.enum(['git', 'cli']),
  /** `owner/repo`, when pushed from GitHub Actions. */
  gitRepo: z.string().min(1).optional(),
  gitCommit: z.string().min(1).optional(),
  /** The branch/tag the workflow ran for (`GITHUB_REF_NAME`). */
  gitRef: z.string().min(1).optional(),
  /**
   * The push-time layer-rule gate (#955): what `substrat push`'s boundary-lint run found
   * before this version was uploaded. `passed` = every rule held; `skipped` = pushed with
   * `--skip-lint`; `none` = no module code was found, so nothing was checked. ABSENT = the
   * push carried no receipt at all — a pre-receipt CLI, or a caller that skipped the CLI
   * entirely — which reads as ungated, deliberately: the platform never lints the uploaded
   * bundle (it receives built output, not source), so the CLI's own check is the only one
   * there is, and a version that cannot show a receipt was not checked by it. Self-reported
   * like the rest of this object — a label the dashboard shows and a hook an admit policy
   * can gate on, never proof.
   */
  gate: z.enum(['passed', 'skipped', 'none']).optional(),
  /**
   * The project's own checks as the platform build ran them (#2956): whichever of
   * `PROJECT_CHECK_SCRIPTS` the vertical's package.json declares, run as the build user in the
   * build container after the install and the workspace build. Opt-in, by `substrat.checks` in
   * that package.json. `passed` names the scripts that ran; `none` = asked for, and the package
   * declares none of them; `skipped` = the project declared a skip, with its reason (tests that
   * need a secret or a service, gated in the project's own workflow). A check that fails or runs
   * past its limit stops the release, so no version carries a failure: the build's record does.
   * ABSENT = the platform ran none of them: a project that did not opt in, a build from before
   * this, or a release not built by the platform. Unlike `gate`, written by the builder, not by
   * the pushing client.
   */
  checks: z.discriminatedUnion('status', [
    z.object({ status: z.literal('passed'), ran: z.array(z.string().min(1)).min(1) }),
    z.object({ status: z.literal('none') }),
    z.object({ status: z.literal('skipped'), reason: z.string().min(1).max(500) }),
  ]).optional(),
  /**
   * The platform packages this version was built with, as the build RESOLVED them (names and
   * installed versions, never the range a package.json asks for). A deployed app keeps the code it was
   * built with until it is pushed again, so this is the record staff read to find the apps that may
   * still run code from before a fix.
   *
   * A HINT, not proof. It is self-reported: the pushing CLI reads the project's installed
   * `node_modules`, and the platform build reads the one in the sandbox that ran the project's own
   * install, so neither is a reading of what the bundle holds, and a package a project reaches only
   * through another may be missing. ABSENT means unknown, which covers a CLI from before this, a
   * package the build could not find and a read that failed: it is never read as "not affected" and
   * never guessed. A bad value is dropped, whole, rather than failing the origin.
   */
  packages: buildPackages.optional().catch(undefined),
});
export type VersionOrigin = z.infer<typeof versionOrigin>;

/**
 * The scripts the platform build runs as a project's checks, in order (#2956): the three a
 * scaffolded project ships with, and the ones the generated workflow's `Gate the push` step runs.
 * Each runs only if the vertical's own package.json declares it.
 */
export const PROJECT_CHECK_SCRIPTS = ['typecheck', 'test', 'lint:boundaries'] as const;

/**
 * A project's `substrat.checks` in its package.json (#2956): `"run"` has the platform build run its
 * declared checks before the release; `{ "skip": "<why>" }` records on the version that it did not,
 * and why. Absent, nothing runs and nothing is recorded.
 */
export const projectChecksDeclaration = z.union([
  z.literal('run'),
  z.object({ skip: z.string().trim().min(1).max(500) }).strict(),
]);
export type ProjectChecksDeclaration = z.infer<typeof projectChecksDeclaration>;

export const verticalVersion = z.object({
  id: z.string().min(1), // ULID
  verticalSlug,
  version: z.string().min(1), // the builder's label — semver, a git sha, whatever they push
  manifestDigest: z.string().min(1),
  permissionDigest: z.string().min(1),
  migrationDigest: z.string().min(1),
  /** How to reach the deployment that serves it. Null until something is deployed. */
  deploymentRef: z.string().min(1).nullable(),
  admission: admissionStatus,
  /** Why it was rejected, when it was. Null otherwise. */
  admissionNote: z.string().nullable(),
  /** Null/absent = pushed before origin tracking (or by an old CLI). */
  origin: versionOrigin.nullish(),
  /**
   * The version's DECLARED outbound surface (#303, D-46), lifted from its stored manifest
   * so the admit checkpoint can show it without shipping N whole manifests. `[]` = no
   * direct third-party egress; null/absent = pushed by a pre-#303 CLI, so the egress
   * worker meters but does not enforce it.
   */
  outbound: z.array(z.string()).nullish(),
  /**
   * The version's DECLARED outgoing PEER calls (#1706) — `substrat.calls`, lifted from its
   * stored manifest exactly as `outbound` is, and null on the same terms (a version pushed
   * before the declaration existed, which the platform reads as unenforced). The drain reads
   * it to judge an asynchronous peer call, so the same rule holds on both legs.
   */
  calls: z.array(z.string()).nullish(),
  /**
   * #3612 (plugin-listing.md §4): the sha256 the CONTROL PLANE took over the module bytes it
   * received for this version, before it uploaded them to the version's archive script
   * (`bundleDigestOf` in control-plane-api). Unlike `manifestDigest`, which is what the push
   * reported, it is never the pusher's word. A staff admission vouches for it, and every later
   * upload of the version re-hashes the bytes read back from the archive and compares. Null or
   * absent = pushed before the control plane took it.
   */
  bundleDigest: z.string().regex(/^[0-9a-f]{64}$/).nullish(),
  /**
   * #3374 decision (c): the date this version stops being served, set by staff for a version that
   * holds the withdrawal of the shared credentials (K-58 step 7) back, and shown to the app's owner
   * and to every install that runs it. At least `VERSION_RETIREMENT_MIN_DAYS` out when set, and never
   * moved earlier (`versionRetirementJudgement` in the kernel). Nothing is done at the date yet. Null
   * or absent = no retirement is set.
   */
  retiresAt: instant.nullish(),
  /**
   * When the version's own archive script (`deploymentRef`) was deleted by the archive-script
   * retention, and with it the only copy of the bundle a serve reads. Set once, never cleared: the
   * version stays in the record, and promote, backout and every other upload from the archive refuse
   * it, naming this date. Null or absent = the archive script is kept.
   */
  bundlePrunedAt: instant.nullish(),
  /**
   * K-74: `false` when the platform recorded, at push and from the upload, that this version carries no kernel scope (it has nothing
   * to deliver). Lifted from the stored manifest as `outbound` is; null or absent says nothing of the code: a kernel version, and a
   * version pushed before the record, read alike.
   */
  kernelScope: z.literal(false).nullish(),
  createdAt: instant,
});
export type VerticalVersion = z.infer<typeof verticalVersion>;

/**
 * #3374 decision (c): the shortest notice a version's retirement date gives, in days from the
 * moment staff set it. K-65's 90 days, the same an earlier major is served for after a new one.
 */
export const VERSION_RETIREMENT_MIN_DAYS = 90;

/** The body of the staff route that sets a version's retirement date. */
export const versionRetirementInput = z.object({ retiresAt: instant }).strict();
export type VersionRetirementInput = z.infer<typeof versionRetirementInput>;

export const publishVersionInput = verticalVersion
  .pick({
    id: true,
    verticalSlug: true,
    version: true,
    manifestDigest: true,
    permissionDigest: true,
    migrationDigest: true,
    deploymentRef: true,
    origin: true,
  })
  .extend({
    /**
     * The full pushed DeployManifest, as JSON (#286). Not part of the version record
     * the registry serves back (a list of versions should not carry N whole manifests);
     * stored so promote/backout can rebuild the serving upload's metadata — the archive
     * script keeps the module bytes, this keeps their shape. Optional: a pre-#286
     * publisher omits it, and such a version can be archived but never served in place.
     */
    manifestJson: z.string().nullish(),
  });
export type PublishVersionInput = z.infer<typeof publishVersionInput>;

/**
 * #3612: what a host stores for a published version: the publish input, plus the `bundleDigest`
 * the control plane took of the module bytes it received. Never parsed from a request:
 * `publishVersionInput` has no such field and strips it, so no caller of a publish route can name
 * the digest. Only the control plane's own push, which hashed the bytes it uploads, sets it.
 */
export const storedVersionInput = publishVersionInput.extend({
  bundleDigest: verticalVersion.shape.bundleDigest,
  /** Owner decision 2026-12-21: what the admission rests on (`versionAdmissionBasis`); control plane only. */
  admissionBasis: versionAdmissionBasis.optional(),
});
export type StoredVersionInput = z.infer<typeof storedVersionInput>;

/**
 * Where a version is promoted to (#31 step 2).
 *
 * A vertical has exactly ONE channel — `prod`, the serving pointer: the version an
 * install runs. The old `dev`/`staging` pointers were write-only (nothing ever served
 * or read them), so they were retired (#509): a non-prod environment is a *scope with
 * data* — a preview (`substrat preview create`), not a second pointer at the same code.
 * `prod` stays the wire name so `--promote prod`, generated CI, and existing history
 * rows keep working unchanged; the enum is what keeps it from becoming stringly-typed.
 */
export const channelName = z.enum(['prod']);
export type ChannelName = z.infer<typeof channelName>;

export const verticalChannel = z.object({
  verticalSlug,
  channel: channelName,
  versionId: z.string().min(1),
  updatedAt: instant,
  /**
   * What the stable serving script (#286) is ACTUALLY running for this vertical — only
   * meaningful for `prod`, which serves in place. A prod promote moves `versionId`
   * (the pointer, audited) BEFORE the in-place serve; `servingVersionId` advances only
   * after a serve succeeds. So `servingVersionId !== versionId` on prod is the honest
   * signal that a serve failed (or is mid-flight): the channel was promoted but the
   * scopes still run the previous code (#321). Null for a vertical with no serving
   * script yet.
   */
  servingVersionId: z.string().min(1).nullish(),
});
export type VerticalChannel = z.infer<typeof verticalChannel>;

/**
 * One promotion, kept forever (append-only). The channel row is a pointer — it
 * remembers only where it points now. History is what makes rollback a *choice
 * among moments* rather than an archaeology dig through the admin log: each entry
 * names what went live, what it replaced, who moved the pointer and exactly when.
 *
 * `at` doubles as the data-recovery anchor: it is the instant to hand to the DO
 * storage PITR API (`getBookmarkForTime`, preview-and-snapshots.md §7) when a
 * rollback needs the database as it was *before* this go-live — which is why the
 * moment is recorded here, at promotion, and not reconstructed later.
 */
export const channelHistoryEntry = z.object({
  id: z.string().min(1), // ULID — orders the timeline
  verticalSlug,
  channel: channelName,
  versionId: z.string().min(1),
  /** What the channel pointed at before this promotion. Null on the first one. */
  fromVersionId: z.string().min(1).nullable(),
  actor: z.string().min(1),
  at: instant,
});
export type ChannelHistoryEntry = z.infer<typeof channelHistoryEntry>;

/**
 * What a promoter must acknowledge, per §4's two human checkpoints.
 *
 * Today the migration and permission diffs are a MERGE-time convention: CI renders
 * them and a human is expected to read them, but nothing connects that reading to
 * the moment the change reaches anyone. Promotion is that moment — the blast radius
 * is here, not at the merge.
 *
 * So promotion refuses when a digest differs and the corresponding flag is unset,
 * naming both digests in the error. The flag is one deliberate act rather than a
 * gate that can be passed by not noticing, and the acknowledgement lands in the
 * admin log — which turns "someone reviewed it" from a claim into evidence.
 */
export const promotionAcknowledgement = z.object({
  permissionChange: z.boolean().optional(),
  migrationChange: z.boolean().optional(),
  /**
   * #1705 PR 3: the promotion drops or re-versions an exported event type that an installed
   * consumer in some tenant imports. That consumer's edge stops delivering the type, whatever
   * the permission diff said. A separate flag from `permissionChange`, which the same change
   * also trips: this one is about OTHER apps' deployed code, and the refusal lists them.
   */
  exportBreak: z.boolean().optional(),
  /**
   * #2446: staff only. A prod promote of a release that declares a system-held role reads the
   * roles each scope it moves stores, and refuses one whose reconcile would refuse the release.
   * This skips that read, for a promote that moves more scopes than one promote reads. The
   * promote's audit row records it with the other acknowledgements, and each scope's reconcile
   * still refuses a role set it cannot define. A confined caller sending it is refused.
   */
  roleStateUnjudged: z.boolean().optional(),
  /**
   * K-87: staff only. An auth server that was taken back to an earlier point stays closed until staff
   * have ended what came back, and an older version of it may not know that. So a promote of its app is
   * refused while any install has such a rewind open, unless every one is named here by its id. Recorded
   * with the promote's other acknowledgements. A confined caller sending it is refused.
   */
  openRewinds: z.array(z.string().min(1).max(64)).min(1).max(100).optional(),
  /**
   * #3721: the release renames the entitlement key its installs grant, and some tenant it moves holds
   * only the old one, so their operations answer `not_found` until the new key is granted. The
   * promote's refusal names the grants that clear it; this moves the installs anyway, for a builder
   * who cannot grant another tenant's key. Recorded with the promote's other acknowledgements.
   */
  entitlementChange: z.boolean().optional(),
  /**
   * K-79: release a version that changes the database without the safety copy of the data it
   * migrates. The copy is taken before the new code is served, and one that fails refuses the
   * promote with nothing changed; this is how the person releasing it goes on anyway. Nothing is
   * copied, and the promote's audit row records it with the other acknowledgements.
   */
  withoutCopy: z.boolean().optional(),
  /**
   * K-79 (amended 2026-12-26): the installs this promote takes no safety copy of, named exactly as
   * its refusal named them (`pre_promote_copy_skipped`). An install whose script serves a copy
   * marked as carried away holds none of its data there, so there is nothing to copy, and the
   * promote is how it is served from its data again. It is refused until a person acknowledges
   * those installs by name: one the promote finds that this list does not name refuses again, and
   * `withoutCopy` does not stand in for it. Recorded with the promote's other acknowledgements.
   */
  copySkipped: z.array(z.string().min(1).max(64)).min(1).max(1000).optional(),
  /**
   * D-84: the release brings another version of the plugin inside the app, and no copy of the plugin's data could be
   * taken in these installs, each with the reason to go on: the new version opens that data uncopied. Read only for an
   * install whose copy was tried in this promote and failed. A confined caller sending it is refused. Recorded with the
   * promote's other acknowledgements.
   */
  pluginNoCopy: z.array(z.object({ scopeId: z.string().min(1).max(64), reason: z.string().trim().min(1).max(500) }).strict()).min(1).max(100).optional(),
  /**
   * K-79 (amended 2026-12-26): release a version that changes the database onto installs that get no
   * safety copy at all (a listed app's, an earlier major's, a platform-owned app's past the copy cap),
   * acknowledged in the counts its refusal named (`pre_promote_no_copy`): this many installs in this
   * many teams. A promote that would now migrate more of either refuses again, and so does one that
   * names more of either than the release migrates, so it is never a yes in advance. Counts only, so it
   * names no team. Needs a current review, is taken only from a person's sign-in, and is recorded.
   */
  noCopy: z.object({
    installs: z.number().int().positive(),
    teams: z.number().int().positive(),
    /**
     * What the control plane counted when it took the acknowledgement, written by it into the audit
     * row beside what the person gave. A value a client sends is replaced.
     */
    counted: z.object({ installs: z.number().int().nonnegative(), teams: z.number().int().nonnegative() }).strict().optional(),
  }).strict().optional(),
  /**
   * #2333: the review these acknowledgements were given against. A promote review is computed
   * from the version being promoted over the channel's CURRENT version, and a concurrent promote
   * between showing it and acknowledging it changes that base — so a bare flag would acknowledge
   * a diff that is no longer the one applied. The binding names what was shown, as the
   * migrations read answered it (`/versions/:id/migrations?base=` → `review`): the base version
   * (null for a first promote) and the digest of the stored rows that review was computed from.
   *
   * The host recomputes the digest from its own stored rows and refuses (`precondition_failed`,
   * reason `promote_review_stale`) when the channel no longer points at `base` or the digest
   * differs. The sent digest is only ever compared, never read as the diff. A consumed
   * `permissionChange` or `migrationChange` without a binding is refused too
   * (`promote_review_unbound`).
   */
  review: z
    .object({
      base: z.string().min(1).nullable(),
      digest: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .strict()
    .optional(),
});
export type PromotionAcknowledgement = z.infer<typeof promotionAcknowledgement>;
export type PromotionReviewBinding = NonNullable<PromotionAcknowledgement['review']>;

/**
 * K-79: the `reason` on a promote refused because the safety copy of an app it would migrate could
 * not be taken (`precondition_failed`). Nothing was changed. The problem document carries `scopeId`,
 * the install whose copy failed, so a client can offer `acknowledge.withoutCopy`.
 */
export const PRE_PROMOTE_COPY_REASON = 'pre_promote_copy_failed' as const;

/** Whether a problem body (a transport's raw text, or parsed) is the refusal above. */
export function isPrePromoteCopyRefusal(body: unknown): boolean {
  return reasonIn(body, { copy: PRE_PROMOTE_COPY_REASON }) !== undefined;
}

/**
 * K-79 (amended 2026-12-26): the `reason` on a promote refused because it would take no safety copy
 * of some install it migrates, and the person did not acknowledge those installs
 * (`acknowledge.copySkipped`). Nothing was changed. The problem document carries `copySkipped`, every
 * such install with why, in one answer.
 */
export const PRE_PROMOTE_COPY_SKIPPED_REASON = 'pre_promote_copy_skipped' as const;

/**
 * K-79 (amended 2026-12-26): the `reason` on a promote refused because it would migrate installs that
 * get no safety copy at all, and the person did not acknowledge how many (`acknowledge.noCopy`).
 * Nothing was changed. The problem document carries `noCopy`: `{ installs, teams }`, counts only.
 */
export const PRE_PROMOTE_NO_COPY_REASON = 'pre_promote_no_copy' as const;

/** How many installs, in how many teams, a promote migrates with no safety copy (K-79). */
export const promoteNoCopy = z.object({ installs: z.number().int().positive(), teams: z.number().int().positive() });
export type PromoteNoCopy = z.infer<typeof promoteNoCopy>;

/** The counts the refusal above names, from a problem body (raw text, or parsed), or null when it is not that refusal. */
export function prePromoteNoCopyIn(body: unknown): PromoteNoCopy | null {
  let parsed = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (reasonIn(parsed, { none: PRE_PROMOTE_NO_COPY_REASON }) === undefined) return null;
  const counted = promoteNoCopy.safeParse((parsed as { noCopy?: unknown }).noCopy);
  return counted.success ? counted.data : null;
}

/** One install a promote takes no safety copy of, and why. */
export const promoteCopySkip = z.object({ scopeId: z.string().min(1), reason: z.string().min(1) });
export type PromoteCopySkip = z.infer<typeof promoteCopySkip>;

/**
 * The installs the refusal above names, from a problem body (a transport's raw text, or parsed), or
 * null when the body is not that refusal.
 */
export function prePromoteCopySkipsIn(body: unknown): PromoteCopySkip[] | null {
  let parsed = body;
  if (typeof body === 'string') {
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (reasonIn(parsed, { skipped: PRE_PROMOTE_COPY_SKIPPED_REASON }) === undefined) return null;
  const listed = z.array(promoteCopySkip).min(1).safeParse((parsed as { copySkipped?: unknown }).copySkipped);
  return listed.success ? listed.data : null;
}

/**
 * K-79: one safety copy a promote took before it served the new code. A `backup` is addressed by its
 * `capturedAt` among the scope's backups. Where the platform's backup store may not hold the data (a
 * scope pinned to a jurisdiction, or a control plane with no store) the copy is a `snapshot`, a fork
 * of the scope in its own deployment.
 *
 * `leftOut` names the app's own indexes and triggers a restore of a backup does not put back (`dumpObjectsPlan`),
 * and is `not known` where the copy names none: an app built before a copy carried them, which did not let the
 * platform read them either. The app's views are carried too; where such an app names its indexes and triggers
 * alone, the list ends with `any views the app has`. A copy a restore would refuse for one of them is not kept.
 */
export const promoteSafetyCopy = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('backup'),
    scopeId: z.string().min(1),
    capturedAt: z.string().min(1),
    expiresAt: instant,
    leftOut: z.union([z.array(z.string()), z.literal('not known')]).optional(),
  }),
  z.object({ kind: z.literal('snapshot'), scopeId: z.string().min(1), snapshotScopeId: z.string().min(1), expiresAt: instant }),
]);
export type PromoteSafetyCopy = z.infer<typeof promoteSafetyCopy>;

/**
 * What stands behind a migration a suspended or archived app was still owed when it was made active, or a
 * person was erased from it or their data read: the copy taken first, `not_needed` with nothing owed,
 * `without_copy` where a person went on without one, `failed` where an erasure did, or `stores_fenced` where a
 * deletion had begun on its stores, so that no copy of it can be whole.
 */
export type HeldScopeCopy = PromoteSafetyCopy | 'not_needed' | 'without_copy' | 'failed' | 'stores_fenced';

/**
 * Why nobody could say whether an archived app's data is still there, when it was unarchived all the same
 * (`acknowledge.unverified`): it refused to say, runs a version that cannot, did not answer, or no deployment
 * is bound to ask. Never that the data is gone, which nothing goes past.
 */
export type HeldScopeUnverified = 'refused' | 'too-old' | 'no-answer' | 'no-deployment';

/**
 * The `reason` on an unsuspend or unarchive refused because the app's data waits to be migrated and the
 * copy taken before that failed (`precondition_failed`). The app stays as it was.
 */
export const HELD_SCOPE_COPY_REASON = 'held_scope_copy_failed' as const;

/**
 * What a person may accept to make a suspended or archived app active all the same: `unverified`, nobody could
 * say whether its data is there, and `withoutCopy`, no copy could be taken.
 */
export const heldScopeAcknowledgement = z.enum(['unverified', 'withoutCopy']);
export type HeldScopeAcknowledgement = z.infer<typeof heldScopeAcknowledgement>;

/**
 * Every acknowledgement an unsuspend or unarchive refused with this problem body (a transport's raw text, or
 * parsed) goes on with, all of them in one request, or null where none does.
 */
export function heldScopeAsks(body: unknown): HeldScopeAcknowledgement[] | null {
  const asks = z.object({ acknowledge: z.array(heldScopeAcknowledgement).min(1) }).safeParse(jsonIn(body));
  return asks.success ? asks.data.acknowledge : null;
}

/**
 * #1756: what a scope bind may acknowledge. Only `exportBreak` — a bind has no digest
 * checkpoint of its own (those are promotion's), but pointing one install at a version that
 * drops an export its tenant's apps import breaks their edges the same way a promote does.
 * Strict, so a caller that sends `permissionChange` here learns it means nothing on a bind.
 */
export const bindAcknowledgement = promotionAcknowledgement.pick({ exportBreak: true }).strict();
export type BindAcknowledgement = z.infer<typeof bindAcknowledgement>;

/**
 * #2333: the `reason` on the promote gate's two refusals of a review binding (both
 * `precondition_failed`): `stale`, the binding's base or digest no longer holds, and `unbound`, a
 * permission or migration acknowledgement sent without one. A client answers either by reading
 * the review again.
 */
export const PROMOTE_REVIEW_REASONS = {
  stale: 'promote_review_stale',
  unbound: 'promote_review_unbound',
} as const;
export type PromoteReviewReason = (typeof PROMOTE_REVIEW_REASONS)[keyof typeof PROMOTE_REVIEW_REASONS];

/**
 * Which review refusal a problem body is, read from its `reason`, or undefined for any other
 * answer. Takes the body as text (a transport's raw body) or already parsed.
 */
export function promoteReviewReasonIn(body: unknown): PromoteReviewReason | undefined {
  return reasonIn(body, PROMOTE_REVIEW_REASONS);
}

/** A problem body as a value: parsed where it is text, undefined where that is no JSON. */
function jsonIn(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** A problem body's `reason`, when it is one of `reasons`. Text (a transport's raw body) or parsed. */
function reasonIn<R extends string>(body: unknown, reasons: Readonly<Record<string, R>>): R | undefined {
  const reason = (jsonIn(body) as { reason?: unknown } | null | undefined)?.reason;
  return (Object.values(reasons) as unknown[]).includes(reason) ? (reason as R) : undefined;
}

/**
 * #2347: what a scope rebind across lineages may acknowledge. `exportBreak` as a bind, and
 * `review`: the rebind review its `ackMigrations` answers (`GET …/scopes/:id/rebind-review`),
 * computed from the target lineage's serving version over the scope's bound version. Same shape
 * and same rule as a promote's: the host refuses a binding whose base is no longer the scope's
 * bound version, or whose digest the stored rows of both sides no longer give
 * (`rebind_review_stale`), and an `ackMigrations` sent without one where the digests differ
 * (`rebind_review_unbound`).
 */
export const rebindAcknowledgement = promotionAcknowledgement.pick({ exportBreak: true, review: true }).strict();
export type RebindAcknowledgement = z.infer<typeof rebindAcknowledgement>;

/**
 * #2347: the `reason` on a rebind's two refusals of its review binding (both
 * `precondition_failed`), named apart from the promote's so a client knows which review to read again.
 */
export const REBIND_REVIEW_REASONS = {
  stale: 'rebind_review_stale',
  unbound: 'rebind_review_unbound',
} as const;
export type RebindReviewReason = (typeof REBIND_REVIEW_REASONS)[keyof typeof REBIND_REVIEW_REASONS];

/** Which rebind review refusal a problem body is, as `promoteReviewReasonIn` reads a promote's. */
export function rebindReviewReasonIn(body: unknown): RebindReviewReason | undefined {
  return reasonIn(body, REBIND_REVIEW_REASONS);
}

/**
 * #3613: what a staff admission of a listed app's version carries when it was made on the version's
 * install review (`GET /verticals/:slug/versions/:id/install-review`): the review's digest. A
 * published app is reviewed and approved before it is listed (owner decision 2026-12-09), and this
 * ties the approval to what was read. Optional: an admission that carries none is judged as before.
 */
export const admissionReview = z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
export type AdmissionReview = z.infer<typeof admissionReview>;

/**
 * #3613: the `reason` on an admission's refusal of its review (`precondition_failed`): the stored
 * rows of the version no longer give the digest the review was read with. Read the review again.
 */
export const INSTALL_REVIEW_REASONS = {
  stale: 'install_review_stale',
} as const;
export type InstallReviewReason = (typeof INSTALL_REVIEW_REASONS)[keyof typeof INSTALL_REVIEW_REASONS];

/** Which install review refusal a problem body is, as `promoteReviewReasonIn` reads a promote's. */
export function installReviewReasonIn(body: unknown): InstallReviewReason | undefined {
  return reasonIn(body, INSTALL_REVIEW_REASONS);
}
