import { z } from 'zod';
import { moduleId, permissionKey, scopeId, tenantId, verticalSlug } from './ids.js';
import { peopleDeclaration, type PeopleDeclaration } from './people.js';
import { PEER_CALLS_MAX, appDependencies } from './dependencies.js';
import { envVarSpec, capability, lifecycleHold, declaredEntityType, freshnessSpec, manifestDelegation, permissionDeclaration, receiverDelivery, scheduleSpec, PLATFORM_BINDING_PREFIX, type ModuleManifest } from './manifest.js';
import { eventType } from './events.js';
import { offerSpec } from './peer.js';
import { roleDefinition, type RoleDefinition } from './permission.js';
import { declaredSurface } from './routing.js';
import { emittedModel } from './model.js';
import { scopeDumpTable } from './introspection.js';
import { STORE_DUMP_PAGE_MAX_BYTES } from './scope-store-envelope.js';
import { substratError } from './errors.js';
import { blankReason } from './review-text.js';
import { SCOPE_STORE_CANARY, STORE_DRIVER_ID } from './script-names.js';
import { bindingShapeBreaks, bindingShapeRefusal } from './registry-diff.js';
import { connectionLandingBind, connectionLandingOptions } from './connection-landing.js';
import { connectionProvider } from './connections.js';
import { outboundHost } from './outbound-host.js';
import { PUBLIC_READ_MAX_BYTES_CEILING } from './public-read.js';
import { credentialBindingProblems, type BoundField } from './credential-binding.js';
import { typedHostFieldOf, verticalConnectorDeclarations, verticalConnectorProvider, type VerticalConnectorDeclaration } from './vertical-connector.js';
import { issuerScopes } from './machine-client.js';
import { MAX_DELEGATED_PERMISSIONS, OWN_KEYS, delegationChannels } from './delegations.js';
import { delegationOffenceLine, delegationOffences } from './delegation-surface.js';
import { SCOPE_TYPE_NAME, scopeTypeMessage, scopeTypeOffences, scopeTypesDropped, scopeTypesDroppedRefusal, scopeTypesOf, type ScopeTypeDeclaration } from './scope-types.js';
import { storeOperationKeyMessage, storeOperationKeyOffences, type StoreOperationKeys } from './scope-store-proof.js';
import {
  ownerGrantSets,
  reservedKeyLine,
  reservedKeyOffences,
  reservedKeysOf,
  type ReservedKey,
  type ReservedKeySurface,
} from './reserved-keys.js';

// The deploy manifest is the JSON part a `substrat push` sends alongside the
// module files (self-serve-deploy.md). It lives here — not in the transport
// package — because BOTH ends must speak the same shape: the CLI builds and
// validates it before upload, the control plane re-parses it at the trust
// boundary and runs the §4 sandbox contract against the result. One schema,
// two parses, no drift.

/**
 * The runtime baseline a `runtimeNeeds` vertical builds against — the platform picks the
 * compatibility date, the builder never does. Advancing it is a platform release concern
 * (re-push under the new baseline), exactly like a kernel upgrade.
 *
 * MAINTAINED, not set-and-forget (#636): a stale baseline is the hand-copied-duplicate
 * disease D-38 exists to kill, one level up — while it sits still, hand-authored
 * wrangler-path dates advance past it, and the D-38 migration itself becomes a silent
 * compatibility DOWNGRADE for those verticals. Two guards hold the line mechanically:
 * a staleness test (packages/cli/test/push.test.ts) goes red when this date falls more
 * than ~6 months behind, and `resolveWranglerConfig` refuses a `runtimeNeeds` push whose
 * ignored wrangler.jsonc carries a NEWER date than this baseline. Keep advances a few
 * weeks behind today so builders' installed wrangler/workerd always know the date.
 *
 * The test runtime is a ceiling too: `control-plane-api`'s platform-entry suite runs an
 * upload at this date on the newest stable miniflare (4.20260730.0), whose workerd knows
 * dates up to 2026-08-06, which is why the baseline stands there and not later. Advancing
 * past it waits for a stable miniflare that knows the date.
 */
export const RUNTIME_BASELINE = '2026-08-06';

/**
 * One of the vertical's OWN stores: a durable state class the code exports, reached in the
 * worker through `binding`. This is the substrate-vocabulary side of what the wire manifest
 * calls `doClasses` + a `durable_object_namespace` binding — the §4 sandbox contract already
 * guarantees a vertical binds nothing BUT its own stores, so own-stores is the entire
 * vocabulary; there is nothing else a builder could legitimately say.
 */
export const storeNeed = z.object({
  /** How the worker reaches it: `env.<binding>`. SCREAMING_SNAKE, like an env key. */
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  /** The exported class implementing the store. */
  class: z.string().min(1),
});
export type StoreNeed = z.infer<typeof storeNeed>;

/**
 * A **per-tenant relational store** the platform provisions and hands to the vertical —
 * one independent SQL database *per tenant* (D1 on Cloudflare, a separate `.sqlite` file
 * on the pure adapter), reached in the worker through `binding` (#301). This is the third
 * distinct store shape, and the vocabulary keeps them apart on purpose:
 *
 * - `storeNeed` (own DO)          — the vertical's own durable class, one DO **per scope**.
 * - a static shared `d1` binding  — ONE database shared across every tenant (a build-time id).
 * - `tenantStoreNeed` (this)      — one platform-minted store **per tenant**. `relational`
 *   today on the wire; a blob is the same level, declared with `kind: 'blob'`
 *   (see `declaredTenantStore`).
 *
 * The load-bearing difference from a static `d1` binding: the builder supplies **no
 * database id**. The platform mints it per tenant in the tenant lifecycle and injects it,
 * which is what closes the ownership gap a bundle-chosen id left open (self-serve-deploy.md
 * §4, `control-plane-api/src/deploy.ts`). Because there is no id to declare, a per-tenant
 * store is a `runtimeNeeds` NEED, never a `declaredBinding` — nothing about it is bound
 * statically on the shared serving script.
 */
export const tenantStoreNeed = z.object({
  /** How the worker reaches this tenant's store: `host.tenantStore(tenantId, <binding>)`. */
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  /**
   * The store shape on the wire. `relational` only: a blob travels in `blobStores`,
   * so a control plane from before the union still parses the manifest it is sent.
   */
  kind: z.literal('relational').default('relational'),
});
export type TenantStoreNeed = z.infer<typeof tenantStoreNeed>;

/**
 * A per-tenant store as a builder declares it (`runtimeNeeds.tenantStores`).
 *
 * `kind` defaults to `relational`, so a declaration that predates the union keeps
 * its meaning. `blob` is the same store as an entry in `blobStores` — that list
 * stays accepted, and {@link partitionDeclaredStores} reads both spellings into
 * one set. The deploy manifest does not: blobs still leave in `blobStores`.
 */
export const declaredTenantStore = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  kind: z.enum(['relational', 'blob']).default('relational'),
});
export type DeclaredTenantStore = z.infer<typeof declaredTenantStore>;

/**
 * A platform-minted per-tenant store, as handed to the vertical at provision (K-31) and
 * resolvable again at request time. `ref` is **opaque to the vertical**: a D1 `database_id`
 * on Cloudflare, a per-tenant `.sqlite` path token on the pure adapter. The vertical opens
 * it through the host (`openTenantStore`) and never parses it — that indirection is what
 * lets one vertical run unchanged against D1 in production and separate SQLite files locally.
 */
export const tenantStoreHandle = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  kind: z.literal('relational'),
  ref: z.string().min(1),
});
export type TenantStoreHandle = z.infer<typeof tenantStoreHandle>;

/**
 * The env name a tenant's store is bound under on the Cloudflare serving script (#301,
 * PR-2): `<BINDING>__<TENANTID>`. One convention, shared by its two ends — the control
 * plane derives it when attaching the D1 binding to the serving script, and the vertical
 * worker derives it to look the binding up (`env[tenantStoreBindingName(handle.binding,
 * tenantId)]` narrows to a `D1Database`). It lives in contracts precisely so neither side
 * hardcodes the other's half. A tenant id is a ULID (uppercase alphanumeric) and the
 * declared binding is SCREAMING_SNAKE, so the result is always a valid binding name; the
 * double underscore keeps it out of the single-underscore namespace a builder would use.
 * On the pure adapter there is no binding to name — the handle's `ref` is the whole reach.
 */
export function tenantStoreBindingName(binding: string, tenantId: string): string {
  return perTenantBindingName(binding, tenantId);
}

/**
 * The ONE encoding behind {@link tenantStoreBindingName} and {@link blobStoreBindingName}
 * (#1995). Both halves are checked rather than assumed: a ULID has no `_`, so
 * `<BINDING>__<ULID>` splits exactly one way and names exactly one tenant — but only if the
 * id IS a ULID. An unchecked join of `X__<another id>` would name a different binding than
 * the tenant it claims to be. Refused here, once, for every caller.
 */
function perTenantBindingName(binding: string, tenant: string): string {
  if (!BINDING_NAME.test(binding)) {
    throw new Error(`not a per-tenant binding name: '${binding}' (expected SCREAMING_SNAKE)`);
  }
  if (!tenantId.safeParse(tenant).success) {
    throw new Error(`not a tenant id: '${tenant}' — a per-tenant binding is named by a ULID only`);
  }
  return `${binding}__${tenant}`;
}

const BINDING_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * A **per-tenant blob store** the platform provisions and hands to the vertical (#473) —
 * an object store for attachment bytes (an R2 bucket on Cloudflare, a directory on the
 * pure adapter), reached in the worker through `binding`. The fourth store shape, same
 * ownership story as `tenantStoreNeed`: the builder supplies **no bucket id** — the
 * platform mints one per tenant in the tenant lifecycle and injects it, so a blob store
 * is a `runtimeNeeds` NEED, never a `declaredBinding`. (A hand-authored static
 * `r2_bucket` binding remains admissible under §4 as an own store — this exists so
 * attachment bytes don't have to ride one: per-tenant minting closes the shared-bucket
 * ownership gap, and per-SCOPE isolation inside the store is platform-derived key
 * prefixes constructed only in kernel/adapter code, never in module or route code.)
 */
export const blobStoreNeed = z.object({
  /** How the worker reaches this tenant's store: `env[blobStoreBindingName(binding, tenantId)]`. */
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  /**
   * The store shape. Only `blob`. A new declaration should say
   * `tenantStores: [{ binding, kind: 'blob' }]` instead; this list stays so a
   * declaration already written keeps working.
   */
  kind: z.literal('blob').default('blob'),
});
export type BlobStoreNeed = z.infer<typeof blobStoreNeed>;

/**
 * A platform-minted per-tenant blob store, as handed over at provision (K-31). `ref` is
 * **opaque to the vertical**: an R2 bucket name on Cloudflare, a per-tenant directory
 * token on the pure adapter. The vertical never parses it — request-time reach is the
 * injected binding (Cloudflare) or the host's own resolution (pure adapter).
 */
export const blobStoreHandle = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  kind: z.literal('blob'),
  ref: z.string().min(1),
});
export type BlobStoreHandle = z.infer<typeof blobStoreHandle>;

/**
 * The env name a tenant's blob store is bound under on the Cloudflare serving script
 * (#473): `<BINDING>__<TENANTID>` — the same convention, and for the same reason, as
 * {@link tenantStoreBindingName}; the value narrows to an `R2Bucket` instead of a
 * `D1Database`. On the pure adapter there is no binding to name.
 */
export function blobStoreBindingName(binding: string, tenantId: string): string {
  return perTenantBindingName(binding, tenantId);
}

/**
 * The blob store attachment bytes live in (#1995). Fixed by the platform rather than named
 * by each vertical, because both ends of it are platform code: the push declares it for any
 * vertical whose modules declare `attachmentTargets` ({@link withAttachmentBlobStore}), and
 * the Cloudflare host resolves `env[blobStoreBindingName(ATTACHMENT_BLOB_BINDING, tenantId)]`
 * by itself. A vertical that had to remember either half was the defect: every deployed one
 * forgot both, and no upload could succeed on a hosted deploy.
 */
export const ATTACHMENT_BLOB_BINDING = 'ATTACHMENTS';

/** Whether any of these module manifests declares an attachment target (#1995). */
export function declaresAttachmentTargets(
  modules: readonly { readonly attachmentTargets?: readonly unknown[] }[],
): boolean {
  return modules.some((m) => (m.attachmentTargets?.length ?? 0) > 0);
}

/**
 * The blob stores a push declares (#1995): the vertical's own `runtimeNeeds.blobStores`, plus
 * {@link ATTACHMENT_BLOB_BINDING} when any module declares an attachment target — derived
 * from the same module manifests the permission surface is, so the need cannot drift from
 * the declaration that creates it. A hand-declared blob store of that name IS the attachment
 * store (the kind is a single literal), so it is kept once. The same declaration written
 * as `tenantStores: [{ binding: 'ATTACHMENTS', kind: 'blob' }]` is that store too: a raw
 * `RuntimeNeeds` still carries the blob there, and this function reads the kind rather
 * than treating every entry of that name as relational. A per-tenant RELATIONAL store
 * of that name is refused: it would be bound under the very `ATTACHMENTS__<tenant>` name the
 * host reads attachment bytes through. (A static binding of the name is the push's to refuse,
 * since only it reads the wrangler config those come from.)
 */
export function withAttachmentBlobStore(
  needs:
    | {
        readonly blobStores?: readonly BlobStoreNeed[];
        readonly tenantStores?: readonly { binding: string; kind?: 'relational' | 'blob' }[];
      }
    | undefined,
  /** {@link declaresAttachmentTargets} over the vertical's modules. */
  attaches: boolean,
): BlobStoreNeed[] {
  const stores = [...(needs?.blobStores ?? [])];
  for (const store of needs?.tenantStores ?? []) {
    if (store.kind !== 'blob') {
      if (store.binding === ATTACHMENT_BLOB_BINDING) {
        throw new Error(
          `runtimeNeeds.tenantStores declares '${ATTACHMENT_BLOB_BINDING}', the binding the platform keeps for ` +
            `attachment bytes (#1995) — rename that store; attachments need no declaration of their own`,
        );
      }
      continue;
    }
    if (!stores.some((kept) => kept.binding === store.binding)) {
      stores.push({ binding: store.binding, kind: 'blob' });
    }
  }
  if (attaches && !stores.some((s) => s.binding === ATTACHMENT_BLOB_BINDING)) {
    stores.push({ binding: ATTACHMENT_BLOB_BINDING, kind: 'blob' });
  }
  return stores;
}

/**
 * How the runtime routes a request between the vertical's STATIC files and its worker
 * (#340) — the substrate-vocabulary form of Cloudflare's `assets.config`. Every field is
 * optional with a runtime default, so a vertical that only wants "serve my SPA" declares
 * a directory and nothing else.
 *
 * The two that matter for a Substrat vertical, and why:
 * - `notFoundHandling: 'single-page-application'` — a deep client route (`/jobs/123`) is
 *   not a file, and must resolve to `index.html` rather than 404. This is the inline
 *   `serveAsset` fallback, expressed as configuration.
 * - `runWorkerFirst` — SPA fallback would otherwise swallow the vertical's OWN routes,
 *   which are not files either. Listing `/api/*` + `/internal/*` keeps the worker in
 *   front of exactly the paths it owns while everything else is served from the edge
 *   without invoking it. `true` runs the worker in front of every request (asset serving
 *   still happens behind it) — correct only for a vertical that inspects every path.
 */
export const assetRouting = z.object({
  /** Trailing-slash/`.html` normalisation. Cloudflare's default is `auto-trailing-slash`. */
  htmlHandling: z
    .enum(['auto-trailing-slash', 'force-trailing-slash', 'drop-trailing-slash', 'none'])
    .optional(),
  /** What a path matching no asset gets. `none` (default) falls through to the worker. */
  notFoundHandling: z.enum(['none', '404-page', 'single-page-application']).optional(),
  /** Routes the worker handles BEFORE asset matching — `true` for all, or a glob list. */
  runWorkerFirst: z.union([z.boolean(), z.array(z.string().min(1)).min(1)]).optional(),
});

/**
 * Prefixes the PLATFORM routes worker-first, whatever a vertical declared.
 *
 * A `.well-known` URI is a protocol surface — RFC 8615 reserves it for exactly that —
 * so a SPA must never answer one. Left to the vertical this is a rule that rots: the
 * MCP surface (#112) mounts `/.well-known/oauth-protected-resource/*` because RFC 9728
 * requires it at the origin root, ticket0's manifest did not list it, and the asset
 * layer served `index.html` from the edge without ever invoking the worker. The route
 * was registered correctly and unreachable, which no lint or test can see: it fails one
 * layer below the code, in production only.
 *
 * So the platform adds it rather than asking. A vertical that mounts nothing there is
 * unaffected — its own catch-all answers 404, which is what the asset layer would have
 * said anyway.
 */
export const PLATFORM_WORKER_FIRST_PREFIXES = ['/.well-known/*'] as const;

export type AssetRouting = z.infer<typeof assetRouting>;

/**
 * The vertical's STATIC files, as a NEED (#340): a directory of built bytes the platform
 * uploads to the runtime's own asset store, served from the edge without invoking the
 * worker. Native assets are not a binding — they are a top-level upload path — so this is
 * a `runtimeNeeds` need and never rides the §4 binding allowlist (see
 * {@link ADMISSIBLE_BINDING_TYPES}); the platform's own hash verification is what makes
 * accepting builder-supplied bytes safe (self-serve-deploy.md §4.1).
 *
 * Replaces the inline-into-the-worker workaround every demo carried while WfP dispatch had
 * no asset path: base64 in the bundle costs ~+33 % against the script-size limit, is
 * re-parsed on every cold start, and invokes the worker for every image.
 */
export const assetsNeed = assetRouting.extend({
  /** Directory of built files, relative to the vertical root (e.g. `app/dist`). */
  directory: z.string().min(1),
});
export type AssetsNeed = z.infer<typeof assetsNeed>;

// The reserved operations live beside the envelope that admits them, a module that imports nothing.
export { RESERVED_STORE_OPERATIONS, STORE_FENCE_OPERATION, type ReservedStoreOperation } from './scope-store-envelope.js';

/** The operations a vertical may invoke on a scope store. No `substrat.*` name belongs here. */
export interface StoreOperationCatalog {
  readonly operations: readonly string[];
}

/** The longest store operation name (#2207 §6). */
export const STORE_OPERATION_NAME_MAX = 64;

/**
 * A store operation name is a fixed label (#2207 §6): no `@`, no whitespace, no `:`,
 * at most {@link STORE_OPERATION_NAME_MAX} characters. The name goes on an invocation
 * line tenant members can read, so a name built from input (`lookup:<email>`) is
 * refused rather than logged. The reserved `substrat.*` names are labels too.
 */
export const storeOperationName = z
  .string()
  .min(1)
  .max(STORE_OPERATION_NAME_MAX)
  .regex(/^[^@:\s]+$/, { message: 'a store operation name is a fixed label: no @, no whitespace, no :' });

export const storeCatalogOperation = storeOperationName.refine((name) => !name.startsWith('substrat.'), {
    message: 'a catalog operation cannot use the substrat. prefix — those names are the platform’s',
  });

/** A store driver id: `[a-z0-9]+` (RFC scope-stores §10.7, L20). Part of every store script name. */
export const storeDriverId = z.string().regex(STORE_DRIVER_ID, { message: 'a store driver id is [a-z0-9]+' });

/** A decision-record lift must be admitted here in a reviewed change before it can register a driver. */
export const STORE_DRIVER_ADMITTED_ISOLATION_LIFTS = [
  // The graph driver, kept apart per object by its own design and by the review of each release.
  'D-67',
] as const satisfies readonly `D-${number}`[];

/** Normalized canonical identity shared by every published workspace package. */
export const STORE_DRIVER_PLATFORM_REPOSITORY = 'https://github.com/substrat-run/substrat';

