/**
 * A vertical's worker entry, rendered from its declarations (#3378, D-76).
 *
 * The pure half of `tools/entry-emit.mts`, as `renderClient` is the pure half of
 * `tools/client-emit.mts`: from resolved declarations to a string of TypeScript, with no
 * filesystem and no `process.exit`. The tool loads the vertical's model and provision module,
 * refuses a declaration they do not bear out, and hands this the names.
 *
 * ## Why it is the same chain, not a second generator
 *
 * Everything it writes is a call into the API a hand-written entry already uses: the scope class
 * from `defineScopeDO`, sign-in from `workerDoor`, the routes from `mountOperations` over the
 * operations `spec/model.ts` declares, the `/internal/*` contract from `mountPlatformSurface`. It
 * reads the same declarations the client, the surface and the migrations are emitted from, and
 * it adds none of its own beyond what an entry has to choose: the owner seat's role, the join
 * operation, the world a seeded preview holds. What runs is typed TypeScript, checked by the
 * compiler like every other file the vertical ships.
 *
 * ## What it emits
 *
 * The shape of the scaffold template's `src/worker.ts`, which was written to fit any vertical
 * whose provision module exports the same few names, plus meridian's refusal of an unknown
 * `/internal/*` verb with a 501, so a platform call never reads a 200 fallback. A vertical's own
 * HTTP routes, when it declares a `routes` module, are mounted between the door and the declared
 * operations, and the entry then exports the `Env` and `EntryRoutes` types that module is written
 * against (#3523). A vertical's own door options, when it declares a `door` module, are spread into
 * `workerDoor` beneath the ones the entry writes, typed by the `EntryDoor` the entry exports (#3524).
 * The list of what
 * the hand-written entries do, and which of it is emitted, is `docs/architecture/generated-entry.md`.
 *
 * ## Deterministic
 *
 * The output is a pure function of the config: a fixed order, `\n` line endings, and no time,
 * path or machine in it (D-76: an emitter's output is part of its contract).
 */

import {
  DEV_NODE_SCOPE_ID,
  DEV_NODE_TENANT_ID,
  PEOPLE_TTL_SECONDS,
  PLATFORM_HOST_DATA_VERSION,
  platformHostData,
  STORE_CALL_PERSON_BINDING,
  STORE_CALL_PERSON_ON,
  type PlatformHostData,
} from '@substrat-run/contracts';

/** Raised for anything the caller must fix. The CLI turns it into exit 2 and a remedy. */
export class EntryEmitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EntryEmitError';
  }
}

function fail(message: string): never {
  throw new EntryEmitError(message);
}

/** The declared operations of one module: the import specifier and the exports it holds. */
export interface EntryOperationsImport {
  /** Relative to the emitted file, ending in `.js` (`../spec/model.js`). */
  readonly from: string;
  /** Exported bags of declared operations (`todoOperations`). */
  readonly names: readonly string[];
}

/** What `renderEntry` needs, already resolved against the vertical's modules. */
export interface EntryConfig {
  /** The vertical's display name, for the file's header. */
  readonly name: string;
  /** The files the entry was emitted from, repo-relative to the vertical, for the header. */
  readonly sources: readonly string[];
  /** The provision module, relative to the emitted file: exports `MODULES`, `ROLES`, `permissions`. */
  readonly provision: string;
  /** Whether the provision module exports `envSpec` (the declared per-instance settings). */
  readonly envSpec: boolean;
  /** The declared operations whose `http` the routes are mounted from. None with `operationSurface`. */
  readonly operations: readonly EntryOperationsImport[];
  /** The role the owner seat takes; one of `ROLES`. */
  readonly ownerRole: string;
  /** The operation a person's first arrival runs with `{ displayName }`. */
  readonly join?: string;
  /** The module exporting `WORLD`, the sample a seeded preview holds. */
  readonly world?: string;
  /**
   * The module exporting `API_DOCUMENT`, served at `/api/openapi.json` and `/api/docs`. Either way the
   * reference offers the registered modules' event contract beside it, at `/api/asyncapi.json` (#3691).
   */
  readonly document?: string;
  /**
   * The app's typed client, as `renderClientFrom` renders it (#4395): the file the release holds,
   * served as it is at `/api/client.ts` behind the door `/api/openapi.json` is behind. Absent, that
   * route answers 404, and the entry is byte for byte what it was.
   */
  readonly client?: string;
  /** Whether the door serves and removes files at `/api/attachments/:attachmentId`. */
  readonly attachments?: boolean;
  /**
   * The module exporting `mountRoutes`, the vertical's HTTP routes of its own outside its declared
   * operations (#3523). Mounted after the door and before the declared operations, and handed the
   * door, the caller's stub, the routed node and `grantDeclaredShape` (the declared bootstrap shapes,
   * given now). With it the entry exports the types `Env` and `EntryRoutes`, which that module's
   * signature is written against.
   */
  readonly routes?: string;
  /**
   * The module exporting `DOOR`, the vertical's own `workerDoor` options (#3524): what `/api/me`
   * adds, invite links, the platform's member verbs. Spread into the door beneath the options the
   * entry writes, so it cannot replace those. With it the entry exports the types `Env` and
   * `EntryDoor`, which that module's `DOOR` is written against.
   */
  readonly door?: string;
  /**
   * The module exporting `configureHost(host)`, called on every host `hostFor` builds, after the
   * modules are registered (#3524): a declaration the host must carry wherever it is built, the
   * sweeper and the inline drain as much as a request, such as a connector the vertical declares.
   */
  readonly host?: string;
  /**
   * The module exporting `mcpAppRoutes(c)`, this app's register of the apps a person reaches through its
   * MCP endpoint (#4532, D-96 step 6): the master half of the MCP chain. With it the entry hands
   * `mountOperations` `mcp: { apps: door.mcpApps(mcpAppRoutes) }`, so `/api/mcp` lists `apps_search` and
   * `apps_call`, each call made over the platform's MCP line with a token the door exchanges for the
   * person's own bearer at this install's issuer. Absent, the entry is byte for byte as before. Not with
   * an entry that holds its modules as data: the register is code.
   */
  readonly mcpApps?: string;
  /**
   * The module `substrat.connectors` names, exporting `connectors` (`defineConnectors`): the providers the
   * app defines itself (#3525, vertical-connectors.md §5.1). The entry routes each event a connector
   * declares on every host it builds (`declareConnectorEvents`) and hands the value to
   * `mountPlatformSurface`, which serves the platform's calls into it. Absent, the entry is byte for byte
   * as before. An entry that holds its modules as data imports none of it: the routes facet's text carries the
   * module (`renderRoutesFacet`), each call runs in an isolate of its own (`facetConnectorCalls`, D-91), and
   * the events are routed from `connectorRouting`.
   */
  readonly connectors?: string;
  /**
   * What the script of an entry that holds its modules as data needs of `connectors`: each provider and the
   * events routed to it, read off the module's own `declarations()`. Given exactly when such an entry names one.
   */
  readonly connectorRouting?: readonly { readonly provider: string; readonly events: readonly string[] }[];
  /**
   * The key the vertical's service accounts are recorded under in the tenant's identity directory
   * (#3524), with the roles the provision module exports as `SERVICE_ROLES`: the door mints one per
   * role at provision and hands routes a stub acting as each, and the host is told them all.
   */
  readonly services?: string;
  /**
   * Where this vertical's people come from (#3161, K-63): its master and the master's resolve
   * operation (`identity.person@1`). `master` and `ttlSeconds` are the push's own `substrat.people`,
   * so the entry and the deploy manifest read one declaration. The provision module exports
   * `rolesFromMaster`, the master's role keys mapped onto this vertical's own, and the door caps a
   * call the master makes for a person to the `delegations` the registered modules declare. A
   * dependent owns no people: no `join`, and its door module may name no invites and no members.
   */
  readonly people?: EntryPeople;
  /**
   * An app that owns its people takes a call another app makes for one of them (D-96): the door is
   * handed the `delegations` the registered modules declare, and a caller one of them names on the
   * `peer` channel may read as a person this app knows. Set when such an entry is declared; absent,
   * the entry is byte for byte as before. Not with `people`, whose door takes them itself.
   */
  readonly delegations?: boolean;
  /**
   * An app that owns its people takes a call another app makes to its MCP endpoint for one of them
   * (#4532, D-96): the door is handed the `delegations` the registered modules declare as
   * `mcpDelegations`, and a caller one of them names on the `mcp` channel may call the endpoint as a
   * person this app already knows, within the keys declared for it. Set when such an entry is
   * declared; absent, the entry is byte for byte as before. Not with `people`.
   */
  readonly mcpDelegations?: boolean;
  /**
   * D-89 (row 14 step 3-2): the door is handed the `offers` the registered modules declare, so an
   * install a tenant bound here for one of the contracts, whose use of it is as the person, may read
   * for the person signed in to it with the keys the offer opens. Set when a module offers keys; absent,
   * the entry is byte for byte as before. Not with `people`, whose door takes no such call.
   */
  readonly offers?: boolean;
  /**
   * Keep each session's refresh token in the tenant's identity directory (#3161), so a route can
   * call another app as the signed-in person with `door.peerAs`: a master's half of the person
   * contract.
   */
  readonly refreshTokens?: boolean;
  /**
   * The app declares scope stores (`runtimeNeeds.scopeStores`), so its routes may call one with
   * `door.storeCall` (K-67, #3567). The door then makes such a call that names no `onBehalf` the
   * signed-in person's while the platform's `SUBSTRAT_STORE_CALL_PERSON` is `on`, and the app's
   * otherwise; while it is on, sessions keep their refresh token, which a person's call needs. Only
   * with `routes`: a store call is made from a route of the app's own.
   */
  readonly storeCalls?: boolean;
  /**
   * Open sign-up (#3378, `substrat.entry.signUp`): someone signed in whom neither the owner seat nor
   * an invite admits, with a verified address, is admitted holding `role`, and `record`, the
   * vertical's operation run once as them with no input, answers the record made for them, on which
   * the door gives the declared bootstrap shapes nobody holds yet. `admits`, another operation run
   * once as them with no input before the record, narrows who it is open to (#4578): its refusal
   * admits nobody. Absent, nobody is admitted so.
   * Written by the entry alone: a door module may not set it.
   */
  readonly signUp?: EntrySignUp;
  /**
   * Serve the scopes through the platform's supervisor (#3466, Track B, `substrat.entry.scopes:
   * "supervised"`): `ScopeDO` is `defineScopeSupervisorDO`, and the scope class over the provision
   * module's `MODULES` runs as its facet, loaded from the bundle the upload carries as `SCOPE_FACET`
   * (`renderScopeFacet`) with no network and an empty env. Absent, the entry is the scope class as
   * one object, byte for byte as before. For fresh scopes only: the class keeps its name, so an
   * object that already holds a scope is the supervisor's forward fence's to refuse, on every call.
   */
  readonly supervisor?: EntrySupervisor;
  /**
   * The app's declarations (25d A, scope-facets.md §9): what the provision module states, as data, made by
   * the kernel's `appDeclarationsOf` with the kernel the vertical pins. Given exactly when every scope runs
   * as a facet and so do the routes (`supervisor` without `newScopesOnly`, with `routesFacet`): no scope
   * class over the modules runs in the script then, so the entry imports no provision module, and builds
   * `MODULES`, `ROLES`, `permissions`, `envSpec` and `SERVICE_ROLES` from these with `declaredApp`. Its host
   * registers every module and runs no handler: a call reaching one refuses, naming the facet.
   */
  readonly declarations?: unknown;
  /**
   * The declared operations as data (25d A, scope-facets.md §9): what `mountOperations` reads off them, made
   * by `operationSurfaceOf` with the vertical-host the vertical pins, the app's `API_DOCUMENT` inside it.
   * Given exactly with `declarations`: the entry then imports neither the operations nor the document
   * module, and mounts the routes, the MCP tools and the reference from this. The input is parsed where it
   * always was, by the scope's host in the facet.
   */
  readonly operationSurface?: unknown;
  /**
   * The door module's options as data (25d A, scope-facets.md §9), made by `doorDeclarationOf` with the
   * vertical-host the vertical pins: each hook a marker the routes facet's bridge replaces. Given exactly
   * with `declarations` and `door`: the entry then imports no door module, and the routes facet runs the
   * hooks from it as before.
   */
  readonly doorDeclaration?: unknown;
  /**
   * The world module's `WORLD` as data (25d A, scope-facets.md §9), made by `worldDeclarationOf` with the
   * vertical-host the vertical pins: the cast, and whether it has a `build`. Given exactly with
   * `declarations` and `world`: the entry then imports no world module, and the routes facet runs `build`.
   */
  readonly worldDeclaration?: unknown;
}

