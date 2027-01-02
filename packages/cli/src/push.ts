import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, basename, delimiter, dirname, extname, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, webcrypto } from 'node:crypto';
import { scanOutboundHosts } from './outbound-scan.js';
import { build } from 'esbuild';
import { containerPassesModule, formatBundledPasses } from './container-passes.js';
import {
  bareSlug, declarableEntitlementKey,
  migrationDigestOf,
  permissionDigestOf,
  DECLARED_OUTPUT_FIELDS_MAX,
  ASSET_PART_PREFIX,
  assetHash,
  assetsNeed,
  ATTACHMENT_BLOB_BINDING,
  buildPermissionRegistry,
  unkeyedScopeStoreOffences,
  sourceReadDeclarationOffences,
  sourceWriteDeclarationOffences,
  declaredOwnerGrants,
  delegationOffences,
  OWN_KEYS,
  reservedDelegationMessage,
  ownerGrantSets,
  reservedKeyMessage,
  reservedKeyOffences,
  reservedKeysOf,
  declaresAttachmentTargets,
  DECLARED_MIGRATIONS_MAX,
  DECLARED_MIGRATIONS_SQL_BYTES_MAX,
  DEPLOY_MANIFEST_BYTES_SAFE,
  dependencyUseProblems,
  deployManifest,
  emittedModel,
  declaredMigrationDeclarations,
  sqlBytes,
  utf8Length,
  type DeclaredMigration,
  envVarSpec,
  runtimeNeeds,
  RUNTIME_BASELINE,
  PLATFORM_FEATURES_HEADER,
  PLATFORM_FEATURE_SCOPE_SWEEPER,
  PLATFORM_FEATURE_SCOPE_FACET,
  PLATFORM_FEATURE_HAND_WRITTEN_SCOPES,
  PLATFORM_FEATURE_BROKER_FACET,
  PLATFORM_FEATURE_ROUTES_FACET,
  PLATFORM_FEATURE_PLATFORM_HOST,
  PLATFORM_HOST_MODULE,
  PLATFORM_ROUTES_FACET_MODULE,
  PLATFORM_BROKER_FACET_MODULE,
  PLATFORM_SCOPE_FACET_MODULE,
  SUPERVISED_SCOPE_CLASS,
  PNPM_LOCKFILE_REQUIRED,
  type AssetEntry,
  type AssetsNeed,
  type DeclaredBinding,
  type DeclaredOperationOutput,
  type IngressModel,
  type EnvVarSpec,
  type PermissionRegistry,
  type PermissionsInput,
  type RuntimeNeeds,
  type VersionOrigin,
  type BuildPackages,
  BUILD_PACKAGE_NAMES,
  type DeployManifest,
  type ReleaseArtifacts,
  type SourceBuildRequest,
  assertDeclaredScopeStores,
  servedStoreDriverRegistration,
  storeDriverRegistration,
  type StoreDriverRegistration,
  storeNamesOfBindings,
  manifestStoresOf,
  pushedConnectorProblems,
  REACHES_TYPED_HOST_NOTE,
  typedHostFieldOf,
  pushedScopeTypeProblems,
  verticalConnectorDeclarations,
  type VerticalConnectorDeclaration,
  issuerScopes as issuerScopesSchema,
  peopleDeclaration,
  foldDependencies,
  peopleOutsideCalls,
  peopleOutsideCallsText,
  replacementDependenciesOf,
  foldProtocolContracts,
  PLATFORM_PROTOCOL_CONTRACTS,
  parseContractName,
  type AppDependencies,
  type PeopleDeclaration,
  RESPOND_ASYNC,
  DEPLOY_CLIENT_HEADER,
  deployClientHeader,
  SOURCE_SNAPSHOT_HEADER,
  HELD_SOURCE_UNRESOLVED,
  heldSourceIndex,
  inlineSourceBytes,
  type SourceSnapshot,
  SOURCE_SNAPSHOT_LAST,
  sourceDeployAccepted,
  sourceDeployProgress,
  publicReadDeclarationOf,
} from '@substrat-run/contracts';
import {
  lint,
  loadConfig as loadBoundaryLintConfig,
  resolvePackages,
  declaredEngines,
  formatViolations,
  maskSource,
} from '@substrat-run/boundary-lint';
import { boundaryLintOlderNote, bundledBoundaryLintVersion, installedBoundaryLintVersion } from './lint-version.js';
import { ControlPlaneError, walkPages } from '@substrat-run/control-plane-client';
import { ARTIFACT_FILES } from './changeset.js';
import { checkMigrationDataLoss, type DataLossCheck, type ReplayInputs } from './data-loss-check.js';
import { measureStartupHeapMB } from './startup-heap.js';
import { parseJsonBody } from './http.js';
import { readPublishedConcept } from './published-concept.js';
import { planeFor } from './plane.js';
import { collectSourceSnapshot, SourceOverUploadLimit } from './source-snapshot.js';
import { failureMessage } from './problem.js';
import { assertWorkerNodeImports } from './worker-node-imports.js';
import { cliVersion } from './version.js';
import {
  exportedSweeperNamesOf,
  platformCanSupplySweeper,
  sweeperOffence,
  type ScheduleRef,
} from './schedule-sweeper.js';
import { scheduleInputOffences } from './schedule-input.js';

/**
 * Where this push runs: the generated deploy workflow runs THIS SAME CLI inside GitHub
 * Actions, so the runner's env is what tells a git-driven release apart from a person's
 * terminal — and carries which repo/commit the code was built from.
 */
function pushOrigin(): VersionOrigin {
  if (process.env.GITHUB_ACTIONS !== 'true') return { source: 'cli' };
  return {
    source: 'git',
    ...(process.env.GITHUB_REPOSITORY ? { gitRepo: process.env.GITHUB_REPOSITORY } : {}),
    ...(process.env.GITHUB_SHA ? { gitCommit: process.env.GITHUB_SHA } : {}),
    ...(process.env.GITHUB_REF_NAME ? { gitRef: process.env.GITHUB_REF_NAME } : {}),
  };
}

/**
 * The platform packages this project resolves, as installed: each listed package's own
 * package.json found the way Node finds an import from the project (its `node_modules`, then each
 * parent's, and no global path). The RESOLVED version, never the range the project's package.json asks for. One that
 * is not installed there is left out, so the platform records it as unknown instead of a guess.
 */
export function resolvedBuildPackages(dir: string): BuildPackages {
  const readFrom = (start: string, name: string): { version: string; real: string } | undefined => {
    for (let at = start; ; at = dirname(at)) {
      const file = join(at, 'node_modules', name, 'package.json');
      if (existsSync(file)) {
        try {
          const version = (JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }).version;
          return typeof version === 'string' ? { version, real: dirname(realpathSync(file)) } : undefined;
        } catch {
          return undefined;
        }
      }
      if (dirname(at) === at) return undefined;
    }
  };
  const found = new Map<string, { version: string; real: string }>();
  const root = resolve(dir);
  for (const name of BUILD_PACKAGE_NAMES) {
    const hit = readFrom(root, name);
    if (hit) found.set(name, hit);
  }
  // pnpm links only a direct dependency into the project, so a package it reaches through another is
  // looked for beside the ones found, from their real location, the way that package would import it.
  for (const name of BUILD_PACKAGE_NAMES) {
    if (found.has(name)) continue;
    for (const via of [...found.values()]) {
      const hit = readFrom(via.real, name);
      if (hit) { found.set(name, hit); break; }
    }
  }
  return BUILD_PACKAGE_NAMES.flatMap((name) => (found.has(name) ? [{ name, version: found.get(name)!.version }] : []));
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await webcrypto.subtle.digest('SHA-256', bytes);
  return Buffer.from(digest).toString('hex').slice(0, 32);
}

/** Deterministic JSON: object keys sorted recursively, array order preserved. Makes the
 *  permission digest a pure function of registry CONTENT — independent of the artifact's
 *  on-disk key order or formatting. */
function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/**
 * Derive the vertical's permission registry (D-39/D-41) from its declared TypeScript surface —
 * the single typed source. `package.json` `substrat.permissions` points at the module that
 * exports a `definePermissions(...)` result; we bundle it (all packages left EXTERNAL, so a
 * node-ful entry still resolves its own `node_modules` — including native addons — at import)
 * into a temp module *inside* the vertical dir, then import it to read the surface as data and
 * derive the registry with the same `buildPermissionRegistry` the permission checkpoint uses.
 *
 * The control plane never does this — it re-parses the wire manifest at the trust boundary
 * (self-serve-deploy.md §4). `push` runs on the builder's own machine, so importing the
 * builder's own entry is not a new trust boundary. A missing pointer, a missing entry, or an
 * entry that exports no `permissions` is a hard error: a deployable vertical must declare its
 * surface — absence is never silently an empty surface (D-41).
 *
 * The same import also reads an optional `envSpec` export (#1206): the manifest's declared
 * config surface, re-exported from the entry so `src/manifest.ts` is its single declaration.
 * Optional because pre-#1206 verticals declare it in package.json `substrat.envSpec` instead —
 * see `resolveDeclaredEnvSpec` for how the two are reconciled.
 */
/**
 * Every module's declared schedules, flattened with the owning module id (#1232) —
 * what the deploy manifest carries so the dashboard can compute next-due off
 * `everyMinutes`. Undefined when no module declares any, so the field stays absent.
 */
export function flattenDeclaredSchedules(
  permissions: PermissionsInput,
): DeployManifest['schedules'] | undefined {
  const schedules = permissions.modules.flatMap((m) =>
    (m.manifest.schedules ?? []).map((s) => ({ ...s, moduleId: m.manifest.id })),
  );
  return schedules.length > 0 ? schedules : undefined;
}

/** Matches `declaredEventSurface`'s `.max(500)` on the manifest schema. */
const DECLARED_EVENTS_CAP = 500;

/**
 * The declared event surface (#1234) — every type each module says it emits or
 * consumes, flattened with its module beside it. The declared half of a
 * declared-vs-observed finding: the platform can see which types an app's outbox
 * actually carries, and nothing tells it which ones were promised.
 */
