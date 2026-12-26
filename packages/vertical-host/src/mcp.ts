/**
 * The MCP surface, derived from the SAME declarations as the route table.
 *
 * A vertical already says everything a tool needs: `summary` is a sentence, `input`
 * is a real Zod object, `permission` is the key the operation checks, and `http` is
 * the statement that this operation faces the network at all. So this is a THIRD
 * rendering of one catalog — REST, OpenAPI, MCP — and not a second description of
 * anything. There is nothing to declare and nothing to keep in sync: a vertical that
 * mounts its operations has an MCP endpoint, zero rows of setup (#112).
 *
 * ## `http` is the declaration
 *
 * An operation with `http` becomes a tool; one without does not. That is the exact
 * boundary `mountOperations` already draws — a composed engine's in-scope operations
 * carry no `http`, because the engine is entity-agnostic and does not own a URL shape,
 * so the vertical decides theirs. An `mcp:` block in the model would restate a fact
 * `http` already carries, and would drift the first time a route was renamed.
 *
 * ## Exposure is not authorization
 *
 * Every tool maps to a route that already exists, behind the same bearer verification
 * and the same `assertAllowed(await ctx.check(…))` inside the operation. Anything an
 * agent can do here it could already do with `curl` and the same token, which is why
 * this can default ON without being a permission decision made by omission. It is a
 * rendering, not a new door.
 *
 * The corollary is the split this file draws between two kinds of failure:
 * **authentication** is transport-level (no principal ⇒ HTTP 401, which is what makes
 * a client start its OAuth flow), while **authorization** is in-band (`isError: true`
 * on the tool result, so the agent reads "you may not do that" and picks something
 * else instead of the whole session failing).
 *
 * ## What this does NOT solve
 *
 * Tool COUNT. ticket0 routes 59 operations, and its `desk-admin` role holds 16 of its
 * 19 permission keys — so filtering a tool list by what the caller may do would remove
 * almost nothing for the one persona most likely to hold an MCP client. Curation is
 * `mcp: false` today (declaration-time, "never a tool for anyone" — the recording and
 * service operations), and per-consumer app scoping later (#111), which is where a
 * COHERENT subset actually belongs: which tools a consumer needs is a fact about the
 * consumer, not about the operation or the caller.
 *
 * A permission filter is still worth having as a least-privilege floor — dramatic for
 * a narrow principal, marginal for an admin — and `tools/list` applies one (#3360): a tool
 * is shown when the caller could pass its leading key (`ScopeStub.heldPermissions`, which
 * counts a key held on a single entity) and the delegation, if any, reaches it. It is
 * presentation, not authorization, so a stub that cannot say is shown everything.
 *
 * ## Delegated calls (#1824)
 *
 * Another app may call this endpoint FOR a user, with a token the team auth-server minted by
 * RFC 8693 exchange: the user as `sub`, the app acting as `act`, and a `scope` of this
 * vertical's permission keys. That scope is a CEILING, not a grant, held in two places. This
 * mount refuses a tool whose leading permission key is outside it, early and in words an
 * agent can read. The kernel holds every permission decision the call then makes (#3178):
 * the stub is minted with `getScope(…, { delegation })`, so a second `ctx.check`, an entity
 * check or a grant-scoped read refuses a key outside the scope exactly as it refuses one the
 * user lacks. So a delegated call does at most what the user may AND what was delegated.
 *
 * The bearer verifier (`@substrat-run/vertical-auth`) decides whether a delegated token is
 * admitted at all, and only through this mount's CHANNEL: `mcpChannelOf(c)` names the resource
 * this endpoint answers as, for the span of its own `resolveStub` call and nowhere else, and
 * the verifier admits a delegated token only when handed it. The subject it resolves reports
 * the delegation, and the vertical's `resolveStub` hands it to both holders in one call,
 * `mcpScopeOptions(c, subject)`: it parks it for this mount's per-tool check and returns the
 * `getScope` options that carry it to the kernel. Two things fail closed:
 *
 *  - A tool with no single leading key (`narrows`, or no permission declared) is out of
 *    every delegated scope, since no key says what it reaches.
 *  - A bearer that carries `act` with no delegation handed over has every call refused.
 *    That is a host that admitted the token without wiring the ceiling, or a verifier too
 *    old to know `act` and taking it for the user. Read without the signature, like the
 *    audience check below, which is safe for the same reason: it can only refuse.
 *
 * What this mount cannot see is whether the stub carries the delegation: a `resolveStub` that
 * calls `setMcpDelegation` alone gets the per-tool check and nothing behind it.
 */
import { recordAuthCheck } from '@substrat-run/contracts/auth-diagnostics';

import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  z,
  listPageQuery,
  LIST_PAGE_DEFAULT,
  LIST_PAGE_MAX,
  LIST_SORT_PARAM,
  MCP_AUTHORIZATION_SERVERS_PATH,
  mcpEndpointPath,
  mcpResourceOf,
  errorCodeOf,
  SOURCE_READ_PROOF_PREFIX,
  SOURCE_UPLOAD_PROOF_PREFIX,
  WAIT_DEFAULT_SECONDS,
  WAIT_MAX_SECONDS,
} from '@substrat-run/contracts';
import { externalInput, externalResult } from './wire.js';
import { globalFetch, PermissionDenied, type FetchLike, type PersonScopeOptions, type ScopeStub } from '@substrat-run/kernel';
import {
  appsCall,
  appsSearch,
  MCP_APPS_CALL_TOOL,
  MCP_APPS_LINE_CALLS_MAX,
  MCP_APPS_SEARCH_TOOL,
  MCP_APPS_TOOL_NAMES,
  type McpAppRoute,
  type McpAppsLine,
} from './mcp-apps.js';
import { fieldCoverageArmed, INVOCATION_RECORD_KEY, invocationStampOf, requestIdOf, type InvocationRecord } from './invocation-log.js';
import { classifyError, messageOf, problemResponse } from './errors.js';
import { observeOutputFields, outputWalkOf, type OutputWalk } from './field-coverage.js';
import { isOperationSurface, readOperationSurface, type OperationSurface } from './operation-surface.js';
import { assertDistinctToolNames, assertMcpPathFree, bearerClaims, carriesAct } from './mcp-guard.js';
import { liftImages, type ImageBudget, type LiftedImages } from './mcp-images.js';
import { MCP_LEGACY_VERSIONS, MCP_PROTOCOL_VERSIONS, mcpEraOf, mcpLineOf, modernReply } from './mcp-protocol.js';
import { clientOfInitialize, clientOfRequest, MCP_SESSION_HEADER, newSessionId, type McpClient } from './mcp-session.js';
import { UNREAD, waitForRun, WAIT_POLL_MS } from './run-wait.js';
import {
  keywordToolIndex,
  MCP_SEARCH_LIMIT_DEFAULT,
  MCP_SEARCH_LIMIT_MAX,
  MCP_SEARCH_QUERY_MAX,
  MCP_SEARCH_TOOL,
  searchMatchOf,
} from './mcp-search.js';

/** What `invocationLog` handed this request (#1746, #1237). Both absent without the middleware. */
interface McpInvocation {
  record: InvocationRecord | undefined;
  invocationId: string | undefined;
  /**
   * #1331: the router armed the field walk for this request (#1923). Read once where the
   * Hono context is, so a tool call in a batch pays nothing per call to find out.
   */
  fieldCoverage: boolean;
  /** #3459: what this request's tool results have used of the image byte limit. */
  imageBudget: ImageBudget;
  /**
   * #3705: the deployment's policy for this request's MCP client, on the code-mode endpoint when
   * it is given one (`MountMcpOptions.code.clientPolicy`). Absent: no client ceiling. Read once per
   * request, after `resolveStub` (which is where a vertical hands the client over).
   */
  clientPolicy?: McpClientPolicy;
  /** The endpoint's `instructions` for this request, resolved only when it carries `initialize` or `server/discover`. */
  instructions?: string;
  /**
   * #3360: the person's other apps, on `/api/mcp` when the mount is given `apps` and the caller is
   * not itself delegated. Absent: neither `apps_search` nor `apps_call` is listed or answered.
   */
  apps?: McpAppsLine;
}

/**
 * What an endpoint tells a client about using its tools together (`MountMcpOptions.instructions`):
 * text, or a function resolved per request, since a hosted install's text may be its own.
 */
export type McpInstructions = string | ((c: Context) => string | undefined | Promise<string | undefined>);

export { MCP_PROTOCOL_HEADER, MCP_PROTOCOL_VERSIONS } from './mcp-protocol.js';
export { MCP_SESSION_HEADER, type McpClient } from './mcp-session.js';

/** The `http` + tool fragment this derivation reads, structurally (see `HttpDecl`). */
interface McpDecl {
  readonly summary?: string;
  /** A scope key, or `{ key, … }` narrowing it to one entity. Absent with `narrows`. */
  readonly permission?: unknown;
  readonly input?: z.ZodObject<z.ZodRawShape>;
  readonly output?: z.ZodType;
  readonly http?: { readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string };
  readonly paged?: { readonly sortKey?: string; readonly order?: 'asc' | 'desc'; readonly total?: boolean; readonly position?: boolean };
  /** D-90: the operation's call waits for the process it starts (`declared-wait.ts`). */
  readonly waits?: { readonly job: string };
  /** `false` ⇒ never a tool. An object may enrich what the model is told, name image fields, or hint what a write does. */
  readonly mcp?:
    | false
    | {
        readonly description?: string;
        readonly images?: readonly string[];
        readonly destructive?: boolean;
        readonly idempotent?: boolean;
        readonly readOnly?: boolean;
      };
}

/** One derived tool, plus what dispatching it needs. */
export interface McpTool {
  /** The MCP-safe name (`ticket0/get-desk` → `ticket0_get-desk`). */
  readonly name: string;
  /** The operation this dispatches to — the name `ScopeStub.invoke` takes. */
  readonly operation: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
  };
  /** Literal-valued input fields the model pins; a caller cannot talk the tool out of them. */
  readonly pinned: Record<string, unknown>;
  readonly paged: boolean;
  readonly takesInput: boolean;
  /**
   * The leading permission key the operation checks — the key a delegated scope is held
   * against (#1824). Absent when it declares none (`narrows`), which no delegation reaches.
   */
  readonly permission?: string;
  /** #1331: how a result is walked for field coverage, read once here. Absent when the output names no fields. */
  readonly outputWalk?: OutputWalk;
  /**
   * The top-level output columns a caller may select with `fields`. Absent when the tool
   * is not a read, or when its output names no fields (a scalar, a union), since a
   * projection needs a list to be chosen from.
   */
  readonly selectable?: readonly string[];
  /** The output fields answered as MCP image content (`mcp.images`, #3459). */
  readonly images?: readonly string[];
  /** D-90 (K-77): the job whose process a call waits for, as the operation's route does. */
  readonly waits?: string;
}