/** What a supervised entry needs beyond the object form (#3466). */
export interface EntrySupervisor {
  /** The app's slug (`substrat.slug`): the last part of the facet's isolate id when the env names none. */
  readonly app: string;
  /**
   * Also serve the delivery broker through the platform's supervisor (#3466, `substrat.entry.broker:
   * "supervised"`): the entry exports `DeliveryBrokerDO`, whose facet is the packaged broker
   * (`brokerFacetCodeFrom`). Absent: the entry exports no broker, byte for byte as before.
   */
  readonly broker?: boolean;
  /**
   * Run both scope classes (`substrat.entry.scopes: "new-supervised"`): `ScopeDO` stays the scope class
   * as one object, so every scope it holds is served as before, and `SupervisedScopeDO` is the
   * supervisor beside it, where a scope the deployment does not hold yet starts. Absent: `ScopeDO` is
   * the supervisor, for an app with no scopes yet.
   */
  readonly newScopesOnly?: boolean;
  /**
   * Run the app's own routes in an isolate of their own (25d, alternative A,
   * `substrat.entry.routesFacet`; scope-facets.md §9): the entry no longer imports the routes module.
   * The release carries it as the routes facet (`renderRoutesFacet`), which the platform's routes
   * module loads per (release, tenant, app) with no network and an env holding two handles, and which
   * this entry loads itself in a local run (`ROUTES_FACET`). The entry exports the handles' classes,
   * registers them for the platform's routes module, builds its door over `pinnedNodeFor`, and runs the
   * door module's hooks in the facet. Needs `routes`.
   */
  readonly routesFacet?: boolean;
}

/** An open sign-up, as `renderEntry` writes it into the door (#3378). */
export interface EntrySignUp {
  /** The role a newcomer is given: one of `ROLES`, never the owner seat's. */
  readonly role: string;
  /** The operation run once as the newcomer, with no input, answering the record made for them. */
  readonly record?: string;
  /**
   * The operation run once as the newcomer, with no input, before anything is written for them
   * (#4578): they hold no role yet, so it checks nothing that needs one. A refusal admits nobody, so
   * sign-up is open only to whom the vertical's own records expect, as Todo's invites do.
   */
  readonly admits?: string;
  /**
   * A setting the provision module's `envSpec` declares, which opens (`open`, or no value) or closes
   * (`closed`) sign-up on one install. Absent, sign-up is open on every install.
   */
  readonly setting?: string;
  /**
   * A `kind: 'count'` setting the provision module's `envSpec` declares: how many new people one install
   * admits per minute (#2773). No value is no limit; `0`, and any value that is not a whole number, admits
   * nobody. Absent, nobody limits it.
   */
  readonly rateSetting?: string;
}

/** A dependent's people, as `renderEntry` writes them into the door (#3161). */
export interface EntryPeople {
  /** The master's vertical slug, `substrat.people.master`. */
  readonly master: string;
  /** The master's resolve operation, e.g. `todo/resolve-person`. */
  readonly resolve: string;
  /**
   * The master's profile operation, e.g. `todo/person-profile` (K-63): named, the door keeps each
   * admitted person's name and address as the platform's profile copy, and the scope class reads it
   * for `ctx.personProfile`. Absent, it keeps none.
   */
  readonly profile?: string;
  /** How long an answer is kept, `substrat.people.ttlSeconds`; absent is the door's ceiling. */
  readonly ttlSeconds?: number;
}

/** The names the emitted module binds itself; an operations export may not take one. */
const RESERVED = new Set([
  'Hono', 'Context', 'HTTPException', 'scopeId', 'tenantId', 'ScopeId', 'TenantId',
  'CloudflareScopeHost', 'defineScopeDO', 'defineScopeSweeperDO', 'SCOPE_SWEEPER_NAME', 'ScopeSweeperDo',
  'ScopeStub', 'defaultAttachmentExtractors', 'invocationLog', 'kickFlags', 'mountOperations',
  'mountPlatformSurface', 'problemResponse', 'readRoutedNode', 'refuse', 'refuseStatus',
  'RouterAssertionError', 'IdentityDO', 'workerDoor', 'MODULES', 'ROLES', 'permissions', 'envSpec',
  'WORLD', 'API_DOCUMENT', 'ScopeDO', 'SweeperDO', 'Env', 'Node', 'DEV_NODE', 'OWNER_ROLE_KEY',
  'ENV_SPEC', 'OPERATIONS', 'nodeFor', 'hostFor', 'sweeper', 'door', 'stub', 'app',
  'mountRoutes', 'mcpAppRoutes', 'EntryRoutes', 'DOOR', 'EntryDoor', 'WorkerDoorDeps', 'grantDeclaredShape', 'DECLARED',
  'EntityRef', 'PrincipalId', 'PermissionsInput', 'substratError', 'configureHost', 'SERVICE_ROLES',
  'connectors', 'declareConnectorEvents', 'CONNECTORS', 'connectorCallsFrom', 'connectorFacetTarget',
  'declareConnectorRouting', 'facetConnectorCalls', 'ConnectorFacetHandle',
  'rolesFromMaster', 'defineScopeSupervisorDO', 'scopeFacetCodeFrom', 'supervisedScopesFrom',
  'SupervisedScopeDO', 'DeliveryBrokerDO', 'brokerFacetCodeFrom', 'defineDeliveryBrokerSupervisorDO',
  'registerSupervisedDeliveryBroker', 'defineRoutesDoor', 'defineRoutesLiveDoor', 'localRoutesFacet',
  'registerRoutesDoor', 'routesFacetHooksFrom', 'routesScopeTarget', 'RoutesDoorCalls', 'pinnedNodeFor',
  'routesDoorHooks', 'routesFacetDispatch', 'bridgedDoorOptions', 'RoutesFacetEnv', 'RoutesFacetRoutes',
  'routedNodeFor', 'RoutesEnv', 'RoutesLiveDoor', 'RoutesDoorHandle', 'ROUTES_HOOKS', 'LOCAL_ROUTES', 'WORLD_BUILD',
  'dispatchRoutes', 'declaredApp', 'DECLARED_APP', 'readWorldDeclaration', 'routesWorldBuild', 'routesWorldTarget',
  'RoutesHooksHandle',
]);