/** Normalize package-manager repository URLs without changing the case of their path. */
export function normalizeStoreDriverRepositoryUrl(value: string): string | undefined {
  const source = value.startsWith('git+') ? value.slice(4) : value;
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) return undefined;
  const path = url.pathname.replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}`;
}

export function storeDriverRepositoryIsPlatformRepository(value: string): boolean {
  return normalizeStoreDriverRepositoryUrl(value) === STORE_DRIVER_PLATFORM_REPOSITORY;
}

const admittedIsolationLift = z.string().refine(
  (value) => (STORE_DRIVER_ADMITTED_ISOLATION_LIFTS as readonly string[]).includes(value),
  { message: 'the decision record has not been admitted as an isolation lift' },
);

export const storeDriverIsolationBasis = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('writtenInRepo') }).strict(),
  z.object({ kind: z.literal('decisionRecord'), decisionRecord: admittedIsolationLift }).strict(),
]);
export type StoreDriverIsolationBasis = z.infer<typeof storeDriverIsolationBasis>;

/**
 * Whether a registration's isolation basis admits an approval with these source references
 * (D-65). A driver written in this repo admits only references to the platform repository, so an
 * approval naming any other repository does not count as live under it. A decision record that
 * lifts D-63's isolation sentence admits the driver's own repositories.
 */
export function storeDriverBasisAdmits(
  basis: StoreDriverIsolationBasis,
  sourceReferences: readonly { readonly repository: string }[],
): boolean {
  if (basis.kind === 'decisionRecord') return true;
  return sourceReferences.length > 0 && sourceReferences.every((ref) => storeDriverRepositoryIsPlatformRepository(ref.repository));
}

/**
 * A store driver, registered in this repo (D-63/D-65): its id and its isolation basis, nothing
 * about a release. The class name, the operation catalog and the `schema` of each release are
 * facts of its approval, recorded in the control plane by the person who approved it. Strict, so a
 * registration still carrying a release pin is refused rather than silently ignored.
 */
const storeDriverRegistrationFields = z.object({
  // Held to the driver-id grammar first (L20), so a second driver cannot be added outside it.
  // No script name: the platform names the upload `scopeStoreScriptName(vertical, driver)`.
  driver: storeDriverId.pipe(z.literal('graph')),
  isolationBasis: storeDriverIsolationBasis,
  // The verticals the driver may serve. Absent, every vertical; a driver on a decision-record
  // lift must name them, so serving one more is a reviewed change here, not an operating rule.
  verticals: z.array(verticalSlug).readonly().optional(),
  // The driver's `substrat.erase` is not implemented yet: a subject erasure that would reach one
  // of its stores refuses and keeps the key, rather than record `{ erased: 0 }` as done.
  erasure: z.literal('pending').optional(),
  // The largest serialized page of its dump the driver takes or gives in one call (D-69). The
  // platform asks for pages within it, so a driver declares what its own runtime can hold.
  // Optional on the wire: the CLI parses the registry a plane serves (#2813), and a plane that
  // predates this field must still parse. Absent, the platform asks for `STORE_DUMP_PAGE_MAX_BYTES`.
  dumpPageMaxBytes: z.number().int().positive().max(STORE_DUMP_PAGE_MAX_BYTES).optional(),
});
const namesItsVerticals = (registration: { isolationBasis: { kind: string }; verticals?: readonly string[] }) =>
  registration.isolationBasis.kind !== 'decisionRecord' || registration.verticals !== undefined;
const namesItsVerticalsMessage = { message: 'a driver registered on a decision record names the apps it serves', path: ['verticals'] };

export const storeDriverRegistration = storeDriverRegistrationFields.strict().refine(namesItsVerticals, namesItsVerticalsMessage);
export type StoreDriverRegistration = z.infer<typeof storeDriverRegistration>;

/**
 * A registration as a control plane serves it (#2813), for a client that reads the plane's
 * registry. A key this release does not know is dropped rather than refused, so a CLI keeps
 * working against a plane that has since added a field; a file a person writes stays strict.
 */
export const servedStoreDriverRegistration = storeDriverRegistrationFields.strip().refine(namesItsVerticals, namesItsVerticalsMessage);

/**
 * How large a page of `driver`'s dump the platform asks for: what its registration declares, and
 * `STORE_DUMP_PAGE_MAX_BYTES` for a driver the registry does not hold (a dev host's own).
 */
export function storeDriverDumpPageBytes(driver: string): number {
  return STORE_DRIVERS.find((registration) => registration.driver === driver)?.dumpPageMaxBytes ?? STORE_DUMP_PAGE_MAX_BYTES;
}

/** Whether a registered driver may serve `vertical`: every vertical, unless its registration names them. */
export function storeDriverServesVertical(registration: StoreDriverRegistration, vertical: string): boolean {
  return registration.verticals === undefined || registration.verticals.includes(vertical);
}

/** Whether a registered driver's stores can erase a subject, so an erasure may count their answer. */
export function storeDriverErasesSubjects(registration: StoreDriverRegistration): boolean {
  return registration.erasure !== 'pending';
}

/**
 * Registered store drivers (D-63, D-65). A registered driver runs nothing until a person approves
 * a release of it in the control plane. `graph` is written outside this repo, so it stands on the
 * decision record that lifts D-63's isolation requirement for it (D-67). A registration here
 * declares its page size (D-69); only one parsed off the wire may lack it.
 */
export const STORE_DRIVERS: readonly (StoreDriverRegistration & { readonly dumpPageMaxBytes: number })[] = [
  {
    driver: 'graph',
    isolationBasis: { kind: 'decisionRecord', decisionRecord: 'D-67' },
    // D-67's narrow first use: the platform's own modeling vertical. A vertical whose operator
    // accepts the shared isolate is added here by name, in a reviewed change.
    verticals: ['modeling-studio'],
    erasure: 'pending',
    // Under the driver's 1 MB limit on a request, with room for the envelope around a page.
    dumpPageMaxBytes: 900_000,
  },
];

/** The most module bytes one release bundle may carry (#2300), decoded. A bigger upload is 413. */
export const STORE_RELEASE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * The most code modules one release bundle may carry (#2300, #2390, D-68): files Python can import
 * or load, by {@link isPythonCodeModule}. A data file beside them counts toward
 * {@link STORE_RELEASE_MAX_BYTES} and {@link STORE_RELEASE_MAX_FILES} only, and the module rule still
 * judges its name. A bigger upload is 422.
 */
export const STORE_RELEASE_MAX_MODULES = 1000;

/** The most files, code and data, one release bundle may carry (D-68). A bigger upload is 422. */
export const STORE_RELEASE_MAX_FILES = 4000;

/**
 * What Python loads code from under Pyodide: source (`.py`), bytecode (`.pyc`, imported without its
 * source), and a compiled extension or the shared library it links (`.so`, with an ABI tag before it
 * or a version after it, as in `libfoo.so.1.2`).
 */
const PYTHON_CODE_FILE = /\.(?:py|pyc)$|\.so(?:\.\d+)*$/;

/** The code forms {@link isPythonCodeModule} counts, as messages name them. */
export const PYTHON_CODE_FORMS = '.py, .pyc, .so';

/** Whether a release module is code Python can import or load, so it counts toward {@link STORE_RELEASE_MAX_MODULES} (D-68). */
export const isPythonCodeModule = (name: string): boolean => PYTHON_CODE_FILE.test(name);

/**
 * A driver's own module: one top-level package that starts with `driver_`, then identifiers,
 * ending in `.py`. The prefix keeps it off every name the Python entry imports or the runtime
 * provides.
 */
const PYTHON_DRIVER_MODULE = /^(driver_[a-z0-9_]+)(?:\/[A-Za-z_][A-Za-z0-9_]*)*\/[A-Za-z_][A-Za-z0-9_]*\.py$/;

/** The file in a release's `driver_` package that holds its canary fixture (#2814). */
export const STORE_CANARY_FIXTURE_FILE = 'substrat_canary.json';

/**
 * What a canary fixture holds: a small dump of the store, `{ tables }` in the scope-dump table
 * shape, as a chain of `substrat.export-page` merges to (D-69).
 */
export const storeCanaryFixture = z.object({ tables: z.array(scopeDumpTable) });

/**
 * The most rows a canary fixture holds (D-69). The canary stages a fixture a row a page and reads it
 * back the same way, so a fixture of N rows is a store move of N pages: a write and a read each,
 * inside a rollout's request. It is sized to the most one request moves of any store,
 * `STORE_REQUEST_BUDGET.pages` (300) in control-plane-api, which D-69 keeps well inside a Worker
 * invocation's subrequests; the canary's other calls are a fixed dozen. That holds a real graph
 * repository: 240 foundation rows and its first write are 241 (#2854).
 */
export const STORE_CANARY_FIXTURE_MAX_ROWS = 300;
export type StoreCanaryFixture = z.infer<typeof storeCanaryFixture>;

/**
 * A release's canary fixture (#2814): `driver_<package>/substrat_canary.json`, a small dump of this
 * release holding rows. The rollout's canary loads it a page at a time and expects it back
 * unchanged. It is covered by the release digest like every module, so it is approved with
 * the bytes, and it is never uploaded into a store script.
 */
const PYTHON_CANARY_FIXTURE = /^(driver_[a-z0-9_]+)\/substrat_canary\.json$/;

/** One segment of a vendored path: no empty segment, no `.` or `..`, no leading dot. */
const VENDORED_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/;

/**
 * Python 3.13's standard library, as `sys.stdlib_module_names` lists it: the Python the store
 * entry's compatibility date selects (Pyodide 3.13.2, whose list is CPython 3.13's). A vendored
 * copy of one of these could shadow the module the entry, its verifier glue or the runtime
 * imports. Hand-copied, and held to the runtime by `packages/store-entry-python/probe.mjs`, which
 * asks the running worker for its own list and for every top-level module it has loaded.
 */
const PYTHON_STDLIB_MODULES: readonly string[] = (
  '__future__ _abc _aix_support _android_support _apple_support _ast _asyncio _bisect _blake2 _bz2 _codecs _codecs_cn _codecs_hk ' +
  '_codecs_iso2022 _codecs_jp _codecs_kr _codecs_tw _collections _collections_abc _colorize _compat_pickle _compression ' +
  '_contextvars _csv _ctypes _curses _curses_panel _datetime _dbm _decimal _elementtree _frozen_importlib ' +
  '_frozen_importlib_external _functools _gdbm _hashlib _heapq _imp _interpchannels _interpqueues _interpreters _io ' +
  '_ios_support _json _locale _lsprof _lzma _markupbase _md5 _multibytecodec _multiprocessing _opcode _opcode_metadata ' +
  '_operator _osx_support _overlapped _pickle _posixshmem _posixsubprocess _py_abc _pydatetime _pydecimal _pyio _pylong ' +
  '_pyrepl _queue _random _scproxy _sha1 _sha2 _sha3 _signal _sitebuiltins _socket _sqlite3 _sre _ssl _stat _statistics ' +
  '_string _strptime _struct _suggestions _symtable _sysconfig _thread _threading_local _tkinter _tokenize _tracemalloc ' +
  '_typing _uuid _warnings _weakref _weakrefset _winapi _wmi _zoneinfo abc antigravity argparse array ast asyncio atexit ' +
  'base64 bdb binascii bisect builtins bz2 cProfile calendar cmath cmd code codecs codeop collections colorsys compileall ' +
  'concurrent configparser contextlib contextvars copy copyreg csv ctypes curses dataclasses datetime dbm decimal difflib ' +
  'dis doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib ' +
  'functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib ' +
  'importlib inspect io ipaddress itertools json keyword linecache locale logging lzma mailbox marshal math mimetypes ' +
  'mmap modulefinder msvcrt multiprocessing netrc nt ntpath nturl2path numbers opcode operator optparse os pathlib pdb ' +
  'pickle pickletools pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile pyclbr ' +
  'pydoc pydoc_data pyexpat queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select ' +
  'selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 sre_compile sre_constants sre_parse ssl ' +
  'stat statistics string stringprep struct subprocess symtable sys sysconfig syslog tabnanny tarfile tempfile termios ' +
  'textwrap this threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle turtledemo ' +
  'types typing unicodedata unittest urllib uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xml ' +
  'xmlrpc zipapp zipfile zipimport zlib zoneinfo'
).split(' ');

/**
 * The top-level names a vendored path may not take (#2390), each with why. A path's top-level
 * name is its first segment under `python_modules/` up to the first `.` or `-`, so a package
 * directory, a module, a compiled extension and a distribution's metadata all read as the name
 * they would be imported or installed as: `workers/`, `workers.py`, `workers.cpython-312.so` and
 * `workers_runtime_sdk-1.9.3.dist-info` are `workers`, `workers`, `workers` and
 * `workers_runtime_sdk`. A `prefix` row refuses every name that starts with one of its `names`.
 */
const PYTHON_VENDORED_RESERVED: readonly { readonly match: 'name' | 'prefix'; readonly names: readonly string[]; readonly why: string }[] = [
  { match: 'prefix', names: ['driver_'], why: 'it takes the driver package prefix' },
  { match: 'prefix', names: ['substrat_'], why: "it takes the entry's prefix" },
  // The SDK's own files, as workers-runtime-sdk 1.9 installs them: its package, the `asgi` module
  // beside it, its patch loader and the two stubs it ships for the runtime's private modules.
  { match: 'name', names: ['workers', 'workers_runtime_sdk', 'workers_py', 'asgi'], why: "it is the workers runtime SDK, which is the platform's runtime, not a vendored copy" },
  { match: 'prefix', names: ['_workers_sdk', '_cloudflare'], why: "it is the workers runtime SDK, which is the platform's runtime, not a vendored copy" },
  { match: 'name', names: ['js', 'pyodide', 'pyodide_js'], why: 'the Python workers runtime provides it' },
  { match: 'prefix', names: ['_pyodide'], why: 'the Python workers runtime provides it' },
  { match: 'name', names: ['__main__', 'sitecustomize', 'usercustomize'], why: 'the interpreter runs it when it starts' },
  { match: 'name', names: PYTHON_STDLIB_MODULES, why: "it is in Python's standard library" },
  // `sysconfig`'s data module, named for the platform (`_sysconfigdata__emscripten_wasm32-emscripten`
  // under Pyodide), so it is not in `sys.stdlib_module_names`. The probe found the runtime loads it.
  { match: 'prefix', names: ['_sysconfigdata'], why: "it is in Python's standard library" },
];
const PYTHON_VENDORED_RESERVED_NAMES = new Map(
  PYTHON_VENDORED_RESERVED.filter((row) => row.match === 'name').flatMap((row) => row.names.map((name) => [name, row.why] as const)),
);
const PYTHON_VENDORED_RESERVED_PREFIXES = PYTHON_VENDORED_RESERVED.filter((row) => row.match === 'prefix').flatMap((row) =>
  row.names.map((prefix) => [prefix, row.why] as const),
);

/** The file names a vendored path may not end in, each with why: installer output, not a dependency. */
const PYTHON_VENDORED_FILES: readonly { readonly match: 'name' | 'suffix'; readonly names: readonly string[]; readonly why: string }[] = [
  { match: 'suffix', names: ['.pth'], why: 'a path file runs code when the interpreter starts' },
  { match: 'name', names: ['pyvenv.cfg'], why: "it is a virtual environment's marker" },
  { match: 'suffix', names: ['.synced'], why: "it is an installer's sync marker" },
];

export type PythonStoreModuleClass =
  | { readonly kind: 'driver'; readonly packageName: string }
  | { readonly kind: 'canaryFixture'; readonly packageName: string }
  | { readonly kind: 'vendored' };

function refusePythonStoreModule(name: string, why: string): never {
  throw new Error(`a store driver release may not ship a module named '${name}': ${why}`);
}

/**
 * Which kind of module a Python store-driver release is shipping (#2390).
 *
 * The driver's own code is one `driver_<package>/…/<module>.py` file. Beside that package a
 * release may carry `python_modules/<path>`, the driver's dependencies, which the upload sends
 * as Data modules under the same names. Refused: a path that climbs (`..`), is absolute, or
 * contains a backslash; a vendored top-level name in {@link PYTHON_VENDORED_RESERVED}; a vendored
 * file in {@link PYTHON_VENDORED_FILES}.
 *
 * The script imports `workers` from the Python workers runtime the upload selects, not from a
 * copy in the bundle. A lock file is not a module here.
 */
export function classifyPythonStoreModule(name: string): PythonStoreModuleClass {
  if (name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
    refusePythonStoreModule(name, 'a path is relative and uses no backslash');
  }
  const parts = name.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    refusePythonStoreModule(name, 'a path does not climb out of the release');
  }
  const driver = PYTHON_DRIVER_MODULE.exec(name);
  if (driver) return { kind: 'driver', packageName: driver[1]! };
  const fixture = PYTHON_CANARY_FIXTURE.exec(name);
  if (fixture) return { kind: 'canaryFixture', packageName: fixture[1]! };
  if (!name.startsWith('python_modules/')) {
    refusePythonStoreModule(
      name,
      `a driver module is driver_<package>/…/<module>.py, its canary fixture driver_<package>/${STORE_CANARY_FIXTURE_FILE}, or a dependency is python_modules/<path>`,
    );
  }
  const rest = parts.slice(1);
  const top = rest[0]!.split(/[.-]/)[0]!;
  const reserved = PYTHON_VENDORED_RESERVED_NAMES.get(top) ?? PYTHON_VENDORED_RESERVED_PREFIXES.find(([prefix]) => top.startsWith(prefix))?.[1];
  if (reserved) refusePythonStoreModule(name, `a vendored path may not take the top-level name '${top}': ${reserved}`);
  const file = rest[rest.length - 1]!;
  const installer = PYTHON_VENDORED_FILES.find((row) =>
    row.names.some((fileName) => (row.match === 'name' ? file === fileName : file.endsWith(fileName))),
  );
  if (installer) refusePythonStoreModule(name, installer.why);
  if (!rest.every((part) => VENDORED_SEGMENT.test(part))) {
    refusePythonStoreModule(name, 'a vendored path is relative segments');
  }
  return { kind: 'vendored' };
}

/**
 * A release bundle as `substrat store-driver upload` sends it (#2300): the commit it was built from,
 * the module the platform's entry imports, and every module, base64. The control plane stores it
 * keyed by its {@link storeDriverReleaseDigest}, which it computes itself. Module names are judged
 * by {@link classifyPythonStoreModule} when the bundle arrives, the same rule its upload applies.
 */
export const storeDriverReleaseUpload = z
  .object({
    sourceCommit: z.string().regex(/^[0-9a-f]{40}$/, { message: 'a release source commit is 40 lowercase hex' }),
    entry: z.string().min(1),
    modules: z
      .array(z.object({ name: z.string().min(1), contentBase64: z.string() }).strict())
      .min(1)
      .max(STORE_RELEASE_MAX_FILES)
      .refine((modules) => modules.filter((module) => isPythonCodeModule(module.name)).length <= STORE_RELEASE_MAX_MODULES, {
        message: `a release carries at most ${STORE_RELEASE_MAX_MODULES} code modules (${PYTHON_CODE_FORMS})`,
      }),
  })
  .strict();
export type StoreDriverReleaseUpload = z.infer<typeof storeDriverReleaseUpload>;

export { STORE_RELEASE_DIGEST_TAG, storeDriverReleaseDigest } from './store-release-digest.js';

/**
 * Whether a version's stored manifest (`HostAdmin.versionManifest`) declares a scope
 * store (#2242). `null` is a version pushed before manifests were kept, which is before
 * scope stores, so it declares none. `undefined` is returned when the JSON cannot be
 * read as a stored manifest: the caller cannot tell, and must not read that as "none".
 */
export function scopeStoresDeclaredIn(manifestJson: string | null): boolean | undefined {
  if (manifestJson === null) return false;
  let raw: unknown;
  try {
    raw = JSON.parse(manifestJson);
  } catch {
    return undefined;
  }
  const parsed = storedDeployManifest.safeParse(raw);
  return parsed.success ? parsed.data.scopeStores.length > 0 : undefined;
}

/**
 * Whether the deployment running a version may hold a scope store — the gate subject
 * erasure fails closed on (#2242). A push declaring an unregistered driver is refused, so
 * with no driver in `drivers` nothing can hold one: false, and erasure proceeds as it did
 * before stores existed. Otherwise true when the manifest declares a store, or when it
 * is unknown (`undefined`: no version can be named, or it could not be read) or cannot
 * be parsed. False for a manifest that declares none, and for `null`, a version pushed
 * before manifests (and so stores) existed.
 */
export function mayHoldScopeStores(
  manifestJson: string | null | undefined,
  drivers: readonly StoreDriverRegistration[] = STORE_DRIVERS,
): boolean {
  if (drivers.length === 0) return false;
  if (manifestJson === undefined) return true;
  return scopeStoresDeclaredIn(manifestJson) ?? true;
}

/**
 * A platform-run object, one per scope (#2207). The builder names the binding and the
 * driver. The driver has no default. A scope store adds no binding to the vertical's upload
 * (RFC scope-stores §10.7, L1): the vertical reaches it only through the platform's hop.
 *
 * The field was `kind` until K-53's rename, with no alias: no vertical ever stored a scope
 * store, since none could be registered. A declaration still spelling `kind` is refused
 * with that rename named, rather than as a missing `driver` beside a silently dropped key.
 */
export const SCOPE_STORE_KIND_RENAMED = 'scopeStores[].kind was renamed driver: declare { binding, driver }';
export const scopeStoreNeed = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  driver: z.literal('graph'),
  kind: z.never({ message: SCOPE_STORE_KIND_RENAMED }).optional(),
});
export type ScopeStoreNeed = z.infer<typeof scopeStoreNeed>;

/** The env name the platform binds a scope store under. */
export function scopeStoreBindingName(binding: string): string {
  if (!BINDING_NAME.test(binding)) {
    throw new Error(`not a scope-store binding name: '${binding}' (expected SCREAMING_SNAKE)`);
  }
  return `${PLATFORM_BINDING_PREFIX}STORE_${binding}`;
}

/**
 * The object name the host builds (#2207). The vertical names a binding; the host
 * names the object, from the tenant and scope it has just checked and the vertical
 * the scope runs. Tenant, scope and binding contain no `/`. A vertical slug may,
 * and it sits between the two ids, so the name still splits one way.
 */
export function scopeStoreObjectName(tenantId: string, vertical: string, scopeId: string, binding: string): string {
  return `${tenantId}/${vertical}/${scopeId}/${binding}`;
}

/**
 * The object a release is canaried on (D-63, #2300), in the driver's canary script. Its vertical
 * segment is {@link SCOPE_STORE_CANARY}, which no vertical slug is, so no route a tenant reaches
 * names it; the tenant and scope ids are fresh for each canary and never in the directory.
 */
export function scopeStoreCanaryObjectName(tenantId: string, scopeId: string, binding: string): string {
  return scopeStoreObjectName(tenantId, SCOPE_STORE_CANARY, scopeId, binding);
}

/** `{ operation, input }` over the store's fetch. */
export const storeRequest = z.object({
  operation: storeOperationName,
  input: z.unknown().optional(),
});
export type StoreRequest = z.infer<typeof storeRequest>;

/** What a store answers when it refuses. `code` is the driver's, `status` is an HTTP
 *  error status: anything outside 400–599 is not a refusal, and not this envelope. */
export const storeErrorEnvelope = z.object({
  code: z.string().min(1),
  status: z.number().int().min(400).max(599),
  body: z.unknown().optional(),
});

/** `{ result }` or `{ error }`. Anything else is not this envelope. */
export const storeResponse = z.union([
  z.object({ result: z.unknown() }).strict(),
  z.object({ error: storeErrorEnvelope }).strict(),
]);
export type StoreResponse = z.infer<typeof storeResponse>;

/**
 * The codes the platform answers a store call with, never a store (#2815). A vertical
 * reads them as `storeCode`, so `substrat.` is reserved there as it is for operation
 * names: a store's own answer must not be mistaken for a platform answer, and one
 * carrying a reserved code is answered as `badEnvelope`.
 *
 * A refusal with a rule of its own carries that rule's code (#2406): `scopeMismatch` (403),
 * a call naming a scope other than the one its dispatch serves; `undeclaredBinding` (404),
 * a binding the calling version does not declare; `reservedOperation` (403), a `substrat.`
 * operation; `tooLarge` (413), a call body over `STORE_CALL_MAX_BYTES`. `refused` is
 * any other platform refusal (a 4xx), `unavailable` the platform unable to serve the call
 * (a 5xx), and `badEnvelope` a store answering outside this envelope. More codes may be
 * added: a caller reads an unknown `substrat.` code as `refused` on a 4xx and as
 * `unavailable` on a 5xx.
 */
export const PLATFORM_STORE_CODE = {
  refused: 'substrat.refused',
  unavailable: 'substrat.unavailable',
  badEnvelope: 'substrat.bad_envelope',
  scopeMismatch: 'substrat.scope_mismatch',
  undeclaredBinding: 'substrat.undeclared_binding',
  reservedOperation: 'substrat.reserved_operation',
  tooLarge: 'substrat.too_large',
  // #2996 (K-64): a call that carries no proof an operation minted. Refused before anything is signed.
  proofRequired: 'substrat.proof_required',
  // K-67: a call carrying a person's token the router could not verify, or could not sign as that
  // person. Refused, never made as the app instead.
  personRefused: 'substrat.person_refused',
} as const;

/** Whether `code` is reserved to the platform. See {@link PLATFORM_STORE_CODE}. */
export function isPlatformStoreCode(code: string): boolean {
  return code.startsWith('substrat.');
}

/**
 * What a store's HTTP answer says, judged the same on every path that has a status (#2810).
 * An `{ error }` envelope is the store's answer at any status, as on the in-process path,
 * which has none. `{ result }` counts only on a 2xx. Anything else is `undefined`, which the
 * caller answers as `PLATFORM_STORE_CODE.badEnvelope` (502).
 */
export function storeAnswerOf(status: number, json: unknown): StoreResponse | undefined {
  const parsed = storeResponse.safeParse(json);
  if (!parsed.success) return undefined;
  return 'error' in parsed.data || (status >= 200 && status < 300) ? parsed.data : undefined;
}

/**
 * What each reserved operation takes and answers (#2207). The result schemas are
 * objects so a later field is additive. A store moves in pages (D-69): see
 * {@link storeExportPageResult}.
 */
export const storeSizeResult = z.object({ bytes: z.number().int().nonnegative() });
export type StoreSizeResult = z.infer<typeof storeSizeResult>;

/**
 * `substrat.erase`'s input. `actors` (K-67), when present, are the person actors the control plane
 * computed for the subject, one per actor key it holds and per sign-in the erasure named
 * (`storePersonActors`): a driver that keeps rows by actor (a session bound to one) erases those as
 * well. Absent, a driver erases by `subjectId` alone, as before.
 */
export const storeEraseInput = z.object({
  subjectId: z.string().min(1),
  actors: z
    .array(z.string().regex(/^person:[A-Za-z0-9_-]{11}:[0-9a-f]{64}$/))
    .min(1)
    .max(64)
    .optional(),
});
export const storeEraseResult = z.object({ erased: z.number().int().nonnegative() });
export type StoreEraseResult = z.infer<typeof storeEraseResult>;

/**
 * One page of a store's dump (D-69). `tables` holds fragments in the shape #2450 gives a scope's
 * pages: a table's rows may spread over pages, each fragment names its table again, and every table
 * appears at least once across a chain. A driver may answer an empty last page. `cursor` is opaque:
 * `null` starts, and each answer's `next` continues, `null` after the last; a `next` equal to the
 * cursor asked with is a chain that does not move, and the reader refuses it.
 *
 * `maxBytes` bounds the page's serialized size, except that a page always holds at least one table
 * heading and one row. So `maxBytes: 1` is valid and means the smallest page, and one row larger
 * than `maxBytes` rides alone.
 *
 * A chain of pages is one moment of the store. `revision` is opaque and says which: while it stays
 * the same along a chain the pages are one read, and when it changes the reader starts again. How
 * the driver keeps that promise is its own (a pinned revision, refusing writes, a snapshot). Any
 * change to what the dump holds changes the revision, the reserved writes included: a commit, a
 * wipe, and an erase that erased something. The same state reads the same revision across chains,
 * and a revision that is a hash of the content is allowed, so a commit of identical content need
 * not move it. A driver never refuses a `maxBytes`; it may cut a smaller page.
 *
 * A row the driver could not take back in one `substrat.stage-page` (over its own declared
 * `dumpPageMaxBytes` plus the room it allows, which the driver decides) is refused here, naming the
 * table, so that a backup fails when it is taken and not when it is restored.
 */
export const storeExportPageInput = z.object({
  cursor: z.string().min(1).nullable(),
  maxBytes: z.number().int().positive(),
});
export const storeExportPageResult = z.object({
  tables: z.array(scopeDumpTable),
  next: z.string().min(1).nullable(),
  revision: z.string().min(1),
});
export type StoreExportPageResult = z.infer<typeof storeExportPageResult>;

/**
 * Holds one page aside, changing nothing a call can see. Page `seq` 0 starts the stage and drops any
 * other, so the old id can then neither stage nor commit. A stage id is not used again: naming the
 * stage last committed is refused. A stage the object does not hold is refused with status 409,
 * code `stage_refused`. Pages arrive in order; a `seq` already
 * held answers `staged: false` and changes nothing, so a lost answer may be retried, and a gap is
 * refused. A wipe drops every stage, and so does an erase, since a stage may hold the subject: a
 * restore racing an erase then fails at its commit, cleanly. A stage unused for longer than
 * `STORE_STAGE_MAX_AGE_MS` is dropped no later than the next call to the object. `substrat.size`
 * counts the stages a store holds.
 */
export const storeStagePageInput = z.object({
  stageId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  tables: z.array(scopeDumpTable),
});
export const storeStagePageResult = z.object({ staged: z.boolean() });
export type StoreStagePageResult = z.infer<typeof storeStagePageResult>;

/**
 * Replaces the whole object with the stage, atomically, and answers how many distinct tables it
 * wrote. This is the one step that changes the object: a stage abandoned or failed before its commit
 * leaves it as it was. A stage the object does not hold is refused (409 `stage_refused`), except
 * the one last committed: its commit answers the same count and changes nothing, so a lost answer
 * can be retried and a commit retry is safe. The driver remembers the last committed stage id and
 * count; only that stage answers, an older one is refused, and a wipe ends the memory (a new page 0
 * or an erase does not).
 */
export const storeCommitStageInput = z.object({ stageId: z.string().min(1) });
export const storeCommitStageResult = z.object({ tables: z.number().int().nonnegative() });
export type StoreCommitStageResult = z.infer<typeof storeCommitStageResult>;

/** Drops a stage, and answers whether the object held it. */
export const storeDiscardStageInput = z.object({ stageId: z.string().min(1) });
export const storeDiscardStageResult = z.object({ discarded: z.boolean() });
export type StoreDiscardStageResult = z.infer<typeof storeDiscardStageResult>;

export const storeWipeResult = z.object({});
export type StoreWipeResult = z.infer<typeof storeWipeResult>;

/**
 * `substrat.selfcheck` takes no input. The driver builds its whole runtime and only then answers,
 * with the catalog operations that runtime serves (#2814), and, for a driver that rewrites its own
 * level-0 foundation in place when it wakes a store, the foundation version the code brings (#3175).
 * A driver with no foundation leaves `foundation` out. The rollout's canary compares both with the
 * facts the release's approval records.
 */
export const storeSelfcheckResult = z.object({
  operations: z.array(storeCatalogOperation),
  foundation: z.number().int().nonnegative().optional(),
});
export type StoreSelfcheckResult = z.infer<typeof storeSelfcheckResult>;

/**
 * What each reserved operation answers, parsed (#2239). A plain map of the result
 * types, so a package that names one (the kernel's `callReservedStoreOperation`)
 * publishes no zod type of its own.
 */
export interface ReservedStoreResults {
  'substrat.export-page': StoreExportPageResult;
  'substrat.stage-page': StoreStagePageResult;
  'substrat.commit-stage': StoreCommitStageResult;
  'substrat.discard-stage': StoreDiscardStageResult;
  'substrat.size': StoreSizeResult;
  'substrat.wipe': StoreWipeResult;
  'substrat.erase': StoreEraseResult;
  'substrat.selfcheck': StoreSelfcheckResult;
}

/** One binding's storage, as `scopeStoreSizes` reports it. */
export const scopeStoreSize = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  bytes: z.number().int().nonnegative(),
});
export type ScopeStoreSize = z.infer<typeof scopeStoreSize>;

/**
 * What a vertical needs from the runtime, in substrate vocabulary (package.json
 * `substrat.runtimeNeeds`). A vertical authored with this section never writes deploy
 * config for a specific substrate — the CLI derives that at push time (D-38: builders
 * keep the substrate vocabulary; the Cloudflare mapping lives behind the platform).
 * A single shared relational database is still not bundle-declarable here; a PER-TENANT
 * relational store is, via `tenantStores` — the platform provisions it (self-serve-deploy.md
 * §4), so the vertical declares the NEED and never a database id.
 */
export const runtimeNeeds = z.object({
  /** The worker entry module, relative to the vertical root (e.g. `src/worker.ts`). */
  entry: z.string().min(1),
  /** Needs Node built-ins at runtime (crypto/streams shims — e.g. Better Auth). */
  needsNodeCompat: z.boolean().default(false),
  /** Command to run before bundling (SPA build, asset generation). Runs in the vertical root. */
  build: z.string().min(1).optional(),
  stores: z.array(storeNeed).default([]),
  /** One platform-run object per scope (#2207). `driver` has no default: it is the
   *  choice, and the only driver until a second one asks to widen the literal. A push
   *  of a driver with no registration is refused ({@link assertDeclaredScopeStores}). */
  scopeStores: z.array(scopeStoreNeed).default([]),
  /** Per-tenant stores the platform provisions (#301, #473). `kind` defaults to
   *  `relational`. `blob` is the same declaration as an entry in `blobStores`.
   *  NOT bound statically — there is one database or bucket per tenant, minted in
   *  the tenant lifecycle rather than at deploy. */
  tenantStores: z.array(declaredTenantStore).default([]),
  /** @deprecated Declare `tenantStores` with `kind: 'blob'` instead. Still accepted,
   *  and read into the same set ({@link partitionDeclaredStores}). */
  blobStores: z.array(blobStoreNeed).default([]),
  /** Static files served from the edge (#340). Absent ⇒ the vertical serves no static
   *  files (or still inlines them into the bundle), and nothing about its push changes. */
  assets: assetsNeed.optional(),
});
export type RuntimeNeeds = z.infer<typeof runtimeNeeds>;

/**
 * The two builder spellings of a per-tenant store, as one set (#2221).
 *
 * A `blob` entry in `tenantStores` and an entry in `blobStores` are the same
 * declaration. A binding named twice — in one list, or across them — is refused:
 * both would be bound as `<BINDING>__<tenant>` on the serving script, and nothing
 * else compares the two lists (except the reserved `ATTACHMENTS` name).
 */
export function partitionDeclaredStores(
  needs: { readonly tenantStores?: readonly DeclaredTenantStore[]; readonly blobStores?: readonly BlobStoreNeed[] } | undefined,
): { tenantStores: TenantStoreNeed[]; blobStores: BlobStoreNeed[] } {
  const tenantStores: TenantStoreNeed[] = [];
  const blobStores: BlobStoreNeed[] = [];
  const seen = new Map<string, string>();
  const claim = (binding: string, where: string) => {
    const prior = seen.get(binding);
    if (prior !== undefined) {
      throw new Error(
        `runtimeNeeds declares the per-tenant binding '${binding}' twice (${prior}, and ${where}). ` +
          `One name is one store: both would be bound as ${binding}__<tenant> on the serving script.`,
      );
    }
    seen.set(binding, where);
  };
  for (const store of needs?.tenantStores ?? []) {
    if (store.kind === 'blob') {
      claim(store.binding, `tenantStores kind 'blob'`);
      blobStores.push({ binding: store.binding, kind: 'blob' });
    } else {
      claim(store.binding, 'tenantStores');
      tenantStores.push({ binding: store.binding, kind: 'relational' });
    }
  }
  for (const store of needs?.blobStores ?? []) {
    claim(store.binding, 'blobStores');
    blobStores.push({ binding: store.binding, kind: 'blob' });
  }
  return { tenantStores, blobStores };
}

/**
 * What a push puts on the deploy manifest for per-tenant stores. Relational entries
 * stay in `tenantStores`. Blobs, whichever spelling declared them, stay in `blobStores`,
 * plus the attachment store when the modules declare a target. An older control plane
 * therefore reads the same manifest it reads today.
 */
export function manifestStoresOf(
  needs: { readonly tenantStores?: readonly DeclaredTenantStore[]; readonly blobStores?: readonly BlobStoreNeed[] } | undefined,
  /** {@link declaresAttachmentTargets} over the vertical's modules. */
  attaches: boolean,
): { tenantStores: TenantStoreNeed[]; blobStores: BlobStoreNeed[] } {
  const declared = partitionDeclaredStores(needs);
  return {
    tenantStores: declared.tenantStores,
    blobStores: withAttachmentBlobStore(declared, attaches),
  };
}

/**
 * Whether `name` is the binding a per-tenant store is injected as
 * ({@link tenantStoreBindingName}): `<BINDING>__<tenant>`. The declared spelling
 * `DB` is a different name from `DB__<tenant>`, and a static binding of the
 * declared spelling does not collide with the store.
 */
function isPerTenantRuntimeName(name: string, binding: string): boolean {
  const prefix = `${binding}__`;
  return name.startsWith(prefix) && tenantId.safeParse(name.slice(prefix.length)).success;
}

/**
 * One binding name is one store (#2207, #2221). The names a vertical declares —
 * an own store, a per-tenant store, a blob store, a scope store — are compared
 * as written. `ATTACHMENTS` stays the attachment blob store and cannot be a
 * scope store.
 *
 * A static wrangler binding is compared to the name that lands on the worker,
 * not to the declaration. An own store's durable-object binding IS that store,
 * so passing it again counts the name twice; push omits those names. A
 * per-tenant store is injected as `BINDING__<tenant>`. A scope store is not bound
 * on a hosted worker at all; `SUBSTRAT_STORE_<BINDING>` is the name a dev or test
 * host binds it under, so a static binding of that name is refused here as the
 * store's runtime name. A static binding spelled `DB` or `GRAPH` is neither of those.
 */
export function assertStoreBindingsDistinct(input: {
  readonly own?: readonly { binding: string }[];
  readonly tenantStores?: readonly { binding: string; kind?: string }[];
  readonly blobStores?: readonly { binding: string; kind?: string }[];
  readonly scopeStores?: readonly { binding: string; driver?: string }[];
  readonly bindingNames?: readonly string[];
}): void {
  const seen = new Map<string, string>();
  const claim = (binding: string, where: string) => {
    const prior = seen.get(binding);
    if (prior !== undefined) {
      throw substratError(
        'forbidden',
        `deploy refused: binding '${binding}' is declared as ${prior} and as ${where}. One name is one store.`,
      );
    }
    seen.set(binding, where);
  };
  for (const store of input.own ?? []) claim(store.binding, 'an own store');
  for (const store of input.tenantStores ?? []) claim(store.binding, 'a per-tenant store');
  for (const store of input.blobStores ?? []) claim(store.binding, 'a per-tenant blob store');
  for (const store of input.scopeStores ?? []) {
    if (store.binding === ATTACHMENT_BLOB_BINDING) {
      throw substratError(
        'forbidden',
        `deploy refused: '${ATTACHMENT_BLOB_BINDING}' is the attachment blob store, not a scope store.`,
      );
    }
    claim(store.binding, 'a scope store');
  }
  for (const name of input.bindingNames ?? []) {
    if ((input.own ?? []).some((store) => store.binding === name)) {
      throw substratError(
        'forbidden',
        `deploy refused: binding '${name}' is declared as an own store and as a static binding. One name is one store.`,
      );
    }
  }
  // Every name that lands on the worker, an own store's included, is compared with the
  // runtime names the platform injects: an own DO binding called `DB__<tenant>` would be a
  // second binding of that name beside the per-tenant store `DB`.
  const perTenant = [...(input.tenantStores ?? []), ...(input.blobStores ?? [])];
  const landed = [...(input.own ?? []).map((store) => store.binding), ...(input.bindingNames ?? [])];
  for (const name of landed) {
    const tenant = perTenant.find((store) => isPerTenantRuntimeName(name, store.binding));
    if (tenant) {
      throw substratError(
        'forbidden',
        `deploy refused: binding '${name}' is the runtime name of per-tenant store '${tenant.binding}'. One name is one store.`,
      );
    }
    const scope = (input.scopeStores ?? []).find((store) => name === scopeStoreBindingName(store.binding));
    if (scope) {
      throw substratError(
        'forbidden',
        `deploy refused: binding '${name}' is the runtime name of scope store '${scope.binding}'. One name is one store.`,
      );
    }
  }
}

/**
 * The two name lists {@link assertStoreBindingsDistinct} reads off a deploy's static
 * bindings (#2224). An own durable-object binding is an own store and is compared as
 * written; every other static binding is compared by the name that lands on the worker.
 * Push and the control plane both derive them here, from the `bindings` the manifest
 * carries, so the two checks cannot drift apart.
 */
export function storeNamesOfBindings(
  bindings: readonly { type: string; name: string; script_name?: string }[],
): { own: { binding: string }[]; bindingNames: string[] } {
  const isOwnStore = (b: (typeof bindings)[number]) => b.type === 'durable_object_namespace' && !b.script_name;
  return {
    own: bindings.filter(isOwnStore).map((b) => ({ binding: b.name })),
    bindingNames: bindings.filter((b) => !isOwnStore(b)).map((b) => b.name),
  };
}

/**
 * A scope store whose driver has no registration is refused (#2207). The declaration
 * parses — `graph` is the driver — and still cannot be stored as if the platform
 * could run it. `drivers` is what "registered" means: {@link STORE_DRIVERS} unless a
 * caller judges against another registry, as `mayHoldScopeStores` does.
 */
export function assertScopeStoresRegistered(
  stores: readonly ScopeStoreNeed[],
  drivers: readonly StoreDriverRegistration[] = STORE_DRIVERS,
): void {
  for (const store of stores) {
    if (!drivers.some((driver) => driver.driver === store.driver)) {
      throw substratError(
        'forbidden',
        `deploy refused: scope store '${store.binding}' declares driver '${store.driver}', which is not registered. ` +
          `A store driver is platform code, registered in this repo.`,
      );
    }
  }
}

/**
 * A scope store whose driver does not serve this vertical is refused (D-67): a registration that
 * names its verticals serves those only. A driver that is not registered is
 * {@link assertScopeStoresRegistered}'s refusal, not this one's.
 */
export function assertScopeStoresServeVertical(
  vertical: string,
  stores: readonly ScopeStoreNeed[],
  drivers: readonly StoreDriverRegistration[] = STORE_DRIVERS,
): void {
  for (const store of stores) {
    const registration = drivers.find((driver) => driver.driver === store.driver);
    if (registration && !storeDriverServesVertical(registration, vertical)) {
      throw substratError(
        'forbidden',
        `deploy refused: scope store '${store.binding}' declares driver '${store.driver}', which does not serve app '${vertical}'. ` +
          `The apps it serves are named in its registration, in this repo.`,
      );
    }
  }
}

/** Both refusals a push and the control plane apply to a scope-store declaration, and the vertical's when it is named. */
export function assertDeclaredScopeStores(input: {
  readonly own?: readonly { binding: string }[];
  readonly tenantStores?: readonly { binding: string }[];
  readonly blobStores?: readonly { binding: string }[];
  readonly scopeStores?: readonly ScopeStoreNeed[];
  readonly bindingNames?: readonly string[];
  /** The registry the scope stores are judged against; {@link STORE_DRIVERS} when absent. */
  readonly drivers?: readonly StoreDriverRegistration[];
  /** The vertical declaring them, judged by {@link assertScopeStoresServeVertical} when given. */
  readonly vertical?: string;
}): void {
  assertStoreBindingsDistinct(input);
  assertScopeStoresRegistered(input.scopeStores ?? [], input.drivers);
  if (input.vertical !== undefined) assertScopeStoresServeVertical(input.vertical, input.scopeStores ?? [], input.drivers);
}

export { outboundHost, matchesOutboundHost, type OutboundHost } from './outbound-host.js';

/**
 * The variable `substrat dev` hands a vertical's dev process its declared outbound surface in
 * (#3379): package.json `substrat.outbound` as JSON, the list a push sends, `[]` when undeclared.
 * A local run of a connector is held to it as the egress worker holds a dispatched one.
 */
export const DEV_OUTBOUND_ENV = 'SUBSTRAT_DEV_OUTBOUND';

/**
 * The declared outbound surface a dev process was handed ({@link DEV_OUTBOUND_ENV}), or null when
 * none was (the dev script was not started by `substrat dev`) or the value does not parse. A
 * caller treats null as `[]`, every host refused, which is what a version declaring none meets.
 */
export function devOutboundOf(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  try {
    const parsed = z.array(outboundHost).max(32).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** K-74: `false` when a stored manifest records `platformKernelScope: false` (the platform's own mark), null otherwise or when it does not parse. */
export function kernelScopeOfManifestJson(manifestJson: string | null | undefined): false | null {
  if (!manifestJson) return null;
  try {
    return (JSON.parse(manifestJson) as { platformKernelScope?: unknown }).platformKernelScope === false ? false : null;
  } catch {
    return null;
  }
}

/**
 * Lift the declared `outbound` surface out of a STORED manifest's JSON (#303) without
 * re-parsing the whole manifest through the schema — a version list should not pay a full
 * manifest validation per row, and a legacy manifest predating the field must read as
 * null (unenforced) rather than fail. Null in ⇒ null out; malformed JSON reads as null,
 * because a manifest that never parsed also never served.
 */
export function outboundOfManifestJson(manifestJson: string | null | undefined): string[] | null {
  if (!manifestJson) return null;
  try {
    const m = JSON.parse(manifestJson) as { outbound?: unknown };
    return Array.isArray(m.outbound)
      ? m.outbound.filter((h): h is string => typeof h === 'string')
      : null;
  } catch {
    return null;
  }
}

/**
 * The plain-text platform binding that hands a script the outbound hosts of the version it runs
 * (#3476 M2): exact to the uploaded code, where the fence's list follows the registry's serving
 * pointer. The uploader writes it in the same upload as `SUBSTRAT_VERSION_ID`, from that version's
 * validated manifest, and only when its control plane opts in (`servedOutboundBinding`). It is
 * `plain_text` and never kept across uploads, so an in-place serve (promote, backout, rollback)
 * replaces it with the served version's, or drops it; an upload from before it existed has none.
 * The name is in the platform's reserved namespace, so no vertical can declare it.
 * The uploader reads it for the egress gate's props ({@link egressGateBindingProps}).
 */
export const SERVED_OUTBOUND_BINDING = `${PLATFORM_BINDING_PREFIX}OUTBOUND_HOSTS`;

/**
 * The text of {@link SERVED_OUTBOUND_BINDING} for one version, or undefined when it gets none. It
 * takes the version's VALIDATED manifest (`deployManifest` at push, `storedDeployManifest` at an
 * in-place serve), never the lossy {@link outboundOfManifestJson}, which folds a malformed field or
 * a missing manifest into null and drops non-string entries. Four answers:
 *
 * - a declared list, `[]` included ("declared no hosts"), is written as that JSON list;
 * - a manifest without the declaration (pushed before it, #303) is written `null`;
 * - a field that is present and not a valid list gets no binding, never a partial list;
 * - no manifest (unavailable) gets no binding.
 *
 * A reader takes no binding as absent, which a gate refuses on.
 */
export function servedOutboundText(manifest: { readonly outbound?: unknown } | null | undefined): string | undefined {
  if (manifest === null || manifest === undefined) return undefined;
  if (manifest.outbound === undefined) return 'null';
  const parsed = z.array(outboundHost).max(32).safeParse(manifest.outbound);
  return parsed.success ? JSON.stringify(parsed.data) : undefined;
}

/** What a script's {@link SERVED_OUTBOUND_BINDING} says, in four answers. */
export type ServedOutbound =
  /** The version's declared hosts; an empty list declares none, and every host is refused. */
  | { kind: 'hosts'; hosts: string[] }
  /** The version predates the declaration: no declared-host rule, every other rule still holds. */
  | { kind: 'legacy' }
  /** No binding: an upload from before it existed, or a control plane that does not write it. */
  | { kind: 'absent' }
  /** A binding that is not what the uploader writes. */
  | { kind: 'invalid' };

/** Read a script's {@link SERVED_OUTBOUND_BINDING} (its env value, as given). Judges nothing. */
export function servedOutboundOfBinding(raw: unknown): ServedOutbound {
  if (raw === undefined) return { kind: 'absent' };
  if (typeof raw !== 'string') return { kind: 'invalid' };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { kind: 'invalid' };
  }
  if (value === null) return { kind: 'legacy' };
  const parsed = z.array(outboundHost).max(32).safeParse(value);
  return parsed.success ? { kind: 'hosts', hosts: parsed.data } : { kind: 'invalid' };
}

/**
 * The binding an app's script reaches the platform's egress gate through (#3476, D-91): a service
 * binding to the gate worker's {@link EGRESS_GATE_ENTRYPOINT}, whose props only the upload sets. A
 * supervised scope's facet exit (`SubstratFacetEgress`) hands its calls to it. In the platform's
 * reserved namespace, so no vertical can declare it.
 */
export const EGRESS_GATE_BINDING = `${PLATFORM_BINDING_PREFIX}EGRESS_GATE`;

/** The entrypoint the platform's gate worker exports (`defineEgressGate` in adapter-cloudflare). */
export const EGRESS_GATE_ENTRYPOINT = 'EgressGate';

/**
 * What the gate judges a script's calls by: the app, the version, and the hosts that version declares
 * (`null` for a version pushed before the declaration, which the gate takes as no declared-host rule).
 * Static: the upload sets them, and nothing the script runs can change them.
 */
export interface EgressGateBindingProps {
  readonly app: string;
  readonly version: string;
  readonly hosts: readonly string[] | null;
  /**
   * D-91 (broker RFC §6.4): the upload's mark that the release runs on the platform's prebuilt host, so
   * no code the app wrote runs in the script's isolate and the caller its platform exits name is the
   * platform's. Set by the uploader only for a host build its own table trusts, and only with
   * {@link hostDigest}; the fence trusts it only while ITS table trusts that digest.
   */
  readonly isolated?: true;
  /** The sha256 of the host build the release was uploaded on, beside {@link isolated}. */
  readonly hostDigest?: string;
}

/**
 * The gate binding's props for one upload, read from the same upload's {@link SERVED_OUTBOUND_BINDING}
 * text, so the hosts are exact to the code it runs. Null when that carrier is absent or invalid: the
 * upload then gets no gate binding, and a facet pointed at the gate has no network rather than one
 * judged without the version's hosts.
 */
export function egressGateBindingProps(app: string, version: string, servedOutbound: unknown): EgressGateBindingProps | null {
  if (app === '' || version === '') return null;
  const served = servedOutboundOfBinding(servedOutbound);
  if (served.kind === 'hosts') return { app, version, hosts: served.hosts };
  if (served.kind === 'legacy') return { app, version, hosts: null };
  return null;
}

/**
 * What a STORED manifest says about cross-vertical imports (#1705), in three answers:
 *
 * - `none`: no manifest, no registry, or a registry with no `imports` key. A version pushed
 *   before manifests were retained, or by a `substrat` CLI older than 0.34.0 (which writes no
 *   `imports` rows), or that simply
 *   imports nothing. Nothing is being hidden, and the hosted sweep calls no scope for it.
 * - `imports`: the rows, every one well formed.
 * - `unreadable`: JSON that does not parse, an `imports` that is not a list, or ANY row of the
 *   wrong shape. The hosted sweep keeps such a scope as a candidate and lets the scope's own
 *   answer decide, because excluding a consumer wrongly loses its edge with no trace, where
 *   including one wrongly costs one call.
 */
export type ManifestImports =
  | { kind: 'none' }
  | { kind: 'imports'; rows: { from: string; type: string; schemaVersion: number }[] }
  | { kind: 'unreadable'; reason: string };

/**
 * One registry list of a STORED manifest, in the three answers both readers below give: absent
 * (`null`), its rows, or why it cannot be read. Written once so the two cannot come to disagree
 * about a null registry, a list that is not a list, or one bad row.
 */
function registryRowsOfManifestJson<T>(
  manifestJson: string | null | undefined,
  key: RegistryListKey,
  row: z.ZodType<T>,
): { rows: T[] } | { unreadable: string } | null {
  if (!manifestJson) return null;
  let m: unknown;
  try {
    m = JSON.parse(manifestJson);
  } catch {
    return { unreadable: 'the stored manifest is not JSON' };
  }
  return registryRowsOf(m, key, row);
}

type RegistryListKey = 'imports' | 'exports' | 'entityGrants' | 'connections' | 'delegations';

/** {@link registryRowsOfManifestJson} on a manifest already parsed. */
function registryRowsOf<T>(m: unknown, key: RegistryListKey, row: z.ZodType<T>): { rows: T[] } | { unreadable: string } | null {
  const registry = (m as { registry?: unknown } | null)?.registry;
  if (registry === undefined || registry === null) return null;
  if (typeof registry !== 'object' || !(key in registry)) return null;
  const rows = (registry as Record<string, unknown>)[key];
  if (!Array.isArray(rows)) return { unreadable: `the manifest's registry.${key} is not a list` };
  const out: T[] = [];
  for (const r of rows) {
    const p = row.safeParse(r);
    if (!p.success) return { unreadable: `a row of the manifest's registry.${key} is malformed` };
    out.push(p.data);
  }
  return { rows: out };
}