export function flattenDeclaredEvents(
  permissions: PermissionsInput,
): { events: NonNullable<DeployManifest['declaredEvents']>; truncated: boolean } {
  const events = permissions.modules.flatMap((m) => [
    ...(m.manifest.events?.emits ?? []).map((e) => ({ moduleId: m.manifest.id, type: e.type, direction: 'emits' as const })),
    // In-scope consumes only (#1705). A `from` entry is delivered from ANOTHER vertical's outbox
    // and never lands in this one, so listed here it would read as a promise this app's outbox
    // breaks: declared, never observed. The edge is in the permission registry instead.
    ...(m.manifest.events?.consumes ?? [])
      .filter((e) => e.from === undefined)
      .map((e) => ({ moduleId: m.manifest.id, type: e.type, direction: 'consumes' as const })),
  ]);
  // Deduplicated: a module listing a type twice is one declaration, and a duplicate
  // would spend the cap below without telling the reader anything new.
  const seen = new Set<string>();
  const unique = events.filter((e) => {
    const key = `${e.moduleId}\u001f${e.type}\u001f${e.direction}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // The schema's ceiling, applied here so an extraordinary surface still PUSHES —
  // metadata must never be what fails a deploy. Truncation only ever means fewer
  // declarations are checked later, never a finding about one that does not exist.
  //
  // It is REPORTED rather than swallowed, because the reader's sentence is a
  // completeness claim: "N of M declared types checked" must not be said about a
  // surface that was cut.
  return { events: unique.slice(0, DECLARED_EVENTS_CAP), truncated: unique.length > DECLARED_EVENTS_CAP };
}

/** One value as JSON with every object's keys sorted, so two spellings of one declaration compare equal. */
const canonicalJson = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );

/**
 * The receiver policies the modules' imports declare (K-74), one row per (from, type), sorted: what
 * the pushed manifest carries as `importDelivery`, outside the permission registry. An import that
 * declares none has no row. Two modules declaring different policies for one edge are refused here,
 * as every host refuses them at registration, so the platform is never handed a choice between two.
 */
export function flattenImportDelivery(permissions: PermissionsInput): NonNullable<DeployManifest['importDelivery']> {
  const byEdge = new Map<string, { row: NonNullable<DeployManifest['importDelivery']>[number]; moduleId: string }>();
  for (const m of permissions.modules) {
    for (const c of m.manifest.events?.consumes ?? []) {
      if (c.from === undefined || c.delivery === undefined) continue;
      const key = `${c.from}\u0000${c.type}`;
      const row = { from: c.from, type: c.type, delivery: c.delivery };
      const prior = byEdge.get(key);
      if (prior && canonicalJson(prior.row.delivery) !== canonicalJson(row.delivery)) {
        throw new Error(
          `'${c.type}' from '${c.from}' is imported by ${prior.moduleId} and ${m.manifest.id} under different delivery ` +
            'policies — one edge is one subscription, so declare the same `delivery` on both',
        );
      }
      if (!prior) byEdge.set(key, { row, moduleId: m.manifest.id });
    }
  }
  return [...byEdge.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v.row);
}

/** The freshness twin of `flattenDeclaredSchedules` (#1232) — `within.hours` exists
 *  nowhere off the manifest, and the dashboard's declared-vs-observed read needs it. */
export function flattenDeclaredFreshness(
  permissions: PermissionsInput,
): DeployManifest['freshness'] | undefined {
  const freshness = permissions.modules.flatMap((m) =>
    (m.manifest.freshness ?? []).map((f) => ({ ...f, moduleId: m.manifest.id })),
  );
  return freshness.length > 0 ? freshness : undefined;
}

/**
 * The kernel function that lists a module's migrations in the order the hosts apply them —
 * authored, then the derived search and list indexes. It is read from the VERTICAL's own
 * kernel, the code its deployed worker runs, so the push never keeps a second copy.
 */
export type ModuleMigrationsFn = (registration: PermissionsInput['modules'][number]) => readonly { version: string; sql: string }[];

/**
 * Every module's SQL migrations, flattened with the owning module (#1677) — what the
 * manifest carries so a promote can show the migrations it would run. Read off the same
 * `modules` the permission entry exports, which are `ModuleRegistration`s carrying their
 * `migrations` beside the manifest.
 *
 * Through `moduleMigrations`, the kernel's own list, because a host also applies migrations
 * nobody authored: the indexes a module's `searchables` and `lists` declare, and the archive and
 * trash columns its `entityStates` declare. Changing those runs real schema SQL. Without the
 * function (a vertical on a kernel older than it, or none resolvable) a module declaring any of
 * them cannot be carried completely, so the field is left off rather than carried short; one
 * declaring none has only its authored set.
 *
 * Each migration's declared `moves` and `discards` (#2322) are carried beside its SQL.
 *
 * `migrations` is undefined (and `omitted` says why) when the set is over the manifest's caps,
 * incomplete as above, or declares something the manifest cannot carry. The field is then left off, which the promote dialog reads as "SQL
 * not available" and still asks for the acknowledgement: metadata must never fail a push.
 * `digestMigrations` retains the complete SQL set even when the manifest omits it, so the
 * promotion gate still sees a change. Without a kernel, `unresolvedIndexes` records the
 * declarations whose derived SQL cannot be computed by this CLI.
 */
export function flattenDeclaredMigrations(
  permissions: PermissionsInput,
  moduleMigrations?: ModuleMigrationsFn,
): {
  migrations?: DeclaredMigration[];
  omitted?: string;
  digestMigrations: DeclaredMigration[];
  unresolvedIndexes?: { moduleId: string; searchables: unknown[]; lists: unknown[]; entityStates?: unknown[] }[];
} {
  // #2349: `entityStates` derive migrations too (the archive and trash columns), so a module
  // declaring only them cannot be carried complete without the kernel either.
  const derives = (m: PermissionsInput['modules'][number]) =>
    (m.manifest.searchables?.length ?? 0) > 0 ||
    (m.manifest.lists?.length ?? 0) > 0 ||
    (m.manifest.entityStates?.length ?? 0) > 0;
  const migrations = permissions.modules.flatMap((m) =>
    (moduleMigrations ? moduleMigrations(m) : (m.migrations ?? [])).map((s) => ({
      moduleId: m.manifest.id,
      version: s.version,
      sql: s.sql,
      // #2322: the data losses the migration declares (`SqlMigration.moves` / `discards`, #115),
      // copied as written. An empty record is the fence's "none", so it is left off — which is
      // also what keeps a declaration-free migration's digest entry what it was before.
      ...declarationsOf('moves', (s as { moves?: unknown }).moves),
      ...declarationsOf('discards', (s as { discards?: unknown }).discards),
    })),
  );
  const unresolvedIndexes = !moduleMigrations
    ? permissions.modules.filter(derives).map((m) => ({
        moduleId: m.manifest.id,
        searchables: m.manifest.searchables ?? [],
        lists: m.manifest.lists ?? [],
        // Only when declared, so a module declaring none keeps the entry (and the digest) it had.
        ...((m.manifest.entityStates?.length ?? 0) > 0 ? { entityStates: m.manifest.entityStates } : {}),
      }))
    : [];
  if (unresolvedIndexes.length > 0) {
    return {
      digestMigrations: migrations,
      unresolvedIndexes,
      omitted:
        "a module declares searchables, lists or entityStates, and the app's @substrat-run/kernel has no " +
        'moduleMigrations to derive their migrations with (upgrade the kernel)',
    };
  }
  const malformed = migrations.find((m) => !declaredMigrationDeclarations.safeParse(m).success);
  if (malformed) {
    return {
      digestMigrations: migrations,
      omitted:
        `${malformed.moduleId} ${malformed.version} declares moves or discards this push cannot carry ` +
        '(each a non-empty { table or table.column: string } record within the bounds, every discard with a reason)',
    };
  }
  if (migrations.length > DECLARED_MIGRATIONS_MAX) {
    return {
      digestMigrations: migrations,
      omitted: `${migrations.length} migrations, over the ${DECLARED_MIGRATIONS_MAX} a manifest carries`,
    };
  }
  const bytes = sqlBytes(migrations);
  if (bytes > DECLARED_MIGRATIONS_SQL_BYTES_MAX) {
    return {
      digestMigrations: migrations,
      omitted: `${bytes} bytes of SQL, over the ${DECLARED_MIGRATIONS_SQL_BYTES_MAX} a manifest carries`,
    };
  }
  return { migrations, digestMigrations: migrations };
}

/**
 * A migration's `moves` or `discards`, as the spread of a `DeclaredMigration`: absent when the
 * migration declares none (undefined, or an empty record). Anything else is carried as written,
 * and `declaredMigrationDeclarations` decides whether the manifest can carry it.
 */
function declarationsOf(key: 'moves' | 'discards', value: unknown): Partial<Pick<DeclaredMigration, 'moves' | 'discards'>> {
  if (value === undefined || value === null) return {};
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) return {};
  return { [key]: value as Record<string, string> };
}

/**
 * The promotion gate covers store classes and every SQL migration the host would apply, with
 * what each declares (#2322): `migrationDigestOf`, the one function the control plane also
 * derives the digest with (#2339). It re-derives it from the migrations this push carries and
 * refuses the push when the two disagree, so it must hash exactly what is sent. The complete set
 * is hashed even when the manifest leaves it out: the control plane then cannot check the digest,
 * stores one that equals no other version's, and every promote of the version asks for the
 * migration acknowledgement.
 */
export async function migrationDigest(
  doClasses: string[],
  declared: ReturnType<typeof flattenDeclaredMigrations>,
): Promise<string> {
  return migrationDigestOf({
    doClasses,
    migrations: declared.digestMigrations,
    ...(declared.unresolvedIndexes ? { unresolvedIndexes: declared.unresolvedIndexes } : {}),
  });
}

/**
 * What a version whose manifest leaves its SQL out means at promote (#2339): the platform derives
 * the migration digest from the migrations it stores, so it holds none to compare, and every
 * promote to or over the version asks for the migration acknowledgement.
 */
const UNCARRIED_PROMOTE =
  'the platform cannot compare its migrations, so every promote to or over it asks for the migration ' +
  'acknowledgement, and the review says the SQL is not available.';

/**
 * The manifest as it is sent: without `migrations` when carrying them would take the whole
 * serialized manifest past {@link DEPLOY_MANIFEST_BYTES_SAFE} (#1677). The control plane keeps
 * the manifest in one Durable-Object row, which refuses anything over 2 MB, and JSON-escaping
 * can make the SQL several times its own size — so the SQL cap alone does not keep the row
 * storable. Left off, the promote dialog says "SQL not available" and still asks. A manifest
 * over the bound WITHOUT migrations is sent as it is: that is not this field's to decide.
 */
export function boundManifest(manifest: DeployManifest, warn: (message: string) => void = console.warn): DeployManifest {
  manifest = boundArtifacts(manifest, warn);
  if (!manifest.migrations) return manifest;
  const bytes = utf8Length(JSON.stringify(manifest));
  if (bytes <= DEPLOY_MANIFEST_BYTES_SAFE) return manifest;
  warn(
    `⚠ the SQL migrations are not carried in this version's manifest (the manifest would be ${bytes} bytes, over the ` +
      `${DEPLOY_MANIFEST_BYTES_SAFE} the platform stores) — ${UNCARRIED_PROMOTE}`,
  );
  const { migrations: _omitted, ...rest } = manifest;
  return rest;
}

/**
 * What a version that carries no artifacts means at a listed promote (#3539, K-65): the platform
 * cannot rank the change, and what cannot be ranked is major.
 */
const UNCARRIED_ARTIFACTS =
  'a promote of this version to a LISTED app cannot be ranked, so it is refused unless it goes to a new major. ' +
  'A private app is not affected.';

/**
 * The manifest without `artifacts` when the manifest the control plane STORES — everything but
 * `migrations`, which it keeps a row each since #1764 — would pass {@link DEPLOY_MANIFEST_BYTES_SAFE}.
 * Judged before the migrations, and on the stored form, because the two do not compete for one row.
 */
function boundArtifacts(manifest: DeployManifest, warn: (message: string) => void): DeployManifest {
  if (!manifest.artifacts) return manifest;
  const { migrations: _kept, ...stored } = manifest;
  const bytes = utf8Length(JSON.stringify(stored));
  if (bytes <= DEPLOY_MANIFEST_BYTES_SAFE) return manifest;
  warn(
    `⚠ model.json, openapi.json and PERMISSIONS.md are not carried in this version's manifest (it would be ${bytes} ` +
      `bytes, over the ${DEPLOY_MANIFEST_BYTES_SAFE} the platform stores) — ${UNCARRIED_ARTIFACTS}`,
  );
  const { artifacts: _omitted, ...rest } = manifest;
  return rest;
}

/**
 * The three artifacts of record beside the vertical's package.json, verbatim (#3539) — what a
 * promote of a listed app is ranked by, with the rules `substrat changeset` writes with (K-65).
 * A file that is not there is `null`, as the classifier reads an absent file. Never refuses: each
 * file is held to its source by its own `--check` gate, and the classifier judges what it cannot
 * read as major rather than trusting a parse here.
 */
export function readReleaseArtifacts(dir: string): ReleaseArtifacts {
  const read = (name: string): string | null => {
    const file = join(dir, name);
    return existsSync(file) ? readFileSync(file, 'utf8') : null;
  };
  return { model: read(ARTIFACT_FILES.model), openapi: read(ARTIFACT_FILES.openapi), permissions: read(ARTIFACT_FILES.permissions) };
}

export interface DeclaredSurface {
  readonly registry: PermissionRegistry;
  readonly modules: NonNullable<DeployManifest['modules']>;
  /** The entry's `envSpec` export, validated — undefined when the entry exports none. */
  readonly envSpec: EnvVarSpec[] | undefined;
  /** Every module's declared schedules, flattened with the owning module id (#1232) —
   *  undefined when no module declares any, so the manifest field stays absent. */
  readonly schedules: DeployManifest['schedules'] | undefined;
  /** Every module's freshness expectations, flattened the same way (#1232). */
  readonly freshness: DeployManifest['freshness'] | undefined;
  /**
   * Every module's declared emits/consumes, flattened the same way (#1234) — the
   * declared half of a declared-vs-observed finding.
   *
   * Unlike its neighbours this is never `undefined`: `[]` is a FACT ("these modules
   * declare no events") and the manifest field being absent is a different one ("this
   * version predates the field"). The reader turns the second into "nothing to say"
   * and would have turned the first into it too, hiding the provider findings it could
   * perfectly well have made.
   */
  readonly declaredEvents: NonNullable<DeployManifest['declaredEvents']>;
  /** True when the surface above hit its cap and is a sample — see the manifest field. */
  readonly declaredEventsTruncated: boolean;
  /** The imports' declared receiver policies (K-74) — see {@link flattenImportDelivery}. */
  readonly importDelivery: NonNullable<DeployManifest['importDelivery']>;
  /** Every module's SQL migrations (#1677) — see {@link flattenDeclaredMigrations}. */
  readonly migrations: ReturnType<typeof flattenDeclaredMigrations>;
  /** True when any module declares an attachment target (#1995): the push then declares the
   *  platform's attachment blob store itself — see `withAttachmentBlobStore`. */
  readonly declaresAttachments: boolean;
  /** What the data-loss check replays (#2321) — see `checkMigrationDataLoss`. */
  readonly replay: ReplayInputs;
  /** The `substrat.connectors` entry's declarations (vertical-connectors.md §5.1), validated —
   *  undefined when the vertical declares none, so the manifest field stays absent. */
  readonly connectors: VerticalConnectorDeclaration[] | undefined;
}

/**
 * Bundle `contents` — an ES module whose imports resolve from `dir` — with every package left
 * external, write it INTO `dir` so Node resolves those imports (@substrat-run/*, and any node
 * addon a node-ful entry pulls) from the vertical's own node_modules, import it, and remove it.
 * The unique name avoids the ESM import cache across pushes.
 */
export async function importBundledAsData<T>(dir: string, stem: string, contents: string): Promise<T> {
  const out = join(dir, `.substrat.${stem}.${Date.now()}.mjs`);
  try {
    await build({
      stdin: { contents, resolveDir: resolve(dir), sourcefile: `substrat-${stem}.mjs`, loader: 'js' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      outfile: out,
      logLevel: 'silent',
    });
    // @vite-ignore: this is a real filesystem path imported at runtime, never a bundler input —
    // the comment keeps vitest/vite from trying to resolve it through their transform pipeline.
    return (await import(/* @vite-ignore */ pathToFileURL(out).href)) as T;
  } finally {
    rmSync(out, { force: true });
  }
}

/** The file `specifier` names when imported from `dir` under the `node` and `import` conditions, or null. */
export async function resolveFromApp(dir: string, specifier: string): Promise<string | null> {
  let found: string | null = null;
  await build({
    stdin: { contents: '', resolveDir: dir, loader: 'js' },
    platform: 'node',
    format: 'esm',
    write: false,
    nodePaths: [],
    logLevel: 'silent',
    plugins: [{
      name: 'substrat-resolve-from-app',
      setup(b) {
        b.onStart(async () => {
          const r = await b.resolve(specifier, { kind: 'import-statement', resolveDir: dir });
          found = r.errors.length === 0 && r.path !== '' && !r.external ? r.path : null;
        });
      },
    }],
  });
  return found;
}

// A source upload must not execute the project's code. Follow local imports from the
// permissions entry for literal manifest keys. During --check the loaded registrations
// decide which keys count, including computed ones, with the entry as a fallback location.
export function warnEntitlementKeys(dir: string, slug: string, registrations?: PermissionsInput['modules']): void {
  const { permissions, provisions } = readVerticalMeta(dir);
  if (!slug || typeof permissions !== 'string') return;
  const locations = new Map<string, string>();
  scanOutboundHosts(dir, permissions, (node, file) => {
    if (node.type !== 'ObjectExpression' || file.startsWith('../')) return;
    const fields = new Map<string, { type: string; value?: string }>();
    for (const prop of node.properties as { type: string; key?: { name?: string; value?: string }; value: { type: string } }[]) {
      if (prop.type === 'ObjectProperty') fields.set(prop.key?.name ?? prop.key?.value ?? '', prop.value);
    }
    const key = fields.get('entitlementKey');
    if (fields.has('id') && (fields.has('permissions') || fields.has('kernelContract')) && key?.type === 'StringLiteral' && key.value) {
      locations.set(key.value, file);
    }
  });
  // Only the server knows which other app slugs a provisioner's plan SKUs collide with.
  const others = provisions?.length ? [] : undefined;
  const keys = registrations?.map(({ manifest }) => manifest.entitlementKey) ?? locations.keys();
  for (const key of new Set(keys)) {
    if (key && !declarableEntitlementKey(slug, key, others)) {
      const expected = bareSlug(slug);
      const remedy = declarableEntitlementKey(slug, expected)
        ? `expected '${expected}'`
        : `'${expected}' is reserved by the platform. Choose an unreserved app slug and matching key`;
      console.warn(`⚠ ${locations.get(key) ?? permissions}: entitlementKey '${key}' — ${remedy}. An install may refuse every operation gated by '${key}'.`);
    }
  }
}

/**
 * package.json `substrat.issuerScopes` (#3134), parsed: `[]` when undeclared. The builder's own text,
 * so a malformed one is refused here in their words. Left to the manifest parse it would read as a
 * stale CLI.
 */
export function declaredIssuerScopesOf(raw: readonly unknown[] | undefined): string[] {
  const parsed = issuerScopesSchema.safeParse(raw ?? []);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => `  - ${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);
  throw new Error(
    `package.json \`substrat.issuerScopes\` names scopes a push cannot carry — each is a scope of the ` +
      `team auth-server's machine APIs, such as "read:users":\n${issues.join('\n')}`,
  );
}

export async function deriveDeclaredSurface(dir: string, warnForSlug?: string): Promise<DeclaredSurface> {
  const pkgPath = join(dir, 'package.json');
  // Named rather than left as an ENOENT trace: `substrat push --check` (#1205) is run from
  // wherever a CI job happens to stand, and "wrong directory" is the likeliest reason there
  // is no package.json to read.
  if (!existsSync(pkgPath)) {
    throw new Error(
      `no package.json under ${resolve(dir)} — run this from the app's directory, or name it (\`substrat push <dir>\`).`,
    );
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
    substrat?: { permissions?: string; ownerGrants?: unknown; connectors?: unknown; issuerScopes?: readonly unknown[] };
  };
  const entry = pkg.substrat?.permissions;
  if (!entry) {
    throw new Error(
      `${basename(dir)} declares no permission surface. Add \`"substrat": { "permissions": "src/…" }\` ` +
        `to package.json, pointing at the module that exports \`definePermissions(...)\`.`,
    );
  }
  // #2430: an install grants these to its owner, a person; a list that cannot be read is refused in
  // `lint:permissions`' words rather than judged as none.
  const ownerGrants = declaredOwnerGrants(pkg.substrat?.ownerGrants);
  if ('problem' in ownerGrants) throw new Error(`${basename(resolve(dir))}/package.json ${ownerGrants.problem}.`);
  const entryPath = join(dir, entry);
  if (!existsSync(entryPath)) {
    throw new Error(`substrat.permissions points at "${entry}", which does not exist under ${dir}.`);
  }
  let mod: {
    permissions?: PermissionsInput;
    envSpec?: unknown;
    __substratKernel?: { moduleMigrations?: unknown } | null;
    __substratSpine?: () => Promise<unknown>;
    __substratKernelUrl?: string | null;
  };
  try {
    // The entry, plus the vertical's OWN kernel (#1677), imported where the vertical
    // resolves it: `packages: 'external'` keeps the specifier, so it loads from the
    // vertical's node_modules. Optional — a vertical with none still reads as data.
    // Both absolute: a CI job names the dir relatively (`substrat push demos/ticket0`), and
    // a relative path written as an import specifier is a BARE one — `packages: 'external'`
    // then keeps `demos/…` as a package named `demos`, which Node cannot find. `join` also
    // strips a leading `./`, so spelling the dir `./demos/…` would not have saved it.
    // The specifiers are the VERTICAL's packages, resolved from its node_modules, never the CLI's
    // own dependencies; spelled through `q` so `lint:deps`, which reads text, does not count them.
    const q = JSON.stringify;
    mod = await importBundledAsData<typeof mod>(
      dir,
      'permissions',
      `export * from ${q(resolve(entryPath))};\n` +
        `export const __substratKernel = await import(${q('@substrat-run/kernel')}).catch(() => null);\n` +
        // The spine the data-loss replay builds first (#2321), from the vertical's own
        // adapter-sqlite — imported only when a replay runs, since it loads a native driver.
        `export const __substratSpine = () => import(${q('@substrat-run/adapter-sqlite')}).then((m) => m.SCOPE_SPINE_DDL, () => undefined);\n` +
        // Where that kernel resolves, for the replay's own process to import (#2321).
        `export const __substratKernelUrl = (() => { try { return import.meta.resolve(${q('@substrat-run/kernel')}); } catch { return null; } })();\n`,
    );
  } catch (e) {
    // The third silent-until-deploy failure (#1205): the entry exists and exports the right
    // name, but cannot be read OUTSIDE the vertical's runtime — a worker-only import, a
    // `node:*` on a path the bundler follows, an import-time side effect wanting a live host.
    // Named as that, rather than as a bare esbuild/ESM stack, because the remedy is specific:
    // `definePermissions(...)` returns a plain object, so the module holding it must stay
    // importable as data.
    throw new Error(
      `substrat.permissions points at "${entry}", which could not be bundled and imported as data — ` +
        `the declared surface must be readable without a live host (no worker-only imports on the ` +
        `path it pulls in, no import-time side effects).\n${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!mod.permissions) {
    throw new Error(
      `${entry} exports no \`permissions\`. Export ` +
        `\`const permissions = definePermissions({ modules, roles, entityGrants })\`.`,
    );
  }
  if (warnForSlug) warnEntitlementKeys(dir, warnForSlug, mod.permissions.modules);
  let spec: EnvVarSpec[] | undefined;
  if (mod.envSpec !== undefined) {
    if (!Array.isArray(mod.envSpec)) {
      throw new Error(`${entry} exports \`envSpec\`, but it is not an array of env-var specs.`);
    }
    try {
      spec = mod.envSpec.map((e) => envVarSpec.parse(e));
    } catch (e) {
      throw new Error(
        `${entry} exports an \`envSpec\` that is not a valid env-var spec list.\n` +
          `${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  // #2996 (K-64): a store operation is called only with a proof an operation minted after checking
  // its key, so a declared scope store with no keyed operation could never be called. Refused here,
  // before anything uploads; the keys themselves were held to the modules when the surface loaded.
  const unkeyed = unkeyedScopeStoreOffences(readRuntimeNeeds(dir)?.scopeStores ?? [], mod.permissions.stores);
  if (unkeyed.length > 0) throw new Error(`${basename(resolve(dir))}: ${unkeyed.join('; ')}.`);
  // #4315: which key reads a connector's items and which uploads to its storage. A provider declared
  // twice, or a key no module declares, would leave the host refusing at registration or nobody able
  // to be granted the door; refused here, before anything uploads.
  const sourceOffences = [
    ...sourceReadDeclarationOffences(mod.permissions.modules.flatMap((m) => m.manifest.sourceReads ?? []), mod.permissions.modules),
    ...sourceWriteDeclarationOffences(mod.permissions.modules.flatMap((m) => m.manifest.sourceWrites ?? []), mod.permissions.modules),
  ];
  if (sourceOffences.length > 0) throw new Error(`${basename(resolve(dir))}: ${sourceOffences.join('; ')}.`);
  // A schedule whose operation refuses the input the schedule hands it fails on every run.
  const scheduleOffences = scheduleInputOffences(mod.permissions.modules);
  if (scheduleOffences.length > 0) throw new Error(`${basename(resolve(dir))}: ${scheduleOffences.join('; ')}.`);
  // #2430: a key a module declares `holder: 'system'` in a role a person can hold, an entity grant
  // shape or an owner grant (a module's, or this package's `substrat.ownerGrants`, which an install
  // grants its owner), refused before anything uploads, in `lint:permissions`' own words. The
  // registry build below refuses most of it too; this is the message that names the remedy.
  const reserved = reservedKeysOf(mod.permissions.modules);
  const offences = reservedKeyOffences(
    {
      roles: mod.permissions.roles,
      grants: mod.permissions.entityGrants ?? [],
      personGrants: ownerGrantSets(mod.permissions.modules, ownerGrants.grants),
    },
    reserved,
  );
  if (offences.length > 0) throw new Error(reservedKeyMessage(basename(resolve(dir)), entry, offences, reserved));
  // #3161: a delegated key reserved to a system principal, refused in `lint:permissions`' words. An
  // undeclared one is refused by the registry build below, on the same line `lint:permissions` prints.
  const declared = new Set(mod.permissions.modules.flatMap((m) => m.manifest.permissions.map((p) => p.key as string)));
  const reservedDelegated = delegationOffences(mod.permissions.modules, declared, reserved).filter((o) => o.reason === 'reserved');
  if (reservedDelegated.length > 0) throw new Error(reservedDelegationMessage(basename(resolve(dir)), reservedDelegated));
  // #1234: the declared half of a declared-vs-observed finding — what the modules say
  // they emit and consume, which exists nowhere off their manifests.
  const declaredEvents = flattenDeclaredEvents(mod.permissions);
  const connectors = await readDeclaredConnectors(dir, pkg.substrat?.connectors);
  const registry = buildPermissionRegistry(mod.permissions);
  if (connectors) {
    // The standing grants join the registry, so widening them moves the permission digest the
    // promote checkpoint acknowledges. Sorted like the rest of the registry, so the digest is a
    // function of content. Absent when there are none: a digest must not move for a vertical
    // without connectors.
    registry.connectors = connectors
      // D-98: a connector reaching the address its customer types moves the digest too, for the same reason.
      .map((c) => ({ provider: c.provider, grants: [...c.grants].sort(), ...(typedHostFieldOf(c) ? { reachesTypedHost: true as const } : {}) }))
      .sort((a, b) => a.provider.localeCompare(b.provider));
    // D-81: a secret field's hosts are judged against the outbound the push sends, `[]` when undeclared.
    const outbound = (pkg.substrat as { outbound?: unknown } | undefined)?.outbound;
    const outboundHosts = Array.isArray(outbound) ? outbound.filter((h): h is string => typeof h === 'string') : [];
    assertConnectorsAdmissible(basename(resolve(dir)), pkg.substrat?.connectors as string, connectors, registry, mod.permissions, outboundHosts);
  }
  // #3134 part 4: the issuer scopes the app's machine client asks for join the registry too, so a
  // scope gained moves the digest the promote checkpoint acknowledges. Sorted, and absent when none.
  const issuerScopesDeclared = declaredIssuerScopesOf(pkg.substrat?.issuerScopes);
  if (issuerScopesDeclared.length > 0) registry.issuerScopes = [...issuerScopesDeclared].sort();
  return {
    registry,
    modules: mod.permissions.modules.map(({ manifest }) => ({
      id: manifest.id,
      permissions: manifest.permissions.map(({ key, description, holder }) => ({
        key, description, ...(holder ? { holder } : {}),
      })),
      ...(manifest.ownerGrants ? { ownerGrants: manifest.ownerGrants } : {}),
      // #2732: the landings, so the control plane can hold registry.connections to them. Sent on
      // every module, empty when it lands nothing: an absent field is what marks an older CLI.
      connections: (manifest.connections ?? []).map(({ provider, bind }) => ({ provider, ...(bind === 'on-request' ? { bind } : {}) })),
      // #3161: the delegations, so the control plane can hold registry.delegations to them and tell
      // "delegates to nobody" from an older CLI. Sent on every module, empty when it delegates nothing.
      delegations: (manifest.delegations ?? []).map(({ actor, contract, permissions, channels }) => ({
        // D-89 (row 14): a delegation names one app (`actor`) or one contract the vertical offers
        // (`contract`); the control plane refuses a row carrying neither, so both are sent as written.
        ...(actor !== undefined ? { actor } : {}),
        ...(contract !== undefined ? { contract } : {}),
        // #3360: the person's own keys are a form, sent as it is: spread, `'own'` would be three letters.
        permissions: permissions === OWN_KEYS ? OWN_KEYS : [...permissions], ...(channels ? { channels: [...channels] } : {}),
      })),
      // D-89 (row 14 step 3-2): the offers, so the control plane can hold registry.offers to them and
      // read the keys each opens. Sent on every module, empty when it offers nothing.
      offers: (manifest.offers ?? []).map(({ contract, operations, permissions, copied, events }) => ({
        contract, operations: [...operations], permissions: [...permissions],
        ...(copied ? { copied: [...copied] } : {}), ...(events ? { events: [...events] } : {}),
      })),
      // D-89 (Q5): the apps the module names in `peers`, by slug, so the read of the old spellings can see
      // them. Sent on every module, empty when it names none: an absent field is what marks an older CLI.
      peerApps: [...new Set((manifest.peers ?? []).map((p) => p.vertical))],
    })),
    envSpec: spec,
    // #1232: the same import that yields the permission surface already holds every
    // module manifest — the schedules ride out of it with zero extra reads.
    schedules: flattenDeclaredSchedules(mod.permissions),
    freshness: flattenDeclaredFreshness(mod.permissions),
    declaredEvents: declaredEvents.events,
    declaredEventsTruncated: declaredEvents.truncated,
    importDelivery: flattenImportDelivery(mod.permissions),
    declaresAttachments: declaresAttachmentTargets(mod.permissions.modules.map((m) => m.manifest)),
    migrations: flattenDeclaredMigrations(
      mod.permissions,
      typeof mod.__substratKernel?.moduleMigrations === 'function'
        ? (mod.__substratKernel.moduleMigrations as ModuleMigrationsFn)
        : undefined,
    ),
    replay: {
      kernel: mod.__substratKernel ?? null,
      kernelUrl: typeof mod.__substratKernelUrl === 'string' ? mod.__substratKernelUrl : null,
      modules: mod.permissions.modules,
      spineDdl: async () => {
        const ddl = await mod.__substratSpine?.();
        return typeof ddl === 'string' ? ddl : undefined;
      },
    },
    connectors,
  };
}

/**
 * The vertical's connectors (vertical-connectors.md §5.1): `substrat.connectors` names a module
 * exporting `connectors`, a `defineConnectors(...)` value whose `declarations()` is the static half
 * a push carries. Imported as data the way the permission entry is. Undefined when the package
 * names no such module or its declarations are empty.
 */
async function readDeclaredConnectors(dir: string, entry: unknown): Promise<VerticalConnectorDeclaration[] | undefined> {
  if (entry === undefined) return undefined;
  if (typeof entry !== 'string' || entry.length === 0) {
    throw new Error(
      `${basename(resolve(dir))}/package.json declares \`substrat.connectors\` as ${JSON.stringify(entry)}, ` +
        `not a path. Point it at the module that exports \`connectors = defineConnectors(...)\`.`,
    );
  }
  const entryPath = join(dir, entry);
  if (!existsSync(entryPath)) throw new Error(`substrat.connectors points at "${entry}", which does not exist under ${dir}.`);
  let mod: { connectors?: { declarations?: unknown } };
  try {
    mod = await importBundledAsData<typeof mod>(dir, 'connectors', `export * from ${JSON.stringify(resolve(entryPath))};\n`);
  } catch (e) {
    throw new Error(
      `substrat.connectors points at "${entry}", which could not be bundled and imported as data — ` +
        `the connectors module must be importable without a live host (no worker-only imports on the ` +
        `path it pulls in, no import-time side effects).\n${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const declarations = mod.connectors?.declarations;
  if (typeof declarations !== 'function') {
    throw new Error(
      `${entry} exports no \`connectors\` with a \`declarations()\`. Export ` +
        `\`const connectors = defineConnectors({ … })\` from @substrat-run/vertical-host/connectors.`,
    );
  }
  let raw: unknown;
  try {
    raw = (declarations as () => unknown).call(mod.connectors);
  } catch (e) {
    throw new Error(`${entry}: \`connectors.declarations()\` threw.\n${e instanceof Error ? e.message : String(e)}`);
  }
  const parsed = verticalConnectorDeclarations.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);
    throw new Error(`${entry} declares connectors a push cannot carry:\n${issues.join('\n')}`);
  }
  return parsed.data.length > 0 ? parsed.data : undefined;
}

/**
 * #2993 part 4: the declared scope types as the control plane judges them at push
 * (`pushedScopeTypeProblems`), so a refusal costs no upload: they hold together, and each type's
 * stores are scope stores `runtimeNeeds` declares, every one of them in some type. A vertical that
 * declares no types is asked nothing.
 */
