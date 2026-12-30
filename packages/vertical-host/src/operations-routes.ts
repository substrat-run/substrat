/**
 * The route table, derived from the declared operations.
 *
 * A vertical's `http` declarations already say method, path and which input
 * fields the path carries — checked at compile time (`{var}` must name an input
 * field). Writing the Hono routes again by hand is a second description of the
 * same fact, and the two drift the moment an operation is renamed.
 *
 * This is a runtime derivation rather than a code generator on purpose: the
 * model is TypeScript, so `operations` is a live object. There is nothing to
 * emit, nothing to regenerate, and nothing to keep disposable.
 *
 * **Scope.** It mounts the operations THIS module declares. A composed engine's
 * operations carry no `http` — the engine is entity-agnostic and does not own a
 * URL shape, so the vertical decides theirs and mounts them itself.
 *
 * Three things a hand-written table did for free, and this derivation therefore
 * has to do deliberately: a query string carries no types (§ `queryCoercers`),
 * registration ORDER decides which of two overlapping paths wins
 * (§ `comparePaths`), and a THROW has to become a status (§ `mountOperations`).
 * All three were found by the same production vertical with 195 declared routes:
 * 29 of its 81 reads carried a `limit` the model declares as a number (#785),
 * and every failure — a permission denial foremost — came back as a bare 500
 * with no seam to correct it (#791).
 */
import { eventContractOf, mountApiDocs, type EventContractModule } from './api-docs.js';
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  etagOf,
  ETAG_HEADER,
  IF_MATCH_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_REPLAYED_HEADER,
  isPage,
  listPageQuery,
  LIST_SORT_PARAM,
  nextPageLink,
  PAGE_LINK_HEADER,
  PAGE_TOTAL_HEADER,
  errorCodeOf,
  mcpEndpointPath,
  preferredWaitSeconds,
  runStatusPath,
  substratError,
  SubstratError,
  WAIT_MAX_SECONDS,
  type ProcessRunStatus,
  apiCatalogFrom,
  buildOpenApiDocument,
  type ApiDocumentInfo,
} from '@substrat-run/contracts';
import { externalInput, externalJson } from './wire.js';
import { RouteAnswer, type RouteImpl, type RouteStatus } from '@substrat-run/contracts';

/**
 * Re-exported so a handler builds its answer from the same module the mount recognises it by:
 * `RouteAnswer` is matched by `instanceof`, and a second copy of contracts would not match.
 */
export { answered } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';
import { fieldCoverageArmed, INVOCATION_RECORD_KEY, invocationStampOf, requestIdOf, type InvocationRecord } from './invocation-log.js';
import { classifyError, scopeMovedProblem } from './errors.js';
import { observeOutputFields, outputWalkOf, type OutputWalk } from './field-coverage.js';
import { defOf, transparentInner } from './zod-structural.js';
import { mountReads, type MountReadsOptions } from './reads-route.js';
import { codeEndpointPath, mcpToolName, mountMcp, type MountMcpOptions } from './mcp.js';
import { UNREAD, waitForRun, WAIT_POLL_MS } from './run-wait.js';
import { assertDistinctToolNames, assertMcpPathFree, carriesAct, routeAnsweringAt, servedPathOf } from './mcp-guard.js';
import { isOperationSurface, readOperationSurface, type OperationSurface } from './operation-surface.js';

export type ResolveStub = (c: Context) => Promise<ScopeStub>;

/**
 * The `http` fragment this derivation needs, read structurally.
 *
 * Not accepted as a parameter type: every property is optional, and
 * TypeScript's weak-type rule then rejects an operation sharing NONE of them —
 * which the former Callout demo's `callout/whoami` (narrows, no input, no http)
 * genuinely did. Same
 * reason `permissionsUsedBy` takes `Record<string, object>`.
 */
interface HttpDecl {
  readonly http?: { readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string };
  readonly input?: { readonly shape?: Record<string, unknown> };
  /** What the operation returns — a paged read's ENTRY schema. Read by the field walk (#1331). */
  readonly output?: unknown;
  /** Declared by a paged read (#811). Its presence is what turns on the projection below. */
  readonly paged?: { readonly sortKey?: string; readonly total?: boolean };
  /** Declared by an operation participating in optimistic concurrency (#129). */
  readonly concurrency?: { readonly over: string; readonly idFrom: string };
  /** Declared by an operation whose route waits for the process it starts (D-90, `declared-wait.ts`). */
  readonly waits?: { readonly job: string };
}

/**
 * Input fields the model pins to a single value — supplied by the route rather
 * than by the caller.
 *
 * The case that motivated it: `callout/instantiate-protocol` declares
 * `entityType: z.literal('workorder')`, and its hand-written route supplied that
 * string as a literal alongside the path parameter. That looked like a shape the
 * declaration could not express — but the declaration already said it. Reading
 * it here removes a whole category of "route that cannot be derived" without
 * adding any vocabulary, which is the better kind of fix: the model was not
 * missing information, the emitter was not listening.
 */
function pinnedFields(input: HttpDecl['input']): Record<string, unknown> {
  const shape = input?.shape;
  if (!shape) return {};
  const out: Record<string, unknown> = {};
  for (const [field, schema] of Object.entries(shape)) {
    const def = defOf(schema);
    if (def?.type !== 'literal') continue;
    // Zod 4 carries `values` (a literal may name several); older layouts carry
    // `value`. Only a SINGLE permitted value is a constant — a choice is not.
    const values = def.values ?? (def.value === undefined ? undefined : [def.value]);
    if (Array.isArray(values) && values.length === 1) out[field] = values[0];
  }
  return out;
}

/**
 * A URL carries no types: `?limit=100` arrives as the string `'100'`, and an
 * operation declaring `limit: z.number().int().optional()` rejects it with
 * "expected number, received string". Every read with a non-string field is
 * affected — in a production vertical that was most paged reads, plus every
 * year/month filter (#785).
 *
 * The fix reads the declared shape and coerces only the fields whose declared
 * type cannot be a string: number, boolean, bigint. That is deliberately
 * narrower than coercing by JSON grammar, which would have to guess — `?q=123`
 * is a number to the grammar and a search term to the caller — and narrower
 * than telling verticals to declare `z.coerce.number()`, which pushes an HTTP
 * transport detail into a model that has to stay transport-agnostic (the same
 * schema the handler parses).
 *
 * A value the declared type cannot accept is passed through UNCHANGED, so the
 * error the caller reads still names what they actually sent.
 *
 * Unions are skipped: `z.union([z.number(), z.string()])` has no single answer,
 * and guessing is what this function exists to avoid.
 */
function queryCoercers(input: HttpDecl['input']): Record<string, (raw: string) => unknown> {
  const shape = input?.shape;
  if (!shape) return {};
  const out: Record<string, (raw: string) => unknown> = {};
  for (const [field, schema] of Object.entries(shape)) {
    const coerce = coercerFor(schema);
    if (coerce) out[field] = coerce;
  }
  return out;
}

