import {
  ADMISSIBLE_BINDING_TYPES,
  permissionDigestOf,
  UNHELD_MIGRATION_DIGEST_PREFIX,
  assertDeclaredScopeStores,
  PLATFORM_BINDING_PREFIX,
  PLATFORM_HOST_MODULE,
  scopeStoreScriptName,
  RELAY_IMPORTS_BINDING,
  relayImportsText,
  SERVED_OUTBOUND_BINDING,
  servedOutboundText,
  STORE_DRIVERS,
  storeNamesOfBindings,
  substratError,
  SCOPE_SUPERVISED_BINDING,
  SUPERVISED_SCOPE_CLASS,
  verticalScriptStem,
  type ScopeStoreNeed,
  type StoreDriverRegistration,
} from '@substrat-run/contracts';
import { CONNECT_STATE_KEY_NAME } from './connect-state.js';
import type { AssetRouting, DeclaredBinding, DeclaredMigration, DeployManifest, StoredDeployManifest } from '@substrat-run/contracts';
import {
  MIGRATIONS_DIGEST_BINDING,
  SCOPE_WORK_KIND_BINDING,
  SCOPE_WORK_VERTICAL_BINDING,
  migrationSetDigest,
  type ScopeWorkScriptKind,
} from '@substrat-run/kernel';

/**
 * The deploy seam (self-serve-deploy.md). A `substrat push` uploads a *built* worker
 * bundle; this layer forwards it to the platform's runtime (a Workers-for-Platforms
 * dispatch namespace) and records a **pending** version. The push is not a deploy —
 * admission still gates serving.
 *
 * Two rules live here, and they are the reason an untrusted bundle can be accepted at
 * all:
 *
 * 1. **The platform holds the Cloudflare credential, never the builder** (D-34). The
 *    upload itself is `DeployVerticalFn`, injected by the host (the Worker holds the
 *    WfP-scoped token) so this package stays host-agnostic and unit-testable.
 * 2. **The sandbox contract** (self-serve-deploy.md §4): a vertical may declare only its
 *    OWN resources, from a positive allowlist (`ADMISSIBLE_BINDING_TYPES`) — its DO
 *    classes and own data stores, never the platform's `CONTROL_PLANE` binding,
 *    cross-script reach, a service binding, or any type the allowlist doesn't name.
 *    `assertSandboxContract` refuses an upload that declares more, *before* it reaches
 *    the namespace. That structural refusal — not inspecting minified code — is the
 *    primary defence.
 */

// The manifest schema itself lives in @substrat-run/contracts (deploy.ts there) so the
// CLI validates the exact shape this server parses — re-exported here so hosts keep
// importing it from the transport package.
export { deployManifest, delegationsOf, pushedConnectorProblems, pushedDependencyProblems, pushedDelegationProblems, pushedLandingProblems, pushedOfferProblems, pushedModuleRegistryProblems, pushedOwnerGrantProblems, pushedPermissionRegistry, pushedScopeTypeProblems, storedDeployManifest } from '@substrat-run/contracts';
export type { DeclaredBinding, DeployManifest } from '@substrat-run/contracts';

/** D-89: the model is outside the permission digest. Each widening must also reach the checkpoint. */
export function pushedUseProblems({ model, registry }: Pick<StoredDeployManifest, 'model' | 'registry'>): string[] {
  const problems: string[] = [];
  for (const [contract, use] of Object.entries(model?.uses ?? {})) {
    if (!use.as && !use.personalData) continue;
    const covered = registry?.uses?.some((row) => row.contract === contract &&
      (!use.as || row.as === use.as) && (!use.personalData || row.personalData));
    if (!covered) problems.push(`'${contract}' widens access beyond the registry. Declare it with usesDeclaredBy in the module manifest`);
  }
  return problems;
}

/**
 * One static file on its way to the runtime's asset store (#340). `content` is present on a
 * PUSH (the builder just uploaded the bytes) and absent on a RE-serve — a promote re-uploads
 * a version from its archive script (#286) and has only the retained manifest, which is
 * enough whenever the runtime still holds the content-addressed bytes. An uploader that
 * finds it needs bytes it was not given must say so; it must never quietly serve a version
 * with some of its assets missing.
 */
export interface AssetUpload {
  path: string;
  hash: string;
  /** Byte length — part of the upload-session manifest, so it must be known even when the
   *  bytes themselves are not (a re-serve reads it back from the retained manifest). */
  size: number;
  contentType: string;
  content?: Uint8Array;
}

