import { callDepthMessage, MCP_ENDPOINT_PATH, mcpResourceOf, PEER_CALL_DEPTH_MAX, type McpLineCaller, type RouteTarget } from '@substrat-run/contracts';

/**
 * The internal MCP line's whole decision (#3360, decision 2) — the one place that says whether a
 * master app's forwarded MCP call is delivered, and where. Written to be reviewed on its own:
 * nothing else on the line decides anything, and `handleMcpLine` (`worker.ts`) only carries out
 * what this returns, on the router's public path.
 *
 * The gates, in order, each a refusal with a reason a test names:
 *
 * 1. **Depth** (`depth`): a caller already `PEER_CALL_DEPTH_MAX` deep is refused before any read.
 *    The delivery runs one hop deeper, so a gateway reaching a gateway terminates.
 * 2. **The caller is a real install** (`caller-not-primary`): a preview or a fork causes no
 *    effects in another app (#2005), and every MCP call is a POST.
 * 3. **The resource is an MCP endpoint's identifier, spelled canonically** (`bad-resource`):
 *    exactly `mcpResourceOf(origin)` over `https`, the string the platform registers at the
 *    issuer and the target holds a token to. The path is the fleet's `/api/mcp`, so the line
 *    reaches an app's MCP endpoint and nothing else it serves.
 * 4. **The token names that resource, and only it** (`no-token`, `wrong-resource`): the bearer's
 *    `aud` is exactly the resource, alone. A token for another app, for the master itself, or
 *    for several audiences is never delivered. Read, not verified: authenticating the token is
 *    the target's verifier's, as for a request off the internet.
 * 5. **The resource's hostname resolves** to an app the platform routes (`unknown-host`).
 * 6. **THE TENANT CHECK** (`other-tenant`): the resolved app is in the caller's own tenant,
 *    compared on the tenant id the router itself set when it dispatched the caller, against the
 *    tenant id the directory resolved for the hostname. Neither comes from the request. Answered
 *    exactly as gate 5, so a caller cannot learn which hostnames another tenant serves.
 * 7. **The target is a real install** (`target-not-primary`): a preview is not delivered to.
 *
 * Every refusal is decided before anything is sent, and none reads the body.
 */

/** Why the line refused, for a log line and a test; the caller reads only `code` and `message`. */
export type McpLineRefusal =
  | 'depth'
  | 'caller-not-primary'
  | 'bad-resource'
  | 'no-token'
  | 'wrong-resource'
  | 'unknown-host'
  | 'other-tenant'
  | 'target-not-primary';

export type McpLineDecision =
  | {
      outcome: 'deliver';
      /** The app the resource's hostname resolved to, in the caller's tenant. */
      target: RouteTarget;
      /** The hostname delivered to: the resource's own. */
      hostname: string;
      /** The resource, which is also the URL the request is delivered to. */
      resource: string;
      /** The chain position the delivery runs at: the caller's, plus one. */
      depth: number;
    }
  | {
      outcome: 'refused';
      reason: McpLineRefusal;
      code: 'validation_failed' | 'forbidden' | 'not_found';
      status: 400 | 403 | 404;
      message: string;
    };

/** What the master asked: the resource it named, and the `Authorization` header it sent. */
export interface McpLineAsk {
  resource: string | null;
  authorization: string | null;
}

const refused = (
  reason: McpLineRefusal,
  code: 'validation_failed' | 'forbidden' | 'not_found',
  message: string,
): McpLineDecision => ({
  outcome: 'refused',
  reason,
  code,
  status: code === 'validation_failed' ? 400 : code === 'forbidden' ? 403 : 404,
  message,
});

/**
 * Decide one forwarded call. `resolve` is the router's own hostname resolver, the one the public
 * path reads, so a hostname means here exactly what it means to a request off the internet.
 */
