import { MCP_RESOURCES_CONFIG_PREFIX, OUTSIDE_API_ENFORCED, OUTSIDE_CLIENTS_CONFIG_PREFIX, apiResourceOf, mcpResourceOf, scopeId as scopeIdSchema, type ScopeId } from '@substrat-run/contracts';
import { outsideClientsEntry } from './outside-clients.js';
import { ControlPlaneError, type TenantNarrowedControlPlane } from './authority.js';
import { sharedIssuerEntry } from './auth-wiring.js';
import type { DashboardAppRow } from './module.js';

/**
 * Registering a vertical's MCP endpoint at the team auth-server it signs in with (#1619).
 *
 * Every vertical mounts an MCP endpoint and names its issuer in its protected-resource
 * document, so a client discovers everything on its own. It then asks that issuer for a
 * token for the endpoint (RFC 8707 `resource`). A team auth-server mints only for
 * resources it has a row for, so without one the answer was `invalid_target`, before any
 * login page. The dashboard is the only party that knows both halves: which hostnames an
 * app answers on, and which of the team's issuers it was bound to. So it is the one that
 * tells the issuer.
 *
 * ## The delivery
 *
 * One entry through the issuer's ordinary `/internal/configure`, platform-gated and
 * tenant-narrowed like every other delivery:
 *
 *     substrat:resources:<app scope id>  =  ["https://<hostname>/api/mcp", …]
 *
 * The value is the app's WHOLE set, so a repeat is a no-op and a hostname that went away
 * drops out. `""` is the un-registration. The auth-server's half, which turns it into rows,
 * is `demos/auth-server/src/resources.ts`.
 *
 * ## When
 *
 *   - **Install**: the identity step, right after the app's `substrat:auth` is delivered.
 *   - **Identity change**: registered at the new issuer, cleared at the old one.
 *   - **Delete**: cleared, before the scope goes offline.
 *   - **Everything that predates this**: `reconcileMcpResources`, run from the Apps list
 *     once per isolate per team, and again on each load until a pass converges
 *     (`McpReconcileGate`). Existing installs converge the next time anyone on the team
 *     loads the dashboard, and no sooner. Nothing else knows which issuer an app chose: the
 *     control plane's reconcile sweep reaches the vertical, and the vertical cannot reach
 *     the issuer.
 *
 * Each is best-effort, and deliberately so. An install whose login works must not fail
 * because the MCP registration hiccuped. The read path re-asserts it, and a registration
 * that is missing costs `invalid_target` at one client's authorize, never a sign-in.
 *
 * ## What it does not cover
 *
 * The resource is derived from the platform's convention alone (`mcpResourceOf`, the same
 * function vertical-host publishes it with). A vertical that mounts its endpoint somewhere
 * other than `/api/mcp`, or pins a different `resource`, advertises a string this does not
 * register, and its clients still meet `invalid_target`.
 */

/**
 * The two calls this module makes. `configureInstance` answers what the instance enforces, or
 * nothing from a control plane that predates the answer (and from a test's fake).
 */
type ResourceControlPlane = Pick<TenantNarrowedControlPlane, 'listHostnames'> & {
  configureInstance(scopeId: ScopeId, entries: Array<{ key: string; value: string }>): Promise<{ enforces?: readonly string[] } | void>;
};

/**
 * The resources an app IS: per hostname it actively answers on (the default mint, every
 * surface, every live custom domain), its MCP endpoint, and its API (#4395, `apiResourceOf`)
 * when `api` is set. The identifier is the URL a client reached, so each hostname is its own
 * resource. Sorted, so the same bindings always produce the same delivery.
 *
 * The API's resource is held at the auth-server to the tenant's list of outside apps and to the
 * person's consent (`demos/auth-server/src/outside-clients.ts`): registered with no list, it
 * mints to nobody. Only an auth-server that says it enforces both is given it
 * (`issuerEnforcesOutsideApi`).
 */
export function appResourcesFor(hostnames: ReadonlyArray<{ hostname: string; status: string }>, opts: { api: boolean }): string[] {
  const origins = hostnames.filter((h) => h.status === 'active').map((h) => `https://${h.hostname}`);
  return [...new Set(origins.flatMap((origin) => (opts.api ? [mcpResourceOf(origin), apiResourceOf(origin)] : [mcpResourceOf(origin)])))].sort();
}