/** A built vertical, ready to upload. `modules` are the bundled ESM parts. */
export interface VerticalBundle {
  entry: string;
  compatibilityDate: string;
  /** Runtime compat flags (e.g. `nodejs_compat`). Without these a script that imports
   *  `node:*` cannot start, and the upload is rejected — so they must travel. */
  compatibilityFlags: string[];
  modules: { name: string; content: Uint8Array; contentType: string }[];
  /** DO classes to migrate as SQLite (`new_sqlite_classes`). */
  doClasses: string[];
  bindings: DeclaredBinding[];
  /** The version DECLARED `substrat.usesModels` (#1054): bind the platform's model runtime
   *  as `env.AI`. Travels with the version, so who holds the capability is a property of
   *  the code that shipped rather than of the fleet's config. */
  usesModels?: boolean;
  /** The head sampling rate (0–1) this upload declares for Workers traces (#3358), or undefined for
   *  no `traces` block. Decided per upload from the app's own setting and the environment's default
   *  (`effectiveTraceSampling`), because Cloudflare samples per script: a serving script and each
   *  version's preview script can differ, and no setting can follow a tenant. */
  traceSampling?: number;
  /** Carry the platform's scope sweeper (#1902) — the decision the push made and the
   *  version records (`platformSweeper`), never re-made by an upload. */
  supplySweeper?: boolean;
  /** Carry the platform's delivery broker (K-74, A5) — the push's recorded decision (`platformBroker`). */
  supplyBroker?: boolean;
  /**
   * The version's declared `substrat.calls` (#1706), from its validated manifest: the props of the
   * broker relay's binding (#3491), which hold a request it relays to them. Absent is none.
   */
  calls?: readonly string[];
  /**
   * Carry the platform's pass box (D-85, #3752): `platformPassesDecision` read from the bundle, or kept
   * on a serving script that already has the class. The uploader then declares the box's container
   * and makes sure its container application exists.
   */
  supplyPasses?: boolean;
  /**
   * Track B: the script has run `SupervisedScopeDO` and this version does not declare it. The platform entry
   * exports a class of that name that refuses every call (`KEPT_SUPERVISOR_SOURCE`), so the update never
   * leaves a live class unexported, which Cloudflare refuses (10064). Apart from `doClasses`, which stay what
   * the version declares: the facet guards and the migration read those.
   */
  keepSupervisorClass?: true;
  /** The same for the sweeper's class (`SweeperDO`), on a script that has run one: its alarm does nothing there. */
  keepSweeperClass?: true;
  /**
   * Carry a supervised scope's facet (#3466): `platformScopeFacetDecision` read from the bundle. The
   * platform entry hands the facet's Text module to the supervisor, and the upload binds the Worker
   * Loader it is loaded through.
   */
  supplyScopeFacet?: boolean;
  /**
   * Track B: `bindings` are the end form's (`endFormBindings`), so `SCOPE` names the supervisor class. Set by
   * the control plane's one upload function alone, after it judged every scope on the script; the uploader
   * refuses that binding without it.
   */
  supervisorAsScope?: true;
  /**
   * Carry a supervised broker's facet (#3466, scope-facets.md §8): `platformBrokerFacetDecision` read
   * from the bundle. The platform entry hands the facet's Text module to the broker's supervisor, which
   * the supplied broker class forwards to; the scope facet's loader is the one it loads through.
   */
  supplyBrokerFacet?: boolean;
  /**
   * Carry an app's routes facet (25d A, scope-facets.md §9): `platformRoutesFacetDecision` read from the
   * bundle. The platform's routes module stands in front of the app's entry and hands each routed request
   * to the routes facet, loaded through the scope facet's Worker Loader.
   */
  supplyRoutesFacet?: boolean;
  /** The version REGISTRY id this bundle deploys (#1242) — injected as the
   *  `SUBSTRAT_VERSION_ID` plain-text binding so the running scope host can stamp the
   *  signals `version` dimension (#1231) on the records it writes. Optional: a caller
   *  that knows no version (a test fake) still deploys, and the script stamps NULL. */
  versionId?: string;
  /**
   * Q10 (#3374 decision (c)): values minted for this script alone, uploaded in place of the two shared
   * legacy credentials the uploader injects into every script (`legacyCredentialNames`). Only the staff
   * re-wrap sets them, and the upload's capability record keeps their digests, never them.
   */
  ownLegacyValues?: { readonly router: string; readonly platform: string };
  /** Static files served from the edge, with the routing config that decides how paths
   *  resolve against them (#340). Absent ⇒ the script serves no static assets.
   *  `recoverContent` is the re-serve's escape hatch (#578): the runtime's asset store
   *  dedupes PER SCRIPT, so a byteless upload targeting a different script than the push
   *  uploaded to must be able to fetch the missing bytes back on demand. */
  assets?: AssetRouting & { files: AssetUpload[]; recoverContent?: RecoverAssetContentFn };
}

