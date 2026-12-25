import { apiResourceOf, mcpResourceOf, OUTSIDE_CLIENTS_CONFIG_PREFIX, scopeId as scopeIdSchema } from '@substrat-run/contracts';
import type { SqlExec } from './introspect.js';
import { platformOwnerOf } from './resources.js';

/**
 * Which outside apps may get a token for a vertical's API (#4395, step 2).
 *
 * A vertical's API is a resource of its own, `https://<host>/api` (`apiResourceOf`). This issuer
 * lets any of its clients ask for any registered resource (`enforcePerClientResources: false` in
 * `auth.ts`), because an MCP client arrives unannounced. An app outside Substrat reaching a
 * tenant's API is a different question: CIMD proves which domain an app belongs to, not that it
 * is welcome. So the API's resource is held to a list the tenant keeps, beside that setting and
 * not by changing it, at the two places a token is decided: `/authorize`, before the person is
 * asked anything, and `/token`, on the audience the grant actually minted (`auth.ts`).
 *
 * ## The list
 *
 * Delivered by the platform through the ordinary platform-gated `/internal/configure`, one entry
 * per vertical:
 *
 *     substrat:outside-clients:<the vertical's scope id>  =  ["https://portal.example/oauth-client.json", …]
 *
 * Each value is a client id: a CIMD document's https address, or the id of a client an
 * administrator registered here (the fallback for an app with no public address). The value is
 * the WHOLE list, so a repeat is a no-op and `""` is none. It is kept as the delivered `cfg:` row
 * and read on every decision, so taking an app off the list refuses its next redemption or
 * refresh. It is never one of the declared keys `effectiveCfg` reads, so it cannot reach Better
 * Auth's own configuration. A dynamic registration (RFC 7591) gets a random id, new each time,
 * so there is nothing to list ahead: it does not open this API.
 *
 * ## Which resources are held to it
 *
 * Every resource whose identifier is the API resource of its own origin, when that origin is a
 * vertical the platform registered here: the row itself carries the platform's marker, or the
 * MCP endpoint on the same origin does. Its list is that vertical's. An API-shaped resource an
 * operator registered on an origin the platform serves no app at is the operator's own API, and
 * is left to the plugin as before.
 *
 * A grant with no person behind it (`client_credentials`) never gets a token for a vertical's API,
 * listed or not: the API judges every call as a person, and such a token names nobody.
 */

export const OUTSIDE_CLIENTS_KEY_PREFIX = OUTSIDE_CLIENTS_CONFIG_PREFIX;

/** More than any tenant lists; a bound on what one delivery may hold. */
const MAX_OUTSIDE_CLIENTS = 64;

/** Longer than any client id this issuer or a CIMD address uses. */
const MAX_CLIENT_ID_LENGTH = 2048;

export interface OutsideClientsDelivery {
  appScopeId: string;
  clientIds: string[];
}

export function isOutsideClientsEntry(key: string): boolean {
  return key.startsWith(OUTSIDE_CLIENTS_KEY_PREFIX);
}

/**
 * A delivered entry, validated. Throws on anything malformed; the caller parses every entry of a
 * delivery before writing any of them, so a bad one refuses the whole call (400).
 *
 * A client id is a non-empty string with no whitespace. One that is a URL is a CIMD address, and
 * must be `https:` with no fragment and no credentials, which is all a CIMD client id can be.
 */
export function parseOutsideClientsEntry(key: string, value: string): OutsideClientsDelivery {
  const appScopeId = scopeIdSchema.parse(key.slice(OUTSIDE_CLIENTS_KEY_PREFIX.length));
  if (value.trim() === '') return { appScopeId, clientIds: [] };
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || !parsed.every((v): v is string => typeof v === 'string')) {
    throw new Error(`${key} must be a JSON array of client ids`);
  }
  if (parsed.length > MAX_OUTSIDE_CLIENTS) {
    throw new Error(`${key} names ${parsed.length} clients; at most ${MAX_OUTSIDE_CLIENTS} are accepted`);
  }
  for (const id of parsed) {
    if (id.length === 0 || id.length > MAX_CLIENT_ID_LENGTH || /\s/.test(id)) throw new Error(`${key}: ${JSON.stringify(id)} is not a client id`);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(id)) continue;
    let url: URL;
    try {
      url = new URL(id);
    } catch {
      throw new Error(`${key}: ${id} is not a client id`);
    }
    if (url.protocol !== 'https:') throw new Error(`${key}: ${id} is a URL but not https, which a CIMD client id must be`);
    if (url.hash || id.includes('#')) throw new Error(`${key}: ${id} carries a fragment`);
    if (url.username || url.password) throw new Error(`${key}: ${id} carries credentials`);
  }
  return { appScopeId, clientIds: [...new Set(parsed)] };
}

