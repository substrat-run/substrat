/**
 * Which protocol revision an MCP request speaks, and whether it is well formed in it (#4841).
 *
 * The endpoint serves two eras side by side, as the specification allows
 * (`specification/2026-07-28/basic/versioning`):
 *
 *  - **Legacy**, up to `2025-11-25`: an `initialize` handshake settles the version, and the client
 *    pins it on later requests in the `MCP-Protocol-Version` header.
 *  - **Modern**, `2026-07-28`: no handshake. Every request names its version and the client's
 *    capabilities in `params._meta`, mirrored into headers that must agree with the body.
 *
 * Judged after the caller is resolved and before anything is dispatched. After, because a client
 * learns how to sign in from the 401 alone: refusing its version first left it with no way in.
 */
import type { McpLine } from '@substrat-run/kernel/invocation-line';

/** The revisions that open with a handshake, newest first. */
export const MCP_LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

/** The revision whose requests each stand alone. */
export const MCP_MODERN_VERSION = '2026-07-28';

/**
 * Every protocol revision this server speaks, newest first.
 *
 * A version it does not speak is refused with this list, and the client picks from it.
 * On `initialize`, which only the legacy revisions have, it is answered with the newest of
 * those instead: the client then decides whether to continue.
 */
export const MCP_PROTOCOL_VERSIONS = [MCP_MODERN_VERSION, ...MCP_LEGACY_VERSIONS] as const;

/** The header naming a request's revision. */
export const MCP_PROTOCOL_HEADER = 'MCP-Protocol-Version';

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';

/** The methods a modern client may call. `ping` and `initialize` left the protocol with the handshake. */
const MODERN_METHODS: readonly string[] = ['server/discover', 'tools/list', 'tools/call'];

/** The results a client may cache, which must say for how long and for whom. */
const CACHEABLE_METHODS: readonly string[] = ['server/discover', 'tools/list'];

const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

export type McpEra =
  | { era: 'legacy' | 'modern' }
  | { era: 'refused'; status: 400 | 404; body: { error: { code: number } } };

const objectOf = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** An `Mcp-Name` as the body would spell it: a name outside plain ASCII travels as base64 of its UTF-8. */
function decodedName(header: string | undefined): string | undefined {
  const encoded = header === undefined ? null : /^=\?base64\?(.*)\?=$/.exec(header);
  if (!encoded) return header;
  try {
    const bytes = Uint8Array.from(atob(encoded[1]!), (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** Judge one POST's body against its headers. `header` answers `undefined` for one not sent. */
export function mcpEraOf(body: unknown, header: (name: string) => string | undefined): McpEra {
  const messages = Array.isArray(body) ? body : [body];
  const msg = objectOf(body);
  const refuse = (code: number, message: string, status: 400 | 404 = 400, data?: object): McpEra => {
    const id = msg?.['id'];
    return {
      era: 'refused',
      status,
      body: {
        jsonrpc: '2.0',
        // An id that could not be read is left out: the modern schema has no null one.
        ...(typeof id === 'string' || typeof id === 'number' ? { id } : {}),
        error: { code, message, ...(data ? { data } : {}) },
      } as { error: { code: number } },
    };
  };

  // On `initialize` nothing is negotiated yet, so its header is a proposal that the body's
  // `protocolVersion` answers (#1711). Only when EVERY message is one, which dispatches nothing.
  if (messages.every((m) => objectOf(m)?.['method'] === 'initialize')) return { era: 'legacy' };

  const params = objectOf(msg?.['params']);
  const meta = objectOf(params?.['_meta']);
  const named = meta?.[META_VERSION];
  const pinned = header(MCP_PROTOCOL_HEADER);
  if (named !== undefined && named !== pinned) {
    return refuse(HEADER_MISMATCH, `Header mismatch: ${MCP_PROTOCOL_HEADER} does not match the version in _meta`);
  }
  // Absent is no error: clients from before the header existed never send it.
  if (pinned === undefined) return { era: 'legacy' };
  if (!(MCP_PROTOCOL_VERSIONS as readonly string[]).includes(pinned)) {
    return refuse(UNSUPPORTED_VERSION, 'Unsupported protocol version', 400, {
      supported: [...MCP_PROTOCOL_VERSIONS],
      requested: pinned,
    });
  }
  if (pinned !== MCP_MODERN_VERSION) return { era: 'legacy' };

  const method = msg?.['method'];
  if (typeof method !== 'string') return refuse(INVALID_REQUEST, 'Invalid Request: expected one JSON-RPC message');
  const id = msg?.['id'];
  if (id === undefined && method.startsWith('notifications/')) return { era: 'modern' };
  if (typeof id !== 'string' && typeof id !== 'number') return refuse(INVALID_REQUEST, 'Invalid Request: expected an id');
  if (header('Mcp-Method') !== method) {
    return refuse(HEADER_MISMATCH, 'Header mismatch: Mcp-Method does not match the method in the body');
  }
  if (named === undefined || !objectOf(meta?.[META_CAPABILITIES])) {
    return refuse(INVALID_PARAMS, `Invalid params: _meta must carry ${META_VERSION} and ${META_CAPABILITIES}`);
  }
  if (!MODERN_METHODS.includes(method)) return refuse(METHOD_NOT_FOUND, `Method not found: ${method}`, 404);
  if (method === 'tools/call' && decodedName(header('Mcp-Name')) !== params?.['name']) {
    return refuse(HEADER_MISMATCH, 'Header mismatch: Mcp-Name does not match the name in the body');
  }
  return { era: 'modern' };
}

/**
 * A reply as a modern client reads it: every result says it is complete and who answered.
 *
 * What may be cached is `private` and stale at once. The tool list follows what the caller holds,
 * and a role changed a moment ago has to show on the next read, as it does for a legacy client.
 */
export function modernReply(reply: object, method: string | undefined, serverInfo: object): object {
  const result = (reply as { result?: Record<string, unknown> }).result;
  if (result === undefined) return reply;
  return {
    ...reply,
    result: {
      ...result,
      resultType: 'complete',
      ...(method !== undefined && CACHEABLE_METHODS.includes(method) ? { ttlMs: 0, cacheScope: 'private' } : {}),
      _meta: { ...objectOf(result['_meta']), 'io.modelcontextprotocol/serverInfo': serverInfo },
    },
  };
}

/**
 * What the invocation line says about this request, so a refusal can be explained from the log.
 * Both names are the client's own words, so anything not shaped like one is written as `other`.
 */
export function mcpLineOf(body: unknown, header: (name: string) => string | undefined): McpLine {
  const version = header(MCP_PROTOCOL_HEADER);
  const method = objectOf(Array.isArray(body) ? body[0] : body)?.['method'];
  return {
    protocolVersion: version === undefined ? null : /^\d{4}-\d{2}-\d{2}$/.test(version) ? version : 'other',
    method: typeof method === 'string' && /^[a-z][a-zA-Z_]*(\/[a-zA-Z_]+){0,3}$/.test(method) && method.length <= 64 ? method : 'other',
    errorCode: null,
  };
}
