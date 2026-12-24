/**
 * The person's other apps through this app's MCP endpoint (#3360, decision 3: search and call).
 *
 * A master app mounts `/api/mcp` with `MountMcpOptions.apps`, and its endpoint lists two more tools
 * beside its own: `apps_search`, which finds the tools the person may call in the apps the master's
 * register gives them, and `apps_call`, which calls one of them. Each request to another app goes
 * over the platform's internal MCP line (`MCP_LINE_URL`, contracts' `mcp-line.ts`) as an ordinary
 * request to that app's own `/api/mcp`, with a token for that app alone, made as the person
 * (`personToken` in vertical-auth). So the target's bearer verifier, its per-tool gate, its request
 * wrapper and the kernel decide every call, exactly as they decide a call made to it directly.
 *
 * What the master decides, and nothing else: which apps the person reaches (`routes`), read from
 * its own register per request. The app a call names must be one of them; its resource comes from
 * the route, never from the caller's arguments. A caller that is itself delegated is offered
 * neither tool: an exchanged token is never exchanged again.
 *
 * What one request may cost is bounded. It asks for one token per app however many calls it makes,
 * a refusal included (the mount keeps them for the request), and it reaches other apps at most
 * `MCP_APPS_LINE_CALLS_MAX` times: a search costs one per app searched, a call one. Past that a call
 * is refused, and a search wider than what is left is refused whole, never cut short. What a person
 * may cost across requests is the issuer's to limit (the person exchange's own count). A token may
 * be reused across requests where the master keeps one per bearer and app (`personTokenCache` in
 * vertical-auth). No error carries a token.
 */
import { MCP_LINE_RESOURCE_HEADER, MCP_LINE_URL } from '@substrat-run/contracts';
import type { FetchLike } from '@substrat-run/kernel';
import {
  keywordToolIndex,
  MCP_SEARCH_LIMIT_DEFAULT,
  MCP_SEARCH_LIMIT_MAX,
  MCP_SEARCH_QUERY_MAX,
  searchMatchOf,
  type McpSearchable,
} from './mcp-search.js';

/** How many times one request may reach the person's other apps: a search per app searched, a call once. */
export const MCP_APPS_LINE_CALLS_MAX = 200;

/** One app the person reaches through the master, as the master's register says. */
export interface McpAppRoute {
  /** What the person and the model call the app (`crm`): the name `apps_call` takes. */
  readonly app: string;
  /** The app's MCP resource (`https://crm.acme.example/api/mcp`), which the token and the line name. */
  readonly resource: string;
}

/** What the request gives the two tools, resolved against the request when it is served. */
export interface McpAppsLine {
  /** The apps this person reaches here, from the master's own register. */
  routes(): Promise<readonly McpAppRoute[]>;
  /** A token for `resource`, as the person. */
  token(resource: string): Promise<string>;
  /** The runtime's fetch: in a worker the platform's egress, which hands `MCP_LINE_URL` to the router. */
  fetch: FetchLike;
  /** The MCP revision the line speaks to the target. */
  protocolVersion: string;
  /** What is left of this request's reach (`MCP_APPS_LINE_CALLS_MAX`); unbounded when absent. */
  reach?: { left: number };
}

export const MCP_APPS_SEARCH_TOOL = {
  name: 'apps_search',
  description:
    'Find the tools you may call in your other apps, by what they do. Answers each match\'s `app` and `id` (what ' +
    'apps_call takes), a summary, whether it reads or writes, and a TypeScript signature for its input. Name an ' +
    '`app` to search only that one; the answer lists the apps you have.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: MCP_SEARCH_QUERY_MAX, description: 'Words describing the tool you need.' },
      app: { type: 'string', description: 'Search only this app.' },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MCP_SEARCH_LIMIT_MAX,
        description: `How many matches to answer, ${MCP_SEARCH_LIMIT_DEFAULT} when not given.`,
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
} as const;

