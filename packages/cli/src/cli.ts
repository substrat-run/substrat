#!/usr/bin/env node
/**
 * substrat — authenticated deploy tooling for the platform.
 *
 *   substrat login  [--cp <url>] [--token <serviceToken>] [--workspace <slug>]
 *   substrat login  --list | --use <url>        substrat logout [--cp <url>]
 *   substrat push   [dir]  [--slug <slug>] [--version <v>] [--name <name>]
 *                   [--cp <url>] [--token <serviceToken>]
 *   substrat push   [dir] --check [--json]   the local gate: layer rules + the declared
 *                   permission surface, no login and no network (#1205)
 *
 * `push` defaults dir to '.', slug/name from the vertical's package.json (`substrat` block
 * or derived), and version to the registry's latest patch-bumped — flags override each.
 * The workspace a push acts for comes from the project (`substrat.tenant`, --tenant, or
 * SUBSTRAT_TENANT), never the machine-wide login default — see cmdPush.
 *
 * Auth is a service token (the control plane's SERVICE_TOKEN), sent as x-service-token
 * and resolved to the platform's service actor. `login` stores it in ~/.substrat/config.json,
 * one login per control plane (`login --list`, `login --use <url>`, `logout`), so `push`
 * just works; any command also accepts --cp/--token or SUBSTRAT_CP_URL /
 * SUBSTRAT_SERVICE_TOKEN. A push is not a deploy — the version lands PENDING; admission
 * (in the console) still gates serving.
 *
 * `login --workspace <slug>` stores the default workspace the non-push commands fall back to,
 * with no prompt. Without a TTY `login` asks nothing at all (see cmdLogin): the URL is --cp,
 * the stored one or the public plane, and several workspaces with no --workspace leave the
 * session saved with no new default and a hint printed.
 */
import { spawnSync } from 'node:child_process';
import { bindConnectionScope, printConnectionBindings, removeConnectionBinding } from './connections.js';
import { join, resolve as resolvePath } from 'node:path';
import { readFileSync, rmSync } from 'node:fs';
import { ask, readHidden } from './prompt.js';
import { doctor } from './doctor.js';
import { commandUsage, helpRequested } from './help.js';
import { ENVIRONMENT_FLAGS, normalizeArgv, unknownFlag } from './args.js';
import {
  NotSignedIn, SessionExpired,
  currentEnvironment,
  DEFAULT_CONTROL_PLANE_URL,
  environmentFor,
  environmentKey,
  formatStoredLogins,
  loadConfig,
  resolveAuth,
  resolveControlPlaneUrl,
  type ResolvedAuth,
  saveConfig,
  withEnvironment,
  withoutEnvironment,
  type EnvironmentLogin,
} from './config.js';
import { browserLogin, LOGIN_HOW_TO_SET, loginWorkspace } from './login.js';
import {
  push,
  readVerticalMeta,
  nextVersion,
  previewVersion,
  pinTenant,
  assertLayerRules,
  assertSchedulesAreSwept,
  checkPermissionSurface,
  checkSourceSnapshot,
  readStoreDriversFile,
  checkWorkerImports,
  prepareWorkerBundle,
  resolveWranglerConfig,
  assertUiIsServed,
  assertNoNestedLockfile,
  readAssetsNeed,
  deployConfigIfAny,
  formatDeclaredModel,
  formatPermissionSurface,
  readDeclaredModel,
  followSourceBuild,
  followTarget,
  type PushedRelease,
} from './push.js';
import { printVersions } from './versions.js';
import { checkOutboundDeclared } from './outbound-scan.js';
import { containerPassesModule, formatBundledPasses } from './container-passes.js';
import { exportBreakLines, parseReviewToken, promote, PromotionWaiting, pushResultBody, safetyCopyLines, type PromoteResult } from './promote.js';
import { formatPromoteReview, readPromoteReview, refusedReview } from './promote-review.js';
import { formatStatus, readStatus } from './status.js';
import { dashboardTeams, dashboardUrlFor, readDashboard } from './dashboard.js';
import { cloneProject, requestClone } from './clone.js';
import { formatRepoAccess, gitCredential, repoAccess, setupGit, undoSetupGit, type GitRunner } from './repo-access.js';
import { formatChanges, readChanges } from './changes.js';
import { setListing, requestPublish } from './listing.js';
import { isReleaseSha, packedFilesOf, packStoreDriverDir, parseWaitMs, publishStoreDriver, rebuildStoreDriver, rollBackStoreDriver, skippedInstallerMarkersOf, sourceCommitOf, rollOutStoreDriver, storeDriverPackLines, storeDriverRebuildLines, storeDriverStatus, storeDriverStatusLines, uploadStoreDriverRelease } from './store-driver.js';
import { approvalFromFiles, approvalLines, approvalStatusLines, revokeStoreDriverUntilComplete, storeDriverReviewText, uploadApprovalLine } from './store-driver-approval.js';
import { fetchWhoami } from './whoami.js';
import { planeFor } from './plane.js';
import { assertCleanReviewTree, reviewUploadForm } from './review-archive.js';
import { formatReview, type ReviewRecordView } from './review-report.js';
import { failureMessage } from './problem.js';
import { dataLossCheckRequired, formatDataLossCheck, lostObjectWarnings } from './data-loss-check.js';
import { cliVersion, warnIfDistStale } from './version.js';
import { pullScope, restoreScope, resolveTenantId, adoptScopeServing, adoptVerticalServing, provisionScope, rebindScopeVertical, bindScopeVersion, scopeStatus } from './scope.js';
import { formatSeats, readSeats, unseat } from './seats.js';
import { printInstalls } from './installs.js';
import { installApp, updateInstall } from './install.js';
import { createPreview, deletePreview, listPreviews, renderPreviewCreated, formatPreviews, parsePreviewCopy, parseTtlHours, type PreviewCopy } from './preview.js';
import { confirmDeleteData } from './environment-rm.js';
import { defineEnvironment, formatEnvironments, listEnvironments, removeEnvironment, serveEnvironment, setEnvironmentConnectorRecording, setEnvironmentEffects, setEnvironmentPeerPair, setEnvironmentPeerRecording, setEnvironmentSetting, unsetMessage } from './preview.js';
import { writeCiWorkflow, detectDefaultBranch, nextStepsMessage } from './init.js';
import { writeModelView } from './model.js';
import { CannotRun, changesetCommand } from './changeset.js';
import { syncConceptFile } from './concept.js';
import {
  assertEntryGeneratedIfRequired,
  assertGeneratedEntryCurrent,
  assertScopesDeployable,
  emitEntry,
  entryDeclarationWarnings,
  formatEntryResult,
  generatedEntryRequired,
} from './entry.js';
import { checkSurface, formatSurfaceReport, formatSurfaceWrite, writeSurface } from './surface.js';
import { ClientRendererMissing, declaresClient, emitClients, formatClientResult } from './client.js';
import { APP_TOKEN_ENV, fetchClient, formatFetchedClient } from './client-from.js';
import { planCommand } from './plan.js';
import { dev } from './dev.js';
import { DEFAULT_SERVE_PORT, parsePeerSpec, serve } from './serve.js';
import { scrubRecordingFile } from './recording.js';
import { connectorRecording, devConnectorMode, isPrereleaseVersion, peerRecording, scrubPeerRecording, type ConnectorRecording, type PeerRecording } from '@substrat-run/contracts';
import {
  listVerticalHostnames,
  bindSurfaceHostname,
  bindScopeHostname,
  unbindHostname,
  verifyHostname,
  hostnameJson, formatHostnames,
  formatDnsRecords,
} from './hostnames.js';
import { ENTITLEMENT_CHANGE_REACH, formatEntitlements, grantEntitlement, listEntitlements, planOf, revokeEntitlement } from './entitlements.js';
import { endNotBillable, formatNotBillable, markNotBillable, notBillableInputOf, readNotBillable } from './not-billable.js';

// `--name=value` is read as `--name value` (args.ts): the `=` spelling used to be no flag at all.
const argv = normalizeArgv(process.argv.slice(2));
const jsonOutput = argv.includes('--json');
const printJson = (value: unknown): void => console.log(JSON.stringify(value));

/** `--name value` → value, else undefined. */
function flag(name: string): string | undefined {
  const value = rawFlag(name);
  // The flags that choose WHERE a command acts are never read as absent: `--cp` last, or
  // `--tenant --json`, used to fall back to the saved current environment without a word.
  if (argv.includes(`--${name}`) && (ENVIRONMENT_FLAGS as readonly string[]).includes(name) && (value === undefined || value.trim() === '' || value.startsWith('--'))) {
    throw new Error(`--${name} needs a value`);
  }
  return value;
}

/**
 * The one resolution of where a command acts: control plane (`--cp` → SUBSTRAT_CP_URL → the
 * current environment), credential and workspace (`--tenant` → SUBSTRAT_TENANT → that
 * environment's stored default). Every command that talks to a control plane takes it from
 * here, and every call it makes uses the `controlPlaneUrl`, `header` and `tenant` it returns.
 */
function environmentAuth(tenant: string | undefined = flag('tenant')): ResolvedAuth {
  return resolveAuth({ cp: flag('cp'), token: flag('token'), tenant });
}

/** Say which control plane and workspace a command acts on, before it acts (stderr under --json). */
function announce(auth: ResolvedAuth, log: (line: string) => void = jsonOutput ? console.error : console.log): void {
  log(`authenticating with ${auth.as} at ${auth.controlPlaneUrl}`);
}

function rawFlag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

function optionValue(name: string): string | undefined {
  const value = rawFlag(name);
  return value && !value.startsWith('--') ? value : undefined;
}

/** A flag's value, refused when the flag is given with none (`--name` last, or `--name --json`): never read as absent. */
function requiredOptionValue(name: string): string | undefined {
  if (!argv.includes(`--${name}`)) return undefined;
  const value = optionValue(name);
  if (value === undefined || value.trim() === '') throw new Error(`--${name} needs a value`);
  return value;
}

/** Every value of a repeatable flag, for a release's operation catalog. */
function repeatedFlag(name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== `--${name}`) continue;
    const value = argv[++i];
    if (!value || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    values.push(value);
  }
  return values;
}

/**
 * The nth positional argument after the command word, skipping flags AND their values.
 *
 * Commands whose optional `[dir]` sits at a fixed index can read `argv[n]` directly, but
 * `init --ci github [dir]` cannot: the directory follows a flag that takes a value, so a
 * fixed index lands on `--ci` and silently falls back to `.` — which means writing the
 * generated file into whatever repo you happened to be standing in. `boolean` names the
 * flags that take no value, so their successor is still a positional.
 */
function positional(n: number, booleanFlags: readonly string[] = []): string | undefined {
  const found: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok.startsWith('--')) {
      if (!booleanFlags.includes(tok.slice(2))) i++; // skip this flag's value
      continue;
    }
    found.push(tok);
  }
  return found[n];
}