/**
 * Does this team auth-server enforce the outside-app gate whole (#4395)? Asked with an empty
 * delivery, which writes nothing; an auth-server that does answers `OUTSIDE_API_ENFORCED` in
 * `enforces`, which every release from the one carrying the consent check at `/token` (#5227) does.
 *
 * An app's API resource and its list of outside apps are safe only there. An older auth-server
 * would take the resource as any other and mint it with no list (before #5216), or with no consent
 * check at `/token` (#5216 alone). So the release order is not what holds this: the answer is.
 *
 * `false` from an auth-server that names nothing, and from a 400 to the empty delivery, which is
 * how an older auth-server, or an older control plane, refuses it. Any other failure is thrown: an
 * auth-server that could not be asked is not one that said no, and answering `false` would take an
 * API resource away from one that holds it.
 */
export async function issuerEnforcesOutsideApi(cp: ResourceControlPlane, issuerScopeId: ScopeId): Promise<boolean> {
  try {
    const answer = await cp.configureInstance(issuerScopeId, []);
    return (answer?.enforces ?? []).includes(OUTSIDE_API_ENFORCED);
  } catch (e) {
    if (e instanceof ControlPlaneError && e.status === 400) return false;
    throw e;
  }
}

/** A team auth-server as the registration addresses it. */
export interface TeamIssuer {
  scopeId: ScopeId;
  /** `https://<hostname>` for every hostname it answers on, stored or live. */
  origins: ReadonlySet<string>;
}

/**
 * The team's auth-servers, hydrated from their LIVE bindings.
 *
 * The stored `hostname` column is a snapshot taken at install, and it can be null while the
 * router serves the app: a bind whose activation step threw leaves it that way, which is
 * why the Apps list re-reads live bindings at all. An auth-server found only through that
 * column would drop out of every registration, and no install bound to it would ever
 * converge. So each one's live bindings are read too, and every hostname it answers on is
 * an origin its issuer URL may carry (a custom domain included). A live read that fails
 * falls back to the stored column, never to nothing.
 *
 * When there is nothing to fall back to — no stored hostname and a live read that failed —
 * the auth-server is `unresolved`: it exists, but this pass cannot say which origins are
 * its. That is not the same answer as "the team has no such issuer", and a caller that
 * classifies apps by issuer must not treat it as one (#1683): an app bound there would read
 * as bound to an outside issuer.
 */
export async function discoverTeamIssuers(
  apps: readonly DashboardAppRow[],
  isIssuer: (app: DashboardAppRow) => boolean,
  cp: Pick<TenantNarrowedControlPlane, 'listHostnames'>,
): Promise<{ issuers: TeamIssuer[]; unresolved: ScopeId[] }> {
  const issuers: TeamIssuer[] = [];
  const unresolved: ScopeId[] = [];
  for (const app of apps) {
    if (app.status !== 'active' || !isIssuer(app)) continue;
    const scopeId = scopeIdSchema.parse(app.app_scope_id);
    let readFailed = false;
    const live = await cp
      .listHostnames(scopeId)
      .then((rows) => rows.filter((h) => h.status === 'active').map((h) => h.hostname))
      .catch(() => {
        readFailed = true;
        return [] as string[];
      });
    const hostnames = [...new Set([...(app.hostname ? [app.hostname] : []), ...live])];
    if (hostnames.length > 0) issuers.push({ scopeId, origins: new Set(hostnames.map((h) => `https://${h}`)) });
    else if (readFailed) unresolved.push(scopeId);
  }
  return { issuers, unresolved };
}

/** `discoverTeamIssuers`' resolved half — for a caller that registers, where a miss is retried. */
export async function teamIssuers(
  apps: readonly DashboardAppRow[],
  isIssuer: (app: DashboardAppRow) => boolean,
  cp: Pick<TenantNarrowedControlPlane, 'listHostnames'>,
): Promise<TeamIssuer[]> {
  return (await discoverTeamIssuers(apps, isIssuer, cp)).issuers;
}

/**
 * The team auth-server a stored `substrat:auth` issuer names, if it names one.
 *
 * Matched on the issuer URL's origin, because that is all the stored choice records. The
 * dashboard writes a team auth-server's issuer as `https://<its hostname>`
 * (`resolveAuthChoice`). An issuer typed in by hand that happens to BE a team auth-server
 * counts too, since the vertical signs in there either way.
 */
export function issuerFor(issuer: string | null | undefined, issuers: readonly TeamIssuer[]): TeamIssuer | undefined {
  if (!issuer) return undefined;
  let origin: string;
  try {
    origin = new URL(issuer).origin;
  } catch {
    return undefined;
  }
  return issuers.find((i) => i.origins.has(origin));
}