const SLUG = /^[a-z][a-z0-9-]*$/;
const OPERATION = /^[a-z][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)+$/;
/** A declared setting key, as `envVarSpec` admits one. */
const SETTING = /^[A-Z][A-Z0-9_]*$/;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const SPECIFIER = /^\.\.?\/[A-Za-z0-9_./-]+\.js$/;

function specifier(field: string, value: string): string {
  if (!SPECIFIER.test(value) || value.includes('//')) {
    fail(`${field}: "${value}" is not a relative import ending in .js`);
  }
  return value;
}

/** A single-quoted literal, escaped as JSON escapes it: the file reads in one quote style. */
function lit(s: string): string {
  return `'${JSON.stringify(s).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;
}

/**
 * K-82, #1343 2b: host options only the platform's own apps may pass, because each makes the host
 * answer a question from the app's code that the platform otherwise answers: `declaredEntitlements`
 * would let an app call itself entitled to a module the tenant has not paid for. A generated entry
 * never emits them, whatever the app declares, and `renderEntry` refuses a config that carries one.
 * The generated platform host, when it is built, holds the same line by reading this list.
 */
export const PLATFORM_ONLY_HOST_OPTIONS: readonly string[] = ['declaredEntitlements'];

/** Render the entry module for `config`. Throws `EntryEmitError` on a config it cannot spell. */
export function renderEntry(config: EntryConfig): string {
  for (const option of PLATFORM_ONLY_HOST_OPTIONS) {
    if (option in config) fail(`${option}: a platform-only host option, never taken from an app's declarations (K-82)`);
  }
  if (config.sources.length === 0) fail('sources: name at least one file the entry is emitted from');
  if (!config.ownerRole) fail('ownerRole: name the role the owner seat takes');
  specifier('provision', config.provision);
  if (config.world !== undefined) specifier('world', config.world);
  if (config.document !== undefined) specifier('document', config.document);
  if (config.routes !== undefined) specifier('routes', config.routes);
  if (config.door !== undefined) specifier('door', config.door);
  if (config.host !== undefined) specifier('host', config.host);
  if (config.mcpApps !== undefined) specifier('mcpApps', config.mcpApps);
  if (config.connectors !== undefined) specifier('connectors', config.connectors);
  if (config.services !== undefined && !config.services.trim()) fail('services: name the key the service accounts are recorded under');
  const people = config.people;
  if (people !== undefined) {
    if (!SLUG.test(people.master)) fail(`people: "${people.master}" is not an app slug`);
    if (!OPERATION.test(people.resolve)) fail(`people: "${people.resolve}" is not an operation name (<namespace>/<name>)`);
    if (people.profile !== undefined && !OPERATION.test(people.profile)) {
      fail(`people: profile "${people.profile}" is not an operation name (<namespace>/<name>)`);
    }
    const ttl = people.ttlSeconds;
    if (ttl !== undefined && (!Number.isInteger(ttl) || ttl < 0 || ttl > PEOPLE_TTL_SECONDS)) {
      fail(`people: ttlSeconds ${ttl} is not a whole number of seconds from 0 to ${PEOPLE_TTL_SECONDS} (K-63)`);
    }
    if (config.join !== undefined) fail('people: an app that takes its people from another app owns none, so it declares no join');
  }
  if (config.delegations && people !== undefined) fail("delegations: an app that takes its people from another app hands its door the master's delegations there");
  if (config.mcpDelegations && people !== undefined) fail('mcpDelegations: an app that takes its people from another app takes no MCP call made for one of them');
  const signUp = config.signUp;
  if (signUp !== undefined) {
    if (!signUp.role) fail('signUp: name the role a newcomer is given');
    if (signUp.role === config.ownerRole) fail(`signUp: '${signUp.role}' is the owner seat's role; a newcomer never takes it`);
    if (signUp.record !== undefined && !OPERATION.test(signUp.record)) fail(`signUp: "${signUp.record}" is not an operation name (<namespace>/<name>)`);
    if (signUp.admits !== undefined && !OPERATION.test(signUp.admits)) fail(`signUp: "${signUp.admits}" is not an operation name (<namespace>/<name>)`);
    if (people !== undefined) fail('signUp: an app that takes its people from another app owns none, so it opens no sign-up');
    if (signUp.setting !== undefined && !SETTING.test(signUp.setting)) fail(`signUp: "${signUp.setting}" is not a setting key (A_KEY_LIKE_THIS)`);
    if (signUp.rateSetting !== undefined && !SETTING.test(signUp.rateSetting)) fail(`signUp: "${signUp.rateSetting}" is not a setting key (A_KEY_LIKE_THIS)`);
    if (signUp.rateSetting !== undefined && !config.envSpec) fail(`signUp: the rate setting '${signUp.rateSetting}' is one the provision module's envSpec declares, and it exports none`);
    if (signUp.setting !== undefined && !config.envSpec) fail(`signUp: the setting '${signUp.setting}' is one the provision module's envSpec declares, and it exports none`);
  }
  if (config.storeCalls && config.routes === undefined) fail('storeCalls: a store call is made from a route of the app\'s own, and it declares no routes');
  const supervisor = config.supervisor;
  if (supervisor !== undefined && !SLUG.test(supervisor.app)) fail(`supervisor: "${supervisor.app}" is not an app slug`);
  // 25d A: the routes facet is loaded through the supervisor's loader, and holds the app's routes.
  const routesFacet = supervisor?.routesFacet === true;
  if (routesFacet && config.routes === undefined) fail('supervisor: routesFacet runs the app\'s routes in their facet, and it declares no routes');
  // 25d A (§9): with every scope and the routes in their facets, the script holds the modules as data.
  const declared = routesFacet && !supervisor!.newScopesOnly;
  if (declared && config.declarations === undefined) {
    fail('declarations: every scope and the routes run in their facets, so the entry holds the modules as their declarations (appDeclarationsOf); pass them');
  }
  if (!declared && config.declarations !== undefined) {
    fail('declarations: only an entry whose scopes all run as facets (supervisor without newScopesOnly) and whose routes run in theirs (routesFacet) holds the modules as data');
  }
  // 25d A (§9): and its operations and document as data too, so the script imports none of the app's spec.
  if (declared) {
    if (config.operationSurface === undefined) fail('operationSurface: every scope and the routes run in their facets, so the entry holds the operations as data (operationSurfaceOf); pass it');
    if (config.operations.length > 0) fail('operations: an entry that holds its operations as data (operationSurface) imports none; name none');
    if (config.document !== undefined) fail('document: an entry that holds its operations as data carries the document inside operationSurface; name no module');
  } else {
    if (config.operationSurface !== undefined) fail('operationSurface: only an entry that holds its modules as data (declarations) holds its operations so');
    if (config.operations.length === 0) fail('operations: name at least one export of declared operations');
  }
  // 25d A (§9): and its door module's options, so the script imports none of the app's modules but the world (below).
  if (declared && config.door !== undefined && config.doorDeclaration === undefined) {
    fail('doorDeclaration: every scope and the routes run in their facets, so the entry holds the door module\'s options as data (doorDeclarationOf); pass them');
  }
  if (config.doorDeclaration !== undefined && !(declared && config.door !== undefined)) {
    fail('doorDeclaration: only an entry that holds its modules as data (declarations) and names a door module holds its options so');
  }
  // 25d A (§9): and its world as data, the last of the app's modules: the routes facet runs its build.
  if (declared && config.world !== undefined && config.worldDeclaration === undefined) {
    fail('worldDeclaration: every scope and the routes run in their facets, so the entry holds the world as data (worldDeclarationOf); pass it');
  }
  if (config.worldDeclaration !== undefined && !(declared && config.world !== undefined)) {
    fail('worldDeclaration: only an entry that holds its modules as data (declarations) and names a world module holds it so');
  }
  const declaredWorld = declared && config.world !== undefined;
  // `configureHost` is the app's code, run on every host the script builds, beside every binding it holds.
  if (declared && config.host !== undefined) {
    fail('host: an entry whose scopes and routes all run in their facets runs none of the app\'s code in the script, and configureHost is code; declare what it configures instead');
  }
  // `rolesFromMaster` is code: a dependent's people are not data yet.
  if (declared && config.mcpApps !== undefined) {
    fail('mcpApps: an entry whose scopes and routes all run in their facets runs none of the app\'s code in the script, and mcpAppRoutes is code; declare no mcpApps with routesFacet');
  }
  // D-91: the connectors' code is in the routes facet's text; the script holds their routing as data.
  const declaredConnectors = declared && config.connectors !== undefined;
  if (declaredConnectors && config.connectorRouting === undefined) {
    fail("connectorRouting: every scope and the routes run in their facets, so the entry holds its connectors' providers and events as data; pass them");
  }
  if (config.connectorRouting !== undefined && !declaredConnectors) {
    fail('connectorRouting: only an entry that holds its modules as data (declarations) and names a connectors module holds its routing so');
  }
  if (declared && people !== undefined) fail('people: an entry that holds its modules as data cannot map the master\'s roles yet (rolesFromMaster is code); declare no people with routesFacet');
  const exportsEnv = config.routes !== undefined || config.door !== undefined;

  const seen = new Set<string>();
  for (const imp of config.operations) {
    specifier('operations', imp.from);
    if (imp.names.length === 0) fail(`operations: ${imp.from} names no export`);
    for (const n of imp.names) {
      if (!IDENTIFIER.test(n)) fail(`operations: "${n}" is not an identifier`);
      if (RESERVED.has(n)) fail(`operations: "${n}" is a name the entry binds itself; re-export it under another`);
      if (seen.has(n)) fail(`operations: "${n}" is named twice`);
      seen.add(n);
    }
  }
  const names = config.operations.flatMap((i) => i.names);

  const out: string[] = [];
  const line = (s = '') => out.push(s);

  line(`// GENERATED by tools/entry-emit.mts from ${config.sources.join(', ')} — do not edit by hand.`);
  line('/**');
  line(` * ${config.name}'s worker entry: the module \`substrat push\` names as \`runtimeNeeds.entry\`.`);
  line(' *');
  line(' * Emitted from the declarations named above (#3378, D-76), so it changes when they do and is');
  line(' * re-emitted with `pnpm lint:entry`. What it covers and what it does not yet is');
  line(' * docs/architecture/generated-entry.md. The platform entry stays in front of it.');
  line(' */');
  line("import { Hono } from 'hono';");
  line("import type { Context } from 'hono';");
  line("import { HTTPException } from 'hono/http-exception';");
  if (config.routes !== undefined) {
    line('import {');
    line('  scopeId,');
    line('  substratError,');
    line('  tenantId,');
    line('  type EntityRef,');
    line('  type PermissionsInput,');
    line('  type PrincipalId,');
    line('  type ScopeId,');
    line('  type TenantId,');
    line("} from '@substrat-run/contracts';");
  } else {
    line("import { scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';");
  };
  line('import {');
  line('  CloudflareScopeHost,');
  if (supervisor === undefined || supervisor.newScopesOnly) line('  defineScopeDO,');
  if (supervisor !== undefined) line('  defineScopeSupervisorDO,');
  line('  defineScopeSweeperDO,');
  line('  SCOPE_SWEEPER_NAME,');
  if (supervisor !== undefined) line('  scopeFacetCodeFrom,');
  if (supervisor?.newScopesOnly) line('  supervisedScopesFrom,');
  if (supervisor?.broker) {
    line('  brokerFacetCodeFrom,');
    line('  defineDeliveryBrokerSupervisorDO,');
    line('  registerSupervisedDeliveryBroker,');
  }
  if (routesFacet) {
    line('  defineRoutesDoor,');
    line('  defineRoutesLiveDoor,');
    line('  localRoutesFacet,');
    line('  registerRoutesDoor,');
    line('  routesFacetHooksFrom,');
    line('  routesScopeTarget,');
    if (declaredWorld) line('  routesWorldTarget,');
    if (declaredConnectors) line('  connectorCallsFrom,');
    if (declaredConnectors) line('  connectorFacetTarget,');
  }
  line('  type ScopeSweeperDo,');
  line("} from '@substrat-run/adapter-cloudflare';");
  line(`import ${declared ? '{ declaredApp, type ScopeStub }' : 'type { ScopeStub }'} from '@substrat-run/kernel';`);
  line("import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';");
  line('import {');
  line('  invocationLog,');
  line('  kickFlags,');
  line('  mountOperations,');
  line('  mountPlatformSurface,');
  line('  problemResponse,');
  if (declared && config.door !== undefined) line('  readDoorDeclaration,');
  if (declared) line('  readOperationSurface,');
  if (declaredWorld) line('  readWorldDeclaration,');
  line('  readRoutedNode,');
  line('  refuse,');
  line('  refuseStatus,');
  line('  RouterAssertionError,');
  line("} from '@substrat-run/vertical-host';");
  line(
    `import { IdentityDO, workerDoor${config.door !== undefined ? ', type WorkerDoorDeps' : ''} } from '@substrat-run/vertical-host/worker-door';`,
  );
  if (!declared) {
    line(
      `import { MODULES, ROLES, ${config.services !== undefined ? 'SERVICE_ROLES, ' : ''}${people !== undefined ? 'rolesFromMaster, ' : ''}${config.envSpec ? 'envSpec, ' : ''}permissions } from ${lit(config.provision)};`,
    );
  }
  for (const imp of config.operations) line(`import { ${imp.names.join(', ')} } from ${lit(imp.from)};`);
  if (config.document !== undefined) line(`import { API_DOCUMENT } from ${lit(config.document)};`);
  if (config.world !== undefined && !declaredWorld) line(`import { WORLD } from ${lit(config.world)};`);
  if (routesFacet) {
    line(
      `import { ${config.door !== undefined ? 'bridgedDoorOptions, ' : ''}${declaredConnectors ? 'declareConnectorRouting, facetConnectorCalls, ' : ''}pinnedNodeFor, RoutesDoorCalls, routesDoorHooks, routesFacetDispatch${declaredWorld ? ', routesWorldBuild' : ''}${config.door !== undefined || declaredWorld ? ', type RoutesHooksHandle' : ''}${declaredConnectors ? ', type ConnectorFacetHandle' : ''} } from '@substrat-run/vertical-host/routes-door';`,
    );
    line("import type { RoutesFacetEnv, RoutesFacetRoutes } from '@substrat-run/vertical-host/routes-facet';");
  } else if (config.routes !== undefined) {
    line(`import { mountRoutes } from ${lit(config.routes)};`);
  }
  if (config.door !== undefined && !declared) line(`import { DOOR } from ${lit(config.door)};`);
  if (config.host !== undefined) line(`import { configureHost } from ${lit(config.host)};`);
  if (config.mcpApps !== undefined) line(`import { mcpAppRoutes } from ${lit(config.mcpApps)};`);
  if (config.connectors !== undefined && !declaredConnectors) {
    line("import { declareConnectorEvents } from '@substrat-run/vertical-host/connectors';");
    line(`import { connectors } from ${lit(config.connectors)};`);
  }
  line();
  if (declared) {
    line('/**');
    line(` * The app as its declarations state it (25d A, scope-facets.md §9), made from ${config.provision.replace(/\.js$/, '')} by the`);
    line(' * kernel it pins (`appDeclarationsOf`). Every scope and the routes run in their facets, so this script');
    line(' * registers each module with its host and runs none of their code: a handler, a consumer or a hook');
    line(' * reached here refuses, naming the facet.');
    line(' */');
    line(`const DECLARED_APP = declaredApp(${JSON.stringify(config.declarations, null, 2)});`);
    line('const MODULES = DECLARED_APP.modules;');
    line('const permissions = DECLARED_APP.permissions;');
    line('const ROLES = [...permissions.roles];');
    if (config.envSpec) line('const envSpec = DECLARED_APP.envSpec;');
    if (config.services !== undefined) line('const SERVICE_ROLES = DECLARED_APP.serviceRoles ?? [];');
    line();
    line('/**');
    line(' * The declared operations as data (25d A): their routes, what their schemas say about each route, the MCP');
    line(' * tools and the API document, made by the vertical-host it pins (`operationSurfaceOf`). The script mounts');
    line(" * them from this and imports none of the app's spec; the scope's host parses each input in the facet.");
    line(' */');
    line(`const OPERATIONS = readOperationSurface(${JSON.stringify(config.operationSurface, null, 2)});`);
    line();
    if (declaredConnectors) {
      line('/**');
      line(` * The providers the app defines itself, and the events routed to each, read from ${config.connectors!.replace(/\.js$/, '')}. Its`);
      line(' * code is in the routes facet\'s text and runs in an isolate of its own, never in this script.');
      line(' */');
      line(`const CONNECTORS = ${JSON.stringify(config.connectorRouting!.map(({ provider, events }) => ({ provider, events })), null, 2)};`);
      line();
    }
  }
  // K-63: the read of the profile copy, the same for the scope class and for the supervisor, which makes
  // it for a facet (its env is empty).
  const profileRead = () => {
    line('  // `ctx.personProfile` reads the platform\'s profile copy from the tenant\'s identity directory (K-63).');
    line('  personProfiles: (env: Env, at) => env.AUTH.get(env.AUTH.idFromName(at.tenantId)).personProfile(at.scopeId, at.principal),');
  };
  const supervisorClass = (name: string, app: string) => {
    if (people?.profile !== undefined) {
      line(`export const ${name} = defineScopeSupervisorDO({`);
      line('  code: scopeFacetCodeFrom,');
      line(`  app: ${lit(app)},`);
      profileRead();
      line('});');
    } else {
      line(`export const ${name} = defineScopeSupervisorDO({ code: scopeFacetCodeFrom, app: ${lit(app)} });`);
    }
  };
  const objectScopeClass = () => {
    line('/** The scope class: the kernel, the published modules and this app, on one database per scope. */');
    if (people?.profile !== undefined) {
      line('export const ScopeDO = defineScopeDO(MODULES, {}, {');
      line('  permissions,');
      profileRead();
      line('});');
    } else {
      line('export const ScopeDO = defineScopeDO(MODULES, {}, { permissions });');
    }
  };
  if (supervisor !== undefined && supervisor.newScopesOnly) {
    objectScopeClass();
    line();
    line('/**');
    line(' * The same scope class behind the platform\'s supervisor (#3466, Track B), where a scope this deployment');
    line(' * does not hold yet starts: the supervisor takes every call, holds the alarm and the live-read sockets,');
    line(' * and runs the class above as its facet, loaded from the bundle `SCOPE_FACET` carries with no network');
    line(' * and an empty env. A scope `ScopeDO` holds stays there (docs/architecture/scope-facets.md).');
    line(' */');
    supervisorClass('SupervisedScopeDO', supervisor.app);
  } else if (supervisor !== undefined) {
    line('/**');
    line(' * The scope class: the platform\'s supervisor (#3466, Track B). It takes every call, holds the alarm');
    line(' * and the live-read sockets, and runs the kernel, the published modules and this app as its facet, loaded');
    line(' * from the bundle `SCOPE_FACET` carries with no network and an empty env. Fresh scopes only: an');
    line(' * object that already holds a scope is refused on every call (docs/architecture/scope-facets.md).');
    line(' */');
    supervisorClass('ScopeDO', supervisor.app);
  } else {
    objectScopeClass();
  }
  if (supervisor?.broker) {
    line();
    line('/**');
    line(' * The delivery broker, served through the platform\'s supervisor too (#3466): it holds the alarm and');
    line(' * the platform\'s bindings, and runs the packaged broker as its facet, with no network and an empty');
    line(' * env. A local run binds it as SUBSTRAT_DELIVERY_BROKER; an upload supplies the platform\'s broker');
    line(' * class, which forwards to it once registered. The relay\'s scope ends run over this app\'s modules.');
    line(' */');
    line(`export const DeliveryBrokerDO = defineDeliveryBrokerSupervisorDO({`);
    line(`  code: brokerFacetCodeFrom,`);
    line(`  app: ${lit(supervisor.app)},`);
    line(`  relayHost: { modules: MODULES, permissions },`);
    line(`});`);
    if (supervisor.newScopesOnly) {
      line('// Both scope classes: a broker object that already holds rows stays an object; every other runs here.');
      line('registerSupervisedDeliveryBroker(DeliveryBrokerDO, { keepObjectBrokers: true });');
    } else {
      line('registerSupervisedDeliveryBroker(DeliveryBrokerDO);');
    }
  }
  line();
  line('/** The tenant\'s identity directory. Re-exported: workerd reads a class from the entry\'s exports. */');
  line('export { IdentityDO };');
  line();
  line('/** The deployment\'s own timer (#461): runs each provisioned scope\'s due work. */');
  line('export const SweeperDO = defineScopeSweeperDO<Env>({');
  line('  versionId: (env) => env.SUBSTRAT_VERSION_ID ?? null,');
  line('  intervalMs: 120_000,');
  line('  host: hostFor,');
  line('});');
  line();
  if (exportsEnv) {
    const readers = [config.routes !== undefined ? 'routes' : null, config.door !== undefined ? 'door' : null].filter(Boolean);
    line(`/** The bindings this entry runs with. Exported for the ${readers.join(' and ')} module${readers.length > 1 ? 's, which are' : ', which is'} written against it. */`);
  }
  line(`${exportsEnv ? 'export ' : ''}interface Env {`);
  line('  /** Injected at deploy (#1242); absent locally. */');
  line('  SUBSTRAT_VERSION_ID?: string;');
  line('  SCOPE: DurableObjectNamespace;');
  if (supervisor?.newScopesOnly) {
    line('  /** `SupervisedScopeDO`, where a scope this deployment does not hold yet starts. Bound by the push; absent once `SCOPE` is that class. */');
    line('  SCOPE_SUPERVISED?: DurableObjectNamespace;');
  }
  if (supervisor !== undefined) {
    line('  /** The Worker Loader the supervisor loads the scope\'s facet through (#3466). */');
    line('  SCOPE_LOADER: WorkerLoader;');
    line('  /** The facet bundle as text: the scope class over this app\'s modules, never imported here. */');
    line('  SCOPE_FACET?: string;');
  }
  if (routesFacet) {
    line('  /** The routes facet\'s bundle as text, in a local run only: an upload carries it as a module of the release. */');
    line('  ROUTES_FACET?: string;');
  }
  if (supervisor?.broker) {
    line('  /** The packaged broker facet as text, never imported here (#3466). */');
    line('  SUBSTRAT_BROKER_FACET?: string;');
    line('  SUBSTRAT_DELIVERY_BROKER?: DurableObjectNamespace;');
  }
  line('  SWEEPER: DurableObjectNamespace;');
  line('  AUTH: DurableObjectNamespace<IdentityDO>;');
  line('  /** Local `wrangler dev` only: fall back to DEV_NODE when no router asserted a node. */');
  line('  ALLOW_DEV_NODE?: string;');
  line('  ROUTER_SECRET?: string;');
  line('  PLATFORM_SECRET?: string;');
  if (config.storeCalls) {
    line(`  /** The platform's switch (K-67): \`${STORE_CALL_PERSON_ON}\` makes a route's store call the signed-in person's. Bound at upload. */`);
    line(`  ${STORE_CALL_PERSON_BINDING}?: string;`);
  }
  line('}');
  line();
  line('interface Node {');
  line('  tenantId: TenantId;');
  line('  scopeId: ScopeId;');
  line('}');
  line();
  if (routesFacet) {
    line('/** The env a route has in its facet (25d A): the platform\'s two handles, and no binding of this script\'s. */');
    line('export type RoutesEnv = RoutesFacetEnv;');
    line();
    line('/**');
    line(' * What the routes this app declares are handed in their facet (25d A): the door, the caller\'s stub, the');
    line(' * routed node and `grantDeclaredShape`, each a call to the platform\'s door through its handle.');
    line(' */');
    line('export type EntryRoutes = RoutesFacetRoutes<RoutesEnv>;');
    line();
  } else if (config.routes !== undefined) {
    line('/** What the routes this app declares are handed (#3523): the same door the declared operations go through. */');
    line('export interface EntryRoutes {');
    line('  /** Sign-in and the caller: their scope, their files, the scope\'s settings, a call to another app as them. */');
    line('  readonly door: typeof door;');
    line('  /** The caller\'s scope stub, flagged as the declared operations\' stubs are. 401 for nobody. */');
    line('  readonly stub: typeof stub;');
    line('  /** The routed (tenant, scope), from the router\'s verified assertion. */');
    line('  readonly nodeFor: typeof nodeFor;');
    line('  /** Give a person the bootstrap shapes the provision module declares on a record, now rather than never. */');
    line('  readonly grantDeclaredShape: typeof grantDeclaredShape;');
    line('}');
    line();
  }
  if (config.door !== undefined) {
    // `people`, `delegations`, `offers` and `refreshTokens` are the entry's to write from the declaration, never the module's.
    // A dependent owns no people (#3161), so its module may name no invite and no member verb either:
    // a compile error here, rather than `workerDoor` throwing as the worker starts.
    // `signUp` too (#3378): who may let themselves in is the reviewed declaration's to say, never a module's.
    const omitted = ['directory', 'nodeFor', 'hostFor', 'envSpec', 'join', 'world', 'attachments', 'services', 'people', 'delegations', 'offers', 'refreshTokens', 'signUp'];
    if (people !== undefined) omitted.push('invites', 'inviteLinks', 'members');
    // Who a route's store call is for follows the platform's switch, never a module (K-67).
    // And under the routes facet a module hands the door no code but its hooks, which run in the facet (25d A).
    if (config.storeCalls || routesFacet) omitted.push('storeCalls');
    // Who may call the MCP endpoint for a person is the modules' declaration, never a door module's (#4532).
    if (config.mcpDelegations) omitted.push('mcpDelegations');
    line('/** What this app\'s door module adds (#3524): the door\'s options this entry does not write itself. */');
    line(`export type EntryDoor = Omit<WorkerDoorDeps<Env>, ${omitted.map((k) => `'${k}'`).join(' | ')}>;`);
    line();
    if (declared) {
      line('/**');
      line(` * The door module\'s options as data (25d A), read from ${config.door.replace(/\.js$/, '')} by the vertical-host it pins`);
      line(" * (`doorDeclarationOf`). Each hook is a marker the routes facet's bridge replaces (`bridgedDoorOptions`):");
      line(' * the facet runs the hooks, and this script imports none of the module.');
      line(' */');
      line(`const DOOR = readDoorDeclaration<EntryDoor>(${JSON.stringify(config.doorDeclaration, null, 2)});`);
      line();
    }
  }
  line('/** An address for an un-routed local request, never an identity. Only under ALLOW_DEV_NODE. */');
  line('const DEV_NODE: Node = {');
  // The one copy `substrat serve` provisions too (#3525).
  line(`  tenantId: tenantId.parse(${lit(DEV_NODE_TENANT_ID)}),`);
  line(`  scopeId: scopeId.parse(${lit(DEV_NODE_SCOPE_ID)}),`);
  line('};');
  line();
  line(`const OWNER_ROLE_KEY = ${lit(config.ownerRole)};`);
  line();
  line('/** The routed (tenant, scope): from a verified router assertion, or the dev node. */');
  line(`function ${routesFacet ? 'routedNodeFor' : 'nodeFor'}(req: Request, env: Env): Node {`);
  line('  let routed;');
  line('  try {');
  line("    routed = readRoutedNode(req.headers, { expectedSecret: env.ROUTER_SECRET, allowUnsigned: env.ALLOW_DEV_NODE === 'true' });");
  line('  } catch (e) {');
  line('    if (e instanceof RouterAssertionError) throw new HTTPException(400, { message: e.message });');
  line('    throw e;');
  line('  }');
  line('  if (routed) return { tenantId: routed.tenantId, scopeId: routed.scopeId };');
  line("  if (env.ALLOW_DEV_NODE === 'true') return DEV_NODE;");
  line("  throw new HTTPException(503, { message: 'no scope was asserted for this request (missing router assertion)' });");
  line('}');
  line();
  if (routesFacet) {
    line('/** The routed node, or the one the door handle pinned on a request it made for the routes facet (25d A). */');
    line('const nodeFor = pinnedNodeFor<Env>(routedNodeFor);');
    line();
  }
  line('/** The host every route, the sweeper and the platform surface build. Exported for a workerd suite. */');
  line('export function hostFor(env: Env): CloudflareScopeHost {');
  if (config.services !== undefined) {
    line('  const host = new CloudflareScopeHost({');
    line('    scope: env.SCOPE,');
    line('    attachmentExtractors: defaultAttachmentExtractors(),');
    line('    permissions,');
    if (supervisor?.newScopesOnly) {
      line('    ...supervisedScopesFrom(env),');
    }
    line('    // The service accounts the door minted, so a reconcile does not count them as people (#1896).');
    line('    servicePrincipals: (tenantId, scopeId) => door.servicePrincipals(env, { tenantId, scopeId }),');
    line('  });');
  } else if (supervisor?.newScopesOnly) {
    line('  const host = new CloudflareScopeHost({');
    line('    scope: env.SCOPE,');
    line('    attachmentExtractors: defaultAttachmentExtractors(),');
    line('    permissions,');
    line('    ...supervisedScopesFrom(env),');
    line('  });');
  } else {
    line('  const host = new CloudflareScopeHost({ scope: env.SCOPE, attachmentExtractors: defaultAttachmentExtractors(), permissions });');
  }
  line('  for (const m of MODULES) host.registerModule(m);');
  if (config.connectors !== undefined) {
    line('  // The events this app\'s own connectors take, for routing only: the platform dispatches each delivery.');
    line(declaredConnectors ? '  declareConnectorRouting(host, CONNECTORS);' : '  declareConnectorEvents(host, connectors);');
  }
  if (config.host !== undefined) line('  configureHost(host);');
  line('  return host;');
  line('}');
  line();
  line('function sweeper(env: Env): DurableObjectStub & ScopeSweeperDo {');
  line('  return env.SWEEPER.get(env.SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as DurableObjectStub & ScopeSweeperDo;');
  line('}');
  line();
  if (routesFacet) {
    line('/**');
    line(' * The routes facet a local run loads itself (25d A): an upload\'s platform routes module loads it instead,');
    line(' * and publishes the door hooks\' way in (`routesFacetHooksFrom`), which is how this entry tells the two apart.');
    line(' */');
    line(`const LOCAL_ROUTES = localRoutesFacet({ app: ${lit(supervisor!.app)}, live: 'RoutesLiveDoor', door: 'RoutesDoorHandle' });`);
    line();
    if (config.door !== undefined) {
      line('/** The door module\'s hooks, run in the routes facet over the scope the door opened for the caller. */');
      line('const ROUTES_HOOKS = routesDoorHooks({');
      // The adapter knows the facet's hooks by name only (`RoutesHooksLike`); what they answer is vertical-host's.
      line('  hooksFor: (tenant, scope) => (routesFacetHooksFrom() ?? LOCAL_ROUTES.hooks)(tenant, scope) as RoutesHooksHandle,');
      line('  target: routesScopeTarget,');
      line('});');
      line();
    }
    if (declaredWorld) {
      line('/**');
      line(` * The world as data (25d A), read from ${config.world!.replace(/\.js$/, '')} by the vertical-host it pins (\`worldDeclarationOf\`):`);
      line(' * the cast this script seats, and whether the module has a `build`, which the routes facet runs over the');
      line(' * world the platform is seating (`routesWorldBuild`). This script imports none of the module.');
      line(' */');
      line(`const WORLD = readWorldDeclaration(${JSON.stringify(config.worldDeclaration, null, 2)});`);
      line();
      line('/** The world\'s `build`, run in the routes facet of the tenant being seated. */');
      line('const WORLD_BUILD = routesWorldBuild({');
      line('  hooksFor: (tenant, scope) => (routesFacetHooksFrom() ?? LOCAL_ROUTES.hooks)(tenant, scope) as RoutesHooksHandle,');
      line('  target: routesWorldTarget,');
      line('});');
      line();
    }
  }
  line('const door = workerDoor<Env>({');
  // Beneath what the entry writes, so the module adds options and replaces none.
  if (config.door !== undefined) {
    line(routesFacet ? '  ...bridgedDoorOptions(DOOR satisfies EntryDoor, ROUTES_HOOKS),' : '  ...(DOOR satisfies EntryDoor),');
  }
  line('  directory: (env, node) => env.AUTH.get(env.AUTH.idFromName(node.tenantId)),');
  line('  nodeFor,');
  line('  hostFor,');
  line(`  envSpec: ${config.envSpec ? 'envSpec' : '[]'},`);
  if (config.join !== undefined) line(`  join: (scope, who) => scope.invoke(${lit(config.join)}, { displayName: who.display }),`);
  if (declaredWorld) {
    line('  world: { personas: WORLD.personas },');
    line('  ...(WORLD.build ? { worldBuild: WORLD_BUILD } : {}),');
  } else if (config.world !== undefined) line('  world: WORLD,');
  if (config.attachments) line('  attachments: true,');
  if (config.services !== undefined) line(`  services: { roles: SERVICE_ROLES, record: ${lit(config.services)} },`);
  if (people !== undefined) {
    line('  // Its people are the master\'s (#3161): a person signed in here is let in as the master answers.');
    line('  people: {');
    line(`    master: ${lit(people.master)},`);
    line(`    resolveOperation: ${lit(people.resolve)},`);
    if (people.profile !== undefined) {
      line('    // Each person\'s name and address, kept by the platform beside their login and erased with it (K-63).');
      line(`    profileOperation: ${lit(people.profile)},`);
    }
    line('    roles: rolesFromMaster,');
    if (people.ttlSeconds !== undefined) line(`    ttlSeconds: ${people.ttlSeconds},`);
    line('    // What the master may do here for a person, as this version declares it: the token is capped to it.');
    line('    delegations: MODULES.flatMap((m) => m.manifest.delegations ?? []),');
    line('  },');
  }
  if (config.delegations) {
    line('  // A call another app makes for a person (D-96): who may make one, and for which keys, as the modules');
    line('  // declare it. The person is who this app\'s own directory knows, and the call only reads.');
    line('  delegations: MODULES.flatMap((m) => m.manifest.delegations ?? []),');
  }
  if (config.mcpDelegations) {
    line('  // A call another app makes to this app\'s MCP endpoint for a person (#4532, D-96): who may make one,');
    line('  // and for which keys, as the modules declare it on the `mcp` channel. Only on that endpoint, and only');
    line('  // as a person this app\'s own directory knows.');
    line('  mcpDelegations: MODULES.flatMap((m) => m.manifest.delegations ?? []),');
  }
  if (config.offers) {
    line('  // A call an install bound here makes for a person whose use is as the person (D-89): the keys each');
    line('  // contract this app offers opens, as the modules declare it. It only reads, unless one owner holds');
    line('  // both apps (D-96).');
    line('  offers: MODULES.flatMap((m) => m.manifest.offers ?? []),');
  }
  if (signUp !== undefined) {
    line('  // Open sign-up (#3378): someone signed in whom nothing else admits, with a verified address, is let in');
    line(`  // holding this role${signUp.record !== undefined ? ', and given the declared shapes on the record this operation makes for them' : ''}.`);
    if (signUp.admits !== undefined) line(`  // Open only to whom ${signUp.admits} admits: its refusal lets nobody in (#4578).`);
    if (signUp.setting !== undefined) line(`  // Each install opens or closes it with its ${signUp.setting} setting: \`open\` (or no value) or \`closed\`.`);
    if (signUp.rateSetting !== undefined) line(`  // Each install limits its newcomers per minute with its ${signUp.rateSetting} setting: no value is no limit, 0 admits nobody (#2773).`);
    const rate = signUp.rateSetting !== undefined ? `, rateSetting: ${lit(signUp.rateSetting)}` : '';
    const admits = signUp.admits !== undefined ? `, admits: (scope) => scope.invoke(${lit(signUp.admits)})` : '';
    const record = signUp.record !== undefined ? `, record: (scope) => scope.invoke(${lit(signUp.record)})` : '';
    const setting = signUp.setting !== undefined ? `, setting: ${lit(signUp.setting)}` : '';
    line(`  signUp: { role: ${lit(signUp.role)}${admits}${record}${setting}${rate} },`);
  }
  if (config.refreshTokens) {
    line('  // Each session keeps its refresh token, so a route can call another app as the person (`door.peerAs`).');
    line('  refreshTokens: true,');
  }
  if (config.storeCalls) {
    line('  // K-67: a store call from a route of this app\'s own is the signed-in person\'s once the platform turns it on,');
    line('  // and the app\'s until then. While it is on, sessions keep the refresh token a person\'s call needs.');
    line(`  storeCalls: (env) => (env.${STORE_CALL_PERSON_BINDING} === ${lit(STORE_CALL_PERSON_ON)} ? 'person' : 'app'),`);
  }
  line('});');
  line();
  line('/** The caller\'s scope stub, flagged so a committed intent or export is drained in seconds. 401 if nobody. */');
  line('function stub(c: Context<{ Bindings: Env }>): Promise<ScopeStub> {');
  line('  return door.scope(c, { ...kickFlags((name, value) => c.header(name, value)) });');
  line('}');
  line();
  if (config.routes !== undefined) {
    line('/** The provision module\'s declaration, read as the type every app\'s satisfies. */');
    line('const DECLARED: PermissionsInput = permissions;');
    line();
    line('/**');
    line(' * Give `principal` every shape the provision module declares `bootstrap` with a table holder on');
    line(' * `entity`\'s type (#2071), for a record a route has just linked to them, each as the reconcile');
    line(' * treats it. The platform\'s reconcile tops a holder up but gives a shape to nobody who does not');
    line(' * hold it yet, so without this a person linked after the shapes were first reconciled would never');
    line(' * hold them. Only those declared shapes, only on that type, and only for a signed-in caller: a');
    line(' * route gives nothing else this way.');
    line(' */');
    line('async function grantDeclaredShape(c: Context<{ Bindings: Env }>, entity: EntityRef, principal: PrincipalId): Promise<void> {');
    line('  await door.scope(c);');
    line("  const shapes = (DECLARED.entityGrants ?? []).filter((s) => s.bootstrap && typeof s.holder === 'object' && s.entityType === entity.entityType);");
    line("  if (shapes.length === 0) throw substratError('forbidden', `no bootstrap shape with a table holder is declared for '${entity.entityType}'`);");
    line('  const host = hostFor(c.env);');
    line('  const { scopeId } = nodeFor(c.req.raw, c.env);');
    line('  for (const shape of shapes) await host.grantEntityShapeLocal(scopeId, principal, entity, shape.permissions);');
    line('}');
    line();
  }
  if (routesFacet) {
    line('/** The routes facet\'s live-read handle (25d A): a fetcher, pinned to the tenant by its props. */');
    line('export const RoutesLiveDoor = defineRoutesLiveDoor<Env>((env) => hostFor(env).liveReads);');
    line();
    line('/** The routes facet\'s door handle (25d A): this door, on requests whose node it pins to the tenant in its props. */');
    line('export const RoutesDoorHandle = defineRoutesDoor<Env>((env, tenant, ctx) => new RoutesDoorCalls(door, env, tenant, ctx, { grantDeclaredShape }));');
    line();
    line('// The platform\'s routes module forwards the handles it makes to these.');
    line('registerRoutesDoor({ live: RoutesLiveDoor, door: RoutesDoorHandle });');
    line();
    line('/** A local run\'s dispatch to the routes facet; deployed, the platform\'s routes module has dispatched already. */');
    line('const dispatchRoutes = routesFacetDispatch<Env>({ nodeFor, facet: (_c, node) => LOCAL_ROUTES.fetcher(node.tenantId) });');
    line();
  }
  line('const app = new Hono<{ Bindings: Env }>();');
  line();
  line('// FIRST: Hono composes in registration order, so a route above this line would go unlogged.');
  line('app.use(');
  line("  '*',");
  line('  invocationLog<Env>({');
  line('    routerSecret: (env) => env.ROUTER_SECRET,');
  line("    allowUnsigned: (env) => env.ALLOW_DEV_NODE === 'true',");
  line('  }),');
  line(');');
  line();
  line('door.mount(app);');
  line();
  if (routesFacet) {
    // Behind the door, as `mountRoutes` is: the door's own paths are never the routes' (#4743 review).
    line('// The app\'s own routes, in their facet: behind the door, ahead of the declared operations. Deployed,');
    line('// the platform\'s routes module has asked them already, before this script\'s code ran.');
    line('app.use(\'*\', (c, next) => (routesFacetHooksFrom() === undefined ? dispatchRoutes(c, next) : next()));');
    line();
  }
  line('app.onError((err, c) => problemResponse(c, err));');
  if (config.routes !== undefined && !routesFacet) {
    line('// The app\'s own routes: behind the door, ahead of the declared operations and the catch-alls.');
    line('mountRoutes(app, { door, stub, nodeFor, grantDeclaredShape });');
  }
  const bag = declared ? 'OPERATIONS' : names.length === 1 ? names[0] : `{ ${names.map((n) => `...${n}`).join(', ')} }`;
  // The reference at /api/docs offers the modules' event contract beside the HTTP one (#3691): the
  // modules the host registers, as `tools/asyncapi-emit.mts` reads them for the checked-in contract.
  const document = config.document !== undefined ? 'document: API_DOCUMENT, ' : '';
  if (config.client !== undefined) {
    line('/** The typed client the release holds (`substrat client`), served at /api/client.ts behind the sign-in (#4395). */');
    line(`const CLIENT_SOURCE = ${JSON.stringify(config.client)};`);
  }
  const client = config.client !== undefined ? 'client: CLIENT_SOURCE, ' : '';
  if (config.mcpApps !== undefined) {
    line('// The person\'s other apps at /api/mcp (#4532): `apps_search` and `apps_call` over this app\'s register, each');
    line('// call made over the platform\'s MCP line with a token the door exchanges for the person\'s own bearer.');
  }
  const mcp = config.mcpApps !== undefined ? ', mcp: { apps: door.mcpApps(mcpAppRoutes) }' : '';
  line(`mountOperations(app, ${bag}, stub, { docs: { ${document}${client}modules: permissions.modules }, reads: true${mcp} });`);
  line();
  line('mountPlatformSurface<Env>(app, {');
  line('  platformSecret: (env) => env.PLATFORM_SECRET,');
  line('  hostFor,');
  if (declaredConnectors) {
    line('  // Each call into one of them, run in the isolate that holds its code, with what this script made for that call.');
    line('  connectorCalls: facetConnectorCalls({');
    line('    isolateFor: (of) => (connectorCallsFrom() ?? LOCAL_ROUTES.connectors)(of) as ConnectorFacetHandle,');
    line('    target: connectorFacetTarget,');
    line('  }),');
  } else if (config.connectors !== undefined) line('  connectors,');
  line('  roles: ROLES,');
  line('  ownerRoleKey: OWNER_ROLE_KEY,');
  line('  ...door.platform,');
  line('  onProvision: async (env, b) => {');
  line('    const seat = await door.platform.onProvision(env, b);');
  line('    await sweeper(env).noteScope(b.tenantId, b.scopeId);');
  line('    return seat;');
  line('  },');
  line('  onDeleteScope: async (env, s, tenantId) => {');
  line('    await door.platform.onDeleteScope(env, s, tenantId);');
  line('    await sweeper(env).forgetScope(s);');
  line('  },');
  line('});');
  line();
  line('// Any other platform verb is unimplemented: a 501, never a 200 fallback the platform would misread.');
  line("app.all('/internal/*', (c) => refuseStatus(c, 501, `not implemented: ${c.req.method} ${new URL(c.req.url).pathname}`));");
  line("app.all('*', (c) => refuse(c, 'not_found', `unknown route: ${new URL(c.req.url).pathname}`));");
  line();
  line('export default app;');
  return `${out.join('\n')}\n`;
}