export function importsOfManifestJson(manifestJson: string | null | undefined): ManifestImports {
  return manifestImportsOf(registryRowsOfManifestJson(manifestJson, 'imports', permissionRegistryImport));
}

function manifestImportsOf(read: { rows: z.infer<typeof permissionRegistryImport>[] } | { unreadable: string } | null): ManifestImports {
  if (read === null) return { kind: 'none' };
  if ('unreadable' in read) return { kind: 'unreadable', reason: read.unreadable };
  return { kind: 'imports', rows: read.rows.map((r) => ({ from: r.from, type: r.type, schemaVersion: r.schemaVersion })) };
}

/**
 * What a STORED manifest says about its imports' receiver policies (K-74), in
 * `importsOfManifestJson`'s three answers, read from the top-level `importDelivery` rather than the
 * registry. `none` (no manifest, or no field) means every import runs under the platform's policy,
 * which is also what a version pushed before the field gets. `unreadable` is a field that does not
 * parse, which a reader must not turn into "declares none" silently: it says so, and may then fall
 * back to the platform's policy, which delivers the same messages under different retries.
 */
export type ManifestImportDeliveries =
  | { kind: 'none' }
  | { kind: 'declared'; rows: ManifestImportDelivery[] }
  | { kind: 'unreadable'; reason: string };

export function importDeliveryOfManifestJson(manifestJson: string | null | undefined): ManifestImportDeliveries {
  if (!manifestJson) return { kind: 'none' };
  let m: unknown;
  try {
    m = JSON.parse(manifestJson);
  } catch {
    return { kind: 'unreadable', reason: 'the stored manifest is not JSON' };
  }
  const raw = (m as { importDelivery?: unknown } | null)?.importDelivery;
  if (raw === undefined || raw === null) return { kind: 'none' };
  const parsed = deployManifest.shape.importDelivery.safeParse(raw);
  if (!parsed.success) return { kind: 'unreadable', reason: "the manifest's importDelivery is malformed" };
  return parsed.data && parsed.data.length > 0 ? { kind: 'declared', rows: parsed.data } : { kind: 'none' };
}

/**
 * The plain-text platform binding that tells a deployed version's delivery broker which events it
 * imports, and the receiver policy it declares for each (K-74, the receiver's half). The receiving
 * broker takes each relayed event into its own store under a subscription per (from app, type)
 * (`importSubscription` in the kernel), so that app's attempts, backoff, order and dead letter are
 * the ones it declared. Fixed per deployed version: the uploader writes it from that version's
 * manifest in the same upload as `SUBSTRAT_VERSION_ID`, it is never kept across uploads, so an
 * in-place serve replaces it with the served version's, and the name is in the platform's reserved
 * namespace, so no vertical can declare it. A broker given no value, or one it cannot read, takes
 * every relayed event under the platform's policy, in one subscription for them all.
 */
export const RELAY_IMPORTS_BINDING = `${PLATFORM_BINDING_PREFIX}BROKER_IMPORTS`;

/** The most a deployed plain-text var holds, in bytes. A longer {@link RELAY_IMPORTS_BINDING} is not written. */
export const RELAY_IMPORTS_MAX_BYTES = 5 * 1024;

/** One import as {@link RELAY_IMPORTS_BINDING} lists it: the edge, and the receiver policy it declares, if any. */
export const relayImport = z
  .object({ from: verticalSlug, type: eventType, delivery: receiverDelivery.optional() })
  .strict();
export type RelayImport = z.infer<typeof relayImport>;

/**
 * The text of {@link RELAY_IMPORTS_BINDING} for one version, or undefined when it gets none: every
 * (from, type) its `registry.imports` names, once, each with the policy its `importDelivery` row
 * declares. No binding when the version imports nothing, when its imports cannot be read (the broker
 * then takes every relayed event under the platform's policy, which delivers the same messages under
 * different retries), or when the list is longer than {@link RELAY_IMPORTS_MAX_BYTES}. A policy that
 * cannot be read leaves each import listed without one, under the platform's policy.
 */