/**
 * `ticket0/get-desk` → `ticket0_get-desk`.
 *
 * An operation name is a path (`module/verb`), and a tool name is matched by clients
 * against `^[a-zA-Z0-9_-]+$` — a `/` is rejected outright by some and silently mangled
 * by others. So the separator becomes `_` and every other out-of-class character with
 * it, while a HYPHEN is left alone: it is already in the class, and collapsing it too
 * would make `a/b-c` and `a/b_c` the same tool for no gain. The transform is still
 * lossy enough to collide, which is why the derivation checks (below) rather than
 * trusting that two operation names stay distinct through it.
 */
export function mcpToolName(operation: string): string {
  return operation.replace(/[^a-zA-Z0-9_-]+/g, '_');
}

/**
 * Zod → JSON Schema, draft 2020-12, with the `$schema` key dropped (as `openapi.ts` does).
 *
 * **Degrades rather than throws**, and the reason is the call site: this runs inside
 * `mountOperations`, so a schema it cannot convert would stop a vertical from booting —
 * every route gone because one tool description could not be rendered. An optional
 * surface must never be able to do that. `mountOperations` reads `input` structurally
 * (`{ shape?: … }`) and several suites pass a plain object, which is legal there and
 * unconvertible here; a permissive schema is the honest answer for both.
 */
function jsonSchemaOf(schema: z.ZodType, io: 'input' | 'output' = 'input'): Record<string, unknown> {
  // Zod 4 marks its own with `_zod`. Checked before converting because
  // `z.toJSONSchema` throws on anything else rather than returning a result.
  if (!(schema as { _zod?: unknown } | undefined)?._zod) return { type: 'object', properties: {} };
  try {
    const { $schema: _drop, ...rest } = z.toJSONSchema(schema, { io, target: 'draft-2020-12' }) as Record<
      string,
      unknown
    > & { $schema?: unknown };
    return rest;
  } catch {
    return { type: 'object', properties: {} };
  }
}

/** The key a declared leading `permission` checks: the string itself, or its `key`. */
function leadingKeyOf(permission: unknown): string | undefined {
  if (typeof permission === 'string') return permission;
  const key = (permission as { key?: unknown } | null | undefined)?.key;
  return typeof key === 'string' ? key : undefined;
}

/** Zod's internal definition, read structurally — the same shape `operations-routes.ts` reads. */
function literalPins(input: z.ZodObject<z.ZodRawShape> | undefined): Record<string, unknown> {
  const shape = (input as unknown as { shape?: Record<string, unknown> } | undefined)?.shape;
  if (!shape) return {};
  const out: Record<string, unknown> = {};
  for (const [field, schema] of Object.entries(shape)) {
    const def = (schema as { _zod?: { def?: { type?: string; values?: unknown[]; value?: unknown } } })?._zod?.def;
    if (def?.type !== 'literal') continue;
    const values = def.values ?? (def.value === undefined ? undefined : [def.value]);
    if (Array.isArray(values) && values.length === 1) out[field] = values[0];
  }
  return out;
}

/**
 * The page trio, spelled into the tool's own schema.
 *
 * Over HTTP these ride in the query string and the mount supplies them; an MCP call has
 * no query string, so a paged read whose schema did not name them would look to an agent
 * like a list that returns everything. It then pulls the first page and concludes that
 * is the whole table — a wrong answer with no error anywhere, which is the failure mode
 * this platform spends the most effort refusing.
 */
function pageFields(sortKey: string | undefined, order: 'asc' | 'desc' | undefined): Record<string, unknown> {
  return {
    // The bound is STATED, not just enforced. The ceiling refuses rather than caps, so
    // an agent that cannot see the maximum discovers it by getting an error — and the
    // default matters too, since "how many did I just get" is otherwise a guess.
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: LIST_PAGE_MAX,
      default: LIST_PAGE_DEFAULT,
      description: `How many entries to return (1–${LIST_PAGE_MAX}, default ${LIST_PAGE_DEFAULT}). Above the maximum is refused, not capped.`,
    },
    cursor: { type: 'string', description: 'Continue a previous page — the cursor it returned.' },
    // The DECLARED direction is what a call that names none is served (#2001), so it is
    // stated; an undeclared one is the handler's own choice, and is not guessed at here.
    order: {
      type: 'string',
      enum: ['asc', 'desc'],
      ...(order === undefined ? { description: 'Walk direction.' } : { default: order, description: `Walk direction (default ${order}).` }),
    },
    ...(sortKey === undefined
      ? {}
      : { [LIST_SORT_PARAM]: { type: 'string', description: `Sort column. Defaults to ${sortKey}.` } }),
  };
}

/**
 * The `fields` argument, spelled into a read's own schema.
 *
 * A result is the whole entry, and an entry can be wide: every column of every row of a
 * page is tokens the model pays for whether or not it reads them. The names are an enum
 * of what the declared output carries, so the model chooses from the real columns instead
 * of guessing one and getting an error — and an unknown name is refused, not ignored,
 * because a typo silently returning `{}` rows reads as "the data is empty".
 */
function fieldsParam(names: readonly string[]): Record<string, unknown> {
  return {
    type: 'array',
    items: { type: 'string', enum: [...names] },
    minItems: 1,
    uniqueItems: true,
    description:
      'Return only these columns of each entry, to keep the answer small. Omit for every column. ' +
      'Applies to the entries of a page; the cursor and paging fields are always returned.',
  };
}

/**
 * Keep only `fields` of the result's entries, in the order asked.
 *
 * Runs on the EXTERNAL result (after `externalResult` has taken out what must not leave),
 * so it can only remove: nothing it does can put a column back.
 */
function project(value: unknown, walk: OutputWalk | undefined, fields: readonly string[]): unknown {
  const pick = (entry: unknown): unknown => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    // `fromEntries` defines own properties, where `out[f] = …` on a column named `__proto__`
    // would set the prototype and drop the column from the JSON.
    return Object.fromEntries(
      fields.filter((f) => Object.hasOwn(entry, f)).map((f) => [f, (entry as Record<string, unknown>)[f]]),
    );
  };
  if (!walk?.list) return pick(value);
  if (Array.isArray(value)) return value.map(pick);
  if (walk.paged && value !== null && typeof value === 'object' && Array.isArray((value as { entries?: unknown }).entries)) {
    const page = value as { entries: unknown[] };
    return { ...page, entries: page.entries.map(pick) };
  }
  return value;
}

/**
 * What a tool does to the world, from its method and what the declaration adds (`mcp.destructive`,
 * `mcp.idempotent`, `mcp.readOnly`). A `GET` reads; a write method reads only when it says so. A
 * declaration speaks only for a write, and never takes away the caution a `DELETE` has, so a
 * declaration `defineOperations` would refuse changes nothing here.
 */