const USAGE = `substrat — authenticated deploy tooling

Usage:
  substrat login    [--cp <url>] [--fresh]    sign in via the browser (per-human);
                    [--workspace <slug>]      --fresh re-prompts past any live browser
                                              or IdP session (switch accounts);
                                              --workspace sets the default workspace
                                              (slug or id) instead of asking. With no
                                              terminal (agent, pipe, CI) nothing is
                                              asked: the URL is --cp, else the stored
                                              one, else console.substrat.net. One login
                                              per control plane: --cp <url> adds or
                                              replaces that one, the others stay, and it
                                              becomes the one used without --cp
  substrat login    --token <serviceToken>    store a service credential (CI)
  substrat login    --list                    the control planes you are signed in to
                                              (* = used without --cp); prints no token
  substrat login    --use <url>               use a stored control plane without --cp
  substrat logout   [--cp <url>]              remove one control plane's stored login:
                                              --cp, else SUBSTRAT_CP_URL, else the current
  substrat doctor   [dir] [--fix]             is this machine and project ready to push:
                                              Node, the project's wrangler, and on Windows
                                              long paths. --fix turns long paths on (Windows
                                              asks you to allow it, once)
  substrat whoami                             show who you are + your workspaces, each with
                                              its dashboard address (/<team>/…)
  substrat workspaces                         list your workspaces (alias of whoami)
  substrat version                            print the CLI version (also --version, -v)
  substrat review upload [dir] [--base <ref>] [--slug <s>] [--json]
                                               upload a committed branch for review; the plane's
                                               reader half reads it (no gates run yet). A builder
                                               names an app its workspace owns (--slug, default
                                               the project's); staff grant the workspace the
                                               \`review\` entitlement first. 5 in progress at once
  substrat review <id> [--wait]                print your review in the checklist's report
                                               shape; --wait polls until it has run (10 min)
  substrat review list                         list your reviews (a builder: its workspace's)
  substrat dev      [dir] [--no-trace] [--no-models] [--any-outbound] [--tenant <slug>] [--connectors live|record|replay]
                                               run the project's dev script with local request traces;
                                               a project with substrat.usesModels reaches Workers AI
                                               through your login's workspace (no Cloudflare token);
                                               --connectors records a local connector run's calls or
                                               answers them from the recording; the app's own calls
                                               are refused a host package.json substrat.outbound
                                               does not declare, as hosted: --any-outbound sends them
  substrat serve    [dir] [--port <n>] [--issuer <url>] [--peer <dir>[=<port>]]… [--no-models] [--any-outbound] [--peer-query-only] [--record-peers] [--tenant <slug>]
                                               run the declared worker entry locally in workerd, as the
                                               platform runs it: one scope provisioned, its sample world
                                               seated, sign-in at the dev issuer, mail written to
                                               .data/outbox; a project with substrat.usesModels reaches
                                               Workers AI through your login's workspace, as with dev.
                                               --port defaults to $PORT, else 8891;
                                               --issuer to $OIDC_ISSUER, else localhost:$ISSUER_PORT (8879);
                                               --peer serves another app beside it, and carries
                                               peer calls between them as the platform does; with
                                               peers, each signs in as the OIDC client named by its slug;
                                               outbound calls are held as with dev;
                                               --peer-query-only lets a peer call made as the
                                               calling app reach only declared queries (D-90),
                                               as PEER_CALLS_QUERY_ONLY=on does hosted
                                               --record-peers writes each peer call a target
                                               answered to .data/peer-recordings/<caller>/<target>.json,
                                               raw, for 'environment record' to scrub and give (D-83)
  substrat recording scrub <in> <out> [--secret-env <NAME>]…
                                               a recording fit to leave .data/: credentials, e-mail
                                               addresses and files removed; read it before you commit it
  substrat push     [dir] [--promote prod]     push an app (slug/name/version default
                                               from package.json; version auto-bumps);
                                               --promote prod points the serving channel at
                                               it in the same run (merge-to-main deploys
                                               with --promote prod). A push that would CREATE
                                               a new lineage next to a same-named one
                                               (another owner) is refused — pass
                                               --allow-fork to do it deliberately.
                                               A UI (app/) that nothing in the manifest
                                               would serve is refused too — declare
                                               runtimeNeeds.assets, or --allow-unserved-ui.
                                               The layer rules (boundary-lint R1–R8) run on
                                               the source before the build and a violation
                                               refuses the push; --skip-lint deploys
                                               ungated code deliberately.
                                               Declared schedules (yours or a composed
                                               published module's) with no exported, bound
                                               defineScopeSweeperDO are refused — they
                                               would never fire; --allow-unswept-schedules
                                               pushes them anyway
                                               Authored migrations are replayed against a
                                               populated in-memory scope through the
                                               app's own kernel's data-loss fence;
                                               one that would lose undeclared data is
                                               refused (declare it: moves / discards).
                                               A check skipped (no node:sqlite, Node
                                               < 22.13) or incomplete (a migration that
                                               cannot run on made-up rows, or runs past
                                               30 s) is a warning;
                                               --require-data-loss-check (or
                                               SUBSTRAT_REQUIRE_DATA_LOSS_CHECK=1/true/yes)
                                               makes it a refusal
                                               --require-generated-entry (or
                                               SUBSTRAT_REQUIRE_GENERATED_ENTRY=1/true/yes)
                                               refuses an app whose worker entry is
                                               written by hand (no substrat.entry), naming
                                               the remedy; off by default, so a
                                               hand-written entry still pushes
                                               The platform accepts the build and answers
                                               at once, and the push follows it to the
                                               version, so one that stops first loses
                                               nothing. An older CLI that asks to wait may
                                               be refused (426)
                                               --follow <buildId> picks up a build the
                                               platform accepted, when the push that asked
                                               stopped following it: builds and uploads
                                               nothing, follows it to the version, prints
                                               what that push would have, and --promote
                                               still promotes it
                                               A host the code names as a literal that
                                               package.json substrat.outbound does not
                                               declare is warned about with the line to add
                                               (best effort); --strict makes it an error
  substrat push     [dir] --check [--json]     run the push's LOCAL gate and stop: the layer
                                               rules, the data-loss migration replay, the
                                               entity model this tree would ship
                                               (or a note that it would ship none), then the
                                               declared permission surface — resolve
                                               "substrat": { "permissions" }, import it,
                                               derive the registry, print it with the
                                               digest promotion compares. No login, no
                                               network; non-zero exit on any failure, so an
                                               app's CI gates its surface with the CLI
                                               instead of the CLI's internals. --json prints
                                               the registry as data instead of prose
                                               --store-drivers <file.json> judges scope stores
                                               by that registry (an array) rather than the
                                               built-in one; a push uses it instead of the
                                               control plane's
  substrat promote  <slug> --version <versionId>
                    [--ack-permissions] [--ack-migrations] [--ack-export-break]  (prod is the only channel)
                    [--ack-entitlement-change]
                    [--without-copy]             a version that changes the database is released
                                                 after its data is copied, and refused when the
                                                 copy fails; this releases it without one (K-79)
                    [--copy-skipped <id,…>]      an install whose script serves a copy that holds
                                                 none of its data gets no copy, and the promote is
                                                 refused naming each one; a person who has read
                                                 them names them here, from their own sign-in
                    [--no-copy <installs>:<teams>] a listed app, an earlier major, or a platform app
                                                 past the copy limit takes no copy; the promote is
                                                 refused with both counts, and a person who has
                                                 read them gives them here
                    [--review <token>]           the review the acks answer, as the refusal printed it
                    [--earlier-major-ends <date>] releasing a listed app's new major: when the
                                                 major it supersedes stops being served (at
                                                 least 90 days on, the default; K-65)
                    [--earlier-major <N>]        release the version into earlier major N of a
                                                 listed app, on that major's own script; prod
                                                 does not move (K-65)
  substrat promote  [slug] --review-only [--version <versionId>] [--json]
                                              what a promote to prod would change, read
                                              without promoting: both diffs, the apps it
                                              breaks, the acks it needs and its --review
                                              token. --version defaults to the newest
                                              admitted version, the slug to this project's
  substrat status   [slug] [--json]           one app at a glance: what prod serves,
                                              the promote waiting for a person and what it
                                              needs, recent versions, live previews, recent
                                              failures. The slug defaults to this project's
  substrat changes  [slug] [--json]           the open changes: GitHub pull requests, or a
                                              hosted repository's studio chat branches, with
                                              each one's checks and preview
  substrat clone <slug> [dir] [--tenant <workspace>] [--json]
  substrat repo access <slug> [--tenant <workspace>] [--json]
                                              a ten-minute read credential for the app's own
                                              repository; the token is printed only with --json
  substrat repo setup-git <slug> [--tenant <workspace>] | --undo
                                              make substrat git-credential git's only
                                              helper for the app's hosted repository host
                                              (global git config), or remove it again
  substrat git-credential <get|store|erase>   git's credential helper for a hosted project's
                                              repository: a fresh read token on each get,
                                              nothing kept on disk
  substrat dashboard deployments --all-workspaces
                                              latest and served versions grouped by workspace
  substrat dashboard deployments [--versions <all|count>]
  substrat dashboard <path> [--tenant <id-or-slug>] [--dashboard <url>]
                                              one of the dashboard's team reads as JSON, with
                                              your browser login: \`apps\`, \`apps/<appId>/members\`,
                                              \`apps/<appId>/traffic\`. Reads only; the team defaults
                                              to your workspace, the dashboard to the one
                                              paired with your control plane
  substrat publish  <slug>                    request listing on the public marketplace (staff reviews)
  substrat store-driver upload --driver <driver> --dir <dir> --entry <driver_x/…/module.py> [--commit <sha>]
                                              store a release of a scope-store driver (staff, signed in)
  substrat store-driver publish --driver <driver> --dir <dir> --entry <driver_x/…/module.py> [--commit <sha>] [--wait <90s|30m|2h>]
                                              upload, wait for approval, and roll out in one command
  substrat store-driver approve --driver <driver> --sha256 <sha256> --reason <text>
                    --source-references <json-file> --isolation-review <json-file>
                    --schema <n> [--foundation <n>] --class-name <Class> [--operation <name> ...]
                                              a staff person approves uploaded bytes; JSON files contain
                                              source-reference pairs and per-condition review evidence;
                                              --foundation for a driver that rewrites its foundation in place
  substrat store-driver revoke --driver <driver> --sha256 <sha256> --reason <text> [--emergency]
                                              revoke a live approval, walking scripts over paged requests
  substrat store-driver rollout --driver <driver> --sha256 <sha256>
                                              canary a stored, pinned release, then roll it out
  substrat store-driver rollback --driver <driver>  return to the previous good release
  substrat store-driver status --driver <driver> [--json]  approvals, current release and rollouts
  substrat store-driver rebuild --driver <driver> [--deploy-finished]
                                              rebuild every script of the driver now, at
                                              the release it runs (after a key is revoked);
                                              --deploy-finished attests no control-plane
                                              deploy is rolling out
  substrat unpublish <slug>                   remove from the public marketplace (staff)
  substrat versions <slug>                    list an app's versions + channels
  substrat installs <slug> [--active]         list this workspace's installs of an app
                                              (directory status + served hostname; #424;
                                              --active: only those serving now)
  substrat install <slug> [--name <n>] [--config KEY=VALUE ...] [--people-master <scopeId>]
                    [--host <scopeId>] [--use <contract>=<scopeId> ...] [--json]
                                              install an app this workspace owns at its prod
                                              version. Requires app management permission
                                              and a verified address. A choice the workspace leaves
                                              open is refused, naming the flag that makes it
  substrat update <slug|scopeId> [--snapshot] [--ack-export-break] [--json]
                                              move an install to its app's prod version
                                              with app management permission. The move is
                                              refused with the apps it would break unless
                                              --ack-export-break
  substrat scope status <scopeId>             one scope's directory truth: status, bound
                                              version, serving script, role health
  substrat scope seats <scopeId> [--role <key>]
                                              who holds which role in an app's scope, with
                                              the holder its role records (staff)
  substrat scope unseat <scopeId> --principal <id> --role <key> [--system-held]
                                              take back ONE named seat, after listing the
                                              role's seats; never the owner's role or last
                                              seat; a system-held role's needs --system-held
  substrat scope pull <scopeId> [--full] [--out <dir>]
                                              pull a scope's data to a local SQLite file
                                              (pseudonymized by default; --full is
                                              break-glass, audited server-side;
                                              'global' scopes only)
  substrat connection bind <id> --scope <id> --operation <module/operation> --permission <key>
                                              bind a poll connector to a scope (staff/service).
                                              Requires its existing scoped landing grant.
                                              Planima: --organization-id <id|null>, --currency,
                                              --horizon-years, --from-year and --to-year.
                                              Microsoft 365: --folder <channel folder's drive path>.
  substrat connection unbind <id> --scope <id>
                                              take one scope off a connection: the connection,
                                              its other bindings and what landed all stay
  substrat connection bindings <id>          read the connection's configured landing targets
  substrat scope restore <scopeId> --file <backup> [--accept-schema-loss <reason>] [--accept-empty-cells <reason>]
                                              load a backup into an existing hosted scope,
                                              REPLACING its data (a pull's .sqlite, a local
                                              adapter-sqlite scope file, or a .dump.json);
                                              --accept-schema-loss (platform staff only)
                                              loads one the platform refuses for its
                                              indexes, triggers or views, and the admin
                                              log records the reason;
                                              --accept-empty-cells (platform staff only)
                                              loads the cells it has no value for as NULL,
                                              recorded too
  substrat scope adopt-serving <scopeId>      migrate a legacy scope onto its app's
                                              stable serving script so promotes stop
                                              stranding its data (idempotent). The old
                                              copy is deleted once the move is confirmed:
                                              snapshot first to keep a way back. Use
                                              --vertical <slug> to backfill every scope.
                                              --ack-export-break adopts even when what is
                                              served drops an export another app imports
  substrat scope bind <scopeId> --version <id> [--snapshot] [--ack-export-break]
                                              pin ONE scope to a version of the same
                                              app — the per-scope rollout primitive
                                              (canary a tenant, pin a tenant behind the
                                              fleet). --snapshot archives the pre-migration
                                              data first when the bind crosses a migration
                                              boundary (the rollback point).
                                              --ack-export-break binds a version that drops
                                              an export another app in the tenant imports
  substrat scope domain <scopeId> --domain <fqdn> [--surface app] [--canonical]
                                              bind a custom domain to ANY owned scope — a
                                              prod app, a preview, or a long-lived test
                                              env (crm-test.ahero.se). Walks DNS/cert
                                              issuance; --canonical makes it the surface's
                                              primary URL (default: an additive alias)
  substrat scope rebind <scopeId> --to <vertical>
                                              move a scope onto a DIFFERENT app
                                              lineage's serving script, data carried;
                                              the old copy is deleted once the move is
                                              confirmed, so snapshot first to keep a way
                                              back (staff, or a workspace for its own
                                              scope; --ack-migrations with the
                                              --review token its refusal prints, to
                                              cross a differing migration surface;
                                              --abandon-data for a source script that
                                              predates /internal/export — directory-only
                                              flip, then re-provision the scope)
  substrat hostnames <slug>                   list an install's hostname bindings
  substrat hostnames bind <slug> --surface <s> [--domain <d>] [--scope <id>] [--canonical]
                                              give a surface a URL: no --domain mints a
                                              platform hostname (live immediately);
                                              --domain records a custom domain (pending
                                              until DNS validation completes); it is an
                                              alias unless --canonical makes it the
                                              surface's primary address
  substrat hostnames verify <hostname>        re-poll a custom domain's DNS/cert issuance
                                              and print any records still to publish
  substrat hostnames unbind <hostname>        remove a binding (the surface's canonical
                                              flag moves only when you bind a new one)
  substrat entitlements list                  a workspace's entitlement keys
  substrat entitlements grant <key> [--plan <name>] [--expires <iso>] [--quota <n>]
                                              grant a key (a workspace credential may grant
                                              only keys an app declares, without plan
                                              fields; the plane's refusal is printed as-is)
  substrat entitlements revoke <key>          withdraw a key (staff only). All three take
                                              --tenant <id-or-slug> and print the key list
  substrat billing not-billable show|set|end  staff only: mark a workspace not billed
                    [--reason <text>] [--until <iso>]
                                              (never refused, paused, asked for a card or
                                              charged); set needs --reason, end keeps this
                                              month unbilled. Takes --tenant <id-or-slug>
  substrat preview create [dir] --tag <tag>   push this tree and run it against a FORK of
                    [--source-scope <id>] [--empty] [--ttl 72h|none] [--surface app] [--refresh]
                                              prod on its own --<tag> URL (private
                                              apps only). --empty provisions a clean-room
                                              scope instead of forking prod (an app's first
                                              environment, before any prod scope exists).
                                              Re-running the same --tag rebinds the new push
                                              onto the same scope and renews its TTL; --refresh
                                              re-forks from prod (refused on a named environment,
                                              whose data goes only with environment rm
                                              --delete-data). --ttl is the GC backstop
                                              (default 72h; 'none' pins the preview until deleted).
                    [--sample <n>] [--max-rows <n>] [--sample-over-cap <n>]
                                              --sample copies the newest n rows of each table
                                              and what they reference, not all of prod;
                                              --max-rows refuses a fork that would copy more
                                              rows (estimated first); --sample-over-cap <n>
                                              copies that sample instead of being refused.
                                              Takes push's own overrides too: --skip-lint,
                                              --allow-unserved-ui, --allow-unswept-schedules
                                              and --require-data-loss-check
                    [--version-id <id>] [--ack-permissions] [--ack-migrations] [--review <token>]
                                              a push to a named environment is judged by the
                                              permission and migration checkpoints against the
                                              version it serves; a refusal prints the diffs and
                                              a --review token. --version-id binds the version
                                              already pushed instead of pushing again, so the
                                              acknowledgement answers the review it printed
                    [--seed]                  with --empty: seat the version's own sample world
                                              (its people, from the world the app declares) in the
                                              clean room and sign in through the control plane's
                                              persona page, as the builder studio's previews do.
                                              Who can be signed in as, and where, is printed. The
                                              page needs YOUR OWN sign-in to Substrat, as a member
                                              of the app's team, before it lists them. Refused
                                              without --empty, with --source-scope, and with
                                              --keep-world, which seeds already
                    [--keep-world]            for a seeded preview (its sample world seated, as
                                              the builder studio pushes it) whose world build
                                              never recorded its end: closes that build and
                                              keeps every record as it stands, its people
                                              seated again. It builds nothing: add what is
                                              missing through the app. With no build left open
                                              it is refused, and seats, builds and changes
                                              nothing (a preview never seeded is not seeded
                                              by it); a new preview is built as any. A build
                                              left open that seated nobody never built, so it
                                              is built. Implies --empty
  substrat preview delete --tag <tag> [--slug <s>]  reap a preview (idempotent)
  substrat preview ls [--slug <s>]            list an app's active previews
  substrat environment ls [--slug <s>]        list the app's environments: production, which
                                              is what runs, then each named one
  substrat environment add <name> [--slug <s>]  name the app's pinned preview tagged <name>
                                              an environment (create it first with
                                              'substrat preview create --tag <name> --ttl none')
  substrat environment rm <name> [--slug <s>]  take the name off; the preview stays
                    [--delete-data [--yes]]   with --delete-data, reap the preview first: the
                                              way to remove one serving from its own script,
                                              which is then deleted too. It says what it will
                                              delete and asks for the name; --yes (scripts) skips
                                              the question, never the list
  substrat environment serve <name> --version <id> [--slug <s>]
                    [--ack-permissions] [--ack-migrations] [--review <token>]
                                              serve a version on the environment's own script,
                                              in place: the first serve moves its data there
                                              once, later ones (and 'preview create --tag <name>')
                                              move only the version. A permission or migration
                                              change against what the environment serves is
                                              refused until acknowledged here; production's
                                              acknowledgement does not count
  substrat environment effects <name> own-connections|recorded-connections|none [--slug <s>]
                                              give the environment connections of its own (a
                                              provider's sandbox, say) or take that back. It never
                                              uses production's; without its own it is inert
  substrat environment record <name> <app> <file>|--remove [--slug <s>]
                                              answer the environment's calls to <app> from a
                                              recording while <app> has no environment <name>;
                                              scrubbed before it is sent. Answered only while the
                                              router is switched to (D-83)
  substrat environment connector-recording <name> <provider> <file>|--remove [--slug <s>]
                                              keep a recording of a connector's calls for the
                                              environment. Scrub it first ('substrat recording
                                              scrub'): one that was not is refused. Its
                                              connections answer from it once its effects are
                                              recorded-connections (D-93)
  substrat environment pair <name> <app> <env>|--remove [--slug <s>]
                                              send the environment's calls to <app> to <app>'s
                                              environment <env> in place of the one named <name>,
                                              or pair it by name again. Never production (D-83)
  substrat environment set <name> <KEY>[=<value>] [--slug <s>]
                                              give the environment its own value for a setting
                                              the app declares (not a model choice). Delivered
                                              now and on every serve, over the value the app
                                              carries from production. A secret is given with no
                                              =<value>: it is asked for without echo, or read
                                              from stdin, stored sealed and never shown again
  substrat environment unset <name> <KEY> [--slug <s>]
                                              stop delivering it and take it off the running
                                              app: production's value for a key it carries,
                                              otherwise removed. Says if the app did not confirm
  substrat model view [dir|model.json]        render the entity model as a self-contained
                    [--out <file>]            HTML page — entities, keys, parent edges,
                                              erasable fields flagged — and print its path;
                                              open it in a browser. Reads the checked-in
                                              model.json, so it needs no login and no push.
                                              Writes a temp file unless --out places it
  substrat changeset [dir] [--base <ref>]     write a .changeset file whose bump is COMPUTED
                    [--summary <text>]        from the diff of model.json, openapi.json,
                    [--check] [--json]        PERMISSIONS.md and asyncapi.json against the
                                              merge-base: removed or narrowed → major,
                                              added → minor, docs → patch;
                                              permission changes are flagged for review.
                                              --check refuses a changeset declaring less than
                                              the computed bump (exit 1); --json prints the
                                              classification. --base defaults to the
                                              changesets baseBranch on origin
  substrat concept sync [dir] [--check]       rewrite the generated regions of spec/concept.md —
                                              roles and permissions, the entity diagram, one state
                                              diagram per lifecycle — from model.json and
                                              PERMISSIONS.md. Idempotent; --check writes nothing
                                              and exits 1 when the file is stale
  substrat entry [dir] [--check]              emit the generated worker entry substrat.entry
                                              declares, rendered by the @substrat-run/model-emit
                                              the project pins. Offline; --check writes nothing
                                              and exits 1 when the checked-in entry has drifted
  substrat client [dir] [--check]             emit the typed browser client substrat.client
  substrat client --from <url> --out <file> [--check]
                                              write the typed client a running app serves at <url>/client.ts
                                              (the app's API, e.g. https://desk.example/api), no source needed.
                                              The sign-in token is read from SUBSTRAT_APP_TOKEN, never an argument.
                                              declares, rendered by the @substrat-run/model-emit
                                              the project pins. Offline; --check writes nothing
                                              and exits 1 when the checked-in file has drifted
                                              or is missing
  substrat surface [dir] [--check]            re-emit model.json, openapi.json and PERMISSIONS.md
                                              from the source, PERMISSIONS.md with the
                                              @substrat-run/model-emit the project pins. --check
                                              writes nothing and exits 1 when one differs, is
                                              missing, or has no renderer pinned: the check
                                              the platform build refuses a release on (D-76)
                                              A declared substrat.client is emitted and
                                              held here too
  substrat plan [dir] [--base <ref>]          the concept delta the design gate shows: entities
                    [--why <text>] [--json]   added/changed/removed (Mermaid before and after),
                                              lifecycle changes, the permission-diff table, the
                                              spec-version impact (changeset's classifier) and
                                              the decisions-log entry approving it would write.
                                              Offline; --json prints the delta for an agent
  substrat plan [dir] --approve <digest>      record a person's approval in the Decisions log of
                    --by <name> --why <text>  spec/concept.md, then re-sync it. Refused when the
                                              delta is no longer the one <digest> named
  substrat init --ci github [dir]             write .github/workflows/substrat-deploy.yml —
                    [--branch <b>] [--path <packageDir>] [--release trunk|changesets]
                    [--previews every-pr|on-request] [--out <path>] [--force]
                                              the same workflow the dashboard's one-click CI
                                              setup commits: merge deploys prod, a PR gets a
                                              preview + its URL commented, closing it reaps.
                                              --release changesets when the repo owns its
                                              version (only a version move releases);
                                              --previews defaults to on-request: only a PR
                                              labelled 'preview' gets one; every-pr previews
                                              every push to every PR

'substrat push' defaults everything from the app's package.json — run it from inside the
directory with no flags. Override any of: --slug, --name, --version. The slug/name come from a
"substrat": { "slug", "name" } block (else derived from the package name); --version omitted
means "the registry's latest, patch-bumped".

Options (any command):
  --cp <url>       control-plane API base, e.g. https://console.substrat.net/api
  --token <tok>    the control plane's SERVICE_TOKEN (service-actor credential, for CI)
  --tenant <t>     the workspace to act for (id or slug); a builder never types the
                   '<tenant>/' slug prefix — the control plane forms it. For push:
                   --tenant → SUBSTRAT_TENANT → package.json "substrat": { "tenant" }
                   (the pin; first push offers to write it) — never the login default,
                   since the first push of a slug claims it for a workspace. Other
                   commands fall back to the workspace stored at login.

A builder pushes a BARE --slug; the control plane forms '<tenantSlug>/<slug>' (§5). A
PRIVATE app's push lands ADMITTED and prod (the one serving channel) is self-serve,
so '--promote prod' is a complete deploy. Once an app is LISTED on the marketplace its
pushes land PENDING and prod promotion + admission are a staff decision again. A promotion
that changes the permission or migration surface is refused until the change is
acknowledged (--ack-permissions / --ack-migrations) — the refusal prints the permission
diff and each new migration's SQL; read them first. It also prints a --review token: the
acknowledgement answers that review, and is refused if prod moved since it was read (a
permission or migration acknowledgement is refused without one). For a non-prod environment, run the version against a copy of the data with 'substrat preview
create' — dev/staging channels were retired (#509).

--name=value is the same as --name value. An option a command does not take is refused, not ignored:
--cp, --tenant and --token belong to the commands that talk to a control plane, and a command that
changes something prints which one it acts on before it acts.

URL resolves flag → SUBSTRAT_CP_URL → the current stored environment. Auth resolves:
explicit --token/SUBSTRAT_SERVICE_TOKEN → the browser session stored for that URL's
control plane → its stored service token; a login for one control plane is never sent to
another. Logins live in ~/.substrat/config.json, one per control-plane origin.

The control plane advertises the CLI's minimum-supported and latest versions on every
authenticated response; an out-of-date CLI prints a one-line upgrade nudge to stderr
(TTY only, so scripts and CI stay quiet).
`;

