import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { changeClients, followBinding, type ScopeMark, type ScopeMarks } from './sign-in-record.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * The studio's sign-in for one scope, at the issuer that scope signs in at (D-94).
 *
 * D-94 lets a person who has only a sign-in at an app build in the studio with it, for each scope the
 * app says they may build. The studio is then a client at the issuer the scope signs in at, registered
 * by the platform through the issuer's keyed ensure (`/internal/studio-client`), keyed by the TENANT:
 * the issuer and the client do not depend on which of the tenant's scopes a person builds for. This
 * answers the studio the issuer, the client and a secret for it. Nothing in it says who may build:
 * that is the app's answer to `@substrat/studio.builder@1`, which comes later.
 *
 * ## Which issuer
 *
 * Only what the platform itself recorded, never anything the caller or the tenant says: the sign-in
 * the directory records for the scope (K-67, written when the platform delivered its
 * `substrat:auth`), or, for a scope with none of its own, for its nearest ancestor that has one. A
 * store is a child scope of its host app's home scope, and the home scope is where the sign-in is
 * delivered (K-64). The issuer must then be an active auth-server (its app provides `oidc-issuer`) of
 * the tenant itself or of the tenant that provisioned it (D-72), so a recorded issuer elsewhere is
 * never given a client. An inactive tenant or scope, or no such issuer, is a 404.
 *
 * ## The secret
 *
 * Every ensure gives the client a new secret, which ends the one before it. So the studio calls this
 * when it holds no secret for the issuer, or the issuer refused the one it held, and keeps the answer.
 * Not at every sign-in.
 *
 * ## The tenant's end
 *
 * An inactive tenant or scope is refused, so nothing re-creates a client for a tenant on its way out.
 * A managed tenant's client is removed at its manager's issuers whenever one of its scopes is reaped
 * (`removeManagedSignIn`), the tenant's last scope included. Removing it early costs the studio one
 * ensure.
 *
 * Behind a control-plane setting that names the studio's hostname (`STUDIO_TENANT_SIGN_IN`), unset in
 * every environment, so this answers nothing until it is set.
 */

export interface StudioSignInDeps {
  admin: Pick<ScopeHost['admin'], 'getTenant' | 'listVerticals' | 'resolveHostname' | 'getScopeRecord' | 'scopeSignIn' | ScopeMarks>;
  actor: PlatformActorId;
  /** `MOVE_WAIT_MS` unless given (`whileNotMoving`). */
  moveWaitMs?: number;
  /** The deployment serving a scope, or undefined when none is bound. */
  resolveVerticalForScope: (scope: Scope) => Promise<VerticalClient | undefined>;
  /** The studio's own hostname, from the control plane's setting; the issuer derives every URI from it. */
  studioHostname: string;
}

export interface StudioSignIn {
  /** The issuer, `https://<its hostname>`, as the scope was delivered it. */
  issuer: string;
  clientId: string;
  clientSecret: string;
}

/** How many scopes up from the named one a recorded sign-in is looked for. */
export const STUDIO_SIGN_IN_ANCESTORS_MAX = 8;

const CLIENT_NAME = 'Substrat studio';

export async function studioSignInFor(deps: StudioSignInDeps, tenantId: TenantId, scopeId: ScopeId): Promise<StudioSignIn> {
  const at = await scopeIssuerOf(deps, tenantId, scopeId);
  const ensured = await changeClients(deps, at.tenantId, at.scopeId, at.clientAt, (issuer) =>
    issuer.ensureStudioClient({
      tenantId: at.tenantId,
      scopeId: at.scopeId,
      appTenantId: tenantId,
      hostname: deps.studioHostname,
      clientName: CLIENT_NAME,
    }));
  return { issuer: at.issuer, clientId: ensured.clientId, clientSecret: ensured.clientSecret };
}

/** The auth-server a scope signs in at, as the platform may register a client there. */
export interface ScopeIssuer {
  /** The issuer, `https://<its hostname>`, as the scope was delivered it. */
  issuer: string;
  /** The auth-server instance behind it. */
  tenantId: TenantId;
  scopeId: ScopeId;
  client: VerticalClient;
  /** Its deployment as a delivery or a change to its clients finds it under a mark (`followBinding`). */
  clientAt: (mark: ScopeMark | null) => Promise<VerticalClient>;
}

/**
 * The auth-server an active scope signs in at (see "Which issuer" above): the studio is a client there,
 * and so is a plugin the studio installs for the scope. A 404 for anything else.
 */
