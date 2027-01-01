import { platformActorId, type OnBehalfOf, type PlatformActorId, type ScopeId, type TenantId } from '@substrat-run/contracts';

/**
 * The identity seam for the control plane (control-plane.md §6).
 *
 * The data model needs to know THAT there is an actor, not HOW it authenticated
 * — so this whole surface is buildable and testable against a stub while real
 * staff auth (SSO, MFA, short sessions, a small closed population) is designed.
 * D-16 commits to identity being a swappable adapter; this is that being cashed
 * in for platform staff rather than tenant users.
 *
 * Returning null means "not authenticated" and the request is refused. There is
 * no "anonymous actor" — §4.4's whole point is that a surface which can act
 * without a durable record of WHO acted is worse than no surface, and an actor
 * the log cannot name is exactly that.
 */
export type PlatformActorAuth = (request: Request) => Promise<PlatformActorId | null> | PlatformActorId | null;

// The header names live in the client package, which every caller can import without taking
// this server with it; this module re-exports them so the server reads the same spelling.
import { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, TENANT_HEADER } from '@substrat-run/control-plane-client';
export { DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, TENANT_HEADER };

/**
 * A service credential (open decision 2): a shared bearer token that resolves to
 * a fixed service actor. This is how a *vertical* authenticates to the control
 * plane to register its tenant/scope — distinct from staff, who sign in. An
 * absent or empty token never matches; comparison is length-checked and
 * constant-ish to avoid the trivial timing leak.
 */
export function serviceTokenAuth(token: string, actor: PlatformActorId): PlatformActorAuth {
  return (request) => {
    const presented = request.headers.get(SERVICE_TOKEN_HEADER);
    if (!presented || !token || presented.length !== token.length) return null;
    let diff = 0;
    for (let i = 0; i < token.length; i++) diff |= presented.charCodeAt(i) ^ token.charCodeAt(i);
    return diff === 0 ? actor : null;
  };
}

/** Try each auth in order; first non-null actor wins, else null (fail closed). */
export function firstPlatformActorAuth(...auths: PlatformActorAuth[]): PlatformActorAuth {
  return async (request) => {
    for (const auth of auths) {
      const actor = await auth(request);
      if (actor) return actor;
    }
    return null;
  };
}

/**
 * A dev stub that trusts an `x-platform-actor` header verbatim.
 *
 * UNSAFE_ by name, deliberately — it is the same convention the kernel uses for
 * `UNSAFE_allowAllChecker`, and for the same reason: an unsafe default that is
 * merely *documented* gets shipped, while one that must be typed out in the
 * caller's own code gets noticed in review.
 *
 * **Never expose this on a non-local listener.** control-plane.md §6: real auth
 * gates EXPOSING the console, not BUILDING it — nothing with cross-tenant reach
 * goes anywhere non-local on a stub. The demos' `x-principal` header is a dev
 * affordance for ONE tenant's principal; this header names a subject with reach
 * across every tenant on the platform, so "a super-admin on top of it is a
 * liability, not a milestone".
 *
 * It still parses: a header that is not a ULID is rejected rather than written
 * into the audit log, because a malformed actor makes the trail unreadable
 * exactly when it matters.
 */
export function UNSAFE_devPlatformActorAuth(): PlatformActorAuth {
  return (request) => {
    const raw = request.headers.get(DEV_ACTOR_HEADER);
    if (!raw) return null;
    const parsed = platformActorId.safeParse(raw);
    return parsed.success ? parsed.data : null;
  };
}

/**
 * The authenticated staff identity a session reader returns. `email` is the
 * stable key an actor resolver maps to a `PlatformActorId`; that is all the data
 * model needs from the auth provider (D-16 — identity is a swappable adapter).
 */
export interface StaffIdentity {
  email: string;
}

/** Reads the current staff identity from a request's headers/cookies, or null. */
export type StaffSessionReader = (
  headers: Headers,
) => Promise<StaffIdentity | null> | StaffIdentity | null;

/**
 * Maps an authenticated staff identity to its audited `PlatformActorId`, or null to
 * refuse. May be async: a roster that lives in a database — which is what makes
 * "who has platform access" answerable and revocable without a deploy — cannot
 * answer synchronously.
 */
export type StaffActorResolver = (
  identity: StaffIdentity,
) => PlatformActorId | null | Promise<PlatformActorId | null>;