async function cmdLogin(): Promise<void> {
  // `--list` and `--use` read and switch the stored environments; neither signs anyone in.
  if (argv.includes('--list')) {
    const cfg = loadConfig();
    if (jsonOutput) {
      return printJson(Object.keys(cfg.environments).sort().map((key) => {
        const { controlPlaneUrl, defaultTenant, bearerToken, serviceToken } = cfg.environments[key]!;
        const url = new URL(controlPlaneUrl.includes('://') ? controlPlaneUrl : `https://${controlPlaneUrl}`);
        return {
          controlPlaneUrl: url.origin + (url.pathname === '/' ? '' : url.pathname), defaultTenant: defaultTenant ?? null, active: key === cfg.current,
          kind: bearerToken && serviceToken ? 'both' : bearerToken ? 'session' : serviceToken ? 'service' : 'none',
        };
      }));
    }
    for (const line of formatStoredLogins(cfg)) console.log(line);
    return;
  }
  if (argv.includes('--use')) return useEnvironment(optionValue('use'));

  const cfg = loadConfig();
  const cpDefault = currentEnvironment(cfg)?.controlPlaneUrl ?? DEFAULT_CONTROL_PLANE_URL;
  // No TTY (an agent, piped stdin, CI, some Windows terminals): nobody can answer a prompt,
  // so the URL is --cp, else the current environment's, else the public plane — said out loud.
  const interactive = Boolean(process.stdin.isTTY);
  let cpInput = flag('cp');
  if (cpInput === undefined && interactive) {
    cpInput = await ask(`control-plane URL [${cpDefault}]: `);
    if (cpInput === undefined) throw new Error('no control-plane URL given (input ended) — pass --cp <url>');
  } else if (cpInput === undefined) {
    console.log(`control-plane URL: ${cpDefault} (no terminal to ask on — pass --cp <url> for another)`);
  }
  const cp = (cpInput || cpDefault).replace(/\/$/, '');
  const wanted = flag('workspace');
  // Only this environment's login is replaced; every other one stays as it was. This one
  // becomes the current environment, as a login always made it the one commands use.
  const existing = environmentFor(cfg, cp);
  const save = (login: Omit<EnvironmentLogin, 'controlPlaneUrl'>): string =>
    saveConfig(withEnvironment(cfg, { ...existing, ...login, controlPlaneUrl: cp }));

  // CI path: a service credential, no browser. There is no account to check --workspace
  // against, so it is stored as given — the control plane resolves it per request, as --tenant.
  const serviceToken = flag('token');
  if (serviceToken) {
    const path = save({ serviceToken, ...(wanted ? { defaultTenant: wanted } : {}) });
    console.log(`✓ saved service credential for ${cp} → ${path}`);
    return;
  }

  // Default: browser loopback login → a per-human session token. `--fresh` forces a
  // real re-authentication (skips the browser's live session AND the IdP SSO cookie)
  // so signing in as a different account actually works.
  const bearerToken = await browserLogin(cp, { fresh: argv.includes('--fresh') });

  // The default workspace (`loginWorkspace`). Whatever happens there, the session below is
  // saved: a completed browser login is never thrown away over the choice of a default.
  const { user, tenants } = await fetchWhoami(cp, { authorization: `Bearer ${bearerToken}` }).catch(
    () => ({ user: null, tenants: [] as { id: string; slug: string; name: string }[] }),
  );
  const { defaultTenant, refused } = await loginWorkspace({
    wanted,
    tenants,
    signedIn: Boolean(user),
    storedDefault: existing?.defaultTenant,
    // Without a TTY the question would go unanswered (see `ask`) — do not ask it.
    pick: interactive ? (count) => ask(`  default workspace [1-${count}, or a slug]: `) : undefined,
    log: (line) => console.log(line),
  });
  const path = save({ bearerToken, defaultTenant });
  console.log(`✓ signed in to ${cp}${user?.email ? ` as ${user.email}` : ''}. session saved to ${path}`);
  const others = Object.keys(cfg.environments).filter((key) => key !== environmentKey(cp)).length;
  if (others > 0) console.log(`  ${others} other environment${others === 1 ? '' : 's'} still signed in — \`substrat login --list\``);
  if (refused) {
    console.log(LOGIN_HOW_TO_SET);
    throw new Error(refused); // main() prints it and exits non-zero — a script must not read this as success
  }
}

/** `substrat login --use <url>`: make a stored environment the one commands use without --cp. */
function useEnvironment(url: string | undefined): void {
  if (!url) throw new Error('usage: substrat login --use <url>   (`substrat login --list` shows the stored environments)');
  const cfg = loadConfig();
  const login = environmentFor(cfg, url);
  if (!login) {
    throw new Error(`not signed in to ${environmentKey(url)} — run \`substrat login --cp <url>\` first (\`substrat login --list\` shows the stored environments)`);
  }
  saveConfig(withEnvironment(cfg, login));
  console.log(`✓ commands now use ${login.controlPlaneUrl} when no --cp is given`);
}

/**
 * `substrat logout [--cp <url>]`: forget one environment's stored login — the one `--cp`
 * names, else SUBSTRAT_CP_URL's, else the current one. Local only: the session token is
 * deleted from this machine, and the others stay.
 */
function cmdLogout(): void {
  const cfg = loadConfig();
  const url = resolveControlPlaneUrl(flag('cp'), cfg);
  if (!url) {
    console.log('not signed in to any environment');
    return;
  }
  const key = environmentKey(url);
  if (!cfg.environments[key]) {
    console.log(`not signed in to ${key} — nothing to remove`);
    return;
  }
  const next = withoutEnvironment(cfg, key);
  saveConfig(next);
  console.log(`✓ signed out of ${key} (the stored login is removed from this machine)`);
  if (cfg.current === key && Object.keys(next.environments).length > 0) {
    console.log('  no default environment now — choose one with `substrat login --use <url>` (`substrat login --list`)');
  }
}

/**
 * The interactive workspace picker for a push with no pinned tenant. Lists the builder's
 * workspaces (whoami), auto-selects a sole one, and offers to pin the choice into the
 * project's package.json — so the question is answered once per project, not once per push.
 * Non-TTY (CI) refuses instead: a script must say which workspace it means.
 */
async function pickWorkspace(auth: { controlPlaneUrl: string; header: Record<string, string> }, dir: string, log: (line: string) => void = console.log): Promise<string> {
  const hint = 'add `"substrat": { "tenant": "…" }` to package.json, pass --tenant, or set SUBSTRAT_TENANT';
  if (!process.stdin.isTTY) {
    throw new Error(`no workspace selected — ${hint}`);
  }
  const { tenants } = await fetchWhoami(auth.controlPlaneUrl, auth.header);
  if (tenants.length === 0) {
    throw new Error('you have no workspace yet — create one in the dashboard, then push again');
  }
  let tenant: string;
  if (tenants.length === 1) {
    tenant = tenants[0]!.slug;
    log(`workspace: ${tenant} (your only one)`);
  } else {
    log('this project has no pinned workspace. you belong to:');
    tenants.forEach((t, i) => log(`  ${i + 1}. ${t.name}  [${t.slug}]`));
    const suggested = environmentFor(loadConfig(), auth.controlPlaneUrl)?.defaultTenant;
    const def = tenants.findIndex((t) => t.slug === suggested) + 1; // 0 = no login default among them
    const pick = await ask(`push as [1-${tenants.length}${def ? `, enter = ${def}` : ''}]: `, pushPrompt);
    if (pick === undefined) throw new Error(`no workspace selected — ${hint}`);
    const chosen =
      (pick === '' && def ? tenants[def - 1] : undefined) ??
      tenants[Number(pick) - 1] ??
      tenants.find((t) => t.slug === pick || t.id === pick);
    if (!chosen) throw new Error(`'${pick}' is not one of your workspaces`);
    tenant = chosen.slug;
  }
  const pin = await ask(`pin '${tenant}' in package.json so this project always pushes there? [Y/n]: `, pushPrompt);
  // Input ended (undefined): no answer is not a yes — the push goes on, package.json untouched.
  if (pin !== undefined && (pin === '' || /^y/i.test(pin))) {
    try {
      pinTenant(dir, tenant);
      log(`✓ pinned — package.json now carries "substrat": { "tenant": "${tenant}" }`);
    } catch {
      log(`  (could not write ${dir}/package.json — ${hint})`);
    }
  }
  return tenant;
}

/** The undeclared-outbound-host report (#2193), the same on a check, a push and a preview. */
function reportOutbound(dir: string, outbound: readonly unknown[] | undefined, log: (message: string) => void = console.log): void {
  const main = deployConfigIfAny(dir)?.main;
  checkOutboundDeclared(dir, typeof main === 'string' ? main : undefined, outbound, { strict: argv.includes('--strict'), log });
}

const jsonPush = argv[0] === 'push' && argv.includes('--json') && !argv.includes('--check');
const pushLog = argv.includes('--json') ? console.error : console.log;
const pushPrompt = jsonPush ? { output: process.stderr } : {};

function reviewJson(review: Awaited<ReturnType<typeof readPromoteReview>>) {
  return { ...review, text: formatPromoteReview(review).join('\n') };
}

async function cmdPush(): Promise<void> {
  // Directory defaults to '.' — run `substrat push` from inside the vertical.
  const dir = argv[1] && !argv[1].startsWith('--') ? argv[1] : '.';
  if (jsonPush && argv.includes('--promote') && !optionValue('promote')) throw new Error('--promote needs a channel');
  if (argv.includes('--follow')) return cmdPushFollow(dir);

  // Slug + name default from the vertical's package.json (`substrat` block, else derived);
  // a flag still wins. So `cd demos/ticket0 && substrat push` needs no --slug/--name.
  // The layer rules first (#955) — before authentication and before the registry round-trip
  // that picks the next version. `push()` runs them too (the gate belongs to the push, not to
  // one command's argument handling); running them here as well is what keeps a violating
  // tree from spending a network call first, where a failed one would stand in place of the
  // diagnostic. The receipt is what keeps the two calls from being two scans — see
  // assertLayerRules.
  // `--check --json` (#1205) is a machine-readable artifact: the registry is the only thing
  // on stdout, so the gate's own notes go to stderr rather than into whatever file the caller
  // redirected into. A JSON deploy likewise reserves stdout for its result.
  const jsonCheck = argv.includes('--check') && argv.includes('--json');
  const linted = assertLayerRules(dir, argv.includes('--skip-lint'), pushLog);
  // A vertical is one pnpm package (#4656): a lockfile below its root is a project its own
  // `pnpm install` never installs. Warned about for now (refused in a later release), on `--check` too, before anything is built.
  assertNoNestedLockfile(dir, console.error);
  // A declared generated entry (substrat.entry) is held to its declarations before anything is
  // built or uploaded (#3525, D-76), on `--check` too. A project declaring none is not judged.
  const entryNote = await assertGeneratedEntryCurrent(dir, 'push');
  if (entryNote) pushLog(entryNote);
  // A supervised entry (#3466): `--check` asks no control plane, so it says the push will ask and goes on.
  // A push asks the plane whether it ships the facet, inside `push()`, before anything is uploaded.
  const scopesNote = argv.includes('--check') ? assertScopesDeployable(dir) : undefined;
  if (scopesNote) pushLog(scopesNote);
  // Opt-in, off by default (#3525): with --require-generated-entry (or its env var) a deployable
  // vertical whose entry is hand-written is refused, on `--check` too. Without it, nothing changes.
  const generatedNote = assertEntryGeneratedIfRequired(dir, generatedEntryRequired(argv));
  if (generatedNote) pushLog(generatedNote);

  const meta = readVerticalMeta(dir);
  // The slug the push deploys as; `--check` judges the declared surface for the same one.
  const slug = flag('slug') ?? meta.slug;
  // The scope-store registry to judge by (#2813): a file, for a fork or a local test over a driver
  // the platform registry does not hold. Absent, `--check` uses the built-in one and a push the
  // control plane's own.
  const storeDriversFile = flag('store-drivers');
  if (argv.includes('--store-drivers') && (!storeDriversFile || storeDriversFile.startsWith('--'))) {
    throw new Error('--store-drivers needs a path to a JSON file holding an array of registrations');
  }
  const storeDrivers = storeDriversFile ? readStoreDriversFile(storeDriversFile) : undefined;
  // Before the network and before `--check` returns, so all three see it; under `--strict`
  // it throws like every other failure of the gate.
  reportOutbound(dir, meta.outbound, pushLog);

  // `--check` (#1205): the push's declared surface and local gates.
  // It resolves `substrat.permissions`, imports the entry, derives the registry and hashes
  // it — the same code path the push ships from, so a vertical gating this in CI needs no
  // second implementation and no deep import of the CLI's build output. Returns BEFORE
  // `resolveAuth`/`nextVersion`, so it needs no login and makes no registry call; the layer
  // rules above have already run, which makes `substrat push --check` the whole local gate.
  // Every failure throws (main() prints it and exits non-zero) — that is the gate.
  if (argv.includes('--check')) {
    const surface = await checkPermissionSurface(
      dir,
      { require: dataLossCheckRequired(argv), log: pushLog },
      slug,
      storeDrivers,
    );
    // The source a push would send (#4433): no pnpm lockfile, or an app its workspace does not list.
    checkSourceSnapshot(dir);
    // The container passes (#3824), bundled exactly as the push bundles them: a pass over the cap, or
    // one that does not bundle, is refused here in the push's own words instead of at the upload.
    const passes = await containerPassesModule(dir);
    if (passes) pushLog(formatBundledPasses(passes));
    // The schedule check (#1646) the push would make — `--check` is the whole local gate, so
    // a vertical whose schedules nothing would run is refused here too. A tree with no deploy
    // config has no bindings to judge; the push itself names that refusal.
    const deployCfg = deployConfigIfAny(dir);
    if (deployCfg) {
      const build = deployCfg.build as { command?: unknown } | undefined;
      if (typeof build?.command === 'string') {
        const prepared = await prepareWorkerBundle(dir, undefined, 'Worker', jsonCheck ? 'stderr' : 'stdout');
        rmSync(prepared.out, { recursive: true, force: true });
      } else {
        await checkWorkerImports(dir, deployCfg);
      }
      assertSchedulesAreSwept(
        dir,
        deployCfg,
        surface.schedules,
        argv.includes('--allow-unswept-schedules'),
        pushLog,
      );
    }
    // The entity model, reported exactly as the push reports it — a count when there is a
    // `model.json`, a note when there is not. It rides `--check` because that is where a
    // person already reads a summary of what this tree would ship, and because a malformed
    // artifact refuses here for free: `readDeclaredModel` throws, and this whole branch is
    // the gate. It goes to stderr under `--json` alongside the lint notes, so the registry
    // stays the only thing on stdout.
    pushLog(formatDeclaredModel(readDeclaredModel(dir)));
    // `--json` is the SAME surface as data — for the CI that wants to diff the registry
    // against a checked-in copy rather than read it. Printed alone (never after the prose),
    // so `substrat push --check --json > permissions.json` is a usable artifact.
    console.log(
      jsonCheck
        ? JSON.stringify(
            // The envSpec rides only when code-declared (#1206), so a pre-#1206 vertical's
            // artifact stays byte-identical.
            { registry: surface.registry, digest: surface.digest, ...(surface.envSpec ? { envSpec: surface.envSpec } : {}) },
            null,
            2,
          )
        : formatPermissionSurface(surface, flag('slug') || meta.slug || undefined),
    );
    return;
  }

  const name = flag('name') ?? meta.name;
  if (!slug) {
    console.error('no --slug given and none in package.json — add `"substrat": { "slug": "…" }` or pass --slug');
    if (jsonPush) pushResult('failed');
    process.exit(1);
  }
  // #399 prevention: a derived slug silently FOLLOWS a package rename, forking the
  // lineage (versions land under the new name while installs stay on the old). One
  // line per push until the project pins it.
  if (!flag('slug') && !meta.slugExplicit) {
    pushLog(
      `note: slug '${slug}' is derived from the package name — pin it with ` +
        `\`"substrat": { "slug": "${slug}" }\` so a package rename cannot fork the lineage.`,
    );
  }

  // The local build and import gate runs before auth or registry version lookup. The
  // receipt lets push() use the same Wrangler output without running build.command twice.
  // The platform builds the submitted source. `push --check` remains the local gate.
  const preparedWorker = undefined;

  // Which workspace the push acts for is the PROJECT's call: --tenant → SUBSTRAT_TENANT →
  // package.json `substrat.tenant`. Never the machine-wide login default — the first push
  // of a slug CLAIMS `<tenant>/<slug>` for whatever tenant resolved, so a silent global
  // fallback would claim it for the wrong owner. No pin → interactive pick (offering to
  // write one), non-TTY → refuse. A service token is the platform, not a builder — no
  // workspace involved.
  let tenant = flag('tenant') ?? process.env.SUBSTRAT_TENANT ?? meta.tenant;
  let auth = resolveAuth({ cp: flag('cp'), token: flag('token'), tenant, useDefaultTenant: false });
  if (auth.kind === 'session' && !tenant) {
    tenant = await pickWorkspace(auth, dir, pushLog);
    auth = resolveAuth({ cp: flag('cp'), token: flag('token'), tenant, useDefaultTenant: false });
  }
  const { controlPlaneUrl, header, as } = auth;
  announce(auth, pushLog);
  // Version defaults to the registry's latest, patch-bumped — no hand-tracking. --version
  // wins. A pinned push may land on `<tenant>/<slug>` or a legacy bare row the pin owns,
  // so both lineages feed the bump (nextVersion takes the max across them).
  const versionSlugs = tenant ? [`${tenant}/${slug}`, slug] : [slug];
  const version = flag('version') ?? (await nextVersion(controlPlaneUrl, header, versionSlugs, meta.versionSeed));
  pushLog(`pushing ${tenant ? `${tenant}/` : ''}${slug}@${version}${name && name !== slug ? ` (${name})` : ''} …`);
  const v = await push({
    dir, slug, version, name, tenant, log: pushLog,
    // The control plane refuses a push that would silently fork a same-named lineage
    // (#388); --allow-fork acknowledges a deliberate second lineage.
    allowFork: argv.includes('--allow-fork'),
    // A UI the push would never serve is refused (#881); this says the app/ in the tree
    // is deliberately not part of this deploy.
    allowUnservedUi: argv.includes('--allow-unserved-ui'),
    // Declared schedules with no sweeper to run them are refused (#1646); this says a
    // sweeper wired some other way runs them.
    allowUnsweptSchedules: argv.includes('--allow-unswept-schedules'),
    // The layer rules run on every push (#955); this deploys code they never saw, and
    // says so in the push's own output. `linted` is the pre-flight above, so `push()`
    // does not scan the same tree twice.
    skipLint: argv.includes('--skip-lint'),
    linted,
    preparedWorker,
    storeDrivers,
    // A data-loss replay (#2321) that was skipped or incomplete is a loud warning; this makes it a refusal.
    requireDataLossCheck: dataLossCheckRequired(argv),
    envSpec: meta.envSpec,
    ownerGrants: meta.ownerGrants,
    entitlements: meta.entitlements,
    provides: meta.provides,
    requires: meta.requires,
    offers: meta.offers,
    uses: meta.uses,
    provisions: meta.provisions,
    sendsEmail: meta.sendsEmail,
    lifecycle: meta.lifecycle,
    usesModels: meta.usesModels,
    surfaces: meta.surfaces,
    outbound: meta.outbound,
    publicRead: meta.publicRead,
    calls: meta.calls,
    people: meta.people,
    dependencies: meta.dependencies,
    issuerScopes: meta.issuerScopes,
    controlPlaneUrl, authHeader: header,
  });
  await reportPushed({ controlPlaneUrl, header, slug, label: version }, v);
}

