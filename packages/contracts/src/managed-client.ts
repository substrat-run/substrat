import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';
import { placeRegistration } from './places.js';

/**
 * A MANAGED tenant's sign-in client at its manager's team auth-server (#3202, D-72, #3261).
 *
 * A `provision-tenant` request may name one of the manager's own team auth-servers as the new
 * tenant's issuer. The platform then registers the tenant a sign-in client there, delivers it
 * to the tenant's scope as `substrat:auth`, and registers the scope as a place under the
 * tenant's own key. Registering by open dynamic registration made a retry register a second
 * client and orphan the first, and left nothing that could remove the client when the tenant
 * ended. So the platform registers it through this protocol instead: two platform-gated
 * routes on the issuer, each addressed by the issuer's OWN scope and refused unless that scope
 * is the named tenant's instance, as for the machine client (#3134):
 *
 *   - `POST   /internal/managed-client` — ensure the managed app's client: register it, or give
 *     the one recorded for it a new secret.
 *   - `PATCH  /internal/managed-client` — pause the managed app's client while the app is archived,
 *     or resume it.
 *   - `DELETE /internal/managed-client` — remove the managed app's client, and its place and
 *     redirect record at this issuer.
 *
 * ## One client per managed app, found by the app's scope
 *
 * The issuer records each client it registered here in its own `managed_client` table, keyed by
 * the managed app's scope. The platform's retry repeats that scope id (it is the request's own),
 * so a retry finds the client the first pass registered rather than registering another. Every
 * verb finds its client there and nowhere else, so no verb can reach a client an operator
 * registered in the console, somebody registered dynamically, or the dashboard registered for an
 * app it installed.
 *
 * ## Every ensure answers a secret
 *
 * The issuer stores secrets hashed, and the platform keeps no copy of delivered config, so a
 * retry cannot learn the secret the first pass delivered. An ensure therefore always answers
 * one: the new client's, or a new one for the recorded client, which keeps its id. Its caller
 * delivers it to the managed scope straight away. Tokens already issued are left alone.
 *
 * ## Its place
 *
 * A provisioned tenant's place comes with the platform's own delivery of the tenant's set
 * (`places.ts`). An app a tenant adds beside others has no such set to send: an ensure that names
 * a `place` lists that one app, with the client the issuer recorded for it, so nobody can list an
 * app under a client that is not its own. A later delivery of the tenant's set leaves it listed,
 * unless it delivers none at all, which is how a tenant's end unlists everything. The remove below
 * unlists the app.
 *
 * ## URIs come from the hostname
 *
 * An ensure names the managed app's hostname, never a URI. The issuer derives the callback and
 * the post-logout targets from it (`clientRedirectUris`), as it does for a redirects delivery, so
 * no call can register an arbitrary redirect.
 */

/** The issuer-side path of the three verbs. */
export const MANAGED_CLIENT_PATH = '/internal/managed-client';

/** The issuer the call addresses: its own scope, and the tenant (the manager's) it must belong to. */
const issuerAddress = {
  tenantId,
  scopeId,
};

/** The managed app the client is for: the provisioned tenant, and its scope. */
const managedApp = {
  appTenantId: tenantId,
  appScopeId: scopeId,
};

/** A bare hostname: lowercase labels, no scheme, no port. */
const managedHostname = z
  .string()
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/, 'a bare hostname');

/**
 * `POST /internal/managed-client` — ensure the managed app's sign-in client. With none recorded
 * for `appScopeId` the issuer registers one for `hostname`; with one recorded it gives it a new
 * secret, sets its name, and adds `hostname`'s URIs if they are missing. Either way it answers
 * the secret.
 */
export const managedClientEnsure = z
  .object({
    ...issuerAddress,
    ...managedApp,
    hostname: managedHostname,
    clientName: z.string().trim().min(1).max(200),
    /**
     * List the app as a place under `appTenantId`, with this name, in the same transaction as its
     * client (D-94): for an app the tenant signs in to beside others, whose set this caller does not
     * hold. The tenant's other places stay as they are. Absent, nothing is listed.
     */
    place: placeRegistration.shape.name.optional(),
  })
  .strict();
export type ManagedClientEnsure = z.infer<typeof managedClientEnsure>;