function hintsOf(
  method: NonNullable<McpDecl['http']>['method'],
  declared: { readonly destructive?: boolean; readonly idempotent?: boolean; readonly readOnly?: boolean } | undefined,
): McpTool['annotations'] {
  // `readOnly` is a write method's word that it only reads (#4710). A `DELETE` never takes it, nor a write
  // that also says it destroys: a declaration `defineOperations` would refuse changes nothing here.
  if (method === 'GET' || (declared?.readOnly === true && method !== 'DELETE' && declared.destructive !== true)) {
    return { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
  }
  return {
    readOnlyHint: false,
    destructiveHint: method === 'DELETE' || declared?.destructive === true,
    idempotentHint: typeof declared?.idempotent === 'boolean' ? declared.idempotent : method === 'PUT' || method === 'DELETE',
  };
}

/**
 * Derive the tool list from a module's declared operations.
 *
 * Exported so a vertical can see what its MCP surface actually is — in a test, or in a
 * script that prints it — without standing up an HTTP server to ask.
 */
export function mcpToolsOf(operations: Readonly<Record<string, object>>): McpTool[] {
  const tools: McpTool[] = [];
  assertDistinctToolNames(operations, mcpToolName, 'mcpToolsOf');

  for (const operation of Object.keys(operations).sort()) {
    const op = operations[operation] as McpDecl | undefined;
    // `http` is the declaration: no route, no tool. `mcp: false` is the opt-out.
    if (!op?.http || op.mcp === false) continue;

    const name = mcpToolName(operation);
    const declared = op.input ? jsonSchemaOf(op.input) : { type: 'object', properties: {} };
    const shape = declared as { properties?: Record<string, unknown>; required?: string[] };
    const inputSchema: Record<string, unknown> = {
      ...declared,
      type: 'object',
      properties: {
        ...(shape.properties ?? {}),
        ...(op.paged ? pageFields(op.paged.sortKey, op.paged.order) : {}),
      },
    };

    const method = op.http.method;
    const outputWalk = outputWalkOf(op.output, op.paged !== undefined);
    // A read may be narrowed to the columns the model needs. Reads only: a mutation's
    // answer is the confirmation of what it did, and trimming that is a surprise.
    // A declared `fields` input wins — it is the vertical's own word and means something else.
    const selectable =
      method === 'GET' && !('fields' in (shape.properties ?? {}))
        ? outputWalkOf(op.output, op.paged !== undefined, Infinity)?.fields
        : undefined;
    if (selectable) inputSchema['properties'] = { ...(inputSchema['properties'] as object), fields: fieldsParam(selectable) };
    const permission = leadingKeyOf(op.permission);
    tools.push({
      name,
      operation,
      // `summary` is written for an API document rather than for tool selection, so a
      // vertical may say more here. Neither is required: the default is the sentence
      // the operation already carries.
      description: (op.mcp && op.mcp.description) || op.summary || operation,
      inputSchema,
      annotations: hintsOf(method, op.mcp || undefined),
      pinned: literalPins(op.input),
      paged: Boolean(op.paged),
      takesInput: Boolean(op.input),
      ...(permission === undefined ? {} : { permission }),
      ...(outputWalk ? { outputWalk } : {}),
      ...(selectable ? { selectable } : {}),
      ...(op.mcp?.images?.length ? { images: op.mcp.images } : {}),
      ...(op.waits ? { waits: op.waits.job } : {}),
    });
  }
  return tools;
}

/**
 * D-90 (K-77): the tool an agent follows a process with, listed beside the tools of operations declared
 * to wait. Such a call answers as its route does, `{ outcome: 'done', result, run }` once the process has
 * ended within the wait, and `{ outcome: 'accepted', handle, result }` while it is still going: the
 * route's 202 carries a status address, and here the handle is what this tool takes. The address itself
 * answers no delegated token, which this endpoint does, so the status is read here.
 */
export const MCP_RUN_STATUS_TOOL = {
  name: 'run_status',
  description:
    'Read where a process stands that an earlier tool call started and answered with `outcome: "accepted"`: pass its ' +
    '`handle`. Answers the run\'s `status` (`running`, `done` or `failed`) and when it started and ended. Call it again ' +
    'later while it is `running`.',
  inputSchema: {
    type: 'object',
    properties: { handle: { type: 'string', minLength: 1, description: 'The `handle` the earlier call answered with.' } },
    required: ['handle'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
} as const;

/**
 * The JSON Schema of what a tool answers, for `search`'s output signature (#3705), or `undefined`
 * when the operation declares no output the mount can read. A paged read's declared `output` is
 * the ENTRY, so its answer is spelled as the page the mount serves around it.
 */
export function answerSchemaOf(decl: object): Record<string, unknown> | undefined {
  const op = decl as McpDecl;
  if (!(op.output as { _zod?: unknown } | undefined)?._zod) return undefined;
  const declared = jsonSchemaOf(op.output as z.ZodType, 'output');
  if (!op.paged) return declared;
  return {
    type: 'object',
    properties: {
      entries: { type: 'array', items: declared },
      nextCursor: { type: ['string', 'null'] },
      ...(op.paged.total ? { total: { type: 'integer' } } : {}),
      ...(op.paged.position
        ? { position: { type: ['string', 'null'] }, rowSequences: { type: 'array', items: { type: 'integer', minimum: 0 } } }
        : {}),
    },
    required: ['entries', 'nextCursor', ...(op.paged.total ? ['total'] : []), ...(op.paged.position ? ['position', 'rowSequences'] : [])],
  };
}

/**
 * A server name, derived rather than declared.
 *
 * Operation names are `module/verb`, so the module the vertical declares most of IS the
 * vertical's name — `ticket0/get-desk`, `ticket0/list-agents` ⇒ `ticket0`. One less
 * thing to pass, and it cannot drift from what the tools are actually called.
 */
function serverNameOf(tools: McpTool[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) {
    const prefix = t.operation.includes('/') ? t.operation.slice(0, t.operation.indexOf('/')) : t.operation;
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  let best = 'substrat-vertical';
  let seen = 0;
  for (const [prefix, n] of counts) {
    if (n > seen) {
      best = prefix;
      seen = n;
    }
  }
  return best;
}

/**
 * What this endpoint publishes about itself as an OAuth 2.0 **protected resource**
 * (RFC 9728) — the half of MCP authorization that belongs to the resource server.
 *
 * Without it a client has to be handed a token out of band: the 401 says "no" and
 * nothing says where to go. With it, a client that gets a 401 reads the
 * `WWW-Authenticate` challenge, fetches the document it names, learns which
 * authorization server issues for this resource, and runs its own flow.
 *
 * A vertical's auth composition knows its issuer. On a hosted install the issuer is
 * per-scope configuration rather than a constant — one script serving many issuers.
 * The default reads the issuer through the local vertical-auth route. Explicit options
 * override that composition for hosts with a different authentication implementation.
 * `authorizationServersOf` in `@substrat-run/vertical-auth` builds it from an
 * instance's resolved configuration.
 *
 * Client REGISTRATION is deliberately absent from all of this: how a client obtains a
 * `client_id` — dynamic registration, or a client-ID metadata document — is a question
 * for the authorization server, which never reaches here. A resource server validates
 * an access token and has no opinion about who minted the client.
 */
export interface ProtectedResourceOptions {
  /**
   * Issuer URLs that mint access tokens for this resource. A function is resolved per
   * request, because a hosted vertical's issuer is per-install.
   *
   * An empty array is a legitimate answer — an instance nobody has configured a login
   * for — and publishes a document with no `authorization_servers` rather than a
   * document naming an issuer that does not exist.
   */
  readonly authorizationServers:
    | readonly string[]
    | ((c: Context) => readonly string[] | Promise<readonly string[]>);
  /** Advertised `scopes_supported`. Omit when the issuer does not scope by resource. */
  readonly scopesSupported?: readonly string[];
  /**
   * The canonical resource identifier. Defaults to this endpoint's own absolute URL
   * (`mcpResourceOf` in `@substrat-run/contracts`). It is also the audience a presented
   * token must name. The platform registers a resource at a team auth-server from the
   * default alone, so a vertical that pins another value here, or mounts the endpoint
   * off `/api/mcp`, is not covered by that registration (#1619).
   */
  readonly resource?: string;
}

export interface MountMcpOptions {
  /** Where to mount. Defaults to `${basePath}/mcp` — i.e. `/api/mcp` on the fleet's convention. */
  readonly path?: string;
  /** RFC 9728 metadata. Defaults to discovery through the local vertical-auth route. */
  readonly protectedResource?: ProtectedResourceOptions;
  /**
   * What the handshake reports. The name defaults to the module prefix the operations
   * share; a vertical that wants its real version passes it, since nothing in a
   * declaration knows one.
   */
  readonly serverInfo?: { readonly name?: string; readonly version?: string };
  /**
   * The `instructions` that `initialize` and `server/discover` answer with: how the
   * tools are meant to be used together, which a client such as Claude reads as guidance for the
   * whole session. Sent as given and never read by the platform; omitted when absent or empty.
   *
   * A function is resolved per request, after the caller is resolved, and only for a request that
   * carries `initialize`: a hosted install's text may be its own configuration, as its issuer is
   * (`protectedResource.authorizationServers`). A function that throws fails that request.
   *
   * It applies to this endpoint only. The code-mode endpoint lists other tools, so it takes its own
   * (`code.instructions`).
   */
  readonly instructions?: McpInstructions;
  /**
   * D-90 (K-77): the most a tool call to an operation declared to wait waits for its process, in
   * milliseconds. A tool call names no preference, so it waits `WAIT_DEFAULT_SECONDS`, held to this.
   * Default `WAIT_MAX_SECONDS`; `mountOperations` passes its own `maxWaitMs`.
   */
  readonly maxWaitMs?: number;
  /** D-90: how often such a call reads its process's status, in milliseconds. Default 250. */
  readonly waitPollMs?: number;
  /**
   * The person's other apps through this endpoint (#3360, decision 3), **off unless given**. With
   * it, `/api/mcp` lists `apps_search` and `apps_call` beside this app's own tools, and serves them
   * over the platform's internal MCP line (`mcp-apps.ts`). Only to a caller acting as themselves:
   * a delegated caller is offered neither.
   *
   * `routes` is this app's register, read per request: the apps the caller reaches, each with its
   * MCP resource. `token` gets a token for one of those resources as the caller, typically
   * vertical-auth's `personToken` with the request's bearer. The app named in a call must be one of
   * `routes`, and its resource is the route's, never the caller's. No operation of this app may
   * take either tool's name.
   */
  readonly apps?: {
    readonly routes: (c: Context) => readonly McpAppRoute[] | Promise<readonly McpAppRoute[]>;
    readonly token: (c: Context, resource: string) => Promise<string>;
    /** The runtime's fetch. Defaults to `globalFetch`; in a worker, the platform's egress delivers the line. */
    readonly fetch?: FetchLike;
  };
  /**
   * The code-mode endpoint (#3705, `docs/rfc/mcp-code-mode.md`), **off unless given**. Mounted
   * beside this one, it lists a single tool, `search`, which finds the app's reads the caller may
   * call (see `mcp-search.ts`). The endpoint behind `path` is unchanged by it.
   *
   * It is its own protected resource: its RFC 9728 document is served at its own well-known path,
   * and a bearer must name its identifier in `aud`. The platform registers only `/api/mcp` at a
   * team auth-server today, so on a hosted install a client cannot get a token for this endpoint
   * yet. That registration is the RFC's open question Q1 and the next step of its plan.
   */
  readonly code?: {
    /** Where to mount. Defaults to `${path}/code`, i.e. `/api/mcp/code`. */
    readonly path?: string;
    /** The resource identifier. Defaults to the endpoint's own absolute URL (`mcpResourceOf`). */
    readonly resource?: string;
    /** This endpoint's handshake `instructions`, as `MountMcpOptions.instructions` is the other's. None unless given. */
    readonly instructions?: McpInstructions;
    /**
     * The deployment's policy per MCP client (#3705, RFC §6), **none unless given**. A third ceiling
     * beside the delegated scope and what the person holds: `search` shows a read only when all
     * three admit it, decided before anything is ranked. Configuration, not code: a function is
     * resolved per request, so a hosted install reads its own delivered configuration, and one that
     * answers `null` or `undefined` puts no client ceiling on that request.
     *
     * The client is the one `mcpScopeOptions(c, subject)` hands over (`AuthSubject.client`). It
     * fails closed: a bearer naming a client none was handed over for, and a function that throws,
     * are shown nothing. `/api/mcp` is not held to it.
     */
    readonly clientPolicy?:
      | McpClientPolicies
      | ((c: Context) => McpClientPolicies | null | undefined | Promise<McpClientPolicies | null | undefined>);
  };
}

/**
 * What one MCP client may reach on the code-mode endpoint (#3705, RFC §6). A ceiling, never a
 * grant: what the person holds and the delegated scope still apply on top of it.
 */
export interface McpClientPolicy {
  /**
   * The reads this client may find: `'all'`, or a list of permission keys (`desk:read`) and
   * operation names (`desk/list-tickets`). A read is admitted when its leading key or its name is
   * listed; one that declares no single key is admitted only by name. Writes are not on the
   * code-mode endpoint yet, so a policy says nothing about them.
   */
  readonly read: 'all' | readonly string[];
}

/** A deployment's client policies (#3705, RFC §6), keyed by the client id the token names. */
export interface McpClientPolicies {
  /** Per client id. A key is matched exactly, and only as an own property. */
  readonly clients: Readonly<Record<string, McpClientPolicy>>;
  /**
   * A client `clients` does not list, and a request no client is named for (a cookie session).
   * Defaults to `{ read: 'all' }`, the RFC's recommendation for its open question Q4: all reads.
   * `{ read: [] }` shows an unlisted client nothing.
   */
  readonly unlisted?: McpClientPolicy;
}

// ── JSON-RPC ─────────────────────────────────────────────────────────────────

type Id = string | number | null;
interface Req {
  jsonrpc?: string;
  id?: Id;
  method?: string;
  params?: Record<string, unknown>;
}

/** One endpoint's answer to one JSON-RPC message: `null` for a notification, which gets none. */
type McpHandler = (msg: Req, stub: ScopeStub, invocation: McpInvocation, ceiling: McpCeiling) => Promise<object | null>;

/** RFC 9728 inserts a resource's path into the well-known URL: `/.well-known/oauth-protected-resource/api/mcp`. */
const wellKnownOf = (path: string) => `/.well-known/oauth-protected-resource${path}`;

/** The code-mode endpoint's default path, beside the MCP endpoint: `/api/mcp` → `/api/mcp/code` (#3705). */
export const codeEndpointPath = (mcpPath: string): string => `${mcpPath}/code`;

/**
 * `listChanged: false`: the tools are declarations fixed at deploy. Which of them a caller is
 * SHOWN follows what they hold (#3360), and the endpoint is stateless, so a changed role shows
 * on the client's next `tools/list`; there is no session to notify.
 */
const SERVER_CAPABILITIES = { tools: { listChanged: false } } as const;

/**
 * The revision `apps_search` and `apps_call` speak to the person's other apps. The endpoint is the
 * client there, so its own caller's revision says nothing about it, and an app deployed before
 * `2025-11-25` was served refuses a newer one.
 */
const APPS_LINE_VERSION = '2025-06-18';

const rpcResult = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id: Id, code: number, message: string, data?: unknown) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message, ...(data === undefined ? {} : { data }) },
});