/**
 * Recover one asset's bytes when the target script's store reports its hash missing and
 * the upload carries none (#578). Returns undefined when the bytes cannot be produced —
 * the uploader then refuses rather than deploying a half-broken asset set. The caller
 * verifies the recovered bytes against the manifest's content-address before uploading
 * under it (D-44: what is trusted is the bytes; what is verified is the key).
 */
export type RecoverAssetContentFn = (
  asset: Pick<AssetUpload, 'path' | 'hash'>,
) => Promise<Uint8Array | undefined>;

/**
 * How an upload treats an ALREADY-EXISTING script of the same name (#286). Absent ⇒
 * the script is new: full DO-class migrations (`new_tag: v1`), no binding inheritance.
 * Present ⇒ an in-place update of the stable serving script: existing secret bindings
 * are kept (`keep_bindings` — a hand-put secret survives every deploy), and DO-class
 * migrations are sent only as the DELTA against what the script already declares,
 * under a bumped tag — re-declaring a live class as new is an upload error.
 */
export interface InPlaceUpload {
  /** DO classes the serving script already has (directory-recorded, not CF-queried). */
  priorDoClasses: string[];
  /** The serving script's current migration tag (`v1`, `v2`, …). */
  priorMigrationTag: string;
}

/**
 * Upload a built bundle to the platform runtime under `deploymentRef`. Injected by the
 * host so the transport package never imports a Cloudflare SDK and tests use a fake.
 * An implementation uploads `withPlatformEntry(bundle)`, as `createWfpUploader` does: the
 * capability record (RFC wire-signing §7) says a bundle verifies exactly when the entry's own
 * skip rules would wrap it, so an uploader that left the entry off would be recorded wrongly.
 */
export type DeployVerticalFn = (
  deploymentRef: string,
  bundle: VerticalBundle,
  inPlace?: InPlaceUpload,
) => Promise<void>;

/**
 * A failed upload that carries the UPSTREAM runtime's HTTP status, so the deploy handler
 * can distinguish a bad-bundle rejection (a 4xx — the builder's own script is at fault,
 * well-formed HTTP but refused) from a platform failure (a 5xx). Part of the seam
 * contract, not the CF transport: a `DeployVerticalFn` throwing this lets the handler
 * answer honestly instead of collapsing every upload failure to a 502 that reads as a
 * gateway outage (#307). Any other throw has no upstream status and stays a 502.
 */
export class DeployUploadError extends Error {
  constructor(
    readonly upstreamStatus: number,
    message: string,
    /** The runtime refused the script because it takes too long to start (`saysStartupTooSlow`). */
    readonly startupTooSlow = false,
  ) {
    super(message);
    this.name = 'DeployUploadError';
  }
}

/** The upstream runtime status a `DeployVerticalFn` upload failed with, or undefined for any other throw. */
export function upstreamStatusOf(e: unknown): number | undefined {
  return e instanceof DeployUploadError ? e.upstreamStatus : undefined;
}

/**
 * Download the module contents of a script already in the namespace — what promote and
 * backout re-upload from (the archive script is the platform's bundle store; nothing
 * else retains the built bytes). Host-injected like `DeployVerticalFn`.
 */
export type FetchVerticalModulesFn = (
  deploymentRef: string,
) => Promise<VerticalBundle['modules']>;

/**
 * Delete one script from the namespace, with every Durable Object class it defines and their
 * storage (D-83, #3530). Host-injected like `DeployVerticalFn`. `deleted: false` when the namespace
 * holds no such script, so a retry after a delete that landed answers the same. The caller is the
 * guard: this deletes whatever it is named, so it is reached only through
 * `environmentScriptDeleteRefusal` (an environment's script), `archiveScriptDeleteRefusal` (a version's
 * archive script, by the retention) and a push whose upload no version records (`dropUnrecordedUpload`).
 */
export type DeleteVerticalScriptFn = (scriptName: string) => Promise<{ deleted: boolean }>;

