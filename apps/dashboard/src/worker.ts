import type { EgressTenantPolicy } from '@substrat-run/contracts';
import { connectorOAuthLapsed, LOGS_INCOMPLETE_HEADER, observabilityBucketMinutes, resolveObservabilityWindow, TENANT_METRICS_LIMIT, type ContractBindingChoice, type InstallReview } from '@substrat-run/control-plane-api';
import { installChoiceIn, installChoicesOn } from '@substrat-run/control-plane-api/app-install';
import { ControlPlaneTransport } from '@substrat-run/control-plane-client';
/**
 * The Dashboard — the tenant-facing self-service surface, as a Cloudflare Worker.
 * See docs/architecture/dashboard.md. Sign up → your own tenant is bootstrapped →
 * create an app (a scope running a vertical, in YOUR tenant) → list your apps.
 *
 * The tenant is never a request argument: it is the account the authenticated user
 * owns, so a caller can only ever provision into their own tenant (§4).
 *
 * There is exactly ONE mode: **connected**. Every app is a separate vertical
 * deployment, provisioned and read through the shared control plane over the
 * `CONTROL_PLANE_SVC` service binding. The old "M0 embedded" path — where this
 * worker bundled the app verticals and their engines into its own ScopeDO — is
 * gone (#978): the dashboard is the one PRIVILEGED deployment, so it must not
 * carry vertical module code, and per master-plan D-33 a demo is a template that
 * is COPIED, not imported. This deployment's ScopeDO now runs the dashboard
 * vertical and nothing else.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { pricedModelCatalog } from '@substrat-run/model-providers';
import { refuseMalformedCounts, refuseUnlistedModels } from './model-setting.js';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { MAIL_IN_PROVIDER, MEMBERSHIP_ROLES_CHANGED, PRODUCTION_ENVIRONMENT, SECRET_SETTING_PRESENT, SIGN_IN_PROVIDER_SETTING, signInSetupOf, usesInstallerSetup, type SubjectAccessBody, type VerticalTraceSampling } from '@substrat-run/contracts';
import { QUOTA_WAITING_READ_LIMIT, quotaWaitingOf } from './quota-waiting.js';
import { grantableEntitlements, FINDINGS_LIMIT_MAX, findingKind, findingStatus, isSubstratError, type ConnectionActivity, type EdgeHealth, type FindingEntry, type ModelUsageLine, type OpsFailureEntry, type SweepRunEntry, type VerticalConnectorDeclaration, isVerticalConnectorProvider } from '@substrat-run/contracts';
import { connectionPersonWaitOf, credentialsTheAppSees, typedHostFieldOf, importCursorAcknowledgementMissing, reviewLine, SEND_EMAIL_KIND, isPrePromoteCopyRefusal, PRE_PROMOTE_COPY_REASON, prePromoteCopySkipsIn, PRE_PROMOTE_COPY_SKIPPED_REASON, prePromoteNoCopyIn, PRE_PROMOTE_NO_COPY_REASON, FACET_SCOPES_NEED_CLASS_REASON, OBJECT_BROKERS_LEFT_REASON, OBJECT_SCOPES_LEFT_REASON, isPlatformRequest, isUndecodablePlatformRequest, memberInviteInput, memberRoleInput, importCursorMove, promoteReviewReasonIn, substratError, RESERVED_LABEL_SEPARATOR, parseHostname, parsePlatformBaseDomains, platformHostnameDomain, OPERATION_SERIES_MAX_MOVES, principalId, scopeId, tenantId, orgId, platformActorId, connectionId, connectionSecret, connectLinkId, queryScopeInput, readScopeTableInput, listPageQuery, pageOf, LIST_PAGE_MAX, DENIAL_LIMIT_MAX, z, errorCodeOf, PROBLEM_CONTENT_TYPE, problemForStatus, toProblem, type BindAcknowledgement, type ConnectorStateNotice, type ScopeDumpTable, type ScopeStoreDump, type Connection, type EnvVarSpec, type PlatformRequestEntry, type PermissionKey, type PermissionRegistry, type EmittedModel, type TenantId, type ScopeId, type PrincipalId, type IdentityMembership, type DeployManifest, type RouteImpl, type ListPageQuery, type Page, type PromotionReviewBinding, type PromoteCopySkip, type PromoteNoCopy, type SourceBuildRequest } from '@substrat-run/contracts';
import { defineScopeDO, defineScopeSweeperDO, ControlPlaneDO as AdapterControlPlaneDO, CloudflareScopeHost, SCOPE_SWEEPER_NAME, readLoginTeams, type DirectoryInventory, type ScopeSweeperDo } from '@substrat-run/adapter-cloudflare';
import { effectVerdict, registerDashboardMembership } from './membership.js';
import { TEAM_DELETION_SWEEP_HOLD_MS, registerTeamDeletion } from './team-deletion.js';
import { globalFetch, isPrimaryScope, membershipCopiesOwed, membershipCopyExecutorId, ulid, type ExecutorOutcome, type ScopeStub, webCryptoSecretBox, SecretBoxUnconfiguredError, type ScopeHost, type SecretBox } from '@substrat-run/kernel';
import { CATALOG, readCatalog, availableCatalog, oidcIssuerProviderSlugs } from './catalog.js';
import { issuerRefusal } from '@substrat-run/oidc-rp/discovery';
import { emailRefusalMessage, emailRefusalOf, identifyEmail, mountOidcRoutes, signVisitorIdentity, SESSION_COOKIE, type EmailIdentityEnv, type SessionUser } from '@substrat-run/oidc-rp';
import { mountBackchannelLogout, signedInUser, type SessionEnv } from './session.js';
import { WHOAMI_URL, bearerMayCall, bearerUser, newBearerMemo, type AskWhoami } from './cli-bearer.js';
import { accountRoutes, workspaceDeployments, appEnvironmentRow, billingAllowanceOut, billingCardOut, dashboardRoutes, PLUGIN_EXPORT_NOT_OFFERED, fieldReadsView, inviteRole, platformUsageOut, publicRoutes, type appEvent, type contractChoices, type domainRow, type explanationView, type installAppInput, type memberRow, type peopleMasterChoices } from './routes.js';
import { answered, mountRoutes } from '@substrat-run/vertical-host';
import { dashboardRequestId, withRequestIdOf } from './request-id.js';
import { dashboardManifest, dashboardModule, OWNER_DELETES_TEAM, type AppAuthView, type OutsideClientsView, type DashboardAppRow, type ConnectLinkRow, type ConnectLinkConsume, type ExplanationBudget, type GithubConnectionRow } from './module.js';
import { DELETE_UNFINISHED } from './rows.js';
import { resolveBrowsableScope } from './browsable-scope.js';
import { allApps, appByScopeId, walkAll } from './walk-all.js';
import { MODULES, VERTICAL, permissions, DECLARED_ROLES, DECLARED_ENTITLEMENTS, ExportBreakRefused, updatedPendingSecrets, createApp, deprovisionAll, deprovisionApp, deleteApp, retryApp, resumeApp, finishFailedApp, InstallStepsLeft, settleIdentityStep, updateApp, snapshotApp, listAppSnapshots, deleteAppSnapshot, exportAppData, restoreAppData, listAppHostnames, resolveDefaultHostname, addAppHostname, customDomainName, removeAppHostname, provisionDashboard, ensureRosterSeeded, slugify, installEntitlements, correctAppEnvDelivery, keptHostnameRefusal, type DashboardNode } from './provision.js';
import { authConfigFor, sharedIssuerEntry, type AppAuthChoice } from './auth-wiring.js';
import { appAuthChoiceBody } from './app-auth-body.js';
import { McpReconcileGate, clearAppMcpResources, isSharedIssuer, issuerFor, logUnsettled, reconcileAwaitsIssuer, reconcileConverged, reconcileMcpResources, registerAppMcpResources, teamIssuers, type TeamIssuer } from './mcp-resources.js';
import { machineClientsReconcile, reconcileMachineClients, removeMachineClientAt, settleMachineClient } from './machine-clients.js';
import { PROVIDERS, parseProviderSecret, liveConnectionFor, liveConnectionsFor, providerSpecsFor, servesApp, undeclaredConnectorSpec, upsertLocalConnection, type ProviderSpec } from './integrations.js';
import { deriveFreshnessHealth, deriveScheduleHealth, lastScopeSweepAt } from './schedules.js';
import { declaredCallState, heldTargetsOf, peerChoicesOf, targetScopeOf } from './peers.js';
import { deriveFailureGroups } from './failure-groups.js';
import { deriveReleases, deriveReleaseComparison, deriveTeamSeries, deriveTrafficSeries } from './releases.js';
import { deriveAppOverlays, overlayWindow } from './overlays.js';
import { deriveFieldCoverage } from './field-coverage.js';
import { deriveFlowFindings } from './flow-findings.js';
import { deriveFlowGraph } from './flow-graph.js';
import { declaredProcesses, isProcessPeriod, processWindows, type ProcessMapAnswer, type ProcessPeriod } from './process-map.js';
import { createModelHost, type ModelHost, type ModelTool } from '@substrat-run/vertical-host/model';
import { answeredTurn, cleanText, endedTurn, fitToolOutput, readFailed, rowsOf, shapeForModel, type AskRead } from '@substrat-run/contracts/assistant-turn';
import { ASK_MAX_STEPS, ASK_SYSTEM, READ_FAILED, REFUSED, askSummary, exposedReads, toolNameOf } from './ask.js';
import { conceptPage } from './concept.js';
import { permissionsMdOfRegistry } from './review-permissions.js';
import {
  DEFAULT_EXPLANATION_MODEL,
  EXPLANATION_SENT,
  factsDigest,
  failuresOf,
  findingFacts,
  findingPrompt,
  findingProvenance,
  findingSubject,
  processFacts,
  processPrompt,
  processProvenance,
  processSubject,
  noteIsCurrent,
  sweepsOf,
  type ExplanationSubject,
  type Provenance,
} from './explain.js';
import { businessGrid, businessRows, lifecycleMovesOf, type BusinessVolumesAnswer, type BusinessUnavailable } from './business-volumes.js';
import { retryGroundOf, RetryRefused } from './retry-ground.js';
import { adoptStudioInstalls, approveStudioPlugin, recoverFinishedInstall, studioApprovals } from './studio-installs.js';
import { placesReconcile, reconcilePlaces, type PlacesAppAuth } from './places.js';
import { reconcileClientRedirects, redirectsReconcile, settleClientRedirects } from './client-redirects.js';
import {
  delegationsReconcile,
  logDelegations,
  reconcileDelegations,
  runningDelegationsReader,
  runningPersonCallsReader,
  runningVersionReader,
  type DelegationsReconcile,
} from './delegations.js';
import { deriveOperationHealth } from './operation-health.js';
import { deriveConnectionSweep, sweepWindowCutoff, type SweepSighting } from './connection-sweep.js';
import { deriveFleetHealth, followUpUnsweptApps, resolveSweepable, type UnmetSetup } from './fleet-health.js';
import { deriveAppMetrics } from './app-metrics.js';
import {
  deriveIdentityDivergence,
  mirrorIdentityLink,
  tallyIdentityInventory,
  unmirrorIdentityLink,
  type TeamIdentityTally,
} from './identity-mirror.js';
import {
  adminTeamRecordDirectory,
  copyTeamRecord,
  readTeamRecord,
  sharedTeamRecordDirectory,
  sweepTeamRecords,
  type SharedDirectoryObject,
  type TeamRecordDirectory,
} from './team-record-copy.js';
import { inventoryCallerAllowed, inventoryPage } from './directory-inventory.js';
import { directoryKeyAnswer, type DirectoryKeyAnswer } from './directory-key.js';
import { reconcileProjections } from './projection-reconcile.js';
import { convertScopeMembership, takeUnmatchedSeat, type ConvertTuple, type ScopeMembershipConvertDeps } from './scope-membership-convert.js';
import { membershipCopiesOwedPage, redriveOwedCopy, type MembershipCopiesOwedDeps, type RedriveCopyDeps } from './scope-membership-owed.js';
import { directoryFor } from './directory-shadow.js';
import { BoundScopeError, moveBoundScopes, readBoundScopes, readMoveReview, retireBoundScopes, WITHOUT_COPY_PHRASE } from './bound-scopes.js';
import { listDeploymentsFromCp, ownedDeploymentFromCp, ownedDeploymentOrThrow, assertOwnedFromCp, assertOwnedBareFromCp, verticalDeploymentFromCp, verticalDeploymentPageFromCp, versionPair, type Deployment } from './deployments.js';
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { sendServingNotice } from './billing-notices.js';
import { ControlPlaneError, TenantNarrowedControlPlane, problemReasonOf, type ListRead, type PreviewRecord, type SweepRunRead } from './authority.js';
import { transportFor, senderFor, teamInviteEmail } from './email.js';
import { deployWorkflowYaml, getPullRequest, githubConfig, confirmUserInstallation, githubUserAuth, hasPackageJson, installUrl, labelPullRequest, listInstallationRepos, listPullRequestFiles, listRepoBranches, normalizeWorkflowDir, setupRepoCi, upsertPrComment } from './github.js';
import { acceptPushBuild } from './push-build-accept.js';
import { DEPLOY_WORKFLOW_PATH, claimWorkflowPath, combineDeliveryOutcomes, commentAppOf, type PathClaim, parsePollKey, pickLink, pollKey, primarySlug, readLinks, updateLink, writeLink } from './repo-links.js';
import { changedConsent, ConsentRefused, linkKeepingConsent, mayChangeConsent, storedConsent, type PushBuildConsent } from './push-build-consent.js';
import { buildDeliveryEvent, deliveryRepo, deliveryStatus, deliveryTarget, platformActorsOf, pushBuildsOn } from './github-build-deliveries.js';
import { buildableProject, PushLedger, receivePushDelivery, type PushBuildOutcome, type PushDelivery } from './github-push-build.js';
import { receiveCheckRerunDelivery, type CheckRerunOutcome } from './github-check-rerun.js';
import { parsePullRequestWebhook, verifyGithubSignature, previewActionFor, prReachesWorkflow, resolvePreviewMode, previewCommentBody, previewReapedBody, previewRequestBody, previewRequestUrl, previewTag, buildPreviewTagPrefix, previewCommentMarker, PREVIEW_LABEL, type PreviewMode } from './github-webhook.js';
import { sealForGithub } from './github-seal.js';
import { b64urlToBytes } from './b64.js';
import { cachedTelemetry, telemetryKey, type TelemetryStore } from './telemetry-cache.js';
import { PROVIDER, ensureIdentityPool, forgetLogin, forgetTenant, loginMemberships, rememberNode, resolveAccountNode, resolveAccountView, resolveMemoFor, type PublishedTeams } from './account.js';
import { TeamLimitRefused, teamLimitRefusal } from './team-limit.js';
import { withPluginHosts } from './plugin-catalog.js';
import { signClaim, verifyClaim, INVITE_TOKEN_PURPOSE, GITHUB_STATE_PURPOSE, CONNECT_LINK_PURPOSE } from './signed-token.js';
import {
  resolveConnectRound,
  platformRoundsConfigured,
  connectionScopeOf,
  connectReturn,
  linkRefusalAtLanding,
  linkSenderOf,
  platformLinkRow,
  settleConsent,
  type ConnectLinkClaim,
  type ConnectRound,
  type LinkRefusal,
  type RoundLinkRow,
} from './connect-round.js';
import { completeFortnoxConsent, fortnoxConsentUrl, FortnoxApiError, FORTNOX_CONSENT_SCOPES } from '@substrat-run/connector-fortnox';
import type { SendEmailBinding } from '@substrat-run/adapter-email';
import { notMovedIn, notMovedSentence, promoteWarningsIn } from './not-moved.js';

/**
 * The selected-team cookie. Identity (who you are) lives on `sb_session`; this
 * carries only WHICH of your teams the portal is currently scoped to — kept
 * separate so a team switch never touches the login. It is NOT a security
 * boundary: every read re-verifies the named team is one the caller actually
 * belongs to (`listIdentityTenants`), so a forged value can only ever name a
 * team you are already a member of, and otherwise falls back to your default.
 */
const TEAM_COOKIE = 'sb_team';
const TEAM_COOKIE_MAXAGE = 60 * 60 * 24 * 365;
const teamCookieOpts = (origin: string) => ({
  httpOnly: true,
  secure: origin.startsWith('https:'),
  sameSite: 'Lax' as const,
  path: '/',
  maxAge: TEAM_COOKIE_MAXAGE,
});

// The app binary: the Dashboard vertical, and ONLY the Dashboard vertical. `MODULES`
// is `provision.ts`'s — the same list the permission artifact is rendered from — so
// what this DO runs and what `PERMISSIONS.md` documents can no longer drift. A
// customer's app is its own deployment reached through the control plane; the
// verticals an app can run are never bundled here (#978, D-33).
// K-82, #1343 step 3: the dashboard scope's roles are its own while `DASHBOARD_SCOPE_MEMBERSHIP` is on.
// #1343 2b: and it reads their definitions from `ROLES` while `DASHBOARD_SCOPE_ROLE_DEFINITIONS` is on,
// and its entitlements from `DECLARED_ENTITLEMENTS` while `DASHBOARD_SCOPE_ENTITLEMENTS` is on.
export const ScopeDO: ReturnType<typeof defineScopeDO> = defineScopeDO(MODULES, {}, {
  permissions,
  ownRoles: (env: { DASHBOARD_SCOPE_MEMBERSHIP?: string; DASHBOARD_SCOPE_ROLE_DEFINITIONS?: string; DASHBOARD_SCOPE_ENTITLEMENTS?: string }) =>
    scopeMembershipOn(env),
  declaredRoles: DECLARED_ROLES,
  declaredEntitlements: DECLARED_ENTITLEMENTS,
});
/**
 * The dashboard's own directory. K-68: it sees its read model's namespace (`ROUTES`) only while
 * `LOGIN_TEAMS_FROM_KV` is on, so binding the namespace switches nothing on by itself: the route read
 * model in this directory (its triggers, its outbox, its writes to KV) starts with the switch and is
 * taken down with it (`installRouteReadModel` uninstalls where no namespace is handed over).
 */
export class ControlPlaneDO extends AdapterControlPlaneDO {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, env['LOGIN_TEAMS_FROM_KV'] === 'on' ? env : { ...env, ROUTES: undefined });
  }
}

/** The sessions the issuer ended, which `session.ts` asks about every signed-in request. */
export { EndedSessionsDO } from '@substrat-run/vertical-auth/ended-sessions-do';

const STAFF = platformActorId.parse('01JZ000000000000000000DAS1');

// The catalog (verticals a customer can instantiate + their provisioning specifics) and
// its availability rules live in ./catalog.ts — kept free of Cloudflare imports so the
// connected-mode gating is unit-testable. `CATALOG`/`readCatalog`/`availableCatalog`
// are imported at the top of the file. The catalog is read, never written (#1343 phase 2).

interface Env extends SessionEnv, EmailIdentityEnv {
  SCOPE: DurableObjectNamespace;
  /**
   * The dashboard's scope sweeper (#1184) — `SweeperDO` below. It drains the executor
   * deliveries the inline path left due, which is the retry backstop for a team accept.
   * Optional so a local run without the binding still serves; nothing is enrolled then.
   */
  SWEEPER?: DurableObjectNamespace;
  CONTROL_PLANE: DurableObjectNamespace;
  /**
   * This deployment's own platform zones, comma-separated — the same var the control
   * plane and the router read. Only consumer here is the custom-domain bind, which
   * refuses a hostname landing on one of them (#973). Unset is safe: the refusal falls
   * back to the platform default plus the app's own zone, which is what it always did.
   */
  PLATFORM_BASE_DOMAINS?: string;
  /**
   * The domain an install's hostname is minted under (`platformHostnameDomain`). Required: without
   * it every write that names an app is refused. The test environment sets `test.substrat.run`.
   */
  PLATFORM_HOSTNAME_DOMAIN?: string;
  /**
   * Scope-local permissions (#1343, scope-local-permissions.md Phase 2). `'1'` makes
   * this host PROJECT the tenant's roles/tuples/entitlements/identity links into its
   * scopes on every tenant-level write, and those scopes evaluate permissions from
   * their own storage instead of reading the control-plane DO per request.
   *
   * A flag rather than a constant because flipping it changes how a live app answers
   * `ctx.check` — TEST earns it before production does. Off is exactly today's
   * behaviour, and ON is still incremental: a scope keeps using the RPC path until a
   * projection actually reaches it, and the projection it receives is a complete
   * tenant snapshot, so there is no window where a scope is flipped but unprojected.
   */
  SCOPE_LOCAL_PERMISSIONS?: string;
  /**
   * K-68: the switcher's team list from the directory's published read model instead of its
   * cross-tenant read. `'on'` with `ROUTES` bound makes the dashboard's directory publish each
   * login's teams there (the route read model's `m:` keys) and the resolve read them back; the
   * team a request lands in is still confirmed by that tenant's own reads (`resolveAccountView`
   * in src/account.ts). Anything else, or no namespace bound, is today's behaviour exactly.
   */
  LOGIN_TEAMS_FROM_KV?: string;
  /**
   * The namespace the dashboard's OWN directory publishes its read model to — never the router's,
   * which the control plane's directory writes: one namespace has one writer (`substrat-dashboard-routes`,
   * and `-test`). Bound in wrangler.jsonc, and inert until `LOGIN_TEAMS_FROM_KV` is on: the directory
   * is handed it only then (`ControlPlaneDO` below), and only then does the resolve read it.
   */
  ROUTES?: KVNamespace;
  /**
   * The credential `GET /api/internal/directory-inventory` asks for (#1343), a secret set
   * per environment by the operator running the retirement's inventory. Unset ⇒ the route
   * answers 404, as if it did not exist (`directory-inventory.ts`).
   */
  DIRECTORY_INVENTORY_TOKEN?: string;
  /**
   * The credential `POST /api/internal/projection-reconcile` asks for (#1343, phase 1), a secret
   * set per environment by the operator who reconciles the teams' scope-local permissions. A
   * credential of its own, not the inventory's: that route reads counts, this one writes into
   * every team's scope. Unset ⇒ the route answers 404 (`directory-inventory.ts`'s gate).
   */
  PROJECTION_RECONCILE_TOKEN?: string;
  /**
   * K-82, #1343 step 3: `on` makes the dashboard scope's roles its own. A person's role is then held
   * and changed in the scope, and a role held at the team's tenant node confers nothing there. Unset
   * or anything else is today's behaviour exactly. Turn it on only after
   * `POST /api/internal/scope-membership-convert` has seated every team's roles in its scope.
   */
  DASHBOARD_SCOPE_MEMBERSHIP?: string;
  /** #1343 2b: `'on'` makes the dashboard scope read its role definitions from `ROLES` (`DECLARED_ROLES`). Off by default. */
  DASHBOARD_SCOPE_ROLE_DEFINITIONS?: string;
  /**
   * #1343 2b: `'on'` makes the entitlement gate, in the coordinator and in the dashboard scope, answer
   * from `DECLARED_ENTITLEMENTS` (`dashboard`, `invites`) instead of the stored grants. Off by default.
   */
  DASHBOARD_SCOPE_ENTITLEMENTS?: string;
  /**
   * #1343 phase 2c: `on` makes the team's dashboard scope hold its GitHub connections. Each read
   * first copies into the scope what the dashboard's own directory holds and the scope lacks, and
   * opens the connection there, under the same `SECRET_BOX_KEY`; the install callback asks the
   * right to connect again and still writes the directory's row first, as the rollback copy.
   * Unset or anything else is today's behaviour exactly: the directory holds and opens it.
   */
  DASHBOARD_GITHUB_IN_SCOPE?: string;
  /**
   * The credential `POST /api/internal/scope-membership-convert` asks for (#1343 step 3), its own:
   * that route writes a role into every team's scope. `scope-membership-take`, the switch-off
   * check `scope-membership-owed` and its repair `scope-membership-redrive` ask for it too. Unset ⇒ each of them answers 404.
   */
  SCOPE_MEMBERSHIP_CONVERT_TOKEN?: string;
  /**
   * #1343 phase 3: which directory the host is handed (`directory-shadow.ts`). Unset or `local` is the
   * `CONTROL_PLANE` binding itself; `shadow` also compares a sample of the team-record reads with the
   * shared directory and logs the outcome, local still deciding. `shared` (phase 6, `directory-shared.ts`)
   * lets the shared directory decide who a login is, where it lands and whether its team is open, with a
   * logged fallback to local, and writes a team's record to local first and then the shared directory;
   * it refuses without `SHARED_CONTROL_PLANE` or with `DASHBOARD_TEAM_RECORD_COPY` off. Set in no
   * environment. Any other value refuses.
   */
  DASHBOARD_DIRECTORY?: string;
  /** The fraction of shadowed reads compared under `shadow`, in (0, 1]. Unset: none. */
  DASHBOARD_DIRECTORY_SHADOW_RATE?: string;
  /**
   * The control plane's directory, through a direct Durable Object binding (#1343). Not in
   * `wrangler.jsonc`: the owner adds it. Absent, `shadow` compares nothing.
   */
  SHARED_CONTROL_PLANE?: DurableObjectNamespace;
  /**
   * #1343 phase 4: `'on'` copies each team's record (its tenant and name, identity links named for its
   * dashboard scope, and orgs) into the shared directory through `SHARED_CONTROL_PLANE`, in place of the
   * `/api/me` mirror, at sign-up, an accepted invite and each `/api/me` (`team-record-copy.ts`). Off by
   * default; off, or without the binding, the mirror runs as before and the staff sweep only reports.
   */
  DASHBOARD_TEAM_RECORD_COPY?: string;
  /** #1343 phase 4: the credential of `POST /api/internal/team-record-copy`. Unset ⇒ the route answers 404. */
  TEAM_RECORD_COPY_TOKEN?: string;
  /**
   * REQUIRED: a service binding to `substrat-control-plane` — the shared directory
   * the router reads. Apps are provisioned there through the tenant-narrowed seam
   * (§4) so they are REACHABLE. There is no fallback: a deployment missing this
   * binding (or `CP_SERVICE_TOKEN`) fails the request loudly rather than quietly
   * provisioning into its own DOs, where nothing could route to it (#978).
   */
  CONTROL_PLANE_SVC?: Fetcher;
  /** Shared service credential the control plane resolves to its service actor. Required. */
  CP_SERVICE_TOKEN?: string;
  /**
   * Cloudflare Email Service `send_email` binding — invite + transactional mail.
   * Absent ⇒ the in-memory mock (local dev has no sending domain), so an invite
   * still succeeds; only the email is dropped.
   */
  EMAIL?: SendEmailBinding;
  /** Sender address for platform mail (default `no-reply@send.substrat.net`); domain must be onboarded. */
  EMAIL_FROM?: string;
  /**
   * GitHub App credentials for the repo-import flow (connections.md §3.5.1). Secrets;
   * absent ⇒ the Git-import surface reports "not configured" rather than erroring.
   * The private key is PKCS#8 PEM (RS256); the slug builds the install URL.
   */
  GITHUB_APP_ID?: string;
  GITHUB_APP_SLUG?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  /**
   * The App's OAuth client (GitHub App settings → General → Client ID, and a generated client
   * secret). Secrets. The install callback exchanges its `code` for the person's own token and
   * connects an installation only if that person has admin rights on every repository it
   * covers; absent ⇒ a new connection is refused with a page saying so, and the connections
   * already made are untouched.
   */
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /**
   * The App-level webhook secret (GitHub App settings → Webhook). A secret; absent ⇒
   * `POST /api/github/webhook` 503s and per-PR previews stay CI-commented only.
   */
  GITHUB_APP_WEBHOOK_SECRET?: string;
  /**
   * `on` routes the App's `push` and `check_run` deliveries to the push and rerun boundaries
   * (D-66, #2955, #2957; github-build-deliveries.ts). Off when unset: both are acknowledged and
   * ignored.
   */
  GITHUB_PUSH_BUILDS?: string;
  /** repo → tenant-app link + per-PR preview watch (GithubRepoLinkDO, one per repo). */
  GITHUB_REPO_LINK: DurableObjectNamespace;
  /**
   * The control plane's PUBLIC base URL (e.g. `https://console.substrat.net/api`) — what
   * a customer repo's CI needs as `SUBSTRAT_CP_URL`, since GitHub Actions cannot reach
   * the service binding. A plain var (wrangler.jsonc), not a secret. Absent ⇒ the
   * one-click CI setup 501s (the manual instructions remain).
   */
  CP_PUBLIC_URL?: string;
  /**
   * The support desk the portal embeds (`https://ticket0.substrat.net`) and the secret
   * it verifies an identity claim against — that desk's own `verification_secret`,
   * minted at Settings → Identity verification and readable exactly once. A `vars`
   * entry and a secret respectively: one is a deployment fact worth reading in a diff,
   * the other is not.
   *
   * Both optional, and both needed: either unset ⇒ `/api/support/identity` answers
   * `{ desk: null }` and the portal carries no bubble. A deployment with no support
   * desk is a supported deployment, not a half-configured one.
   */
  SUPPORT_DESK_ORIGIN?: string;
  /**
   * AI-written text (#1749): a finding's explanation and a process map's note. `'1'` turns it
   * on; anything else, or absent, answers `available: false` with `reason: 'off'`, and no model
   * is ever called. A flag because it sends tenants' redacted error text to a model provider,
   * which the sub-processor list has to say before a deployment turns it on (RFC assistant
   * §16 Q13).
   */
  AI_EXPLANATIONS?: string;
  /** The model it writes with, as `provider:modelId`. Absent ⇒ `DEFAULT_EXPLANATION_MODEL`, a Workers AI row. */
  AI_EXPLANATIONS_MODEL?: string;
  /**
   * The Workers AI binding. The account that owns the script is billed and no credential sits on
   * it, which is why the platform pays for these calls through it. Typed `unknown` because the
   * model host validates what it is handed.
   */
  AI?: unknown;
  /**
   * D-88's team limit (#3186): `'on'` refuses a NEW team to a login that already owns one and has
   * no card on file on any team it owns (`team-limit.ts`). Anything else, or absent, creates every
   * team as before. Set in no environment yet.
   */
  BILLING_TEAM_LIMIT?: string;
  SUPPORT_WIDGET_SECRET?: string;
  /**
   * The Fortnox Developer Portal client pair (#1220) — PLATFORM secrets, one pair for
   * every customer this integration serves; a customer never sees or enters them. What
   * differs per customer is the third credential value (the company's DatabaseNumber),
   * and it is what the consent round discovers. Absent ⇒ the Fortnox Connect button and
   * connect links answer "not configured" (503); the paste-credential fallback and every
   * already-stored connection keep working.
   */
  FORTNOX_CLIENT_ID?: string;
  FORTNOX_CLIENT_SECRET?: string;
  /** Host overrides for a stubbed test; unset means the real Fortnox hosts. */
  FORTNOX_OAUTH_BASE?: string;
  FORTNOX_API_BASE?: string;
  /**
   * The consent scopes, space-separated (default `bookkeeping companyinformation supplierinvoice archive connectfile`).
   * Decide the FULL set before the first real customer: Fortnox scopes cannot be
   * widened without a new consent round with every connected company.
   */
  FORTNOX_SCOPES?: string;
  /**
   * The AES-256 key that seals stored connection credentials (connections.md §3.3).
   * base64 of 32 bytes (`openssl rand -base64 32`). A DEDICATED secret — never derived
   * from SESSION_SECRET, so the two rotate independently; rotating this without keeping
   * the old key makes existing sealed credentials unreadable. Absent ⇒ the host fails
   * closed on any credential write (no plaintext fallback). `SECRET_BOX_KEY_ID` labels
   * the key for rotation (stored per-ciphertext); defaults to `sb1`.
   */
  SECRET_BOX_KEY?: string;
  SECRET_BOX_KEY_ID?: string;
  /**
   * The key a provider consent round's state is verified with: the state of a round a
   * VERTICAL started through `/internal/connections/connect-url` (connections.md §3.5.3),
   * which the control plane signed with the same key. It must be set, to the control plane's
   * value. Unset, short or equal to `PLATFORM_SECRET`, platform-minted rounds answer "not
   * configured" and the dashboard's own connect links keep working exactly as before. Fails
   * closed, never open.
   */
  CONNECT_STATE_KEY?: string;
  /**
   * Read for one thing here: refusing a `CONNECT_STATE_KEY` set to the same value. This worker
   * never PRESENTS it — it reaches the control plane with `CP_SERVICE_TOKEN`.
   */
  PLATFORM_SECRET?: string;
}

/**
 * Tenant tokens this isolate has already minted, by tenant and signed-in person (#977).
 *
 * Isolate-lifetime and nothing more: a cold start costs one extra service-binding
 * round trip per tenant it serves, and an eviction costs another. Deliberately not
 * stored — a tenant token has no expiry in v1, so persisting it would only create a
 * second place a rotation has to reach, and the mint is cheap enough that "ask again"
 * is a better revocation story than "remember until told otherwise".
 *
 * The promise, not the token, is what is cached: two concurrent requests for the same
 * tenant share one mint. A rejected mint is evicted so the next request retries.
 *
 * Keyed by PERSON as well as tenant, because the token carries who it acts for and every
 * admin row it writes names them. One token per tenant would attribute a team's acts to
 * whoever happened to mint first. The map grows with the people an isolate serves, which
 * an isolate's lifetime already bounds.
 */
const tenantTokens = new Map<string, Promise<string>>();

/**
 * The tenant-narrowed control-plane seam for a caller (§4). The tenant is pinned to
 * the caller's own — read from their dashboard node, never a request argument.
 *
 * Since #977 the pin is also a property of the CREDENTIAL: this mints a tenant token
 * for that tenant and presents it, so the shared plane refuses anything outside it.
 * The fleet-wide `CP_SERVICE_TOKEN` stays, and is here used for exactly ONE thing —
 * asking the plane to mint that per-tenant credential. That is the single fleet-wide
 * act a multi-tenant dashboard cannot avoid, and it is one audited route instead of
 * ambient staff reach across sixty.
 *
 * The binding is REQUIRED (#978). It used to be optional, and its absence selected a
 * second, embedded mode; every surface then carried two arms and the quiet one wrote
 * into DOs nothing could route to. A misconfigured deployment now says so — loudly,
 * on the first request that needs the plane — instead of half-working. A plane with no
 * `TENANT_TOKEN_SECRET` is the same class of misconfiguration and gets the same
 * answer: there is deliberately NO fallback to the service token, because that
 * fallback is the vulnerability, and a silent one would make this fix optional in
 * practice. Deploy the control plane with the secret set BEFORE this worker.
 */
function controlPlaneFor(
  env: Env,
  tenantId: DashboardNode['tenantId'],
  /**
   * The signed-in person this request acts for (#977): written into the token, and from
   * there beside the service actor on every admin row. Omitted only where nobody is
   * signed in — a webhook, a background reap — and then the rows name nobody, truthfully.
   */
  principal?: DashboardNode['principal'],
): TenantNarrowedControlPlane {
  const svc = env.CONTROL_PLANE_SVC;
  const serviceToken = env.CP_SERVICE_TOKEN;
  if (!svc || !serviceToken) {
    throw new HTTPException(503, {
      message: 'the dashboard is not connected to the control plane — bind CONTROL_PLANE_SVC and set CP_SERVICE_TOKEN',
    });
  }
  // Host is ignored over a service binding; the control-plane API mounts at `/api`.
  const baseUrl = 'https://control-plane/api';
  const fetchImpl = svc.fetch.bind(svc);

  const mint = async (): Promise<string> => {
    // The one call made with the fleet-wide token, over the shared transport (#971) for its
    // addressing and credential; the refusal is read here, because what it means — a 503
    // naming what is unconfigured — is the dashboard's own answer, not a plane sentence.
    const fleet = new ControlPlaneTransport({ baseUrl, actor: null, serviceToken, fetch: fetchImpl });
    const res = await fleet.request('/tenant-tokens', {
      method: 'POST',
      // #3177: `issuerConfig` lets this credential deliver the issuer-only config keys
      // (delegations, places, resources, redirects, an app's auth). The dashboard is their writer.
      body: JSON.stringify({ tenantId, ...(principal ? { principal } : {}), issuerConfig: true }),
    });
    if (!res.ok) {
      throw new HTTPException(503, {
        message:
          res.status === 501
            ? 'the control plane cannot mint tenant credentials — set TENANT_TOKEN_SECRET there'
            : `the control plane refused a tenant credential (${res.status})`,
      });
    }
    return ((await res.json()) as { token: string }).token;
  };

  return new TenantNarrowedControlPlane({
    baseUrl,
    credential: (opts) => {
      // `fresh` is the seam asking after a 401: whatever is cached is no longer one the
      // plane accepts (the signing secret was rotated under this isolate), so drop it
      // and mint again. That is what makes rotating `TENANT_TOKEN_SECRET` the blip it
      // is documented to be instead of 401s until the isolate recycles.
      const key = principal ? `${tenantId}/${principal}` : tenantId;
      if (opts?.fresh) tenantTokens.delete(key);
      const cached = tenantTokens.get(key);
      if (cached) return cached;
      const pending = mint().catch((e: unknown) => {
        tenantTokens.delete(key);
        throw e;
      });
      tenantTokens.set(key, pending);
      return pending;
    },
    tenantId,
    fetch: fetchImpl,
  });
}

// -- per-PR preview webhooks (preview-and-snapshots.md §2) -------------------

/** The durable repo → tenant-app link, written by the one-click CI setup. */
interface RepoLink {
  tenantId: TenantId;
  /** The BARE vertical slug pushes register under (setup-ci's slugify of the repo name). */
  slug: string;
  /** `owner/name` in GitHub's casing — comment calls use it verbatim. */
  repo: string;
  /**
   * Which PRs preview (`PreviewMode`). Added after the first links were written, so a link
   * stored without it was set up when every PR previewed: its committed workflow still does,
   * and the webhook reads it as `every-pr` ({@link previewModeOf}). Re-running setup does not
   * keep that: absent here, setup commits `on-request` (`resolvePreviewMode`). A link written
   * now always carries it.
   */
  previews?: PreviewMode;
  /**
   * The vertical's package directory the workflow is filtered to, `null` for the repo root.
   * Written by setup beside `previews`; a link stored before that has no `path` key, which
   * says nothing, so such a repo gets no "No preview yet" comment (`prReachesWorkflow`).
   */
  path?: string | null;
  /**
   * The team owner's consent to have pushes to a branch build the app (D-66), set only through
   * `dashboard/set-github-push-builds` and carried over when setup writes the link again. Absent
   * or null: none given. Stored only; nothing starts a build from a push yet (#2955).
   */
  pushBuilds?: PushBuildConsent | null;
  /** The workflow file this vertical's setup committed (#2949); absent on a link stored before it was kept, which used the shared path. */
  workflowPath?: string;
}

/**
 * What a stored link's committed workflow does — `every-pr` for a link written before the
 * field existed. For the webhook only: what setup would commit is `resolvePreviewMode`'s.
 */
const previewModeOf = (link: RepoLink): PreviewMode => link.previews ?? 'every-pr';

/** One PR event, as the webhook route hands it to the repo's link DO. */
interface PrEvent {
  action: 'sync' | 'closed' | 'labeled';
  prNumber: number;
  installationId: string;
  opened: boolean;
  labels: string[];
  label?: string;
  /** The dashboard origin the delivery reached — where the Build preview link points. */
  origin: string;
}

/** One PR's preview watch: who to comment as, and when to give up. */
interface PrPoll {
  installationId: string;
  deadline: number;
}

/** The RPC surface of GithubRepoLinkDO, for the worker-side stub cast. */
interface RepoLinkStub {
  setLink(link: Omit<RepoLink, 'pushBuilds'>): Promise<void>;
  claimWorkflowPath(tenantId: string, slug: string): Promise<string>;
  /** Every vertical this repository deploys, by slug (#2949). */
  getLinks(): Promise<RepoLink[]>;
  setPushBuilds(tenantId: string, slug: string, consent: PushBuildConsent | null): Promise<RepoLink | null>;
  onPullRequest(evt: PrEvent): Promise<{ handled: boolean }>;
  onBuildDelivery(delivery: PushDelivery): Promise<PushBuildOutcome | CheckRerunOutcome>;
}

const PR_POLL_INTERVAL_MS = 60_000;
/** How long after a PR push the DO keeps watching for CI's preview to land. */
const PR_POLL_WINDOW_MS = 30 * 60_000;

/**
 * One DO per GitHub repo (id = lowercased `owner/name`): the link between a repo
 * and the tenant app it deploys, plus the small state machine around a PR's
 * preview. The platform cannot build a PR's code — the repo's own CI does
 * (`substrat preview create`, the generated workflow) — so on a PR push this
 * watches the CP until the preview EXISTS, then posts the sticky PR comment; on
 * close it reaps the fork and flips the comment. Events for unlinked repos are
 * acknowledged and dropped.
 */
export class GithubRepoLinkDO extends DurableObject<Env> {
  /** The push boundary's ledger (#2955), one per repository, in this object's storage under `push-build:`. */
  #ledger: PushLedger | undefined;

  /**
   * Record (or refresh) which tenant app this repo deploys — setup-ci calls this. The owner's
   * consent to building on push (D-66) is never the writer's: the stored one stays for the same
   * team and app, read here in the same step as the write, so a setup that read the link before
   * the owner changed it cannot write its stale copy back.
   */
  async setLink(link: Omit<RepoLink, 'pushBuilds'>): Promise<void> {
    await writeLink<RepoLink>(this.ctx.storage, link);
  }

  /** Setups that chose a workflow file and have not written their link yet; memory only, see `claimWorkflowPath`. */
  #claims = new Map<string, PathClaim>();

  /**
   * The workflow file `slug`'s setup commits, chosen here so that setups of one team started
   * together get different files (#2949). Throws for a repository held by another team.
   */
  async claimWorkflowPath(tenantId: string, slug: string): Promise<string> {
    return claimWorkflowPath(this.ctx.storage, this.#claims, tenantId, slug, Date.now());
  }

  /** Every link the repo holds, one per vertical — what the settings and the Build preview page read. */
  async getLinks(): Promise<RepoLink[]> {
    return readLinks<RepoLink>(this.ctx.storage);
  }

  /**
   * Give or withdraw the owner's consent to building on push (D-66) on `slug`'s stored link, only
   * while it is `tenantId`'s; null, writing nothing, when there is none or it is another team's.
   */
  async setPushBuilds(tenantId: string, slug: string, consent: PushBuildConsent | null): Promise<RepoLink | null> {
    return updateLink<RepoLink>(this.ctx.storage, tenantId, slug, (link) => ({ ...link, pushBuilds: storedConsent(link.pushBuilds, consent) }));
  }

  /**
   * A `push` or `check_run` delivery for this repository, through the push or rerun boundary
   * (#2955, #2957), judged against the stored link, the owner's consent on it, and the app's
   * project repository. The build is started with a credential for it alone (`acceptPushBuild`), and
   * the route sends nothing here while `GITHUB_PUSH_BUILDS` is off.
   */
  async onBuildDelivery(delivery: PushDelivery): Promise<PushBuildOutcome | CheckRerunOutcome> {
    // Every vertical the repo deploys judges the delivery against its own link, consent and project
    // (#2949); a repo with none still answers the delivery, as `unlinked`.
    const links = await readLinks<RepoLink>(this.ctx.storage);
    const outcomes = await Promise.all((links.length > 0 ? links : [null]).map((link) => this.#judgeDelivery(delivery, link)));
    return combineDeliveryOutcomes(outcomes);
  }

  /** One link's judgement of a delivery (`null`: the repo has no link). */
  #judgeDelivery(delivery: PushDelivery, link: RepoLink | null): Promise<PushBuildOutcome | CheckRerunOutcome> {
    const env = this.env;
    const common = {
      enabled: pushBuildsOn(env),
      secret: env.GITHUB_APP_WEBHOOK_SECRET ?? '',
      target: async () => {
        if (!link) return null;
        const cp = controlPlaneFor(env, link.tenantId);
        return deliveryTarget(link, (vertical) => cp.projectRepository(vertical), async () => (await cp.getTenant())?.slug ?? null);
      },
      ledger: (this.#ledger ??= new PushLedger(this.ctx.storage)),
      accept: (tenant: string, slug: string, request: SourceBuildRequest, buildId: string) => {
        const svc = env.CONTROL_PLANE_SVC;
        const own = env.CP_SERVICE_TOKEN;
        if (!svc || !own) throw new Error('the dashboard is not connected to the control plane');
        const fetchImpl = svc.fetch.bind(svc);
        return acceptPushBuild(
          (serviceToken, path, init) => new ControlPlaneTransport({ baseUrl: 'https://control-plane/api', actor: null, serviceToken, fetch: fetchImpl }).request(path, init),
          own, tenant, slug, request, buildId,
        );
      },
    };
    return delivery.eventName === 'push'
      ? receivePushDelivery(delivery, { ...common, platformActors: platformActorsOf(env.GITHUB_APP_SLUG) })
      : receiveCheckRerunDelivery(delivery, { ...common, appId: env.GITHUB_APP_ID ?? '' });
  }

  async onPullRequest(evt: PrEvent): Promise<{ handled: boolean }> {
    const links = await readLinks<RepoLink>(this.ctx.storage);
    if (links.length === 0) return { handled: false };
    // Each vertical the repo deploys answers for itself: its own comment, poll and reap (#2949).
    for (const link of links) await this.#onPullRequestFor(link, links.length > 1, evt);
    return { handled: true };
  }

  /**
   * One link's share of a PR event. `shared`: another vertical lives in the repo, so a PR is
   * waited on only when it touches this one's directory, as the on-request comment already asks.
   */
  async #onPullRequestFor(link: RepoLink, shared: boolean, evt: PrEvent): Promise<void> {
    const key = pollKey(link.slug, evt.prNumber);
    const action = previewActionFor(previewModeOf(link), evt);
    if (action === 'ignore') return;
    if (action === 'reap') {
      await this.ctx.storage.delete(key);
      await this.reap(link, evt.prNumber, evt.installationId);
      return;
    }
    if (action === 'ask') {
      // The comment IS the trigger in an `on-request` repo: its link opens the page whose
      // button labels the PR. Best-effort like every comment here — a GitHub refusal leaves the
      // label, which the comment also names, as the way in. Only on a PR that can start the
      // workflow: in a monorepo one changing only other packages never does, label or not.
      const cfg = githubConfig(this.env);
      if (cfg && (await prReachesWorkflow(link.path, () => listPullRequestFiles(cfg, evt.installationId, link.repo, evt.prNumber)))) {
        await upsertPrComment(
          cfg, evt.installationId, link.repo, evt.prNumber, previewCommentMarker(commentAppOf(link)),
          previewRequestBody(previewRequestUrl(evt.origin, link.tenantId, link.repo, evt.prNumber, shared ? link.slug : undefined), commentAppOf(link)),
        ).catch(() => {});
      }
      return;
    }
    if (shared) {
      const cfg = githubConfig(this.env);
      if (!cfg || !(await prReachesWorkflow(link.path, () => listPullRequestFiles(cfg, evt.installationId, link.repo, evt.prNumber)))) return;
    }
    await this.ctx.storage.put<PrPoll>(key, { installationId: evt.installationId, deadline: Date.now() + PR_POLL_WINDOW_MS });
    // One alarm serves every active poll; arm only when none is pending.
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + PR_POLL_INTERVAL_MS);
    }
  }

  async alarm(): Promise<void> {
    const links = await readLinks<RepoLink>(this.ctx.storage);
    if (links.length === 0) return;
    const polls = await this.ctx.storage.list<PrPoll>({ prefix: 'poll:' });
    if (polls.size === 0) return;
    const primary = await primarySlug(this.ctx.storage);
    const cfg = githubConfig(this.env);
    // One CP read per vertical serves every open PR it waits on; a CP hiccup just means the next tick retries.
    const previewsOf = new Map<string, PreviewRecord[]>();
    let remaining = 0;
    for (const [key, poll] of polls) {
      const watch = parsePollKey(key, links, primary);
      const link = watch && links.find((l) => l.slug === watch.slug);
      if (!watch || !link) {
        await this.ctx.storage.delete(key);
        continue;
      }
      const { prNumber } = watch;
      if (!previewsOf.has(link.slug)) {
        previewsOf.set(link.slug, await controlPlaneFor(this.env, link.tenantId).listPreviews(link.slug).catch(() => []));
      }
      const previews = previewsOf.get(link.slug)!;
      const row = previews.find((p) => p.tag === previewTag(prNumber) && p.url);
      try {
        if (row?.url && cfg) {
          // Done either way: `needsPermissions` needs a human re-approve of the App —
          // looping on it cannot fix it, and the CI comment step remains the fallback.
          await upsertPrComment(
            cfg, poll.installationId, link.repo, prNumber, previewCommentMarker(commentAppOf(link)),
            previewCommentBody({ sticky: row.url, build: latestBuildPreviewUrl(previews, prNumber) }, commentAppOf(link)),
          );
          await this.ctx.storage.delete(key);
          continue;
        }
      } catch {
        // GitHub hiccup — retried next tick, bounded by the deadline below.
      }
      if (Date.now() > poll.deadline) await this.ctx.storage.delete(key);
      else remaining++;
    }
    if (remaining > 0) await this.ctx.storage.setAlarm(Date.now() + PR_POLL_INTERVAL_MS);
  }

  /** Close ⇒ delete the CP forks; the comment flips to "reaped" only if one existed. */
  private async reap(link: RepoLink, prNumber: number, installationId: string): Promise<void> {
    const cp = controlPlaneFor(this.env, link.tenantId);
    let deleted: string | null = null;
    try {
      ({ deleted } = await cp.deletePreview(link.slug, previewTag(prNumber)));
    } catch {
      // The GC sweep (expiresAt) is the backstop for a reap the CP refused.
      return;
    }
    // The per-build forks carry run ids the workflow never told us, so they are found by
    // tag prefix rather than named. Best-effort: each one also has a short TTL, so a failure
    // here costs a day of an idle hibernating DO, not a leak.
    const prefix = buildPreviewTagPrefix(prNumber);
    for (const p of await cp.listPreviews(link.slug).catch(() => [] as PreviewRecord[])) {
      if (p.tag?.startsWith(prefix)) await cp.deletePreview(link.slug, p.tag).catch(() => {});
    }
    const cfg = githubConfig(this.env);
    if (deleted && cfg) {
      await upsertPrComment(cfg, installationId, link.repo, prNumber, previewCommentMarker(commentAppOf(link)), previewReapedBody(commentAppOf(link))).catch(() => {});
    }
  }
}

/**
 * The newest **per-build** preview URL for a PR, or `null` when the repo did not opt into
 * them (`SUBSTRAT_PER_BUILD_PREVIEW`). The sticky `pr-<n>` preview moves under the reader —
 * every push rebinds it — so the comment also names an immutable URL for the build that
 * produced it, which is what lets "the bug on the PR preview" de-reference to a fixed
 * artifact. The tag carries the run id, unknown here, so the newest matching scope wins:
 * scope ids are ULIDs, hence lexicographically ordered by creation time.
 */
function latestBuildPreviewUrl(previews: PreviewRecord[], prNumber: number): string | null {
  const prefix = buildPreviewTagPrefix(prNumber);
  let best: PreviewRecord | null = null;
  for (const p of previews) {
    if (!p.url || !p.tag?.startsWith(prefix)) continue;
    if (!best || p.scopeId > best.scopeId) best = p;
  }
  return best?.url ?? null;
}

/** The repo's link DO — id'd by lowercased `owner/name`, GitHub's unique handle. */
function repoLinkStub(env: Env, repoFullName: string): RepoLinkStub {
  const ns = env.GITHUB_REPO_LINK;
  return ns.get(ns.idFromName(repoFullName.toLowerCase())) as unknown as RepoLinkStub;
}

/** The AES-256 SecretBox that seals connection credentials, or undefined when unset
 *  (the host then fails closed on any credential write — never stores plaintext). */
/**
 * Mirror one login's identity link for a team into the SHARED control plane
 * (CONNECTED mode; a no-op without the service binding). The builder plane —
 * `substrat login`'s whoami and the CLI push's session auth — resolves
 * `userId → tenants` against the shared plane's directory, but identity links
 * are written at sign-up/invite-accept into THIS deployment's own
 * ControlPlaneDO, a different DO entirely; the mirror is what makes an
 * interactive `substrat push` find a workspace. Best-effort by design: the
 * local link stays authoritative, a plane outage must never fail sign-up or
 * invite-accept, and `/api/me` re-mirrors on every load — which is also the
 * backfill for teams created before this mirror existed.
 */
async function mirrorBuilderIdentity(env: Env, host: ScopeHost, userId: string, t: TenantId): Promise<void> {
  // #1343 phase 4: switched on, the team's whole record is copied instead, its links named for its scope.
  const shared = teamRecordCopyOn(env) ? sharedTeamRecords(env) : undefined;
  if (shared !== undefined) {
    await copyOneTeamRecord(host, shared, t, { provider: PROVIDER, externalId: userId });
    return;
  }
  await mirrorIdentityLink({
    provider: PROVIDER,
    externalId: userId,
    tenantId: t,
    team: () => host.admin.getTenant(STAFF, t),
    resolve: () => host.admin.resolveIdentity(t, PROVIDER, userId),
    // Inside the attempt, never before it: `controlPlaneFor` throws the 503 a
    // missing CONTROL_PLANE binding deserves, and constructing the plane eagerly
    // sent that throw straight into the sign-up or /api/me this rides on — the
    // one failure the mirror most needed to report rather than propagate.
    plane: () => controlPlaneFor(env, t),
    // The logs a PLATFORM operator reads (`wrangler tail`, the Workers dashboard),
    // not the tenant-facing Observability tab: that tab answers only for services
    // the tenant owns (`ownedServiceRefs`), and this line comes from the shared
    // dashboard worker, so it is filtered out before any query runs. The tenant's
    // own view of the same fact is `GET /api/teams/:teamId/identity-mirror`.
    log: (line) => console.error(JSON.stringify(line)),
  });
}

/** #1343 phase 4: whether the team-record copy writes (`DASHBOARD_TEAM_RECORD_COPY`). */
function teamRecordCopyOn(env: Env): boolean {
  return env.DASHBOARD_TEAM_RECORD_COPY === 'on';
}

/**
 * #1343 phase 4: the shared directory as the copy reaches it, through its own object (the privileged
 * path), or undefined without the binding. Never a host over it: a host's writes fan out into the
 * team's app scopes, and from this script that would reach them through the dashboard's own namespace.
 */
function sharedTeamRecords(env: Env): TeamRecordDirectory | undefined {
  const ns = env.SHARED_CONTROL_PLANE;
  if (!ns) return undefined;
  const object = ns.get(ns.idFromName('control-plane')) as unknown as SharedDirectoryObject;
  return sharedTeamRecordDirectory(object, STAFF, { newId: ulid, now: () => new Date().toISOString() });
}

/** #1343 phase 4: the team's dashboard scope, the scope every copied link names. */
async function dashboardScopeOf(host: ScopeHost, teamId: string): Promise<string | null> {
  return (await host.admin.listScopes(STAFF, { tenantId: tenantId.parse(teamId), vertical: VERTICAL }))[0]?.id ?? null;
}

/**
 * #1343 phase 4: copy one team's record after a local write. Best-effort, as the mirror it replaces was:
 * local decides until phase 6, a failure never fails the request it rides on, and the sweep retries it.
 * Of the team's people it writes the caller's own link only (`only`), as the mirror did: another
 * member's link is the sweep's, which reads each link again around its write. Every finding and failure
 * leaves one line naming the team and the kinds, never a login.
 */
async function copyOneTeamRecord(host: ScopeHost, shared: TeamRecordDirectory, t: TenantId, only: { provider: string; externalId: string }): Promise<void> {
  try {
    const local = await readTeamRecord(adminTeamRecordDirectory(host.admin, STAFF), t);
    const scope = local === undefined ? null : await dashboardScopeOf(host, t);
    if (local === undefined || scope === null) return;
    const done = await copyTeamRecord(local, shared, scope, { local: adminTeamRecordDirectory(host.admin, STAFF), only });
    if (done.findings.length > 0) {
      console.error(JSON.stringify({ event: 'dashboard.team-record-copy.findings', tenantId: t, written: done.written, findings: done.findings.map((f) => f.kind) }));
    }
  } catch (e) {
    console.error(JSON.stringify({ event: 'dashboard.team-record-copy.failed', tenantId: t, detail: e instanceof Error ? e.name : 'error' }));
  }
}

function secretBoxFor(env: Env): SecretBox | undefined {
  if (!env.SECRET_BOX_KEY) return undefined;
  const key = b64urlToBytes(env.SECRET_BOX_KEY.trim());
  if (key.length !== 32) throw new Error(`SECRET_BOX_KEY must decode to 32 bytes (got ${key.length}) — use \`openssl rand -base64 32\``);
  return webCryptoSecretBox(env.SECRET_BOX_KEY_ID ?? 'sb1', key);
}

/**
 * The coordinator is stateless — rebuilt per request; durable state lives in the DOs + D1.
 *
 * `membership` mounts the membership executor (#1184), which only the accept route and the
 * sweeper need. A host with any executor drains on every write it makes, so mounting it on
 * every request would add that drain to every route for an event only the accept emits.
 * `teamDeletion` mounts a team's delete (`team-deletion.ts`): `now` for the delete route, `held` for the sweeper.
 *
 * `directory: 'local'` hands the host the dashboard's own directory whatever `DASHBOARD_DIRECTORY`
 * says (#1343 phase 3). The platform-initiated paths take it, the sweeper's pass and the serving
 * notices: they admit every team scope on each pass, so shadowing them would make up most of the
 * shadow's traffic against the shared directory and say nothing about who a login is.
 *
 * `ownRoles` overrides the switch for the host alone, never for the scope objects. Only the read of
 * the membership copies still owed passes it: that read needs the copy mounted with the switch off too.
 */
function hostFor(env: Env, opts: { membership?: boolean; teamDeletion?: 'now' | 'held'; directory?: 'local'; ownRoles?: true } = {}): CloudflareScopeHost {
  const ownRoles = opts.ownRoles ?? scopeMembershipOn(env);
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    // #1343 phases 3 and 6: the binding itself unless `DASHBOARD_DIRECTORY` is `shadow` or `shared`
    // (directory-shadow.ts, directory-shared.ts), and always for the platform-initiated paths.
    controlPlane: opts.directory === 'local' ? env.CONTROL_PLANE : directoryFor(env),
    secretBox: secretBoxFor(env),
    // See the Env field: off is today's behaviour exactly, and on takes every
    // permission check off the single shared control-plane DO as each scope is
    // projected. New scopes project at provision; existing ones convert on their
    // tenant's next tenant-level write, or on a deliberate back-fill.
    scopeLocalPermissions: env.SCOPE_LOCAL_PERMISSIONS === '1',
    // K-68: a login's teams read from the directory are published for the next resolve.
    publishLoginTeams: publishedTeamsOn(env),
    permissions,
    ownRoles,
    // #1343 2b: the coordinator's gate holds the same constant the scope object does, behind the same switch.
    declaredEntitlements: { keys: DECLARED_ENTITLEMENTS.keys, when: () => DECLARED_ENTITLEMENTS.when(env) },
  });
  for (const m of MODULES) host.registerModule(m);
  if (opts.membership) registerDashboardMembership(host, { ownRoles });
  if (opts.teamDeletion) {
    registerTeamDeletion(host, {
      plane: (tenantId, deletedBy) => controlPlaneFor(env, tenantId, deletedBy),
      finished: (scope) => forgetTeamScope(env, scope),
      ...(opts.teamDeletion === 'held' ? { held: (occurredAt: string) => Date.now() - Date.parse(occurredAt) < TEAM_DELETION_SWEEP_HOLD_MS } : {}),
    });
  }
  return host;
}

/** K-82, #1343 step 3: whether the dashboard scope's roles are its own (`DASHBOARD_SCOPE_MEMBERSHIP`). */
function scopeMembershipOn(env: { DASHBOARD_SCOPE_MEMBERSHIP?: string }): boolean {
  return env.DASHBOARD_SCOPE_MEMBERSHIP === 'on';
}

/** `LOGIN_TEAMS_FROM_KV` is on and has a namespace to work with. */
const publishedTeamsOn = (env: Env): boolean => env.LOGIN_TEAMS_FROM_KV === 'on' && env.ROUTES !== undefined;

/** The login's published teams (`PublishedTeams`), where `LOGIN_TEAMS_FROM_KV` is on. */
function publishedTeamsFor(env: Env, userId: string): PublishedTeams | undefined {
  const kv = env.ROUTES;
  if (!publishedTeamsOn(env) || !kv) return undefined;
  return () => readLoginTeams(kv, PROVIDER, userId);
}

/**
 * The retry backstop for the dashboard's executors (#1184): a singleton whose alarm drains
 * every enrolled team scope's due deliveries. The platform's sweep does not reach this
 * deployment's scopes (its own drain phase is off), and the dashboard is not pushed, so no
 * sweeper is supplied to it — it wires the same `defineScopeSweeperDO` a pushed vertical
 * gets, by hand. Its modules declare no schedules, so a pass is a drain.
 */
/**
 * D-88's serving notices (#3186): the control plane binds this entrypoint as a service and calls
 * `notify` with a team's warning or stop. The dashboard holds the owners' addresses (its roster), so
 * they are read and mailed here and never enter the control plane or the directory. Reachable only
 * through a service binding: a named entrypoint has no route.
 */
export class BillingNotices extends WorkerEntrypoint<Env> {
  async notify(notice: unknown): Promise<{ sent: number; owners: number }> {
    return sendServingNotice({ host: hostFor(this.env, { directory: 'local' }), staff: STAFF, transport: transportFor(this.env), from: senderFor(this.env) }, notice);
  }

  /**
   * K-74: whether this dashboard holds the key its own directory's secrets were sealed under. It is here, and
   * not on an entrypoint of its own, because the control plane alone binds this one: the member of staff it
   * names was signed in there. It stores nothing but the access receipt, under that person's id.
   */
  async holdsDirectoryKey(actor: string): Promise<DirectoryKeyAnswer> {
    return directoryKeyAnswer(this.env, async () =>
      hostFor(this.env, { directory: 'local' }).admin.secretBoxCanaryPreflight(platformActorId.parse(actor)));
  }
}

// Older links identify the team but omit its dashboard scope. Memoize only that
// address per isolate. Membership and permissions are resolved on every call.
const studioScopes = new Map<TenantId, ScopeId>();

/** Whether `principal` passes `gate` in the team's own dashboard scope, `known` when their identity names it. */
async function passesInTeam(
  host: CloudflareScopeHost, id: TenantId, principal: PrincipalId, known: ScopeId | null | undefined, gate: Parameters<typeof assertMay>[2],
): Promise<boolean> {
  let dashboard = known ?? studioScopes.get(id);
  if (!dashboard) {
    const [scope] = await host.admin.listScopes(STAFF, { tenantId: id, vertical: VERTICAL });
    if (!scope) return false;
    dashboard = scope.id;
    studioScopes.set(id, dashboard);
  }
  try {
    await assertMay(host, { tenantId: id, scopeId: dashboard, principal }, gate);
    return true;
  } catch (error) {
    if (errorCodeOf(error) === 'permission_denied') return false;
    if (!known) studioScopes.delete(id);
    throw error;
  }
}

// Private service binding. The caller supplies a subject or a principal it verified, never one a browser sent.
export class StudioAccess extends WorkerEntrypoint<Env> {
  async allowed(team: string, subject: string): Promise<boolean> {
    const host = hostFor(this.env);
    const id = tenantId.parse(team);
    const identity = await host.admin.resolveIdentity(id, PROVIDER, subject);
    return !!identity && passesInTeam(host, id, identity.principal, identity.scopeId, 'dashboard/authorize-scope-change');
  }

  /**
   * Whether this person is an owner or admin of the team now, and as which principal. The control plane
   * asks it of the person its own credential names, before a publish that needs one of them.
   */
  async mayApprove(team: string, person: { subject: string } | { principal: string }): Promise<{ allowed: boolean; principal?: string }> {
    const host = hostFor(this.env);
    const id = tenantId.parse(team);
    const identity = 'subject' in person
      ? await host.admin.resolveIdentity(id, PROVIDER, person.subject)
      : { principal: principalId.parse(person.principal), scopeId: undefined };
    if (!identity || !await passesInTeam(host, id, identity.principal, identity.scopeId, 'dashboard/authorize-publish')) return { allowed: false };
    return { allowed: true, principal: identity.principal };
  }
}

export const SweeperDO = defineScopeSweeperDO<Env>({ intervalMs: 120_000, host: (env) => hostFor(env, { membership: true, teamDeletion: 'held', directory: 'local' }) });

/**
 * Put a team scope on the sweeper's roster. Idempotent, and best-effort: a missed enroll
 * costs only the backstop for that scope until the next enroll, never the request. Called by
 * the accept and a removal, which emit what the executor effects, and, with
 * `DASHBOARD_SCOPE_MEMBERSHIP` on, before every other scope-role write made on a host with no
 * executor (a new team's owner seat, a leave's take, the conversion's seat): each records a
 * membership event whose rollback copy (K-82) only the sweeper delivers there, and K-82's
 * switch-off step waits until none is owed. Team scopes are never forked, so enrolling from a
 * request cannot enroll a copy. Answers whether the scope is on the roster: a team's delete, which
 * nobody could repeat, does not start without it.
 */
async function enrollTeamScope(env: Env, tenant: TenantId, scope: ScopeId): Promise<boolean> {
  try {
    const sweeper = teamSweeper(env);
    if (!sweeper) return false;
    await sweeper.noteScope(tenant, scope);
    return true;
  } catch (err) {
    console.error('sweeper enroll failed', err);
    return false;
  }
}

/** Take a deleted team's scope off the roster. Best-effort: one left on it is refused on every pass, and does nothing. */
async function forgetTeamScope(env: Env, scope: ScopeId): Promise<void> {
  try {
    await teamSweeper(env)?.forgetScope(scope);
  } catch (err) {
    console.error('sweeper forget failed', err);
  }
}

const teamSweeper = (env: Env): ScopeSweeperDo | undefined =>
  env.SWEEPER?.get(env.SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as unknown as ScopeSweeperDo | undefined;

/** A globally-unique, URL-safe team slug from its name + the tenant id tail. */
function teamSlug(name: string, tenantId: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'team';
  // The tenant ULID is unique, so its tail disambiguates two teams sharing a name.
  const tail = tenantId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-6) || 'x';
  return `${base}-${tail}`;
}

// -- signed invite token -----------------------------------------------------
// The invite link carries WHERE to accept (which tenant/scope/invitation) in an
// HMAC-signed token (Web Crypto). The key is NOT the raw SESSION_SECRET oidc-rp
// signs the session cookie with: it is derived from it per purpose (HKDF, see
// signed-token.ts), so an invite signature and a cookie/OAuth-state signature are
// in unrelated MAC families while the operator still rotates one secret (#968).
// Rotating SESSION_SECRET invalidates every outstanding invite link; a pending
// invite is re-mintable via resend. The token is routing, not the secret: the
// real gate is the invites engine re-hashing the recipient's verified email at
// accept, so a tampered or leaked token can only ever accept an invitation sent
// to the holder's own email. Signing just stops the tenant/scope fields being
// forged to probe other scopes.

interface InviteClaim {
  tenantId: string;
  scopeId: string;
  invitationId: string;
  exp: number;
}

function signInviteToken(env: Env, claim: Omit<InviteClaim, 'exp'>, notAfter = Infinity): Promise<string> {
  const payload: InviteClaim = { ...claim, exp: Math.min(Date.now() + 14 * 24 * 60 * 60 * 1000, notAfter) };
  return signClaim(env.SESSION_SECRET, INVITE_TOKEN_PURPOSE, payload);
}

function verifyInviteToken(env: Env, token: string): Promise<InviteClaim | null> {
  return verifyClaim<InviteClaim>(env.SESSION_SECRET, INVITE_TOKEN_PURPOSE, token, Date.now());
}

// -- signed OAuth state (connections.md §3.5.1) ------------------------------
// The in-scope `begin-connection` op authorizes the connect (permission check +
// the authorizing principal); the worker mints THIS token from that result and
// passes it through the provider's install redirect. At the callback we verify the
// signature — proving the connect was authorized in-scope by this principal for
// this tenant — before effecting the sealed `createConnection`. Signing (not the
// secret) is what stops the tenant/principal fields being forged to attach a
// connection to someone else's tenant; short-lived because it is single-use.

interface GithubStateClaim {
  tenantId: string;
  principal: string;
  provider: string;
  nonce: string;
  exp: number;
}

function signGithubState(env: Env, claim: Omit<GithubStateClaim, 'exp' | 'nonce'>): Promise<string> {
  const payload: GithubStateClaim = { ...claim, nonce: crypto.randomUUID(), exp: Date.now() + 10 * 60 * 1000 };
  return signClaim(env.SESSION_SECRET, GITHUB_STATE_PURPOSE, payload);
}

function verifyGithubState(env: Env, token: string): Promise<GithubStateClaim | null> {
  return verifyClaim<GithubStateClaim>(env.SESSION_SECRET, GITHUB_STATE_PURPOSE, token, Date.now());
}

/**
 * The authenticated customer's account node — the tenant, their dashboard scope,
 * and their principal in that tenant. Derived from the OIDC session (the ID token
 * `sub`) plus the team the caller names: the path's team on a declared team route
 * (`teamContext`), the signed state's on the GitHub callback.
 *
 * A login can belong to several teams (tenants), so `selectedTeamId` picks which
 * one this request is scoped to; the selection can never name a team you are not
 * in, and a team that is not yours falls back to your first one — which is why
 * both callers refuse any answer but the team they asked for. `null` when there is no session OR the login belongs to no team yet — a
 * teamless login is routed to onboarding by `/api/me`, never here. This resolver
 * is READ-ONLY: teams are created explicitly (`createTeam` / `POST /api/teams`),
 * not as a side effect of resolving who you are — the roster self-heal below only
 * ever completes a team that already exists.
 */
async function resolveAccount(
  host: ScopeHost,
  env: Env,
  user: SessionUser | null,
  selectedTeamId?: string,
): Promise<DashboardNode | null> {
  if (!user) return null;
  return resolveAccountFor(host, env, user, selectedTeamId, { heal: true });
}

/**
 * `resolveAccount` for a login already verified: the cookie's, or the CLI's (`cli-bearer.ts`).
 * `heal` seeds a pre-roster team's owner row from the login's verified address; the CLI's
 * login carries no `email_verified`, so a bearer read never heals and never writes.
 */
async function resolveAccountFor(
  host: ScopeHost,
  env: Env,
  user: SessionUser,
  selectedTeamId: string | undefined,
  { heal }: { heal: boolean },
): Promise<DashboardNode | null> {
  // One directory read: which teams, who this login is in each, and where they land
  // (src/account.ts — it used to be ~3 reads + 2 per team, on every request).
  // A node resolved in the last 30 s is reused (`NODE_TTL_MS` says what that window means).
  const node = await resolveAccountNode(host, STAFF, resolveMemoFor(env.CONTROL_PLANE), user.id, selectedTeamId, Date.now(), publishedTeamsFor(env, user.id));
  // Pre-roster teams (#191) get their empty roster seeded here — the email is only
  // in hand at this layer (the session), which is why the heal lives on this path.
  // A session with no usable address — none at all, or one the gate refuses (#1359) —
  // seeds nothing, so the heal runs again once there is one rather than writing an
  // empty or unverified owner row for good.
  const ownerEmail = heal ? identifyEmail(env, user).email : undefined;
  if (node && ownerEmail) await ensureRosterSeeded(host, STAFF, node, ownerEmail);
  return node;
}

/**
 * Create a NEW team for the signed-in user: a tenant, a dashboard scope, and the
 * user as its owner, with their identity linked into it. Used for both the first
 * team (signup onboarding) and additional teams ("New team") — the same move, since
 * the identity directory keys a login's principal per-tenant (K-22), so the same
 * `sub` becomes the owner of each team it creates. Bootstrapping ONE team is the
 * only action that cannot be tenant-narrowed (there is no tenant yet), so it stays
 * a controlled platform action, gated by the authenticated session.
 */
async function createTeam(host: ScopeHost, env: Env, user: SessionUser, name: string): Promise<DashboardNode> {
  await ensureIdentityPool(host, STAFF, resolveMemoFor(env.CONTROL_PLANE));
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  // The owner's seat at the scope node records a membership event whose rollback copy is owed.
  if (scopeMembershipOn(env)) await enrollTeamScope(env, t, s);
  await provisionDashboard(host, { tenantId: t, scopeId: s, owner, slug: teamSlug(name, t), name });
  await host.admin.linkIdentity(STAFF, {
    provider: PROVIDER,
    externalId: user.id,
    principal: owner,
    tenantId: t,
    scopeId: s,
  });
  // Seed the roster: one default org to key invitations on, and the owner as the
  // first (active) member. Invoked in-scope as the owner (who holds every key).
  const org = orgId.parse(ulid());
  await host.admin.createOrg(STAFF, { id: org, tenantId: t, slug: 'team', name });
  const scope = await host.getScope(owner, t, s);
  // The owner row takes the address only if the issuer verified it (#1359) — one rule for
  // every roster row, so nothing that later matches on email can read an unverified one.
  await scope.invoke('dashboard/init-team', { orgId: org, ownerEmail: identifyEmail(env, user).email ?? '' });
  // Mirror the owner into the shared plane's directory so `substrat push` can
  // resolve this workspace immediately (see mirrorBuilderIdentity).
  await mirrorBuilderIdentity(env, host, user.id, t);
  return { tenantId: t, scopeId: s, principal: owner };
}

/**
 * Resolve an API Identity choice to a concrete issuer. An `auth-server` choice names
 * one of the CALLER'S own apps and is resolved to its issuer origin from THEIR app
 * list — it must be an ACTIVE instance of a vertical that PROVIDES `oidc-issuer`
 * (manifest `provides`, #427 — no longer the hardcoded `auth-server` slug), with a
 * bound hostname; anything else is a 400 now rather than a dangling issuer later.
 */
function resolveAuthChoice(
  choice: z.infer<typeof appAuthChoiceBody>,
  apps: DashboardAppRow[],
  providerSlugs: ReadonlySet<string>,
): AppAuthChoice {
  if (choice.source === 'external') {
    const { source, ...rest } = choice;
    return { source, ...rest };
  }
  const issuerApp = apps.find((a) => a.app_scope_id === choice.scopeId);
  if (!issuerApp || !providerSlugs.has(issuerApp.vertical_slug)) {
    throw new HTTPException(400, { message: 'the chosen auth server is not one of your apps that provides oidc-issuer' });
  }
  if (issuerApp.status !== 'active' || !issuerApp.hostname) {
    throw new HTTPException(400, { message: `auth server '${issuerApp.name}' is not active yet — wait for it to provision` });
  }
  return {
    source: 'auth-server',
    issuer: `https://${issuerApp.hostname}`,
    issuerScopeId: scopeId.parse(issuerApp.app_scope_id),
  };
}

/**
 * The team auth-servers among a team's apps, hydrated from their live bindings: the issuers
 * an app's MCP endpoint can be registered at (#1619). The same `oidc-issuer` test
 * `resolveAuthChoice` applies. Never throws: an issuer this cannot find is one nothing is
 * registered at or cleared from, which the Apps list's reconcile converges later.
 */
async function teamIssuersFor(
  host: ReturnType<typeof hostFor>,
  cp: TenantNarrowedControlPlane,
  apps: readonly DashboardAppRow[],
): Promise<TeamIssuer[]> {
  const slugs = await oidcProviderSlugsFor(host, cp).catch(() => new Set<string>());
  return teamIssuers(apps, (a) => slugs.has(a.vertical_slug), cp);
}

/** An app's saved list of outside apps (#4395, `outside-clients.ts`). */
async function outsideClientsOf(
  dash: { invoke(op: string, input: unknown): Promise<unknown> },
  appScopeId: string,
): Promise<OutsideClientsView> {
  return (await dash.invoke('dashboard/get-app-outside-clients', { appScopeId })) as OutsideClientsView;
}

/** The team auth-server an app's STORED identity names, if it names one. */
async function mcpIssuerOf(
  dash: { invoke(op: string, input: unknown): Promise<unknown> },
  appScopeId: string,
  issuers: readonly TeamIssuer[],
): Promise<ScopeId | undefined> {
  const auth = (await dash.invoke('dashboard/get-app-auth', { appScopeId }).catch(() => null)) as {
    issuer?: string;
  } | null;
  return issuerFor(auth?.issuer, issuers)?.scopeId;
}

/**
 * Tell an app's team auth-server about its hostnames after one was bound or unbound: its
 * client's callback and post-logout URIs (#2904) and its MCP resources (#1619). After the
 * response and best-effort, so the bind never waits on or fails with the issuer; what does not
 * land is logged, and the Domains tab's next read or the Apps list's pass delivers it again.
 * `mcp: false` is the Domains tab's read, which re-sends only what its memo says changed.
 */
function syncAppIssuerIn(ctx: TeamContext, appScopeId: string, opts: { mcp: boolean }): void {
  const { c, host, node } = ctx;
  const work = (async () => {
    const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
    const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
    const issuers = await teamIssuersFor(host, cp, await allApps(dash));
    const auth = (await dash.invoke('dashboard/get-app-auth', { appScopeId })) as PlacesAppAuth | null;
    const issuer = issuerFor(auth?.issuer, issuers);
    if (!issuer) return;
    const app = scopeId.parse(appScopeId);
    await Promise.all([
      auth?.clientId ? settleClientRedirects(cp, { appScopeId: app, issuerScopeId: issuer.scopeId, clientId: auth.clientId }) : null,
      opts.mcp
        ? registerAppMcpResources(cp, { appScopeId: app, issuerScopeId: issuer.scopeId }).catch((e: unknown) =>
            console.error('dashboard: MCP resource registration failed', { appScopeId, reason: e instanceof Error ? e.message : String(e) }),
          )
        : null,
    ]);
  })().catch((e: unknown) =>
    console.error('dashboard: issuer sync after a hostname change failed', { appScopeId, reason: e instanceof Error ? e.message : String(e) }),
  );
  c.executionCtx.waitUntil(work);
}

/** The Apps list's MCP reconcile, once per isolate per TEAM until it converges (#1619). */
const mcpReconcile = new McpReconcileGate();

/** One pass over the team's delegation grants (#3161, `delegations.ts`), as the caller. */
async function delegationsPassFor(
  host: ReturnType<typeof hostFor>,
  node: DashboardNode,
  cp: TenantNarrowedControlPlane,
): Promise<DelegationsReconcile> {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  // The tenant slug is not caught: without it a pinned install of an actor reads as absent,
  // and the pass would revoke its grant over a failed read.
  const [apps, slugs, tenant] = await Promise.all([allApps(dash), oidcProviderSlugsFor(host, cp), cp.getTenant()]);
  const running = runningVersionReader(cp);
  return reconcileDelegations({
    apps,
    isIssuer: (a) => slugs.has(a.vertical_slug),
    issuerOf: async (appScopeId) =>
      ((await dash.invoke('dashboard/get-app-auth', { appScopeId })) as { issuer?: string } | null)?.issuer ?? null,
    declaredOf: runningDelegationsReader(cp, running),
    // D-89 (row 14): a host delegating through a contract delegates to the installs bound to it for it.
    boundTo: (hostScopeId) => cp.contractBindingsTo(hostScopeId),
    // D-89 (row 14 step 3-2): and an offer's keys to an install bound for it that uses it as the person.
    personCallsOf: runningPersonCallsReader(cp, running),
    tenantSlug: tenant?.slug ?? null,
    controlPlane: cp,
  });
}

/**
 * Re-deliver the team's delegation grants after a write that can change them: an install or a
 * delete (an actor a host names starts or stops resolving), an Identity change, or a version
 * moved here. After the response and best-effort; the Apps list's pass converges what this
 * did not.
 */
function syncDelegationsIn({ c, host, node }: TeamContext): void {
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  c.executionCtx.waitUntil(
    delegationsPassFor(host, node, cp)
      .then((result) => void logDelegations(node.tenantId, result))
      .catch((e: unknown) => console.error('dashboard: delegation sync failed', e instanceof Error ? e.message : String(e))),
  );
}

/** Run a write, then `syncDelegationsIn` once it succeeded. */
async function thenSyncDelegations<T>(ctx: TeamContext, work: Promise<T>): Promise<T> {
  const result = await work;
  syncDelegationsIn(ctx);
  return result;
}

/**
 * The slugs whose instances count as `oidc-issuer` providers for this caller (#427):
 * capability-declared verticals from the local registry + the shared plane's catalog
 * (same lookup ladder every other install read uses), plus the legacy `auth-server`
 * slug for rows pushed before `provides` existed.
 */
async function oidcProviderSlugsFor(
  host: ReturnType<typeof hostFor>,
  cp: TenantNarrowedControlPlane,
): Promise<Set<string>> {
  const local = await readCatalog(host.admin, STAFF);
  const remote = await cp.listCatalog().catch(() => []);
  return oidcIssuerProviderSlugs(local, remote);
}

// #1756: what an Update or a Bind may acknowledge — the plane refuses a version that drops an
// export another app in this tenant imports, unless this says it was read. Strict, as the plane's
// own is: a digest acknowledgement means nothing on a bind, and is refused rather than dropped.

const app = new Hono<{ Bindings: Env }>();

// #2192: an id on every answer, minted here and never taken from the request — first, so
// every route below (and `onError`'s envelope) is covered.
app.use('*', dashboardRequestId());

// The Dashboard SPA (apps/dashboard/web) is served by the Workers Assets binding
// configured in wrangler.jsonc: asset requests are answered before this worker
// runs, and its `single-page-application` not-found handling serves index.html
// for any non-asset, non-`/api` path so the client router can take over. This
// worker owns only `/api/*` (below).

// OIDC relying party: /api/auth/login → /callback → /logout.
mountOidcRoutes(app);
mountBackchannelLogout(app);

/**
 * A vertical's install specifics — REGISTRY-DRIVEN (marketplace-publish.md §3): read
 * `entitlements`/`ownerGrants` off the registry row (carried on push from the manifest), with
 * the hardcoded `CATALOG` as the fallback for a first-party not yet re-seeded. Throws 400 if the
 * vertical is unknown to both. This is what lets a pushed vertical install with no catalog edit.
 */
async function installSpecFor(
  host: ReturnType<typeof hostFor>,
  slug: string,
  cp: TenantNarrowedControlPlane,
): Promise<{ entitlements: string[]; ownerGrants: PermissionKey[]; envSpec: EnvVarSpec[]; issuer: boolean }> {
  // A private local row belonging to a different tenant was never offered by the picker.
  const registered = (await readCatalog(host.admin, STAFF)).find((v) =>
    v.slug === slug && (v.listed || !v.ownerTenant || v.ownerTenant === cp.tenantId));
  const cat = CATALOG[slug];
  if (registered || cat) {
    return {
      // A vertical that declares no `entitlements` still gates on its own
      // `entitlementKey` (slug, by convention) — derive it, or the install grants
      // NOTHING and every gated operation fails closed on first use (#443).
      // The deployment's own registry holds builtins, never a manager, so the plain-vertical rule
      // applies (#2388); a pushed vertical's rows were already reduced by the plane's catalog.
      entitlements: installEntitlements(
        slug,
        registered?.entitlements && grantableEntitlements(slug, registered.entitlements),
        cat?.entitlements && grantableEntitlements(slug, cat.entitlements),
      ),
      ownerGrants: (registered?.ownerGrants ?? cat?.ownerGrants ?? []) as PermissionKey[],
      issuer: usesInstallerSetup(slug, registered?.provides, registered?.envSpec ?? cat?.envSpec),
      envSpec: registered?.envSpec ?? cat?.envSpec ?? [],
    };
  }
  // A pushed vertical registers on the SHARED plane, not this deployment's own registry
  // — read its install spec from there (visibility-filtered to published + the caller's
  // own, so a private slug from another tenant stays unknown here).
  const remote = (await cp.listCatalog()).find((v) => v.slug === slug);
  if (!remote) throw new HTTPException(400, { message: `unknown vertical '${slug}'` });
  return {
    entitlements: installEntitlements(slug, remote.entitlements),
    ownerGrants: (remote.ownerGrants ?? []) as PermissionKey[],
    issuer: usesInstallerSetup(slug, remote.provides, remote.envSpec as EnvVarSpec[] | undefined),
    envSpec: (remote.envSpec as EnvVarSpec[] | undefined) ?? [],
  };
}

/** What a route that runs before sign-in gets (`publicRoutes`): the request, and no claim about who sent it. */
interface PublicContext {
  readonly c: Context<{ Bindings: Env }>;
}

// The anonymous catalog: this deployment's published verticals (installable for builtins), the same
// for every caller. It reads no session and no team; a team's own verticals are
// `dashboard/list-catalog`, under its path.
async function publicCatalog({ c }: PublicContext) {
  const host = hostFor(c.env);
  const rows = availableCatalog(await readCatalog(host.admin, STAFF), { tenantId: null });
  return rows.map((v) => ({ ...v, installable: v.source === 'builtin' }));
}

/**
 * The New-app picker for the path's team — registry-driven (marketplace-publish.md §3): published
 * verticals plus the team's own. Pushed verticals live in the SHARED plane's registry, not this
 * deployment's own, so the plane's rows (published + this team's, tenant-narrowed) are merged in.
 * Local wins on a shared slug: a builtin here reads from `CATALOG`, the deployed constant; the plane's copy may lag.
 */
async function teamCatalogIn(ctx: TeamContext) {
  const host = hostFor(ctx.c.env);
  const cp = teamPlane(ctx);
  // Two registries, two independent reads — asked together.
  const [local, remote] = await Promise.all([readCatalog(host.admin, STAFF), cp.listCatalog()]);
  const rows = availableCatalog(local, { tenantId: ctx.node.tenantId });
  for (const v of remote) {
    // The install refuses a catalog entry marked unserved, whatever the plane lists under its slug.
    if (CATALOG[v.slug]?.connected !== false && !rows.some((r) => r.slug === v.slug)) {
      rows.push({
        slug: v.slug,
        name: v.name,
        owned: v.owned,
        listed: v.listed,
        source: v.source,
        ...(v.envSpec?.length ? { envSpec: v.envSpec as EnvVarSpec[] } : {}),
        ...(v.provides?.length ? { provides: v.provides } : {}),
        ...(v.requires?.length ? { requires: v.requires } : {}),
        ...(v.plugin ? { plugin: true } : {}),
      });
    }
  }
  // Installability: a builtin is statically bound or promoted on the plane; a pushed
  // vertical is installable only once a version is PROMOTED TO PROD — offering it earlier
  // would sell an install that fails at provision time. The UI shows a not-yet-promoted
  // owned vertical disabled, pointing at the Verticals page.
  const offered = await Promise.all(
    rows.map(async (v) => ({
      ...v,
      installable: v.source === 'builtin' || (await cp.listChannels(v.slug)).some((ch) => ch.channel === 'prod'),
    })),
  );
  // D-84: a plugin is listed only where an install in the team could host it (`withPluginHosts`).
  return withPluginHosts(offered, (slug) => cp.installPreflight(slug));
}

/** What every team-less route runs against: the signed-in login, in no team in particular. */
interface SessionContext {
  readonly started: number;
  readonly c: Context<{ Bindings: Env }>;
  readonly user: SessionUser;
}

/**
 * The session, and nothing more (#2170): `teamContext`'s membership check would refuse the
 * callers these routes exist for — a login with no team yet, an invitee joining one.
 */
async function sessionContext(c: Context<{ Bindings: Env }>): Promise<SessionContext> {
  const started = performance.now();
  const cookie = getCookie(c, SESSION_COOKIE);
  // Only this account read accepts a CLI login. A supplied cookie always decides alone.
  const user = cookie === undefined && c.req.method === 'GET' && c.req.path === '/api/workspaces/deployments'
    ? await cliReader(c)
    : await signedInUser(c);
  if (!user) throw new HTTPException(401, { message: 'unauthorized' });
  return { c, user, started };
}

// Two groups of six let live scope checks overlap service calls waiting for headers.
// Bound the burst against the shared directory even for a login with many teams.
const WORKSPACE_READ_CONCURRENCY = 12;

/**
 * Enumerate once from the directory. Neither the switcher's published view nor a
 * cached team node can vouch for a membership that may have ended in the meantime.
 * Keep the directory order even when the workers finish out of order.
 */
async function allWorkspaceDeployments({ c, user, started }: SessionContext) {
  const loggedIn = performance.now();
  const host = hostFor(c.env);
  const memberships = await loginMemberships(host, STAFF, resolveMemoFor(c.env.CONTROL_PLANE), user.id);
  const enumerated = performance.now();
  const groups: z.infer<typeof workspaceDeployments>[] = [];
  let next = 0;
  // The last worker to finish determines elapsed time. Accumulate its stages only:
  // summing parallel workers would charge the same millisecond several times.
  let critical = { permission: 0, deployments: 0 };
  async function worker() {
    const elapsed = { permission: 0, deployments: 0 };
    while (next < memberships.length) {
      const index = next++;
      const member = memberships[index]!;
      if (member.tenant.status !== 'active') continue;
      const id = member.tenant.id;
      const checking = performance.now();
      let authorized: number | undefined;
      let workspace;
      try {
        const [who, tenant] = await Promise.all([
          host.admin.resolveIdentity(id, PROVIDER, user.id),
          host.admin.getTenant(STAFF, id),
        ]);
        if (!who || who.principal !== member.principal || tenant?.status !== 'active') continue;
        const scope = member.scope?.vertical === VERTICAL && member.scope.id === who.scopeId
          ? member.scope
          : (await host.admin.listScopes(STAFF, { tenantId: id, vertical: VERTICAL }))[0];
        if (!scope) continue;
        // The existing app read checks dashboard:read as this principal before
        // returning any data. Never mint a tenant credential on a failed check.
        const dash = await host.getScope(who.principal, id, scope.id);
        await dash.invoke('dashboard/list-apps', { limit: 1 });
        authorized = performance.now();
        workspace = { id, name: tenant.name, slug: tenant.slug };
        const deployments = await listDeploymentsFromCp(controlPlaneFor(c.env, id, who.principal), '1', { aggregate: true });
        groups[index] = workspaceDeployments.parse({ ...workspace, deployments });
      } catch (error) {
        // Until authorized even a workspace name in an error is a disclosure.
        // Never echo a backend exception (it can mention a different workspace).
        if (workspace && !isPermissionDenial(error)) {
          groups[index] = { ...workspace, deployments: [], error: 'Could not load deployments' };
        }
      } finally {
        const finished = performance.now();
        elapsed.permission += (authorized ?? finished) - checking;
        if (authorized !== undefined) elapsed.deployments += finished - authorized;
      }
    }
    critical = elapsed;
  }
  await Promise.all(Array.from({ length: Math.min(WORKSPACE_READ_CONCURRENCY, memberships.length) }, worker));
  const result = groups.filter(Boolean);
  const durations = {
    login: loggedIn - started, enumeration: enumerated - loggedIn, ...critical, total: performance.now() - started,
  };
  c.header('Server-Timing', Object.entries(durations).map(([stage, ms]) => `${stage};dur=${Math.round(ms)}`).join(', '));
  return result;
}

/**
 * Who am I — three states: no session ⇒ 401; a session with no team yet ⇒
 * `{ needsOnboarding }` (the app shows "name your first team"); otherwise my
 * current team, my teams, and my dashboard node. Resolving is READ-ONLY — a
 * teamless login is NOT silently bootstrapped; it must create a team explicitly.
 */
async function me({ c, user }: SessionContext) {
  const host = hostFor(c.env);
  const memo = resolveMemoFor(c.env.CONTROL_PLANE);
  // Always resolved here, never from the node cache — this is the call that draws the team
  // switcher — and the answer is left behind for the handlers the page fires next.
  const { teams, node, linked } = await resolveAccountView(host, STAFF, memo, user.id, getCookie(c, TEAM_COOKIE), publishedTeamsFor(c.env, user.id));
  if (linked.length === 0) {
    return { needsOnboarding: true as const, email: user.email ?? null, name: user.name ?? null };
  }
  rememberNode(memo, user.id, getCookie(c, TEAM_COOKIE), node, Date.now());
  if (!node) throw new HTTPException(401, { message: 'unauthorized' });
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  let roleKey = await dash.invoke<string | null>('dashboard/my-role', {});
  if (roleKey === null) {
    // Legacy teams can still have an empty roster at the first /api/me call. Use
    // the same guarded heal as resolveAccount before the SPA stores this role hint.
    const ownerEmail = identifyEmail(c.env, user).email;
    if (ownerEmail) {
      await ensureRosterSeeded(host, STAFF, node, ownerEmail);
      roleKey = await dash.invoke<string | null>('dashboard/my-role', {});
    }
  }
  // Re-mirror this login's links into the shared plane's directory off the hot
  // path — the backfill for teams created before the mirror existed, and the
  // self-heal when a best-effort mirror was missed (see mirrorBuilderIdentity).
  c.executionCtx.waitUntil(Promise.all(linked.map((t) => mirrorBuilderIdentity(c.env, host, user.id, t))));
  // The dashboard scope carries no display identity — the shell shows the signed-in
  // email/name, which live on the OIDC session, so surface them alongside the teams.
  return {
    principal: node.principal,
    tenant: node.tenantId,
    dashboardScope: node.scopeId,
    email: user.email ?? null,
    name: user.name ?? null,
    teams,
    currentTeamId: node.tenantId,
    roleKey,
  };
}

/**
 * The support desk's identity claim for the signed-in customer — what the portal's
 * `<SupportWidget/>` hands the desk so a question arrives attached to a person rather
 * than to an anonymous browser. The signature is minted HERE, from a secret that never
 * reaches the page (`signVisitorIdentity`), which is the only reason the claim means
 * anything: a visitor cannot claim somebody else's identity by editing an attribute.
 *
 * A SESSION is the whole requirement — no team, no membership, no onboarding state — and
 * it is checked first, so a caller without one is a 401 even where no desk is configured.
 * Someone who signed in and has not made a team yet is stuck on one screen and is the
 * likeliest person in the product to have a question; refusing them a bubble because
 * `/api/me` would say `needsOnboarding` would aim the desk away from exactly them.
 *
 * The claim is the session's own email and no other. A session whose OIDC identity
 * carries no email cannot be vouched for at all, so it gets `{ desk: null }` — the
 * same answer as an unconfigured deployment, because from the page's side it is the
 * same fact: nothing to embed. So does a session whose address the issuer did not verify
 * (#1359): the signature would vouch for a person the issuer did not.
 */
async function supportIdentity({ c, user }: SessionContext) {
  const desk = c.env.SUPPORT_DESK_ORIGIN;
  const secret = c.env.SUPPORT_WIDGET_SECRET;
  // No desk configured is not an error — it is a deployment without one.
  if (!desk || !secret) return { desk: null };
  const { email } = identifyEmail(c.env, user);
  if (!email) return { desk: null };
  c.header('cache-control', 'no-store');
  return { desk, user: email, signature: await signVisitorIdentity(secret, email) };
}

/**
 * Create a team — the signup-onboarding move AND the in-app "New team" action share
 * this one endpoint. The new team is provisioned with the caller as owner and their
 * identity linked, then the `sb_team` cookie is pointed at it so the portal opens on
 * the new team after the client reloads.
 */
async function createTeamRoute({ c, user }: SessionContext, { name }: { name: string }) {
  const host = hostFor(c.env);
  if (c.env.BILLING_TEAM_LIMIT === 'on') {
    const memberships = await loginMemberships(host, STAFF, resolveMemoFor(c.env.CONTROL_PLANE), user.id);
    const grantsOf = (m: IdentityMembership) => controlPlaneFor(c.env, m.tenant.id, m.principal).listEntitlements();
    const refused = await teamLimitRefusal(host, STAFF, memberships, grantsOf, new Date().toISOString());
    if (refused) throw refused;
  }
  const node = await createTeam(host, c.env, user, name);
  forgetLogin(resolveMemoFor(c.env.CONTROL_PLANE), user.id);
  setCookie(c, TEAM_COOKIE, node.tenantId, teamCookieOpts(new URL(c.req.url).protocol));
  return { teamId: node.tenantId };
}

/**
 * Switch the team `/` opens on — validates the caller is a member, then pins the choice
 * in the `sb_team` cookie. Naming a team you are not in is refused, not silently ignored.
 */
async function switchTeam({ c, user }: SessionContext, { teamId }: { teamId: string }) {
  const host = hostFor(c.env);
  await ensureIdentityPool(host, STAFF, resolveMemoFor(c.env.CONTROL_PLANE));
  const tenants = await host.admin.listIdentityTenants(STAFF, PROVIDER, user.id);
  if (!tenants.some((t) => t === teamId)) {
    throw new HTTPException(403, { message: 'not a member of that team' });
  }
  setCookie(c, TEAM_COOKIE, teamId, teamCookieOpts(new URL(c.req.url).protocol));
  return { teamId };
}

// Mounted here, where the hand-written routes they replace were, so the registration order
// the rest of the app relied on is unchanged. `acceptTeamInvite` is declared below, by the preview.
mountRoutes(app, accountRoutes, { basePath: '/api', context: sessionContext })({
  'dashboard/workspace-deployments': allWorkspaceDeployments,
  'dashboard/me': me,
  'dashboard/create-team': createTeamRoute,
  'dashboard/switch-team': switchTeam,
  'dashboard/accept-team-invite': acceptTeamInvite,
  'dashboard/support-identity': supportIdentity,
} satisfies RouteImpl<typeof accountRoutes, SessionContext>);

/**
 * Every GET list below shares the platform-wide pagination convention (contracts
 * pagination.ts): `?limit&cursor` in (default 20), `{ entries, nextCursor }` out,
 * keyset on the list's own sort key. The module's list reads page the same way (#2426); a caller
 * that needs every row walks them (`walkAll`).
 */
const pageParams = (c: { req: { query(key: string): string | undefined } }) =>
  listPageQuery.parse({ limit: c.req.query('limit'), cursor: c.req.query('cursor') });

/**
 * Is this team's identity mirror complete, right now (#1343)? The dashboard keeps
 * its own directory and best-effort mirrors links into the shared one (#265) —
 * two sources of truth healed by polling, and retiring the local one is a
 * live-data move that cannot be planned against a belief.
 *
 * Both directories, for the CALLER'S OWN tenant only: the local read is the
 * staff-actor projection read (access-logged, K-24) narrowed to the path's team, which
 * the caller is a member of, and the shared read is the tenant-narrowed plane's, so
 * neither side can be aimed at somebody else's team by a request argument.
 *
 * A 503 here is the answer, not a bug: an unbound control plane means the mirror
 * has not been landing at all, which is exactly what a readiness check should say.
 */
async function identityMirrorIn({ c, host, node }: TeamContext) {
  const local = await host.admin.listIdentityLinks(STAFF, node.tenantId);
  const shared = await controlPlaneFor(c.env, node.tenantId, node.principal).listIdentityLinks();
  const divergence = deriveIdentityDivergence(local, shared);
  return {
    tenant: node.tenantId,
    inSync: divergence.inSync,
    counts: {
      local: local.length,
      shared: shared.length,
      missing: divergence.missing.length,
      extra: divergence.extra.length,
      conflicting: divergence.conflicting.length,
    },
    missing: divergence.missing,
    extra: divergence.extra,
    conflicting: divergence.conflicting,
  };
}

/**
 * A freshly-signed accept link for one invitation (14 days, or the invitation's own
 * deadline if that comes first). The token names the invitation,
 * not the address, and accepting still requires the invited email (the engine's hash is the
 * gate), so minting a link grants nothing an invite did not already grant.
 */
async function inviteAcceptUrl(
  env: Env,
  origin: string,
  node: DashboardNode,
  invitationId: string,
  notAfter?: number,
): Promise<string> {
  const token = await signInviteToken(
    env,
    { tenantId: node.tenantId, scopeId: node.scopeId, invitationId },
    notAfter,
  );
  return `${origin}/invite/${token}`;
}

/**
 * Mint a fresh accept link for an invitation and mail it to the invitee. Shared by
 * the initial invite and the resend button: both send the SAME message with the raw
 * address (only ever in hand host-side) and a freshly-signed 14-day token. Delivery is
 * best-effort — the invitation is already committed, so a send failure is reported
 * (`emailDelivered: false`), never thrown, and the returned `acceptUrl` is always a
 * shareable fallback. Cloudflare Email Service is asynchronous, so a successful send
 * lands the recipient in `queued` (accepted, in flight), not `delivered` — count either.
 */
async function mailInvite(
  env: Env,
  host: ScopeHost,
  origin: string,
  node: DashboardNode,
  inviterName: string | null | undefined,
  to: string,
  invitationId: string,
): Promise<{ acceptUrl: string; emailDelivered: boolean }> {
  const acceptUrl = await inviteAcceptUrl(env, origin, node, invitationId);
  const team = await host.admin.getTenant(STAFF, node.tenantId);
  let emailDelivered = false;
  try {
    const result = await transportFor(env).send(
      teamInviteEmail({
        to,
        from: senderFor(env),
        teamName: team?.name ?? 'your team',
        inviterName,
        acceptUrl,
      }),
    );
    emailDelivered = result.delivered.length + result.queued.length > 0;
  } catch (err) {
    console.error('invite email send failed:', err instanceof Error ? err.message : err);
  }
  return { acceptUrl, emailDelivered };
}

/**
 * Preview an invite for the accept screen + login prefill. UNAUTHENTICATED on purpose:
 * the signed token is the authority (the link was mailed to the invitee), and this
 * reveals only that invite's own team name + address — access itself still requires the
 * verified-email hash at accept-time. Used before sign-in to prefill `login_hint`, so a
 * first-time invitee signs up with the right email and lands in the team, not onboarding.
 */
async function previewTeamInvite({ c }: PublicContext, { token }: { token: string }) {
  const claim = await verifyInviteToken(c.env, token);
  if (!claim) throw new HTTPException(404, { message: 'this invite link is invalid or has expired' });
  const t = tenantId.parse(claim.tenantId);
  const s = scopeId.parse(claim.scopeId);
  const host = hostFor(c.env);
  // Mint an ephemeral principal to reach the scope — the op does no permission check
  // (same pattern as accept-invite), so no role is needed to read the invite's own data.
  const scope = await host.getScope(principalId.parse(ulid()), t, s);
  const preview = (await scope.invoke('dashboard/preview-invite', { invitationId: claim.invitationId })) as
    | { email: string; roleKey: string }
    | null;
  // A role outside the ones an invite can grant is an invite this screen cannot show: the same
  // 404 as a missing one, never the 500 the declared output would make of it.
  const roleKey = inviteRole.safeParse(preview?.roleKey);
  if (!preview || !roleKey.success) throw new HTTPException(404, { message: 'this invite link is invalid or has expired' });
  const team = await host.admin.getTenant(STAFF, t);
  return { teamName: team?.name ?? 'a team', email: preview.email, roleKey: roleKey.data };
}

mountRoutes(app, publicRoutes, { basePath: '/api', context: async (c): Promise<PublicContext> => ({ c }) })({
  'dashboard/preview-team-invite': previewTeamInvite,
  'dashboard/public-catalog': publicCatalog,
} satisfies RouteImpl<typeof publicRoutes, PublicContext>);

/**
 * Accept an invitation. The recipient is logged in (verified email), presents the
 * signed token. We mint their principal, accept in-scope (the engine re-hashes their
 * email — the real gate), and the membership executor effects access inline after the
 * commit (#1184): 200 joined, 202 accepted with access still pending on the retry backstop,
 * 409 refused (the sender no longer holds what the invite grants). The identity link is
 * written unless refused, so future logins resolve into this team. Idempotent: an
 * already-member just switches; a re-used/settled invitation fails at the engine.
 */
async function acceptTeamInvite({ c, user }: SessionContext, { token }: { token: string }) {
  // The invite is addressed to an email, so the address IS the identity being claimed. A
  // session with none cannot claim it, and neither can one the issuer did not verify
  // (#1359) — including one minted before the claim was carried, which signing in again
  // fixes, and the message says which.
  const identity = identifyEmail(c.env, user);
  if (identity.refused) {
    throw new HTTPException(403, {
      message: `this invite needs a verified email address: ${emailRefusalMessage(identity.refused)}. Then open the link again.`,
    });
  }
  const email = identity.email;
  const claim = await verifyInviteToken(c.env, token);
  if (!claim) throw new HTTPException(400, { message: 'this invite link is invalid or has expired' });
  const t = tenantId.parse(claim.tenantId);
  const s = scopeId.parse(claim.scopeId);

  const host = hostFor(c.env, { membership: true });
  await ensureIdentityPool(host, STAFF, resolveMemoFor(c.env.CONTROL_PLANE));
  // Already in this team? Nothing to accept — just switch to it (idempotent link click).
  if (await host.admin.resolveIdentity(t, PROVIDER, user.id)) {
    setCookie(c, TEAM_COOKIE, t, teamCookieOpts(new URL(c.req.url).protocol));
    return { teamId: t, already: true };
  }

  const principal = principalId.parse(ulid());
  const scope = await host.getScope(principal, t, s);
  // Enrolled BEFORE the accept, so a request that dies between the commit and its inline
  // executor still leaves the scope where the backstop will find the delivery.
  await enrollTeamScope(c.env, t, s);
  // The engine verifies the hash of the recipient's VERIFIED email; a mismatch throws. The
  // membership executor runs inline after the commit (#1184): it re-checks that whoever
  // sent the invite still holds the role's permissions, then assigns it at the tenant node.
  const outcomes: ExecutorOutcome[] = [];
  await scope.invoke(
    'dashboard/accept-invite',
    { invitationId: claim.invitationId, identifier: email },
    { onExecutorOutcomes: (o) => outcomes.push(...o) },
  );
  const verdict = effectVerdict(outcomes, 'add', principal);
  if (verdict.kind === 'refused') {
    // Never applied, and never will be: link no identity. The roster shows the row as refused
    // with the reason, read off the executor's journal (`list-members`), for an admin; the
    // invitee is told what to do.
    throw new HTTPException(409, {
      message:
        'this invite can no longer be applied, most often because whoever sent it no longer has the access it grants. ' +
        'Ask a team admin to invite you again.',
    });
  }
  // Joined, or pending on the backstop: either way this login now belongs to the team, so
  // the role lands on the person who will next sign in.
  await host.admin.linkIdentity(STAFF, {
    provider: PROVIDER,
    externalId: user.id,
    principal,
    tenantId: t,
    scopeId: s,
  });
  // Mirror the new member into the shared plane's directory so they can
  // `substrat push` for this workspace too (see mirrorBuilderIdentity).
  await mirrorBuilderIdentity(c.env, host, user.id, t);
  forgetLogin(resolveMemoFor(c.env.CONTROL_PLANE), user.id);
  setCookie(c, TEAM_COOKIE, t, teamCookieOpts(new URL(c.req.url).protocol));
  // 202: accepted, and access follows once the backstop effects it — not a success yet.
  return verdict.kind === 'done' ? { teamId: t } : answered(202, { teamId: t, pending: true });
}

/** The Apps list, healed and reconciled — behind the team-path list route (#2170). */
async function listAppsPage(c: Context<{ Bindings: Env }>, host: CloudflareScopeHost, node: DashboardNode, page: ListPageQuery) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const list = () => dash.invoke<Page<DashboardAppRow>>('dashboard/list-apps', { limit: page.limit, cursor: page.cursor });
  // A plugin somebody installed from the studio has no row here yet (D-94). Asked beside the list, on
  // its first page only, and the list read again when one was joined. A failure joins nothing.
  const [before, adopted] = await Promise.all([
    list(),
    page.cursor ? 0 : adoptStudioInstalls(dash, controlPlaneFor(c.env, node.tenantId, node.principal)).catch(() => 0),
  ]);
  const listed = adopted > 0 ? await list() : before;
  const apps = listed.entries;
  // Self-heal the URL from the live directory: the hostname column is a snapshot
  // taken at install time, and an install whose bind was recorded late (or repaired
  // platform-side) leaves it null forever while the router happily serves the app.
  // The directory is the source of truth for hostnames — join it for the gaps.
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // Each app's heals are ordered among themselves and independent of every other
  // app's, so the rows go out together: the page costs its slowest app, not their sum.
  await Promise.all(apps.map(async (a) => {
    const sid = scopeId.parse(a.app_scope_id);
    // One directory read serves both heals below; null = "unknown, change nothing".
    const dir = await cp.scopeStatus(sid);
    // Reconcile a stale 'provisioning' row against the DIRECTORY — the source of
    // truth (#424 case 4): a healed retry can complete the whole platform sequence
    // without ever updating the dashboard's own record, which then spins forever.
    // Old enough to not be a LIVE install (whose row flips via mark-app-active in
    // seconds); directory 'active' ⇒ project it onto our row, hostname included.
    // Best-effort: a viewer session lacks the mark-active permission — the invoke
    // just fails and the row heals on an owner's next visit instead.
    if (
      dir?.status === 'active' &&
      a.status === 'provisioning' &&
      Date.parse(a.created_at) < Date.now() - RECONCILE_AFTER_MS &&
      a.vertical_slug !== 'auth-server' &&
      (!a.vertical_slug.endsWith('/auth-server') || !(await installSpecFor(host, a.vertical_slug, cp).catch(() => ({ issuer: true }))).issuer)
    ) {
      const live = (await cp.listHostnames(sid).catch(() => [])).find((h) => h.status === 'active');
      const healed = (await dash
        .invoke('dashboard/mark-app-active', {
          appScopeId: a.app_scope_id,
          ...(live ? { hostname: live.hostname } : {}),
        })
        .catch(() => null)) as DashboardAppRow | null;
      if (healed) {
        a.status = healed.status;
        a.hostname = healed.hostname;
      }
    }
    // Reconcile the row's LINEAGE against the directory (#389): a
    // rebind-vertical moves the scope onto a different lineage (builtin
    // 'manyfold' → tenant-owned 'acme/manyfold') and only the directory knows —
    // the stale slug here misroutes the Update path (prod channels resolve by
    // `vertical_slug`) and the version display. Best-effort like mark-app-active
    // above: a viewer session lacks the permission and heals on an owner's visit.
    if (dir?.vertical && a.vertical_slug && dir.vertical !== a.vertical_slug) {
      const healed = (await dash
        .invoke('dashboard/reconcile-app-vertical', {
          appScopeId: a.app_scope_id,
          verticalSlug: dir.vertical,
        })
        .catch(() => null)) as DashboardAppRow | null;
      if (healed) a.vertical_slug = healed.vertical_slug;
    }
    if (a.hostname || a.status !== 'active') return;
    const live = (await cp.listHostnames(scopeId.parse(a.app_scope_id)).catch(() => []))
      .find((h) => h.status === 'active');
    if (live) a.hostname = live.hostname;
  }));
  // Converge every app's MCP registration at the team auth-servers (#1619) — the path
  // existing installs take, since nothing registered them when they were made. Once per
  // isolate per TEAM, whoever loads the list, and retried by the next load until a pass
  // converges (`McpReconcileGate` says why a viewer may trigger it). After the response:
  // every page of the team's apps is walked, because an app's issuer can be on another page, and
  // a pass is several deliveries per app, which the Apps list must not wait on.
  const pass = mcpReconcile.run(node.tenantId, async () => {
    const all = await allApps(dash);
    const slugs = await oidcProviderSlugsFor(host, cp);
    const outcomes = await reconcileMcpResources({
      apps: all,
      isIssuer: (a) => slugs.has(a.vertical_slug),
      issuerOf: async (appScopeId) =>
        ((await dash.invoke('dashboard/get-app-auth', { appScopeId })) as { issuer?: string } | null)?.issuer ?? null,
      outsideClientsOf: async (appScopeId) => (await outsideClientsOf(dash, appScopeId)).clientIds,
      controlPlane: cp,
    });
    logUnsettled(node.tenantId, outcomes);
    // An issuer that does not enforce the outside-app gate yet is asked again after a while, so a
    // promote makes the team's list apply on a later load, with nobody saving again (#4395).
    return reconcileConverged(outcomes) && (reconcileAwaitsIssuer(outcomes) ? 'recheck' : true);
  });
  if (pass) {
    c.executionCtx.waitUntil(
      pass.catch((e: unknown) =>
        console.error('dashboard: MCP resource reconcile failed', e instanceof Error ? e.message : String(e)),
      ),
    );
  }
  // Settle every app's MACHINE client at its own team auth-server (#3134, `machine-clients.ts`): how
  // installs that predate it get one, and how a version's changed declaration reaches it. Its own
  // gate, once per isolate per team, after the response, like the pass above.
  const machinePass = machineClientsReconcile.run(node.tenantId, async () => {
    const all = await allApps(dash);
    const slugs = await oidcProviderSlugsFor(host, cp);
    const outcome = await reconcileMachineClients({ apps: all, isIssuer: (a) => slugs.has(a.vertical_slug), controlPlane: cp });
    return outcome.failed.length === 0;
  });
  if (machinePass) {
    c.executionCtx.waitUntil(
      machinePass.catch((e: unknown) =>
        console.error('dashboard: machine client reconcile failed', e instanceof Error ? e.message : String(e)),
      ),
    );
  }
  // Register the team's apps as PLACES at the team auth-servers they sign in with (#1670,
  // `places.ts`), so a login's places page on that issuer can list them. Its own gate: once per
  // isolate per team, again when this first page changed (a fresh install is at its top), and
  // every few minutes otherwise. After the response, over every page, like the pass above.
  const placesPass = placesReconcile.run(node.tenantId, apps, async (sent) => {
    const all = await allApps(dash);
    const slugs = await oidcProviderSlugsFor(host, cp);
    // `reconcilePlaces` logs a pass that left anything undone itself, skipped apps included.
    return reconcilePlaces({
      tenantId: node.tenantId,
      apps: all,
      isIssuer: (a) => slugs.has(a.vertical_slug),
      authOf: async (appScopeId) =>
        (await dash.invoke('dashboard/get-app-auth', { appScopeId })) as { issuer?: string; clientId?: string } | null,
      controlPlane: cp,
      sent,
    });
  });
  if (placesPass) {
    c.executionCtx.waitUntil(
      placesPass.catch((e: unknown) =>
        console.error('dashboard: places reconcile failed', e instanceof Error ? e.message : String(e)),
      ),
    );
  }
  // Every app's delegation grants at its team auth-server (#3161, `delegations.ts`): how an
  // install that predates them converges, and how a version promoted outside the dashboard
  // reaches the issuer. Gated like places; every pass delivers each known set again.
  const delegationsPass = delegationsReconcile.run(node.tenantId, apps, async () => {
    const result = await delegationsPassFor(host, node, cp);
    logDelegations(node.tenantId, result);
    return result;
  });
  if (delegationsPass) {
    c.executionCtx.waitUntil(
      delegationsPass.catch((e: unknown) =>
        console.error('dashboard: delegation reconcile failed', e instanceof Error ? e.message : String(e)),
      ),
    );
  }
  // Every app's client URIs at its team auth-server (#2904, `client-redirects.ts`): how an
  // install that predates them converges, and how a custom domain the cron activated reaches
  // the issuer when nobody opens its Domains tab. Gated like places; deliveries only on change.
  const redirectsPass = redirectsReconcile.run(node.tenantId, apps, async () => {
    const all = await allApps(dash);
    const slugs = await oidcProviderSlugsFor(host, cp);
    return reconcileClientRedirects({
      tenantId: node.tenantId,
      apps: all,
      isIssuer: (a) => slugs.has(a.vertical_slug),
      authOf: async (appScopeId) => (await dash.invoke('dashboard/get-app-auth', { appScopeId })) as PlacesAppAuth | null,
      controlPlane: cp,
    });
  });
  if (redirectsPass) {
    c.executionCtx.waitUntil(
      redirectsPass.catch((e: unknown) =>
        console.error('dashboard: client redirect reconcile failed', e instanceof Error ? e.message : String(e)),
      ),
    );
  }
  // The heals above patched the page's rows in place; its cursor is the module's.
  return listed;
}

/**
 * A 'provisioning' row older than this is reconciled against the directory on read.
 * Long enough that a LIVE install (seconds end-to-end) is never touched mid-flight;
 * short enough that a stranded row heals on the next page load rather than spinning.
 */
const RECONCILE_AFTER_MS = 2 * 60 * 1000;

/**
 * The install's durable step record (#424): the sequence
 * directory → provision → activate → hostname → identity, each with
 * status/attempts/last_error — rendered live by the Apps view while an install runs,
 * and the diagnosis (the failed step + the downstream error VERBATIM) once one fails.
 * Read from the caller's OWN dashboard scope, so tenant-scoped like the events trail.
 */

async function installStepsOf(host: CloudflareScopeHost, node: DashboardNode, appScopeId: string) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  if (!(await appByScopeId(dash, appScopeId))) throw new HTTPException(404, { message: 'app not found' });
  // Every page: the route answers the whole record, which is a handful of steps.
  return walkAll(dash, 'dashboard/install-steps', { appScopeId });
}

/**
 * The account-level Domains view (#305, §4.7). A "domain" here is a CUSTOM hostname —
 * the platform `*.substrat.run` default each app already rides is managed automatically
 * and not listed (it is exactly each app's `hostname`, so it is subtracted out). Each row
 * carries the app it fronts, its issuance status, and — while `pending`/`verifying`/
 * `failed` — the DNS records the tenant must publish. Empty when the control plane is not
 * connected (dev), like the rest of the CONNECTED-mode surface.
 */
async function listDomainsIn({ c, host, node }: TeamContext, page: ListPageQuery) {
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  // Every page: names + default hostnames must cover EVERY app, whatever page of domains this is.
  const apps = await allApps(dash);
  const appName = new Map(apps.map((a) => [a.app_scope_id, a.name]));
  // Each app's auto-managed default hostname — subtracted so the list shows only the
  // custom domains a tenant added on top (the platform mint is not a "domain" to manage).
  const defaults = new Set(apps.map((a) => a.hostname).filter(Boolean) as string[]);
  // Walk the CP's hostname pages (keyset on the hostname — the cursor passes straight
  // through) until this page of CUSTOM domains is full: the defaults filter can shrink
  // a CP page below the limit, so one CP page is not necessarily one page here.
  const domains: Array<z.infer<typeof domainRow>> = [];
  let cursor = page.cursor;
  for (;;) {
    const res = await cp
      .listTenantHostnamesPage({ limit: LIST_PAGE_MAX, cursor })
      .catch(() => ({ entries: [], nextCursor: null as string | null }));
    for (const h of res.entries) {
      if (defaults.has(h.hostname)) continue;
      domains.push({
        hostname: h.hostname,
        appScopeId: h.scopeId,
        app: appName.get(h.scopeId) ?? h.scopeId,
        surface: h.surface,
        status: h.status,
        statusNote: h.statusNote ?? null,
        primary: h.canonical,
        createdAt: h.createdAt,
        validationRecords: h.validationRecords ?? [],
      });
      if (domains.length >= page.limit) break;
    }
    if (domains.length >= page.limit || res.nextCursor === null) break;
    cursor = res.nextCursor;
  }
  return pageOf(domains, page.limit, (d) => d.hostname);
}

/**
 * Add a custom domain to one of the tenant's apps (§4.7). The app must be the caller's
 * own — verified against list-apps — and the bind kicks off Cloudflare-for-SaaS issuance
 * in the control plane; the row comes back `verifying` with the DNS records to publish.
 * Bound as a non-canonical alias so the app's working default is never demoted out from
 * under it — the domain serves the moment it validates, alongside the default.
 */
async function addDomainIn(
  { c, host, node }: TeamContext,
  body: { hostname: string; appScopeId: string; surface: string },
) {
  // The permission the app's own hostname routes ask for, before anything is read or bound.
  await assertMayManageApps(host, node);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, body.appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  // The names the app's own hostname route takes, refused as it refuses them.
  let hostname: string;
  try {
    hostname = customDomainName(body.hostname, {
      appHostname: appRow.hostname,
      platformBases: parsePlatformBaseDomains(c.env.PLATFORM_BASE_DOMAINS),
    });
  } catch (e) {
    throw new HTTPException(409, { message: e instanceof Error ? e.message : 'could not bind hostname' });
  }
  // Not parsed here: the route's output does that, and declares the plane's status loosely, since
  // by now the bind has committed and must not be answered as a failure (#2401).
  return cp.bindHostname({
    hostname,
    scopeId: scopeId.parse(body.appScopeId),
    surface: body.surface,
    canonical: false,
  });
}

/**
 * Re-poll a custom domain's issuance. It writes the domain's status and can start a certificate, so
 * it asks for the permission add and remove ask for; the status itself is read from the list.
 */
async function verifyDomainIn({ c, host, node }: TeamContext, hostname: string) {
  await assertMayManageApps(host, node);
  return controlPlaneFor(c.env, node.tenantId, node.principal).verifyHostname(hostname);
}

/** Whether `hostname` is the `<label>--<tag>` address the plane minted for the preview with this scope slug. */
function isPreviewAddress(hostname: string, scopeSlug: string | null | undefined): boolean {
  const tag = scopeSlug?.split(RESERVED_LABEL_SEPARATOR).at(-1);
  return !!tag && !!parseHostname(hostname)?.label.endsWith(`${RESERVED_LABEL_SEPARATOR}${tag}`);
}

/**
 * Remove a custom domain — releases the CF custom hostname and drops the binding. One of an app's
 * goes through the app's own hostname route, which keeps the default hostname (409).
 */
async function removeDomainIn(ctx: TeamContext, hostname: string): Promise<{ deleted: string }> {
  const { c, host, node } = ctx;
  await assertMayManageApps(host, node);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const name = hostname.toLowerCase();
  const own = await cp.listTenantHostnames().catch(() => []);
  const match = own.find((h) => h.hostname === name);
  if (!match) {
    // An archived app's address is not in that list: say why it stays, rather than "not found".
    const kept = await cp.listTenantHostnames('only').catch(() => []);
    if (kept.some((h) => h.hostname === name)) throw new HTTPException(409, { message: keptHostnameRefusal(name) });
    throw new HTTPException(404, { message: 'domain not found' });
  }
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  if (await appByScopeId(dash, match.scopeId)) return removeAppHostnameIn(ctx, match.scopeId, name);
  // No app row to ask: a preview's domain, or one a deleted app left behind. A preview keeps its own
  // address, as an app keeps its default hostname.
  const scope = await cp.scopeRecord(scopeId.parse(match.scopeId));
  if (scope?.kind === 'preview' && isPreviewAddress(name, scope.slug)) {
    throw new HTTPException(409, { message: `'${name}' is the preview's own address — delete the preview to retire it` });
  }
  if ((await cp.unbindHostname(scopeId.parse(match.scopeId), name)) === 'kept') {
    throw new HTTPException(409, { message: keptHostnameRefusal(name) });
  }
  return { deleted: name };
}

/**
 * One page of the platform addresses the team's archived apps keep: only this team can use them again.
 * Each is named by its app, as the plane records it, with the day it was archived.
 */
async function listKeptDomainsIn({ c, node }: TeamContext, page: ListPageQuery) {
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const res = await cp
    .listTenantHostnamesPage(page, 'only')
    .catch(() => ({ entries: [], nextCursor: null as string | null }));
  const scopes = new Map(await Promise.all(
    [...new Set(res.entries.map((h) => h.scopeId))].map(async (id) =>
      [id, await cp.scopeRecord(scopeId.parse(id)).catch(() => null)] as const),
  ));
  return {
    // Only an archived or reaped app's rows: a plane from before `held` answers with every name.
    entries: res.entries.flatMap((h) => {
      const app = scopes.get(h.scopeId);
      return app?.status === 'archived' || app?.status === 'reaped'
        ? [{ hostname: h.hostname, app: app.name ?? h.scopeId, archivedAt: app.archivedAt ?? null }]
        : [];
    }),
    nextCursor: res.nextCursor,
  };
}

/**
 * One app's audit trail (Activity panel) — created / active / failed(+reason) / deleted,
 * one page newest-first (`{ entries, nextCursor }`, keyset on the event id). Read from
 * the caller's OWN dashboard scope, so the events are naturally tenant-scoped:
 * another tenant's app-scope-id has no events here.
 */

async function appEventsPage(host: CloudflareScopeHost, node: DashboardNode, appScopeId: string, page: ListPageQuery) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  if (!(await appByScopeId(dash, appScopeId))) throw new HTTPException(404, { message: 'app not found' });
  return dash.invoke<Page<z.infer<typeof appEvent>>>('dashboard/app-events', {
    appScopeId,
    limit: page.limit,
    cursor: page.cursor,
  });
}

/**
 * One app's Audit tab (#479) — the control-plane admin log filtered to THIS scope,
 * newest first (`{ entries, nextCursor }`, keyset on the entry id). This is the tenant
 * viewer over Substrat's audit spine: every privileged action against the scope (role
 * changes, version binds, hostname edits, lifecycle transitions) landed here already —
 * we only surface it.
 *
 * Authorized like the sibling tabs: the app is resolved from the caller's OWN
 * tenant-scoped `list-apps` (a foreign scope id 404s), and the read then goes through
 * the tenant-narrowed control plane, which pins `tenantId` — so no query can name
 * another tenant's log.
 */

/**
 * The admin log, whole or narrowed to one app. The app is resolved from the caller's OWN
 * `list-apps`, so a foreign scope id is a 404, and the read goes through the tenant-narrowed plane.
 * Whole, it is the team's Audit page (#1447), entries naming no scope included.
 */
/**
 * K-70: a customer is told only from when the page is whole (`before`); why the platform did not read the rest is
 * the platform's own reason, kept for staff.
 */
function customerAuditPage<P extends { entries: unknown[]; nextCursor: string | null; notRead?: { before: string } }>(page: P) {
  const { notRead, ...rest } = page;
  return { ...rest, ...(notRead ? { notRead: { before: notRead.before } } : {}) };
}

async function auditLogOf(c: Context<{ Bindings: Env }>, host: CloudflareScopeHost, node: DashboardNode, page: ListPageQuery, asked?: string) {
  if (!asked) return customerAuditPage(await controlPlaneFor(c.env, node.tenantId, node.principal).auditLogPage({ limit: page.limit, cursor: page.cursor }));
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, asked);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  // After the lookup: a foreign scope id is a 404 whether or not a control plane is bound.
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return customerAuditPage(await cp.auditLogPage({ limit: page.limit, cursor: page.cursor }, scopeId.parse(appRow.app_scope_id)));
}

/**
 * One app's Deployments tab — its vertical's REAL version registry + which version each
 * channel points at (the `prod` one is what the app runs). Read-only: for a platform
 * vertical the versions are managed by the Substrat team; this just surfaces the truth
 * (so "am I on 0.0.9?" is answerable). The app must be the caller's own.
 */
async function appDeploymentsIn(ctx: TeamContext, appScopeId: string, page: ListPageQuery) {
  // The versions list pages (`?limit&cursor`, default 20, newest first — the order the
  // tab always rendered); channels stay complete (~3). `nextCursor` walks older versions.
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const cp = teamPlane(ctx);
  const scope = scopeId.parse(appRow.app_scope_id);
  // The vertical's version registry, the version THIS scope is bound to, and the one it runs.
  // Running and prod differ when prod moved after install, which is the "the tab says 0.0.12 but
  // I run 0.0.9" confusion this answers. Bound and running differ on a serving script whose prod
  // moved back: the pointer stays ahead, and offering it as running made the tab offer the older
  // prod as an update. `mine` decides `owned`: whether the app's vertical is one this tenant
  // pushed, which is what makes prod promotion self-serve (while private) instead of a staff
  // action — the UI words the tab differently for each.
  const [deployment, boundVersionId, runningVersionId, mine] = await Promise.all([
    verticalDeploymentPageFromCp(cp, appRow.vertical_slug, page),
    cp.boundVersionId(scope),
    cp.runningVersionId(scope),
    cp.listVerticals(),
  ]);
  const ownRecord = mine.find((v) => v.slug === appRow.vertical_slug);
  return {
    ...deployment,
    owned: !!ownRecord,
    listed: ownRecord ? !!ownRecord.listed : deployment.listed,
    boundVersionId,
    runningVersionId,
  };
}

/**
 * The static files ONE version ships (#340) — the Assets panel under the Deployments tab.
 * The manifest is already persisted per version (it is what a promote re-attaches assets
 * from), so this is a pure read of a fact the platform holds: path, size, content type, and
 * the content address the runtime dedups on.
 *
 * Same authorization as every app-scoped read: the app is resolved from the tenant-scoped
 * `list-apps`, so a foreign scope id 404s. `assets: null` covers both "pushed before assets
 * existed / retained no manifest" and "this version ships no static files" — the panel needs
 * only to render an empty state, and distinguishing them would be a distinction without a
 * consequence.
 */
async function appVersionAssetsIn(ctx: TeamContext, appScopeId: string, versionId: string) {
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  return { assets: await teamPlane(ctx).versionAssets(appRow.vertical_slug, versionId) };
}

/**
 * One app's Permissions tab (#336, D-39): the declared permission surface — keys,
 * roles, entity-grant shapes — of the version this app actually RUNS, plus the version
 * an available update would move it to, so the tab can diff the two before that update.
 * This is the tenant-facing rendering of the permission-diff human checkpoint; it only
 * READS the registry — approving a widened role stays a human decision on Verticals.
 *
 * Authorized in the caller's OWN dashboard scope like every app-scoped read: the app is
 * resolved from the tenant-scoped `list-apps`, so a foreign scope id 404s; the registry
 * itself is read through the tenant-narrowed control plane.
 */
async function appPermissionsIn(ctx: TeamContext, appScopeId: string) {
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const cp = teamPlane(ctx);
  const scope = scopeId.parse(appRow.app_scope_id);
  const slug = appRow.vertical_slug;
  // Same two reads the Deployments tab makes: the vertical's version registry + the version
  // THIS scope is pinned to. "Running" is the router's truth (the bound version); an update
  // diff compares against the prod channel head, not merely the newest push.
  const [deployment, runningVersionId] = await Promise.all([verticalDeploymentFromCp(cp, slug), cp.runningVersionId(scope)]);
  // The shared (running, update) frame (#1236) — see versionPair's doc for the
  // effective-version rule this used to restate inline.
  const { runningId, runningLabel, updateId, updateLabel } = versionPair(deployment, runningVersionId);

  const registryOf = (versionId: string | null): Promise<PermissionRegistry | null> => {
    if (!versionId) return Promise.resolve(null);
    return cp.versionRegistry(slug, versionId);
  };
  const [runningRegistry, updateRegistry] = await Promise.all([registryOf(runningId), registryOf(updateId)]);

  return {
    running: { versionId: runningId, version: runningLabel, registry: runningRegistry },
    update: updateId ? { versionId: updateId, version: updateLabel, registry: updateRegistry } : null,
  };
}

/**
 * One app's Model tab (#1214): the emitted entity model — entities, field schemas, parent
 * edges, declared lifecycles (#844) — of the version this app actually RUNS, plus the
 * version an available update would move it to, so the tab can show what an update changes.
 * The same two reads as the Permissions tab, against the same retained manifest; only the
 * field differs. `model` is null for a version pushed by a pre-#1214 CLI or a vertical
 * with no model.json — the tab renders an empty state for both.
 *
 * Answered for the ADDRESSED scope, not the app's default one. A version is bound per
 * scope (`verticalVersionId` on the scope record), so a multi-scope vertical can have one
 * site pinned a version behind another — and the Data tab reads this to decide which
 * entity a table holds (#1235). Resolved through `resolveBrowsableScope` like the table
 * reads it now feeds, which is also what lets a SECONDARY scope be addressed at all: this
 * route used to match `app_scope_id` alone, so every non-default scope 404'd here.
 * Unchanged for the Model tab, which addresses the app scope and direct-matches as before.
 *
 * Authorized in the caller's OWN dashboard scope like every app-scoped read: the scope is
 * resolved from the tenant-scoped `list-apps` and the tenant's own vertical scopes, so a
 * foreign scope id 404s; the model itself is read through the tenant-narrowed control plane.
 */
async function appModelIn(ctx: TeamContext, asked: string) {
  const cp = teamPlane(ctx);
  const { appRow, scope } = await resolveBrowsableScope(await teamScope(ctx), cp, asked);
  const slug = appRow.vertical_slug;
  const [deployment, runningVersionId] = await Promise.all([verticalDeploymentFromCp(cp, slug), cp.runningVersionId(scope)]);
  const { runningId, runningLabel, updateId, updateLabel } = versionPair(deployment, runningVersionId);

  const modelOf = (versionId: string | null): Promise<EmittedModel | null> => {
    if (!versionId) return Promise.resolve(null);
    return cp.versionModel(slug, versionId);
  };
  const [runningModel, updateModel] = await Promise.all([modelOf(runningId), modelOf(updateId)]);

  return {
    running: { versionId: runningId, version: runningLabel, model: runningModel },
    update: updateId ? { versionId: updateId, version: updateLabel, model: updateModel } : null,
  };
}

/**
 * One app's process map (#1744): a declared lifecycle of the version the ADDRESSED scope
 * runs, replayed over that scope's outbox for the period asked and the one before it.
 *
 * The declaration comes from the running version's `model.json` — the same read the Model
 * tab makes — and is handed to the replay, so the scope needs no model of its own and the
 * map is always drawn against the machine the running code was built from. `entity` picks
 * one lifecycle; with none named, the first declared one is shown.
 *
 * An app whose deployed code predates the read answers `not-yet-available` rather than an
 * error: the model is there, and the reader's next step is a re-push, not a bug report.
 */
async function appProcessMapIn(ctx: TeamContext, asked: string, periodParam = '7d', entity?: string) {
  if (!isProcessPeriod(periodParam)) throw new HTTPException(400, { message: `unknown period: ${periodParam}` });
  return (await processMapIn(await teamScope(ctx), teamPlane(ctx), asked, periodParam, entity)).answer;
}

/**
 * The process map's read, shared by the map's route and its note's (#1749): the note is
 * written from exactly the replay the map draws, through the same browsable-scope check, so it
 * can say nothing about a scope the map would refuse.
 */
async function processMapIn(
  dash: Pick<ScopeStub, 'invoke'>,
  cp: TenantNarrowedControlPlane,
  requestedScope: string,
  period: ProcessPeriod,
  entityParam: string | undefined,
): Promise<{ answer: ProcessMapAnswer; scope: ScopeId }> {
  const { appRow, scope } = await resolveBrowsableScope(dash, cp, requestedScope);
  const [deployment, runningVersionId] = await Promise.all([verticalDeploymentFromCp(cp, appRow.vertical_slug), cp.runningVersionId(scope)]);
  const { runningId } = versionPair(deployment, runningVersionId);
  const answer = (over: Partial<ProcessMapAnswer>): { answer: ProcessMapAnswer; scope: ScopeId } => ({
    scope,
    answer: {
      versionId: runningId,
      processes: [],
      entity: null,
      lifecycle: null,
      period,
      current: null,
      previous: null,
      unavailable: null,
      ...over,
    },
  });
  if (runningId === null) return answer({ unavailable: 'no-version' });
  const model = await cp.versionModel(appRow.vertical_slug, runningId);
  const processes = declaredProcesses(model);
  const entity = entityParam ?? processes[0]?.entity ?? null;
  const lifecycle = entity === null ? undefined : model?.lifecycles?.[entity];
  if (entity === null || lifecycle === undefined) {
    if (processes.length === 0) return answer({ processes, unavailable: 'no-lifecycles' });
    throw new HTTPException(404, { message: `no declared lifecycle for entity: ${entity}` });
  }
  const windows = processWindows(period, Date.now());
  try {
    const [current, previous] = await Promise.all([
      cp.lifecycleFlow(scope, { entityType: entity, lifecycle, ...windows.current }),
      cp.lifecycleFlow(scope, { entityType: entity, lifecycle, ...windows.previous, stuckLimit: 1 }),
    ]);
    return answer({ processes, entity, lifecycle, current, previous });
  } catch (e) {
    // 404: a control plane or vertical without the route. 502: a vertical script that
    // falls through to its SPA shell for an `/internal/*` path it predates.
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 502)) {
      return answer({ processes, entity, lifecycle, unavailable: 'not-yet-available' });
    }
    throw e;
  }
}

/**
 * What the RUNNING version of an app declares — its schedules and freshness expectations,
 * resolved exactly as the Model tab resolves the version: the bound one, else the prod
 * head. Shared by the schedules panel and the chart overlays so the two agree on which
 * freshness units exist; `freshTypes` is deduped the way the evaluator dedupes, so a
 * per-unit read matches the rows the sweeper wrote.
 */
async function runningDeclarations(
  cp: TenantNarrowedControlPlane,
  scope: ScopeId,
  slug: string,
): Promise<{
  runningId: string | null;
  runningVersion: Deployment['versions'][number] | undefined;
  schedules: NonNullable<DeployManifest['schedules']>;
  freshness: NonNullable<DeployManifest['freshness']>;
  freshTypes: string[];
  swept: boolean;
}> {
  const [deployment, runningVersionId] = await Promise.all([verticalDeploymentFromCp(cp, slug), cp.runningVersionId(scope)]);
  const prod = deployment.channels.find((ch) => ch.channel === 'prod');
  const runningId = runningVersionId ?? prod?.versionId ?? null;
  const runningVersion = runningId ? deployment.versions.find((v) => v.id === runningId) : undefined;
  const declared: Awaited<ReturnType<typeof cp.versionSchedules>> = runningId ? await cp.versionSchedules(slug, runningId) : { schedules: null, freshness: null };
  const schedules = declared.schedules ?? [];
  const freshness = declared.freshness ?? [];
  return { runningId, runningVersion, schedules, freshness, freshTypes: [...new Set(freshness.map((f) => f.eventType))], swept: declared.sweeper !== false };
}

/**
 * Schedule health for one app (#1232): every schedule the RUNNING version declares,
 * joined against the sweep record — last firing, next due, and the verdict. The
 * derivation is pure (`schedules.ts`); this route only composes the reads. The strip
 * reads filter to ok+failed deliberately: a CP-less pass writes a `skipped` row every
 * couple of minutes per schedule, and an unfiltered walk cannot reach last week's real
 * run — while ONE unfiltered `limit: 1` read answers the different question the skips
 * exist for: is the sweep still reaching this scope at all.
 */
async function appSchedulesIn(ctx: TeamContext, appScopeId: string) {
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const cp = teamPlane(ctx);
  const scope = scopeId.parse(appRow.app_scope_id);
  const slug = appRow.vertical_slug;
  const { runningId, runningVersion, schedules, freshness, freshTypes, swept } = await runningDeclarations(cp, scope, slug);
  if (schedules.length === 0 && freshness.length === 0) {
    // A version pushed before the manifest fields, or one declaring neither —
    // the UI hides the panel rather than nagging every app.
    return {
      running: { versionId: runningId, version: runningVersion?.version ?? null },
      schedules: null,
      freshness: null,
      lastSweepAt: null,
    };
  }

  const [lastSweepAt, perUnit] = await Promise.all([
    // Liveness spans every kind the pass writes per scope, never a connector row: a
    // requested poll (#2672) carries the scope and proves nothing about the sweeper.
    lastScopeSweepAt((filter) => cp.listSweepRuns(filter), scope),
    Promise.all([
      ...schedules.flatMap((spec) => {
        const unit = `${scope}:${spec.operation}`;
        return [
          cp.listSweepRuns({ kind: 'schedule', unit, outcome: 'ok', limit: 20 }),
          cp.listSweepRuns({ kind: 'schedule', unit, outcome: 'failed', limit: 20 }),
        ];
      }),
      // Freshness rows are change-gated — no flood, so no outcome filter: the
      // skipped (never-seen) ticks are meaningful here.
      ...freshTypes.map((t) =>
        cp.listSweepRuns({ kind: 'freshness', unit: `${scope}:${t}`, limit: 20 }),
      ),
    ]),
  ]);
  const runsByOperation = new Map<string, SweepRunEntry[]>();
  schedules.forEach((spec, i) => {
    // Merge the two outcome reads newest-first on the ULID id, capped like one read.
    const merged = [...perUnit[i * 2]!, ...perUnit[i * 2 + 1]!]
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, 20);
    runsByOperation.set(spec.operation, merged);
  });
  const runsByEventType = new Map<string, SweepRunEntry[]>();
  freshTypes.forEach((t, i) => {
    runsByEventType.set(t, perUnit[schedules.length * 2 + i]!);
  });

  return {
    running: { versionId: runningId, version: runningVersion?.version ?? null },
    schedules:
      schedules.length > 0
        ? deriveScheduleHealth(schedules, runsByOperation, lastSweepAt, Date.now(), swept)
        : null,
    freshness:
      freshness.length > 0
        ? deriveFreshnessHealth(freshness, runsByEventType, lastSweepAt, Date.now(), swept)
        : null,
    lastSweepAt,
  };
}

/**
 * The peer disclosure for one app (#1706), both directions at once, because a tenant
 * reading this panel is answering one question in two halves:
 *
 * - **What this app reaches** — the peer verticals its RUNNING version declares
 *   (`substrat.calls`), each resolved against what the tenant actually runs and against the
 *   switch in the TARGET's scope, which is the only place that decides anything.
 * - **What reaches this app** — the mirror: which of the tenant's other apps may call into
 *   this scope, and where each stands.
 *
 * Neither half is an error when it is empty, and the first half's `not-installed` is
 * emphatically not one (`src/peers.ts` says why). What IS surfaced as unreadable is a
 * target whose position could not be read — a deployment predating the route (501) or a
 * hosted scope with no delegation (503) — because a tenant told "allowed" believes
 * something nobody checked.
 *
 * One read per distinct target, deduped: a version may declare the same peer twice, and a
 * tenant should not pay for that.
 */
async function appPeersIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const scope = scopeId.parse(appRow.app_scope_id);
  const slug = appRow.vertical_slug;

  // The mirror read first — its failure is this panel's own, not a target's.
  const callers = await cp
    .peerGrants(scope)
    .then((entries) => ({ entries, error: null as string | null }))
    .catch((e: unknown) => ({ entries: null, error: e instanceof Error ? e.message : String(e) }));

  const { runningId } = await runningDeclarations(cp, scope, slug);
  const declared = runningId ? await cp.versionCalls(slug, runningId) : null;
  const bindings = await cp.peerBindings(scope);
  // The tenant's live scopes, read once: a peer name reaches the tenant's pinned
  // `<tenantSlug>/<slug>` install too, which the directory's exact `vertical=` filter does not.
  // The slug is the directory's own, for the tenant this session is in (#2252). Suspended ones
  // are read as well: the home scope among several installs is judged with them, as every call is
  // (#3625), while only an active scope is ever a target or a choice (`isPeerInstanceOf`).
  const [tenantRow, scopes] = declared?.length || bindings.length ? await Promise.all([cp.getTenant(), cp.listLiveScopes()]) : [null, []];
  const tenant = { id: node.tenantId, slug: tenantRow?.slug ?? null };
  // A binding whose install is gone is read too: which app that install ran is what finds its row under the
  // app's other name, and the call it belongs to is refused, not sent to another install.
  const gone = await Promise.all(bindings.filter((b) => !scopes.some((s) => s.id === b.targetScopeId)).map((b) => cp.scopeRecord(b.targetScopeId)));
  const held = heldTargetsOf(declared ?? [], bindings, [...scopes, ...gone.filter((s) => s !== null)], tenant);
  const outgoing = await Promise.all(
    held.map(async ({ vertical, binding }) => {
      const contractBound = (binding?.contracts?.length ?? 0) > 0;
      const choices = peerChoicesOf(scopes, tenant, vertical, contractBound);
      const choice = { vertical, boundScopeId: binding?.targetScopeId ?? null, invalidated: binding?.invalidated ?? false, candidates: choices };
      if (declared !== null && !declared.includes(vertical)) {
        return { call: { state: 'not-declared' as const, vertical }, choice };
      }
      const target = targetScopeOf(scopes, tenant, vertical, binding?.targetScopeId ?? null, binding?.invalidated ?? false, contractBound);
      if (target === null || 'ambiguous' in target) {
        return { call: declaredCallState({ vertical, caller: slug, tenantSlug: tenant.slug, target, entries: [] }), choice };
      }
      if ('boundUnavailable' in target) return { call: declaredCallState({ vertical, caller: slug, tenantSlug: tenant.slug, target, entries: [] }), choice };
      const read = await cp
        .peerGrants(scopeId.parse(target.scopeId))
        .then((entries) => ({ entries, error: null as string | null }))
        .catch((e: unknown) => ({ entries: null, error: e instanceof Error ? e.message : String(e) }));
      return { call: declaredCallState({ vertical, caller: slug, tenantSlug: tenant.slug, target, entries: read.entries, readError: read.error }), choice };
    }),
  );

  return {
    // `null` is a fact: this version predates the declaration and is unenforced, which a
    // reader must be able to tell from a version that declares it calls nothing (`[]`).
    declares: declared,
    calls: outgoing.map((row) => row.call),
    bindingChoices: outgoing.map((row) => row.choice),
    callers: callers.entries,
    callersError: callers.error,
  };
}

/**
 * Move one peer's switch on this app's scope (#1706) — the tenant's own lever over which of
 * its other apps may call in here. The control plane admits a tenant credential on this
 * route and confines it to that tenant. The dashboard checks app-management permission
 * in the path team's scope before the control-plane write.
 */
async function switchAppPeerIn(ctx: TeamContext, appScopeId: string, body: { vertical: string; to: 'on' | 'off'; reason: string }) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  await assertMayManageApps(host, node);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cp.switchPeer(scopeId.parse(appRow.app_scope_id), body.vertical, body.to, body.reason);
}

/** One tenant admin's explicit target choice for this calling app. */
async function setAppPeerBindingIn(ctx: TeamContext, appScopeId: string, vertical: string, targetScopeId: string | null) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  await assertMayManageApps(host, node);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cp.setPeerBinding(scopeId.parse(appRow.app_scope_id), vertical, targetScopeId === null ? null : scopeId.parse(targetScopeId));
}

/**
 * Where this app's cross-vertical edges stand (#1705 PR 3): the edges INTO it (it imports) and OUT
 * of it (another app imports what it exports), read live by the control plane. A failed read is
 * the panel's error to show, never an empty list: "no edges" and "could not be read" differ, and
 * only one of them is safe to show a tenant as fine.
 */
async function appEdgesIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  // Focused on this app, so the plane asks nothing about the tenant's other edges. Filtered again
  // here all the same: the panel must never show another app's edge as this one's.
  const report = await controlPlaneFor(c.env, node.tenantId, node.principal).crossVerticalEdges(scopeId.parse(appRow.app_scope_id));
  const mine = (e: EdgeHealth): boolean =>
    e.consumer.scopeId === appRow.app_scope_id || e.producer.scopeId === appRow.app_scope_id;
  return { ...report, edges: report.edges.filter(mine) };
}

/**
 * The replay lever on this app (#1705 PR 3): replay or skip the edge INTO it from another of the
 * tenant's apps. Held to who may manage apps, like the peer switch. The control plane confines
 * the tenant credential and refuses a move without its acknowledgement. The dashboard checks
 * the path team's app-management permission before the control-plane write.
 */
async function moveAppEdgeIn(ctx: TeamContext, appScopeId: string, raw: unknown) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  await assertMayManageApps(host, node);
  const refused = importCursorAcknowledgementMissing(raw);
  if (refused) throw new HTTPException(400, { message: refused });
  const move = importCursorMove.parse(raw);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cp.moveImportCursor(scopeId.parse(appRow.app_scope_id), move);
}

/** The Data tab's scope switcher: only active or provisioning scopes of this team's app. */
async function appScopesIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const scopes = await cp.listScopes(appRow.vertical_slug);
  return (scopes ?? [])
    .filter((s) => s.status === 'active' || s.status === 'provisioning')
    .map((s) => ({ scopeId: s.id, name: s.name, status: s.status, isDefault: s.id === appRow.app_scope_id }));
}

/** The rollup's window: "lately", the same 24 hours the account page's strips read. */
const FLEET_HEALTH_WINDOW_MS = 24 * 3_600_000;

/**
 * Rows one of the rollup's reads will fetch before it calls itself a window.
 *
 * Deliberately a cap and not an unbounded walk: this runs inside a page paint, and a
 * tenant-wide record has no ceiling a request may assume. The honesty is in reporting
 * the truncation (`ListRead.complete`) rather than in pretending it cannot happen —
 * 400 rows is two capped pages, and what lies past them degrades one verdict instead
 * of blanking the panel.
 */
const FLEET_HEALTH_ROW_MAX = 400;

/**
 * The fleet rollup (#1238): one health verdict per app, worst first — "is this
 * group healthy" answered before any drill-down, which is the question a
 * multi-client operator opens the dashboard to ask.
 *
 * Composition, not new observation: failures come from the ops-failure record and
 * sweep/freshness verdicts from the sweep record, read for the TENANT — a fixed
 * number of reads, grouped per scope here rather than fetched per app, which is the
 * shape the account integrations page already uses because N apps must not mean 2N
 * reads.
 *
 * A read that fails answers `unknown` for every app rather than a cheerful `ok`, and
 * so does a read that stopped at its cap: each read reports whether it reached the
 * end of the window, and a verdict is only as strong as the read behind it.
 */
// Deliberately NOT `/apps/health`: no bare `/apps/{scopeId}` route exists today, but
// adding one later would silently capture `health` as a scope id.
async function fleetHealthIn({ c, host, node }: TeamContext) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  // The verdict carries the app's own name and vertical: the operator this view is
  // for runs one vertical for thirty clients, and a scope id does not tell them whose
  // app is broken.
  const named = apps.map((a) => ({ scopeId: a.app_scope_id, name: a.name, vertical: a.vertical_slug }));
  if (named.length === 0) return { rows: [] };

  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const since = new Date(Date.now() - FLEET_HEALTH_WINDOW_MS).toISOString();
  // THREE narrowed reads, not one broad one — still O(1) in apps, and each bounded
  // read reports whether it reached the end of the record (`ListRead.complete`).
  //
  // The failure questions get their OWN reads, narrowed to what a failure is, because
  // they must survive a busy fleet: the all-sweeps read below is the one that
  // truncates first (every pass of every unit lands in it), and if "is anything
  // broken" rode on that read, a chatty tenant would lose the answer it most needs.
  // Failures are rare by construction, so these two reach the end of the window even
  // when the third does not.
  //
  // The third answers only "has anything checked this app at all" — the `silent`
  // verdict — and a truncated one costs exactly that verdict and nothing else.
  //
  // Beside them, what each app's running version DECLARES for the sweeper: an app
  // that declares nothing is never swept by design, and its silence is not a
  // finding. Resolved per distinct vertical and version, not per app.
  //
  // And which of them are plugins, with the app each is bound to: the list shows a plugin under its
  // host (D-84). A read that fails leaves every app a row of its own.
  const [failures, failedSweeps, sweeps, sweepable, hosts] = await Promise.all([
    cp.readOpsFailures({ since, limit: FLEET_HEALTH_ROW_MAX }),
    cp.readSweepRuns({ since, outcome: 'failed', limit: FLEET_HEALTH_ROW_MAX }),
    cp.readSweepRuns({ since, limit: FLEET_HEALTH_ROW_MAX }),
    resolveSweepable(cp, named),
    cp.pluginHosts().catch(() => new Map<string, string>()),
  ]);
  const setups = await signInSetupsFor(host, cp, dash, apps).catch(() => new Map<string, UnmetSetup>());
  const fleet = named.map((a) => ({ ...a, sweepable: sweepable.get(a.scopeId) ?? null, setup: setups.get(a.scopeId) ?? null, hostScopeId: hosts.get(a.scopeId) ?? null }));

  // The failed rows come from the narrow read; the broad read contributes its clean
  // firings — `lastSweepAt`, and the later `ok` that marks a failed unit recovered —
  // so a row appearing in both is not double-counted as a failure. Both arrive
  // newest-first, so a truncated broad read drops the OLDEST clean runs, never the
  // recovery that follows a failure.
  const merged = [...failedSweeps.entries, ...sweeps.entries.filter((s) => s.outcome !== 'failed')];

  // A truncated broad read cannot say whether an app absent from it was ever swept.
  // One read narrowed to that scope can — the same `limit: 1` liveness probe the
  // per-app schedules view uses — so the apps it missed get one each, bounded, and
  // only when the cap was actually hit. Its newest row of any outcome is the
  // liveness answer — and it is kept whatever the outcome: it can only be `failed`
  // when the failed-sweep read above was itself truncated, in which case it is a
  // confirmed failure that read missed, and dropping it would leave the app
  // `unknown` through the gap. It cannot double-count one: the follow-up runs only
  // for scopes absent from `merged`.
  const followUp = sweeps.complete
    ? { sweeps: [], confirmed: new Set<string>() }
    : await followUpUnsweptApps({
        apps: fleet,
        // Connector rows carry no scope, by contract — they mark nothing as seen.
        seen: new Set(merged.flatMap((s) => (s.scopeId ? [s.scopeId as string] : []))),
        read: (scope) => cp.readSweepRuns({ since, scopeId: scope, limit: 1 }),
      });

  return {
    rows: deriveFleetHealth({
      apps: fleet,
      failures: failures.entries,
      sweeps: [...merged, ...followUp.sweeps],
      // A read that did not happen is not an empty window: every app reads `unknown`
      // rather than a cheerful `ok`.
      available: !failures.failed && !failedSweeps.failed && !sweeps.failed,
      coverage: {
        failures: failures.complete && failedSweeps.complete,
        sweeps: sweeps.complete,
        sweepsConfirmed: followUp.confirmed,
      },
    }),
  };
}

/**
 * The apps that cannot sign anyone in (#3462), judged from what this dashboard delivered to
 * each: its Settings → Identity choice and its Environment values, read against the vertical's
 * declared settings by `signInSetupOf`, the rule the running app's provider selection follows.
 * An app installed this way and never given an issuer serves its pages and fails every
 * sign-in, and nothing else on the page says so.
 *
 * Only active apps of a vertical that declares `AUTH_PROVIDER` are read, two in-scope reads
 * each; the declared settings are resolved once per vertical, by the Env tab's lookup ladder.
 * That ladder reads the vertical's LATEST registration, not the app's running version: no
 * plane route answers a version's `envSpec` yet. An app pinned to an older version is judged
 * by the newer declaration, as its Env tab already is; a version-scoped read would fix both.
 * An issuer the running app would refuse is judged by the app's own rule (`issuerRefusal`), so
 * an `OIDC_ISSUER` typed as plain http reads as unmet, as the app's 503 does.
 * A read that fails judges nothing for that app: an unmet setting is a claim, never a guess.
 */
async function signInSetupsFor(
  host: ReturnType<typeof hostFor>,
  cp: TenantNarrowedControlPlane,
  dash: Awaited<ReturnType<ScopeHost['getScope']>>,
  apps: ReadonlyArray<{ app_scope_id: string; vertical_slug: string; status: string }>,
): Promise<Map<string, UnmetSetup>> {
  const active = apps.filter((a) => a.status === 'active' && a.vertical_slug !== 'auth-server');
  if (active.length === 0) return new Map();
  const registered = await readCatalog(host.admin, STAFF);
  let remote: Awaited<ReturnType<TenantNarrowedControlPlane['listCatalog']>> | null | undefined;
  const specs = new Map<string, EnvVarSpec[]>();
  for (const slug of new Set(active.map((a) => a.vertical_slug))) {
    let spec = (registered.find((v) => v.slug === slug)?.envSpec ?? CATALOG[slug]?.envSpec) as EnvVarSpec[] | undefined;
    if (!spec) {
      // A failed catalog read leaves only the verticals that needed it unjudged.
      remote ??= await cp.listCatalog().catch(() => null);
      if (!remote) continue;
      const row = remote.find((v) => v.slug === slug);
      // The platform gave a plugin built for a scope its sign-in (D-94), which is stored nowhere here,
      // so reading it as unmet would be wrong.
      if (row?.builtForScope) continue;
      spec = (row?.envSpec as EnvVarSpec[] | undefined) ?? [];
    }
    specs.set(slug, spec);
  }
  const out = new Map<string, UnmetSetup>();
  await Promise.all(
    active.map(async (a) => {
      const envSpec = specs.get(a.vertical_slug) ?? [];
      if (!envSpec.some((s) => s.key === SIGN_IN_PROVIDER_SETTING)) return;
      try {
        const [auth, values] = await Promise.all([
          dash.invoke('dashboard/get-app-auth', { appScopeId: a.app_scope_id }) as Promise<{ issuer: string; clientId: string } | null>,
          walkAll(dash, 'dashboard/list-app-env', { appScopeId: a.app_scope_id }) as Promise<Array<{ key: string; value: string | null; hasValue: boolean }>>,
        ]);
        // A secret setting's value is never read back; its presence is what counts.
        const delivered = Object.fromEntries(values.flatMap((v) => (v.value ? [[v.key, v.value]] : v.hasValue ? [[v.key, SECRET_SETTING_PRESENT]] : [])));
        const judged = signInSetupOf({ envSpec, delivered, identity: auth, issuerRefusal });
        if (judged.state === 'unconfigured') out.set(a.app_scope_id, { setting: 'sign-in', reason: judged.reason, remedy: judged.remedy });
      } catch {
        // Unread is not unmet.
      }
    }),
  );
  return out;
}

/**
 * Field coverage (#1321): which of the running version's declared fields is any
 * operation even capable of returning, and which are also erasable — a retention
 * argument rather than mere cleanup.
 *
 * Both halves ride one read: `model` names every declared field, `outputSurface`
 * names every field an operation declares it returns, and they are stored side by
 * side on the retained manifest. A version pushed before the surface existed
 * answers `available: false` — never an empty surface, which would report the
 * app's entire schema as dead.
 */
/**
 * How many distinct event types the flow join asks the facet for — the kernel's own
 * ceiling (`timeline.ts` clamps to 200), because a type missing only because its
 * bucket fell off the tail would read as "never emitted".
 *
 * Asking for more would not help: the clamp would cut it back silently. So the join
 * also carries the facet's `truncated` flag, and withholds the event findings when it
 * is set rather than reporting ones it cannot stand behind.
 */
const FLOW_TYPE_LIMIT = 200;

/**
 * How long a declared event type may go unseen before the flow read calls it stale.
 *
 * Thirty days is the number #1234 names, and it is a threshold rather than a
 * measurement — which is why it lives here as a constant a reader can find, instead
 * of being spelled into the copy at each site.
 */
const FLOW_STALE_DAYS = 30;

/**
 * The newest run through each connection inside the window (#1234), read one
 * connection at a time so the answer is per connection rather than a window over the
 * tenant's whole connector record.
 *
 * Two `limit: 1` reads per connection, its newest `ok` and its newest `failed`, and the
 * derivation keeps the newer. Not one unfiltered read: the newest row can be `skipped`
 * (no sweeper registered), which went through nothing, and the `outcome` filter is a
 * single value. A read that fails — a plane predating the route, a transport error —
 * puts the connection in `unread`, where the derivation refuses to call it idle: a
 * missing row is only a fact when the read that would have found it succeeded.
 */
async function readConnectionSightings(
  cp: { readSweepRuns: (filter: SweepRunRead) => Promise<ListRead<SweepRunEntry>> },
  connectionIds: readonly string[],
  since: string,
): Promise<{ sightings: SweepSighting[]; unread: Set<string> }> {
  const sightings: SweepSighting[] = [];
  const unread = new Set<string>();
  await Promise.all(
    connectionIds.map(async (connectionId) => {
      const reads = await Promise.all(
        (['ok', 'failed'] as const).map((outcome) =>
          cp.readSweepRuns({ kind: 'connector', connectionId, outcome, since, limit: 1 }),
        ),
      );
      if (reads.some((r) => r.failed)) {
        unread.add(connectionId);
        return;
      }
      for (const r of reads) {
        for (const e of r.entries) sightings.push({ connectionId, at: e.at, outcome: e.outcome });
      }
    }),
  );
  return { sightings, unread };
}

/**
 * Declared-vs-observed findings (#1234): what this app says it emits, consumes and
 * requires, joined against what its scope has actually carried.
 *
 * The declared half rides the retained manifest; the observed half is the same
 * outbox facet the event explorer runs (#1239), grouped by `type` with the bucket
 * cap raised so the join sees every type rather than the largest few — a type
 * missing only because it fell off the tail would read as a finding.
 */
async function appFlowIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;

  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const scope = scopeId.parse(appRow.app_scope_id);
  const slug = appRow.vertical_slug;
  const [deployment, runningVersionId, offered] = await Promise.all([
    verticalDeploymentFromCp(cp, slug),
    cp.runningVersionId(scope),
    providerSpecsBySlug(host, c.env, node.tenantId, [slug]),
  ]);
  const { runningId } = versionPair(deployment, runningVersionId);
  // A vertical-defined connector is required by being declared (vertical-connectors.md §7.2), so
  // it joins both the known providers and the version's `requires`. Read off the registry record
  // — the latest push — as the Integrations tab reads it, not off the running version.
  const declaredConnectors = (offered.get(slug) ?? []).map((s) => s.provider).filter(isVerticalConnectorProvider);
  const knownProviders = [...Object.keys(PROVIDERS), ...declaredConnectors];
  if (runningId === null) {
    return ({
      findings: deriveFlowFindings({
        declaredEvents: null,
        requires: [],
        knownProviders,
        observed: [],
        now: new Date().toISOString(),
        staleAfterDays: FLOW_STALE_DAYS,
        observedComplete: true,
        declaredComplete: true,
        connections: [],
      }),
      connectionSweep: deriveConnectionSweep({ connections: [], sightings: [], now: new Date().toISOString() }),
      operations: deriveOperationHealth({
        observed: [],
        observedComplete: true,
        denials: { buckets: [], held: 0, windowOldestAt: null },
      }),
      graph: deriveFlowGraph({
        declaredEvents: null,
        schedules: [],
        requires: [],
        knownProviders,
        connections: [],
        outbound: [],
        observed: [],
        observedComplete: true,
        now: new Date().toISOString(),
        staleAfterDays: FLOW_STALE_DAYS,
        declaredComplete: true,
      }),
    });
  }
  // Revoked ones included deliberately: a revoked connection is a DIFFERENT finding
  // from none at all, and the default filter would hide it behind the wrong one. Read
  // first, because the sweep reads below are one per connection.
  const connectionRows = await cp.listConnections({ vertical: slug, includeRevoked: true });
  // ONE instant for every projection. Reading the clock twice would let the map and
  // the list land on opposite sides of the staleness cutoff for the same event, and
  // the connection window on the wrong side of a run.
  const now = new Date().toISOString();
  const [flow, facets, byOperation, denials, sweeps] = await Promise.all([
    cp.versionFlow(slug, runningId),
    cp.facetEvents(scope, { groupBy: 'type', limit: FLOW_TYPE_LIMIT }),
    // #1234's overlay: the same outbox, grouped by the operation that emitted each
    // event. The one per-operation fact the platform actually records — nothing emits
    // a span for an operation, so there is no timing to be had (see #1237).
    cp.facetEvents(scope, { groupBy: 'operation', limit: FLOW_TYPE_LIMIT }),
    // The refusal half: the log's own per-operation aggregate (#1456), one bucket per
    // operation at the route's ceiling, with the facts about the whole log — how much
    // it holds, how far back it reaches — in the same answer, so the buckets are never
    // reported without what says what they cover. A failed read is passed on as null —
    // an unread log must stay distinguishable from an empty one, or a retrieval failure
    // renders as a clean bill. So is an answer in the OTHER grouping: the route lives
    // inside the vertical's deploy, and one pushed before it learned `groupBy` answers
    // K-35's (actor, permission) buckets instead, from which no per-operation count can
    // honestly be made. That reads as "could not be read" until the vertical is re-pushed,
    // which is the truth of it.
    cp.summarizeDenials(scope, { groupBy: 'operation', limit: DENIAL_LIMIT_MAX })
      .then((summary) =>
        summary.groupBy === 'operation'
          ? {
              buckets: summary.buckets.map((b) => ({ operation: b.operation, count: b.count })),
              held: summary.total,
              windowOldestAt: summary.windowOldestAt,
            }
          : null,
      )
      .catch(() => null),
    // #1234's last finding: has a bound connection actually been USED? Two `limit: 1`
    // reads per connection — its newest `ok` and its newest `failed` run inside the
    // window — rather than one tenant-wide read: that read is capped, fills with other
    // verticals' rows and a busy connection's own, and answers "nothing" for whatever
    // fell past the cap, which the derivation would then call idle. A `skipped` run is
    // not asked for: it went through nothing. A read that fails leaves its connection
    // `unknown` — absence is only evidence when the record was actually read.
    readConnectionSightings(cp, connectionRows.map((conn) => conn.id), sweepWindowCutoff(now)),
  ]);
  // A null bucket cannot happen grouping by `type` (the envelope always has one), and
  // is dropped rather than joined against a declared type named "null".
  const observed = facets.buckets
    .filter((b): b is { value: string; count: number; lastSeen: string | null } => b.value !== null)
    .map((b) => ({ type: b.value, count: b.count, lastSeen: b.lastSeen }));
  const connections = connectionRows.map((conn) => ({ provider: conn.provider, status: conn.status }));
  const observedComplete = !facets.truncated;
  // One read, two projections of it: the findings list and the graph answer the same
  // question at different resolutions, and paying for the facet twice to serve them
  // separately would also let the two disagree about what was observed.
  // Derived ONCE and handed to both projections: the card below the map and the
  // connection nodes on it must not be able to disagree about whether something has
  // been used, which two calls with two clocks could manage.
  const connectionSweep = deriveConnectionSweep({
    connections: connectionRows.map((conn) => ({
      connectionId: conn.id,
      provider: conn.provider,
      label: conn.label,
      status: conn.status,
    })),
    sightings: sweeps.sightings,
    now,
    unread: sweeps.unread,
  });
  return ({
    findings: deriveFlowFindings({
      declaredEvents: flow.declaredEvents,
      requires: [...flow.requires, ...declaredConnectors],
      knownProviders,
      observed,
      now,
      staleAfterDays: FLOW_STALE_DAYS,
      observedComplete,
      declaredComplete: !flow.declaredEventsTruncated,
      connections,
    }),
    connectionSweep,
    operations: deriveOperationHealth({
      // A null bucket cannot happen grouping by `type`, but it CAN here: a consumer
      // emit records no operation at all. Dropped rather than shown as an operation
      // named "null" — it is a fact about consumers, which the map already draws.
      observed: byOperation.buckets
        .filter((b): b is { value: string; count: number; lastSeen: string | null } => b.value !== null)
        .map((b) => ({ operation: b.value, count: b.count, lastSeen: b.lastSeen })),
      observedComplete: !byOperation.truncated,
      denials,
    }),
    graph: deriveFlowGraph({
      // #1234 asks for sweep state ON the connection edges, not only beside them.
      connectionUse: connectionSweep.rows.map((r) => ({
        provider: r.provider,
        usable: r.status === 'active',
        lastSweptAt: r.lastSweptAt,
        idle: r.idle,
        unknown: r.unknown,
      })),
      sweepWindowDays: connectionSweep.windowDays,
      declaredEvents: flow.declaredEvents,
      schedules: flow.schedules,
      requires: [...flow.requires, ...declaredConnectors],
      knownProviders,
      connections,
      outbound: flow.outbound,
      observed,
      observedComplete,
      // The same flag the findings carry. The map drops NODES under a truncated
      // declaration, and a missing node leaves nothing behind to notice — so a header
      // reading "what this app declares" has to be qualified rather than trusted.
      declaredComplete: !flow.declaredEventsTruncated,
      now,
      staleAfterDays: FLOW_STALE_DAYS,
    }),
  });
}

async function appFieldCoverageIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;

  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const scope = scopeId.parse(appRow.app_scope_id);
  const slug = appRow.vertical_slug;
  const [deployment, runningVersionId] = await Promise.all([
    verticalDeploymentFromCp(cp, slug),
    cp.runningVersionId(scope),
  ]);
  const { runningId } = versionPair(deployment, runningVersionId);
  if (runningId === null) {
    return (deriveFieldCoverage({ model: null, outputSurface: null }));
  }
  const { model, outputSurface } = await cp.versionModelSurface(slug, runningId);
  return (deriveFieldCoverage({ model, outputSurface }));
}

async function appFieldReadsIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;

  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const hours = chartHours(c.req.query('hours'));
  const [deployment, runningVersionId] = await Promise.all([
    verticalDeploymentFromCp(cp, appRow.vertical_slug), cp.runningVersionId(scopeId.parse(appRow.app_scope_id)),
  ]);
  const { runningId } = versionPair(deployment, runningVersionId);
  if (!runningId) return fieldReadsView.parse({ available: false, source: 'vertical-asserted', groups: [] });
  try {
    const read = await cpObservability(() => cp.tenantFieldCoverage(appRow.app_scope_id, runningId, hours));
    return fieldReadsView.parse({ available: true, ...read as object });
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 501)) {
      return fieldReadsView.parse({ available: false, source: 'vertical-asserted', groups: [] });
    }
    throw e;
  }
}

/** Look up an app only in the team named by the request path. */
async function teamAppTarget({ host, node }: TeamContext, appScopeId: string) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  return { dash, appRow };
}

/** Move to prod, optionally snapshotting before a migration-crossing rebind. */
async function updateInstalledAppIn(ctx: TeamContext, appScopeId: string, body: { snapshot?: boolean; acknowledge?: BindAcknowledgement }) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  return updateApp(host, {
    node, appScopeId: scopeId.parse(appRow.app_scope_id), verticalSlug: appRow.vertical_slug,
    snapshot: body.snapshot, acknowledge: body.acknowledge, ...ownBaseDomain(c.env),
    controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
  });
}

/**
 * K-65 (#3539 part 3): what this app is told about its vertical's releases. A read of the plane's,
 * which derives it on each call; a plane that predates it answers no notice.
 */
async function appReleaseNoticeIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const notice = await controlPlaneFor(c.env, node.tenantId, node.principal).releaseNotice(scopeId.parse(appRow.app_scope_id));
  return {
    running: notice?.running ?? null, update: notice?.update ?? null, newerMajor: notice?.newerMajor ?? null,
    retirement: notice?.retirement ?? null,
  };
}

/**
 * D-84 (#3614, plugin-listing.md §6): the plane's install review of the newer major this app may move
 * to, and the notice it was read for. Only a review of exactly the version the notice offers; any
 * other, an unreadable one or none is null, which is "nothing to show or to move on", never a review
 * of another version.
 */
async function moveReviewRead(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const notice = await cp.releaseNotice(scopeId.parse(appRow.app_scope_id));
  if (!notice?.newerMajor || !notice.vertical) return null;
  // installReview answers null for the expected codeless 404/409; a transport error or a 5xx is an outage, not "no review".
  const review = await cp.installReview(notice.vertical);
  return review && review.version.versionId === notice.newerMajor.versionId ? review : null;
}

/** A registry row or declaration as one line of its own words, whole: what is bound is what is shown. */
const lineOf = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v));

/** A contract's members by name, so a member added under an existing contract shows. */
const contractLine = (name: string, members: unknown): string => {
  const m = (members ?? {}) as Record<string, unknown>;
  const parts = ['operations', 'events', 'entities']
    .map((kind) => [kind, Object.keys((m[kind] ?? {}) as object).sort()] as const)
    .filter(([, names]) => names.length > 0)
    .map(([kind, names]) => `${kind} ${names.join(', ')}`);
  return parts.length ? `${name}: ${parts.join('; ')}` : name;
};

/** A connector declaration as one line a person can read: who it is, what it asks for, what it may do. */
const connectorLine = (c: unknown): string => {
  const k = (c ?? {}) as { provider?: string; label?: string; fields?: { label?: string; key?: string; secret?: boolean }[]; grants?: unknown[]; events?: unknown[]; sweeps?: boolean; binds?: boolean; dispatches?: boolean };
  if (typeof k.provider !== 'string') return lineOf(c);
  const asks = (k.fields ?? []).map((f) => `${f.label ?? f.key}${f.secret ? ' (secret)' : ''}`).join(', ');
  const does = [
    k.grants?.length ? `${k.grants.length} standing grant${k.grants.length === 1 ? '' : 's'}` : '',
    k.events?.length ? `${k.events.length} event${k.events.length === 1 ? '' : 's'}` : '',
    k.sweeps ? 'sweeps' : '', k.binds ? 'binds' : '', k.dispatches ? 'dispatches' : '',
  ].filter(Boolean).join(', ');
  return `${k.label ?? k.provider} (${k.provider})${asks ? ` — asks for ${asks}` : ''}${does ? ` — ${does}` : ''}`;
};

/** A connector declaration as the review's screen words it, with its whole declaration line beside. */
const connectorView = (c: NonNullable<InstallReview['connectors']>[number]) => {
  const declared = { ...c, fields: c.fields ?? [] };
  return {
    name: reviewLine(c.label ?? c.provider),
    description: reviewLine(c.description ?? ''),
    asks: declared.fields.map((f) => reviewLine(f.label ?? f.key)),
    readable: credentialsTheAppSees(declared).map((f) => reviewLine(f.label ?? f.key)),
    typedHost: typedHostFieldOf(declared) !== undefined,
    detail: connectorLine(c),
  };
};

/** A plane's review as the install form and the move dialog draw it: every fact it has, in lines (#3614). */
function reviewView(review: InstallReview) {
  const allows = new Map<string, string>((review.permissions?.permissions ?? []).map((p) => [p.key, p.description]));
  const registryRows = (review.permissions ?? {}) as Record<string, unknown>;
  const registry = Object.entries(registryRows)
    // The permission half is `permissionsMd`; each other declaration is a line per row.
    .filter(([name, rows]) => !['permissions', 'roles', 'entityGrants'].includes(name) && Array.isArray(rows) && rows.length > 0)
    .map(([name, rows]) => ({ name, rows: (rows as unknown[]).map(lineOf) }));
  const contracts = Object.entries(review.contracts ?? {}).map(([name, value]) => ({
    name,
    rows: name === 'plugin' ? ['a plugin: installed under a host it binds to'] : Object.entries((value ?? {}) as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([contract, members]) => contractLine(contract, members)),
  }));
  return {
    versionId: review.version.versionId,
    version: review.version.version,
    major: review.version.major,
    digest: review.review.digest,
    permissionsMd: review.permissions ? permissionsMdOfRegistry(review.permissions) : null,
    registry,
    ownerGrants: (review.ownerGrants ?? []).map((key) => ({ key, description: allows.has(key) ? reviewLine(allows.get(key)!) : null })),
    outbound: [...(review.outbound ?? [])],
    connectors: (review.connectors ?? []).map(connectorView),
    publicReadMaxBytes: review.publicRead?.maxBytes ?? null,
    apps: review.apps.named.map((n) => ({ app: n.app, people: n.via.includes('people') })),
    dependencies: (review.dependencies ?? []).map(lineOf),
    contracts,
    // null is "not available", never "none" (InstallReviewFacts).
    migrations: review.migrations === null || review.migrations === undefined ? null : review.migrations.length,
    unreadable: [...review.unreadable],
  };
}

async function appMoveReviewIn(ctx: TeamContext, appScopeId: string) {
  const review = await moveReviewRead(ctx, appScopeId);
  return { review: review ? reviewView(review) : null };
}

/**
 * D-84 (#3614, plugin-listing.md §5): the review of the version a new install of `verticalSlug` would
 * bind, for the install form. The plane decides whether the team may read the app. Null when nothing
 * serves yet or the plane predates the read; an app the team may not read, or an outage, is thrown.
 */
async function installReviewIn({ c, node }: TeamContext, verticalSlug: string) {
  const review = await controlPlaneFor(c.env, node.tenantId, node.principal).installReview(verticalSlug);
  return { review: review ? reviewView(review) : null };
}

/**
 * K-65 (#3539 part 3): move one app from an earlier major of its vertical onto the newest one, the
 * team's own choice, after the same app-management check as Update. The plane copies the data,
 * keeps a snapshot on the earlier major and flips the route last; any refusal leaves the app where
 * it was. Recorded in the team's own activity once it has moved, as an Update is.
 */
async function moveInstalledAppMajorIn(ctx: TeamContext, appScopeId: string, body: { major: number; acknowledge?: BindAcknowledgement; review: { versionId: string; digest: string } }) {
  const { c, node } = ctx;
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  await dash.invoke('dashboard/authorize-scope-change', {});
  const target = scopeId.parse(appRow.app_scope_id);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const notice = await cp.releaseNotice(target);
  // D-84 (#3614): a move binds the version whose review the team was shown. The route needs that
  // review; it is read again here, and a move whose review is not the one the plane holds now (a
  // release published since, or no review to read) is refused, and the control plane judges the same
  // on its own rows. The dialog reads the review again and shows what changed.
  const reviewNow = await moveReviewRead(ctx, appScopeId);
  if (!reviewNow) {
    throw new HTTPException(409, { message: 'the install review of the newer major cannot be read, so the move is not made: nothing was moved' });
  }
  if (reviewNow.review.versionId !== body.review.versionId || reviewNow.review.digest !== body.review.digest) {
    throw new HTTPException(409, { message: 'a newer version was published since the review was read: review it again before moving. Nothing was moved' });
  }
  // #1756: asked before anything moves, so a refused move is answered with the apps it would break.
  if (!body.acknowledge?.exportBreak && notice?.newerMajor) {
    const breaks = await cp.bindingImpact(target, notice.newerMajor.versionId);
    if (breaks.length > 0) throw new ExportBreakRefused(breaks);
  }
  let moved: Awaited<ReturnType<typeof cp.adoptMajor>>;
  try {
    moved = await cp.adoptMajor(target, body.major, { acknowledge: body.acknowledge, review: body.review });
  } catch (e) {
    // Status 0 is an unreachable plane: rethrown as it is, for onError's 502 problem. HTTPException(0) builds no Response.
    if (e instanceof ControlPlaneError) throw e.status >= 400 ? new HTTPException(e.status as ContentfulStatusCode, { message: e.message }) : e;
    throw e;
  }
  if (!moved.alreadyOnMajor) {
    await dash.invoke('dashboard/update-app', {
      appScopeId: target,
      detail: `${notice?.running?.version ?? `major ${notice?.running?.major ?? '?'}`} → ${notice?.newerMajor?.version ?? `major ${moved.major}`} ` +
        `(moved to major ${moved.major}; a snapshot of the data before the move is kept${body.acknowledge?.exportBreak ? '; export break acknowledged' : ''})`,
    });
  }
  return {
    major: moved.major,
    version: notice?.newerMajor?.version ?? null,
    snapshot: moved.snapshot ?? null,
    alreadyOnMajor: moved.alreadyOnMajor === true,
  };
}

/** Pin one app to an admitted version, after the path team's app-management check. */
async function bindInstalledAppIn(ctx: TeamContext, appScopeId: string, body: { versionId: string; snapshot?: boolean; acknowledge?: BindAcknowledgement }) {
  const { c, node } = ctx;
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  // Check the same app-management permission as Update before asking the plane anything.
  await dash.invoke('dashboard/authorize-scope-change', {});
  const target = scopeId.parse(appRow.app_scope_id);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  if (!body.acknowledge?.exportBreak) {
    const breaks = await cp.bindingImpact(target, body.versionId);
    if (breaks.length > 0) throw new ExportBreakRefused(breaks);
  }
  try {
    await cp.bindScopeVersion(target, body.versionId, { snapshot: body.snapshot, acknowledge: body.acknowledge });
    return { bound: true as const };
  } catch (e) {
    // Status 0 is an unreachable plane: rethrown as it is, for onError's 502 problem. HTTPException(0) builds no Response.
    if (e instanceof ControlPlaneError) throw e.status >= 400 ? new HTTPException(e.status as ContentfulStatusCode, { message: e.message }) : e;
    throw new HTTPException(409, { message: e instanceof Error ? e.message : 'could not bind version' });
  }
}

/** Compare running and prod using version-stamped traffic; unavailable stays unknown. */
async function appReleaseComparisonIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const slug = appRow.vertical_slug;
  // A vertical owned by another team has no visible metrics. Resolve ownership explicitly:
  // an empty metrics list could also mean zero traffic.
  const [deployment, runningVersionId, mine] = await Promise.all([
    verticalDeploymentFromCp(cp, slug), cp.runningVersionId(scopeId.parse(appRow.app_scope_id)), cp.listVerticals(),
  ]);
  const owned = mine.some((v) => v.slug === slug);
  const metrics = owned ? await cp.observabilityMetrics(24, slug).catch(() => null) : null;
  return deriveReleaseComparison(versionPair(deployment, runningVersionId), metrics, { owned });
}

/** Applied schema history is one app's history, not a fleet traffic marker. */
async function appMigrationsIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const migrations = await controlPlaneFor(c.env, node.tenantId, node.principal)
    .appliedMigrations(scopeId.parse(appRow.app_scope_id));
  // Empty is a valid history; unavailable is a fact about the read.
  return { available: migrations !== null, migrations: migrations ?? [] };
}

async function appBookmarksIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  return controlPlaneFor(c.env, node.tenantId, node.principal)
    .migrationBookmarks(scopeId.parse(appRow.app_scope_id));
}

/** Rewind schema and data to a fresh bookmark; the plane enforces the age limit. */
async function rewindAppIn(ctx: TeamContext, appScopeId: string, bookmark: string) {
  const { c, node } = ctx;
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  await dash.invoke('dashboard/authorize-rewind', {});
  return controlPlaneFor(c.env, node.tenantId, node.principal)
    .rewindScope(scopeId.parse(appRow.app_scope_id), bookmark);
}

/** The connected export is masked by the plane after the dashboard-scope gate. */
async function exportInstalledAppIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  return exportAppData(host, {
    node, appScopeId: scopeId.parse(appRow.app_scope_id),
    controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
  });
}

/**
 * One person's data from one app (D-74): the owner/admin key first, then the plane, which reads,
 * masks the other people in it and records the request under the signed-in member's name.
 */
async function subjectAccessIn(ctx: TeamContext, appScopeId: string, subjectId: string, body: SubjectAccessBody) {
  const { c, node } = ctx;
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  await dash.invoke('dashboard/authorize-subject-access', {});
  return controlPlaneFor(c.env, node.tenantId, node.principal)
    .subjectAccess(scopeId.parse(appRow.app_scope_id), subjectId, body);
}

/** The helper checks restore permission before its safety copy and data replacement. */
async function restoreInstalledAppIn(ctx: TeamContext, appScopeId: string, tables: ScopeDumpTable[], stores: ScopeStoreDump[], sourceScopeId: unknown, masked: unknown) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  // The uploaded file's source id is provenance for grant re-pointing, never the target.
  const fileScope = scopeId.safeParse(sourceScopeId);
  return restoreAppData(host, {
    node, appScopeId: scopeId.parse(appRow.app_scope_id), tables, stores, masked,
    ...(fileScope.success ? { sourceScopeId: fileScope.data } : {}),
    appHostname: appRow.hostname,
    ...ownBaseDomain(c.env),
    controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
  });
}

/**
 * One app's environment/config (the Env tab). GET returns the vertical's declared
 * env-spec (placeholder + description per key, from the catalog/manifest) alongside the
 * app's current values — secret values are never echoed (write-only). PUT upserts values;
 * DELETE removes one key. The app must be the caller's own, and managing config is the
 * same authority as managing the app. PUT also attempts live delivery to the running scope.
 */
async function getAppEnvIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  // The env-spec comes from the REGISTRY (a vertical declares it in its manifest; the
  // registry carries it), so a pushed builder vertical works the same as a builtin. A
  // pushed vertical registers on the SHARED plane, not this deployment's registry —
  // same lookup ladder as installSpecFor: local registry, the hardcoded catalog, then
  // the shared plane's catalog.
  const registered = (await readCatalog(host.admin, STAFF)).find((v) =>
    v.slug === appRow.vertical_slug && (v.listed || !v.ownerTenant || v.ownerTenant === node.tenantId));
  let provides = registered?.provides;
  let spec = registered?.envSpec ?? CATALOG[appRow.vertical_slug]?.envSpec;
  if (!spec) {
    const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
    const remote = (await cp.listCatalog()).find((v) => v.slug === appRow.vertical_slug);
    provides = remote?.provides;
    spec = (remote?.envSpec as typeof spec) ?? [];
  }
  const values = await walkAll(dash, 'dashboard/list-app-env', { appScopeId: appRow.app_scope_id });
  return {
    spec,
    issuer: usesInstallerSetup(appRow.vertical_slug, provides, spec),
    values: usesInstallerSetup(appRow.vertical_slug, provides, spec) ? values.filter((entry) => entry.key !== 'ADMIN_PASSWORD') : values,
    modelCatalog: modelCatalogOptions(),
  };
}

/** The priced model catalog as the Environment tab and the install form's picker read it (#1054). */
function modelCatalogOptions() {
  return pricedModelCatalog().map(({ id, label, status, servedBy, rate }) => ({
    id, label, status, servedBy,
    tiers: [...rate.tiers],
  }));
}

function validateModelEntries(
  spec: readonly EnvVarSpec[],
  entries: readonly { key: string; value: string; secret?: boolean }[],
  stored: readonly { key: string; value: string | null }[] = [],
): void {
  const modelKeys = new Set(spec.filter((s) => s.kind === 'model').map((s) => s.key));
  refuseUnlistedModels(entries, modelKeys, (key) => stored.find((v) => v.key === key)?.value);
  refuseMalformedCounts(entries, new Set(spec.filter((s) => s.kind === 'count').map((s) => s.key)));
}

async function installerRecovery(dash: Pick<ScopeStub, 'invoke'>, creator: string, caller: string) {
  if (creator === caller) return undefined;
  const roster = await walkAll(dash, 'dashboard/list-members');
  if (principalId.safeParse(creator).success &&
      roster.some((r) => r.principal === caller && r.status === 'active' && r.role_key === 'owner') &&
      !roster.some((r) => r.principal === creator && (r.status === 'active' || r.status === 'joining'))) {
    return principalId.parse(creator);
  }
  throw new HTTPException(403, { message: 'Only the installer or, after they leave, the current owner can finish setup.' });
}

function validateIssuerSetup(entries: Array<{ key: string; value: string }>) {
  const values = Object.fromEntries(entries.map(({ key, value }) => [key, value]));
  if (!values.ADMIN_PASSWORD || !values.ADMIN_PASSWORD.trim()) throw new HTTPException(400, { message: 'Enter ADMIN_PASSWORD.' });
  if (values.ADMIN_PASSWORD.length < 8 || values.ADMIN_PASSWORD.length > 128) {
    throw new HTTPException(400, { message: 'Admin password must be at least 8 and at most 128 characters.' });
  }
  if (!z.string().email().safeParse(values.ADMIN_EMAIL?.trim()).success) {
    throw new HTTPException(400, { message: 'Enter the admin email together with the admin password.' });
  }
}

async function setAppEnvIn(ctx: TeamContext, appScopeId: string, entries: Array<{ key: string; value: string; secret?: boolean }>) {
  const { c, node } = ctx;
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  if (entries.length === 0) return { saved: 0, delivered: false };
  const { spec, values, issuer } = await getAppEnvIn(ctx, appScopeId);
  const setup = issuer && entries.some((entry) => entry.key === 'ADMIN_PASSWORD');
  const predecessor = setup ? await installerRecovery(dash, appRow.created_by, node.principal) : undefined;
  if (setup) {
    validateIssuerSetup(entries);
  }
  validateModelEntries(spec, entries, values);
  const modelKeys = spec.filter((s) => s.kind === 'model').map((s) => s.key);
  const authored = setup ? entries.filter((entry) => entry.key !== 'ADMIN_PASSWORD') : entries;
  const sealedInstall = appRow.status === 'active' ? undefined : await updatedPendingSecrets(
    ctx.host, node, appRow.app_scope_id, appRow.vertical_slug, secretBoxFor(c.env),
    entries.map((entry) => ({ ...entry, secret: (setup && entry.key === 'ADMIN_PASSWORD') || !!entry.secret })),
  );
  const saved = await dash.invoke<{ saved: number }>('dashboard/set-app-env', {
    appScopeId: appRow.app_scope_id, entries: authored, modelKeys, ...(sealedInstall ? { sealedInstall } : {}),
  });
  // DELIVER to the running app scope (vertical-auth-detach.md §2.2), not just author:
  // the control plane routes the entries to the deployment holding the scope's DO. This
  // is a LIVE delivery, not a next-deploy binding — env-spec `default:` values ride as
  // worker bindings (per script, shared across every install), so a per-install override
  // can only reach the app through this per-scope channel, never through `resolveEnvSpec`.
  //
  // Report the outcome HONESTLY, exactly as the auth PUT does (#374): a save whose
  // delivery 501s — the deployment has no `/internal/configure`, or no version is bound —
  // is otherwise indistinguishable from success, which is the "no error anywhere" the
  // issue describes. The value stays authored here either way.
  let delivered = false;
  let note: string | undefined;
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  try {
    await cp.configureInstance(
      scopeId.parse(appRow.app_scope_id),
      entries.map((e) => ({ key: e.key, value: e.value })),
      setup ? node.principal : undefined,
      predecessor,
    );
    delivered = true;
  } catch (e) {
    const cause = e instanceof Error ? e.message : String(e);
    note =
      e instanceof ControlPlaneError && e.status === 501
        ? `Saved, but not applied — the app's deployment did not accept live config (${cause}). ` +
          `A hosted vertical must read its per-scope config at runtime (add /internal/configure ` +
          `support and bind a version); save again to retry once it does.`
        : `Saved, but not applied: ${cause}`;
  }
  // The one rule after a delivery (`correctAppEnvDelivery`): a value removed here while this save was
  // delivering it is taken off the app again. Unconfirmed, the save is not called applied.
  if (delivered) {
    const fix = await correctAppEnvDelivery(dash, cp, scopeId.parse(appRow.app_scope_id),
      { set: authored.filter((entry) => entry.value !== '').map((entry) => entry.key), removed: [] });
    if (fix.failed.length > 0) {
      delivered = false;
      note = `${fix.failed.join(', ')} was removed while it was being saved, and the running app may still hold it: not confirmed. Save it again to replace it.`;
    }
  }
  return { ...saved, delivered, ...(note ? { note } : {}) };
}

/**
 * Remove one env value here and from the running app, as a save delivers one. Asked of the app on every
 * call, so a removal it did not confirm the first time is tried again; only an app setting's name reaches
 * it. The answer says whether the app confirmed it: an app that did not still holds the value, and saving
 * a new one replaces it there at once. Never a value in the answer.
 */
async function deleteAppEnvIn(ctx: TeamContext, appScopeId: string, key: string) {
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  await dash.invoke('dashboard/delete-app-env', { appScopeId: appRow.app_scope_id, key });
  // An install that did not finish is retried under a new scope, built from the values held here.
  if (appRow.status === 'failed') return { deleted: key, removedFromApp: false, note: 'Removed here. The install did not finish, and retrying it does not give the app this value.' };
  const taken = await takeAppEnvOff(ctx, appRow.app_scope_id, [key]);
  // The one rule after a delivery (`correctAppEnvDelivery`): a value saved again while this removal was
  // delivered is handed back to the app.
  if (taken.removed.includes(key)) {
    const fix = await correctAppEnvDelivery(dash, controlPlaneFor(ctx.c.env, ctx.node.tenantId, ctx.node.principal), scopeId.parse(appRow.app_scope_id), { set: [], removed: [key] });
    if (fix.corrected.length) return { deleted: key, removedFromApp: false, note: `A new ${key} was saved meanwhile, and the running app has it.` };
    if (fix.failed.length) return { deleted: key, removedFromApp: false, note: `A new ${key} was saved meanwhile, and the running app may not have it: not confirmed. Save it again so the running app has it.` };
  }
  if (taken.removed.includes(key)) return { deleted: key, removedFromApp: true };
  return {
    deleted: key, removedFromApp: false,
    note: `Removed here, but the running app still holds the value it was last given${taken.cause ? ` (${taken.cause})` : ''}. ` +
      'Save a new value to replace it in the app now.',
  };
}

/** Remove settings from an app's running scope; the keys it confirmed, or none and why. Never throws. */
async function takeAppEnvOff({ c, node }: TeamContext, appScopeId: string, keys: string[]): Promise<{ removed: string[]; cause?: string }> {
  try {
    return await controlPlaneFor(c.env, node.tenantId, node.principal).unconfigureInstance(scopeId.parse(appScopeId), keys);
  } catch (e) {
    return { removed: [], cause: e instanceof Error ? e.message : String(e) };
  }
}

/** The Previews tab's archive forks; create and delete retain the scope's app-management gate. */
async function listAppSnapshotsIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  return listAppSnapshots(host, {
    node,
    appScopeId: scopeId.parse(appRow.app_scope_id),
    controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
  });
}

async function createAppSnapshotIn(ctx: TeamContext, appScopeId: string, ttlDays?: number) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  return snapshotApp(host, {
    node,
    appScopeId: scopeId.parse(appRow.app_scope_id),
    ttlDays,
    appHostname: appRow.hostname,
    ...ownBaseDomain(c.env),
    controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
  });
}

async function deleteAppSnapshotIn(ctx: TeamContext, appScopeId: string, snapshotId: string) {
  const { c, host, node } = ctx;
  const { appRow } = await teamAppTarget(ctx, appScopeId);
  const appScope = scopeId.parse(appRow.app_scope_id);
  const controlPlane = controlPlaneFor(c.env, node.tenantId, node.principal);
  // The snapshot must be a fork of this app. Another app's fork 404s before deletion.
  const snapshots = await listAppSnapshots(host, { node, appScopeId: appScope, controlPlane });
  const snap = snapshots.find((s) => s.id === snapshotId);
  if (!snap) throw new HTTPException(404, { message: 'snapshot not found' });
  await deleteAppSnapshot(host, {
    node,
    appScopeId: appScope,
    snapshotScopeId: scopeId.parse(snap.id),
    controlPlane,
  });
  return { deleted: snap.id };
}

/**
 * The providers each vertical's apps offer (`providerSpecsFor`): the first-party ones its
 * `requires:` names (#427), plus the connectors it declares (vertical-connectors.md §7.2) — read
 * off the same record, through the same three-step ladder as the env-spec: local registry, the
 * hardcoded catalog, then the shared plane's catalog. `oidc-issuer` and future capability
 * bindings pass through untouched.
 */
async function providerSpecsBySlug(
  host: ScopeHost,
  env: Env,
  tenantId: TenantId,
  slugs: string[],
): Promise<Map<string, ProviderSpec[]>> {
  const registered = await readCatalog(host.admin, STAFF);
  let remote: Array<{ slug: string; requires?: string[]; connectors?: VerticalConnectorDeclaration[] }> | undefined;
  const out = new Map<string, ProviderSpec[]>();
  for (const slug of new Set(slugs)) {
    const local = registered.find((v) => v.slug === slug);
    let record: { requires?: string[]; connectors?: VerticalConnectorDeclaration[] } | undefined =
      local && (local.requires !== undefined || local.connectors !== undefined)
        ? local
        : CATALOG[slug]?.requires
          ? { requires: CATALOG[slug].requires }
          : undefined;
    if (!record) {
      const cp = controlPlaneFor(env, tenantId);
      remote ??= await cp.listCatalog();
      record = remote.find((v) => v.slug === slug) ?? {};
    }
    out.set(slug, providerSpecsFor(record));
  }
  return out;
}

/**
 * The spec an app-level door at `:provider` serves. A first-party slug resolves from `PROVIDERS`
 * with no read, exactly as it always has. A dotted one is a vertical-defined connector, and only
 * the app's OWN vertical's declaration can answer for it — another vertical's provider is the same
 * 404 as no provider at all.
 */
async function appProviderSpec(
  host: ScopeHost,
  env: Env,
  tenantId: TenantId,
  verticalSlug: string,
  provider: string,
): Promise<ProviderSpec | undefined> {
  if (!isVerticalConnectorProvider(provider)) return Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : undefined;
  return (await providerSpecsBySlug(host, env, tenantId, [verticalSlug])).get(verticalSlug)?.find((s) => s.provider === provider);
}

/**
 * The tenant's provider connections for one vertical, read from where the CONSUMER reads
 * them: the shared plane's store — the directory a `connector:<provider>` dispatch opens.
 * Metadata only; a connection row cannot carry its secret.
 */
async function connectionsFor(env: Env, tenantId: TenantId, principal: DashboardNode['principal'], vertical?: string, appScopeId?: string) {
  // The member's own credential (#977), the one every other call in their request uses —
  // not a second, person-less token for the same tenant.
  const cp = controlPlaneFor(env, tenantId, principal);
  const rows = await cp.listConnections(vertical === undefined ? {} : { vertical });
  // #3201: one app's view holds the tenant's connections and its own, never a sibling scope's own.
  return appScopeId === undefined ? rows : rows.filter((r) => servesApp(r, appScopeId));
}

const connectionView = (r: {
  id: string; label: string; status: string; externalAccountRef: string | null; ownerScopeId?: string | null;
  expiresAt: string | null; lastOkAt: string | null; lastError: string | null; lastErrorAt: string | null; createdAt: string;
  stateUsage?: ConnectorStateNotice;
}) => ({
  id: r.id,
  label: r.label,
  status: r.status,
  externalAccountRef: r.externalAccountRef,
  // #3201: the app that owns this connection, for a scope's own; null for the tenant's.
  ownerScopeId: r.ownerScopeId ?? null,
  expiresAt: r.expiresAt,
  lastOkAt: r.lastOkAt,
  lastError: r.lastError,
  lastErrorAt: r.lastErrorAt,
  createdAt: r.createdAt,
  // #4806: a lapse records exactly this reason and leaves the row in `error` (refreshConnectorOAuth).
  lapsed: connectorOAuthLapsed(r),
  // Its app's connector answered that a person has to act at the provider; read off the platform's own line.
  waitsFor: connectionPersonWaitOf(r),
  // Its app connector's state close to a limit, as the control plane's list answers it.
  stateUsage: r.stateUsage ?? null,
});

const providerForm = (spec: ProviderSpec, env: Env) => ({
  provider: spec.provider,
  name: spec.name,
  description: spec.description,
  monogram: spec.monogram,
  fields: spec.fields,
  // Advertised only when the flow is actually usable on THIS deployment — a declared
  // flow with no platform client pair would render a Connect button that 503s.
  connectFlow: spec.connectFlow === 'redirect' && fortnoxConfig(env) !== null ? ('redirect' as const) : null,
  // A connection per external account (#1267): a bureau connects one Fortnox company per
  // client, so the UI lists a fleet and keeps offering "connect another" instead of rotate. #3211:
  // a provider keyed on the account its probe names (Stripe) is a fleet the same way.
  multiAccount: spec.accountRefField !== undefined || spec.accountFromProbe === true,
  // #2343: the detail view offers a send test only for a provider that sends mail.
  sendsMail: spec.sendsMail === true,
  // #3221: each app pays through one connection, chosen on its Integrations tab.
  takesPayments: spec.takesPayments === true,
});

async function appIntegrationTarget({ host, node }: TeamContext, appScopeId: string) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  return { dash, appRow };
}

/**
 * One app's integrations (the Settings → Integrations tab, dashboard-ui.md §4.8): the
 * providers its vertical declares, each with its live connection or the
 * "required, not connected" gap. A declared-but-unconnected provider never gates the
 * app — a connector dispatch with no live connection settles pending and retries, so
 * connecting later heals every queued delivery.
 */
/**
 * A connection row as the integration screens show it, carrying what keeps failing about its sweep.
 * `unchecked` is a failed read: the screen says so rather than showing every connection as well.
 */
async function syncStanding(cp: TenantNarrowedControlPlane) {
  const failing = await cp.failingSyncs();
  const byConnection = new Map((failing ?? []).flatMap((s) => (s.connectionId ? [[s.connectionId, s] as const] : [])));
  return {
    unchecked: failing === null,
    view: (r: Parameters<typeof connectionView>[0]) => {
      const s = byConnection.get(r.id);
      return {
        ...connectionView(r),
        failing: s ? { since: s.since, attempts: s.attempts, lastSuccessAt: s.lastSuccessAt, reason: s.reason } : null,
      };
    },
  };
}

async function getAppIntegrationsIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;
  const { appRow } = await appIntegrationTarget(ctx, appScopeId);
  const declared =
    (await providerSpecsBySlug(host, c.env, node.tenantId, [appRow.vertical_slug])).get(appRow.vertical_slug) ?? [];
  const verticalRows = await connectionsFor(c.env, node.tenantId, node.principal, appRow.vertical_slug);
  const rows = verticalRows.filter((r) => servesApp(r, appScopeId));
  // Declared providers first, then any live connection whose provider the vertical no
  // longer declares (still real — it can be disconnected here). A vertical-defined one has no
  // declaration left to render a form from, so it is listed formless, for withdrawing only.
  const specs = [...declared];
  for (const r of rows) {
    if (r.status === 'revoked' || specs.some((s) => s.provider === r.provider)) continue;
    if (Object.hasOwn(PROVIDERS, r.provider)) specs.push(PROVIDERS[r.provider]!);
    else if (isVerticalConnectorProvider(r.provider)) specs.push(undeclaredConnectorSpec(r.provider));
  }
  // #3221: which connection a payment provider's checkouts go through for this app. A plane that
  // cannot say (one deployed before the choice existed) leaves it out rather than failing the tab.
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const paysThrough = new Map<string, { chosen: string | null; bound: string[] }>();
  await Promise.all(
    specs
      .filter((spec) => spec.takesPayments && liveConnectionsFor(rows, spec.provider).length > 0)
      .map(async (spec) => {
        const choice = await cp.connectionChoice(appRow.app_scope_id, spec.provider).catch(() => undefined);
        if (choice) paysThrough.set(spec.provider, { chosen: choice.chosen, bound: choice.bound });
      }),
  );
  const [sync, perSpace] = await Promise.all([syncStanding(cp), perSpaceLists(ctx, appRow, specs, verticalRows, cp)]);
  return {
    ...(sync.unchecked ? { syncCheckFailed: true } : {}),
    providers: specs.map((spec) => {
      const p = spec.provider;
      const live = liveConnectionFor(rows, p);
      const pays = paysThrough.get(p);
      const spaces = perSpace.get(p);
      return {
        ...(pays ? { paysThrough: pays } : {}),
        ...(spaces ? { perSpace: spaces } : {}),
        ...providerForm(spec, c.env),
        required: declared.includes(spec),
        // The single-connection answer, kept for clients that predate the fleet.
        connection: live ? sync.view(live) : null,
        // Every live row, newest first — one per company for an account-keyed provider.
        connections: liveConnectionsFor(rows, p).map(sync.view),
      };
    }),
  };
}

/** Rows the per-space lists name across all providers together; the rest are counted. Each may cost one read of its folder's mode. */
const PER_SPACE_ROWS_MAX = 50;

type PerSpaceRow = {
  scopeId: string;
  scopeName: string;
  mode?: string | null;
  state?: 'usable' | 'reconnect-to-upload' | 'not-usable';
  account?: string | null;
  folder?: string | null;
};
type PerSpaceList = { declared: boolean; details: boolean; rows: PerSpaceRow[]; more: number; archived?: number };

/**
 * #4315: the connections an app makes from inside itself, one per scope, for its Integrations tab. A
 * provider is listed so when its connector declares `connect: 'app-scope'` (`declared`: the list replaces
 * the card's Connect), or when a live connection of it is owned by another of this app's scopes (the card
 * stays as it is and the list comes under it), so an app deployed before the field existed reads right
 * without a push and keeps any Connect it still needs.
 *
 * The app's scopes are its vertical's primary scopes (no preview, no copy) less its default scope and less
 * another app's default scope: a sibling app's own connections stay its own (#3201). A scope that is not
 * active is counted and not named, since the Data tab's switcher names only active ones to the same people.
 *
 * Read only: nothing here offers an action. A caller who may manage integrations (asked without refusing)
 * is told each row's folder mode, whether it can be used, its account and folder, and how many scopes no
 * longer active hold one; anyone else, the active scopes' names alone, and nothing is read for them.
 * Text from the plane is shown as one line, any invisible or reordering character made visible.
 */
async function perSpaceLists(
  ctx: TeamContext,
  appRow: { app_scope_id: string; vertical_slug: string },
  specs: ProviderSpec[],
  verticalRows: Connection[],
  cp: ReturnType<typeof controlPlaneFor>,
): Promise<Map<string, PerSpaceList>> {
  const lists = new Map<string, PerSpaceList>();
  const elsewhere = verticalRows.filter((r) => r.status !== 'revoked' && (r.ownerScopeId ?? null) !== null && r.ownerScopeId !== appRow.app_scope_id);
  // Nothing declared and nothing owned by another scope: the tab is as it was, at no extra read.
  if (!specs.some((s) => s.connect === 'app-scope') && elsewhere.length === 0) return lists;
  const dash = await ctx.host.getScope(ctx.node.principal, ctx.node.tenantId, ctx.node.scopeId);
  // Best effort, as the tab's other reads beside the connections are: a plane that cannot list the
  // scopes leaves the cards as they were rather than failing the tab.
  const read = await Promise.all([cp.listScopes(appRow.vertical_slug), allApps(dash)]).catch(() => null);
  if (!read) return lists;
  const [scopes, apps] = read;
  const siblings = new Set(apps.filter((a) => a.vertical_slug === appRow.vertical_slug && a.app_scope_id !== appRow.app_scope_id).map((a) => a.app_scope_id));
  const appScopes = new Map(
    (scopes ?? []).filter((s) => s.id !== appRow.app_scope_id && !siblings.has(s.id) && isPrimaryScope(s)).map((s) => [s.id, s]),
  );
  const owned = elsewhere.filter((r) => appScopes.has(r.ownerScopeId!));
  const listed = specs.filter((s) => s.connect === 'app-scope' || owned.some((r) => r.provider === s.provider));
  if (listed.length === 0) return lists;
  const details = await dash.invoke<boolean>('dashboard/may-manage-integrations', {});
  let budget = PER_SPACE_ROWS_MAX;
  for (const spec of listed) {
    const mine = owned.filter((r) => r.provider === spec.provider).map((r) => ({ r, scope: appScopes.get(r.ownerScopeId!)! }));
    const active = mine
      .filter(({ scope }) => scope.status === 'active' || scope.status === 'provisioning')
      .sort((a, b) => a.scope.name.localeCompare(b.scope.name) || (a.r.id < b.r.id ? -1 : 1));
    const archived = new Set(mine.filter(({ scope }) => scope.status !== 'active' && scope.status !== 'provisioning').map(({ scope }) => scope.id)).size;
    const shown = active.slice(0, budget);
    budget -= shown.length;
    const rows = await Promise.all(
      shown.map(async ({ r, scope }): Promise<PerSpaceRow> => {
        // A caller who may not manage integrations is told the active spaces' names and nothing more, so
        // nothing is read for them: no mode, no state, no account, no folder.
        if (!details) return { scopeId: scope.id, scopeName: reviewLine(scope.name) };
        let state: PerSpaceRow['state'] = r.status === 'expired' ? 'not-usable' : 'usable';
        let mode: string | null = null;
        let folder: string | null = null;
        if (state === 'usable' && spec.uploads) {
          try {
            const view = await cp.connectionBindingMode(r.id, scopeId.parse(scope.id), ctx.node.principal);
            mode = view.mode;
            folder = view.folder;
          } catch (e) {
            // A plane with uploads off, or a folder not bound, says nothing about the row: it stays as read.
            const reason = e instanceof ControlPlaneError ? problemReasonOf(e.body) : undefined;
            if (reason === 'source_presign_unsupported') state = 'reconnect-to-upload';
            else if (reason === 'source_disconnected') state = 'not-usable';
          }
        }
        const account = r.externalAccountRef ?? r.label;
        return { scopeId: scope.id, scopeName: reviewLine(scope.name), mode, state, account: reviewLine(account), folder: folder === null ? null : reviewLine(folder) };
      }),
    );
    lists.set(spec.provider, { declared: spec.connect === 'app-scope', details, rows, more: active.length - shown.length, ...(details ? { archived } : {}) });
  }
  return lists;
}

/**
 * Connect (or rotate — same act, same row) a provider for this app. Authorization is
 * in-scope (connections.md §3.5, B): `dashboard/begin-connection` asserts
 * `dashboard:manage-integrations` as the caller's own permission-checked act, and the
 * connection is attributed to that principal. The credential then rides ONE call to the
 * store that seals it — never a scope row, an event, or a log line.
 */
class IntegrationConnectRefused extends Error {
  constructor(message: string, readonly probe?: unknown) {
    super(message);
  }
}

async function connectAppIntegrationIn(
  ctx: TeamContext,
  appScopeId: string,
  provider: string,
  body: { secret?: unknown; label?: string },
) {
  const { c, host, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  const spec = await appProviderSpec(host, c.env, node.tenantId, appRow.vertical_slug, provider);
  if (!spec) throw new HTTPException(404, { message: 'unknown provider' });
  let secret: Record<string, string>;
  try {
    secret = parseProviderSecret(spec, body.secret);
  } catch (e) {
    throw new HTTPException(400, { message: e instanceof Error ? e.message : String(e) });
  }
  const authz = (await dash.invoke('dashboard/begin-connection', { provider: spec.provider })) as { principal: string };
  const label = typeof body.label === 'string' && body.label.trim() !== '' ? body.label.trim() : undefined;
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const appScope = scopeId.parse(appRow.app_scope_id);
  let result;
  try {
    result = await cp.upsertConnection({
      scopeId: appScope,
      provider: spec.provider,
      ...(label ? { label } : {}),
      // The account leg of the upsert key, where the spec declares one: a second
      // account becomes a second connection instead of rotating the first away.
      ...(spec.accountRefField && secret[spec.accountRefField]
        ? { externalAccountRef: secret[spec.accountRefField] }
        : {}),
      secret,
      grants: spec.grants,
      createdBy: authz.principal,
    });
  } catch (e) {
    // #605: the plane checked the candidate with the provider and the provider said no —
    // nothing was written. Pass the provider's own words through with the 422 so the
    // dialog can say what is wrong with the key instead of "couldn't save".
    if (e instanceof ControlPlaneError && e.status === 422) {
      throw new IntegrationConnectRefused(e.message, e.probe);
    }
    throw e;
  }
  return {
    connectionId: result.connectionId,
    created: result.created,
    // Present when the provider accepted the credential — what turns the console's
    // "Connected" from "a row exists" into "verified as this account".
    ...('probe' in result && result.probe ? { probe: result.probe } : {}),
  };
}

/**
 * The provider a revoke door may act on, with the caller's permission proven and this app's
 * vertical's connections read. A declared provider resolves as `appProviderSpec` does. A dotted
 * one the latest push no longer declares still resolves while THIS vertical holds a live
 * connection to it: the running version may still be using the credential, and withdrawing a
 * credential must never depend on what a later push declares. Another vertical's rows are not
 * in `rows`, so its provider stays a 404 here.
 */
async function revocableProvider(
  host: ScopeHost,
  env: Env,
  node: DashboardNode,
  dash: Awaited<ReturnType<ScopeHost['getScope']>>,
  verticalSlug: string,
  provider: string,
  appScopeId: string,
): Promise<{ spec: ProviderSpec; rows: Connection[]; principal: string }> {
  const declared = await appProviderSpec(host, env, node.tenantId, verticalSlug, provider);
  if (!declared && !isVerticalConnectorProvider(provider)) throw new HTTPException(404, { message: 'unknown provider' });
  const { principal } = (await dash.invoke('dashboard/begin-connection', { provider })) as { principal: string };
  const rows = await connectionsFor(env, node.tenantId, node.principal, verticalSlug, appScopeId);
  const spec = declared ?? (liveConnectionsFor(rows, provider).length > 0 ? undeclaredConnectorSpec(provider) : undefined);
  if (!spec) throw new HTTPException(404, { message: 'unknown provider' });
  return { spec, rows, principal };
}

/**
 * #3221: choose which of the team's connections one app's checkouts go through. A payment provider
 * lands each app through one connection: the first one connected, until the team chooses another
 * here. The choice is kept by every later landing pass; the connections not chosen come off the app.
 * Gated like connecting, on the in-scope `dashboard:manage-integrations` check, and attributed to the
 * person whose check passed.
 */
async function chooseAppConnectionIn(ctx: TeamContext, appScopeId: string, provider: string, connectionId: string) {
  const { c, host, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  const spec = await appProviderSpec(host, c.env, node.tenantId, appRow.vertical_slug, provider);
  if (!spec) throw new HTTPException(404, { message: 'unknown provider' });
  if (!spec.takesPayments) throw new HTTPException(409, { message: `${spec.name} has no account to choose per app` });
  const authz = (await dash.invoke('dashboard/begin-connection', { provider: spec.provider })) as { principal: string };
  const rows = await connectionsFor(c.env, node.tenantId, node.principal, appRow.vertical_slug, appScopeId);
  const row = liveConnectionsFor(rows, spec.provider).find((r) => r.id === connectionId && (r.ownerScopeId ?? null) === null);
  if (!row) throw new HTTPException(404, { message: 'unknown connection' });
  const choice = await controlPlaneFor(c.env, node.tenantId, node.principal).chooseConnection(
    scopeId.parse(appRow.app_scope_id),
    spec.provider,
    row.id,
    authz.principal,
  );
  return { chosen: choice.chosen, bound: choice.bound };
}

/** Disconnect — revoke is terminal: the sealed secret is deleted and the grants tombstone. */
async function disconnectAppIntegrationIn(ctx: TeamContext, appScopeId: string, provider: string) {
  const { c, host, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  const { spec, rows } = await revocableProvider(host, c.env, node, dash, appRow.vertical_slug, provider, appScopeId);
  // Revoking picks a row to DESTROY, so with an account-keyed fleet (Fortnox: one
  // connection per client company) this door refuses rather than guess which company.
  const live = liveConnectionsFor(rows, spec.provider);
  if (live.length > 1) {
    throw new HTTPException(409, {
      message: `${live.length} ${spec.name} accounts are connected — disconnecting one of many is not supported here yet`,
    });
  }
  if (!live[0]) throw new HTTPException(404, { message: 'not connected' });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  await cp.revokeConnection(live[0].id);
  return { disconnected: live[0].id };
}

/**
 * One app's mail-in address (#2611) — the address a team hands out (or forwards its own mail to) so
 * mail lands in the app through the operation its vertical declares. Reading it is gated like
 * managing it, on the in-scope `dashboard:manage-integrations` check: the address is a capability,
 * and anyone who can read it can send into the app.
 */
async function appMailInIn(ctx: TeamContext, appScopeId: string) {
  const { c, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  await dash.invoke('dashboard/begin-connection', { provider: MAIL_IN_PROVIDER });
  return controlPlaneFor(c.env, node.tenantId, node.principal).mailInStanding(scopeId.parse(appRow.app_scope_id));
}

/**
 * Request, rotate or revoke it, attributed to the signed-in person whose check passed. Revoking
 * goes through the mail-in door rather than the generic disconnect, so mail it accepted and had not
 * delivered is deleted with it instead of left in the platform's bucket.
 */
async function actOnAppMailInIn(
  ctx: TeamContext,
  appScopeId: string,
  body: { action: 'request' | 'rotate' | 'revoke'; allowlist?: string[] | undefined },
) {
  const { c, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  const authz = (await dash.invoke('dashboard/begin-connection', { provider: MAIL_IN_PROVIDER })) as { principal: string };
  const address = await controlPlaneFor(c.env, node.tenantId, node.principal).actOnMailIn(scopeId.parse(appRow.app_scope_id), {
    action: body.action,
    createdBy: authz.principal,
    ...(body.allowlist ? { allowlist: body.allowlist } : {}),
  });
  return { address };
}

/**
 * Disconnect ONE connection of a fleet (#1267 follow-up) — the door the un-addressed route
 * above refuses to guess for. The id only selects among this app's own live rows for this
 * provider (`inspectableConnection`), so it can never reach another vertical's connection.
 */
/**
 * The team page's withdrawal door: one live connection the team Integrations page lists, addressed
 * by its id alone. The app-addressed doors resolve through a serving app, and a connection can
 * outlive every app it served — deleting an app revokes nothing, and a tenant connection of a
 * vertical no app runs any more is served by none — so without this the page would list a live
 * credential nobody can withdraw. The id is resolved among the tenant's live rows of a provider the
 * page lists (first-party or vertical-defined), never trusted on its own; mail-in is not one of
 * them, since its revoke must also delete the mail it holds. Gated by the same in-scope check as
 * every other connection act.
 */
async function disconnectTeamConnectionIn(ctx: TeamContext, wantedId: string) {
  const { c, node } = ctx;
  const dash = await teamScope(ctx);
  const rows = await connectionsFor(c.env, node.tenantId, node.principal);
  const row = rows.find(
    (r) =>
      r.id === wantedId &&
      r.status !== 'revoked' &&
      (Object.hasOwn(PROVIDERS, r.provider) || isVerticalConnectorProvider(r.provider)),
  );
  if (!row) throw new HTTPException(404, { message: 'no such connection' });
  await dash.invoke('dashboard/begin-connection', { provider: row.provider });
  await controlPlaneFor(c.env, node.tenantId, node.principal).revokeConnection(row.id);
  return { disconnected: row.id };
}

/**
 * #4315 (rfc §25): which of the team's apps one storage connection is bound into, each with its mode as it applies
 * now, for the team Integrations page, asked when a person opens the connection. Gated on the in-scope
 * `dashboard:manage-integrations` check before the control plane is asked anything. The folder's name is never
 * shown here: it comes from what the app supplied, and managing the team's integrations does not make a person
 * someone the app lets read its records; one app's connection page shows it where the person chooses uploads.
 */
async function connectionFoldersIn(ctx: TeamContext, provider: string, wantedId: string) {
  const { c, node } = ctx;
  if (!isVerticalConnectorProvider(provider)) throw new HTTPException(404, { message: 'no such connection' });
  const dash = await teamScope(ctx);
  await dash.invoke('dashboard/begin-connection', { provider });
  const row = (await connectionsFor(c.env, node.tenantId, node.principal)).find(
    (r) => r.id === wantedId && r.provider === provider && r.status !== 'revoked',
  );
  if (!row) throw new HTTPException(404, { message: 'no such connection' });
  const list = await controlPlaneFor(c.env, node.tenantId, node.principal).connectionFolders(row.id);
  // Uploads off on the plane, or a connector the app's serving version declares no upload for: no mode to show.
  if (!list || !list.takesUploads) return { offered: false, folders: [], elsewhere: 0, beyond: 0 };
  const names = new Map((await allApps(dash)).map((a) => [a.app_scope_id, a.name]));
  const folders = list.folders.flatMap((f) => {
    const name = names.get(f.scopeId);
    return name === undefined ? [] : [{ scopeId: f.scopeId as string, name, mode: f.mode, setAt: f.setAt, boundAt: f.boundAt }];
  });
  return { offered: true, folders, elsewhere: list.folders.length - folders.length, beyond: list.total - list.folders.length };
}

/**
 * D-99: the share list of one of the team's own connections, as the Integrations page shows it. Gated on the
 * in-scope `dashboard:manage-integrations` check, which names the person: that name is compared with who
 * connected it, and only the holder is told they may add. Anyone else who may manage integrations sees the
 * list and may take an app off it, as the plane allows; nobody is told who the holder is.
 */
async function connectionShareTargetIn(ctx: TeamContext, wantedId: string) {
  const { c, node } = ctx;
  const dash = await teamScope(ctx);
  const row = (await connectionsFor(c.env, node.tenantId, node.principal)).find(
    (r) =>
      r.id === wantedId &&
      r.status !== 'revoked' &&
      r.ownerScopeId === null &&
      (Object.hasOwn(PROVIDERS, r.provider) || isVerticalConnectorProvider(r.provider)),
  );
  if (!row) throw new HTTPException(404, { message: 'no such connection' });
  const { principal } = (await dash.invoke('dashboard/begin-connection', { provider: row.provider })) as { principal: string };
  return { dash, row, principal, cp: controlPlaneFor(c.env, node.tenantId, node.principal), holder: principal === row.createdBy };
}

async function connectionShareViewIn(target: Awaited<ReturnType<typeof connectionShareTargetIn>>) {
  const { dash, row, cp, holder } = target;
  const [list, apps] = await Promise.all([cp.listConnectionShares(row.id), allApps(dash)]);
  const names = new Map(apps.map((a) => [a.app_scope_id, a.name]));
  const on = new Set(list.scopes.map((s) => s.scopeId as string));
  return {
    shares: list.scopes.map((s) => ({ scopeId: s.scopeId as string, name: names.get(s.scopeId) ?? s.scopeId, sharedAt: s.sharedAt })),
    canShare: holder,
    candidates: holder
      ? apps
          .filter((a) => a.vertical_slug === row.vertical && a.status === 'active' && !on.has(a.app_scope_id))
          .map((a) => ({ scopeId: a.app_scope_id, name: a.name }))
      : [],
  };
}

async function connectionSharesIn(ctx: TeamContext, connectionId: string) {
  return connectionShareViewIn(await connectionShareTargetIn(ctx, connectionId));
}

/** #4806: for a person who may manage integrations, held to the same connections and the same check as the share list. */
async function connectionWebhookAddressIn(ctx: TeamContext, connectionId: string) {
  const { cp, row } = await connectionShareTargetIn(ctx, connectionId);
  ctx.c.header('cache-control', 'no-store');
  return cp.connectionWebhookAddress(row.id);
}

async function shareConnectionIn(ctx: TeamContext, connectionId: string, app: string) {
  const target = await connectionShareTargetIn(ctx, connectionId);
  if (!target.holder) throw new HTTPException(403, { message: 'only the person who connected it may share it with another app' });
  await target.cp.shareConnectionScope(target.row.id, scopeId.parse(app), target.principal);
  return connectionShareViewIn(target);
}

async function unshareConnectionIn(ctx: TeamContext, connectionId: string, app: string) {
  const target = await connectionShareTargetIn(ctx, connectionId);
  await target.cp.unshareConnectionScope(target.row.id, scopeId.parse(app), target.principal);
  return connectionShareViewIn(target);
}

/**
 * #4806: connect an app connector's lapsed sign-in again. Answers the URL the person's browser is sent to;
 * the round comes back to `returnPath`, renews this connection for the account it already holds, and stores
 * nothing for any other. The plane picks the install it runs through. Gated as connecting is. An app's own connection stays that app's to renew (#2732).
 */
async function reconnectConnectionIn(ctx: TeamContext, wantedId: string, returnPath: string) {
  const { c, node } = ctx;
  const dash = await teamScope(ctx);
  const row = (await connectionsFor(c.env, node.tenantId, node.principal)).find(
    (r) => r.id === wantedId && r.status !== 'revoked' && r.ownerScopeId === null && isVerticalConnectorProvider(r.provider),
  );
  if (!row) throw new HTTPException(404, { message: 'no such connection' });
  const { principal } = (await dash.invoke('dashboard/begin-connection', { provider: row.provider })) as { principal: string };
  const round = await controlPlaneFor(c.env, node.tenantId, node.principal).reconnectConnection(row.id, principal, returnPath);
  return { url: round.url };
}

async function disconnectAppConnectionIn(ctx: TeamContext, appScopeId: string, provider: string, wantedId: string) {
  const { connectionId, cp } = await inspectableConnection(ctx, appScopeId, provider, wantedId, { revoke: true });
  await cp.revokeConnection(connectionId);
  return { disconnected: connectionId };
}

/**
 * Take one app off a connection that other apps of the team share, where disconnecting would end it
 * for them all. Gated exactly as disconnecting is, on the in-scope `dashboard:manage-integrations`
 * check, resolved among this app's own live rows, and attributed to the person whose check passed.
 */
async function removeAppConnectionIn(ctx: TeamContext, appScopeId: string, provider: string, wantedId: string) {
  const { connectionId, cp, principal } = await inspectableConnection(ctx, appScopeId, provider, wantedId, { revoke: true });
  await cp.removeConnectionBinding(connectionId, scopeId.parse(appScopeId), principal);
  return { removed: connectionId };
}

/**
 * #4315 (source-item-presign.md §11 Q3, Q4): the bound folder's mode, for the connection's page, or
 * null where no choice is offered: a provider that is no vertical connector, a connector that takes no
 * uploads, a folder not bound, or a control plane with uploads off, which answers 404 as before the
 * door existed. Best effort, as the other reads beside the activity are.
 */
async function appUploadMode(cp: ReturnType<typeof controlPlaneFor>, connection: Connection, appScopeId: string, principal: string) {
  if (!isVerticalConnectorProvider(connection.provider)) return null;
  try {
    // Asked for the person the page is shown to: on a shared connection only its holder may allow uploads (D-99).
    const { mode, conditionalCreate, folder, holderOnly, mayAllowUploads, setAt } = await cp.connectionBindingMode(connection.id, scopeId.parse(appScopeId), principal);
    return { mode, conditionalCreate, folder, holderOnly, mayAllowUploads, setAt };
  } catch {
    return null;
  }
}

/**
 * Choose read or read-write for the folder one of this app's connections binds (§11 Q4). Gated exactly
 * as the connection's other acts are, on the in-scope `dashboard:manage-integrations` check, resolved
 * among this app's own live rows, and attributed to the person whose check passed. The control plane
 * audits it, refuses a storage that takes no uploads, and answers 404 where uploads are off.
 */
async function setAppConnectionUploadModeIn(ctx: TeamContext, appScopeId: string, provider: string, wantedId: string, mode: 'read' | 'read-write') {
  const { connectionId, cp, principal } = await inspectableConnection(ctx, appScopeId, provider, wantedId);
  const { conditionalCreate, folder, holderOnly, mayAllowUploads, setAt, changed } = await cp.setConnectionBindingMode(connectionId, scopeId.parse(appScopeId), mode, principal);
  return { mode, conditionalCreate, folder, holderOnly, mayAllowUploads, setAt, changed };
}

/**
 * Resolve one app's live connection for a provider, with the caller's own permission
 * proven first — the shared preamble of the two inspection routes below.
 *
 * A `:connectionId` in the path addresses one row of an account-keyed fleet; it is
 * resolved AMONG the live rows of this app's vertical and this provider, never trusted
 * on its own, so an id from another provider or vertical is the same 404 as no row.
 * Without one, the route answers for `liveConnectionFor`'s pick, as it always has.
 *
 * `dashboard/begin-connection` is re-used deliberately: reading what a credential has
 * DONE (which documents went out, to which signatories) is the same class of act as
 * managing it, and gating it on the same in-scope `dashboard:manage-integrations` check
 * keeps one answer to "who may look at this integration".
 */
async function inspectableConnection(
  ctx: TeamContext,
  appScopeId: string,
  provider: string,
  wantedId?: string,
  /** A revoke may address a dotted provider its vertical no longer declares (`revocableProvider`). */
  opts: { revoke?: true } = {},
): Promise<{
  connectionId: string;
  cp: ReturnType<typeof controlPlaneFor>;
  spec: ProviderSpec;
  /** The person whose `dashboard:manage-integrations` check passed, for an act attributed to them. */
  principal: string;
  /** The row as the directory holds it RIGHT NOW — health included. */
  connection: Connection;
  /** Re-read the SAME row — after a probe has rewritten its health. */
  reread: () => Promise<Connection | undefined>;
}> {
  const { c, host, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  let spec: ProviderSpec;
  let rows: Connection[];
  let principal: string;
  if (opts.revoke) {
    ({ spec, rows, principal } = await revocableProvider(host, c.env, node, dash, appRow.vertical_slug, provider, appScopeId));
  } else {
    const declared = await appProviderSpec(host, c.env, node.tenantId, appRow.vertical_slug, provider);
    if (!declared) throw new HTTPException(404, { message: 'unknown provider' });
    spec = declared;
    ({ principal } = (await dash.invoke('dashboard/begin-connection', { provider: spec.provider })) as { principal: string });
    rows = await connectionsFor(c.env, node.tenantId, node.principal, appRow.vertical_slug, appScopeId);
  }
  const live =
    wantedId === undefined
      ? liveConnectionFor(rows, spec.provider)
      : liveConnectionsFor(rows, spec.provider).find((r) => r.id === wantedId);
  if (!live) throw new HTTPException(404, { message: 'not connected' });
  // Inspection runs on the plane: it is the only place the sealed secret can be opened,
  // and only the connector's own projection is safe to serve (the raw ledger row is
  // connector bookkeeping — Scrive's carries the callback capability token).
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const reread = async () =>
    (await connectionsFor(c.env, node.tenantId, node.principal, appRow.vertical_slug, appScopeId)).find(
      (r) => r.id === live.id && r.status !== 'revoked',
    );
  return { connectionId: live.id, cp, spec, principal, connection: live, reread };
}

/**
 * Verify the stored credential against the provider (#605). The credential never comes
 * back here — the plane opens it, spends one cheap authenticated read, and answers what
 * the provider said. A rejected key is a 200 with `ok: false`, because the provider
 * answering "no" is a successful verification.
 */
async function verifyAppIntegrationIn(ctx: TeamContext, appScopeId: string, provider: string, wantedId?: string) {
  const { connectionId, cp, reread } = await inspectableConnection(ctx, appScopeId, provider, wantedId);
  const probe = await cp.verifyConnection(connectionId);
  // Re-read the row AFTER the probe. The probe rides the sanctioned fetch, so it just
  // wrote health — a success clears `last_error` and lifts the row out of `error`. Without
  // this the caller would render a fresh "Credential accepted" beside the stale error that
  // the very same call just resolved, which is what a console must never do. By id: in a
  // fleet, "the provider's connection" is another company's row.
  const live = await reread();
  return { ...probe, ...(live ? { connection: connectionView(live) } : {}) };
}

/**
 * Send a test message through a mail connection (#2343), behind the same gate as Test connection.
 * The recipient is the signed-in person's own verified address, read from the session and never
 * from the request: the message leaves the tenant's mailbox, so the door does not take an address.
 */
async function sendTestAppConnectionIn(ctx: TeamContext, appScopeId: string, provider: string, id: string, from: string) {
  const { connectionId, cp } = await inspectableConnection(ctx, appScopeId, provider, id);
  const user = await signedInUser(ctx.c);
  if (!user) throw new HTTPException(401, { message: 'unauthorized' });
  const me = identifyEmail(ctx.c.env, user);
  if (me.refused || !me.email) {
    throw new HTTPException(400, { message: `a send test goes to your own verified email address: ${emailRefusalMessage(me.refused ?? 'no-email')}` });
  }
  return cp.sendConnectionTest(connectionId, { from, to: me.email });
}

/**
 * What this integration has done, and what it is allowed to do (#605): the connector's
 * projected dispatch ledger plus the connection's live grants — the readable "a leaked
 * provider token could invoke exactly these". `?live=1` also asks the provider for
 * current state; the answer reports whether it got it.
 */
async function getAppIntegrationActivityIn(
  ctx: TeamContext,
  appScopeId: string,
  provider: string,
  wantedId?: string,
  live = false,
  source: 'provider' | 'ledger' = 'ledger',
) {
  const { connectionId, cp, connection, spec, principal } = await inspectableConnection(ctx, appScopeId, provider, wantedId);
  const [activity, grants, credential, intents, sweepRuns, certificate, mailSenders, uploads] = await Promise.all([
    // A connector with no activity view (Microsoft 365 records no ledger of its own) answers 501.
    // That is an empty ledger, not a failed drawer: the stored credential, the certificate and the
    // send test below are what a rotation starts from, and losing them meant the form could not
    // tell which way the connection signs in.
    cp.connectionActivity(connectionId, { live, source }).catch((e: unknown): ConnectionActivity => {
      if (e instanceof ControlPlaneError && e.status === 501) return { source, entries: [], live: false };
      throw e;
    }),
    // Best-effort, all of them: a plane too old to serve grants, the credential view or the
    // intent journal must not cost the activity itself.
    cp.listConnectionGrants().catch(() => []),
    cp.connectionCredential(connectionId).catch(() => ({ fields: [] })),
    // #618: the platform's own record of every delivery it ran for this provider, whose
    // `lastError` is the provider's FULL refusal. The ledger above says a dispatch happened;
    // this says what became of it, which is the half a builder could not read at all.
    cp.scopeIntents(appScopeId, { kind: `connector:${spec.provider}`, limit: 20 }).catch((): PlatformRequestEntry[] => []),
    // #1232: the recent-runs strip — the platform's own answer to "when was this
    // connection last swept, and how did it go". listSweepRuns already tolerates a
    // plane predating the route.
    cp.listSweepRuns({ kind: 'connector', connectionId, limit: 20 }),
    // #2100: only for a provider whose door says it can sign in with a generated certificate.
    spec.certificate ? cp.connectionCertificate(connectionId) : Promise.resolve(null),
    // #2343: the send test's picker, as a list (a display field is cut short). Best-effort too.
    spec.sendsMail ? cp.connectionSenders(connectionId).catch((): string[] => []) : Promise.resolve([]),
    appUploadMode(cp, connection, appScopeId, principal),
  ]);
  return {
    ...activity,
    grants: grants.filter((g) => g.connectionId === connectionId).map((g) => g.permission),
    // Identifiers whole, secrets masked by the connector — never a usable credential.
    credential: credential.fields,
    // Public: the certificate the tenant uploads to the provider. The key never leaves the plane.
    certificate,
    mailSenders,
    // Current health, read in this request. The list page's copy can be minutes old.
    connection: (await syncStanding(cp)).view(connection),
    uploads,
    // #1232: newest first — the strip renders it verbatim.
    sweepRuns: sweepRuns.map((r) => ({
      id: r.id,
      outcome: r.outcome,
      at: r.at,
      error: r.error,
      elapsedMs: r.elapsedMs,
    })),
    intents: intents.filter(isPlatformRequest).map((r) => ({
      id: r.id,
      status: r.status,
      attempts: r.attempts,
      // Verbatim, never truncated — the nine words past "HTTP 409" ARE the diagnosis.
      lastError: r.lastError,
      // #841: who refused, carried as the drain attributed it. Null stays null — the UI
      // must say less rather than guess when nothing classified this row.
      failure: r.failure ?? null,
      requestedAt: r.requestedAt,
      settledAt: r.settledAt,
      // What was SENT, next to what came back. The intent payload is the routed domain
      // event; its `type` names the delivery without spilling the whole envelope into a card.
      eventType:
        typeof r.payload === 'object' && r.payload !== null && 'event' in r.payload
          ? String((r.payload as { event?: { type?: unknown } }).event?.type ?? '')
          : '',
    })),
    // #1637: a journal row whose identity did not decode, named rather than dropped — kept apart
    // from `intents` because it has no status, attempt count or error to render as a delivery.
    unreadableIntents: intents.filter(isUndecodablePlatformRequest).map((r) => ({
      id: r.id,
      status: r.status,
      requestedAt: r.requestedAt,
      decodeError: r.decodeError,
    })),
  };
}

/**
 * The account-level Integrations page (dashboard-ui.md §4.8): every known provider, the
 * tenant's connections under it (a connection is keyed to a VERTICAL, so every app of
 * that vertical shares it), and which of the tenant's apps can connect it (their
 * vertical declares it). Connecting from here still targets one app — the connect
 * dialog picks it, and the grant lands on that app's scope. The targets are the path
 * team's apps, the same team the dialog then connects in.
 */
async function teamIntegrationsIn({ c, host, node }: TeamContext) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  const offeredBy = await providerSpecsBySlug(host, c.env, node.tenantId, apps.map((a) => a.vertical_slug));
  const rows = await connectionsFor(c.env, node.tenantId, node.principal);
  // #1232: one bulk tenant-wide read for every row's strip — per-connection calls
  // would be N round trips. `since` a day back rather than a row cap, so with many
  // connections the truncation is semantic (a window) instead of arbitrary.
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const daysAgo = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const sweepByConnection = new Map<string, { id: string; outcome: string; at: string; error: string | null; elapsedMs: number | null }[]>();
  for (const r of await cp.listSweepRuns({ kind: 'connector', since: daysAgo, limit: 500 })) {
    if (!r.connectionId) continue;
    const list = sweepByConnection.get(r.connectionId) ?? [];
    if (list.length < 20) list.push({ id: r.id, outcome: r.outcome, at: r.at, error: r.error, elapsedMs: r.elapsedMs });
    sweepByConnection.set(r.connectionId, list);
  }
  // Every first-party provider, always — then each vertical-defined one an app of this team
  // declares (vertical-connectors.md §7.2), and a live one no vertical declares any more (formless,
  // for withdrawing only, as on the app panel). Each connect goes through the target app's own door,
  // which parses against that app's vertical's declaration — so listing a provider here offers
  // nothing the app panel does not.
  //
  // Two verticals may declare the same dotted provider differently (another field, another grant),
  // so a vertical-defined card is one DECLARATION, not one provider name: its targets and
  // connections are only those of the verticals that declare exactly that spec, and the form the
  // dialog renders is always the one the chosen app's door will parse against.
  const cards: Array<{ spec: ProviderSpec; verticals: Set<string> | null }> = Object.values(PROVIDERS).map((spec) => ({
    spec,
    verticals: null,
  }));
  for (const [slug, specs] of offeredBy) {
    for (const s of specs) {
      if (!isVerticalConnectorProvider(s.provider)) continue;
      const same = cards.find((k) => k.verticals !== null && JSON.stringify(k.spec) === JSON.stringify(s));
      if (same) same.verticals!.add(slug);
      else cards.push({ spec: s, verticals: new Set([slug]) });
    }
  }
  const declares = (provider: string, vertical: string) =>
    cards.some((k) => k.spec.provider === provider && k.verticals?.has(vertical));
  for (const r of rows) {
    if (r.status === 'revoked' || !isVerticalConnectorProvider(r.provider) || declares(r.provider, r.vertical)) continue;
    if (cards.some((k) => k.spec.provider === r.provider && k.verticals?.size === 0)) continue;
    cards.push({ spec: undeclaredConnectorSpec(r.provider), verticals: new Set() });
  }
  // First-party: every vertical requiring it. Declared: the verticals of that declaration. The
  // undeclared card: whatever live row of the provider no declaration here claims.
  const covers = ({ spec, verticals }: (typeof cards)[number], vertical: string) =>
    verticals === null
      ? (offeredBy.get(vertical) ?? []).some((s) => s.provider === spec.provider)
      : verticals.size > 0
        ? verticals.has(vertical)
        : !declares(spec.provider, vertical);
  const sync = await syncStanding(cp);
  return {
    ...(sync.unchecked ? { syncCheckFailed: true } : {}),
    providers: cards.map((card) => {
      const { spec } = card;
      const live = rows.filter(
        (r) => r.provider === spec.provider && r.status !== 'revoked' && (card.verticals === null || covers(card, r.vertical)),
      );
      const targets = apps
        .filter((a) => card.verticals?.size !== 0 && covers(card, a.vertical_slug))
        .map((a) => ({
          scopeId: a.app_scope_id,
          name: a.name,
          vertical: a.vertical_slug,
          connected: live.some((r) => r.vertical === a.vertical_slug && servesApp(r, a.app_scope_id)),
        }));
      return {
        ...providerForm(spec, c.env),
        connections: live.map((r) => ({
          ...sync.view(r),
          vertical: r.vertical,
          // #3201: a scope's own connection is that one app's, not every app of its vertical's.
          apps: apps
            .filter((a) => a.vertical_slug === r.vertical && servesApp(r, a.app_scope_id))
            .map((a) => ({ scopeId: a.app_scope_id, name: a.name, hostname: a.hostname ?? null })),
          sweepRuns: sweepByConnection.get(r.id) ?? [],
        })),
        connectTargets: targets,
        // #4315 (rfc §25): the connector takes platform-signed uploads, so its folders have a mode to list.
        takesUploads: spec.uploads === true,
      };
    }),
  };
}

// -- OAuth-style provider connect (#1220) ------------------------------------
// The consent-round flow for a provider whose credential a customer cannot paste
// (Fortnox: the client pair is a PLATFORM secret, and the third value only exists
// after a consent). Shape mirrors the GitHub App flow above — authorize in-scope,
// sign the round's state, complete at the callback — with two deliberate additions:
// the state names a DB row (`dashboard_connect_links`), which is what makes a link
// single-use and revocable; and the callback requires NO dashboard session, because
// the person approving at Fortnox (finance, an external accounting firm) is often
// not a dashboard member at all. The authority throughout is the MINTING admin's:
// proven by permission check at mint, carried by signature, re-checked at consume.

interface FortnoxConnectConfig {
  clientId: string;
  clientSecret: string;
  scopes: string[];
  oauthBase?: string;
  apiBase?: string;
}

function fortnoxConfig(env: Env): FortnoxConnectConfig | null {
  if (!env.FORTNOX_CLIENT_ID || !env.FORTNOX_CLIENT_SECRET) return null;
  return {
    clientId: env.FORTNOX_CLIENT_ID,
    clientSecret: env.FORTNOX_CLIENT_SECRET,
    scopes: env.FORTNOX_SCOPES ? env.FORTNOX_SCOPES.split(/[\s,]+/).filter(Boolean) : [...FORTNOX_CONSENT_SCOPES],
    ...(env.FORTNOX_OAUTH_BASE ? { oauthBase: env.FORTNOX_OAUTH_BASE } : {}),
    ...(env.FORTNOX_API_BASE ? { apiBase: env.FORTNOX_API_BASE } : {}),
  };
}

const connectLinkView = (r: ConnectLinkRow) => ({
  id: r.id,
  provider: r.provider,
  appScopeId: r.app_scope_id,
  status: r.status,
  createdBy: r.created_by,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/**
 * The consent round's terminal screens. Plain self-contained HTML: the person on
 * this page may have no dashboard login, so nothing here assumes the SPA, a session,
 * or a next step beyond closing the tab.
 */
const connectPage = (title: string, lines: string[], status: 200 | 400 | 403 | 409 | 502 | 503 = 200): Response =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
      `<title>${escapeHtml(title)}</title>` +
      `<style>body{font-family:system-ui,sans-serif;background:#f6f6f4;color:#1a1a1a;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}` +
      `main{background:#fff;border:1px solid #e2e2de;border-radius:12px;padding:32px 36px;max-width:480px;box-shadow:0 1px 3px rgba(0,0,0,.06)}` +
      `h1{font-size:18px;margin:0 0 12px}p{font-size:14px;line-height:1.55;margin:8px 0;color:#444}</style></head>` +
      `<body><main><h1>${escapeHtml(title)}</h1>${lines.map((l) => `<p>${l}</p>`).join('')}</main></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
  );

/**
 * The refusal screens for a link that no longer works, one per consume reason — and per
 * SENDER. A dashboard link came from a Substrat administrator; a vertical's mailed link
 * (connections.md §3.5.4) came from a bureau to its client company, whose reader has no
 * Substrat administrator to ask, so that copy sends them back to whoever sent the link.
 */
const connectLinkRefusal = (reason: LinkRefusal, sender: 'dashboard' | 'sender' = 'dashboard'): Response => {
  const askForNew =
    sender === 'sender' ? 'Ask whoever sent you the link for a new one.' : 'Ask your Substrat administrator for a new link.';
  switch (reason) {
    case 'used':
      return connectPage('This connect link was already used', [
        'A Fortnox company has already been connected through this link.',
        sender === 'sender'
          ? 'If another company should be connected too, ask whoever sent you the link for a new one.'
          : 'If another company should be connected too, ask your Substrat administrator for a new link.',
      ], 409);
    case 'revoked':
      return connectPage('This connect link was revoked', [
        sender === 'sender'
          ? 'Whoever sent you this link withdrew it before it was used.'
          : 'A Substrat administrator withdrew this link before it was used.',
        'Nothing was connected. Ask them for a new link if the connection is still wanted.',
      ], 403);
    case 'expired':
      return connectPage('This connect link has expired', [`Nothing was connected. ${askForNew}`], 403);
    default:
      return connectPage('This connect link is not valid', [`Nothing was connected. ${askForNew}`], 403);
  }
};

/**
 * The row behind a round (connect-round.ts `RoundLinkRow`): a dashboard link's lives in the
 * minting tenant's own dashboard scope and is asked as the minting admin — so it dies when
 * they lose access; a vertical's mailed link lives in the platform's directory and is asked
 * through the control plane as the principal the vertical named. `null` for an in-session
 * platform round, which has none.
 */
function roundLinkRow(env: Env, round: ConnectRound): RoundLinkRow | null {
  if (round.kind === 'platform') {
    const claim = round.claim;
    let cp: ReturnType<typeof controlPlaneFor> | undefined;
    return platformLinkRow(
      round,
      () => (cp ??= controlPlaneFor(env, tenantId.parse(claim.tenantId), principalId.parse(claim.principal))),
      Date.now,
    );
  }
  const claim = round.claim;
  let scope: ReturnType<ScopeHost['getScope']> | undefined;
  const dash = () =>
    (scope ??= hostFor(env).getScope(
      principalId.parse(claim.principal), tenantId.parse(claim.tenantId), scopeId.parse(claim.scopeId),
    ));
  return {
    check: async () => {
      const rows = await walkAll(await dash(), 'dashboard/list-connect-links', {
        appScopeId: claim.appScopeId,
        provider: claim.provider,
      });
      return rows.some((r) => r.id === claim.linkId) ? null : 'unknown';
    },
    consume: async (account) => {
      const result = (await (await dash()).invoke('dashboard/consume-connect-link', {
        linkId: claim.linkId,
        provider: claim.provider,
        ...account,
      })) as ConnectLinkConsume;
      return result.ok ? null : result.reason;
    },
    restore: async () =>
      ((await (await dash()).invoke('dashboard/restore-connect-link', { linkId: claim.linkId })) as { restored: boolean })
        .restored,
  };
}

/**
 * Mint a connect link for this app: the URL behind BOTH the Connect button (the UI
 * navigates straight to it) and "copy connect link" (it is handed to whoever
 * administers the provider — no dashboard login needed to use it). Single-use and
 * revocable via its `dashboard_connect_links` row; the default 7-day life is for the
 * send-it-to-finance case, and a button click spends it within seconds. The claim names the
 * team the PATH named (#2170), so a link minted in one tab never carries another tab's team.
 */
async function mintAppConnectLinkIn(ctx: TeamContext, appScopeId: string, provider: string, ttlMs: number | undefined) {
  const { c, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  const spec = PROVIDERS[provider];
  if (!spec || spec.connectFlow !== 'redirect') throw new HTTPException(404, { message: 'provider has no connect flow' });
  if (!fortnoxConfig(c.env)) throw new HTTPException(503, { message: `${spec.name} connect is not configured on this deployment` });
  // The permission-checked act; the row is written as this principal in the same scope.
  await dash.invoke('dashboard/begin-connection', { provider: spec.provider });
  const row = (await dash.invoke('dashboard/mint-connect-link', {
    provider: spec.provider,
    appScopeId: appRow.app_scope_id,
    ...(ttlMs !== undefined ? { ttlMs } : {}),
  })) as ConnectLinkRow;
  const claim: ConnectLinkClaim = {
    linkId: row.id,
    tenantId: node.tenantId,
    scopeId: node.scopeId,
    appScopeId: appRow.app_scope_id,
    principal: node.principal,
    provider: spec.provider,
    exp: Date.parse(row.expires_at),
  };
  const token = await signClaim(c.env.SESSION_SECRET, CONNECT_LINK_PURPOSE, claim);
  const origin = new URL(c.req.url).origin;
  return {
    ...connectLinkView(row),
    url: `${origin}/api/integrations/${spec.provider}/connect?token=${encodeURIComponent(token)}`,
  };
}

/** The outstanding (unexpired, unrevoked, unused) links for this app + provider. */
async function listAppConnectLinksIn(ctx: TeamContext, appScopeId: string, provider: string) {
  const { c, node } = ctx;
  const { dash, appRow } = await appIntegrationTarget(ctx, appScopeId);
  const spec = PROVIDERS[provider];
  if (!spec) throw new HTTPException(404, { message: 'unknown provider' });
  await dash.invoke('dashboard/begin-connection', { provider: spec.provider });
  const rows = await walkAll(dash, 'dashboard/list-connect-links', {
    appScopeId: appRow.app_scope_id,
    provider: spec.provider,
  });
  // The links the APP itself minted and mailed (connections.md §3.5.4) belong on this card
  // too: a tenant admin must be able to see and kill a link a bureau's staff sent out, and
  // they live in the platform's directory rather than here. Marked `source: 'app'`. A plane
  // that cannot answer leaves the dashboard's own links listed, and says so in the log.
  let appLinks: ReturnType<typeof connectLinkView>[] = [];
  try {
    appLinks = (
      await controlPlaneFor(c.env, node.tenantId, node.principal).listConnectLinks(scopeId.parse(appRow.app_scope_id), {
        provider: spec.provider,
        outstanding: true,
      })
    ).map((l) => ({
      id: l.id,
      provider: l.provider,
      appScopeId: appRow.app_scope_id,
      status: l.status,
      createdBy: l.createdBy,
      createdAt: l.createdAt,
      expiresAt: l.expiresAt,
    }));
  } catch (e) {
    console.error('app connect-link list failed', e);
  }
  return {
    links: [
      ...rows.map((r) => ({ ...connectLinkView(r), source: 'dashboard' as const })),
      ...appLinks.map((l) => ({ ...l, source: 'app' as const })),
    ],
  };
}

/** Revoke an outstanding link — the signature it rides becomes worthless. Idempotent. */
async function revokeAppConnectLinkIn(ctx: TeamContext, appScopeId: string, provider: string, id: string) {
  const { c, node } = ctx;
  const dash = await teamScope(ctx);
  const spec = PROVIDERS[provider];
  if (!spec) throw new HTTPException(404, { message: 'unknown provider' });
  await dash.invoke('dashboard/begin-connection', { provider: spec.provider });
  const result = (await dash.invoke('dashboard/revoke-connect-link', { linkId: id })) as { status: string } | null;
  if (result) return { revoked: id };
  // Not one of the dashboard's own: it may be a link the app minted (§3.5.4), held by the
  // platform under this app's scope — which is the only scope this route lets it name, so an
  // id from another app, or another tenant, is a 404 there as it is here.
  const appScope = scopeId.safeParse(appScopeId);
  const linkId = connectLinkId.safeParse(id);
  if (appScope.success && linkId.success && (await appByScopeId(dash, appScope.data))) {
    if (await controlPlaneFor(c.env, node.tenantId, node.principal).revokeConnectLink(appScope.data, linkId.data)) {
      return { revoked: id };
    }
  }
  throw new HTTPException(404, { message: 'unknown link' });
}

/**
 * A round that verifies under nothing, on a deployment with no usable connect-state key.
 * Said as a deployment fact (the token is not judged), so an operator reading it knows what
 * to set, and nothing is connected.
 */
const connectRoundsNotConfigured = (): Response =>
  connectPage('Connect is not configured', [
    'This deployment cannot check a provider connect round yet. Nothing was connected.',
  ], 503);

/**
 * A connect link's landing: verify the signature, check the row still stands, and
 * hand the browser to Fortnox's consent screen. NO session — the recipient is often
 * not a dashboard member. The row is NOT consumed here (a preview fetcher or a
 * curious click must not burn the link); consumption happens at the callback, when
 * a consent actually came back.
 */
app.get('/api/integrations/:provider/connect', async (c) => {
  const spec = PROVIDERS[c.req.param('provider')];
  if (!spec || spec.connectFlow !== 'redirect') throw new HTTPException(404, { message: 'provider has no connect flow' });
  const round = await resolveConnectRound(c.env, c.req.query('token') ?? '', Date.now());
  if (!round && !platformRoundsConfigured(c.env)) return connectRoundsNotConfigured();
  if (!round || round.claim.provider !== spec.provider) {
    return connectPage('This connect link is not valid', [
      'The link is malformed, has expired or is no longer accepted. Ask whoever sent it to you for a new one.',
    ], 403);
  }
  const cfg = fortnoxConfig(c.env);
  if (!cfg) {
    return connectPage('Fortnox connect is not configured', [
      'This deployment holds no Fortnox integration credentials. Nothing was connected.',
    ], 503);
  }
  // A round backed by a row — a dashboard link, or a vertical's mailed link — must still
  // stand: a revoked or spent link refuses HERE, before Fortnox ever shows a consent screen
  // for it. Asked, never spent. An in-session platform round has no row to ask: its
  // signature and its few minutes of life are the whole of its liveness. A dashboard link
  // whose minting admin lost access (or whose scope is gone) dies with that access — the
  // check fails, and fails closed.
  const refused = await linkRefusalAtLanding(roundLinkRow(c.env, round));
  if (refused) {
    // A vertical that named a return renders its own copy from `?error=`, as for every
    // other refusal of its rounds.
    const back = connectReturn(round, { error: `link_${refused}` });
    if (back) return c.redirect(back);
    return connectLinkRefusal(refused, linkSenderOf(round));
  }
  const origin = new URL(c.req.url).origin;
  return c.redirect(
    fortnoxConsentUrl({
      clientId: cfg.clientId,
      redirectUri: `${origin}/api/integrations/fortnox/callback`,
      scopes: cfg.scopes,
      state: c.req.query('token')!,
      ...(cfg.oauthBase ? { oauthBase: cfg.oauthBase } : {}),
    }),
  );
});

/**
 * The consent callback. State is judged FIRST — nothing that fails to prove it
 * belongs to a minted round can decide anything, including whether a reported error
 * is real (the same law as the local connect script). Then, in order: exchange the
 * code and assemble the credential (`completeFortnoxConsent` — the shipped sequence,
 * client-credentials premise proven included), consume the link row (single-use is
 * decided here, atomically), and relay the sealed triple to the platform's connection
 * store exactly as the paste-credential path does — restoring the link if that store
 * fails, so a platform hiccup costs a retry rather than a fresh link. The closing
 * screen names WHICH
 * company was attached — the check that catches a consent granted while signed into
 * the wrong company.
 */
app.get('/api/integrations/fortnox/callback', async (c) => {
  const round = await resolveConnectRound(c.env, c.req.query('state') ?? '', Date.now());
  if (!round && !platformRoundsConfigured(c.env)) return connectRoundsNotConfigured();
  if (!round || round.claim.provider !== 'fortnox') {
    return connectPage('Not a connect round this platform started', [
      'The callback carried no valid state. Nothing was connected.',
    ], 403);
  }
  const claim = round.claim;
  // A round that started in a vertical ends there too, refusals included — otherwise the
  // one screen a bureau's staff see when something goes wrong is a dashboard page telling
  // them to contact an administrator they do not have. The vertical renders its own copy
  // from `?error=`; the reason is a stable slug, never the provider's prose, which is
  // logged and shown on the platform's own page instead.
  const bounce = (reason: string): Response | null => {
    const back = connectReturn(round, { error: reason });
    return back ? c.redirect(back) : null;
  };

  const oauthError = c.req.query('error');
  if (oauthError) {
    return bounce('declined') ?? connectPage('Fortnox declined the connection', [
      `Fortnox answered: <strong>${escapeHtml(oauthError)}</strong> ${escapeHtml(c.req.query('error_description') ?? '')}`,
      'Nothing was connected. The link is still usable — you can try again.',
    ], 400);
  }
  const code = c.req.query('code');
  if (!code) {
    return bounce('no_code') ?? connectPage('Missing consent code', ['The callback carried no code. Nothing was connected.'], 400);
  }
  const cfg = fortnoxConfig(c.env);
  if (!cfg) {
    return bounce('not_configured') ?? connectPage('Fortnox connect is not configured', [
      'This deployment holds no Fortnox integration credentials. Nothing was connected.',
    ], 503);
  }

  const origin = new URL(c.req.url).origin;
  let completion;
  try {
    completion = await completeFortnoxConsent({
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
      code,
      redirectUri: `${origin}/api/integrations/fortnox/callback`,
      // The kernel's, not the bare global: the connector calls this as `input.fetch(…)`,
      // and workerd refuses the global `fetch` invoked with any other receiver ("Illegal
      // invocation") — before a byte leaves the runtime. Node's fetch does not care,
      // which is why every local round passed and every hosted round failed (#1291).
      fetch: globalFetch,
      ...(cfg.oauthBase ? { oauthBase: cfg.oauthBase } : {}),
      ...(cfg.apiBase ? { apiBase: cfg.apiBase } : {}),
    });
  } catch (e) {
    // The page below deliberately shows only Fortnox's own words; everything else —
    // a thrown fetch, a schema refusal — is invisible without this line. Name and
    // message spelled out: Workers Logs kept only the stack frames of an Error
    // argument, which is how the first hosted failure logged WHERE but not WHAT.
    console.error(
      'fortnox consent completion failed',
      e instanceof Error ? `${e.name}: ${e.message}` : String(e),
      e,
    );
    const detail = e instanceof FortnoxApiError
      ? e.message
      : `the exchange with Fortnox failed (${e instanceof Error ? e.name : typeof e})`;
    return bounce('exchange_failed') ?? connectPage('The connection could not be completed', [
      escapeHtml(detail),
      'Nothing was connected. A reloaded tab spends its code — open the connect link again to retry.',
    ], 400);
  }

  // Consume BEFORE storing, restore if the store fails (`settleConsent`): of two racing
  // callbacks for one link exactly one gets past the spend, and a revoked link never
  // reaches the store. That holds for a dashboard link and a vertical's mailed link alike —
  // only where the row lives differs (`roundLinkRow`).
  //
  // An in-session platform round has no row, so there is nothing to consume and nothing to
  // race for: two callbacks would carry the same consent code, and the second one is already
  // dead at Fortnox. What a replay could do instead is re-consent the SAME company — which
  // the store's account leg turns into a rotation of that one connection rather than a
  // duplicate (#1267), so the harm the row was guarding against does not exist there.
  const sender = linkSenderOf(round);
  const label = completion.company.CompanyName
    ? `Fortnox — ${completion.company.CompanyName}`
    : 'Fortnox';
  // #3410: a round the vertical asked for as the scope's OWN connection is stored as that scope's
  // and bound to it alone. The control plane takes the scope, provider and principal from the
  // signed state, which it verifies again, so this worker relays the state rather than vouching
  // for it. `unbound` is set when it was stored and the scope's landing refused the binding.
  const scopeOwn = round.kind === 'platform' && round.claim.owner === 'scope';
  let unbound: string | undefined;
  const settled = await settleConsent(
    roundLinkRow(c.env, round),
    {
      accountRef: completion.secret.tenantId,
      ...(completion.company.CompanyName ? { accountLabel: completion.company.CompanyName } : {}),
    },
    async () => {
      const cp = controlPlaneFor(c.env, tenantId.parse(claim.tenantId), principalId.parse(claim.principal));
      if (scopeOwn) {
        const stored = await cp.upsertConsentedConnection({
          state: c.req.query('state') ?? '',
          label,
          externalAccountRef: completion.secret.tenantId,
          secret: completion.secret as unknown as Record<string, string>,
        });
        if (!stored.bound) unbound = stored.bindRefusal ?? 'the binding was refused';
        return;
      }
      // #977: the round's own principal — who authorized it — is the person the row names.
      await cp.upsertConnection({
        // A link round names the app it was minted for; a platform round names the scope
        // whose own operation authorized it. Either way the control plane re-derives the
        // VERTICAL from this scope rather than trusting the state — so a forged or replayed
        // claim still cannot land a credential anywhere but that scope's own vertical.
        scopeId: scopeId.parse(connectionScopeOf(round)),
        provider: 'fortnox',
        label,
        // The DatabaseNumber keys the connection (the plane's fourth upsert leg): a
        // bureau consenting 200 client companies gets 200 connections, and re-consenting
        // the SAME company still rotates its one row in place.
        externalAccountRef: completion.secret.tenantId,
        secret: completion.secret as unknown as Record<string, string>,
        grants: [],
        createdBy: claim.principal,
      });
    },
  );
  if (!settled.ok && settled.at === 'consume') {
    return bounce(`link_${settled.reason}`) ?? connectLinkRefusal(settled.reason, sender);
  }
  if (!settled.ok) {
    // The link was un-spent if it could be (best effort): the consent's code is gone either
    // way, but the LINK still stands, so opening it again starts a fresh consent round. An
    // in-session round spent nothing — its retry is the vertical minting another URL.
    console.error('fortnox connection store failed', settled.error);
    const detail = settled.error instanceof ControlPlaneError ? settled.error.message : 'storing the credential failed';
    const back = connectReturn(round, { error: 'store_failed' });
    if (back) return c.redirect(back);
    return connectPage('The credential could not be stored', [
      escapeHtml(detail),
      'The Fortnox consent went through, but no connection was saved.' +
        (settled.restored
          ? ' The connect link is still usable — open it again to retry.'
          : sender === 'sender'
            ? ' Ask whoever sent you the link for a new one and try again.'
            : ' Ask your Substrat administrator for a new link and try again.'),
    ], 503);
  }

  // A platform round came FROM a vertical's screen and belongs back on it: the person
  // never chose to be on app.substrat.net, and leaving them on a page whose only advice
  // is "tell your Substrat administrator" strands them outside the product they were
  // using. The return carries what the vertical cannot otherwise know yet — which of its
  // client rows this was for, and which company actually consented, which is the check
  // that catches a consent granted while signed into the wrong Fortnox company.
  // #2422: a company's administrator can approve fewer scopes than were asked for (a module the
  // company has no licence for, say). The connection is stored — its keys work — and the person
  // still here is told what is missing; the connection view shows "needs re-consent" until a
  // round grants it. Unknown when Fortnox named no scopes, which says nothing.
  if (unbound) {
    // Stored, so the company is connected, but nothing lands for the scope yet: the vertical is told
    // so it can ask again, and the next round for this company rotates the connection and binds it.
    console.error('fortnox scope connection stored but not bound', unbound);
    const back = connectReturn(round, { error: 'bind_failed', account: completion.secret.tenantId });
    if (back) return c.redirect(back);
    return connectPage('The company is connected, but its books will not sync yet', [
      `Fortnox company <strong>${escapeHtml(completion.company.CompanyName || '(unnamed)')}</strong> was saved, ` +
        'but the app it was connected from could not start receiving its books:',
      escapeHtml(unbound),
      'Connect it again from the app once that is fixed. The saved connection is reused.',
    ], 409);
  }
  const granted = completion.grantedScopes;
  const missing = granted === null ? [] : cfg.scopes.filter((scope) => !granted.includes(scope));
  const back = connectReturn(round, {
    connected: '1',
    account: completion.secret.tenantId,
    ...(completion.company.CompanyName ? { company: completion.company.CompanyName } : {}),
    ...(missing.length > 0 ? { missing: missing.join(' ') } : {}),
  });
  if (back) return c.redirect(back);

  // connectPage escapes the title itself — escaping here again would render &amp;amp;.
  return connectPage(`${completion.company.CompanyName || 'Your company'} is connected`, [
    `Fortnox company <strong>${escapeHtml(completion.company.CompanyName || '(unnamed)')}</strong>` +
      ` (org.nr ${escapeHtml(completion.company.OrganizationNumber || '—')},` +
      ` database ${escapeHtml(completion.secret.tenantId)}) is now connected to Substrat.` +
      (completion.financialYears === null
        ? ''
        : ` ${completion.financialYears} financial year${completion.financialYears === 1 ? '' : 's'} readable.`),
    ...(missing.length > 0
      ? [
          `<strong>Fortnox granted fewer permissions than were asked for.</strong> Missing: ` +
            `${missing.map((scope) => escapeHtml(scope)).join(', ')}. The connection is saved, but what needs ` +
            'them will not run until the company approves them in a new consent round: Re-consent in the ' +
            "dashboard's connection view, or a new connect link. The company may first need the matching Fortnox licence.",
        ]
      : []),
    sender === 'sender'
      ? 'If this is not the company you meant to connect, tell whoever sent you the link — they can disconnect it.'
      : 'If this is not the company you meant to connect, tell your Substrat administrator — they can disconnect it from the dashboard.',
    'You can close this tab.',
  ]);
});

/** One of the team's own apps by scope id, or the 404 every hostname route answers for one that is not. */
async function ownAppRow({ host, node }: TeamContext, appScopeId: string): Promise<DashboardAppRow> {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  return appRow;
}

/**
 * The app's hostname bindings (the Domains tab; K-26 multi-surface). One scope can
 * front more than one app — the hostname decides which surface the vertical serves
 * (`readRoutedNode(...).surface`), so giving a surface a URL is exactly a binding.
 * Lists the bindings plus the vertical's DECLARED surfaces (registry ladder,
 * same as the env-spec: pushed verticals declare them in package.json `substrat.surfaces`)
 * so the UI offers a picker; free text stays valid — the declaration is UX, not contract.
 */
async function listAppHostnamesIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;
  const appRow = await ownAppRow(ctx, appScopeId);
  const bindings = await listAppHostnames(host, {
    node,
    appScopeId: scopeId.parse(appRow.app_scope_id),
    controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
  });
  // A custom domain the control plane's cron activated since the last read: its client URIs
  // go to the issuer now, so the person watching it turn active can sign in on it (#2904).
  syncAppIssuerIn(ctx, appRow.app_scope_id, { mcp: false });
  // Declared surfaces: local registry first, then the shared plane's catalog for a
  // vertical pushed there — the same lookup ladder the Env tab's spec uses.
  const registered = (await readCatalog(host.admin, STAFF)).find((v) => v.slug === appRow.vertical_slug);
  let surfaces = registered?.surfaces;
  if (!surfaces) {
    const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
    const remote = (await cp.listCatalog()).find((v) => v.slug === appRow.vertical_slug);
    surfaces = remote?.surfaces ?? [];
  }
  return { bindings, surfaces, defaultHostname: appRow.hostname };
}

/**
 * A refused permission, by its code (#113): the kernel's own check, or the plane's 403 relayed.
 * Either keeps its 403 through `onError` rather than being folded into a route's 409. `forbidden` is
 * the kernel's refusal of a staff session, at an operation that declares `impersonation: 'refused'`.
 */
const isPermissionDenial = (e: unknown): boolean =>
  errorCodeOf(e) === 'permission_denied' || errorCodeOf(e) === 'forbidden' || (e instanceof ControlPlaneError && e.problemCode === 'permission_denied');

/**
 * Bind a hostname to a surface of this app. A platform hostname (`domain` omitted)
 * is minted from the app's own label and lands ACTIVE — it rides the wildcard cert.
 * A custom domain lands PENDING and walks the §4.2 lifecycle. Same authority as
 * managing the app; recorded on the activity trail (`hostname-bound`).
 */
async function addAppHostnameIn(
  ctx: TeamContext,
  appScopeId: string,
  body: { surface: string; domain?: string },
) {
  const { c, host, node } = ctx;
  const appRow = await ownAppRow(ctx, appScopeId);
  try {
    const row = await addAppHostname(host, {
      node,
      appScopeId: scopeId.parse(appRow.app_scope_id),
      surface: body.surface,
      ...(body.domain ? { customDomain: body.domain } : {}),
      appHostname: appRow.hostname,
      ...ownBaseDomain(c.env),
      platformBases: parsePlatformBaseDomains(c.env.PLATFORM_BASE_DOMAINS),
      controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
    });
    // A custom domain is not active yet; the Domains tab's read delivers it once it is.
    if (row.status === 'active') syncAppIssuerIn(ctx, appRow.app_scope_id, { mcp: true });
    return row;
  } catch (e) {
    if (isPermissionDenial(e)) throw e;
    throw new HTTPException(409, { message: e instanceof Error ? e.message : 'could not bind hostname' });
  }
}

/** Unbind one hostname. The app's default hostname is refused (409) — deleting the app retires it. */
async function removeAppHostnameIn(ctx: TeamContext, appScopeId: string, hostname: string): Promise<{ deleted: string }> {
  const { c, host, node } = ctx;
  const appRow = await ownAppRow(ctx, appScopeId);
  try {
    await removeAppHostname(host, {
      node,
      appScopeId: scopeId.parse(appRow.app_scope_id),
      hostname,
      defaultHostname: appRow.hostname,
      ...installBaseDomain(c.env),
      controlPlane: controlPlaneFor(c.env, node.tenantId, node.principal),
    });
  } catch (e) {
    if (isPermissionDenial(e)) throw e;
    const message = e instanceof Error ? e.message : 'could not unbind hostname';
    // `not_found` is the hostname not being bound to this app (both narrowings type it).
    throw new HTTPException(errorCodeOf(e) === 'not_found' ? 404 : 409, { message });
  }
  syncAppIssuerIn(ctx, appRow.app_scope_id, { mcp: true });
  return { deleted: hostname.toLowerCase() };
}

/**
 * The app's Identity choice (vertical-auth-detach.md §2.4) as authored at install or
 * updated since — clientSecret redacted (write-only), `auth: null` ⇒ the vertical's
 * builtin sign-in. The callback URL rides along so a user registering the client at an
 * external issuer can copy it from the same card.
 */
/**
 * The app's OWNER SEAT (#925): whether anyone has signed in to claim the instance, and
 * whether the plain first sign-in can still do so. This is the fact that used to be
 * invisible — a provisioned app with an empty seat reachable by whoever signed in first,
 * and nothing anywhere saying so. The seat lives in the app's own identity directory,
 * which only its deployment can read — so the answer comes back through the plane.
 */
async function appOwnerSeatIn({ c, host, node }: TeamContext, appScopeId: string) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const { scope } = await resolveBrowsableScope(dash, controlPlaneFor(c.env, node.tenantId, node.principal), appScopeId);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cp.ownerSeat(scope);
}

/**
 * Mint a claim link for the app's unclaimed owner seat (#925) — what the installer uses once
 * the first-sign-in window has closed. Shown once; never stored here or on the platform.
 * The app must be the path team's own, and the caller must hold its owner/admin dashboard role.
 */
async function appOwnerClaimIn({ c, host, node }: TeamContext, appScopeId: string) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const { scope } = await resolveBrowsableScope(dash, controlPlaneFor(c.env, node.tenantId, node.principal), appScopeId);
  // A claim link can seat an owner, so minting it uses the existing owner/admin gate.
  await dash.invoke('dashboard/authorize-restore', {});
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cp.mintOwnerClaim(scope);
}

/**
 * The app's MEMBERS (#1150): who works in an installed vertical, invited, moved and removed
 * from here. The roster and every change live in the app's own deployment, so each route goes
 * through the plane, which names the scope (K-3) and the signed-in person — the client is
 * minted for `node.principal` — and the vertical bounds every change by what THAT person holds
 * in the app (§5.1). A teammate who holds nothing there sees the roster and changes nothing.
 * Authorized like every other app-scoped route first: the app must be the team's own.
 */
async function appMembersTarget({ c, host, node }: TeamContext, appScopeId: string) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const { scope } = await resolveBrowsableScope(dash, controlPlaneFor(c.env, node.tenantId, node.principal), appScopeId);
  return { scope, cp: controlPlaneFor(c.env, node.tenantId, node.principal) };
}

async function appMembersIn(ctx: TeamContext, appScopeId: string) {
  const { scope, cp } = await appMembersTarget(ctx, appScopeId);
  return cp.listMembers(scope);
}

async function appInviteMemberIn(ctx: TeamContext, appScopeId: string, body: z.infer<typeof memberInviteInput>) {
  const { scope, cp } = await appMembersTarget(ctx, appScopeId);
  return cp.inviteMember(scope, body);
}

async function appChangeMemberRoleIn(ctx: TeamContext, appScopeId: string, principal: string, body: z.infer<typeof memberRoleInput>) {
  const { scope, cp } = await appMembersTarget(ctx, appScopeId);
  return cp.changeMemberRole(scope, principalId.parse(principal), body);
}

async function appRemoveMemberIn(ctx: TeamContext, appScopeId: string, principal: string) {
  const { scope, cp } = await appMembersTarget(ctx, appScopeId);
  return cp.removeMember(scope, principalId.parse(principal));
}

async function getAppAuthIn({ c, host, node }: TeamContext, appScopeId: string) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const auth = await dash.invoke<AppAuthView | null>('dashboard/get-app-auth', { appScopeId: appRow.app_scope_id });
  // The callback URL derives from the app's hostname. Prefer the stored column, but fall
  // back to the live router bindings so a null column (a bind whose activation step threw
  // during provisioning) doesn't hide the URL the app is actually reachable at.
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const hostname = await resolveDefaultHostname(host, {
    node,
    appScopeId: scopeId.parse(appRow.app_scope_id),
    stored: appRow.hostname,
    controlPlane: cp,
  });
  return { auth, callbackUrl: hostname ? `https://${hostname}/api/auth/callback` : null };
}

/** The team's list of outside apps for one of its apps (#4395); 404 for an app the team does not hold. */
async function getAppOutsideClientsIn({ host, node }: TeamContext, appScopeId: string): Promise<OutsideClientsView> {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  return outsideClientsOf(dash, appRow.app_scope_id);
}

/**
 * Save which outside apps may reach one of the team's apps' API (#4395, `outside-clients.ts`), then
 * deliver it, with the app's resources, to the team auth-server the app signs in with. The module
 * operation checks the same key as the app's sign-in settings and refuses an app the team does not
 * hold; an app outside this team is a 404 here before anything is written or sent.
 *
 * Saved and not applied when the app signs in anywhere else: a hand-configured issuer decides who
 * may call the API by its own `audience` setting, and the list follows the app to a team auth-server
 * when its Identity moves there (`setAppAuthIn`, and the Apps list's reconcile).
 */
async function setAppOutsideClientsIn(
  { c, host, node }: TeamContext,
  appScopeId: string,
  clientIds: string[],
): Promise<OutsideClientsView & { delivered: boolean; note?: string }> {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  const appRow = apps.find((a) => a.app_scope_id === appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const saved = await dash.invoke<OutsideClientsView>('dashboard/set-app-outside-clients', {
    appScopeId: appRow.app_scope_id,
    clientIds,
  });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const issuer = await mcpIssuerOf(dash, appRow.app_scope_id, await teamIssuersFor(host, cp, apps));
  if (!issuer) {
    return {
      ...saved,
      delivered: false,
      note: 'Saved. It applies once this app signs in with one of the team’s auth servers; any other issuer decides for itself who may call the API.',
    };
  }
  try {
    const { api } = await registerAppMcpResources(cp, {
      appScopeId: scopeId.parse(appRow.app_scope_id),
      issuerScopeId: issuer,
      outsideClients: saved.clientIds,
    });
    if (!api) {
      // The issuer is a release that does not enforce the list and the person's consent, so it is
      // given neither the list nor the API resource (`issuerEnforcesOutsideApi`). Once it is
      // updated, the Apps list's reconcile delivers the list saved here.
      return { ...saved, delivered: false, note: OUTSIDE_CLIENTS_NOT_APPLIED_YET };
    }
    return { ...saved, delivered: true };
  } catch (e) {
    return { ...saved, delivered: false, note: `Saved, but not applied: ${e instanceof Error ? e.message : String(e)}. Save again to retry.` };
  }
}

/** What a save answers while the team's auth server is too old to apply the list (#4395). */
const OUTSIDE_CLIENTS_NOT_APPLIED_YET =
  'Saved, but not applied yet: the team’s auth server runs a version that cannot apply this list. No outside app can call the API until it is updated, and then the list applies without saving again.';

/**
 * Update the app's Identity choice. Authors the record first (a blank clientSecret
 * keeps the stored one), then DELIVERS it to the running scope — and reports honestly:
 * `delivered: false` with a readable note when the app's deployment cannot receive
 * live config (its 501), instead of failing the save or pretending it applied.
 */
async function setAppAuthIn({ c, host, node }: TeamContext, appScopeId: string, body: z.infer<typeof appAuthChoiceBody>) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  // The choice may name another of the team's apps as the issuer, and the MCP registration below
  // is moved between the team's auth-servers: both read every app, so the addressed one comes
  // out of the same walk rather than a second read.
  const apps = await allApps(dash);
  const appRow = apps.find((a) => a.app_scope_id === appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const providerSlugs = await oidcProviderSlugsFor(host, cp);
  const choice = resolveAuthChoice(body, apps, providerSlugs);
  // Prefer the stored column, but fall back to the live router bindings: an app can be
  // fully reachable while its dashboard column is null (a bind whose activation step threw
  // during provisioning), and refusing the save on that stale bookkeeping is the #294 bug.
  const hostname = await resolveDefaultHostname(host, {
    node,
    appScopeId: scopeId.parse(appRow.app_scope_id),
    stored: appRow.hostname,
    controlPlane: cp,
  });
  if (!hostname) {
    throw new HTTPException(400, { message: 'this app has no hostname yet, so the OIDC callback URL cannot be formed' });
  }
  const config = await authConfigFor(choice, {
    appName: appRow.name,
    redirectUri: `https://${hostname}/api/auth/callback`,
  });
  // Which team auth-server the app's MCP endpoint is registered at NOW, read before the
  // new choice overwrites it (#1619): an Identity change clears it there.
  const issuers = await teamIssuers(apps, (a) => providerSlugs.has(a.vertical_slug), cp);
  const previousIssuer = await mcpIssuerOf(dash, appRow.app_scope_id, issuers);
  // Author first — the merged config (stored secret filled in) is what gets delivered.
  const merged = (await dash.invoke('dashboard/set-app-auth', {
    appScopeId: appRow.app_scope_id,
    config,
  })) as Record<string, string>;
  // Which team auth-server the app signs in with NOW, if any: the MCP registration moves
  // there below, and the app is told its issuer is shared (#1683) in the same delivery as
  // the choice itself, so it never runs a team issuer's login without the marker.
  const nextIssuer =
    choice.source === 'auth-server' && choice.issuerScopeId
      ? choice.issuerScopeId
      : issuerFor(merged.issuer, issuers)?.scopeId;
  let delivered = false;
  let note: string | undefined;
  try {
    await cp.configureInstance(scopeId.parse(appRow.app_scope_id), [
      { key: 'substrat:auth', value: JSON.stringify(merged) },
      sharedIssuerEntry(isSharedIssuer({ source: choice.source, issuer: merged.issuer }, issuers)),
    ]);
    delivered = true;
  } catch (e) {
    note =
      e instanceof ControlPlaneError && e.status === 501
        ? `Saved, but not applied: this app's deployment cannot receive auth settings while running (no live-config support). It applies once the vertical adds /internal/configure.`
        : `Saved, but not applied: ${e instanceof Error ? e.message : String(e)}`;
  }
  // Move the MCP registration with the identity (#1619): registered at the issuer the app
  // now signs in with, if that is a team auth-server, and cleared at the one it left.
  // Best-effort, like the install's: the save above is what the caller asked for, and the
  // Apps list's reconcile converges whatever this did not.
  const appScope = scopeId.parse(appRow.app_scope_id);
  // Independent of each other: a register that failed must not leave the old issuer minting.
  const settle = (work: Promise<unknown>) =>
    work.catch((e: unknown) =>
      console.error('dashboard: MCP resource registration failed', e instanceof Error ? e.message : String(e)),
    );
  // The team's list of outside apps goes with it (#4395), so the new issuer holds it from the start.
  if (nextIssuer) {
    await settle(
      outsideClientsOf(dash, appScope).then(({ clientIds }) =>
        registerAppMcpResources(cp, { appScopeId: appScope, issuerScopeId: nextIssuer, outsideClients: clientIds }),
      ),
    );
  }
  if (previousIssuer && previousIssuer !== nextIssuer) {
    await settle(clearAppMcpResources(cp, { appScopeId: appScope, issuerScopeId: previousIssuer }));
  }
  // The client URIs move the same way (#2904): the new client carries every hostname, and the
  // issuer the app left takes its URIs off the old one.
  if (nextIssuer && merged.clientId) {
    await settleClientRedirects(cp, { appScopeId: appScope, issuerScopeId: nextIssuer, clientId: merged.clientId });
  }
  if (previousIssuer && previousIssuer !== nextIssuer) {
    await settleClientRedirects(cp, { appScopeId: appScope, issuerScopeId: previousIssuer, clientId: null });
  }
  // The machine client moves too (#3134): removed at the auth-server the app left, and settled where
  // it signs in now, which the delivery above recorded, so only once that landed.
  if (previousIssuer && previousIssuer !== nextIssuer) await removeMachineClientAt(cp, appScope, previousIssuer);
  if (delivered) await settleMachineClient(cp, appScope);
  // An install that failed at this step is finished by the choice: Retry then marks the app active.
  // Only once the choice truly reached the app, and never for an app whose deletion has begun. When that
  // leaves no install step open and the scope is running, the app is whole and is marked active here.
  if (delivered && appRow.status === 'failed' && appRow.provision_result !== DELETE_UNFINISHED) {
    const whole = await settleIdentityStep(dash, appScope).catch(() => false);
    if (whole && (await retryGroundOf(cp, appScope)).kind === 'in-place') {
      await dash.invoke('dashboard/mark-app-active', { appScopeId: appScope }).catch(() => {});
    }
  }
  return { delivered, ...(note ? { note } : {}) };
}

// The app lifecycle writes — install, remove, retry, resume (#2170) — are declared routes
// under `/api/teams/:teamId` (`routes.ts`); each is a function of the team the path names.

/**
 * The address an install reserves the new app's owner seat for (#3723): the caller's own, and only
 * when their issuer verified it. Stricter than `identifyEmail` on purpose: the deployment-wide
 * opt-out for unverified addresses does not reach this, because whoever later verifies the address
 * at the app's issuer takes the seat. Undefined means the install opens today's first-sign-in window.
 */
async function installerAddress(c: Context<{ Bindings: Env }>): Promise<string | undefined> {
  const user = await signedInUser(c);
  return user?.email && emailRefusalOf(user) === null ? user.email : undefined;
}

/** Create an app — provisioned into the team's tenant, authorized in-scope. */
/**
 * The domain an install's hostname is minted under. Every write that names an app passes it, since
 * `createApp`'s own default is production's domain; a deployment that states none is refused (#4245).
 */
function installBaseDomain(env: Env): { baseDomain: string } {
  return { baseDomain: platformHostnameDomain(env) };
}

/**
 * The same domain for a name derived from an app's own. Unlike an install it refuses nothing when unset:
 * the app has a name to derive from, and an update or a copy does not fail for want of a second one.
 */
function ownBaseDomain(env: Env): { baseDomain?: string } {
  const baseDomain = env.PLATFORM_HOSTNAME_DOMAIN?.trim().toLowerCase();
  return baseDomain ? { baseDomain } : {};
}

async function installAppIn({ c, host, node }: TeamContext, body: z.infer<typeof installAppInput>): Promise<DashboardAppRow> {
  // Provision on the shared control plane through the tenant-narrowed seam, so the app
  // is reachable via the router.
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // The install kill-switch, on this deployment's own registry — the plane enforces it
  // again on its instances route: a blocked vertical takes no new installs.
  const registeredVertical = (await readCatalog(host.admin, STAFF)).find((v) => v.slug === body.verticalSlug);
  if (registeredVertical?.installsBlocked) {
    throw new HTTPException(403, { message: `new installs of '${body.verticalSlug}' are blocked` });
  }
  // A catalog entry nothing serves is refused before anything is granted or recorded.
  if (CATALOG[body.verticalSlug]?.connected === false) {
    throw new HTTPException(400, { message: `'${CATALOG[body.verticalSlug]!.name}' is not available to install` });
  }
  const { entitlements, ownerGrants, envSpec, issuer } = await installSpecFor(host, body.verticalSlug, cp);
  // The install form's config, narrowed to the DECLARED spec (#426): the spec is the
  // allow-list, and it also carries the secret flag the authoring store needs — the
  // client never gets to say what is or isn't a secret.
  const appConfig = envSpec
    .filter((s) => (body.config?.[s.key] ?? '') !== '')
    .map((s) => ({ key: s.key, value: body.config![s.key]!, secret: s.secret }));
  for (const [key, value] of Object.entries(body.config ?? {})) {
    if (value && !appConfig.some((entry) => entry.key === key)) {
      throw new HTTPException(400, { message: 'Setting no longer declared: ' + key + '. Refresh the install form.' });
    }
  }
  for (const field of envSpec) {
    if (field.required && !body.config?.[field.key]?.trim()) {
      throw new HTTPException(400, { message: 'Missing required setting: ' + field.key });
    }
  }
  if (issuer) {
    for (const key of ['ADMIN_EMAIL', 'ADMIN_PASSWORD']) {
      if (!appConfig.some((e) => e.key === key && e.value.trim() && (key !== 'ADMIN_PASSWORD' || e.secret))) {
        throw new HTTPException(400, { message: 'Missing required setting: ' + key + '. Refresh the install form and enter it again.' });
      }
    }
    validateIssuerSetup(appConfig);
  }
  validateModelEntries(envSpec, appConfig);
  // App-contracts §6: an install whose contract uses the binding would refuse is refused here, after its
  // own input is judged and before anything is made, rather than installed and left unbound.
  const choice = await installChoiceIn(cp, node.tenantId, body.verticalSlug, body);
  if (choice.refused) throw new HTTPException(409, { message: `${choice.refused.code}: ${choice.refused.message}` });
  // The team's human handle, suffixed into the default hostname
  // (`callout-sesamy.global.substrat.run`). From the TEAM record, not the user.
  const team = await host.admin.getTenant(STAFF, node.tenantId);
  const teamHandle = team?.name ? slugify(team.name) : undefined;
  // The Identity choice (vertical-auth-detach.md §2.4), resolved to a concrete issuer
  // (`resolveAuthChoice` above — an auth-server pick must be one of the caller's own).
  let appAuth: AppAuthChoice | undefined;
  let installIssuers: TeamIssuer[] = [];
  if (body.auth) {
    const apps = await allApps(await host.getScope(node.principal, node.tenantId, node.scopeId));
    const providers = body.auth.source === 'auth-server' ? await oidcProviderSlugsFor(host, cp) : new Set<string>();
    appAuth = resolveAuthChoice(body.auth, apps, providers);
    // The team's auth-servers, so an EXTERNAL pick whose URL is one of them is still
    // marked shared at install (#1683), exactly as an Identity change marks it.
    installIssuers = await teamIssuersFor(host, cp, apps);
  }
  return createApp(host, {
    issuer,
    installBox: secretBoxFor(c.env),
    node,
    appScopeId: scopeId.parse(ulid()),
    verticalSlug: body.verticalSlug,
    name: body.name,
    appEntitlements: entitlements,
    appOwnerGrants: ownerGrants,
    teamHandle,
    ...installBaseDomain(c.env),
    controlPlane: cp,
    // The TEAM's name, never the login's — this seeds the shared directory's tenant
    // row, which the CLI's workspace picker displays.
    tenantName: team?.name ?? 'Workspace',
    ...(appAuth ? { appAuth, teamIssuers: installIssuers } : {}),
    ...(appConfig.length > 0 ? { appConfig } : {}),
    modelKeys: envSpec.filter((s) => s.kind === 'model').map((s) => s.key),
    ownerEmail: await installerAddress(c),
    ...(choice.peopleMaster ? { peopleMaster: scopeId.parse(choice.peopleMaster) } : {}),
    ...(choice.contracts ? { contracts: choice.contracts } : {}),
  });
}

/**
 * K-63: where a new install of `verticalSlug` would take its people from, for the install form and
 * the resume to offer a choice when the team has several installs of the master. The master is read
 * from the control plane's install preflight (#3611), from the version an install would bind; the
 * candidates are the team's live installs of it, the same set the control plane binds from and the
 * app's peers panel offers. A control plane without the preflight (404, 501), or an app this team may
 * not read, offers no choice: the install then binds as it would without one.
 */
async function peopleMasterChoicesIn({ c, node }: TeamContext, verticalSlug: string): Promise<z.infer<typeof peopleMasterChoices>> {
  return (await installChoicesOn(controlPlaneFor(c.env, node.tenantId, node.principal), verticalSlug, 'people')).people;
}

/**
 * App-contracts §5 guard 2: what a new install of `verticalSlug` would bind its contract uses to, for
 * the install form to ask, read from the control plane's install preflight, whose plan the install
 * route refuses on and the binding step writes from. Each install is named as the team's Apps list
 * names it. A control plane without the preflight (404, 501), or an app this team may not read,
 * offers no choice, and the install then binds as it can.
 */
async function contractChoicesIn({ c, node }: TeamContext, verticalSlug: string): Promise<z.infer<typeof contractChoices>> {
  return (await installChoicesOn(controlPlaneFor(c.env, node.tenantId, node.principal), verticalSlug, 'contracts')).contracts;
}

/** Delete an app — takes it offline and wipes its scope and every copy of it, in the team's tenant. Answers why its data is kept, where the wipe was refused. `onDataLeft` as `deleteApp`'s. */
async function removeAppIn({ c, host, node }: TeamContext, id: string, exportOffered: boolean, onDataLeft: () => void, onReleased: (hostnames: string[]) => void): Promise<string | null> {
  // Resolve the app to its scope id + hostname from the team's OWN apps only — the
  // id is theirs or it does not exist to them (list-apps is tenant-scoped).
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  // One already deleted is deleted again, not a 404: its data may have been kept, and a 404 would
  // read as done. The second delete tries the wipe again and answers as the first did.
  const live = apps.find((a) => a.id === id);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // D-84 (plugin-listing.md §7): a plugin's data is deleted with its scope, so its retire carries the admin's
  // confirmation that the export was offered. Judged before anything is taken down, on a plugin still in the
  // list (one already deleted is deleted again as below). Whether an app is a plugin is known only to the
  // plane, so every live app deleted without the confirmation costs one `plugin-hosts` read; that read fails
  // the delete closed, since the delete needs the same plane anyway. The caller's own permission is asked
  // first, so a refusal never names a plugin to someone who may not delete it.
  // Deliberately outside this check: deleting a whole team, and a retire made on the control plane itself
  // (staff, the console). Neither goes through this route; covering team deletion is a separate decision.
  if (live && !exportOffered) {
    await assertMayManageApps(host, node);
    if ((await cp.pluginInstalls()).has(live.app_scope_id)) {
      throw substratError('precondition_failed', `${live.name} is a plugin and its data is deleted with it: offer its export first (GET /apps/${live.app_scope_id}/export), then retry this delete with exportOffered=true`, { reason: PLUGIN_EXPORT_NOT_OFFERED });
    }
  }
  const appRow = live ?? (await dash.invoke<DashboardAppRow>('dashboard/delete-app', { id }));
  // Where its MCP endpoint is registered, so the delete can un-register it (#1619).
  // Resolved before the delete, while the app's stored identity is still readable.
  const mcpIssuerScopeId = await mcpIssuerOf(
    dash,
    appRow.app_scope_id,
    await teamIssuersFor(host, cp, apps),
  );
  return deleteApp(
    host,
    {
      node,
      appScopeId: scopeId.parse(appRow.app_scope_id),
      controlPlane: cp,
      onReleased,
      ...(mcpIssuerScopeId ? { mcpIssuerScopeId } : {}),
    },
    onDataLeft,
  );
}

/**
 * Retry a FAILED app — re-attempt provisioning for real. A first attempt can leave
 * a half-provisioned scope (e.g. the directory row landed but the vertical instance
 * didn't), so we best-effort tear that down, then re-provision fresh under a new
 * scope with the same vertical + name via the proven create path. That path marks
 * the row `failed` again and surfaces the REAL error if it still can't come up, so
 * Retry re-tries instead of showing a placeholder. Only a `failed` app is retryable;
 * the app must be one of the team's own (list-apps is tenant-scoped).
 */
async function retryAppIn(
  { c, host, node }: TeamContext,
  failedScopeId: string,
  peopleMaster?: string,
  contracts?: ContractBindingChoice,
): Promise<DashboardAppRow> {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, failedScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  if (appRow.status !== 'failed') throw new HTTPException(409, { message: 'only a failed app can be retried' });
  // A deletion that did not finish is finished by Delete: a retry would tear the app down and install a new one.
  if (appRow.provision_result === DELETE_UNFINISHED) throw new HTTPException(409, { message: 'this app is being deleted: press Delete to finish it' });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // Retry normally tears down the old scope. A CLI install may have finished it
  // since the page loaded, even if nobody has refreshed the Apps list yet.
  const recovered = await recoverFinishedInstall(dash, cp, appRow);
  if (recovered) return recovered;
  // What the scope really is decides, not the row: one that is running is finished where it stands and
  // never replaced; a state that cannot be read changes nothing.
  const ground = await retryGroundOf(cp, appRow.app_scope_id);
  if (ground.kind === 'refuse') throw new HTTPException(409, { message: ground.message });
  if (ground.kind === 'in-place') {
    const inPlace = await installChoiceIn(cp, node.tenantId, appRow.vertical_slug, { peopleMaster, contracts });
    if (inPlace.refused) throw new HTTPException(409, { message: `${inPlace.refused.code}: ${inPlace.refused.message}` });
    const spec = await installSpecFor(host, appRow.vertical_slug, cp);
    if (spec.issuer) await installerRecovery(dash, appRow.created_by, node.principal);
    const owningTeam = await host.admin.getTenant(STAFF, node.tenantId);
    try {
      return await finishFailedApp(host, {
        issuer: spec.issuer,
        installBox: secretBoxFor(c.env),
        node,
        appScopeId: scopeId.parse(appRow.app_scope_id),
        verticalSlug: appRow.vertical_slug,
        name: appRow.name,
        appEntitlements: spec.entitlements,
        appOwnerGrants: spec.ownerGrants,
        teamHandle: owningTeam?.name ? slugify(owningTeam.name) : undefined,
        ...installBaseDomain(c.env),
        controlPlane: cp,
        tenantName: owningTeam?.name ?? 'Workspace',
        ownerEmail: await installerAddress(c),
        ...(inPlace.peopleMaster ? { peopleMaster: scopeId.parse(inPlace.peopleMaster) } : {}),
        ...(inPlace.contracts ? { contracts: inPlace.contracts } : {}),
      });
    } catch (e) {
      if (e instanceof InstallStepsLeft) {
        throw new HTTPException(409, { message: `${e.message}. The app was not replaced; nothing was removed.${e.steps.includes('identity') ? ' Choose its sign-in under Settings, Identity, then press Retry.' : ''}` });
      }
      throw e;
    }
  }
  // Judged as an install is, and before the failed attempt is torn down, so a refused retry leaves the
  // failed app there to retry with another choice.
  const choice = await installChoiceIn(cp, node.tenantId, appRow.vertical_slug, { peopleMaster, contracts });
  if (choice.refused) throw new HTTPException(409, { message: `${choice.refused.code}: ${choice.refused.message}` });
  const { entitlements, ownerGrants, envSpec, issuer } = await installSpecFor(host, appRow.vertical_slug, cp);
  if (issuer) await installerRecovery(dash, appRow.created_by, node.principal);
  const team = await host.admin.getTenant(STAFF, node.tenantId);
  try {
    return await retryApp(host, {
    issuer,
    installBox: secretBoxFor(c.env),
    node,
    failedScopeId: scopeId.parse(appRow.app_scope_id),
    newScopeId: scopeId.parse(ulid()),
    verticalSlug: appRow.vertical_slug,
    name: appRow.name,
    appEntitlements: entitlements,
    appOwnerGrants: ownerGrants,
    controlPlane: cp,
    // The TEAM's name, never the login's (same as create).
    tenantName: team?.name ?? 'Workspace',
    ...installBaseDomain(c.env),
    // The fresh scope remembers the vertical's model keys as an install's does (#1054).
    modelKeys: envSpec.filter((s) => s.kind === 'model').map((s) => s.key),
    ownerEmail: await installerAddress(c),
    ...(choice.peopleMaster ? { peopleMaster: scopeId.parse(choice.peopleMaster) } : {}),
    ...(choice.contracts ? { contracts: choice.contracts } : {}),
    });
  } catch (e) {
    if (e instanceof RetryRefused) throw new HTTPException(409, { message: e.message });
    throw e;
  }
}

/**
 * Resume an app STUCK at `provisioning` (#424 case 4) — the worker died between the
 * platform effect and `mark-app-active`, or the browser closed mid-create, and the row
 * has rendered as an eternal spinner ever since. Re-runs the idempotent install tail in
 * place, against the SAME scope (unlike Retry's fresh-scope re-create), so it converges
 * to `active` — or surfaces the real blocker and marks the row `failed`, which unlocks
 * Retry. Only a `provisioning` app is resumable; it must be the team's own.
 */
async function resumeAppIn(
  { c, host, node }: TeamContext,
  appScopeId: string,
  peopleMaster?: string,
  contracts?: ContractBindingChoice,
): Promise<DashboardAppRow> {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  if (appRow.status !== 'provisioning') {
    throw new HTTPException(409, { message: 'only an app stuck provisioning can be resumed' });
  }
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // The choices as the install takes them. Only a pair that disagrees is refused, for the person to choose
  // again: anything else the plan would refuse is the step's to record, so that a resume still converges.
  const choice = await installChoiceIn(cp, node.tenantId, appRow.vertical_slug, { peopleMaster, contracts });
  if (choice.refused?.code === 'people_elsewhere') {
    throw new HTTPException(409, { message: `${choice.refused.code}: ${choice.refused.message}` });
  }
  const { entitlements, ownerGrants, issuer } = await installSpecFor(host, appRow.vertical_slug, cp);
  if (issuer) await installerRecovery(dash, appRow.created_by, node.principal);
  const team = await host.admin.getTenant(STAFF, node.tenantId);
  return resumeApp(host, {
    issuer,
    installBox: secretBoxFor(c.env),
    node,
    appScopeId: scopeId.parse(appRow.app_scope_id),
    verticalSlug: appRow.vertical_slug,
    name: appRow.name,
    appEntitlements: entitlements,
    appOwnerGrants: ownerGrants,
    // Same hostname scheme as create, so the resume mints the URL the install would have.
    teamHandle: team?.name ? slugify(team.name) : undefined,
    ...installBaseDomain(c.env),
    controlPlane: cp,
    tenantName: team?.name ?? 'Workspace',
    ownerEmail: await installerAddress(c),
    ...(choice.peopleMaster ? { peopleMaster: scopeId.parse(choice.peopleMaster) } : {}),
    ...(choice.contracts ? { contracts: choice.contracts } : {}),
  });
}

/**
 * Observability for MY pushed verticals (design/observability.md §5, view 2). Both
 * routes are thin: the owner-narrowing lives in `TenantNarrowedControlPlane`
 * (rows filtered to owned deployment refs; an unowned ref in the logs query answers
 * `[]` without ever reaching the plane). 501 is the platform's shape for an absent
 * capability, so the plane's own 501 (no observability backend configured) passes
 * through as such.
 */
/**
 * A metrics read, or its answer from the last minute (src/telemetry-cache.ts). Always
 * called AFTER the route has resolved the account and narrowed what it asks for to this
 * tenant's own apps — the cache remembers an authorized answer, it never decides one.
 * `x-telemetry-cache` says which it was, so a slow chart can be told apart from a cold one.
 */
const telemetryStore = (): TelemetryStore | null => {
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  return cache ? { match: (key) => cache.match(key), put: (key, res) => cache.put(key, res) } : null;
};
function telemetry<T>(
  c: Context<{ Bindings: Env }>,
  tenant: TenantId,
  read: string,
  params: Parameters<typeof telemetryKey>[2],
  load: () => Promise<T>,
): Promise<T> {
  return cachedTelemetry(telemetryStore(), telemetryKey(tenant, read, params), load, {
    defer: (work) => c.executionCtx.waitUntil(work),
    onOutcome: (outcome) => c.header('x-telemetry-cache', outcome),
  });
}

const cpObservability = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 501) {
      throw new HTTPException(501, { message: 'observability is not configured on this platform' });
    }
    throw e;
  }
};

/**
 * A declared route's parsed input. The observability handlers read their arguments from it,
 * never from `c.req`: on the assistant path the Hono context is the `/ask` request (#2759).
 */
type RouteInput<K extends keyof typeof dashboardRoutes> = (typeof dashboardRoutes)[K] extends { input: z.ZodType<infer T> } ? T : never;

async function observabilityMetricsIn({ c, node }: TeamContext, input: RouteInput<'dashboard/observability-metrics'>) {
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const hours = Number(input.hours ?? '24');
  // `vertical` narrows to one owned vertical's versions (the per-app Observability
  // tab); an unowned slug answers [] in the authority without reaching the plane.
  const vertical = input.vertical || undefined;
  const h = Number.isFinite(hours) ? hours : 24;
  return telemetry(c, node.tenantId, 'metrics', { hours: h, vertical }, () =>
    cpObservability(() => cp.observabilityMetrics(h, vertical)),
  );
}

async function observabilityLogsIn({ c, node }: TeamContext, input: RouteInput<'dashboard/observability-logs'>) {
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // `service` repeats — one per deployed version when the tab shows all of them.
  // Unowned refs are dropped by the authority, so this stays a request, not a claim.
  const services = (input.service ?? []).filter((s) => s.length > 0);
  if (services.length === 0) throw new HTTPException(400, { message: 'service is required' });
  const hours = Number(input.hours ?? '1');
  const limit = Number(input.limit ?? '100');
  const level = input.level || undefined;
  const search = input.search || undefined;
  const { events, incomplete } = await cpObservability(() =>
    cp.observabilityLogs({
      services,
      level,
      search,
      hours: Number.isFinite(hours) ? hours : 1,
      limit: Number.isFinite(limit) ? limit : 100,
    }),
  );
  // The body stays the list the web client has always read; a page the plane said may be
  // incomplete says so beside it, as the plane does (#2520).
  if (incomplete) c.header(LOGS_INCOMPLETE_HEADER, '1');
  return events;
}

/**
 * ONE app's own traffic and logs — the tenant grain (observability.md §3 view 4).
 *
 * The two routes above are owner-narrowed: they answer about verticals this tenant
 * PUBLISHED, which is the builder's view of their product's health across every installer.
 * These answer the other question — how is MY installation doing — and they are the only
 * ones that can, because an app running somebody else's vertical has no owned service ref
 * and reads as empty up there.
 *
 * Two narrowings stack. The tenant is fixed by the checked team path through
 * `controlPlaneFor`, so a request cannot reach another. The scope is
 * resolved through this tenant's own `list-apps` first, so a foreign scope id is a 404
 * rather than a filter that quietly matches nothing (K-3) — belt and braces, since the
 * tenant predicate alone would already have emptied it.
 */
async function appObservabilityMetricsIn({ c, host, node }: TeamContext, input: RouteInput<'dashboard/app-observability-metrics'>) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, input.scopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const hours = Number(input.hours ?? '24');
  const h = Number.isFinite(hours) ? hours : 24;
  const window = chartWindow(input.since, input.until, hours);
  return telemetry(c, node.tenantId, 'tenant-metrics', { scopeId: appRow.app_scope_id, hours: h, ...window }, () =>
    cpObservability(() => cp.tenantMetrics({ scopeId: appRow.app_scope_id, hours: h, ...window })),
  );
}

/**
 * Which of MY apps a tenant-grain series read covers. `scopeId` repeats; named scopes are
 * resolved through this tenant's own `list-apps`, as the per-app routes above do, so a
 * foreign one is a 404 (K-3) rather than a silent empty series, and none named means every
 * app this tenant has installed — the list is still THIS tenant's, resolved here, never a
 * widening the plane could be asked for. Shared by the two routes below so the shaped chart
 * read and the raw one cannot drift into answering about different apps.
 */
function seriesScopes(apps: DashboardAppRow[], scopeIds: string[] | undefined): string[] {
  const asked = (scopeIds ?? []).filter((s) => s.length > 0);
  const owned = new Set(apps.map((a) => a.app_scope_id));
  if (asked.some((s) => !owned.has(s))) throw new HTTPException(404, { message: 'app not found' });
  // Every installed app when none is named. The plane caps one ask; the authority
  // batches past it, so a team with more apps than that gets a series, not a 400.
  return asked.length > 0 ? [...new Set(asked)] : [...owned];
}

/**
 * MY traffic, bucketed over time, across one or more of MY apps (#1447) — the buckets
 * unshaped, for a consumer that wants to fill and fold them itself. Team-level rather
 * than under `/apps/:scopeId` because "all my apps" is one read here, not one per app.
 */
async function tenantMetricsSeriesIn({ c, host, node }: TeamContext, input: RouteInput<'dashboard/tenant-metrics-series'>) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  const scopeIds = seriesScopes(apps, input.scopeId);
  // No apps at all is an honest empty series, not a question for the plane.
  if (scopeIds.length === 0) return [];
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const hours = Number(input.hours ?? '24');
  const h = Number.isFinite(hours) ? hours : 24;
  const window = chartWindow(input.since, input.until, hours);
  return telemetry(c, node.tenantId, 'tenant-metrics-series', { scopeIds, hours: h, ...window }, () =>
    cpObservability(() => cp.tenantMetricsSeries({ scopeIds, hours: h, ...window })),
  );
}

/** Calls to connectors used by this tenant, on Pulse's time axis. */
async function connectorCallsIn({ c, node }: TeamContext, input: RouteInput<'dashboard/connector-calls'>) {
  const hours = chartHours(input.hours);
  const window = chartWindow(input.since, input.until, hours);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const buckets = await telemetry(c, node.tenantId, 'connector-calls-series', { hours, ...window }, () =>
    cp.connectorCallsSeries({ hours, ...window }).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 501) return null;
      throw e;
    }),
  );
  return { available: buckets !== null, buckets: buckets ?? [] };
}

/**
 * MY public reads per app and host (D-86), on Pulse's window. The plane reads them with this team's
 * tenant as its predicate; a plane with no egress dataset 501s, which answers `available: false`.
 */
async function publicReadsIn({ c, node }: TeamContext, input: RouteInput<'dashboard/public-reads'>) {
  const hours = chartHours(input.hours);
  const window = chartWindow(input.since, input.until, hours);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const rows = await telemetry(c, node.tenantId, 'public-reads', { hours, ...window }, () =>
    cp.publicReads({ hours, ...window }).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 501) return null;
      throw e;
    }),
  );
  return { available: rows !== null, rows: rows ?? [] };
}

/**
 * Business volumes on Pulse's clock (#1750): for each of MY apps, every move its running
 * version's declared lifecycles let the outbox count exactly (`lifecycleMovesOf`), with
 * today's count, yesterday's, and a series over the card's window.
 *
 * Narrowed like the connector series above: the apps are THIS tenant's, resolved from its
 * own `list-apps` (a foreign `scopeId` is a 404 from `seriesScopes`), and each read goes
 * through the tenant credential to `/tenants/<this tenant>/scopes/<app>/…`, which the plane
 * pins to the credential's tenant and cross-checks against the scope's own record (K-3).
 *
 * One read per app (more only past 64 counted operations), each one aggregate over a
 * bounded window: never a read per event or per bucket. An app that cannot answer says why,
 * beside the rows of the apps that could.
 */
async function businessVolumesIn({ c, host, node }: TeamContext, input: RouteInput<'dashboard/business-volumes'>) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  const scopeIds = seriesScopes(apps, input.scopeId);
  const { since, until } = input;
  const hours = chartHours(input.hours);
  let window: { since: string; until: string };
  try { window = resolveObservabilityWindow({ hours, since, until }); }
  catch (e) { throw new HTTPException(400, { message: (e as Error).message }); }
  const grid = businessGrid(window, observabilityBucketMinutes(window));
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // Apps on one vertical share its registry and, on one version, its model: asked once each.
  const memo = <T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>) =>
    cache.get(key) ?? cache.set(key, load()).get(key)!;
  const deployments = new Map<string, Promise<Deployment>>();
  const models = new Map<string, Promise<EmittedModel | null>>();
  const load = () => Promise.all(scopeIds.map(async (id) => {
    const appRow = apps.find((a) => a.app_scope_id === id)!;
    const slug = appRow.vertical_slug;
    const scope = scopeId.parse(id);
    const unavailable = (why: BusinessUnavailable) => ({ scopeId: id, unavailable: why, rows: [] });
    const [deployment, boundVersionId] = await Promise.all([memo(deployments, slug, () => verticalDeploymentFromCp(cp, slug)), cp.boundVersionId(scope)]);
    const { runningId } = versionPair(deployment, boundVersionId);
    if (runningId === null) return unavailable('no-version');
    const model = await memo(models, `${slug}@${runningId}`, () => cp.versionModel(slug, runningId));
    const moves = lifecycleMovesOf(model?.lifecycles);
    const pairs = moves.flatMap((m) => m.operations.map((operation) => ({ entityType: m.entityType, operation })));
    if (pairs.length === 0) return unavailable('no-moves');
    try {
      const reads = await Promise.all(
        Array.from({ length: Math.ceil(pairs.length / OPERATION_SERIES_MAX_MOVES) }, (_, i) =>
          cp.operationSeries(scope, { ...grid, moves: pairs.slice(i * OPERATION_SERIES_MAX_MOVES, (i + 1) * OPERATION_SERIES_MAX_MOVES) }),
        ),
      );
      const read = { ...grid, series: reads.flatMap((r) => r.series) };
      return { scopeId: id, unavailable: null, rows: businessRows(id, moves, read, window) };
    } catch (e) {
      // 404: a control plane or vertical without the route. 502: a vertical script that
      // falls through to its SPA shell for an `/internal/*` path it predates.
      if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 502)) return unavailable('not-yet-available');
      throw e;
    }
  }));
  // Keyed like the sibling Pulse reads: the request's own window, not the grid, which moves every second.
  const answers = await telemetry(c, node.tenantId, 'business-volumes', { scopeIds, hours, since, until }, load);
  const answer: BusinessVolumesAnswer = {
    window,
    bucketMinutes: grid.bucketMinutes,
    rows: answers.flatMap((a) => a.rows),
    apps: answers.map((a) => ({ scopeId: a.scopeId, unavailable: a.unavailable })),
  };
  return answer;
}

/**
 * The team Observability page's chart (#1447): the same buckets, shaped into one
 * zero-filled series per app — every installation on one axis, from one read.
 *
 * The raw sibling above stays for a consumer that wants the buckets unshaped. What this
 * adds is the reading contract the chart depends on: a scope with no rows still gets a
 * line (an installed app that served nothing is a fact, not a missing row), the window is
 * zero-filled so a gap in traffic is a gap on the chart, and an unavailable plane comes
 * back as `available: false` rather than a flat line that reads as silence.
 *
 * No markers. A push is a fact about a vertical's code and this chart draws installations
 * of several verticals at once; per-app deploy markers are their own read.
 */
/** The team as its members see it: what `/api/me` lists for it, for one team (#4599). */
async function teamIn({ host, node }: TeamContext) {
  const team = await host.admin.getTenant(STAFF, node.tenantId);
  if (!team) throw new HTTPException(404, { message: 'no such team' });
  return { id: team.id, name: team.name, slug: team.slug };
}

async function teamTrafficIn({ c, host, node }: TeamContext, input: RouteInput<'dashboard/team-traffic'>) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  const scopeIds = seriesScopes(apps, input.scopeId);
  const hours = chartHours(input.hours);
  const window = chartWindow(input.since, input.until, hours);
  const now = new Date();
  // No apps at all still shapes an answer — an empty chart with a real axis, not a 501.
  if (scopeIds.length === 0) return deriveTeamSeries({ buckets: [], scopeIds, hours, now, window });
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  // ONLY the plane's 501 is tolerated to null — that is the platform's shape for "no
  // bucketed reader is configured", and the chart says so. Everything else — a refused
  // token, a saturated plane, a 5xx — is an operational failure and propagates, so the
  // page shows an error rather than a confident "not available" over a plane that is
  // merely down, which reads as a fact about the platform rather than an outage.
  // Shares its entry with the raw series route above: same read, same key. The 501's
  // null is never remembered (the cache skips an empty answer), so a backend that comes
  // up is seen on the next load.
  const buckets = await telemetry(c, node.tenantId, 'tenant-metrics-series', { scopeIds, hours, ...window }, () =>
    cp.tenantMetricsSeries({ scopeIds, hours, ...window }).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 501) return null;
      throw e;
    }),
  );
  return deriveTeamSeries({ buckets, scopeIds, hours, now, window });
}

/**
 * One traffic row per app — requests, errors, p95 — for the Apps table (#1767). The
 * plane groups by scope (`grain=scope`), because a per-app p95 cannot be folded from
 * per-surface ones; `deriveAppMetrics` keeps an older plane's answer honest. Same 501
 * posture as the team series: only "no reader" becomes `available: false`, and anything
 * else is an outage that propagates.
 */
async function appMetricsIn({ c, host, node }: TeamContext, input: RouteInput<'dashboard/app-metrics'>) {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const apps = await allApps(dash);
  const scopeIds = apps.map((a) => a.app_scope_id);
  if (scopeIds.length === 0) return deriveAppMetrics({ rows: [], scopeIds, cap: TENANT_METRICS_LIMIT });
  const hours = chartHours(input.hours);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const rows = await telemetry(c, node.tenantId, 'tenant-metrics', { grain: 'scope', hours }, () =>
    cp.tenantMetrics({ grain: 'scope', hours }).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 501) return null;
      throw e;
    }),
  );
  return deriveAppMetrics({ rows, scopeIds, cap: TENANT_METRICS_LIMIT });
}

async function appObservabilityLogsIn(ctx: TeamContext, input: RouteInput<'dashboard/app-observability-logs'>) {
  const { c } = ctx;
  const { cp, scope } = await browsableDataIn(ctx, input.scopeId);
  const hours = Number(input.hours ?? '24');
  const limit = Number(input.limit ?? '100');
  const { events, incomplete } = await cpObservability(() =>
    cp.tenantLogs({
      scopeId: scope,
      level: input.level || undefined,
      search: input.search || undefined,
      // Raw, so an empty value reaches the plane and is refused there rather than
      // being read as "no filter" (#1525).
      invocationId: input.invocationId,
      // #1747: one pattern's lines. Raw like the id: an empty one is the plane's 400.
      template: input.template,
      // #2762: the Lines facets, once per value; the plane judges them.
      operation: input.operation ?? [],
      principalKind: input.principalKind ?? [],
      hours: Number.isFinite(hours) ? hours : 24,
      // The chart's time cursor, passed on as the strings they arrived as: the plane
      // is what judges an instant (ISO, ordered, inside the same 72h ceiling `hours`
      // carries), and a second reading of them here could only disagree with it.
      since: input.since || undefined,
      until: input.until || undefined,
      limit: Number.isFinite(limit) ? limit : 100,
    }),
  );
  // The body stays the list the web client has always read; a page the plane said may be
  // missing lines says so beside it, as the team read above does (#2521).
  if (incomplete) c.header(LOGS_INCOMPLETE_HEADER, '1');
  return events;
}

/**
 * The query keys a request read may pass to the plane (#1746): the window, the facet
 * filters, and each read's own knob. An allowlist rather than the whole input, so
 * `tenantId` and `scopeId` can only ever come from the session and the resolved app row.
 * The values go through unread; the plane is what judges them.
 */
const REQUEST_READ_KEYS = [
  'hours', 'since', 'until',
  'level', 'operation', 'principalKind', 'problemCode', 'surface', 'status', 'kind', 'entity', 'path', 'state',
  'buckets', 'facet', 'limit', 'search',
] as const;

/** The allowlisted keys of a parsed input as plane query pairs: a list field once per value. */
const planeParams = <K extends string>(keys: readonly K[], input: Partial<Record<K, string | string[]>>) =>
  keys.flatMap((k) => [input[k] ?? []].flat().map((v) => [k, v] as const));

/**
 * ONE app's requests (#1746): `volume` is the level histogram, `facets` the facet counts,
 * `list` the requests themselves. The same two narrowings as the logs route above — the
 * tenant from the path's membership, the scope from this team's own app rows, so a foreign scope is
 * a 404.
 */
async function appRequestsIn(ctx: TeamContext, input: RouteInput<'dashboard/app-requests'>, kind: 'volume' | 'facets' | 'list') {
  const { c, node } = ctx;
  const appRow = await appByScopeId(await teamScope(ctx), input.scopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const params = planeParams(REQUEST_READ_KEYS, input);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cpObservability(() => cp.tenantRequests(kind, appRow.app_scope_id, params));
}

/** The query keys the pattern read may pass on (#1747) — as for the request reads above. */
const LOG_PATTERN_KEYS = ['hours', 'since', 'until', 'level', 'operation', 'buckets'] as const;

/**
 * ONE app's `ctx.log` lines grouped by template (#1747). The same two narrowings as every
 * per-app read here: the tenant from the path's membership, the scope from this team's app rows.
 */
async function appLogPatternsIn(ctx: TeamContext, input: RouteInput<'dashboard/app-log-patterns'>) {
  const { c, node } = ctx;
  const appRow = await appByScopeId(await teamScope(ctx), input.scopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const params = planeParams(LOG_PATTERN_KEYS, input);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cpObservability(() => cp.tenantLogPatterns(appRow.app_scope_id, params));
}

/** The query keys the Lines counts may pass on (#2762) — as for the request reads above. */
const LOG_COUNT_KEYS = ['hours', 'since', 'until', 'level', 'operation', 'principalKind', 'template', 'buckets'] as const;

/** ONE app's lines, counted (#2762): the Lines histogram and facets, narrowed as every per-app read here. */
async function appLogCountsIn(ctx: TeamContext, input: RouteInput<'dashboard/app-log-volume'>, kind: 'volume' | 'facets') {
  const { c, node } = ctx;
  const appRow = await appByScopeId(await teamScope(ctx), input.scopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const params = planeParams(LOG_COUNT_KEYS, input);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  return cpObservability(() => cp.tenantLogCounts(kind, appRow.app_scope_id, params));
}

/**
 * A chart window from `?hours=`, in whole hours on [1, 72]. Rounded, not just clamped:
 * the plane's schema is `.int()`, so `?hours=6.5` would be rejected there and the chart
 * would say "not available" for what is really a bad parameter. Only an absent or
 * unparsable value falls back to the default — `?hours=0` is a real request that clamps
 * to one hour, not a missing one that silently becomes a day (`|| 24` read it as that).
 */
function chartWindow(since: string | undefined, until: string | undefined, hours: number) {
  if (since === undefined && until === undefined) return undefined;
  try { return resolveObservabilityWindow({ hours, since, until }); }
  catch (e) { throw new HTTPException(400, { message: (e as Error).message }); }
}

function chartHours(raw: string | undefined, fallback = 24): number {
  const parsed = raw === undefined ? fallback : Number(raw);
  return Math.min(72, Math.max(1, Math.round(Number.isFinite(parsed) ? parsed : fallback)));
}

/**
 * The app's own chart series (#1447 step 2) — the same traffic with a time axis, at
 * TENANT grain. It sits beside the deployment route rather than reusing it because the
 * two answer different questions: `/api/teams/:teamId/deployments/{slug}/traffic` plots the script,
 * which serves every team that installed the vertical, while an app page answers about
 * this one installation — for the owner too.
 *
 * The markers are the other half of that split. A deploy line is a fact about the code,
 * readable only from the registry the PUBLISHER owns, so an app running somebody else's
 * vertical resolves no deployment and gets none. That is not a degraded answer: the
 * traffic is the tenant's to see and the release history is the publisher's, and an empty
 * marker set is how the page says so.
 */
async function appTrafficIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;

  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const hours = chartHours(c.req.query('hours'));
  const window = chartWindow(c.req.query('since'), c.req.query('until'), hours);
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const [buckets, deployment] = await Promise.all([
    // Null = the plane cannot bucket; the chart says so rather than drawing a flat line
    // that reads as silence.
    cp.tenantMetricsSeries({ scopeIds: [appRow.app_scope_id], hours, ...window }).catch((e: unknown) => { if (e instanceof ControlPlaneError && e.status === 501) return null; throw e; }),
    // The registry read is the publisher's, so it is attempted and tolerated: an installed
    // vertical simply is not among this team's own deployments. Narrowed to this one slug
    // — ownership is one list read, and only the match is hydrated — so a sparkline
    // request does not walk versions and channels for every vertical the team publishes.
    ownedDeploymentFromCp(cp, appRow.vertical_slug).catch(() => null),
  ]);
  const [prodHistory, runningVersionId] = await Promise.all([
    deployment ? cp.channelHistory(deployment.slug, 'prod') : [],
    // Unread is null: the chart then names no version rather than failing. The notice itself, not
    // `runningVersionId`, which answers the bound pointer where the notice could not be read; the
    // notice already names that pointer for a scope with no serving script.
    deployment ? cp.releaseNotice(scopeId.parse(appRow.app_scope_id)).then((n) => n?.running?.versionId ?? null, () => null) : null,
  ]);
  const releases = deployment
    ? deriveReleases({ deployment, prodHistory, scopes: [], failures: [], metrics: null }).releases
    : [];

  return deriveTrafficSeries({
      // Mapped field by field rather than handed the wider row, which would satisfy
      // `TrafficBucketInput` structurally and leave the web client's parity guard
      // asserting something narrower than what actually crosses.
      buckets:
        buckets?.map((b) => ({
          start: b.start,
          bucketMinutes: b.bucketMinutes,
          requests: b.requests,
          errors: b.errors,
          durationP95: b.durationP95,
          class2xx: b.class2xx,
          class3xx: b.class3xx,
          class4xx: b.class4xx,
        })) ?? null,
      releases,
      prodHistory,
      runningVersionId,
      hours,
      window,
      now: new Date(),
    });
}

// Read failures directly: the recent-runs panel cannot explain a failure after
// successful runs have pushed it out of that panel's twenty-row history.
async function appFailuresIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;

  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const window = chartWindow(c.req.query('since'), c.req.query('until'), 24);
  const since = window?.since ?? new Date(Date.now() - FLEET_HEALTH_WINDOW_MS).toISOString();
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const scope = scopeId.parse(appRow.app_scope_id);
  const [runs, failures, quotaWaiting] = await Promise.all([
    cp.readSweepRuns({ scopeId: scope, outcome: 'failed', since, until: window?.until, limit: 500 }),
    cp.readOpsFailures({ scopeId: scope, since, until: window?.until, limit: 400 }),
    // #4374: mail held back by the platform's spent daily quota is not a failure yet, so it is
    // counted beside them rather than listed. Best-effort: an unread count is null, not zero.
    cp.scopeIntents(scope, { kind: SEND_EMAIL_KIND, status: 'pending', limit: QUOTA_WAITING_READ_LIMIT })
      .then(quotaWaitingOf, () => null),
  ]);
  const sources = [['background runs', runs], ['operation failures', failures]] as const;
  return ({
    entries: [
      ...runs.entries.filter((r) => r.kind !== 'freshness').map((r) => ({
        id: r.id, at: r.at, kind: 'sweep' as const, operation: r.operation ?? r.unit.replace(`${scope}:`, ''),
        stage: r.kind, message: r.error, code: null,
      })),
      ...failures.entries.map((f) => ({
        id: f.id, at: f.at, kind: 'operation' as const, operation: f.operation,
        stage: f.stage, message: f.message, code: f.code,
      })),
    ].sort((a, b) => b.at.localeCompare(a.at)),
    unavailableSources: sources.filter(([, r]) => r.failed).map(([name]) => name),
    incompleteSources: sources.filter(([, r]) => !r.failed && !r.complete).map(([name]) => name),
    quotaWaiting,
  });
}

/**
 * The same window's declared facts (#1447 step 3b) — migrations applied, failed schedule
 * runs, stale freshness spans, recorded failures — for the chart to draw over its bars.
 *
 * A SIBLING route rather than three more fields on `/traffic`, and that is the whole
 * design: the chart draws the moment it has the series, and these reads are slower
 * and more fragile than the one that produces it. Folded in, an overlay source having a
 * bad minute would hold the chart up or take it down with it; separate, it costs its own
 * kind and nothing else. The page reads both in parallel and tolerates this one's absence.
 */
async function appOverlaysIn(ctx: TeamContext, appScopeId: string) {
  const { c, host, node } = ctx;

  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  const appRow = await appByScopeId(dash, appScopeId);
  if (!appRow) throw new HTTPException(404, { message: 'app not found' });
  const hours = chartHours(c.req.query('hours'));
  const window = chartWindow(c.req.query('since'), c.req.query('until'), hours);
  const now = new Date();
  // The series' own grid, not `now - hours`: the chart's first column starts on a bucket
  // boundary, and a read windowed from the request time would miss that column's
  // opening minutes (see `overlayWindow`).
  const since = new Date(overlayWindow(hours, now, window).start).toISOString();
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const scope = scopeId.parse(appRow.app_scope_id);
  // The freshness units are the RUNNING version's declared expectations, resolved as the
  // schedules panel resolves them, so the two views name the same units. A declaration
  // that cannot be read costs the stale spans and nothing else.
  const unavailableSources: string[] = [];
  const incompleteSources: string[] = [];
  const sourceRows = <T,>(name: string, result: { entries: T[]; failed: boolean; complete: boolean }): T[] => {
    if (result.failed) unavailableSources.push(name);
    else if (!result.complete) incompleteSources.push(name);
    return result.entries;
  };
  const freshTypes = await runningDeclarations(cp, scope, appRow.vertical_slug)
    .then((d) => d.freshTypes)
    .catch((): string[] => { unavailableSources.push('freshness declarations'); return []; });
  const [migrations, failedRuns, failures, ...freshnessPerUnit] = await Promise.all([
    // Each read is tolerated on its own: an overlay source that cannot answer costs its
    // kind, not the chart. `appliedMigrations` already answers null for a failed read.
    cp.appliedMigrations(scope).then((rows) => { if (rows === null) unavailableSources.push('migrations'); return rows; }),
    // Only the failed schedule runs, and only in the window: the derivation draws nothing
    // else from this kind, and one shared page would let a busy schedule's `ok` rows
    // crowd out the failures the chart exists to show.
    cp.readSweepRuns({ scopeId: scope, kind: 'schedule', outcome: 'failed', since, until: window?.until, limit: 500 }).then((r) => sourceRows('failed schedules', r)).catch(() => { unavailableSources.push('failed schedules'); return []; }),
    // Narrowed to THIS installation at the plane — a team may run the same vertical
    // twice, and a per-vertical page could fill with the other one's rows.
    cp.readOpsFailures({ vertical: appRow.vertical_slug, scopeId: scope, since, until: window?.until, limit: 400 }).then((r) => sourceRows('recorded failures', r)).catch(() => { unavailableSources.push('recorded failures'); return []; }),
    // Freshness, PER UNIT, in two reads that partition time at the window's start: the
    // verdict in force when the window began (newest row strictly before it — one row,
    // however long ago it was written) and every change inside the window. Rows are
    // change-gated, so a unit that went stale a month ago and stayed stale has exactly
    // one row, a month old; any read shared across units and capped newest-first could
    // lose it behind a noisier unit's changes, and the chart would show that unit
    // healthy. Per unit, nothing another unit does can push a verdict off the page.
    ...freshTypes.flatMap((t) => {
      const unit = `${scope}:${t}`;
      return [
        cp.readSweepRuns({ kind: 'freshness', unit, until: since, limit: 1 }).then((r) => { if (r.failed) unavailableSources.push('freshness history'); return r.entries; }).catch(() => { unavailableSources.push('freshness history'); return []; }),
        cp.readSweepRuns({ kind: 'freshness', unit, since, until: window?.until, limit: 200 }).then((r) => sourceRows('freshness changes', r)).catch(() => { unavailableSources.push('freshness changes'); return []; }),
      ];
    }),
  ]);

  return { ...deriveAppOverlays({
      migrations: migrations ?? [],
      sweepRuns: [...failedRuns, ...freshnessPerUnit.flat()],
      failures,
      scopeId: scope,
      hours,
      window,
      now,
    }), unavailableSources: [...new Set(unavailableSources)], incompleteSources: [...new Set(incompleteSources)] };
}

/**
 * Ask the caller's own dashboard scope whether their ROLE may change what this team runs
 * (#1595). `resolveAccount` says who the caller is and an owned-slug check says the vertical
 * is theirs; neither says what they may DO, and nothing below the seam can — the plane sees
 * the dashboard's credential, not the person. The role is only known here, so every write
 * under a team's `/deployments/{slug}` (promote, delete, the installs, previews) calls this before it acts. It is the
 * `dashboard:provision-app` check the app-install operations already begin with, invoked as
 * an operation that writes nothing (`dashboard/authorize-scope-change`): no new permission
 * key, so no role changed. Reads stay open — a `viewer` still sees what they may not touch.
 */
async function assertMayManageApps(host: ScopeHost, node: DashboardNode): Promise<void> {
  await assertMay(host, node, 'dashboard/authorize-scope-change');
}

/** Invoke one of the dashboard's check-only gates as the caller: the kernel's 403 when they lack it. */
async function assertMay(
  host: ScopeHost,
  node: DashboardNode,
  gate:
    | 'dashboard/authorize-scope-change'
    | 'dashboard/authorize-findings-read'
    | 'dashboard/authorize-findings-change'
    | 'dashboard/authorize-event-lake-read'
    | 'dashboard/authorize-dead-letters'
    | 'dashboard/authorize-support-grants'
    | 'dashboard/authorize-publish'
    | 'dashboard/authorize-egress-policy'
    | 'dashboard/authorize-support-trace-read',
): Promise<void> {
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  await dash.invoke(gate, {});
}

// ---------------------------------------------------------------------------
// The declared, team-scoped surface (#2170).
// ---------------------------------------------------------------------------

/** The CLI tokens this isolate has asked the control plane about (`cli-bearer.ts`). */
const BEARER_MEMO = newBearerMemo();

async function cliReader(c: Context<{ Bindings: Env }>) {
  const plane = c.env.CONTROL_PLANE_SVC;
  // Host is ignored over a service binding; the control-plane API mounts at `/api`.
  const ask: AskWhoami | undefined = plane
    ? (token) => plane.fetch(WHOAMI_URL, { headers: { authorization: `Bearer ${token}` } })
    : undefined;
  const user = await bearerUser(ask, c.req.header('authorization'), BEARER_MEMO, Date.now());
  if (user && !bearerMayCall(c.req.method)) {
    throw new HTTPException(403, { message: "the CLI's sign-in reads the dashboard; make changes signed in to the dashboard itself" });
  }
  return user;
}

/** What every declared route runs against: the caller, resolved in the team its URL names. */
interface TeamContext {
  readonly c: Context<{ Bindings: Env }>;
  readonly host: CloudflareScopeHost;
  readonly node: DashboardNode;
}

/**
 * Resolve the team a declared route's PATH names, as the caller (#2170).
 *
 * `resolveAccount` falls back to the caller's first team when the one asked for is not
 * theirs — right for the cookie, which is only a default, and wrong here: a URL naming a
 * team is a statement about which team, and answering it from another would be the
 * cross-tab bug this surface exists to remove. So anything but that exact team is a 404,
 * which also declines to confirm that a team the caller is not in exists.
 */
async function teamContext(c: Context<{ Bindings: Env }>): Promise<TeamContext> {
  const teamId = c.req.param('teamId');
  const host = hostFor(c.env);
  const cookie = getCookie(c, SESSION_COOKIE);
  let node: DashboardNode | null;
  if (cookie !== undefined) {
    node = await resolveAccount(host, c.env, await signedInUser(c), teamId);
  } else {
    // No session: the CLI's sign-in, if it brought one (`cli-bearer.ts`). Reads only.
    const user = await cliReader(c);
    node = user ? await resolveAccountFor(host, c.env, user, teamId, { heal: false }) : null;
  }
  if (!node) throw new HTTPException(401, { message: 'unauthorized' });
  if (node.tenantId !== teamId) throw new HTTPException(404, { message: 'no such team' });
  return { c, host, node };
}

/**
 * The findings routes' common head (#1748): the gate — which person may read the inbox
 * (`dashboard:read-findings`) or act on it (`dashboard:manage-findings`) — and only then the
 * team's control plane. The plane confines the credential to the team; the gate is what tells
 * the people in it apart, so a refusal never reaches the plane.
 */
async function findingsPlane({ c, host, node }: TeamContext, may: 'read' | 'manage') {
  await assertMay(host, node, may === 'read' ? 'dashboard/authorize-findings-read' : 'dashboard/authorize-findings-change');
  return controlPlaneFor(c.env, node.tenantId, node.principal);
}

// -- AI-written text (#1749) ---------------------------------------------------

type ExplanationView = z.infer<typeof explanationView>;
type Explainer = { host: ModelHost; spec: string } | { off: 'off' | 'not-configured' };

/**
 * The model the dashboard writes with, or why it writes nothing. Built per request, because the
 * guard is the caller's own reservation: a spent budget is refused by the model host BEFORE any
 * bytes go out, so it costs the platform nothing.
 */
function explainerFor(env: Env, guard?: () => Promise<void>): Explainer {
  if (env.AI_EXPLANATIONS !== '1') return { off: 'off' };
  const host = createModelHost({
    env: env as unknown as Record<string, string | undefined>,
    ...(env.AI ? { aiBinding: env.AI } : {}),
    sent: EXPLANATION_SENT,
    ...(guard ? { guard } : {}),
  });
  const spec = env.AI_EXPLANATIONS_MODEL || DEFAULT_EXPLANATION_MODEL;
  try {
    return host.status(spec).configured ? { host, spec } : { off: 'not-configured' };
  } catch {
    // An unknown provider in the var: a deployment mistake, said as such rather than a 500 per page.
    return { off: 'not-configured' };
  }
}

const offView = (reason: 'off' | 'not-configured'): ExplanationView => ({ available: false, reason, disclosure: null, explanation: null, budget: null });

/**
 * Refuse a write on a deployment that offers nothing, or answer the read's `available: false`,
 * BEFORE any evidence is read: with the flag off (production today) a click costs nothing.
 */
function offAnswer(env: Env, write: boolean): ExplanationView | null {
  const ex = explainerFor(env);
  if (!('off' in ex)) return null;
  if (write) {
    throw new HTTPException(409, { message: ex.off === 'off' ? 'AI explanations are not turned on for this deployment' : 'the model AI explanations name cannot run here' });
  }
  return offView(ex.off);
}

/**
 * What the page reads beside a subject: the newest text filed for it, whether it still holds
 * (`current`, the caller's rule for this kind of subject; null for a page with no subject), and
 * the day's budget. Reads only; nothing here reaches a model.
 */
async function explanationViewIn(
  dash: ScopeStub,
  env: Env,
  subject: ExplanationSubject | null,
  current: (filed: { digest: string; written_at: string }) => boolean,
): Promise<ExplanationView> {
  const ex = explainerFor(env);
  if ('off' in ex) return offView(ex.off);
  const [filed, budget] = await Promise.all([
    subject === null
      ? Promise.resolve({ explanation: null })
      : (dash.invoke('dashboard/get-explanation', { subject }) as Promise<{ explanation: { digest: string; text: string; provenance: Provenance; written_at: string } | null }>),
    dash.invoke('dashboard/explanation-budget', {}) as Promise<ExplanationBudget>,
  ]);
  const { hosting } = ex.host.status(ex.spec);
  const e = filed.explanation;
  return {
    available: true,
    reason: null,
    disclosure: { vendor: hosting.vendor, location: hosting.location, sent: EXPLANATION_SENT },
    explanation: e ? { text: e.text, provenance: e.provenance, writtenAt: e.written_at, current: current(e) } : null,
    budget,
  };
}

/**
 * Write one text. The model host's guard RESERVES a unit of today's budget in the team's scope,
 * so the count and the spend cannot part: every call that reaches the model has a row, settled
 * `filed` with its text and usage, or `failed` with whatever usage the call reported.
 * The prompt is built from `facts` alone, so what is sent is exactly the allowlist.
 */
async function writeExplanationIn(
  ctx: TeamContext,
  dash: ScopeStub,
  input: {
    subject: ExplanationSubject;
    facts: unknown;
    prompt: { system: string; prompt: string };
    operation: string;
    provenance: (at: { writtenAt: string; model: string }) => Provenance;
    current: (filed: { digest: string; written_at: string }) => boolean;
  },
): Promise<ExplanationView> {
  const { c, node } = ctx;
  let reservation: string | null = null;
  const ex = explainerFor(c.env, async () => {
    reservation = ((await dash.invoke('dashboard/reserve-explanation', { subject: input.subject })) as { id: string }).id;
  });
  if ('off' in ex) return offAnswer(c.env, true)!;
  const settle = (outcome: 'filed' | 'failed', usage: ModelUsageLine | null, filed: unknown = null) =>
    reservation === null
      ? Promise.resolve()
      : dash.invoke('dashboard/settle-explanation', {
          id: reservation,
          outcome,
          usage: usage && { model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, listUsd: usage.listUsd },
          filed,
        });
  const digest = await factsDigest(input.facts);
  let run;
  try {
    run = await ex.host.run({
      spec: ex.spec,
      attribution: {
        tenant: node.tenantId,
        scope: node.scopeId,
        vertical: dashboardManifest.id,
        version: dashboardManifest.version,
        operation: input.operation,
      },
      system: input.prompt.system,
      prompt: input.prompt.prompt,
      maxOutputTokens: 400,
      temperature: 0.2,
    });
  } catch (e) {
    // The reservation's refusal (a spent budget) is the caller's answer as it stands.
    if (reservation === null && isSubstratError(e)) throw e;
    await settle('failed', null);
    // Anything else (a provider error, a rate limit or a timeout upstream) is the model's side,
    // and the tenant is told so; the detail, which can name platform configuration, stays in the log.
    console.warn(JSON.stringify({ msg: 'ai explanation failed', operation: input.operation, error: e instanceof Error ? e.message : String(e) }));
    throw new HTTPException(502, { message: 'the model could not answer; try again in a while' });
  }
  const text = cleanText(run.text);
  if (!text) {
    await settle('failed', run.line);
    throw new HTTPException(502, { message: 'the model answered with nothing to show; try again in a while' });
  }
  await settle('filed', run.line, { digest, text, provenance: input.provenance({ writtenAt: run.line.at, model: run.label }) });
  return explanationViewIn(dash, c.env, input.subject, input.current);
}

/**
 * One of the team's findings, by id. The plane lists and does not get, so this walks the list,
 * bounded at four full pages. The page passes the status and kind it last saw as hints: the walk
 * over that tab finds the row in a page or two, and an unfiltered walk is the fallback for a
 * finding that moved tab since.
 */
async function findingIn(cp: TenantNarrowedControlPlane, id: string, hint: { status?: string; kind?: string }): Promise<FindingEntry> {
  const known = <T extends string>(set: readonly T[], v: string | undefined) => (v !== undefined && (set as readonly string[]).includes(v) ? (v as T) : undefined);
  const status = known(findingStatus.options, hint.status);
  const kind = known(findingKind.options, hint.kind);
  const walks = status || kind ? [{ ...(status ? { status } : {}), ...(kind ? { kind } : {}) }, {}] : [{}];
  for (const filter of walks) {
    let cursor: string | undefined;
    for (let i = 0; i < 4; i++) {
      const page = await cp.listFindings({ ...filter, limit: FINDINGS_LIMIT_MAX, ...(cursor ? { cursor } : {}) });
      if (page === null) throw new HTTPException(404, { message: 'findings are not available on this control plane' });
      const found = page.entries.find((f) => f.id === id);
      if (found) return found;
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
  }
  throw new HTTPException(404, { message: 'no such finding' });
}

/**
 * A finding and the facts about it a model may read, from the evidence it names: its failure
 * records since it was first seen, narrowed by the operation and code its fingerprint is made of
 * (tenant-pinned by the plane), or its sweep runs.
 */
async function findingFactsIn(cp: TenantNarrowedControlPlane, id: string, hint: { status?: string; kind?: string }) {
  const f = await findingIn(cp, id, hint);
  let failures: OpsFailureEntry[] = [];
  let complete = true;
  if (f.evidence?.source === 'ops-failures') {
    const read = await cp.readOpsFailures({
      ...(f.scopeId ? { scopeId: f.scopeId } : {}),
      ...(f.vertical ? { vertical: f.vertical } : {}),
      ...(f.operation ? { operation: f.operation } : {}),
      ...(f.codes.length === 1 ? { code: f.codes[0] } : {}),
      since: f.firstSeen,
      limit: 400,
    });
    failures = failuresOf(f, read.entries);
    complete = read.complete;
  }
  const sweeps =
    f.evidence?.source === 'sweep-runs' ? sweepsOf(f, await cp.listSweepRuns({ kind: f.evidence.kind, unit: f.evidence.unit, limit: 100 })) : [];
  return { finding: f, facts: findingFacts(f, failures, sweeps, complete) };
}

async function findingExplanationIn(ctx: TeamContext, input: { id: string; status?: string; kind?: string }, write: boolean): Promise<ExplanationView> {
  const cp = await findingsPlane(ctx, 'read');
  const off = offAnswer(ctx.c.env, write);
  if (off) return off;
  const { finding, facts } = await findingFactsIn(cp, input.id, input);
  const dash = await teamScope(ctx);
  const subject = findingSubject(finding.id);
  const digest = await factsDigest(facts);
  const current = (filed: { digest: string }) => filed.digest === digest;
  if (!write) return explanationViewIn(dash, ctx.c.env, subject, current);
  const until = new Date().toISOString();
  return writeExplanationIn(ctx, dash, {
    subject,
    facts,
    prompt: findingPrompt(facts),
    operation: 'dashboard/write-finding-explanation',
    provenance: (at) => findingProvenance(finding, facts, { ...at, until }),
    current,
  });
}

async function processNoteIn(
  ctx: TeamContext,
  input: { scopeId: string; entity: string; period: ProcessPeriod },
  write: boolean,
): Promise<ExplanationView> {
  const off = offAnswer(ctx.c.env, write);
  if (off) return off;
  const dash = await teamScope(ctx);
  // A note's facts roll with the clock, so it is current for a slice of its period, not by digest.
  const current = (filed: { written_at: string }) => noteIsCurrent(input.period, filed.written_at, Date.now());
  if (!write) {
    // The read needs only the scope check, not the replay: the filed note is what is shown.
    const { scope } = await resolveBrowsableScope(dash, teamPlane(ctx), input.scopeId);
    return explanationViewIn(dash, ctx.c.env, processSubject(scope, input.entity, input.period), current);
  }
  const { answer, scope } = await processMapIn(dash, teamPlane(ctx), input.scopeId, input.period, input.entity);
  const replayed = answer.current;
  if (!replayed) {
    throw new HTTPException(409, { message: `there is no replay to write a note from (${answer.unavailable ?? 'no counts'})` });
  }
  const facts = processFacts(input.entity, input.period, replayed, answer.previous);
  return writeExplanationIn(ctx, dash, {
    subject: processSubject(scope, input.entity, input.period),
    facts,
    prompt: processPrompt(facts),
    operation: 'dashboard/write-process-note',
    provenance: (at) => processProvenance(scope, replayed, at),
    current,
  });
}

/**
 * One question to the assistant (#2283), answered by a model that reads the dashboard through
 * tools. Each tool calls the same guarded function its route does, as the caller, so a tool
 * reads what the person may read and nothing more: a member without `dashboard:read-findings`
 * gets a refusal from the findings tools, which the model is told to pass on. The budget is the
 * #1749 reservation: one unit per question, however many tool calls it takes.
 */
async function askIn(ctx: TeamContext, input: { messages: Array<{ role: 'user' | 'assistant'; text: string }> }) {
  offAnswer(ctx.c.env, true);
  const { c, node } = ctx;
  const dash = await teamScope(ctx);
  const question = input.messages[input.messages.length - 1]!.text;
  let reservation: string | null = null;
  const ex = explainerFor(c.env, async () => {
    reservation = ((await dash.invoke('dashboard/reserve-explanation', { subject: `ask:${ulid()}` })) as { id: string }).id;
  });
  // `offAnswer` above has already refused a deployment that writes nothing; this narrows the type.
  if ('off' in ex) throw new HTTPException(409, { message: 'AI explanations are not turned on for this deployment' });

  /**
   * Run a read as the caller. A refused gate is an answer the model passes on; any other 4xx
   * (an app id that is not this team's, a malformed argument) is an answer too, so the model can
   * correct itself instead of the turn failing. Shaped and fitted for the model either way.
   *
   * Anything else is the platform's failure, and its message is the platform's (a SQL error, an
   * upstream URL): it is logged here and the model, and through it the person, is told only that
   * the read failed on the platform's side.
   */
  const timed: AskRead[] = [];
  const asCaller = async (tool: string, read: () => Promise<unknown>): Promise<unknown> => {
    const started = Date.now();
    // The slot is taken when the read is asked, so reads that run side by side are numbered in the
    // order they were asked, not the order they finished.
    const slot = timed.length;
    timed.push({ tool, rows: null, ms: 0, ok: false });
    const note = (output: unknown, counted: unknown = output) => {
      timed[slot] = { tool, rows: rowsOf(counted), ms: Date.now() - started, ok: !readFailed(output) };
      return output;
    };
    try {
      // Rows are counted as the read returned them, before the fit cuts the list for the model.
      const shaped = shapeForModel(await read());
      return note(fitToolOutput(shaped), shaped);
    } catch (e) {
      note({ error: 'failed' });
      if (errorCodeOf(e) === 'permission_denied' || (e instanceof HTTPException && e.status === 403)) return REFUSED;
      if (e instanceof HTTPException && e.status >= 400 && e.status < 500) return { error: e.message };
      const status = isSubstratError(e) ? e.status : 0;
      if (status >= 400 && status < 500) return { error: (e as Error).message };
      console.warn(JSON.stringify({ msg: 'ask: a read failed', tool, error: e instanceof Error ? e.message : String(e) }));
      return { error: READ_FAILED };
    }
  };
  // Every declared read, through the route's own handler: the person's access, exactly (#2283).
  const handlers = routeHandlers as unknown as Record<string, (ctx: TeamContext, input: unknown) => Promise<unknown>>;
  const tools: Record<string, ModelTool<any>> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any -- each tool parses its own input
  for (const [name, decl] of exposedReads(dashboardRoutes)) {
    // The route's published output, applied as the HTTP mount applies it: a field the handler
    // returns and the route does not declare is stripped here too, so the model reads what the
    // person's browser would, and nothing a row happens to carry beyond it.
    const output = (decl as { output?: { parse(v: unknown): unknown } }).output;
    tools[toolNameOf(name)] = {
      description: decl.summary,
      // A route with no input takes none; the SDK parses the model's arguments with this before `execute`.
      input: 'input' in decl ? decl.input : z.object({}),
      execute: (input: unknown) =>
        asCaller(toolNameOf(name), async () => {
          const result = await handlers[name]!(ctx, input);
          return output ? output.parse(result) : { ok: true };
        }),
    };
  }
  // Two reads no route answers in this shape: a finding's redacted evidence (#1749's facts), and
  // an app's process map as counts, which the map's own route answers as the whole replay.
  tools.finding_evidence = {
    description: 'Read one finding’s evidence: its failure records (who refused, status codes, redacted messages) or sweep runs, and its likely cause.',
    input: z.object({ id: z.string().min(1).max(64) }),
    execute: ({ id }: { id: string }) => asCaller('finding_evidence', async () => (await findingFactsIn(await findingsPlane(ctx, 'read'), id, {})).facts),
  };
  tools.process_map = {
    description: 'One app’s process map: a declared lifecycle replayed over a period, as counts per state and move, against the period before. Takes the app’s scopeId.',
    input: z.object({ scopeId: z.string().min(1), entity: z.string().min(1).max(128).optional(), period: z.enum(['24h', '7d', '30d']).optional() }),
    execute: ({ scopeId, entity, period }: { scopeId: string; entity?: string; period?: ProcessPeriod }) =>
      asCaller('process_map', async () => {
        const { answer } = await processMapIn(dash, teamPlane(ctx), scopeId, period ?? '7d', entity);
        if (!answer.current || !answer.entity) return { processes: answer.processes, unavailable: answer.unavailable ?? 'no counts' };
        return { processes: answer.processes, ...processFacts(answer.entity, answer.period, answer.current, answer.previous) };
      }),
  };

  let run;
  try {
    run = await ex.host.run({
      spec: ex.spec,
      attribution: { tenant: node.tenantId, scope: node.scopeId, vertical: dashboardManifest.id, version: dashboardManifest.version, operation: 'dashboard/ask' },
      system: ASK_SYSTEM,
      messages: input.messages.map((m) => ({ role: m.role, content: m.text })),
      tools,
      maxSteps: ASK_MAX_STEPS,
      maxOutputTokens: 600,
      temperature: 0.2,
    });
  } catch (e) {
    if (reservation === null && errorCodeOf(e) === 'rate_limited') return { events: endedTurn(question, { budget: true }) };
    if (reservation === null) throw e;
    await dash.invoke('dashboard/settle-explanation', { id: reservation, outcome: 'failed', usage: null, filed: null });
    console.warn(JSON.stringify({ msg: 'ask failed', error: e instanceof Error ? e.message : String(e) }));
    return { events: endedTurn(question, { error: { code: 'model_unavailable', message: 'The assistant could not answer; try again in a while.' } }) };
  }
  const usage = { model: run.line.model, inputTokens: run.line.inputTokens, outputTokens: run.line.outputTokens, listUsd: run.line.listUsd };
  const text = cleanText(run.text);
  if (!text) {
    await dash.invoke('dashboard/settle-explanation', { id: reservation, outcome: 'failed', usage, filed: null });
    return { events: endedTurn(question, { error: { code: 'empty_answer', message: 'The assistant had nothing to say; try asking another way.' } }) };
  }
  const writtenAt = run.line.at;
  await dash.invoke('dashboard/settle-explanation', {
    id: reservation,
    outcome: 'filed',
    usage,
    filed: {
      digest: await factsDigest(input.messages),
      text,
      provenance: { writtenAt, model: run.label, since: writtenAt, until: writtenAt, sources: [], summary: askSummary(run.steps) },
    },
  });
  const budget = (await dash.invoke('dashboard/explanation-budget', {})) as ExplanationBudget;
  const exhausted = budget.person.used >= budget.person.limit || budget.team.used >= budget.team.limit;
  // #1749: the "query it ran" is for everyone with a seat in the team, owners and admins included
  // (the owner's decision). It is withheld here, in the host, from a caller with no roster row
  // (null role), who is not known to hold a seat.
  const role = await dash.invoke<string | null>('dashboard/my-role', {});
  const queryRan = role === null ? undefined : { reads: timed, elapsedMs: run.line.elapsedMs, listUsd: run.line.listUsd };
  return { events: answeredTurn({ question, steps: run.steps, text, producedAt: writtenAt, model: run.label, budgetExhausted: exhausted, ...(queryRan ? { queryRan } : {}) }) };
}

/** Whether this deployment writes AI text, and the caller's budget: one read for a whole page. */
async function explanationsStatusIn(ctx: TeamContext): Promise<ExplanationView> {
  const off = offAnswer(ctx.c.env, false);
  if (off) return off;
  return explanationViewIn(await teamScope(ctx), ctx.c.env, null, () => false);
}

/** The team's dashboard scope, reached as the caller — where every member operation runs its own check. */
function teamScope({ host, node }: TeamContext) {
  return host.getScope(node.principal, node.tenantId, node.scopeId);
}

/**
 * Delete the path's team — the Settings danger zone. Confirmation is checked against this team's
 * name. The control plane decides first: it refuses while the team manages a tenant that is not
 * deleted, and once it has moved the tenant into `deleting` none can be added, so nothing here is
 * undone for a delete it would refuse. Then the in-scope operation checks ownership again, revokes
 * the roster and records the request to end the tenant. Apps are deprovisioned and the members'
 * logins severed here; the rest is the executor's (`team-deletion.ts`). It is run here once the apps
 * are offline, and from ten minutes on by the sweeper for as long as it has not landed, so a failure
 * after the roster is revoked delays the delete and never loses it. One before that leaves the team
 * its owner, who can ask again: the control plane answers a repeat the same.
 */
async function deleteTeamIn(ctx: TeamContext, confirm: string): Promise<{ deleted: true }> {
  const { c, host, node } = ctx;
  const team = await host.admin.getTenant(STAFF, node.tenantId);
  if (!team || confirm.trim().toLowerCase() !== team.name.trim().toLowerCase()) {
    throw new HTTPException(400, { message: 'type the organization name to confirm deletion' });
  }
  const dash = await teamScope(ctx);
  // Asked before the control plane is: only the owner's delete may reach it. The operation below decides again.
  if ((await dash.invoke<string | null>('dashboard/my-role', {})) !== 'owner') throw substratError('permission_denied', OWNER_DELETES_TEAM);
  // Before the delete commits: afterwards no member is left who could ask again.
  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  if (!(await enrollTeamScope(c.env, node.tenantId, node.scopeId))) {
    throw new HTTPException(503, { message: 'the organization could not be deleted just now, and nothing was changed — try again in a moment' });
  }
  await endOnPlatform(cp);
  // Owner check + roster revocation, in-scope, BEFORE any app is touched.
  const { members } = (await dash.invoke('dashboard/delete-team', {})) as {
    members: Array<{ principal: string; roleKey: string }>;
  };
  // Deprovision every app — the same per-app path as deleting one by hand, so
  // shared-plane scopes archive and hostnames stop resolving (`deprovisionAll`: best-effort per app).
  const apps = await allApps(dash);
  // Every app's issuer, resolved while the auth-servers are still among the apps (#1619).
  const issuers = await teamIssuersFor(host, cp, apps);
  await deprovisionAll(apps.map((a) => a.app_scope_id), async (id) => {
    const mcpIssuerScopeId = await mcpIssuerOf(dash, id, issuers);
    await deprovisionApp(host, {
      node,
      appScopeId: scopeId.parse(id),
      controlPlane: cp,
      ...(mcpIssuerScopeId ? { mcpIssuerScopeId } : {}),
    });
  }, async (id) => cp?.releaseBoundTo(scopeId.parse(id)));
  // The logins go now, whatever the platform answers below; the shared directory's links go with the tenant.
  for (const m of members) await host.admin.unlinkIdentity(STAFF, node.tenantId, principalId.parse(m.principal));
  await hostFor(c.env, { teamDeletion: 'now' })
    .drainDue(node.tenantId, node.scopeId)
    .catch((e: unknown) => console.error('dashboard: team delete left to the sweeper', { tenantId: node.tenantId, reason: e instanceof Error ? e.message : String(e) }));
  forgetTenant(resolveMemoFor(c.env.CONTROL_PLANE), node.tenantId);
  deleteCookie(c, TEAM_COOKIE, { path: '/' });
  return { deleted: true };
}

/** Move the team's platform tenant into `deleting`, or say why the team stays as it is. */
async function endOnPlatform(cp: TenantNarrowedControlPlane | undefined): Promise<void> {
  try {
    // A team that never reached the shared directory has nothing to end there.
    if (await cp?.getTenant()) await cp?.deleteTenant();
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 409) {
      throw new HTTPException(409, { message: `Nothing was changed. ${e.message} Ask Substrat to delete them.` });
    }
    console.error('dashboard: team delete not confirmed by the control plane', { reason: e instanceof Error ? e.message : String(e) });
    throw new HTTPException(503, { message: 'the delete could not be confirmed, so the organization is still here, though its apps may already be offline — try again in a moment to finish' });
  }
}

/**
 * The team's roster — active members + outstanding invites, one page newest-first
 * (`{ entries, nextCursor }`, keyset on the roster row id). Org-bounded small, but the
 * envelope is the ONE list-read shape (contracts pagination.ts).
 */
async function listMembersIn(ctx: TeamContext, page: ListPageQuery) {
  return (await teamScope(ctx)).invoke<Page<z.input<typeof memberRow>>>('dashboard/list-members', {
    limit: page.limit,
    cursor: page.cursor,
  });
}

/** The signed-in person's display name, for the invite email's "from". The session was verified by `teamContext`. */
async function inviterName({ c }: TeamContext): Promise<string | null | undefined> {
  return (await signedInUser(c))?.name;
}

/**
 * Invite a member to the team at a role. The in-scope op enforces the §5.1 bound (invite
 * only at a role you already hold) and composes the invites engine, then we email the
 * invitee an accept link.
 *
 * The email is sent HERE, host-side, because this is the only place the raw address
 * exists: the invites engine hashes the identifier and the `invites.sent` event carries
 * only the hash (piiClass 'none'), so no outbox executor could recover an address to send
 * to. Delivery is best-effort — the invitation is already committed, so a send failure is
 * reported (`emailDelivered: false`) rather than rolling back a recorded invite; the
 * returned `acceptUrl` lets the inviter share the link manually and is what a resend uses.
 */
async function inviteMemberIn(ctx: TeamContext, body: { email: string; roleKey: 'admin' | 'member' | 'viewer' }) {
  const { c, host, node } = ctx;
  const { invitationId } = (await (await teamScope(ctx)).invoke('dashboard/invite-member', body)) as { invitationId: string };
  const sent = await mailInvite(c.env, host, new URL(c.req.url).origin, node, await inviterName(ctx), body.email, invitationId);
  return { invitationId, ...sent };
}

/**
 * Re-send a pending invite's email — the resend button. Re-mints the accept link and mails
 * it again to the address kept in the readable roster (the invites engine stores only a
 * hash). The in-scope op re-checks manage-members + the §5.1 role bound and refreshes a
 * lapsed invitation; a 404 means there is no such pending invite to resend.
 */
async function resendInviteIn(ctx: TeamContext, invitationId: string) {
  const { c, host, node } = ctx;
  const resent = (await (await teamScope(ctx)).invoke('dashboard/resend-invite', { invitationId })) as
    | { invitationId: string; email: string; roleKey: string }
    | null;
  if (!resent) throw new HTTPException(404, { message: 'no such pending invite' });
  const sent = await mailInvite(c.env, host, new URL(c.req.url).origin, node, await inviterName(ctx), resent.email, resent.invitationId);
  return { invitationId: resent.invitationId, ...sent };
}

/**
 * A pending invite's accept link, to copy and share — the roster's "Copy link". A pure
 * read: it sends no email and changes nothing. The in-scope op asks what a resend asks
 * (manage-members, and the §5.1 bound on the invite's role), and answers for an OPEN
 * invitation only — a lapsed one is a 409 pointing at Resend, which is what renews it.
 * The token expires with the invitation, never after it.
 */
async function inviteLinkIn(ctx: TeamContext, invitationId: string) {
  const { c, node } = ctx;
  const live = (await (await teamScope(ctx)).invoke('dashboard/invite-link', { invitationId })) as
    | { invitationId: string; expiresAt: string }
    | { lapsed: true }
    | null;
  if (!live) throw new HTTPException(404, { message: 'no such pending invite' });
  if ('lapsed' in live) throw new HTTPException(409, { message: 'invite expired — use Resend to renew it' });
  const acceptUrl = await inviteAcceptUrl(c.env, new URL(c.req.url).origin, node, live.invitationId, Date.parse(live.expiresAt));
  return { invitationId: live.invitationId, acceptUrl, expiresAt: live.expiresAt };
}

/**
 * Remove a member. The op revokes the roster row and asks the membership executor (#1184)
 * to take the role away; it runs inline, so the answer says what happened: `pending: false`
 * done, `pending: true` when the backstop owns it, 409 refused, `removed: false` when there
 * was no removable member by that id. The login is severed either way, since the removal
 * itself is committed.
 */
/**
 * Sever a person's login from the team: the dashboard's directory (under `shared`, local then the
 * shared directory, both or it throws), then, outside `shared`, the shared plane's mirrored link, so
 * their CLI push loses the workspace too (best-effort, and logged when it fails — #1343). Every
 * cached way into the team is dropped in this isolate.
 */
async function severLogin(env: Env, host: ScopeHost, node: DashboardNode, principal: PrincipalId): Promise<void> {
  await host.admin.unlinkIdentity(STAFF, node.tenantId, principal);
  if (env.DASHBOARD_DIRECTORY?.trim() !== 'shared') {
    await unmirrorIdentityLink({
      tenantId: node.tenantId,
      principal,
      plane: () => controlPlaneFor(env, node.tenantId, node.principal),
      log: (line) => console.error(JSON.stringify(line)),
    });
  }
  forgetTenant(resolveMemoFor(env.CONTROL_PLANE), node.tenantId);
}

async function removeMemberIn({ c, node }: TeamContext, memberId: string): Promise<{ removed: boolean; pending: boolean }> {
  // Its own host: only one with the membership executor registered runs it inline.
  const host = hostFor(c.env, { membership: true });
  const scope = await host.getScope(node.principal, node.tenantId, node.scopeId);
  await enrollTeamScope(c.env, node.tenantId, node.scopeId);
  const outcomes: ExecutorOutcome[] = [];
  const removed = (await scope.invoke('dashboard/remove-member', { memberId }, {
    onExecutorOutcomes: (o) => outcomes.push(...o),
  })) as { principal: string; roleKey: string; alreadyRemoved?: true } | null;
  if (!removed) return { removed: false, pending: false };
  const principal = principalId.parse(removed.principal);
  // Sever their login from the team, so it also disappears from their own switcher. First, so a
  // failure below can leave at most a seat no login reaches. A retried DELETE of a row already
  // revoked severs it again (#5136 review): under `DASHBOARD_DIRECTORY=shared` the unlink fails
  // unless both directories take it, and the roster was revoked before it.
  await severLogin(c.env, host, node, principal);
  if (removed.alreadyRemoved) return { removed: false, pending: false };
  const verdict = effectVerdict(outcomes, 'remove', principal);
  if (verdict.kind === 'refused') throw new HTTPException(409, { message: `the removal was refused: ${verdict.reason}` });
  // The person's dashboard-scope seats go with the removal inside the executor (`takeScopeSeats`),
  // inline or when the retry carries a pending one out, so nothing is taken here.
  return { removed: true, pending: verdict.kind !== 'done' };
}

/**
 * K-82 step 3: take every role `principal` holds at the team's dashboard scope, when they leave.
 * The one-time conversion seats each person's role there before `DASHBOARD_SCOPE_MEMBERSHIP` goes
 * on, and a scope-node role confers in the scope whatever the switch says. A removal takes those
 * seats in the membership executor (`takeScopeSeats`); leaving asks no executor, so it takes them
 * here, bounded by the leaver's own membership. It runs after the login is severed: a take that
 * fails then leaves a seat no login reaches, which no person can use.
 */
async function takeDashboardScopeRoles(host: ScopeHost, tenant: TenantId, scope: ScopeId, principal: PrincipalId): Promise<void> {
  for (const { roleKey } of await host.listScopeRoleHolders(tenant, scope, principal)) {
    await host.admin.unassignRole(STAFF, { principalId: principal, roleKey, node: { tenantId: tenant, scopeId: scope } });
  }
}

/**
 * Leave the team — the caller detaches themselves: mark their roster row revoked, then
 * sever their identity link so the team leaves their switcher and they can no longer
 * resolve into it. If the selected-team cookie names this team it is cleared, so the next
 * load re-resolves (another team, or onboarding if this was their last); a cookie naming
 * another of their teams is left alone, because the path, not the cookie, says which team
 * is being left. Self-service; no role needed beyond membership.
 */
async function leaveTeamIn(ctx: TeamContext): Promise<{ left: true }> {
  const { c, host, node } = ctx;
  await (await teamScope(ctx)).invoke('dashboard/leave-self', {});
  // The login first, as a removal does, so a failed take below leaves no way back into the team.
  // `leave-self` changes nothing on a row already revoked, so a leave asked again severs again.
  await severLogin(c.env, host, node, node.principal);
  if (scopeMembershipOn(c.env)) await enrollTeamScope(c.env, node.tenantId, node.scopeId);
  await takeDashboardScopeRoles(host, node.tenantId, node.scopeId, node.principal);
  if (getCookie(c, TEAM_COOKIE) === node.tenantId) deleteCookie(c, TEAM_COOKIE, { path: '/' });
  return { left: true };
}

// -- deployments & previews (#2170) -------------------------------------------
// The verticals this team pushed. Every handler resolves its slug against the team's OWN
// verticals (`assertOwnedFromCp`), so a slug another team pushed answers as an unknown one.
// The writes ask the caller's role first (`assertMayManageApps`, #1595); reads stay open, so a
// `viewer` still sees what they may not touch.

/** The team's control plane, narrowed to it and acting for the caller. */
const teamPlane = ({ c, node }: TeamContext): TenantNarrowedControlPlane => controlPlaneFor(c.env, node.tenantId, node.principal);

/**
 * Promote one of the team's verticals to `prod` — the one channel (#524; dev/staging retired). Self-
 * serve while the vertical is PRIVATE (its blast radius is this tenant alone — merge-to-main
 * deploys and dashboard rollback both land here). Prod on a LISTED vertical is refused:
 * publishing widened the audience, so that promotion is a staff decision again. For a non-prod
 * environment a builder creates a preview, not a second channel. The slug is verified to be one
 * of the caller's own deployments before anything is promoted; the registry additionally refuses
 * non-admitted versions and unacknowledged digest changes below the seam.
 */
/**
 * K-79 (amended): a promote the plane refused for the safety copies it would skip, with every install
 * it named. Answered by `onError` as a 412 carrying that list beside its reason, for the dialog's box.
 */
class CopySkipRefused extends Error {
  constructor(message: string, readonly copySkipped: PromoteCopySkip[]) {
    super(message);
    this.name = 'CopySkipRefused';
  }
}

/** K-79 (amended): the same for a promote refused for the installs that get no copy at all, in counts. */
class NoCopyRefused extends Error {
  constructor(message: string, readonly noCopy: PromoteNoCopy) {
    super(message);
    this.name = 'NoCopyRefused';
  }
}

async function promoteDeploymentIn(
  ctx: TeamContext,
  { slug, channel, versionId, acknowledge }: z.infer<(typeof dashboardRoutes)['dashboard/promote-deployment']['input']>,
): Promise<z.infer<(typeof dashboardRoutes)['dashboard/promote-deployment']['output']>> {
  await assertMayManageApps(ctx.host, ctx.node);
  const cp = teamPlane(ctx);
  const target = await ownedDeploymentOrThrow(cp, slug); // your vertical, or 4xx
  if (channel === 'prod' && target.listed) {
    throw new HTTPException(403, { message: 'production for a published vertical is promoted by the Substrat team' });
  }
  let answer: Awaited<ReturnType<typeof cp.promote>>;
  try {
    answer = await cp.promote(slug, channel, versionId, acknowledge);
  } catch (e) {
    // #2333: a review that moved under the acknowledgement (or a migration acknowledgement with
    // none) is answered with its reason, which the dialog reads to re-read the review and ask again.
    // K-79: so is a safety copy that failed, where the dialog offers to release without it.
    const body = e instanceof ControlPlaneError ? e.body : undefined;
    const reason = promoteReviewReasonIn(body) ?? (isPrePromoteCopyRefusal(body) ? PRE_PROMOTE_COPY_REASON : undefined);
    if (reason) throw substratError('precondition_failed', e instanceof Error ? e.message : String(e), { reason });
    // K-79 (amended): one that would take no copy of some installs, with every one of them, which the
    // dialog lists and the person acknowledges by name.
    const copySkipped = prePromoteCopySkipsIn(body);
    if (copySkipped) throw new CopySkipRefused(e instanceof Error ? e.message : String(e), copySkipped);
    // And one that would change installs it takes no copy of at all, with how many, for the person to accept.
    const noCopy = prePromoteNoCopyIn(body);
    if (noCopy) throw new NoCopyRefused(e instanceof Error ? e.message : String(e), noCopy);
    // Track B: a version without the supervisor class, refused while installs live in facets (a
    // rollback is where a team meets it), or one with facets alone while installs are in the object form.
    // Its reason rides along, so the page says what to do.
    const held = e instanceof ControlPlaneError ? problemReasonOf(e.body) : undefined;
    if (held === FACET_SCOPES_NEED_CLASS_REASON || held === OBJECT_SCOPES_LEFT_REASON || held === OBJECT_BROKERS_LEFT_REASON) {
      throw substratError('conflict', (e as ControlPlaneError).message, { reason: held });
    }
    // A promote that served but could not move one install beside another refusal (an export break)
    // names the installs it left behind and what it warns of, in the words the success toast uses.
    if (e instanceof ControlPlaneError && e.status === 409) {
      const said = [...notMovedIn(e.body).map(notMovedSentence), ...promoteWarningsIn(e.body)];
      if (said.length > 0) {
        e.message = `${e.message} ${said.join(' ')}`; // the body stays, for the dialog's own reads
      }
    }
    throw e;
  }
  // K-79: an install the promote took no safety copy of is named to the person promoting, who reads
  // that the migration runs on it without one.
  const skipped = answer?.safetyCopiesSkipped ?? [];
  const notMoved = answer?.installsNotMoved ?? [];
  const warnings = promoteWarningsIn(answer);
  return {
    promoted: true,
    ...(skipped.length > 0 ? { safetyCopiesSkipped: skipped } : {}),
    ...(notMoved.length > 0 ? { installsNotMoved: notMoved } : {}),
    ...(answer?.heldInstalls ? { heldInstalls: answer.heldInstalls } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * What promoting `versionId` to `prod` would change in the permission surface (#1677): the
 * registry of the version `prod` serves now against the registry of the one being
 * promoted, so the dashboard can show the diff BEFORE it promotes rather than a digest pair
 * after a refusal. It only reads — the acknowledgement stays the registry's gate on the
 * promote, and this route is how a human reads what they are acknowledging.
 *
 * A read that fails FAILS the route (the plane's own status, 502 when unreachable). It
 * never degrades to "no registry": the dashboard reads `null` as "cannot diff, ask for an
 * acknowledgement", and a transport error must not be able to spell that.
 *
 * Owner-checked like the rest of the deployments routes; open to any role, like the other
 * reads — a `viewer` may see what they may not touch.
 */
async function promotionReviewIn(ctx: TeamContext, slug: string, versionId: string) {
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug);
  const review = await cp.promotionReview(slug, versionId);
  if (!review.serving || review.serving.versionId === versionId) return review;
  const [serving, incoming] = await Promise.all([
    cp.versionById(slug, review.serving.versionId),
    cp.versionById(slug, versionId),
  ]);
  return {
    ...review,
    serving: { ...review.serving, version: serving?.version },
    incoming: { ...review.incoming, version: incoming?.version },
  };
}

/**
 * One channel's promotion timeline (newest first) — the rollback picker. Each entry is a
 * recorded go-live moment: version, what it replaced, who, and exactly when (the instant
 * a PITR restore would rewind the data to).
 */
async function channelHistoryIn(ctx: TeamContext, slug: string, channel: 'prod') {
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug);
  return cp.channelHistory(slug, channel);
}

/**
 * One vertical's operational-failure history (#559 step 5) — why the team's deploy / preview /
 * provision failed, from the durable record, so a red CI run is explainable from the
 * dashboard without staff involvement. Read from the shared plane's record (tenant-pinned in
 * the authority seam). Newest first — one page is the story, not an archive walk.
 */
async function deploymentFailuresIn(ctx: TeamContext, slug: string) {
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug);
  return cp.listOpsFailures({ vertical: slug, limit: 50 });
}

/**
 * The release ledger (#1236): the version as the axis every other fact is read
 * against. Nothing here is newly recorded — push instants, go-live moments,
 * version pins, and the version-stamped health facts all exist; this route is
 * the join that did not. Metrics are tolerated to "unavailable" (an
 * unconfigured plane, a truncated service map) and rendered as unknown — never
 * as zero traffic, which would read as "the broken version went quiet". The
 * scope read is NOT tolerated: a failed one would render as "0 pinned / 0
 * following prod" — the same misreading, on the adoption column — so the route
 * fails and the panel hides instead.
 */
async function deploymentReleasesIn(ctx: TeamContext, slug: string) {
  const { c, node } = ctx;
  const cp = teamPlane(ctx);
  const deployment = await ownedDeploymentOrThrow(cp, slug); // your vertical, or 4xx
  const [prodHistory, scopes, failures, metrics] = await Promise.all([
    cp.channelHistory(slug, 'prod'),
    cp.listScopes(slug),
    cp.listOpsFailures({ vertical: slug, limit: 400 }),
    // An open page asks twice a minute (#4454): traffic is at most a minute old, the rest is as it is now.
    telemetry(c, node.tenantId, 'metrics', { hours: 24, vertical: slug }, () => cp.observabilityMetrics(24, slug)).catch(() => null),
  ]);
  return deriveReleases({ deployment, prodHistory, scopes, failures, metrics });
}

/**
 * The release chart's series (#1236): traffic over the window with every push and
 * go-live drawn on it — the marker view the issue asks for. The buckets come from
 * the plane's bucketed read (501 there ⇒ `available: false`, and the chart says
 * "not available" rather than drawing a flat line that reads as silence); the
 * markers come from the registry, so a push that produced no traffic still gets
 * its line — exactly the case worth seeing.
 */
async function deploymentTrafficIn(ctx: TeamContext, slug: string, hours = 24) {
  // The window is also the marker grid, so it is a whole number of hours (1–72): the route's
  // input says so, and a value outside it is a 400 rather than a clamp.
  const { c, node } = ctx;
  const cp = teamPlane(ctx);
  const deployment = await ownedDeploymentOrThrow(cp, slug); // your vertical, or 4xx
  const [prodHistory, buckets] = await Promise.all([
    cp.channelHistory(slug, 'prod'),
    telemetry(c, node.tenantId, 'deployment-traffic', { hours, vertical: slug }, () => cp.observabilityMetricsSeries(hours, slug)).catch(() => null),
  ]);
  // The markers need the ledger's version rows (push + go-live instants), not its
  // health joins — so the adoption/failure reads are skipped deliberately here.
  const { releases } = deriveReleases({ deployment, prodHistory, scopes: [], failures: [], metrics: null });
  return deriveTrafficSeries({ buckets, releases, prodHistory, hours, now: new Date() });
}

/**
 * The same record, grouped by failure shape (#1233, the builder slice): counted
 * groups over the vertical's rows, derived worker-side from the tenant-forced
 * read — the staff issues store is fleet-scoped and cannot be narrowed to a
 * tenant, but every row carries its fingerprint and a builder's own rows group
 * the same way. Counts cover the evidence window (90-day retention), and there
 * is no lifecycle here — verdicts are staff concerns on the fleet store.
 */
async function deploymentIssuesIn(ctx: TeamContext, slug: string) {
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug);
  // Two capped pages of evidence — enough for a story, bounded for a request.
  return deriveFailureGroups(await cp.listOpsFailures({ vertical: slug, limit: 400 }));
}

/**
 * Remove one of the team's verticals from the registry (versions + channels included). A LISTED
 * vertical is refused — publishing widened the audience, so retiring it is a staff decision.
 * Below the seam the plane refuses while any scope still runs the vertical (the refusal names
 * the count) — delete the apps first, so this can never strand an install. Deployed dispatch
 * scripts become orphans for cleanup (#248).
 */
async function deleteDeploymentIn(ctx: TeamContext, slug: string): Promise<{ removed: true }> {
  await assertMayManageApps(ctx.host, ctx.node);
  const cp = teamPlane(ctx);
  // `listed` is on the vertical row, so the ownership read is the only one needed.
  if ((await assertOwnedFromCp(cp, slug)).listed) {
    throw new HTTPException(403, { message: 'a published vertical is removed by the Substrat team' });
  }
  await cp.deleteVertical(slug);
  return { removed: true };
}

// -- the installs a vertical still backs (#1592) ------------------------------
// The delete above refuses while a scope is bound to the vertical, and names a count.
// These are the list that count is counting and the two acts that clear it: Move (the
// primary one — a rename that forks the lineage strands LIVE installs) and Retire (the
// guarded one — it wipes storage, so it demands the count typed). Owned-slug-checked like
// the routes around them; the tenant narrowing and the typed-confirmation guard live in
// `bound-scopes.ts`, where they are tested without a worker.

/** A refusal `bound-scopes.ts` made itself, surfaced under its own status. */
async function asHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof BoundScopeError) throw new HTTPException(e.status as ContentfulStatusCode, { message: e.message });
    throw e;
  }
}

/**
 * The team's tenant-narrowed plane and its dashboard scope, once the vertical is verified to be
 * theirs. `act` additionally asks the dashboard scope whether their role may change installs; a
 * read does not, so a `viewer` still sees what a refused delete was counting.
 */
async function boundScopesIn(ctx: TeamContext, slug: string, act: boolean) {
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug); // your vertical, or 4xx
  if (act) await assertMayManageApps(ctx.host, ctx.node);
  return { cp, dash: await teamScope(ctx) };
}

// #2347: what each chosen install's move would apply, and the binding to acknowledge it with.
// Read by the Move dialog before it asks, and gated like the move itself.
async function reviewScopeMoveIn(ctx: TeamContext, slug: string, body: { scopeIds: string[]; target: string }) {
  const { cp } = await boundScopesIn(ctx, slug, true);
  return asHttp(() => readMoveReview(cp, { vertical: slug, ...body }));
}

async function moveScopesIn(
  ctx: TeamContext,
  slug: string,
  body: { scopeIds: string[]; target: string; ackMigrations?: boolean; reviews?: Record<string, PromotionReviewBinding> },
) {
  const { cp } = await boundScopesIn(ctx, slug, true);
  return asHttp(() => moveBoundScopes(cp, { vertical: slug, ...body }));
}

async function retireScopesIn(
  ctx: TeamContext,
  slug: string,
  body: {
    scopeIds: string[];
    confirm: string;
    exportOffered?: boolean;
    withoutCopy?: { scopeId: string; acknowledge: string; reason: string };
  },
) {
  // #5537: re-checked here as `confirm` is, before anything is read or written.
  if (body.withoutCopy && body.withoutCopy.acknowledge !== WITHOUT_COPY_PHRASE) {
    throw new HTTPException(400, { message: `type “${WITHOUT_COPY_PHRASE}” to delete a snapshot fork without a copy — nothing was deleted` });
  }
  const { cp, dash } = await boundScopesIn(ctx, slug, true);
  // D-84, as `removeAppIn` asks of a single delete, and by the same reading (`pluginInstalls`): a plugin's
  // data goes with it, so retiring one carries the confirmation that its export was offered. Judged before
  // the first install is taken down, so the answer changes nothing. It is an answer and not an error: the
  // dialog lists the plugins and offers each one's export, and an older page shows the failure's words.
  const { exportOffered, withoutCopy, ...rest } = body;
  const retire = {
    ...rest,
    ...(withoutCopy ? { withoutCopy: { scopeId: withoutCopy.scopeId, reason: withoutCopy.reason } } : {}),
  };
  if (!exportOffered) {
    const plugins = await cp.pluginInstalls();
    const asked = [...new Set(retire.scopeIds)].filter((id) => plugins.has(id));
    if (asked.length > 0) {
      const rows = new Map((await asHttp(() => readBoundScopes(cp, slug))).scopes.map((s) => [s.id, s.name]));
      // Whether the dashboard can export it: the export reads the app's own page, which an install made elsewhere has none of.
      const needsExport = await Promise.all(
        asked.map(async (id) => ({ scopeId: id, name: rows.get(id) ?? id, canExport: (await appByScopeId(dash, id)) !== undefined })),
      );
      const names = needsExport.map((p) => p.name).join(', ');
      const many = needsExport.length > 1;
      return {
        retired: [] as string[],
        failure: {
          scopeId: needsExport[0]!.scopeId,
          message:
            `${names} ${many ? 'are plugins' : 'is a plugin'}: ${many ? 'their' : 'its'} data is deleted with ${many ? 'them' : 'it'}. ` +
            (needsExport.every((p) => p.canExport)
              ? `Export ${many ? 'them' : 'it'} from the app page first, or confirm retiring without an export. `
              : needsExport.some((p) => p.canExport)
                ? `${needsExport.filter((p) => !p.canExport).map((p) => p.name).join(', ')} ${needsExport.filter((p) => !p.canExport).length > 1 ? 'have' : 'has'} no app page in this dashboard and cannot be exported from here; export the others from their app pages first, and confirm retiring without an export only if you do not need the data. `
                : `${many ? 'They have' : 'It has'} no app page in this dashboard, so ${many ? 'they' : 'it'} cannot be exported from here; confirm retiring without an export only if you do not need ${many ? 'their' : 'its'} data. `) +
            'Nothing was retired.',
        },
        needsExport,
      };
    }
  }
  return asHttp(() =>
    retireBoundScopes(cp, { vertical: slug, ...retire }, async (id) => {
      // An app this dashboard installed has a row of its own; close it, or the Apps list
      // keeps showing an app whose storage is gone. A scope with no row (a fork, or an
      // install from before the dashboard tracked them) answers "no app" — nothing to close.
      await dash.invoke('dashboard/delete-app', { appScopeId: id }).catch(() => undefined);
    }),
  );
}

// -- builder previews / environments (#509) ---------------------------------
// The per-vertical, builder-facing half of `substrat preview`: create / list / reap a
// preview (a scope with data bound to a version, at its own URL), and attach a custom
// domain to one — turning a pinned preview into a long-lived test environment. Owned-slug
// checked like promote; a preview forks the caller's OWN tenant scope and serves no
// install, so it is self-serve for a vertical they own whether private or LISTED (#513).
// A control-plane orchestration — the plane is the only thing that hosts a preview.

async function listPreviewsIn(ctx: TeamContext, slug: string) {
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug); // your vertical, or 4xx
  return cp.listPreviews(slug);
}

async function createPreviewIn(
  ctx: TeamContext,
  { slug, ...body }: z.infer<(typeof dashboardRoutes)['dashboard/create-preview']['input']>,
) {
  await assertMayManageApps(ctx.host, ctx.node);
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug);
  try {
    return await cp.createPreview(slug, {
      tag: body.tag,
      versionId: body.versionId,
      ...(body.ttlHours !== undefined ? { ttlHours: body.ttlHours } : {}),
      ...(body.empty ? { empty: true } : {}),
      ...(body.sourceScopeId ? { sourceScopeId: scopeId.parse(body.sourceScopeId) } : {}),
      ...(body.surface ? { surface: body.surface } : {}),
      ...(body.refresh ? { refresh: true } : {}),
    });
  } catch (e) {
    // Status 0 is an unreachable plane: rethrown as it is, for onError's 502 problem. HTTPException(0) builds no Response.
    if (e instanceof ControlPlaneError) throw e.status >= 400 ? new HTTPException(e.status as ContentfulStatusCode, { message: e.message }) : e;
    throw e;
  }
}

async function deletePreviewIn(ctx: TeamContext, slug: string, tag: string) {
  await assertMayManageApps(ctx.host, ctx.node);
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug);
  return cp.deletePreview(slug, tag);
}

/**
 * Attach a custom domain to a preview scope — what makes a pinned preview a long-lived test
 * environment at a stable address. The preview is resolved by tag under an owned vertical (so
 * a builder can only domain their own preview); the bind path is scope-generic below the
 * seam. `canonical` defaults false — an additive alias next to the `--<tag>` URL, never
 * silently demoting it.
 */
async function bindPreviewDomainIn(
  ctx: TeamContext,
  { slug, tag, ...body }: z.infer<(typeof dashboardRoutes)['dashboard/bind-preview-domain']['input']>,
) {
  await assertMayManageApps(ctx.host, ctx.node);
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, slug);
  const preview = (await cp.listPreviews(slug)).find((p) => p.tag === tag);
  if (!preview) throw new HTTPException(404, { message: `no preview '${tag}' for '${slug}'` });
  try {
    return await cp.bindHostname({
      // The names an app's own hostname route takes; a refusal is the 409 below.
      hostname: customDomainName(body.domain, { platformBases: parsePlatformBaseDomains(ctx.c.env.PLATFORM_BASE_DOMAINS) }),
      scopeId: scopeId.parse(preview.scopeId),
      surface: body.surface ?? 'app',
      canonical: !!body.canonical,
    });
  } catch (e) {
    // Status 0 is an unreachable plane: rethrown as it is, for onError's 502 problem. HTTPException(0) builds no Response.
    if (e instanceof ControlPlaneError) throw e.status >= 400 ? new HTTPException(e.status as ContentfulStatusCode, { message: e.message }) : e;
    throw new HTTPException(409, { message: e instanceof Error ? e.message : 'could not bind domain' });
  }
}

async function appEmailSenderIn(ctx: TeamContext, appScopeId: string, granted?: boolean) {
  if (granted !== undefined) await assertMayManageApps(ctx.host, ctx.node);
  const dash = await teamScope(ctx);
  const row = await appByScopeId(dash, appScopeId);
  if (!row) throw new HTTPException(404, { message: 'app not found' });
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, row.vertical_slug);
  return granted === undefined ? cp.emailSender(row.vertical_slug) : cp.setEmailSender(row.vertical_slug, granted);
}

/**
 * D-91: the team's own egress policy for one app, read by anyone on the team and set by whoever manages
 * integrations. Asked by the app the scope runs, off the plane's own row: the name the policy is kept under.
 */
async function appEgressPolicyIn(ctx: TeamContext, appScopeId: string, change?: { policy: EgressTenantPolicy | null }) {
  const { dash, appRow } = await teamAppTarget(ctx, appScopeId);
  if (change) await assertMay(ctx.host, ctx.node, 'dashboard/authorize-egress-policy');
  const cp = teamPlane(ctx);
  const vertical = (await cp.scopeRecord(scopeId.parse(appRow.app_scope_id)))?.vertical;
  if (!vertical) throw new HTTPException(404, { message: 'app not found' });
  const [view, mayManage] = await Promise.all([
    change ? cp.setEgressPolicy(vertical, change.policy) : cp.egressPolicy(vertical),
    dash.invoke<boolean>('dashboard/may-manage-integrations', {}),
  ]);
  return { ...view, mayManage };
}

/** #3358: the app's trace rates, read by anyone on the team and set by whoever may manage apps. */
async function appTraceSamplingIn(ctx: TeamContext, appScopeId: string, rates?: VerticalTraceSampling) {
  if (rates !== undefined) await assertMayManageApps(ctx.host, ctx.node);
  const dash = await teamScope(ctx);
  const row = await appByScopeId(dash, appScopeId);
  if (!row) throw new HTTPException(404, { message: 'app not found' });
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, row.vertical_slug);
  return rates === undefined ? cp.traceSampling(row.vertical_slug) : cp.setTraceSampling(row.vertical_slug, rates);
}

/**
 * The app page's environments (D-83, #3648), production first. Production is the install the
 * page addresses. The named ones are the plane's record, asked only for a vertical this team
 * owns: a team that installed somebody else's listed app sees its own install and nothing else,
 * and the plane would refuse the read anyway (its environment routes are the owner's).
 */
async function appEnvironmentsIn(ctx: TeamContext, appScopeId: string): Promise<z.infer<typeof appEnvironmentRow>[]> {
  const row = await appByScopeId(await teamScope(ctx), appScopeId);
  if (!row) throw new HTTPException(404, { message: 'app not found' });
  const production: z.infer<typeof appEnvironmentRow> = {
    name: 'prod', production: true, scopeId: row.app_scope_id, versionId: null,
    hostname: row.hostname, url: row.hostname ? `https://${row.hostname}` : null,
    effects: null, ownScript: false, settings: {}, secrets: [], createdAt: null,
  };
  const cp = teamPlane(ctx);
  if (!(await cp.listVerticals()).some((v) => v.slug === row.vertical_slug)) return [production];
  const named = (await cp.listEnvironments(row.vertical_slug)).filter((e) => !e.production);
  return [
    production,
    ...named.map((e) => ({
      name: e.name, production: false, scopeId: e.scopeIds[0] ?? null, versionId: e.versionId,
      hostname: e.hostname, url: e.url, effects: e.effects ?? 'none', ownScript: !!e.serving,
      settings: e.settings ?? {}, secrets: e.secrets ?? [], createdAt: e.createdAt,
    })),
  ];
}

/**
 * A named environment's own value for one declared setting (#3530), or `null` to stop giving it one.
 * Whoever may manage apps, on a vertical this team owns, as the app's other owner settings are; the
 * plane judges the key against the version the environment serves and answers in its own words,
 * which reach the page as they are. Production has no own settings: its values are the app's.
 */
async function appEnvironmentSettingIn(ctx: TeamContext, appScopeId: string, name: string, key: string, value: string | null) {
  await assertMayManageApps(ctx.host, ctx.node);
  const row = await appByScopeId(await teamScope(ctx), appScopeId);
  if (!row) throw new HTTPException(404, { message: 'app not found' });
  if (name === PRODUCTION_ENVIRONMENT) throw new HTTPException(409, { message: "Production's settings are the app's own: set them under Settings → Environment on production." });
  const cp = teamPlane(ctx);
  await assertOwnedFromCp(cp, row.vertical_slug);
  try {
    return await cp.setEnvironmentSetting(row.vertical_slug, name, key, value);
  } catch (e) {
    // Status 0 is an unreachable plane: rethrown as it is, for onError's 502 problem. HTTPException(0) builds no Response.
    if (e instanceof ControlPlaneError) throw e.status >= 400 ? new HTTPException(e.status as ContentfulStatusCode, { message: e.message }) : e;
    throw e;
  }
}

/**
 * A named environment's own connections (#3530 step 6), for its Settings → Integrations. The environment
 * and its scope are read from the directory, never taken from the page, and only connections that scope
 * owns are listed: the team's are production's, which an environment never reaches, and an install's own
 * is that install's. Revoked ones are left out. The team must own the vertical, as for its environments.
 */
async function appEnvironmentConnectionsIn(ctx: TeamContext, appScopeId: string, name: string) {
  const row = await appByScopeId(await teamScope(ctx), appScopeId);
  if (!row) throw new HTTPException(404, { message: 'app not found' });
  if (name === PRODUCTION_ENVIRONMENT) throw new HTTPException(409, { message: "Production's connections are the app's: see Settings → Integrations on production." });
  const cp = teamPlane(ctx);
  if (!(await cp.listVerticals()).some((v) => v.slug === row.vertical_slug)) throw new HTTPException(404, { message: 'environment not found' });
  const environment = (await cp.listEnvironments(row.vertical_slug)).find((e) => !e.production && e.name === name);
  if (!environment) throw new HTTPException(404, { message: 'environment not found' });
  const own = environment.scopeIds[0];
  const rows = own === undefined ? [] : await cp.listConnections({ vertical: row.vertical_slug });
  return {
    environment: environment.name,
    effects: environment.effects ?? 'none',
    connections: rows
      .filter((r) => own !== undefined && r.ownerScopeId === own && r.status !== 'revoked')
      .sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : a.id < b.id ? 1 : -1))
      .map((r) => ({ provider: r.provider, providerName: Object.hasOwn(PROVIDERS, r.provider) ? PROVIDERS[r.provider]!.name : r.provider, ...connectionView(r) })),
  };
}

/** Data reads resolve the addressed app or secondary scope in the path team's dashboard scope. */
async function browsableDataIn(ctx: TeamContext, asked: string) {
  const cp = teamPlane(ctx);
  const { scope } = await resolveBrowsableScope(await teamScope(ctx), cp, asked);
  return { cp, scope };
}

/** One handler per declared route — `satisfies` is what makes a missing or mistyped one a compile error. */
async function assertMayReadBilling(ctx: TeamContext): Promise<void> {
  const role = await (await teamScope(ctx)).invoke<string | null>('dashboard/my-role', {});
  if (role !== 'owner' && role !== 'admin') {
    throw new HTTPException(403, { message: 'Ask a team owner or admin to view entitlements.' });
  }
}

/** D-94: only the team's owner gives the team an entitlement a plugin built in the studio asks for. */
async function assertMayApproveStudio(ctx: TeamContext): Promise<void> {
  const role = await (await teamScope(ctx)).invoke<string | null>('dashboard/my-role', {});
  if (role !== 'owner') throw new HTTPException(403, { message: 'Only the team owner may approve a plugin built in the studio.' });
}

/** Keep the projection literal and turn unexpected structured status data into unknown. */
function projectPlaneScalar(value: unknown): string | number | boolean | null | undefined {
  if (value === undefined || value === null) return value;
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null;
}

const routeHandlers = {
  'dashboard/list-entitlements': async (ctx) => {
    await assertMayReadBilling(ctx);
    const grants = await teamPlane(ctx).listEntitlements();
    return grants.map((grant) => ({
      key: grant.entitlementKey,
      ...(grant.quota === null ? {} : { quota: grant.quota }),
      ...(grant.expiresAt === null ? {} : { expiresAt: grant.expiresAt }),
    }));
  },
  'dashboard/list-studio-approvals': async (ctx) => {
    await assertMayApproveStudio(ctx);
    return studioApprovals(teamPlane(ctx));
  },
  'dashboard/approve-studio-plugin': async (ctx, { vertical, entitlements }) => {
    await assertMayApproveStudio(ctx);
    const answer = await approveStudioPlugin(teamPlane(ctx), vertical, entitlements);
    if (answer === 'not-waiting') throw new HTTPException(404, { message: `'${vertical}' is not waiting for an approval` });
    if (answer === 'changed') throw new HTTPException(409, { message: `'${vertical}' needs something else than what you were shown. Look again before approving.` });
    return { approved: entitlements };
  },
  'dashboard/read-metered-usage': async (ctx) => {
    await assertMayReadBilling(ctx);
    const raw = await telemetry(ctx.c, ctx.node.tenantId, 'metered-usage', {}, () => teamPlane(ctx).readMeteredUsage());
    // Explicit projection at this boundary too: a future plane field never reaches
    // the browser just because it was added to a staff meter record.
    return {
      readAt: raw.readAt,
      retention: { storageMonths: raw.retention.storageMonths, modelDays: raw.retention.modelDays, buildDays: raw.retention.buildDays, requestMonths: raw.retention.requestMonths },
      storage: {
        state: projectPlaneScalar(raw.storage.state), bytes: raw.storage.bytes, estimated: projectPlaneScalar(raw.storage.estimated),
        basis: projectPlaneScalar(raw.storage.basis), lowerBound: projectPlaneScalar(raw.storage.lowerBound), truncatedReason: projectPlaneScalar(raw.storage.truncatedReason),
        sampled: raw.storage.sampled, total: raw.storage.total,
        failing: raw.storage.failing, oldestReadAt: raw.storage.oldestReadAt,
        excluded: raw.storage.excluded.map(projectPlaneScalar),
      },
      requests: {
        state: projectPlaneScalar(raw.requests.state), requests: raw.requests.requests, estimated: projectPlaneScalar(raw.requests.estimated),
        lowerBound: projectPlaneScalar(raw.requests.lowerBound), truncatedReason: projectPlaneScalar((raw.requests as typeof raw.requests & { truncatedReason?: unknown }).truncatedReason), coveredDays: raw.requests.coveredDays,
        totalDays: raw.requests.totalDays, sinceDay: raw.requests.sinceDay,
        untilDay: raw.requests.untilDay, lastReadAt: raw.requests.lastReadAt,
        byVertical: raw.requests.byVertical.map((row) => ({ vertical: row.vertical, requests: row.requests })),
        breakdownTruncated: raw.requests.breakdownTruncated,
      },
      models: {
        state: projectPlaneScalar(raw.models.state), calls: raw.models.calls, reportedCalls: raw.models.reportedCalls, inputTokens: raw.models.inputTokens,
        outputTokens: raw.models.outputTokens, estimated: projectPlaneScalar(raw.models.estimated),
        lowerBound: projectPlaneScalar(raw.models.lowerBound), truncatedReason: projectPlaneScalar(raw.models.truncatedReason),
        since: raw.models.since, until: raw.models.until,
        oldestRecordedAt: raw.models.oldestRecordedAt, newestRecordedAt: raw.models.newestRecordedAt,
        byVerticalModel: raw.models.byVerticalModel.map((row) => ({
          vertical: row.vertical, model: row.model, calls: row.calls, reportedCalls: row.reportedCalls,
          inputTokens: row.inputTokens, outputTokens: row.outputTokens,
        })),
        breakdownTruncated: raw.models.breakdownTruncated,
      },
      builds: raw.builds && {
        state: projectPlaneScalar(raw.builds.state), builds: raw.builds.builds, ms: raw.builds.ms,
        lowerBound: projectPlaneScalar(raw.builds.lowerBound), since: raw.builds.since, until: raw.builds.until,
        byVertical: raw.builds.byVertical.map((row) => ({ vertical: row.vertical, builds: row.builds, ms: row.ms })),
        breakdownTruncated: raw.builds.breakdownTruncated,
      },
      reviews: raw.reviews && {
        state: projectPlaneScalar(raw.reviews.state), calls: raw.reviews.calls, reportedCalls: raw.reviews.reportedCalls,
        inputTokens: raw.reviews.inputTokens, outputTokens: raw.reviews.outputTokens, unpriced: raw.reviews.unpriced,
        wouldCostUsd: raw.reviews.wouldCostUsd, chargedUsd: raw.reviews.chargedUsd, zeroRated: raw.reviews.zeroRated,
        lowerBound: projectPlaneScalar(raw.reviews.lowerBound), since: raw.reviews.since, until: raw.reviews.until,
      },
      // A plane deployed before this field answers without it; the chart then says it has no days.
      days: (raw.days ?? []).map((row) => ({
        day: row.day, requests: row.requests, modelCalls: row.modelCalls, tokens: row.tokens,
        requestsByVertical: row.requestsByVertical.map((share) => ({ vertical: share.vertical, value: share.value })),
        tokensByVertical: row.tokensByVertical.map((share) => ({ vertical: share.vertical, value: share.value })),
        storedBytes: row.storedBytes, storedScopes: row.storedScopes,
      })),
    };
  },
  'dashboard/read-platform-usage': async (ctx, { days }) => {
    await assertMayReadBilling(ctx);
    const raw = await telemetry(ctx.c, ctx.node.tenantId, 'platform-usage', { days }, () => teamPlane(ctx).readPlatformUsage(days));
    // The projection is the parse: the price-only shape names every field the browser gets, and
    // drops whatever else a newer plane answers with.
    return platformUsageOut.parse(raw);
  },
  'dashboard/read-billing-allowance': async (ctx, { month }) => {
    await assertMayReadBilling(ctx);
    // The default month is pinned here, so a cached November answer never stands in for December's.
    const asked = month ?? new Date().toISOString().slice(0, 7);
    const raw = await telemetry(ctx.c, ctx.node.tenantId, 'billing-allowance', { month: asked }, () => teamPlane(ctx).readBillingAllowance(asked));
    // The projection is the parse: price only, and whatever else a newer plane answers is dropped.
    return billingAllowanceOut.parse(raw);
  },
  // D-88: a team's card on file. The plane opens Stripe's pages through the billing app's own
  // connection; the worker makes their return URLs from its own origin and the path the browser names,
  // so a team's card pages only ever send the person back here.
  'dashboard/read-billing-card': async (ctx) => {
    await assertMayReadBilling(ctx);
    return billingCardOut.parse(await teamPlane(ctx).readBillingCard());
  },
  'dashboard/add-billing-card': async (ctx, { returnPath }) => {
    await assertMayReadBilling(ctx);
    const back = new URL(returnPath, new URL(ctx.c.req.url).origin);
    const saved = new URL(back);
    saved.searchParams.set('card', 'saved');
    const opened = z.object({ url: z.string(), live: z.boolean() }).parse(await teamPlane(ctx).openBillingCardSetup({ successUrl: saved.href, cancelUrl: back.href }));
    return { url: opened.url, live: opened.live };
  },
  'dashboard/manage-billing-card': async (ctx, { returnPath }) => {
    await assertMayReadBilling(ctx);
    const back = new URL(returnPath, new URL(ctx.c.req.url).origin);
    const opened = z.object({ url: z.string() }).parse(await teamPlane(ctx).openBillingCardPortal({ returnUrl: back.href }));
    return { url: opened.url };
  },
  'dashboard/refresh-billing-card': async (ctx) => {
    await assertMayReadBilling(ctx);
    return z.object({ saved: z.boolean(), hasCard: z.boolean() }).parse(await teamPlane(ctx).refreshBillingCard());
  },
  'dashboard/get-app-concept': async (ctx, { scopeId: requested, section, versionId: expected, offset }) => {
    const dash = await teamScope(ctx);
    const cp = teamPlane(ctx);
    const { appRow, scope } = await resolveBrowsableScope(dash, cp, requested);
    const bound = await cp.boundVersionId(scope, { strict: true });
    // A pinned scope needs no channel lookup. A failed pin read must never fall back to prod.
    const runningId = bound ?? versionPair(await verticalDeploymentFromCp(cp, appRow.vertical_slug), null).runningId;
    if (expected !== undefined && expected !== runningId) {
      throw new HTTPException(409, { message: 'application version changed; read the description index again' });
    }
    const empty = { versionId: runningId, sections: [], section: null, nextOffset: null };
    if (!runningId) return { ...empty, unavailable: 'no-version' as const };
    const markdown = await cp.versionConcept(appRow.vertical_slug, runningId);
    if (markdown === null) return { ...empty, unavailable: 'not-published' as const };
    return { versionId: runningId, ...conceptPage(markdown, section, offset), unavailable: null };
  },
  'dashboard/app-email-sender': (ctx, { scopeId }) => appEmailSenderIn(ctx, scopeId),
  'dashboard/app-egress-policy': (ctx, { scopeId }) => appEgressPolicyIn(ctx, scopeId),
  'dashboard/set-app-egress-policy': (ctx, { scopeId, policy }) => appEgressPolicyIn(ctx, scopeId, { policy }),
  'dashboard/set-app-email-sender': (ctx, { scopeId, granted }) => appEmailSenderIn(ctx, scopeId, granted),
  'dashboard/app-trace-sampling': (ctx, { scopeId }) => appTraceSamplingIn(ctx, scopeId),
  'dashboard/set-app-trace-sampling': (ctx, { scopeId, serving, previews }) => appTraceSamplingIn(ctx, scopeId, { serving, previews }),
  'dashboard/list-apps': async ({ c, host, node }, page) => listAppsPage(c, host, node, listPageQuery.parse(page)),
  'dashboard/get-app-install-steps': async ({ host, node }, { scopeId: appScopeId }) =>
    installStepsOf(host, node, appScopeId),
  'dashboard/list-app-events': async ({ host, node }, { scopeId: appScopeId, ...page }) =>
    appEventsPage(host, node, appScopeId, listPageQuery.parse(page)),
  'dashboard/list-app-audit': async ({ c, host, node }, { scopeId: appScopeId, ...page }) =>
    auditLogOf(c, host, node, listPageQuery.parse(page), appScopeId),
  'dashboard/get-app-flow': async (ctx, { scopeId: app }) => appFlowIn(ctx, app),
  'dashboard/get-app-field-coverage': async (ctx, { scopeId: app }) => appFieldCoverageIn(ctx, app),
  'dashboard/get-app-field-reads': async (ctx, { scopeId: app }) => appFieldReadsIn(ctx, app),
  'dashboard/get-app-traffic': async (ctx, { scopeId: app }) => appTrafficIn(ctx, app),
  'dashboard/get-app-failures': async (ctx, { scopeId: app }) => appFailuresIn(ctx, app),
  'dashboard/get-app-overlays': async (ctx, { scopeId: app }) => appOverlaysIn(ctx, app),
  'dashboard/list-app-tables': async (ctx, { scopeId: asked }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    const tables = await cp.listScopeTables(scope);
    if (tables == null) throw new HTTPException(502, { message: 'the platform returned no data for this scope' });
    return tables;
  },
  'dashboard/read-app-table': async (ctx, { scopeId: asked, table, limit, offset }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    const page = await cp.readScopeTable(scope, readScopeTableInput.parse({ table, limit, offset }));
    if (page == null) throw new HTTPException(502, { message: 'the platform returned no data for this table' });
    return page;
  },
  'dashboard/facet-app-events': async (ctx, { scopeId: asked, groupBy, field, type, since, until, limit }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.facetEvents(scope, { groupBy: groupBy ?? 'type', field, type, since, until, limit });
  },
  'dashboard/read-app-history': async (ctx, { scopeId: asked, entityType, entityId, limit, cursor }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.entityHistory(scope, { entityType, entityId, limit, cursor });
  },
  'dashboard/read-app-cause': async (ctx, { scopeId: asked, eventId, maxDepth }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.eventCause(scope, { eventId, maxDepth });
  },
  'dashboard/read-app-effects': async (ctx, { scopeId: asked, eventId, maxNodes }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.eventEffects(scope, { eventId, maxNodes });
  },
  'dashboard/read-app-invocation': async (ctx, { scopeId: asked, invocationId, limit }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.invocationEvents(scope, { invocationId, limit });
  },
  'dashboard/list-app-denials': async (ctx, { scopeId: asked, until: rawUntil, limit: rawLimit }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
    if (rawUntil !== undefined && (!ISO_INSTANT.test(rawUntil) || Number.isNaN(Date.parse(rawUntil)))) {
      throw new HTTPException(400, { message: 'until must be an ISO 8601 instant with a zone' });
    }
    const until = rawUntil === undefined ? undefined : new Date(Date.parse(rawUntil)).toISOString();
    const askedLimit = rawLimit ?? DENIAL_LIMIT_MAX;
    if (!Number.isInteger(askedLimit) || askedLimit < 1) throw new HTTPException(400, { message: 'limit must be a positive integer' });
    const limit = Math.min(askedLimit, DENIAL_LIMIT_MAX);
    const entries = await cp.listDenials(scope, { limit, ...(until ? { until } : {}) });
    return { entries, limit };
  },
  'dashboard/list-app-dead-letters': async (ctx, { scopeId: asked, limit, cursor }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.deadLetters(scope, { limit, cursor });
  },
  // #3474: the broker's dead letter, with content: owners and admins (the gate), then the plane,
  // which gives content to this team credential and writes the admin-log row for a move.
  'dashboard/list-app-broker-dead-letters': async (ctx, { scopeId: asked, receiver, limit }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-dead-letters');
    const { cp, scope } = await browsableDataIn(ctx, asked);
    const page = await cp.brokerDeadLetters(scope, { ...(receiver ? { receiver } : {}), ...(limit ? { limit } : {}) });
    return page === null ? { available: false, entries: [], content: false } : { available: true, ...page };
  },
  // #3877: the broker's queue, with each waiting message's content: the dead letter's gate and plane.
  'dashboard/read-app-broker-queue': async (ctx, { scopeId: asked, receiver, limit }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-dead-letters');
    const { cp, scope } = await browsableDataIn(ctx, asked);
    const page = await cp.brokerQueue(scope, { ...(receiver ? { receiver } : {}), ...(limit ? { limit } : {}) });
    return page === null
      ? {
          available: false,
          totals: { depth: 0, oldestAt: null, pausedReceivers: 0, deadLetters: 0 },
          held: 0,
          receivers: [],
          deliveries: [],
          content: false,
        }
      : { available: true, ...page };
  },
  'dashboard/resend-app-broker-dead-letter': async (ctx, { scopeId: asked, messageId, receiver }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-dead-letters');
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.moveBrokerDeadLetter(scope, 'resend', { messageId, ...(receiver ? { receiver } : {}) });
  },
  'dashboard/discard-app-broker-dead-letter': async (ctx, { scopeId: asked, messageId, receiver }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-dead-letters');
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.moveBrokerDeadLetter(scope, 'discard', { messageId, ...(receiver ? { receiver } : {}) });
  },
  // #3877: the queue's two moves, under the dead letter's gate; the plane writes the admin-log row.
  'dashboard/resume-app-broker-receiver': async (ctx, { scopeId: asked, receiver }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-dead-letters');
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.moveBrokerQueue(scope, { verb: 'resume', target: { receiver } });
  },
  'dashboard/send-app-broker-message-now': async (ctx, { scopeId: asked, messageId, receiver }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-dead-letters');
    const { cp, scope } = await browsableDataIn(ctx, asked);
    return cp.moveBrokerQueue(scope, { verb: 'send-now', target: { messageId, ...(receiver ? { receiver } : {}) } });
  },
  'dashboard/query-app-scope': async (ctx, { scopeId: asked, sql }) => {
    const { cp, scope } = await browsableDataIn(ctx, asked);
    // The kernel's single-statement gate and the adapter's read-only backstop remain
    // below the control-plane seam; its refusal stays a 400 for the console UI.
    const result = await cp.queryScope(scope, queryScopeInput.parse({ sql }).sql);
    if (result == null) throw new HTTPException(502, { message: 'the platform returned no data for this query' });
    return result;
  },
  'dashboard/list-team-audit': async ({ c, host, node }, { scopeId: asked, ...page }) =>
    auditLogOf(c, host, node, listPageQuery.parse(page), asked || undefined),
  // #3628: anyone on the team follows a trace through its apps' log lines and the broker, as the
  // Logs view reads them; the events it emitted come from the lake only for a caller who may read
  // the team's lake events, and otherwise the answer says the lake was not read.
  'dashboard/get-trace': async (ctx, { traceId, at }) => {
    let lake = true;
    try {
      await assertMay(ctx.host, ctx.node, 'dashboard/authorize-event-lake-read');
    } catch (e) {
      if (!isPermissionDenial(e)) throw e;
      lake = false;
    }
    return cpObservability(() => teamPlane(ctx).trace({ traceId, at, lake }));
  },
  'dashboard/list-team-lake-events': async (ctx, input) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-event-lake-read');
    const page = await teamPlane(ctx).lakeEvents(input);
    return page === null
      ? { available: false, events: [], nextCursor: null, consistency: 'eventual' }
      : { available: true, ...page };
  },
  'dashboard/fleet-health': async (ctx) => fleetHealthIn(ctx),
  'dashboard/identity-mirror': async (ctx) => identityMirrorIn(ctx),
  'dashboard/list-findings': async (ctx, filter) => {
    const page = await (await findingsPlane(ctx, 'read')).listFindings(filter);
    return page === null ? { available: false, entries: [], nextCursor: null, cut: false } : { available: true, ...page };
  },
  'dashboard/set-finding-status': async (ctx, { id, status }) =>
    (await findingsPlane(ctx, 'manage')).setFindingStatus(id, status),
  'dashboard/list-finding-rules': async (ctx, { active }) => ({
    entries: await (await findingsPlane(ctx, 'read')).listFindingRules(active === true),
  }),
  'dashboard/create-finding-rule': async (ctx, rule) => (await findingsPlane(ctx, 'manage')).createFindingRule(rule),
  'dashboard/revoke-finding-rule': async (ctx, { ruleId }) => (await findingsPlane(ctx, 'manage')).revokeFindingRule(ruleId),
  // D-92 Q3: the team's support grants are given, listed and revoked by whoever may give one; the
  // grant, its window and its admin rows are the plane's.
  'dashboard/list-support-grants': async (ctx, { active }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-support-grants');
    return { entries: await teamPlane(ctx).listSupportGrants(active === 'true') };
  },
  'dashboard/give-support-grant': async (ctx, input) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-support-grants');
    return teamPlane(ctx).giveSupportGrant(input);
  },
  'dashboard/revoke-support-grant': async (ctx, { grantId }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-support-grants');
    return teamPlane(ctx).revokeSupportGrant(grantId);
  },
  // D-92 Q3: a member of the app's developer team reads another team's trace under a grant that team
  // gave. The plane takes this team as the reader from its credential and judges the grant; the events
  // come from the lake only for a caller who may read this team's own lake events.
  'dashboard/get-support-trace': async (ctx, { traceId, grantorTeamId, grantId, at }) => {
    await assertMay(ctx.host, ctx.node, 'dashboard/authorize-support-trace-read');
    let lake = true;
    try {
      await assertMay(ctx.host, ctx.node, 'dashboard/authorize-event-lake-read');
    } catch (e) {
      if (!isPermissionDenial(e)) throw e;
      lake = false;
    }
    return cpObservability(() => teamPlane(ctx).supportTrace({ grantorTenantId: grantorTeamId, grantId, traceId, at, lake }));
  },
  'dashboard/ask': async (ctx, input) => askIn(ctx, input),
  'dashboard/explanations-status': async (ctx) => explanationsStatusIn(ctx),
  'dashboard/get-finding-explanation': async (ctx, input) => findingExplanationIn(ctx, input, false),
  'dashboard/write-finding-explanation': async (ctx, input) => findingExplanationIn(ctx, input, true),
  'dashboard/get-process-note': async (ctx, input) => processNoteIn(ctx, input, false),
  'dashboard/write-process-note': async (ctx, input) => processNoteIn(ctx, input, true),
  // Each write that can change a delegation grant re-delivers the team's (#3161).
  'dashboard/install-app': async (ctx, body) => thenSyncDelegations(ctx, installAppIn(ctx, body)),
  'dashboard/remove-app': async (ctx, { id, exportOffered }) => {
    let dataLeft = false;
    const released: string[] = [];
    const dataKept = await thenSyncDelegations(ctx, removeAppIn(ctx, id, exportOffered === 'true', () => { dataLeft = true; }, (names) => released.push(...names)));
    return { removed: true as const, ...(released.length > 0 ? { releasedAddresses: released } : {}), ...(dataKept === null ? {} : { dataKept }), ...(dataLeft ? { dataLeft: true as const } : {}) };
  },
  'dashboard/retry-app': async (ctx, { scopeId: failed, peopleMaster, contracts }) =>
    thenSyncDelegations(ctx, retryAppIn(ctx, failed, peopleMaster, contracts)),
  'dashboard/resume-app': async (ctx, { scopeId: stuck, peopleMaster, contracts }) =>
    thenSyncDelegations(ctx, resumeAppIn(ctx, stuck, peopleMaster, contracts)),
  'dashboard/update-installed-app': async (ctx, { scopeId: app, ...body }) =>
    thenSyncDelegations(ctx, updateInstalledAppIn(ctx, app, body)),
  'dashboard/bind-installed-app': async (ctx, { scopeId: app, ...body }) =>
    thenSyncDelegations(ctx, bindInstalledAppIn(ctx, app, body)),
  'dashboard/list-app-bookmarks': async (ctx, { scopeId: app }) => appBookmarksIn(ctx, app),
  'dashboard/list-app-migrations': async (ctx, { scopeId: app }) => appMigrationsIn(ctx, app),
  'dashboard/get-app-deployments': async (ctx, { scopeId: app, ...page }) => appDeploymentsIn(ctx, app, listPageQuery.parse(page)),
  'dashboard/get-app-version-assets': async (ctx, { scopeId: app, versionId }) => appVersionAssetsIn(ctx, app, versionId),
  'dashboard/get-app-permissions': async (ctx, { scopeId: app }) => appPermissionsIn(ctx, app),
  'dashboard/get-app-model': async (ctx, { scopeId: asked }) => appModelIn(ctx, asked),
  'dashboard/get-app-process-map': async (ctx, { scopeId: asked, period, entity }) => appProcessMapIn(ctx, asked, period, entity),
  'dashboard/get-app-schedules': async (ctx, { scopeId: app }) => appSchedulesIn(ctx, app),
  'dashboard/get-app-release-comparison': async (ctx, { scopeId: app }) => appReleaseComparisonIn(ctx, app),
  'dashboard/get-app-release-notice': async (ctx, { scopeId: app }) => appReleaseNoticeIn(ctx, app),
  'dashboard/get-app-move-review': async (ctx, { scopeId: app }) => appMoveReviewIn(ctx, app),
  'dashboard/install-review': async (ctx, { verticalSlug }) => installReviewIn(ctx, verticalSlug),
  'dashboard/move-installed-app-major': async (ctx, { scopeId: app, ...body }) =>
    thenSyncDelegations(ctx, moveInstalledAppMajorIn(ctx, app, body)),
  'dashboard/rewind-app': async (ctx, { scopeId: app, bookmark }) => rewindAppIn(ctx, app, bookmark),
  'dashboard/export-installed-app': async (ctx, { scopeId: app }) => exportInstalledAppIn(ctx, app),
  'dashboard/subject-access': async (ctx, { scopeId: app, subjectId, reference, requesterVerified }) =>
    subjectAccessIn(ctx, app, subjectId, { reference, requesterVerified }),
  'dashboard/restore-installed-app': async (ctx, { scopeId: app, tables, stores, sourceScopeId, masked }) => restoreInstalledAppIn(ctx, app, tables, stores, sourceScopeId, masked),
  'dashboard/app-peers': async (ctx, { scopeId: app }) => appPeersIn(ctx, app),
  'dashboard/switch-app-peer': async (ctx, { scopeId: app, vertical, to, reason }) => switchAppPeerIn(ctx, app, { vertical, to, reason }),
  'dashboard/set-app-peer-binding': async (ctx, { scopeId: app, vertical, targetScopeId }) => setAppPeerBindingIn(ctx, app, vertical, targetScopeId),
  'dashboard/app-edges': async (ctx, { scopeId: app }) => appEdgesIn(ctx, app),
  'dashboard/move-app-edge': async (ctx, { scopeId: app, ...move }) => moveAppEdgeIn(ctx, app, move),
  'dashboard/app-scopes': async (ctx, { scopeId: app }) => appScopesIn(ctx, app),
  'dashboard/app-owner-seat': async (ctx, { scopeId: app }) => appOwnerSeatIn(ctx, app),
  'dashboard/app-owner-claim': async (ctx, { scopeId: app }) => appOwnerClaimIn(ctx, app),
  'dashboard/app-members': async (ctx, { scopeId: app }) => appMembersIn(ctx, app),
  'dashboard/app-invite-member': async (ctx, { scopeId: app, ...body }) => appInviteMemberIn(ctx, app, body),
  'dashboard/app-change-member-role': async (ctx, { scopeId: app, principal, ...body }) => appChangeMemberRoleIn(ctx, app, principal, body),
  'dashboard/app-remove-member': async (ctx, { scopeId: app, principal }) => appRemoveMemberIn(ctx, app, principal),
  'dashboard/get-app-auth': async (ctx, { scopeId: app }) => getAppAuthIn(ctx, app),
  'dashboard/set-app-auth': async (ctx, { scopeId: app, choice }) => thenSyncDelegations(ctx, setAppAuthIn(ctx, app, choice)),
  'dashboard/get-app-outside-clients': async (ctx, { scopeId: app }) => getAppOutsideClientsIn(ctx, app),
  'dashboard/set-app-outside-clients': async (ctx, { scopeId: app, clientIds }) => setAppOutsideClientsIn(ctx, app, clientIds),
  'dashboard/list-app-snapshots': async (ctx, { scopeId: app }) => listAppSnapshotsIn(ctx, app),
  'dashboard/create-app-snapshot': async (ctx, { scopeId: app, ttlDays }) => createAppSnapshotIn(ctx, app, ttlDays),
  'dashboard/delete-app-snapshot': async (ctx, { scopeId: app, snapshotId }) => deleteAppSnapshotIn(ctx, app, snapshotId),
  'dashboard/get-app-env': async (ctx, { scopeId: app }) => getAppEnvIn(ctx, app),
  'dashboard/set-app-env': async (ctx, { scopeId: app, entries }) => setAppEnvIn(ctx, app, entries ?? []),
  'dashboard/delete-app-env': async (ctx, { scopeId: app, key }) => deleteAppEnvIn(ctx, app, key),
  'dashboard/get-app-integrations': async (ctx, { scopeId: app }) => getAppIntegrationsIn(ctx, app),
  'dashboard/get-app-mail-in': async (ctx, { scopeId: app }) => appMailInIn(ctx, app),
  'dashboard/set-app-mail-in': async (ctx, { scopeId: app, action, allowlist }) => actOnAppMailInIn(ctx, app, { action, allowlist }),
  'dashboard/list-team-integrations': async (ctx) => teamIntegrationsIn(ctx),
  'dashboard/disconnect-team-connection': async (ctx, { connectionId: id }) => disconnectTeamConnectionIn(ctx, id),
  'dashboard/connection-folders': async (ctx, { provider, connectionId: id }) => connectionFoldersIn(ctx, provider, id),
  'dashboard/connection-shares': async (ctx, { connectionId: id }) => connectionSharesIn(ctx, id),
  'dashboard/connection-webhook-address': async (ctx, { connectionId: id }) => connectionWebhookAddressIn(ctx, id),
  'dashboard/reconnect-connection': async (ctx, { connectionId: id, returnPath }) => reconnectConnectionIn(ctx, id, returnPath),
  'dashboard/share-connection': async (ctx, { connectionId: id, scopeId: app }) => shareConnectionIn(ctx, id, app),
  'dashboard/unshare-connection': async (ctx, { connectionId: id, scopeId: app }) => unshareConnectionIn(ctx, id, app),
  'dashboard/connect-app-integration': async (ctx, { scopeId: app, provider, secret, label }) =>
    connectAppIntegrationIn(ctx, app, provider, { secret, label }),
  'dashboard/disconnect-app-integration': async (ctx, { scopeId: app, provider }) =>
    disconnectAppIntegrationIn(ctx, app, provider),
  'dashboard/disconnect-app-connection': async (ctx, { scopeId: app, provider, connectionId: id }) =>
    disconnectAppConnectionIn(ctx, app, provider, id),
  'dashboard/remove-app-connection': async (ctx, { scopeId: app, provider, connectionId: id }) =>
    removeAppConnectionIn(ctx, app, provider, id),
  'dashboard/choose-app-connection': async (ctx, { scopeId: app, provider, connectionId: id }) =>
    chooseAppConnectionIn(ctx, app, provider, id),
  'dashboard/set-app-connection-upload-mode': async (ctx, { scopeId: app, provider, connectionId: id, mode }) =>
    setAppConnectionUploadModeIn(ctx, app, provider, id, mode),
  'dashboard/verify-app-integration': async (ctx, { scopeId: app, provider }) =>
    verifyAppIntegrationIn(ctx, app, provider),
  'dashboard/verify-app-connection': async (ctx, { scopeId: app, provider, connectionId: id }) =>
    verifyAppIntegrationIn(ctx, app, provider, id),
  'dashboard/send-test-app-connection': async (ctx, { scopeId: app, provider, connectionId: id, from }) =>
    sendTestAppConnectionIn(ctx, app, provider, id, from),
  'dashboard/get-app-integration-activity': async (ctx, { scopeId: app, provider, live, source }) =>
    getAppIntegrationActivityIn(ctx, app, provider, undefined, live === '1', source === 'provider' ? 'provider' : 'ledger'),
  'dashboard/get-app-connection-activity': async (ctx, { scopeId: app, provider, connectionId: id, live, source }) =>
    getAppIntegrationActivityIn(ctx, app, provider, id, live === '1', source === 'provider' ? 'provider' : 'ledger'),
  'dashboard/mint-app-connect-link': async (ctx, { scopeId: app, provider, ttlMs }) =>
    mintAppConnectLinkIn(ctx, app, provider, ttlMs),
  'dashboard/list-app-connect-links': async (ctx, { scopeId: app, provider }) => listAppConnectLinksIn(ctx, app, provider),
  'dashboard/revoke-app-connect-link': async (ctx, { scopeId: app, provider, linkId }) =>
    revokeAppConnectLinkIn(ctx, app, provider, linkId),
  'dashboard/list-domains': async (ctx, page) => listDomainsIn(ctx, listPageQuery.parse(page)),
  'dashboard/list-kept-domains': async (ctx, page) => listKeptDomainsIn(ctx, listPageQuery.parse(page)),
  'dashboard/get-kept-address-limit': async ({ c, node }, { archiving }) =>
    controlPlaneFor(c.env, node.tenantId, node.principal).keptAddresses((archiving?.split(',') ?? []).map((id) => scopeId.parse(id))),
  'dashboard/add-domain': async (ctx, body) => addDomainIn(ctx, body),
  'dashboard/verify-domain': async (ctx, { hostname }) => verifyDomainIn(ctx, hostname),
  'dashboard/remove-domain': async (ctx, { hostname }) => removeDomainIn(ctx, hostname),
  'dashboard/list-app-environments': async (ctx, { scopeId: app }) => appEnvironmentsIn(ctx, app),
  'dashboard/list-app-environment-connections': async (ctx, { scopeId: app, name }) => appEnvironmentConnectionsIn(ctx, app, name),
  'dashboard/set-app-environment-setting': async (ctx, { scopeId: app, name, key, value }) => {
    const r = await appEnvironmentSettingIn(ctx, app, name, key, value);
    return { key: r.key, changed: r.changed, ...(r.secret ? { secret: true } : {}), delivered: r.delivered ?? false, ...(r.note ? { note: r.note } : {}) };
  },
  'dashboard/delete-app-environment-setting': async (ctx, { scopeId: app, name, key }) => {
    const r = await appEnvironmentSettingIn(ctx, app, name, key, null);
    return {
      key: r.key, changed: r.changed, ...(r.removedFromApp !== undefined ? { removedFromApp: r.removedFromApp } : {}),
      ...(r.fromProduction ? { fromProduction: true } : {}), ...(r.note ? { note: r.note } : {}),
    };
  },
  'dashboard/list-app-hostnames': async (ctx, { scopeId: app }) => listAppHostnamesIn(ctx, app),
  'dashboard/add-app-hostname': async (ctx, { scopeId: app, ...body }) => addAppHostnameIn(ctx, app, body),
  'dashboard/remove-app-hostname': async (ctx, { scopeId: app, hostname }) => removeAppHostnameIn(ctx, app, hostname),
  'dashboard/get-team': async (ctx) => teamIn(ctx),
  'dashboard/list-members': async (ctx, page) => listMembersIn(ctx, listPageQuery.parse(page)),
  'dashboard/invite-member': async (ctx, body) => inviteMemberIn(ctx, body),
  'dashboard/resend-invite': async (ctx, { invitationId }) => resendInviteIn(ctx, invitationId),
  'dashboard/invite-link': async (ctx, { invitationId }) => inviteLinkIn(ctx, invitationId),
  'dashboard/revoke-invite': async (ctx, { invitationId }) => {
    await (await teamScope(ctx)).invoke('dashboard/revoke-invite', { invitationId });
    return { revoked: true as const };
  },
  'dashboard/remove-member': async (ctx, { memberId }) => removeMemberIn(ctx, memberId),
  'dashboard/leave-team': async (ctx) => leaveTeamIn(ctx),
  'dashboard/delete-team': async (ctx, { confirm }) => deleteTeamIn(ctx, confirm),
  'dashboard/observability-metrics': async (ctx, input) => observabilityMetricsIn(ctx, input),
  'dashboard/observability-logs': async (ctx, input) => observabilityLogsIn(ctx, input),
  'dashboard/app-observability-metrics': async (ctx, input) => appObservabilityMetricsIn(ctx, input),
  'dashboard/tenant-metrics-series': async (ctx, input) => tenantMetricsSeriesIn(ctx, input),
  'dashboard/connector-calls': async (ctx, input) => connectorCallsIn(ctx, input),
  'dashboard/public-reads': async (ctx, input) => publicReadsIn(ctx, input),
  'dashboard/business-volumes': async (ctx, input) => businessVolumesIn(ctx, input),
  'dashboard/team-traffic': async (ctx, input) => teamTrafficIn(ctx, input),
  'dashboard/app-metrics': async (ctx, input) => appMetricsIn(ctx, input),
  'dashboard/app-observability-logs': async (ctx, input) => appObservabilityLogsIn(ctx, input),
  'dashboard/app-request-volume': async (ctx, input) => appRequestsIn(ctx, input, 'volume') as Promise<z.infer<typeof dashboardRoutes['dashboard/app-request-volume']['output']>>,
  'dashboard/app-request-facets': async (ctx, input) => appRequestsIn(ctx, input, 'facets') as Promise<z.infer<typeof dashboardRoutes['dashboard/app-request-facets']['output']>>,
  'dashboard/app-requests': async (ctx, input) => appRequestsIn(ctx, input, 'list') as Promise<z.infer<typeof dashboardRoutes['dashboard/app-requests']['output']>>,
  'dashboard/app-log-patterns': async (ctx, input) => appLogPatternsIn(ctx, input) as Promise<z.infer<typeof dashboardRoutes['dashboard/app-log-patterns']['output']>>,
  'dashboard/app-log-volume': async (ctx, input) => appLogCountsIn(ctx, input, 'volume') as Promise<z.infer<typeof dashboardRoutes['dashboard/app-log-volume']['output']>>,
  'dashboard/app-log-facets': async (ctx, input) => appLogCountsIn(ctx, input, 'facets') as Promise<z.infer<typeof dashboardRoutes['dashboard/app-log-facets']['output']>>,
  'dashboard/list-catalog': async (ctx) => teamCatalogIn(ctx),
  'dashboard/people-master-choices': async (ctx, { verticalSlug }) => peopleMasterChoicesIn(ctx, verticalSlug),
  'dashboard/contract-choices': async (ctx, { verticalSlug }) => contractChoicesIn(ctx, verticalSlug),
  'dashboard/model-catalog': async () => modelCatalogOptions(),
  'dashboard/list-deployments': async (ctx, { versions }) => listDeploymentsFromCp(teamPlane(ctx), versions),
  'dashboard/promote-deployment': async (ctx, body) => thenSyncDelegations(ctx, promoteDeploymentIn(ctx, body)),
  'dashboard/get-promotion-review': async (ctx, { slug, versionId }) => promotionReviewIn(ctx, slug, versionId),
  'dashboard/list-channel-history': async (ctx, { slug, channel }) => channelHistoryIn(ctx, slug, channel),
  'dashboard/list-deployment-failures': async (ctx, { slug }) => deploymentFailuresIn(ctx, slug),
  'dashboard/get-deployment-releases': async (ctx, { slug }) => deploymentReleasesIn(ctx, slug),
  'dashboard/get-deployment-traffic': async (ctx, { slug, hours }) => deploymentTrafficIn(ctx, slug, hours),
  'dashboard/list-deployment-issues': async (ctx, { slug }) => deploymentIssuesIn(ctx, slug),
  'dashboard/delete-deployment': async (ctx, { slug }) => deleteDeploymentIn(ctx, slug),
  'dashboard/list-bound-scopes': async (ctx, { slug }) => readBoundScopes((await boundScopesIn(ctx, slug, false)).cp, slug),
  'dashboard/review-scope-move': async (ctx, { slug, ...body }) => reviewScopeMoveIn(ctx, slug, body),
  'dashboard/move-scopes': async (ctx, { slug, ...body }) => moveScopesIn(ctx, slug, body),
  'dashboard/retire-scopes': async (ctx, { slug, ...body }) => retireScopesIn(ctx, slug, body),
  'dashboard/list-previews': async (ctx, { slug }) => listPreviewsIn(ctx, slug),
  'dashboard/create-preview': async (ctx, body) => createPreviewIn(ctx, body),
  'dashboard/delete-preview': async (ctx, { slug, tag }) => deletePreviewIn(ctx, slug, tag),
  'dashboard/bind-preview-domain': async (ctx, body) => bindPreviewDomainIn(ctx, body),
  'dashboard/connect-github': async (ctx) => connectGithubIn(ctx),
  'dashboard/list-github-repos': async (ctx, { account }) => githubReposIn(ctx, account),
  'dashboard/list-github-branches': async (ctx, { repo, account }) => githubBranchesIn(ctx, repo, account),
  'dashboard/setup-github-ci': async (ctx, body) => setupGithubCiIn(ctx, body),
  'dashboard/github-workflow-preview': async (ctx, input) => workflowPreviewIn(ctx, input),
  'dashboard/github-repo-link': async (ctx, input) => githubRepoLinkIn(ctx, input),
  'dashboard/set-github-push-builds': async (ctx, body) => setGithubPushBuildsIn(ctx, body),
  'dashboard/github-project': async (ctx, query) => githubProjectIn(ctx, query),
  'dashboard/repoint-github-project': async (ctx, body) => repointGithubProjectIn(ctx, body),
  'dashboard/github-preview-request': async (ctx, input) => githubPreviewRequestIn(ctx, input),
  'dashboard/team-build': async (ctx, input) => teamBuildIn(ctx, input),
  'dashboard/request-github-preview': async (ctx, input) => requestGithubPreviewIn(ctx, input),
} satisfies RouteImpl<typeof dashboardRoutes, TeamContext>;

// Keep credential responses outside the generic dashboard reads and assistant tools.
// Require an explicit CLI request, including for HEAD (which otherwise falls through to GET).
app.get('/api/clone/:teamId', async (c) => {
  if (c.req.method !== 'GET' || c.req.header('accept') !== 'application/vnd.substrat.clone+json' ||
      getCookie(c, SESSION_COOKIE) !== undefined || !c.req.header('authorization')) {
    throw new HTTPException(403, { message: 'Use the clone command with your browser login.' });
  }
  const { host, node } = await teamContext(c);
  await assertMayManageApps(host, node);
  const svc = c.env.CONTROL_PLANE_SVC;
  const serviceToken = c.env.CP_SERVICE_TOKEN;
  if (!svc || !serviceToken) throw new HTTPException(503, { message: 'Source access is unavailable.' });
  const plane = new ControlPlaneTransport({
    baseUrl: 'https://control-plane', actor: null, serviceToken, fetch: svc.fetch.bind(svc),
  });
  const response = await plane.request('/internal/project-clone', {
    method: 'POST',
    body: JSON.stringify({ tenantId: node.tenantId, principal: node.principal, slug: c.req.query('slug') }),
  });
  return new Response(response.body, {
    status: response.status,
    headers: { 'cache-control': 'no-store', 'content-type': response.headers.get('content-type') ?? 'application/json' },
  });
});

mountRoutes(app, dashboardRoutes, { basePath: '/api/teams/:teamId', context: teamContext })(routeHandlers);

// -- Git import (GitHub App) — connections.md §3.5.1 -------------------------
// The dashboard vertical holds the connections; keyed (tenant, 'dashboard',
// 'github', account). A tenant may connect SEVERAL GitHub accounts/orgs — each
// installation is its own connection, selected by its account login (the Vercel
// "Git namespace" shape).
const GIT_VERTICAL = 'dashboard';

/** The GitHub App's config, or a 503 on a deployment that has none. */
function githubOrThrow(env: Env) {
  const cfg = githubConfig(env);
  if (!cfg) throw new HTTPException(503, { message: 'GitHub is not configured' });
  return cfg;
}

/**
 * Begin a GitHub connection for the team in the path. Authorize IN-SCOPE first (the team
 * admin's permission-checked act via `begin-connection`), then answer the App's install
 * URL carrying a signed state that binds this connect to the authorizing principal + team.
 * B's authority originates here — not in the callback, not from a platform actor.
 */
async function connectGithubIn({ c, host, node }: TeamContext) {
  const cfg = githubOrThrow(c.env);
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  // Throws a `permission_denied` (→ 403 via onError) if the caller may not connect providers.
  const { principal } = (await dash.invoke('dashboard/begin-connection', { provider: 'github' })) as { principal: string };
  const state = await signGithubState(c.env, { tenantId: node.tenantId, principal, provider: 'github' });
  // The same signed state, carried a second way: the callback reads it from here when GitHub's
  // redirect brings none back. It is checked exactly as the query's is.
  setCookie(c, GITHUB_STATE_COOKIE, state, { httpOnly: true, secure: true, sameSite: 'Lax', path: '/', maxAge: 10 * 60, prefix: 'host' });
  return { url: installUrl(cfg, state) };
}

/** A page the callback answers, carrying the headers set on `c` (the state cookie's removal) with it. */
const withCallbackHeaders = (c: Context, page: Response): Response => c.newResponse(page.body, page);

/** The cookie carrying a connect's signed state to the install callback (`__Host-` prefixed by Hono). */
const GITHUB_STATE_COOKIE = 'sb_github_state';

/**
 * The App install callback. Verify the signed state (the connect was authorized
 * in-scope by this principal for this team) AND that the callback's session is that
 * same principal IN THAT TEAM, then confirm the installation with the person's own GitHub
 * account, then record the connection: the installationId sealed, attributed to the principal
 * (`createdBy`), effected with platform authority.
 *
 * The App requests user authorization during installation, so GitHub returns here with a
 * `code`; `confirmUserInstallation` accepts the installation only if the person administers
 * every repository it covers. A missing code or installation, a failed read, or anything short
 * of that answers a page, and nothing is written. Without the App's OAuth client configured, a
 * new connection is refused the same way; the connections already made are untouched.
 *
 * The state arrives in the query or, when GitHub's redirect carries none, in the cookie set
 * when the install URL was handed out; either is verified and held to the session alike.
 *
 * `setup_action=request` (someone asked an account owner to install) and an `update` made in
 * GitHub's own settings (no state: the installation id is unchanged, so its connection stands)
 * write nothing.
 *
 * The team is the state's, never the `sb_team` cookie's (#2170): another tab may have
 * moved the cookie while this one was on GitHub. The tab comes back to the team it
 * connected, so the cookie (the "last team used") is pointed there.
 */
app.get('/api/github/callback', async (c) => {
  const cfg = githubOrThrow(c.env);
  const setupAction = c.req.query('setup_action');
  const installationId = c.req.query('installation_id');
  const carried = getCookie(c, GITHUB_STATE_COOKIE, 'host');
  const stateToken = c.req.query('state') || carried;
  // Read once: whatever happens next, the carried state is not offered again.
  if (carried !== undefined) deleteCookie(c, GITHUB_STATE_COOKIE, { path: '/', secure: true, prefix: 'host' });
  if (setupAction === 'request') {
    return withCallbackHeaders(c, connectPage('Installation requested', [
      'GitHub sent your request to an owner of that account. Once they approve it, connect GitHub again from the dashboard.',
    ]));
  }
  // A change made in GitHub's own settings keeps the installation id, so its connection already stands.
  if (setupAction === 'update' && !stateToken) return c.redirect('/apps/new');
  if (!stateToken) {
    return withCallbackHeaders(c, connectPage('This connection was not started here', [
      'Nothing was connected. Start again with Connect GitHub in the dashboard, in this browser.',
    ], 400));
  }
  const state = await verifyGithubState(c.env, stateToken);
  if (!state) throw new HTTPException(400, { message: 'invalid or expired state' });

  const host = hostFor(c.env);
  const node = await resolveAccount(host, c.env, await signedInUser(c), state.tenantId);
  if (!node || node.principal !== state.principal || node.tenantId !== state.tenantId) {
    throw new HTTPException(403, { message: 'state does not match your session' });
  }

  // #1343 phase 2c: with the scope holding the connection, the right to connect is asked again
  // where the connection is written, as the person the state names. A role taken away while they
  // were on GitHub (removed, or no longer an admin) refuses here, and nothing is written.
  const inScope = githubInScopeOn(c.env);
  if (inScope) {
    await (await host.getScope(node.principal, node.tenantId, node.scopeId)).invoke('dashboard/begin-connection', { provider: 'github' });
  }

  const userAuth = githubUserAuth(c.env);
  if (!userAuth) {
    return withCallbackHeaders(c, connectPage('GitHub connections are paused', [
      'New GitHub connections cannot be made right now. GitHub accounts already connected keep working. Try again later.',
    ], 503));
  }
  if (!installationId) {
    return withCallbackHeaders(c, connectPage('GitHub did not say which installation', [
      'GitHub came back without naming the installation, so nothing was connected. Connect GitHub again from the dashboard.',
    ], 400));
  }
  const code = c.req.query('code');
  if (!code) {
    return withCallbackHeaders(c, connectPage('GitHub did not confirm your account', [
      'GitHub came back without confirming who you are there, so nothing was connected. Connect GitHub again from the dashboard.',
    ], 400));
  }
  const confirmed = await confirmUserInstallation(cfg, userAuth, code, installationId);
  if ('refused' in confirmed) {
    console.log(JSON.stringify({ event: 'dashboard.github-connect-refused', tenantId: node.tenantId, reason: confirmed.refused }));
    const [title, line, status] = {
      'code-rejected': ['GitHub did not confirm your account', 'The confirmation from GitHub had expired or was already used, so nothing was connected. Connect GitHub again from the dashboard.', 400],
      'lookup-failed': ['GitHub could not be reached', 'Your GitHub installations could not be read, so nothing was connected. Try again in a moment.', 502],
      'not-admin': ['You do not administer every repository', 'Connecting needs admin rights on every repository the installation covers, so nothing was connected. Ask an owner of that GitHub account to connect it, or install the app on fewer repositories.', 403],
      'too-many': ['Too many repositories', 'The installation covers more repositories than can be checked, so nothing was connected. Install the app on fewer repositories.', 403],
      'no-repositories': ['No repositories', 'The installation covers no repositories, so nothing was connected. Add a repository to it and connect again.', 403],
      'no-account': ['This installation has no account', 'GitHub named no account for that installation, so nothing was connected.', 403],
    }[confirmed.refused] as [string, string, 400 | 403 | 502];
    return withCallbackHeaders(c, connectPage(title, [escapeHtml(line)], status));
  }
  const { account } = confirmed;
  // Reconnect the SAME account cleanly (a reinstall mints a new installationId) —
  // other connected accounts stay untouched: uniqueness is per account, and adding
  // a second org must never sever the first.
  const existing = await host.admin.listConnections(STAFF, { tenantId: node.tenantId, vertical: GIT_VERTICAL, provider: 'github' });
  for (const conn of existing) {
    if ((conn.externalAccountRef ?? '').toLowerCase() === account.toLowerCase()) await host.admin.revokeConnection(STAFF, conn.id, { tenantId: node.tenantId });
  }
  await host.admin.createConnection(STAFF, {
    id: connectionId.parse(ulid()),
    tenantId: node.tenantId,
    vertical: GIT_VERTICAL,
    provider: 'github',
    label: `GitHub — ${account}`,
    externalAccountRef: account,
    scopes: ['contents:read', 'metadata:read'],
    secret: { installationId },
    createdBy: node.principal, // B: the authorizing principal, never STAFF.
  });
  // The directory's row above is the rollback copy; the scope takes it, and the revokes, now.
  if (inScope) await githubConnectionsHeld({ c, host, node });
  setCookie(c, TEAM_COOKIE, node.tenantId, teamCookieOpts(new URL(c.req.url).protocol));
  // Back to the create-app flow; the Git card re-fetches and shows the repos. The SPA
  // router reads the path, so the deep link resolves via the assets' single-page-application
  // fallback and boots straight onto the create-app screen.
  return c.redirect('/apps/new');
});

/**
 * The tenant's live GitHub connections (one per account/namespace) and the one
 * `account` selects — omitted, the oldest connection is the default namespace.
 */
async function githubConnectionFor(ctx: TeamContext, account?: string) {
  const held = await githubConnectionsHeld(ctx);
  const conns = held.conns.slice().sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  const selected =
    account === undefined ? conns[0] : conns.find((x) => x.externalAccountRef === account);
  return { conns, selected: selected ?? null, installation: held.installation };
}

/** The selected connection's installationId for this tenant, or null (worker-local helper). */
async function githubInstallationFor(ctx: TeamContext, account?: string): Promise<string | null> {
  const { conns, selected, installation } = await githubConnectionFor(ctx, account);
  if (!selected) return null;
  // A row without an account ref (the GitHub lookup failed at connect time) can only
  // be opened while it is the sole live connection — the selector cannot name it.
  if (selected.externalAccountRef === null && conns.length > 1) {
    throw new HTTPException(409, { message: 'this GitHub connection has no account recorded — reconnect it' });
  }
  return installation(selected);
}

/** #1343 phase 2c: whether the dashboard scope holds the team's GitHub connections (`DASHBOARD_GITHUB_IN_SCOPE`). */
function githubInScopeOn(env: { DASHBOARD_GITHUB_IN_SCOPE?: string }): boolean {
  return env.DASHBOARD_GITHUB_IN_SCOPE === 'on';
}

/** One live connection, as the selection above reads it, wherever it is held. */
type GithubConnectionRef = { id: string; externalAccountRef: string | null; createdAt: string };

/**
 * The team's live GitHub connections and how to open one. Off: the dashboard's own directory, as
 * before. On (#1343 phase 2c): the dashboard scope, which first takes in what the directory holds
 * and it does not: a connection it lacks, opened from the directory and sealed again under the same
 * dashboard key, and a revoke it has not seen. The directory stays the rollback copy (every write
 * reaches it first, the install callback), and the scope only moves forward
 * (`dashboard/adopt-github-connections`), so a copy read before a revoke never brings one back.
 * Read once per request: the selection and the open share it.
 */
function githubConnectionsHeld(ctx: TeamContext): Promise<GithubConnectionsHeld> {
  const memo = githubHeldByRequest.get(ctx.c);
  if (memo && memo.tenantId === ctx.node.tenantId) return memo.held;
  const held = readGithubConnectionsHeld(ctx);
  githubHeldByRequest.set(ctx.c, { tenantId: ctx.node.tenantId, held });
  return held;
}

type GithubConnectionsHeld = {
  conns: GithubConnectionRef[];
  installation(conn: GithubConnectionRef): Promise<string | null>;
};

const githubHeldByRequest = new WeakMap<object, { tenantId: string; held: Promise<GithubConnectionsHeld> }>();

/** What the scope's copy seals: the installation, bound to the team and the connection it belongs to. */
const githubSealedCopy = z.object({ tenantId: z.string(), connectionId: z.string(), secret: connectionSecret });

/** The operations' row limit (`dashboard/github-connections`' ids, `dashboard/adopt-github-connections`' rows). */
const GITHUB_ROWS_PER_CALL = 50;

function chunks<T>(xs: readonly T[], size = GITHUB_ROWS_PER_CALL): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

async function readGithubConnectionsHeld(ctx: TeamContext): Promise<GithubConnectionsHeld> {
  const { c, host, node } = ctx;
  const filter = { tenantId: node.tenantId, vertical: GIT_VERTICAL, provider: 'github' } as const;
  if (!githubInScopeOn(c.env)) {
    return {
      conns: await host.admin.listConnections(STAFF, filter),
      installation: async (conn) =>
        (await host.admin.openConnection(node.tenantId, GIT_VERTICAL, 'github', conn.externalAccountRef ?? undefined))?.secret.installationId ?? null,
    };
  }
  const box = secretBoxFor(c.env);
  if (!box) throw new SecretBoxUnconfiguredError('the dashboard scope holds GitHub connections (DASHBOARD_GITHUB_IN_SCOPE), and SECRET_BOX_KEY is not set');
  const local = await host.admin.listConnections(STAFF, { ...filter, includeRevoked: true });
  const revokedLocally = new Set<string>(local.filter((l) => l.revokedAt !== null).map((l) => l.id));
  const dash = await teamScope(ctx);
  type Answer = { connections: GithubConnectionRow[] };
  // Every live row, and each of the directory's live ids whatever the scope holds it as, a page at a time.
  const held = new Map<string, GithubConnectionRow>();
  const liveIds = local.filter((l) => l.revokedAt === null).map((l) => l.id);
  for (const ids of liveIds.length === 0 ? [[]] : chunks(liveIds)) {
    for (const r of ((await dash.invoke('dashboard/github-connections', { ids })) as Answer).connections) held.set(r.id, r);
  }
  const adopt: GithubConnectionRow[] = [];
  for (const l of local) {
    const h = held.get(l.id);
    if (l.revokedAt !== null) {
      if (h && h.revokedAt === null) adopt.push({ ...h, keyId: '', ciphertext: '', revokedAt: l.revokedAt });
      continue;
    }
    if (h) continue;
    const open = await host.admin.openConnection(node.tenantId, GIT_VERTICAL, 'github', l.externalAccountRef ?? undefined);
    if (!open || open.id !== l.id) {
      // Not the row listed (a reconnect between the two reads, or an account the selector cannot
      // name): the next read copies it, and nothing here guesses which installation was meant.
      console.warn(JSON.stringify({ event: 'dashboard.github-connection.copy-skipped', tenantId: node.tenantId, connectionId: l.id }));
      continue;
    }
    const sealed = await box.seal(JSON.stringify(githubSealedCopy.parse({ tenantId: node.tenantId, connectionId: l.id, secret: open.secret })));
    adopt.push({
      id: l.id,
      account: l.externalAccountRef,
      label: l.label,
      scopes: l.scopes,
      keyId: sealed.keyId,
      ciphertext: sealed.ciphertext,
      createdBy: l.createdBy,
      createdAt: l.createdAt,
      revokedAt: null,
    });
  }
  for (const rows of chunks(adopt)) {
    for (const r of ((await dash.invoke('dashboard/adopt-github-connections', { rows })) as Answer).connections) held.set(r.id, r);
  }
  // Live in the scope and not revoked in the directory: a revoke the copy has not carried yet
  // (one that failed above) still withdraws the connection from this read.
  const live = [...held.values()].filter((r) => r.revokedAt === null && !revokedLocally.has(r.id));
  return {
    conns: live.map((r) => ({ id: r.id, externalAccountRef: r.account, createdAt: r.createdAt })),
    installation: async (conn) => {
      const row = live.find((r) => r.id === conn.id);
      if (!row) return null;
      const copy = githubSealedCopy.safeParse(JSON.parse(await box.open({ keyId: row.keyId, ciphertext: row.ciphertext })));
      if (!copy.success || copy.data.tenantId !== node.tenantId || copy.data.connectionId !== row.id) {
        // Sealed for another team or connection: a copied row is opened only where it was sealed for.
        console.warn(JSON.stringify({ event: 'dashboard.github-connection.foreign-seal', tenantId: node.tenantId, connectionId: row.id }));
        return null;
      }
      return copy.data.secret.installationId ?? null;
    },
  };
}

/**
 * List the repos the team granted us — `{ connected: false }` when no connection
 * exists yet (the UI shows Connect). `account` picks among several connected
 * accounts; `accounts` always carries the full namespace list for the picker. The
 * installation token is minted fresh from the stored installationId on each call,
 * so nothing durable is a bearer secret.
 */
async function githubReposIn(ctx: TeamContext, account: string | undefined) {
  const { c, node } = ctx;
  const cfg = githubConfig(c.env);
  if (!cfg) return { configured: false, connected: false, accounts: [], repos: [] };
  const { conns, selected } = await githubConnectionFor(ctx, account);
  const accounts = conns.map((x) => x.externalAccountRef).filter((x): x is string => x !== null);
  if (conns.length === 0) return { configured: true, connected: false, accounts: [], repos: [] };
  if (!selected) throw new HTTPException(404, { message: `GitHub account '${account}' is not connected` });
  const installationId = await githubInstallationFor(ctx, account);
  if (!installationId) return { configured: true, connected: false, accounts, repos: [] };
  const repos = await listInstallationRepos(cfg, installationId);
  return { configured: true, connected: true, account: selected.externalAccountRef, accounts, repos };
}

/** A repo's branches — the import step's branch picker. */
async function githubBranchesIn(ctx: TeamContext, repo: string, account: string | undefined) {
  const cfg = githubOrThrow(ctx.c.env);
  const installationId = await githubInstallationFor(ctx, account);
  if (!installationId) throw new HTTPException(409, { message: 'GitHub is not connected' });
  return { branches: await listRepoBranches(cfg, installationId, repo) };
}

/**
 * Normalize a monorepo package directory, or 400 — the generator throws on traversal and
 * absolute paths (`normalizeWorkflowDir`), and a caller's typo should come back as a
 * message naming the input, not a 500.
 */
function packageDirOrThrow(path: string | undefined): string | undefined {
  try {
    return normalizeWorkflowDir(path);
  } catch (e) {
    throw new HTTPException(400, { message: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * One-click deploy setup on an imported repo (the git-import happy path): mint a
 * TENANT-SCOPED push token on the control plane (never the platform service token —
 * the token authenticates repo CI as a builder for this tenant only), write it as the
 * repo's `SUBSTRAT_SERVICE_TOKEN` Actions secret, and commit the deploy workflow to
 * the chosen branch. Authorized in-scope first (`begin-connection` = the
 * `dashboard:manage-integrations` check), the same gate as connecting GitHub itself.
 */
async function setupGithubCiIn(
  ctx: TeamContext,
  body: z.infer<(typeof dashboardRoutes)['dashboard/setup-github-ci']['input']>,
) {
  const { c, host, node } = ctx;
  const cfg = githubOrThrow(c.env);

  // Permission check, in-scope (throws → 403 via onError if the caller may not manage integrations).
  const dash = await host.getScope(node.principal, node.tenantId, node.scopeId);
  await dash.invoke('dashboard/begin-connection', { provider: 'github' });

  const installationId = await githubInstallationFor(ctx, body.account);
  if (!installationId) throw new HTTPException(409, { message: 'GitHub is not connected' });

  const cp = controlPlaneFor(c.env, node.tenantId, node.principal);
  const cpUrl = c.env.CP_PUBLIC_URL;
  if (!cp || !cpUrl) {
    throw new HTTPException(501, { message: 'one-click CI setup needs the shared control plane (CP_PUBLIC_URL) on this deployment' });
  }
  // A monorepo package deploys under ITS name, not the repo's — `acme/tools` with
  // path `apps/helpdesk` registers `helpdesk`, exactly what an in-package push claims.
  const path = packageDirOrThrow(body.path);
  const slug = slugify((path ? path.split('/').pop() : undefined) ?? body.repo.split('/').pop() ?? 'app');
  const link = repoLinkStub(c.env, body.repo);
  const held = await link.getLinks();
  const stored = held.find((l) => l.slug === slug) ?? null;
  // The repo's one Actions secret holds a team's push credential: another team's link keeps it (#2949).
  // A second vertical of the SAME team joins instead, with a workflow file of its own.
  if (held.some((l) => l.tenantId !== node.tenantId)) {
    throw new HTTPException(409, { message: 'This repository is already linked to a different deployment. Configure an additional workflow and its credential manually.' });
  }
  // Chosen in the link object, which answers one setup at a time, so a second setup of this team started
  // together with this one sees this one's claim and gets another file.
  const workflowPath = await link.claimWorkflowPath(node.tenantId, slug);
  const commentApp = commentAppOf({ tenantId: node.tenantId, slug, repo: body.repo, workflowPath });
  const { token, tenantSlug } = await cp.mintPushToken();
  // The link's explicit choice only: a link stored before the mode existed re-commits on request.
  const previews = resolvePreviewMode({ requested: body.previews, stored: stored?.previews });
  const result = await setupRepoCi(cfg, installationId, {
    repoFullName: body.repo,
    branch: body.branch,
    slug,
    workflowPath,
    workflowContent: deployWorkflowYaml({ branch: body.branch, slug, cpUrl, previews, ...(path ? { path } : {}), ...(commentApp ? { commentApp } : {}) }),
    secretName: 'SUBSTRAT_SERVICE_TOKEN',
    secretValue: token,
    seal: sealForGithub,
  });
  if ('needsPermissions' in result) {
    // Structured, not an HTTP error: the UI offers the re-approve link + manual path.
    return { ok: false as const, needsPermissions: true as const };
  }
  if ('workflowConflict' in result) {
    throw new HTTPException(409, { message: `${workflowPath} on this branch already exists and could not be matched to this app. Keep it and configure the deploy workflow manually.` });
  }
  // The durable repo → app link: what lets the App's webhook stream route a PR
  // event back to this tenant's app (preview comment + reap). Idempotent; re-running
  // setup refreshes it. Repos wired before this existed link on their next re-run.
  // The mode is stored only beside a committed workflow, so the two never disagree.
  // The owner's consent to building on push (D-66) is not written here: the link's store keeps it.
  await link.setLink({ tenantId: node.tenantId, slug, repo: body.repo, previews, path: path ?? null, workflowPath });
  // #2953: the connected repository becomes the vertical's project repository, with the branch and
  // directory the workflow was set up with, so the first push builds from it rather than creating a
  // hosted one. Asked after the link, and never a reason to fail the setup: the workflow, its
  // credential and the link are written, and the answer says what became of the project.
  const [owner, repo] = body.repo.split('/') as [string, string];
  const project = await cp
    .associateRepository(`${tenantSlug}/${slug}`, { owner, repo, branch: body.branch, directory: path ?? '.' })
    .then((r) => ({ outcome: r.outcome, ...(r.reason ? { reason: r.reason } : {}) }))
    .catch((e: unknown) => {
      const reason = e instanceof Error ? e.message : String(e);
      console.error(JSON.stringify({ event: 'dashboard.setup-github-ci.project-unavailable', tenantId: node.tenantId, slug, detail: reason }));
      return { outcome: 'unavailable' as const, reason };
    });
  return {
    ok: true as const,
    workflowPath,
    workflowUpdated: result.workflowUpdated,
    branch: body.branch,
    previews,
    // What the pushed versions will be registered under (builder-plane.md §5).
    vertical: `${tenantSlug}/${slug}`,
    project,
  };
}

/**
 * The GitHub App's webhook sink — ONE URL for every installation (App settings →
 * Webhook; `GITHUB_APP_WEBHOOK_SECRET` is that page's secret). Unauthenticated by
 * nature, so the HMAC over the RAW body is the whole gate, and everything after it
 * is routing: `pull_request` events go to the repo's link DO, which knows (or
 * doesn't) which tenant app the repo deploys. Everything else — other event types,
 * unlinked repos — is acknowledged and dropped: a webhook is a nudge, not a fact.
 */
/**
 * What the dashboard's own directory holds, across every team, in counts (#1343). The
 * inventory the retirement plan starts from (`docs/briefs/dashboard-control-plane-retirement.md`,
 * phase 0): read-only, and nothing in the answer names a team, a person, a login or an id.
 *
 * Two halves. `local` is one read of the local directory: every table's row count, and its
 * teams by status. `identities` compares each team's identity links with the shared
 * directory's, a page of teams at a time (the shared read mints a credential per team), and
 * sums the comparisons; `nextCursor` walks the rest. A team whose shared side cannot be read
 * is counted as `unreachable`, never as agreement.
 *
 * Gated on its own operator credential (`directory-inventory.ts`); without it the route is a 404.
 */
app.get('/api/internal/directory-inventory', async (c) => {
  if (!(await inventoryCallerAllowed(c.env.DIRECTORY_INVENTORY_TOKEN, c.req.header('authorization')))) {
    throw new HTTPException(404, { message: 'not found' });
  }
  const page = inventoryPage({ limit: c.req.query('limit'), cursor: c.req.query('cursor') });
  const host = hostFor(c.env);
  const ns = c.env.CONTROL_PLANE;
  // Straight to the DO: counts are not a `HostAdmin` read, and nothing in them is a record.
  const local = await (ns.get(ns.idFromName('control-plane')) as unknown as { directoryInventory(): Promise<DirectoryInventory> })
    .directoryInventory();
  const teams = await host.admin.listTenants(STAFF, page);
  const rows: TeamIdentityTally[] = [];
  for (const team of teams) {
    if (team.status !== 'active') {
      rows.push({ kind: 'inactive' });
      continue;
    }
    const localLinks = await host.admin.listIdentityLinks(STAFF, team.id);
    let shared: Awaited<ReturnType<TenantNarrowedControlPlane['listIdentityLinks']>>;
    try {
      shared = await controlPlaneFor(c.env, team.id).listIdentityLinks();
    } catch (e) {
      console.error(JSON.stringify({ event: 'dashboard.directory-inventory.unreachable', tenantId: team.id, detail: e instanceof Error ? e.message : String(e) }));
      rows.push({ kind: 'unreachable' });
      continue;
    }
    rows.push({ kind: 'compared', local: localLinks.length, shared: shared.length, divergence: deriveIdentityDivergence(localLinks, shared) });
  }
  return c.json({
    local,
    identities: tallyIdentityInventory(rows),
    nextCursor: teams.length === page.limit ? teams[teams.length - 1]!.id : null,
  });
});

/**
 * Phase 1 of the directory's retirement (#1343): re-project a page of teams' permissions into
 * their dashboard scopes (`projection-reconcile.ts`), the walk that makes every active scope read
 * locally and the repair for one that did not converge. `?limit` (1–50) and `?cursor` (the last
 * team id seen) page it; walk until `nextCursor` is null. With scope-local permissions off it
 * answers that it is off and reaches no scope. Gated like the inventory, on a credential of its
 * own: unset or wrong, it answers 404.
 */
app.post('/api/internal/projection-reconcile', async (c) => {
  if (!(await inventoryCallerAllowed(c.env.PROJECTION_RECONCILE_TOKEN, c.req.header('authorization')))) {
    throw new HTTPException(404, { message: 'not found' });
  }
  const host = hostFor(c.env);
  const answer = await reconcileProjections(
    {
      enabled: c.env.SCOPE_LOCAL_PERMISSIONS === '1',
      teams: (page) => host.admin.listTenants(STAFF, page),
      reconcile: (teamId) => host.reconcileTenantProjection(tenantId.parse(teamId)),
    },
    inventoryPage({ limit: c.req.query('limit'), cursor: c.req.query('cursor') }),
  );
  // Counts only on the line; the failed teams are in the answer, for the operator who asked.
  console.log(JSON.stringify(answer.enabled
    ? { event: 'dashboard.projection-reconcile', reconciled: answer.reconciled, converged: answer.converged, inactive: answer.inactive, failed: answer.failed.length }
    : { event: 'dashboard.projection-reconcile', enabled: false }));
  return c.json(answer);
});

/** What the conversion and the take of a reviewed seat read and write through. */
function scopeMembershipConvertDeps(env: Env): ScopeMembershipConvertDeps {
  // The dashboard's own directory holds the team's roles, whatever `DASHBOARD_DIRECTORY` says.
  const host = hostFor(env, { directory: 'local' });
  const ns = env.CONTROL_PLANE;
  const directory = ns.get(ns.idFromName('control-plane')) as unknown as { dumpTenantTuples(tenantId: string): Promise<ConvertTuple[]> };
  const now = () => new Date().toISOString();
  return {
    switchOn: scopeMembershipOn(env),
    now,
    teams: (page) => host.admin.listTenants(STAFF, page),
    dashboardScope: async (teamId) =>
      (await host.admin.listScopes(STAFF, { tenantId: tenantId.parse(teamId), vertical: VERTICAL }))[0]?.id ?? null,
    tenantTuples: (teamId) => directory.dumpTenantTuples(teamId),
    logins: async (teamId) => (await host.admin.listIdentityLinks(STAFF, tenantId.parse(teamId))).map((l) => l.principal),
    scopeRoles: (teamId, scope) => host.listScopeRoleHolders(tenantId.parse(teamId), scopeId.parse(scope)),
    roleDefinitions: async (teamId) => (await host.admin.listRoles(STAFF, { tenantId: tenantId.parse(teamId) })).map((r) => r.key),
    entitlements: async (teamId) => {
      const at = now();
      return (await host.admin.listEntitlements(STAFF, tenantId.parse(teamId)))
        .filter((e) => e.expiresAt === null || e.expiresAt > at)
        .map((e) => e.entitlementKey);
    },
    takenAt: async (teamId, scope, principal) => {
      let last: { id: string; payload: unknown } | undefined;
      let cursor: string | undefined;
      do {
        const page = await host.admin.entityHistory(STAFF, tenantId.parse(teamId), scopeId.parse(scope), {
          entityType: 'membership',
          entityId: principal,
          ...(cursor ? { cursor } : {}),
        });
        last = page.entries.filter((e) => e.type === MEMBERSHIP_ROLES_CHANGED).at(-1) ?? last;
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      return last && (last.payload as { take?: unknown }).take === true ? last.id : null;
    },
    seat: async (teamId, scope, principal, roleKey) => {
      // A host without the conditional seat cannot keep a removal from being undone: it seats nothing.
      if (!host.admin.seatScopeRoleUnlessRemoved) throw new Error('this host has no conditional seat (seatScopeRoleUnlessRemoved)');
      // With the switch on, the seat records a membership event only the sweeper delivers here.
      if (scopeMembershipOn(env)) await enrollTeamScope(env, tenantId.parse(teamId), scopeId.parse(scope));
      return host.admin.seatScopeRoleUnlessRemoved(STAFF, {
        principalId: principalId.parse(principal),
        roleKey,
        node: { tenantId: tenantId.parse(teamId), scopeId: scopeId.parse(scope) },
      });
    },
    unseat: (teamId, scope, principal, roleKey) =>
      host.admin.unassignRole(STAFF, {
        principalId: principalId.parse(principal),
        roleKey,
        node: { tenantId: tenantId.parse(teamId), scopeId: scopeId.parse(scope) },
      }),
  };
}

/**
 * Step 3 of the directory's retirement (#1343, K-82): seat every person's team role in the team's
 * dashboard scope (`scope-membership-convert.ts`), the one-time conversion that must run before
 * `DASHBOARD_SCOPE_MEMBERSHIP` goes on, and once more after it as the catch-up for an invite
 * accepted in between. A person the scope has since removed is reported, not reseated. The owner runs it; nothing calls it on its own. Idempotent,
 * and it takes nothing from the tenant node: those rows stay, as K-82's rollback copy. Every scope
 * role no member's tenant role answers for is named in `unmatched`. `?dryRun=1` writes
 * nothing and answers the same before-and-after table. `?limit` (1–50) and `?cursor` page it like
 * the reconcile walk. Gated on a credential of its own: unset or wrong, it answers 404.
 */
app.post('/api/internal/scope-membership-convert', async (c) => {
  if (!(await inventoryCallerAllowed(c.env.SCOPE_MEMBERSHIP_CONVERT_TOKEN, c.req.header('authorization')))) {
    throw new HTTPException(404, { message: 'not found' });
  }
  const answer = await convertScopeMembership(
    scopeMembershipConvertDeps(c.env),
    inventoryPage({ limit: c.req.query('limit'), cursor: c.req.query('cursor') }),
    { dryRun: c.req.query('dryRun') === '1' },
  );
  // Counts only on the line; who holds what is in the answer, for the operator who asked.
  console.log(JSON.stringify({
    event: 'dashboard.scope-membership-convert',
    dryRun: answer.dryRun,
    switchOn: answer.switchOn,
    teams: answer.teams.length,
    seated: answer.teams.reduce((n, t) => n + t.seated, 0),
    failed: answer.failed.length,
    unmatched: answer.unmatched.length,
  }));
  return c.json(answer);
});

/**
 * Phase 4 of the directory's retirement (#1343): copy a page of teams' records into the shared directory
 * (`team-record-copy.ts`): the tenant and its name, the identity links named for the team's dashboard
 * scope, and the orgs. A status, a conflict and a row only the shared side holds are reported, never
 * written or deleted. With `DASHBOARD_TEAM_RECORD_COPY` off, or `?dryRun=1`, it writes nothing and
 * answers what a copy would write. `?limit` (1–50) and `?cursor` page it. 503 without
 * `SHARED_CONTROL_PLANE`. Gated on a credential of its own: unset or wrong, it answers 404.
 */
app.post('/api/internal/team-record-copy', async (c) => {
  if (!(await inventoryCallerAllowed(c.env.TEAM_RECORD_COPY_TOKEN, c.req.header('authorization')))) {
    throw new HTTPException(404, { message: 'not found' });
  }
  const shared = sharedTeamRecords(c.env);
  if (!shared) throw new HTTPException(503, { message: 'SHARED_CONTROL_PLANE is not bound' });
  const host = hostFor(c.env, { directory: 'local' });
  const switchOn = teamRecordCopyOn(c.env);
  const answer = await sweepTeamRecords(
    {
      teams: (page) => host.admin.listTenants(STAFF, page),
      local: adminTeamRecordDirectory(host.admin, STAFF),
      dashboardScope: (teamId) => dashboardScopeOf(host, teamId),
      shared,
      log: (line) => console.error(JSON.stringify(line)),
    },
    inventoryPage({ limit: c.req.query('limit'), cursor: c.req.query('cursor') }),
    { dryRun: !switchOn || c.req.query('dryRun') === '1' },
  );
  console.log(JSON.stringify({
    event: 'dashboard.team-record-copy',
    dryRun: answer.dryRun,
    switchOn,
    teams: answer.teams.length,
    unreachable: answer.teams.filter((t) => t.outcome === 'unreachable').length,
    findings: answer.teams.reduce((n, t) => n + (t.outcome === 'copied' ? t.findings.length : 0), 0),
  }));
  return c.json({ switchOn, ...answer });
});

/**
 * Take one scope seat the owner reviewed in the conversion's `unmatched` list. The seat is compared
 * again first, so a member keeps theirs, and nothing is taken with the switch on. On the conversion's
 * credential: unset or wrong, it answers 404.
 */
app.post('/api/internal/scope-membership-take', async (c) => {
  if (!(await inventoryCallerAllowed(c.env.SCOPE_MEMBERSHIP_CONVERT_TOKEN, c.req.header('authorization')))) {
    throw new HTTPException(404, { message: 'not found' });
  }
  const seat = z.object({ teamId: tenantId, principal: principalId, roleKey: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
  if (!seat.success) throw new HTTPException(400, { message: 'name one seat: { teamId, principal, roleKey }' });
  const answer = await takeUnmatchedSeat(scopeMembershipConvertDeps(c.env), seat.data);
  console.log(JSON.stringify({ event: 'dashboard.scope-membership-take', taken: answer.taken }));
  return c.json(answer);
});

/** What the switch-off check and its repair read and write through. */
function membershipCopyDeps(env: Env): MembershipCopiesOwedDeps & RedriveCopyDeps {
  const host = hostFor(env, { membership: true, directory: 'local', ownRoles: true });
  return {
    switchOn: scopeMembershipOn(env),
    teams: (page) => host.admin.listTenants(STAFF, page),
    dashboardScope: async (teamId) =>
      (await host.admin.listScopes(STAFF, { tenantId: tenantId.parse(teamId), vertical: VERTICAL }))[0]?.id ?? null,
    owed: (teamId, scope) => membershipCopiesOwed(host, tenantId.parse(teamId), scopeId.parse(scope)),
    redrive: async (teamId, scope, eventId) => {
      const at = { tenantId: tenantId.parse(teamId), scopeId: scopeId.parse(scope) };
      const executorId = membershipCopyExecutorId();
      // First, so the sweeper knows the scope by the time the copy is due.
      await enrollTeamScope(env, at.tenantId, at.scopeId);
      const moved = await host.retryOwnExecutorDeliveryLocal(at.tenantId, at.scopeId, eventId, executorId);
      await host.admin.recordDeliveryRedrive(STAFF, { ...at, eventId, executorId, moved });
      return moved;
    },
  };
}

/**
 * K-82's switch-off check (`scope-membership-owed.ts`): the membership writes whose rollback copy has
 * not landed in the dashboard's own directory, a page of teams at a time. It changes no role, and
 * answers with the switch on or off. On the conversion's credential: unset or wrong, it answers 404.
 */
app.get('/api/internal/scope-membership-owed', async (c) => {
  if (!(await inventoryCallerAllowed(c.env.SCOPE_MEMBERSHIP_CONVERT_TOKEN, c.req.header('authorization')))) {
    throw new HTTPException(404, { message: 'not found' });
  }
  const answer = await membershipCopiesOwedPage(
    membershipCopyDeps(c.env),
    inventoryPage({ limit: c.req.query('limit'), cursor: c.req.query('cursor') }),
  );
  console.log(JSON.stringify({
    event: 'dashboard.scope-membership-owed',
    switchOn: answer.switchOn,
    checked: answer.checked,
    owed: answer.owed.length,
    failed: answer.failed.length,
  }));
  return c.json(answer);
});

/**
 * Try one rollback copy again that gave up, named by the read above (`redriveOwedCopy`). On the
 * conversion's credential: unset or wrong, it answers 404.
 */
app.post('/api/internal/scope-membership-redrive', async (c) => {
  if (!(await inventoryCallerAllowed(c.env.SCOPE_MEMBERSHIP_CONVERT_TOKEN, c.req.header('authorization')))) {
    throw new HTTPException(404, { message: 'not found' });
  }
  const copy = z.object({ teamId: tenantId, eventId: z.string().min(1) }).safeParse(await c.req.json().catch(() => null));
  if (!copy.success) throw new HTTPException(400, { message: 'name one copy: { teamId, eventId }' });
  const answer = await redriveOwedCopy(membershipCopyDeps(c.env), copy.data);
  console.log(JSON.stringify({ event: 'dashboard.scope-membership-redrive', moved: answer.moved }));
  return c.json(answer);
});

app.post('/api/github/webhook', async (c) => {
  const secret = c.env.GITHUB_APP_WEBHOOK_SECRET;
  if (!secret) throw new HTTPException(503, { message: 'GitHub webhooks are not configured' });
  const raw = await c.req.text();
  if (!(await verifyGithubSignature(secret, raw, c.req.header('x-hub-signature-256')))) {
    throw new HTTPException(401, { message: 'bad webhook signature' });
  }
  const eventName = c.req.header('x-github-event') ?? '';
  // A push or a rerun pressed on a platform check run builds (#2955, #2957), only while the switch
  // is on; off, it is acknowledged and ignored, as it was before either was wired.
  const buildEvent = buildDeliveryEvent(eventName);
  if (buildEvent) {
    const repo = pushBuildsOn(c.env) ? deliveryRepo(buildEvent, raw) : null;
    if (!repo) return c.json({ ok: true, ignored: true });
    const result = await repoLinkStub(c.env, repo).onBuildDelivery({ eventName, signature: c.req.header('x-hub-signature-256'), rawBody: raw });
    console.log(JSON.stringify({ event: 'dashboard.github-build-delivery', github: buildEvent, repo, ...result }));
    return c.json({ ok: result.outcome !== 'failed', ...result }, deliveryStatus(result));
  }
  const evt = parsePullRequestWebhook(eventName, raw);
  if (!evt) return c.json({ ok: true, ignored: true });
  const { handled } = await repoLinkStub(c.env, evt.repo).onPullRequest({
    action: evt.action,
    prNumber: evt.prNumber,
    installationId: evt.installationId,
    opened: evt.opened,
    labels: evt.labels,
    ...(evt.label !== undefined ? { label: evt.label } : {}),
    origin: new URL(c.req.url).origin,
  });
  return c.json({ ok: true, handled });
});

/**
 * The repo's link when THIS team set it up, else null — a link another team holds reads as
 * none, so nothing here says which team that is.
 */
async function teamRepoLink({ c, node }: TeamContext, repo: string, slug?: string): Promise<RepoLink | null> {
  const picked = pickLink(await repoLinkStub(c.env, repo).getLinks(), node.tenantId, slug);
  if (picked && 'ambiguous' in picked) {
    throw new HTTPException(409, { message: `This repository deploys more than one of this team's apps (${picked.ambiguous.join(', ')}). Name one.` });
  }
  return picked?.link ?? null;
}

/**
 * The installation that holds `repo`: the connected account named like the repo's owner, else
 * the team's oldest connection (a repo granted to it under another name still reads; one that
 * is not answers GitHub's 404).
 */
async function githubInstallationForRepo(ctx: TeamContext, repo: string): Promise<string | null> {
  const owner = repo.split('/')[0]!.toLowerCase();
  const { conns } = await githubConnectionFor(ctx);
  const named = conns.find((x) => x.externalAccountRef?.toLowerCase() === owner)?.externalAccountRef ?? undefined;
  return githubInstallationFor(ctx, named);
}


/** What pushes to a linked repository can build: the app's project's branch, or why there is none. */
type PushBuildsFrom = { branch: string; reason: null } | { branch: null; reason: 'no-project' | 'elsewhere' };

/** Asks the plane which repository the linked app's project builds from, and judges it as a push is judged. */
async function pushBuildsFrom(ctx: TeamContext, link: RepoLink): Promise<PushBuildsFrom> {
  const plane = teamPlane(ctx);
  const tenant = await plane.getTenant();
  if (!tenant) throw new Error(`team ${link.tenantId} has no slug in the directory yet`);
  const project = await plane.projectRepository(`${tenant.slug}/${link.slug}`);
  const buildable = buildableProject(link.repo, project);
  if ('project' in buildable) return { branch: buildable.project.branch, reason: null };
  return { branch: null, reason: project.state === 'none' ? 'no-project' : 'elsewhere' };
}

/**
 * Whether this team linked a repo, and the preview mode Set up deployment would commit if the
 * person changes nothing — the setup card's toggle shows it: `resolvePreviewMode` over the
 * link's explicit choice, so a repo with no choice stored shows `on-request`, as setup will
 * commit, even while its older workflow still previews every PR.
 */
async function githubRepoLinkIn(ctx: TeamContext, { repo, slug }: { repo: string; slug?: string }) {
  const own = (await repoLinkStub(ctx.c.env, repo).getLinks()).filter((l) => l.tenantId === ctx.node.tenantId);
  const apps = own.map((l) => ({ slug: l.slug, path: l.path ?? null }));
  const picked = pickLink(own, ctx.node.tenantId, slug);
  // Several apps and none named: the card asks which, instead of being refused (#2949).
  if (picked && 'ambiguous' in picked) {
    return { linked: false, slug: null, apps, previews: resolvePreviewMode({}), pushBuilds: null, pushBuildsOn: pushBuildsOn(ctx.c.env), canSetPushBuilds: false, pushBuildsFrom: { branch: null, reason: 'no-project' as const } };
  }
  const link = picked?.link ?? null;
  const previews = resolvePreviewMode({ stored: link?.previews });
  const pushBuilds = pushBuildsOn(ctx.c.env);
  // A repo this team has not linked has no setting to change yet, so nobody is asked who may.
  if (!link) return { linked: false, slug: null, apps, previews, pushBuilds: null, pushBuildsOn: pushBuilds, canSetPushBuilds: false, pushBuildsFrom: { branch: null, reason: 'no-project' as const } };
  const [role, from] = await Promise.all([
    teamScope(ctx).then((scope) => scope.invoke<string | null>('dashboard/my-role', {})),
    // The rest of the card does not need the plane, so one that cannot answer leaves only this unknown.
    pushBuildsFrom(ctx, link).catch((e: unknown) => {
      console.error(JSON.stringify({ event: 'dashboard.github-repo-link.project-unread', tenantId: ctx.node.tenantId, slug: link.slug, detail: e instanceof Error ? e.message : String(e) }));
      return { branch: null, reason: 'unread' as const };
    }),
  ]);
  return {
    linked: true, slug: link.slug, apps, previews, pushBuilds: link.pushBuilds ?? null,
    pushBuildsOn: pushBuilds, canSetPushBuilds: mayChangeConsent(role), pushBuildsFrom: from,
  };
}

/**
 * Turn building on push on or off for a repo this team linked (D-66): the team owner's consent,
 * stored with the link. Judged by `changedConsent`; a refusal answers its status and sentence.
 * A consent is taken only for the branch the app's project builds from, read at the change: any
 * other would be stored and never build. Withdrawing one asks nothing of the project.
 */
async function setGithubPushBuildsIn(
  ctx: TeamContext,
  body: z.infer<(typeof dashboardRoutes)['dashboard/set-github-push-builds']['input']>,
) {
  const role = await (await teamScope(ctx)).invoke<string | null>('dashboard/my-role', {});
  const link = await teamRepoLink(ctx, body.repo, body.slug);
  let consent: PushBuildConsent | null;
  try {
    consent = changedConsent(
      body,
      { role, link, principal: ctx.node.principal, now: new Date().toISOString() },
    );
  } catch (e) {
    if (e instanceof ConsentRefused) throw new HTTPException(e.status, { message: e.message });
    throw e;
  }
  if (link && consent) {
    const from = await pushBuildsFrom(ctx, link);
    if (from.branch !== consent.branch) {
      throw new HTTPException(409, {
        message: from.branch === null
          ? `Substrat does not build this app from ${link.repo}, so a push there would not start a build.`
          : `Substrat builds this app from ${from.branch}, so a push to ${consent.branch} would not start a build.`,
      });
    }
  }
  // A link removed or handed to another team between the read and the write is not written.
  const stored = await repoLinkStub(ctx.c.env, body.repo).setPushBuilds(ctx.node.tenantId, link?.slug ?? '', consent);
  if (!stored) {
    throw new HTTPException(404, { message: 'This repository is not linked to this team. Set up deployment first.' });
  }
  return { pushBuilds: stored.pushBuilds ?? null };
}

/** The linked app's slug on the plane, and the plane to ask about it; 404 for a repo this team has not linked. */
async function linkedProject(ctx: TeamContext, repo: string, slug?: string) {
  const link = await teamRepoLink(ctx, repo, slug);
  if (!link) throw new HTTPException(404, { message: 'This repository is not linked to this team. Set up deployment first.' });
  const plane = teamPlane(ctx);
  const tenant = await plane.getTenant();
  if (!tenant) throw new HTTPException(502, { message: 'The control plane does not know this team.' });
  return { link, plane, vertical: `${tenant.slug}/${link.slug}` };
}

/** Which repository a linked repo's app builds from (#2953), for the setup card. Changes nothing. */
async function githubProjectIn(ctx: TeamContext, { repo, slug }: { repo: string; slug?: string }) {
  const { link, plane, vertical } = await linkedProject(ctx, repo, slug);
  const status = await plane.projectRepository(vertical);
  const role = await (await teamScope(ctx)).invoke<string | null>('dashboard/my-role', {});
  return {
    vertical,
    state: status.state,
    projectId: 'projectId' in status ? status.projectId : null,
    directory: link.path === undefined ? null : link.path ?? '.',
    canRepoint: mayChangeConsent(role),
  };
}

/**
 * Re-point a linked app's hosted project at its GitHub repository (D-66, #2953): the team owner's
 * explicit act, never a side effect of setup. The branch is the one the card shows and the directory
 * the one setup linked; the app has to be there, since every later build starts from it. The builder
 * then checks the rest and answers what became of the project.
 */
async function repointGithubProjectIn(
  ctx: TeamContext,
  body: z.infer<(typeof dashboardRoutes)['dashboard/repoint-github-project']['input']>,
) {
  const role = await (await teamScope(ctx)).invoke<string | null>('dashboard/my-role', {});
  if (!mayChangeConsent(role)) throw new HTTPException(403, { message: 'Only the team owner can change which repository the app builds from.' });
  const { link, plane, vertical } = await linkedProject(ctx, body.repo, body.slug);
  if (link.path === undefined) {
    throw new HTTPException(409, { message: 'This repository was linked before its directory was kept. Update the deployment first.' });
  }
  const cfg = githubOrThrow(ctx.c.env);
  const installationId = await githubInstallationForRepo(ctx, link.repo);
  if (!installationId) throw new HTTPException(409, { message: 'GitHub is not connected' });
  const directory = link.path ?? '.';
  if (!await hasPackageJson(cfg, installationId, link.repo, body.branch, link.path)) {
    throw new HTTPException(409, { message: `${link.repo} has no ${link.path ? `${link.path}/` : ''}package.json on ${body.branch} that Substrat can read, so nothing was changed.` });
  }
  const [owner, repo] = link.repo.split('/') as [string, string];
  const result = await plane.associateRepository(vertical, { owner, repo, branch: body.branch, directory, replaces: body.projectId });
  console.log(JSON.stringify({ event: 'dashboard.github-project.repoint', tenantId: ctx.node.tenantId, slug: link.slug, principal: ctx.node.principal, outcome: result.outcome }));
  return { outcome: result.outcome, ...(result.reason ? { reason: result.reason } : {}) };
}

/** The repo's link, its installation and the PR — or the 4xx a Build preview page reads as a message. */
async function linkedPullRequest(ctx: TeamContext, repo: string, pr: number, slug?: string) {
  const cfg = githubOrThrow(ctx.c.env);
  const link = await teamRepoLink(ctx, repo, slug);
  if (!link) throw new HTTPException(404, { message: `${repo} does not deploy to this team — set it up under Verticals → Deploy from GitHub` });
  const installationId = await githubInstallationForRepo(ctx, repo);
  if (!installationId) throw new HTTPException(409, { message: 'GitHub is not connected' });
  const pull = await getPullRequest(cfg, installationId, link.repo, pr);
  if (!pull) throw new HTTPException(404, { message: `no pull request #${pr} in ${link.repo}` });
  return { cfg, link, installationId, pull };
}

/**
 * What the Build preview page shows (GET, so it changes nothing): the PR, whether it already
 * asked for a preview, and the preview's URL once the repo's CI has built it. The page polls
 * this after its button, and sends the person to `previewUrl` when one appears.
 */
async function githubPreviewRequestIn(ctx: TeamContext, { repo, pr, slug }: { repo: string; pr: number; slug?: string }) {
  const { link, pull } = await linkedPullRequest(ctx, repo, pr, slug);
  // No preview yet (or a plane hiccup) reads as none; the page keeps polling.
  const previews: PreviewRecord[] = await teamPlane(ctx).listPreviews(link.slug).catch(() => []);
  const row = previews.find((p) => p.tag === previewTag(pr) && p.url);
  return {
    repo: link.repo,
    pr,
    slug: link.slug,
    title: pull.title,
    htmlUrl: pull.htmlUrl,
    state: pull.state,
    requested: pull.labels.includes(PREVIEW_LABEL),
    previewUrl: row?.url ?? null,
    canRequest: await assertMayManageApps(ctx.host, ctx.node).then(() => true, () => false),
  };
}

/**
 * One build of the team's, for the page its check runs link to (#2957). Every member reads how far it
 * got and how it ended; what the team's code printed, which a failure's sentence can quote, is for
 * whoever may manage the apps, as the push that started it was told it.
 */
async function teamBuildIn(ctx: TeamContext, { buildId }: { buildId: string }) {
  const build = await teamPlane(ctx).teamBuild(buildId);
  if (!build) throw new HTTPException(404, { message: 'This team has no such build, or it is too old: the latest 50 builds are kept.' });
  if (await assertMayManageApps(ctx.host, ctx.node).then(() => true, () => false)) return { ...build, outputHidden: false };
  return {
    ...build,
    detail: null,
    steps: build.steps.map((s) => ({ ...s, commands: s.commands.map((c) => ({ ...c, output: null })) })),
    outputHidden: true,
  };
}

/**
 * Build preview (POST): label the PR `preview` through the GitHub App, which is the event the
 * generated workflow's preview job waits for. The person must be allowed to deploy this
 * vertical — the gate `create-preview` and `promote` use: may manage apps, and the vertical is
 * this team's. The App's label write also triggers the repo-link DO's watch (the `labeled`
 * webhook), which comments the URL on the PR once CI has built it.
 */
async function requestGithubPreviewIn(ctx: TeamContext, { repo, pr, slug }: { repo: string; pr: number; slug?: string }) {
  await assertMayManageApps(ctx.host, ctx.node);
  const { cfg, link, installationId, pull } = await linkedPullRequest(ctx, repo, pr, slug);
  // The link stores the bare name; the registry keys the vertical `<tenantSlug>/<name>`.
  await assertOwnedBareFromCp(teamPlane(ctx), link.slug);
  if (pull.state !== 'open') throw new HTTPException(409, { message: `#${pr} is closed — a closed pull request has no preview` });
  const result = await labelPullRequest(cfg, installationId, link.repo, pr, {
    name: PREVIEW_LABEL,
    color: '1f6feb',
    description: 'Build a Substrat preview of this pull request',
  });
  if ('needsPermissions' in result) return { ok: false as const, needsPermissions: true as const };
  return { ok: true as const };
}

/** The manual path's copy-paste workflow — same generator as the committed one (github.ts). */
function workflowPreviewIn({ c }: TeamContext, input: { repo?: string; branch?: string; path?: string; previews?: PreviewMode }) {
  const repo = input.repo ?? 'owner/app';
  const branch = input.branch ?? 'main';
  const path = packageDirOrThrow(input.path || undefined);
  const slug = slugify((path ? path.split('/').pop() : undefined) ?? repo.split('/').pop() ?? 'app');
  return {
    workflowPath: DEPLOY_WORKFLOW_PATH,
    workflow: deployWorkflowYaml({
      branch,
      slug,
      cpUrl: c.env.CP_PUBLIC_URL ?? 'https://console.substrat.net/api',
      ...(input.previews ? { previews: input.previews } : {}),
      ...(path ? { path } : {}),
    }),
  };
}

/**
 * The dashboard's error envelope — RFC 9457 since #113 phase 4.
 *
 * Every status decision below is the one this handler already made; what changed is the
 * body. `problemForStatus` is the `about:blank` form (§1a of the error-model RFC): a
 * status this app is RELAYING rather than raising gets no taxonomy code, because putting
 * ours on the plane's refusal — or on a message pattern — would be a claim we cannot make.
 */
const problem = (c: Context, status: number, detail?: string, extra: object = {}): Response =>
  c.body(JSON.stringify(withRequestIdOf({ ...problemForStatus(status, detail), ...extra }, c)), status as ContentfulStatusCode, {
    'content-type': PROBLEM_CONTENT_TYPE,
  });

app.onError((err, c) => {
  const m = err instanceof Error ? err.message : String(err);
  if (err instanceof IntegrationConnectRefused) {
    return problem(c, 422, m, err.probe ? { probe: err.probe } : {});
  }
  // This deployment cannot seal a credential (#603) — the local (no control-plane) store
  // path; the plane's own refusal arrives as a ControlPlaneError 503 below. Either way it
  // is a deployment fact, not the caller's mistake, so it must not land in the `: 400`
  // default: 400 would tell the operator to look at what they typed.
  if (err instanceof SecretBoxUnconfiguredError) return problem(c, 503, m);
  // #1756: an Update or a Bind refused for the apps it would break — which are the team's own,
  // so the refusal carries them for the confirm to name.
  if (err instanceof ExportBreakRefused) {
    return problem(c, 409, m, { exportBreaks: { affected: err.breaks } });
  }
  // D-88 (#3186): a new team refused for want of a card names the same reason the plane's change gate does.
  if (err instanceof TeamLimitRefused) return problem(c, 403, m, { reason: err.reason });
  if (err instanceof CopySkipRefused) {
    return problem(c, 412, m, { reason: PRE_PROMOTE_COPY_SKIPPED_REASON, copySkipped: err.copySkipped });
  }
  if (err instanceof NoCopyRefused) {
    return problem(c, 412, m, { reason: PRE_PROMOTE_NO_COPY_REASON, noCopy: err.noCopy });
  }
  // A ControlPlaneError carries the plane's OWN status. Honor it rather than letting the
  // `: 400` default below flatten an upstream 5xx to a 400 — that mislabels a server/upstream
  // fault (e.g. the CF observability token 403 that the plane surfaces as a 500 `internal error`)
  // as the caller's mistake. status 0 = plane unreachable → 502.
  if (err instanceof ControlPlaneError) {
    // A 400 that names its `reason` (the plane's `search_not_counted`) keeps it: the page
    // branches on that slug, not on the sentence.
    // So does a 403 the plane's D-88 gate answers (`payment_required`), so a page can offer to add a card.
    const named = problemReasonOf(err.body);
    const reason = err.status === 400 || (err.status === 403 && named === 'payment_required') ? named : undefined;
    return problem(c, err.status >= 400 ? err.status : 502, m, reason ? { reason } : {});
  }
  // A throw that declared what it is renders from its own declaration, extensions and all.
  const declared = errorCodeOf(err);
  if (declared !== undefined && err instanceof Error) {
    const body = toProblem(err, c.req.path);
    return c.body(JSON.stringify(withRequestIdOf(body, c)), body.status as ContentfulStatusCode, {
      'content-type': PROBLEM_CONTENT_TYPE,
    });
  }
  return problem(c, err instanceof HTTPException ? err.status : 400, m);
});

// Last: a method and path no route above owns is refused like any other request here, rather than
// with Hono's text 404.
app.all('/api/*', (c) => {
  throw substratError('not_found', `no such route: ${c.req.method} ${c.req.path}`);
});

export default app;