/**
 * The fields a route's query carries more than once (#2170): those declared as an array,
 * through the same transparent wrappers. `?service=a&service=b` is `['a', 'b']`, and a
 * single `?service=a` is `['a']`. Each value is coerced as the array's element is.
 */
function repeatedFields(input: HttpDecl['input']): Map<string, ((raw: string) => unknown) | undefined> {
  const out = new Map<string, ((raw: string) => unknown) | undefined>();
  for (const [field, schema] of Object.entries(input?.shape ?? {})) {
    let def = defOf(schema);
    for (let depth = 0; def && def.type !== 'array' && depth < 8; depth++) def = defOf(transparentInner(def));
    if (def?.type === 'array') out.set(field, coercerFor(def.element));
  }
  return out;
}

/** How a URL's string is typed for a declared field: what `coercionKindOf` reads off a schema, as data. */
export type CoercionKind = 'number' | 'bigint' | 'boolean';

/** The coercion a declared field wants, or none (§ `coercionKindOf`). */
function coercerFor(schema: unknown): ((raw: string) => unknown) | undefined {
  const kind = coercionKindOf(schema);
  return kind === undefined ? undefined : coercerOf(kind);
}

/**
 * The coercion a declared field wants, looking through the wrappers that do not
 * change its type — `optional`, `nullable`, `default`, `catch`, `readonly`, and
 * a pipe's input side (`z.coerce.number()` is one, and coercing ahead of it is
 * idempotent rather than wrong).
 */
function coercionKindOf(schema: unknown, depth = 0): CoercionKind | undefined {
  if (depth > 8) return undefined; // a cycle cannot happen in a Zod schema, but a bound is cheap
  const def = defOf(schema);
  switch (def?.type) {
    case 'number':
    case 'bigint':
    case 'boolean':
      return def.type;
    default: {
      const inner = transparentInner(def);
      return inner === undefined ? undefined : coercionKindOf(inner, depth + 1);
    }
  }
}

/** The coercer for a kind: a value the declared type cannot accept is passed through unchanged. */
function coercerOf(kind: CoercionKind): (raw: string) => unknown {
  switch (kind) {
    case 'number':
      return (raw) => {
        if (raw.trim() === '') return raw;
        const n = Number(raw);
        return Number.isFinite(n) ? n : raw;
      };
    case 'bigint':
      return (raw) => (/^[+-]?\d+$/.test(raw.trim()) ? BigInt(raw.trim()) : raw);
    case 'boolean':
      // Only the two spellings a URL can mean unambiguously. `?flag` with no
      // value arrives as '' and stays '' — "present" is not "true" here.
      return (raw) => (raw === 'true' ? true : raw === 'false' ? false : raw);
  }
}

/**
 * What `mountOperations` reads off one operation's schemas, as data (25d A): the literals the route
 * pins, how each query field is typed, which fields a query repeats (and how each value is typed),
 * whether the operation takes input, and how its answer is walked for field coverage (#1331).
 *
 * `mountOperations` reads every operation through this, whether it was handed the code or its
 * surface (`operationSurfaceOf`), so the two cannot read one declaration two ways.
 */
export interface RouteFacts {
  readonly pinned: Readonly<Record<string, unknown>>;
  readonly coerce: Readonly<Record<string, CoercionKind>>;
  /** A field declared as an array, and its element's kind (`null`: taken as text). */
  readonly repeated: Readonly<Record<string, CoercionKind | null>>;
  readonly takesInput: boolean;
  readonly outputWalk?: OutputWalk;
}

/** One operation's `RouteFacts`, read off its declaration. */
export function routeFactsOf(op: object): RouteFacts {
  const decl = op as HttpDecl;
  const coerce: Record<string, CoercionKind> = {};
  for (const [field, schema] of Object.entries(decl.input?.shape ?? {})) {
    const kind = coercionKindOf(schema);
    if (kind) coerce[field] = kind;
  }
  const repeated: Record<string, CoercionKind | null> = {};
  for (const [field, schema] of Object.entries(decl.input?.shape ?? {})) {
    let def = defOf(schema);
    for (let depth = 0; def && def.type !== 'array' && depth < 8; depth++) def = defOf(transparentInner(def));
    if (def?.type === 'array') repeated[field] = coercionKindOf(def.element) ?? null;
  }
  const outputWalk = outputWalkOf(decl.output, decl.paged !== undefined);
  return {
    pinned: pinnedFields(decl.input),
    coerce,
    repeated,
    takesInput: decl.input !== undefined,
    ...(outputWalk ? { outputWalk } : {}),
  };
}

/** One declared operation as the mount reads it: its route, and the facts its schemas state. */
interface MountedDecl {
  readonly http: NonNullable<HttpDecl['http']>;
  readonly paged?: HttpDecl['paged'];
  readonly concurrency?: HttpDecl['concurrency'];
  readonly waits?: HttpDecl['waits'];
  readonly facts: RouteFacts;
}