/** What `renderScopeFacet` needs: the provision module, relative to where the facet module is written. */
export interface ScopeFacetConfig {
  /** The vertical's display name, for the module's header. */
  readonly name: string;
  /** The provision module, relative to the facet module: exports `MODULES` and `permissions`. */
  readonly provision: string;
}

/**
 * The facet module a supervised entry's bundle is built from (#3466): the scope class over the
 * provision module's `MODULES`, built for a facet, exported as `ScopeFacet`, the name the supervisor
 * loads. It is the same class `renderEntry` writes as `ScopeDO` in the object form, so a vertical
 * runs the same kernel and modules either way.
 *
 * Derived at bundle time from the declaration the entry is rendered from, and never checked in: it
 * holds nothing the provision module does not, and the bundle it becomes is text the script never
 * imports, so the only file a reviewer reads is the entry.
 */
export function renderScopeFacet(config: ScopeFacetConfig): string {
  specifier('provision', config.provision);
  return [
    `// ${config.name}'s scope facet (#3466): derived at bundle time by renderScopeFacet, never checked in.`,
    "import { defineScopeFacet } from '@substrat-run/adapter-cloudflare';",
    `import { MODULES, permissions } from ${lit(config.provision)};`,
    '',
    '/** The scope class over this app\'s modules, built for a facet: what the supervisor loads. */',
    'export const ScopeFacet = defineScopeFacet(MODULES, {}, { permissions });',
    '',
  ].join('\n');
}

