/**
 * `substrat serve` (#3525): the vertical's declared worker entry, run locally the way the
 * platform runs it hosted.
 *
 * RFC `one-model-for-shipped-code.md` §5.3 asks that "the same entry runs locally and hosted".
 * The generated entry is a workerd module (Durable Objects, the router's assertion), so locally
 * it runs where it runs hosted: in workerd, under the project's own wrangler (loaded in-process),
 * with the deploy config `substrat push` derives from `substrat.runtimeNeeds`. Nothing in the
 * entry knows it is local except `ALLOW_DEV_NODE`, which the entry already reads: with no router,
 * every request is answered from the one dev node (`DEV_NODE_TENANT_ID`, `DEV_NODE_SCOPE_ID`).
 *
 * What the platform does around a hosted entry, this does around the local one, over the same
 * `/internal/*` contract and in the order a seeded preview gets it (#3108):
 *
 *   1. **Provision** the dev node (`/internal/provision`), with an owner principal minted once
 *      and kept in the data directory.
 *   2. **Mark it a clean-room copy** (`/internal/mark-copy`), as a seeded preview is. A sample
 *      world is seated only in one, and a local run is exactly that: a clean room on your machine.
 *   3. **Seat the sample world** (`/internal/seed-world`): the `WORLD` the entry names, its
 *      personas and their records, built once, on the first run.
 *   4. **Point its sign-in at a local issuer** (`/internal/configure`, `substrat:auth`): the
 *      vertical's dev issuer, a real OpenID provider. The login is the hosted round-trip. Beside
 *      it, whether that issuer is shared (`substrat:auth:shared-issuer`): only with peers.
 *   5. **Drain its mail** into `<data>/outbox` as `.eml` files, settled as the platform's drain
 *      settles a sent mail. Hosted, a response carrying the kick header has the router drain at
 *      once; here a small proxy in front of wrangler reads the same header, plus a slow sweep.
 *      The same drain fulfils a **`provision-child`** (#4592): the child is provisioned in the entry
 *      under the dev node, its type and link fixed, marked a clean room as the dev node is, kept in
 *      the data directory's `state.json`, and drained from then on like the dev node. A person
 *      reaches a child through the app, as hosted: the router asserts the home scope, and the app
 *      picks the child the request names, so nothing here routes by path.
 *
 * Files a vertical keeps (its attachments) land in a local R2 bucket, bound under the name the
 * host reads the dev tenant's bytes by, as the platform binds one per installed tenant.
 *
 * **Models** (#3420). Hosted, a version that declares `substrat.usesModels` is bound the platform's
 * Workers AI (`AI`). Locally it gets the loopback relay `substrat dev` runs (`dev-models.ts`): the
 * worker's `CLOUDFLARE_AI_BASE_URL` and `CLOUDFLARE_AI_API_TOKEN` point at a port on 127.0.0.1 and a
 * key valid there for this run alone, and the relay holds the short-lived model token the control
 * plane issued for the signed-in person's workspace. The worker never holds a Cloudflare credential,
 * the `substrat login` session or the model token, and every call lands on that workspace's ledger.
 *
 * The proxy also refuses `/internal/*` from outside, as the router does, so the platform's verbs
 * are this process's alone.
 *
 * **Peer calls** (#1706, #3378). `--peer <dir>[=<port>]` serves another project beside this one, on a
 * dev node of its own, and every fetch a served worker makes passes through an outbound hook, the
 * local egress (`serve-peers.ts`): a call to the reserved peer address is carried to the target's
 * `/internal/vertical-invoke` as the router carries it, the caller named by this process, never by
 * the request, and held to its declared `substrat.calls` and the chain depth. The target's own door
 * then decides what runs: its declared `peers`, or a contract it offers that the caller is bound to.
 * What binds them is each app's `model.json` (`serve-contracts.ts`), delivered on the offering app's
 * provision as the control plane delivers an install's bindings. A peer given a port is served there too, for its screens. Served with
 * peers, each app signs in at the issuer as a client of its own, named by its slug, and is told the
 * issuer is shared (as on a team auth-server), so the person contract can tell them apart and a
 * bearer minted for one is refused by another (`localClientIds`); a project served alone keeps
 * `substrat-local` and the bearer path it always had.
 *
 * **Supervised scopes** (#3466, Track B). An entry that declares `substrat.entry.scopes: "supervised"`
 * exports the platform's supervisor as its scope class and loads the app's scope code as a facet:
 * the module `SCOPE_FACET` carries, through the `SCOPE_LOADER` Worker Loader binding. A push ships
 * such an entry only to a plane that uploads the facet with its loader. A local run binds both: the facet packaged
 * by `bundleScopeFacet`, from the versions the vertical pins, as the text var, and a Worker Loader
 * under the loader's name. It is packaged once, when the run starts: wrangler's watch rebuilds the
 * entry, which is platform code, and not the facet, so a change to the scope's modules needs a
 * restart.
 *
 * **A supervised broker** (#3466), a separate opt-in, off by default: an entry that also declares
 * `substrat.entry.broker: "supervised"` exports the broker's supervisor (`DeliveryBrokerDO`), and a
 * local run binds it as `SUBSTRAT_DELIVERY_BROKER`, its facet the packaged broker (`bundleBrokerFacet`)
 * as the `SUBSTRAT_BROKER_FACET` var. Refused early given alone, since it rides on the supervised
 * scopes, of either spelling; a push carries it only to a plane that ships the broker's facet. With
 * neither opt-in, or scopes alone, no broker is bound locally, as before. A local run has no control
 * plane, so no kick confirms a scope's broker environment: with the broker opt-in, serve sets its own
 * marker (`SUBSTRAT_LOCAL_SERVE`, refused when a project
 * sets it), and a scope supervisor on the dev node's tenant and scope reads that marker as a
 * standalone script's. A scope then hands off to the local broker only when
 * `SUBSTRAT_DELIVERY_HANDOFF` is `always`. The broker's receivers find no control plane to ask either:
 * the live receiver reads an intent's state before asking for a drain, so a mail intent is delivered
 * once this run's own mail drain (step 5) has settled it, and until then its failed ask is retried under
 * the broker's policy. Any other intent stays pending, as it does here without the broker, and the lake
 * receiver's ask fails and is retried the same way.
 *
 * Not here, and said so: the platform entry the uploader puts in front of a pushed bundle (its stamp
 * and envelope check), a router assertion (the entry runs with `ALLOW_DEV_NODE`), a second install
 * of a vertical (`provision-sibling`), and any intent but mail and `provision-child`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo, Socket } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ATTACHMENT_BLOB_BINDING,
  blobStoreBindingName,
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  LOCAL_SERVE_MARKER,
  LOCAL_SERVE_MARKER_VAR,
  PLATFORM_REQUEST_HEADER,
  PLATFORM_WORKER_FIRST_PREFIXES,
  PLATFORM_SECRET_HEADER,
  PROVISION_CHILD_KIND,
  SEED_WORLD_PATH,
  SEND_EMAIL_KIND,
  SHARED_ISSUER_CONFIG_KEY,
  SIGN_IN_UNAVAILABLE_DETAIL,
  outboxMailFileName,
  outboxMailOf,
  outboxMailSettlement,
  childAsParentRefusal,
  childTypeRefusal,
  HOME_SCOPE_TYPE,
  childSiblingRefusal,
  platformRequest,
  principalId,
  provisionAnswerShortfall,
  provisionChildPayload,
  provisionedScopeIdOf,
  scopeId,
  slug as slugSchema,
  seededPersonas,
  sendEmailRequest,
  tenantId,
  type PlatformRequest,
  type PrincipalId,
  type ScopeId,
  type SeededPersona,
  type AssetsNeed,
  type EmittedAppContracts,
  type TenantId,
  foldDependencies,
  peopleDeclaration,
  usedWithOf,
} from '@substrat-run/contracts';
import { deployConfigIfAny, deriveRegistry, readAssetsNeed, readDeclaredModel, readRuntimeNeeds, readVerticalMeta, resolveWrangler, wranglerEnv } from './push.js';
import { bundleBrokerFacet } from './broker-facet.js';
import { assertGeneratedEntryCurrent, servesBrokerSupervised, servesRoutesFacet, servesScopesSupervised } from './entry.js';
import { bundleRoutesFacet, bundleScopeFacet } from './scope-facet.js';
import { localContractBindings, type LocalContractBinding } from './serve-contracts.js';
import { peerCallRecorder } from './peer-recorder.js';
import { localPeerRouter } from './serve-peers.js';
import { ANY_OUTBOUND_ENV } from './dev-env.js';
import { localOutboundOf } from './dev-outbound.js';
import type { LocalOutbound } from './local-egress.js';

/** The Worker Loader binding a supervised entry loads its scope facet through (`ScopeSupervisorEnv`). */
export const SCOPE_LOADER_BINDING = 'SCOPE_LOADER';

