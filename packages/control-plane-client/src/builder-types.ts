import type { ConnectionBindingHealth, ExportBreak, PromotionNeeds, StoreClassDiff } from '@substrat-run/contracts';

/**
 * The answers a builder's tooling reads off the control plane — the fields the CLI actually
 * uses, typed and NOT parsed (#971): a field the deployed plane omits arrives as `undefined`
 * rather than as a thrown error, which is the behaviour the CLI has always had. The server's
 * own schemas live in `@substrat-run/contracts`; these are deliberately the narrower reading.
 */

/** `GET /auth/whoami` — the signed-in user and the tenants they can build for. */
export interface Whoami {
  user: { id: string; email?: string } | null;
  tenants: { id: string; slug: string; name: string }[];
}

/**
 * `POST /model-access` (#3420) — short-lived Workers AI access for `substrat dev`, issued to a
 * signed-in member of one workspace. `token` authorizes OpenAI-compatible model calls at
 * `{control-plane URL}/model-access/{tenant.id}/v1` for that workspace alone, until `expiresAt`.
 */
export interface ModelAccess {
  token: string;
  expiresAt: string;
  tenant: { id: string; slug: string };
}

export interface VersionRow {
  id: string;
  version: string;
  admission: string;
  deploymentRef?: string;
  permissionDigest?: string;
  migrationDigest?: string;
}

export interface ChannelRow {
  channel: string;
  versionId: string;
  /**
   * What prod's stable serving script actually runs (#286/#321). Differs from `versionId`
   * when an in-place serve failed: the channel was promoted but the scopes run old code.
   */
  servingVersionId?: string | null;
}

/** One scope of a tenant as the directory lists it (`GET /scopes?tenantId=`). */
export interface ScopeRow {
  parentScopeId?: string | null;
  scopeType?: string | null;
  id: string;
  slug: string;
  name: string;
  status: string;
  vertical: string | null;
  verticalVersionId: string | null;
  forkedFrom: string | null;
  /** `preview` for an environment's or a pull request's copy, which is never an install to move. */
  kind?: string | null;
  servingRef?: string | null;
  createdAt: string;
}

/** A DNS record the tenant must publish (contracts' dnsRecord). */
export interface DnsRecordRow {
  type: 'hostname' | 'txt';
  name: string;
  value: string;
  status: string | null;
}

/** One hostname binding as the control plane returns it (contracts' HostnameBinding). */
export interface HostnameRow {
  hostname: string;
  tenantId: string;
  scopeId: string;
  verticalSlug: string | null;
  surface: string;
  status: string;
  statusNote: string | null;
  canonical: boolean;
  createdAt: string;
  customHostnameId: string | null;
  validationRecords: DnsRecordRow[];
}

export interface BindHostnameBody {
  hostname: string;
  tenantId: string;
  scopeId: string;
  surface: string;
  canonical: boolean;
}

/** The installed apps a promote breaks (#1705 PR 3), as the control plane lists them to this caller. */
export interface ExportBreaks {
  affected: ExportBreak[];
  otherTenants?: number;
}

/**
 * #3721: a release that renames the entitlement its installs grant, and the tenants it would move
 * that hold only the old key: the caller's own by id, any other as a count.
 */
export interface EntitlementRename {
  dropped: string[];
  added: string[];
  affected: { tenantId: string; missing: string[] }[];
  otherTenants?: number;
}

/**
 * #3721: the scopes whose stored roles and seats refuse this version's roles, with the refusal: the
 * caller's own by id, any other tenant's as a count.
 */
export interface RoleRefusals {
  affected: { tenantId: string; scopeId: string; refusal: string }[];
  otherTenants?: number;
}

