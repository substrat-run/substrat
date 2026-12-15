import { z } from 'zod';
import { scopeId, tenantId, verticalSlug } from './ids.js';

/**
 * The platform's internal MCP line (#3360, decision 2): how a master app's MCP gateway hands a
 * person's call to another app of the SAME tenant, as an ordinary HTTP request to that app's
 * `/api/mcp`, so the target's whole app runs — its request wrapper and harness effects, its
 * bearer verifier, and `mountMcp`'s per-tool ceiling.
 *
 * The shape, because every piece below only makes sense against it:
 *
 * 1. The master's harness POSTs the MCP request to `MCP_LINE_URL`, with the person's delegated
 *    token as its bearer and the target's MCP resource in {@link MCP_LINE_RESOURCE_HEADER}. It
 *    names no caller: it has no way to.
 * 2. The **egress worker** recognises that one reserved address and hands the request to the
 *    router's `PeerCalls` entrypoint (`mcp`), with the dispatch parameters the ROUTER set when
 *    it dispatched the master — the binding a peer call already uses, so no new one.
 * 3. The **router** decides the call in one place (`apps/router/src/mcp-line.ts`): the resource
 *    resolves to an app in the caller's own tenant, and the token is for exactly that resource.
 *    Then it delivers the request on its public path, as if the request had come off the
 *    internet to that hostname, one chain hop deeper, signed as a K-66 version 2 route and with
 *    no shared router credential beside it (K-58 retires that credential).
 *
 * Not the peer door (`/internal/vertical-invoke`), which admits at the worker door and skips
 * the app's wrapper; and not public HTTP through egress, which needs an outbound declaration
 * naming hosts that differ per team. Behind the router's `MCP_LINE` switch, off by default.
 *
 * The platform does not authenticate the token: the target's verifier does, as it does for a
 * token off the internet. What the line reads from it is its audience, to refuse delivering a
 * token anywhere but the one resource it names — a routing check, never an admission.
 *
 * Like the peer address, `*.substrat.internal` is in no DNS zone, so a call made where egress
 * cannot see it (from inside a Durable Object) fails to resolve rather than leaving the isolate.
 */

/** The one reserved host the line is addressed to. In no DNS zone, deliberately. */
export const MCP_LINE_HOST = 'mcp.substrat.internal';

/** The full address the line is reached at. */
export const MCP_LINE_URL = `https://${MCP_LINE_HOST}/deliver`;

/** Is this destination the MCP line? An exact host match, never a suffix test. */
export const isMcpLineHost = (hostname: string): boolean => hostname.toLowerCase() === MCP_LINE_HOST;

/**
 * The header naming the target's MCP resource (`mcpResourceOf(origin)`), the identifier the
 * person's delegated token was minted for. Not under `x-substrat-`: the router strips that
 * prefix from every request it forwards, and this one is never forwarded at all.
 */
export const MCP_LINE_RESOURCE_HEADER = 'substrat-mcp-resource';

/**
 * The request headers the line hands on to the target — what an MCP client sends — and no
 * other. A master's own cookies, or anything else its harness set, never reach the target.
 */
export const MCP_LINE_FORWARDED_HEADERS: readonly string[] = [
  'authorization',
  'content-type',
  'accept',
  'mcp-protocol-version',
  'mcp-session-id',
  'traceparent',
  'tracestate',
];

/**
 * WHO is calling the line, as the platform knows it: the dispatch parameters the router set
 * when it dispatched the master, read by the egress worker. Never assembled from a request.
 * `depth` bounds a chain the line is part of (a gateway behind a gateway), with the same
 * bound as a peer call's; `primary` is whether the caller is the real install, since a
 * preview or a fork causes no effects in another app (#2005).
 */
export const mcpLineCaller = z
  .object({
    vertical: verticalSlug,
    tenantId,
    scopeId,
    depth: z.number().int().min(0),
    primary: z.boolean(),
  })
  .strict();
export type McpLineCaller = z.infer<typeof mcpLineCaller>;
