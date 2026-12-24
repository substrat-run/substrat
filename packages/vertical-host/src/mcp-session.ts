/**
 * Who is calling an MCP endpoint, and which session a call belongs to (#4736).
 *
 * `initialize` is the only message in which a legacy client says its name and version, and the
 * endpoint keeps no state between requests. So the session id it hands back IS the state: it
 * carries the client's words, bounded, and a client that echoes `Mcp-Session-Id` (as the transport
 * asks it to) gives them back on every later call. A modern (2026-07-28) client names itself in
 * every request's `_meta`, which is read the same way.
 *
 * **All of it is the client's own word.** An id is not signed: anyone can send any name. It is
 * for logs and for telling client versions apart, and never for deciding what a caller may do.
 */

/** The header carrying the session id, both ways. */
export const MCP_SESSION_HEADER = 'Mcp-Session-Id';

/** What a client said about itself. Every field is bounded text with no control characters. */
export interface McpClient {
  /** The session id the client echoed, when it is one this endpoint issued. */
  readonly sessionId?: string;
  readonly clientInfo?: { readonly name: string; readonly version: string };
  /** The revision the client spoke on `initialize`. */
  readonly protocolVersion?: string;
}

const PREFIX = 'm1.';
const MAX_NAME = 128;
const MAX_VERSION = 64;
const MAX_REVISION = 32;
/** An echoed header longer than this is not one this endpoint issued: 3 bounded fields in base64 fit well under it. */
const MAX_ID = 1024;

const META_CLIENT_INFO = 'io.modelcontextprotocol/clientInfo';
const META_VERSION = 'io.modelcontextprotocol/protocolVersion';

const objectOf = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** Text cut to `max` characters with control characters (and line breaks) removed; `undefined` for anything else or an empty result. */
function textOf(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  // Lone surrogates go too: JSON writes each as a six-character escape, which would outgrow `MAX_ID`.
  const clean = v
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').trim().slice(0, max);
  return clean === '' ? undefined : clean;
}

function clientInfoOf(v: unknown): McpClient['clientInfo'] {
  const o = objectOf(v);
  const name = textOf(o?.['name'], MAX_NAME);
  return name === undefined ? undefined : { name, version: textOf(o?.['version'], MAX_VERSION) ?? '' };
}

const b64 = (s: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string): string => {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(raw, (ch) => ch.charCodeAt(0)));
};

/** What an `initialize` message says about its client, bounded. */
export function clientOfInitialize(params: unknown): McpClient {
  const p = objectOf(params);
  const clientInfo = clientInfoOf(p?.['clientInfo']);
  const protocolVersion = textOf(p?.['protocolVersion'], MAX_REVISION);
  return { ...(clientInfo ? { clientInfo } : {}), ...(protocolVersion ? { protocolVersion } : {}) };
}

/** A session id for the client `initialize` described: a fresh random part and what the client said. */
export function newSessionId(client: McpClient): string {
  const payload = { i: crypto.randomUUID(), n: client.clientInfo?.name, v: client.clientInfo?.version, p: client.protocolVersion };
  return PREFIX + b64(JSON.stringify(payload));
}

/** The client a request's `Mcp-Session-Id` (or, on a modern request, its `_meta`) names; empty when it names none. */
export function clientOfRequest(header: string | undefined, body: unknown): McpClient {
  const first = objectOf(Array.isArray(body) ? body[0] : body);
  const meta = objectOf(objectOf(first?.['params'])?.['_meta']);
  const named = clientInfoOf(meta?.[META_CLIENT_INFO]);
  const revision = textOf(meta?.[META_VERSION], MAX_REVISION);
  let echoed: McpClient = {};
  if (header !== undefined && header.length <= MAX_ID && header.startsWith(PREFIX)) {
    try {
      const o = objectOf(JSON.parse(unb64(header.slice(PREFIX.length))));
      if (textOf(o?.['i'], 64) !== undefined) {
        const clientInfo = o?.['n'] === undefined ? undefined : clientInfoOf({ name: o['n'], version: o['v'] });
        const protocolVersion = textOf(o?.['p'], MAX_REVISION);
        echoed = { sessionId: header, ...(clientInfo ? { clientInfo } : {}), ...(protocolVersion ? { protocolVersion } : {}) };
      }
    } catch {
      // not an id this endpoint issued
    }
  }
  // What the request itself says wins over what the session carried.
  return {
    ...echoed,
    ...(named ? { clientInfo: named } : {}),
    ...(revision ? { protocolVersion: revision } : {}),
  };
}