/** What promoting a version would break, read before promoting. `entitlementRename` is absent when no tenant is stranded. */
export interface PromotionImpact extends ExportBreaks {
  entitlementRename?: EntitlementRename;
  /** Why the renamed entitlement's tenants could not be read. The promote asks for the acknowledgement then too. */
  entitlementRenameUnavailable?: string;
  /** Only when asked for, and absent when no scope refuses. The promote is refused while there is one; no acknowledgement passes it. */
  roleRefusals?: RoleRefusals;
  /** Why the roles could not be judged, for some of the scopes or all. May stand beside `roleRefusals`. */
  roleRefusalsUnavailable?: string;
}

/** The migrations a version adds over a base, and what else the promote judges of the two. */
export interface VersionMigrations<M> {
  /** Null when the version carries no SQL that can be shown. Never "no migrations". */
  migrations: M | null;
  /** The Durable Object classes added or removed. Absent without a base, or from a control plane that does not report them. */
  classes?: StoreClassDiff;
  /** The digest acknowledgements the promote will ask for. Absent as `classes` is. */
  needs?: PromotionNeeds;
  review?: PromoteReviewBinding;
}

/**
 * One store the promote minted for an already-installed tenant (#825) — a store declared
 * by THIS version that the tenant, having been created before the declaration existed,
 * did not have.
 */
export interface MintedStore {
  tenantId: string;
  binding: string;
  kind: 'relational' | 'blob';
}

export interface PromoteAcknowledge {
  permissionChange?: boolean;
  migrationChange?: boolean;
  exportBreak?: boolean;
  /** #3721: move installs whose tenant holds only an entitlement key this release renames. */
  entitlementChange?: boolean;
  /** K-79: release a version that changes the database without the safety copy taken before it. */
  withoutCopy?: boolean;
  /** K-79: the installs a refused promote named as getting no safety copy; taken from a person's sign-in only. */
  copySkipped?: string[];
  /** K-79: the counts a refused promote named of installs that get no copy at all; taken from a person's sign-in only. */
  noCopy?: { installs: number; teams: number };
  /**
   * #2333: the review these acknowledgements answer, as the migrations read returned it beside the
   * diff that was shown (`getVersionMigrations` → `review`). The control plane refuses one that no
   * longer holds, and a permission or migration acknowledgement without one.
   */
  review?: PromoteReviewBinding;
}

/** What a promote review is bound to (#2333): the base it was read against, and the host's digest of it. */
export interface PromoteReviewBinding {
  base: string | null;
  digest: string;
}

/** An install a promote left where it was, and why. `overtaken`: a later promote or a bind reached it first.
 *  `intact`: its move stopped, and it is served as it was. */
export interface InstallNotMoved {
  scopeId: string;
  reason: string;
  overtaken?: boolean;
  intact?: boolean;
}