export interface MountOperationsOptions {
  /** Prefix for every derived path. `/api` matches the fleet's convention. */
  readonly basePath?: string;
  /**
   * Every operation name the host actually registers, if the caller can supply
   * it — the vertical's own plus each composed engine's.
   *
   * Bindings for a composed engine name their operation as a STRING, because
   * `ModuleRegistration` erases its operation keys before a vertical can see
   * them. Given this set, a typo fails at mount with a message naming it; given
   * nothing, it fails as a 404 the first time somebody calls that endpoint.
   */
  readonly knownOperations?: Iterable<string>;
  /**
   * Turn an operation's result into the response. Omit ⇒ `c.json(result)`, the
   * raw result, which is what every route did before this option existed.
   *
   * It exists because the mount had already decided the SUCCESS shape while
   * leaving the failure shape to the vertical, so an adopting vertical's
   * envelope ended up defined in two places in two vocabularies (#791). A
   * vertical that answers `{ ok: true, result }` says so here, once.
   *
   * It is also the honest home for per-request work that belongs BETWEEN the
   * invoke and the response — stripping a field the operation returns but the
   * caller may not see, relaying a credential, sending mail. The alternative
   * verticals were reaching for is a `resolveStub` whose `invoke` returns an
   * envelope instead of the operation's result, which makes `ScopeStub` a lie.
   *
   * **It also owns a paged read's wire shape.** The default path projects a
   * `Page<T>` into an entries body plus `Link`/`X-Total-Count` (#829); a vertical
   * that supplies `respond` receives the `Page` whole and answers however its own
   * envelope requires. Two mounts cannot both decide the body, and the vertical's
   * own statement is the one that should win.
   *
   * An operation declared to wait (D-90) hands it `{ outcome, … }` (`WaitedAnswer` or `AcceptedAnswer`)
   * rather than its bare result. On a 202 the status and `Location` are the wait's whatever
   * `respond` sets, since a client follows the run by them.
   */
  readonly respond?: (c: Context, result: unknown, operation: string) => Response | Promise<Response>;
  /**
   * Turn a thrown error into the response. Return `undefined` to fall through
   * to the default (§ `mountOperations`), so a vertical maps only what it
   * actually knows about.
   *
   * Give it the same envelope as `respond` — a client that reads `ok` off every
   * reply is the reason both options are here.
   */
  readonly onError?: (
    c: Context,
    error: unknown,
    operation: string,
  ) => Response | Promise<Response> | undefined | Promise<undefined>;
  /**
   * The MCP rendering of these same operations (#112).
   *
   * ON by default, and zero rows of setup: a vertical that mounts its operations has
   * an MCP endpoint at `${basePath}/mcp`. It adds no reachability — every tool is a
   * route that already exists, behind the same auth and the same permission check —
   * so defaulting it on is a rendering decision rather than a permission one.
   *
   * `false` turns it off. An object configures it (`path`, `serverInfo`).
   */
  readonly mcp?: false | MountMcpOptions;
  /**
   * The platform reference at `${basePath}/docs`, and the OpenAPI document it renders at
   * `${basePath}/openapi.json`. On by default.
   *
   * The document is rendered from these same operations (`apiCatalogFrom` +
   * `buildOpenApiDocument`), the catalog the routes and the MCP tools come from, and read through
   * `resolveStub`, so a signed-out caller gets the 401 the page turns into a sign-in prompt. Under
   * `${basePath}` on purpose: a dev server's proxy forwards it and a hosted app's assets run the
   * worker first for it, where a root `/openapi.json` reached neither by default.
   *
   * `false` turns off both. `info` names the document (default `{ title: 'API', version: '0' }`);
   * `document` serves one the vertical already builds, with its own tags and prose, instead. A
   * route the app registered at either path before this mount keeps answering there.
   *
   * `modules` (#3691) adds the event contract: the AsyncAPI 3 document of what those modules send
   * and receive, at `${basePath}/asyncapi.json` behind the same door, which the reference offers
   * beside the HTTP one. The generated entry passes the modules its host registers.
   */
  readonly docs?: false | MountDocsOptions;
  /**
   * `POST ${basePath}/reads`: the declared `GET` operations, many in one request, over one moment of
   * the scope (`reads-route.ts`). Off unless asked for, while K-78 is proposed. Not with `respond`:
   * a batch answers the platform's shape and no other.
   */
  readonly reads?: true | MountReadsOptions;
  /**
   * D-90: the most a route declared to wait (`waits`) waits for its process, in milliseconds, whatever
   * the caller prefers. Default `WAIT_MAX_SECONDS`; a test passes a small one rather than sleeping.
   */
  readonly maxWaitMs?: number;
  /** D-90: how often a waiting route reads its process's status, in milliseconds. Default 250. */
  readonly waitPollMs?: number;
}

/** How often a route declared to wait reads its process's status by default (`waitPollMs`). */
export { WAIT_POLL_MS } from './run-wait.js';

/** What `docs` configures (§ `MountOperationsOptions.docs`). */
export interface MountDocsOptions {
  /** The document's title and version, when it is derived. */
  readonly info?: ApiDocumentInfo;
  /** A document to serve instead of the derived one. */
  readonly document?: Record<string, unknown>;
  /**
   * The modules the host registers (a provision module's `permissions.modules`): the reference
   * offers their event contract beside the HTTP one, named for it. Absent, it offers HTTP only.
   */
  readonly modules?: readonly EventContractModule[];
  /**
   * The app's typed client (#4395), served as it is at `${basePath}/client.ts` behind the door
   * `openapi.json` is behind. The file the release holds: the generated entry carries what
   * `substrat client` emits, so the worker renders nothing and it always matches the version answering.
   */
  readonly client?: string;
}

/** What a derived document is called when the vertical names nothing. */
export const DEFAULT_DOCUMENT_INFO: ApiDocumentInfo = { title: 'API', version: '0' };

/** A request body, or the 400 it deserves. */
function parseBody(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new HTTPException(400, { message: 'request body is not valid JSON' });
  }
}

/** `{listId}` in the model is `:listId` to Hono. */
function toHonoPath(path: string): string {
  return path.replace(/\{(\w+)\}/g, ':$1');
}

