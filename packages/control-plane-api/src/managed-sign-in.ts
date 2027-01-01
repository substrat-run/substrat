import {
  CLIENT_REDIRECTS_CONFIG_PREFIX,
  PLACES_CONFIG_PREFIX,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { changeClients, deliverSettings, followBinding, type ScopeMarks } from './sign-in-record.js';
import type { VerticalClient } from './vertical-client.js';

/**
 * The end of a MANAGED tenant's sign-in at its manager's team auth-servers (#3202, D-72, #3261).
 *
 * A tenant a manager provisioned with `instance.signIn` signs in at one of the manager's team
 * auth-servers, as a client the platform registered there, and is a place there under its own
 * key, so a person's account page lists it (`provision-tenant`, `platform-drain.ts`). Nothing in
 * the tenant's scope knows to undo that, and the dashboard, which keeps its own team's places in
 * step, never sees another team's tenant. So the platform undoes it where the tenant ends:
 *
 *   - **`unlistManagedTenant`** — the tenant entered `deleting`. Its place goes from every one of
 *     the manager's auth-servers, so nobody's list shows a business being deleted. The client
 *     stays: `deleting` is reversible, and an un-deleted tenant must still sign in.
 *   - **`removeManagedSignIn`** — one of the tenant's scopes is being reaped, by the staff tenant
 *     or scope reap or the retention sweep. Its client, its place and its redirect record go
 *     (`DELETE /internal/managed-client`, keyed by the scope), and so does the studio's client for
 *     the tenant (`DELETE /internal/studio-client`, D-94), which the studio re-ensures while the
 *     tenant still has an app signing in there.
 *
 *   - **`pauseManagedSignIn`** — a plugin built for a scope (D-94) was archived or restored. Its
 *     client is turned off or on (`PATCH /internal/managed-client`). Archived, its hostname is released
 *     to anyone, so a live client would be sending people's sign-ins to an address its app no longer has.
 *
 * ## Where to look
 *
 * Every active scope of the MANAGER's tenant (the directory's `provisionedByTenant`, never anything
 * the tenant or a vertical says) whose vertical provides `oidc-issuer`. The tenant's own record
 * says which one it signed in at only inside its delivered `substrat:auth`, which the platform
 * never reads back, so every one of them is asked; each removes only what it holds under the
 * managed tenant's key and scope, and an issuer that holds nothing answers that it removed
 * nothing. A tenant no manager provisioned has nothing at any team's issuer, and is skipped.
 *
 * One app is registered at a tenant's OWN auth-servers the same way: a plugin the studio installed
 * for one of its scopes (D-94, `studio-install.ts`). So the reap of a scope whose app was built for a
 * scope asks those too. No other reap does: what the dashboard registered there is the dashboard's.
 *
 * ## Failure
 *
 * Every issuer is tried, and then any that could not be reached are named in one throw
 * (`ManagedSignInIncomplete`). The callers do not swallow it: a reap stops before it wipes
 * anything and is retried (the sweep's next pass, or the staff route again), and a status change
 * answers an error saying the place may still be listed. Both operations are idempotent, so a
 * retry repeats nothing that landed. An archive or a restore is answered the same way as a status change:
 * it has happened, and the same request repeated finishes the client.
 */

export interface ManagedSignInDeps {
  admin: Pick<ScopeHost['admin'], 'getTenant' | 'listScopes' | 'listVerticals' | 'getScopeRecord' | ScopeMarks>;
  actor: PlatformActorId;
  /** `MOVE_WAIT_MS` unless given (`whileNotMoving`). */
  moveWaitMs?: number;
  /** The deployment serving a scope, or undefined when none is bound. */
  resolveVerticalForScope: (scope: Scope) => Promise<VerticalClient | undefined>;
}

/** Some of the manager's auth-servers could not be told; each is named with why. */
export class ManagedSignInIncomplete extends Error {
  constructor(
    readonly tenantId: TenantId,
    readonly failed: ReadonlyArray<{ issuerScopeId: ScopeId; reason: string }>,
  ) {
    super(
      `managed tenant ${tenantId}: its sign-in could not be removed at ${failed.length} of its manager's auth-servers ` +
        `(${failed.map((f) => `${f.issuerScopeId}: ${f.reason}`).join('; ')})`,
    );
    this.name = 'ManagedSignInIncomplete';
  }
}

/** What a pass did: the issuers it reached, and, for a removal, the clients they deleted. */
export interface ManagedSignInOutcome {
  /** The managing tenant, or null when the tenant is not a managed one (nothing was asked). */
  manager: TenantId | null;
  reached: ScopeId[];
  removedClients: string[];
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

interface Issuer {
  scope: Scope;
  client: VerticalClient | undefined;
}

/**
 * The managing tenant and its active team auth-servers, with the tenant's own when `reaped` runs an
 * app built for a scope. Null when there is nobody to ask.
 */
async function issuersFor(deps: ManagedSignInDeps, tenantId: TenantId, reaped?: ScopeId): Promise<{ manager: TenantId | null; issuers: Issuer[] } | null> {
  const tenant = await deps.admin.getTenant(deps.actor, tenantId);
  const manager = tenant?.provisionedByTenant ?? null;
  const verticals = await deps.admin.listVerticals(deps.actor);
  const app = reaped && (await deps.admin.getScopeRecord(deps.actor, tenantId, reaped))?.vertical;
  const own = app ? Boolean(verticals.find((v) => v.slug === app)?.builtForScope) : false;
  const owners = [...(manager ? [manager] : []), ...(own ? [tenantId] : [])];
  if (owners.length === 0) return null;
  const slugs = verticals.filter((v) => v.provides?.includes('oidc-issuer')).map((v) => v.slug);
  const issuers: Issuer[] = [];
  for (const owner of owners) {
    for (const vertical of slugs) {
      for (const scope of await deps.admin.listScopes(deps.actor, { tenantId: owner, status: 'active', vertical })) {
        issuers.push({ scope, client: await deps.resolveVerticalForScope(scope) });
      }
    }
  }
  return { manager, issuers };
}

/** Deliver to one auth-server, where it runs now. */
function tellIssuer(deps: ManagedSignInDeps, scope: Scope, client: VerticalClient, entries: { key: string; value: string }[]): Promise<void> {
  const at = followBinding(deps, scope, client, deps.resolveVerticalForScope);
  return deliverSettings(deps, scope.tenantId, scope.id, entries, async (deadlineMs, mark) =>
    (await at(mark)).configureInstance({ tenantId: scope.tenantId, scopeId: scope.id, entries }, { deadlineMs: deadlineMs() }));
}

/** One change to the clients of one auth-server, where it runs now. */
type AtIssuer = <T>(change: (issuer: VerticalClient) => Promise<T>) => Promise<T>;

async function eachIssuer(
  deps: ManagedSignInDeps,
  tenantId: TenantId,
  act: (issuer: { scope: Scope; client: VerticalClient; atIssuer: AtIssuer }) => Promise<Array<string | null>>,
  reap?: { scopeId: ScopeId; commit?: () => Promise<void> },
): Promise<ManagedSignInOutcome> {
  const found = await issuersFor(deps, tenantId, reap?.scopeId);
  if (!found) return { manager: null, reached: [], removedClients: [] };
  // Only when an auth-server is about to be told: a tenant with nothing there commits nothing.
  if (reap?.commit && found.issuers.length > 0) await reap.commit();
  const outcome: ManagedSignInOutcome = { manager: found.manager, reached: [], removedClients: [] };
  const failed: Array<{ issuerScopeId: ScopeId; reason: string }> = [];
  for (const { scope, client } of found.issuers) {
    // An auth-server with no deployment to reach may still hold the place, so it is a failure,
    // not a skip: the caller retries rather than reporting the place gone.
    if (!client) {
      failed.push({ issuerScopeId: scope.id, reason: 'no deployment is bound for it' });
      continue;
    }
    try {
      const at = followBinding(deps, scope, client, deps.resolveVerticalForScope);
      const removed = await act({ scope, client, atIssuer: (change) => changeClients(deps, scope.tenantId, scope.id, at, change) });
      outcome.reached.push(scope.id);
      for (const id of removed) if (id) outcome.removedClients.push(id);
    } catch (e) {
      failed.push({ issuerScopeId: scope.id, reason: reasonOf(e) });
    }
  }
  if (failed.length) throw new ManagedSignInIncomplete(tenantId, failed);
  return outcome;
}

/**
 * The managed tenant entered `deleting`: take its place off every one of its manager's
 * auth-servers (`substrat:places:<tenant>` = `""`, the whole set under its own key). The client
 * and its redirects stay, so an un-delete still signs in. A tenant no manager provisioned is a
 * no-op.
 */
export function unlistManagedTenant(deps: ManagedSignInDeps, tenantId: TenantId): Promise<ManagedSignInOutcome> {
  return eachIssuer(deps, tenantId, async ({ scope, client }) => {
    await tellIssuer(deps, scope, client, [{ key: `${PLACES_CONFIG_PREFIX}${tenantId}`, value: '' }]);
    return [];
  });
}

/**
 * One of the managed tenant's scopes is being reaped: remove its client, its place and its
 * redirect record at every one of its manager's auth-servers, and at the tenant's own when the scope
 * runs an app built for a scope (D-94), whether or not the tenant is a managed one.
 *
 * `commit` runs first, once it is known an auth-server will be asked: the reap's point of no
 * return, `markScopeStoresFenced` (D-71). It refuses in the same write unless the scope is still
 * archived (and, for a tenant reap, the tenant still deleting), and from then on the host refuses
 * the scope's unarchive and the tenant's un-delete. So a recovery that gets in first keeps its
 * client, and none can get in while the client is being deleted. An auth-server deployed before the
 * keyed verb answers 501; it cannot hold a keyed client, so it is told the un-registrations a
 * plain delivery can say (the place under the tenant's key, the scope's redirects), and the
 * client it was registered by open registration (#3249) stays there, listed by nothing.
 */
export function removeManagedSignIn(
  deps: ManagedSignInDeps,
  tenantId: TenantId,
  scopeId: ScopeId,
  commit?: () => Promise<void>,
): Promise<ManagedSignInOutcome> {
  return eachIssuer(deps, tenantId, async ({ scope, client, atIssuer }) => {
    try {
      const removed = await atIssuer((issuer) => issuer.removeManagedClient({ tenantId: scope.tenantId, scopeId: scope.id, appTenantId: tenantId, appScopeId: scopeId }));
      // D-94: the studio's client for the tenant goes too, whichever of its scopes is reaped, so it
      // is gone by the time its last one is. The studio re-ensures it while the tenant still has an
      // app signing in there (`studio-sign-in.ts`), which costs it one ensure.
      const studio = await removeStudioClientAt(atIssuer, { tenantId: scope.tenantId, scopeId: scope.id, appTenantId: tenantId });
      return [removed.removed, studio];
    } catch (e) {
      if (!(e instanceof ControlPlaneError && e.status === 501)) throw e;
      // The tenant's own, deployed before the verb, holds no plugin's client, and its set of places
      // is the dashboard's: clearing it would unlist the tenant's other apps.
      if (scope.tenantId === tenantId) return [];
      await tellIssuer(deps, scope, client, [
        { key: `${CLIENT_REDIRECTS_CONFIG_PREFIX}${scopeId}`, value: '' },
        { key: `${PLACES_CONFIG_PREFIX}${tenantId}`, value: '' },
      ]);
      return [];
    }
  }, { scopeId, commit });
}

/**
 * A plugin built for a scope (D-94) was archived, or restored: turn its client off, or on, at every
 * auth-server that may hold it. Called after the transition, so an archive never waits on an
 * auth-server. Whether the app is such a plugin is the caller's to know. An auth-server that answers
 * 501 predates this verb; no plugin was ever registered at one, since the setting that lets one be
 * installed needs the release carrying both.
 */
export function pauseManagedSignIn(deps: ManagedSignInDeps, tenantId: TenantId, scopeId: ScopeId, paused: boolean): Promise<ManagedSignInOutcome> {
  return eachIssuer(deps, tenantId, async ({ scope, atIssuer }) => {
    try {
      await atIssuer((issuer) => issuer.pauseManagedClient({ tenantId: scope.tenantId, scopeId: scope.id, appTenantId: tenantId, appScopeId: scopeId, paused }));
    } catch (e) {
      if (!(e instanceof ControlPlaneError && e.status === 501)) throw e;
    }
    return [];
  }, { scopeId });
}

/** Remove the studio's client for a tenant at one issuer (D-94); an issuer deployed before the verb holds none, and answers 501. */
async function removeStudioClientAt(atIssuer: AtIssuer, input: { tenantId: TenantId; scopeId: ScopeId; appTenantId: TenantId }): Promise<string | null> {
  try {
    return (await atIssuer((issuer) => issuer.removeStudioClient(input))).removed;
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 501) return null;
    throw e;
  }
}