export interface PromoteResult {
  channel: string;
  versionId: string;
  /** Present only when this promote minted stores, or tried and could not. `minted` names
   *  only tenants the caller may see; `otherTenants` counts the rest of the fleet the sweep
   *  also covered. */
  storeBackfill?: { minted: MintedStore[]; otherTenants?: number; error?: string };
  /**
   * K-63: present when this version takes its people from a master and the promote bound an install
   * to it, or found one it may not bind. `bound`: the tenant's one live install of the master, bound
   * (or a held binding recorded) as the install step would have. A control plane from before the
   * refusal lost its switch answered `dryRun: true` and `wouldBind` in place of `bound` where its
   * `PEOPLE_BINDING_BACKFILL` was not on. `choiceNeeded`: installs whose tenant must choose the master
   * on the app's peers panel (several installs, none, or the bound one gone), whose calls to it the
   * platform refuses until then. Narrowed as `storeBackfill` is.
   */
  peopleBindings?: {
    bound?: { tenantId: string; scopeId: string; master: string; targetScopeId: string }[];
    dryRun?: true;
    wouldBind?: { tenantId: string; scopeId: string; master: string; targetScopeId: string }[];
    choiceNeeded: { tenantId: string; scopeId: string; master: string; reason: string }[];
    /** Installs whose binding could not be read or written; `master` is absent where the walk threw before reading it. */
    failed?: { tenantId: string; scopeId: string; master?: string; reason: string }[];
    /** Installs after a throw that stopped the walk: nothing was read or written for them. Promote again to retry. */
    notTried?: { tenantId: string; scopeId: string }[];
    otherTenants?: number;
    error?: string;
  };
  /** Present when an acknowledged export break reached installed apps (#1705 PR 3). */
  exportBreaks?: ExportBreaks;
  /**
   * K-79: the copies taken of the installs this version migrates, before it was served. A `backup` is
   * restored by its `capturedAt`; a `snapshot` is a fork in the install's own deployment. `leftOut` names
   * the app's own indexes and triggers a restore of that backup does not put back. Views are never in it: a copy
   * carries them, and a restore puts them back.
   */
  safetyCopies?: (
    | { kind: 'backup'; scopeId: string; capturedAt: string; expiresAt: string; leftOut?: string[] | 'not known' }
    | { kind: 'snapshot'; scopeId: string; snapshotScopeId: string; expiresAt: string }
  )[];
  /**
   * K-79: the installs this version migrates that were NOT copied, each with why: the script an install
   * runs on serves a copy marked as carried away, which holds none of its data, so there was nothing to
   * copy. The promote that serves its data again is the one that meets this, so it does not stop. The
   * migration then runs on that install without a copy.
   */
  safetyCopiesSkipped?: { scopeId: string; reason: string }[];
  /** K-79: how many installs, in how many teams, the promote migrated with no copy at all. */
  noCopyTaken?: { installs: number; teams: number };
  /** K-79: how many of a private app's installs in how many other teams were copied before it was served. */
  otherTeamsCopied?: { installs: number; teams: number };
  /**
   * K-79: the suspended and archived installs whose data this version changes and which the release did not
   * copy: the owning team's own by status, and those of other teams as one number. Each is copied before it is
   * made active again; an app built before adapter-cloudflare 0.308.0 may migrate one sooner.
   */
  heldInstalls?: { suspended: number; archived: number; otherTeams: number };
  /**
   * The installs of a private app this promote did NOT move onto the new version, each with why: the
   * script an install runs on serves a copy marked as carried away, which holds none of its data, so
   * there was nothing to move; or the app at one end was built before a copy could carry a value the
   * install holds. The version is served and every other install moved; the install stays
   * on the version it had. `overtaken`: a later promote or a bind reached the install first, and it
   * was left to that change instead. `intact`: its move stopped for a reason of its own (it was written
   * to all the while, or took too long), so it is served as it was, with its data in place.
   */
  installsNotMoved?: InstallNotMoved[];
  /** The installs it moved between deployments of which one could not be held still for it. */
  installsMovedUnheld?: InstallMovedUnheld[];
  /** What the release changed for the installs already here that a person should know of: where they keep sign-in. */
  warnings?: string[];
  /**
   * K-65 (#3539): present when the promote released the version into an earlier major, on that
   * major's own script. `channel` and `versionId` are then prod's as they stand, untouched.
   */
  earlierMajor?: { major: number; versionId: string };
}

export interface DumpTable {
  name: string;
  ddl: string;
  columns: string[];
  rows: unknown[][];
  /** #2820: the table's own indexes and triggers; absent from a dump that predates them. */
  objects?: { type: string; name: string; ddl: string }[];
  /** The kinds of object the export looked for (`['index', 'trigger', 'view']`); absent from one that did not say it looked for views. */
  objectKinds?: string[];
}

/** `GET …/scopes/:id/export` — a scope's data as the control plane released it. */
/** One scope store inside a pull or a restore (#2211). Opaque tables, not sealed. */
export interface StoreDump {
  binding: string;
  driver: string;
  tables: DumpTable[];
}