/**
 * The real `PlatformActorAuth`: an authenticated session → a platform actor. This
 * is the seam §6 asks for, split so the AUTH PROVIDER and the STAFF ROSTER are
 * independent. `readSession` wraps whatever proves identity (Better Auth today,
 * an OIDC IdP later — swapping it is the whole migration);
 * `resolveActor` decides who counts as staff and under which actor id.
 *
 * A session with no matching actor returns null — authenticated is not authorized.
 * There is no ambient default: a subject the audit log cannot name does not act.
 */
export function sessionPlatformAuth(
  readSession: StaffSessionReader,
  resolveActor: StaffActorResolver,
): PlatformActorAuth {
  return async (request) => {
    const identity = await readSession(request.headers);
    if (!identity) return null;
    return await resolveActor(identity);
  };
}

/**
 * A `StaffActorResolver` over a fixed roster — the "small closed population" §6
 * names. Email → actor, case-insensitive; anyone not listed is refused. Being an
 * explicit list is the point: staff membership is a decision, not a default, and
 * it is the same shape whichever provider authenticates the email.
 */
export function staffAllowlist(
  entries: ReadonlyArray<{ email: string; actor: PlatformActorId }>,
): StaffActorResolver {
  const map = new Map(entries.map((e) => [e.email.toLowerCase(), e.actor]));
  return (identity) => map.get(identity.email.toLowerCase()) ?? null;
}

// -- the builder principal (builder-plane.md §4) -----------------------------
//
// The control-plane API was one gate: staff (cross-tenant) or a service token.
// The builder plane adds a SECOND principal kind — a *tenant user* acting on
// behalf of a tenant they belong to — to the same surface. A builder manages only
// the verticals their tenant OWNS (the `owner_tenant` column, Phase 1b); staff
// remain a superset that can act on any vertical.

/**
 * A tenant user resolved from an authenticated request — the builder-plane mirror
 * of `StaffIdentity`/`PlatformActorId`.
 *
 * `actor` is the audited subject (a stable `PlatformActorId` per builder user — the
 * admin log names WHO acted, §4.4, and a builder is as nameable as staff). `tenantId`
 * is the SELECTED tenant they act for; ownership authz is `vertical.ownerTenant ===
 * tenantId`. Both are supplied by whatever resolves the session → user → tenant (the
 * dashboard's `listIdentityTenants` narrowed to the chosen tenant), so this package
 * holds no identity provider — the same swappable-adapter seam D-16 commits to.
 */
export interface BuilderIdentity {
  actor: PlatformActorId;
  tenantId: TenantId;
  /**
   * The owning tenant's slug — the prefix the control plane prepends to a builder's bare
   * slug to form the vertical id `<tenantSlug>/<name>` (builder-plane.md §5). Resolved by
   * the reader (it already looked the tenant up), so the transport never needs a second
   * round-trip to prefix. A builder never types this; they push `--slug <name>`.
   */
  tenantSlug: string;
  /**
   * D-94: set for a person the app holding a scope let build in the studio. Such a builder pushes
   * only a plugin for that scope, whose uses bind to the app serving it, and reaches only the
   * deploy routes (`scope-builder-token.ts`). Absent for a team's builder.
   */
  scope?: ScopeBuilderBound;
  /**
   * D-66: set for the credential that starts one platform build (`build-token.ts`): it reaches only
   * the route that accepts one, and only for this app and commit. Absent for everybody else.
   */
  build?: BuildBound;
  /**
   * #4599: the person behind a builder's sign-in session, set only by a reader that has one (a CLI
   * login, a browser session); a push token is no person and carries none. `id` is their account at
   * the platform's issuer, which the identity directory maps to their principal in each tenant;
   * `verifiedEmail` is their address only where that issuer said it verified it (#3723), and the one
   * address an install's owner seat is reserved for.
   */
  person?: BuilderPerson;
  /**
   * The login of a person's session, on every route, where `person` is set on the install routes alone.
   * Read only where a publish asks who is calling (`publish-approval.ts`). A push token, a build and a
   * scope builder's sign-in have none.
   */
  signedInAs?: { id: string };
}

/** #4599: who signed in, as a builder identity carries them. */
export interface BuilderPerson {
  id: string;
  verifiedEmail?: string;
}

/** D-66: the one build a build credential may start. */
export interface BuildBound {
  /** The app's registry slug, the tenant's prefix included. */
  vertical: string;
  /** The commit, whole. */
  revision: string;
  /** The version label it releases as, so the credential publishes one version at most. */
  version: string;
  /** The id the build is accepted under, so the credential starts one build however often it is used. */
  buildId: string;
}