function assertScopeTypesPushable(
  vertical: string,
  manifest: Parameters<typeof pushedScopeTypeProblems>[0],
): void {
  const problems = pushedScopeTypeProblems(manifest);
  if (problems.length === 0) return;
  throw new Error(`${vertical}: the declared scope types cannot be pushed:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
}

/**
 * vertical-connectors.md §7.1, the refusals the static half allows: a standing grant the registry
 * does not declare or reserves to a system principal (`pushedConnectorProblems`, the check the
 * control plane repeats), and a routed event type no module of the vertical declares it emits.
 */
function assertConnectorsAdmissible(
  vertical: string,
  entry: string,
  connectors: readonly VerticalConnectorDeclaration[],
  registry: PermissionRegistry,
  permissions: PermissionsInput,
  outbound: readonly string[],
): void {
  const emitted = new Set(permissions.modules.flatMap((m) => (m.manifest.events?.emits ?? []).map((e) => e.type as string)));
  const problems = [
    ...pushedConnectorProblems({ connectors, registry, outbound }),
    ...connectors.flatMap((c) =>
      c.events.filter((t) => !emitted.has(t)).map((t) => `connector ${c.provider} routes ${t}, which no module of ${vertical} declares it emits`),
    ),
  ];
  if (problems.length === 0) return;
  throw new Error(
    `${vertical}: ${entry} declares connectors a push cannot carry:\n${problems.map((p) => `  - ${p}`).join('\n')}\n` +
      `Remedy: a standing grant must be a key a module declares and does not reserve (\`holder: 'system'\`); ` +
      `a routed event must be one a module's manifest lists under \`events.emits\`; ` +
      `a secret field names the hosts its value may be sent to, \`sentTo: { hosts: ['api.provider.example'] }\`, ` +
      `each one in package.json \`substrat.outbound\` (D-81).`,
  );
}

/** The declared permission surface alone — `deriveDeclaredSurface` for the callers that
 *  want only the registry (D-41). */
export async function deriveRegistry(dir: string): Promise<PermissionRegistry> {
  return (await deriveDeclaredSurface(dir)).registry;
}

/**
 * Which `envSpec` a push ships (#1206). The code-side declaration (the entry's `envSpec`
 * export — `src/manifest.ts`, re-exported) is canonical when it exists: it is the copy the
 * worker actually reads at runtime (`resolveEnvSpec(manifest.envSpec, env)`), so a key
 * declared only there used to be a key nobody could ever set — the settings form is rendered
 * from what the push uploads, and the push read only package.json. Deriving closes that.
 *
 * A vertical that has NOT adopted the export keeps the pre-#1206 behaviour: package.json
 * `substrat.envSpec` ships, unchanged. One that has adopted it and still carries the
 * package.json copy is refused on drift rather than warned: the duplicated copy silently
 * losing a key is the exact defect, and a warning in CI logs is a diff surfaced nowhere.
 * An identical leftover copy passes with a note, so adoption is a two-step that cannot
 * wedge a release between its steps.
 */
export function resolveDeclaredEnvSpec(
  derived: EnvVarSpec[] | undefined,
  pkgCopy: readonly unknown[] | undefined,
  log: (message: string) => void = console.log,
): readonly unknown[] | undefined {
  if (!derived) return pkgCopy;
  if (pkgCopy !== undefined) {
    let pkgParsed: EnvVarSpec[] | undefined;
    try {
      pkgParsed = Array.isArray(pkgCopy) ? pkgCopy.map((e) => envVarSpec.parse(e)) : undefined;
    } catch {
      pkgParsed = undefined;
    }
    if (!pkgParsed || stableStringify(pkgParsed) !== stableStringify(derived)) {
      const keysOf = (s: EnvVarSpec[] | undefined) => new Set((s ?? []).map((e) => e.key));
      const code = keysOf(derived);
      const pkg = keysOf(pkgParsed);
      const onlyCode = [...code].filter((k) => !pkg.has(k));
      const onlyPkg = [...pkg].filter((k) => !code.has(k));
      const detail =
        onlyCode.length || onlyPkg.length
          ? [
              onlyCode.length ? `only in the code declaration: ${onlyCode.join(', ')}` : '',
              onlyPkg.length ? `only in package.json: ${onlyPkg.join(', ')}` : '',
            ]
              .filter(Boolean)
              .join('; ')
          : 'same keys, differing content';
      throw new Error(
        `envSpec is declared twice and the copies disagree (${detail}). The code declaration ` +
          `(the \`envSpec\` export beside \`permissions\`) is what ships — delete ` +
          `package.json's \`substrat.envSpec\` block, which no longer does anything.`,
      );
    }
    log('note: package.json `substrat.envSpec` duplicates the code declaration — it is ignored and can be deleted.');
  }
  return derived;
}

/**
 * The permission digest (D-39): a content hash of the vertical's declared permission surface —
 * what the promotion checkpoint compares to fire "permissions changed". A pure function of the
 * registry CONTENT (formatting-independent), so it moves iff a key, description, role, or grant
 * shape moves. `permissionDigestOf`, the one function the control plane also stores by.
 */
export async function permissionDigest(registry: PermissionRegistry): Promise<string> {
  return permissionDigestOf(registry);
}

/** The declared permission surface as `substrat push --check` reports it: the registry the
 *  push would ship, and the digest the promotion checkpoint would compare. */
export interface PermissionSurface {
  readonly registry: PermissionRegistry;
  /** `digests.permission` — moves iff a key, description, role or grant shape moves. */
  readonly digest: string;
  /** The code-side `envSpec` declaration, when the entry exports one (#1206) — already
   *  checked against any leftover package.json copy, so a drift threw before this existed. */
  readonly envSpec?: readonly EnvVarSpec[];
  /** Every module's declared schedules (#1232), for `--check`'s sweeper check (#1646). Not
   *  part of the `--json` artifact, which names its fields one by one. */
  readonly schedules?: DeployManifest['schedules'];
}

/**
 * The push's permission preflight, on its own (#1205).
 *
 * Everything a push does to the declared surface — resolve `package.json`
 * `substrat.permissions`, bundle the entry, import it, derive the registry, hash it — happens
 * before any credential is needed and touches no network. A vertical that wants that as a CI
 * gate was reaching it by deep-importing `dist/push.js`, which is not a public surface: no
 * `exports` map declares it, so any file move breaks a consumer nothing upstream knows about.
 * The alternative — a second implementation of the derivation — is the two-descriptions defect
 * this whole area exists to remove. So the gate is the CLI's own command, and the internals
 * stay internal.
 *
 * Every failure is a throw carrying its own remedy (see `deriveRegistry`): a missing pointer,
 * a pointer naming a file that has moved, an entry that stopped exporting `permissions`, and
 * an entry that cannot be imported outside the vertical's runtime. The CLI's top-level handler
 * turns each into a non-zero exit, which is what makes this usable as a gate.
 */
export async function checkPermissionSurface(
  dir: string,
  dataLoss: { readonly require?: boolean; readonly log?: (message: string) => void } = {},
  /** The slug the push would deploy as, so a scope store's driver is judged for it as a push judges it. */
  vertical?: string,
  /** The registry the scope stores are judged against; the built-in one when absent (#2813). */
  drivers?: readonly StoreDriverRegistration[],
): Promise<PermissionSurface> {
  const { registry, modules, envSpec: derived, schedules, replay, declaresAttachments } = await deriveDeclaredSurface(dir, vertical);
  // The data-loss replay (#2321) a push makes, so `--check` is still the whole local gate. Its
  // narration goes where the caller's other notes go (stderr under `--json`).
  await checkMigrationDataLoss(replay, { require: dataLoss.require, log: dataLoss.log });
  // The declared-store check a push makes (#2812): a scope store whose driver is not registered,
  // or does not serve this vertical (D-67), is refused here too. A tree with no deploy config
  // declares no bindings to judge.
  const needs = readRuntimeNeeds(dir);
  const cfg = deployConfigIfAny(dir);
  const stores = manifestStoresOf(needs, declaresAttachments);
  assertDeclaredScopeStores({
    ...storeNamesOfBindings(cfg ? declaredStoresOf(cfg).bindings : []),
    tenantStores: stores.tenantStores,
    blobStores: stores.blobStores,
    scopeStores: needs?.scopeStores,
    ...(vertical ? { vertical } : {}),
    ...(drivers ? { drivers } : {}),
  });
  assertScopeTypesPushable(basename(resolve(dir)), { registry, modules, scopeStores: needs?.scopeStores });
  // The envSpec drift check (#1206) runs here too, so `--check` in CI refuses the drift a push
  // would. The lockfile one (#2959) reads a snapshot, so `--check` collects it in the CLI
  // (`checkSourceSnapshot`). The duplicate-copy note is push-time chatter, not part of the check artifact.
  const envSpec = resolveDeclaredEnvSpec(derived, readVerticalMeta(dir).envSpec, () => {});
  return {
    registry,
    digest: await permissionDigest(registry),
    ...(derived ? { envSpec: envSpec as readonly EnvVarSpec[] } : {}),
    ...(schedules ? { schedules } : {}),
  };
}

/**
 * Render a checked surface for a human reading CI output: every key with the module(s) that
 * declare it and its description, every role with the keys it holds, every entity-grant shape,
 * then the digest. Sorted throughout (`buildPermissionRegistry` guarantees it), so two runs of
 * the same tree produce byte-identical text and a diff between them is a real surface change.
 */
export function formatPermissionSurface(surface: PermissionSurface, label?: string): string {
  const { registry, digest } = surface;
  const lines: string[] = [];
  const counts = [
    `${registry.permissions.length} key(s)`,
    `${registry.roles.length} role(s)`,
    `${registry.entityGrants.length} entity-grant shape(s)`,
  ].join(', ');
  lines.push(`permission surface${label ? ` — ${label}` : ''}: ${counts}`);
  const width = Math.max(0, ...registry.permissions.map((p) => p.key.length));
  lines.push('', 'keys:');
  if (registry.permissions.length === 0) lines.push('  (none declared)');
  for (const p of registry.permissions) {
    const held = p.holder === 'system' ? '  (reserved to a system principal)' : '';
    lines.push(`  ${p.key.padEnd(width)}  [${p.declaredBy.join(', ')}]  ${p.description}${held}`);
  }
  lines.push('', 'roles:');
  if (registry.roles.length === 0) lines.push('  (none declared)');
  for (const r of registry.roles) {
    lines.push(`  ${r.key}  (${r.source}${r.holder === 'system' ? ', system-held' : ''}, ${r.permissions.length} key(s))`);
    for (const key of r.permissions) lines.push(`    ${key}`);
  }
  if (registry.entityGrants.length > 0) {
    lines.push('', 'entity grants:');
    for (const g of registry.entityGrants) {
      lines.push(`  ${g.entityType}: ${g.permissions.join(', ')}`);
    }
  }
  // #2316: the key every connection of a provider is granted, which the digest also covers.
  if (registry.connections?.length) {
    lines.push('', 'connection landings:');
    for (const l of registry.connections) {
      lines.push(`  ${l.provider}: ${l.operation} holding ${l.permission}`);
    }
  }
  // A vertical-defined connector's standing grants, which the digest also covers.
  if (registry.connectors?.length) {
    lines.push('', 'connector standing grants:');
    for (const c of registry.connectors) {
      lines.push(`  ${c.provider}: ${c.grants.length ? c.grants.join(', ') : '(none)'}${c.reachesTypedHost ? `; ${REACHES_TYPED_HOST_NOTE}` : ''}`);
    }
  }
  if (surface.envSpec) {
    lines.push('', `env keys (code-declared, #1206): ${surface.envSpec.length}`);
    for (const e of surface.envSpec) {
      lines.push(`  ${e.key}${e.required ? '  (required)' : ''}${e.secret ? '  (secret)' : ''}`);
    }
  }
  lines.push('', `digest: ${digest}  (digests.permission — the promotion checkpoint compares this)`);
  return lines.join('\n');
}

/**
 * The MIME type a static file is SERVED as (#340). Cloudflare attaches the `Content-Type` of
 * each uploaded part and replays it on every request, so this table is the vertical's served
 * content types — not a guess the runtime re-derives. Unknown extensions fall back to
 * `application/octet-stream`, which browsers download rather than mis-execute.
 */
const ASSET_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export function assetContentType(path: string): string {
  return ASSET_CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/** Every regular file under `dir`, recursively, as absolute paths (sorted for determinism). */
function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    // `statSync` (not lstat) so a symlinked build output is followed like any other file;
    // a symlink loop surfaces as an ELOOP from the walk rather than silently expanding.
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else if (st.isFile()) out.push(full);
  }
  return out;
}

/** A collected static file: its manifest row and the bytes that ride the upload. */
export interface CollectedAsset {
  entry: AssetEntry;
  content: Buffer;
}

/**
 * Read the vertical's built static files and content-address them (#340) — the substrate
 * side of Cloudflare's asset manifest. Runs AFTER the build (the directory is build output),
 * on the builder's own machine, so reading it is not a trust boundary; the control plane
 * re-derives every hash from the bytes it receives regardless.
 *
 * Paths are `/`-rooted and `/`-separated on every OS: the manifest key is a URL path, not a
 * filesystem path, and a Windows push must produce the same manifest as a Linux one or the
 * two would not dedup against each other.
 */
export async function collectAssets(root: string, need: AssetsNeed): Promise<CollectedAsset[]> {
  const dir = join(root, need.directory);
  if (!existsSync(dir)) {
    throw new Error(
      `substrat.runtimeNeeds.assets.directory points at "${need.directory}", which does not exist under ${root}. ` +
        `It is BUILD output — make sure runtimeNeeds.build (or the wrangler build command) produces it.`,
    );
  }
  const files = walkFiles(dir);
  const collected: CollectedAsset[] = [];
  for (const file of files) {
    const path = '/' + relative(dir, file).split('\\').join('/');
    const content = readFileSync(file);
    collected.push({
      entry: {
        path,
        hash: await assetHash(new Uint8Array(content), path),
        size: content.length,
        contentType: assetContentType(path),
      },
      content,
    });
  }
  return collected;
}

/** A tiny JSONC reader: strip // and block comments, then JSON.parse. */
function readJsonc(path: string): Record<string, unknown> {
  const raw = readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  return JSON.parse(raw) as Record<string, unknown>;
}

/**
 * The Substrat→Cloudflare mapping (D-38): derive the wrangler config a `runtimeNeeds`
 * vertical never authors. The result feeds BOTH the bundler (written to disk, passed via
 * `--config`) and the manifest extraction below — one object, so what we bundle and what
 * we declare cannot drift. The compatibility date is the platform's RUNTIME_BASELINE;
 * a builder states needs, not substrate config.
 *
 * `assets` is deliberately NOT emitted here (#340) even though `runtimeNeeds.assets` exists:
 * wrangler's job in a push is to bundle the worker, and the static files are read straight
 * from the declared directory by `collectAssets` afterwards. Handing wrangler an assets block
 * it would only re-walk buys nothing and puts a second, differently-implemented manifest on
 * the path to the same upload.
 */
export function wranglerConfigFor(needs: RuntimeNeeds): Record<string, unknown> {
  return {
    // wrangler requires a name; the real identity is the platform's deploymentRef.
    name: 'substrat-vertical',
    main: needs.entry,
    compatibility_date: RUNTIME_BASELINE,
    compatibility_flags: needs.needsNodeCompat ? ['nodejs_compat'] : [],
    workers_dev: false,
    ...(needs.build ? { build: { command: needs.build } } : {}),
    ...(needs.stores.length
      ? {
          durable_objects: {
            bindings: needs.stores.map((s) => ({ name: s.binding, class_name: s.class })),
          },
          migrations: [{ tag: 'v1', new_sqlite_classes: needs.stores.map((s) => s.class) }],
        }
      : {}),
  };
}

/**
 * The static-assets need for this push (#340), from EITHER vocabulary: `runtimeNeeds.assets`
 * (D-38, the substrate form) or a hand-authored wrangler.jsonc `assets` block, whose keys are
 * Cloudflare's snake_case. One function so both paths land on the same parsed shape and the
 * manifest cannot depend on which config style the vertical uses.
 *
 * An `assets.binding` (programmatic `env.ASSETS.fetch(...)` from worker code) is REFUSED
 * rather than dropped: it is a real binding, it is not on the §4 allowlist, and silently
 * ignoring it would ship a worker whose `env.ASSETS` is undefined at runtime — a deploy that
 * looks successful and 500s on first request. Serving files needs no binding.
 */
export function readAssetsNeed(
  cfg: Record<string, unknown>,
  needs: RuntimeNeeds | undefined,
): AssetsNeed | undefined {
  if (needs) return needs.assets;
  const raw = cfg.assets as Record<string, unknown> | undefined;
  if (!raw) return undefined;
  if (raw.binding) {
    throw new Error(
      `wrangler.jsonc declares assets.binding "${String(raw.binding)}" — a hosted app serves its ` +
        `static files from the edge and cannot bind them for programmatic reads (self-serve-deploy.md §4.1). ` +
        `Drop the binding; \`directory\` alone is what serves the files.`,
    );
  }
  return assetsNeed.parse({
    directory: raw.directory,
    ...(raw.html_handling !== undefined ? { htmlHandling: raw.html_handling } : {}),
    ...(raw.not_found_handling !== undefined ? { notFoundHandling: raw.not_found_handling } : {}),
    ...(raw.run_worker_first !== undefined ? { runWorkerFirst: raw.run_worker_first } : {}),
  });
}

/** The vertical's `substrat.runtimeNeeds` block, parsed — or undefined for the wrangler.jsonc path. */
export function readRuntimeNeeds(dir: string): RuntimeNeeds | undefined {
  let raw: unknown;
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      substrat?: { runtimeNeeds?: unknown };
    };
    raw = pkg.substrat?.runtimeNeeds;
  } catch {
    return undefined;
  }
  return raw === undefined ? undefined : runtimeNeeds.parse(raw);
}

/**
 * A string literal as `maskSource` left it: the quotes stand, the body is blank.
 *
 * The scanner is `boundary-lint`'s own, reused rather than rewritten — it already blanks
 * comments, string bodies and regex literals for R7 and R8, and a second hand-rolled lexer
 * here would be one more thing that has to agree with it about regex-versus-division. The
 * mask is what makes this readable at all: a raw-text regex over source cannot tell an
 * import from a line that merely quotes one, so `// import './assets.generated.js'` and
 * `const help = "import './assets.generated.js'"` would both have granted the exemption
 * below. Against the masked copy neither can — a comment and a string body are blank there,
 * and a regex literal is blanked whole, so `/['"]/` cannot open a string.
 *
 * What the mask keeps is POSITION: same length, same offsets. So a specifier matched here is
 * read straight back out of the original source, between the quotes the match found.
 */
const MASKED_LITERAL = String.raw`(['"\`])\s*?\1`;

/**
 * A literal in import position, one pattern per form the language actually has.
 *
 * Split rather than one alternation because the forms differ in what may sit around the
 * keyword, and a laxer shape reads an ordinary call as an import: `from` in an import takes
 * no parenthesis (`from('./x')` is a method call), and `require` in an import is never a
 * member (`loader.require('./x')` is somebody's loader). The `(?<![.$\w])` guard is what
 * keeps `x.from`/`myRequire` out; `import` needs it too, though only against an identifier
 * ending in it, since the word itself is reserved.
 */
/** `import x from './a'`, `export * from './a'` — no parenthesis, ever. */
const FROM_LITERAL = new RegExp(String.raw`(?<![.$\w])from\s*` + MASKED_LITERAL, 'g');
/** `import './a'` and `import('./a')`. */
const IMPORT_LITERAL = new RegExp(String.raw`(?<![.$\w])import\s*\(?\s*` + MASKED_LITERAL, 'g');
/** `require('./a')` — parenthesised, and not a method on something. */
const REQUIRE_LITERAL = new RegExp(String.raw`(?<![.$\w])require\s*\(\s*` + MASKED_LITERAL, 'g');
/** The `import`/`export` keyword a `from` belongs to — the LAST one before it. */
const IMPORT_KEYWORD = /(?<![.$\w])(?:import|export)\b/g;

/** The specifier this match found, read out of the UNMASKED source: the match's own quote
 *  opens it (nothing before it in any of the patterns above can be one) and ends it. */
function specifierOf(source: string, m: RegExpExecArray): string {
  const open = m.index + m[0].indexOf(m[1]!);
  return source.slice(open + 1, m.index + m[0].length - 1);
}

/** What stands between the declaration's keyword and its `from`, or undefined if no keyword
 *  precedes it (which is not a declaration this understands). */
function clauseBefore(code: string, at: number): string | undefined {
  const prefix = code.slice(0, at);
  let last: RegExpExecArray | undefined;
  for (const m of prefix.matchAll(IMPORT_KEYWORD)) last = m;
  return last ? prefix.slice(last.index + last[0].length) : undefined;
}

/**
 * Is this the clause of a declaration TypeScript ERASES — `import type … from`,
 * `export type … from`, or one whose every named binding is `type`-prefixed?
 *
 * Such a declaration names the module without importing anything at runtime, so it is not
 * evidence that the worker serves the app: the emitted JavaScript has no reference to the
 * inlined-assets module at all.
 */
function isTypeOnlyClause(clause: string): boolean {
  const c = clause.trim();
  if (/^type\b/.test(c)) return true;
  const named = /^\{([^}]*)\}$/.exec(c);
  if (!named) return false;
  const bindings = named[1]!.split(',').map((b) => b.trim()).filter(Boolean);
  return bindings.length > 0 && bindings.every((b) => /^type\b/.test(b));
}

/** The specifier of the inlined-assets module, with or without an extension — TypeScript
 *  source writes it as `.js`, as `.ts`, or bare, and it may sit in a subdirectory. */
const INLINED_ASSETS_SPECIFIER = /(?:^|\/)assets\.generated(?:\.[cm]?[jt]sx?)?$/;

/** Does this module import the inlined-assets module? */
function importsInlinedAssets(source: string): boolean {
  const code = maskSource(source);
  const isTheModule = (m: RegExpExecArray): boolean =>
    INLINED_ASSETS_SPECIFIER.test(specifierOf(source, m));
  for (const m of code.matchAll(FROM_LITERAL)) {
    if (!isTheModule(m)) continue;
    // The only form that can be erased: `import type … from './assets.generated.js'` names
    // the module and imports nothing. Anything the clause scan cannot read is treated as a
    // real import — the conservative direction here is to keep refusing, not to exempt.
    const clause = clauseBefore(code, m.index);
    if (clause !== undefined && isTypeOnlyClause(clause)) continue;
    return true;
  }
  for (const pattern of [IMPORT_LITERAL, REQUIRE_LITERAL]) {
    for (const m of code.matchAll(pattern)) if (isTheModule(m)) return true;
  }
  return false;
}

/**
 * Does the worker serve its front end from an inlined-assets module — the pre-#340 pattern,
 * where a generated module holds the built bytes and `src/` serves them?
 *
 * Two pieces of evidence, and the second one is why this is a function (#1209). The
 * generated module itself is BUILD OUTPUT and normally gitignored, while `assertUiIsServed`
 * deliberately runs before the declared build — so on a fresh checkout, which is every CI
 * run, the file simply is not there yet and the exemption missed a UI it would in fact have
 * served. The import is the durable half: the worker's own source names the module, and
 * that source is committed. Either one is enough.
 */
function servesInlinedAssets(src: string): boolean {
  if (!existsSync(src)) return false;
  const files = walkFiles(src);
  if (files.some((f) => /assets\.generated\.[cm]?[jt]s$/.test(f))) return true;
  return files.some((f) => {
    if (!/\.[cm]?[jt]sx?$/.test(f)) return false;
    try {
      return importsInlinedAssets(readFileSync(f, 'utf8'));
    } catch {
      return false;
    }
  });
}

/**
 * The UI-reachability preflight (#881): a scaffolded `app/` that the manifest never
 * declares ships a vertical whose front end is real, tested, and answers 404 at its own
 * hostname.
 *
 * Every gate that runs before this one is blind to it by construction. `pnpm test` never
 * touches `server.ts`, `boundary-lint` has no opinion about static files, and the push
 * itself must stay legal for a vertical that genuinely has no UI — so this is the only
 * point where both halves are visible at once: SPA source in the tree, and nothing in the
 * manifest that would build or serve it.
 *
 * It refuses only where the UI is PROVABLY unreachable, so that a refusal is never a
 * guess:
 *   - `app/index.html` exists — Vite's own entry marker, and what the playbook scaffolds.
 *   - no `assets` in EITHER vocabulary (runtimeNeeds or a hand-authored wrangler.jsonc),
 *     so nothing is uploaded to the runtime's asset store.
 *   - no inlined-assets module under `src/` — the pre-#340 base64 pattern serves its files
 *     from the worker and therefore declares nothing, correctly (`servesInlinedAssets`).
 *
 * `--allow-unserved-ui` is the deliberate override for the case this cannot see from the
 * tree alone: an `app/` that is a mock, a fixture, or built and deployed by somebody else.
 */
