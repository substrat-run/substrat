/**
 * The declared operations as data (25d A, scope-facets.md §9).
 *
 * `mountOperations` reads an app's declared operations: each one's route, and what its schemas say
 * about the route (the literals it pins, how a query field is typed, which fields repeat, how an
 * answer is walked), plus the MCP tools and the API document derived from the same declarations.
 * None of that needs the schemas once it has been read, and the schemas are the app's code.
 *
 * An entry whose scopes and routes all run as facets runs none of the app's code in the script, so it
 * mounts the operations from this instead: `operationSurfaceOf` reads the code once, when the entry is
 * rendered, with the same functions the mount reads it with (`routeFactsOf`, `mcpToolsOf`,
 * `answerSchemaOf`, `openApiDocumentOf`), and the mount takes the JSON wherever it takes the code. The
 * input itself is still parsed where it always was: by the scope's host, in the facet.
 */
import type { ApiDocumentInfo } from '@substrat-run/contracts';
import { answerSchemaOf, mcpToolsOf, type McpTool } from './mcp.js';
import { DEFAULT_DOCUMENT_INFO, openApiDocumentOf, routeFactsOf, type RouteFacts } from './operations-routes.js';

/** What marks a value as an operation surface, rather than a bag of declared operations. */
export const OPERATION_SURFACE_KIND = 'substrat.operation-surface';

/** The one version this copy reads and writes. A later one is refused, never read in part. */
export const OPERATION_SURFACE_VERSION = 1;

/** One declared operation, as the mount reads it. */
export interface OperationSurfaceRoute {
  readonly http: { readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; readonly path: string };
  readonly paged?: { readonly sortKey?: string; readonly order?: 'asc' | 'desc'; readonly total?: boolean; readonly position?: boolean };
  readonly concurrency?: { readonly over: string; readonly idFrom: string };
  readonly waits?: { readonly job: string };
  /** `false`: never a tool, as the declaration said. */
  readonly mcp?: false;
  readonly facts: RouteFacts;
}

/** The declared operations a mount serves, as JSON. */
export interface OperationSurface {
  readonly kind: typeof OPERATION_SURFACE_KIND;
  readonly version: typeof OPERATION_SURFACE_VERSION;
  /** The path the routes are served under, which the document's paths name. */
  readonly base: string;
  /** Every operation that declares `http`, by name. */
  readonly operations: Readonly<Record<string, OperationSurfaceRoute>>;
  /** The MCP tools, as `mcpToolsOf` derives them. */
  readonly tools: readonly McpTool[];
  /** Each read tool's answer schema, by tool name, for the code-mode endpoint (#3705). */
  readonly answers: Readonly<Record<string, Record<string, unknown>>>;
  /** The OpenAPI document served at `{base}/openapi.json`: the app's own, or the one the operations derive. */
  readonly document: Record<string, unknown>;
}

export interface OperationSurfaceOptions {
  /** The app's own document (its `API_DOCUMENT`), served instead of the derived one. */
  readonly document?: Record<string, unknown>;
  /** The derived document's title and version. Not with `document`. */
  readonly info?: ApiDocumentInfo;
  /** The path the routes are served under. Default `/api`, as the generated entry mounts them. */
  readonly base?: string;
}

/**
 * The declared operations, as the data a mount reads from them. Throws where the mount would, and
 * where the document would: an output no JSON Schema can state (a transform) fails here, when the
 * entry is rendered, rather than at the first request for `{base}/openapi.json`.
 */
export function operationSurfaceOf(
  operations: Readonly<Record<string, object>>,
  options: OperationSurfaceOptions = {},
): OperationSurface {
  if (options.document !== undefined && options.info !== undefined) {
    throw new Error('operationSurfaceOf: a document is served as it is, so `info` cannot name it');
  }
  const base = options.base ?? '/api';
  const routes: Record<string, OperationSurfaceRoute> = {};
  for (const name of Object.keys(operations).sort()) {
    const op = operations[name] as Partial<OperationSurfaceRoute> & { mcp?: unknown };
    if (!op?.http) continue;
    routes[name] = {
      http: { method: op.http.method, path: op.http.path },
      ...(op.paged === undefined ? {} : { paged: op.paged }),
      ...(op.concurrency === undefined ? {} : { concurrency: op.concurrency }),
      ...(op.waits === undefined ? {} : { waits: { job: op.waits.job } }),
      ...(op.mcp === false ? { mcp: false as const } : {}),
      facts: routeFactsOf(op),
    };
  }
  const tools = mcpToolsOf(operations);
  const answers: Record<string, Record<string, unknown>> = {};
  for (const tool of tools) {
    if (!tool.annotations.readOnlyHint) continue;
    const answer = answerSchemaOf(operations[tool.operation]!);
    if (answer !== undefined) answers[tool.name] = answer;
  }
  const document = options.document ?? openApiDocumentOf(operations, options.info ?? DEFAULT_DOCUMENT_INFO, base, Object.keys(routes));
  const surface: OperationSurface = {
    kind: OPERATION_SURFACE_KIND,
    version: OPERATION_SURFACE_VERSION,
    base,
    operations: routes,
    tools,
    answers,
    document,
  };
  // What the mount takes is what JSON carries: a value it cannot carry (a bigint literal, a function)
  // is refused here, where the entry is rendered, rather than mounted as something else.
  const carried = JSON.stringify(surface, (_key, value: unknown) => {
    if (typeof value === 'bigint' || typeof value === 'function' || typeof value === 'symbol') {
      throw new Error(`operationSurfaceOf: the declared operations hold a ${typeof value}, which JSON cannot carry`);
    }
    return value;
  });
  return JSON.parse(carried) as OperationSurface;
}

/** Whether a value says it is an operation surface. Whether it is one this copy reads is `readOperationSurface`'s. */
export function isOperationSurface(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as { kind?: unknown }).kind === OPERATION_SURFACE_KIND;
}

/**
 * A surface this copy can mount, or a throw naming why not: a version it does not read, a part
 * missing, or, given the path the mount serves under, a document stated for another one.
 */
export function readOperationSurface(value: unknown, served?: string): OperationSurface {
  const s = value as Partial<OperationSurface> | null;
  const refuse = (why: string): never => {
    throw new Error(`mountOperations: not an operation surface this copy reads: ${why}`);
  };
  if (!isOperationSurface(s)) refuse(`its kind is not ${OPERATION_SURFACE_KIND}`);
  if (s!.version !== OPERATION_SURFACE_VERSION) refuse(`version ${String(s!.version)}, and this copy reads ${OPERATION_SURFACE_VERSION}`);
  if (typeof s!.base !== 'string') refuse('it names no base path');
  if (typeof s!.operations !== 'object' || s!.operations === null) refuse('it holds no operations');
  for (const [name, op] of Object.entries(s!.operations!)) {
    if (!op?.http || typeof op.facts !== 'object' || op.facts === null) refuse(`'${name}' carries no route or no facts`);
  }
  if (!Array.isArray(s!.tools)) refuse('it holds no tools');
  if (typeof s!.answers !== 'object' || s!.answers === null) refuse('it holds no answers');
  if (typeof s!.document !== 'object' || s!.document === null) refuse('it holds no document');
  if (served !== undefined && served !== s!.base) {
    throw new Error(`mountOperations: the operation surface was stated for ${s!.base}, and this mount serves ${served}`);
  }
  return s as OperationSurface;
}