/**
 * Download one static file's bytes back from a script already in the namespace — the
 * asset twin of {@link FetchVerticalModulesFn} (#578). The archive script is the bundle
 * store for assets exactly as it is for modules: the push uploaded the bytes to it, and
 * a serve onto the STABLE script cannot ride dedupe (the asset store dedupes per script,
 * not namespace-wide), so the serve reads them back from here. Host-injected like
 * `DeployVerticalFn`; undefined when the bytes cannot be produced.
 */
export type FetchVerticalAssetFn = (
  deploymentRef: string,
  asset: Pick<AssetUpload, 'path' | 'hash'>,
) => Promise<Uint8Array | undefined>;

/**
 * A refused binding type the builder is most likely to reach for, paired with the reason
 * it is not admissible — so the rejection teaches rather than just says "no". Anything not
 * in `ADMISSIBLE_BINDING_TYPES` and not named here still refuses, with the generic reason.
 */
const NAMED_REFUSALS: Record<string, string> = {
  service:
    'an app is one serving script; it reaches the platform through the router (K-27), never a service binding',
  dispatch_namespace:
    "the platform's Workers-for-Platforms dispatch fabric is never an app's to bind",
};

/**
 * The script a kind is uploaded as, for one vertical (#2210). Defined in contracts beside the
 * vertical script names it must never collide with (L20).
 */
export { scopeStoreScriptName };

/** One store script to upload. The serving script is not given the namespace or the key. */
export interface ScopeStoreUploadPlan {
  readonly scripts: readonly {
    /** Which release a script runs, and the class it loads, are its approval's, not the plan's (D-65). */
    readonly driver: string;
    readonly vertical: string;
    readonly scriptName: string;
  }[];
  /** Empty (L1). A vertical reaches a store through the platform, not a binding of its own. */
  readonly bindings: readonly [];
}

/**
 * Which store scripts a vertical's stores need (#2210). One script per (driver, vertical), shared
 * by every binding of that driver, named by {@link scopeStoreScriptName}, which carries no release:
 * a new release of the driver is uploaded into the same name. A driver that is not in `drivers` is
 * refused. The default registry is {@link STORE_DRIVERS}. The upload itself is `createScopeStoreEnsurer`.
 */
export function scopeStoreUploadPlan(input: {
  readonly vertical: string;
  readonly stores: readonly ScopeStoreNeed[];
  readonly drivers?: readonly StoreDriverRegistration[];
}): ScopeStoreUploadPlan {
  const drivers = input.drivers ?? STORE_DRIVERS;
  const scripts: ScopeStoreUploadPlan['scripts'][number][] = [];
  const seen = new Set<string>();
  for (const store of input.stores) {
    const driver = drivers.find((candidate) => candidate.driver === store.driver);
    if (!driver) {
      throw substratError(
        'forbidden',
        `deploy refused: scope store '${store.binding}' declares driver '${store.driver}', which is not registered. ` +
          `A store driver is platform code, registered in this repo.`,
      );
    }
    if (seen.has(driver.driver)) continue;
    seen.add(driver.driver);
    scripts.push({
      driver: driver.driver,
      vertical: input.vertical,
      scriptName: scopeStoreScriptName(input.vertical, driver.driver),
    });
  }
  return { scripts, bindings: [] };
}

/**
 * The bindings a vertical's upload carries (#2210), the per-version push and the serving upload
 * alike: the version's own declared bindings, then the platform's (the serving upload's
 * ledger-derived stores; none on a push). A declared scope store adds none (RFC scope-stores §10.2, L1):
 * its driver is still checked against `drivers`, so a version whose driver is not registered is
 * refused here as at push.
 */
export function verticalUploadBindings<B>(input: {
  readonly vertical: string;
  readonly manifest: { readonly bindings: readonly DeclaredBinding[]; readonly scopeStores: readonly ScopeStoreNeed[] };
  readonly platformBindings: readonly B[];
  readonly drivers?: readonly StoreDriverRegistration[];
}): (DeclaredBinding | B)[] {
  const plan = scopeStoreUploadPlan({ vertical: input.vertical, stores: input.manifest.scopeStores, drivers: input.drivers });
  return [...input.manifest.bindings, ...input.platformBindings, ...plan.bindings];
}

/**
 * The permission digest a publish stores: the one its registry gives, whatever was sent beside it. A
 * version that carries no registry gets a value no other version has, as one without its migrations
 * does, so a promote to or over it always asks.
 */
export async function storedPermissionDigest(versionId: string, registry: unknown): Promise<string> {
  return registry == null ? `${UNHELD_MIGRATION_DIGEST_PREFIX}${versionId}` : permissionDigestOf(registry);
}