export function assertUiIsServed(
  dir: string,
  needs: RuntimeNeeds | undefined,
  assets: AssetsNeed | undefined,
  allowUnservedUi = false,
): void {
  if (allowUnservedUi || assets) return;
  if (!existsSync(join(dir, 'app', 'index.html'))) return;
  if (servesInlinedAssets(join(dir, 'src'))) return;
  throw new Error(
    [
      'this app has a UI (app/index.html) that nothing in the push would serve.',
      '',
      '  A front end ships as NATIVE assets: `substrat push` runs the declared build,',
      '  hashes the output and uploads it to the runtime\'s asset store. Undeclared, the',
      '  directory is never built, never uploaded, and the deployed app answers the',
      '  API on /api/* and 404s on / — a deploy that looks entirely successful.',
      '',
      '    "substrat": {',
      '      "runtimeNeeds": {',
      '        "build": "vite build app",',
      '        "assets": {',
      '          "directory": "app/dist",',
      '          "notFoundHandling": "single-page-application",',
      '          "runWorkerFirst": ["/api/*", "/internal/*"]',
      '        }',
      '      }',
      '    }',
      '',
      '  `runWorkerFirst` must list EVERY worker-owned prefix: with',
      '  single-page-application handling, a prefix missing from it answers index.html,',
      '  so the app reports parse errors where it should report denials.',
      '',
      '  `app/` is part of this app\'s one package: its dependencies sit in the root',
      '  package.json, so the root `pnpm install` installs them, and never in a project',
      '  with its own lockfile (#4656).',
      '',
      '  If the app is deliberately not part of this deploy — a mock, a fixture, or built',
      '  elsewhere — push with --allow-unserved-ui to say so.',
      ...(needs ? [] : ['', '  (This app authors wrangler.jsonc; the assets block goes there instead.)']),
    ].join('\n'),
  );
}

/**
 * Whether a nested lockfile REFUSES the push (#4656). It warns for now: the scaffold and the docs
 * once told builders to run `npm --prefix app install`, which writes exactly such a lockfile, so
 * the first release carrying the check must not turn that advice into a refusal. Flip this to
 * `true` in the release after, and the warning below becomes the refusal with the same text.
 */
const NESTED_LOCKFILE_REFUSED = false;

/** The lockfiles that make the directory holding one a package manager project of its own. */
const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']);

/**
 * A vertical is one pnpm package with one lockfile (#4656). A lockfile BELOW the vertical's root
 * makes its directory a separate project: the root `pnpm install` leaves it empty, so the next
 * machine fails on a missing dependency, its install follows none of the root's pnpm policy, and
 * a build that installs it by hand (`npm --prefix app install`) passes on the platform, so nothing
 * else says it is wrong. The root's own lockfile is the push's to judge (#2959), not this one's.
 *
 * Skipped: `node_modules` (dependencies ship their own) and every dot directory (`.git`, a tool's
 * cache). Symlinks are not followed, so a linked package elsewhere is not read as part of the tree.
 */
export function assertNoNestedLockfile(dir: string, warn: (message: string) => void = console.warn): void {
  const found: string[] = [];
  const walk = (at: string, nested: boolean): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
        walk(join(at, entry.name), true);
      } else if (nested && entry.isFile() && LOCKFILES.has(entry.name)) {
        found.push(relative(dir, join(at, entry.name)).split('\\').join('/'));
      }
    }
  };
  walk(dir, false);
  if (found.length === 0) return;
  found.sort();
  const lines = found.map((file) => {
    const owner = dirname(file);
    return `  ${file} makes ${owner}/ a separate project that the app's root \`pnpm install\` does not install.`;
  });
  const message = [
    `an app is one pnpm package with one lockfile, and this one has ${found.length === 1 ? 'a second' : 'more'}:`,
    '',
    ...lines,
    '',
    "  Move its dependencies into the root package.json and build it from the root (for an app/,",
    '  `"build": "vite build app"`), or list it in the app\'s pnpm-workspace.yaml as a member.',
    '  Then delete its lockfile and run `pnpm install` at the root.',
  ];
  if (NESTED_LOCKFILE_REFUSED) throw new Error(message.join('\n'));
  warn(
    ['warning: ' + message[0], ...message.slice(1), '', '  This only warns in this release; a later version of the CLI refuses the push.'].join('\n'),
  );
}

/**
 * The layer rules, run on the way out (#955).
 *
 * Every mechanical rule the platform advertises — R2's ambient-env ban (#862), R5's private
 * tables, R6's clock, R7's engine-catch, R4's spine — lives in `boundary-lint`, which until
 * now ran only in THIS repo's CI and in the builder studio. A vertical developed anywhere
 * else reached production having been checked by nothing: `substrat push` built the bundle,
 * uploaded it, and the control plane admitted it. That made the rules advisory for every
 * real customer, which is the opposite of the claim CLAUDE.md makes for them.
 *
 * So the push is the gate. It runs on the SOURCE tree, before the wrangler build, because
 * that is where the rules are legible and because a refusal is worth more in a second than
 * at the end of a build the vertical was going to ship broken anyway. This is the builder's
 * own machine — the same trust position `deriveRegistry` already runs in — not a platform-
 * side check over the uploaded bundle; that one is a separate question, tracked in #861.
 *
 * Two shapes deliberately do NOT refuse:
 *
 *   - No module code found. `boundary-lint`'s own CLI exits 2 here, and it is right to: a
 *     linter invoked directly and told to check a tree it cannot find has failed at its job.
 *     A push has not — the layout may simply not be one auto-detection knows, and refusing
 *     would make `substrat push` unusable for a project whose only fault is an unusual
 *     directory. It prints what it did instead, so the absence is visible rather than a
 *     green light.
 *   - Engines declared but unresolvable (R5's ownership map is empty). Same reasoning, and
 *     the note says what went unchecked.
 *
 * `--skip-lint` is the escape hatch, and it says out loud that the push was ungated — a
 * flag that silently weakens a gate is a flag that becomes the default in someone's CI.
 *
 * CALLED TWICE, ON PURPOSE. `cli.ts` runs it as the FIRST thing a push does — before the
 * registry round-trip that picks the next version — so a violating tree costs one local
 * scan and not a network error standing where the diagnostic should be. `push()` runs it
 * too, so the gate belongs to the push rather than to one command's argument handling.
 *
 * The RECEIPT is how those two stop being two scans and two all-clears. It is deliberately
 * not a cache: nothing is remembered between calls, so a tree that changes is re-checked,
 * and only a caller passing back the receipt it just got for THIS directory — the CLI's own
 * handoff, three statements later — skips the second run. A `push()` reached any other way
 * lints, which is the behaviour that matters: the platform does not lint the uploaded
 * bundle (#861), so the CLI's own check is the only one there is.
 */
export interface LayerRulesChecked {
  /** The absolute directory this check covered. */
  readonly root: string;
  /**
   * What the check found — the value that rides the push as `origin.gate`, so the platform
   * records it on the version (#955). `skipped` (`--skip-lint`) and `none` (no module code
   * found) both mean nothing was checked, and are carried because a receipt that cannot say
   * so is a receipt that launders the bypass: handed to a `push()` that did NOT ask to skip,
   * it would stand in for a check that never ran, and without even the ungated notice.
   */
  readonly gate: NonNullable<VersionOrigin['gate']>;
}

/**
 * `log` is where the gate's own narration goes, and it is a parameter because one caller
 * needs it off stdout: `substrat push --check --json` prints the registry as the ONLY thing
 * on stdout, so a redirect into a file is a usable artifact. Everything else takes the
 * default and reads exactly as before.
 */
export function assertLayerRules(
  dir: string,
  skipLint = false,
  log: (message: string) => void = console.log,
): LayerRulesChecked {
  const root = resolve(dir);
  if (skipLint) {
    log('note: --skip-lint — the layer rules were NOT checked; this push is ungated');
    return { root, gate: 'skipped' };
  }
  const config = loadBoundaryLintConfig(root);
  const packages = resolvePackages(root, config);
  const linted = packages.filter((p) => p.lint);
  if (linted.length === 0) {
    log(
      'note: boundary-lint found no module code to check (expected `src/`, or a ' +
        '`boundary-lint.config.json` naming it) — this push is ungated',
    );
    return { root, gate: 'none' };
  }
  if (packages.every((p) => p.lint) && declaredEngines(root, config).length > 0) {
    log(
      'note: published modules are declared but none resolved under node_modules/@substrat-run — ' +
        'R5 (tables private) checked nothing this push',
    );
  }
  const olderLint = boundaryLintOlderNote(installedBoundaryLintVersion(root), bundledBoundaryLintVersion());
  if (olderLint) log(olderLint);
  const found = lint(root, config);
  // R10 (#1746) is reported, not refused: a worker that does not mount `invocationLog` first
  // deploys fine and simply writes nothing the dashboard's logs can attribute, which is a
  // defect to fix and not unsafe code to stop. `substrat-boundary-lint` in CI still fails on it.
  const unlogged = found.filter((v) => v.rule === 'R10');
  // A warning (R14 in an app that declares no client, D-95) is said and never refused.
  const warned = found.filter((v) => v.rule !== 'R10' && v.warning);
  const violations = found.filter((v) => v.rule !== 'R10' && !v.warning);
  if (warned.length > 0) log([`warning: ${warned.length} layer-rule warning(s):`, formatViolations(warned)].join('\n'));
  if (unlogged.length > 0) {
    log(
      [
        `warning: this app's dashboard logs will be empty (${unlogged.length} app file(s)):`,
        formatViolations(unlogged),
        "  Mount it as the first registration: app.use('*', invocationLog<Env>({ routerSecret: (env) => env.ROUTER_SECRET }));",
      ].join('\n'),
    );
  }
  if (violations.length === 0) {
    log(`boundary-lint: all layer rules hold (${linted.length} package(s))`);
    return { root, gate: 'passed' };
  }
  throw new Error(
    [
      `${violations.length} layer-rule violation(s) — this app cannot be pushed.`,
      '',
      formatViolations(violations),
      '',
      '  These are the rules the platform enforces mechanically: data access is ctx.sql,',
      '  capabilities come from ctx, another module\'s tables are private, time is ctx.now(),',
      '  and an error from a published module is caught only inside ctx.atomic. Run',
      '  `npx substrat-boundary-lint --verbose` for what was checked, or push with',
      '  --skip-lint to deploy ungated code deliberately.',
    ].join('\n'),
  );
}

/**
 * Declared schedules, and something to run them (#1646, #1902).
 *
 * A vertical's modules — its own, and every engine it composes — may declare recurring work
 * (`manifest.schedules`). On a hosted deploy nothing runs it but a `defineScopeSweeperDO`
 * class, bound as a Durable Object: the control plane's cron reaches only its own module-less
 * host, and a dispatch script's `triggers.crons` is not honoured. Since #1902 the uploader
 * supplies that class to a vertical whose entry exports none, so what this refuses is the
 * wiring that would still leave the schedules unrun — an own sweeper nothing binds, the
 * platform's names taken by something else, a vertical-host too old to hand the supplied
 * sweeper its host (`sweeperOffence`). This repo's `lint:schedule-sweeper` refuses the same
 * for the verticals in it; an external vertical's only check is this one, on the push.
 *
 * The signals, and why each is the one used:
 *
 *   - SCHEDULES come from the same `definePermissions(...)` import the manifest's `schedules`
 *     field is built from (`deriveDeclaredSurface`), so a schedule an ENGINE declares counts
 *     even though the vertical's source never names it — a text search would miss exactly
 *     that case.
 *   - BINDINGS come from the deploy config the push is about to build with (`cfg`), in either
 *     vocabulary — `runtimeNeeds.stores` or a hand-authored `wrangler.jsonc` — so the check
 *     reads the bindings that will actually be uploaded.
 *   - The EXPORT is read from the worker entry's source (`cfg.main`), following relative
 *     re-exports. The built bundle was considered and rejected: its exports are a list of
 *     names with no mark saying which class is a sweeper, and it cannot be imported to ask
 *     (it imports `cloudflare:workers`) — the source's `defineScopeSweeperDO(...)` call is
 *     the only place that fact is legible. Reading source also lets `push --check` make the
 *     same check with no build at all.
 *
 * What it cannot see is whether an own sweeper's roster is ever filled (`noteScope` from
 * `onProvision`): that is runtime wiring. The platform's sweeper is filled by
 * `mountPlatformSurface` itself.
 *
 * `--allow-unswept-schedules` pushes anyway and says so — for a sweeper wired in a shape this
 * reader does not follow (built by a helper of your own, say), where refusing would be refusing
 * a working deploy.
 */
export function assertSchedulesAreSwept(
  dir: string,
  cfg: Record<string, unknown>,
  schedules: readonly ScheduleRef[] | undefined,
  allow = false,
  log: (message: string) => void = console.log,
  /** The entry's sweeper classes, when the caller has already read them (`sweeperClassesOf`). */
  known?: string[],
): void {
  if (!schedules || schedules.length === 0) return;
  const exportedNames = known ?? sweeperClassesOf(dir, cfg);
  if (!exportedNames) {
    // The build would fail on this anyway; say what this check could not do rather than
    // refusing a sweeper it never got to look for.
    const main = typeof cfg.main === 'string' ? cfg.main : undefined;
    log(
      `note: the worker entry ${main ? `"${main}" ` : ''}was not found — whether a sweeper runs this ` +
        "app's declared schedules was NOT checked",
    );
    return;
  }
  const bindings = declaredStoresOf(cfg).bindings;
  const boundClassNames = bindings
    .filter((b) => b.type === 'durable_object_namespace')
    .map((b) => (b as { class_name?: string }).class_name)
    .filter((c): c is string => Boolean(c));
  const why = sweeperOffence(schedules, {
    exportedNames,
    boundClassNames,
    boundBindingNames: bindings.map((b) => b.name),
    platformCanSupply: platformCanSupplySweeper(dir),
  });
  if (!why) return;
  if (allow) {
    log(
      `warning: --allow-unswept-schedules — this app ${why}
` +
        '  Pushing anyway, as asked: on a hosted deploy these schedules will not fire unless a sweeper you wired some other way runs them.',
    );
    return;
  }
  throw new Error(
    [
      `this app ${why}`,
      '',
      '  An app that exports no `defineScopeSweeperDO` class is given one at upload (#1902):',
      '  its `mountPlatformSurface` hands that sweeper its host and keeps its roster, so there is',
      '  nothing to wire. An app that exports its own keeps it, bound in package.json:',
      '',
      '    "runtimeNeeds": { "stores": [ …, { "binding": "SWEEPER", "class": "SweeperDO" } ] }',
      '',
      "  (or a durable_objects binding and migration in wrangler.jsonc). If a sweeper you wired",
      '  another way already runs these, push with --allow-unswept-schedules to say so.',
    ].join('\n'),
  );
}

/**
 * Does the target control plane supply the scope sweeper (#1902)? A vertical whose entry
 * exports none leaves it to the platform, and a plane from before #1902 supplies nothing —
 * it would accept the version, and the schedules would never fire, with no error anywhere.
 * So the plane must SAY so: every response from a current one lists
 * `PLATFORM_FEATURE_SCOPE_SWEEPER` in `PLATFORM_FEATURES_HEADER` (the capability half of the
 * handshake the CLI version advisory rides). One cheap read of the slug's versions asks; its
 * status does not matter — a 401 or a 404 carries the header too — and silence is a refusal.
 */
export async function assertPlaneSuppliesSweeper(
  opts: { controlPlaneUrl: string; authHeader: Record<string, string>; slug: string },
  allow = false,
  log: (message: string) => void = console.log,
): Promise<void> {
  const res = await planeFor(opts.controlPlaneUrl, opts.authHeader).request(
    `/verticals/${encodeURIComponent(opts.slug)}/versions?limit=1`,
    { method: 'GET' },
  );
  await res.body?.cancel();
  if (planeSupplies(res.headers, PLATFORM_FEATURE_SCOPE_SWEEPER)) return;
  const why =
    `this app declares schedules and exports no sweeper, leaving it to the platform — but the ` +
    `control plane at ${opts.controlPlaneUrl} does not say it supplies one (no '${PLATFORM_FEATURE_SCOPE_SWEEPER}' ` +
    `in its ${PLATFORM_FEATURES_HEADER} header), so it predates #1902 and the schedules would never fire.`;
  if (allow) {
    log(`warning: --allow-unswept-schedules — ${why}\n  Pushing anyway, as asked.`);
    return;
  }
  throw new Error(
    `${why}\n\n  Push again once the platform is updated, or export your own defineScopeSweeperDO class ` +
      '(bound as a store) for this version. --allow-unswept-schedules pushes anyway.',
  );
}

/** The two spellings of `substrat.entry.scopes` whose release carries a scope facet (#3466, Track B). */
export const SUPERVISED_SCOPES: ReadonlySet<string> = new Set(['supervised', 'new-supervised']);
/** The name the generated entry's host reads the supervisor class by, beside `SCOPE`. */
const SUPERVISED_SCOPE_BINDING = 'SCOPE_SUPERVISED';
/** The migration step that creates it: a step of its own, so a local run's existing storage takes it too. */
const SUPERVISED_SCOPE_MIGRATION = 'substrat-supervised-scopes';

/**
 * `substrat.entry.scopes` as package.json spells it, or `substrat.handWrittenEntry.scopes`, the same opt-in for
 * an entry written by hand (hand-written-entry.ts judges it), and which of the two was read. Read here rather
 * than through `entry.ts`, which imports this module.
 */
function readDeclaredScopes(dir: string): { scopes: unknown; key: string; byHand: boolean } {
  const pkgPath = join(resolve(dir), 'package.json');
  const s = existsSync(pkgPath)
    ? (JSON.parse(readFileSync(pkgPath, 'utf8')) as { substrat?: { entry?: { scopes?: unknown }; handWrittenEntry?: { scopes?: unknown } | null } }).substrat
    : undefined;
  return s?.entry === undefined && s?.handWrittenEntry?.scopes === 'new-supervised'
    ? { scopes: s.handWrittenEntry.scopes, key: 'substrat.handWrittenEntry.scopes', byHand: true }
    : { scopes: s?.entry?.scopes, key: 'substrat.entry.scopes', byHand: false };
}
const declaredScopes = (dir: string): unknown => readDeclaredScopes(dir).scopes;

/**
 * Track B: an app that declares `scopes: "new-supervised"` (`substrat.entry`, or `substrat.handWrittenEntry`)
 * runs a second scope class its entry exports. Its binding and its class are added here, to the one config the bundler, the
 * manifest and a local run all read, so the declaration is the only place an app says so. It is the
 * app's own class, as its `ScopeDO` is. Any other app's config comes back as it was.
 */
export function withSupervisedScopeClass(dir: string, cfg: Record<string, unknown>): Record<string, unknown> {
  if (declaredScopes(dir) !== 'new-supervised') return cfg;
  const objects = (cfg.durable_objects ?? {}) as { bindings?: { name: string; class_name: string }[] };
  const bindings = objects.bindings ?? [];
  const migrations = (cfg.migrations ?? []) as { tag: string; new_sqlite_classes?: string[] }[];
  if (bindings.some((b) => b.name === SUPERVISED_SCOPE_BINDING || b.class_name === SUPERVISED_SCOPE_CLASS)) {
    throw new Error(
      `the deploy config binds '${SUPERVISED_SCOPE_BINDING}' or '${SUPERVISED_SCOPE_CLASS}', which ${readDeclaredScopes(dir).key}: "new-supervised" ` +
        'declares by itself. Remove the store from substrat.runtimeNeeds (or wrangler.jsonc).',
    );
  }
  return {
    ...cfg,
    durable_objects: { ...objects, bindings: [...bindings, { name: SUPERVISED_SCOPE_BINDING, class_name: SUPERVISED_SCOPE_CLASS }] },
    migrations: [...migrations, { tag: SUPERVISED_SCOPE_MIGRATION, new_sqlite_classes: [SUPERVISED_SCOPE_CLASS] }],
  };
}

/** Whether the project at `dir` declares supervised scopes (#3466), all of them or the new ones. */
export function declaresSupervisedScopes(dir: string): boolean {
  const scopes = declaredScopes(dir);
  return typeof scopes === 'string' && SUPERVISED_SCOPES.has(scopes);
}

/**
 * #3466: whether the project at `dir` serves its broker through the supervisor
 * (`substrat.entry.broker: "supervised"`), so its release carries the broker's facet. Read here rather
 * than through entry.ts, which imports this module. Whether the declaration holds together (only beside
 * supervised scopes) is `substrat entry`'s to refuse, and the entry check runs before any push.
 */
export function declaresSupervisedBroker(dir: string): boolean {
  const pkgPath = join(resolve(dir), 'package.json');
  if (!existsSync(pkgPath)) return false;
  const s = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { substrat?: { entry?: { broker?: unknown } } }).substrat;
  return s?.entry?.broker !== undefined;
}

/**
 * 25d A: whether the project at `dir` runs its routes in their facet (`substrat.entry.routesFacet`), so
 * its release carries the routes facet. Read here rather than through entry.ts, which imports this
 * module; whether the declaration holds together is `substrat entry`'s to refuse.
 */
export function declaresRoutesFacet(dir: string): boolean {
  const pkgPath = join(resolve(dir), 'package.json');
  if (!existsSync(pkgPath)) return false;
  const s = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { substrat?: { entry?: { routesFacet?: unknown } } }).substrat;
  return s?.entry?.routesFacet !== undefined;
}

/**
 * RFC §6.4: whether the project at `dir` ships the platform's own host as its main module
 * (`substrat.entry.platformHost`). Read here rather than through entry.ts, which imports this module;
 * whether the declaration holds together is `substrat entry`'s to refuse.
 */
export function declaresPlatformHost(dir: string): boolean {
  const pkgPath = join(resolve(dir), 'package.json');
  if (!existsSync(pkgPath)) return false;
  const s = (JSON.parse(readFileSync(pkgPath, 'utf8')) as { substrat?: { entry?: { platformHost?: unknown } } }).substrat;
  return s?.entry?.platformHost !== undefined;
}

/**
 * Does the target control plane upload a release whose main module is the platform's own host (RFC §6.4,
 * scope-facets.md §9)? Such a release carries the host and the app's data in place of its worker build,
 * and a plane that does not take one refuses it. A plane says so with `PLATFORM_FEATURE_PLATFORM_HOST`,
 * behind a switch of its own. Silence is a refusal, before anything is uploaded.
 */