export async function scopeIssuerOf(
  deps: Omit<StudioSignInDeps, 'studioHostname'>,
  tenantId: TenantId,
  scopeId: ScopeId,
  /** Admit only an auth-server of the tenant ITSELF, never its manager's (an app's machine client, #3134). */
  opts: { ownTenantOnly?: boolean; admitSuspended?: boolean } = {},
): Promise<ScopeIssuer> {
  const { admin, actor } = deps;
  if (!admin.scopeSignIn) throw new ControlPlaneError(501, 'this platform records no sign-in per scope, so it cannot find the issuer a scope signs in at');
  const tenant = await admin.getTenant(actor, tenantId);
  if (!tenant || tenant.status !== 'active') throw new ControlPlaneError(404, `no active tenant ${tenantId}`);
  const named = await admin.getScopeRecord(actor, tenantId, scopeId);
  // A suspended scope keeps its sign-in record, so its machine client can be paused after the suspend (#3134).
  if (!named || !(named.status === 'active' || (opts.admitSuspended && named.status === 'suspended'))) throw new ControlPlaneError(404, `no active scope ${scopeId} in tenant ${tenantId}`);
  const recorded = await recordedIssuerOf(admin, actor, named);
  const hostname = recorded ? new URL(recorded).hostname : null;
  const target = hostname ? await admin.resolveHostname(hostname) : undefined;
  const owners = new Set<string>([tenantId, ...(tenant.provisionedByTenant && !opts.ownTenantOnly ? [tenant.provisionedByTenant] : [])]);
  const issuerSlugs = new Set((await admin.listVerticals(actor)).filter((v) => v.provides?.includes('oidc-issuer')).map((v) => v.slug));
  const issuerScope = target && owners.has(target.tenantId) && target.verticalSlug && issuerSlugs.has(target.verticalSlug)
    ? await admin.getScopeRecord(actor, target.tenantId, target.scopeId)
    : undefined;
  if (!hostname || !issuerScope || issuerScope.status !== 'active') {
    throw new ControlPlaneError(404, opts.ownTenantOnly
      ? `scope ${scopeId} does not sign in at an auth-server of its own tenant`
      : `scope ${scopeId} does not sign in at an auth-server of its tenant or of its tenant's manager`);
  }
  const client = await deps.resolveVerticalForScope(issuerScope);
  if (!client) throw new ControlPlaneError(503, `the auth-server scope ${scopeId} signs in at has no deployment bound`);
  const clientAt = followBinding(deps, issuerScope, client, deps.resolveVerticalForScope);
  return { issuer: `https://${hostname}`, tenantId: issuerScope.tenantId, scopeId: issuerScope.id, client, clientAt };
}

/**
 * The issuer the platform recorded for a scope's sign-in (K-67), or for its nearest ancestor with one,
 * walking at most {@link STUDIO_SIGN_IN_ANCESTORS_MAX} scopes up; null when none has one, or the
 * nearest is no plain `https` origin. Always spelled `https://<hostname>`, the spelling the studio is
 * given and sends back: the record keeps what the app was delivered, which may carry a trailing slash
 * or capitals. The one place D-94 learns which issuer a scope signs in at: the studio's client is
 * registered there, and a login asking to build for the scope must come from it.
 */
export async function recordedIssuerOf(
  admin: Pick<ScopeHost['admin'], 'getScopeRecord' | 'scopeSignIn'>,
  actor: PlatformActorId,
  scope: Scope,
): Promise<string | null> {
  if (!admin.scopeSignIn) return null;
  let at: Scope | null = scope;
  for (let hops = 0; at && hops <= STUDIO_SIGN_IN_ANCESTORS_MAX; hops++) {
    const recorded = (await admin.scopeSignIn(actor, scope.tenantId, at.id))?.issuer ?? null;
    if (recorded) {
      const hostname = issuerHostname(recorded);
      return hostname && `https://${hostname}`;
    }
    at = at.parentScopeId ? ((await admin.getScopeRecord(actor, scope.tenantId, at.parentScopeId)) ?? null) : null;
  }
  return null;
}

/** The hostname of an `https` origin with nothing else in it, or null: the only issuer a managed sign-in is delivered. */
function issuerHostname(issuer: string): string | null {
  let url: URL;
  try {
    url = new URL(issuer);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) return null;
  return url.hostname;
}