/**
 * The platform binding that hands a script the migration set digest of the version it deploys
 * (#2349): the integrity check a scope host makes before it applies a migration compares the
 * migrations its bundle registers with these. A version whose migrations the control plane does
 * not hold (`null`: the push left them out of its manifest) gets no binding, so its scopes
 * compare nothing — the promote gate already asks for the acknowledgement on such a version.
 * `plain_text`, like `SUBSTRAT_VERSION_ID`, so an in-place serve replaces it with the served
 * version's rather than keeping the outgoing one.
 */
export async function migrationsDigestBindings(
  migrations: readonly DeclaredMigration[] | null,
): Promise<{ type: 'plain_text'; name: string; text: string }[]> {
  if (migrations === null) return [];
  return [{ type: 'plain_text', name: MIGRATIONS_DIGEST_BINDING, text: await migrationSetDigest(migrations) }];
}

/**
 * The platform binding that hands a script the outbound hosts of the version it deploys (#3476 M2,
 * `SERVED_OUTBOUND_BINDING`), from that version's VALIDATED manifest: the one the push parsed and
 * stores, or the one an in-place serve read back by version id and parsed, never the registry's
 * serving pointer. None unless the control plane opts in (`servedOutboundBinding`), and none for a
 * field that is not a valid list (a reader takes that as absent). `plain_text`, like
 * `SUBSTRAT_VERSION_ID`, and so not in an in-place upload's `keep_bindings`: every serve replaces it
 * with the served version's, or drops it.
 */
export function servedOutboundBindings(
  manifest: { readonly outbound?: unknown } | null | undefined,
  enabled: boolean | undefined,
): { type: 'plain_text'; name: string; text: string }[] {
  if (enabled !== true) return [];
  const text = servedOutboundText(manifest);
  return text === undefined ? [] : [{ type: 'plain_text', name: SERVED_OUTBOUND_BINDING, text }];
}

/**
 * The platform binding that tells a deployed version's delivery broker which events it imports and
 * the receiver policy it declares for each (K-74, the receiver's half; contracts'
 * `RELAY_IMPORTS_BINDING`), from that version's VALIDATED manifest, so it is fixed per version.
 * `plain_text`, like `SUBSTRAT_VERSION_ID`, and so not in an in-place upload's `keep_bindings`: every
 * serve replaces it with the served version's, or drops it. None for a version that imports nothing,
 * whose imports cannot be read, or whose list does not fit a var (`relayImportsText`): its broker then
 * takes every relayed event under the platform's policy. Nothing reads it until a broker is given a
 * relay, which no deployment is yet.
 */
export function relayImportsBindings(manifest: object | null | undefined): { type: 'plain_text'; name: string; text: string }[] {
  const text = relayImportsText(manifest === null || manifest === undefined ? null : JSON.stringify(manifest));
  return text === undefined ? [] : [{ type: 'plain_text', name: RELAY_IMPORTS_BINDING, text }];
}

/**
 * The two plain-text platform bindings a scope object stamps its row counts with (#3316): the
 * vertical's slug and which script this is — `live` for the serving upload, `preview` for a
 * version's own script, where a preview's fork lands. `plain_text`, like `SUBSTRAT_VERSION_ID`, so
 * an in-place serve replaces them. The dataset the counts go to is the uploader's (`wfp.ts`).
 */
export function scopeWorkBindings(
  vertical: string,
  kind: ScopeWorkScriptKind,
): { type: 'plain_text'; name: string; text: string }[] {
  return [
    { type: 'plain_text', name: SCOPE_WORK_VERTICAL_BINDING, text: vertical },
    { type: 'plain_text', name: SCOPE_WORK_KIND_BINDING, text: kind },
  ];
}

/**
 * Track B: why no upload may carry these bindings, or null. `SCOPE` may not name the supervisor class an app
 * ships beside its object form: a scope the object form still serves would be asked for in that class, found
 * nowhere and provisioned afresh, empty. A push is refused by the sandbox contract, and every upload, a serve
 * of a stored version included, by the uploader. The platform's own change of that binding, which first
 * proves every scope has moved, is `endFormBindings` (`scope-end-form.ts`).
 */
export function supervisorBoundAsScope(bindings: readonly { readonly name: string; readonly class_name?: unknown }[]): string | null {
  return bindings.some((b) => b.name === 'SCOPE' && b.class_name === SUPERVISED_SCOPE_CLASS)
    ? `'SCOPE' names ${SUPERVISED_SCOPE_CLASS}, and a scope its object form still serves would start again there, empty. Bind the app's own scope class as SCOPE`
    : null;
}