/**
 * A tool result the MODEL can read.
 *
 * One copy, as compact JSON. This used to send the value twice (a text block AND
 * `structuredContent`) and pretty-print the text, so a page cost the model its size two
 * or three times over for nothing it could read. The text block is the one every client
 * reads, and the spec's compatibility note asks for it; `structuredContent` is optional,
 * and without a declared `outputSchema` (which would oblige us to match it, while a paged
 * read's declared `output` is the ENTRY and the result is a `Page`) it adds no guarantee.
 * Indentation is for a human reading a terminal, which a tool result is not.
 *
 * #3459: a tool that declares `mcp.images` answers those fields as image blocks ahead of the
 * text block, which carries the rest. An image that cannot be sent makes the result an error
 * that says why, with the rest still beside it: the operation has already run, and a
 * mutation's answer is how the agent learns what it did.
 */
/** A read or upload proof's secret (`SOURCE_READ_PROOF_SHAPE`, `SOURCE_UPLOAD_PROOF_PREFIX`) anywhere in a tool's answer. */
const READ_PROOF_IN_TEXT = new RegExp(`(?:${SOURCE_READ_PROOF_PREFIX}|${SOURCE_UPLOAD_PROOF_PREFIX})[A-Za-z0-9_-]{43}`);

function toolResult(
  result: unknown,
  select: { walk: OutputWalk | undefined; fields: readonly string[] } | undefined,
  images: { fields: readonly string[]; budget: ImageBudget } | undefined,
) {
  // #2073: the egress every transport shares (`wire.ts`).
  const external = externalResult(result);
  const value = select ? project(external, select.walk, select.fields) : external;
  const lifted: LiftedImages = images ? liftImages(value, images.fields, images.budget) : { images: [], rest: value };
  const text = { type: 'text', text: JSON.stringify(lifted.rest ?? null) };
  // #4315 §4.2: a read proof is for the app's own worker to redeem, never for an agent's context.
  // A delegated call mints none; this holds the person's OWN token used by an agent, which the
  // scope cannot tell from the person: the answer is withheld whole, and the proof expires unspent.
  if (READ_PROOF_IN_TEXT.test(text.text)) {
    return {
      content: [
        {
          type: 'text',
          text:
            'The operation ran, but its answer carries a proof for reading or uploading a file at the customer\'s storage, ' +
            'which is never handed to an agent, so the answer is withheld. The operation should be declared `mcp: false`.',
        },
      ],
      isError: true,
    };
  }
  if (lifted.refusal !== undefined) {
    const why = `The operation ran, but its images could not be sent: ${lifted.refusal}. The rest of its answer follows.`;
    return { content: [{ type: 'text', text: why }, text], isError: true };
  }
  return { content: [...lifted.images, text] };
}

/**
 * Why a presented bearer token was not minted for THIS endpoint, or `null` when there is
 * nothing here to refuse (#1619).
 *
 * RFC 8707 and the MCP authorization spec both require a resource server to accept only
 * tokens issued for it: `aud` must name its own resource identifier. Without the check, a
 * token a client obtained for vertical B's endpoint works at vertical A's whenever the two
 * share an issuer, as every vertical on one team auth-server does. That is a confused
 * deputy. The same goes for an `id_token` presented as a bearer, whose `aud` is the client
 * it was minted for rather than any resource.
 *
 * **It can only refuse.** The claim is read before the vertical's resolver runs and without
 * checking the signature, because verification belongs to the resolver and this mount has
 * no keys. That is safe because both have to pass. A forged token with the right `aud` gets
 * through here and is refused by the resolver. A genuine token with the wrong `aud` is
 * refused here. Nothing is ever admitted on this check alone.
 *
 * Two shapes get `null`, meaning they are the resolver's to judge. No bearer at all (a
 * cookie session, or nobody, which the resolver answers with a 401). And a bearer that is
 * not a JWS, which carries no readable `aud`: its verifier (introspection) is what must
 * judge its audience. No resolver in this repo accepts an opaque token today.
 */
function audienceRefusal(authorization: string | undefined, resource: string): string | null {
  const claims = bearerClaims(authorization);
  if (!claims) return null;
  const aud = claims['aud'];
  const audiences = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
  // The reason names only this endpoint. The token's own claims are never echoed back.
  return audiences.includes(resource) ? null : `this token was not issued for ${resource}`;
}

/**
 * A delegation the vertical admitted (#1824): who acts for the user, and within which of
 * this vertical's permission keys. The shape `AuthSubject.delegation` carries in
 * `@substrat-run/vertical-auth`, restated structurally so this package does not depend on it.
 */
export interface McpDelegation {
  readonly actor: string;
  readonly scope: readonly string[];
  /**
   * The grant named the person's OWN keys (#3360): no ceiling beyond what the person holds, and
   * `scope` is empty. A tool with no single leading key stays refused under it, as under every
   * delegation, until a review says such tools are safe for a delegated call to reach.
   */
  readonly ownKeys?: true;
  /** The MCP client the person was using at the actor, when the actor called through the person exchange (#3360). */
  readonly client?: string;
}

/** The per-request store key `setMcpDelegation` parks a delegation under. */
export const MCP_DELEGATION_KEY = 'substratMcpDelegation';

/**
 * Hand the MCP mount the delegation this request's subject was admitted with. This is the
 * per-tool half alone: `mcpScopeOptions` does it and also returns the `getScope` options that
 * carry the delegation to the kernel, and is the one to call. `undefined` (a user acting
 * directly) sets nothing. A request whose bearer carries `act` and that never reaches this
 * has every tool call refused, so forgetting it fails closed.
 */
export function setMcpDelegation(c: Context, delegation: McpDelegation | undefined): void {
  if (!delegation) return;
  (c as unknown as { set(key: string, value: McpDelegation): void }).set(MCP_DELEGATION_KEY, {
    actor: delegation.actor,
    scope: [...delegation.scope],
    ...(delegation.ownKeys === true ? { ownKeys: true as const } : {}),
  });
}

/**
 * Hand an MCP request's admitted delegation to both of its holders, in one call (#3178): this
 * mount's per-tool check (`setMcpDelegation`) and the kernel, through the `getScope` options it
 * returns. Call it in `resolveStub` with the resolved subject and spread the answer into the
 * stub's `getScope`:
 *
 *     const subject = await provider.resolve(c.req.raw.headers, c.req.url, { delegated: mcpChannelOf(c) });
 *     return host.getScope(principal, tenantId, scopeId, { ...mcpScopeOptions(c, subject) });
 *
 * A subject with no delegation (a user acting directly, or nobody) sets nothing and returns `{}`.
 */
export function mcpScopeOptions(
  c: Context,
  subject: { readonly delegation?: McpDelegation | undefined; readonly client?: string | undefined } | null | undefined,
): Pick<PersonScopeOptions, 'delegation'> {
  setMcpClient(c, subject?.client);
  const delegation = subject?.delegation;
  if (!delegation) return {};
  setMcpDelegation(c, delegation);
  return {
    delegation: {
      actor: delegation.actor,
      scope: [...delegation.scope],
      ...(delegation.ownKeys === true ? { ownKeys: true as const } : {}),
      ...(typeof delegation.client === 'string' ? { client: delegation.client } : {}),
    },
  };
}

/** The per-request store key `setMcpClient` parks a client id under. */
export const MCP_CLIENT_KEY = 'substratMcpClient';

/**
 * Hand the MCP mount the client this request's bearer was issued to (#3705): `AuthSubject.client`.
 * `mcpScopeOptions` does it with the delegation, and is the one to call. `undefined` sets nothing.
 * Only the code-mode endpoint's client policy reads it, and a bearer naming a client that never
 * reaches this is shown nothing there, so forgetting it fails closed.
 */
export function setMcpClient(c: Context, client: string | undefined): void {
  if (typeof client !== 'string') return;
  (c as unknown as { set(key: string, value: string): void }).set(MCP_CLIENT_KEY, client);
}

/** The policy that admits nothing: what a request gets when its client cannot be known. */
const NO_READS: McpClientPolicy = { read: [] };

/**
 * The policy this request's client is held to on the code-mode endpoint, or `undefined` for none
 * (#3705). Read after `resolveStub`, where the client is handed over.
 *
 * The client is the handed-over one. When none was, but the bearer names an authorized party
 * (`azp` or `client_id`, read without the signature, like `carriesAct`), the host verified a token
 * from a client it did not hand over, so which policy applies is unknown and the answer is
 * `NO_READS`. That read can only narrow. With no bearer party at all (a cookie session) the
 * request is `unlisted`'s.
 */