export interface PulledDump {
  tenantId: string;
  scopeId: string;
  capturedAt: string;
  masked: boolean;
  tables: DumpTable[];
  /** Absent on a pull from before scope stores. A masked pull sends an empty list. */
  stores?: StoreDump[];
}

export interface RestoreBody {
  tenantId: string;
  scopeId: string;
  capturedAt: string;
  tables: DumpTable[];
  /** Absent means the restore does not touch scope stores. */
  stores?: StoreDump[];
  /** A person's word to load a dump that does not say which indexes, triggers and views it had; the admin row records the reason. */
  acceptSchemaLoss?: { reason: string };
  /** Platform staff's word to load the cells the dump has no value for as NULL; the admin row records the reason and the columns. */
  acceptEmptyCells?: { reason: string };
  /** A dump file's own word on whether it is masked, sent as the file has it. */
  masked?: unknown;
}

export interface ScopeRecord {
  slug: string;
  name: string;
  status: string;
  vertical: string | null;
  verticalVersionId: string | null;
  servingRef?: string | null;
  schemaVersion: string;
  createdAt: string;
}

export interface ScopeHealthRecord {
  roleCount: number | null;
  roleProjectionEmpty: boolean;
  missingStores?: { binding: string; kind: string }[];
  /** #3721: the keys projected into the scope, which its gate reads, and whether that gate is
   *  strict. Absent when the scope holds no projection or the plane predates the field. */
  entitlements?: { enforced: boolean; projected: string[] };
}

/**
 * How far one scope has migrated, measured when asked, as `GET …/scopes/:id/migration-status`
 * answers it: the app's own migration journal against the list stored for the version the scope
 * runs. Nothing is stored.
 *
 * `missing` are the list's entries the journal does not record, in the order they run. A scope
 * migrates on its next use, so a missing entry is not by itself a failure, and a full journal does
 * not say the scope is healthy. The answer carries no error text.
 */
export type ScopeMigrationStatus =
  | {
      known: true;
      versionId: string;
      /** The version's label, or null when the registry no longer has it. */
      version: string | null;
      applied: number;
      total: number;
      missing: { moduleId: string; version: string }[];
    }
  | { known: false; reason: ScopeMigrationUnknownReason };

/**
 * Why a scope's migrations cannot be told:
 * - `no-deployment` — no running app resolves for the scope.
 * - `version-unnamed` — the platform cannot name the version the app that answers runs.
 * - `no-migration-list` — the version stores no list: pushed before lists were stored, or its
 *   migrations exceeded what a push carries.
 * - `app-no-answer` — the app did not answer in time.
 * - `app-refused` — the app answered with an error, for one because it does not hold the scope.
 */
export type ScopeMigrationUnknownReason =
  | 'no-deployment'
  | 'version-unnamed'
  | 'no-migration-list'
  | 'app-no-answer'
  | 'app-refused';

/** One sentence for each reason, so the CLI and the console say the same thing. */
export const SCOPE_MIGRATION_UNKNOWN_REASONS: Record<ScopeMigrationUnknownReason, string> = {
  'no-deployment': 'no running app resolves for this scope',
  'version-unnamed': 'the platform cannot name the version the app runs',
  'no-migration-list': 'this version stores no migration list: an old push, or too many migrations for one push',
  'app-no-answer': 'the app did not answer in time',
  'app-refused': 'the app answered with an error, or with no readable journal',
};

/** What a move's refusal may ask the caller to acknowledge (#1756). */
export interface ExportBreakAck {
  acknowledge?: { exportBreak: true };
}

export interface BindScopeVersionBody extends ExportBreakAck {
  versionId: string;
  snapshot?: true | undefined;
}