export async function assertPlaneShipsPlatformHost(
  opts: { controlPlaneUrl: string; authHeader: Record<string, string>; slug: string },
): Promise<void> {
  const res = await planeFor(opts.controlPlaneUrl, opts.authHeader).request(
    `/verticals/${encodeURIComponent(opts.slug)}/versions?limit=1`,
    { method: 'GET' },
  );
  await res.body?.cancel();
  if (planeSupplies(res.headers, PLATFORM_FEATURE_PLATFORM_HOST)) return;
  throw new Error(
    `substrat.entry.platformHost runs the release on the platform's own host, and the control plane at ${opts.controlPlaneUrl} does not say it ` +
      `uploads one (no '${PLATFORM_FEATURE_PLATFORM_HOST}' in its ${PLATFORM_FEATURES_HEADER} header).\n\n` +
      '  Remove substrat.entry.platformHost, run `substrat entry`, commit the result and push again, or push to a platform that takes it.',
  );
}

/**
 * Does the target control plane put its routes module in front of an app's routes facet (25d A,
 * scope-facets.md §9)? A release whose entry declares `substrat.entry.routesFacet` no longer imports
 * its routes: a plane that does not load the facet would deploy a script whose own routes answer
 * nothing. A plane says so with `PLATFORM_FEATURE_ROUTES_FACET`, behind a switch of its own. Silence is
 * a refusal, before anything is uploaded.
 */
export async function assertPlaneShipsRoutesFacet(
  opts: { controlPlaneUrl: string; authHeader: Record<string, string>; slug: string },
): Promise<void> {
  const res = await planeFor(opts.controlPlaneUrl, opts.authHeader).request(
    `/verticals/${encodeURIComponent(opts.slug)}/versions?limit=1`,
    { method: 'GET' },
  );
  await res.body?.cancel();
  if (planeSupplies(res.headers, PLATFORM_FEATURE_ROUTES_FACET)) return;
  throw new Error(
    `substrat.entry.routesFacet runs the app's routes in their facet, and the control plane at ${opts.controlPlaneUrl} does not say it ` +
      `ships one (no '${PLATFORM_FEATURE_ROUTES_FACET}' in its ${PLATFORM_FEATURES_HEADER} header). ` +
      "Without it the release would deploy and the app's own routes would answer nothing (scope-facets.md §9).\n\n" +
      '  Remove substrat.entry.routesFacet, run `substrat entry`, commit the result and push again, or push to a platform that ships it.',
  );
}

/**
 * Does the target control plane upload a supervised broker's facet (#3466, scope-facets.md §8)? A
 * release whose entry declares `substrat.entry.broker: "supervised"` carries the packaged broker as a
 * Text module, and its entry hands the platform's broker class the supervisor to forward to: a plane
 * that does not publish the text would deploy a script whose every broker call fails. A plane says so
 * with `PLATFORM_FEATURE_BROKER_FACET`, listed for the app behind a setting of its own. Silence is a
 * refusal, before anything is uploaded.
 */
export async function assertPlaneShipsBrokerFacet(
  opts: { controlPlaneUrl: string; authHeader: Record<string, string>; slug: string },
): Promise<void> {
  const res = await planeFor(opts.controlPlaneUrl, opts.authHeader).request(
    `/verticals/${encodeURIComponent(opts.slug)}/versions?limit=1`,
    { method: 'GET' },
  );
  await res.body?.cancel();
  if (planeSupplies(res.headers, PLATFORM_FEATURE_BROKER_FACET)) return;
  throw new Error(
    `substrat.entry.broker asks for a supervised broker, and the control plane at ${opts.controlPlaneUrl} does not say it ships a ` +
      `supervised broker's facet for '${opts.slug}' (no '${PLATFORM_FEATURE_BROKER_FACET}' in its ${PLATFORM_FEATURES_HEADER} header). ` +
      'Without it the release would deploy and every message after commit would fail to reach its broker (scope-facets.md §8).\n\n' +
      '  Remove substrat.entry.broker, run `substrat entry`, commit the result and push again, or ask the platform\'s operator to open it for this app (BROKER_FACETS).',
  );
}

/**
 * Does the target control plane upload a supervised scope's facet (#3466)? A release whose entry
 * declares `substrat.entry.scopes: "supervised"` carries its facet as a Text module, and only a plane
 * that binds the Worker Loader beside it and hands the text to the supervisor can serve one: anything
 * else would deploy a script whose every scope call fails. A plane says so with
 * `PLATFORM_FEATURE_SCOPE_FACET`, which it lists only where a setting opens it for the app asked about, off by
 * default, or the app already runs one. Silence is a refusal, before anything is uploaded, as for the sweeper (#1902).
 */
export async function assertPlaneShipsScopeFacets(
  /** `dir`: the project, so the refusal names the declaration it made. */
  opts: { controlPlaneUrl: string; authHeader: Record<string, string>; slug: string; dir?: string },
): Promise<void> {
  const res = await planeFor(opts.controlPlaneUrl, opts.authHeader).request(
    `/verticals/${encodeURIComponent(opts.slug)}/versions?limit=1`,
    { method: 'GET' },
  );
  await res.body?.cancel();
  // An entry written by hand asks under a name of its own: a platform that knows only the first would build
  // the release without its second scope class.
  const { key, byHand } = opts.dir === undefined ? { key: 'substrat.entry.scopes', byHand: false } : readDeclaredScopes(opts.dir);
  const feature = byHand ? PLATFORM_FEATURE_HAND_WRITTEN_SCOPES : PLATFORM_FEATURE_SCOPE_FACET;
  if (planeSupplies(res.headers, feature)) return;
  throw new Error(
    `${key} asks for supervised scopes, and the control plane at ${opts.controlPlaneUrl} does not say it ships a ` +
      `supervised scope's facet for '${opts.slug}'${byHand ? ', whose entry is written by hand' : ''} (no '${feature}' in its ${PLATFORM_FEATURES_HEADER} header). ` +
      'Without it the release would deploy and every call on a scope would fail (scope-facets.md §7).\n\n' +
      `  Remove ${byHand ? 'substrat.handWrittenEntry' : 'substrat.entry.scopes, run `substrat entry`'}, commit the result and push again, or ` +
      // Facets open to the app, and this form not known: no setting helps, only a newer platform.
      (byHand && planeSupplies(res.headers, PLATFORM_FEATURE_SCOPE_FACET)
        ? 'push again once the platform is updated: it ships facets for this app, and predates this declaration.'
        : "ask the platform's operator to open it for this app (SCOPE_FACETS)."),
  );
}

/** Whether a control plane's response lists `feature` among the platform's features (#1902). */
export function planeSupplies(headers: Headers, feature: string): boolean {
  return (headers.get(PLATFORM_FEATURES_HEADER) ?? '')
    .split(',')
    .map((f) => f.trim())
    .includes(feature);
}

/**
 * The classes the worker entry exports as its own `defineScopeSweeperDO` sweeper — the
 * manifest's `sweeperClasses` (#1902), what the control plane decides from, once at push,
 * whether to supply the platform's. `[]` when it exports none; `undefined` when the entry cannot be read, which the
 * manifest carries as absence rather than as a claim of "none".
 */
export function sweeperClassesOf(dir: string, cfg: Record<string, unknown>): string[] | undefined {
  const main = typeof cfg.main === 'string' ? cfg.main : undefined;
  const entryPath = main ? resolve(dir, main) : undefined;
  if (!entryPath || !existsSync(entryPath)) return undefined;
  return exportedSweeperNamesOf(entryPath);
}

/**
 * The registry the control plane judges this push's scope stores by (#2813), read from the plane
 * the push goes to. A local pre-check only: the plane's own check on upload stays the authority, so
 * a plane that does not offer the route (404, or 403 for a builder, whose routes are default-deny)
 * leaves `undefined`, the built-in registry. A network failure, a 5xx or a malformed answer
 * propagates, since the push would fail on the same plane a moment later.
 */
export async function storeDriversOfPlane(
  controlPlaneUrl: string,
  header: Record<string, string>,
  vertical: string,
  tenant?: string,
): Promise<StoreDriverRegistration[] | undefined> {
  try {
    const { drivers } = await planeFor(controlPlaneUrl, header).storeDriversFor(vertical, tenant);
    return servedStoreDriverRegistration.array().parse(drivers);
  } catch (e) {
    if (e instanceof ControlPlaneError && (e.status === 404 || e.status === 403)) return undefined;
    throw e;
  }
}