export function relayImportsText(manifestJson: string | null | undefined): string | undefined {
  const imports = importsOfManifestJson(manifestJson);
  if (imports.kind !== 'imports') return undefined;
  const delivery = importDeliveryOfManifestJson(manifestJson);
  const declared = delivery.kind === 'declared' ? delivery.rows : [];
  const seen = new Set<string>();
  const rows: RelayImport[] = [];
  for (const r of imports.rows) {
    const edge = `${r.from}\u0000${r.type}`;
    if (seen.has(edge)) continue;
    seen.add(edge);
    const policy = declared.find((d) => d.from === r.from && d.type === r.type)?.delivery;
    rows.push({ from: r.from, type: r.type, ...(policy ? { delivery: policy } : {}) });
  }
  if (rows.length === 0) return undefined;
  const text = JSON.stringify(rows);
  return new TextEncoder().encode(text).length <= RELAY_IMPORTS_MAX_BYTES ? text : undefined;
}

/**
 * Read a script's {@link RELAY_IMPORTS_BINDING} (its env value, as given): the imports, or null when
 * there is no value or it is not what the uploader writes. Null means every relayed event goes
 * under the platform's policy; it is never read as a partial list.
 */
export function relayImportsOf(raw: unknown): RelayImport[] | null {
  if (typeof raw !== 'string') return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = z.array(relayImport).max(IMPORT_DELIVERY_MAX).safeParse(value);
  if (!parsed.success) return null;
  const edges = new Set(parsed.data.map((r) => `${r.from}\u0000${r.type}`));
  return edges.size === parsed.data.length ? parsed.data : null;
}

/**
 * What a STORED manifest says a vertical EXPORTS (#1705 PR 3), in `importsOfManifestJson`'s three
 * answers. The promote gate reads it for the outgoing and the incoming version: an exported
 * (type, schemaVersion) the outgoing version promised and the incoming one drops or re-versions
 * breaks every consumer that imports it.
 */
export type ManifestExports =
  | { kind: 'none' }
  | { kind: 'exports'; rows: { type: string; schemaVersion: number }[] }
  | { kind: 'unreadable'; reason: string };

export function exportsOfManifestJson(manifestJson: string | null | undefined): ManifestExports {
  const read = registryRowsOfManifestJson(manifestJson, 'exports', permissionRegistryExport);
  if (read === null) return { kind: 'none' };
  if ('unreadable' in read) return { kind: 'unreadable', reason: read.unreadable };
  return { kind: 'exports', rows: read.rows.map((r) => ({ type: r.type, schemaVersion: r.schemaVersion })) };
}

/**
 * What a STORED manifest says about connection landings (#2316), in `importsOfManifestJson`'s three
 * answers. The connector pass reads it for the version each install runs: a `landings` row is what
 * the platform grants a connection of that provider and binds it with.
 *
 * `unreadable` is never acted on — a pass grants nothing from a declaration it cannot read — and
 * it is reported on the connection's sweep row, so a broken manifest is not silent.
 */
export type ManifestConnectionLandings =
  | { kind: 'none' }
  | { kind: 'landings'; rows: Omit<PermissionRegistryConnection, 'declaredBy'>[] }
  | { kind: 'unreadable'; reason: string };

export function connectionLandingsOfManifestJson(manifestJson: string | null | undefined): ManifestConnectionLandings {
  const read = registryRowsOfManifestJson(manifestJson, 'connections', permissionRegistryConnection);
  if (read === null) return { kind: 'none' };
  if ('unreadable' in read) return { kind: 'unreadable', reason: read.unreadable };
  return {
    kind: 'landings',
    rows: read.rows.map((r) => ({
      provider: r.provider,
      operation: r.operation,
      permission: r.permission,
      ...(r.options ? { options: r.options } : {}),
      ...(r.bind ? { bind: r.bind } : {}),
    })),
  };
}

/**
 * What a STORED manifest says about vertical-defined connectors (vertical-connectors.md §6.4), in
 * `importsOfManifestJson`'s three answers. Read from the top-level `connectors`, not the registry.
 * The connector proxy reads it for the RUNNING version, so a promote that drops a connector stops
 * it at the next call; `unreadable` runs nothing.
 */
export type ManifestConnectors =
  | { kind: 'none' }
  | { kind: 'connectors'; rows: VerticalConnectorDeclaration[] }
  | { kind: 'unreadable'; reason: string };

export function connectorsOfManifestJson(manifestJson: string | null | undefined): ManifestConnectors {
  if (!manifestJson) return { kind: 'none' };
  let m: unknown;
  try {
    m = JSON.parse(manifestJson);
  } catch {
    return { kind: 'unreadable', reason: 'the stored manifest is not JSON' };
  }
  const connectors = (m as { connectors?: unknown } | null)?.connectors;
  if (connectors === undefined || connectors === null) return { kind: 'none' };
  const p = verticalConnectorDeclarations.safeParse(connectors);
  if (!p.success) return { kind: 'unreadable', reason: "the manifest's connectors are malformed" };
  return { kind: 'connectors', rows: p.data };
}

/**
 * #2178: the binding-shape gate over two STORED manifests — the version that runs now and the one
 * that would run instead — refused `precondition_failed` with {@link bindingShapeRefusal} when the
 * move strands people a link bound (`bindingShapeBreaks`). A manifest with no registry declares no
 * shape. One whose grant shapes cannot be read is refused too, saying so: the gate cannot tell
 * that it strands nobody, and no acknowledgement passes it.
 */
export function assertNoBindingShapeBreak(
  outgoingManifest: string | null | undefined,
  incomingManifest: string | null | undefined,
  opts: {
    /** What the outgoing version is, when the refusal should say (the installs that last reconciled it). */
    judgedFrom?: string;
    /**
     * Judge as if the outgoing version's retirements had not run: for installs with no receipt,
     * which may not have reconciled it, and (#2185) installs whose reconcile of it did not finish
     * its retirements. Either may still hold every key it retires (`retiredKeysOf`).
     */
    retiredStillHeld?: boolean;
    /**
     * #2184: the types the judged installs have bound through a link, as their reconcile reported
     * them, or `'unknown'` when it did not: a shape counts as binding where any of them bound it,
     * whatever the outgoing registry says about `bind` (`bindingShapeBreaks`). Omitted: the
     * registry's `bind` alone, for a version judged as what a scope runs rather than from a receipt.
     */
    boundEver?: readonly string[] | 'unknown';
  } = {},
): void {
  const grants = (json: string | null | undefined, which: string) => {
    const read = registryRowsOfManifestJson(json, 'entityGrants', entityGrantShape);
    if (read === null) return [];
    if ('unreadable' in read) {
      throw substratError(
        'precondition_failed',
        `the ${which} version's grant shapes cannot be read (${read.unreadable}), so whether this strands anyone a link bound is unknown — refused`,
      );
    }
    return read.rows;
  };
  const outgoing = grants(outgoingManifest, 'the running').map((g) => {
    const held = opts.retiredStillHeld ? retiredKeysOf(g) : [];
    return held.length ? { ...g, permissions: [...g.permissions, ...held], retired: undefined } : g;
  });
  const breaks = bindingShapeBreaks({ entityGrants: outgoing }, { entityGrants: grants(incomingManifest, 'the incoming') }, opts.boundEver);
  if (breaks.length > 0) {
    throw substratError('precondition_failed', bindingShapeRefusal(breaks) + (opts.judgedFrom ? `. Judged from ${opts.judgedFrom}` : ''));
  }
}

/**
 * One installed consumer a promote would break (#1705 PR 3): a scope whose running code imports
 * (type, schemaVersion) from the promoted vertical, which the incoming version drops (`incoming:
 * null`) or exports at another version. The consumer's edge then withholds every such event as
 * `version`, or finds the type `unexported`. Nothing is lost, and nothing arrives either.
 */
export const exportBreak = z.object({
  tenantId,
  scopeId,
  vertical: verticalSlug,
  /** The consumer's running version, or null when it is bound to none. */
  version: z.string().nullable(),
  type: eventType,
  schemaVersion: z.number().int().positive(),
  incoming: z.number().int().positive().nullable(),
});
export type ExportBreak = z.infer<typeof exportBreak>;

/**
 * ONE READER of what an app depends on (D-89, target §3), from its deploy manifest as pushed or
 * stored. Every reader of a version's dependencies takes it, so each reads the same answer whichever
 * spelling the app wrote:
 *
 * - **calls**: the apps it makes peer calls to, `calls` and then each `dependencies` entry, once
 *   each. Null when the manifest declares neither: a version pushed before #1706, unenforced.
 * - **people**: where it takes its people from (K-63), `people` or the dependency that takes them.
 * - **consumes**: the events it consumes from another app (`registry.imports`, #1705), in
 *   {@link ManifestImports}' three answers.
 * - **delegations**: the apps that may act for a person here (`registry.delegations`, #3161), in
 *   the same three answers: `none` is also what a version pushed before the field reads.
 * - **needs**: the capabilities it needs wired (`requires`): an issuer, a connector such as `scrive`.
 *
 * A push folds `dependencies` into `calls` and `people` before upload and both push routes refuse
 * a stored disagreement (`pushedDependencyProblems`), so today the fold here changes no answer; it
 * is what keeps every reader right for a manifest that carries the dependency alone. The serving
 * side's `peers` are not in it: they are a module's, read by the scope host from the modules it
 * registers (`collectPeers`), and a deploy manifest does not carry them. Directory reads that lift
 * `$.calls` in SQL read the field the push folds into, for the same reason.
 */
export interface AppDependencyRead {
  readonly calls: string[] | null;
  readonly people: PeopleDeclaration | null;
  readonly consumes: ManifestImports;
  readonly delegations: ManifestDelegations;
  readonly needs: readonly string[];
}

/** A manifest's `registry.delegations`, in {@link ManifestImports}' three answers. */
export type ManifestDelegations =
  | { kind: 'none' }
  | { kind: 'delegations'; rows: PermissionRegistryDelegation[] }
  | { kind: 'unreadable'; reason: string };

/** {@link AppDependencyRead} of a deploy manifest, parsed or as raw JSON; a value that is no object reads as declaring nothing. */
export function appDependenciesOf(manifest: unknown): AppDependencyRead {
  const m = (manifest !== null && typeof manifest === 'object' ? manifest : {}) as {
    calls?: unknown;
    people?: unknown;
    dependencies?: unknown;
    requires?: unknown;
  };
  // A stored manifest's dependency that does not parse was refused at push, so only a hand-made row
  // has one; it adds nothing, and the folded fields beside it still answer.
  const dependencies = appDependencies.safeParse(m.dependencies ?? []);
  const deps = dependencies.success ? dependencies.data : [];
  const declared = Array.isArray(m.calls) ? m.calls.filter((v): v is string => typeof v === 'string') : null;
  const calls = declared === null && deps.length === 0 ? null : [...(declared ?? [])];
  for (const d of deps) if (calls && !calls.includes(d.app)) calls.push(d.app);
  const explicit = peopleDeclaration.safeParse(m.people);
  const master = deps.find((d) => d.people);
  const people: PeopleDeclaration | null = explicit.success
    ? explicit.data
    : master?.people
      ? { master: master.app, ...(master.people.ttlSeconds !== undefined ? { ttlSeconds: master.people.ttlSeconds } : {}) }
      : null;
  const delegations = registryRowsOf(manifest, 'delegations', permissionRegistryDelegation);
  return {
    calls,
    people,
    consumes: manifestImportsOf(registryRowsOf(manifest, 'imports', permissionRegistryImport)),
    delegations:
      delegations === null
        ? { kind: 'none' }
        : 'unreadable' in delegations
          ? { kind: 'unreadable', reason: delegations.unreadable }
          : { kind: 'delegations', rows: delegations.rows },
    needs: Array.isArray(m.requires) ? m.requires.filter((v): v is string => typeof v === 'string') : [],
  };
}

/**
 * {@link appDependenciesOf} a STORED manifest, or null: no manifest, or JSON that does not parse.
 * The directory read lifts it with the outbound surface, in one query, so the router judges both
 * from the dispatch it already resolved.
 */
export function appDependenciesOfManifestJson(manifestJson: string | null | undefined): AppDependencyRead | null {
  if (!manifestJson) return null;
  let m: unknown;
  try {
    m = JSON.parse(manifestJson);
  } catch {
    return null;
  }
  return appDependenciesOf(m);
}

/** A STORED manifest's peer calls (#1706): {@link appDependenciesOfManifestJson}'s `calls`. */
export function callsOfManifestJson(manifestJson: string | null | undefined): string[] | null {
  return appDependenciesOfManifestJson(manifestJson)?.calls ?? null;
}

/** Where a STORED manifest takes its people from (K-63): {@link appDependenciesOfManifestJson}'s `people`. */
export function peopleOfManifestJson(manifestJson: string | null | undefined): PeopleDeclaration | null {
  return appDependenciesOfManifestJson(manifestJson)?.people ?? null;
}

/**
 * The §4 sandbox allowlist: the binding types a hosted vertical may declare, because each
 * is one of its OWN resources and carries no reach into platform infrastructure. This is a
 * POSITIVE allowlist — anything not named here is refused (self-serve-deploy.md §4), the
 * inverse of the original allow-by-omission denylist. It lives in `contracts` so both ends
 * speak one list: the CLI can predict admission, the control plane enforces it, and "what
 * passes" is a written set rather than an emergent property of what the check forgot to ban.
 *
 * Notable exclusions and why they are refused, not merely absent:
 * - `service` — a hosted vertical is ONE serving script (the DO is the app); it reaches the
 *   platform through the router (K-27), never a service binding. No own sibling to bind.
 * - `dispatch_namespace` — the platform's Workers-for-Platforms fabric, never a vertical's.
 * - anything managed/egress-shaped (`ai`, `browser`, `vectorize`, `hyperdrive`, `send_email`,
 *   `mtls_certificate`) — the outside world is a connector concern, and a vertical's own
 *   direct egress is the DECLARED `outbound` host list (#303, D-46), enforced by the egress
 *   worker — never a binding-shaped capability.
 *
 * NOT on this list because it is not a binding at all: **native static assets** (#340). They
 * are a top-level upload path (`assets: { jwt, config }` in the script metadata), so they can
 * neither be allowed nor refused here. They are admitted by a separate, narrower rule written
 * down in self-serve-deploy.md §4.1: the bytes are inert and public — no code, no authority,
 * no cross-tenant reach — but their content-address is a namespace-wide dedup key, so the
 * platform RE-DERIVES every hash from the uploaded bytes ({@link assetHash}) and refuses a
 * mismatch. What is trusted is the bytes; what is verified is the key.
 *
 * Caveat on `d1`: admissible as an own relational store (e.g. a Better-Auth `AUTH_DB`), but
 * the check does not yet PROVE the declared `database_id` is the vertical's own rather than
 * another tenant's — trusted under model-B human admission; platform provisioning closes that
 * gap (#301). A `durable_object_namespace` is admissible only for the vertical's OWN classes
 * (no `script_name`, `class_name` ∈ declared `doClasses`) — the control plane checks that.
 */
export const ADMISSIBLE_BINDING_TYPES = [
  'durable_object_namespace', // the vertical's own ScopeDO / state classes (own class only)
  'd1', // an own relational store (id ownership deferred to #301)
  'kv_namespace', // an own KV namespace
  'queue', // an own queue (producer binding)
  'r2_bucket', // an own R2 bucket
  'analytics_engine', // an own Analytics Engine dataset
  'secret_text', // an own secret (survives deploys via keep_bindings, #286)
  'plain_text', // an own inline config value (inert, no authority)
] as const;
export type AdmissibleBindingType = (typeof ADMISSIBLE_BINDING_TYPES)[number];

/** A binding the uploaded worker declares, as far as the sandbox contract check needs it.
 *  `type` stays a free string here — the §4 allowlist (`ADMISSIBLE_BINDING_TYPES`) is enforced
 *  by the control plane, not the schema, so a refused type produces a *named* rejection that
 *  points at the doc rather than a generic Zod parse error the builder can't act on. */
export const declaredBinding = z.object({
  type: z.string().min(1),
  name: z.string().min(1),
  class_name: z.string().optional(),
  script_name: z.string().optional(),
  /** For a `d1` binding: the database id — a vertical's OWN store (self-serve-deploy.md §4). */
  id: z.string().optional(),
});
export type DeclaredBinding = z.infer<typeof declaredBinding>;

/**
 * One row of the permission registry: a declared key, its description, and the module(s)
 * that declare it (§1 of PERMISSIONS.md, made machine-readable). `declaredBy` lets a
 * console group keys by owning engine without re-deriving from module code.
 */
export const permissionRegistryEntry = z.object({
  key: permissionKey,
  description: z.string().min(1),
  declaredBy: z.array(moduleId).min(1),
  /**
   * #2430: the key is reserved to a system principal, because a module in `declaredBy` declares it
   * `holder: 'system'` (the union rule of `reservedKeysOf`). Omitted otherwise, so a registry that
   * reserves nothing keeps the permission digest it had. ABSENT means a person key, on a registry
   * pushed before the field too, so nothing older is read as reserved.
   */
  holder: z.literal('system').optional(),
});
export type PermissionRegistryEntry = z.infer<typeof permissionRegistryEntry>;

/** The permission declarations of one loaded module, carried beside the registry at push. */
export const deployModuleDeclaration = z.object({
  id: moduleId,
  permissions: z.array(permissionDeclaration),
  ownerGrants: z.array(permissionKey).optional(),
  /**
   * #2732: the providers this module lands, with `bind` when it is `on-request`, so the control
   * plane can hold `registry.connections` to what the modules declare
   * ({@link pushedLandingProblems}). A current CLI sends it on every module, empty when the module
   * lands nothing; absent means a CLI that predates it.
   */
  connections: z.array(z.object({ provider: connectionProvider, bind: connectionLandingBind.optional() })).optional(),
  /**
   * #3161: the module's `delegations`, so the control plane can hold `registry.delegations` to what
   * the modules declare ({@link pushedDelegationProblems}) and tell a version that delegates to
   * nobody from one pushed before the field. A current CLI sends it on every module, empty when the
   * module delegates nothing; absent means a CLI that predates it.
   */
  delegations: z.array(manifestDelegation).optional(),
  /**
   * D-89 (row 14 step 3-2): the module's `offers`, so the control plane can hold `registry.offers` to
   * what the modules declare ({@link pushedOfferProblems}) and read, per module, the keys an offer
   * opens to an install a tenant binds for it. A current CLI sends it on every module, empty when the
   * module offers nothing; absent means a CLI that predates it.
   */
  offers: z.array(offerSpec).optional(),
});
export type DeployModuleDeclaration = z.infer<typeof deployModuleDeclaration>;

/** An entity-narrowed grant SHAPE — which keys a per-entity grant carries (§4 of
 *  PERMISSIONS.md). The grants themselves are per-principal, runtime, scope-local; only
 *  their declared shapes are a code fact and belong in the manifest. */
/** A table or column a declaration names, interpolated into SQL — the kernel's `SQL_IDENTIFIER`. */
const sqlIdentifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/);

export const entityGrantShape = z.object({
  entityType: z.string().min(1),
  permissions: z.array(permissionKey),
  /**
   * #2071: a shape a person is GIVEN on their own record when they arrive (meridian's
   * `EMPLOYEE_SELF`, todo's owner grant), granted with `grantEntityShape`. Only these are
   * reconciled: a key the shape gains later reaches every holder at the next provision or
   * reconcile. A shape without it is SHARING, reached through `ctx.grant` (todo's `list`), and is
   * never reconciled. Topping it up would hand every person something was fully shared with the
   * keys the shape gains. Omitted rather than `false` when unset, so a registry that declares no
   * bootstrap shape keeps the permission digest it had.
   */
  bootstrap: z.literal(true).optional(),
  /**
   * #2071: how a bootstrap shape's HOLDER is found from the data, for the one-time backfill that
   * marks people granted before markers existed. Provenance only, never which keys someone holds:
   * someone `ctx.grant`ed every key of a one-key shape holds the whole shape and is still a
   * sharee. Read only on a `bootstrap` shape.
   *
   * - `'self'`: the entity id IS the principal id. Todo's `owner:<principal>`.
   * - `{ table, idColumn, principalColumn }`: the vertical's own table row for the entity names
   *   its principal. Meridian's `hr_employees.principal_ref`.
   *
   * For those two, a person counts only when they also hold a row, live or tombstoned, for some
   * key of the shape on that entity: evidence they were given it. Evidence that lands while the
   * backfill is running, behind the point it has read to, is not counted, as none after it ends
   * is (#2154). The backfill reads the table in `idColumn` order a window per pass (then by each
   * row's own identity, so neither a repeated id nor a NULL principal makes it skip a row), which is
   * bounded only when `idColumn` leads an index (the primary key does); otherwise each pass sorts
   * the whole table, and the scope writes a `shape-backfill-unbounded` warn line saying so.
   *
   * - `'grantee'` (#2083): whoever holds a LIVE current or retired key of the shape on an entity of this type was
   *   given the shape there. For a portal-style record that names no principal and may have
   *   several people (ticket0's `contact`, a shop's `customer`). True by enforcement from the
   *   first reconcile that carries the declaration: from then on direct grants, including
   *   `ctx.grant`, `HostAdmin.grant` and `grantEntityLocal`, refuse current and retired keys on
   *   this entity type, so only `grantEntityShape` can mint one. A tuple written BEFORE that
   *   reconcile cannot be told apart, so declaring it marks every holder of a live current or
   *   retired key on that type, however they got it. A live retired key is then taken back in
   *   that pass; a tombstoned key is no evidence. A marker remains until explicitly revoked.
   *
   * Absent: no backfill, so only people given the shape with `grantEntityShape` from then on are
   * holders.
   */
  holder: z
    .union([
      z.literal('self'),
      z.literal('grantee'),
      z.object({ table: sqlIdentifier, idColumn: sqlIdentifier, principalColumn: sqlIdentifier }),
    ])
    .optional(),
  /**
   * #2082: keys this bootstrap shape USED TO carry, taken back from every existing holder. A key
   * dropped from `permissions` alone stays with everyone who already held it (the reconcile never
   * removes a key on its own, and the promote diff says "existing holders keep it"). Listing it here is the
   * reviewed removal: at the next reconcile each person holding the shape's marker on an entity
   * of this type has that key's row there TOMBSTONED (K-21, never deleted), once per scope, with
   * one `entity.grants-retired` event per (person, entity).
   *
   * - **One tuple is one authority.** A direct `ctx.grant` of the same key to the same person on
   *   the same entity is the same row, so it is taken back too. The key held any other way stays:
   *   through a role, a grant on a parent, a grant on another entity, or by someone who is not a
   *   holder of the shape.
   * - **Once.** After a scope finishes the retirement, a key granted to a holder again is left
   *   alone. Putting the key back in `permissions` ends the retirement, so a later release may
   *   retire it again.
   * - **Re-adding does not undo it.** A key put back in `permissions` after a retirement reaches
   *   only people given the shape from then on: the top-up never re-grants a tombstoned key, and
   *   a retirement's tombstone is one.
   *
   * Only on a `bootstrap` shape, never a key still in `permissions`, no duplicates. Omitted when
   * empty, so a registry that retires nothing keeps the permission digest it had.
   */
  retired: z.array(permissionKey).optional(),
  /**
   * #1686: a BINDING shape — the record's own principal column decides who holds it, and a
   * `become` link may carry "on claim, set that column to the claimant" (a binding invite).
   * `permission` is an ordinary key: who holds it on a record may mint such a link for it and
   * may unbind its person. Checked at mint, again at the claim, and at an unbind.
   *
   * Only on a `bootstrap` shape whose `holder` is the table form, and never one of the shape's
   * own current or retired keys (a key that let you hand out itself would be no bound). The holder's
   * `idColumn` should be unique: a claim binds exactly one row, so an id two rows carry is refused,
   * and an unbind clears every row with it. The
   * column the holder names must be one of the entity's erasure SUBJECTS rather than an
   * `erasable` field: an erasure of the record or of its person unbinds it (the kernel clears the
   * column and takes the shape back, after the module's erasure hook has read the rows).
   *
   * Its keys are refused to every direct grant on a record of this type, as a `'grantee'` shape's
   * are, and a grant of one on a parent of another type never reaches such a record: the permission
   * walk stops climbing at a record whose shape protects the key (#2177). A claim refuses a record
   * whose column names someone, and one someone already holds the shape on (`bind-record-held` — a
   * person given it before the column was written: unbind them first). An unbind releases every
   * holder of the shape on the record from the spine, whatever the column names now.
   *
   * Once a scope has recorded a binding shape for a type (its first reconcile with the declaration),
   * the type's protected keys stay refused to direct grants there whatever later versions declare.
   * That is permanent and per scope: a vertical that removes the binding shape and wants those keys
   * plain-granted again must use new key names — a retirement takes the keys back from their
   * holders but does not lift the refusal, and nothing clears the scope's `shape-bound` record —
   * and a scope the binding was never declared in is unaffected. This is intended, and fails closed.
   * An erasure matches the erased id against every type that ever bound
   * (as module erasure matches subject columns whatever the type): an id that is not a ULID can
   * collide across types.
   *
   * People already bound KEEP the shape until they are released — an unbind while the shape binds,
   * an erasure (which reaches every type that ever bound in the scope), or `retired` — whatever a
   * later version does to the declaration: dropping `bind` keeps the holder recorded but leaves no
   * unbind. Dropping `bind` is allowed (it stops new links), and the people it leaves bound are
   * still guarded (#2184): each install's reconcile reports the types it has ever bound, and the
   * gate below counts a bootstrap shape with a table holder as binding wherever an install bound
   * it, or did not report (`boundShapes`), as well as wherever the registry says `bind`. A version
   * that removes the shape, moves its holder, drops `bootstrap` or drops a key
   * from `permissions` without listing it in `retired` is refused
   * wherever it would come to run where the shape binds — a promote, a bind, a route onto a serving
   * script — unless it retires every key (`bindingShapeBreaks`, #2178); a rollback to a version from
   * before the shape is refused the same way. Retiring is the way through: keep the shape with the
   * keys in `retired` and none in `permissions`, then drop or move it in a later version. A
   * retirement reaches an install only at its reconcile, so each primary install the move reaches is
   * also judged from the version it last reconciled (`provisionedVersionId`) and whether that
   * reconcile FINISHED the version's retirements (`retirementsFinishedVersionId`, #2185): the drop
   * stays refused until the retirement has finished in every one. An install whose reconcile left a
   * retirement open, whose vertical was built on packages that predate that report (its count comes
   * from `adapter-cloudflare` and is answered by `vertical-host`), or that has no receipt (a switch, a
   * rewind or a restore cleared it, or it is new) counts as still holding the keys, until the sweep's next
   * reconcile finishes them. A copy (fork, snapshot, preview) never reconciles, so a retirement never
   * reaches it, and it is judged only on what it runs. Omitted when unset, so a registry that binds
   * nothing keeps its digest.
   */
  bind: z.object({ permission: permissionKey }).optional(),
});
export type EntityGrantShape = z.infer<typeof entityGrantShape>;