/** The var a routes-facet entry reads its routes' bundle from in a local run (`routesFacetCodeFrom`, 25d A). */
export const ROUTES_FACET_VAR = 'ROUTES_FACET';

/** The var a supervised entry reads its facet bundle from, as text (`scopeFacetCodeFrom`). */
export const SCOPE_FACET_VAR = 'SCOPE_FACET';
/** #3466: the packaged broker facet's var, which `brokerFacetCodeFrom` reads, a supervised broker's only. */
export const BROKER_FACET_VAR = 'SUBSTRAT_BROKER_FACET';
/** #3466: the binding a scope hands off through, and the class a supervised broker's entry exports. */
export const DELIVERY_BROKER_BINDING = 'SUBSTRAT_DELIVERY_BROKER';
export const DELIVERY_BROKER_CLASS = 'DeliveryBrokerDO';
/** The local migration that creates the supervised broker's class: a local run's state only. */
export const DELIVERY_BROKER_LOCAL_MIGRATION = 'substrat-local-supervised-broker';

/** The dev node every local request is answered from: the generated entry's own. */
export const LOCAL_NODE: Readonly<{ tenantId: TenantId; scopeId: ScopeId }> = {
  tenantId: tenantId.parse(DEV_NODE_TENANT_ID),
  scopeId: scopeId.parse(DEV_NODE_SCOPE_ID),
};

/** The sign-in door a browser starts at (`oidcRpAuthProvider`), asked to tell which node answers. */
const LOGIN_PATH = '/api/auth/login';
/** How an instance no sign-in was delivered to refuses, by a project's pinned `@substrat-run/vertical-host`: since #3462, and before it. */
const UNCONFIGURED_SIGN_IN = [SIGN_IN_UNAVAILABLE_DETAIL, 'no sign-in configured', 'no identity provider configured'];
/** An issuer an app accepts. One it refuses is answered as an unconfigured one is, on the configured node too. */
const ACCEPTED_ISSUER = /^(https:|http:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$))/i;
/**
 * How long the node check may wait for the sign-in door. It asks the issuer's discovery on the way, and
 * a diagnostic must not hold the public port shut behind an issuer that accepts and never answers.
 */
export const NODE_CHECK_MS = 5_000;

/** The binding the host reads the dev node's attachment bytes through (`ATTACHMENTS__<tenant>`). */
export const LOCAL_ATTACHMENT_BINDING = blobStoreBindingName(ATTACHMENT_BLOB_BINDING, LOCAL_NODE.tenantId);

/** The scaffold template's API port (#983). A demo passes its own with `--port`. */
export const DEFAULT_SERVE_PORT = 8891;
/** `@substrat-run/dev-issuer`'s own default, which a project's `issuer` script does not move. */
export const DEFAULT_DEV_ISSUER_PORT = 8879;
/** How often the mail is swept with no kick: what a schedule queued, which no response flags. */
export const MAIL_SWEEP_MS = 60_000;
/** How long an entry may take to be ready. */
export const READY_TIMEOUT_MS = 90_000;

/** The delivered-config key a vertical reads its identity choice from (vertical-auth's `AUTH_CONFIG_KEY`). */
const AUTH_CONFIG_KEY = 'substrat:auth';

/** The OIDC client a project served alone signs in as. */
export const LOCAL_CLIENT_ID = 'substrat-local';

/**
 * The OIDC client each served app signs in as at the local issuer, by slug (#3378).
 *
 * Alone, a project signs in as {@link LOCAL_CLIENT_ID}, as it always has. Served with peers, each
 * app is a client of its own, named by its slug, and is told its issuer is shared, as the dashboard
 * tells an app on a team auth-server (#1683), so a presented bearer must be its own token. The person
 * contract tells apps apart by their clients: a dependent admits a call made for a person only with a token whose actor is the
 * master's client (asked of the master, `PEER_CLIENT_OPERATION`) and whose audience is its own, and
 * the issuer's peer exchange refuses an actor naming itself as the host. Under one shared client the
 * master's own id token would carry the dependent's audience, and no exchange could be made at all.
 * The slug is the client id the node harness of a pair already signs each app in as, so a dev
 * issuer's `--delegations`, keyed by client id, holds for both. Hosted, the platform registers a
 * client per installed app; nothing here stands in for that registry beyond the name.
 */
export function localClientIds(slugs: readonly string[]): Map<string, string> {
  return new Map(slugs.map((slug) => [slug, slugs.length === 1 ? LOCAL_CLIENT_ID : slug]));
}

export interface ServeOptions {
  dir?: string;
  /** The port the entry is served on, the one the vertical's web app proxies to. */
  port?: number;
  /** The OpenID issuer the local scope signs in at. */
  issuer?: string;
  /** Where the local scope's storage, its state and its outbox live. Default `<dir>/.data`. */
  dataDir?: string;
  /** Other projects served beside this one, each on its own dev node, reached by peer calls (#3378). */
  peers?: ServePeer[];
  /** false (`--no-models`): never reach models through the signed-in workspace (#3420). */
  models?: boolean;
  /** The workspace model calls are made for (`--tenant`); else SUBSTRAT_TENANT, the project's pin, the login's default. */
  tenant?: string;
  /** The control plane the model relay signs in to (`--cp`); else SUBSTRAT_CP_URL, the current environment. */
  cp?: string;
  /** `--any-outbound`: every served app's own `fetch` may reach any host in this run (D-93 Q1). */
  anyOutbound?: boolean;
  /**
   * `--peer-query-only`, or `PEER_CALLS_QUERY_ONLY=on` as the router reads it: a synchronous peer call
   * made as the calling app reaches only a declared query (D-90). Off by default, as hosted.
   */
  peerQueryOnly?: boolean;
  /**
   * `--record-peers` (D-83, #3530): write each peer call a target answered, made as the calling app,
   * to `<data>/peer-recordings/<caller>/<target>.json`, raw, for `substrat environment record` to
   * scrub and give a named environment with no pair. Needs `--peer`: alone it records nothing.
   */
  recordPeers?: boolean;
}

/** The relay `dev-models.ts` starts, as far as `serve` needs it. */
interface ServeModelRelay {
  readonly baseUrl: string;
  readonly key: string;
  close(): Promise<void>;
}

/**
 * Model access for one served project (#3420), loaded on demand as `substrat dev` loads it: a
 * missing or broken piece of it must not stop the run, so a failure is one warning and the worker
 * runs without models, as it did before.
 */
async function serveModelRelay(
  project: string,
  slug: string,
  local: string,
  options: ServeOptions,
): Promise<{ relay: ServeModelRelay; vars: Record<string, string> } | undefined> {
  const log = (line: string) => process.stderr.write(`${slug}: ${line}\n`);
  try {
    const { modelRelayVars, serveModelAccessFor } = await import('./dev-models.js');
    const cfg = deployConfigIfAny(project);
    const vars = (cfg?.vars && typeof cfg.vars === 'object' ? cfg.vars : {}) as Record<string, unknown>;
    const relay = await serveModelAccessFor(project, { vars, devVarsFile: join(local, '.dev.vars') }, process.env, options, log);
    return relay ? { relay, vars: modelRelayVars(relay) } : undefined;
  } catch (error) {
    log(`warning: model access unavailable: ${String(error)}`);
    return undefined;
  }
}