/** D-94: the scope a scope builder is bound to, and the login the app let build there. */
export interface ScopeBuilderBound {
  scopeId: ScopeId;
  issuer: string;
  sub: string;
  /** The address their issuer verified, or null: the app may know its people by it (#4443). */
  verifiedEmail: string | null;
}

/**
 * Resolves a request to a builder principal, or null to decline. The tenant-user
 * counterpart of `PlatformActorAuth`. Null is not an error — it means "not a builder
 * session", and the surface falls through to fail-closed (no staff, no builder → 401).
 */
export type BuilderAuth = (
  request: Request,
) => Promise<BuilderIdentity | null> | BuilderIdentity | null;

/** Try each builder reader in order; first non-null identity wins, else null (fail closed). */
export function firstBuilderAuth(...auths: BuilderAuth[]): BuilderAuth {
  return async (request) => {
    for (const auth of auths) {
      const identity = await auth(request);
      if (identity) return identity;
    }
    return null;
  };
}

// -- the tenant-scoped service principal (#977) ------------------------------
//
// A MACHINE acting for one tenant with the platform's own capability — the
// dashboard, which must provision, configure, observe and reap apps on the shared
// plane, but only ever inside the tenant whose page a customer is looking at.
//
// Distinct from both neighbours on purpose. A `builder` is a tenant USER and reaches
// only the vertical-management allowlist; a `staff` service token has every route and
// every tenant. This is the third cell of that table — every route the dashboard
// needs, exactly one tenant — and until #977 it did not exist, so the dashboard held
// the staff credential and promised to narrow itself.

/**
 * A tenant-scoped service identity, resolved from a credential that CARRIES the
 * tenant (`tenant-token.ts`) rather than from a caller-asserted header.
 *
 * `actor` is the audited subject, supplied by the host exactly as `serviceTokenAuth`
 * takes it — never read out of the credential, so a minted token cannot name who its
 * writes are attributed to.
 */
export interface TenantServiceIdentity {
  actor: PlatformActorId;
  tenantId: TenantId;
  /**
   * The person the credential was minted for (#977), when it was minted for one. The
   * audit row records it beside `actor`; it widens nothing — the pin is `tenantId`.
   */
  onBehalfOf?: OnBehalfOf;
  /** #3177: the credential may deliver the issuer-only config keys (`issuer-config.ts`). */
  issuerConfig?: true;
}

/**
 * Resolves a request to a tenant-scoped service principal, or null to decline. Null is
 * not an error — it means "not a tenant token", and the other readers get their turn.
 */
export type TenantServiceAuth = (
  request: Request,
) => Promise<TenantServiceIdentity | null> | TenantServiceIdentity | null;

/**
 * Who is acting on the control-plane surface, once authenticated.
 *
 * `staff` has cross-tenant reach (the console, service registration). `builder` is
 * narrowed twice: it may only reach the vertical-management subset, and only for
 * verticals its `tenantId` owns. `tenant` is narrowed once: the dashboard's own
 * credential, which reaches the surface a dashboard needs but never leaves its tenant.
 * The distinction is carried here, not by the actor-id brand — `actor` is just "the
 * audited subject", the same for all three.
 */
export type Principal =
  | { kind: 'staff'; actor: PlatformActorId }
  | { kind: 'builder'; actor: PlatformActorId; tenantId: TenantId; tenantSlug: string; scope?: ScopeBuilderBound; build?: BuildBound; person?: BuilderPerson; signedInAs?: { id: string } }
  // No `tenantSlug`: the only thing that reads one is the builder's bare-slug
  // prefixing (#417), and a tenant principal resolves a slug through the
  // `x-substrat-tenant` header instead — which the plane pins to this same tenant.
  // Carrying one would be a copy that can go stale for no reader's benefit.
  | { kind: 'tenant'; actor: PlatformActorId; tenantId: TenantId; onBehalfOf?: OnBehalfOf; issuerConfig?: true };

/**
 * The tenant a principal is CONFINED to, or null when it is fleet-wide staff.
 *
 * The one predicate every narrowing should ask, rather than `kind === 'builder'`:
 * "confined, and to which tenant" is the question a per-tenant filter has, and
 * spelling it as a kind check is what made the dashboard's credential — confined in
 * intent, staff in code — indistinguishable from the console's.
 */
export function confinedTenant(p: Principal): TenantId | null {
  return p.kind === 'staff' ? null : p.tenantId;
}