/**
 * #1686: what is wrong with a shape's `bind`, as messages — empty when nothing is. Checked where
 * {@link retiredShapeProblems} is.
 */
export function bindShapeProblems(
  shape: Pick<EntityGrantShape, 'entityType' | 'permissions' | 'bootstrap' | 'holder' | 'retired' | 'bind'>,
  /** The keys the modules declare, where the registry is built; a push carries none to check against. */
  declared?: ReadonlySet<string>,
): string[] {
  if (!shape.bind) return [];
  const problems: string[] = [];
  const where = `entityGrants '${shape.entityType}'`;
  if (!shape.bootstrap) problems.push(`${where}: \`bind\` is only for a bootstrap shape; a sharing shape is reached through ctx.grant`);
  if (typeof shape.holder !== 'object') {
    problems.push(`${where}: \`bind\` needs a table holder ({ table, idColumn, principalColumn }) — the column a claim writes`);
  }
  if ([...shape.permissions, ...(shape.retired ?? [])].includes(shape.bind.permission)) {
    problems.push(`${where}: binds with ${shape.bind.permission}, which is one of the shape's own keys`);
  }
  // A bind permission nothing declares could never be held, so no link could ever be minted.
  if (declared && !declared.has(shape.bind.permission)) problems.push(`${where}: binds with ${shape.bind.permission}, which no module declares`);
  return problems;
}

/**
 * #2082: what is wrong with a shape's `retired`, as messages — empty when nothing is. Checked
 * where a registry is BUILT ({@link buildPermissionRegistry}) and where a push carries one
 * ({@link pushedPermissionRegistry}); stored history is read without it.
 */
export function retiredShapeProblems(shape: Pick<EntityGrantShape, 'entityType' | 'permissions' | 'bootstrap' | 'retired'>): string[] {
  const retired = shape.retired ?? [];
  if (retired.length === 0) return [];
  const problems: string[] = [];
  const where = `entityGrants '${shape.entityType}'`;
  if (!shape.bootstrap) problems.push(`${where}: \`retired\` is only for a bootstrap shape; a sharing shape has no holders to take a key back from`);
  const kept = retired.filter((k) => shape.permissions.includes(k));
  if (kept.length > 0) problems.push(`${where}: retires ${kept.join(', ')}, which it still grants`);
  const twice = retired.filter((k, i) => retired.indexOf(k) !== i);
  if (twice.length > 0) problems.push(`${where}: retires ${[...new Set(twice)].join(', ')} more than once`);
  return problems;
}

/**
 * #2185: the keys a shape's retirement takes back: its `retired` keys that it does not grant again,
 * each once, sorted. Empty for a sharing shape, which is never reconciled. The one reading of
 * "retired and not in `permissions`": the kernel's reconcile retires exactly these, the
 * binding-shape gate counts exactly these as still held where a retirement has not finished, and
 * a control plane counts a reconcile's retirements finished without asking when no shape has any.
 */
export function retiredKeysOf(shape: Pick<EntityGrantShape, 'permissions' | 'bootstrap' | 'retired'>): string[] {
  if (!shape.bootstrap) return [];
  return [...new Set(shape.retired ?? [])].filter((k) => !shape.permissions.includes(k)).sort();
}

/**
 * The vertical's declared permission surface, shipped in the deploy manifest (D-39) — the
 * machine-readable twin of PERMISSIONS.md. Assembled at push from the SAME `MODULES` +
 * `ROLES` + `ENTITY_GRANTS` the host registers (via the checked-in `permissions.json` that
 * `tools/permission-diff.mts` emits and CI keeps fresh), so it cannot drift from what is
 * enforced. `digests.permission` is its content hash: the platform now holds the registry
 * it already committed to, not only the hash. Immutable per version; consumed by admission
 * (a real permission diff between versions) and any tenant-facing permissions view.
 *
 * Deliberately NOT the runtime grant table: minted capability grants are scope-local tuples
 * (control-plane.md §4.5), reachable only through the admin-query RPC, never mirrored here.
 */
/**
 * One event type this vertical releases to other verticals of the tenant (#1705), and the
 * key a receiving vertical must hold for it. A row here is a flow OUT of the vertical, so
 * it belongs in the same artifact as the keys that gate it.
 */
export const permissionRegistryExport = z.object({
  type: eventType,
  schemaVersion: z.number().int().positive(),
  readPermission: permissionKey,
  declaredBy: z.array(moduleId).min(1),
});
export type PermissionRegistryExport = z.infer<typeof permissionRegistryExport>;

/**
 * One event type this vertical receives from another vertical (#1705) — the flow IN.
 * `from` is the producing vertical's registry slug.
 */
export const permissionRegistryImport = z.object({
  from: verticalSlug,
  type: eventType,
  schemaVersion: z.number().int().positive(),
  declaredBy: z.array(moduleId).min(1),
});
export type PermissionRegistryImport = z.infer<typeof permissionRegistryImport>;

/**
 * One provider whose connections land in this vertical (#2316): the operation the connector
 * invokes and the key a connection is granted for it. A row here is authority handed to whoever
 * holds the provider token, so it belongs in the same artifact, and the same digest, as the keys a
 * person is given.
 *
 * `bind` is carried only as `on-request` (#2732): the default is omitted rather than written out,
 * so a registry built before the field hashes to the same digest.
 */
export const permissionRegistryConnection = z.object({
  provider: connectionProvider,
  operation: z.string().regex(/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/),
  permission: permissionKey,
  options: connectionLandingOptions.optional(),
  bind: z.literal('on-request').optional(),
  declaredBy: z.array(moduleId).min(1),
});
export type PermissionRegistryConnection = z.infer<typeof permissionRegistryConnection>;

/**
 * One vertical-defined connector and its connections' standing grants (vertical-connectors.md
 * §7.1): authority handed to whoever holds the provider's credential, so it is in the digest a
 * promote acknowledges. Every declared provider has a row, an empty `grants` included.
 *
 * `reachesTypedHost` (D-98, #4846): a field of the connector declares `reaches`, so a connection may
 * call the address its customer typed in. In the digest because no host list shows it, and omitted
 * when no field does, so a connector without one keeps the digest it had.
 */
export const permissionRegistryConnector = z
  .object({ provider: verticalConnectorProvider, grants: z.array(permissionKey).max(16), reachesTypedHost: z.literal(true).optional() })
  .strict();
export type PermissionRegistryConnector = z.infer<typeof permissionRegistryConnector>;

/**
 * One app of the tenant that may act for a person in this vertical (#3161): the module manifests'
 * `delegations` for one actor, merged. Its keys are a ceiling over what the person holds here, so a
 * widening is a permission change the promote checkpoint acknowledges, and it is in the digest.
 *
 * `channels` is carried only when it is not `mcp` alone (the default a delegation grant reads for
 * an absent field), so a module writing `['mcp']` out and one leaving it off build the same row.
 *
 * `permissions` is {@link OWN_KEYS} when the modules declare the person's own keys (#3360): no
 * ceiling past what the person holds here, so it is the widest row an actor can have.
 */
export const permissionRegistryDelegation = z.object({
  /** One of `actor` and `contract` (D-89, row 14): an app by slug, or whichever install is bound here for a contract. */
  actor: verticalSlug.optional(),
  contract: z.string().min(1).optional(),
  permissions: z.union([z.array(permissionKey).min(1).max(MAX_DELEGATED_PERMISSIONS), z.literal(OWN_KEYS)]),
  channels: delegationChannels.optional(),
  declaredBy: z.array(moduleId).min(1),
});
export type PermissionRegistryDelegation = z.infer<typeof permissionRegistryDelegation>;

/**
 * One contract this vertical offers (app-contracts §6, build step 5), as the module manifests'
 * `offers` for it, merged: the operations an install a tenant binds for the contract may call here,
 * the keys that caller holds and the event types it may receive without a read key. The door admits the caller on the binding, so this
 * is authority handed to another app, and a widening is a permission change the promote checkpoint
 * acknowledges, as a delegation's is. `copied` is left out: it says which events carry an offered
 * entity on, which opens nothing.
 */
export const permissionRegistryOffer = z.object({
  contract: z.string().min(1),
  // May be empty: an offer serving only events admits no call (D-89, row 14 step 2).
  operations: z.array(z.string().min(1)),
  permissions: z.array(permissionKey),
  events: z.array(eventType).min(1).optional(),
  // D-89 (row 14 step 3-3): per operation, the output fields withheld from a use without personal
  // data. Omitted when none, so an offer that withholds nothing keeps its digest; unmarking a field
  // is a widening, so it moves the digest and a promote asks.
  personal: z.array(z.object({ operation: z.string().min(1), fields: z.array(z.string().min(1)).min(1) })).min(1).optional(),
  declaredBy: z.array(moduleId).min(1),
});
export type PermissionRegistryOffer = z.infer<typeof permissionRegistryOffer>;

/** One scope store's keys in the registry (#2996): its binding, and each operation with its key, sorted. */
export const permissionRegistryStore = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  operations: z.array(z.object({ operation: storeOperationName, permission: permissionKey })),
});
export type PermissionRegistryStore = z.infer<typeof permissionRegistryStore>;

/**
 * #2993 part 4: one declared scope type as the registry carries it, resolved by `scopeTypesOf`:
 * defaults applied and every list sorted, so the permission digest does not move with the order an
 * author wrote them in. The modules, roles and stores are named by id, binding and key, as the
 * declaration names them.
 */
export const permissionRegistryScopeType = z.object({
  name: z.string().regex(SCOPE_TYPE_NAME),
  modules: z.array(z.string().min(1)).min(1),
  roles: z.array(z.string().min(1)),
  stores: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)),
  children: z.array(z.string().regex(SCOPE_TYPE_NAME)),
  accepts: z.array(z.enum(['direct', 'parent', 'app'])).min(1),
  // #3962: omitted when the type declares none, so a vertical that names no owner role per type
  // keeps the permission digest it had.
  ownerRole: z.string().min(1).optional(),
});
export type PermissionRegistryScopeType = z.infer<typeof permissionRegistryScopeType>;

/**
 * D-89 Q3: one contract the app uses wider than the default, as `buildPermissionRegistry` merges the
 * modules' `uses`: as the person when any module says so, with personal data when any does.
 */
export const permissionRegistryUse = z
  .object({ contract: z.string().min(1), as: z.enum(['app', 'person']), personalData: z.boolean() })
  .strict();
export type PermissionRegistryUse = z.infer<typeof permissionRegistryUse>;

/**
 * D-89 (row 14 step 3-2): the contracts a version uses as the person signed in to it (`as: 'person'`),
 * read off its registry, sorted. The registry carries only uses widened past the default (as the app,
 * without personal data), so a version pushed before uses were carried reads as using none this way,
 * and is granted nothing for them.
 */
export function personUsesOf(registry: Pick<PermissionRegistry, 'uses'> | undefined): string[] {
  return [...new Set((registry?.uses ?? []).filter((u) => u.as === 'person').map((u) => u.contract))].sort();
}

export const permissionRegistry = z.object({
  permissions: z.array(permissionRegistryEntry),
  roles: z.array(roleDefinition),
  entityGrants: z.array(entityGrantShape).default([]),
  // #1705: the cross-vertical event edges, in and out. OPTIONAL, and omitted rather than
  // emptied when a vertical declares none. The registry is hashed into `digests.permission`,
  // so a defaulted `[]` would change every existing vertical's digest on its next push,
  // and each promote would then ask a human to acknowledge a change that did not happen.
  // Present, they move the digest, which is the point: widening what leaves a vertical,
  // or what enters it, cannot be promoted unacknowledged.
  exports: z.array(permissionRegistryExport).optional(),
  imports: z.array(permissionRegistryImport).optional(),
  // #2316: connection landings. Optional and omitted when none, for the digest reason above.
  connections: z.array(permissionRegistryConnection).optional(),
  // Vertical-defined connectors' standing grants. Optional and omitted when none, likewise.
  connectors: z.array(permissionRegistryConnector).optional(),
  // #3161: which apps may act for a person here. Optional and omitted when none, likewise, so a
  // vertical that delegates nothing keeps its digest. Absent therefore does NOT say "delegates to
  // nobody": whether a version's CLI knew the field is read off its `modules` (`delegationsOf`).
  delegations: z.array(permissionRegistryDelegation).optional(),
  // D-89 Q3: the contracts this app uses as the PERSON, or receiving personal data through, each once.
  // Only those: a use as the app without personal data is the default and has no row, so a vertical
  // that widens no use keeps its digest, and one that does cannot be promoted unacknowledged.
  uses: z.array(permissionRegistryUse).optional(),
  // App contracts §6: the contracts the vertical offers to an app a tenant binds for one. Optional
  // and omitted when none, likewise, so a vertical that offers nothing keeps its digest. Present,
  // an offer gaining an operation or a key cannot be promoted unacknowledged.
  offers: z.array(permissionRegistryOffer).optional(),
  // #2996 (K-64): the key each scope-store operation is called under. Optional and omitted when
  // none, likewise, so a vertical with no scope store keeps its digest; present, widening what a
  // store operation needs, or moving it to another key, cannot be promoted unacknowledged.
  stores: z.array(permissionRegistryStore).optional(),
  // #2993 part 4: the scope types the vertical declares, each with its modules, roles, stores and
  // children. Optional and omitted when it declares none, for the digest reason above: such a
  // vertical has the one implicit `home` type, and its digest does not move. Present, a type's
  // change moves the digest, so it cannot be promoted unacknowledged.
  scopeTypes: z.array(permissionRegistryScopeType).optional(),
  // #3134 part 4: the issuer scopes the app's machine client asks its team auth-server for, the
  // copy of the manifest's `issuerScopes` the digest covers (`pushedIssuerScopeProblems` holds the
  // two together). Optional and omitted when none, for the digest reason above; present, a scope
  // gained cannot be promoted unacknowledged.
  issuerScopes: issuerScopes.optional(),
});
export type PermissionRegistry = z.infer<typeof permissionRegistry>;

/**
 * The registry as a PUSH carries it (#1869): an `entityGrants` shape naming a kernel namespace
 * as its entity type (`scope`, `Scope`, …) is refused, as the module manifest refuses one.
 * Only at the push boundary: {@link storedDeployManifest} reads history with the plain
 * {@link permissionRegistry}, so a version stored before the refusal stays readable.
 */
export const pushedPermissionRegistry = permissionRegistry
  .extend({
    entityGrants: z
      .array(
        entityGrantShape.extend({ entityType: declaredEntityType }).superRefine((shape, ctx) => {
          for (const message of retiredShapeProblems(shape)) ctx.addIssue({ code: 'custom', path: ['retired'], message });
          for (const message of bindShapeProblems(shape)) ctx.addIssue({ code: 'custom', path: ['bind'], message });
        }),
      )
      .default([]),
  })
  // #2430: the push boundary holds the reservation the registry's rows carry, as the CLI did.
  .superRefine((registry, ctx) => {
    for (const message of registryReservedKeyProblems(registry)) ctx.addIssue({ code: 'custom', path: [], message });
    // #2316: a landing's key is one the registry declares and does not reserve, and one landing per provider.
    const keys = new Map(registry.permissions.map((p) => [p.key as string, p]));
    const providers = new Set<string>();
    for (const l of registry.connections ?? []) {
      const where = `connections '${l.provider}'`;
      const key = keys.get(l.permission);
      if (!key) ctx.addIssue({ code: 'custom', path: ['connections'], message: `${where}: lands holding ${l.permission}, which the registry does not declare` });
      else if (key.holder === 'system') ctx.addIssue({ code: 'custom', path: ['connections'], message: `${where}: lands holding ${l.permission}, which is reserved to a system principal` });
      if (providers.has(l.provider)) ctx.addIssue({ code: 'custom', path: ['connections'], message: `${where}: declared more than once` });
      providers.add(l.provider);
    }
    // A connector's standing grant is likewise declared and unreserved, one row per provider.
    const connectors = new Set<string>();
    for (const c of registry.connectors ?? []) {
      const where = `connectors '${c.provider}'`;
      for (const grant of c.grants) {
        const key = keys.get(grant);
        if (!key) ctx.addIssue({ code: 'custom', path: ['connectors'], message: `${where}: grants ${grant}, which the registry does not declare` });
        else if (key.holder === 'system') ctx.addIssue({ code: 'custom', path: ['connectors'], message: `${where}: grants ${grant}, which is reserved to a system principal` });
      }
      if (connectors.has(c.provider)) ctx.addIssue({ code: 'custom', path: ['connectors'], message: `${where}: declared more than once` });
      connectors.add(c.provider);
    }
    // #3161: a delegated key is one the registry declares and does not reserve, each once, one row per actor.
    // The person's own keys (#3360) name none: what the person holds here is all a person can hold.
    const actors = new Set<string>();
    const offered = new Set((registry.offers ?? []).map((o) => o.contract));
    for (const d of registry.delegations ?? []) {
      // D-89 (row 14): a row names an app or a contract this registry offers, never both or neither.
      const named = d.actor ?? d.contract ?? '';
      const where = `delegations '${named}'`;
      if ((d.actor === undefined) === (d.contract === undefined)) {
        ctx.addIssue({ code: 'custom', path: ['delegations'], message: `${where}: names one app (\`actor\`) or one contract (\`contract\`)` });
      } else if (d.contract !== undefined && !offered.has(d.contract)) {
        ctx.addIssue({ code: 'custom', path: ['delegations'], message: `${where}: delegates through a contract the registry does not offer` });
      }
      for (const p of d.permissions === OWN_KEYS ? [] : d.permissions) {
        const key = keys.get(p);
        if (!key) ctx.addIssue({ code: 'custom', path: ['delegations'], message: `${where}: delegates ${p}, which the registry does not declare` });
        else if (key.holder === 'system') ctx.addIssue({ code: 'custom', path: ['delegations'], message: `${where}: delegates ${p}, which is reserved to a system principal` });
      }
      if (d.permissions !== OWN_KEYS && new Set(d.permissions).size !== d.permissions.length) ctx.addIssue({ code: 'custom', path: ['delegations'], message: `${where}: lists a key more than once` });
      if (actors.has(named)) ctx.addIssue({ code: 'custom', path: ['delegations'], message: `${where}: declared more than once` });
      actors.add(named);
    }
  });

/**
 * #2430: a registry's reserved-key offences, one line each — a person's role, grant shape or
 * owner grant holding a reserved key, and a system-held role holding anything else or nothing.
 * Checked where a registry is BUILT ({@link buildPermissionRegistry}, which passes the `reserved`
 * map it read off the manifests, so a refusal names the module that marks the key) and where a push
 * carries one ({@link pushedPermissionRegistry}, which has only the rows' marks and names no
 * module). A registry from a CLI that predates the field marks no key, so it is refused nothing.
 */
function registryReservedKeyProblems(
  registry: Pick<PermissionRegistry, 'permissions' | 'roles' | 'entityGrants'>,
  reserved?: ReadonlyMap<string, ReservedKey>,
  personGrants: ReservedKeySurface['personGrants'] = [],
): string[] {
  const marked = reserved ?? new Set(registry.permissions.filter((p) => p.holder === 'system').map((p) => p.key));
  return reservedKeyOffences({ roles: registry.roles, grants: registry.entityGrants, personGrants }, marked).map((o) =>
    reservedKeyLine(o, reserved),
  );
}

/**
 * #2430/#2446: the deploy manifest's `ownerGrants` and each carried module's `ownerGrants`
 * (which an install grants to its owner, a person) against the reservations its registry marks. The control
 * plane's push routes call it beside {@link pushedPermissionRegistry}: a manifest cannot carry a
 * refinement, since history is read through an `extend` of it.
 */
export function pushedOwnerGrantProblems(manifest: { ownerGrants?: readonly string[]; modules?: readonly DeployModuleDeclaration[]; registry?: Pick<PermissionRegistry, 'permissions' | 'roles' | 'entityGrants'> }): string[] {
  if (!manifest.registry) return [];
  return registryReservedKeyProblems(
    { permissions: manifest.registry.permissions, roles: [], entityGrants: [] },
    undefined,
    ownerGrantSets((manifest.modules ?? []).map((manifest) => ({ manifest })), manifest.ownerGrants),
  );
}

/**
 * The deploy manifest's connector `grants` against its registry (vertical-connectors.md §7.1): a
 * standing grant must be a key the registry declares, and one it does not reserve to a system
 * principal, since a connection acts for the external provider holding its token. And the
 * declarations must agree with `registry.connectors`, the copy the permission digest covers, so a
 * grant cannot widen, nor a connector start reaching a typed address (D-98), without the digest
 * moving. A function beside {@link pushedOwnerGrantProblems},
 * not a refinement, for the same reason as that one.
 *
 * D-81: every secret field names the hosts its value may be sent to (`sentTo`), each one inside the
 * version's declared `outbound` ({@link credentialBindingProblems}). Judged here rather than in the
 * schema, so a version stored before the binding existed still parses.
 *
 * #4315: an `upload` is signed with the key fields the presign scheme names (`presign.signing`).
 */
export function pushedConnectorProblems(manifest: {
  connectors?: readonly (Pick<VerticalConnectorDeclaration, 'provider' | 'grants'> & { fields?: readonly (BoundField & { reaches?: true })[]; upload?: unknown; presign?: { signing?: unknown } })[];
  registry?: Pick<PermissionRegistry, 'permissions' | 'connectors'>;
  outbound?: readonly string[];
}): string[] {
  const connectors = manifest.connectors ?? [];
  const registered = manifest.registry?.connectors ?? [];
  if (connectors.length === 0 && registered.length === 0) return [];
  const permissions = manifest.registry?.permissions ?? [];
  const declared = new Set<string>(permissions.map((p) => p.key));
  const problems: string[] = [];
  const sameSet = (a: readonly string[], b: readonly string[]) => {
    const x = new Set(a);
    const y = new Set(b);
    return x.size === y.size && [...x].every((k) => y.has(k));
  };
  for (const c of connectors) {
    const row = registered.find((r) => r.provider === c.provider);
    if (!row) problems.push(`connector ${c.provider}: absent from registry.connectors`);
    else if (!sameSet(row.grants, c.grants)) problems.push(`connector ${c.provider}: its grants disagree with registry.connectors`);
    if (row && (row.reachesTypedHost ?? false) !== (typedHostFieldOf(c) !== undefined)) {
      problems.push(`connector ${c.provider}: whether it reaches a typed address (reaches) disagrees with registry.connectors`);
    }
  }
  for (const r of registered) {
    if (!connectors.some((c) => c.provider === r.provider)) problems.push(`registry.connectors ${r.provider}: no connector declares it`);
  }
  for (const c of connectors) {
    for (const key of c.grants) {
      if (!declared.has(key)) problems.push(`connector ${c.provider} → ${key}: a standing grant the registry does not declare`);
    }
  }
  for (const c of connectors) problems.push(...credentialBindingProblems(c.provider, c.fields ?? [], manifest.outbound ?? []));
  // #4315 §11 Q2: the platform signs every upload, so the key never reaches app code. Judged here, not in
  // the schema, so a version stored with upload code still parses (and gets no uploads).
  for (const c of connectors) {
    if (c.upload && c.presign?.signing === undefined) {
      problems.push(
        `connector ${c.provider}: an upload is signed by the platform, so the connector names its key's fields in presign.signing and supplies no upload code; a provider that does not speak S3 gets no uploads yet`,
      );
    }
  }
  return [
    ...problems,
    ...registryReservedKeyProblems(
      { permissions, roles: [], entityGrants: [] },
      undefined,
      connectors.map((c) => ({ where: `connector ${c.provider}`, permissions: c.grants })),
    ),
  ];
}

/** Check the registry's key rows against the module declarations shipped beside it. */
export function pushedModuleRegistryProblems(
  modules: readonly DeployModuleDeclaration[] | undefined,
  registry: Pick<PermissionRegistry, 'permissions'>,
): string[] {
  if (modules === undefined) return []; // A CLI predating this field cannot be cross-checked.
  const expected = new Map(permissionRowsOfModules(modules).map((row) => [row.key, row]));
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const row of registry.permissions) {
    const key = row.key;
    if (seen.has(key)) {
      problems.push(`${key}: registry lists the key more than once`);
      continue;
    }
    seen.add(key);
    const declared = expected.get(key);
    if (!declared) {
      problems.push(`${key}: registry lists a key no module declares`);
      continue;
    }
    if (row.description !== declared.description) problems.push(`${key}: registry description disagrees with module declarations`);
    if (JSON.stringify([...row.declaredBy].sort((a, b) => a.localeCompare(b))) !== JSON.stringify(declared.declaredBy)) {
      problems.push(`${key}: registry declaredBy disagrees with module declarations (expected ${declared.declaredBy.join(', ')})`);
    }
    if (row.holder !== declared.holder) {
      problems.push(`${key}: registry holder disagrees with module declarations (expected ${declared.holder ?? 'unmarked'})`);
    }
  }
  for (const key of expected.keys()) if (!seen.has(key)) problems.push(`${key}: module declaration is absent from registry`);
  return problems;
}

