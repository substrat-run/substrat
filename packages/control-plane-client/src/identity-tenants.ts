import { emittedContractOffer, principalId, scopeId, slug, studioInstallReview, tenantId, tenantStatus, verticalSlug, z } from '@substrat-run/contracts';

/**
 * A tenant a login builds for, as the control plane's studio membership read states it
 * (`POST /internal/builder/identity-tenants`, builder-plane.md §4).
 *
 * The three directory fields are parsed with the SAME schemas the `tenant` record
 * publishes (`contracts/src/tenancy.ts`), not with generic strings: the id is a ULID, the
 * slug is the constrained slug, the name is non-empty. That costs nothing in lockout risk
 * — `createTenantInput` picks those same three, so a tenant that exists satisfied them at
 * creation — and it buys the half a loose parse would miss. A non-empty but malformed id
 * passes `z.string()` and then becomes a Durable Object key and a team route, which is the
 * downstream use this parse exists to protect.
 */
export const identityTenant = z.object({
  id: tenantId,
  slug,
  name: z.string().min(1),
  /** Whether the tenant holds the `builder` entitlement (the control plane applies expiry at read). */
  entitled: z.boolean(),
  /**
   * The login's principal in this tenant (#3108): the person a studio names when it asks for a
   * tenant token, so the plane judges a fork of production data as them. Absent from a plane that
   * predates it, and for a login the directory links to no principal there.
   */
  principal: principalId.optional(),
});

/** The `/internal/builder/identity-tenants` response body. */
export const identityTenantsResponse = z.object({ tenants: z.array(identityTenant) });

export type IdentityTenant = z.infer<typeof identityTenant>;

/**
 * The studio's sign-in for one scope at the issuer that scope signs in at (D-94), as the control
 * plane answers it (`POST /internal/builder/studio-sign-in`). The secret is a new one on every
 * answer, which ends the one before it, so a studio keeps it and asks again only when the issuer
 * refuses the one it holds.
 */
export const studioSignInResponse = z.object({
  issuer: z.string().url(),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
});

export type StudioSignInResponse = z.infer<typeof studioSignInResponse>;

/** #4379: a tenant's scopes with a studio admission on record (`POST /internal/builder/studio-admitted-scopes`). */
export const studioAdmittedScopesResponse = z.object({ scopeIds: z.array(scopeId) });

/** #4379: a tenant's status as the directory holds it, null for one it does not know (`POST /internal/builder/tenant-status`). */
export const studioTenantStatusResponse = z.object({ status: tenantStatus.nullable() });

/**
 * The app's answer to whether a login may build in the studio for one scope (D-94,
 * `@substrat/studio.builder@1`), as the control plane answers it
 * (`POST /internal/builder/studio-builder`). `not_offered`: the app the scope runs does not offer the
 * contract, so the platform asked nobody. Anything but `allowed: true` lets nobody in.
 */
export const studioBuilderResponse = z.object({
  allowed: z.boolean(),
  reason: z.literal('not_offered').optional(),
  /**
   * D-94: with an allowed answer, the credential the studio pushes with for this login and scope,
   * as long as the answer holds. The studio's own: never shown to the person.
   */
  pushToken: z.string().min(1).optional(),
  /**
   * With an allowed answer: the tenant holding the scope, the app serving it, and the contracts that
   * app offers, which are all a plugin built for the scope may use.
   */
  place: z
    .object({
      tenant: z.object({ slug, name: z.string().min(1) }),
      app: verticalSlug,
      offers: z.record(z.string(), emittedContractOffer),
    })
    .optional(),
});

export type StudioBuilderResponse = z.infer<typeof studioBuilderResponse>;

const shownReview = z.object({
  vertical: z.string().min(1),
  version: z.object({ versionId: z.string().min(1), version: z.string().min(1) }).passthrough(),
}).passthrough();

/**
 * The control plane's answer to an install asked for in the studio (D-94,
 * `POST /internal/builder/studio-install`). `review`: nothing was made. It is what the person is
 * asked to confirm: the version's install review, that of the version it replaces, and the entitlements
 * the plugin needs that the tenant does not hold, which whoever runs the tenant adds before it can be
 * installed. `confirm` is what the studio sends back once the person has.
 * Only the parts the studio acts on are named here, the rest is passed through.
 * `installed`: the plugin runs in the tenant as `scopeId`; `seated: 'pending'` means the app it plugs
 * into has not taken the binding yet, and does at its next reconcile.
 */
export const studioInstallResponse = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('review'),
    review: shownReview,
    replaces: shownReview.nullable(),
    confirm: studioInstallReview,
  }),
  z.object({
    outcome: z.literal('installed'),
    scopeId,
    versionId: z.string().min(1),
    seated: z.enum(['reconciled', 'pending']),
    hostname: z.string().nullable(),
    signsIn: z.boolean(),
  }),
]);

export type StudioInstallResponse = z.infer<typeof studioInstallResponse>;