/** The `{var}` names a path carries, in declaration order. */
function pathParams(path: string): string[] {
  return [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
}

/**
 * Order two declared paths so the more specific one is registered first.
 *
 * Hono dispatches in REGISTRATION order, so `/users/{id}` registered before
 * `/users/invites` answers `/users/invites` with `id: 'invites'` and the static
 * route is unreachable — no error, no warning, just an endpoint that silently
 * belongs to its neighbour. Registering in alphabetical OPERATION order (what
 * this did until #785) decides that by a name that has nothing to do with
 * routing: `support/get` sorts before `support/list-mine`, and a live
 * `GET /support/issues/mine` disappeared behind `GET /support/issues/{id}`.
 *
 * So compare the paths instead, segment by segment, static before parameter —
 * a lexicographic order over the key `[isParam, text]` per segment, which makes
 * it a real total order (transitive, and the same table every time) rather than
 * a pile of pairwise special cases. Paths that cannot overlap are unaffected;
 * paths that can, resolve the way a reader of the URLs expects.
 *
 * **Why order rather than refuse.** #785 argued for detecting the collision and
 * refusing to mount, on the grounds that the silence is the real defect and the
 * vertical should decide. The silence is the defect — but a reserved word in an
 * id slot has one correct reading, not an ambiguous one, and it is the reading
 * every path-template spec already writes down: OpenAPI resolves a concrete
 * path ahead of a templated one for exactly this case. Refusing would make a
 * soluble collision a boot failure and force live URLs to be renamed to satisfy
 * a router that had the whole table in front of it. What ordering CANNOT
 * resolve still throws (`assertNoUnreachable`), so nothing stays silent.
 */
function comparePaths(a: string, b: string): number {
  const as = a.split('/');
  const bs = b.split('/');
  for (let i = 0; i < Math.min(as.length, bs.length); i++) {
    const x = as[i] as string;
    const y = bs[i] as string;
    if (x === y) continue;
    const xParam = x.startsWith('{');
    const yParam = y.startsWith('{');
    if (xParam !== yParam) return xParam ? 1 : -1;
    return x < y ? -1 : 1;
  }
  return as.length - bs.length;
}

/**
 * The shape a path DISPATCHES as: parameter names are internal to the handler,
 * so `/users/{id}` and `/users/{slug}` are one route to any router.
 */
function dispatchShape(path: string): string {
  return path.replace(/\{\w+\}/g, '{}');
}

/**
 * Refuse a table where one operation can never be reached.
 *
 * Ordering resolves a static path against its parameter sibling (§
 * `comparePaths`). What it cannot resolve is two declarations that dispatch
 * IDENTICALLY — same method, same shape, different parameter names — because
 * there is no reading under which both are live. That is the case #785 is
 * really about: an endpoint that quietly stops existing. Here it fails at
 * mount, naming both operations, rather than at the first request nobody makes.
 */
function assertNoUnreachable(declared: readonly (readonly [string, { http: { method: string; path: string } }])[]): void {
  const claimed = new Map<string, string>();
  for (const [name, op] of declared) {
    const key = `${op.http.method} ${dispatchShape(op.http.path)}`;
    const first = claimed.get(key);
    if (first !== undefined) {
      throw new Error(
        `mountOperations: '${first}' and '${name}' both declare ${key} — they dispatch ` +
          'identically, so one of them can never be reached; give one a distinct path',
      );
    }
    claimed.set(key, name);
  }
}

/**
 * The OpenAPI document for the operations a mount registers, at the path each is served on.
 *
 * `buildOpenApiDocument` writes every path under `/api`, the fleet's convention; a mount under
 * another base, or on a Hono app with a base path of its own, is re-rooted at `served`.
 */
export function openApiDocumentOf(
  operations: Readonly<Record<string, object>>,
  info: ApiDocumentInfo,
  served: string,
  only?: readonly string[],
): Record<string, unknown> {
  const listed = only === undefined ? operations : Object.fromEntries(only.map((name) => [name, operations[name]!]));
  const document = buildOpenApiDocument(info, apiCatalogFrom(listed));
  if (served === '/api') return document;
  const paths = document['paths'] as Record<string, unknown>;
  return {
    ...document,
    paths: Object.fromEntries(Object.entries(paths).map(([path, item]) => [`${served}${path.slice('/api'.length)}`, item])),
  };
}

/**
 * Mount one route per declared operation. Returns what it mounted — a caller
 * can assert on it, and a test that expects N routes fails loudly at zero
 * rather than passing over an empty table.
 *
 * The returned table is in registration order, which is the order that decides
 * dispatch: read it to see which of two overlapping paths wins.
 *
 * **What a failure answers.** A permission denial is the most common non-success
 * outcome in a permissioned system and the kernel raises it as a typed error, so
 * a route answering it with the same 500 as a crash is wrong in the way that
 * matters most — a client cannot tell "you may not" from "we broke" (#791).
 * The kernel's own vocabulary is therefore mapped here, and nothing else is:
 *
 * | thrown | status |
 * |---|---|
 * | `PermissionDenied` (or a message saying so) | 403 |
 * | a `ZodError` — the input failed to parse | 400 |
 * | a stale `If-Match` — `precondition_failed` (#129) | 412 |
 * | a reused `Idempotency-Key` — `conflict` (#116) | 409 |
 * | a body that is not JSON | 400 |
 * | an `HTTPException` — e.g. `resolveStub` refusing an anonymous call | its own |
 * | a Durable Object / runtime fault (#559) | 502 |
 * | anything else | re-thrown UNCHANGED |
 *
 * The last row is the point: a vertical's domain errors are not this mount's to
 * guess at, so they reach `app.onError` exactly as they did before. And what IS
 * mapped is re-thrown as an `HTTPException`, so an app that owns an error
 * envelope still writes the body — this decides the status, not the shape.
 * A vertical that wants the shape too passes `respond` and `onError`.
 */
export function mountOperations(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  operations: Readonly<Record<string, object>> | OperationSurface,
  resolveStub: ResolveStub,
  options: MountOperationsOptions = {},
): { operation: string; method: string; path: string }[] {
  const base = options.basePath ?? '/api';
  const known = options.knownOperations ? new Set(options.knownOperations) : undefined;
  const mounted: { operation: string; method: string; path: string }[] = [];
  // 25d A: the operations as data, mounted where the code is not (`operationSurfaceOf`). Read whole
  // before anything is registered, so a surface this copy cannot read mounts nothing.
  const surface = isOperationSurface(operations) ? readOperationSurface(operations, servedPathOf(app, base)) : undefined;
  if (surface && options.docs !== false && options.docs?.info !== undefined) {
    throw new Error('mountOperations: an operation surface carries its document, so `docs.info` cannot name another');
  }
  const declaredOps: Readonly<Record<string, object>> = surface ? surface.operations : (operations as Readonly<Record<string, object>>);

  const declared = Object.keys(declaredOps)
    .map((name) => {
      const op = declaredOps[name] as (HttpDecl & { facts?: RouteFacts }) | undefined;
      if (!op?.http) return undefined;
      const decl: MountedDecl = {
        http: op.http,
        ...(op.paged === undefined ? {} : { paged: op.paged }),
        ...(op.concurrency === undefined ? {} : { concurrency: op.concurrency }),
        ...(op.waits === undefined ? {} : { waits: op.waits }),
        facts: surface ? op.facts! : routeFactsOf(op),
      };
      return [name, decl] as const;
    })
    .filter((entry): entry is readonly [string, MountedDecl] => entry !== undefined)
    // Path specificity decides dispatch; method and name only keep the table
    // deterministic for two operations that share a path (`GET`/`POST /lists`).
    .sort(
      ([aName, a], [bName, b]) =>
        comparePaths(a.http.path, b.http.path) ||
        (a.http.method < b.http.method ? -1 : a.http.method > b.http.method ? 1 : 0) ||
        (aName < bName ? -1 : aName > bName ? 1 : 0),
    );

  assertNoUnreachable(declared);

  // #1824: the MCP endpoint mounted below must be the only route at its path. Everything that
  // can refuse the mount is judged in this pass, before any route is registered, so a refused
  // mount registers nothing: two operations that would be one tool, a route already on the app
  // there (`mountMcp` judges both too), then an operation of this mount there, named.
  const mcpPath = options.mcp === false ? undefined : (options.mcp?.path ?? mcpEndpointPath(base));
  // #3705: the code-mode endpoint, when asked for, is held to the same rule at its own path.
  const mcpPaths =
    options.mcp === false || mcpPath === undefined
      ? []
      : [mcpPath, ...(options.mcp?.code ? [options.mcp.code.path ?? codeEndpointPath(mcpPath)] : [])];
  if (mcpPath !== undefined) {
    assertDistinctToolNames(declaredOps, mcpToolName, 'mountOperations');
    for (const at of mcpPaths) assertMcpPathFree(app, at, 'mountOperations');
  }
  for (const [name, op] of declared) {
    const answersAt = mcpPaths.find((at) => routeAnsweringAt([{ method: op.http.method, path: `${base}${toHonoPath(op.http.path)}` }], at));
    if (answersAt !== undefined) {
      throw new Error(
        `mountOperations: '${name}' is bound to ${op.http.method} ${op.http.path}, which answers at the MCP endpoint ` +
          `${answersAt} — the endpoint must be the only route there; move the operation, or mount with \`mcp: false\``,
      );
    }
    if (known && !known.has(name)) {
      throw new Error(
        `mountOperations: '${name}' is bound to ${op.http.method} ${op.http.path} but no ` +
          'registered module provides it — check the name against the module that owns it',
      );
    }
  }

  // Before every route below, so what stands on the app here is the app's own (`readsLeftOff`).
  if (options.reads !== undefined) {
    const at = `${base}/reads`;
    if (options.respond) throw new Error('mountOperations: `reads` answers in the platform\'s shape, so it cannot be asked for together with `respond`');
    for (const [name, op] of declared) {
      // POST is the batch; GET is its signal socket, which would answer the read's every GET with 426.
      if ((op.http.method === 'POST' || op.http.method === 'GET') && `${base}${op.http.path}` === at) {
        throw new Error(`mountOperations: '${name}' is bound to ${op.http.method} ${op.http.path}, which is where \`reads\` answers — move the operation, or mount without it`);
      }
    }
    mountReads(
      app,
      at,
      declared
        .filter(([, op]) => op.http.method === 'GET')
        .map(([operation, op]) => ({
          operation,
          path: `${base}${toHonoPath(op.http.path)}`,
          paged: op.paged !== undefined,
          tagged: op.concurrency !== undefined,
          pinned: op.facts.pinned,
          takesInput: op.facts.takesInput || pathParams(op.http.path).length > 0,
        })),
      resolveStub,
      { ...(options.reads === true ? {} : options.reads), ...(options.onError ? { onError: options.onError } : {}) },
    );
  }

  if (options.docs !== false) {
    const docs = options.docs ?? {};
    mountApiDocs(app, {
      base,
      authenticate: resolveStub,
      document: () =>
        docs.document ??
        surface?.document ??
        openApiDocumentOf(operations as Readonly<Record<string, object>>, docs.info ?? DEFAULT_DOCUMENT_INFO, servedPathOf(app, base), declared.map(([name]) => name)),
      ...(docs.client !== undefined ? { client: docs.client } : {}),
      ...(docs.modules !== undefined ? { events: (document) => eventContractOf(docs.modules!, document) } : {}),
    });
  }

  const maxWaitMs = options.maxWaitMs ?? WAIT_MAX_SECONDS * 1000;
  const pollMs = options.waitPollMs ?? WAIT_POLL_MS;
  // The status address as the app serves it: a `basePath()` app prefixes every route it registers,
  // and a `Location` the client follows must carry that prefix too.
  const runStatusBase = servedPathOf(app, base);
  // D-90: the status address of a process a route waits for, mounted only when one does.
  if (declared.some(([, op]) => op.waits !== undefined)) mountRunStatus(app, base, declared, resolveStub, options);

  for (const [name, op] of declared) {
    const { method, path } = op.http;
    const params = pathParams(path);
    const full = `${base}${toHonoPath(path)}`;
    const takesBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
    const pinned = op.facts.pinned;
    const coercers = Object.fromEntries(Object.entries(op.facts.coerce).map(([field, kind]) => [field, coercerOf(kind)]));
    const repeated = new Map(Object.entries(op.facts.repeated).map(([field, kind]) => [field, kind === null ? undefined : coercerOf(kind)]));
    // #1331: which declared fields to ask a response about, resolved once here so a route
    // whose declaration names none pays nothing per request, armed or not.
    const outputWalk = op.facts.outputWalk;

    /** Types the values a URL hands over as strings, per the declared shape. */
    const typed = (values: Record<string, string | undefined>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [field, raw] of Object.entries(values)) {
        const coerce = coercers[field];
        out[field] = coerce && raw !== undefined ? coerce(raw) : raw;
      }
      return out;
    };

    // #129. Read once per mounted route rather than per request: whether an
    // operation is guarded is a fact about the declaration, and whether the
    // method is unsafe is a fact about the route.
    const guarded = op.concurrency !== undefined;
    const unsafe = method !== 'GET';

    const invoke = async (c: Context, record: InvocationRecord | undefined, reached: { scopeId?: string }) => {
      // #1824: no operation route takes a delegated token. Only the MCP endpoint holds one to
      // its scope, so here it is refused before anything resolves it, whatever the vertical's
      // verifier would have said — an older one, or one that admits it at this path.
      if (carriesAct(c.req.header('authorization'))) {
        throw new HTTPException(401, { message: 'a delegated token is accepted only at the MCP endpoint' });
      }
      const stub = await resolveStub(c);
      reached.scopeId = stub.scopeId;
      // #1746: who the call runs as, from the door that minted the stub. Set here rather
      // than after the invoke so a refused call still says who was refused.
      if (record && stub.subjectKind !== undefined) record.principalKind = stub.subjectKind;
      const fromPath: Record<string, string | undefined> = {};
      for (const p of params) fromPath[p] = c.req.param(p);

      // A body is merged when the method carries one; query params fill the
      // rest for reads. Absent both, an operation with no declared input is
      // invoked with no argument at all — `z.object({})` cannot say "no body",
      // so a handler typed for `undefined` would reject `{}`.
      let payload: Record<string, unknown> | undefined;
      // Pinned fields go in FIRST so a caller cannot talk the route out of them:
      // a literal in the model is the model's statement, not a default.
      if (takesBody) {
        const raw = await c.req.text();
        // A body that is not JSON is the caller's 400, not a crash: `JSON.parse`
        // throws a bare SyntaxError that no error vocabulary can recognise.
        const body = raw ? (parseBody(raw) as Record<string, unknown>) : {};
        // A body is JSON and already typed; only the URL's own values need it.
        payload = { ...body, ...pinned, ...typed(fromPath) };
      } else {
        // A field declared as an array is read as a list, as `mountRoutes` reads it (#2170):
        // `?keys=a&keys=b` is `['a', 'b']` and a single `?keys=a` is `['a']`, each value coerced
        // as the array's element is. `c.req.query()` keeps only the first value of each.
        const query: Record<string, unknown> = typed(c.req.query());
        for (const [field, coerce] of repeated) {
          const values = c.req.queries(field);
          if (values) query[field] = coerce ? values.map(coerce) : values;
        }
        payload = { ...query, ...pinned, ...typed(fromPath) };
      }
      // #811: the page trio and the declared sort come from the PLATFORM, not from
      // each operation restating them.
      //
      // This is what makes `LIST_PAGE_DEFAULT` and the `LIST_PAGE_MAX` cap true of
      // every paged endpoint rather than of the ones whose author remembered: a
      // read that declares `paged` and no `limit` is still bounded, and a caller
      // asking for 100 000 rows still gets 200. Parsed with the shared schema, so
      // the coercion and the ceiling have exactly one definition.
      //
      // Merged AFTER `pinned`/`fromPath` on purpose: `limit` is the caller's to
      // choose within the cap, and no route pins it.
      if (op.paged) {
        const q = c.req.query();
        const page = listPageQuery.parse({ limit: q['limit'], cursor: q['cursor'], order: q['order'] });
        payload = {
          ...(payload ?? {}),
          limit: page.limit,
          ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
          // `order` and `sort` are only forwarded when asked for, so the
          // DECLARATION's defaults stay the answer when a caller says nothing —
          // applied where every door's input is parsed, `operationInputsOf` (#2001).
          ...(page.order === undefined ? {} : { order: page.order }),
          ...(q[LIST_SORT_PARAM] === undefined ? {} : { sort: q[LIST_SORT_PARAM] }),
        };
      } else if (!op.facts.takesInput && params.length === 0) {
        payload = undefined;
      }

      // #129: the precondition in, the tag out — the mount's whole share of this.
      // The COMPARISON is the scope host's, inside the operation's transaction,
      // because a version read out here and a write committed in there is a
      // time-of-check/time-of-use bug rather than a guarantee.
      //
      // `If-Match` is forwarded only on an UNSAFE method. On a `GET` the header
      // means something else entirely in HTTP (a conditional read), and passing
      // it through would have the host refuse a read for being stale — a 412
      // where the caller expected a body.
      const ifMatch = unsafe ? c.req.header(IF_MATCH_HEADER) : undefined;
      // #116: the retry token, on an UNSAFE method only. A GET is already
      // idempotent, so honouring the header there would mean serving a recorded
      // BODY for a read — a cache with none of a cache's rules about freshness,
      // and one a client never asked for.
      const idempotencyKey = unsafe ? c.req.header(IDEMPOTENCY_KEY_HEADER) : undefined;
      // #1237: set by `invocationLog`, which wraps every route (`lint:invocation-log`
      // refuses a vertical that mounts it below only part of its surface). Read
      // defensively: a host that somehow lacks it emits events with no invocation id,
      // which reads as unrecorded rather than failing the call.
      // #1893: or the platform's stamp, when the worker mounts no middleware to put it there.
      const invocationId = requestIdOf(c);
      let version: string | null | undefined;
      let replayed = false;
      // Options are supplied when ANY of the three concerns applies: `concurrency` is an
      // operation's declaration, a key is the caller's choice, and the invocation id is
      // the platform's — all independent. One bag, one pass — the seam #129 built and
      // this declared into.
      //
      // #1237 belongs in this condition and not only in the bag: the ordinary operation
      // declares no concurrency and is called without an idempotency header, so gating on
      // the first two left `invokeOptions` undefined and the id never reached the scope.
      // That is the common path — most events would have gone unstamped while the two
      // guarded kinds looked fine.
      // D-90: the process runs the call started, for a route declared to wait for one.
      const started: { job: string; runId: string }[] = [];
      const invokeOptions =
        guarded || idempotencyKey !== undefined || invocationId !== undefined || record !== undefined || op.waits !== undefined
          ? {
              ...(op.waits === undefined ? {} : { onProcessStarted: (run: { job: string; runId: string }) => started.push(run) }),
              ...(ifMatch === undefined ? {} : { ifMatch }),
              ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
              // #1237: the id `invocationLog` minted for this request, so every event
              // the call emits carries it and the trace view can group them — and join
              // them to the line that knows the call's duration. Absent when the
              // middleware is not mounted, which `lint:invocation-log` already refuses.
              ...(invocationId === undefined ? {} : { invocationId }),
              ...(guarded
                ? {
                    onEntityVersion: (v: string | null) => {
                      version = v;
                    },
                  }
                : {}),
              onIdempotentReplay: () => {
                replayed = true;
              },
              // #1746: what the operation emitted, for the invocation log line.
              ...(record
                ? {
                    onEmitted: (report: NonNullable<InvocationRecord['emitted']>) => {
                      record.emitted = report;
                    },
                    // #2762: on a failed call too — the scope host reports either way.
                    onLogLines: (count: number) => {
                      record.logLines = count;
                    },
                  }
                : {}),
            }
          : undefined;
      const result = await stub.invoke(name, externalInput(payload), invokeOptions);
      // It ran and committed: a moved refusal met after this (the run's poll, the app's `respond`) is no
      // longer one where nothing ran, so it is never named to the router, which would send it again.
      delete reached.scopeId;
      // #1331: the field walk, on the RESULT rather than the serialised body, and before
      // `respond`, so a vertical that owns its envelope is observed like every other. Only
      // when there is a record to write it to, and only on a request the router armed it for
      // (#1923) — decided when the request was stamped, so an unarmed request pays one
      // lookup here. The walk only reads: the result handed on below is the same object.
      if (record && outputWalk && fieldCoverageArmed(c.req.raw)) {
        const observed = observeOutputFields(result, outputWalk);
        if (observed) record.outputFields = observed;
      }
      // Set BEFORE `respond`, so a vertical that owns its envelope still gets the
      // validator on its response without writing header code — and can still
      // override it, since it holds the `Context` too.
      //
      // A null version is left absent rather than sent as an empty tag: the entity
      // has no history, and `ETag: ""` would be a validator a client could echo
      // back at a write that must refuse it.
      if (version != null) c.header(ETAG_HEADER, etagOf(version));
      // Advisory, and set before `respond` for the same reason the `ETag` is: a
      // vertical that owns its envelope should not have to write header code to
      // let a client tell a replay from a first request.
      if (replayed) c.header(IDEMPOTENCY_REPLAYED_HEADER, 'true');
      if (op.waits !== undefined) {
        // D-90: wait for the process the call started, as long as the caller prefers and the mount
        // allows; answer with the run's end, or with where to follow it.
        const runId = started.find((run) => run.job === op.waits!.job)?.runId;
        const waitMs = Math.min(preferredWaitSeconds(c.req.header('prefer')) * 1000, maxWaitMs);
        const run = runId === undefined ? null : await waitForRun(stub, runId, waitMs, pollMs);
        // A run that is still going, or one this call started and cannot read the end of, is
        // followed: `done` is a promise that the process ended, so it is never said on a guess.
        if (runId !== undefined && (run === UNREAD || run?.status === 'running')) {
          const location = runStatusPath(runStatusBase, runId);
          c.header('Location', location);
          const accepted = { outcome: 'accepted' as const, handle: runId, result };
          if (!options.respond) return externalJson(c, accepted, 202);
          // A vertical that owns its envelope shapes this body too; the status and `Location` stay
          // the wait's, since a client follows the run by them whatever the body says.
          const shaped = await options.respond(c, accepted, name);
          const headers = new Headers(shaped.headers);
          headers.set('Location', location);
          return new Response(shaped.body, { status: 202, headers });
        }
        const done = { outcome: 'done' as const, result, run: run === UNREAD ? null : run };
        if (options.respond) return await options.respond(c, done, name);
        return externalJson(c, done);
      }
      if (options.respond) return await options.respond(c, result, name);
      // A paged read's BODY is the entries; the walk rides in headers (#829).
      //
      // The kernel-side shape stays `Page<T>` — an operation is transport-agnostic, and
      // an in-process caller (a test, a seed, another operation) must be able to walk a
      // list with no HTTP response to read headers off. So this is a PROJECTION at the
      // wire, not a change to what an operation returns.
      //
      // Why it is worth a projection at all: wrapping the body renames a live endpoint's
      // response — `[…]` or `{ customers: […] }` becomes `{ entries: […] }` — so adopting
      // paging broke every consumer a vertical could not see, and the rational move was
      // to leave an unbounded list unbounded. It also could not be done AT ALL for a list
      // whose published shape was a bare array: a body cannot be an array and an object
      // at once. In headers, the body is what it always was.
      //
      // `isPage` is checked rather than assumed: a declaration whose handler has not
      // adopted `pageOf` yet must reach the client unchanged, not be emptied into a body
      // of `undefined`.
      if (op.paged && isPage(result)) {
        const link = nextPageLink(c.req.url, result.nextCursor);
        if (link) c.header(PAGE_LINK_HEADER, link);
        const total = (result as { total?: unknown }).total;
        if (typeof total === 'number') c.header(PAGE_TOTAL_HEADER, String(total));
        return externalJson(c, result.entries);
      }
      // #2073: the egress every transport shares (`wire.ts`). A vertical's own `respond`
      // (above) is handed the result untouched: that envelope is its statement (#1331).
      return externalJson(c, result);
    };

    const handler = async (c: Context) => {
      // #1746: the record `invocationLog` handed down, read defensively like the id above.
      // #1893: or the platform's stamp, when the worker mounts no middleware to put it there.
      const record =
        ((c as { get?: (k: string) => unknown }).get?.(INVOCATION_RECORD_KEY) as InvocationRecord | undefined) ??
        invocationStampOf(c.req.raw)?.record;
      if (record) record.operation = name;
      const reached: { scopeId?: string } = {};
      try {
        return await invoke(c, record, reached);
      } catch (err) {
        // Before the vertical's own mapping gets a look, so the code is the kernel's
        // reading of the failure whatever envelope the vertical answers with.
        const code = errorCodeOf(err);
        if (record && code !== undefined) record.problemCode = code;
        // The copy of the scope it reached is no longer the one served, and nothing ran: the platform's
        // answer, with the word the router reads, never the vertical's envelope, which would drop it.
        const moved = reached.scopeId === undefined ? null : scopeMovedProblem(c, err, reached.scopeId);
        if (moved) return moved;
        // #1331: the walk ran on the result, but `respond` or the serialisation then threw
        // (a `BigInt` in the body, say), so no response carried those fields — a failed call
        // never reports any.
        if (record) delete record.outputFields;
        const mapped = await options.onError?.(c, err, name);
        if (mapped) return mapped;
        const seen = classifyError(err);
        // No opinion means exactly that: re-throw UNTOUCHED so the vertical's own
        // `app.onError` still gets the error it has always got, and can still map
        // its own domain vocabulary. Only what the kernel itself names — a refused
        // permission, an input that failed to parse, a runtime fault — is decided
        // here, because those are not a vertical's to guess at (#791).
        if (!seen) throw err;
        // One that already IS an HTTPException travels on as itself — re-wrapping
        // would drop a custom `res` a route deliberately attached to it.
        if (err instanceof HTTPException) throw err;
        // Re-thrown as an HTTPException rather than answered directly, so an app
        // that owns an error envelope keeps owning it — `mountPlatformSurface`'s
        // handler reads the status and wraps the message. An app with no handler
        // gets Hono's own response at the right status instead of a bare 500.
        throw new HTTPException(seen.status, { message: seen.message, cause: err });
      }
    };

    if (method === 'GET') app.get(full, handler);
    else if (method === 'POST') app.post(full, handler);
    else if (method === 'PUT') app.put(full, handler);
    else if (method === 'PATCH') app.patch(full, handler);
    else app.delete(full, handler);

    mounted.push({ operation: name, method, path: full });
  }

  // The third rendering of the catalog these routes are the first of (#112). Mounted
  // from here rather than asked for, because it is derived from exactly what was just
  // mounted: an operation with `http` is a route AND a tool, and there is no second
  // declaration that could disagree. Not added to `mounted` — the return value names
  // operation routes, and this is one endpoint carrying all of them.
  if (options.mcp !== false) {
    mountMcp(app, surface ?? operations, resolveStub, {
      // D-90: a tool call waits as the route does, unless the MCP options say otherwise.
      ...(options.maxWaitMs === undefined ? {} : { maxWaitMs: options.maxWaitMs }),
      ...(options.waitPollMs === undefined ? {} : { waitPollMs: options.waitPollMs }),
      ...(options.mcp ?? {}),
      basePath: base,
    });
  }

  return mounted;
}