/**
 * #2732: `registry.connections` against the landings the module declarations carry, so a row that
 * lost its `bind: 'on-request'` on the way (a CLI whose registry builder predates the field) is
 * refused rather than stored as every-install, which the connector pass would grant and bind on
 * every install. Each row must be declared by a module, with the same mode, and each declared
 * provider must have a row.
 */
export function pushedLandingProblems(
  modules: readonly DeployModuleDeclaration[] | undefined,
  registry: Pick<PermissionRegistry, 'connections'>,
): string[] {
  if (modules === undefined || !modules.some((m) => m.connections !== undefined)) return [];
  // Normalised as the registry row is: only `on-request` is carried, so a written-out default reads as absent.
  const declared = new Map<string, 'on-request' | undefined>();
  for (const m of modules) for (const l of m.connections ?? []) declared.set(l.provider, l.bind === 'on-request' ? l.bind : undefined);
  const problems: string[] = [];
  const rows = registry.connections ?? [];
  for (const row of rows) {
    if (!declared.has(row.provider)) problems.push(`connections '${row.provider}': registry lists a landing no module declares`);
    else if (declared.get(row.provider) !== row.bind) {
      problems.push(
        `connections '${row.provider}': the modules declare bind '${declared.get(row.provider) ?? 'every-install'}' and the registry ` +
          `says '${row.bind ?? 'every-install'}' — rebuild the registry with a current @substrat-run/cli`,
      );
    }
  }
  for (const provider of declared.keys()) {
    if (!rows.some((r) => r.provider === provider)) problems.push(`connections '${provider}': module declaration is absent from registry`);
  }
  return problems;
}

/**
 * #3161: `registry.delegations` against the delegations the module declarations carry, so the copy
 * the permission digest covers cannot say other than what the modules declare: each actor's row is
 * the one {@link delegationRowsOf} builds from them. Checked only when every module carries the
 * field, as a current CLI sends it; an older CLI's push cannot be cross-checked.
 */