/** What an ensure answers. The issuer stores the secret hashed, and cannot answer it again. */
export const ensuredManagedClient = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  /** True when this call registered the client, false when it gave the recorded one a new secret. */
  registered: z.boolean(),
});
export type EnsuredManagedClient = z.infer<typeof ensuredManagedClient>;

/**
 * `DELETE /internal/managed-client` — remove the managed app's client and what it holds, its
 * place (the `place_app` row under `appTenantId`, and the members reported under it) and the
 * platform's redirect record for `appScopeId`. The place and the record go even when no client
 * is recorded, so an app registered before this protocol is unlisted too. Repeating it is a no-op.
 */
export const managedClientRemove = z
  .object({
    ...issuerAddress,
    ...managedApp,
  })
  .strict();
export type ManagedClientRemove = z.infer<typeof managedClientRemove>;

/** What a remove did: the client it deleted (null when none was recorded), and whether a place went. */
export const removedManagedClient = z.object({
  removed: z.string().nullable(),
  unlisted: z.boolean(),
});
export type RemovedManagedClient = z.infer<typeof removedManagedClient>;

/**
 * `PATCH /internal/managed-client` — pause the managed app's client, or resume it (D-94). An archived
 * app is offline but can be restored, so its client is neither used nor deleted: paused, nobody signs
 * in with it, the tokens it holds are gone, and no account page lists the app. Resuming gives back
 * what the pause took: a client an operator had disabled before it stays disabled. Repeating either
 * is a no-op.
 */
export const managedClientPause = z
  .object({
    ...issuerAddress,
    ...managedApp,
    paused: z.boolean(),
  })
  .strict();
export type ManagedClientPause = z.infer<typeof managedClientPause>;

/** The client the pause or resume was for, or null when this issuer holds none for the app. */
export const pausedManagedClient = z.object({
  clientId: z.string().nullable(),
});
export type PausedManagedClient = z.infer<typeof pausedManagedClient>;

/**
 * THE STUDIO'S sign-in client at a tenant's issuer (D-94).
 *
 * A tenant's people may build in the studio with the sign-in they have at the tenant's app, so the
 * studio signs them in at the issuer that app uses: for a managed tenant, one of its manager's team
 * auth-servers. The platform registers the studio's client there through two more platform-gated
 * verbs, addressed and refused exactly like the managed app's:
 *
 *   - `POST   /internal/studio-client` — ensure the studio's client for one tenant: register it, or
 *     give the one recorded for that tenant a new secret. Every ensure answers the secret.
 *   - `DELETE /internal/studio-client` — remove the studio's client for that tenant.
 *
 * The issuer records each in its own `studio_client` table, keyed by the tenant whose people build,
 * so neither verb can reach the managed app's client, an installed app's, or one an operator
 * registered. The studio is not a place: no place or redirect record is written for it. Its URIs
 * come from the studio's hostname, which the platform names, never from a URI in the call.
 */

/** The issuer-side path of the studio client's two verbs. */
export const STUDIO_CLIENT_PATH = '/internal/studio-client';

/**
 * `POST /internal/studio-client` — ensure the studio's sign-in client for `appTenantId`. With none
 * recorded for that tenant the issuer registers one for `hostname`; with one recorded it gives it a
 * new secret, sets its name, and adds `hostname`'s URIs if they are missing. It answers like the
 * managed app's ensure ({@link ensuredManagedClient}).
 */
export const studioClientEnsure = z
  .object({
    ...issuerAddress,
    /** The tenant whose people build in the studio with a sign-in at this issuer. */
    appTenantId: tenantId,
    /** The studio's own hostname, from which the issuer derives its callback and sign-out URIs. */
    hostname: managedHostname,
    clientName: z.string().trim().min(1).max(200),
  })
  .strict();
export type StudioClientEnsure = z.infer<typeof studioClientEnsure>;

/** `DELETE /internal/studio-client` — remove the studio's client for `appTenantId`. Repeating it is a no-op. */
export const studioClientRemove = z
  .object({
    ...issuerAddress,
    appTenantId: tenantId,
  })
  .strict();
export type StudioClientRemove = z.infer<typeof studioClientRemove>;

/** What a studio client's remove did: the client it deleted, or null when none was recorded. */
export const removedStudioClient = z.object({
  removed: z.string().nullable(),
});
export type RemovedStudioClient = z.infer<typeof removedStudioClient>;