/**
 * `substrat push --follow <buildId>` (D-66): pick up a build the platform accepted for this app and
 * follow it as the push that asked for it would have, to the version it published, then promote it
 * as that push would have. Nothing is built or uploaded again: a push whose terminal closed or whose
 * network went, after the platform accepted its build, has lost nothing the platform keeps.
 */
async function cmdPushFollow(dir: string): Promise<void> {
  const ref = optionValue('follow');
  if (!ref) throw new Error('--follow takes the build id a push printed when the platform accepted its build');
  const meta = readVerticalMeta(dir);
  const slug = flag('slug') ?? meta.slug;
  const target = followTarget(ref, slug);
  // The workspace the session acts for, as the push resolved it: the project's, never the machine's default.
  // An unpinned session is asked which workspace, as the push asked it (its pick may not have been saved).
  let tenant = flag('tenant') ?? process.env.SUBSTRAT_TENANT ?? meta.tenant;
  let auth = resolveAuth({ cp: flag('cp'), token: flag('token'), tenant, useDefaultTenant: false });
  if (auth.kind === 'session' && !tenant) {
    tenant = await pickWorkspace(auth, dir, pushLog);
    auth = resolveAuth({ cp: flag('cp'), token: flag('token'), tenant, useDefaultTenant: false });
  }
  const { controlPlaneUrl, header, as } = auth;
  announce(auth, pushLog);
  const v = await followSourceBuild({ controlPlaneUrl, authHeader: header, log: pushLog }, target);
  await reportPushed({ controlPlaneUrl, header, slug, label: v.version }, v);
}

/** What a push prints once its version is published, and the `--promote` that completes it. */
async function reportPushed(
  at: { controlPlaneUrl: string; header: Record<string, string>; slug: string; label: string | undefined },
  v: PushedRelease,
): Promise<void> {
  const { controlPlaneUrl, header, slug } = at;
  const version = at.label ?? v.id;
  if (jsonPush) {
    if (!v.id || !['pending', 'admitted', 'rejected'].includes(v.admission)) throw new Error('invalid release response');
    pushedId = v.id;
  }
  pushLog(`✓ pushed ${v.verticalSlug ?? slug}. version ${v.id}${at.label ? ` (${at.label})` : ''} is ${v.admission}; deploymentRef=${v.deploymentRef}`);
  pushLog(`  ${formatDataLossCheck(v.dataLoss)}`);
  for (const warning of lostObjectWarnings(v.dataLoss)) console.error(`  ${warning}`);
  // Advisory, same spirit as the permission-surface gate: a bound surface the new
  // version stopped declaring keeps serving, but probably not what its users expect.
  for (const w of v.warnings ?? []) console.warn(`⚠ ${w}`);
  // `--promote <channel>` completes the deploy in the same run — the merge-to-main
  // workflow's shape. A private vertical's push is already admitted, so this succeeds
  // immediately; a listed vertical's lands pending and the refusal below names why.
  // Addressed by the REGISTRY id the deploy actually landed on (`verticalSlug`), not the
  // bare name — for staff the two differ, and effectiveSlug keeps the full id valid for
  // builders too.
  const promoteTo = flag('promote');
  if (jsonPush) {
    if (v.admission === 'rejected') throw new Error('version rejected');
    if (v.admission === 'pending' || !promoteTo) {
      const needs = v.admission === 'pending' ? ['admission'] : ['promotion'];
      if (promoteTo) process.exitCode = 2;
      return pushResult('waiting', needs);
    }
  }
  if (promoteTo) {
    const opts = { controlPlaneUrl, header, slug: v.verticalSlug ?? slug, channel: promoteTo, versionId: v.id };
    let ch: PromoteResult;
    try {
      ch = await promote({ ...opts, structuredReview: jsonPush });
    } catch (e) {
      if (!(e instanceof PromotionWaiting)) throw e;
      console.error(e.message);
      const current = await readPromoteReview({ ...opts, copyWaiver: e.needs.includes('--without-copy') });
      const review = reviewJson(refusedReview(current, e));
      process.exitCode = 2;
      return pushResult('waiting', review.needs, review);
    }
    if (jsonPush && (ch.channel !== promoteTo || ch.versionId !== v.id)) {
      throw new Error('promotion did not confirm the pushed version');
    }
    pushLog(`✓ ${opts.slug} → ${ch.channel} now points at ${version}`);
    for (const line of safetyCopyLines(ch)) pushLog(line);
    reportStoreBackfill(ch, pushLog);
    if (jsonPush) pushResult('live', [], null, ch.installsNotMoved);
  } else if (v.admission === 'admitted') {
    // A prerelease is a preview or test build: production moves to releases alone, so it is not offered.
    pushLog(
      isPrereleaseVersion(version)
        ? '  a prerelease is a preview or test build, never promoted to prod — push a release version to go live.'
        : '  promote it to a channel to go live (or push with --promote prod).',
    );
  } else {
    pushLog('  admit it in the console to let a scope bind it.');
  }
}

// Preserve the published ID if promotion or reading its review fails.
let pushedId: string | null = null;

function pushResult(
  outcome: 'live' | 'waiting' | 'failed',
  needs: string[] = [],
  review: ReturnType<typeof reviewJson> | null = null,
  /** Installs a live promote did not move, for a script reading stdout; present only when there are some. */
  installsNotMoved: { scopeId: string; reason: string }[] = [],
): void {
  console.log(pushResultBody(outcome, pushedId, needs, review, installsNotMoved));
}