/** What `renderRoutesFacet` needs: the app's routes and door modules, relative to the facet module. */
export interface RoutesFacetConfig {
  /** The vertical's display name, for the module's header. */
  readonly name: string;
  /** The routes module (`substrat.entry.routes`), exporting `mountRoutes`. */
  readonly routes: string;
  /** The door module (`substrat.entry.door`), exporting `DOOR`, whose hooks the facet serves. */
  readonly door?: string;
  /**
   * The world module (`substrat.entry.world`), exporting `WORLD`, whose `build` the facet runs for an entry
   * that holds the world as data (`worldDeclaration`).
   */
  readonly world?: string;
  /**
   * The connectors module (`substrat.connectors`), exporting `connectors`, for an entry that holds its modules
   * as data: this text serves their calls too (`ConnectorCalls`), in an isolate the routes never run in (D-91).
   */
  readonly connectors?: string;
}

/**
 * The routes facet a `routesFacet` entry's release carries (25d, alternative A, scope-facets.md §9):
 * the app's routes module mounted over vertical-host's `routesFacetApp`, each door call a call through
 * the door handle, and the door module's hooks as the `RoutesHooks` entrypoint, which the platform's
 * door calls with the scope it opened for the caller.
 *
 * Derived at bundle time from the declaration the entry is rendered from, and never checked in, as
 * `renderScopeFacet`'s module is: it holds nothing the routes and door modules do not.
 */