/** The slice of a `defineRoutes` entry the mount reads, structurally. */
interface RouteDecl {
  readonly http: { readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string };
  readonly input?: unknown;
  readonly output?: unknown;
  readonly status?: RouteStatus;
  readonly statuses?: readonly RouteStatus[];
}

type SafeParse = (
  value: unknown,
) => { success: true; data: unknown } | { success: false; error: { message: string; issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }> } };

/**
 * A parse failure as an operator's log line may name it: the distinct issue PATHS, at most ten,
 * never a value or a message, because what failed to parse may be anybody's data. An array index
 * is written `[]` (`entries[].firstSeen`), so a field that fails in every row of a list is one
 * path, and a second failing field still makes the ten.
 */
export function issuePathsOf(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>): string[] {
  const pathOf = (path: ReadonlyArray<PropertyKey>) =>
    path.map((seg, i) => (typeof seg === 'number' ? '[]' : `${i === 0 ? '' : '.'}${String(seg)}`)).join('');
  return [...new Set(issues.map((i) => pathOf(i.path)))].slice(0, 10);
}

/**
 * A declared route answered outside its declared output (#2401). That is the host's fault (the
 * handler, or an upstream it relayed, disagrees with the declaration), never the caller's, so it
 * is `internal`: a 500 with no `detail`, since the issues describe the schema's internals and are
 * no use to the caller. They ride here instead, for the app's own log, as `issuePathsOf` names them.
 */