async function cmdVersions(): Promise<void> {
  const slug = argv[1];
  if (!slug || slug.startsWith('--')) {
    console.error('usage: substrat versions <slug>');
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  // Best-effort: a tenant lets `versions` cross-check installs for a lineage fork (#399).
  // Absent or unresolvable, the listing still works — only the fork hint degrades.
  const tenantId = await resolveTenantId(controlPlaneUrl, header, auth.tenant).catch(() => undefined);
  await printVersions(controlPlaneUrl, header, slug, tenantId);
}

/**
 * `substrat installs <slug>` — the workspace's installs of one vertical, from the
 * directory (#424 CLI parity). Tenant-narrowed server-side for a builder session;
 * staff pass --tenant to act for one workspace.
 */
async function cmdInstalls(): Promise<void> {
  const slug = argv[1];
  if (!slug || slug.startsWith('--')) {
    console.error('usage: substrat installs <slug> [--active] [--tenant <id-or-slug>]');
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  const tenantId = await resolveTenantId(
    controlPlaneUrl,
    header,
    auth.tenant,
  );
  await printInstalls(controlPlaneUrl, header, tenantId, slug, jsonOutput, argv.includes('--active'));
}

/** `substrat install <slug>` (#4599): install an app the workspace owns, as the person signed in. */
async function cmdInstall(): Promise<void> {
  const slug = argv[1];
  if (!slug || slug.startsWith('--')) {
    console.error('usage: substrat install <slug> [--name <n>] [--config KEY=VALUE ...] [--people-master <scopeId>] [--host <scopeId>] [--use <contract>=<scopeId> ...] [--json] [--tenant <id-or-slug>]');
    process.exit(1);
  }
  const auth = environmentAuth(requiredOptionValue('tenant'));
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  const tenantId = await resolveTenantId(controlPlaneUrl, header, auth.tenant);
  await installApp({
    controlPlaneUrl, header, tenantId, slug,
    name: requiredOptionValue('name'),
    config: repeatedFlag('config'),
    peopleMaster: requiredOptionValue('people-master'),
    host: requiredOptionValue('host'),
    use: repeatedFlag('use'),
    json: argv.includes('--json'),
  });
}

/** `substrat update <slug|scopeId>` (#4599): move an install to its app's current prod version. */
async function cmdUpdate(): Promise<void> {
  const target = argv[1];
  if (!target || target.startsWith('--')) {
    console.error('usage: substrat update <slug|scopeId> [--snapshot] [--ack-export-break] [--json] [--tenant <id-or-slug>]');
    process.exit(1);
  }
  const auth = environmentAuth(requiredOptionValue('tenant'));
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  const tenantId = await resolveTenantId(controlPlaneUrl, header, auth.tenant);
  await updateInstall({
    controlPlaneUrl, header, tenantId, target,
    snapshot: argv.includes('--snapshot'),
    ackExportBreak: argv.includes('--ack-export-break'),
    json: argv.includes('--json'),
  });
}

/** The slug a read-only command names: its first argument, else this project's (as `push` derives it). */
function projectSlug(): string {
  const named = argv[1] && !argv[1].startsWith('--') ? argv[1] : undefined;
  const slug = named ?? readVerticalMeta('.').slug;
  if (!slug) {
    console.error(`usage: substrat ${argv[0]} <slug> — or run it in an app's directory`);
    process.exit(1);
  }
  return slug;
}

/** `substrat promote [slug] --review-only` — the promote review, read without promoting. */
async function cmdPromoteReview(): Promise<void> {
  const slug = projectSlug();
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  const review = await readPromoteReview({ controlPlaneUrl, header, slug, channel: flag('channel') ?? 'prod', versionId: optionValue('version') });
  // `text` is the terminal's rendering, so a tool shows a person exactly what the CLI says.
  const result = reviewJson(review);
  if (argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else console.log(result.text);
}

/** `substrat status [slug]` — what prod serves, what waits, previews and failures. */
async function cmdStatus(): Promise<void> {
  const slug = projectSlug();
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  const status = await readStatus({ controlPlaneUrl, header, slug });
  if (argv.includes('--json')) console.log(JSON.stringify(status, null, 2));
  else console.log(formatStatus(status).join('\n'));
}

function dashboardLogin() {
  const auth = environmentAuth();
  const bearerToken = environmentFor(loadConfig(), auth.controlPlaneUrl)?.bearerToken;
  if (auth.kind !== 'session' || !bearerToken) {
    throw new Error('the dashboard reads with your browser login, not a service token — run `substrat login`');
  }
  const dashboardUrl = optionValue('dashboard') ?? process.env.SUBSTRAT_DASHBOARD_URL ?? dashboardUrlFor(auth.controlPlaneUrl);
  if (!dashboardUrl) {
    throw new Error(`no dashboard pairs with ${auth.controlPlaneUrl} — pass --dashboard <url> or set SUBSTRAT_DASHBOARD_URL`);
  }
  return { auth, dashboardUrl, bearerToken };
}

async function dashboardTeam({ auth, dashboardUrl, bearerToken }: ReturnType<typeof dashboardLogin>) {
  const teamId = await resolveTenantId(
    auth.controlPlaneUrl,
    auth.header,
    auth.tenant,
  );
  return { dashboardUrl, bearerToken, teamId };
}

async function cmdClone(): Promise<void> {
  const valid = !positional(2, ['json']) && (!argv.includes('--tenant') || optionValue('tenant'));
  const result = await cloneProject(valid ? positional(0, ['json']) : undefined, positional(1, ['json']),
    async (slug) => requestClone(await dashboardTeam(dashboardLogin()), slug));
  if (argv.includes('--json')) console.log(JSON.stringify(result));
  else if (result.error) console.error(result.error);
  else console.log(`Cloned ${result.slug} into ${result.dir} at ${result.revision}.`);
  if (result.error) process.exitCode = 1;
}

const REPO_USAGE = `usage: substrat repo access <slug> [--tenant <workspace>] [--json]
       substrat repo setup-git <slug> [--tenant <workspace>]
       substrat repo setup-git --undo`;

/** `git` with each value one argument and no shell, so an empty value reaches git as one (#4607). */
const runGit: GitRunner = (args) => {
  const r = spawnSync('git', [...args], { encoding: 'utf8', shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '' };
};

/**
 * `substrat repo access <slug>` — a read credential for the app's own repository — and
 * `substrat repo setup-git` — `substrat git-credential` made git's helper for its host (#4607).
 */
async function cmdRepo(): Promise<void> {
  const sub = positional(0, ['json', 'undo']);
  if (sub === 'setup-git' && argv.includes('--undo')) {
    if (positional(1, ['undo'])) throw new Error('substrat repo setup-git --undo takes no app: it undoes every host it set up');
    const hosts = undoSetupGit(runGit);
    console.log(hosts.length
      ? `Removed substrat git-credential from your global git config for ${hosts.map((h) => `https://${h}`).join(', ')}.`
      : 'Your global git config has no substrat git-credential setup to remove.');
    return;
  }
  if (sub !== 'access' && sub !== 'setup-git') {
    console.error(REPO_USAGE);
    process.exit(1);
  }
  const valid = !positional(2, ['json']) && (!argv.includes('--tenant') || optionValue('tenant'));
  const result = await repoAccess(valid ? positional(1, ['json']) : undefined,
    async (slug) => requestClone(await dashboardTeam(dashboardLogin()), slug));
  if (sub === 'setup-git') {
    if ('error' in result) {
      console.error(result.error);
      process.exitCode = 1;
    } else if (result.kind === 'github') {
      console.error(`${result.slug} builds from ${result.remote}: git uses your own GitHub access there, and nothing is set up.`);
      process.exitCode = 1;
    } else {
      const set = setupGit(new URL(result.remote).host, runGit);
      console.log(['Set in your global git config:', ...set.map((line) => `  ${line}`),
        `Clone with: git clone ${result.remote}`, 'Undo with: substrat repo setup-git --undo'].join('\n'));
    }
    return;
  }
  // The token goes only to a tool that asked for JSON; a person reads where the source is.
  if (argv.includes('--json')) console.log(JSON.stringify(result));
  else if ('error' in result) console.error(result.error);
  else console.log(formatRepoAccess(result));
  if ('error' in result) process.exitCode = 1;
}

/**
 * `substrat git-credential <get|store|erase>` — git's credential helper for a project's hosted
 * repository, set up once per host with `substrat repo setup-git <slug>` (`setupGit`, repo-access.ts):
 * an empty helper first, so no other helper (a keychain) is asked to store the token, then this one.
 * Prints nothing but the credential, and nothing at all (exit 0) when it has none to give.
 */
async function cmdGitCredential(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const answer = await gitCredential(argv[1] ?? '', Buffer.concat(chunks).toString('utf8'), {
    deployments: async () => {
      const { dashboardUrl, bearerToken } = dashboardLogin();
      return readDashboard({ dashboardUrl, bearerToken, allWorkspaces: true });
    },
    access: async (teamId, slug) => {
      const { dashboardUrl, bearerToken } = dashboardLogin();
      return requestClone({ dashboardUrl, bearerToken, teamId }, slug);
    },
    warn: (line) => console.error(line),
  });
  process.stdout.write(answer);
}

/** `substrat dashboard <path>` — one of the dashboard's team reads, with the browser login. */
async function cmdDashboard(): Promise<void> {
  const path = argv[1];
  if (!path || path.startsWith('--')) {
    console.error('usage: substrat dashboard <path> [--tenant <id-or-slug>] [--dashboard <url>]   e.g. substrat dashboard apps');
    process.exit(1);
  }
  const login = dashboardLogin();
  const { dashboardUrl, bearerToken } = login;
  if (argv.includes('--all-workspaces')) {
    if (path !== 'deployments' || argv.includes('--tenant') || argv.includes('--versions')) {
      throw new Error('use substrat dashboard deployments --all-workspaces without --tenant or --versions');
    }
    const groups = await readDashboard({ dashboardUrl, bearerToken, allWorkspaces: true });
    console.log(JSON.stringify(groups, null, 2));
    return;
  }
  const { teamId } = await dashboardTeam(login);
  const versions = optionValue('versions');
  const route = path === 'deployments' && versions ? `deployments?versions=${encodeURIComponent(versions)}` : path;
  console.log(JSON.stringify(await readDashboard({ dashboardUrl, bearerToken, teamId, path: route }), null, 2));
}

/** `substrat changes [slug]` — the open pull requests or chat branches, checks and previews. */
async function cmdChanges(): Promise<void> {
  const slug = projectSlug();
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  const changes = await readChanges({ controlPlaneUrl, header, slug });
  if (argv.includes('--json')) console.log(JSON.stringify(changes, null, 2));
  else console.log(formatChanges(changes).join('\n'));
}

async function cmdPromote(): Promise<void> {
  const slug = argv[1];
  // `prod` is the only channel (#509 retired dev/staging), so --channel is optional and
  // defaults to it; a non-prod value still passes through and the control plane refuses it.
  const channel = flag('channel') ?? 'prod';
  const version = flag('version');
  if (!slug || slug.startsWith('--') || !version) {
    console.error(
      'usage: substrat promote <slug> --version <versionId> [--ack-permissions] [--ack-migrations] [--ack-export-break] [--ack-entitlement-change] [--without-copy] [--copy-skipped <id,…>] [--no-copy <installs>:<teams>] [--review <token>] [--earlier-major-ends <date>] [--earlier-major <N>]',
    );
    process.exit(1);
  }
  // #2333: the review the acknowledgements answer, as a refusal printed it.
  const reviewFlag = flag('review');
  const review = reviewFlag === undefined ? undefined : parseReviewToken(reviewFlag);
  if (review === null) {
    console.error('--review takes the token a refused promote printed (<base>:<digest>)');
    process.exit(1);
  }
  // K-79 (amended): the installs a refused promote named as getting no safety copy, as it printed them.
  const copySkippedFlag = flag('copy-skipped');
  const copySkipped = copySkippedFlag === undefined ? undefined : copySkippedFlag.split(',').map((id) => id.trim()).filter((id) => id.length > 0);
  if (copySkipped !== undefined && copySkipped.length === 0) {
    console.error('--copy-skipped takes the installs a refused promote named, comma-separated');
    process.exit(1);
  }
  // K-79 (amended): the counts a refused promote named of installs that get no copy at all.
  const noCopyFlag = flag('no-copy');
  const noCopyMatch = noCopyFlag === undefined ? undefined : /^([1-9]\d*):([1-9]\d*)$/.exec(noCopyFlag.trim());
  if (noCopyFlag !== undefined && !noCopyMatch) {
    console.error('--no-copy takes the counts a refused promote named: <installs>:<teams>');
    process.exit(1);
  }
  const noCopy = noCopyMatch ? { installs: Number(noCopyMatch[1]), teams: Number(noCopyMatch[2]) } : undefined;
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  const acknowledge =
    argv.includes('--ack-permissions') || argv.includes('--ack-migrations') || argv.includes('--ack-export-break') ||
    argv.includes('--ack-entitlement-change') || argv.includes('--without-copy') || copySkipped || noCopy
      ? {
          ...(argv.includes('--ack-permissions') ? { permissionChange: true } : {}),
          ...(argv.includes('--ack-migrations') ? { migrationChange: true } : {}),
          ...(argv.includes('--ack-export-break') ? { exportBreak: true } : {}),
          // #3721: move installs whose tenant holds only a renamed entitlement key anyway.
          ...(argv.includes('--ack-entitlement-change') ? { entitlementChange: true } : {}),
          // K-79: release it without the safety copy of the data it migrates.
          ...(argv.includes('--without-copy') ? { withoutCopy: true } : {}),
          ...(copySkipped ? { copySkipped } : {}),
          ...(noCopy ? { noCopy } : {}),
          ...(review ? { review } : {}),
        }
      : review
        ? { review }
        : undefined;
  // K-65 (#3539): stated when the promote releases a listed app's new major; the control plane judges it.
  const earlierMajorEndsAt = flag('earlier-major-ends');
  // K-65 (#3539): a release into an earlier major, on its own script; the control plane judges it.
  const earlierMajorFlag = flag('earlier-major');
  const earlierMajor = earlierMajorFlag === undefined ? undefined : Number(earlierMajorFlag);
  if (earlierMajor !== undefined && !(Number.isInteger(earlierMajor) && earlierMajor >= 0)) {
    console.error('--earlier-major takes the major to release into, a whole number (K-65)');
    process.exit(1);
  }
  const ch = await promote({
    controlPlaneUrl, header, slug, channel, versionId: version, acknowledge,
    ...(earlierMajorEndsAt ? { earlierMajorEndsAt } : {}),
    ...(earlierMajor !== undefined ? { earlierMajor } : {}),
  });
  console.log(ch.earlierMajor
    ? `✓ ${slug} → major ${ch.earlierMajor.major} now runs ${ch.earlierMajor.versionId}; ${ch.channel} still points at ${ch.versionId}`
    : `✓ ${slug} → ${ch.channel} now points at ${ch.versionId}`);
  for (const line of safetyCopyLines(ch)) console.log(line);
  if (ch.exportBreaks) {
    console.error(
      `\n⚠ acknowledged: this version drops or re-versions an export these apps import — their edges stop delivering it:\n` +
        exportBreakLines(ch.exportBreaks).join('\n'),
    );
  }
  reportStoreBackfill(ch);
  reportPeopleBindings(ch);
}

/**
 * K-63: what a promote did for installs that now take their people from a master. Silent unless the
 * version names one and something was bound or is owed. The master is the tenant's to choose, so an
 * install the platform may not bind is a warning naming where the tenant chooses, never a retry.
 */
function reportPeopleBindings(result: PromoteResult, log: (line: string) => void = console.log): void {
  const people = result.peopleBindings;
  if (!people) return;
  for (const b of people.bound ?? []) log(`  + install ${b.scopeId} (tenant ${b.tenantId}) takes its people from ${b.master} install ${b.targetScopeId}`);
  if (people.dryRun && people.wouldBind?.length) {
    log('  people masters: NOTHING was bound; binding is switched off on this platform. It would bind:');
    for (const b of people.wouldBind) log(`    install ${b.scopeId} (tenant ${b.tenantId}) to ${b.master} install ${b.targetScopeId}`);
  }
  if (people.choiceNeeded.length > 0) {
    console.error(
      `\n⚠ these installs now take their people from another app, and no install of it is bound for them:\n` +
        people.choiceNeeded.map((e) => `  - install ${e.scopeId} (tenant ${e.tenantId}): ${e.master}, ${e.reason}`).join('\n') +
        `\n  Each tenant chooses the master on the app's Peers panel; until then its calls to it may be refused.`,
    );
  }
  if (people.failed?.length || people.notTried?.length || people.error) {
    console.error(
      `\n⚠ the people-master step did not finish:` +
        (people.failed ?? []).map((e) => `\n  - install ${e.scopeId} (tenant ${e.tenantId}) failed${e.master ? ` (${e.master})` : ''}: ${e.reason}`).join('') +
        (people.notTried ?? []).map((e) => `\n  - install ${e.scopeId} (tenant ${e.tenantId}) not tried`).join('') +
        (people.error ? `\n  ${people.error}` : '') +
        `\n  What is listed above as bound stands. Promote again to retry the rest.`,
    );
  }
  if (people.otherTenants) log(`  + people masters ${people.dryRun ? 'read (nothing bound)' : 'settled'} for ${people.otherTenants} other installed tenant(s)`);
}

/**
 * Report what a promote minted for tenants that predate the declaration (#825). Silent
 * unless something happened: a version that declares no new store says nothing, a version
 * that declares one names each tenant it was minted for, and a backfill the platform could
 * not complete is a loud warning with the per-scope retry — never a silent gap that
 * surfaces later as a runtime throw in production.
 */
function reportStoreBackfill(result: PromoteResult, log: (line: string) => void = console.log): void {
  const backfill = result.storeBackfill;
  if (!backfill) return;
  for (const s of backfill.minted) {
    log(`  + minted ${s.binding} (${s.kind}) for tenant ${s.tenantId}`);
  }
  if (backfill.otherTenants) {
    log(`  + declared store(s) minted for ${backfill.otherTenants} other installed tenant(s)`);
  }
  if (backfill.error) {
    console.error(
      `\n⚠ declared store(s) could NOT be minted for every installed tenant: ${backfill.error}\n` +
        '  Those tenants will fail at first use. Retry with `substrat promote` again, or per\n' +
        '  scope with `substrat scope provision <scopeId>`; `substrat scope status` shows the gap.',
    );
  }
}

const STORE_DRIVER_USAGE = [
  'usage: substrat store-driver upload   --driver <driver> --dir <dir> --entry <driver_x/…/module.py> [--commit <sha>]',
  '       substrat store-driver publish  --driver <driver> --dir <dir> --entry <driver_x/…/module.py> [--commit <sha>] [--wait <90s|30m|2h>]',
  '       substrat store-driver approve  --driver <driver> --sha256 <sha256> --reason <text> --source-references <json-file> --isolation-review <json-file> --schema <n> [--foundation <n>] --class-name <Class> [--operation <name> ...]',
  '       substrat store-driver revoke   --driver <driver> --sha256 <sha256> --reason <text> [--emergency]',
  '       substrat store-driver rollout  --driver <driver> --sha256 <sha256>',
  '       substrat store-driver rollback --driver <driver>',
  '       substrat store-driver status   --driver <driver> [--json]',
  '       substrat store-driver rebuild  --driver <driver> [--deploy-finished]',
  '       source-references JSON: [{"repository":"https://host/path","commit":"<40-or-64 lowercase hex>"}]',
  '       isolation-review JSON: separateScriptPerTenant/noOutboundAccess/envelopeVerifiedOutsideDriver each {met:boolean,evidence:string}; envelopeChecked/reservedOperationsChecked/noModuleStateChecked each {checked:true,evidence:string}',
];

async function cmdStoreDriver(): Promise<void> {
  const sub = argv[1];
  if (argv.includes('--kind')) {
    console.error('--kind was renamed --driver');
    process.exit(1);
  }
  const driver = optionValue('driver');
  if (!['upload', 'publish', 'approve', 'revoke', 'rollout', 'rollback', 'status', 'rebuild'].includes(sub ?? '') || !driver) {
    for (const line of STORE_DRIVER_USAGE) console.error(line);
    process.exit(1);
  }
  const sha256 = flag('sha256');
  if (['rollout', 'approve', 'revoke'].includes(sub!) && !isReleaseSha(sha256)) {
    console.error(`${sub === 'rollout' ? 'a rollout' : sub === 'approve' ? 'an approval' : 'a revoke'} names the release by --sha256 <64 lowercase hex>, as \`store-driver upload\` printed it`);
    for (const line of STORE_DRIVER_USAGE) console.error(line);
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  console.log(`control plane ${controlPlaneUrl}`);
  const plane = { controlPlaneUrl, header, driver };
  if (sub === 'status') {
    const view = await storeDriverStatus(plane);
    if (argv.includes('--json')) {
      console.log(JSON.stringify(view, null, 2));
      return;
    }
    for (const line of storeDriverStatusLines(driver, view)) console.log(line);
    for (const line of approvalStatusLines(view)) console.log(line);
    return;
  }
  if (sub === 'approve') {
    const reason = optionValue('reason');
    const sourceReferencesFile = optionValue('source-references');
    const isolationReviewFile = optionValue('isolation-review');
    const schema = optionValue('schema');
    const foundation = optionValue('foundation');
    const className = optionValue('class-name');
    // A bare `--foundation` is refused, never read as "no foundation": the first approval fixes it.
    if (!reason || !sourceReferencesFile || !isolationReviewFile || !schema || !className ||
        (argv.includes('--foundation') && foundation === undefined)) {
      for (const line of STORE_DRIVER_USAGE) console.error(line);
      process.exit(1);
    }
    const body = approvalFromFiles({ reason, sourceReferencesFile, isolationReviewFile, schema,
      ...(foundation === undefined ? {} : { foundation }), className, operations: repeatedFlag('operation') });
    const result = await planeFor(controlPlaneUrl, header).approveStoreDriverRelease(driver, sha256!, body);
    for (const line of approvalLines(result)) console.log(line);
    return;
  }
  if (sub === 'revoke') {
    const reason = optionValue('reason');
    if (!reason) {
      for (const line of STORE_DRIVER_USAGE) console.error(line);
      process.exit(1);
    }
    await revokeStoreDriverUntilComplete({ client: planeFor(controlPlaneUrl, header), driver, sha256: sha256!,
      reason: storeDriverReviewText(reason, 'reason'), emergency: argv.includes('--emergency'),
      progress: (line) => console.log(line) });
    return;
  }
  if (sub === 'rebuild') {
    const { pass, rebuild } = await rebuildStoreDriver({ ...plane, deployFinished: argv.includes('--deploy-finished') });
    console.log(`✓ ${driver} rebuild: ${pass.outcome}, ${pass.walked.length} script(s) walked, ${pass.uploaded.length} uploaded this run`);
    for (const line of storeDriverRebuildLines(rebuild)) console.log(line);
    if (pass.outcome === 'paused') console.log('  scripts remain: run the same command again to continue');
    if (pass.outcome === 'held') console.log('  a rollout or rollback holds the driver: run it again once that ends');
    if (pass.outcome === 'busy') console.log('  another pass is rebuilding the driver: run `store-driver status` to follow it');
    return;
  }
  if (sub === 'upload' || sub === 'publish') {
    const dir = flag('dir');
    const entry = flag('entry');
    if (!dir || !entry) {
      for (const line of STORE_DRIVER_USAGE) console.error(line);
      process.exit(1);
    }
    const files = packedFilesOf(dir);
    const body = packStoreDriverDir(dir, entry, flag('commit') ?? sourceCommitOf(dir, files));
    if (sub === 'publish') {
      const waitMs = argv.includes('--wait') ? parseWaitMs(optionValue('wait') ?? '') : 0;
      const { outcome } = await publishStoreDriver({ client: planeFor(controlPlaneUrl, header), driver, body, waitMs, pollMs: 10_000,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)), log: (line) => console.log(line) });
      if (outcome === 'awaiting-approval') process.exit(2);
      return;
    }
    const { release } = await uploadStoreDriverRelease({ ...plane, body });
    console.log(`✓ stored ${driver} ${release.sha256} (commit ${release.sourceCommit})`);
    for (const line of storeDriverPackLines({ files, skipped: skippedInstallerMarkersOf(dir), sha256: release.sha256, sourceCommit: release.sourceCommit })) console.log(line);
    console.log(uploadApprovalLine(driver, release.sha256));
    return;
  }
  const result =
    sub === 'rollback'
      ? await rollBackStoreDriver(plane)
      : await rollOutStoreDriver({ ...plane, sha256: sha256! });
  console.log(`✓ ${driver} ${result.rollout.action} to ${result.rollout.sha256}: ${result.rollout.state} (${result.moved.length} app(s) this run)`);
  if (!result.complete) console.log('  apps remain: run the same command again to continue');
}


async function cmdPublish(): Promise<void> {
  const slug = argv[1];
  if (!slug || slug.startsWith('--')) {
    console.error('usage: substrat publish <slug>');
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  await requestPublish({ controlPlaneUrl, header, slug });
  console.log(`✓ publish requested for ${slug} — a Substrat operator will review it`);
}

async function cmdUnpublish(): Promise<void> {
  const slug = argv[1];
  if (!slug || slug.startsWith('--')) {
    console.error('usage: substrat unpublish <slug>');
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  const r = await setListing({ controlPlaneUrl, header, slug, listed: false });
  console.log(`✓ ${r.slug} unpublished`);
}

async function cmdConnection(): Promise<void> {
  const sub = argv[1];
  const connectionId = argv[2];
  if (!connectionId || connectionId.startsWith('--') || !['bind', 'unbind', 'bindings'].includes(sub ?? '')) {
    throw new Error('usage: substrat connection bind <id> --scope <id> --operation <module/operation> --permission <key> [--organization-id <id|null>] [--currency SEK] [--horizon-years 50] [--from-year <year> --to-year <year>] [--folder <drive path>] [--tenant <id-or-slug>]\n       substrat connection unbind <id> --scope <id> [--tenant <id-or-slug>]\n       substrat connection bindings <id> [--tenant <id-or-slug>]');
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  const tenantId = await resolveTenantId(controlPlaneUrl, header, auth.tenant);
  const opts = { controlPlaneUrl, header, tenantId, connectionId };
  if (sub === 'bindings') {
    await printConnectionBindings(opts);
    return;
  }
  if (sub === 'unbind') {
    const scopeId = flag('scope');
    if (!scopeId) throw new Error('connection unbind requires --scope');
    console.log(JSON.stringify(await removeConnectionBinding({ ...opts, scopeId }), null, 2));
    return;
  }
  const scopeId = flag('scope'), operation = flag('operation'), permission = flag('permission');
  if (!scopeId || !operation || !permission) throw new Error('connection bind requires --scope, --operation and --permission');
  const numberFlag = (name: string): number | undefined => {
    const raw = flag(name);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!raw.trim() || !Number.isSafeInteger(value)) throw new Error(`--${name} must be an integer`);
    return value;
  };
  const organization = flag('organization-id');
  const fromYear = numberFlag('from-year'), toYear = numberFlag('to-year');
  if ((fromYear === undefined) !== (toYear === undefined)) throw new Error('--from-year and --to-year must be supplied together');
  const input = {
    operation, permission,
    ...(organization === undefined ? {} : { organizationId: organization === 'null' ? null : numberFlag('organization-id') }),
    ...(flag('currency') === undefined ? {} : { currency: flag('currency') }),
    ...(flag('horizon-years') === undefined ? {} : { horizonYears: numberFlag('horizon-years') }),
    ...(fromYear === undefined || toYear === undefined ? {} : { window: { fromYear, toYear } }),
    ...(flag('folder') === undefined ? {} : { folder: flag('folder') }),
  };
  console.log(JSON.stringify(await bindConnectionScope({ ...opts, scopeId, input }), null, 2));
}

async function cmdScope(): Promise<void> {
  const sub = argv[1];
  const scope = argv[2];
  const usage =
    'usage: substrat scope pull <scopeId> [--full] [--out <dir>] [--tenant <id-or-slug>]\n' +
    '       substrat scope restore <scopeId> --file <backup.sqlite|.dump.json> [--accept-schema-loss <reason>] [--accept-empty-cells <reason>] [--tenant <id-or-slug>]\n' +
    '       substrat scope status <scopeId> [--tenant <id-or-slug>]\n' +
    '       substrat scope seats <scopeId> [--role <key>] [--json] [--tenant <id-or-slug>]\n' +
    '       substrat scope unseat <scopeId> --principal <id> --role <key> [--system-held] [--tenant <id-or-slug>]\n' +
    '       substrat scope provision <scopeId> [--tenant <id-or-slug>]\n' +
    '       substrat scope adopt-serving <scopeId> [--ack-export-break] [--tenant <id-or-slug>]\n' +
    '       substrat scope adopt-serving --vertical <slug> [--ack-export-break]\n' +
    '       substrat scope bind <scopeId> --version <versionId> [--snapshot] [--ack-export-break] [--tenant <id-or-slug>]\n' +
    '       substrat scope domain <scopeId> --domain <fqdn> [--surface app] [--canonical] [--tenant <id-or-slug>]\n' +
    '       substrat scope rebind <scopeId> --to <vertical> [--ack-migrations] [--review <token>] [--abandon-data] [--ack-export-break] [--tenant <id-or-slug>]';
  const known =
    sub === 'pull' || sub === 'restore' || sub === 'status' || sub === 'provision' ||
    sub === 'adopt-serving' || sub === 'bind' || sub === 'domain' || sub === 'rebind' ||
    sub === 'seats' || sub === 'unseat';
  // adopt-serving --vertical takes no positional scopeId; every other form requires one.
  const wantsScope = !(sub === 'adopt-serving' && flag('vertical'));
  if (!known || (wantsScope && (!scope || scope.startsWith('--')))) {
    console.error(usage);
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  if (sub === 'adopt-serving' && flag('vertical')) {
    await adoptVerticalServing({
      controlPlaneUrl, header, slug: flag('vertical')!, ackExportBreak: argv.includes('--ack-export-break'),
    });
    return;
  }
  // Past the vertical-wide branch, every form needs a scopeId (the guard above enforced it).
  if (!scope) {
    console.error(usage);
    process.exit(1);
  }
  const tenantId = await resolveTenantId(
    controlPlaneUrl,
    header,
    auth.tenant,
  );
  if (sub === 'status') {
    await scopeStatus({ controlPlaneUrl, header, tenantId, scopeId: scope });
    return;
  }
  // #3721: who holds which role, and the take-back of ONE named seat (staff). No bulk form.
  if (sub === 'seats') {
    const seats = await readSeats({ controlPlaneUrl, header, tenantId, scopeId: scope });
    const role = flag('role');
    if (jsonOutput) console.log(JSON.stringify(role === undefined ? seats : seats.filter((s) => s.roleKey === role), null, 2));
    else for (const line of formatSeats(seats, role)) console.log(line);
    return;
  }
  if (sub === 'unseat') {
    const principal = flag('principal');
    const roleKey = flag('role');
    if (!principal || !roleKey) {
      console.error(usage);
      process.exit(1);
    }
    // --system-held: the explicit word a seat in a role stored holder: 'system' needs (the app refuses it otherwise).
    const taken = await unseat(
      { controlPlaneUrl, header, tenantId, scopeId: scope },
      { principal, roleKey, ...(argv.includes('--system-held') ? { systemHeld: true as const } : {}) },
    );
    console.log(`✓ took back ${taken.principal}'s seat in role '${taken.roleKey}' in scope ${scope} (operation ${taken.operationId}).`);
    console.log(`  still held there: ${taken.remaining.length ? taken.remaining.join(', ') : 'nothing'}`);
    if (taken.auditWarning) console.log(`  ⚠ ${taken.auditWarning}`);
    return;
  }
  if (sub === 'adopt-serving') {
    await adoptScopeServing({
      controlPlaneUrl, header, tenantId, scopeId: scope, ackExportBreak: argv.includes('--ack-export-break'),
    });
    return;
  }
  if (sub === 'bind') {
    const version = flag('version');
    if (!version) {
      console.error(usage);
      process.exit(1);
    }
    await bindScopeVersion({
      controlPlaneUrl, header, tenantId, scopeId: scope,
      versionId: version, snapshot: argv.includes('--snapshot'),
      ackExportBreak: argv.includes('--ack-export-break'),
    });
    return;
  }
  if (sub === 'domain') {
    const domain = flag('domain');
    if (!domain) {
      console.error(usage);
      process.exit(1);
    }
    const surface = flag('surface') ?? 'app';
    const bound = await bindScopeHostname({
      controlPlaneUrl, header, tenantId, scopeId: scope, surface, domain,
      canonical: argv.includes('--canonical'),
    });
    if (bound.status === 'active') {
      console.log(`✓ https://${bound.hostname} serves scope ${scope} (surface '${surface}')`);
    } else {
      console.log(`✓ ${bound.hostname} recorded (${bound.status}) on scope ${scope}, surface '${surface}'`);
      console.log('  it goes live once DNS validation and certificate issuance complete');
      const records = formatDnsRecords(bound.validationRecords ?? []);
      if (records) console.log(records);
    }
    return;
  }
  if (sub === 'rebind') {
    const to = flag('to');
    if (!to) {
      console.error(usage);
      process.exit(1);
    }
    // #2347: the review the migration acknowledgement answers, as a refusal printed it.
    const reviewFlag = flag('review');
    const review = reviewFlag === undefined ? undefined : parseReviewToken(reviewFlag);
    if (review === null) {
      console.error('--review takes the token a refused rebind printed (<base>:<digest>)');
      process.exit(1);
    }
    await rebindScopeVertical({
      controlPlaneUrl, header, tenantId, scopeId: scope,
      vertical: to, ackMigrations: argv.includes('--ack-migrations'),
      abandonData: argv.includes('--abandon-data'),
      ackExportBreak: argv.includes('--ack-export-break'),
      ...(review ? { review } : {}),
    });
    return;
  }
  if (sub === 'provision') {
    await provisionScope({ controlPlaneUrl, header, tenantId, scopeId: scope });
    return;
  }
  if (sub === 'restore') {
    const file = flag('file');
    if (!file) {
      console.error(usage);
      process.exit(1);
    }
    const reason = flag('accept-schema-loss');
    if (reason !== undefined && reason.trim() === '') {
      console.error('--accept-schema-loss takes the reason the admin log records');
      process.exit(1);
    }
    const emptyReason = flag('accept-empty-cells');
    if (emptyReason !== undefined && emptyReason.trim() === '') {
      console.error('--accept-empty-cells takes the reason the admin log records');
      process.exit(1);
    }
    await restoreScope({
      controlPlaneUrl, header, tenantId, scopeId: scope, file,
      ...(reason === undefined ? {} : { acceptSchemaLoss: { reason } }),
      ...(emptyReason === undefined ? {} : { acceptEmptyCells: { reason: emptyReason } }),
    });
    return;
  }
  await pullScope({
    controlPlaneUrl,
    header,
    tenantId,
    scopeId: scope,
    full: argv.includes('--full'),
    outDir: flag('out') ?? '.substrat',
  });
}

/** A workspace's entitlement keys (control-plane.md §4.3, #2778); the plane judges who may grant or revoke. */
async function cmdEntitlements(): Promise<void> {
  const sub = argv[1];
  const key = argv[2];
  const usage =
    'usage: substrat entitlements list [--tenant <id-or-slug>]\n' +
    '       substrat entitlements grant <key> [--plan <name>] [--expires <iso>] [--quota <n>] [--tenant <t>]\n' +
    '       substrat entitlements revoke <key> [--tenant <t>]';
  const needsKey = sub === 'grant' || sub === 'revoke';
  if (!['list', 'grant', 'revoke'].includes(sub ?? '') || (needsKey && (!key || key.startsWith('--')))) {
    console.error(usage);
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  const tenantId = await resolveTenantId(
    controlPlaneUrl,
    header,
    auth.tenant,
  );
  const target = { controlPlaneUrl, header, tenantId };
  const rows =
    sub === 'list'
      ? await listEntitlements(target)
      : sub === 'grant'
        ? await grantEntitlement(target, key!, planOf({ plan: flag('plan'), expires: flag('expires'), quota: flag('quota') }))
        : await revokeEntitlement(target, key!);
  if (jsonOutput && sub === 'list') {
    return printJson(rows.map(({ entitlementKey, plan, quota, expiresAt }) => ({
      entitlementKey, plan: plan ?? null, quota: quota ?? null, expiresAt: expiresAt ?? null,
    })));
  }
  console.log(formatEntitlements(rows));
  if (sub !== 'list') console.log(`\n${ENTITLEMENT_CHANGE_REACH}`);
}

/** Staff's mark that the platform does not bill a team (D-88 amendment, proposed); the plane judges who may. */
async function cmdBilling(): Promise<void> {
  const sub = argv[2];
  const usage =
    'usage: substrat billing not-billable show --tenant <id-or-slug>\n' +
    '       substrat billing not-billable set --reason <text> [--until <iso>] --tenant <t>\n' +
    '       substrat billing not-billable end --tenant <t>';
  if (argv[1] !== 'not-billable' || !['show', 'set', 'end'].includes(sub ?? '')) {
    console.error(usage);
    process.exit(1);
  }
  const input = sub === 'set' ? notBillableInputOf({ reason: requiredOptionValue('reason'), until: requiredOptionValue('until') }) : undefined;
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  announce(auth);
  const tenantId = await resolveTenantId(controlPlaneUrl, header, auth.tenant);
  const target = { controlPlaneUrl, header, tenantId };
  const reading = sub === 'show' ? await readNotBillable(target) : sub === 'set' ? await markNotBillable(target, input!) : await endNotBillable(target);
  if (jsonOutput) return printJson(reading);
  console.log(formatNotBillable(reading));
}

/**
 * Surface hostname bindings (K-26 multi-surface — the CLI half of the dashboard's
 * Domains tab). Tenant-narrowed server-side: a builder session or push token reaches
 * only its own workspace's rows; staff pass --tenant to act for one.
 */
async function cmdHostnames(): Promise<void> {
  const sub = argv[1];
  const usage =
    'usage: substrat hostnames <slug> [--tenant <id-or-slug>]\n' +
    '       substrat hostnames bind <slug> --surface <s> [--domain <d>] [--scope <id>] [--canonical] [--tenant <t>]\n' +
    '       substrat hostnames verify <hostname> [--tenant <t>]\n' +
    '       substrat hostnames unbind <hostname> [--tenant <t>]';
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;

  if (sub === 'unbind') {
    const hostname = argv[2];
    if (!hostname || hostname.startsWith('--')) {
      console.error(usage);
      process.exit(1);
    }
    announce(auth);
    await unbindHostname(controlPlaneUrl, header, hostname);
    console.log(`✓ ${hostname.toLowerCase()} unbound — requests to it stop resolving`);
    return;
  }

  if (sub === 'verify') {
    const hostname = argv[2];
    if (!hostname || hostname.startsWith('--')) {
      console.error(usage);
      process.exit(1);
    }
    announce(auth);
    const row = await verifyHostname(controlPlaneUrl, header, hostname);
    if (jsonOutput) return printJson(hostnameJson(row));
    if (row.status === 'active') {
      console.log(`✓ https://${row.hostname} is live`);
    } else {
      console.log(`  ${row.hostname} is ${row.status}${row.statusNote ? ` — ${row.statusNote}` : ''}`);
      const records = formatDnsRecords(row.validationRecords ?? []);
      if (records) console.log(records);
    }
    return;
  }

  const slug = sub === 'bind' ? argv[2] : sub;
  if (!slug || slug.startsWith('--')) {
    console.error(usage);
    process.exit(1);
  }
  announce(auth);
  const tenantId = await resolveTenantId(
    controlPlaneUrl,
    header,
    auth.tenant,
  );

  if (sub === 'bind') {
    const surface = flag('surface');
    if (!surface) {
      console.error(usage);
      process.exit(1);
    }
    const domain = flag('domain');
    const bound = await bindSurfaceHostname({
      controlPlaneUrl, header, tenantId, slug, surface,
      ...(domain ? { domain } : {}),
      ...(flag('scope') ? { scope: flag('scope')! } : {}),
      ...(argv.includes('--canonical') ? { canonical: true } : {}),
    });
    if (jsonOutput) return printJson(hostnameJson(bound));
    if (bound.status === 'active') {
      console.log(`✓ https://${bound.hostname} serves surface '${surface}'`);
    } else {
      console.log(`✓ ${bound.hostname} recorded (${bound.status}) for surface '${surface}'`);
      console.log('  it goes live once DNS validation and certificate issuance complete');
      const records = formatDnsRecords(bound.validationRecords ?? []);
      if (records) console.log(records);
    }
    return;
  }

  const rows = await listVerticalHostnames(controlPlaneUrl, header, tenantId, slug);
  if (jsonOutput) return printJson(rows.map(hostnameJson));
  console.log(formatHostnames(rows));
  if (rows.some((r) => r.canonical)) console.log('\n* = canonical for its (scope, surface)');
  // The reverse of the `versions` cross-check (#399): installs bound here but zero versions
  // pushed under this slug is a lineage fork. Best-effort — never breaks the listing.
  if (rows.length > 0) {
    // Only "zero or not" matters here, so one entry of the paged list answers it.
    const versions = await planeFor(controlPlaneUrl, header)
      .listVersions(slug, { limit: 1 })
      .then((page) => page.entries ?? [])
      .catch(() => []);
    if (Array.isArray(versions) && versions.length === 0) {
      console.log(
        `\n⚠ '${slug}' has hostnames but no pushed versions — a lineage fork: pushes landed under a different\n` +
          `  slug (\`substrat push\` derives it from package.json \`name\` unless \`substrat.slug\` pins it).`,
      );
    }
  }
}

/**
 * Per-PR preview instances (preview-and-snapshots.md §2/§9). `create` pushes the working
 * tree — so the bound version is exactly the PR's code — then forks prod and serves the
 * pair on a `--<tag>` URL. Private verticals only (their pushes self-admit); the server
 * refuses a listed vertical. `create` resolves its workspace like `push` (project pin) so
 * a preview lands in the same workspace; `delete`/`ls` fall back to the login default.
 */
async function cmdPreview(): Promise<void> {
  const sub = argv[1];
  const usage =
    'usage: substrat preview create [dir] --tag <tag> [--source-scope <id>] [--empty] [--ttl 72h|none] [--surface <s>] [--refresh]\n' +
    '                               [--sample <n>] [--max-rows <n>] [--sample-over-cap <n>]\n' +
    '                               [--version-id <id>] [--ack-permissions] [--ack-migrations] [--review <token>] [--keep-world]\n' +
    '                               [--seed]   (with --empty: the version\'s own sample world, signed in through the persona page)\n' +
    '       substrat preview delete --tag <tag> [--slug <slug>]\n' +
    '       substrat preview ls [dir] [--slug <slug>]';
  const isDelete = sub === 'delete' || sub === 'rm' || sub === 'down';
  const isList = sub === 'ls' || sub === 'list';
  if (sub !== 'create' && !isDelete && !isList) {
    console.error(usage);
    process.exit(1);
  }

  if (sub === 'create') {
    const dir = argv[2] && !argv[2].startsWith('--') ? argv[2] : '.';
    const tag = flag('tag');
    if (!tag) {
      console.error(usage);
      process.exit(1);
    }
    // #3638: a version already pushed (the one a refused push to a named environment printed) is
    // bound as it is, without pushing again, so the review its acknowledgement answers stays its own.
    const pushedId = flag('version-id');
    const reviewFlag = flag('review');
    const review = reviewFlag === undefined ? undefined : parseReviewToken(reviewFlag);
    if (review === null) {
      console.error('--review takes the token a refused push printed (<base>:<digest>)');
      process.exit(1);
    }
    const acknowledge = argv.includes('--ack-permissions') || argv.includes('--ack-migrations') || review
      ? {
          ...(argv.includes('--ack-permissions') ? { permissionChange: true } : {}),
          ...(argv.includes('--ack-migrations') ? { migrationChange: true } : {}),
          ...(review ? { review } : {}),
        }
      : undefined;
    // Same gate, same reason as `cmdPush` (#955): a preview runs the same code on the same
    // runtime, and the refusal should arrive before the registry round-trip below. A version
    // already pushed passed it when it was pushed.
    const linted = pushedId ? undefined : assertLayerRules(dir, argv.includes('--skip-lint'));
    const meta = readVerticalMeta(dir);
    if (!pushedId) reportOutbound(dir, meta.outbound);
    const slug = flag('slug') ?? meta.slug;
    if (!slug) {
      console.error('no --slug given and none in package.json');
      process.exit(1);
    }
    // 25d A: keeps a seeded clean room's world as it stands, so it is a clean room, and it keeps the preview a
    // refresh would replace. Checked before the push, as the copy flags are.
    const keepWorld = argv.includes('--keep-world');
    if (keepWorld && (argv.includes('--refresh') || flag('source-scope'))) {
      console.error('--keep-world keeps a seeded clean room\'s world as it stands: it takes neither --refresh, which replaces the preview, nor --source-scope');
      process.exit(1);
    }
    // `--seed` asks the plane for the version's own sample world in a clean room. Checked before the push, as the flags above are.
    const seed = argv.includes('--seed');
    if (seed && !argv.includes('--empty')) {
      console.error('--seed seats the version\'s own sample world in a clean room: add --empty (a fork of production seats nobody new)');
      process.exit(1);
    }
    if (seed && flag('source-scope')) {
      console.error('--seed seats a sample world in a clean room, and --source-scope forks a scope: pass one of them');
      process.exit(1);
    }
    if (seed && keepWorld) {
      console.error('--seed and --keep-world both seed: --keep-world is --empty --seed for a build left open, so pass one of them');
      process.exit(1);
    }
    // #3232: checked before the push, so a mistyped flag costs no build.
    let copy: PreviewCopy;
    try {
      copy = parsePreviewCopy({ sample: flag('sample'), maxRows: flag('max-rows'), sampleOverCap: flag('sample-over-cap'), empty: argv.includes('--empty') || keepWorld });
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
    const preparedWorker = undefined; // the platform builds previews from submitted source
    // Workspace resolves exactly as `push` (project pin, never the login default) so the
    // preview push lands in the same workspace the vertical is owned by.
    let tenant = flag('tenant') ?? process.env.SUBSTRAT_TENANT ?? meta.tenant;
    let auth = resolveAuth({ cp: flag('cp'), token: flag('token'), tenant, useDefaultTenant: false });
    if (auth.kind === 'session' && !tenant) {
      tenant = await pickWorkspace(auth, dir);
      auth = resolveAuth({ cp: flag('cp'), token: flag('token'), tenant, useDefaultTenant: false });
    }
    const { controlPlaneUrl, header, as } = auth;
    announce(auth);
    const versionSlugs = tenant ? [`${tenant}/${slug}`, slug] : [slug];
    /** Push the working tree, as every preview create did before #3638's `--version-id`. */
    const pushForPreview = async (lintReceipt: NonNullable<typeof linted>) => {
      // Preview pushes default to a FREE prerelease label (`<base>-<tag>.<n>`), not a real
      // registry coordinate — an explicit --version still wins (issue #509 ask (e)).
      const version =
        flag('version') ?? (await previewVersion(controlPlaneUrl, header, versionSlugs, meta.versionSeed, tag!));
      console.log(`pushing ${slug}@${version} for preview '${tag}' …`);
      const out = await push({
        dir, slug, version, name: meta.name, tenant,
        // A preview runs the same code on the same runtime, so it is gated the same (#955),
        // by the pre-flight above — whose receipt keeps this from re-scanning the tree.
        skipLint: argv.includes('--skip-lint'),
        // …and by the same UI preflight (#881), so it needs the same override. Previews are
        // per-PR and run on every push, which makes this the path most likely to meet the
        // refusal — and until #1209 the only one where the remedy it names did nothing.
        allowUnservedUi: argv.includes('--allow-unserved-ui'),
        // …and the same schedule check (#1646): a preview's schedules need a sweeper too.
        allowUnsweptSchedules: argv.includes('--allow-unswept-schedules'),
        // …and the same data-loss replay (#2321), which a preview's migrations meet too.
        requireDataLossCheck: dataLossCheckRequired(argv),
        linted: lintReceipt,
        preparedWorker,
        envSpec: meta.envSpec,
        ownerGrants: meta.ownerGrants,
        entitlements: meta.entitlements,
        provides: meta.provides,
        requires: meta.requires,
        offers: meta.offers,
        uses: meta.uses,
        provisions: meta.provisions,
        sendsEmail: meta.sendsEmail,
        lifecycle: meta.lifecycle,
        usesModels: meta.usesModels,
        surfaces: meta.surfaces,
        outbound: meta.outbound,
        publicRead: meta.publicRead,
        calls: meta.calls,
        people: meta.people,
        dependencies: meta.dependencies,
        issuerScopes: meta.issuerScopes,
        controlPlaneUrl, authHeader: header,
      });
      console.log(`  ${formatDataLossCheck(out.dataLoss)}`);
      for (const warning of lostObjectWarnings(out.dataLoss)) console.error(`  ${warning}`);
      return out;
    };
    const pushed = pushedId ? { id: pushedId, verticalSlug: undefined as string | undefined } : await pushForPreview(linted!);
    if (pushedId) console.log(`binding the pushed version ${pushedId} to preview '${tag}' …`);
    const empty = argv.includes('--empty') || keepWorld;
    const created = await createPreview({
      controlPlaneUrl, header,
      slug: pushed.verticalSlug ?? slug,
      tag,
      versionId: pushed.id,
      ...(empty ? { empty: true } : {}),
      ...(flag('source-scope') ? { sourceScopeId: flag('source-scope')! } : {}),
      // `--ttl none` → null (pinned); omitted → undefined (72h default). Both differ from a number.
      ...((ttlHours) => (ttlHours !== undefined ? { ttlHours } : {}))(parseTtlHours(flag('ttl'))),
      ...(flag('surface') ? { surface: flag('surface')! } : {}),
      refresh: argv.includes('--refresh'),
      ...(Object.keys(copy).length > 0 ? { copy } : {}),
      ...(acknowledge ? { acknowledge } : {}),
      ...(keepWorld ? { keepWorld: true } : {}),
      ...(seed ? { seed: true } : {}),
    });
    const rendered = renderPreviewCreated(created, { tag, empty, sample: Boolean(copy.sample), seed, keepWorld });
    for (const line of rendered.out) console.log(line);
    for (const line of rendered.err) console.error(line);
    if (rendered.exitCode !== 0) process.exit(rendered.exitCode);
    return;
  }

  if (isDelete) {
    const tag = flag('tag');
    if (!tag) {
      console.error(usage);
      process.exit(1);
    }
    const slug = flag('slug') ?? readVerticalMeta('.').slug;
    if (!slug) {
      console.error('no --slug given and none in package.json');
      process.exit(1);
    }
    const auth = environmentAuth();
    const { controlPlaneUrl, header } = auth;
    announce(auth);
    const r = await deletePreview({ controlPlaneUrl, header, slug, tag });
    console.log(r.deleted ? `✓ preview '${tag}' reaped (scope ${r.deleted})` : `preview '${tag}' was already gone`);
    return;
  }

  // ls
  const dir = argv[2] && !argv[2].startsWith('--') ? argv[2] : '.';
  const slug = flag('slug') ?? readVerticalMeta(dir).slug;
  if (!slug) {
    console.error('no --slug given and none in package.json');
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  console.log(formatPreviews(await listPreviews({ controlPlaneUrl, header, slug })));
}

/**
 * An app's environments (D-83, #3530 step 3). Production is what runs and is never added; a named
 * environment is a name over the app's tagged, pinned preview, which `preview create --tag <name>
 * --ttl none` makes. Every other command still means production when it names no environment.
 */
async function cmdEnvironment(): Promise<void> {
  const sub = argv[1];
  const usage =
    'usage: substrat environment ls [dir] [--slug <slug>]\n' +
    '       substrat environment add <name> [--slug <slug>]\n' +
    '       substrat environment rm <name> [--slug <slug>] [--delete-data [--yes]]\n' +
    '       substrat environment serve <name> --version <id> [--ack-permissions] [--ack-migrations] [--review <token>] [--slug <slug>]\n' +
    '       substrat environment effects <name> own-connections|recorded-connections|none [--slug <slug>]\n' +
    '       substrat environment record <name> <app> <file>|--remove [--slug <slug>]\n' +
    '       substrat environment connector-recording <name> <provider> <file>|--remove [--slug <slug>]\n' +
    '       substrat environment pair <name> <app> <env>|--remove [--slug <slug>]\n' +
    '       substrat environment set <name> <KEY>[=<value>] [--slug <slug>]\n' +
    '       substrat environment unset <name> <KEY> [--slug <slug>]';
  const isList = sub === 'ls' || sub === 'list';
  const isAdd = sub === 'add' || sub === 'create';
  const isRemove = sub === 'rm' || sub === 'remove' || sub === 'delete';
  const isServe = sub === 'serve';
  const isEffects = sub === 'effects';
  const isRecord = sub === 'record';
  const isConnectorRecording = sub === 'connector-recording';
  const isPair = sub === 'pair';
  const isSet = sub === 'set';
  const isUnset = sub === 'unset';
  const name = argv[2] && !argv[2].startsWith('--') ? argv[2] : undefined;
  if (!isList && !isAdd && !isRemove && !isServe && !isEffects && !isRecord && !isConnectorRecording && !isPair && !isSet && !isUnset) {
    console.error(usage);
    process.exit(1);
  }
  const slug = flag('slug') ?? readVerticalMeta(isList && name ? name : '.').slug;
  if (!slug) {
    console.error('no --slug given and none in package.json');
    process.exit(1);
  }
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  if (isList) {
    console.log(formatEnvironments(await listEnvironments({ controlPlaneUrl, header, slug })));
    return;
  }
  if (!name) {
    console.error(usage);
    process.exit(1);
  }
  if (isAdd) {
    const r = await defineEnvironment({ controlPlaneUrl, header, slug, name });
    console.log(r.created ? `✓ '${name}' is an environment of ${slug}` : `'${name}' was already an environment of ${slug}`);
    return;
  }
  if (isEffects) {
    // #3530 step 6: a choice a person makes per environment, never a default.
    const effects = argv[3];
    if (effects !== 'own-connections' && effects !== 'recorded-connections' && effects !== 'none') {
      console.error(usage);
      process.exit(1);
    }
    const r = await setEnvironmentEffects({ controlPlaneUrl, header, slug, name, effects });
    console.log(
      !r.changed
        ? `'${name}' already had ${effects === 'none' ? 'no connections of its own' : effects === 'own-connections' ? 'connections of its own' : 'connections answered from its recordings'}`
        : effects === 'none'
          ? `✓ '${name}' causes no outside effects again; its own connections stay, unused`
          : effects === 'own-connections'
            ? `✓ '${name}' may make, bind and use connections of its own; it never uses production's`
            : `✓ '${name}' answers its own connections' calls from its recordings; nothing is sent to a provider`,
    );
    return;
  }
  if (isRecord) {
    // D-83 (#3530): a recording a person gives one environment, scrubbed here before it leaves.
    const target = argv[3] && !argv[3].startsWith('--') ? argv[3] : undefined;
    const remove = argv.includes('--remove');
    const file = argv[4] && !argv[4].startsWith('--') ? argv[4] : undefined;
    if (!target || (remove ? file !== undefined : file === undefined)) {
      console.error(usage);
      process.exit(1);
    }
    let recording: PeerRecording | null = null;
    if (file !== undefined) {
      const parsed = peerRecording.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      if (!parsed.success) {
        console.error(`${file} is not a peer recording: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
        process.exit(1);
      }
      recording = await scrubPeerRecording(parsed.data);
    }
    const r = await setEnvironmentPeerRecording({ controlPlaneUrl, header, slug, name, target, recording });
    console.log(
      !r.changed
        ? `'${name}' already held ${remove ? 'no recording' : 'this recording'} for '${target}'`
        : remove
          ? `✓ '${name}''s calls to '${target}' are no longer answered from a recording`
          : `✓ '${name}''s calls to '${target}' are answered from ${recording!.calls.length} recorded call(s) while '${target}' has no ` +
            `environment '${name}'. The scrub removed credentials and e-mail addresses only: read what you recorded.`,
    );
    return;
  }
  if (isConnectorRecording) {
    // D-93 Q3: a recording leaves the laptop only as `recording scrub` wrote it, which was told the credential.
    const provider = argv[3] && !argv[3].startsWith('--') ? argv[3] : undefined;
    const remove = argv.includes('--remove');
    const file = argv[4] && !argv[4].startsWith('--') ? argv[4] : undefined;
    if (!provider || (remove ? file !== undefined : file === undefined)) {
      console.error(usage);
      process.exit(1);
    }
    let recording: ConnectorRecording | null = null;
    if (file !== undefined) {
      const parsed = connectorRecording.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      if (!parsed.success) {
        console.error(`${file} is not a connector recording: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
        process.exit(1);
      }
      if (!parsed.data.scrubbed) {
        console.error(`${file} was not scrubbed: it holds the credential and the provider's data. Run \`substrat recording scrub ${file} <out> --secret-env <NAME>\`, read the result, and give that.`);
        process.exit(1);
      }
      recording = parsed.data;
    }
    const r = await setEnvironmentConnectorRecording({ controlPlaneUrl, header, slug, name, provider, recording });
    console.log(
      !r.changed
        ? `'${name}' already held ${remove ? 'no recording' : 'this recording'} for the connector '${provider}'`
        : remove
          ? `✓ '${name}' no longer holds a recording for the connector '${provider}'`
          : `✓ '${name}' holds ${recording!.calls.length} recorded call(s) for the connector '${provider}'`,
    );
    return;
  }
  if (isSet || isUnset) {
    // D-83 (#3530): a setting the environment holds of its own, never production's.
    const arg = argv[3] && !argv[3].startsWith('--') ? argv[3] : undefined;
    const eq = isSet && arg ? arg.indexOf('=') : -1;
    const key = eq >= 0 ? arg!.slice(0, eq) : arg;
    if (!key) {
      console.error(usage);
      process.exit(1);
    }
    // With no '=<value>' the value is asked for, so a secret reaches neither the screen nor the history.
    const value = isUnset ? null : eq >= 0 ? arg!.slice(eq + 1) : await readHidden(`${key} (not shown): `);
    if (value === undefined) {
      console.error(`no value given for '${key}': nothing was changed`);
      process.exit(1);
    }
    const r = await setEnvironmentSetting({ controlPlaneUrl, header, slug, name, key, value, typed: eq >= 0 });
    console.log(
      isUnset
        ? unsetMessage(r)
        : `${r.changed ? '✓' : '='} '${name}' holds its own ${r.secret ? 'secret ' : ''}'${key}'${r.secret ? ', sealed and never shown again' : ''}` +
          (r.delivered ? ', delivered to it now' : `. ${r.note ?? 'Not delivered yet: its next serve delivers it'}`),
    );
    return;
  }
  if (isPair) {
    // D-83 (#3530): a pairing a person makes per environment; never production at either end.
    const target = argv[3] && !argv[3].startsWith('--') ? argv[3] : undefined;
    const remove = argv.includes('--remove');
    const pair = argv[4] && !argv[4].startsWith('--') ? argv[4] : undefined;
    if (!target || (remove ? pair !== undefined : pair === undefined)) {
      console.error(usage);
      process.exit(1);
    }
    const r = await setEnvironmentPeerPair({ controlPlaneUrl, header, slug, name, target, pair: pair ?? null });
    console.log(
      !r.changed
        ? remove
          ? `'${name}' was already paired with '${target}' by name`
          : `'${name}' was already paired with '${target}''s environment '${pair}'`
        : remove
          ? `✓ '${name}''s calls to '${target}' reach its environment '${name}' again`
          : `✓ '${name}''s calls to '${target}' reach its environment '${pair}', and never its environment '${name}'`,
    );
    return;
  }
  if (isServe) {
    const versionId = flag('version');
    if (!versionId) {
      console.error(usage);
      process.exit(1);
    }
    // #3638: the two checkpoints, acknowledged in this environment, against the review a refusal printed.
    const reviewFlag = flag('review');
    const review = reviewFlag === undefined ? undefined : parseReviewToken(reviewFlag);
    if (review === null) {
      console.error('--review takes the token a refused serve printed (<base>:<digest>)');
      process.exit(1);
    }
    const acknowledge = argv.includes('--ack-permissions') || argv.includes('--ack-migrations') || review
      ? {
          ...(argv.includes('--ack-permissions') ? { permissionChange: true } : {}),
          ...(argv.includes('--ack-migrations') ? { migrationChange: true } : {}),
          ...(review ? { review } : {}),
        }
      : undefined;
    const r = await serveEnvironment({ controlPlaneUrl, header, slug, name, versionId, ...(acknowledge ? { acknowledge } : {}) });
    console.log(`✓ '${name}' serves ${r.versionId} at ${r.url}`);
    for (const note of r.notes) console.log(`  ${note}`);
    return;
  }
  const deleteData = argv.includes('--delete-data');
  if (deleteData) {
    // The data goes with no copy and no way back: the guard lists it and asks, and nothing is sent without it.
    const guard = await confirmDeleteData(
      { slug, name, yes: argv.includes('--yes') },
      {
        list: () => listEnvironments({ controlPlaneUrl, header, slug }),
        print: (line) => console.log(line),
        ask,
        isTerminal: Boolean(process.stdin.isTTY),
      },
    );
    if (!guard.go) {
      console.error(guard.message);
      process.exit(1);
    }
  }
  const r = await removeEnvironment({ controlPlaneUrl, header, slug, name, deleteData });
  if (deleteData) {
    console.log(r.removed
      ? `✓ '${name}' is no longer an environment, and its preview${r.deleted ? ` (${r.deleted})` : ''} was deleted with its data` +
        (r.storageStranded ? '; some of its storage could not be reached and was recorded for staff' : '')
      : `'${name}' was not an environment of ${slug}`);
    if (r.scriptDeleted) console.log(`  its own script (${r.scriptDeleted}) was deleted`);
    if (r.scriptKept) console.log(`  ${r.scriptKept}`);
    for (const ref of r.earlierScripts?.deleted ?? []) console.log(`  the script it left for a newer major (${ref}) was deleted`);
    for (const ref of r.earlierScripts?.kept ?? []) console.log(`  the script it left for a newer major (${ref}) is kept`);
    return;
  }
  console.log(r.removed ? `✓ '${name}' is no longer an environment; its preview stays (substrat preview delete --tag ${name} reaps it)` : `'${name}' was not an environment of ${slug}`);
}

/**
 * `substrat init --ci github` — generate the repo's deploy workflow.
 *
 * Deliberately OFFLINE: it never authenticates and never calls the control plane, so it
 * works in a fresh repo before the vertical exists and before a token is minted. The one
 * value it cannot derive — the control-plane URL — falls back to the stored config, then to
 * the public default.
 */
async function cmdInit(): Promise<void> {
  const ci = flag('ci');
  if (ci !== 'github') {
    console.error(
      'usage: substrat init --ci github [dir] [--slug <slug>] [--branch <branch>]\n' +
        '                                [--path <packageDir>] [--release trunk|changesets]\n' +
        '                                [--previews every-pr|on-request] [--out <path>] [--force]\n' +
        (ci ? `\n'--ci ${ci}' is not supported — GitHub Actions is the only generator today.` : ''),
    );
    process.exit(1);
  }
  // `[dir]` is the repo root; the vertical's package.json is read from it for the slug.
  // It trails `--ci github`, so it must be found by skipping flag values — not by index.
  const dir = positional(0, ['force']) ?? '.';
  // `--path` is the vertical's directory INSIDE the repo (monorepo): the workflow builds
  // there, and the slug defaults from THAT package.json, not the repo root's.
  const packageDir = flag('path');
  const slug = flag('slug') ?? readVerticalMeta(packageDir ? join(dir, packageDir) : dir).slug;
  if (!slug) {
    console.error('no --slug given and none in package.json — add `"substrat": { "slug": "…" }` or pass --slug');
    process.exit(1);
  }
  const releaseFlag = flag('release') ?? 'trunk';
  if (releaseFlag !== 'trunk' && releaseFlag !== 'changesets') {
    console.error(`--release must be 'trunk' or 'changesets' (got '${releaseFlag}')`);
    process.exit(1);
  }
  // `on-request` (the default) previews only a PR labelled `preview`; without the dashboard's
  // GitHub App there is no Build preview link, so the label is added by hand. `every-pr`
  // previews every push to every PR, each one a fork of prod's data.
  const previewsFlag = flag('previews') ?? 'on-request';
  if (previewsFlag !== 'every-pr' && previewsFlag !== 'on-request') {
    console.error(`--previews must be 'every-pr' or 'on-request' (got '${previewsFlag}')`);
    process.exit(1);
  }
  const branch = flag('branch') ?? detectDefaultBranch(dir);
  const cpUrl = (resolveControlPlaneUrl(flag('cp')) ?? DEFAULT_CONTROL_PLANE_URL).replace(/\/$/, '');

  const { file, overwritten } = writeCiWorkflow({
    dir, slug, branch, cpUrl,
    release: releaseFlag,
    previews: previewsFlag,
    force: argv.includes('--force'),
    ...(flag('out') ? { path: flag('out')! } : {}),
    ...(packageDir ? { packageDir } : {}),
  });
  console.log(`✓ ${overwritten ? 'replaced' : 'wrote'} ${file}`);
  console.log(`  ${slug}${packageDir ? ` (${packageDir})` : ''} · deploys on push to '${branch}' · control plane ${cpUrl}`);
  process.stdout.write(nextStepsMessage(slug, releaseFlag, previewsFlag));
}

/**
 * `substrat model view [dir|model.json] [--out <file>]` — the entity model, to look at.
 *
 * No control plane and no auth: it reads the checked-in `model.json` off the disk, so it
 * works at the design gate, before anything has been pushed. The path is printed on its
 * own last line — that is the click target, and `| tail -1` for a script.
 */
async function cmdModel(): Promise<void> {
  const sub = argv[1];
  if (sub !== 'view') {
    console.error(
      'usage: substrat model view [dir|model.json] [--out <file>]' +
        (sub && !sub.startsWith('--') ? `\n\n'model ${sub}' is not a subcommand — 'view' is the only one.` : ''),
    );
    process.exit(1);
  }
  // positional(0) is 'view' itself; the target trails it and may follow `--out <file>`.
  const target = positional(1) ?? '.';
  // A valueless `--out` must refuse, not fall back to the temp path: the whole point of
  // passing it is to control where the file lands, so silently writing somewhere else is
  // the one outcome nobody asked for.
  const out = flag('out');
  if (argv.includes('--out') && (!out || out.startsWith('--'))) {
    console.error('usage: substrat model view [dir|model.json] [--out <file>]\n\n--out needs a path.');
    process.exit(1);
  }
  const { file, entities } = await writeModelView(target, { ...(out ? { out } : {}) });
  console.log(`✓ ${entities} ${entities === 1 ? 'entity' : 'entities'} rendered — open it in a browser:`);
  console.log(file);
}

/**
 * `substrat changeset [dir] [--base <ref>] [--summary <text>] [--check] [--json]` — the bump,
 * computed from the artifacts of record rather than chosen (#2364). No control plane and no
 * auth: it reads the checked-in artifacts at the merge-base and in the working tree.
 */
function cmdChangeset(): void {
  const usage = 'usage: substrat changeset [dir] [--base <ref>] [--summary <text>] [--check] [--json]';
  for (const f of ['base', 'summary']) {
    const v = flag(f);
    if (argv.includes(`--${f}`) && (!v || v.startsWith('--'))) {
      console.error(`${usage}\n\n--${f} needs a value.`);
      process.exit(1);
    }
  }
  const booleans = ['check', 'json'];
  const dir = resolvePath(positional(0, booleans) ?? '.');
  try {
    const r = changesetCommand(dir, {
      ...(flag('base') ? { base: flag('base')! } : {}),
      ...(flag('summary') ? { summary: flag('summary')! } : {}),
      check: argv.includes('--check'),
      json: argv.includes('--json'),
    });
    for (const l of r.out) console.log(l);
    for (const l of r.err) console.error(l);
    if (r.code !== 0) process.exit(r.code);
  } catch (err) {
    if (err instanceof CannotRun) {
      console.error(`error: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
}

/**
 * `substrat concept sync [dir] [--check]` — keep `spec/concept.md`'s generated regions true.
 * Offline like `model view`: it reads the checked-in `model.json` and `PERMISSIONS.md`.
 */
async function cmdConcept(): Promise<void> {
  if (argv[1] !== 'sync') {
    console.error(
      'usage: substrat concept sync [dir] [--check]' +
        (argv[1] && !argv[1].startsWith('--') ? `\n\n'concept ${argv[1]}' is not a subcommand — 'sync' is the only one.` : ''),
    );
    process.exit(1);
  }
  const check = argv.includes('--check');
  const { file, changed } = syncConceptFile(positional(1, ['check']) ?? '.', { check });
  if (check && changed) {
    console.error(`✗ ${file} is stale — run \`substrat concept sync\``);
    process.exit(1);
  }
  console.log(changed ? `✓ rewrote the generated sections of ${file}` : `✓ ${file} is up to date`);
}

/**
 * `substrat entry [dir] [--check]` — the generated worker entry (#3525, D-76), emitted by the
 * project's own model-emit. Offline: no control plane, no auth. Exit 2 is a setup to fix.
 */
async function cmdEntry(): Promise<void> {
  try {
    const dir = positional(0, ['check']) ?? '.';
    entryDeclarationWarnings(dir).forEach((w) => console.error(w));
    const result = await emitEntry(dir, { check: argv.includes('--check') });
    if (result.code === 0) console.log(formatEntryResult(result));
    else console.error(formatEntryResult(result));
    if (result.code !== 0) process.exit(result.code);
  } catch (err) {
    if (err instanceof CannotRun) {
      console.error(`error: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
}

/**
 * `substrat client [dir] [--check]` — the app's typed browser client (#4361), emitted by the
 * project's own model-emit. Offline. Exit 1 is a file to re-emit, exit 2 a setup to fix.
 */
async function cmdClient(): Promise<void> {
  try {
    // #4395: no source here, the running app serves the file its release holds.
    const from = requiredOptionValue('from');
    if (from !== undefined) {
      const out = optionValue('out');
      if (!out) throw new CannotRun('--from needs --out <file>: where the client is written (e.g. src/desk.generated.ts).');
      const result = await fetchClient({ from, out, check: argv.includes('--check'), token: process.env[APP_TOKEN_ENV] || undefined });
      (result.code === 0 ? console.log : console.error)(formatFetchedClient(result));
      if (result.code !== 0) process.exit(result.code);
      return;
    }
    const result = await emitClients(positional(0, ['check']) ?? '.', { check: argv.includes('--check') });
    (result.code === 0 ? console.log : console.error)(formatClientResult(result));
    if (result.code !== 0) process.exit(result.code);
  } catch (err) {
    if (err instanceof CannotRun) {
      console.error(`error: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
}

/**
 * The client half of `substrat surface`: 0 when there is nothing to say against it. A model-emit too
 * old to render one is said here, not refused, as the platform's build says it (`clientVerdict`).
 */
async function surfaceClient(dir: string, check: boolean): Promise<0 | 1> {
  if (!declaresClient(dir)) return 0;
  try {
    const result = await emitClients(dir, { check });
    (result.code === 0 ? console.log : console.error)(formatClientResult(result));
    return result.code;
  } catch (err) {
    if (!(err instanceof ClientRendererMissing)) throw err;
    console.log(`– substrat.client was not looked at: ${err.message}`);
    return 0;
  }
}

/**
 * `substrat surface [dir] [--check]` — the reviewed surface re-emitted from source (D-76, #3623):
 * the check the platform build runs before it assembles a release, and the fix it names. Offline.
 * An app that declares a browser client has it held here too, as the platform build holds it (D-95).
 */
async function cmdSurface(): Promise<void> {
  const dir = positional(0, ['check']) ?? '.';
  try {
    if (argv.includes('--check')) {
      const report = await checkSurface(dir);
      (report.refused ? console.error : console.log)(formatSurfaceReport(report));
      const client = await surfaceClient(dir, true);
      if (report.refused || client !== 0) process.exit(1);
      return;
    }
    console.log(formatSurfaceWrite(await writeSurface(dir)));
    await surfaceClient(dir, false);
  } catch (err) {
    if (err instanceof CannotRun) {
      console.error(`error: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
}

/**
 * `substrat plan [dir] [--base <ref>] [--why <text>] [--json]` — the concept delta the design gate
 * shows (#2363); `--approve <digest> --by <name> --why <text>` records a person's approval of it in
 * spec/concept.md's Decisions log. Offline like `changeset`: artifacts at the merge-base and now.
 */
async function cmdPlan(): Promise<void> {
  const usage =
    'usage: substrat plan [dir] [--base <ref>] [--why <text>] [--json]\n' +
    '       substrat plan [dir] --approve <digest> --by <name> --why <text> [--base <ref>]';
  for (const f of ['base', 'why', 'approve', 'by']) {
    const v = flag(f);
    if (argv.includes(`--${f}`) && (!v || v.startsWith('--'))) {
      console.error(`${usage}\n\n--${f} needs a value.`);
      process.exit(1);
    }
  }
  const dir = resolvePath(positional(0, ['json']) ?? '.');
  try {
    const r = await planCommand(dir, {
      json: argv.includes('--json'),
      date: new Date().toISOString().slice(0, 10),
      ...(flag('base') ? { base: flag('base')! } : {}),
      ...(flag('why') ? { why: flag('why')! } : {}),
      ...(flag('approve') ? { approve: flag('approve')! } : {}),
      ...(flag('by') ? { by: flag('by')! } : {}),
    });
    for (const l of r.out) console.log(l);
    for (const l of r.err) console.error(l);
    if (r.code !== 0) process.exit(r.code);
  } catch (err) {
    if (err instanceof CannotRun) {
      console.error(`error: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
}

/** `substrat doctor [dir] [--fix]`: is this machine and project ready to push? See doctor.ts. */
function cmdDoctor(): void {
  const dir = positional(0, ['fix']) ?? '.';
  const { lines, problems } = doctor(dir, { fix: argv.includes('--fix') });
  console.log(['substrat doctor', ...lines].join('\n'));
  if (problems > 0) process.exit(1);
}

async function cmdWhoami(): Promise<void> {
  const auth = environmentAuth();
  const { user, tenants } = await fetchWhoami(auth.controlPlaneUrl, auth.header);
  if (!user) {
    if (jsonOutput) printJson({ user: null, tenants: [] });
    else console.log('not signed in.');
    process.exitCode = auth.kind === 'session' ? 4 : 3;
    return;
  }
  if (!jsonOutput) console.log(`signed in as ${user.email ?? user.id}`);
  if (!jsonOutput && tenants.length === 0) console.log('  no workspaces yet.');
  // #4599: each workspace's dashboard address, whose team segment is the dashboard's own and is
  // read from it with the browser login. A service token, or a plane no dashboard pairs with, prints none.
  const bearerToken = auth.kind === 'session' ? environmentFor(loadConfig(), auth.controlPlaneUrl)?.bearerToken : undefined;
  const dashboardUrl = optionValue('dashboard') ?? process.env.SUBSTRAT_DASHBOARD_URL ?? dashboardUrlFor(auth.controlPlaneUrl);
  const teams = bearerToken && dashboardUrl && tenants.length > 0
    ? await dashboardTeams({ dashboardUrl, bearerToken, teamIds: tenants.map((t) => t.id) })
    : new Map<string, string | null>();
  if (jsonOutput) return printJson({
    user: { id: user.id, email: user.email ?? null },
    tenants: tenants.map(({ id, slug, name }) => ({ id, slug, name, dashboardUrl: teams.get(id) ?? null })),
  });
  for (const t of tenants) {
    const page = teams.get(t.id);
    console.log(`  ${t.name}  [${t.slug}]${page ? `  ${page}` : ''}`);
  }
}

async function cmdReview(): Promise<void> {
  const sub = argv[1];
  if (!sub) throw new Error('usage: substrat review upload [dir] [--base <ref>] | review list | review <id>');
  const auth = environmentAuth();
  const { controlPlaneUrl, header } = auth;
  const plane = planeFor(controlPlaneUrl, header);
  if (sub === 'upload') {
    announce(auth);
    const dir = resolvePath(positional(1, ['json']) ?? '.');
    assertCleanReviewTree(dir);
    const form = reviewUploadForm(dir, { base: flag('base'), slug: flag('slug') });
    const response = await plane.request('/reviews', { method: 'POST', body: form });
    const body = await response.text();
    if (!response.ok) throw new Error(failureMessage('review upload failed', response.status, body));
    const record = JSON.parse(body) as { id: string; state: string; expiresAt: string };
    if (argv.includes('--json')) console.log(JSON.stringify(record, null, 2));
    else console.log(`review ${record.id}: ${record.state} (expires ${record.expiresAt}); read it with \`substrat review ${record.id} --wait\``);
    return;
  }
  if (sub !== 'list') {
    const read = async (): Promise<ReviewRecordView> => {
      const response = await plane.request(`/reviews/${encodeURIComponent(sub)}`);
      const body = await response.text();
      if (!response.ok) throw new Error(failureMessage('review read failed', response.status, body));
      return JSON.parse(body) as ReviewRecordView;
    };
    let record = await read();
    const deadline = Date.now() + REVIEW_WAIT_MS;
    while (argv.includes('--wait') && record.state === 'received' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      record = await read();
    }
    console.log(argv.includes('--json') ? JSON.stringify(record, null, 2) : formatReview(record));
    return;
  }
  const rows: Array<{ id: string; state: string; createdAt: string; headline?: string }> = [];
  let cursor: string | null = null;
  do {
    const response = await plane.request(`/reviews${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
    const body = await response.text();
    if (!response.ok) throw new Error(failureMessage('review read failed', response.status, body));
    const page = JSON.parse(body) as { entries: typeof rows; cursor: string | null };
    rows.push(...page.entries);
    cursor = page.cursor;
  } while (cursor);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ entries: rows }, null, 2));
    return;
  }
  for (const record of rows) console.log(`${record.id}  ${record.state}  ${record.createdAt}  ${record.headline ?? ''}`);
}

/** How long `substrat review <id> --wait` waits for the reader half. */
const REVIEW_WAIT_MS = 10 * 60_000;

async function main(): Promise<void> {
  // #386: in the monorepo the bin is a symlink into dist/ — say up front when that
  // build is older than src, so a stale-build failure is never chased as a real one.
  warnIfDistStale();
  const command = argv[0];
  // #4205: decided before any command runs, so `substrat push --help` prints the usage
  // instead of pushing with the stored credential.
  if (helpRequested(argv)) {
    process.stdout.write(commandUsage(USAGE, command === 'help' ? argv[1] : command));
    return;
  }
  // An option the command does not take is refused, never ignored — above all `--cp`/`--tenant`,
  // which an ignored command answers from the saved current environment.
  const unknown = unknownFlag(argv);
  if (unknown) throw new Error(unknown);
  switch (command) {
    case 'dev':
      process.exitCode = await dev({
        dir: positional(0, ['no-trace', 'no-models', 'any-outbound']),
        trace: !argv.includes('--no-trace'),
        models: !argv.includes('--no-models'),
        anyOutbound: argv.includes('--any-outbound'),
        ...(flag('tenant') ? { tenant: flag('tenant') } : {}),
        ...(flag('cp') ? { cp: flag('cp') } : {}),
        ...(flag('connectors') ? { connectors: devConnectorMode.parse(flag('connectors')) } : {}),
      });
      return;
    case 'serve': {
      // The shape `tools/launch-emit.mts` reads a scaffold's API port from (`portFrom: '@substrat-run/cli'`).
      const port = Number(flag('port') ?? process.env.PORT ?? DEFAULT_SERVE_PORT);
      process.exitCode = await serve({
        dir: positional(0, ['no-models', 'any-outbound', 'peer-query-only', 'record-peers']),
        port,
        issuer: flag('issuer') ?? process.env.OIDC_ISSUER ?? `http://localhost:${process.env.ISSUER_PORT ?? 8879}`,
        peers: argv.flatMap((tok, i) => (tok === '--peer' && argv[i + 1] ? [parsePeerSpec(argv[i + 1]!)] : [])),
        models: !argv.includes('--no-models'),
        anyOutbound: argv.includes('--any-outbound'),
        peerQueryOnly: argv.includes('--peer-query-only'),
        recordPeers: argv.includes('--record-peers'),
        ...(flag('tenant') ? { tenant: flag('tenant') } : {}),
        ...(flag('cp') ? { cp: flag('cp') } : {}),
      });
      return;
    }
    case 'recording': {
      if (argv[1] !== 'scrub' || !argv[2] || !argv[3] || argv[2].startsWith('--') || argv[3].startsWith('--')) {
        throw new Error('usage: substrat recording scrub <recording.json> <out.json> [--secret-env <NAME>]…');
      }
      process.stdout.write(`${scrubRecordingFile(argv[2], argv[3], { secretEnv: repeatedFlag('secret-env') })}\n`);
      return;
    }
    case 'login':
      return cmdLogin();
    case 'logout':
      return cmdLogout();
    case 'doctor':
      return cmdDoctor();
    case 'versions':
      return cmdVersions();
    case 'review':
      return cmdReview();
    case 'installs':
      return cmdInstalls();
    case 'install':
      return cmdInstall();
    case 'update':
      return cmdUpdate();
    case 'push':
      try {
        return await cmdPush();
      } catch (e) {
        if (jsonPush) pushResult('failed');
        throw e;
      }
    case 'promote':
      return argv.includes('--review-only') ? cmdPromoteReview() : cmdPromote();
    case 'status':
      return cmdStatus();
    case 'changes':
      return cmdChanges();
    case 'clone':
      return cmdClone();
    case 'repo':
      return cmdRepo();
    case 'git-credential':
      return cmdGitCredential();
    case 'dashboard':
      return cmdDashboard();
    case 'publish':
      return cmdPublish();
    case 'store-driver':
      return cmdStoreDriver();
    case 'store-kind':
      // Renamed with the concept (K-53): a store's code is its driver. Nothing to alias, since no
      // driver was ever registered for the old command to have acted on.
      console.error('`substrat store-kind` was renamed `substrat store-driver`, and its --kind flag --driver');
      process.exit(1);
    case 'unpublish':
      return cmdUnpublish();
    case 'whoami':
    case 'workspaces':
      return cmdWhoami();
    case 'connection':
      return cmdConnection();
    case 'scope':
      return cmdScope();
    case 'hostnames':
      return cmdHostnames();
    case 'entitlements':
      return cmdEntitlements();
    case 'billing':
      return cmdBilling();
    case 'preview':
      return cmdPreview();
    case 'environment':
    case 'env':
      return cmdEnvironment();
    case 'init':
      return cmdInit();
    case 'model':
      return cmdModel();
    case 'changeset':
      return cmdChangeset();
    case 'concept':
      return cmdConcept();
    case 'plan':
      return cmdPlan();
    case 'entry':
      return cmdEntry();
    case 'client':
      return cmdClient();
    case 'surface':
      return cmdSurface();
    case 'version':
    case '--version':
    case '-v':
      console.log(`substrat ${cliVersion()}`);
      return;
    case 'help':
      process.stdout.write(commandUsage(USAGE, argv[1]));
      return;
    case undefined:
      process.stdout.write(USAGE);
      return;
    default:
      console.error(`unknown command '${command}'\n`);
      process.stdout.write(USAGE);
      process.exit(1);
  }
}

main().catch((err: unknown) => {
  // The `error:` prefix is load-bearing: a push's build step runs wrangler, whose own
  // chatter (`--dry-run: exiting now.`) precedes this line — an unprefixed message after
  // it reads as more narration, not as the reason the command failed.
  console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(err instanceof NotSignedIn ? 3 : err instanceof SessionExpired ? 4 : 1);
});