async function clientPolicyOf(
  c: Context,
  option: NonNullable<NonNullable<MountMcpOptions['code']>['clientPolicy']>,
): Promise<McpClientPolicy | undefined> {
  let policies: McpClientPolicies | null | undefined;
  try {
    policies = typeof option === 'function' ? await option(c) : option;
  } catch (err) {
    console.error(JSON.stringify({ host: 'mcp-client-policy-failed', code: errorCodeOf(err) ?? (err instanceof Error ? err.name : typeof err) }));
    return NO_READS;
  }
  if (policies === null || policies === undefined) return undefined;
  const handed = (c as { get?: (k: string) => unknown }).get?.(MCP_CLIENT_KEY);
  if (typeof handed !== 'string') {
    const claims = bearerClaims(c.req.header('authorization'));
    if (claims && (claims['azp'] !== undefined || claims['client_id'] !== undefined)) {
      console.error(JSON.stringify({ host: 'mcp-client-unhanded' }));
      return NO_READS;
    }
  }
  const clients = policies.clients ?? {};
  if (typeof handed === 'string' && Object.hasOwn(clients, handed)) return clients[handed];
  return policies.unlisted ?? { read: 'all' };
}

/**
 * Whether `policy` admits `tool` (#3705). `'all'` admits every read; a list admits a read whose
 * leading key or operation name it names. Anything else (a malformed delivered policy) admits
 * nothing.
 */
function clientAdmits(policy: McpClientPolicy, tool: McpTool): boolean {
  const read = (policy as { read?: unknown } | null)?.read;
  if (read === 'all') return true;
  if (!Array.isArray(read)) return false;
  return read.includes(tool.operation) || (tool.permission !== undefined && read.includes(tool.permission));
}

/**
 * The per-request store key this mount marks its own `resolveStub` call with. Deliberately
 * not exported: nothing but `mountMcp` sets it, and a request cannot reach a context variable.
 */
const MCP_CHANNEL_KEY = 'substratMcpChannel';
/** The same, for the client the request names (`mcpClientOf`). */
const MCP_CALLER_KEY = 'substratMcpCaller';

/**
 * Who is calling and which session this is (#4736), as `resolveStub` reads it: what the client said in
 * `initialize` (its name, version and protocol revision), carried by the `Mcp-Session-Id` the endpoint
 * issued, or by `_meta` on a 2026-07-28 request. `null` outside `mountMcp`'s own `resolveStub` call.
 *
 * **Untrusted: the client's own word, bounded in size and stripped of control characters, and not
 * signed.** For logs; never for deciding what a caller may do.
 */
export function mcpClientOf(c: Context): McpClient | null {
  const client = (c as { get?: (k: string) => unknown }).get?.(MCP_CALLER_KEY);
  return client !== null && typeof client === 'object' ? (client as McpClient) : null;
}

/** The MCP endpoint a request is being served by, as `mcpChannelOf` reports it. */
export interface McpChannel {
  /** The resource identifier the endpoint answers as — the `aud` a delegated token must name. */
  readonly resource: string;
}

/**
 * The MCP endpoint serving this request, or `null` (#1824): the channel a delegated token is
 * admitted through. `mountMcp` sets it for exactly the span of its own `resolveStub` call and
 * clears it as that call returns, so every other handler — a REST route, a middleware reading
 * after `next()`, a stray route at the same path — sees `null`.
 *
 * Hand it to the verifier with the request's URL, then hand the subject's delegation on:
 *
 *     const subject = await provider.resolve(c.req.raw.headers, c.req.url, { delegated: mcpChannelOf(c) });
 *     return host.getScope(principal, tenantId, scopeId, { ...mcpScopeOptions(c, subject) });
 *
 * A vertical serving its own MCP surface that passes `delegated` itself owns the ceiling there.
 */
export function mcpChannelOf(c: Context): McpChannel | null {
  const channel = (c as { get?: (k: string) => unknown }).get?.(MCP_CHANNEL_KEY);
  const resource = (channel as { resource?: unknown } | null | undefined)?.resource;
  return typeof resource === 'string' ? { resource } : null;
}

/**
 * What a request's tool calls are held to. `undefined`: nothing, a user acting directly.
 * `'unhanded'`: the bearer carries `act` and the vertical handed no delegation over. `'own'`: a
 * delegation of the person's own keys (#3360), which reaches every tool with a single leading key.
 */
type McpCeiling = { readonly scope: ReadonlySet<string> } | 'own' | 'unhanded' | undefined;

/** Read once per request, after `resolveStub` (which is where the delegation is handed over). */
function ceilingOf(c: Context): McpCeiling {
  const handed = (c as { get?: (k: string) => unknown }).get?.(MCP_DELEGATION_KEY);
  if (handed !== undefined) {
    if ((handed as { ownKeys?: unknown } | null)?.ownKeys === true) return 'own';
    // Malformed is an empty scope, which reaches nothing.
    const scope = (handed as { scope?: unknown } | null)?.scope;
    return { scope: new Set(Array.isArray(scope) ? scope.filter((s): s is string => typeof s === 'string') : []) };
  }
  return carriesAct(c.req.header('authorization')) ? 'unhanded' : undefined;
}

/** Why a delegated call may not reach `tool`, or `null` when the ceiling admits it. */
function ceilingRefusal(ceiling: McpCeiling, tool: McpTool): string | null {
  if (ceiling === undefined) return null;
  if (ceiling === 'unhanded') return 'delegated calls are not accepted at this endpoint';
  if (tool.permission === undefined) {
    return `this delegation does not reach ${tool.name}: it declares no single permission a delegated scope could name`;
  }
  // The person's own keys: the kernel's checks are the person's, so the single key is all this gate asks for.
  if (ceiling === 'own') return null;
  if (!ceiling.scope.has(tool.permission)) {
    return `this delegation does not reach ${tool.name}: it needs ${tool.permission}, which is outside the delegated scope`;
  }
  return null;
}

/**
 * The tools one caller is shown (#3360): those the delegation can reach, and of those, the ones
 * whose single leading key the person could pass a check for (`ScopeStub.heldPermissions`). A tool
 * with no single key stays listed for a person acting directly, since no key says what it reaches.
 *
 * Presentation, never authorization: a call to a hidden tool is still answered by its own checks,
 * exactly as before. So a stub that cannot answer (a vertical's own, or a read that fails) is shown
 * the whole list rather than an empty one, and the failure is logged.
 *
 * `search` (#3705) promises more: a caller never learns that an operation exists unless they could
 * call it. It asks with `unknown: 'keyless'`, so a stub that cannot answer shows only the tools no
 * single key guards, and no keyed tool at all.
 */
async function visibleTools(
  tools: readonly McpTool[],
  stub: ScopeStub,
  ceiling: McpCeiling,
  unknown: 'all' | 'keyless' = 'all',
): Promise<readonly McpTool[]> {
  const reachable = ceiling === undefined ? tools : tools.filter((t) => ceilingRefusal(ceiling, t) === null);
  const keyless = () => reachable.filter((t) => t.permission === undefined);
  if (!stub.heldPermissions) return unknown === 'all' ? reachable : keyless();
  let held: ReadonlySet<string>;
  try {
    held = new Set(await stub.heldPermissions());
  } catch (err) {
    console.error(JSON.stringify({ host: unknown === 'all' ? 'mcp-tools-unfiltered' : 'mcp-search-keyless', code: errorCodeOf(err) ?? (err instanceof Error ? err.name : typeof err) }));
    return unknown === 'all' ? reachable : keyless();
  }
  return reachable.filter((t) => t.permission === undefined || held.has(t.permission));
}