export class RouteOutputMismatch extends SubstratError {
  readonly route: string;
  readonly issuePaths: readonly string[];

  /** `status`: an `answered()` status the route does not list, when that is the disagreement. */
  constructor(route: string, issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>, status?: number) {
    super(
      'internal',
      status === undefined
        ? `mountRoutes: '${route}' answered outside its declared output`
        : `mountRoutes: '${route}' answered ${status}, a status it does not declare`,
    );
    this.route = route;
    this.issuePaths = issuePathsOf(issues);
  }
}

/** A declared schema's `safeParse`, read structurally — this package does not import zod. */
function safeParseOf(schema: unknown): SafeParse | undefined {
  const fn = (schema as { safeParse?: unknown } | undefined)?.safeParse;
  return typeof fn === 'function' ? (fn.bind(schema) as SafeParse) : undefined;
}

export interface MountRoutesOptions<Ctx> {
  /**
   * Prefix for every route — it may carry Hono parameters of its own. The dashboard's
   * `/api/teams/:teamId` is one: the team is the mount's to resolve (`context`), not a
   * field any route declares, which is why a base parameter never reaches `input`.
   */
  readonly basePath: string;
  /**
   * Resolve what every handler runs against, before the input is parsed — so a caller
   * with no session is a 401, not a 400 about a field they had no business sending.
   * Throw an `HTTPException` to refuse.
   */
  readonly context: (c: Context) => Promise<Ctx>;
}