/**
 * Is this identity's issuer one of the team's SHARED auth-servers (#1683)? The one
 * classification behind the `SHARED_ISSUER_CONFIG_KEY` marker, used alike by install, by
 * an Identity change and by the reconcile below, so the three cannot disagree.
 *
 * Decided by the ISSUER, not by which part of the form it was picked from: an `auth-server`
 * pick is one by construction, and an issuer typed in as `external` that is in fact one of
 * the team's auth-servers is one too — the vertical signs in there either way, beside every
 * other client of that issuer.
 */
export function isSharedIssuer(
  identity: { source?: 'external' | 'auth-server'; issuer: string | null | undefined },
  issuers: readonly TeamIssuer[],
): boolean {
  return identity.source === 'auth-server' || issuerFor(identity.issuer, issuers) !== undefined;
}

/** The value the auth-server reads: the set as JSON, or `""` for none. */
function valueOf(resources: readonly string[]): string {
  return resources.length > 0 ? JSON.stringify(resources) : '';
}

/** What one registration delivered. */
export interface AppRegistration {
  resources: string[];
  /**
   * Whether the auth-server enforces the outside-app gate, and so was given the app's API resource
   * and (when passed) its list of outside apps. `false`: the MCP resources alone, and the list
   * stays in the dashboard until a later registration finds it enforced.
   */
  api: boolean;
}

/**
 * Register an app's resources at a team auth-server — its current bindings, as the set.
 * Returns what was delivered.
 *
 * The API resource and the list go only to an auth-server that says it enforces them
 * (`issuerEnforcesOutsideApi`), asked first on every registration, so the registration after a
 * promote delivers them with nobody saving again. Given `outsideClients`, the tenant's list of
 * outside apps (#4395, `outside-clients.ts`) goes in the same delivery, which the auth-server
 * applies whole or not at all. Left out, the list the auth-server holds stays as it is: a hostname
 * change moves the resources, not the list.
 */
export async function registerAppMcpResources(
  cp: ResourceControlPlane,
  input: { appScopeId: ScopeId; issuerScopeId: ScopeId; outsideClients?: readonly string[] },
): Promise<AppRegistration> {
  const [hostnames, api] = await Promise.all([cp.listHostnames(input.appScopeId), issuerEnforcesOutsideApi(cp, input.issuerScopeId)]);
  const resources = appResourcesFor(hostnames, { api });
  await cp.configureInstance(input.issuerScopeId, [
    { key: `${MCP_RESOURCES_CONFIG_PREFIX}${input.appScopeId}`, value: valueOf(resources) },
    ...(api && input.outsideClients ? [outsideClientsEntry(input.appScopeId, input.outsideClients)] : []),
  ]);
  return { resources, api };
}

/** Un-register every resource of an app at a team auth-server, and the outside apps it listed there. */
export async function clearAppMcpResources(
  cp: ResourceControlPlane,
  input: { appScopeId: ScopeId; issuerScopeId: ScopeId },
): Promise<void> {
  await cp.configureInstance(input.issuerScopeId, [
    { key: `${MCP_RESOURCES_CONFIG_PREFIX}${input.appScopeId}`, value: '' },
    { key: `${OUTSIDE_CLIENTS_CONFIG_PREFIX}${input.appScopeId}`, value: '' },
  ]);
}

/** One app's outcome in a reconcile pass, for a caller that logs it and a test that pins it. */
export type McpReconcileOutcome =
  | {
      appScopeId: string;
      /** The issuer it is registered at, or null when its identity names none of the team's. */
      registeredAt: string | null;
      resources: string[];
      /**
       * Whether that issuer was given the app's API resource and list (#4395): `false` when it does
       * not enforce the outside-app gate yet, `null` when nothing was registered.
       */
      api: boolean | null;
      clearedAt: string[];
      /** Deliveries that did not land, each on its own. Every other one still went out. */
      failed: Array<{ issuerScopeId: string; reason: string }>;
      /**
       * The shared-issuer marker delivered to the APP itself (#1683, `sharedIssuerEntry`):
       * `true` when it signs in at a team auth-server, `false` when its identity names some
       * other issuer, `null` when nothing was delivered — it has no stored identity, or the
       * delivery failed, which `markerFailed` then says.
       */
      sharedIssuer: boolean | null;
      markerFailed: string | null;
    }
  | { appScopeId: string; skipped: string };