export async function decideMcpLine(
  caller: McpLineCaller,
  ask: McpLineAsk,
  resolve: (hostname: string) => Promise<RouteTarget | undefined>,
): Promise<McpLineDecision> {
  // 1. Depth, before any read.
  if (caller.depth >= PEER_CALL_DEPTH_MAX) return refused('depth', 'forbidden', callDepthMessage(caller.depth));

  // 2. A preview or a fork reaches no other app through the line.
  if (!caller.primary) {
    return refused(
      'caller-not-primary',
      'forbidden',
      `the MCP line is not available from a preview or a fork: '${caller.vertical}' must be a live install to forward a call (#2005, #3360)`,
    );
  }

  // 3. The resource, exactly as the platform registers it.
  const url = canonicalResourceOf(ask.resource);
  if (url === null || ask.resource === null) {
    return refused(
      'bad-resource',
      'validation_failed',
      `the MCP line needs the target's MCP resource in 'substrat-mcp-resource', spelled as the platform registers it ` +
        `(https://<hostname>${MCP_ENDPOINT_PATH}) (#3360)`,
    );
  }
  const resource = ask.resource;

  // 4. The token is for that resource, and for nothing else.
  const audience = bearerAudienceOf(ask.authorization);
  if (audience === null) {
    return refused('no-token', 'forbidden', 'the MCP line forwards a call only with a bearer token whose audience it can read (#3360)');
  }
  if (audience.length !== 1 || audience[0] !== resource) {
    return refused(
      'wrong-resource',
      'forbidden',
      `the forwarded token is not for '${resource}' alone: a call is delivered only to the one resource its token names (#3360)`,
    );
  }

  // 5 and 6. The hostname resolves, to an app in the caller's own tenant — answered alike.
  const hostname = url.hostname;
  const target = await resolve(hostname);
  const notHere = `no app answers at '${hostname}' in this tenant (#3360)`;
  if (!target) return refused('unknown-host', 'not_found', notHere);
  if (target.tenantId !== caller.tenantId) return refused('other-tenant', 'not_found', notHere);

  // 7. Only a live install is delivered to.
  if (!target.primary) {
    return refused('target-not-primary', 'forbidden', `'${hostname}' is a preview or a fork, which the MCP line does not deliver to (#2005, #3360)`);
  }

  return { outcome: 'deliver', target, hostname, resource, depth: caller.depth + 1 };
}

/**
 * The resource as a URL, when it is spelled exactly as `mcpResourceOf` spells an `https` origin's
 * — lower-case host, no default port, no credentials, query or fragment, the fleet's path, no
 * trailing slash. Anything else is `null`: the line compares the token's audience to this string
 * byte for byte, so it accepts only the one spelling the issuer mints for.
 */
function canonicalResourceOf(raw: string | null): URL | null {
  if (raw === null) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  return mcpResourceOf(url.origin) === raw ? url : null;
}

/**
 * The header read as the target's own bearer readers read it: the scheme in any letter case (RFC
 * 9110 §11.1) and any run of spaces after it. The token itself must still be one compact JWT.
 */
function bearerMatch(authorization: string | null): RegExpExecArray | null {
  if (authorization === null) return null;
  return /^bearer +([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/i.exec(authorization);
}

/**
 * The compact JWT a `Bearer` header carries, exactly as sent, or `null` when it carries none: what
 * a line delivery's envelope binds by its digest as the person (K-66 amended, #4149), so the target
 * can hold the envelope to the very token it was signed for.
 */
export function bearerTokenOf(authorization: string | null): string | null {
  const match = bearerMatch(authorization);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : null;
}

/**
 * The `aud` of a `Bearer` JWT, as a list, or `null` when the header carries no JWT whose payload
 * parses. The signature is NOT checked and nothing else is believed: the line uses the audience
 * only to refuse delivering a token anywhere but where it says it belongs. A forged audience gains
 * nothing, since the target verifies the token, signature and audience, as it does any request's.
 */
export function bearerAudienceOf(authorization: string | null): string[] | null {
  const match = bearerMatch(authorization);
  if (!match) return null;
  let payload: unknown;
  try {
    const b64 = match[2]!.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (ch) => ch.charCodeAt(0))));
  } catch {
    return null;
  }
  if (payload === null || typeof payload !== 'object') return null;
  const aud = (payload as { aud?: unknown }).aud;
  if (typeof aud === 'string') return [aud];
  if (Array.isArray(aud) && aud.every((a): a is string => typeof a === 'string')) return aud;
  return null;
}