export const MCP_APPS_CALL_TOOL = {
  name: 'apps_call',
  description:
    'Call a tool in one of your other apps, as you. Find its `app` and `id` with apps_search first. The app decides ' +
    'the call exactly as it would if you called it directly.',
  inputSchema: {
    type: 'object',
    properties: {
      app: { type: 'string', description: 'The app, as apps_search names it.' },
      tool: { type: 'string', description: 'The tool\'s `id`, as apps_search answers it.' },
      arguments: { type: 'object', description: 'The tool\'s arguments.' },
    },
    required: ['app', 'tool'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
} as const;

/** The names the two tools take, which no operation of the master may also take. */
export const MCP_APPS_TOOL_NAMES: readonly string[] = [MCP_APPS_SEARCH_TOOL.name, MCP_APPS_CALL_TOOL.name];

type ToolAnswer = { content: { type: 'text'; text: string }[]; isError?: true } | Record<string, unknown>;

const text = (body: string): ToolAnswer => ({ content: [{ type: 'text', text: body }] });
const failed = (message: string): ToolAnswer => ({ content: [{ type: 'text', text: message }], isError: true });
const objectOf = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** One JSON-RPC request to `route`'s MCP endpoint over the line: its `result`, or why there is none. */
async function overLine(
  line: McpAppsLine,
  route: McpAppRoute,
  method: string,
  params: Record<string, unknown>,
): Promise<{ result: Record<string, unknown> } | { reason: string }> {
  let token: string;
  try {
    token = await line.token(route.resource);
  } catch (err) {
    // The issuer's OAuth code when it gave one (`DelegatedTokenError`), never what was sent.
    const code = (err as { code?: unknown } | null)?.code;
    return { reason: `no token for this app${typeof code === 'string' ? ` (${code})` : ''}` };
  }
  let status: number;
  let body: unknown;
  try {
    const res = await line.fetch(MCP_LINE_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        [MCP_LINE_RESOURCE_HEADER]: route.resource,
        'content-type': 'application/json',
        accept: 'application/json',
        'mcp-protocol-version': line.protocolVersion,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    status = res.status;
    body = await res.json().catch(() => null);
  } catch {
    return { reason: 'the app could not be reached' };
  }
  const rpc = objectOf(body);
  if (status !== 200 || !rpc) return { reason: `the app answered ${status}` };
  const error = objectOf(rpc['error']);
  if (error) return { reason: typeof error['message'] === 'string' ? error['message'] : 'the app answered an error' };
  const result = objectOf(rpc['result']);
  return result ? { result } : { reason: 'the app answered no result' };
}

/** A tool another app listed, as ranking reads it. Anything malformed is left out. */
function listedToolsOf(result: Record<string, unknown>): McpSearchable[] {
  const tools = Array.isArray(result['tools']) ? result['tools'] : [];
  const out: McpSearchable[] = [];
  for (const t of tools) {
    const o = objectOf(t);
    if (!o || typeof o['name'] !== 'string') continue;
    out.push({
      name: o['name'],
      operation: o['name'],
      description: typeof o['description'] === 'string' ? o['description'] : '',
      inputSchema: objectOf(o['inputSchema']) ?? { type: 'object' },
      annotations: { readOnlyHint: objectOf(o['annotations'])?.['readOnlyHint'] === true },
    });
  }
  return out;
}

/** Spend `count` of the request's reach, or say why not. */
function spend(line: McpAppsLine, count: number, wider: string): ToolAnswer | null {
  if (!line.reach) return null;
  if (count > line.reach.left) {
    return failed(
      `This request may reach your other apps ${MCP_APPS_LINE_CALLS_MAX} times and has ${line.reach.left} left; ` +
        `this needs ${count}. ${wider}Ask again in a new request.`,
    );
  }
  line.reach.left -= count;
  return null;
}

const argumentsOf = (params: Record<string, unknown> | undefined): Record<string, unknown> => objectOf(params?.['arguments']) ?? {};

/** `apps_search`: rank each app's own `tools/list` (what the person may call there) against the query. */
export async function appsSearch(line: McpAppsLine, params: Record<string, unknown> | undefined): Promise<ToolAnswer> {
  const args = argumentsOf(params);
  const unknown = Object.keys(args).filter((k) => k !== 'query' && k !== 'app' && k !== 'limit');
  if (unknown.length > 0) return failed(`Unknown argument: ${unknown.join(', ')}. apps_search takes "query", "app" and "limit".`);
  const query = args['query'];
  if (typeof query !== 'string' || query.length > MCP_SEARCH_QUERY_MAX) {
    return failed(`Invalid "query": expected text of at most ${MCP_SEARCH_QUERY_MAX} characters.`);
  }
  const limit = args['limit'] ?? MCP_SEARCH_LIMIT_DEFAULT;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MCP_SEARCH_LIMIT_MAX) {
    return failed(`Invalid "limit": expected a whole number from 1 to ${MCP_SEARCH_LIMIT_MAX}. Above the maximum is refused, not capped.`);
  }
  const routes = await line.routes();
  const apps = routes.map((r) => r.app);
  const only = args['app'];
  if (only !== undefined && (typeof only !== 'string' || !apps.includes(only))) {
    return failed(`No app ${JSON.stringify(only)} here. Your apps: ${apps.join(', ') || '(none)'}.`);
  }
  const searched = only === undefined ? routes : routes.filter((r) => r.app === only);
  const over = spend(line, searched.length, only === undefined ? 'Name one "app" to search it alone, or ' : '');
  if (over) return over;
  const answers = await Promise.all(searched.map(async (route) => ({ route, answer: await overLine(line, route, 'tools/list', {}) })));
  // Every app's tools in ONE index, ranked together before the limit cuts, so the best match wins
  // the slot whichever app lists it. Each entry is keyed by its app and its name, so a name two
  // apps share is two entries; the key also breaks a tie, by app and then by name.
  const pooled: (McpSearchable & { app: string; tool: McpSearchable })[] = [];
  const unavailable: { app: string; reason: string }[] = [];
  for (const { route, answer } of answers) {
    if ('reason' in answer) {
      unavailable.push({ app: route.app, reason: answer.reason });
      continue;
    }
    // The app's own list is what this person may call there: its mount filtered it (#3360 step 1).
    for (const tool of listedToolsOf(answer.result)) pooled.push({ ...tool, name: JSON.stringify([route.app, tool.name]), app: route.app, tool });
  }
  const matches = keywordToolIndex(pooled).rank(query, new Set(pooled.map((t) => t.name)));
  const results = matches.slice(0, limit).map(({ app, tool }) => {
    const { output: _output, ...match } = searchMatchOf(tool, undefined);
    return { app, ...match };
  });
  return text(JSON.stringify({ apps, total: matches.length, results, ...(unavailable.length > 0 ? { unavailable } : {}) }));
}

/** `apps_call`: one tool in one of the person's apps, answered as that app answered it. */
export async function appsCall(line: McpAppsLine, params: Record<string, unknown> | undefined): Promise<ToolAnswer> {
  const args = argumentsOf(params);
  const unknown = Object.keys(args).filter((k) => k !== 'app' && k !== 'tool' && k !== 'arguments');
  if (unknown.length > 0) return failed(`Unknown argument: ${unknown.join(', ')}. apps_call takes "app", "tool" and "arguments".`);
  const { app, tool } = args;
  if (typeof tool !== 'string' || tool.length === 0) return failed('Invalid "tool": expected the id apps_search answered.');
  const toolArguments = args['arguments'] ?? {};
  if (!objectOf(toolArguments)) return failed('Invalid "arguments": expected an object.');
  const routes = await line.routes();
  // The register decides: an app it does not give this person is not reached, whatever is asked.
  const route = typeof app === 'string' ? routes.find((r) => r.app === app) : undefined;
  if (!route) return failed(`No app ${JSON.stringify(app)} here. Your apps: ${routes.map((r) => r.app).join(', ') || '(none)'}.`);
  const over = spend(line, 1, '');
  if (over) return over;
  const answer = await overLine(line, route, 'tools/call', { name: tool, arguments: toolArguments });
  if ('reason' in answer) return failed(`${route.app}: ${answer.reason}`);
  return answer.result;
}