/** Did a pass converge everything it touched? A caller that did not must run it again. */
export function reconcileConverged(outcomes: readonly McpReconcileOutcome[]): boolean {
  return outcomes.every((o) => !('skipped' in o) && o.failed.length === 0 && o.markerFailed === null);
}

/**
 * Did a pass leave an app's API resource and list in the dashboard because its issuer does not
 * enforce the outside-app gate yet (#4395)? Every delivery landed, so it is not to be retried at
 * once, but the issuer may be promoted at any time, and the pass after that delivers them.
 */
export function reconcileAwaitsIssuer(outcomes: readonly McpReconcileOutcome[]): boolean {
  return outcomes.some((o) => !('skipped' in o) && o.api === false);
}

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Log what a pass left undone, and return it. Every kind counts: an app skipped, a
 * registration or clear that did not land, and the shared-issuer marker (#1683) — which
 * is a SECURITY delivery, so a failure that repeats pass after pass must be visible rather
 * than only retried.
 */
export function logUnsettled(
  tenantId: string,
  outcomes: readonly McpReconcileOutcome[],
  log: (message: string, detail: string) => void = console.error,
): McpReconcileOutcome[] {
  const unsettled = outcomes.filter((o) => 'skipped' in o || o.failed.length > 0 || o.markerFailed !== null);
  if (unsettled.length) {
    log(
      'dashboard: MCP resource / shared-issuer marker reconcile left deliveries undone',
      JSON.stringify({ tenant: tenantId, unsettled }),
    );
  }
  return unsettled;
}

/**
 * Converge every app of a team onto the right registrations: registered at the team
 * auth-server its identity names, and cleared at every other team auth-server. The same
 * pass tells the app ITSELF whether that issuer is a shared one (#1683), which is how an
 * install that predates the marker starts refusing other clients' bearers without anyone
 * reconfiguring it — on the next load of the Apps list by anyone on the team. The second
 * half is what repairs an Identity change whose clear did not land. A DELETED app is not in
 * the list, so a delete's clear is not repaired here: its row names a hostname that no
 * longer routes, and the next app bound to that hostname takes it over. Idempotent,
 * since each delivery is a whole set, so running it again costs deliveries and never
 * changes a registry that is already right.
 *
 * Every delivery for an app settles on its own. An auth-server that is down must not keep
 * the app from being registered at the healthy one it actually signs in with. Otherwise a
 * single unreachable issuer would stop every install on the team from converging, pass after
 * pass. What failed is reported per issuer, and `reconcileConverged` says whether the pass
 * has to run again.
 */
export async function reconcileMcpResources(deps: {
  apps: readonly DashboardAppRow[];
  /** Is this app a team auth-server (a vertical that provides `oidc-issuer`)? */
  isIssuer: (app: DashboardAppRow) => boolean;
  /** The issuer the app's stored `substrat:auth` names, or null for none. */
  issuerOf: (appScopeId: string) => Promise<string | null>;
  /** The app's saved list of outside apps (#4395), delivered with its resources. */
  outsideClientsOf: (appScopeId: string) => Promise<readonly string[]>;
  controlPlane: ResourceControlPlane;
}): Promise<McpReconcileOutcome[]> {
  const { issuers, unresolved } = await discoverTeamIssuers(deps.apps, deps.isIssuer, deps.controlPlane);
  // An auth-server whose origins cannot be read this pass makes every classification a
  // guess: an app bound to it would be told its issuer is NOT shared, clearing a marker
  // that should stand. So nothing is delivered, and the pass reports itself unconverged.
  if (unresolved.length > 0) {
    return unresolved.map((appScopeId) => ({ appScopeId, skipped: 'auth-server hostnames could not be read' }));
  }
  // An EMPTY set is a real answer, and the walk below still runs on it: there is nothing to
  // register, but an app that left a team issuer — or whose team deleted it — is told its
  // issuer is no longer shared.
  const outcomes: McpReconcileOutcome[] = [];
  for (const app of deps.apps) {
    if (app.status !== 'active' || deps.isIssuer(app)) continue;
    const appScopeId = scopeIdSchema.parse(app.app_scope_id);
    let named: string | null;
    let outsideClients: readonly string[];
    try {
      named = await deps.issuerOf(app.app_scope_id);
      outsideClients = await deps.outsideClientsOf(app.app_scope_id);
    } catch (e) {
      outcomes.push({ appScopeId: app.app_scope_id, skipped: reasonOf(e) });
      continue;
    }
    const current = issuerFor(named, issuers);
    const others = issuers.filter((i) => i !== current);
    // Only to an app with a stored identity: that is an app whose deployment took a
    // `substrat:auth` delivery, so it takes this one too. One with none may run a vertical
    // that stores no config at all, whose 501 would keep the pass from ever converging.
    const marker = named
      ? deps.controlPlane.configureInstance(appScopeId, [sharedIssuerEntry(isSharedIssuer({ issuer: named }, issuers))])
      : null;
    const [registered, markerResult, ...cleared] = await Promise.allSettled([
      current
        ? registerAppMcpResources(deps.controlPlane, { appScopeId, issuerScopeId: current.scopeId, outsideClients })
        : Promise.resolve(null),
      marker ?? Promise.resolve(),
      ...others.map((i) => clearAppMcpResources(deps.controlPlane, { appScopeId, issuerScopeId: i.scopeId })),
    ]);
    const failed: Array<{ issuerScopeId: string; reason: string }> = [];
    if (current && registered!.status === 'rejected') {
      failed.push({ issuerScopeId: current.scopeId, reason: reasonOf(registered!.reason) });
    }
    const clearedAt: string[] = [];
    cleared.forEach((result, i) => {
      if (result.status === 'fulfilled') clearedAt.push(others[i]!.scopeId);
      else failed.push({ issuerScopeId: others[i]!.scopeId, reason: reasonOf(result.reason) });
    });
    outcomes.push({
      appScopeId: app.app_scope_id,
      registeredAt: current && registered!.status === 'fulfilled' ? current.scopeId : null,
      resources: registered!.status === 'fulfilled' ? (registered!.value?.resources ?? []) : [],
      api: registered!.status === 'fulfilled' ? (registered!.value?.api ?? null) : null,
      clearedAt,
      failed,
      sharedIssuer: marker && markerResult!.status === 'fulfilled' ? current !== undefined : null,
      markerFailed: markerResult!.status === 'rejected' ? reasonOf(markerResult!.reason) : null,
    });
  }
  return outcomes;
}

/**
 * The Apps list's once-per-isolate gate for the reconcile above, keyed by TEAM.
 *
 * Per team, not per principal. Every member role holds `dashboard:read`, which is all the
 * pass needs, so gating by principal did not skip viewers. It only ran the whole pass once
 * per member, multiplying the same deliveries by team size. Any member's load may trigger
 * it, and that is not an escalation: the pass writes nothing the member asked for. It
 * re-asserts registrations the team's own stored configuration already implies, through the
 * platform's own channel, and it is idempotent. "Existing installs converge on the next
 * load by anyone on the team" is the promise this keeps.
 *
 * Marked done only once a pass has CONVERGED, the way `account.ts` marks its self-heal only
 * after it succeeds. A pass that threw, or that left a delivery undelivered, is run again
 * by the next load instead of being skipped for the life of the isolate. A pass that is
 * still running is not started twice.
 *
 * A pass that converged but answers `'recheck'` (an issuer that does not enforce the outside-app
 * gate yet, `reconcileAwaitsIssuer`) is run again by the first load `recheckMs` after it, so the
 * list reaches that issuer once it is promoted, with nobody saving again.
 */
export class McpReconcileGate {
  /** Per team: when its pass may run again, `Infinity` for never in this isolate. */
  private readonly settledUntil = new Map<string, number>();
  private readonly running = new Map<string, Promise<void>>();

  constructor(private readonly opts: { recheckMs?: number; now?: () => number } = {}) {}

  /** Start the pass for this team unless it converged here already or is running now. */
  run(tenantId: string, pass: () => Promise<boolean | 'recheck'>): Promise<void> | null {
    const now = this.opts.now ?? Date.now;
    if ((this.settledUntil.get(tenantId) ?? -Infinity) > now() || this.running.has(tenantId)) return null;
    const started = pass()
      .then((done) => {
        if (done === 'recheck') this.settledUntil.set(tenantId, now() + (this.opts.recheckMs ?? RECHECK_MS));
        else if (done) this.settledUntil.set(tenantId, Infinity);
      })
      .finally(() => this.running.delete(tenantId));
    this.running.set(tenantId, started);
    return started;
  }
}

/** How long a converged pass that awaits an issuer's promote is left before the next load runs it again. */
export const RECHECK_MS = 10 * 60_000;