/**
 * Track B, the end form (scope-facets.md §7): the bindings of a release that runs both scope classes, as its
 * script binds them once every scope on it is in a facet: `SCOPE` names the supervisor class and
 * `SCOPE_SUPERVISED` is gone. Every other binding stays, and so do the release's classes, the object form's
 * included, so no migration is sent and nothing is deleted. Null where the release does not bind both on its
 * own script: it has no such form.
 */
export function endFormBindings<B extends { readonly name: string; readonly class_name?: unknown; readonly script_name?: unknown }>(bindings: readonly B[]): B[] | null {
  const own = bindings.filter((b) => b.name === 'SCOPE' && typeof b.class_name === 'string' && b.script_name === undefined);
  const supervised = bindings.filter((b) => b.name === SCOPE_SUPERVISED_BINDING && b.class_name === SUPERVISED_SCOPE_CLASS && b.script_name === undefined);
  if (own.length !== 1 || supervised.length !== 1 || own[0]!.class_name === SUPERVISED_SCOPE_CLASS) return null;
  return bindings.filter((b) => b !== supervised[0]).map((b) => (b === own[0] ? { ...b, class_name: SUPERVISED_SCOPE_CLASS } : b));
}

/**
 * The bindings a script turned to the end form holds, of a version with this entry: `endFormBindings`, or, for a version
 * on the platform's host, `SCOPE` under the supervisor's own class name, which the host exports too. Null for any other.
 */
export function turnedBindings<B extends { readonly name: string; readonly class_name?: unknown; readonly script_name?: unknown }>(bindings: readonly B[], entry: string | undefined): B[] | null {
  const both = endFormBindings(bindings);
  if (both || entry !== PLATFORM_HOST_MODULE) return both;
  const scope = bindings.filter((b) => b.name === 'SCOPE' && typeof b.class_name === 'string' && b.script_name === undefined);
  return scope.length === 1 ? bindings.map((b) => (b === scope[0] ? { ...b, class_name: SUPERVISED_SCOPE_CLASS } : b)) : null;
}

/**
 * Track B: why a release that carries the supervisor class is refused, or null. A host takes the class from its
 * binding (`supervisedScopesFrom`), and one not handed it runs every scope in the object form, a new one too,
 * without a word. Asked of a push only, generated entry or hand-written: a stored version was judged by its own.
 */
export function supervisorUnbound(m: Pick<DeployManifest, 'doClasses' | 'bindings'>): string | null {
  return m.doClasses.includes(SUPERVISED_SCOPE_CLASS) && !m.bindings.some((b) => b.name === SCOPE_SUPERVISED_BINDING && b.class_name === SUPERVISED_SCOPE_CLASS)
    ? `the release carries ${SUPERVISED_SCOPE_CLASS} and no binding '${SCOPE_SUPERVISED_BINDING}' names it, so every scope would start in the object form. ` +
        `Add the binding ${SCOPE_SUPERVISED_BINDING} (class_name ${SUPERVISED_SCOPE_CLASS}): declare scopes "new-supervised" under substrat.entry or substrat.handWrittenEntry, and substrat push adds it`
    : null;
}

/**
 * The §4 sandbox contract. Throws a `forbidden` `substratError` (403 — the upload is well-formed
 * and still refused) if a declared binding is not one of the vertical's OWN admissible
 * resources — a positive
 * ALLOWLIST (`ADMISSIBLE_BINDING_TYPES` in contracts), so a type the check never anticipated
 * is refused by omission, not allowed by it. Every refusal names the offending binding and
 * its type and points at the doc section, so a builder can predict admission from the same
 * list the CLI carries.
 *
 * The load-bearing refusals: the `CONTROL_PLANE` directory (by name, whatever type it claims);
 * a `service` binding (a vertical is one serving script — no own sibling, and platform reach
 * is the router, K-27); a `dispatch_namespace` (the platform's WfP fabric); and any DO binding
 * that is not one of the vertical's OWN classes (cross-script, or a class it didn't declare).
 * Admitted own resources: its `ScopeDO`/state classes, and own data stores — `d1` (e.g. a
 * Better-Auth `AUTH_DB`), `kv_namespace`, `queue`, `r2_bucket`, `analytics_engine`, and inert
 * `secret_text`/`plain_text` config.
 *
 * The static shared `d1` binding names a `database_id`, and this check does not prove the
 * vertical *owns* that id rather than pointing at another tenant's DB — a gap closed under
 * model B by human admission (a person trusts the builder's declared bindings), not by this
 * structural check. The way OUT of that trust is a `tenantStoreNeed`: a **per-tenant** store
 * carries NO id (the platform mints one per tenant in the tenant lifecycle and injects it,
 * #301), so it is a `runtimeNeeds` need rather than a `declaredBinding` and never rides this
 * allowlist at all — there is no bundle-chosen id left to trust. A vertical migrating from a
 * single shared D1 to platform-provisioned per-tenant stores is how the ownership question
 * stops applying. (The kernel seam is `provisionTenantStore`/`openTenantStore`; on Cloudflare
 * the platform mints a live D1 per tenant and attaches it to the serving script — #301 PR-2.)
 */