/**
 * Mount a declared route set (#2170) — `mountOperations`' twin for routes whose handler
 * is host code rather than an operation.
 *
 * Everything that is a fact about the DECLARATION is done here, once, for every route:
 * the path and its registration order (§ `comparePaths`, and `assertNoUnreachable` for
 * what ordering cannot resolve), the query coercion a URL needs (§ `queryCoercers`),
 * the input parse (a refusal is a 400 naming the field), and the output parse — so a
 * response carries exactly what the route declares, and a handler that answers outside
 * it is a 500 (`RouteOutputMismatch`, which names the route to the app's log) rather than a
 * field the client silently reads as absent.
 *
 * What it does NOT do is decide a domain error's status: a handler's throw reaches the
 * app's `onError` untouched, as `mountOperations`' unmapped errors do.
 */
export function mountRoutes<Routes extends Readonly<Record<string, RouteDecl>>, Ctx>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  routes: Routes,
  options: MountRoutesOptions<Ctx>,
): (handlers: RouteImpl<Routes, Ctx>) => { route: string; method: string; path: string }[] {
  // Curried, like `defineOperations`, so `Ctx` is inferred from `context` alone and the
  // handler map is then checked against it. Taking both in one call left TypeScript to
  // infer `Ctx` from a mapped type and a context-sensitive arrow at once, and it settled
  // on `unknown` — which refuses every correctly typed handler.
  return (handlers) => mountDeclaredRoutes(app, routes, handlers as unknown as Record<string, unknown>, options);
}