/** A refusal the AGENT should read and adapt to, rather than a transport failure. */
function toolError(message: string) {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * The status an error is asking for, read WITHOUT `instanceof`.
 *
 * A pushed vertical is a BUNDLE, and a bundle can hold two copies of
 * `hono/http-exception` — one resolved for this package, one for the vertical. Then
 * `err instanceof HTTPException` is false for a genuine exception, and every branch
 * keyed on it takes the wrong door. That is not hypothetical: it is what made
 * production answer a 401 with no `WWW-Authenticate` and an empty `detail` while every
 * in-process test passed, because a test has exactly one copy.
 *
 * `HTTPException` is structurally a `status` plus an optional `res`, so read the shape
 * and fall back to the kernel's own classification for everything else.
 */
function statusOf(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status;
  return classifyError(err)?.status;
}

/**
 * Mount the MCP endpoint for a module's operations.
 *
 * Called by `mountOperations`, so a vertical gets this without asking. Stateless
 * Streamable HTTP: one `POST` per JSON-RPC message, answered as `application/json`.
 * `GET` is a 405, which the transport explicitly permits for a server that opens no
 * server-to-client stream — this one has nothing to push, since every tool is a
 * request/response call into a scope.
 *
 * **Nothing else answers at this path** (#1824). A delegated token is admitted only on a
 * request to the MCP endpoint, because this mount is what holds it to its scope. So a route
 * registered BEFORE it that would answer here instead — an operation at `/mcp`, a
 * hand-written `app.post('/api/mcp', …)`, a `/:slug` parameter route — refuses the mount,
 * loudly, at boot and before this mount registers anything (`assertMcpPathFree`), judged by
 * Hono's `TrieRouter` against the path the endpoint really answers at, a Hono `basePath()`
 * included. A `*` is judged as `TrieRouter` reads it, so `/api/*`, `/api/mcp/*`, a `GET *`
 * fallback and `/api/mc*` all refuse the mount. A route registered AFTER it never runs here:
 * every method but `OPTIONS` is answered by this mount. Not judged:
 *  - `app.use`, `app.all` and `app.mount` (Hono records all three alike), and `OPTIONS` routes;
 *  - a prefix added after the mount by `app.route()`: the routes of the app it is mounted
 *    into are not seen here;
 *  - the `*` forms that the default router dispatches here and `TrieRouter` does not match:
 *    a `*` inside a segment, such as `/api/*cp`, and a pattern ending in two or more `*`
 *    segments that reaches the path only if its last `*` matches nothing, such as `/api`
 *    followed by two of them. These are not refused.
 * The channel (`mcpChannelOf`) is what keeps a delegated token away from every one of these
 * all the same.
 */
export function mountMcp(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  app: Hono<any, any, any>,
  operations: Readonly<Record<string, object>> | OperationSurface,
  resolveStub: (c: Context) => Promise<ScopeStub>,
  options: MountMcpOptions & { readonly basePath?: string } = {},
): { path: string; tools: number; codePath?: string } {
  // 25d A: the tools and their answers as data, where the operations' code is not (`operationSurfaceOf`).
  const surface = isOperationSurface(operations) ? readOperationSurface(operations) : undefined;
  // Every refusal comes before anything is registered, named for this mount.
  assertDistinctToolNames(surface ? surface.operations : (operations as Readonly<Record<string, object>>), mcpToolName, 'mountMcp');
  const tools = surface ? [...surface.tools] : mcpToolsOf(operations as Readonly<Record<string, object>>);
  const path = options.path ?? mcpEndpointPath(options.basePath);
  assertMcpPathFree(app, path, 'mountMcp');
  const codePath = options.code ? (options.code.path ?? codeEndpointPath(path)) : undefined;
  if (codePath !== undefined) {
    if (codePath === path) throw new Error(`mountMcp: the code-mode endpoint cannot share ${path} with the MCP endpoint`);
    assertMcpPathFree(app, codePath, 'mountMcp');
  }
  const byName = new Map(tools.map((t) => [t.name, t]));
  if (options.apps) {
    const taken = MCP_APPS_TOOL_NAMES.filter((n) => byName.has(n));
    if (taken.length > 0) throw new Error(`mountMcp: an operation's tool is named ${taken.join(', ')}, which \`apps\` lists`);
  }
  // D-90 (K-77): the tools whose call waits for a process, and the one that follows it.
  const waiting = tools.filter((t) => t.waits !== undefined);
  if (waiting.length > 0 && byName.has(MCP_RUN_STATUS_TOOL.name)) {
    throw new Error(`mountMcp: an operation's tool is named ${MCP_RUN_STATUS_TOOL.name}, which follows the operations declared to wait`);
  }
  const waitMs = Math.min(WAIT_DEFAULT_SECONDS * 1000, options.maxWaitMs ?? WAIT_MAX_SECONDS * 1000);
  const pollMs = options.waitPollMs ?? WAIT_POLL_MS;
  const serverInfo = {
    name: options.serverInfo?.name ?? serverNameOf(tools),
    version: options.serverInfo?.version ?? '0',
  };

  /** Build the operation's input from the tool call's arguments. */
  const payloadOf = (tool: McpTool, args: Record<string, unknown>): Record<string, unknown> | undefined => {
    // Pins go in AFTER the caller's arguments, for the reason the route table gives:
    // a literal in the model is the model's statement, not a default a caller may edit.
    let payload: Record<string, unknown> = { ...args, ...tool.pinned };
    if (tool.paged) {
      // Parsed with the SAME schema the HTTP mount uses, so the default and the
      // `LIST_PAGE_MAX` ceiling are one definition rather than two (#811).
      const page = listPageQuery.parse({
        limit: payload['limit'],
        cursor: payload['cursor'],
        order: payload['order'],
      });
      payload = {
        ...payload,
        limit: page.limit,
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
        ...(page.order === undefined ? {} : { order: page.order }),
      };
    } else if (!tool.takesInput) {
      // An operation declaring no input takes `undefined`, and `z.object({})` cannot say
      // so — a handler typed for `undefined` would reject `{}`. Unconditionally, not
      // only when the caller sent nothing: the HTTP mount discards a query string here
      // too, and a model that hallucinates an argument for a no-input tool must not make
      // the same operation see a different input than it would over the wire.
      return undefined;
    }
    return payload;
  };

  const call = async (
    id: Id,
    params: Record<string, unknown> | undefined,
    stub: ScopeStub,
    invocation: McpInvocation,
    ceiling: McpCeiling,
  ) => {
    const name = typeof params?.['name'] === 'string' ? (params['name'] as string) : undefined;
    const tool = name ? byName.get(name) : undefined;
    if (!tool) return rpcError(id, -32602, `Unknown tool: ${name ?? '(none)'}`);

    const rawArgs = params?.['arguments'];
    const { fields: askedFields, ...args } =
      rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : ({} as Record<string, unknown>);

    // `fields` is the MCP surface's own argument, taken out before the operation sees an
    // input: its schema is the vertical's, and a strict one would refuse a key it never
    // declared. A tool that does not offer it leaves the argument alone, as before.
    let select: { walk: OutputWalk | undefined; fields: readonly string[] } | undefined;
    if (tool.selectable) {
      if (askedFields !== undefined) {
        const known = new Set(tool.selectable);
        const bad = Array.isArray(askedFields)
          ? askedFields.filter((f) => typeof f !== 'string' || !known.has(f))
          : [askedFields];
        if (!Array.isArray(askedFields) || askedFields.length === 0 || bad.length > 0) {
          // In-band, before anything runs: the agent reads the valid names and asks again.
          return rpcResult(
            id,
            toolError(
              `Invalid "fields": expected a non-empty list of column names from [${tool.selectable.join(', ')}]` +
                // Only strings are echoed: `String(x)` on a client-built object can throw, and this
                // runs outside the call's `try`, so it would turn a refusal into an HTTP failure.
                (bad.length > 0 && Array.isArray(askedFields) ? `; unknown: ${bad.filter((f) => typeof f === 'string').join(', ')}` : ''),
            ),
          );
        }
        select = { walk: tool.outputWalk, fields: askedFields as string[] };
      }
    } else if (askedFields !== undefined) {
      (args as Record<string, unknown>)['fields'] = askedFields;
    }

    // #1746: a batch may call several tools; the line names the last one, which is the
    // common case of one call per request stated precisely rather than a list. What the
    // record says about one call — its code, its events, its field report — is reset with the
    // operation, so the line never pairs this tool's name with an earlier tool's failure or
    // events. The line count is the exception: it is the whole batch's sum (#2762, below).
    const { record, invocationId } = invocation;
    if (record) {
      record.operation = tool.operation;
      delete record.problemCode;
      delete record.emitted;
      // #1331: and the field report, so an HTTP call's, or an earlier tool's, never rides
      // this tool's line. Deleted whether or not the walk is armed for this request.
      delete record.outputFields;
    }
    try {
      // #1824: the delegated scope, BEFORE the operation runs its own check. Refused as a
      // denial, so the agent and the record read it exactly as they would one from `ctx.check`.
      const outside = ceilingRefusal(ceiling, tool);
      if (outside) throw new PermissionDenied(outside);
      // D-90: the process runs the call started, for an operation declared to wait for one.
      const started: { job: string; runId: string }[] = [];
      const result = await stub.invoke(tool.operation, externalInput(payloadOf(tool, args)), {
        // #1237: the same stamp the HTTP mount gives an operation's events.
        ...(invocationId === undefined ? {} : { invocationId }),
        ...(tool.waits === undefined ? {} : { onProcessStarted: (run: { job: string; runId: string }) => started.push(run) }),
        ...(record
          ? {
              onEmitted: (report: NonNullable<InvocationRecord['emitted']>) => {
                record.emitted = report;
              },
              // #2762: summed, not reset with the tool: every call of a batch writes under the
              // request's one id, so the count is the request's, as a reader of its lines sees it.
              onLogLines: (count: number) => {
                record.logLines = (record.logLines ?? 0) + count;
              },
            }
          : {}),
      });
      // #1331: the same walk the HTTP mount runs, on the RESULT before it is serialised.
      // Only with a record to write to, and only when the router armed it for this request.
      if (record && tool.outputWalk && invocation.fieldCoverage) {
        const observed = observeOutputFields(result, tool.outputWalk);
        if (observed) record.outputFields = observed;
      }
      // D-90 (K-77): an operation declared to wait answers as its route does, with the run's end or
      // with the handle `run_status` follows it by. `done` is never said on a guess: a run still going,
      // or one this call started and cannot read the end of, is `accepted`.
      let answered: unknown = result;
      if (tool.waits !== undefined) {
        const runId = started.find((run) => run.job === tool.waits)?.runId;
        const run = runId === undefined ? null : await waitForRun(stub, runId, waitMs, pollMs);
        answered =
          runId !== undefined && (run === UNREAD || run?.status === 'running')
            ? { outcome: 'accepted', handle: runId, result }
            : { outcome: 'done', result, run: run === UNREAD ? null : run };
      }
      // A projection and image fields name the operation's own result, which a wait wraps.
      const answer = toolResult(
        answered,
        tool.waits === undefined ? select : undefined,
        tool.images && tool.waits === undefined ? { fields: tool.images, budget: invocation.imageBudget } : undefined,
      );
      // #3459: an image the vertical declared and the mount cannot send is the vertical's
      // fault, and the line says the call failed, with no fields as for any failed call.
      if (record && 'isError' in answer) {
        record.problemCode = 'internal';
        delete record.outputFields;
      }
      return rpcResult(id, answer);
    } catch (err) {
      // #1331: a failed call reports no fields, including one whose serialisation threw
      // after the walk (a `BigInt` in the result), since no response carried them.
      if (record) delete record.outputFields;
      // In-band, so the response is a 200 — the code is what tells the line it failed.
      const code = errorCodeOf(err);
      if (record && code !== undefined) record.problemCode = code;
      // Authorization is IN-BAND. A refused permission, a failed parse, a domain
      // error — the agent should read it and choose again, and a JSON-RPC error or
      // an HTTP status would instead look like the session itself is broken. A 401
      // is the one that must not be swallowed: it means "who are you", not "no".
      // A 401 travels on as a transport failure — read structurally, because the
      // `instanceof` this used to rely on is false in a bundled vertical, and getting it
      // wrong here reports "who are you" as a tool error the agent tries to work around.
      if (statusOf(err) === 401) throw err;
      const seen = classifyError(err);
      return rpcResult(id, toolError(seen ? seen.message : messageOf(err)));
    }
  };

  /**
   * D-90 (K-77): `run_status`, a process run as the stub's person reads it (`ScopeStub.runStatus`,
   * which answers nothing for a run that is not theirs to read). A delegated caller follows only a run
   * of a job an operation it reaches waits for; to it any other run reads as one that is not there.
   */
  const runStatusOf = async (params: Record<string, unknown> | undefined, stub: ScopeStub, ceiling: McpCeiling) => {
    if (ceiling === 'unhanded') return toolError('delegated calls are not accepted at this endpoint');
    const args = params?.['arguments'];
    const handle =
      args !== null && typeof args === 'object' && typeof (args as Record<string, unknown>)['handle'] === 'string'
        ? ((args as Record<string, unknown>)['handle'] as string)
        : '';
    if (handle.length === 0) return toolError('Invalid "handle": expected the handle an earlier call answered with');
    const notFound = toolError('no process run of yours by that handle');
    try {
      const run = stub.runStatus ? await stub.runStatus(handle) : null;
      if (run === null) return notFound;
      if (ceiling !== undefined && ceiling !== 'own') {
        const reached = waiting.some((t) => t.waits === run.job && t.permission !== undefined && ceiling.scope.has(t.permission));
        if (!reached) return notFound;
      }
      return toolResult(run, undefined, undefined);
    } catch (err) {
      if (statusOf(err) === 401) throw err;
      const seen = classifyError(err);
      return toolError(seen ? seen.message : messageOf(err));
    }
  };

  /**
   * One endpoint's JSON-RPC dispatch: the handshake and `ping` are the same on both, and each
   * endpoint brings its own tool list and tool call.
   */
  const handlerFor = (
    listTools: (stub: ScopeStub, ceiling: McpCeiling, invocation: McpInvocation) => Promise<readonly object[]>,
    callTool: typeof call,
  ): McpHandler => async (msg, stub, invocation, ceiling) => {
    const id = msg.id ?? null;
    const isNotification = msg.id === undefined;
    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.['protocolVersion'];
        const version =
          typeof asked === 'string' && (MCP_LEGACY_VERSIONS as readonly string[]).includes(asked)
            ? asked
            : MCP_LEGACY_VERSIONS[0];
        return rpcResult(id, {
          protocolVersion: version,
          capabilities: SERVER_CAPABILITIES,
          serverInfo,
          ...(invocation.instructions ? { instructions: invocation.instructions } : {}),
        });
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;
      case 'ping':
        return isNotification ? null : rpcResult(id, {});
      case 'tools/list':
        return rpcResult(id, { tools: await listTools(stub, ceiling, invocation) });
      case 'tools/call':
        return await callTool(id, msg.params, stub, invocation, ceiling);
      default:
        return isNotification ? null : rpcError(id, -32601, `Method not found: ${msg.method ?? '(none)'}`);
    }
  };

  const handle = handlerFor(
    async (stub, ceiling, invocation) => [
      ...(await visibleTools(tools, stub, ceiling)).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: t.annotations,
      })),
      // #3360: the person's other apps, only where this request was given them.
      ...(invocation.apps ? [MCP_APPS_SEARCH_TOOL, MCP_APPS_CALL_TOOL] : []),
      // D-90 (K-77): only where an operation declared to wait is a tool here.
      ...(waiting.length > 0 && ceiling !== 'unhanded' ? [MCP_RUN_STATUS_TOOL] : []),
    ],
    async (id, params, stub, invocation, ceiling) => {
      const name = params?.['name'];
      if (waiting.length > 0 && name === MCP_RUN_STATUS_TOOL.name) return rpcResult(id, await runStatusOf(params, stub, ceiling));
      if (invocation.apps && name === MCP_APPS_SEARCH_TOOL.name) return rpcResult(id, await appsSearch(invocation.apps, params));
      if (invocation.apps && name === MCP_APPS_CALL_TOOL.name) return rpcResult(id, await appsCall(invocation.apps, params));
      return call(id, params, stub, invocation, ceiling);
    },
  );

  /**
   * The code-mode endpoint's dispatch (#3705): one tool, `search`, over the app's READS.
   *
   * A write is not indexed at all. The RFC exposes writes on this endpoint only where a deployment
   * opts them in, and that is a later step, so today `search` can only ever point at a read. What
   * the caller sees is decided before anything is ranked: the client policy, if the deployment set
   * one (`clientAdmits`), then `visibleTools`, failing closed (see there), so neither the ranking nor the count in the answer can say anything about an operation
   * the caller could not call. Built when mounted, so a request pays for ranking alone.
   */
  const codeHandler = (): McpHandler => {
    const reads = tools.filter((t) => t.annotations.readOnlyHint);
    const index = keywordToolIndex(reads);
    const answers = new Map(
      reads.map((t) =>
        [t.name, surface ? surface.answers[t.name] : answerSchemaOf((operations as Readonly<Record<string, object>>)[t.operation]!)] as const,
      ),
    );
    const search: typeof call = async (id, params, stub, invocation, ceiling) => {
      const name = params?.['name'];
      if (name !== MCP_SEARCH_TOOL.name) return rpcError(id, -32602, `Unknown tool: ${typeof name === 'string' ? name : '(none)'}`);
      const raw = params?.['arguments'];
      const args = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
      // Refused in-band, before anything is read: the agent reads what was wrong and asks again.
      const unknownArgs = Object.keys(args).filter((k) => k !== 'query' && k !== 'limit');
      if (unknownArgs.length > 0) return rpcResult(id, toolError(`Unknown argument: ${unknownArgs.join(', ')}. search takes "query" and "limit".`));
      const query = args['query'];
      if (typeof query !== 'string' || query.length > MCP_SEARCH_QUERY_MAX) {
        return rpcResult(id, toolError(`Invalid "query": expected text of at most ${MCP_SEARCH_QUERY_MAX} characters.`));
      }
      const limit = args['limit'] ?? MCP_SEARCH_LIMIT_DEFAULT;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MCP_SEARCH_LIMIT_MAX) {
        return rpcResult(id, toolError(`Invalid "limit": expected a whole number from 1 to ${MCP_SEARCH_LIMIT_MAX}. Above the maximum is refused, not capped.`));
      }
      // Three ceilings, intersected before anything is ranked: the client's policy (#3705), the
      // delegated scope and what the person holds (`visibleTools`). The policy goes first, so a
      // client it admits nothing for costs no read of the person's keys.
      const policy = invocation.clientPolicy;
      const admitted = policy === undefined ? reads : reads.filter((t) => clientAdmits(policy, t));
      const visible = admitted.length === 0 ? [] : await visibleTools(admitted, stub, ceiling, 'keyless');
      const ranked = index.rank(query, new Set(visible.map((t) => t.name)));
      const results = ranked.slice(0, limit).map((t) => searchMatchOf(t, answers.get(t.name)));
      // `total` is the count among what this caller may see, so a model knows whether to ask for more.
      return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify({ total: ranked.length, results }) }] });
    };
    return handlerFor(async () => [MCP_SEARCH_TOOL], search);
  };

  const pr: ProtectedResourceOptions = options.protectedResource ?? {
    // Dispatch inside this app, never over the network. The ordinary auth route resolves
    // the issuer from the same per-instance wiring as login. Preserve router assertions
    // and env, but send no user's bearer/cookie to a configuration-only request.
    authorizationServers: async (c: Context): Promise<string[]> => {
      const url = new URL(MCP_AUTHORIZATION_SERVERS_PATH, c.req.url);
      const headers = new Headers(c.req.raw.headers);
      headers.delete('authorization');
      headers.delete('cookie');
      headers.delete('content-type');
      headers.delete('content-length');
      // A node test has no execution context; workerd middleware may need waitUntil.
      let executionCtx;
      try { executionCtx = c.executionCtx; } catch { /* node/self-hosted app.request */ }
      const response = await app.fetch(new Request(url, { headers, signal: c.req.raw.signal }), c.env, executionCtx);
      if (response.status !== 200 || !response.headers.get('content-type')?.includes('application/json')) return [];
      const document = await response.json().catch(() => null) as { authorization_servers?: unknown } | null;
      const servers = document?.authorization_servers;
      return Array.isArray(servers) && servers.every((s) => typeof s === 'string') ? servers : [];
    },
  };

  /**
   * Serve one endpoint at `path`: its RFC 9728 document, the `POST` that carries JSON-RPC, and the
   * `405`s. Both endpoints (`/api/mcp`, and the code-mode one when asked for) go through this one
   * function, so the audience check, the resolver's channel, the delegation ceiling and the request
   * record are the same code for both. `root` also serves the pre-path-insertion document, which
   * only `/api/mcp` answers.
   */
  const serve = (
    path: string,
    resource: string | undefined,
    handle: McpHandler,
    root: boolean,
    instructions: McpInstructions | undefined,
    clientPolicy?: NonNullable<MountMcpOptions['code']>['clientPolicy'],
    apps?: MountMcpOptions['apps'],
  ): void => {
    const wellKnown = wellKnownOf(path);
    /**
     * This endpoint's resource identifier, as a client reached it. It is ONE computation for
     * the three places that need it: the document below publishes it, a client requests a
     * token for exactly that string, and the audience check holds the token to it. It is
     * computed per request because a vertical answering on several hostnames is a different
     * resource on each.
     */
    const resourceFor = (c: Context): string => resource ?? mcpResourceOf(new URL(c.req.url).origin, path);

    /**
     * The `WWW-Authenticate` challenge a 401 from this endpoint carries.
     *
     * Every default mount serves metadata, including one whose auth is not configured yet.
     */
    const challengeFor = (c: Context, ...params: string[]): string => {
      return `Bearer ${[`resource_metadata="${new URL(c.req.url).origin}${wellKnown}"`, ...params].join(', ')}`;
    };

    const document = async (c: Context) => {
      const servers =
        typeof pr.authorizationServers === 'function'
          ? await pr.authorizationServers(c)
          : pr.authorizationServers;
      c.header('Cache-Control', 'no-store');
      return c.json({
        resource: resourceFor(c),
        // Omitted rather than empty when nothing is configured: a client reads an empty
        // list as "this resource has no issuer", which is a different claim from "this
        // install has not been configured yet" and sends it down a wrong path.
        ...(servers.length > 0 ? { authorization_servers: [...servers] } : {}),
        bearer_methods_supported: ['header'],
        ...(pr.scopesSupported ? { scopes_supported: [...pr.scopesSupported] } : {}),
      });
    };
    // RFC 9728 inserts the resource's path into the well-known URL, so a host serving
    // several protected resources describes each one separately. The root form is
    // served too, because clients that predate the path-insertion rule ask for it.
    app.get(wellKnown, document);
    if (root) app.get('/.well-known/oauth-protected-resource', document);

    app.post(path, async (c) => {
      const record = (c as { get?: (k: string) => unknown }).get?.(INVOCATION_RECORD_KEY) as InvocationRecord | undefined
        ?? invocationStampOf(c.req.raw)?.record;
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json(rpcError(null, -32700, 'Parse error'), 400);
      }
      // Batching left the protocol in 2025-06-18 but earlier clients still send arrays,
      // and answering one is cheaper than explaining why we will not.
      const messages = Array.isArray(body) ? (body as Req[]) : [body as Req];
      if (messages.length === 0) return c.json(rpcError(null, -32600, 'Invalid Request'), 400);

      const header = (name: string) => c.req.header(name);
      const asked = mcpLineOf(body, header);
      if (record) record.mcp = asked;

      /**
       * A token minted for some other audience is refused BEFORE the resolver, so a
       * resolver that verifies only the signature and the issuer cannot let it through. See
       * `audienceRefusal` for why this can only refuse. It is the RFC 6750 `invalid_token`
       * answer: the client holds a token, just not one for this endpoint, and the challenge
       * it gets names the document that says which resource to ask for.
       */
      const refusal = audienceRefusal(c.req.header('authorization'), resourceFor(c));
      if (refusal) {
        recordAuthCheck({ stage: 'mcp-audience', outcome: 'refused', reason: 'resource-mismatch' });
        if (record) record.problemCode = 'unauthenticated';
        const res = problemResponse(c, new HTTPException(401, { message: refusal }));
        const challenged = new Response(res.body, res);
        challenged.headers.set(
          'WWW-Authenticate',
          challengeFor(c, 'error="invalid_token"', `error_description="${refusal}"`),
        );
        return challenged;
      }

      const replies: object[] = [];
      try {
        /**
         * The whole ENDPOINT is authenticated, including `initialize`.
         *
         * Authenticating only the two methods that touch a scope would leave a client
         * shaking hands anonymously and meeting the 401 mid-session, on its second
         * request. Resolving here means the very first message a client sends is the one
         * that fails, carrying the challenge — which is what makes discovery start on its
         * own rather than after a false start. It is also the honest reading of the
         * protocol: the resource is the endpoint, not a subset of its verbs.
         *
         * #1824: the channel a delegated token is admitted through (`mcpChannelOf`) exists for
         * this call alone — set as it starts, cleared as it returns, whatever it does.
         */
        const set = (c as unknown as { set(key: string, value: unknown): void }).set.bind(c);
        set(MCP_CHANNEL_KEY, { resource: resourceFor(c) });
        // #4736: an `initialize` is answered with a session id carrying what it said; a later call echoes it.
        const hello = messages.find((m) => m && typeof m === 'object' && m.method === 'initialize');
        let client = clientOfRequest(header(MCP_SESSION_HEADER), body);
        if (hello) {
          const said = clientOfInitialize(hello.params);
          client = { ...said, sessionId: newSessionId(said) };
        }
        set(MCP_CALLER_KEY, client);
        let stub: ScopeStub;
        try {
          stub = await resolveStub(c);
          recordAuthCheck({ stage: 'mcp-caller', outcome: 'accepted', reason: 'caller-resolved' });
          // Only a caller that signed in is handed a session.
          if (hello && client.sessionId) c.header(MCP_SESSION_HEADER, client.sessionId);
        } catch (error) {
          const status = statusOf(error);
          const refused = status === 401 || status === 403;
          recordAuthCheck({ stage: 'mcp-caller', outcome: refused ? 'refused' : 'error', reason: refused ? 'caller-refused' : 'caller-error' });
          const code = errorCodeOf(error) ?? (status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : undefined);
          if (record && code) record.problemCode = code;
          throw error;
        } finally {
          set(MCP_CHANNEL_KEY, undefined);
          set(MCP_CALLER_KEY, undefined);
        }
        // #4841: only now, with the caller known, is the revision judged; still before any dispatch.
        const era = mcpEraOf(body, header);
        if (era.era === 'refused') {
          asked.errorCode = era.body.error.code;
          return c.json(era.body, era.status);
        }
        const modern = era.era === 'modern';
        // #1746/#1237: what `invocationLog` handed down, read defensively — a host without it
        // simply records nothing.
        const get = (c as { get?: (k: string) => unknown }).get;
        const invocation: McpInvocation = {
          // #1893: or the platform's stamp, when the worker mounts no middleware.
          record: (get?.(INVOCATION_RECORD_KEY) as InvocationRecord | undefined) ?? invocationStampOf(c.req.raw)?.record,
          invocationId: requestIdOf(c),
          // #1923: armed by the router for this request, decided when it was stamped.
          fieldCoverage: fieldCoverageArmed(c.req.raw),
          imageBudget: { used: 0 },
        };
        // #3705: only the code-mode endpoint is given one, so `/api/mcp` never reads a policy.
        if (clientPolicy !== undefined) {
          const policy = await clientPolicyOf(c, clientPolicy);
          if (policy !== undefined) invocation.clientPolicy = policy;
        }
        // Only these two answer with them, so only a request carrying one resolves them.
        const greets = (m: Req) => !!m && typeof m === 'object' && (m.method === 'initialize' || (modern && m.method === 'server/discover'));
        if (instructions !== undefined && messages.some(greets)) {
          const text = typeof instructions === 'function' ? await instructions(c) : instructions;
          if (text) invocation.instructions = text;
        }
        if (invocation.record && stub.subjectKind !== undefined) invocation.record.principalKind = stub.subjectKind;
        // #1824: after `resolveStub`, which is where a vertical hands its delegation over.
        const ceiling = ceilingOf(c);
        // #3360: only to a caller acting as themselves. A delegated token is never exchanged again,
        // and the issuer would refuse it, so a delegated caller is not offered the tools at all.
        if (apps !== undefined && ceiling === undefined) {
          let routes: Promise<readonly McpAppRoute[]> | undefined;
          const tokens = new Map<string, Promise<string>>();
          invocation.apps = {
            // Read once per request, however many calls a batch makes.
            routes: () => (routes ??= Promise.resolve(apps.routes(c))),
            // One token per app for the whole request, a refusal included: a batch asks the issuer
            // once per app, never once per call. Held for this request only.
            token: (resource) => {
              let token = tokens.get(resource);
              if (token === undefined) {
                token = Promise.resolve().then(() => apps.token(c, resource));
                tokens.set(resource, token);
              }
              return token;
            },
            fetch: apps.fetch ?? globalFetch,
            protocolVersion: APPS_LINE_VERSION,
            reach: { left: MCP_APPS_LINE_CALLS_MAX },
          };
        }
        for (const msg of messages) {
          if (!msg || typeof msg !== 'object') {
            replies.push(rpcError(null, -32600, 'Invalid Request'));
            continue;
          }
          const reply =
            modern && msg.method === 'server/discover'
              ? rpcResult(msg.id ?? null, {
                  supportedVersions: [...MCP_PROTOCOL_VERSIONS],
                  capabilities: SERVER_CAPABILITIES,
                  ...(invocation.instructions ? { instructions: invocation.instructions } : {}),
                })
              : await handle(msg, stub, invocation, ceiling);
          if (!reply) continue;
          if ('error' in reply) asked.errorCode = (reply as { error: { code: number } }).error.code;
          replies.push(modern ? modernReply(reply, msg.method, serverInfo) : reply);
        }
      } catch (err) {
        // A 401 is the one failure that has somewhere to point, so it leaves here carrying
        // the challenge that starts a client's authorization flow.
        //
        // **Returned, not thrown, and that distinction was a production bug.** The first
        // version threw an `HTTPException` holding a prepared `res`, relying on
        // `problemResponse` to hand it back untouched. In the workspace that works; in a
        // PUSHED bundle it did not, because `err instanceof HTTPException` compares against
        // whichever copy of `hono/http-exception` the bundler gave each package — two
        // copies, and the check is false for a genuine exception. The prepared response was
        // then discarded and the document rebuilt from an exception carrying no message,
        // which is exactly what production served: a 401 with an empty `detail` and no
        // challenge. A handler that already holds the response it wants should return it.
        if (statusOf(err) !== 401) throw err;
        // A refusal that already PREPARED a response keeps it, whole. That is the promise
        // `problemResponse` makes for every other route — "a redirect, a `WWW-Authenticate`
        // the route chose" — and a vertical whose `resolveStub` answers 401 with its own
        // challenge (a different realm, extra parameters) means the one it wrote. Read
        // structurally, for the same reason the status is: the exception may be the
        // bundle's second copy.
        //
        // Only a refusal that named NO challenge is normalised to this package's own
        // exception and rendered here, because `problemFor` cannot classify a foreign one
        // and would answer 400 for a refusal we have already established is a 401.
        // Re-wrapping keeps the message, so the document carries a real `detail` rather
        // than the empty one production served.
        const prepared = (err as { res?: unknown } | null)?.res;
        const source =
          prepared instanceof Response
            ? prepared
            : problemResponse(c, new HTTPException(401, { message: messageOf(err) }));
        if (source.headers.has('WWW-Authenticate')) return source;
        // Copied rather than mutated: a response that came back from `fetch` carries
        // immutable headers, and a route is free to have obtained one that way.
        const res = new Response(source.body, source);
        res.headers.set('WWW-Authenticate', challengeFor(c));
        return res;
      }
      // Nothing to answer means every message was a notification: 202, no body.
      if (replies.length === 0) return c.body(null, 202);
      return c.json(Array.isArray(body) ? replies : (replies[0] as object));
    });

    // A 405 names the methods that are served (RFC 9110 §15.5.6): `POST` is the only one.
    const allow = { Allow: 'POST' };
    // No server-initiated stream, so no SSE to open. The transport allows saying so.
    app.get(path, (c) => c.json(rpcError(null, -32601, 'This server opens no event stream'), 405, allow));
    // #1824: and every other method is this mount's too — any verb a client sends, standard or
    // not — so a route registered after it can never answer here (see the header). `OPTIONS`
    // passes on, to a CORS middleware.
    app.all(path, async (c, next) => {
      if (c.req.method === 'OPTIONS') return next();
      return c.json(rpcError(null, -32601, 'Only POST is served here'), 405, allow);
    });
  };

  serve(path, pr.resource, handle, true, options.instructions, undefined, options.apps);
  if (codePath !== undefined && options.code) {
    serve(codePath, options.code.resource, codeHandler(), false, options.code.instructions, options.code.clientPolicy);
  }

  return { path, tools: tools.length, ...(codePath === undefined ? {} : { codePath }) };
}