/** A `--store-drivers` file: a JSON array of registrations, held to the schema the plane's are. */
export function readStoreDriversFile(path: string): StoreDriverRegistration[] {
  try {
    return storeDriverRegistration.array().parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (e) {
    throw new Error(`--store-drivers ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export interface PushOptions {
  log?: (line: string) => void;
  dir: string;
  slug: string;
  version: string;
  name?: string;
  /**
   * The workspace this push is FOR (the project pin — cli.ts resolves --tenant →
   * SUBSTRAT_TENANT → package.json `substrat.tenant`). Sent with the bundle so the
   * control plane can HONOR it regardless of who is authenticated: a builder session
   * with a different workspace is refused (not silently redirected), and a staff
   * session's claim lands as the pinned tenant's — prefixed and owned like the
   * equivalent builder push — instead of platform-owned with the pin dropped.
   */
  tenant?: string;
  /** The vertical's declared env-spec (from package.json `substrat.envSpec`), carried to the
   *  registry so the platform can render a config form for it. Validated control-plane-side.
   *  The FALLBACK copy only (#1206): when the permissions entry exports `envSpec`, that
   *  code-side declaration ships instead, and this copy drifting from it refuses the push. */
  envSpec?: readonly unknown[];
  /** Registry-driven install fields (marketplace-publish.md §3), from package.json `substrat.*`. */
  ownerGrants?: readonly unknown[];
  entitlements?: readonly unknown[];
  provides?: readonly unknown[];
  requires?: readonly unknown[];
  /** The platform protocol contracts the app offers and uses (D-89, row 14 step 4), from package.json
   *  `substrat.offers`/`substrat.uses`: folded into `provides`/`requires` ({@link checkedProtocolContracts}). */
  offers?: unknown;
  uses?: unknown;
  /** Declared provisioner intent (#455), from package.json `substrat.provisions`: the target
   *  verticals this manager provisions tenants of. A request the console reviews — the
   *  tenant-provisioner capability itself stays a staff-flipped registry flag. */
  provisions?: readonly unknown[];
  /** Declared model-runtime intent (#1054), from package.json `substrat.usesModels`: bind
   *  the platform's model runtime as `env.AI`. A request, visible at the admit checkpoint. */
  usesModels?: boolean;
  /** Declared email-sender intent (#303), from package.json `substrat.sendsEmail`: this vertical
   *  wants to send transactional mail. A request the console reviews — the `emailSender`
   *  capability itself stays a staff-flipped registry flag. */
  sendsEmail?: boolean;
  /** Where the scope lifecycle is held (#1713), from package.json `substrat.lifecycle` —
   *  `'router'` for a deployment that serves its own `/internal/*` surface. Validated by the
   *  control plane (`lifecycleHold`). */
  lifecycle?: unknown;
  /** The surfaces the vertical serves (K-26), from package.json `substrat.surfaces` —
   *  labels only; buys the dashboard a hostname-binding picker + a push-time warning. */
  surfaces?: readonly unknown[];
  /** Declared outbound hosts (#303, D-46), from package.json `substrat.outbound`: the
   *  third-party hosts the worker fetches directly, enforced by the egress worker.
   *  Undefined is still SENT as `[]` — a new-CLI push always declares its outbound
   *  surface, and "no third-party egress" is the least-privilege default. */
  outbound?: readonly unknown[];
  /** A declared public read (D-86), from package.json `substrat.publicRead`: `true` or
   *  `{ maxBytes }`. Sent normalised as `{ maxBytes }`; undefined or `false` sends no field, and
   *  a host `outbound` does not name stays refused. */
  publicRead?: unknown;
  /** Declared outgoing PEER calls (#1706), from package.json `substrat.calls`: the other
   *  verticals of the same tenant whose operations this one invokes. Sent on the same terms
   *  as `outbound` — `[]` when undeclared, because absence means "pushed before the
   *  declaration existed", which the platform reads as unenforced. */
  calls?: readonly unknown[];
  /** Where the app's people come from (K-63), from package.json `substrat.people`: the master it
   *  asks and how long it keeps an answer, at most 300 seconds. Refused before upload when it asks
   *  for longer or names a master `calls` does not. Left out of the manifest when undeclared. */
  people?: unknown;
  /** The one dependency declaration (target §3, first slice), from package.json
   *  `substrat.dependencies`: folded into `calls` and `people` before anything else
   *  reads them ({@link checkedDependencies}), and carried as written. */
  dependencies?: unknown;
  /** The issuer scopes the app's machine client should hold (#3134), from package.json
   *  `substrat.issuerScopes`: scopes of the team auth-server's own machine APIs, such as
   *  `read:users`. A request the issuer's operator bounds, so declaring one grants nothing by
   *  itself. Left out of the manifest when none is declared. */
  issuerScopes?: readonly unknown[];
  /**
   * Acknowledge a lineage fork (#388): a first push of a NEW registry id whose name
   * matches an existing lineage under a different owner is refused by the control plane
   * (it is almost always a mis-identified project, and installs of the existing lineage
   * would never see the push). This flag — the CLI's --allow-fork — makes running a
   * separate same-named lineage a deliberate choice.
   */
  allowFork?: boolean;
  /**
   * Acknowledge a UI the push will not serve (#881) — the CLI's --allow-unserved-ui.
   * See `assertUiIsServed`: an `app/` the manifest never declares is normally a mistake
   * that only shows up as a 404 on the live hostname, so it is refused by default.
   */
  allowUnservedUi?: boolean;
  /**
   * Push schedules nothing visibly runs (#1646) — the CLI's --allow-unswept-schedules. See
   * `assertSchedulesAreSwept`: declared schedules with no exported, bound sweeper are refused
   * by default, because they deploy cleanly and never fire.
   */
  allowUnsweptSchedules?: boolean;
  /**
   * Push code the layer rules never saw (#955) — the CLI's --skip-lint. See
   * `assertLayerRules`: the gate refuses on a violation, and this is the deliberate,
   * self-announcing way past it.
   */
  skipLint?: boolean;
  /**
   * Refuse a push whose data-loss check (#2321) was skipped or incomplete — the CLI's
   * --require-data-loss-check. A refusal by the fence itself refuses every push regardless.
   */
  requireDataLossCheck?: boolean;
  /** Measure the heap the built worker's module scope leaves, beside the rest of the build. The platform's build asks for it. */
  measureStartup?: boolean;
  /**
   * The receipt from a check the caller already ran on THIS directory (#955) — the CLI's
   * pre-flight, which gates before the registry round-trip so a violation never costs a
   * network call first. Anything else, including a receipt for another directory, lints.
   */
  linted?: LayerRulesChecked;
  /** A local build and import check already completed by the command before auth. */
  preparedWorker?: PreparedWorkerBundle;
  /** The scope-store registry to judge by instead of the control plane's (`--store-drivers`, #2813). */
  storeDrivers?: readonly StoreDriverRegistration[];
  controlPlaneUrl: string;
  /** The auth header to send — a bearer session or an x-service-token (see config.resolveAuth). */
  authHeader: Record<string, string>;
}

/**
 * Build a vertical and push its bundle to the platform's deploy endpoint
 * (self-serve-deploy.md). The worker is built with `wrangler --dry-run --outdir` — the
 * control plane holds the Cloudflare credential, this never does (D-34). The version
 * lands PENDING; admission still gates serving. Authenticated with the caller's own
 * credential (`opts.authHeader` — a browser session or a service token), never a
 * hand-picked `--actor`.
 */
/**
 * The deploy config for a push: `substrat.runtimeNeeds` (D-38, derived) wins, a
 * hand-authored wrangler.jsonc is the fallback — and NEITHER is a refusal with the
 * remedy in it, not an ENOENT stack trace. The remedy leads with runtimeNeeds
 * because that is the substrate-vocabulary path; wrangler.jsonc stays legal but
 * is not what a refusal should teach.
 */
export function resolveWranglerConfig(
  dir: string,
): { cfg: Record<string, unknown>; needs: RuntimeNeeds | undefined } {
  const needs = readRuntimeNeeds(dir);
  const hasWranglerFile = existsSync(join(dir, 'wrangler.jsonc'));
  if (needs && hasWranglerFile) {
    // The D-38 migration guard (#636): the derived config pins the PLATFORM's baseline, so
    // a hand-authored date newer than it would move a live worker's compatibility date
    // BACKWARDS on the next promote — default-on runtime flags between the two dates switch
    // off with no diff surfaced anywhere. Refuse rather than warn: a warning in CI logs is
    // exactly "no diff surfaced". ISO dates compare lexically.
    let authoredDate: string | undefined;
    try {
      authoredDate = readJsonc(join(dir, 'wrangler.jsonc')).compatibility_date as string | undefined;
    } catch {
      // an unparseable wrangler.jsonc is already ignored on this path; nothing to compare
    }
    if (authoredDate && authoredDate > RUNTIME_BASELINE) {
      throw new Error(
        [
          `wrangler.jsonc pins compatibility_date "${authoredDate}", but substrat.runtimeNeeds derives its`,
          `config from the platform baseline RUNTIME_BASELINE = "${RUNTIME_BASELINE}" — this push would move the`,
          `worker's compatibility date BACKWARDS, silently switching off runtime defaults between the two dates.`,
          '',
          '  Either the platform baseline is stale — advance RUNTIME_BASELINE in',
          '  @substrat-run/contracts (a platform release concern, #636) — or, if serving under',
          '  the older baseline is intended, delete wrangler.jsonc to state that the platform',
          '  picks the runtime baseline (D-38).',
        ].join('\n'),
      );
    }
    console.log('note: substrat.runtimeNeeds is set — wrangler.jsonc is ignored for this push');
  }
  if (!needs && !hasWranglerFile) {
    throw new Error(
      [
        'nothing to build: no `substrat.runtimeNeeds` in package.json and no wrangler.jsonc.',
        '',
        '  A pushable app declares what it needs at runtime — the CLI derives the',
        '  deploy config from it (you never author wrangler config):',
        '',
        '    "substrat": {',
        '      "runtimeNeeds": {',
        '        "entry": "src/worker.ts",',
        '        "needsNodeCompat": true,',
        '        "stores": [',
        '          { "binding": "SCOPE", "class": "ScopeDO" },',
        '          { "binding": "AUTH", "class": "IdentityDO" }',
        '        ]',
        '      }',
        '    }',
        '',
        '  `entry` is the Cloudflare worker entrypoint (the sandbox-clean shape —',
        '  demos/ticket0/src/worker.generated.ts is the reference); `stores` are the DO classes',
        '  it exports. A hand-authored wrangler.jsonc also works, but is not required.',
      ].join('\n'),
    );
  }
  return needs
    ? { cfg: withSupervisedScopeClass(dir, wranglerConfigFor(needs)), needs }
    : { cfg: withSupervisedScopeClass(dir, readJsonc(join(dir, 'wrangler.jsonc'))), needs: undefined };
}

/**
 * The deploy config a push WOULD build with, without `resolveWranglerConfig`'s notes and
 * refusals — for `push --check` (#1646), which asks what the bindings are and has no business
 * refusing a tree for lacking a deploy config it is not about to build. Same precedence:
 * `substrat.runtimeNeeds` wins over a hand-authored wrangler.jsonc.
 */
export function deployConfigIfAny(dir: string): Record<string, unknown> | undefined {
  const needs = readRuntimeNeeds(dir);
  if (needs) return withSupervisedScopeClass(dir, wranglerConfigFor(needs));
  const path = join(dir, 'wrangler.jsonc');
  return existsSync(path) ? withSupervisedScopeClass(dir, readJsonc(path)) : undefined;
}

/** The same Worker import check for push, preview, and push --check. */
export async function checkWorkerImports(dir: string, cfg: Record<string, unknown>): Promise<void> {
  if (typeof cfg.main !== 'string') return;
  const flags = Array.isArray(cfg.compatibility_flags) ? cfg.compatibility_flags as string[] : [];
  await assertWorkerNodeImports(resolve(dir, cfg.main), flags);
}

/**
 * A vertical's OWN stores, as the push declares them to the control plane: its DO
 * bindings and D1 databases (e.g. a Better-Auth AUTH_DB), and the DO classes they bind.
 * The control plane re-checks these against the §4 sandbox contract before the upload
 * reaches the namespace.
 *
 * `doClasses` is every migration's `new_sqlite_classes`, flattened — the TAGS are
 * dropped here, deliberately. Which tag a class rides is a fact about the script being
 * written, which only the control plane knows: a fresh script takes every class under
 * `v1`, and the in-place serving script takes only the classes it does not already hold,
 * under its next tag (control-plane-api `createWfpUploader`). A vertical adding a store
 * therefore appends a class; it never authors the tag a live script migrates under.
 */
export function declaredStoresOf(cfg: Record<string, unknown>): {
  bindings: DeclaredBinding[];
  doClasses: string[];
} {
  const doBindings = (cfg.durable_objects as { bindings?: { name: string; class_name: string; script_name?: string }[] } | undefined)?.bindings ?? [];
  const d1 = (cfg.d1_databases as { binding: string; database_id: string }[] | undefined) ?? [];
  const bindings: DeclaredBinding[] = [
    ...doBindings.map((b) => ({
      type: 'durable_object_namespace',
      name: b.name,
      class_name: b.class_name,
      ...(b.script_name ? { script_name: b.script_name } : {}),
    })),
    ...d1.map((b) => ({ type: 'd1', name: b.binding, id: b.database_id })),
  ];
  const migrations = (cfg.migrations as { new_sqlite_classes?: string[] }[] | undefined) ?? [];
  return { bindings, doClasses: migrations.flatMap((m) => m.new_sqlite_classes ?? []) };
}

/**
 * A vertical's own static binding may not take the attachment store's name (#1995). When the
 * push declares that store, the platform binds `ATTACHMENTS__<tenant>` once per installed
 * tenant on the same script, and the host reads attachment bytes through exactly that name —
 * an own binding called `ATTACHMENTS`, or anything under `ATTACHMENTS__`, would be a second
 * meaning for it. Refused before the upload rather than resolved by whichever binding wins.
 */
export function assertAttachmentBindingFree(
  bindings: readonly { name: string }[],
  blobStores: readonly { binding: string }[],
): void {
  if (!blobStores.some((s) => s.binding === ATTACHMENT_BLOB_BINDING)) return;
  const taken = bindings.find(
    (b) => b.name === ATTACHMENT_BLOB_BINDING || b.name.startsWith(`${ATTACHMENT_BLOB_BINDING}__`),
  );
  if (taken) {
    throw new Error(
      `this app declares attachment targets, so the platform binds each tenant's attachment bucket as ` +
        `${ATTACHMENT_BLOB_BINDING}__<tenant> — and its own binding '${taken.name}' takes that name. Rename the binding.`,
    );
  }
}

/**
 * Where the derived wrangler config is written for the build.
 *
 * ABSOLUTE, and that is the whole point: `wrangler` is spawned with `cwd` set to this
 * same directory, and `dir` arrives from argv unresolved (`cli.ts`). A relative
 * `--config demos/ticket0/.wrangler.substrat.json` is then resolved a SECOND time
 * against that cwd — `demos/ticket0/demos/ticket0/…`, which exists nowhere. It is why
 * this only ever broke when the push named a directory (CI) and never when it ran from
 * inside one, where `dir` is '.' and joining twice is a no-op.
 */
export function generatedConfigPath(dir: string): string {
  return resolve(dir, '.wrangler.substrat.json');
}

/**
 * The vertical's own wrangler: the script its `bin` names, and the version that script is.
 *
 * Resolved the way Node resolves an import from the vertical (its `node_modules`, then each
 * parent's, so a workspace that hoists wrangler to its root still finds it), and run as
 * `node <bin>`. Not through `npx`, for two reasons:
 *
 *   - On Windows `npx` is `npx.cmd`. Node will not spawn a batch file without a shell
 *     (CVE-2024-27980), and through a shell every argument is parsed twice — by cmd.exe and
 *     again by the batch file's `%*` — so a build path holding a space, `&`, `%` or `^` cannot
 *     be passed safely. `push` failed there with `spawnSync npx ENOENT` before it built anything.
 *   - `npx` downloads the newest wrangler when the project has none, without asking when stdin
 *     is not a TTY. The bundle a deploy ships then depends on the day it was built. The
 *     project's pinned wrangler is the only one this runs; a project without one is told so.
 *
 * Every node_modules directory is checked for `wrangler/package.json` on disk rather than
 * through `require.resolve('wrangler/package.json')`, so the lookup never depends on which
 * subpaths a given wrangler release lists in its `exports`.
 */
export function resolveWrangler(dir: string): { bin: string; version: string } {
  const root = resolve(dir);
  const candidates = createRequire(join(root, 'package.json')).resolve.paths('wrangler') ?? [];
  const pkgFile = candidates.map((nm) => join(nm, 'wrangler', 'package.json')).find((f) => existsSync(f));
  if (!pkgFile) {
    throw new Error(
      [
        `wrangler is not installed in this project (${root}).`,
        '  substrat push builds the Worker with the wrangler your project pins, and never downloads one.',
        '  Add it as a devDependency, then push again:',
        '    pnpm add -D wrangler',
      ].join('\n'),
    );
  }
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { version?: string; bin?: string | Record<string, string> };
  const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.wrangler;
  if (!rel) throw new Error(`${pkgFile} names no \`wrangler\` bin — reinstall wrangler in this project`);
  return { bin: resolve(dirname(pkgFile), rel), version: pkg.version ?? 'unknown' };
}

/**
 * The environment wrangler builds in: this process's, with the project's `node_modules/.bin`
 * directories (its own, then each parent's, nearest first) and Node's own directory put in
 * front of PATH.
 *
 * That is what `npx` used to give it, and the project's build command depends on it. Wrangler
 * runs `build.command` (`runtimeNeeds.build`) through a shell on the PATH it was handed, so a
 * build of `vite build` or `tsc` finds the project's own `vite` or `tsc` only when its `.bin`
 * is there. A CLI installed globally, or started from a repository root, has no such entry.
 */
export function wranglerEnv(dir: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const bins: string[] = [];
  for (let at = resolve(dir); ; at = dirname(at)) {
    bins.push(join(at, 'node_modules', '.bin'));
    if (dirname(at) === at) break;
  }
  // Windows names it `Path`, and environment keys are case-insensitive there. A copy is a
  // plain object, so set the key that is already present instead of adding a second one.
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  const path = [...bins, dirname(process.execPath), env[key]].filter(Boolean).join(delimiter);
  return { ...env, [key]: path };
}

/**
 * The arguments of the one wrangler invocation that builds a vertical's worker. The bundle is minified
 * unless a hand-authored wrangler.jsonc says `minify: false`: it is what the startup-heap measure
 * imports and what the platform loads, and a minified module leaves less JavaScript on the heap once
 * it is loaded (one deployed worker's server bundle: about 7 MB less), which is what Cloudflare's
 * startup limit (error 10021) judges. Wrangler's `keep_names` stays at its default, on, so function
 * and class names, and so the frames of a stack trace, still read.
 */
export function wranglerBuildArgs(out: string, cfg: Record<string, unknown>, generated?: string): string[] {
  return [
    'deploy', '--dry-run', '--outdir', out,
    ...(cfg.minify === false ? [] : ['--minify']),
    ...(generated ? ['--config', generated] : []),
  ];
}

export interface PreparedWorkerBundle {
  root: string;
  cfg: Record<string, unknown>;
  needs: RuntimeNeeds | undefined;
  out: string;
}
const checkedWorkerBundles = new WeakSet<PreparedWorkerBundle>();

/** Run Wrangler's configured build once, then check the source graph it produced. */
export async function prepareWorkerBundle(
  dir: string,
  resolved = resolveWranglerConfig(dir),
  label = 'Worker',
  output: 'stdout' | 'stderr' = 'stdout',
): Promise<PreparedWorkerBundle> {
  const { cfg, needs } = resolved;
  // Before anything is written: a project without wrangler leaves no temp dir or config behind.
  const wrangler = resolveWrangler(dir);
  const out = mkdtempSync(join(tmpdir(), 'substrat-build-'));
  const generated = needs ? generatedConfigPath(dir) : undefined;
  (output === 'stderr' ? console.error : console.log)(`building ${label} with wrangler ${wrangler.version} …`);
  try {
    if (generated) writeFileSync(generated, JSON.stringify(cfg, null, 2) + '\n');
    try {
      // `node <wrangler bin>`, no shell: each argument reaches wrangler as one argv entry on
      // every OS, so `out` and `generated` may hold spaces or non-ASCII (see resolveWrangler).
      execFileSync(
        process.execPath,
        [wrangler.bin, ...wranglerBuildArgs(out, cfg, generated)],
        { cwd: dir, env: wranglerEnv(dir), stdio: output === 'stderr' ? ['inherit', 2, 2] : 'inherit' },
      );
    } finally {
      if (generated) rmSync(generated, { force: true });
    }
    await checkWorkerImports(dir, cfg);
    const prepared = { root: resolve(dir), cfg, needs, out };
    checkedWorkerBundles.add(prepared);
    return prepared;
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

/** Submit source; the authoritative build runs on the platform (D-66). */
/**
 * The app's `substrat.people` (K-63), refused before anything is uploaded when it asks to keep the
 * master's answer above 300 seconds, or names a master `substrat.calls` does not: asking the master
 * is a peer call. Both push paths run it, the source upload and the built release.
 */
export function checkedPeopleDeclaration(people: unknown, calls: readonly unknown[] | undefined): PeopleDeclaration | undefined {
  if (people === undefined) return undefined;
  const declared = peopleDeclaration.safeParse(people);
  if (!declared.success) {
    const issues = declared.error.issues.map((i) => `  - ${i.path.length ? `${i.path.join('.')}: ` : ''}${i.message}`);
    throw new Error(`package.json \`substrat.people\` is not a declaration a push can carry:\n${issues.join('\n')}`);
  }
  if (!(calls ?? []).includes(declared.data.master)) {
    throw new Error(
      `package.json \`substrat.people\` takes its people from '${declared.data.master}', which \`substrat.calls\` ` +
        `does not name: add it there, since asking the master who a sign-in is is a peer call`,
    );
  }
  return declared.data;
}

/**
 * The app's `substrat.dependencies` (target §3, first slice) folded into the declarations that run
 * today, `calls` and `people`, by contracts' `foldDependencies`, and the people
 * declaration that results judged as {@link checkedPeopleDeclaration} judges it. Refused before
 * anything is uploaded. With no dependencies declared it returns what the app declared, so an app
 * that writes none pushes what it did. Both push paths run it.
 */
export function checkedDependencies(
  opts: Pick<PushOptions, 'dependencies' | 'calls' | 'people'>,
  warn: (message: string) => void = console.warn,
): {
  dependencies: AppDependencies | undefined;
  calls: readonly unknown[] | undefined;
  people: PeopleDeclaration | undefined;
} {
  const folded = foldDependencies(opts);
  if (folded.problems.length > 0) {
    throw new Error(
      `package.json \`substrat.dependencies\` is not a declaration a push can carry:\n${folded.problems.map((p) => `  - ${p}`).join('\n')}`,
    );
  }
  // Checked by the fold whenever dependencies are declared; otherwise the app's own `calls` as it was.
  const calls = folded.calls as readonly unknown[] | undefined;
  const people = checkedPeopleDeclaration(folded.people, calls);
  const old = oldDependencySpellings(opts, calls, people, folded.dependencies);
  if (old) warn(old);
  return { dependencies: folded.dependencies, calls, people };
}

/**
 * The contracts `substrat.dependencies` names are ones the app's model uses (D-89 Q2), by contracts'
 * `dependencyUseProblems`, the judgement both push routes make. Both push paths run it before upload.
 * `model.json` is read only when an entry names a contract, so any other push is judged as it was.
 */
export function assertDependencyUses(dependencies: AppDependencies | undefined, dir: string): void {
  if (!dependencies?.some((d) => d.uses)) return;
  const problems = dependencyUseProblems(dependencies, readDeclaredModel(dir));
  if (problems.length > 0) {
    throw new Error(`package.json \`substrat.dependencies\` is not a declaration a push can carry:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  }
}

/**
 * D-89: the warning a push prints when package.json still writes `substrat.calls` or
 * `substrat.people`, the declarations the one dependency replaces, or null when it writes neither.
 * It names the replacement as the app's own `substrat.dependencies`, worked out from what the push
 * folds, so pasting it changes nothing the platform runs. The old spellings keep working: refusing
 * them is a later release, announced at least 90 days ahead (D-89).
 */
export function oldDependencySpellings(
  opts: Pick<PushOptions, 'calls' | 'people'>,
  calls: readonly unknown[] | undefined,
  people: PeopleDeclaration | undefined,
  dependencies?: AppDependencies,
): string | null {
  const old = [opts.calls !== undefined ? 'substrat.calls' : null, opts.people !== undefined ? 'substrat.people' : null].filter(
    (name): name is string => name !== null,
  );
  if (old.length === 0) return null;
  // The same entries the control plane's warning names (`replacementDependenciesOf`), so the two agree: a
  // people master no call names has none, since an entry on it would add a call the app does not make today.
  const manifest = { calls: calls as readonly string[] | undefined, people, dependencies };
  const entries = replacementDependenciesOf(manifest);
  const outside = peopleOutsideCalls(manifest);
  const spelled = old.map((name) => `\`${name}\``).join(' and ');
  const fields = old.filter((name) => !(name === 'substrat.people' && outside !== undefined)).map((name) => `\`${name}\``).join(' and ');
  return (
    `package.json ${spelled} ${old.length > 1 ? 'are spellings' : 'is a spelling'} the one dependency replaces (D-89). ` +
    `${old.length > 1 ? 'They keep' : 'It keeps'} working; a release announced at least 90 days ahead will refuse ${old.length > 1 ? 'them' : 'it'}.` +
    (entries.length > 0 && fields
      ? `\n  Write instead: "dependencies": ${JSON.stringify(entries)}, and drop ${fields}.`
      : entries.length === 0 && outside === undefined
        ? `\n  Drop ${spelled}: an app that depends on no other app declares no dependencies.`
        : '') +
    (outside !== undefined ? `\n  ${peopleOutsideCallsText(outside)}` : '')
  );
}

/**
 * The app's platform protocol contracts (D-89, row 14 step 4), `substrat.offers`/`substrat.uses`,
 * folded into the capabilities that run today, `provides` and `requires`, by contracts'
 * `foldProtocolContracts`. Refused before anything is uploaded; a capability still written the old
 * way is warned about, naming the contract that replaces it. Both push paths run it.
 */
export function checkedProtocolContracts(
  opts: Pick<PushOptions, 'offers' | 'uses' | 'provides' | 'requires'>,
  warn: (message: string) => void = console.warn,
): {
  provides: readonly unknown[] | undefined;
  requires: readonly unknown[] | undefined;
  platformContracts?: { offers?: string[]; uses?: string[] };
} {
  const folded = foldProtocolContracts(opts);
  if (folded.problems.length > 0) {
    throw new Error(`package.json \`substrat.offers\`/\`substrat.uses\` cannot be carried:\n${folded.problems.map((p) => `  - ${p}`).join('\n')}`);
  }
  const contractOf = (capability: string) =>
    Object.entries(PLATFORM_PROTOCOL_CONTRACTS).find(([, p]) => p.capability === capability)?.[0] ?? capability;
  for (const [field, old] of [['offers', 'provides'], ['uses', 'requires']] as const) {
    const replaceable = folded.replaceable[field];
    if (replaceable.length === 0) continue;
    warn(
      `package.json \`substrat.${old}\` names ${replaceable.map((c) => `'${c}'`).join(', ')}, which a platform contract replaces (D-89). ` +
        `It keeps working; a release announced at least 90 days ahead will refuse it.\n` +
        `  Write instead: "${field}": ${JSON.stringify(replaceable.map(contractOf))}, and drop ${replaceable.map((c) => `'${c}'`).join(', ')} from \`substrat.${old}\`.`,
    );
  }
  // D-89 (Q5): the contracts as written, recorded beside the folded lists whenever those hold a protocol
  // capability, so the read of the old spellings can tell the two spellings apart. Omitted otherwise.
  const protocol = new Set(Object.values(PLATFORM_PROTOCOL_CONTRACTS).map((p) => p.capability));
  const holdsProtocol = [folded.provides, folded.requires].some((l) => Array.isArray(l) && l.some((c) => typeof c === 'string' && protocol.has(c)));
  // Once each: the fold takes a repeated name as one, and the manifest's list is bounded by its distinct names.
  const written = (raw: unknown): string[] =>
    Array.isArray(raw) ? [...new Set(raw.flatMap((r) => (typeof r === 'string' ? (parseContractName(r)?.canonical ?? []) : [])))] : [];
  const offers = written(opts.offers);
  const uses = written(opts.uses);
  return {
    provides: folded.provides as readonly unknown[] | undefined,
    requires: folded.requires as readonly unknown[] | undefined,
    ...(holdsProtocol ? { platformContracts: { ...(offers.length > 0 ? { offers } : {}), ...(uses.length > 0 ? { uses } : {}) } } : {}),
  };
}

export async function push(opts: PushOptions): Promise<PushedRelease> {
  // The build runs on the platform, which judges the manifest by its own registry (#2813). Judge
  // the declared scope stores by that registry first, here, so a refusal costs no upload; a tree
  // declaring none asks the plane nothing.
  const scopeStores = readRuntimeNeeds(opts.dir)?.scopeStores;
  if (scopeStores?.length) {
    const drivers = opts.storeDrivers ?? (await storeDriversOfPlane(opts.controlPlaneUrl, opts.authHeader, opts.slug, opts.tenant));
    assertDeclaredScopeStores({ scopeStores, vertical: opts.slug, ...(drivers ? { drivers } : {}) });
  }
  // K-63 and target §3: the platform builds the release, so the dependencies and the people
  // declaration they fold into are judged here, before upload.
  assertDependencyUses(checkedDependencies(opts).dependencies, opts.dir);
  checkedProtocolContracts(opts);
  // An entry written by hand that says it carries both scope forms does, or nothing is uploaded.
  const { assertHandWrittenScopes } = await import('./hand-written-entry.js');
  assertHandWrittenScopes(opts.dir, 'push');
  // #3466: a supervised entry ships only to a plane that says it uploads the facet with its loader, and
  // a supervised broker only to one that says it uploads the broker's facet too.
  if (declaresSupervisedScopes(opts.dir)) await assertPlaneShipsScopeFacets(opts);
  if (declaresSupervisedBroker(opts.dir)) await assertPlaneShipsBrokerFacet(opts);
  // 25d A: and routes run in their facet only on a plane that says it loads them.
  if (declaresRoutesFacet(opts.dir)) {
    await assertPlaneShipsRoutesFacet(opts);
    // And without a call they cannot make (the relay has no way in a facet), refused here, before the upload.
    const { assertRoutesFacetCalls } = await import('./scope-facet.js');
    await assertRoutesFacetCalls(opts.dir);
  }
  // RFC §6.4: and the platform's own host as the main module only on a plane that says it uploads one.
  if (declaresPlatformHost(opts.dir)) await assertPlaneShipsPlatformHost(opts);
  warnEntitlementKeys(opts.dir, opts.slug);
  const snapshot = await snapshotToSend(opts);
  assertPnpmLockfile(snapshot);
  return uploadSource(opts, {
    version: opts.version, name: opts.name, tenant: opts.tenant, snapshot, origin: pushOrigin(),
    allowFork: Boolean(opts.allowFork), allowUnservedUi: Boolean(opts.allowUnservedUi),
    allowUnsweptSchedules: Boolean(opts.allowUnsweptSchedules), requireDataLossCheck: Boolean(opts.requireDataLossCheck),
  });
}

export async function buildRelease(
  opts: PushOptions,
): Promise<{ form: FormData; dataLoss: DataLossCheck; startupHeapMB?: number }> {
  const concept = readPublishedConcept(opts.dir);
  // The layer rules, before anything is built or uploaded (#955). First, because it reads
  // the source tree and needs nothing else — a violation is refused in a second rather than
  // after a wrangler build whose output was never going to be admissible. Skipped only for
  // the caller that just ran it on this same directory AND under the same skip decision
  // (`opts.linted`, the CLI's pre-flight) — a skipped receipt is not a check. The receipt
  // is KEPT either way: its verdict rides the upload as `origin.gate` below.
  const linted =
    opts.linted?.root === resolve(opts.dir) &&
    (opts.linted.gate === 'skipped') === Boolean(opts.skipLint)
      ? opts.linted
      : assertLayerRules(opts.dir, opts.skipLint);

  // Substrate-vocabulary path (D-38): when `substrat.runtimeNeeds` is present the builder
  // authored no wrangler config, so none is read — the CLI derives it. The generated file
  // lands next to the vertical (a relative `main` and the build command's cwd both resolve
  // against the config's directory) and is removed after the build.
  const prepared = opts.preparedWorker && checkedWorkerBundles.has(opts.preparedWorker) &&
    opts.preparedWorker.root === resolve(opts.dir) ? opts.preparedWorker : undefined;
  const { cfg, needs } = prepared ?? resolveWranglerConfig(opts.dir);

  // Direct callers check the UI before building; command callers already checked it
  // before the prepared bundle was built (#881).
  assertUiIsServed(opts.dir, needs, readAssetsNeed(cfg, needs), opts.allowUnservedUi);

  const { bindings, doClasses } = declaredStoresOf(cfg);
  // A hand-authored config that states no date gets the platform baseline, same as the
  // derived path — never a second hard-coded date drifting on its own (#636).
  const compatibilityDate = (cfg.compatibility_date as string | undefined) ?? RUNTIME_BASELINE;
  // Flags travel with the bundle: a vertical needing `nodejs_compat` (Better Auth, node
  // built-ins) can't start without them, and the runtime rejects the upload.
  const compatibilityFlags = (cfg.compatibility_flags as string[] | undefined) ?? [];
  const mainPath = cfg.main as string;

  // The command preflights before auth; direct callers build and check here.
  const out = (prepared ?? await prepareWorkerBundle(opts.dir, { cfg, needs }, `${opts.slug}@${opts.version}`)).out;

  // Collect the built modules; the entry is the bundled basename of `main`.
  const mainBase = basename(mainPath).replace(/\.[cm]?ts$|\.[cm]?js$/, '');
  const files = readdirSync(out).filter((f) => /\.(m?js)$/.test(f) && !f.endsWith('.map'));
  const entry = files.find((f) => f.replace(/\.[cm]?js$/, '') === mainBase) ?? files[0];
  if (!entry) throw new Error(`no built module found in ${out}`);
  const { assertReleaseCarriesBothForms } = await import('./hand-written-entry.js');
  await assertReleaseCarriesBothForms(opts.dir, cfg, join(out, entry));
  // RFC §6.4: a release on the platform's own host ships the host in place of the worker build.
  const platformHost = declaresPlatformHost(opts.dir);
  // In a process of its own while the surface and the migrations are read, so it adds no time of its
  // own. It only informs: a bundle it cannot import is said in the build's output, and builds on. The
  // platform's host is not the build measured, so a release on it is not measured.
  const startup = opts.measureStartup && !platformHost
    ? measureStartupHeapMB(join(out, entry)).catch((e: Error) => void console.log(`note: the app's startup memory was not measured: ${e.message}`))
    : undefined;

  const modules: { name: string; content: Uint8Array; type?: string }[] = files.map((f) => ({ name: f, content: readFileSync(join(out, f)) }));
  // D-85 (#3752): the jobs the package places in a container, each pass bundled, in one module the
  // platform's pass box reads. Part of the bundle, so part of its digest.
  const passes = await containerPassesModule(opts.dir);
  if (passes) {
    if (files.includes(passes.name)) throw new Error(`the worker build wrote a module named ${passes.name}, which substrat push writes itself`);
    modules.push({ name: passes.name, content: passes.content });
    console.log(formatBundledPasses(passes));
  }
  // Track B (#3466): a supervised entry's scope code, packaged from the versions the vertical pins, as
  // a Text module the script never runs. The uploader binds the Worker Loader that loads it. Part of
  // the bundle, so part of its digest.
  // The worker build's own modules are `.js` only (above), so the name is free.
  if (declaresSupervisedScopes(opts.dir)) {
    // Loaded here, not imported above: scope-facet.ts reads the pinned model-emit through entry.ts,
    // which imports this module.
    const { bundleScopeFacet } = await import('./scope-facet.js');
    const facet = new TextEncoder().encode(await bundleScopeFacet(opts.dir));
    modules.push({ name: PLATFORM_SCOPE_FACET_MODULE, content: facet, type: 'text/plain' });
    console.log(`packaged the scope facet (${(facet.byteLength / 1_048_576).toFixed(1)} MB), loaded by the platform's supervisor`);
  }
  // #3466 (scope-facets.md §8): a supervised broker's facet, the platform's broker bundled from the
  // adapter-cloudflare and kernel the vertical pins, as a second Text module. The platform entry publishes
  // it where the broker's supervisor reads it. Part of the bundle, so part of its digest.
  if (declaresSupervisedBroker(opts.dir)) {
    const { bundleBrokerFacet } = await import('./broker-facet.js');
    const facet = new TextEncoder().encode(await bundleBrokerFacet(opts.dir));
    modules.push({ name: PLATFORM_BROKER_FACET_MODULE, content: facet, type: 'text/plain' });
    console.log(`packaged the broker facet (${(facet.byteLength / 1_048_576).toFixed(1)} MB), loaded by the broker's supervisor`);
  }
  // 25d A (scope-facets.md §9): the app's routes, bundled from the versions the vertical pins, as a Text
  // module the script never imports. The platform's routes module loads it per (release, tenant, app).
  // Part of the bundle, so part of its digest.
  if (declaresRoutesFacet(opts.dir)) {
    const { bundleRoutesFacet } = await import('./scope-facet.js');
    const facet = new TextEncoder().encode(await bundleRoutesFacet(opts.dir));
    modules.push({ name: PLATFORM_ROUTES_FACET_MODULE, content: facet, type: 'text/plain' });
    console.log(`packaged the routes facet (${(facet.byteLength / 1_048_576).toFixed(1)} MB), loaded by the platform's routes module`);
  }
  // RFC §6.4 (scope-facets.md §9): the platform's own host in place of the worker build, and the app's
  // declarations as the data it reads. The script runs none of the app's code; its scopes and routes run
  // in the facets above. Part of the bundle, so part of its digest.
  let mainModule = entry;
  if (platformHost) {
    if (passes) {
      throw new Error(
        "substrat.entry.platformHost runs none of the app's code in the script, and the package places jobs in a container, " +
          'which ship as script beside the entry. Remove substrat.entry.platformHost, or the container jobs.',
      );
    }
    const { platformHostRelease, formatPlatformHost } = await import('./platform-host.js');
    const host = await platformHostRelease(opts.dir);
    modules.splice(0, files.length, ...host.modules);
    mainModule = PLATFORM_HOST_MODULE;
    console.log(formatPlatformHost(host));
  }
  const concat = Buffer.concat(modules.map((m) => m.content));

  // Static files (#340), read from the build output the vertical declared. Collected AFTER
  // the wrangler build above, because the directory is that build's product. A vertical
  // declaring none collects nothing and its push is byte-for-byte what it was before.
  const assetsNeeded = readAssetsNeed(cfg, needs);
  const assets = assetsNeeded ? await collectAssets(opts.dir, assetsNeeded) : [];
  if (assetsNeeded) {
    const bytes = assets.reduce((n, a) => n + a.entry.size, 0);
    console.log(
      `collected ${assets.length} static asset(s) from ${assetsNeeded.directory} (${(bytes / 1_048_576).toFixed(1)} MB)`,
    );
  }

  // The declared permission surface (D-39/D-41), DERIVED from the vertical's typed
  // `definePermissions(...)` entry — shipped in the manifest and hashed into digests.permission
  // below. Throws if the vertical declares no surface: absence is never a silent empty registry.
  // The same import reads the entry's `envSpec` export (#1206); when it exists it is the copy
  // that ships, and a drifted package.json duplicate refuses the push.
  const {
    registry,
    modules: declaredModules,
    envSpec: derivedEnvSpec,
    schedules,
    freshness,
    declaredEvents,
    declaredEventsTruncated,
    importDelivery,
    migrations,
    declaresAttachments,
    replay,
    connectors,
  } = await deriveDeclaredSurface(opts.dir);
  // #2321: the vertical's migrations, replayed against a populated in-memory scope through its own
  // kernel's data-loss fence — before anything is uploaded, so a migration that would close every
  // populated scope at promote is refused here instead. Throws on a refusal.
  const dataLoss = await checkMigrationDataLoss(replay, { require: opts.requireDataLossCheck });
  // #1995: attachment bytes need a per-tenant bucket, and no vertical should have to remember
  // to ask for one — a module declaring an attachment target IS the request.
  const stores = manifestStoresOf(needs, declaresAttachments);
  // The attachment check first: its store is one the vertical never wrote down, so its refusal
  // names attachment targets as the reason, where the generic one-name-one-store check below
  // would only say "a per-tenant blob store".
  assertAttachmentBindingFree(bindings, stores.blobStores);
  assertDeclaredScopeStores({
    ...storeNamesOfBindings(bindings),
    tenantStores: stores.tenantStores,
    blobStores: stores.blobStores,
    scopeStores: needs?.scopeStores,
    vertical: opts.slug,
    ...(opts.storeDrivers ? { drivers: opts.storeDrivers } : {}),
  });
  assertScopeTypesPushable(opts.slug, { registry, modules: declaredModules, scopeStores: needs?.scopeStores });

  // Declared schedules need a sweeper to run them on a hosted deploy (#1646). After the build
  // rather than before it, because this is where the push has always read the permission
  // entry, and a vertical's entry may import something its own build produces. Still before
  // anything is uploaded; a vertical that wants the refusal in a second runs
  // `substrat push --check`, which makes the same check with no build at all.
  const sweeperClasses = sweeperClassesOf(opts.dir, cfg);
  assertSchedulesAreSwept(opts.dir, cfg, schedules, opts.allowUnsweptSchedules, console.log, sweeperClasses);
  // #1902: leaving the sweeper out is safe only where the platform puts one in. Asked of the
  // plane itself, before the build is uploaded — a plane that predates it would accept the
  // version and never run its schedules.
  if (schedules?.length && sweeperClasses?.length === 0) {
    // The platform supplies and validates its sweeper during release publication.
  }

  if (migrations.omitted) {
    console.warn(
      `⚠ the SQL migrations are not carried in this version's manifest (${migrations.omitted}) — ${UNCARRIED_PROMOTE}`,
    );
  }
  const envSpec = resolveDeclaredEnvSpec(derivedEnvSpec, opts.envSpec);

  // The emitted entity model (#1214), read from the checked-in `model.json` beside
  // package.json — the artifact of record (#697) — so the dashboard can render the
  // DEPLOYED version's model. Absence is fine (a vertical that has not adopted the
  // entity registry pushes without one); a model.json that fails the shape is refused,
  // because shipping a manifest the control plane would bounce helps nobody.
  const model = readDeclaredModel(opts.dir);
  console.log(formatDeclaredModel(model));
  // #1321: what each operation declares it returns, from the emitted openapi.json.
  // Never refuses the push — an observability surface must not cost a release.
  const outputSurface = readDeclaredOutputSurface(opts.dir);

  // Parsed with the SAME schema the control plane applies at the trust boundary
  // (contracts' deployManifest, re-parsed server-side in control-plane-api). Drift
  // between what the CLI builds and what the server accepts fails here, before the
  // upload, instead of as a 4xx from the deploy endpoint.
  // The declared issuer scopes (#3134) are the builder's own text, so a malformed one is refused
  // here in their words. Left to the parse below it would read as a stale CLI.
  const declaredIssuerScopes = { data: declaredIssuerScopesOf(opts.issuerScopes) };
  const declared = checkedDependencies(opts);
  assertDependencyUses(declared.dependencies, opts.dir);
  const declaredPeople = declared.people;
  const capabilities = checkedProtocolContracts(opts);
  const parseManifest = (input: unknown) => {
    try {
      return deployManifest.parse(input);
    } catch (e) {
      // #386: the CLI assembled this manifest itself, so a schema refusal here is a
      // CLI/contract mismatch — in a workspace checkout, almost always a stale dist
      // running against newer contracts. Name that, instead of a bare Zod issue list.
      throw new Error(
        `the manifest this CLI assembled fails the current deploy contract — if you run the CLI from a ` +
          `workspace checkout, its build is likely stale (pnpm --filter @substrat-run/cli build); ` +
          `otherwise upgrade it (npm i -g @substrat-run/cli).\n${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };
  const manifest = boundManifest(parseManifest({
    version: opts.version,
    name: opts.name ?? opts.slug,
    entry: mainModule,
    compatibilityDate,
    compatibilityFlags,
    doClasses,
    bindings,
    // Per-tenant relational stores (#301) travel as a NEED, not a binding: there is no
    // static database id to declare (the platform mints one per tenant), so they never
    // appear in `bindings`/wrangler — only here, for admission + the tenant lifecycle.
    // A blob declared as `tenantStores` kind `blob` leaves in `blobStores` (#2221),
    // so a control plane from before that union still parses this manifest.
    ...(stores.tenantStores.length ? { tenantStores: stores.tenantStores } : {}),
    // Per-tenant blob stores (#473) travel the same way — a NEED, never a static
    // r2_bucket binding: the platform mints one bucket per tenant, so there is no id to
    // declare. Carried here for admission + the tenant lifecycle. The attachment store is
    // added from the modules' `attachmentTargets` (#1995), not hand-declared.
    ...(stores.blobStores.length ? { blobStores: stores.blobStores } : {}),
    ...(needs?.scopeStores?.length ? { scopeStores: needs.scopeStores } : {}),
    // Static files (#340): the routing config plus the full content-addressed manifest.
    // Sent even when the directory came out EMPTY — an empty `files` list is a vertical
    // that declared assets and built none, which the control plane should see as such
    // rather than as a vertical that declared nothing.
    ...(assetsNeeded
      ? {
          assets: {
            ...(assetsNeeded.htmlHandling ? { htmlHandling: assetsNeeded.htmlHandling } : {}),
            ...(assetsNeeded.notFoundHandling ? { notFoundHandling: assetsNeeded.notFoundHandling } : {}),
            ...(assetsNeeded.runWorkerFirst !== undefined ? { runWorkerFirst: assetsNeeded.runWorkerFirst } : {}),
            files: assets.map((a) => a.entry),
          },
        }
      : {}),
    // The vertical's declared config surface, carried to the registry (control-plane-side
    // validated) so the platform renders a settings form for it. Not part of any admission
    // digest — it's metadata, not code. Resolved above: the code-side declaration when the
    // entry exports one, else package.json's copy (#1206).
    ...(envSpec ? { envSpec } : {}),
    // Registry-driven install metadata (marketplace-publish.md §3) — carried so the dashboard
    // installs without a hardcoded catalog entry. Metadata, not code; not in any digest.
    ...(opts.ownerGrants ? { ownerGrants: opts.ownerGrants } : {}),
    ...(opts.entitlements ? { entitlements: opts.entitlements } : {}),
    ...(capabilities.provides ? { provides: capabilities.provides } : {}),
    ...(capabilities.requires ? { requires: capabilities.requires } : {}),
    ...(capabilities.platformContracts ? { platformContracts: capabilities.platformContracts } : {}),
    ...(opts.provisions ? { provisions: opts.provisions } : {}),
    ...(opts.sendsEmail ? { sendsEmail: true } : {}),
    ...(opts.lifecycle !== undefined ? { lifecycle: opts.lifecycle } : {}),
    ...(opts.usesModels ? { usesModels: true } : {}),
    ...(opts.surfaces ? { surfaces: opts.surfaces } : {}),
    // The emitted entity model (#1214) — metadata like envSpec/surfaces, not in any digest:
    // it describes what the migrations built, it does not build anything.
    ...(model ? { model } : {}),
    // #3539: the three artifacts as text, which a listed promote is ranked by (K-65).
    artifacts: readReleaseArtifacts(opts.dir),
    ...(concept !== undefined ? { concept } : {}),
    // #1321: the declared output surface travels with the version — `openapi.json`
    // is built inside the vertical and never sent, so the platform has no other way
    // to know which declared fields anything is even capable of returning.
    ...(outputSurface ? { outputSurface } : {}),
    // #1232: the declared schedules travel with the version — the dashboard's
    // schedule-health view needs `everyMinutes`, which exists nowhere off the manifest.
    ...(schedules ? { schedules } : {}),
    ...(freshness ? { freshness } : {}),
    // #1902: the vertical's own sweeper classes, `[]` for none — what the control plane decides
    // from whether to supply the platform's. Absent only when the entry could not be read.
    ...(sweeperClasses ? { sweeperClasses } : {}),
    // ALWAYS sent, `[]` when the modules declare none — the same reasoning `outbound`
    // below carries. Absence means "pushed before this field existed", which the flow
    // view reads as "nothing to compare"; a new-CLI push with no events must not read
    // as that, or an app that declares none loses its provider findings too.
    declaredEvents,
    ...(declaredEventsTruncated ? { declaredEventsTruncated: true } : {}),
    // K-74: the imports' receiver policies, outside the registry so a retry change moves no
    // permission digest. Absent when none is declared: absent and empty mean the same here.
    ...(importDelivery.length > 0 ? { importDelivery } : {}),
    // The SQL migrations (#1677), sent as `[]` when there are none for the same reason:
    // absence is what a pre-#1677 push looks like, and the promote dialog reads it as
    // "SQL not available".
    migrations: migrations.migrations,
    // The declared outbound surface (#303, D-46) — ALWAYS sent, `[]` when undeclared,
    // because absence means "pre-#303 push" to the egress worker (unenforced, metered
    // only) and a new-CLI push must not read as that. Unlike the metadata above it is
    // enforcement input, versioned with the code it ships beside.
    outbound: opts.outbound ?? [],
    // D-86: a public read, absent when none is declared, so an app without one pushes the manifest
    // it did before. A malformed declaration stops the push here, naming the field.
    ...publicReadField(opts.publicRead),
    // The declared outgoing peer calls (#1706), on exactly `outbound`'s terms: always sent,
    // `[]` when undeclared, because absence means "pre-#1706 push" (unenforced) and a
    // new-CLI push must not read as that. Enforcement input, versioned with the code.
    calls: declared.calls ?? [],
    // The vertical's connector declarations (vertical-connectors.md §5.1), absent when none, so a
    // vertical without connectors pushes the manifest it did before. Their standing grants are
    // also in `registry.connectors`, which the permission digest covers.
    ...(connectors ? { connectors } : {}),
    // The issuer scopes the app's machine client should hold (#3134), absent when none is
    // declared, so an app without them pushes the manifest it did before.
    ...(declaredIssuerScopes.data.length > 0 ? { issuerScopes: declaredIssuerScopes.data } : {}),
    // Where the app's people come from (K-63), absent when undeclared, so a vertical that owns its
    // people pushes the manifest it did before.
    ...(declaredPeople ? { people: declaredPeople } : {}),
    // The one dependency (target §3, first slice) as written, absent when undeclared, so an app
    // without it pushes the manifest it did before. What runs is the fields above it folded into.
    ...(declared.dependencies ? { dependencies: declared.dependencies } : {}),
    // The declared permission surface travels with the bundle (D-39/D-41): keys+descriptions,
    // role templates, entity-grant shapes. Required — its content hash is digests.permission.
    registry,
    modules: declaredModules,
    digests: {
      manifest: await sha256(concat),
      permission: await permissionDigest(registry),
      migration: await migrationDigest(doClasses, migrations),
    },
  }));

  const form = new FormData();
  form.set('manifest', JSON.stringify(manifest));
  // The workspace pin rides WITH the push (not in the manifest — it is addressing, not
  // code, so it stays out of every digest). The control plane honors or refuses it.
  if (opts.tenant) form.set('tenant', opts.tenant);
  if (opts.allowFork) form.set('allowFork', '1');
  // Provenance rides beside the pin for the same reason: it describes THIS push, not the
  // code, so it stays out of every digest. Self-reported — a label, never authority. The
  // gate receipt rides with it (#955): the platform never sees the source this push was
  // linted against, so recording what the gate found — or that it was skipped — is the
  // only way an ungated version is a stored fact rather than a lost stdout warning.
  const resolvedPackages = resolvedBuildPackages(opts.dir);
  form.set('origin', JSON.stringify({ ...pushOrigin(), gate: linted.gate, ...(resolvedPackages.length > 0 ? { packages: resolvedPackages } : {}) }));
  for (const m of modules) {
    form.set(m.name, new Blob([m.content], { type: m.type ?? 'application/javascript+module' }), m.name);
  }
  // Static files ride the SAME multipart body under a distinct part namespace (#340). The
  // `asset:` prefix is what keeps the two kinds apart at the far end: a module part is
  // whatever is not prefixed, so an asset named `worker.js` cannot be mistaken for one —
  // and the served path (which may contain any URL character) never has to be legal as a
  // module name.
  for (const a of assets) {
    const part = `${ASSET_PART_PREFIX}${a.entry.path}`;
    form.set(part, new Blob([a.content], { type: a.entry.contentType }), part);
  }

  const startupHeapMB = await startup;
  return { form, dataLoss, ...(startupHeapMB !== undefined ? { startupHeapMB } : {}) };
}

/**
 * The waits before each further submit a busy builder refused (#2795): about eight minutes in
 * all. The builder refuses before it does anything, so the submit is safe to repeat. A builder
 * that queues builds answers this only once its own wait has run out; an older one answers it
 * whenever anything else in the workspace is using it, which is what reddened merge deploys.
 */
export const BUILDER_BUSY_BACKOFF_MS = [15_000, 30_000, 60_000, 120_000, 120_000, 120_000] as const;

const builderBusy = (status: number, body: string): boolean =>
  status === 409 && /\boperation already in progress\b/.test(body);

/**
 * What a push answers with: the version a deploy published, as the deploy route answers it. A
 * followed build's release also carries the version's label, which a resumed follow never chose.
 */
export type PushedRelease = { id: string; admission: string; deploymentRef: string; verticalSlug: string; version?: string; warnings?: string[]; dataLoss: DataLossCheck };

/** Submit persisted source input; the platform returns the release after building it. */
/**
 * The inline snapshot from which a push asks the platform which files its builder holds (#4196).
 * The index runs to a few hundred KB, so a smaller snapshot, which is any project that is not a
 * member of the platform's own workspace, is sent whole without asking.
 */
export const HELD_INDEX_WORTH_BYTES = 2 * 1024 * 1024;

/**
 * The file contents the platform's builder holds (#4196), or null when it lists none: a plane or
 * builder from before it, the builder's switch off, or a read that failed. Asking is an
 * optimisation, so no answer here ever fails a push; the snapshot is then sent inline.
 */
async function heldSourceOfPlane(plane: ReturnType<typeof planeFor>): Promise<ReadonlySet<string> | null> {
  try {
    const res = await plane.request('/source-builds/held-files');
    if (!res.ok) return null;
    const index = heldSourceIndex.safeParse(await res.json().catch(() => null));
    return index.success ? new Set(index.data.files) : null;
  } catch {
    return null;
  }
}

/**
 * The source a push sends. An app inside the platform's workspace carries the platform's own
 * packages, so its whole tree grows with every platform commit, while what is sent does not (#4196).
 * The upload limit is on what is sent: a tree over it is collected again with the files the builder
 * holds named by content, and refused only when the rest is over it still.
 */
/**
 * The snapshot, not the disk: it replaces the tree the platform builds, and its paths start at the
 * workspace root, which is where a member's lockfile lives. A push and `--check` (#4433) both ask.
 */
function assertPnpmLockfile(snapshot: SourceSnapshot): void {
  if (!snapshot.files.some((file) => file.path === 'pnpm-lock.yaml')) throw new Error(PNPM_LOCKFILE_REQUIRED);
}

/**
 * What `--check` judges of the source a push would send (#4433): the same snapshot, the same
 * refusals, with no login and no network. Every file counts as held, so the size limit, which a
 * push settles against the platform's builder, is not this check's to judge.
 */
export function checkSourceSnapshot(dir: string): void {
  assertPnpmLockfile(collectSourceSnapshot(dir, { has: () => true }));
}

async function snapshotToSend(opts: Pick<PushOptions, 'dir' | 'controlPlaneUrl' | 'authHeader'>): Promise<SourceSnapshot> {
  try {
    return collectSourceSnapshot(opts.dir);
  } catch (e) {
    if (!(e instanceof SourceOverUploadLimit)) throw e;
    const held = await heldSourceOfPlane(planeFor(opts.controlPlaneUrl, opts.authHeader, { advisory: true }));
    if (!held) throw e;
    const snapshot = collectSourceSnapshot(opts.dir, held);
    const named = snapshot.files.filter((file) => file.sha256 !== undefined).length;
    console.log(`sending ${(inlineSourceBytes(snapshot.files) / 1_000_000).toFixed(1)} MB of source: the platform builder holds ${named} of its ${snapshot.files.length} files`);
    return snapshot;
  }
}

/**
 * A snapshot with every file whose content the builder holds named by its SHA-256 instead of
 * carried (#4196): the builder writes those from its own copy, checking the hash, so it stages the
 * same tree. Answers the bytes left inline beside the bytes before.
 */
export function nameHeldFiles(snapshot: SourceSnapshot, held: ReadonlySet<string>): { snapshot: SourceSnapshot; inline: number; before: number } {
  const files = snapshot.files.map((file) => {
    if (file.base64 === undefined) return file;
    const sha256 = createHash('sha256').update(Buffer.from(file.base64, 'base64')).digest('hex');
    return held.has(sha256) ? { path: file.path, sha256, executable: file.executable } : file;
  });
  return { snapshot: { ...snapshot, files }, inline: inlineSourceBytes(files), before: inlineSourceBytes(snapshot.files) };
}

/**
 * Submits a build of a snapshot or a pinned revision. A snapshot of at least
 * `HELD_INDEX_WORTH_BYTES` names the files the platform's builder already holds by content and
 * sends the rest (#4196); for an app inside the platform's workspace that is most of the platform's
 * own packages. A builder rolled over between the index and the build may not hold one, and refuses
 * the tree in `HELD_SOURCE_UNRESOLVED`'s words: the same tree is then sent again with every file
 * inline, which is what a CLI from before #4196 sends, and what a platform listing nothing gets.
 * A snapshot that comes in with held files named is one too large to send inline (`snapshotToSend`):
 * it is sent as it is, and that refusal says to push again.
 */
export async function uploadSource(
  opts: { controlPlaneUrl: string; authHeader: Record<string, string>; slug: string; log?: (line: string) => void },
  input: SourceBuildRequest,
): Promise<PushedRelease> {
  const plane = planeFor(opts.controlPlaneUrl, opts.authHeader, { advisory: true });
  if (input.snapshot?.files.some((file) => file.sha256 !== undefined)) {
    try {
      return await sendSource(plane, opts, input);
    } catch (e) {
      if (!(e instanceof Error) || !e.message.includes(HELD_SOURCE_UNRESOLVED)) throw e;
      throw new Error(
        'the platform builder is being redeployed and does not hold every file this push named by content, and the source is too large to send whole; ' +
          'nothing was published. The redeploy takes up to an hour: push again after it.',
        { cause: e },
      );
    }
  }
  const whole = input.snapshot && inlineSourceBytes(input.snapshot.files) >= HELD_INDEX_WORTH_BYTES ? input.snapshot : undefined;
  const held = whole ? await heldSourceOfPlane(plane) : null;
  const named = whole && held ? nameHeldFiles(whole, held) : undefined;
  if (!named || named.inline === named.before) return sendSource(plane, opts, input);
  const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);
  (opts.log ?? console.log)(`sending ${mb(named.inline)} MB of source: the platform builder holds the other ${mb(named.before - named.inline)} MB of ${mb(named.before)} MB`);
  try {
    return await sendSource(plane, opts, { ...input, snapshot: named.snapshot });
  } catch (e) {
    if (!(e instanceof Error) || !e.message.includes(HELD_SOURCE_UNRESOLVED)) throw e;
    console.warn('the platform builder no longer holds every file this push named by content (it was redeployed meanwhile); sending the source again with every file inline');
    return sendSource(plane, opts, input);
  }
}

async function sendSource(
  plane: ReturnType<typeof planeFor>,
  opts: { controlPlaneUrl: string; slug: string; log?: (line: string) => void },
  input: SourceBuildRequest,
): Promise<PushedRelease> {
  const path = `/verticals/${encodeURIComponent(opts.slug)}/deploy`;
  const url = plane.urlFor(path);
  (opts.log ?? console.log)(`submitting source → ${url}`);
  // Serialised once: the snapshot can be tens of MB, and a retry sends the same bytes. The snapshot
  // is written last and the header says so, so the control plane can decide the push by the fields
  // before it and stream the snapshot on to the builder rather than hold it; one that reads the
  // body whole reads it in any order, and ignores the header.
  const { snapshot, ...scalars } = input;
  if (/^(0|false|no)$/i.test((process.env.SUBSTRAT_ASYNC_BUILD ?? '').trim())) {
    (opts.log ?? console.log)('SUBSTRAT_ASYNC_BUILD is set to hold the push open, which this CLI no longer does: it asks for an accepted build and follows it. Unset it.');
  }
  const sent = JSON.stringify(snapshot ? { ...scalars, snapshot } : input);
  // D-66: every push asks for an accepted build: the platform answers 202 at once and the push
  // follows it. A push that did not ask may be refused with a 426 naming this.
  const headers = {
    'content-type': 'application/json',
    ...(snapshot ? { [SOURCE_SNAPSHOT_HEADER]: SOURCE_SNAPSHOT_LAST } : {}),
    prefer: RESPOND_ASYNC,
    // Which CLI asked, so the platform can name it in a refusal.
    [DEPLOY_CLIENT_HEADER]: deployClientHeader('cli', cliVersion()),
  };
  const attempts = 1 + BUILDER_BUSY_BACKOFF_MS.length;
  for (let attempt = 1; ; attempt++) {
    const res = await plane.request(path, { method: 'POST', headers, body: sent });
    const body = await res.text();
    if (!res.ok && attempt < attempts && builderBusy(res.status, body)) {
      const wait = BUILDER_BUSY_BACKOFF_MS[attempt - 1]!;
      console.warn(`the platform builder is busy with another build in this workspace; retrying in ${wait / 1000}s (attempt ${attempt + 1} of ${attempts})`);
      await new Promise((resolve) => setTimeout(resolve, wait));
      continue;
    }
    if (!res.ok) throw new Error(failureMessage('platform build failed', res.status, body));
    if (res.status === 202) {
      const accepted = sourceDeployAccepted.safeParse(parseJsonBody(body, url));
      if (!accepted.success) throw new Error(`the platform accepted the build but answered in a shape this CLI does not know (${url})`);
      const { buildId, status } = accepted.data;
      (opts.log ?? console.log)(`build ${buildId} accepted; following it until it is published`);
      (opts.log ?? console.log)(`  if this push stops before then, the build goes on: \`substrat push --follow ${resumeReference(status)}\` picks it up again`);
      return followAcceptedBuild(plane, buildId, status, opts.log);
    }
    return parseJsonBody(body, url);
  }
}

/** The progress route of build `buildId` of app `slug`, as the deploy route names it to a builder. */
const progressPath = (slug: string, buildId: string): string =>
  `/verticals/${encodeURIComponent(slug)}/deploy/${encodeURIComponent(buildId)}`;

/** A progress route the platform answered: one app's, one build's, and, for staff, one workspace's. */
const PROGRESS_PATH = /^\/verticals\/[^/?#]+\/deploy\/([^/?#]+)(\?tenantId=[^&#]+)?$/;

/**
 * What `--follow` is told to pick a build up again by: the progress route the platform answered,
 * whole. It names the slug the build was accepted for (a push's `--slug` included) and, for staff,
 * the workspace, and a builder addressing its own full id is not prefixed twice, so it reads the
 * same record whoever follows it and from wherever.
 */
const resumeReference = (status: string): string => `'${status}'`;

/**
 * The build `substrat push --follow <ref>` names: a build id of the app in `slug`, or a progress route
 * the platform answered when it accepted one (`resumeReference`), which is read as it is.
 */
export function followTarget(ref: string, slug: string): { buildId: string; status: string } {
  const trimmed = ref.trim();
  if (trimmed.startsWith('/')) {
    const route = PROGRESS_PATH.exec(trimmed);
    if (!route) throw new Error(`--follow takes a build id, or the progress route a push printed (/verticals/<slug>/deploy/<buildId>); got ${trimmed}`);
    return { buildId: decodeURIComponent(route[1]!), status: trimmed };
  }
  if (!trimmed || /[/?#\s]/.test(trimmed)) throw new Error(`--follow takes a build id, or the progress route a push printed; got '${ref}'`);
  if (!slug) throw new Error('no --slug given and none in package.json — run `substrat push --follow` in the app\'s directory, or pass --slug');
  return { buildId: trimmed, status: progressPath(slug, trimmed) };
}

/**
 * Follow a build the platform already accepted (`substrat push --follow`), as a push that asked for
 * an accepted build follows it: what the build's record says, to the version it published or the
 * sentence it was refused with. A push that stopped following, its terminal closed or its network
 * gone, loses nothing the platform keeps.
 */
export async function followSourceBuild(
  opts: { controlPlaneUrl: string; authHeader: Record<string, string>; log?: (line: string) => void },
  target: { buildId: string; status: string },
): Promise<PushedRelease> {
  const plane = planeFor(opts.controlPlaneUrl, opts.authHeader, { advisory: true });
  (opts.log ?? console.log)(`following build ${target.buildId} → ${plane.urlFor(target.status)}`);
  return followAcceptedBuild(plane, target.buildId, target.status, opts.log);
}

/**
 * The waits before each read of an accepted build's progress (#2951), the last repeating: quick at
 * first, since a build that is refused at once is refused in seconds, then every 15 s.
 */
export const ACCEPTED_BUILD_POLL_MS = [2_000, 5_000, 10_000, 15_000] as const;
/**
 * How long a push follows an accepted build. The builder gives a build up two hours after
 * accepting it, waiting for its vertical included, and hands a built release over after that.
 */
export const ACCEPTED_BUILD_FOLLOW_MS = 150 * 60_000;
/** Reads in a row that may fail (the network, a 5xx, a 429) before a push stops following. */
export const ACCEPTED_BUILD_READ_FAILURES = 10;

/** What an accepted build's release reports for its data-loss check when the builder that built it kept none. */
const UNREPORTED_DATA_LOSS: DataLossCheck = { status: 'skipped', why: 'the platform did not report it for this build' };

/**
 * Follow a build the deploy route accepted to the version it published, reading its progress
 * route, and answer with the release. A failed build throws with the sentence the platform gave.
 */
async function followAcceptedBuild(plane: ReturnType<typeof planeFor>, buildId: string, status: string, log: (line: string) => void = console.log): Promise<PushedRelease> {
  // Said whenever the push stops following with the build's outcome still to come: the build goes on.
  const resume = `; the build goes on, and \`substrat push --follow ${resumeReference(status)}\` picks it up again`;
  const started = Date.now();
  let seen: string = 'building';
  let failures = 0;
  for (let read = 0; ; read++) {
    await new Promise((resolve) => setTimeout(resolve, ACCEPTED_BUILD_POLL_MS[Math.min(read, ACCEPTED_BUILD_POLL_MS.length - 1)]));
    if (Date.now() - started > ACCEPTED_BUILD_FOLLOW_MS) {
      throw new Error(
        `build ${buildId} was not published within ${ACCEPTED_BUILD_FOLLOW_MS / 60_000} minutes of this push following it` + resume,
      );
    }
    let res: Response;
    try {
      res = await plane.request(status);
    } catch (e) {
      if (++failures >= ACCEPTED_BUILD_READ_FAILURES) {
        throw new Error(`reading build ${buildId} failed: ${e instanceof Error ? e.message : String(e)}${resume}`, { cause: e });
      }
      continue;
    }
    const body = await res.text();
    if (res.status >= 500 || res.status === 429) {
      if (++failures >= ACCEPTED_BUILD_READ_FAILURES) throw new Error(failureMessage(`reading build ${buildId} failed`, res.status, body) + resume);
      continue;
    }
    // A login that ran out while the build ran says nothing about the build.
    if (!res.ok) throw new Error(failureMessage(`reading build ${buildId} failed`, res.status, body) + (res.status === 401 ? resume : ''));
    failures = 0;
    const progress = sourceDeployProgress.safeParse(parseJsonBody(body, plane.urlFor(status)));
    if (!progress.success) throw new Error(`the platform answered build ${buildId}'s progress in a shape this CLI does not know`);
    const now = progress.data;
    if (now.state === 'failed') throw new Error(`platform build failed: ${now.detail}`);
    if (now.state === 'published') {
      const { release } = now;
      return { ...release, dataLoss: (release.dataLoss ?? UNREPORTED_DATA_LOSS) satisfies DataLossCheck } as PushedRelease;
    }
    if (now.state === 'publishing' && seen !== 'publishing') log(`build ${buildId} built; publishing its release`);
    seen = now.state;
  }
}

/** Push defaults read from a vertical's package.json, so `substrat push` needs no flags. */
export interface VerticalMeta {
  permissions?: string;
  /** Registry slug: an explicit `substrat.slug`, else the package name with scope + a leading `demo-` stripped. */
  slug: string;
  /**
   * Whether the slug came from an explicit `substrat.slug` pin rather than being derived
   * from the package name. A derived slug silently FOLLOWS a package rename — the #399
   * lineage fork — so push prints a pin-it hint while this is false.
   */
  slugExplicit: boolean;
  /** Display name: an explicit `substrat.name`, else the slug title-cased. */
  name: string;
  /**
   * The workspace this project pushes to — `substrat.tenant`. Repo-scoped and reviewable,
   * because which tenant owns a vertical is a property of the project, not the machine:
   * the first push of a slug CLAIMS `<tenant>/<slug>`, so a machine-wide default silently
   * pointing at the wrong workspace would claim it for the wrong owner. Undefined → the
   * CLI prompts (interactive) or refuses (non-TTY); it never guesses.
   */
  tenant: string | undefined;
  /** package.json `version` — only a seed for the FIRST push of a brand-new slug. */
  versionSeed: string | undefined;
  /** The vertical's declared env-spec, from package.json `substrat.envSpec` — the static,
   *  code-free source the CLI can read at push time (like slug/name). Undefined if none. */
  envSpec: readonly unknown[] | undefined;
  /** Registry-driven install fields, from package.json `substrat.{ownerGrants,entitlements,provides,requires}`. */
  ownerGrants: readonly unknown[] | undefined;
  entitlements: readonly unknown[] | undefined;
  provides: readonly unknown[] | undefined;
  requires: readonly unknown[] | undefined;
  /** package.json `substrat.offers`/`substrat.uses` (D-89): platform protocol contracts, as written. */
  offers: unknown;
  uses: unknown;
  /** Declared provisioner intent (#455), from package.json `substrat.provisions`. */
  provisions: readonly unknown[] | undefined;
  /** Declared email-sender intent (#303), from package.json `substrat.sendsEmail`. */
  sendsEmail: boolean | undefined;
  /** Where the scope lifecycle is held (#1713), from package.json `substrat.lifecycle`. */
  lifecycle: unknown;
  /** Declared model-runtime intent (#1054), from package.json `substrat.usesModels`. */
  usesModels: boolean | undefined;
  /** Declared surfaces (K-26), from package.json `substrat.surfaces`: `[{ name, label }]`. */
  surfaces: readonly unknown[] | undefined;
  /** Declared outbound hosts (#303, D-46), from package.json `substrat.outbound`. Undefined
   *  = the key is absent, which the push STILL sends as `[]` — a new-CLI push always
   *  declares its outbound surface, and no third-party egress is the default. */
  outbound: readonly unknown[] | undefined;
  /** A declared public read (D-86), from package.json `substrat.publicRead`. */
  publicRead: unknown;
  /** Declared outgoing peer calls (#1706), from package.json `substrat.calls`. Undefined
   *  travels as `[]`, for `outbound`'s reason. */
  calls: readonly unknown[] | undefined;
  /** Where the app's people come from (K-63), from package.json `substrat.people`. */
  people: unknown;
  /** The one dependency declaration (target §3), from package.json `substrat.dependencies`. Read
   *  as written; a push folds and judges it (`checkedDependencies`). */
  dependencies: unknown;
  /** Declared issuer scopes (#3134), from package.json `substrat.issuerScopes`. Undefined
   *  travels as no field at all: the app asks for no machine client. */
  issuerScopes: readonly unknown[] | undefined;
}

/**
 * Derive push defaults from the vertical directory's package.json (the "it's already in
 * package.json" the CLI shouldn't make you retype). An explicit `"substrat": { slug, name }`
 * block wins; otherwise the slug is the package name's last segment with a `demo-` prefix
 * stripped (`@substrat-run/demo-meridian` → `meridian`) and the name is that title-cased.
 * Returns empty strings when there is no package.json — the caller then requires flags.
 */
export function readVerticalMeta(dir: string): VerticalMeta {
  let pkg: {
    name?: string;
    version?: string;
    substrat?: { permissions?: string; slug?: string; name?: string; tenant?: string; envSpec?: unknown[]; ownerGrants?: unknown[]; entitlements?: unknown[]; provides?: unknown[]; requires?: unknown[]; offers?: unknown; uses?: unknown; provisions?: unknown[]; sendsEmail?: boolean; lifecycle?: unknown; usesModels?: boolean; surfaces?: unknown[]; outbound?: unknown[]; publicRead?: unknown; calls?: unknown[]; people?: unknown; dependencies?: unknown; issuerScopes?: unknown[] };
  } = {};
  try {
    pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as typeof pkg;
  } catch {
    // No package.json (or unreadable) — slug/name stay empty and the CLI asks for --slug.
  }
  const bare = (pkg.name ?? '').split('/').pop()?.replace(/^demo-/, '') ?? '';
  const slug = pkg.substrat?.slug ?? bare;
  const title = slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const s = pkg.substrat;
  return {
    slug,
    ...(s?.permissions ? { permissions: s.permissions } : {}),
    slugExplicit: s?.slug !== undefined,
    name: s?.name ?? title,
    tenant: s?.tenant,
    versionSeed: pkg.version,
    envSpec: s?.envSpec,
    ownerGrants: s?.ownerGrants,
    entitlements: s?.entitlements,
    provides: s?.provides,
    requires: s?.requires,
    offers: s?.offers,
    uses: s?.uses,
    provisions: s?.provisions,
    sendsEmail: s?.sendsEmail,
    lifecycle: s?.lifecycle,
    usesModels: s?.usesModels,
    surfaces: s?.surfaces,
    outbound: s?.outbound,
    publicRead: s?.publicRead,
    calls: s?.calls,
    people: s?.people,
    dependencies: s?.dependencies,
    issuerScopes: s?.issuerScopes,
  };
}

/**
 * The vertical's emitted entity model (#1214), from the `model.json` beside its
 * package.json — the artifact `pnpm lint:model` emits and gates (#697). `undefined` when
 * there is none: a vertical that has not adopted the entity registry pushes exactly as it
 * did before. A present-but-malformed file REFUSES the push with the artifact named — it
 * means the file was hand-edited or emitted by an incompatible toolchain, and the control
 * plane would bounce the manifest anyway; failing here costs no network round-trip.
 */
/**
 * One line about the entity model, for the person reading a push or a `--check`.
 *
 * The absence of a `model.json` is a legitimate state and stays one — it is not an error
 * and this does not make it one. What it stopped being is SILENT. Every gate we ship passed
 * without mentioning the artifact, so the first and only place a builder learned their
 * version carried no model was a dashboard panel, after a successful deploy, saying so.
 * That is the wrong end of the loop for a fact the CLI has in its hand before the upload.
 *
 * Stated in both directions deliberately. A notice nobody ever sees the other half of reads
 * as noise; the count on the push that DOES carry one is what makes its absence conspicuous
 * the next time, and it is the cheapest possible confirmation that the file being emitted is
 * the file being shipped.
 */
export function formatDeclaredModel(
  // What it counts, and no more: an emitted model and one parsed at ingress both fit.
  model: { readonly entities: object; readonly lifecycles?: object } | undefined,
): string {
  if (!model) {
    return (
      'note: no model.json — this version will record no entity model.\n' +
      "  Emit one from the app's entity registry and check it in; the dashboard's\n" +
      '  Data → Model tab and `substrat model view .` both read that file.'
    );
  }
  const entities = Object.keys(model.entities).length;
  const lifecycles = Object.keys(model.lifecycles ?? {}).length;
  return (
    `entity model: ${entities} ${entities === 1 ? 'entity' : 'entities'}` +
    (lifecycles ? `, ${lifecycles} ${lifecycles === 1 ? 'lifecycle' : 'lifecycles'}` : '') +
    ' (model.json)'
  );
}

export function readDeclaredModel(dir: string): IngressModel | undefined {
  const file = join(dir, 'model.json');
  if (!existsSync(file)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  const result = emittedModel.safeParse(parsed);
  if (!result.success) {
    throw new Error(
      `${file} is not an emitted model — re-emit it (pnpm lint:model) rather than hand-editing.\n` +
        result.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n'),
    );
  }
  return result.data;
}

/**
 * What each operation declares it RETURNS (#1321), from the `openapi.json` beside
 * the vertical's package.json — the artifact `pnpm lint:api` emits and gates.
 *
 * Read from the emitted document rather than from the operation declarations
 * because the CLI has the file and not the module graph, and because the document
 * is already the gated, reviewed statement of the API surface. A paged read
 * contributes its ENTRY's fields: the envelope is the transport's, and the
 * question is which of the vertical's own fields anything returns.
 *
 * `undefined` when there is no `openapi.json` (a vertical that emits none pushes
 * exactly as before) and, unlike `model.json`, a malformed one does NOT refuse the
 * push: this surface is an observability nicety, and failing a deploy over it
 * would trade a working release for a dashboard panel.
 */
export function readDeclaredOutputSurface(dir: string): DeclaredOperationOutput[] | undefined {
  const file = join(dir, 'openapi.json');
  if (!existsSync(file)) return undefined;
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  const paths = (doc as { paths?: Record<string, Record<string, unknown>> }).paths;
  if (!paths || typeof paths !== 'object') return undefined;

  const propertiesOf = (schema: unknown): string[] => {
    if (!schema || typeof schema !== 'object') return [];
    const s = schema as { type?: string; properties?: Record<string, unknown>; items?: unknown };
    // A list read declares an array; its ENTRY carries the fields worth counting.
    if (s.type === 'array') return propertiesOf(s.items);
    return s.properties && typeof s.properties === 'object' ? Object.keys(s.properties) : [];
  };

  const out: DeclaredOperationOutput[] = [];
  const seen = new Set<string>();
  for (const methods of Object.values(paths)) {
    if (!methods || typeof methods !== 'object') continue;
    for (const op of Object.values(methods)) {
      const o = op as {
        operationId?: string;
        responses?: Record<string, { content?: Record<string, { schema?: unknown }> }>;
      };
      if (typeof o.operationId !== 'string' || seen.has(o.operationId)) continue;
      // 200 and 201: a create answers 201 with the same body shape a read returns.
      const res = o.responses?.['200'] ?? o.responses?.['201'];
      const fields = propertiesOf(res?.content?.['application/json']?.schema);
      // No declared properties (204, a scalar) contributes nothing rather than an
      // empty row, so "absent" means the same thing everywhere in the surface.
      if (fields.length === 0) continue;
      seen.add(o.operationId);
      out.push({ operationId: o.operationId, fields: fields.slice(0, DECLARED_OUTPUT_FIELDS_MAX) });
    }
  }
  return out.length > 0 ? out.slice(0, 500) : undefined;
}

/**
 * Pin the pushed-to workspace into the project's package.json (`substrat.tenant`) so every
 * later push — any teammate, any machine, CI — lands in the same workspace without asking.
 * Preserves the file's indentation style (best-effort sniff); throws if there is no
 * parseable package.json — the caller only offers pinning when meta came from one.
 */
export function pinTenant(dir: string, tenant: string): void {
  const path = join(dir, 'package.json');
  const raw = readFileSync(path, 'utf8');
  const pkg = JSON.parse(raw) as Record<string, unknown> & { substrat?: Record<string, unknown> };
  pkg.substrat = { ...pkg.substrat, tenant };
  const indent = /^(\s+)"/m.exec(raw)?.[1] ?? '  ';
  writeFileSync(path, JSON.stringify(pkg, null, indent) + '\n');
}

function parseSemver(v: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function isNewer(a: [number, number, number], b: [number, number, number]): boolean {
  return a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2])));
}

/**
 * The next version to push for a slug: the registry's highest semver, patch-bumped — so a
 * builder never hand-tracks the number. Falls back to the package.json seed (or `0.0.1`) for
 * the first push of a slug the registry has never seen. A non-semver latest is bumped as-is
 * would be wrong, so those are skipped when finding the max.
 *
 * Takes CANDIDATE slugs because the caller may not know the registry id its push will
 * land on: a pinned push claims `<tenantSlug>/<slug>` in general but a legacy bare row
 * owned by the pin stays bare — so cli.ts asks for both and the max across them wins
 * (they are the same lineage; at most one exists in practice).
 */
export async function nextVersion(
  controlPlaneUrl: string,
  header: Record<string, string>,
  slugs: readonly string[],
  seed: string | undefined,
): Promise<string> {
  const client = planeFor(controlPlaneUrl, header);
  let best: [number, number, number] | null = null;
  for (const slug of slugs) {
    // The max semver must see EVERY version, so walk the paged list to the end.
    const versions = await walkPages((page) => client.listVersions(slug, page)).catch(() => [] as { version: string }[]);
    for (const v of versions) {
      const t = parseSemver(v.version);
      if (t && (!best || isNewer(t, best))) best = t;
    }
  }
  if (best) return `${best[0]}.${best[1]}.${best[2] + 1}`;
  return seed && parseSemver(seed) ? seed : '0.0.1';
}

/**
 * A preview's version LABEL — a semver PRERELEASE (`<base>-<tag>.<n>`), never a release
 * coordinate. `parseSemver` is anchored `^\d+\.\d+\.\d+$`, so a prerelease is skipped when
 * the registry max is computed (`nextVersion` above): a preview push is legible — it names
 * the release it rehearses — yet FREE, unable to collide with or advance the coordinate the
 * repo owns. Auto-bumping to a real coordinate is what put holes in our registry (issue #509,
 * ask (e)). `<n>` disambiguates successive pushes to the same tag on the same base.
 */
export async function previewVersion(
  controlPlaneUrl: string,
  header: Record<string, string>,
  slugs: readonly string[],
  seed: string | undefined,
  tag: string,
): Promise<string> {
  const client = planeFor(controlPlaneUrl, header);
  const all: string[] = [];
  for (const slug of slugs) {
    const versions = await walkPages((page) => client.listVersions(slug, page)).catch(() => [] as { version: string }[]);
    for (const v of versions) all.push(v.version);
  }
  // The release this preview rehearses: max stable coordinate + 1 (prereleases skipped).
  let release: [number, number, number] | null = null;
  for (const v of all) {
    const t = parseSemver(v);
    if (t && (!release || isNewer(t, release))) release = t;
  }
  const baseVer = release ? `${release[0]}.${release[1]}.${release[2] + 1}` : seed && parseSemver(seed) ? seed : '0.0.1';
  // Climb `<n>` past any existing `<base>-<tag>.<n>` so a re-push never reuses a label.
  const prefix = `${baseVer}-${tag}.`;
  let maxN = 0;
  for (const v of all) {
    if (v.startsWith(prefix)) {
      const n = Number(v.slice(prefix.length));
      if (Number.isInteger(n) && n > maxN) maxN = n;
    }
  }
  return `${prefix}${maxN + 1}`;
}

/** The manifest's `publicRead` (D-86), normalised from package.json `substrat.publicRead`; `{}` when none. */
export function publicReadField(raw: unknown): { publicRead?: { maxBytes: number } } {
  const declared = publicReadDeclarationOf(raw, 'package.json substrat');
  return declared ? { publicRead: { maxBytes: declared.maxBytes } } : {};
}