/** What the gate says about one resource identifier. */
export type OutsideApiAdmission = { gated: false } | { gated: true; listed: readonly string[] };

/** The gate `auth.ts` consults, one identifier at a time. */
export type OutsideApiGate = (identifier: string) => OutsideApiAdmission;

/**
 * Whether `identifier` is spelled as the API resource of its own origin — exactly, since the
 * plugin looks a resource up by its exact identifier and the vertical admits exactly its own.
 */
export function isApiResourceIdentifier(identifier: string): boolean {
  try {
    return apiResourceOf(new URL(identifier).origin) === identifier;
  } catch {
    return false;
  }
}

/** The platform owner a resource row's marker names, or null. A point read on the unique identifier. */
function ownerOf(sql: SqlExec, identifier: string): string | null {
  const row = sql.exec('SELECT metadata FROM oauth_resource WHERE identifier = ?', identifier).toArray()[0] as { metadata?: unknown } | undefined;
  return row ? platformOwnerOf(row.metadata) : null;
}

/** The list a vertical's tenant delivered. A stored value that does not parse lists nobody. */
function listedFor(sql: SqlExec, appScopeId: string): string[] {
  const key = `${OUTSIDE_CLIENTS_KEY_PREFIX}${appScopeId}`;
  const row = sql.exec('SELECT value FROM config WHERE key = ?', `cfg:${key}`).toArray()[0] as { value?: unknown } | undefined;
  if (typeof row?.value !== 'string') return [];
  try {
    return parseOutsideClientsEntry(key, row.value).clientIds;
  } catch {
    return [];
  }
}

/** The gate over this issuer's own tables (see the header for which resources it holds). */
export function outsideApiGateOf(sql: SqlExec): OutsideApiGate {
  return (identifier) => {
    if (!isApiResourceIdentifier(identifier)) return { gated: false };
    const app = ownerOf(sql, identifier) ?? ownerOf(sql, mcpResourceOf(new URL(identifier).origin));
    if (app === null) return { gated: false };
    return { gated: true, listed: listedFor(sql, app) };
  };
}

/**
 * The first of `resources` that is a vertical's API listing `clientId` and that `consented` does not
 * name, or undefined (#4395: the person is asked again when an app they consented to also asks for
 * the API). `consented` is what the person's stored consents to this app name. A resource the list
 * refuses is `apiResourceRefusal`'s, judged first, so it is not counted here.
 */
export function unconsentedApiResource(
  gate: OutsideApiGate | undefined,
  clientId: string,
  resources: readonly string[],
  consented: readonly string[],
): string | undefined {
  return listedApiResources(gate, clientId, resources).find((identifier) => !consented.includes(identifier));
}

/** The resources of `resources` that are a vertical's API whose tenant lists `clientId`. */
export function listedApiResources(gate: OutsideApiGate | undefined, clientId: string, resources: readonly string[]): string[] {
  if (!gate) return [];
  return resources.filter((identifier) => {
    const admission = gate(identifier);
    return admission.gated && admission.listed.includes(clientId);
  });
}

/**
 * The first of `resources` this grant may not have a token for, or undefined when it may have
 * them all. With no gate at all, every API-shaped resource is refused: an issuer that cannot read
 * the list must not mint what the list would have refused.
 */
export function apiResourceRefusal(
  gate: OutsideApiGate | undefined,
  grant: { clientId: string | undefined; resources: readonly string[]; forPerson: boolean },
): string | undefined {
  for (const identifier of grant.resources) {
    if (!gate) {
      if (isApiResourceIdentifier(identifier)) return identifier;
      continue;
    }
    const admission = gate(identifier);
    if (!admission.gated) continue;
    if (!grant.forPerson || grant.clientId === undefined || !admission.listed.includes(grant.clientId)) return identifier;
  }
  return undefined;
}