export interface RebindScopeBody {
  vertical: string;
  ackMigrations?: true | undefined;
  abandonData?: true | undefined;
  /**
   * Durable Object classes whose data is left behind on purpose, by name: ones the script the scope runs on was given
   * by an earlier version and the running version no longer declares. The rebind is refused while one is not named here.
   */
  leaveClasses?: string[];
  /**
   * #2347: `review` names the rebind review `ackMigrations` answers, exactly as the
   * rebind-review read returned it beside the diff that was shown. The control plane refuses one
   * whose base or stored rows moved since (`rebind_review_stale`), and an `ackMigrations` sent
   * with none where the two lineages' migration digests differ (`rebind_review_unbound`).
   */
  acknowledge?: { exportBreak?: true; review?: PromoteReviewBinding };
}

/** #2347: one side of a rebind review: a lineage and the version on it. */
export interface RebindReviewSide {
  vertical: string;
  versionId: string;
}

/**
 * #2347: what a rebind would apply — the target lineage's serving version over the version the
 * scope is bound to (`base`, null when it is bound to none) — and the binding to acknowledge it with.
 */
export interface RebindReview<M> {
  base: RebindReviewSide | null;
  target: RebindReviewSide;
  /** The two lineages carry the same migration digest, so the rebind needs no acknowledgement. */
  digestsMatch: boolean;
  /** Null for a target version whose migrations cannot be shown, or when they are withheld. */
  migrations: M | null;
  /**
   * The SQL is shown only to an owner of both verticals (staff included): any other caller gets
   * `migrations: null` with this set, and still the digests-differ fact and the binding.
   */
  migrationsWithheld: boolean;
  /** The Durable Object classes the target declares over the base's. Null when withheld. */
  classes?: StoreClassDiff | null;
  /**
   * What the scope keeps outside its own store that a move onto another app does not take along, by name: its
   * attached files, the tenant's databases, and a database the app binds by id where the other app does not. The
   * rebind is refused while there is any. Absent from an older plane.
   */
  storesNotMoved?: string[];
  review: PromoteReviewBinding;
}

/**
 * What a scope's move went on without: the ends that were read and not held still, each in a deployment that
 * predates the hold a move puts on its stores, and the classes it left.
 */
export interface MoveUnheldEnds {
  /** The deployment the scope left: it was read right before the route changed. */
  sourceNotSealed?: true;
  /** The deployment the scope went to: likewise. */
  targetNotHeld?: true;
  /** No answer said that the scope's parent and children were looked at in the step that changed its route. */
  familyNotJudged?: true;
  /**
   * Durable Object classes an earlier version of the app gave the script the scope left, which the version it ran no
   * longer declares: what they hold stays on that script. `classes` is null where no record says which there are.
   * The names are for staff and the app's publisher. Anyone else is told `withheld`: that something the app keeps of
   * its own stayed behind, or may have.
   */
  classesLeft?: { vertical: string; script: string; classes: string[] | null } | { withheld: true };
}

/** One install of several that moved so. */
export interface InstallMovedUnheld extends MoveUnheldEnds {
  scopeId: string;
}

export interface AdoptServingResult extends MoveUnheldEnds {
  servingRef?: string;
  alreadyAdopted?: boolean;
  tables?: number;
}

export interface AdoptVerticalResult {
  adopted?: string[];
  alreadyAdopted?: string[];
  installsMovedUnheld?: InstallMovedUnheld[];
}

export interface RebindVerticalResult extends MoveUnheldEnds {
  servingRef?: string;
  versionId?: string;
  alreadyBound?: boolean;
  tables?: number;
  dataAbandoned?: boolean;
  /** Settings that did not go along to the other app, by name: set them again there. */
  settingsLeftOut?: string[];
}

export interface ProvisionScopeResult {
  /** The owner the vertical re-seated; `null` when it keeps no owner of record (#2263), so the
   *  reconcile seated what its version declares and repaired no lockout. */
  owner?: string | null;
  storeError?: string;
}

export interface BoundScopeVersion extends MoveUnheldEnds {
  verticalVersionId: string | null;
  vertical: string | null;
  servingRef?: string | null;
  /** Where the bind moved a preview's or a fork's data to another script: what its version keeps beside that data, which stayed. */
  leftBehind?: string;
}