function mountDeclaredRoutes<Ctx>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  routes: Readonly<Record<string, RouteDecl>>,
  handlers: Readonly<Record<string, unknown>>,
  options: MountRoutesOptions<Ctx>,
): { route: string; method: string; path: string }[] {
  const declared = Object.keys(routes)
    .map((name) => [name, routes[name] as RouteDecl] as const)
    .sort(
      ([aName, a], [bName, b]) =>
        comparePaths(a.http.path, b.http.path) ||
        (a.http.method < b.http.method ? -1 : a.http.method > b.http.method ? 1 : 0) ||
        (aName < bName ? -1 : aName > bName ? 1 : 0),
    );
  assertNoUnreachable(declared);

  const mounted: { route: string; method: string; path: string }[] = [];
  for (const [name, decl] of declared) {
    const handle = handlers[name] as unknown as ((ctx: Ctx, input: unknown) => unknown) | undefined;
    // The `satisfies RouteImpl` clause makes this a compile error; this is the runtime
    // half, for a map assembled by spreading.
    if (typeof handle !== 'function') throw new Error(`mountRoutes: '${name}' is declared but has no handler`);
    const { method, path } = decl.http;
    const params = pathParams(path);
    const full = `${options.basePath}${toHonoPath(path)}`;
    const takesBody = method === 'POST' || method === 'PUT' || method === 'PATCH';
    const coercers = queryCoercers(decl.input as HttpDecl['input']);
    const repeated = repeatedFields(decl.input as HttpDecl['input']);
    const parseIn = safeParseOf(decl.input);
    const parseOut = safeParseOf(decl.output);
    if (decl.output !== undefined && !parseOut) throw new Error(`mountRoutes: '${name}' declares an output that is not a schema`);

    const typed = (values: Record<string, string | undefined>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [field, raw] of Object.entries(values)) {
        const coerce = coercers[field];
        out[field] = coerce && raw !== undefined ? coerce(raw) : raw;
      }
      return out;
    };

    const handler = async (c: Context) => {
      const ctx = await options.context(c);
      const fromPath: Record<string, string | undefined> = {};
      for (const p of params) fromPath[p] = c.req.param(p);
      let input: unknown;
      if (parseIn) {
        let payload: Record<string, unknown>;
        if (takesBody) {
          const raw = await c.req.text();
          payload = { ...(raw ? (parseBody(raw) as Record<string, unknown>) : {}), ...typed(fromPath) };
        } else {
          const query: Record<string, unknown> = typed(c.req.query());
          for (const [field, coerce] of repeated) {
            const values = c.req.queries(field);
            if (values) query[field] = coerce ? values.map(coerce) : values;
          }
          payload = { ...query, ...typed(fromPath) };
        }
        const parsed = parseIn(payload);
        if (!parsed.success) throw new HTTPException(400, { message: parsed.error.message });
        input = parsed.data;
      }
      const result = await handle(ctx, input);
      // `answered(status, body)` picks one of the route's other declared statuses; a status it
      // does not list is the handler disagreeing with the declaration, like a mistyped body.
      // Checked before the no-output 204, which would otherwise swallow it.
      const answer = result instanceof RouteAnswer ? result : undefined;
      if (answer && !decl.statuses?.includes(answer.status)) throw new RouteOutputMismatch(name, [], answer.status);
      if (!parseOut) return c.body(null, 204);
      const out = parseOut(answer ? answer.body : result);
      if (!out.success) throw new RouteOutputMismatch(name, out.error.issues);
      return c.json(out.data as object, answer?.status ?? decl.statuses?.[0] ?? decl.status ?? 200);
    };

    if (method === 'GET') app.get(full, handler);
    else if (method === 'POST') app.post(full, handler);
    else if (method === 'PUT') app.put(full, handler);
    else if (method === 'PATCH') app.patch(full, handler);
    else app.delete(full, handler);
    mounted.push({ route: name, method, path: full });
  }
  return mounted;
}

/** The path `mountRunStatus` answers at, in Hono's syntax. */
const RUN_STATUS_ROUTE = '/runs/:runId';

/**
 * `GET {base}/runs/{runId}` (D-90): a process run's status, for the person following it. Answers
 * 404 to everyone the run is not theirs to read, as for a run that is not there (`processRunStatusFor`).
 * Refused at mount when a declared operation answers at the same path.
 */
function mountRunStatus(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  base: string,
  declared: readonly (readonly [string, HttpDecl & { http: NonNullable<HttpDecl['http']> }])[],
  resolveStub: ResolveStub,
  options: MountOperationsOptions,
): void {
  const at = `${base}${RUN_STATUS_ROUTE}`;
  // Both ways round: an operation's pattern that answers at a run's address (`/runs/{id}`), and a
  // literal path the status route would answer for it (`/runs/special`).
  const clash = declared.find(([, op]) => {
    if (op.http.method !== 'GET') return false;
    const path = `${base}${toHonoPath(op.http.path)}`;
    return (
      routeAnsweringAt([{ method: 'GET', path }], `${base}/runs/x`) !== undefined ||
      routeAnsweringAt([{ method: 'GET', path: at }], path) !== undefined
    );
  });
  if (clash) {
    throw new Error(
      `mountOperations: '${clash[0]}' is bound to GET ${clash[1].http.path}, which answers at ${at}, where an operation declared to wait is followed — move the operation`,
    );
  }
  app.get(at, async (c) => {
    try {
      if (carriesAct(c.req.header('authorization'))) {
        throw new HTTPException(401, { message: 'a delegated token is accepted only at the MCP endpoint' });
      }
      const stub = await resolveStub(c);
      const run = stub.runStatus ? await stub.runStatus(c.req.param('runId') ?? '') : null;
      if (run === null) throw substratError('not_found', 'no process run of yours by that id', { reason: 'run_not_found' });
      return externalJson(c, run);
    } catch (err) {
      const mapped = await options.onError?.(c, err, 'run-status');
      if (mapped) return mapped;
      const seen = classifyError(err);
      if (!seen || err instanceof HTTPException) throw err;
      throw new HTTPException(seen.status, { message: seen.message, cause: err });
    }
  });
}