export function pushedDelegationProblems(
  modules: readonly DeployModuleDeclaration[] | undefined,
  registry: Pick<PermissionRegistry, 'delegations'>,
): string[] {
  if (modules === undefined || !modules.every((m) => m.delegations !== undefined)) return [];
  let expected: PermissionRegistryDelegation[];
  try {
    expected = delegationRowsOf(modules.map((m) => ({ manifest: m })));
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
  const rows = registry.delegations ?? [];
  const same = (a: PermissionRegistryDelegation, b: PermissionRegistryDelegation) =>
    JSON.stringify([sortedKeys(a.permissions), [...(a.channels ?? [])].sort(), [...a.declaredBy].sort()]) ===
    JSON.stringify([sortedKeys(b.permissions), [...(b.channels ?? [])].sort(), [...b.declaredBy].sort()]);
  const problems: string[] = [];
  // D-89 (row 14): a row names an app or a contract, and is matched by whichever it names.
  const named = (d: { actor?: string; contract?: string }) => (d.actor !== undefined ? `actor ${d.actor}` : `contract ${d.contract ?? ''}`);
  const label = (d: { actor?: string; contract?: string }) => d.actor ?? d.contract ?? '';
  for (const row of rows) {
    const declared = expected.find((e) => named(e) === named(row));
    if (!declared) problems.push(`delegations '${label(row)}': registry lists a delegation no module declares`);
    else if (!same(row, declared)) problems.push(`delegations '${label(row)}': registry row disagrees with module declarations`);
  }
  for (const e of expected) {
    if (!rows.some((r) => named(r) === named(e))) problems.push(`delegations '${label(e)}': module declaration is absent from registry`);
  }
  return problems;
}

/**
 * D-89 (row 14 step 3-2): `registry.offers` against the offers the module declarations carry, so the
 * copy the permission digest covers cannot say other than what the modules declare: each contract's
 * row is the one {@link offerRowsOf} builds from them. Checked only when every module carries the
 * field, as a current CLI sends it; an older CLI's push cannot be cross-checked.
 */
export function pushedOfferProblems(
  modules: readonly DeployModuleDeclaration[] | undefined,
  registry: Pick<PermissionRegistry, 'offers'> & Partial<Pick<PermissionRegistry, 'delegations'>>,
): string[] {
  // Judged on every push, an older CLI's too: the row is what a delegation pass reads.
  const counted = offerKeyCountProblems(registry.offers ?? [], registry.delegations ?? []);
  if (modules === undefined || !modules.every((m) => m.offers !== undefined)) return counted;
  const expected = offerRowsOf(modules.map((m) => ({ manifest: m })));
  const rows = registry.offers ?? [];
  // `personal` too: a row dropping a field the modules mark would let a door hand it to a use without
  // personal data (D-89 row 14 step 3-3).
  const personal = (o: PermissionRegistryOffer) =>
    (o.personal ?? []).map((p) => [p.operation, [...p.fields].sort()] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const shape = (o: PermissionRegistryOffer) => JSON.stringify([
    [...o.operations].sort(), [...o.permissions].sort(), [...(o.events ?? [])].sort(), [...o.declaredBy].sort(), personal(o),
  ]);
  const problems: string[] = [...counted];
  for (const row of rows) {
    const declared = expected.find((e) => e.contract === row.contract);
    if (!declared) problems.push(`offers '${row.contract}': registry lists an offer no module declares`);
    else if (shape(row) !== shape(declared)) problems.push(`offers '${row.contract}': registry row disagrees with module declarations`);
  }
  for (const e of expected) {
    if (!rows.some((r) => r.contract === e.contract)) problems.push(`offers '${e.contract}': module declaration is absent from registry`);
  }
  return problems;
}

/**
 * #3161: which apps a stored version lets act for a person in it, as the module manifests declare
 * them, or `null` when the version cannot say: pushed by a CLI that predates the field (its modules
 * do not carry it), or with no modules at all. `[]` is a fact, a version that delegates to nobody,
 * and a reader revokes on it; it must never revoke on `null`.
 */
export function delegationsOf(manifest: {
  modules?: readonly DeployModuleDeclaration[];
  registry?: Pick<PermissionRegistry, 'delegations'>;
}): ManifestDelegationRow[] | null {
  if (manifest.registry?.delegations) {
    return manifest.registry.delegations.map((d) => ({
      ...(d.actor !== undefined ? { actor: d.actor } : {}),
      ...(d.contract !== undefined ? { contract: d.contract } : {}),
      permissions: d.permissions === OWN_KEYS ? OWN_KEYS : [...d.permissions],
      ...(d.channels ? { channels: [...d.channels] } : {}),
    }));
  }
  const modules = manifest.modules;
  if (!manifest.registry || !modules || modules.length === 0 || !modules.every((m) => m.delegations !== undefined)) return null;
  return [];
}

/** A registry delegation without its `declaredBy`: the manifest's own shape, as a reader is served it. */
export type ManifestDelegationRow = Omit<PermissionRegistryDelegation, 'declaredBy'>;

/**
 * A vertical's declared permission surface, as the **single typed source** — the input the
 * permission checkpoint (`tools/permission-diff.mts`) and `substrat push` both read to derive
 * the {@link permissionRegistry}. It is not the registry itself: keys carry no `declaredBy` yet
 * (that is derived from `modules`), because this is what an author *writes*, once.
 *
 * `modules` is structural on purpose — a `ModuleRegistration[]` (kernel) is assignable, but
 * `contracts` may not depend on the kernel, so it asks only for the `manifest` it reads.
 */
export interface PermissionsInput {
  /** The modules the host registers — the source of every permission key + description, and
   *  (a kernel `SqlMigration[]`, read by `substrat push`, #1677) of the SQL migrations. */
  modules: readonly { manifest: ModuleManifest; migrations?: readonly { version: string; sql: string }[] }[];
  /** The role templates provisioning stamps into each tenant. */
  roles: readonly RoleDefinition[];
  /** Entity-narrowed grant shapes — keys reachable outside the role table (default none). */
  entityGrants?: readonly EntityGrantShape[];
  /**
   * The kinds of scope this vertical has (#2993, K-64), each naming the modules, roles and stores
   * of the surface above that a scope of it runs, and the types it may hold as children. Absent:
   * one `home` type holding everything, which is what every vertical runs today
   * ({@link scopeTypesOf}). Checked at load by {@link definePermissions}.
   */
  scopeTypes?: readonly ScopeTypeDeclaration[];
  /**
   * The permission key each scope-store operation is called under (#2996, K-64), per binding that
   * `runtimeNeeds.scopeStores` declares. An operation checks the key in `ctx.storeProof` and mints
   * the proof the store's door requires; an operation with no key here cannot be called. Each key is
   * one a module declares, so it is in `PERMISSIONS.md` and the permission checkpoint like any other.
   * Checked at load by {@link definePermissions}; `substrat push` refuses a declared store without it.
   */
  stores?: readonly StoreOperationKeys[];
  /**
   * The declared keys, as literals — the array `defineOperations` needs (#1208).
   *
   * `modules` already carries every key, but not as a type anything can read back:
   * a manifest is a `moduleManifest.parse(…)` output, so each `key` is the branded
   * `PermissionKey` and the literal is gone one step before this function sees it.
   * `defineOperations(entities, KEYS)` needs the literal union to turn a mistyped
   * `permission:` into a compile error naming the real keys, so a vertical writes
   * the keys once as a `const` array and hands the SAME array to both.
   *
   * That is still a second description — but it is the only one, and it is no longer
   * unchecked: given here, {@link definePermissions} throws at module load if it and
   * the modules disagree in either direction. A vertical that used to carry its own
   * "the keys still match the modules" test can delete it.
   *
   * Optional, so every existing vertical keeps compiling; a vertical that omits it
   * gets `never` from {@link PermissionKeysOf}, never a silently-widened `string`.
   */
  keys?: readonly string[];
}

/**
 * The literal key union a {@link definePermissions} result carries — what `defineOperations`
 * wants as its `Perms` argument, read off the declared surface instead of restated a third time.
 *
 * `never` when `keys` was omitted, and deliberately not `string`: widening to `string` would make
 * `defineOperations` accept any `permission:` value at all, quietly deleting the check this exists
 * to serve. An unusable type is the loud answer; a permissive one is the silent wrong answer.
 *
 * Same answer when the array was written without `as const`, which is the likelier mistake — its
 * element type is already `string`, so passing it straight through would be that silent widening
 * arriving by a different road. `string extends …` is the test for "this is the widened type
 * rather than a union that happens to include it".
 */
export type PermissionKeysOf<T extends PermissionsInput> = T['keys'] extends readonly string[]
  ? string extends T['keys'][number]
    ? never
    : T['keys'][number]
  : never;

/**
 * Declare a vertical's permission surface, once, in TypeScript. A near-identity helper: it pins the
 * shape so a missing or mistyped field is a **compile error**, not a silently-skipped vertical,
 * and returns a plain, side-effect-free object safe to import in any Node context to read the
 * surface without running the vertical. A vertical exports the result and points at it from
 * `package.json` `substrat.permissions`; the checkpoint discovers it there rather than from a
 * by-name `seed.ts` re-export.
 *
 * `const T` rather than `PermissionsInput` so the input's literal types survive the call and
 * {@link PermissionKeysOf} has something to read. The runtime value is unchanged — it returns
 * exactly what it was given — and every existing call site keeps its old type by construction.
 *
 * The one thing it does beyond returning: if `keys` is given, it must be exactly the set the
 * modules declare, or this throws at module load. Load time is the right place, for the same
 * reason `defineOperations`' own assertions are there — it fires in every build, every test and
 * every dev server, so no vertical has to remember to write the check.
 */
export function definePermissions<const T extends PermissionsInput>(input: T): T {
  if (input.keys) assertKeysMatchModules(input.keys, input.modules);
  // #2993: a declared set of scope types holds together, or the vertical does not load.
  const typeOffences = scopeTypeOffences(input);
  if (typeOffences.length) throw new Error(scopeTypeMessage(typeOffences));
  // #2996: every store operation's key is one a module declares.
  const storeOffences = storeOperationKeyOffences(input);
  if (storeOffences.length) throw new Error(`definePermissions: ${storeOperationKeyMessage(storeOffences)}`);
  return input;
}

/**
 * `keys` and the modules describe the same set, or the vertical does not load.
 *
 * Both directions matter and they fail differently. A key the modules declare but `keys` omits
 * makes `defineOperations` reject a permission that genuinely exists — a compile error on correct
 * code. A key in `keys` that no module declares is worse: it type-checks an operation against a
 * permission nothing ever grants, so the operation compiles and is unreachable at runtime.
 */
function assertKeysMatchModules(
  keys: readonly string[],
  modules: readonly { manifest: ModuleManifest }[],
): void {
  const declared = new Set<string>();
  for (const m of modules) for (const p of m.manifest.permissions) declared.add(p.key);
  const given = new Set<string>(keys);

  const quote = (k: string) => `'${k}'`;
  const missing = [...declared].filter((k) => !given.has(k)).sort().map(quote);
  const extra = [...given].filter((k) => !declared.has(k)).sort().map(quote);
  if (missing.length === 0 && extra.length === 0) return;

  const parts: string[] = [];
  if (missing.length > 0) parts.push(`declared by a module but absent from \`keys\`: ${missing.join(', ')}`);
  if (extra.length > 0) parts.push(`in \`keys\` but declared by no module: ${extra.join(', ')}`);
  throw new Error(`definePermissions: \`keys\` disagrees with the modules — ${parts.join('; ')}.`);
}

/**
 * Derive registry key rows from module declarations. Both `buildPermissionRegistry` and the
 * publish check use this function, including its holder union and deterministic ordering.
 */
function permissionRowsOfModules(
  modules: readonly Pick<ModuleManifest, 'id' | 'permissions' | 'ownerGrants'>[],
): PermissionRegistryEntry[] {
  const declaredBy = new Map<PermissionRegistryEntry['key'], { description: string; modules: Set<PermissionRegistryEntry['declaredBy'][number]> }>();
  for (const m of modules) {
    for (const p of m.permissions) {
      const seen = declaredBy.get(p.key);
      if (seen) seen.modules.add(m.id);
      else declaredBy.set(p.key, { description: p.description, modules: new Set([m.id]) });
    }
  }
  const reserved = reservedKeysOf(modules.map((manifest) => ({ manifest })));
  return [...declaredBy.entries()]
    .map(([key, v]) => ({
      key,
      description: v.description,
      declaredBy: [...v.modules].sort((a, b) => a.localeCompare(b)),
      ...(reserved.has(key) ? { holder: 'system' as const } : {}),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Build the complete registry from the declared surface, sorted for a stable permission digest. */
export function buildPermissionRegistry(input: PermissionsInput): PermissionRegistry {
  const cmp = (a: string, b: string) => a.localeCompare(b);
  const sortKeys = <T extends string>(keys: readonly T[]): T[] => [...keys].sort(cmp);

  const permissions = permissionRowsOfModules(input.modules.map((m) => m.manifest));
  const declaredKeys = new Set(permissions.map((p) => p.key));

  // #2430: a system-held role (K-55) says so in the registry, as a reserved key does below. A
  // person role carries no holder (`'person'` is the same as none), so no existing digest moves.
  const roles = [...input.roles]
    .sort((a, b) => cmp(a.key, b.key))
    .map((r) => {
      if (!r.source) throw new Error(`buildPermissionRegistry: role '${r.key}' has no source`);
      return { key: r.key, permissions: sortKeys(r.permissions), source: r.source, ...(r.holder === 'system' ? { holder: r.holder } : {}) };
    });

  const reserved = reservedKeysOf(input.modules);
  const entityGrants = [...(input.entityGrants ?? [])]
    .sort((a, b) => cmp(a.entityType, b.entityType))
    .map((g) => ({
      entityType: g.entityType,
      permissions: sortKeys(g.permissions),
      ...(g.bootstrap ? { bootstrap: true as const } : {}),
      ...(g.holder ? { holder: g.holder } : {}),
      ...(g.retired?.length ? { retired: sortKeys(g.retired) } : {}),
      ...(g.bind ? { bind: { permission: g.bind.permission } } : {}),
    }));
  const problems = [
    ...entityGrants.flatMap(retiredShapeProblems),
    ...entityGrants.flatMap((g) => bindShapeProblems(g, declaredKeys)),
    ...registryReservedKeyProblems({ permissions, roles, entityGrants }, reserved, ownerGrantSets(input.modules)),
  ];
  if (problems.length > 0) throw new Error(`buildPermissionRegistry: ${problems.join('; ')}`);

  // #1705: the edges. Keyed so two modules declaring the same flow collapse into one row
  // with both named. A flow is one fact however many modules state it. The version and
  // key are taken from the FIRST declaration; `registerModule` refuses a host where two
  // modules disagree about them, so a disagreement never reaches a push.
  const exportRows = new Map<string, PermissionRegistryExport>();
  const importRows = new Map<string, PermissionRegistryImport>();
  // `events?.` although the type says required: this runs over whatever a vertical's permissions
  // entry exports, which the CLI imports as plain JS, and a manifest with no event surface
  // declares no edge. It must not throw where it used to succeed.
  for (const m of input.modules) {
    for (const e of m.manifest.events?.exports ?? []) {
      const row = exportRows.get(e.type);
      if (row) row.declaredBy = [...new Set([...row.declaredBy, m.manifest.id])].sort(cmp);
      else exportRows.set(e.type, { ...e, declaredBy: [m.manifest.id] });
    }
    for (const c of m.manifest.events?.consumes ?? []) {
      if (c.from === undefined) continue;
      const key = `${c.from}\u0000${c.type}`;
      const row = importRows.get(key);
      if (row) row.declaredBy = [...new Set([...row.declaredBy, m.manifest.id])].sort(cmp);
      else importRows.set(key, { from: c.from, type: c.type, schemaVersion: c.schemaVersion, declaredBy: [m.manifest.id] });
    }
  }
  const exports = [...exportRows.values()].sort((a, b) => cmp(a.type, b.type));
  const imports = [...importRows.values()].sort((a, b) => cmp(a.from, b.from) || cmp(a.type, b.type));
  const connections = connectionRowsOf(input.modules, declaredKeys, reserved);
  // #3161: `lint:permissions`' refusals, in its words (`delegation-surface.ts`).
  const delegationProblems = delegationOffences(input.modules, declaredKeys, reserved).map((o) =>
    o.reason === 'undeclared'
      ? `${delegationOffenceLine(o)}: a key nothing here declares`
      : `${delegationOffenceLine(o)}: reserved to a system principal, which no person holds, so the delegation could never use it`,
  );
  if (delegationProblems.length > 0) throw new Error(`buildPermissionRegistry: ${delegationProblems.join('; ')}`);
  const delegations = delegationRowsOf(input.modules);
  const uses = widenedUsesOf(input.modules);
  const offers = offerRowsOf(input.modules);
  const offerProblems = offerKeyCountProblems(offers, delegations);
  if (offerProblems.length > 0) throw new Error(`buildPermissionRegistry: ${offerProblems.join('; ')}`);
  // #2996: every store key is one a module declares, as `definePermissions` holds at load.
  const storeProblems = storeOperationKeyOffences(input);
  if (storeProblems.length > 0) throw new Error(`buildPermissionRegistry: ${storeOperationKeyMessage(storeProblems)}`);
  const stores = [...(input.stores ?? [])]
    .sort((a, b) => cmp(a.binding, b.binding))
    .map((s) => ({
      binding: s.binding,
      operations: Object.entries(s.operations)
        .sort(([a], [b]) => cmp(a, b))
        .map(([operation, permission]) => ({ operation, permission: permissionKey.parse(permission) })),
    }));

  return {
    permissions,
    roles,
    entityGrants,
    ...(exports.length ? { exports } : {}),
    ...(imports.length ? { imports } : {}),
    ...(connections.length ? { connections } : {}),
    // Omitted when none, so a vertical that delegates nothing keeps the digest it had.
    ...(delegations.length ? { delegations } : {}),
    // D-89 Q3: omitted when no use is wider than the default, so such a vertical keeps its digest.
    ...(uses.length ? { uses } : {}),
    // Omitted when none, so a vertical that offers nothing keeps the digest it had.
    ...(offers.length ? { offers } : {}),
    // #2996: omitted when none, so a vertical with no scope store keeps the digest it had.
    ...(stores.length ? { stores } : {}),
    // #2993 part 4: omitted when the vertical declares no types, likewise.
    ...(input.scopeTypes !== undefined ? { scopeTypes: registryScopeTypesOf(input) } : {}),
  };
}

/**
 * #2993 part 4: a declared set of scope types as registry rows, resolved and sorted. Throws, as
 * `definePermissions` does, on a declaration that does not hold together.
 */
function registryScopeTypesOf(input: PermissionsInput): PermissionRegistryScopeType[] {
  return scopeTypesOf(input).map((t) => ({
    name: t.name,
    modules: [...t.modules],
    roles: [...t.roles],
    stores: [...(t.stores ?? [])],
    children: [...t.children],
    accepts: [...t.accepts],
    ...(t.ownerRole !== null ? { ownerRole: t.ownerRole } : {}),
  }));
}

/**
 * #2993 part 4: a push's declared scope types against the rest of what it carries, one sentence
 * each; `[]` when it declares none. Called by `substrat push` before it uploads and by the control
 * plane's push routes beside {@link pushedPermissionRegistry}, as {@link pushedOwnerGrantProblems} is.
 *
 * - The types hold together by the rules `definePermissions` applies at load
 *   ({@link scopeTypeOffences}), read against the modules the push carries and the registry's roles.
 * - The stores are checked per type against the scope stores the version declares
 *   (`runtimeNeeds.scopeStores`): a type names only a declared store, and every declared store is
 *   in some type, or no scope would have it. And the key each of a store's operations is called
 *   under (#2996, `registry.stores`) is one the modules of every type holding it declare.
 */
export function pushedScopeTypeProblems(manifest: {
  modules?: readonly DeployModuleDeclaration[];
  scopeStores?: readonly { binding: string }[];
  registry?: Pick<PermissionRegistry, 'roles' | 'scopeTypes' | 'stores'>;
}): string[] {
  const types = manifest.registry?.scopeTypes;
  if (types === undefined) return [];
  const problems: string[] = [];
  if (manifest.modules !== undefined) {
    problems.push(
      ...scopeTypeOffences({
        modules: manifest.modules.map((m) => ({ manifest: { id: m.id, permissions: m.permissions } })),
        roles: manifest.registry?.roles ?? [],
        scopeTypes: types,
      }),
    );
  } else {
    problems.push('the registry declares scope types, but the manifest carries no modules to check them against');
  }
  const declared = new Set((manifest.scopeStores ?? []).map((s) => s.binding));
  const typed = new Set<string>();
  for (const t of types) {
    for (const store of t.stores) {
      typed.add(store);
      if (!declared.has(store)) {
        problems.push(`scope type '${t.name}' names store '${store}', which runtimeNeeds.scopeStores does not declare`);
      }
    }
  }
  // #2996: a store's operations are called under keys (`registry.stores`), checked in the scope
  // that holds the store. So on each type, every such key is one its own modules declare: a key of
  // another type's module is a check no grant on that scope can satisfy.
  const keysOfModule = new Map((manifest.modules ?? []).map((m) => [m.id as string, m.permissions.map((p) => p.key as string)]));
  for (const t of types) {
    const keys = new Set(t.modules.flatMap((id) => keysOfModule.get(id) ?? []));
    for (const store of t.stores) {
      for (const op of manifest.registry?.stores?.find((r) => r.binding === store)?.operations ?? []) {
        if (!keys.has(op.permission)) {
          problems.push(
            `scope type '${t.name}' has store '${store}', whose operation '${op.operation}' is called under ${op.permission}, ` +
              'which no module of this type declares',
          );
        }
      }
    }
  }
  for (const store of [...declared].sort()) {
    if (!typed.has(store)) {
      problems.push(`scope store '${store}' is in no scope type, so no scope would have it. Name it in a type's stores, or drop it from runtimeNeeds.scopeStores`);
    }
  }
  return problems;
}

/**
 * #2993 part 4: the promote check, made per type. Refuses (`precondition_failed`) running
 * `incomingManifest` where scopes hold a type it does not declare (`held`, the directory's answer):
 * a scope's type is fixed for its life. No acknowledgement passes it, as none passes a stranded
 * binding. A manifest that declares no types has the one `home` type, so a vertical none of whose
 * scopes is typed (`held` empty) is never refused.
 */
export function assertScopeTypesKept(vertical: string, held: readonly string[], incomingManifest: string | null | undefined): void {
  if (held.length === 0) return;
  const dropped = scopeTypesDropped(held, scopeTypesOfManifestJson(incomingManifest));
  if (dropped.length > 0) throw substratError('precondition_failed', scopeTypesDroppedRefusal(vertical, dropped));
}

/**
 * #2993 part 4: the scope types a STORED manifest declares, as a host acts on them (a name, the
 * modules it runs, its roles, its child types and how it is reached, #2995), or `undefined` when it declares none, has no registry, or does
 * not parse. A module-less coordinator judges a provision of a vertical's scope against these.
 */
export function scopeTypesOfManifestJson(
  manifestJson: string | null | undefined,
): { name: string; modules: string[]; roles: string[]; children: string[]; accepts: ('direct' | 'parent' | 'app')[]; ownerRole?: string }[] | undefined {
  if (!manifestJson) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(manifestJson);
  } catch {
    return undefined;
  }
  const rows = (raw as { registry?: { scopeTypes?: unknown } } | null)?.registry?.scopeTypes;
  if (rows === undefined) return undefined;
  const parsed = z.array(permissionRegistryScopeType).safeParse(rows);
  if (!parsed.success) return undefined;
  return parsed.data.map((t) => ({
    name: t.name,
    modules: t.modules,
    roles: t.roles,
    children: t.children,
    accepts: t.accepts,
    ...(t.ownerRole !== undefined ? { ownerRole: t.ownerRole } : {}),
  }));
}

/** D-89 Q3: the modules' uses wider than the default, one row per contract, sorted. */
function widenedUsesOf(modules: readonly { manifest: Pick<ModuleManifest, 'uses'> }[]): PermissionRegistryUse[] {
  const rows = new Map<string, PermissionRegistryUse>();
  for (const m of modules) {
    for (const u of m.manifest.uses ?? []) {
      const prior = rows.get(u.contract);
      rows.set(u.contract, {
        contract: u.contract,
        as: prior?.as === 'person' || u.as === 'person' ? 'person' : 'app',
        personalData: prior?.personalData === true || u.personalData,
      });
    }
  }
  return [...rows.values()].filter((r) => r.as === 'person' || r.personalData).sort((a, b) => (a.contract < b.contract ? -1 : a.contract > b.contract ? 1 : 0));
}

/** What a delegation that names no channel admits (`channelsOf` in `delegations.ts`). */
const DEFAULT_DELEGATION_CHANNELS = ['mcp'];

/** A delegation's keys in a form two rows compare by: the list sorted, or {@link OWN_KEYS} as it is. */
const sortedKeys = (p: readonly string[] | typeof OWN_KEYS): readonly string[] | typeof OWN_KEYS => (p === OWN_KEYS ? OWN_KEYS : [...p].sort());

/**
 * #3161: the modules' delegations as registry rows, one per actor. Two modules naming one actor on
 * the same channels collapse into one row holding the union of their keys and naming both: each
 * consents to its own keys, and the union is exactly their sum. Two naming it on DIFFERENT channels
 * are refused. A grant carries one channel set for all its keys, so a merged row would hand one
 * module's keys to a channel only the other consented to: `peer`, which lets the actor act for
 * anyone signed in to it, reached by keys whose module asked for `mcp` alone. A union past
 * `MAX_DELEGATED_PERMISSIONS` is refused too, since no grant could carry it.
 *
 * The person's own keys (#3360) merge only with the same form: two modules declaring them for one
 * actor give one row of them. `own` beside a key list is refused, for the reason two channel sets
 * are: one module's `own` would hand the actor every other module's keys, which only that module's
 * list consented to.
 */
/**
 * D-89 (row 14 step 3-2): a contract's offer row past `MAX_DELEGATED_PERMISSIONS` keys. Its keys are the
 * ceiling of the delegation it implies for an install that uses it as the person (`offerDelegations`),
 * and no delegation carries more, so such a row would leave the host's every grant undelivered. Each
 * module's offer is bounded on its own; it is their union across modules that can pass the bound.
 */
function offerKeyCountProblems(
  rows: readonly Pick<PermissionRegistryOffer, 'contract' | 'permissions' | 'declaredBy'>[],
  delegations: readonly { readonly contract?: string | undefined }[],
): string[] {
  // As `offerDelegations` reads them: a contract a declared delegation names implies none, and two
  // rows for one contract (a pushed registry need not be one per contract) are one delegation.
  const named = new Set(delegations.flatMap((d) => (d.contract !== undefined ? [d.contract] : [])));
  const merged = new Map<string, { permissions: Set<string>; declaredBy: Set<string> }>();
  for (const r of rows) {
    if (named.has(r.contract)) continue;
    const m = merged.get(r.contract) ?? { permissions: new Set<string>(), declaredBy: new Set<string>() };
    for (const k of r.permissions) m.permissions.add(k);
    for (const id of r.declaredBy) m.declaredBy.add(id);
    merged.set(r.contract, m);
  }
  return [...merged.entries()]
    .filter(([, m]) => m.permissions.size > MAX_DELEGATED_PERMISSIONS)
    .map(([contract, m]) => `offers '${contract}': ${[...m.declaredBy].join(', ')} offer ${m.permissions.size} keys together, more than ${MAX_DELEGATED_PERMISSIONS}, the most the delegation it implies can carry`);
}

function offerRowsOf(modules: readonly { manifest: Pick<ModuleManifest, 'id' | 'offers'> }[]): PermissionRegistryOffer[] {
  const cmp = (a: string, b: string) => a.localeCompare(b);
  const rows = new Map<
    string,
    { operations: Set<string>; permissions: Set<string>; events: Set<string>; personal: Map<string, Set<string>>; declaredBy: Set<string> }
  >();
  // `?? []` although parsed manifests carry the field: the CLI imports a vertical's modules as plain JS.
  for (const m of modules) {
    for (const o of m.manifest.offers ?? []) {
      const row = rows.get(o.contract) ?? { operations: new Set(), permissions: new Set(), events: new Set(), personal: new Map(), declaredBy: new Set() };
      for (const op of o.operations) row.operations.add(op);
      for (const p of o.permissions) row.permissions.add(p);
      for (const type of o.events ?? []) row.events.add(type);
      for (const p of o.personal ?? []) {
        const fields = row.personal.get(p.operation) ?? new Set<string>();
        for (const f of p.fields) fields.add(f);
        row.personal.set(p.operation, fields);
      }
      row.declaredBy.add(m.manifest.id);
      rows.set(o.contract, row);
    }
  }
  return [...rows.entries()]
    .sort(([a], [b]) => cmp(a, b))
    .map(([contract, r]) => ({
      contract,
      operations: [...r.operations].sort(cmp),
      permissions: [...r.permissions].sort(cmp).map((p) => permissionKey.parse(p)),
      ...(r.events.size ? { events: [...r.events].sort(cmp) } : {}),
      ...(r.personal.size
        ? {
            personal: [...r.personal.entries()]
              .sort(([a], [b]) => cmp(a, b))
              .map(([operation, fields]) => ({ operation, fields: [...fields].sort(cmp) })),
          }
        : {}),
      declaredBy: [...r.declaredBy].sort(cmp).map((id) => moduleId.parse(id)),
    }));
}

function delegationRowsOf(modules: readonly { manifest: Pick<ModuleManifest, 'id' | 'delegations'> }[]): PermissionRegistryDelegation[] {
  const cmp = (a: string, b: string) => a.localeCompare(b);
  const rows = new Map<string, { own: boolean; permissions: Set<string>; channels: string[]; declaredBy: string[] }>();
  const problems: string[] = [];
  // D-89 (row 14): an app and a contract are two kinds of row, so the key says which. A slug holds no
  // `@` and a canonical contract name starts with one, so the two can never meet.
  const keyOf = (d: { actor?: string; contract?: string }) => d.actor ?? d.contract ?? '';
  // `?? []` although parsed manifests carry the field: the CLI imports a vertical's modules as plain JS.
  for (const m of modules) {
    for (const d of m.manifest.delegations ?? []) {
      const channels = [...(d.channels ?? DEFAULT_DELEGATION_CHANNELS)].sort(cmp);
      const own = d.permissions === OWN_KEYS;
      const key = keyOf(d);
      const row = rows.get(key);
      if (!row) {
        rows.set(key, { own, permissions: new Set(own ? [] : d.permissions), channels, declaredBy: [m.manifest.id] });
      } else if (row.own !== own) {
        problems.push(
          `delegations '${key}' (${m.manifest.id}): declares ${own ? "the person's own keys" : 'a key list'} where ${row.declaredBy.join(', ')} ` +
            `declares ${row.own ? "the person's own keys" : 'a key list'}; one actor has one form, so declare the same form in both`,
        );
      } else if (row.channels.join() !== channels.join()) {
        problems.push(
          `delegations '${key}' (${m.manifest.id}): declares channels ${channels.join(', ')} where ${row.declaredBy.join(', ')} ` +
            `declares ${row.channels.join(', ')}; one actor has one set of channels, so declare the same channels in both`,
        );
      } else {
        if (!own) for (const p of d.permissions) row.permissions.add(p);
        row.declaredBy.push(m.manifest.id);
      }
    }
  }
  for (const [actor, row] of rows) {
    if (row.permissions.size > MAX_DELEGATED_PERMISSIONS) {
      problems.push(`delegations '${actor}': ${row.declaredBy.join(', ')} delegate ${row.permissions.size} keys together, more than ${MAX_DELEGATED_PERMISSIONS}`);
    }
  }
  if (problems.length > 0) throw new Error(`buildPermissionRegistry: ${problems.join('; ')}`);
  return [...rows.entries()]
    .sort(([a], [b]) => cmp(a, b))
    .map(([key, row]) => ({
      ...(key.startsWith('@') ? { contract: key } : { actor: key as NonNullable<PermissionRegistryDelegation['actor']> }),
      permissions: row.own ? OWN_KEYS : ([...row.permissions].sort(cmp) as PermissionRegistryDelegation['permissions']),
      ...(row.channels.join() === DEFAULT_DELEGATION_CHANNELS.join() ? {} : { channels: row.channels as PermissionRegistryDelegation['channels'] }),
      declaredBy: [...new Set(row.declaredBy)].sort(cmp) as PermissionRegistryDelegation['declaredBy'],
    }));
}

/**
 * #2316: the modules' connection landings as registry rows, one per provider. Two modules stating
 * the same landing collapse into one row naming both; two stating DIFFERENT landings for one
 * provider are refused, since a connection binds one operation per scope and the platform would
 * otherwise pick one. Refused as well: a key no module declares (the grant could never be
 * checked) and a key reserved to a system principal (a connection acts for whoever holds the
 * provider's token, #2430).
 */
function connectionRowsOf(
  modules: PermissionsInput['modules'],
  declared: ReadonlySet<string>,
  reserved: ReadonlyMap<string, ReservedKey>,
): PermissionRegistryConnection[] {
  const rows = new Map<string, PermissionRegistryConnection>();
  const problems: string[] = [];
  const same = (a: Omit<PermissionRegistryConnection, 'declaredBy'>, b: Omit<PermissionRegistryConnection, 'declaredBy'>) =>
    a.operation === b.operation && a.permission === b.permission && a.bind === b.bind &&
    JSON.stringify(a.options ?? {}) === JSON.stringify(b.options ?? {});
  // `?? []` although parsed manifests carry the field: the CLI imports a vertical's modules as plain JS.
  for (const m of modules) {
    for (const d of m.manifest.connections ?? []) {
      // Built field by field, in the order rows always had; the default `bind` is dropped, so a
      // landing that writes `every-install` out builds the row it always did.
      const l: Omit<PermissionRegistryConnection, 'declaredBy'> = {
        provider: d.provider,
        operation: d.operation,
        permission: d.permission,
        ...(d.options ? { options: d.options } : {}),
        ...(d.bind === 'on-request' ? { bind: d.bind } : {}),
      };
      const where = `connections '${l.provider}' (${m.manifest.id})`;
      if (!declared.has(l.permission)) problems.push(`${where}: lands holding ${l.permission}, which no module declares`);
      if (reserved.has(l.permission)) problems.push(`${where}: lands holding ${l.permission}, which is reserved to a system principal`);
      const row = rows.get(l.provider);
      if (!row) {
        rows.set(l.provider, { ...l, declaredBy: [m.manifest.id] });
      } else if (same(row, l)) {
        row.declaredBy = [...new Set([...row.declaredBy, m.manifest.id])].sort((a, b) => a.localeCompare(b));
      } else {
        const mixedFortnox = l.provider === 'fortnox' &&
          (row.options?.kind ?? 'ledger') !== (l.options?.kind ?? 'ledger');
        problems.push(mixedFortnox
          ? `${where}: one Fortnox landing kind per scope; use a separate scope for the other kind`
          : `${where}: declares a different landing for '${l.provider}' than ${row.declaredBy.join(', ')}`);
      }
    }
  }
  if (problems.length > 0) throw new Error(`buildPermissionRegistry: ${problems.join('; ')}`);
  return [...rows.values()].sort((a, b) => a.provider.localeCompare(b.provider));
}

/**
 * One static file in the shipped manifest (#340). The trio Cloudflare's asset store keys
 * on — content-addressed `hash`, `size` — plus the `contentType` the platform attaches at
 * upload and the runtime serves back.
 *
 * `hash` is the platform's DEDUP KEY, and the reason it is re-derived at the trust boundary
 * rather than trusted: the asset store dedups by hash across the whole dispatch namespace,
 * so bytes accepted under a hash they do not have would let one push decide what a DIFFERENT
 * vertical's identical-hash asset serves. The bytes themselves are inert and public; the
 * *key* is not. The control plane recomputes every hash from the uploaded bytes and refuses
 * a mismatch (self-serve-deploy.md §4.1).
 *
 * The recipe is Cloudflare's, and must stay byte-identical on both ends or nothing dedups:
 * `sha256(base64(content) + extension)`, first 32 hex chars ({@link assetHash}).
 */
export const assetEntry = z.object({
  /** Served path, always leading-slash, `/`-separated (e.g. `/assets/app-4f2.js`). */
  path: z.string().regex(/^\/(?!\/)[^\s]*$/),
  /** `sha256(base64(content) + extension)`, first 32 hex — Cloudflare's manifest key. */
  hash: z.string().regex(/^[0-9a-f]{32}$/),
  size: z.number().int().nonnegative(),
  /** The MIME type the runtime serves this file as (attached at upload time). */
  contentType: z.string().min(1),
});
export type AssetEntry = z.infer<typeof assetEntry>;

/**
 * The multipart part-name prefix static files ride under in a push (#340) —
 * `asset:/index.html`. Here, with the manifest schema, for the reason this file exists:
 * both ends must speak the same shape. The prefix is what separates the two kinds of part
 * in one body — anything unprefixed is a worker module — so an asset called `worker.js`
 * can never be uploaded as code, and a served path is never constrained to be a legal
 * module name.
 */
export const ASSET_PART_PREFIX = 'asset:';

// Web-standard globals, present in Node ≥ 18, Workers and browsers alike. Declared locally
// rather than pulled in through DOM lib types — the same rule the kernel's secret-box follows:
// `contracts` depends on no platform's type surface.
declare const btoa: (input: string) => string;
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const crypto: {
  subtle: { digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> };
};

/** Bytes → base64, web-standard only (`btoa` over a binary string, chunked so a large file
 *  does not blow the argument limit of `String.fromCharCode`). No `Buffer`: this runs in the
 *  CLI (node), in the control plane (workerd), and in the browser. */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/**
 * The content-address of one static file — **Cloudflare's recipe, not ours**:
 * `sha256(base64(content) + extension)` (extension without the dot), first 32 hex chars.
 * It is reproduced here rather than imported because both ends must compute it identically:
 * the CLI to build the manifest it ships, the control plane to VERIFY that manifest against
 * the bytes before either reaches the asset store (see {@link assetEntry}). A divergence
 * would not merely fail — it would silently defeat dedup, or store bytes under a key that
 * is not theirs.
 *
 * Web Crypto (`globalThis.crypto.subtle`), so the one implementation runs unchanged in node,
 * workerd, and the browser.
 */
export async function assetHash(content: Uint8Array, path: string): Promise<string> {
  const base = path.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  const extension = dot > 0 ? base.slice(dot + 1) : '';
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(toBase64(content) + extension),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

/**
 * The static-file half of a push (#340): the routing config, plus the full file manifest.
 *
 * The manifest is retained (it rides `manifest_json` like the rest of the deploy manifest)
 * for a load-bearing reason: a promote re-uploads a version onto the STABLE serving script
 * from its archive (#286), and an asset upload session is driven by the manifest, not by
 * bytes — content already in the namespace's asset store is skipped, so the retained
 * manifest is what lets a promote re-attach the same assets without the builder re-pushing.
 * It is also what the dashboard renders as the per-version asset list.
 */
export const deployAssets = assetRouting.extend({
  files: z.array(assetEntry),
});
export type DeployAssets = z.infer<typeof deployAssets>;

/**
 * The most output fields one operation contributes to the field-coverage surface — the
 * declared half (#1321) and the observed walk (#1331) both cap here, so they count the
 * same fields.
 */
export const DECLARED_OUTPUT_FIELDS_MAX = 200;

/** The JSON part a `substrat push` sends alongside the module files. */
/**
 * One operation's DECLARED output fields (#1321) — the operation id as OpenAPI
 * knows it, and the property names of the response body. An operation whose
 * response declares no properties (a 204, a bare scalar) contributes nothing and
 * is omitted rather than carried as an empty list, so absence means "declares no
 * fields" everywhere in the surface.
 */
export const declaredOperationOutput = z.object({
  operationId: z.string().min(1),
  fields: z.array(z.string().min(1)).min(1).max(DECLARED_OUTPUT_FIELDS_MAX),
});
export type DeclaredOperationOutput = z.infer<typeof declaredOperationOutput>;

/**
 * One event type a module declares, and which side of the seam it sits on
 * (#1234). `emits` and `consumes` are kept apart because the findings differ: an
 * unemitted type may be a dead code path, while an unconsumed one is a consumer
 * that never runs — and the star topology means the two are declared by
 * different modules that never import each other.
 */
export const declaredEventSurface = z.object({
  moduleId,
  /**
   * The canonical `eventType` grammar, not a looser `min(1)`. A deploy manifest is
   * REPARSED at the control-plane trust boundary, where the pusher is whoever holds a
   * token rather than necessarily this CLI, so a weaker grammar here is a name a module
   * manifest could never carry being persisted and then reported as a finding about an
   * event that cannot exist.
   */
  type: eventType,
  direction: z.enum(['emits', 'consumes']),
});
export type DeclaredEventSurface = z.infer<typeof declaredEventSurface>;

/** The most `importDelivery` rows a manifest carries: one per declared import, which `declaredEvents` caps the same. */
export const IMPORT_DELIVERY_MAX = 500;

/**
 * One import's declared receiver policy (K-74), as a pushed manifest carries it: the
 * `events.consumes[].delivery` of an entry with `from`, keyed by that edge. Only an import that
 * declares a policy has a row; every other import, and every import of a version pushed before
 * the field, is delivered under the platform's policy.
 *
 * Carried OUTSIDE the permission registry on purpose. `registry.imports` names the same edge and
 * is hashed into `digests.permission`, so a policy there would make a change of retries ask for a
 * permission acknowledgement at promote. A retry policy grants nothing.
 */
export const manifestImportDelivery = z
  .object({ from: verticalSlug, type: eventType, delivery: receiverDelivery })
  .strict();
export type ManifestImportDelivery = z.infer<typeof manifestImportDelivery>;

/** How many SQL migrations a manifest carries at most (#1677). */
export const DECLARED_MIGRATIONS_MAX = 2000;
/** How many bytes of SQL (UTF-8, summed over every migration) a manifest carries at most. */
export const DECLARED_MIGRATIONS_SQL_BYTES_MAX = 512 * 1024;
/**
 * How large a serialized deploy manifest may be for `substrat push` to send its migrations.
 *
 * The control plane stores the whole manifest as one row in a Durable Object, and a DO's
 * SQLite refuses a string or row over 2 MB. Node's SQLite allows about a gigabyte, so no
 * node suite sees the limit (the #1655 class). The SQL grows when JSON-escaped, so the SQL
 * cap alone does not bound the row: the push measures the manifest it is about to send and
 * leaves `migrations` off when the whole would pass this, well under the DO's limit.
 *
 * Since #1764 a control plane stores the manifest WITHOUT its migrations and each migration
 * as its own row, which the 512 KiB SQL cap bounds. The push keeps this bound anyway: a
 * control plane from before #1764 still stores the manifest whole.
 */
export const DEPLOY_MANIFEST_BYTES_SAFE = 1.5 * 1024 * 1024;

/**
 * A version's three artifacts of record as text (#3539, K-65) — see `deployManifest.artifacts`.
 * Every key is required, so a recorded set says for each file whether the vertical has one (`null`:
 * no such file); the whole object being absent says the version recorded none.
 */
export const releaseArtifacts = z.object({
  model: z.string().nullable(),
  openapi: z.string().nullable(),
  permissions: z.string().nullable(),
});
export type ReleaseArtifacts = z.infer<typeof releaseArtifacts>;

/** How many `moves` or `discards` entries one migration carries at most (#2322). */
export const MIGRATION_DECLARATIONS_MAX = 64;
/** How long a declared `table` or `table.column` is at most. */
export const MIGRATION_DECLARATION_TARGET_MAX = 200;
/** How long a discard's reason is at most, in characters. */
export const MIGRATION_DISCARD_REASON_MAX = 2000;


/** A `moves` or `discards` record: bounded, keyed by `table` or `table.column`, and never empty. */
function migrationDeclarations(value: z.ZodType<string>) {
  return z
    .unknown()
    // Checked on the raw object, before `z.record`: zod drops a `__proto__` key (JSON.parse makes
    // it an own key) without failing, so the review would show one declaration fewer than the
    // pusher hashed. Refused here on every parse — the push boundary, the CLI before it sends, and
    // the store reading a row back — and by the kernel's fence, so the author hears it at lint
    // time. Only `__proto__` is lost: `constructor` and `prototype` are ordinary own keys, and
    // legal table names, and every reader walks a declaration by its own entries.
    .refine((v) => typeof v !== 'object' || v === null || !Object.hasOwn(v, '__proto__'), {
      message: 'a declaration cannot name __proto__',
    })
    .pipe(z.record(z.string().min(1).max(MIGRATION_DECLARATION_TARGET_MAX), value))
    .refine((r) => Object.keys(r).length > 0, { message: 'an empty declaration is left off' })
    .refine((r) => Object.keys(r).length <= MIGRATION_DECLARATIONS_MAX, {
      message: `at most ${MIGRATION_DECLARATIONS_MAX} entries`,
    });
}

/**
 * One SQL migration a module ships (#1677): the `(module, version)` pair the kernel journals
 * it under, and its SQL verbatim. Carried so a promote can show WHICH migrations it would run
 * and what they do, rather than only that a digest moved.
 */
export const declaredMigration = z.object({
  moduleId,
  /**
   * The module's `SqlMigration.version`, e.g. `0001-init`. Unique per module. Any text the kernel
   * journals, as the kernel and the data-loss fence accept it: a version is metadata, which must
   * never fail a push, and a stored manifest must stay readable. A review never prints it raw —
   * every surface shows it on one line through `reviewLine` or a quote (#2322).
   */
  version: z.string().min(1).max(200),
  sql: z.string(),
  /**
   * The migration's declared data losses (#2322), exactly as `SqlMigration.moves` and
   * `SqlMigration.discards` spell them (#115): `moves` is `{ source: target }`, `discards` is
   * `{ target: reason }`. Not part of the SQL, so not part of the scope journal's digest
   * (#2066), but part of `digests.migration`, and shown by the promote review beside the SQL.
   * ABSENT means the migration declares none (or was pushed before the field); never empty.
   */
  moves: migrationDeclarations(z.string().min(1).max(MIGRATION_DECLARATION_TARGET_MAX)).optional(),
  discards: migrationDeclarations(
    z
      .string()
      .max(MIGRATION_DISCARD_REASON_MAX)
      // The kernel fence refuses a discard with no reason at apply, by this same rule; the trust
      // boundary refuses it too. Blank counts invisible characters as nothing (`blankReason`).
      .refine((why) => !blankReason(why), { message: 'a discard gives a reason a reviewer can read' }),
  ).optional(),
});
export type DeclaredMigration = z.infer<typeof declaredMigration>;
/** A migration's `moves` and `discards` alone (#2322): what a push carries and a store keeps beside the SQL. */
export const declaredMigrationDeclarations = declaredMigration.pick({ moves: true, discards: true });

const utf8 = new TextEncoder();

/** The UTF-8 size of one string. */
export function utf8Length(text: string): number {
  return utf8.encode(text).length;
}

/** The UTF-8 size of one migration's declarations: every target, source and reason. */
export function declarationBytes(m: { moves?: Readonly<Record<string, string>>; discards?: Readonly<Record<string, string>> }): number {
  let n = 0;
  for (const record of [m.moves, m.discards]) {
    for (const [k, v] of Object.entries(record ?? {})) n += utf8Length(k) + utf8Length(v);
  }
  return n;
}

/**
 * The UTF-8 size of every migration's SQL and declarations, summed — what the byte cap is
 * measured in. The declarations count because they are stored and read beside the SQL.
 */
export function sqlBytes(migrations: readonly { sql: string; moves?: Readonly<Record<string, string>>; discards?: Readonly<Record<string, string>> }[]): number {
  return migrations.reduce((n, m) => n + utf8Length(m.sql) + declarationBytes(m), 0);
}

/** Deterministic JSON: object keys sorted recursively, array order preserved. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', utf8.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * `digests.migration` (#1949, #2339): what the promotion gate compares. It covers the store
 * classes and every SQL migration the host would apply: each migration's module, version, the
 * SHA-256 of its SQL and, only when it declares any, its `moves` and `discards` (#2322), so a
 * declaration-free entry hashes as it did before them. `unresolvedIndexes` is the CLI's alone:
 * the searchables, lists and (when declared) entityStates a module declares when the vertical's
 * kernel cannot derive their SQL, a push whose manifest then carries no migrations.
 *
 * One function on both ends: `substrat push` computes it, and the control plane re-derives it
 * from the migrations the push declares in its manifest, which it stores and the promote review
 * shows, and refuses a push whose digest disagrees. The digest a promote compares and the
 * migrations it shows are then always the same set.
 */
export async function migrationDigestOf(input: {
  doClasses: readonly string[];
  migrations: readonly {
    moduleId: string;
    version: string;
    sql: string;
    moves?: Readonly<Record<string, string>>;
    discards?: Readonly<Record<string, string>>;
  }[];
  unresolvedIndexes?: readonly unknown[];
}): Promise<string> {
  const sql = await Promise.all(
    input.migrations.map(async ({ moduleId, version, sql, moves, discards }) => ({
      moduleId,
      version,
      sqlHash: await sha256Hex(sql),
      ...(moves ? { moves } : {}),
      ...(discards ? { discards } : {}),
    })),
  );
  const framed = stableJson({
    doClasses: input.doClasses,
    sql,
    ...(input.unresolvedIndexes ? { unresolvedIndexes: input.unresolvedIndexes } : {}),
  });
  return (await sha256Hex(framed)).slice(0, 32);
}

/**
 * `digests.permission` (D-39): what the promotion gate compares to say "permissions changed". A
 * content hash of the registry, so it moves iff a key, description, role or grant shape moves.
 *
 * One function on both ends: `substrat push` computes it, and the control plane computes it again
 * from the registry the push carries and stores that one. Give it the registry AS SENT, not as a
 * schema parsed it: a parse drops a field this build does not know and fills in a default, and the
 * digest would then differ from the one an unchanged app stored before. Hashed as JSON carries it,
 * so a member set to `undefined` counts as absent on both ends.
 */
export async function permissionDigestOf(registry: unknown): Promise<string> {
  return (await sha256Hex(stableJson(JSON.parse(JSON.stringify(registry))))).slice(0, 32);
}

/**
 * The stored migration digest of a version whose migrations the control plane does not hold
 * (#2339): pushed before manifests carried them, over the caps a manifest carries, or with no
 * manifest at all. Nothing can re-derive its digest, and the gate never trusts the pushed one,
 * so it is stored as a value that equals no other version's: a promote to or over it always asks
 * for the migration acknowledgement, and the review shows its SQL as not available. Not hex, so
 * it can never collide with a derived digest.
 */
export function unheldMigrationDigest(versionId: string): string {
  return `${UNHELD_MIGRATION_DIGEST_PREFIX}${versionId}`;
}
export const UNHELD_MIGRATION_DIGEST_PREFIX = 'unheld:';

/** Explicitly published application documentation, bounded in UTF-8 bytes for storage. */
export const CONCEPT_BYTES_MAX = 64 * 1024;
export const publishedConcept = z.string().trim().min(1).refine(
  (text) => new TextEncoder().encode(text).byteLength <= CONCEPT_BYTES_MAX,
  `published concept must be at most ${CONCEPT_BYTES_MAX} UTF-8 bytes`,
);

export const deployManifest = z.object({
  /** Platform-emitted provenance for a release built from persisted source (D-66). */
  build: z.object({
    id: z.string().min(1),
    projectId: z.string().min(1),
    revision: z.string().regex(/^[0-9a-f]{40}$/),
    toolchain: z.string().min(1),
  }).optional(),
  version: z.string().min(1),
  /** Display name for a first-time register; defaults to the slug. */
  name: z.string().min(1).optional(),
  /** Filename of the main module among the uploaded parts. */
  entry: z.string().min(1),
  compatibilityDate: z.string().min(1),
  compatibilityFlags: z.array(z.string().min(1)).default([]),
  doClasses: z.array(z.string().min(1)).default([]),
  bindings: z.array(declaredBinding).default([]),
  /** Per-tenant relational stores the platform provisions per tenant (#301) — carried so
   *  admission surfaces them and the tenant lifecycle knows what to mint. NOT `bindings`:
   *  there is no static binding for a per-tenant store, so it never rides the sandbox
   *  allowlist; the platform mints one database per tenant and injects the id. */
  tenantStores: z.array(tenantStoreNeed).default([]),
  /** Per-tenant blob stores (#473) — same carry-for-provisioning rule as `tenantStores`:
   *  never a static binding; the platform mints one bucket per tenant and injects it. */
  blobStores: z.array(blobStoreNeed).default([]),
  /** Platform-run objects, one per scope (#2207). Never a binding on the vertical's upload
   *  (L1): the vertical reaches one only through the platform's hop. An unregistered driver is
   *  refused. */
  scopeStores: z.array(scopeStoreNeed).default([]),
  /** The vertical's static files (#340): routing config + the full path/hash/size/type
   *  manifest. Never a binding — native assets are a top-level upload path, so they do not
   *  ride the §4 allowlist. Optional ⇒ a vertical that ships none is unaffected. */
  assets: deployAssets.optional(),
  /** The vertical's declared env-spec (from its package.json `substrat.envSpec`), stored on
   *  the registry so a host/console renders a config form for it. Optional + validated here. */
  envSpec: z.array(envVarSpec).optional(),
  /** Registry-driven install (marketplace-publish.md §3), from package.json `substrat.*` —
   *  carried so the dashboard installs without a hardcoded catalog entry. Validated here. */
  ownerGrants: z.array(permissionKey).optional(),
  /** Loaded module declarations for checking the registry's key rows at publish. Optional for
   * older CLIs; a present empty list asserts that no module declares a key. */
  modules: z.array(deployModuleDeclaration).optional(),
  entitlements: z.array(z.string()).optional(),
  provides: z.array(capability).optional(),
  requires: z.array(capability).optional(),
  /** DECLARED provisioner intent (#455): the target verticals this manager provisions
   *  tenants of (package.json `substrat.provisions`). A request, never a grant — the
   *  tenant-provisioner capability stays a staff-flipped registry flag; this feeds the
   *  console's requested/granted review surface and bounds `provision-tenant` targets. */
  provisions: z.array(verticalSlug).optional(),
  /** The vertical's DECLARED outbound surface (#303, D-46): the third-party hosts its
   *  worker `fetch()`es directly. Versioned with the code (each version's manifest carries
   *  its own list, lifted onto the version record), so widening it is visible at the admit
   *  checkpoint — a policy change ships only by shipping a version. The dispatch
   *  egress worker enforces it per subrequest: platform hosts always loop back through the
   *  router (K-27), declared hosts pass, anything else is refused with a pointer here.
   *  `[]` = no direct third-party egress (the right answer for most verticals — connectors
   *  and the email relay are platform-side and need no declaration). ABSENT = pushed by a
   *  pre-#303 CLI: unenforced (metered only) until the next push, which always carries it. */
  outbound: z.array(outboundHost).max(32).optional(),
  /** A public read (D-86): the worker may also `GET` or `HEAD`, with no body and no credential, any
   *  public host the list above does not name, up to `maxBytes` per response. From package.json
   *  `substrat.publicRead` (`true`, or `{ maxBytes }`), normalised by the CLI. Versioned with the code
   *  like `outbound`, and carried to the egress worker on the dispatch's outbound policy. ABSENT = no
   *  public read: a host the list does not name is refused. */
  publicRead: z.object({ maxBytes: z.number().int().min(1).max(PUBLIC_READ_MAX_BYTES_CEILING) }).strict().optional(),
  /** The vertical's DECLARED outgoing PEER calls (#1706): the other verticals of the same
   *  tenant whose operations this one invokes. Versioned with the code exactly as `outbound`
   *  is, and enforced by the platform on both legs — the router refuses a synchronous call to
   *  a vertical this list does not name, and the drain refuses an asynchronous one. It is the
   *  caller's half; what the TARGET allows is its own manifest's `peers`, which is where the
   *  permissions live and where the permission diff reviews them. `[]` = this vertical calls
   *  no sibling. ABSENT = a version pushed before #1706: unenforced until the next push. */
  calls: z.array(verticalSlug).max(PEER_CALLS_MAX).optional(),
  /** Where this vertical's people come from, when it takes them from another app of the tenant
   *  (K-63) — package.json `substrat.people`: the master it asks, which `calls` must name, and
   *  how long it keeps an answer, never above `PEOPLE_TTL_SECONDS` (300). A push declaring more
   *  is refused here, in the CLI before upload and at the control plane alike. A push that
   *  declares none OMITS the field, as `connectors` does. ABSENT = not a dependent, or a
   *  pre-K-63 CLI. */
  people: peopleDeclaration.optional(),
  /** The app's ONE DEPENDENCY declaration (target §3, first slice), package.json
   *  `substrat.dependencies` as written: one entry per other app it depends on. The CLI folds each
   *  entry into `calls` and `people` before upload, which are what run;
   *  this records the declaration with the version. Held to those fields by
   *  {@link pushedDependencyProblems}, which the push routes call beside the parse. A push that
   *  declares none OMITS the field. ABSENT = none declared, or a CLI from before it. */
  dependencies: appDependencies.optional(),
  /** The vertical's DECLARED connectors (docs/architecture/vertical-connectors.md §5.1): the
   *  static half of its `defineConnectors` entry — the credential form, the connection's standing
   *  grants, the routed event types and which hooks it supplies. The platform resolves a
   *  vertical-defined provider from the RUNNING version's stored manifest, so it is versioned
   *  with the code. A push that declares none OMITS the field rather than sending `[]`, so a
   *  vertical without connectors pushes exactly the manifest it did before the field existed.
   *  ABSENT = a pre-feature CLI, or no connectors. Its grants are judged against `registry` by
   *  {@link pushedConnectorProblems}, which the push routes call beside the parse. */
  connectors: verticalConnectorDeclarations.optional(),
  /** The issuer scopes the vertical DECLARES it needs (#3134) — package.json
   *  `substrat.issuerScopes`: scopes of the machine-facing APIs its team auth-server serves
   *  (`read:users`, `users:provision`). The platform registers one machine client for the app at
   *  the issuer it signs in with, holding the declared scopes that issuer's operator allows; a
   *  declared scope outside the operator's ceiling is reported, never granted and never dropped
   *  in silence. Versioned with the code, so a changed declaration ships as a version. A push
   *  that declares none OMITS the field, as `connectors` does, so a vertical without it pushes
   *  exactly the manifest it did before. ABSENT = no machine client asked for. */
  issuerScopes: issuerScopes.optional(),
  /** DECLARED email-sender intent (#303): this vertical wants to send transactional mail
   *  (password-reset, verification, invites) — package.json `substrat.sendsEmail`. Outbound
   *  is a platform concern (deploy.ts §4 keeps `send_email` OUT of the sandbox allowlist and
   *  WfP dispatch scripts cannot bind it anyway), so a vertical NEVER sends directly: it POSTs
   *  to the control plane's `/internal/email/send` relay, which sends on its behalf ONLY when
   *  the staff-flipped `emailSender` grant is set. A request, never a grant — refreshed on
   *  every re-push, feeds the console's requested/granted review surface. */
  sendsEmail: z.boolean().optional(),
  /** Where this vertical's scope lifecycle is held (package.json `substrat.lifecycle`) —
   *  `lifecycleHold` says what the one value means. */
  lifecycle: lifecycleHold.optional(),
  /** DECLARED model-runtime intent (#1054): this vertical answers with a language model and
   *  wants the platform's model runtime bound as `env.AI` — package.json
   *  `substrat.usesModels`. Versioned with the code, like `outbound` and for the same
   *  reason: the binding is a CAPABILITY on the platform's own AI account, so widening who
   *  holds it must ship as a version and be visible at the admit checkpoint rather than
   *  being granted to every script by default. A vertical that does not declare it gets no
   *  binding at all and falls back to whatever credential its own env carries (usually
   *  none, which is the extractive path).
   *
   *  Least privilege, not a sandbox: a vertical that declares it can call `env.AI.run()`
   *  outside the metered path. That is the honest bound, and #1073 removes it by running
   *  inference platform-side. */
  usesModels: z.boolean().optional(),
  /** The surfaces the vertical serves (package.json `substrat.surfaces`, K-26 multi-surface) —
   *  labels only, carried to the registry for the hostname-binding picker. Metadata, not code. */
  surfaces: z.array(declaredSurface).optional(),
  /** The vertical's emitted entity model (#1214): the checked-in `model.json` — entities,
   *  their field schemas, parent edges, and declared lifecycles (#844) — carried so the
   *  dashboard can render the DEPLOYED version's model, the way `registry` already carries
   *  the permission surface. Metadata, not code, and not in any digest: it describes what
   *  the migrations built, it does not build anything. Optional twice over — a vertical
   *  with no `model.json` beside its package.json pushes without one, and versions pushed
   *  by a pre-#1214 CLI stay readable. */
  model: emittedModel.optional(),
  /**
   * The three artifacts of record, verbatim (#3539, K-65): the `model.json`, `openapi.json` and
   * `PERMISSIONS.md` beside the vertical's package.json, each `null` when the vertical has no such
   * file. A promote of a LISTED app is ranked by the classifier `substrat changeset` writes with
   * (`@substrat-run/model-view/bump`), which reads these three texts and nothing else, so the
   * platform holds the texts rather than a parse of them: `model` above is the Zod-parsed model, and
   * a key the parser does not know would be dropped from it where the classifier ranks it major.
   *
   * Absent is its own fact: a version pushed before the field, or one whose manifest could not carry
   * them under {@link DEPLOY_MANIFEST_BYTES_SAFE}. The control plane keeps them only for a listed
   * vertical, the one whose promote is ranked, so a private app's versions do not grow the directory.
   * Metadata, not code, and in no digest.
   */
  artifacts: releaseArtifacts.optional(),
  /** Owner-opted-in documentation for readers of this application, snapshotted per release.
   * Never discovered automatically: the CLI publishes only `substrat.concept`'s file. */
  concept: publishedConcept.optional(),
  /**
   * What each operation DECLARES it returns (#1321), derived from the emitted
   * `openapi.json`: the operation id and the field names of its 200/201 response
   * schema (a paged read contributes its ENTRY's fields, not the envelope's).
   *
   * Carried for the same reason as `model` and `schedules`: the fact exists only
   * inside the vertical's bundle — `openapi.json` is built by each vertical and
   * never sent — and the dashboard cannot otherwise answer "is this declared field
   * named by anything at all". Metadata, not code, and in no digest.
   *
   * Deliberately field NAMES, not schemas: the question is reachability, and
   * carrying the shapes again would duplicate `model` at several times the size.
   */
  outputSurface: z.array(declaredOperationOutput).max(500).optional(),
  /**
   * What each module DECLARES it emits and consumes (#1234), flattened across
   * modules with the owning module beside each type.
   *
   * Carried for the reason `schedules` and `freshness` are: the fact lives only in
   * a module manifest inside the bundle, and the platform has no other way to ask
   * "what is this app supposed to produce" — which is the declared half of every
   * declared-vs-observed finding. A consumer that has not fired in thirty days is
   * only a finding if something knew it was supposed to.
   *
   * Metadata, in no digest, and optional twice over: a vertical whose modules
   * declare no events pushes without it, and a version pushed by an earlier CLI
   * stays readable.
   */
  declaredEvents: z.array(declaredEventSurface).max(500).optional(),
  /**
   * The receiver policies the vertical's imports declare (K-74), one row per (from, type): what
   * the platform's answer to "which apps subscribe" hands a sending broker beside each subscribing
   * app. Metadata, in no digest (see `manifestImportDelivery`). Absent and empty say the same thing,
   * every import under the platform's policy, so a version pushed before the field reads exactly
   * as one that declares none. One edge appears at most once.
   */
  importDelivery: z
    .array(manifestImportDelivery)
    .max(IMPORT_DELIVERY_MAX)
    .refine((rows) => new Set(rows.map((r) => `${r.from}\u0000${r.type}`)).size === rows.length, {
      message: 'one importDelivery row per (from, type)',
    })
    .optional(),
  /**
   * True when the surface above was CUT at its cap, so it is a sample rather than the
   * whole declaration (#1234).
   *
   * Absent means complete, which is the ordinary case and keeps the field off almost
   * every manifest. It matters because the reader's own sentence is a completeness
   * claim: "N of M declared types checked" is a different statement from "N of the M we
   * could carry". Without this a truncated push reads as an exhaustive check, and the
   * one thing a findings view may never do is claim to have looked at something it did
   * not.
   *
   * Distinct from an EMPTY surface, which is `[]` and says the modules declare no
   * events — a fact, and not the same as a version pushed before the field existed
   * (the field absent entirely).
   */
  declaredEventsTruncated: z.boolean().optional(),
  /** The vertical's declared schedules (#1232), flattened across modules with each
   *  spec's owning module beside it — carried so the dashboard can render the DEPLOYED
   *  version's schedule health (next due needs `everyMinutes`, and the manifest is the
   *  only place it exists off the runtime). Metadata, not code, and not in any digest,
   *  exactly as `model` above; optional twice over for the same two reasons. */
  schedules: z.array(scheduleSpec.extend({ moduleId })).optional(),
  /** The vertical's declared freshness expectations (#1232), flattened like `schedules`
   *  and for the same reason: `within.hours` exists nowhere off the manifest, and the
   *  dashboard's declared-vs-observed read needs it. Metadata, in no digest, optional
   *  twice over. */
  freshness: z.array(freshnessSpec.extend({ moduleId })).optional(),
  /**
   * The Durable Object classes the worker entry exports as its OWN scope sweeper — the
   * names bound to a `defineScopeSweeperDO(...)` call, as the push read them from source
   * (#1902). The control plane decides from this, once at push, whether the version's
   * uploads carry the platform's sweeper (recorded as the stored manifest's
   * `platformSweeper`) when it declares `schedules`: `[]` means the vertical brings none, so it is given
   * one; a name here means it brings its own, which is kept, and a binding must name it or
   * the push is refused.
   *
   * ABSENT means a CLI from before the field: the decision then reads the conventional
   * names instead (`SWEEPER` bound to `SweeperDO`), and refuses what it cannot tell apart.
   * Never inferred from the bundle's bytes — an export's name says nothing about its class.
   */
  sweeperClasses: z.array(z.string().min(1)).max(16).optional(),
  /**
   * Every SQL migration the vertical's modules ship (#1677), module by module in
   * registration order and each module's own order, with its SQL verbatim. It is what the
   * promote dialog and `substrat promote` read to show the migrations a promote would run.
   *
   * The push hashes each migration's module ID, version, and SQL into
   * `digests.migration`, alongside the Durable Object classes. The promotion gate
   * compares that digest, including when manifest size limits omit this readable list.
   * The SQL itself is readable only by the owner because it describes a schema.
   *
   * `[]` means the modules ship no SQL migrations. ABSENT means the version was pushed
   * before the field existed, or the set was over the caps below and the push left it out.
   * A reader must treat absence as "cannot show", never as "no migrations".
   */
  migrations: z
    .array(declaredMigration)
    .max(DECLARED_MIGRATIONS_MAX)
    .refine((ms) => sqlBytes(ms) <= DECLARED_MIGRATIONS_SQL_BYTES_MAX, {
      message: `migrations carry more than ${DECLARED_MIGRATIONS_SQL_BYTES_MAX} bytes of SQL`,
    })
    .optional(),
  /** The vertical's declared permission surface (D-39/D-41): keys+descriptions, role templates,
   *  entity-grant shapes — the machine-readable twin of PERMISSIONS.md, derived at push from the
   *  vertical's `definePermissions(...)` entry. REQUIRED: a deployable vertical must declare its
   *  surface (an explicit empty registry for one that genuinely exposes nothing), so absence is a
   *  parse error at the trust boundary rather than a silent empty surface. `digests.permission` is
   *  its content hash ({@link permissionDigestOf}), which the platform computes itself. */
  registry: pushedPermissionRegistry,
  /** Computed by the builder's toolchain; what the promotion checkpoint compares. */
  digests: z.object({
    manifest: z.string().min(1),
    /** Content hash of `registry` (D-39) — the promotion checkpoint's "permissions changed"
     *  signal. A pure function of the declared surface, so it moves iff a key, description,
     *  role, or grant shape moves. */
    permission: z.string().min(1),
    migration: z.string().min(1),
  }),
});
export type DeployManifest = z.infer<typeof deployManifest>;

/**
 * The same manifest for **reading persisted history**, where `registry` may be absent — a
 * version pushed before it was carried (D-39) or before it was required (D-41). The push trust
 * boundary always parses with the strict {@link deployManifest} (registry required), so a NEW
 * push cannot omit it; only re-reads of already-stored manifests use this lenient form, so an
 * old version stays readable and re-deployable in place (#286) instead of failing to parse.
 */
export const storedDeployManifest = deployManifest.extend({
  registry: permissionRegistry.optional(),
  /**
   * The control plane's own decision, recorded at push (#1902): whether this version's
   * uploads carry the platform's scope sweeper. Made ONCE, when the version is pushed, from
   * `schedules` and `sweeperClasses`, and reused by every later upload of the version —
   * promote, re-serve, backout — so none of them re-decides, and none can refuse a version
   * that was accepted. Never read from the push: `deployManifest` has no such field, so a CLI
   * cannot claim it. ABSENT means a version pushed before the decision existed, which keeps
   * exactly what it had: no platform sweeper.
   */
  platformSweeper: z.boolean().optional(),
  /**
   * K-74, A5 (#3471): the control plane's decision, recorded at push as `platformSweeper` is,
   * whether this version's uploads carry the platform's delivery broker (`SubstratDeliveryBrokerDO`
   * bound as `SUBSTRAT_DELIVERY_BROKER`). Never refused, and never read from the push. ABSENT: a
   * version pushed before it, which keeps what it had: no broker.
   */
  platformBroker: z.boolean().optional(),
  /**
   * K-74, G (#3473): recorded at push beside `platformBroker`, whether this version's scopes hand a
   * report their sweeper writes to the broker (#4281, adapter-cloudflare 0.255.0), read from the
   * bundle ({@link PLATFORM_BROKER_SWEEP_HANDOFF_MARK}). Only such a version's scopes may leave the
   * drain (`DELIVERY_DRAIN_RETIRED`): an older one's sweeper reports reach no broker, so a retired
   * drain would leave them undelivered. ABSENT: a version pushed before it, which keeps the drain.
   */
  platformBrokerSweepHandOff: z.boolean().optional(),
  /**
   * Recorded at push, only ever as `false`, by the platform: this version's upload carries no kernel scope ({@link KERNEL_SCOPE_MARK}), so it
   * has nothing to deliver and is exempt from the delivery-broker gate. Never read from a push, and refused on a manifest published
   * through the staff route. ABSENT is every other version, read exactly as before: a kernel app, or one pushed before the field.
   * A reader that does not know it reads `platformBroker: false` and counts the version as owed, which is the careful direction.
   */
  platformKernelScope: z.literal(false).optional(),
  /**
   * #3466 (scope-facets.md §7): recorded at push, whether this version's uploads ship a supervised
   * scope's facet (`platformScopeFacetDecision`), so a control plane can tell that an app already runs
   * one without reading its bundle. Written by the control plane only, as `platformBrokerFacet` is.
   * ABSENT: a version pushed before it, which says nothing either way.
   */
  platformScopeFacet: z.boolean().optional(),
  /**
   * #3466 (scope-facets.md §8): recorded at push, whether this version's uploads ship the supervised
   * broker's facet (`platformBrokerFacetDecision`), so its brokers run behind the supervisor. Written
   * by the control plane only: a push cannot send it (`deployManifest` has no such field) and the
   * publish route refuses a manifest that does. A script running such a version takes no upload of a
   * version without it (`brokerFacetDropRefusal`): the broker class as an object refuses every broker
   * a supervisor served, and moving a broker out of its facet is not built. ABSENT: a version pushed
   * before it, read as false. That is the stated exception: a script whose supervised broker came from
   * a version pushed before this field is not guarded until a version pushed since runs on it.
   */
  platformBrokerFacet: z.boolean().optional(),
  /**
   * K-69 (#3540): recorded at push beside `platformBrokerSweepHandOff`, whether this version's scopes can
   * take the outbox prune over from the pass, read from the bundle ({@link PLATFORM_LAKE_PRUNE_HANDOFF_MARK}).
   * Only such a version's scopes may be left out of the pass's visits (`LAKE_PASS_NET=on`). ABSENT: a version
   * pushed before it, which the pass keeps visiting.
   */
  platformLakePruneHandOff: z.boolean().optional(),
  /**
   * K-74: recorded at push beside `platformLakePruneHandOff`, whether this version's scopes ask the control plane
   * for their outbox prune from their own alarm, read from the bundle ({@link PLATFORM_LAKE_PRUNE_ASK_MARK}).
   * Only the scopes of such a version can have their prune taken over from the pass. ABSENT: a version pushed before it.
   */
  platformLakePruneAsk: z.boolean().optional(),
  /**
   * K-69 (#3540): recorded at push beside the two above, whether this version's scopes take the prune, either way, only
   * after their own alarm has judged it once, read from the bundle ({@link PLATFORM_LAKE_PRUNE_JUDGED_MARK}). Both
   * marks above count only beside this one. ABSENT: a version pushed before it, which the pass keeps visiting.
   */
  platformLakePruneJudged: z.boolean().optional(),
  /**
   * D-90 (§5): recorded at push beside `platformBroker`, whether this version's broker sees a queued peer
   * call to its end by itself, read from the bundle ({@link PLATFORM_BROKER_PEER_FINISH_MARK}). Only such a
   * version's peer calls may be left by the drain whatever their age: an older broker hands a call back
   * without naming it, and a retired drain would then run it for nobody. ABSENT: a version pushed before
   * it, whose older calls the drain keeps running.
   */
  platformBrokerPeerFinish: z.boolean().optional(),
  /**
   * D-90 (§5): recorded at push beside `platformBroker`, whether this version's scopes hand the queued peer calls
   * they already hold to the broker as they go live ({@link PLATFORM_BROKER_PEER_HANDOVER_MARK}). Until every
   * version in use does, the drain is the only way for those. ABSENT: a version pushed before it.
   */
  platformBrokerPeerHandOver: z.boolean().optional(),
  /**
   * K-69 (#3540): recorded at push, whether this version's scopes can run all of their recurring work with no
   * scope sweeper, read from the bundle ({@link PLATFORM_SELF_VISIT_MARK}, and a host registered for them).
   * ABSENT: a version pushed before it, which needs its sweeper.
   */
  platformSelfVisit: z.boolean().optional(),
  // The caps are the push boundary's, not history's: lowering one must never make a
  // stored version unreadable.
  migrations: z.array(declaredMigration).optional(),
});
export type StoredDeployManifest = z.infer<typeof storedDeployManifest>;
