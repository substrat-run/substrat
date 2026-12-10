import type { PlatformActorId, Scope, TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import type { VerticalClient } from './vertical-client.js';

/**
 * The studio's sign-in for one tenant, at the issuer the tenant's people sign in at (D-94).
 *
 * D-94 lets a person who has only a sign-in at a tenant's app build in the studio with it. The
 * studio is then a client at that app's issuer, registered by the platform through the issuer's
 * keyed ensure (`/internal/studio-client`), keyed by the tenant. This answers the studio the
 * issuer, the client and a secret for it. Nothing in it says who may build: that is the person
 * read and the authors' role, which come later.
 *
 * ## Which issuer
 *
 * Only what the platform itself recorded, never anything the caller or the tenant says: the
 * sign-in the directory records for each of the tenant's active scopes (K-67, written when the
 * platform delivered the scope's `substrat:auth`). Those name one issuer for a tenant whose apps
 * sign in at one place, which is the case D-94 is for. The issuer must then be an active
 * auth-server (its app provides `oidc-issuer`) of the tenant itself or of the tenant that
 * provisioned it (D-72), so a recorded issuer elsewhere is never given a client. No such issuer is
 * a 404, and two or more a 409: the studio does not guess which one a tenant's people use.
 *
 * ## The secret
 *
 * Every ensure gives the client a new secret, which ends the one before it. So the studio calls
 * this when it holds no secret for the tenant, or the issuer refused the one it held, and keeps
 * the answer. Not at every sign-in.
 *
 * ## The tenant's end
 *
 * A tenant that is not active, and one with no active scope that records a sign-in, is refused,
 * so nothing re-creates a client for a tenant on its way out. A managed tenant's client is removed
 * at its manager's issuers whenever one of its scopes is reaped (`removeManagedSignIn`), the
 * tenant's last scope included. Removing it early costs the studio one ensure.
 *
 * Behind a control-plane setting that names the studio's hostname (`STUDIO_TENANT_SIGN_IN`), unset
 * in every environment, so this answers nothing until it is set.
 */

export interface StudioSignInDeps {
  admin: Pick<ScopeHost['admin'], 'getTenant' | 'listScopes' | 'listVerticals' | 'resolveHostname' | 'getScopeRecord' | 'scopeSignIn'>;
  actor: PlatformActorId;
  /** The deployment serving a scope, or undefined when none is bound. */
  resolveVerticalForScope: (scope: Scope) => Promise<VerticalClient | undefined>;
  /** The studio's own hostname, from the control plane's setting; the issuer derives every URI from it. */
  studioHostname: string;
}

export interface StudioSignIn {
  /** The issuer, `https://<its hostname>`, as the tenant's apps were delivered it. */
  issuer: string;
  clientId: string;
  clientSecret: string;
}

/** How many of a tenant's scopes are read for a recorded sign-in: a tenant with more is refused, not partly read. */
export const STUDIO_SIGN_IN_SCOPES_MAX = 50;

const CLIENT_NAME = 'Substrat studio';

export async function studioSignInFor(deps: StudioSignInDeps, tenantId: TenantId): Promise<StudioSignIn> {
  const { admin, actor } = deps;
  if (!admin.scopeSignIn) throw new ControlPlaneError(501, 'this platform records no sign-in per scope, so it cannot find the issuer a tenant signs in at');
  const tenant = await admin.getTenant(actor, tenantId);
  if (!tenant || tenant.status !== 'active') throw new ControlPlaneError(404, `no active tenant ${tenantId}`);
  const scopes = await admin.listScopes(actor, { tenantId, status: 'active', limit: STUDIO_SIGN_IN_SCOPES_MAX + 1 });
  if (scopes.length > STUDIO_SIGN_IN_SCOPES_MAX) {
    throw new ControlPlaneError(409, `tenant ${tenantId} has more than ${STUDIO_SIGN_IN_SCOPES_MAX} active scopes; the studio does not choose an issuer among them`);
  }
  const recorded = new Set<string>();
  for (const scope of scopes) {
    const signIn = await admin.scopeSignIn(actor, tenantId, scope.id);
    if (signIn) recorded.add(signIn.issuer);
  }
  const owners = new Set<string>([tenantId, ...(tenant.provisionedByTenant ? [tenant.provisionedByTenant] : [])]);
  const issuerSlugs = new Set((await admin.listVerticals(actor)).filter((v) => v.provides?.includes('oidc-issuer')).map((v) => v.slug));
  const candidates: Array<{ issuer: string; scope: Scope }> = [];
  for (const issuer of [...recorded].sort()) {
    const hostname = issuerHostname(issuer);
    if (!hostname) continue;
    const target = await admin.resolveHostname(hostname);
    if (!target || !owners.has(target.tenantId) || !target.verticalSlug || !issuerSlugs.has(target.verticalSlug)) continue;
    const scope = await admin.getScopeRecord(actor, target.tenantId, target.scopeId);
    if (scope?.status === 'active') candidates.push({ issuer: `https://${hostname}`, scope });
  }
  if (candidates.length === 0) {
    throw new ControlPlaneError(404, `tenant ${tenantId} has no app signing in at an auth-server of its own or of its manager`);
  }
  if (candidates.length > 1) {
    throw new ControlPlaneError(409, `tenant ${tenantId}'s apps sign in at ${candidates.length} auth-servers; the studio does not choose among them`);
  }
  const [{ issuer, scope }] = candidates as [{ issuer: string; scope: Scope }];
  const client = await deps.resolveVerticalForScope(scope);
  if (!client) throw new ControlPlaneError(503, `the auth-server tenant ${tenantId} signs in at has no deployment bound`);
  const ensured = await client.ensureStudioClient({
    tenantId: scope.tenantId,
    scopeId: scope.id,
    appTenantId: tenantId,
    hostname: deps.studioHostname,
    clientName: CLIENT_NAME,
  });
  return { issuer, clientId: ensured.clientId, clientSecret: ensured.clientSecret };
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