export interface ListingRecord {
  slug: string;
  listed: boolean;
}

/** A stored store-driver release (#2300): its bytes are named by their sha256. */
export interface StoreDriverReleaseView {
  driver: string;
  sha256: string;
  sourceCommit: string;
  uploadedBy: string;
  uploadedAt: string;
}

/** D-65 approval review and durable facts. */
export interface StoreDriverIsolationReview {
  separateScriptPerTenant: { met: boolean; evidence: string };
  noOutboundAccess: { met: boolean; evidence: string };
  envelopeVerifiedOutsideDriver: { met: boolean; evidence: string };
  envelopeChecked: { checked: true; evidence: string };
  reservedOperationsChecked: { checked: true; evidence: string };
  noModuleStateChecked: { checked: true; evidence: string };
}

export interface StoreDriverApprovalBody {
  reason: string;
  sourceReferences: { repository: string; commit: string }[];
  isolationReview: StoreDriverIsolationReview;
  schema: number;
  /** The level-0 foundation version the release brings (#3175); left out by a driver with none. */
  foundation?: number;
  className: string;
  operations: string[];
}

export interface StoreDriverApprovalView {
  approvalId: string;
  driver: string;
  sha256: string;
  sourceCommit: string;
  approvedBy: string;
  approvedAt: string;
  reason: string;
  sourceReferences: { repository: string; commit: string }[];
  isolationReview: StoreDriverIsolationReview;
  schema: number;
  /**
   * Null for a driver with no foundation, and on an approval written before the field existed;
   * absent from an older control plane's answer (#3175).
   */
  foundation?: number | null;
  className: string;
  operations: string[];
  revokedBy: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  revokedEmergency: boolean | null;
}

/** Approval response also shows the schema and foundation of the current good release. */
export interface StoreDriverApprovalResultView {
  approval: StoreDriverApprovalView;
  currentSchema: number | null;
  /**
   * Null when there is no current release, it states no foundation, or an older control plane
   * answered without the field (#3175).
   */
  currentFoundation?: number | null;
}

export interface StoreDriverRevokeResultView {
  approval: StoreDriverApprovalView;
  complete: boolean;
  remaining: number;
}

/** One attempt to move every script of a driver to a release. */
export interface StoreDriverRolloutView {
  driver: string;
  seq: number;
  sha256: string;
  action: 'rollout' | 'rollback';
  fromSha256: string | null;
  previousGoodSha256: string | null;
  state: 'rolling' | 'good' | 'failed' | 'diverged' | 'paused';
  actor: string;
  startedAt: string;
  endedAt: string | null;
  detail: string | null;
}

export interface StoreDriverView {
  driver: string;
  pins: { sha256: string; sourceCommit: string; schema: number; foundation?: number | null }[];
  /** Present on approval-aware status responses. */
  approvals?: StoreDriverApprovalView[];
  current: { sha256: string; seq: number; previousGoodSha256: string | null } | null;
  rollouts: StoreDriverRolloutView[];
  /** Where a rollback goes now: the server decides, a client never derives it. */
  rollbackTarget: string | null;
  /** A rollback that stopped part way, until it ends good. Unless it targets the current release, no rollout begins meanwhile. */
  unfinishedRollback: string | null;
  /**
   * The platform's rebuild of every script of the driver (#2309), when this control plane rebuilds
   * them. `current`: every script is built from what the platform builds from now (its key lists,
   * entry and verifier). Until it is, `pending` names the scripts that may not be (`-canary` is the
   * driver's canary script), an upper bound.
   */
  rebuild?: StoreDriverRebuildView;
  /**
   * Where the first-rollout attestation gate stands for the driver's next rollout (approval RFC §5
   * step 5), judged as the gate judges it; absent from a control plane that predates it. `enforced`:
   * whether this control plane refuses on it, which every control plane does since the gate stopped
   * being a switch; only an older one answers false. `judged` is false when the newest good rollout was
   * moved under the registration this control plane holds; otherwise `reason` says why, and a judged
   * rollout waits for an `attestation` (`store-driver rebuild --deploy-finished`).
   */
  deployAttestation?: StoreDriverDeployAttestationView;
}