export function renderRoutesFacet(config: RoutesFacetConfig): string {
  specifier('routes', config.routes);
  if (config.door !== undefined) specifier('door', config.door);
  if (config.world !== undefined) specifier('world', config.world);
  if (config.connectors !== undefined) specifier('connectors', config.connectors);
  const connectors = config.connectors !== undefined;
  const door = config.door !== undefined;
  const world = config.world !== undefined;
  const hooks = [
    ...(door ? ['me: DOOR.me', 'admits: DOOR.inviteLinks?.admits', 'onClaimed: DOOR.ownerClaim?.onClaimed', 'send: DOOR.invites?.send', 'cancel: DOOR.invites?.cancel'] : []),
    ...(world ? ['worldBuild: WORLD.build'] : []),
  ];
  return [
    `// ${config.name}'s routes facet (25d A): derived at bundle time by renderRoutesFacet, never checked in.`,
    `import { ${connectors ? 'defineConnectorCalls, ' : ''}defineRoutesHooks, liveReadsThrough, type RoutesLiveHandle } from '@substrat-run/adapter-cloudflare/routes-facet';`,
    "import { routesFacetApp, routesFacetHooks, type RoutesFacetEnv } from '@substrat-run/vertical-host/routes-facet';",
    `import { mountRoutes } from ${lit(config.routes)};`,
    ...(door ? [`import { DOOR } from ${lit(config.door!)};`] : []),
    ...(world ? [`import { WORLD } from ${lit(config.world!)};`] : []),
    ...(connectors ? ["import { connectorFacetCalls } from '@substrat-run/vertical-host/connectors';", `import { connectors } from ${lit(config.connectors!)};`] : []),
    '',
    '/** The facet\'s env: the platform\'s two handles, and nothing else. */',
    'interface RoutesEnv extends RoutesFacetEnv {',
    '  readonly SUBSTRAT_LIVE: RoutesLiveHandle;',
    '}',
    '',
    '/** The app\'s routes, each door call a call through the door handle. A request none matches goes back marked. */',
    'const app = routesFacetApp<RoutesEnv>(mountRoutes as never, { liveReads: (env) => liveReadsThrough(env.SUBSTRAT_LIVE) });',
    '',
    'export default { fetch: (request: Request, env: RoutesEnv, ctx: ExecutionContext) => app.fetch(request, env, ctx) };',
    '',
    world
      ? `/** ${door ? 'The door module\'s hooks and the' : 'The'} world's build, which the platform calls with the scope or the world it opened. */`
      : door
        ? '/** The door module\'s hooks, which the platform\'s door calls with the scope it opened for the caller. */'
        : '/** The door hooks: this app names none, so each answers as the door does without one. */',
    hooks.length > 0
      ? `export const RoutesHooks = defineRoutesHooks(routesFacetHooks({ ${hooks.join(', ')} } as never));`
      : 'export const RoutesHooks = defineRoutesHooks(routesFacetHooks({}));',
    '',
    ...(connectors
      ? [
          "/** The app's own connectors, each call over what the platform made for it. Served from an isolate of their own. */",
          'export const ConnectorCalls = defineConnectorCalls(connectorFacetCalls(connectors) as never);',
          '',
        ]
      : []),
  ].join('\n');
}