export function assertSandboxContract(m: DeployManifest, drivers: readonly StoreDriverRegistration[] = STORE_DRIVERS): void {
  // The same derivation push applies (#2224): an own DO binding is an own store.
  assertDeclaredScopeStores({
    ...storeNamesOfBindings(m.bindings),
    tenantStores: m.tenantStores,
    blobStores: m.blobStores,
    scopeStores: m.scopeStores,
    drivers,
  });
  const asScope = supervisorBoundAsScope(m.bindings) ?? supervisorUnbound(m);
  if (asScope !== null) throw substratError('forbidden', `deploy refused: ${asScope} (scope-facets.md §7)`);
  const own = new Set(m.doClasses);
  const admissible = new Set<string>(ADMISSIBLE_BINDING_TYPES);
  const doc = 'self-serve-deploy.md §4';
  for (const b of m.bindings) {
    const refuse = (why: string): never => {
      throw substratError('forbidden', `deploy refused: binding '${b.name}' (type '${b.type}') — ${why} (${doc})`);
    };
    // The directory binding is refused by NAME, whatever type it claims, because the whole
    // point of masquerading would be to slip the type check.
    if (b.name === 'CONTROL_PLANE') {
      refuse("'CONTROL_PLANE' is the platform's directory, not an app's");
    }
    // The platform's own injected names (#1242): a vertical that could declare
    // `SUBSTRAT_VERSION_ID` itself would collide with the injected binding — a
    // duplicate name on the upload at best, a forged version stamp at worst. The
    // unforgeability `domainEventInput` gives the kernel-stamped envelope fields
    // for free, a binding channel has to be given here. Prefix-refused so the
    // namespace stays the platform's as it grows.
    // The consent rounds' key lives on the control plane and the dashboard only. A vertical
    // declaring a binding of that name is refused, so no script ever carries one.
    if (b.name === CONNECT_STATE_KEY_NAME) {
      refuse(`'${CONNECT_STATE_KEY_NAME}' is a platform key, never an app's binding`);
    }
    if (b.name.startsWith(PLATFORM_BINDING_PREFIX)) {
      refuse(`the '${PLATFORM_BINDING_PREFIX}' binding namespace is the platform's — these names are injected at deploy, never declared`);
    }
    // Allowlist: a type not among the vertical's own admissible resources is refused — with a
    // teachable reason where we have one, the generic one otherwise.
    if (!admissible.has(b.type)) {
      refuse(NAMED_REFUSALS[b.type] ?? `type '${b.type}' is not an admissible own-resource binding type`);
    }
    // Admissible-but-constrained: an own DO class only — never cross-script, never a class the
    // bundle didn't declare.
    if (b.type === 'durable_object_namespace') {
      if (b.script_name) {
        refuse(`cross-script DO binding (script '${b.script_name}') — an app may bind only its OWN DO classes`);
      }
      if (b.class_name && !own.has(b.class_name)) {
        refuse(`DO class '${b.class_name}' is not one of the app's own classes [${m.doClasses.join(', ') || 'none'}]`);
      }
    }
  }
}

/**
 * The dispatch script name a version deploys under, and what the router will dispatch
 * on (orchestration.md §5.3). Keyed on the version's ULID rather than the `@version`
 * label the RFC sketched, because **it is a Cloudflare Worker script name** — no `@`
 * or `.`, only `[a-z0-9_-]`. A lowercased ULID is valid by construction and unique per
 * version; the human-readable label lives on the version record's `version` field.
 *
 * A builder-owned vertical's slug is `<tenant>/<name>` (builder-plane.md) — the `/` is
 * not script-name-safe, so it (and any other stray char) is flattened to `-`. A bare
 * platform slug is unaffected (`callout-<id>`), so this is backward-compatible.
 */