export interface StoreDriverDeployAttestationView {
  enforced: boolean;
  registrationDigest: string;
  judged: boolean;
  reason: 'first' | 'basisChanged' | 'notFound' | null;
  attestation: { actor: string; at: string; registrationDigest: string } | null;
}

/** A failure of the fleet rebuild: the vertical (or `-canary`) and why. */
export interface StoreDriverRebuildFailureView {
  vertical: string;
  detail: string;
}

export interface StoreDriverRebuildView {
  /** What the platform builds every script from now. */
  fingerprint: string;
  current: boolean;
  pending: string[];
  /**
   * Set when the walk is done but finished within an hour of its fingerprint appearing, while the
   * deploy may still have been rolling out: when it is walked again. Not current until then.
   */
  settling?: string;
  /** When the scheduled pass walks a done rebuild again (after the settle window, then daily). */
  nextWalk?: string;
  /** A walk is re-checking a fleet already proved current at these lists; `current` meanwhile. */
  reverifying?: boolean;
  /** The walk's row: absent before its first pass. Its fingerprint may be an older one. */
  walk: {
    fingerprint: string;
    fingerprintSince: string;
    cursor: string | null;
    failures: StoreDriverRebuildFailureView[];
    state: 'running' | 'done';
    startedAt: string;
    /** The person who attested, when this walk began, that no control-plane deploy was rolling out. */
    attestedBy: string | null;
    /** When a walk at these lists last proved every script current. */
    verifiedAt: string | null;
    updatedAt: string;
    finishedAt: string | null;
  } | null;
}

/** One pass of the fleet rebuild over one driver, as a staff request ran it. */
export interface StoreDriverRebuildPassView {
  driver: string;
  outcome: 'current' | 'busy' | 'held' | 'paused' | 'done' | 'failing' | 'error';
  walked: string[];
  uploaded: string[];
  error?: string;
}

export interface StoreDriverRolloutResultView {
  rollout: StoreDriverRolloutView;
  /** The verticals this request moved. */
  moved: string[];
  /** False when verticals remain: post the same rollout again. */
  complete: boolean;
  /** The verticals not walked yet; 0 once complete. */
  remaining: number;
}

/** A poll connector's landing target. Binding never grants new authority. */
export interface ConnectionScopeBindingInput {
  operation: string;
  permission: string;
  organizationId?: number | null;
  currency?: string;
  window?: { fromYear: number; toYear: number } | null;
  horizonYears?: number;
  /**
   * microsoft365 (#2101): the channel folder's drive path, relative to the site's default
   * document library (`General`, not the channel's display name). Required for that provider.
   */
  folder?: string;
}
/**
 * The `reason` of the `conflict` a scope binding write answers for a connection whose provider holds no
 * scope bindings (mail, e-signing): there is nothing to bind. Its read answers an empty list.
 */
export const NO_SCOPE_BINDINGS_REASON = 'no_scope_bindings';
export interface ConnectionScopeBinding extends ConnectionScopeBindingInput {
  /** Read from the target scope's live projection; omitted when inspection fails. */
  permissionHeld?: boolean;
  /** A failure to inspect this target, preserving the stored binding in list responses. */
  permissionInspectionError?: string;
  auditWarning?: string;
  tenantId: string;
  scopeId: string;
  vertical: string;
  boundAt: string;
  /** How this binding fares, from a connector that keeps it per binding (#3241); absent otherwise. */
  health?: ConnectionBindingHealth;
}
