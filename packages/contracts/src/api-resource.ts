/**
 * A vertical's API as an OAuth protected resource of its own (#4395, step 2), named the ONE way
 * its ends name it — the way `mcp.ts` names the MCP endpoint.
 *
 * An app outside Substrat signs a person in and asks the team auth-server for a token for this
 * app's API (RFC 8707 `resource`). The identifier is a name in the token, not an address to
 * visit: `https://<host>/api`, the API's base URL. The vertical admits a bearer whose `aud` is
 * its own (`isOwnToken` in `@substrat-run/vertical-auth/oidc`), and the issuer mints one only for
 * a client the app's tenant listed (`demos/auth-server/src/outside-clients.ts`). With the MCP
 * endpoint's name instead, the consent screen and the token would say MCP for something that is
 * not, and a list for outside apps would shut out MCP clients too.
 */

/** Where a vertical's API lives: the base path `mountOperations` mounts under. */
export const API_BASE_PATH = '/api';

/**
 * A vertical's API resource identifier on the origin a client reached it at. `origin` is
 * `scheme://host[:port]` with no trailing slash, which is what `new URL(…).origin` returns.
 */
export function apiResourceOf(origin: string, basePath: string = API_BASE_PATH): string {
  return `${origin}${basePath}`;
}

/**
 * The delivered-config key through which the platform tells a team auth-server which outside
 * apps a vertical's tenant lets reach its API: `${OUTSIDE_CLIENTS_CONFIG_PREFIX}<app scope id>`,
 * whose value is that app's whole list as a JSON array of client ids (a CIMD document's https
 * address, or the id of a client an administrator registered), or `""` for none. Absent or
 * empty, the issuer mints a token for the app's API to nobody.
 */
export const OUTSIDE_CLIENTS_CONFIG_PREFIX = 'substrat:outside-clients:';