export function deploymentRefFor(slug: string, versionId: string): string {
  return `${verticalScriptStem(slug)}-${versionId.toLowerCase()}`;
}

/** A version id in the platform's id format (a ULID), lowercased: the suffix of its script name. */
const SCRIPT_SAFE_VERSION_ID = /^[0-9a-hjkmnp-tv-z]{26}$/;

/**
 * Why a published version may not carry this `deploymentRef`, or `null` when it may. A ref is the
 * script name the platform derives for the app and version (`deploymentRefFor`), or absent. A
 * version that names one has an id in the platform's id format, which that name is built from.
 */
export function deploymentRefProblem(slug: string, versionId: string, deploymentRef: string | null | undefined): string | null {
  if (deploymentRef === null || deploymentRef === undefined) return null;
  if (!SCRIPT_SAFE_VERSION_ID.test(versionId.toLowerCase())) {
    return 'id: a version that names a deployment is identified by a ULID';
  }
  return deploymentRef === deploymentRefFor(slug, versionId)
    ? null
    : "deploymentRef: not the script name derived for this app and version";
}

/**
 * The vertical's ONE stable serving script (#286, supersedes orchestration.md §5.3's
 * one-script-per-version for serving). Data lives here: a Durable Object namespace
 * belongs to its script, so re-uploading new code under this unchanged name is what
 * makes a version update carry the scopes' data forward instead of stranding it in
 * the outgoing version's script. Per-version scripts (`deploymentRefFor`) remain the
 * push archive — admission review, readiness probes, and the bundle store that
 * promote and backout re-upload from.
 *
 * Cannot collide with an archive ref: archive refs always end in `-<26-char ULID>`,
 * and a slug is registered unique before either name is minted. Jurisdictional
 * serving scripts (K-30, `<slug>-eu`) hang off this same name when eu/us open.
 */
export function stableDeploymentRefFor(slug: string): string {
  return verticalScriptStem(slug);
}

/**
 * The serving script of a listed app's major after its first (K-65, #3539 part 2): `<stem>_m<major>`.
 * An app keeps the script it has for the major it was serving when it released its next one, so an
 * app that never releases a breaking change keeps {@link stableDeploymentRefFor} and nothing moves.
 *
 * Collides with no other vertical's script: a slug never contains `_` (`verticalSlug`), so no stem,
 * per-version script (`<stem>-<ulid>`) or jurisdictional script (`<stem>-eu`) holds one, and a stem
 * inside the store or connector name space is refused at registration (`platformScriptCollision`).
 */
export function majorServingRefFor(slug: string, major: number): string {
  if (!Number.isSafeInteger(major) || major < 0) throw new Error(`not a major: ${major}`);
  return `${verticalScriptStem(slug)}_m${major}`;
}

/**
 * The serving script of an app's named environment (D-83, #3530 step 4): `<stem>_e<id>`, `id` a ULID
 * minted at the environment's first serve and kept for its life. Its scope's data lives there, so the
 * name never follows the environment's name: one removed and defined again under the same name gets
 * a fresh script, rather than an upload re-declaring classes on a script that already holds them.
 *
 * Collides with no other script: a slug never contains `_`, so no stem, per-version script
 * (`<stem>-<ulid>`) or jurisdictional script holds one, and a major's script is `_m` and digits, while
 * a ULID starts with a digit. The same length as a per-version script, plus one character.
 */
export function environmentServingRefFor(slug: string, id: string): string {
  if (!/^[0-9a-hjkmnp-tv-z]{26}$/i.test(id)) throw new Error(`not a ulid: ${id}`);
  return `${verticalScriptStem(slug)}_e${id.toLowerCase()}`;
}

/** Whether `ref` has the shape `environmentServingRefFor` mints for `slug`: an environment's own script. */
export function isEnvironmentServingRef(slug: string, ref: string): boolean {
  const prefix = `${verticalScriptStem(slug)}_e`;
  return ref.startsWith(prefix) && /^[0-9a-hjkmnp-tv-z]{26}$/.test(ref.slice(prefix.length));
}

/** Serving-script migration tags are `v1`, `v2`, … — bumped only when a version adds
 *  NEW DO classes to an existing serving script (`old_tag`/`new_tag` upload metadata). */
export function nextMigrationTag(current: string): string {
  const n = /^v(\d+)$/.exec(current);
  return `v${(n ? Number(n[1]) : 1) + 1}`;
}