/**
 * A child scope this run provisioned for a `provision-child` request (#4592), as the directory would
 * record it hosted. Kept in the data directory, so a restart drains it too and a repeated request for
 * the same slug under the same parent finds it.
 */
export interface LocalChild {
  scopeId: ScopeId;
  parentScopeId: ScopeId;
  scopeType: string;
  slug: string;
  name: string;
  /**
   * Its id is reserved for its parent and slug, and the entry has not yet provisioned it: a request
   * for the same slug takes this id rather than another, and nothing is drained from it yet.
   */
  reserved?: true;
}

/** What a run keeps between runs, beside the scopes' storage: who provisioned the dev node, and its children. */
interface LocalState {
  owner: PrincipalId;
  children: LocalChild[];
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID, for the owner principal a provision names. The CLI carries no kernel. */
export function localUlid(now: number = Date.now()): string {
  let time = '';
  for (let t = now, i = 0; i < 10; i++, t = Math.floor(t / 32)) time = CROCKFORD[t % 32] + time;
  const random = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return time + Array.from(random, (b) => CROCKFORD[b % 32]).join('');
}

/** A per-run secret for the platform's verbs: only this process calls them. */
function localSecret(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The config the local worker runs with: the one a push derives, with `main` made absolute (the
 * file is written into the data directory, not beside the entry, and wrangler resolves a relative
 * path against the config's own directory), the static assets a push uploads beside the bundle,
 * and the two values a local run gives the entry. Throws when the project declares nothing to run.
 *
 * The assets are the declared ones, `runtimeNeeds.assets` or an authored `wrangler.jsonc`'s block,
 * read as a push reads them (`readAssetsNeed`) and routed as the upload routes them: the
 * vertical's worker-first routes with the platform's own. A push hands them to the platform rather
 * than to wrangler, so the config it derives has none; a local run has no platform to hand them
 * to, so it gives them to wrangler, whose build has just written them. A file a desk serves as an
 * asset (ticket0's `widget.js`) is then served locally as it is hosted.
 *
 * `scopeFacet` is the packaged facet of a supervised entry (#3466): bound as `SCOPE_FACET`, beside a
 * Worker Loader as `SCOPE_LOADER`. A var is fine locally; a deployed one holds 5 KB, so a push carries
 * the same text as a Text module the platform entry hands over instead. An authored binding under either
 * name is refused rather than replaced, as the attachment store's is.
 *
 * `brokerFacet` is the packaged broker of an entry that also declares `substrat.entry.broker:
 * "supervised"` (#3466): bound as `SUBSTRAT_BROKER_FACET`, with the entry's `DeliveryBrokerDO` bound as
 * `SUBSTRAT_DELIVERY_BROKER` and a local migration creating it. Only beside a scope facet: the broker's
 * supervisor loads through the same loader. Without it the config is what it was: no broker is bound
 * locally, as before. An authored binding under any of those names is refused.
 *
 * `routesFacet` is the packaged routes of an entry that declares `substrat.entry.routesFacet` (25d A):
 * bound as `ROUTES_FACET`, which the entry loads through the same loader when no platform routes module
 * stands in front of it, as none does locally. Only beside a scope facet.
 */
export function localConfigFor(
  project: string,
  secret: string,
  modelVars: Record<string, string> = {},
  scopeFacet?: string,
  brokerFacet?: string,
  routesFacet?: string,
): Record<string, unknown> {
  const cfg = deployConfigIfAny(project);
  if (!cfg) {
    throw new Error(
      `nothing to serve in ${project}: declare substrat.runtimeNeeds in package.json (or keep a wrangler.jsonc), ` +
        'as substrat push reads it. An app on a generated entry (substrat.entry) points runtimeNeeds.entry at it.',
    );
  }
  const main = cfg.main;
  if (typeof main !== 'string' || main.length === 0) throw new Error(`the deploy config in ${project} names no entry (main)`);
  const vars = (cfg.vars && typeof cfg.vars === 'object' ? cfg.vars : {}) as Record<string, unknown>;
  const assets = readAssetsNeed(cfg, readRuntimeNeeds(project));
  const build = cfg.build && typeof cfg.build === 'object' ? (cfg.build as { cwd?: unknown }) : undefined;
  const { assets: _authored, ...rest } = cfg;
  const buckets = Array.isArray(cfg.r2_buckets) ? (cfg.r2_buckets as { binding?: unknown }[]) : [];
  // An authored bucket under the attachment store's name would be a second meaning for it, which
  // a push refuses too (`assertAttachmentBindingFree`). Refused here rather than replaced, so the
  // worker never runs on storage other than what the file declares.
  if (buckets.some((b) => b.binding === LOCAL_ATTACHMENT_BINDING)) {
    throw new Error(
      `the deploy config in ${project} binds an R2 bucket as '${LOCAL_ATTACHMENT_BINDING}', the name the host reads the ` +
        `scope's attachments by (${ATTACHMENT_BLOB_BINDING}__<tenant>), which substrat serve binds itself. Rename the binding.`,
    );
  }
  const loaders = Array.isArray(cfg.worker_loaders) ? (cfg.worker_loaders as { binding?: unknown }[]) : [];
  if (scopeFacet !== undefined && (loaders.some((l) => l.binding === SCOPE_LOADER_BINDING) || SCOPE_FACET_VAR in vars)) {
    throw new Error(
      `the deploy config in ${project} binds '${SCOPE_LOADER_BINDING}' or '${SCOPE_FACET_VAR}', the names a supervised entry ` +
        'loads its scope facet through, which substrat serve binds itself. Rename the binding.',
    );
  }
  if (routesFacet !== undefined) {
    if (scopeFacet === undefined) throw new Error(`a routes facet is loaded only beside supervised scopes, and ${project} packages no scope facet`);
    if (ROUTES_FACET_VAR in vars) {
      throw new Error(`the deploy config in ${project} binds '${ROUTES_FACET_VAR}', the name its entry loads the routes facet from, which substrat serve binds itself. Rename the binding.`);
    }
  }
  const { objects, bindings, migrations } = brokerNamesOf(cfg);
  assertNoAuthoredLocalServeMarker(project, cfg);
  if (brokerFacet !== undefined) {
    if (scopeFacet === undefined) throw new Error(`a supervised broker is served only beside supervised scopes, and ${project} packages no scope facet`);
    assertBrokerNamesFree(project, cfg);
  }
  return {
    ...rest,
    main: isAbsolute(main) ? main : resolve(project, main),
    // The declared build runs in the project it belongs to, as a push runs it. Unset, wrangler runs it
    // in this process's own directory, which for a peer is another project's.
    ...(build ? { build: { ...build, cwd: resolve(project, typeof build.cwd === 'string' ? build.cwd : '.') } } : {}),
    ...(brokerFacet !== undefined
      ? {
          durable_objects: { ...objects, bindings: [...bindings, { name: DELIVERY_BROKER_BINDING, class_name: DELIVERY_BROKER_CLASS }] },
          migrations: [...migrations, { tag: DELIVERY_BROKER_LOCAL_MIGRATION, new_sqlite_classes: [DELIVERY_BROKER_CLASS] }],
        }
      : {}),
    ...(assets ? { assets: localAssetsConfig(project, assets) } : {}),
    // The dev node's attachment store, under the name the host reads it by: the bucket the
    // platform binds per installed tenant when a push declares one (#1995), here a local bucket
    // wrangler keeps in the data directory. Bound whatever the modules declare, since nothing
    // reads it unless one declares an attachment target.
    r2_buckets: [...buckets, { binding: LOCAL_ATTACHMENT_BINDING, bucket_name: 'substrat-local-attachments' }],
    // Never the platform's secrets: a fresh one per run, and no router to assert a node. The model
    // relay's two values, when a relay runs, are the relay's own, never a provider's (#3420).
    vars: {
      ...vars,
      ...modelVars,
      ...(scopeFacet !== undefined ? { [SCOPE_FACET_VAR]: scopeFacet } : {}),
      ...(routesFacet !== undefined ? { [ROUTES_FACET_VAR]: routesFacet } : {}),
      // #3466: with the broker's facet, the mark a scope supervisor reads beside the local credential
      // below as a standalone script's (`localServeStandalone`): no control plane, the dev node pinned.
      ...(brokerFacet !== undefined ? { [BROKER_FACET_VAR]: brokerFacet, [LOCAL_SERVE_MARKER_VAR]: LOCAL_SERVE_MARKER } : {}),
      ALLOW_DEV_NODE: 'true',
      PLATFORM_SECRET: secret,
    },
    ...(scopeFacet !== undefined ? { worker_loaders: [...loaders, { binding: SCOPE_LOADER_BINDING }] } : {}),
  };
}

function brokerNamesOf(cfg: Record<string, unknown>) {
  const objects = (cfg.durable_objects && typeof cfg.durable_objects === 'object' ? cfg.durable_objects : {}) as { bindings?: { name?: unknown; class_name?: unknown }[] };
  const bindings = Array.isArray(objects.bindings) ? objects.bindings : [];
  const migrations = Array.isArray(cfg.migrations) ? (cfg.migrations as { tag?: unknown }[]) : [];
  const vars = (cfg.vars && typeof cfg.vars === 'object' ? cfg.vars : {}) as Record<string, unknown>;
  return { objects, bindings, migrations, vars };
}

/**
 * Every name an authored deploy config binds into the worker's env, whatever the kind: its vars' keys,
 * and the `binding` or `name` of each entry in a binding list (`r2_buckets`, `durable_objects.bindings`,
 * `queues.producers`, ...) or of a single binding object (`ai`, `browser`). A name serve binds is refused
 * under any of them, since two bindings under one name would reach workerd.
 */
function authoredEnvNames(cfg: Record<string, unknown>): Set<string> {
  const names = new Set(Object.keys(brokerNamesOf(cfg).vars));
  const take = (entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    for (const key of ['binding', 'name'] as const) {
      const v = (entry as Record<string, unknown>)[key];
      if (typeof v === 'string') names.add(v);
    }
  };
  for (const [key, value] of Object.entries(cfg)) {
    // The worker's own name and the migrations' tags are not env names.
    if (key === 'vars' || key === 'migrations' || !value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      value.forEach(take);
      continue;
    }
    take(value);
    for (const inner of Object.values(value as Record<string, unknown>)) if (Array.isArray(inner)) inner.forEach(take);
  }
  return names;
}

/**
 * An authored binding of any kind, class, var or migration tag under a name serve binds the supervised
 * broker by is refused, never replaced.
 */
function assertBrokerNamesFree(project: string, cfg: Record<string, unknown>): void {
  const { bindings, migrations } = brokerNamesOf(cfg);
  const names = authoredEnvNames(cfg);
  if (
    names.has(DELIVERY_BROKER_BINDING) ||
    names.has(BROKER_FACET_VAR) ||
    bindings.some((b) => b.class_name === DELIVERY_BROKER_CLASS) ||
    migrations.some((m) => m.tag === DELIVERY_BROKER_LOCAL_MIGRATION)
  ) {
    throw new Error(
      `the deploy config in ${project} binds '${DELIVERY_BROKER_BINDING}', '${DELIVERY_BROKER_CLASS}' or '${BROKER_FACET_VAR}', the names a ` +
        'supervised broker is served under, which substrat serve binds itself. Rename the binding.',
    );
  }
}

/** #3466: the local-serve marker is serve's to set, in any mode; a project's own one authorises nothing and is refused. */
function assertNoAuthoredLocalServeMarker(project: string, cfg: Record<string, unknown>): void {
  if (authoredEnvNames(cfg).has(LOCAL_SERVE_MARKER_VAR)) {
    throw new Error(
      `the deploy config in ${project} sets '${LOCAL_SERVE_MARKER_VAR}', the platform's mark of a local run, which only ` +
        'substrat serve sets, and only for a supervised broker. Remove it.',
    );
  }
}

/**
 * Whether `project` serves its broker through the supervisor (#3466), decided before any workerd
 * starts: the opt-in given without supervised scopes is refused, and so is a deploy config already
 * holding a name serve binds the broker under. A project setting serve's local-serve marker itself is
 * refused in every mode. `serve` asks it for every project, peers included, before it starts the first
 * one.
 */
export function servesBrokerLocally(project: string): boolean {
  const cfg = deployConfigIfAny(project);
  if (cfg) assertNoAuthoredLocalServeMarker(project, cfg);
  if (!servesBrokerSupervised(project)) return false;
  if (cfg) assertBrokerNamesFree(project, cfg);
  return true;
}

/** Wrangler's `assets` block for a declared need, as the upload configures it (`assetConfigOf`). */
function localAssetsConfig(project: string, need: AssetsNeed): Record<string, unknown> {
  const workerFirst = Array.isArray(need.runWorkerFirst)
    ? [...new Set([...need.runWorkerFirst, ...PLATFORM_WORKER_FIRST_PREFIXES])]
    : need.runWorkerFirst;
  return {
    directory: isAbsolute(need.directory) ? need.directory : resolve(project, need.directory),
    ...(need.htmlHandling ? { html_handling: need.htmlHandling } : {}),
    ...(need.notFoundHandling ? { not_found_handling: need.notFoundHandling } : {}),
    ...(workerFirst !== undefined ? { run_worker_first: workerFirst } : {}),
  };
}

/** A failed platform call: the verb, the status and the problem's own words. */
export class LocalPlatformError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
    detail: string,
  ) {
    super(`${path} answered ${status}: ${detail}`);
  }
}

export interface LocalPlatformDeps {
  /** Where the entry answers, without a trailing slash. */
  origin: string;
  /** The `PLATFORM_SECRET` the entry was started with. */
  secret: string;
  /** Where mail is written. */
  outboxDir: string;
  /** The children an earlier run provisioned (#4592): drained beside the dev node. */
  children?: readonly LocalChild[];
  /**
   * Called with every child whenever the list changes: a new id reserved before the entry is asked,
   * and that child once provisioned, before its request settles. A save that throws changes nothing.
   */
  saveChildren?: (children: readonly LocalChild[]) => void;
  /**
   * The child types the dev node's type declares (the directory's judgement hosted, `childTypeRefusal`),
   * read when the first `provision-child` comes. Absent, the types are not judged.
   */
  childTypes?: () => Promise<ReadonlySet<string>>;
  /** The node check's deadline (`NODE_CHECK_MS`). */
  nodeCheckMs?: number;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

/** The platform's half of a local run, over the entry's `/internal/*` contract. */
export function localPlatform(deps: LocalPlatformDeps) {
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => process.stdout.write(`${line}\n`));

  const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> => {
    const response = await doFetch(`${deps.origin}${path}`, {
      method,
      headers: { [PLATFORM_SECRET_HEADER]: deps.secret, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = text;
      try {
        const problem = JSON.parse(text) as { detail?: unknown };
        // A 500 names no reason: `internal error`, as it has always read.
        detail = String(problem.detail ?? (response.status === 500 ? 'internal error' : text));
      } catch {
        // not a problem document; the body is the detail
      }
      throw new LocalPlatformError(path, response.status, detail);
    }
    return text ? JSON.parse(text) : null;
  };

  /**
   * Whether the node an un-routed request reaches is the one just configured (#4592), or what to
   * say when it is not. `/internal/configure` names its node and answers 200 whichever node the
   * entry answers other requests from, so a worker that carries a dev node of its own (written
   * before `DEV_NODE_*` existed) takes the sign-in and then answers every request 503 from a node
   * nobody configured. The sign-in door shows which it is, as a browser meets it: the configured
   * node redirects to the issuer as this run's client. Any other client, or the 503 of an
   * instance with no sign-in, is another node. An entry without that door says nothing either way.
   */
  const unroutedNodeDiffers = async (clientId: string, issuer: string): Promise<string | null> => {
    // One deadline over the answer and its body; on expiry the check says nothing and the run goes on.
    const signal = AbortSignal.timeout(deps.nodeCheckMs ?? NODE_CHECK_MS);
    let response: Response;
    let text: string;
    try {
      response = await doFetch(`${deps.origin}${LOGIN_PATH}?returnTo=%2F`, { redirect: 'manual', signal });
      text = await response.text();
    } catch {
      return null;
    }
    const location = response.headers.get('location');
    let met: string;
    if (response.status >= 300 && response.status < 400 && location) {
      const to = new URL(location, deps.origin);
      // The client alone: an issuer's discovery may name its endpoint under another loopback alias.
      if (to.searchParams.get('client_id') === clientId) return null;
      met = `sends sign-in to ${to.origin} as client '${to.searchParams.get('client_id') ?? ''}'`;
    } else if (response.status === 503 && ACCEPTED_ISSUER.test(issuer) && UNCONFIGURED_SIGN_IN.some((said) => text.includes(said))) {
      // Only the refusal of an instance nobody configured: an issuer not up yet is another matter.
      met = 'answers 503, an instance with no sign-in configured';
    } else {
      return null;
    }
    return (
      `the entry answers un-routed requests from a different node than DEV_NODE_* (${LOCAL_NODE.tenantId}/${LOCAL_NODE.scopeId}): ` +
      `sign-in was delivered there, but ${LOGIN_PATH} ${met}. A worker that names its own dev node should take ` +
      'DEV_NODE_TENANT_ID and DEV_NODE_SCOPE_ID from @substrat-run/contracts.'
    );
  };

  const children: LocalChild[] = [...(deps.children ?? [])];
  type Node = { tenantId: TenantId; scopeId: ScopeId };
  const settle = (node: Node, id: string, outcome: Record<string, unknown>) =>
    call('POST', '/internal/platform-requests/settle', { ...node, id, ...outcome });

  /** One mail as an `.eml`, settled sent; the file, or null when it stays queued. */
  const sendMail = async (node: Node, request: PlatformRequest): Promise<string | null> => {
    const mail = sendEmailRequest.safeParse(request.payload);
    if (!mail.success) return null;
    try {
      mkdirSync(deps.outboxDir, { recursive: true });
      const file = join(deps.outboxDir, outboxMailFileName(request));
      writeFileSync(file, outboxMailOf(request, mail.data, node));
      await settle(node, request.id, outboxMailSettlement(request, mail.data, file));
      log(`mail to ${mail.data.to}, "${mail.data.subject}": ${file}`);
      return file;
    } catch (e) {
      log(`mail outbox: could not write ${request.id}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };

  /**
   * A `provision-child` (#4592), fulfilled as the control plane's drain fulfils it, with the parts of
   * its rule it shares through `@substrat-run/contracts`: the child's id is the one an earlier pass
   * recorded or a new one, the entry is asked to fix the type and the link (`childOf`) and its answer
   * is held to having done so, and a child asking for a child is refused in the same words. What the
   * directory judges hosted (the type the parent declares, the tenant, the state) is the entry's own
   * provision's to refuse here, except the child types the dev node's type declares, judged here before
   * anything is written. The child's id is reserved for its parent and slug and recorded before the
   * entry is asked, so every request for that slug provisions the same child. The child is then marked
   * a clean room, as the dev node is, recorded as provisioned, and the request settled `done`. A refusal
   * settles `failed`; anything else leaves it pending, its child's id recorded, for the next drain.
   */
  const provisionChild = async (node: Node, request: PlatformRequest): Promise<void> => {
    const fail = (error: string, result?: { scopeId: ScopeId }) =>
      settle(node, request.id, { status: 'failed', lastError: error, ...(result ? { result } : {}) });
    const parsed = provisionChildPayload.safeParse(request.payload);
    if (!parsed.success) {
      await fail(`provision-child payload is malformed: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      return;
    }
    const payload = parsed.data;
    // Children are one level deep: a child's siblings are its parent's to provision, and a child holds none.
    const asking = children.find((c) => c.scopeId === node.scopeId);
    if (asking) {
      await fail(payload.parent === 'home' ? childSiblingRefusal(node.scopeId, asking.parentScopeId) : childAsParentRefusal(node.scopeId));
      return;
    }
    const slug = slugSchema.safeParse(payload.slug);
    if (!slug.success) {
      await fail(`provision-child slug '${payload.slug}' is not a slug: lowercase letters, digits and inner hyphens`);
      return;
    }
    const keepPending = async (error: string, result?: { scopeId: ScopeId }) => {
      await settle(node, request.id, { status: 'pending', ...(result ? { result } : {}), lastError: error });
      log(`provision-child '${payload.slug}' stays pending: ${error}`);
    };
    // The dev node is the app's home scope, so `parent: 'home'` names it too, and its type is `home`.
    let declared: ReadonlySet<string> | undefined;
    try {
      declared = await deps.childTypes?.();
    } catch (e) {
      await keepPending(`the child types the app declares could not be read: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (declared && !declared.has(payload.scopeType)) {
      await fail(childTypeRefusal(HOME_SCOPE_TYPE, payload.scopeType, declared));
      log(`provision-child '${payload.slug}' refused: ${payload.scopeType} is no child type of ${HOME_SCOPE_TYPE}`);
      return;
    }
    const parentScopeId = LOCAL_NODE.scopeId;
    /** The list as `next`, kept in memory only once it is saved. */
    const record = (next: LocalChild[]): string | null => {
      try {
        deps.saveChildren?.(next);
      } catch (e) {
        return `the child could not be recorded in the data directory: ${e instanceof Error ? e.message : String(e)}`;
      }
      children.splice(0, children.length, ...next);
      return null;
    };
    // The id reserved for this slug under this parent wins over one a request carries: two requests
    // for one slug provision one child, whichever of them got there first.
    let known = children.find((c) => c.parentScopeId === parentScopeId && c.slug === slug.data);
    if (!known) {
      const reserved: LocalChild = { scopeId: provisionedScopeIdOf(request.result, localUlid), parentScopeId, scopeType: payload.scopeType, slug: slug.data, name: payload.name, reserved: true };
      const unsaved = record([...children, reserved]);
      if (unsaved) {
        await keepPending(unsaved);
        return;
      }
      known = reserved;
    }
    const childId = known.scopeId;
    const asked = { tenantId: node.tenantId, scopeId: childId, owner: payload.owner, parentScopeId, childOf: parentScopeId, slug: slug.data, name: payload.name, scopeType: payload.scopeType };
    try {
      const answer = await call('POST', '/internal/provision', asked);
      const shortfall = provisionAnswerShortfall(asked, answer);
      if (shortfall) throw new LocalPlatformError('/internal/provision', 502, shortfall);
      await call('POST', '/internal/mark-copy', { scopeId: childId, lineage: { kind: 'preview', forkedFrom: null } });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      if (e instanceof LocalPlatformError && e.status >= 400 && e.status < 500) {
        await fail(error, { scopeId: childId });
        log(`provision-child '${payload.slug}' refused: ${error}`);
        return;
      }
      await keepPending(error, { scopeId: childId });
      return;
    }
    if (known.reserved) {
      const { reserved: _, ...provisioned } = known;
      const unsaved = record(children.map((c) => (c === known ? provisioned : c)));
      if (unsaved) {
        await keepPending(unsaved, { scopeId: childId });
        return;
      }
    }
    await settle(node, request.id, { status: 'done', result: { scopeId: childId } });
    log(`${payload.scopeType} '${slug.data}' ("${payload.name}") provisioned as child scope ${childId}`);
  };

  return {
    /**
     * Steps 1 to 4: provision, mark, seat, sign in. Answers the personas the world offers, or
     * null when the entry names no world (its `/internal/seed-world` answers 501), which leaves
     * a scope nobody is seated in: sign in, and the owner claim or an invite decides who you are.
     */
    async bootstrap(input: {
      owner: PrincipalId;
      fresh: boolean;
      issuer: string;
      clientId: string;
      clientSecret: string;
      /** The issuer signs other served apps in too: their bearers are not this app's (#1683). */
      sharedIssuer: boolean;
      /** The whole list of served apps bound to a contract this one offers (`serve-contracts.ts`). */
      contractBindings: readonly LocalContractBinding[];
    }): Promise<SeededPersona[] | null> {
      const provisioned = await call('POST', '/internal/provision', { ...LOCAL_NODE, owner: input.owner, contractBindings: input.contractBindings });
      if (input.contractBindings.length > 0 && !(provisioned as { contractBindings?: unknown } | null)?.contractBindings) {
        const names = input.contractBindings.map((b) => b.vertical).join(', ');
        log(`the entry did not take the contract bindings of ${names}: its @substrat-run packages predate them, so only its \`peers\` admits a caller`);
      }
      await call('POST', '/internal/mark-copy', { scopeId: LOCAL_NODE.scopeId, lineage: { kind: 'preview', forkedFrom: null } });
      let personas: SeededPersona[] | null = null;
      try {
        personas = seededPersonas.parse(await call('POST', SEED_WORLD_PATH, { ...LOCAL_NODE, build: input.fresh })).personas;
      } catch (e) {
        if (!(e instanceof LocalPlatformError) || e.status !== 501) throw e;
      }
      const auth = { mode: 'oidc', issuer: input.issuer, clientId: input.clientId, clientSecret: input.clientSecret };
      // Beside it, whether the issuer is shared, as the dashboard delivers it for a team auth-server
      // (`sharedIssuerEntry`): `"true"` holds a presented bearer to this app's own client and lets the
      // person contract's door know its own client; `""` leaves the bearer path as it always was.
      // Always delivered, so a data directory a peered run left is not left holding the marker.
      const shared = { key: SHARED_ISSUER_CONFIG_KEY, value: input.sharedIssuer ? 'true' : '' };
      await call('POST', '/internal/configure', { ...LOCAL_NODE, entries: [{ key: AUTH_CONFIG_KEY, value: JSON.stringify(auth) }, shared] });
      const other = await unroutedNodeDiffers(input.clientId, input.issuer);
      if (other) log(other);
      return personas;
    },

    /**
     * Step 5, over the dev node and every child this run provisioned: write each pending mail as an
     * `.eml` and settle it, and fulfil each `provision-child` (#4592). Any other intent is left
     * pending, for a platform this process is not. One request that fails stays queued for the next
     * drain and does not hold back the rest. Answers the mail files written.
     */
    async drain(): Promise<string[]> {
      const written: string[] = [];
      // The list as it stands at the start: a child provisioned in this pass is drained from the next.
      // A child only reserved has no scope yet to hold requests.
      const provisioned = children.filter((c) => !c.reserved);
      for (const node of [LOCAL_NODE, ...provisioned.map((c) => ({ tenantId: LOCAL_NODE.tenantId, scopeId: c.scopeId }))]) {
        const listed = await call('GET', `/internal/platform-requests?${new URLSearchParams(node)}`);
        for (const raw of Array.isArray(listed) ? listed : []) {
          const entry = platformRequest.safeParse(raw);
          // A row that did not decode is the platform drain's to refuse; nothing here acts on it.
          if (!entry.success || entry.data.decodeError !== undefined) continue;
          if (entry.data.kind === SEND_EMAIL_KIND) {
            const file = await sendMail(node, entry.data);
            if (file) written.push(file);
          } else if (entry.data.kind === PROVISION_CHILD_KIND && entry.data.status === 'pending') {
            await provisionChild(node, entry.data);
          }
        }
      }
      return written;
    },
  };
}

/**
 * The child types the home type declares, read from the app's permission surface as a push reads it
 * (`deriveRegistry`), once: on the first `provision-child`, so a run that provisions none never loads
 * it. A failed read is tried again on the next request. No declared types: no child type at all.
 */
export function childTypesOnce(project: string, derive: typeof deriveRegistry = deriveRegistry): () => Promise<ReadonlySet<string>> {
  let read: Promise<ReadonlySet<string>> | undefined;
  return () => {
    read ??= derive(project).then(
      (registry) => new Set(registry.scopeTypes?.find((t) => t.name === HOME_SCOPE_TYPE)?.children ?? []),
      (e: unknown) => {
        read = undefined;
        throw e;
      },
    );
    return read;
  };
}

/** The state a previous run left (one from before children holds none), or a new owner and `fresh` when there is none. */
export function loadState(file: string): { state: LocalState; fresh: boolean } {
  if (existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { owner?: unknown; children?: unknown };
    const children = (Array.isArray(parsed.children) ? parsed.children : []).map((c: Record<string, unknown>) => ({
      scopeId: scopeId.parse(c['scopeId']),
      parentScopeId: scopeId.parse(c['parentScopeId']),
      scopeType: String(c['scopeType']),
      slug: String(c['slug']),
      name: String(c['name']),
      ...(c['reserved'] === true ? { reserved: true as const } : {}),
    }));
    return { state: { owner: principalId.parse(parsed.owner), children }, fresh: false };
  }
  return { state: { owner: principalId.parse(localUlid()), children: [] }, fresh: true };
}

/** A free loopback port for a worker, which only this process talks to. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

/**
 * One inner port per served project, each free and none of them a port this run answers on: the
 * public ones, the issuer's, or another inner one. A public port is bound only once its worker is
 * ready, and the issuer may start after this, so until then a free-port draw can return either; the
 * worker then holds it, and the entry fails with EADDRINUSE. Such a draw is made again.
 */
export async function chooseInnerPorts(publicPorts: readonly (number | undefined)[], issuer: string, draw: () => Promise<number> = freePort): Promise<number[]> {
  const taken = new Set(publicPorts);
  if (URL.canParse(issuer)) taken.add(Number(new URL(issuer).port));
  const chosen: number[] = [];
  while (chosen.length < publicPorts.length) {
    const port = await draw();
    if (taken.has(port)) continue;
    taken.add(port);
    chosen.push(port);
  }
  return chosen;
}

const isInternal = (path: string) => path === '/internal' || path.startsWith('/internal/');

/** An HTTP answer's head, written on a raw socket: what `upgrade` hands on. */
const headOf = (answer: IncomingMessage): string => {
  const lines = [`HTTP/1.1 ${answer.statusCode ?? 502} ${answer.statusMessage ?? ''}`];
  for (let i = 0; i < answer.rawHeaders.length; i += 2) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
  return `${lines.join('\r\n')}\r\n\r\n`;
};

/** A tag as wrangler's local assets write it: 32 hex digits. Only such a whole value can get their 304. */
const ASSET_TAG = /^(W\/)?"[0-9a-f]{32}"$/;

/** A request's headers without a tag an earlier run's asset answer left in the browser (#4636). */
const withoutAssetTag = (headers: IncomingHttpHeaders): IncomingHttpHeaders => {
  if (!ASSET_TAG.test(headers['if-none-match'] ?? '')) return headers;
  const { 'if-none-match': _kept, ...rest } = headers;
  return rest;
};

/**
 * An asset's answer (the ones carrying `cf-cache-status`), offered for no revalidation (#4636). With a
 * declared build command wrangler computes each asset's tag when the run starts and not after a
 * rebuild, while the body is read from disk, so its 304 would keep the browser on the previous build.
 * With no tag to compare there is nothing a rebuild can be missed by. Every other answer is the app's.
 */
const unrevalidated = (headers: IncomingHttpHeaders): IncomingHttpHeaders => {
  if (headers['cf-cache-status'] === undefined) return headers;
  const { etag: _stale, ...rest } = headers;
  return { ...rest, 'cache-control': 'no-store' };
};

/**
 * The local router: every request passed to the entry with its Host kept (the entry builds its
 * sign-in callback from it, as hosted), `/internal/*` refused as the router refuses it, and a
 * response carrying the kick header answered by a drain. A WebSocket handshake is passed on too, and
 * then the two sockets are joined: the signal socket at `GET /api/reads` (#4361 row 6) and live reads.
 * A static asset is answered with no tag to revalidate against (`unrevalidated`).
 */
export function localRouter(upstreamPort: number, onKick: () => void): Server {
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    if (isInternal(path)) {
      res.writeHead(404, { 'content-type': 'application/problem+json' });
      res.end(JSON.stringify({ type: 'about:blank', title: 'Not found', status: 404, detail: 'the platform verbs are not served to the outside' }));
      return;
    }
    const upstream = httpRequest(
      { host: '127.0.0.1', port: upstreamPort, method: req.method, path, headers: withoutAssetTag(req.headers) },
      (answer) => {
        if (answer.headers[PLATFORM_REQUEST_HEADER]) onKick();
        res.writeHead(answer.statusCode ?? 502, unrevalidated(answer.headers));
        answer.pipe(res);
      },
    );
    upstream.on('error', (e) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`the local entry did not answer: ${e.message}`);
    });
    req.pipe(upstream);
  });
  server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
    socket.on('error', () => socket.destroy());
    if (isInternal(req.url ?? '/')) {
      socket.end('HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    const upstream = httpRequest({ host: '127.0.0.1', port: upstreamPort, method: req.method, path: req.url, headers: req.headers });
    upstream.on('upgrade', (answer, inner: Socket, innerHead: Buffer) => {
      inner.on('error', () => socket.destroy());
      socket.on('close', () => inner.destroy());
      inner.on('close', () => socket.destroy());
      socket.write(headOf(answer));
      if (innerHead.length > 0) socket.write(innerHead);
      if (head.length > 0) inner.write(head);
      inner.pipe(socket);
      socket.pipe(inner);
    });
    // A handshake the entry refused (`426`, `501`, `403`): its answer, as it is.
    upstream.on('response', (answer) => {
      const body: Buffer[] = [];
      answer.on('data', (chunk: Buffer) => body.push(chunk));
      answer.on('end', () => {
        const whole = Buffer.concat(body);
        const lines = [`HTTP/1.1 ${answer.statusCode ?? 502} ${answer.statusMessage ?? ''}`];
        for (let i = 0; i < answer.rawHeaders.length; i += 2) {
          if (!/^(transfer-encoding|content-length|connection)$/i.test(answer.rawHeaders[i]!)) lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
        }
        lines.push(`content-length: ${whole.length}`, 'connection: close');
        socket.end(Buffer.concat([Buffer.from(`${lines.join('\r\n')}\r\n\r\n`), whole]));
      });
    });
    upstream.on('error', () => socket.destroy());
    upstream.end();
  });
  return server;
}

/** Another project served beside the main one (`--peer <dir>[=<port>]`), reached by peer calls. */
export interface ServePeer {
  dir: string;
  /** A public port of its own, for its screens; without one it answers peer calls only. */
  port?: number;
}

/** `--peer <dir>` or `--peer <dir>=<port>`. */
export function parsePeerSpec(spec: string): ServePeer {
  const at = spec.lastIndexOf('=');
  if (at < 0) return { dir: spec };
  const port = Number(spec.slice(at + 1));
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw new Error(`--peer ${spec}: expected <dir> or <dir>=<port>`);
  return { dir: spec.slice(0, at), port };
}

/**
 * The slug and declared calls of a served project, as a push reads and sends them: the router's
 * identity for the worker, never anything the worker says. `calls` undeclared is `[]`, which a push
 * sends too, so such a vertical's every peer call is refused.
 */
export function servedIdentity(project: string): { slug: string; calls: string[]; usedWith: Readonly<Record<string, string>>; peopleMaster?: string } {
  const meta = readVerticalMeta(project);
  if (!meta.slug) throw new Error(`nothing names ${project}: declare substrat.slug in its package.json`);
  // Target §3: a dependency on an app is a peer call to it, here as at push.
  const folded = foldDependencies(meta);
  if (folded.problems.length > 0) throw new Error(`${project}: substrat.dependencies cannot be read: ${folded.problems.join('; ')}`);
  const declared = folded.calls;
  const calls = Array.isArray(declared) ? declared.filter((c): c is string => typeof c === 'string') : [];
  const people = peopleDeclaration.safeParse(folded.people);
  return { slug: meta.slug, calls, usedWith: usedWithOf(folded.dependencies), ...(people.success ? { peopleMaster: people.data.master } : {}) };
}

/** What a project's `model.json` offers and uses. One that cannot be read is a push's refusal, not this run's: it binds nothing. */
function servedContracts(project: string): EmittedAppContracts {
  try {
    return readDeclaredModel(project) ?? {};
  } catch (e) {
    process.stderr.write(`no contract of ${project} is bound: ${e instanceof Error ? e.message : String(e)}\n`);
    return {};
  }
}

/** The part of wrangler's programmatic API a local run uses (`unstable_startWorker`). */
interface StartedWorker {
  ready: Promise<void>;
  dispose(): Promise<void>;
}
type StartWorker = (input: {
  config: string;
  dev: {
    server: { hostname: string; port: number };
    inspector: false;
    persist: string;
    watch: boolean;
    logLevel: 'log';
    outboundService: (request: Request) => Promise<Response>;
  };
}) => Promise<StartedWorker>;

/**
 * The project's own wrangler, loaded into this process (it never downloads one). In-process rather
 * than `wrangler dev` in a child, for one option the command line does not carry: an outbound hook,
 * the local egress every fetch the worker makes passes through, which is what carries a peer call.
 */
async function loadWrangler(project: string): Promise<StartWorker> {
  resolveWrangler(project); // the same refusal a push gives when the project pins none
  const entry = createRequire(join(project, 'package.json')).resolve('wrangler');
  const mod = (await import(pathToFileURL(entry).href)) as { unstable_startWorker?: StartWorker };
  if (typeof mod.unstable_startWorker !== 'function') {
    throw new Error(`the wrangler in ${project} has no unstable_startWorker; upgrade it (wrangler 4)`);
  }
  return mod.unstable_startWorker;
}

/** One served project: where its worker answers, what it was started with, where it keeps its state. */
interface Served {
  project: string;
  slug: string;
  calls: string[];
  peopleMaster?: string;
  secret: string;
  innerPort: number;
  publicPort: number | undefined;
  local: string;
  outboxDir: string;
  /** Serves its broker through the supervisor (#3466): checked before any workerd starts. */
  broker: boolean;
  /** The contracts its checked-in `model.json` offers and uses. */
  contracts: EmittedAppContracts;
  /** The app each contract its `dependencies` name is used with. */
  usedWith: Readonly<Record<string, string>>;
  /** The hosts its own fetches are held to; absent for a run with `--any-outbound`. */
  outbound?: LocalOutbound;
}

export async function serve(options: ServeOptions = {}): Promise<number> {
  const project = resolve(options.dir ?? '.');
  const port = options.port ?? DEFAULT_SERVE_PORT;
  const issuer = (options.issuer ?? `http://localhost:${DEFAULT_DEV_ISSUER_PORT}`).replace(/\/+$/, '');
  const data = resolve(project, options.dataDir ?? '.data');
  const anyOutbound = options.anyOutbound === true || process.env[ANY_OUTBOUND_ENV] === '1';

  const served: Served[] = [];
  const workers: StartedWorker[] = [];
  const routers: Server[] = [];
  const relays: ServeModelRelay[] = [];
  const sweeps: ReturnType<typeof setInterval>[] = [];
  let stopped!: () => void;
  const stop = new Promise<void>((done) => (stopped = done));
  const onSignal = () => stopped();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    if (options.recordPeers === true && (options.peers ?? []).length === 0) {
      throw new Error('--record-peers records the calls between served apps: serve the app it calls beside this one with --peer <dir>');
    }
    // The main project and each peer: one dev node each, in its own storage. A peer keeps its state
    // under the main project's data directory, a copy of its own, not the world its own run serves.
    const projects = [
      { dir: project, publicPort: port as number | undefined, local: join(data, 'serve'), outboxDir: process.env.MAIL_OUTBOX_DIR ?? join(data, 'outbox') },
      ...(options.peers ?? []).map((p) => {
        const dir = resolve(project, p.dir);
        const { slug } = servedIdentity(dir);
        return { dir, publicPort: p.port, local: join(data, 'serve', 'peers', slug), outboxDir: join(data, 'outbox', slug) };
      }),
    ];
    const innerPorts = await chooseInnerPorts(projects.map((p) => p.publicPort), issuer);
    for (const [i, p] of projects.entries()) {
      const { slug, calls, usedWith, peopleMaster } = servedIdentity(p.dir);
      // #3466: the broker opt-in alone, or a name serve binds the broker under already taken, refuses here.
      const broker = servesBrokerLocally(p.dir);
      // A declared generated entry is held to its declarations before workerd starts (#3525): a
      // stale one would serve the wiring the declarations no longer describe, and say nothing.
      const entryNote = await assertGeneratedEntryCurrent(p.dir, 'serve');
      if (entryNote) process.stdout.write(`${slug}: ${entryNote}\n`);
      if (served.some((s) => s.slug === slug)) throw new Error(`'${slug}' is served twice: name each project once`);
      mkdirSync(p.local, { recursive: true });
      const { outbound, problem } = localOutboundOf(p.dir);
      if (problem !== undefined && !anyOutbound) process.stderr.write(`warning: ${slug}: ${problem}; it is refused every host\n`);
      served.push({ project: p.dir, slug, calls, secret: localSecret(), innerPort: innerPorts[i]!, publicPort: p.publicPort, local: p.local, outboxDir: p.outboxDir, broker, contracts: servedContracts(p.dir), usedWith, ...(peopleMaster ? { peopleMaster } : {}), ...(anyOutbound ? {} : { outbound }) });
    }
    const bindings = localContractBindings(served, LOCAL_NODE.scopeId);
    for (const note of bindings.notes) process.stdout.write(`${note}\n`);
    const peers = localPeerRouter(
      served.map((s) => ({
        slug: s.slug, calls: s.calls, origin: `http://127.0.0.1:${s.innerPort}`, secret: s.secret,
        ...(s.peopleMaster ? { peopleMaster: s.peopleMaster } : {}), ...(s.outbound ? { outbound: s.outbound } : {}),
        ...(s.contracts.offers ? { offers: s.contracts.offers } : {}),
      })),
      {
        node: LOCAL_NODE,
        bindings: bindings.to,
        issuer,
        holdToQueries: options.peerQueryOnly === true || process.env['PEER_CALLS_QUERY_ONLY'] === 'on',
        ...(options.recordPeers === true ? { record: peerCallRecorder(join(data, 'peer-recordings'), (line) => process.stdout.write(`${line}\n`)) } : {}),
      },
    );

    // Wrangler builds with the project's own bins on PATH, as a push does.
    process.env.PATH = wranglerEnv(project).PATH;
    const startWorker = await loadWrangler(project);
    const clients = localClientIds(served.map((s) => s.slug));
    const lines: string[] = [];
    for (const s of served) {
      const configFile = join(s.local, 'wrangler.json');
      const models = await serveModelRelay(s.project, s.slug, s.local, options);
      if (models) relays.push(models.relay);
      // A supervised entry's facet, packaged from the versions the vertical pins, before workerd starts.
      const facet = servesScopesSupervised(s.project) ? await bundleScopeFacet(s.project) : undefined;
      if (facet !== undefined) {
        process.stdout.write(`${s.slug}: scopes served through the supervisor, the facet packaged once (restart to pick up a module change)\n`);
      }
      // #3466: and its broker's, only with the separate opt-in (refused before any workerd started).
      const brokerFacet = s.broker ? await bundleBrokerFacet(s.project) : undefined;
      if (brokerFacet !== undefined) {
        process.stdout.write(`${s.slug}: the broker served through the supervisor too, its facet packaged once\n`);
      }
      // 25d A: the app's routes in their facet, which the entry loads itself in a local run.
      const routesFacet = facet !== undefined && servesRoutesFacet(s.project) ? await bundleRoutesFacet(s.project) : undefined;
      if (routesFacet !== undefined) process.stdout.write(`${s.slug}: routes run in their facet, packaged once\n`);
      // K-78: the signal socket is on, as the uploader binds it on a hosted app by default; `SUBSTRAT_READ_SIGNALS=off`
      // turns it off for this run. Pages poll either way, as the floor.
      const signals: Record<string, string> = process.env['SUBSTRAT_READ_SIGNALS'] === 'off' ? {} : { SUBSTRAT_READ_SIGNALS: 'on' };
      if (!('SUBSTRAT_READ_SIGNALS' in signals)) process.stdout.write(`${s.slug}: signals for reads are off\n`);
      writeFileSync(configFile, `${JSON.stringify(localConfigFor(s.project, s.secret, { ...models?.vars, ...signals }, facet, brokerFacet, routesFacet), null, 2)}\n`);
      const worker = await startWorker({
        config: configFile,
        dev: {
          server: { hostname: '127.0.0.1', port: s.innerPort },
          inspector: false,
          persist: join(s.local, 'storage'),
          watch: true,
          logLevel: 'log',
          outboundService: peers.outboundFor(s.slug),
        },
      });
      workers.push(worker);
      await Promise.race([
        worker.ready,
        new Promise((_, fail) => setTimeout(() => fail(new Error(`${s.slug}: the entry did not answer within ${READY_TIMEOUT_MS / 1000} s`)), READY_TIMEOUT_MS).unref()),
      ]);

      const stateFile = join(s.local, 'state.json');
      const { state, fresh } = loadState(stateFile);
      const writeState = () => writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
      const platform = localPlatform({
        origin: `http://127.0.0.1:${s.innerPort}`,
        secret: s.secret,
        outboxDir: s.outboxDir,
        children: state.children,
        saveChildren: (children) => {
          const before = state.children;
          state.children = [...children];
          try {
            writeState();
          } catch (e) {
            state.children = before;
            throw e;
          }
        },
        childTypes: childTypesOnce(s.project),
      });
      const clientId = clients.get(s.slug)!;
      const personas = await platform.bootstrap({ owner: state.owner, fresh, issuer, clientId, clientSecret: localSecret(), sharedIssuer: served.length > 1, contractBindings: bindings.to.get(s.slug)! });
      writeState();
      // One drain at a time: a kick that lands while one runs is answered by one more after it.
      let draining: Promise<unknown> = Promise.resolve();
      const drain = () => {
        draining = draining
          .then(() => platform.drain())
          .catch((e: unknown) => process.stderr.write(`platform drain (${s.slug}): ${e instanceof Error ? e.message : String(e)}\n`));
      };
      drain();
      sweeps.push(setInterval(drain, MAIL_SWEEP_MS));
      if (s.publicPort !== undefined) {
        const router = localRouter(s.innerPort, drain);
        routers.push(router);
        await new Promise<void>((done, fail) => {
          router.once('error', fail);
          router.listen(s.publicPort, done);
        });
      }
      lines.push(
        `${s.slug}: ${s.publicPort !== undefined ? `entry on :${s.publicPort}` : 'peer calls only'}, in workerd` +
          (served.length > 1 ? `, signing in as client '${clientId}'` : '') +
          ' — ' +
          (personas ? `${fresh ? 'seated' : 'kept'} ${personas.length} persona(s): ${personas.map((p) => p.name).join(', ')}` : 'no sample world declared: nobody is seated'),
      );
    }
    process.stdout.write(
      [`sign-in: ${issuer}`, ...lines, ...(served.length > 1 ? [`peer calls carried between ${served.map((s) => s.slug).join(', ')}`] : []),
        ...(options.recordPeers === true ? [`peer calls recorded, raw, under ${join(data, 'peer-recordings')}: give one with 'substrat environment record', which scrubs it`] : []), ''].join('\n'),
    );
    await stop;
    return 0;
  } catch (e) {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  } finally {
    for (const sweep of sweeps) clearInterval(sweep);
    for (const router of routers) router.close();
    await Promise.allSettled(workers.map((w) => w.dispose()));
    await Promise.allSettled(relays.map((r) => r.close()));
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}