/**
 * The data the platform's own host serves this entry from (25d A, scope-facets.md §9, broker RFC §6.4):
 * the same declaration {@link renderEntry} renders, for an entry whose every scope and whose routes run
 * in their facets, as one JSON value (`platformHostData` in contracts) rather than as code. The platform
 * host (`@substrat-run/platform-host`) reads it at run time and answers as the rendered entry does, so the
 * script can run the platform's build alone.
 *
 * Checked exactly as `renderEntry` checks it (it is rendered once and thrown away), then refused unless it
 * is such an entry: the platform host carries nothing the app wrote, so an entry that imports any of the
 * app's code has no data form.
 */
export function platformHostDataOf(config: EntryConfig): PlatformHostData {
  renderEntry(config);
  const supervisor = config.supervisor;
  if (supervisor === undefined || supervisor.routesFacet !== true || supervisor.newScopesOnly) {
    fail('platform host: only an entry whose every scope and whose routes run in their facets (scopes "supervised", routesFacet) has a data form');
  }
  const data = {
    v: PLATFORM_HOST_DATA_VERSION,
    app: supervisor.app,
    ownerRole: config.ownerRole,
    declarations: config.declarations,
    operations: config.operationSurface,
    ...(config.doorDeclaration !== undefined ? { door: config.doorDeclaration } : {}),
    ...(config.worldDeclaration !== undefined ? { world: config.worldDeclaration } : {}),
    ...(config.join !== undefined ? { join: config.join } : {}),
    ...(config.signUp !== undefined ? { signUp: { ...config.signUp } } : {}),
    ...(config.services !== undefined ? { services: config.services } : {}),
    ...(config.attachments ? { attachments: true as const } : {}),
    ...(config.delegations ? { delegations: true as const } : {}),
    ...(config.mcpDelegations ? { mcpDelegations: true as const } : {}),
    ...(config.offers ? { offers: true as const } : {}),
    ...(config.refreshTokens ? { refreshTokens: true as const } : {}),
    ...(config.storeCalls ? { storeCalls: true as const } : {}),
    ...(config.connectorRouting?.length ? { connectors: config.connectorRouting.map(({ provider, events }) => ({ provider, events })) } : {}),
    ...(supervisor.broker ? { broker: true as const } : {}),
  };
  // Through JSON, as the host reads it: a value JSON does not carry fails here, not in the script.
  return platformHostData.parse(JSON.parse(JSON.stringify(data)));
}
