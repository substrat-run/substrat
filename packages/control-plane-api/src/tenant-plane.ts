import {
  LIST_PAGE_MAX,
  type BindAcknowledgement,
  type ExportBreak,
  type ListPage,
  type Page,
  type PeopleMasterBinding,
  type PrincipalId,
  type ProjectRepositoryStatus,
  type Scope,
  type ScopeId,
  type TenantId,
  type VersionOrigin,
  type VerticalConnectorDeclaration,
} from '@substrat-run/contracts';
import { ControlPlaneError, ControlPlaneTransport, SERVICE_TOKEN_HEADER, TENANT_HEADER } from '@substrat-run/control-plane-client';
import { enforcesOf, removedOf, type ConfigureAnswer } from './configure-answer.js';
import type { ContractBindingAnswer, ContractBindingChoice } from './contract-binding.js';
import type { InstallPreflight } from './install-preflight.js';

/**
 * The control plane as one tenant reaches it: every call pinned to that tenant and made with a
 * credential that carries it (a tenant token, `tenant-token.ts`), so the plane refuses anything
 * naming another tenant whatever a caller asks (#977).
 *
 * This is the half of the dashboard's `TenantNarrowedControlPlane` that an install and an update
 * of an app make their calls through (#4599): the call itself, and the directory, instance,
 * hostname, version and binding routes those two sequences take (`app-install.ts`). It lives here
 * so the two places that install an app run one sequence: the dashboard, over its service
 * binding, and this control plane, for a person's CLI sign-in, over a request to its own API.
 * The dashboard's seam extends it with everything else a team's pages read and write.
 */

export interface TenantPlaneOptions {
  /** Base URL of the control-plane API, e.g. `https://cp/api`. Host is ignored over a service binding. */
  baseUrl: string;
  /**
   * The credential presented as `x-service-token` — the request's ONLY credential — or a
   * provider that resolves one. There is no `x-platform-actor` beside it any more (#971):
   * the plane reads the tenant token first and never consults the dev-actor header when
   * one is presented, and the shared transport refuses a request that names both.
   *
   * A provider, because the credential this seam should present is MINTED per tenant
   * (#977) and the mint is a round trip the 90-odd call sites must not each learn
   * about. Awaited on every call and expected to be cached by the provider; a throw
   * surfaces as the call failing, which is the right answer for a dashboard that
   * cannot obtain a credential for the tenant it is rendering.
   *
   * `fresh` asks the provider to discard whatever it cached and mint again. It is how
   * the ONE revocation lever a tenant token has — rotating the plane's signing secret
   * — stays the blip it is documented to be: without it, a cached token stays dead
   * until its isolate is recycled, and "re-mints on its next request" would be a claim
   * about isolate lifetimes rather than about this code.
   */
  credential: string | ((opts?: { fresh?: boolean }) => Promise<string>);
  /** The ONE tenant every call is pinned to — the caller's own, ambient from their session. */
  tenantId: TenantId;
  /** A Worker service-binding's `fetch` (bound to `substrat-control-plane`). Defaults to global fetch. */
  fetch?: typeof globalThis.fetch;
}

/** One hostname binding as the CP returns it (a subset of contracts' HostnameBinding). */
/** A DNS record a tenant must publish for a custom domain (contracts' dnsRecord). */
export interface DnsRecordRow {
  /** The plane's (known: hostname, txt); a newer plane may name another (#2401). */
  type: string;
  name: string;
  value: string;
  status: string | null;
}

export interface HostnameBindingRow {
  hostname: string;
  scopeId: string;
  surface: string;
  status: string;
  statusNote?: string | null;
  canonical: boolean;
  createdAt: string;
  /** Cloudflare-for-SaaS issuance (§4.7): null for a platform mint. */
  customHostnameId?: string | null;
  /** DNS records to publish for a custom domain; empty for a platform mint. */
  validationRecords?: DnsRecordRow[];
}

/**
 * The shared control-plane transport (#971) with its one exchange opened to this module.
 * Held by `TenantPlane` rather than extended by it, so the seam's public
 * surface stays exactly its own methods — no raw `request()` beside them.
 */
class TenantTransport extends ControlPlaneTransport {
  exchange(path: string, init: RequestInit): Promise<Response> {
    return this.send(path, init);
  }
}

export class TenantPlane {
  protected readonly transport: TenantTransport;
  protected readonly credential: (opts?: { fresh?: boolean }) => Promise<string>;
  /** Read-only: the pinned tenant. Every write below silently injects it. */
  readonly tenantId: TenantId;

  constructor(opts: TenantPlaneOptions) {
    this.credential =
      typeof opts.credential === 'string' ? () => Promise.resolve(opts.credential as string) : opts.credential;
    this.tenantId = opts.tenantId;
    this.transport = new TenantTransport({
      baseUrl: opts.baseUrl,
      // No credential of the transport's own: the tenant token is resolved per CALL (it is
      // minted, cached by the provider, and re-minted after a 401), so `call` hands it in as
      // the request's header, and the transport sends it as the only credential there is.
      actor: null,
      headers: {
        // The workspace this seam acts for (#417): vertical routes use this to resolve
        // a bare slug to the tenant's `<tenantSlug>/<name>` registry id — already-
        // prefixed catalog slugs pass through unchanged.
        //
        // It is NOT the narrowing, and never was (#977): over a tenant token the plane
        // refuses a header that disagrees with the credential, so this can only ever
        // repeat what the credential already says.
        [TENANT_HEADER]: opts.tenantId,
      },
      fetch: opts.fetch,
    });
  }

  /**
   * One call over the shared transport (#971), which owns how it is addressed, how a
   * refusal is read (`problemDetail`, the status line as the fallback) and what an
   * unreachable plane is (`ControlPlaneError` status 0). What stays here is this seam's
   * own policy on top: the per-call credential and its one re-mint, the idempotent
   * tolerance, and a lenient read of a 2xx. The connect `probe` (#605) arrives on the
   * transport's own `ControlPlaneError`.
   */
  protected async call<T>(path: string, init: RequestInit & { idempotent?: boolean } = {}): Promise<T> {
    return (await this.callWithHeaders<T>(path, init)).body;
  }

  /** `call`, plus the headers of the answer — for the one read whose answer says something its body cannot. */
  protected async callWithHeaders<T>(
    path: string,
    init: RequestInit & { idempotent?: boolean } = {},
  ): Promise<{ body: T; headers: Headers }> {
    const { idempotent, ...request } = init;
    // A credential the provider cannot resolve is thrown as it is, before anything is sent:
    // it is a different failure with its own answer (the worker's 503 naming what is
    // unconfigured), and burying it under a transport message would lose that.
    const attempt = async (opts?: { fresh?: boolean }): Promise<Response> => {
      const headers = new Headers(request.headers);
      headers.set(SERVICE_TOKEN_HEADER, await this.credential(opts));
      return this.transport.exchange(path, { ...request, headers });
    };
    let res: Response;
    try {
      // A 401 means the credential this seam holds is no longer one the plane accepts —
      // in practice, its signing secret was rotated while this isolate held a token minted
      // under the old one. Re-mint ONCE and try again, so a rotation is the blip it is
      // documented to be rather than 401s until the isolate recycles. Bounded to one extra
      // round trip: if the fresh credential is refused too, that is the answer.
      //
      // Safe to replay: every body on this seam is a string (or absent), never a consumed
      // stream, and a request the plane refused at the auth middleware never reached a
      // handler — so there is nothing half-done to repeat.
      res = await attempt().catch((e: unknown) => {
        if (e instanceof ControlPlaneError && e.status === 401) return attempt({ fresh: true });
        throw e;
      });
    } catch (e) {
      // A tenant/entitlement that already exists is fine on an idempotent step
      // (re-provisioning, a retried create) — the directory already reflects it.
      if (idempotent && e instanceof ControlPlaneError && (e.status === 409 || e.status === 422)) {
        return { body: undefined as T, headers: new Headers() };
      }
      throw e;
    }
    const body = res.status === 204 ? (undefined as T) : ((await res.json().catch(() => undefined)) as T);
    return { body, headers: res.headers };
  }

  protected post<T>(path: string, body?: unknown, idempotent = false): Promise<T> {
    return this.call<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), idempotent });
  }

  /**
   * GET one page of a CP list route — the platform-wide `{ entries, nextCursor }`
   * envelope (contracts pagination.ts), verbatim. A bare array from a pre-envelope
   * plane (deploy skew: the dashboard and the CP ship separately) is tolerated as
   * a single exhausted page.
   */
  protected async page<T>(path: string, page: ListPage = {}): Promise<Page<T>> {
    const q = new URLSearchParams();
    if (page.limit !== undefined) q.set('limit', String(page.limit));
    if (page.cursor !== undefined) q.set('cursor', page.cursor);
    if (page.order !== undefined) q.set('order', page.order);
    const qs = q.toString();
    const url = qs ? `${path}${path.includes('?') ? '&' : '?'}${qs}` : path;
    const res = await this.call<Page<T> | T[] | undefined>(url);
    if (Array.isArray(res)) return { entries: res, nextCursor: null };
    return res ?? { entries: [], nextCursor: null };
  }

  /**
   * Walk a CP list route to completion (max-size pages, cursor followed until null).
   * The CP defaults every list read to one page now; internal callers of this class
   * (provisioning, catalogs, the observability ownership map) mean "everything", so
   * the complete-list semantics they were built on are preserved HERE, at the seam.
   */
  protected async listAll<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | undefined;
    do {
      const { entries, nextCursor } = await this.page<T>(path, { limit: LIST_PAGE_MAX, cursor });
      all.push(...entries);
      cursor = nextCursor ?? undefined;
    } while (cursor !== undefined);
    return all;
  }

  /** Ensure the caller's tenant exists in the shared directory (idempotent). */
  ensureTenant(slug: string, name: string): Promise<void> {
    return this.post('/tenants', { id: this.tenantId, slug, name }, true);
  }

  /** Grant a SKU flag on the pinned tenant (idempotent). */
  grantEntitlement(key: string): Promise<void> {
    return this.call(`/tenants/${this.tenantId}/entitlements/${encodeURIComponent(key)}`, { method: 'PUT', idempotent: true });
  }

  /**
   * Write the directory row for a new scope (`provisioning`) in the pinned tenant. `install` (#3625):
   * the scope installs the app, refused while the tenant already has the app's home scope.
   */
  provisionScope(input: { scopeId: ScopeId; slug: string; name: string; vertical: string; jurisdiction: 'global'; install?: boolean }): Promise<void> {
    return this.post('/scopes', { tenantId: this.tenantId, ...input });
  }

  /**
   * Have the control plane call the vertical (K-31) to create the scope's data. The 201
   * body is RETURNED, not dropped (#426): `result` carries the vertical's non-secret
   * first-run facts (client id, migrations applied, …), which the install persists on
   * the app row — before this, the body's one chance to be seen ended right here.
   *
   * `ownerEmail` (#3723) asks the vertical to reserve the owner seat for that address. A vertical
   * that did answers `ownerAddressReserved: true`; one that cannot refuses with 501.
   */
  provisionInstance(
    verticalSlug: string,
    input: { scopeId: ScopeId; owner: PrincipalId; slug: string; name: string; config?: Record<string, string>; ownerEmail?: string },
  ): Promise<{ result?: Record<string, string>; ownerAddressReserved?: true; boundVersionId?: string | null } | undefined> {
    return this.post(`/verticals/${encodeURIComponent(verticalSlug)}/instances`, { tenantId: this.tenantId, ...input });
  }

  /** provisioning → active, once the vertical has confirmed the scope exists. */
  activateScope(scopeId: ScopeId): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/activate`);
  }

  /**
   * Bind a hostname so the router (reading this directory) can resolve it. Returns the
   * post-issuance row: a platform mint comes back `active`, a custom domain `verifying`
   * with the DNS records to publish (§4.7). The default-hostname bind at provision ignores
   * the return; the Domains UI reads it.
   */
  bindHostname(input: {
    hostname: string;
    scopeId: ScopeId;
    surface: string;
    canonical: boolean;
  }): Promise<HostnameBindingRow> {
    return this.call<HostnameBindingRow>('/hostnames', {
      method: 'POST',
      body: JSON.stringify({ tenantId: this.tenantId, region: null, ...input }),
    });
  }

  setHostnameStatus(hostname: string, status: 'active' | 'pending' | 'failed', note?: string): Promise<void> {
    return this.call(`/hostnames/${encodeURIComponent(hostname)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, note }),
    });
  }

  /**
   * The verticals this tenant OWNS (builder-plane.md Phase 4). The shared registry is
   * staff-wide over the service token, so filter to `ownerTenant === this.tenantId` here —
   * the dashboard's Deployments view shows a customer only their own pushed verticals.
   */
  async listVerticals(repositories = false): Promise<
    Array<{ repository?: ProjectRepositoryStatus; slug: string; name: string; source: string; ownerTenant: TenantId | null; listed?: boolean; builtForScope?: ScopeId | null; entitlements?: string[] }>
  > {
    // `ownerTenant` asks the plane for this tenant's slice instead of the registry. The
    // filter below STAYS: it is the narrowing this seam answers for, and a plane that
    // predates the param (the two ship separately) ignores it and returns everything.
    const all = await this.listAll<{ slug: string; name: string; source: string; ownerTenant: TenantId | null; listed?: boolean; builtForScope?: ScopeId | null; entitlements?: string[] }>(
      `/verticals?ownerTenant=${encodeURIComponent(this.tenantId)}${repositories ? '&repositories=1' : ''}`,
    );
    return all.filter((v) => v.ownerTenant === this.tenantId);
  }

  /**
   * The shared plane's INSTALL catalog for this tenant (marketplace-publish.md §2): every
   * PUBLISHED vertical + this tenant's own, with the install-spec fields `createApp` needs.
   * The registry is staff-wide over the service token, so the visibility filter is here —
   * same posture as `listVerticals` above, plus the public (`listed`) tier.
   */
  async listCatalog(): Promise<
    Array<{ slug: string; name: string; source: string; owned: boolean; listed: boolean; installsBlocked?: boolean; builtForScope?: ScopeId | null; entitlements?: string[]; ownerGrants?: string[]; envSpec?: unknown[]; surfaces?: Array<{ name: string; label: string }>; provides?: string[]; requires?: string[]; connectors?: VerticalConnectorDeclaration[]; plugin?: boolean }>
  > {
    const all = await this.listAll<{ slug: string; name: string; source: string; ownerTenant: TenantId | null; listed?: boolean; installsBlocked?: boolean; builtForScope?: ScopeId | null; entitlements?: string[]; ownerGrants?: string[]; envSpec?: unknown[]; surfaces?: Array<{ name: string; label: string }>; provides?: string[]; requires?: string[]; connectors?: VerticalConnectorDeclaration[]; plugin?: boolean }>(
      // Same posture as `listVerticals`: ask for the slice, keep the filter.
      `/verticals?visibleTo=${encodeURIComponent(this.tenantId)}`,
    );
    return all
      .filter((v) => v.listed || v.ownerTenant === this.tenantId)
      .map((v) => ({
        slug: v.slug,
        name: v.name,
        source: v.source,
        owned: v.ownerTenant === this.tenantId,
        listed: !!v.listed,
        ...(v.installsBlocked ? { installsBlocked: true } : {}),
        builtForScope: v.builtForScope,
        entitlements: v.entitlements,
        ownerGrants: v.ownerGrants,
        // The declared env-spec rides the registry too (manifest → push → here), so
        // the Env tab renders a form for a pushed vertical without loading its code.
        envSpec: v.envSpec,
        // Declared surfaces ride the same way — the Domains tab's picker.
        surfaces: v.surfaces,
        // Declared capabilities ride too (#427) — install-time `oidc-issuer` binding
        // resolves providers/requirers off the registry row, pushed or builtin alike.
        provides: v.provides,
        requires: v.requires,
        // The connectors the latest push declared (vertical-connectors.md §7.2) — the
        // Integrations tab renders their credential forms from these.
        connectors: v.connectors,
        // D-84: the newest push declared a plugin; the catalog's preflight decides (`vertical.plugin`).
        ...(v.plugin ? { plugin: true } : {}),
      }));
  }

  /** A vertical's versions (admission state + deploymentRef). `[]` if it has none/unknown. */
  async listVersions(
    verticalSlug: string,
    onError: 'empty' | 'throw' = 'empty',
  ): Promise<
    Array<{ id: string; version: string; admission: string; admissionNote: string | null; deploymentRef: string | null; origin?: VersionOrigin | null; retiresAt?: string | null; createdAt: string }>
  > {
    try {
      return await this.listAll(`/verticals/${encodeURIComponent(verticalSlug)}/versions`);
    } catch (error) {
      if (onError === 'throw') throw error;
      return [];
    }
  }

  /**
   * The vertical's release channels. Empty when it has no registered/promoted
   * versions — a static-binding vertical (a platform-owned builtin), in
   * which case there is nothing to pin. By default `[]` on any non-200 so callers can treat
   * "no version" and "not registered" the same.
   */
  async listChannels(
    verticalSlug: string,
    onError: 'empty' | 'throw' = 'empty',
  ): Promise<Array<{ channel: string; versionId: string; servingVersionId?: string | null }>> {
    try {
      return await this.listAll(`/verticals/${encodeURIComponent(verticalSlug)}/channels`);
    } catch (error) {
      if (onError === 'throw') throw error;
      return [];
    }
  }

  /**
   * #1756: which apps in this tenant binding `versionId` onto the scope would break — asked
   * before anything of the dashboard's own is recorded, so a refused Update leaves no trace.
   * Empty on a plane predating the route (deploy skew): the bind itself still refuses there.
   */
  async bindingImpact(scopeId: ScopeId, versionId: string): Promise<ExportBreak[]> {
    try {
      const r = await this.call<{ affected: ExportBreak[] }>(
        `/tenants/${this.tenantId}/scopes/${scopeId}/binding-impact?versionId=${encodeURIComponent(versionId)}`,
      );
      return r.affected;
    } catch (e) {
      // A route the plane does not have is a bare 404 with no code; an unknown scope or version
      // is a `not_found` the plane declared (#113).
      if (e instanceof ControlPlaneError && e.status === 404 && e.problemCode === undefined) return [];
      throw e;
    }
  }

  /**
   * Pin the scope to a vertical version, so the router dispatches on its
   * `deploymentRef` (orchestration.md §5.4). This is the ONE call that differs
   * between the static-binding bring-up and dynamic WfP dispatch — a scope with no
   * pinned version serves via the router's static `VERTICAL_<slug>` fallback, so
   * calling this only when a `prod` version exists keeps the dashboard identical
   * for both. Not tenant-narrowed in the wire shape beyond the pinned tenant path.
   */
  bindScopeVersion(
    scopeId: ScopeId,
    versionId: string,
    opts?: { snapshot?: boolean; acknowledge?: BindAcknowledgement },
  ): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/version`, {
      versionId,
      ...(opts?.snapshot ? { snapshot: true } : {}),
      // #1756: a version that drops an export another app in this tenant imports.
      ...(opts?.acknowledge?.exportBreak ? { acknowledge: { exportBreak: true } } : {}),
    });
  }

  /** The pinned tenant's own shared-directory row, or null before it is mirrored. */
  async getTenant(): Promise<{ id: string; slug: string; name: string } | null> {
    try {
      return await this.call(`/tenants/${this.tenantId}`);
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 404) return null;
      throw e;
    }
  }

  /** The hostnames bound to one scope (tenant-pinned) — the Domains list and
   *  the copy's preview URL. Full binding rows: the surface/canonical/status columns
   *  are exactly what the settings section renders. */
  listHostnames(scopeId: ScopeId): Promise<HostnameBindingRow[]> {
    const q = new URLSearchParams({ tenantId: this.tenantId, scopeId });
    return this.listAll<HostnameBindingRow>(`/hostnames?${q}`);
  }

  /**
   * The version a scope is bound to (`scope.verticalVersionId`). The router dispatches on it only
   * for a scope with no serving script; ask `runningVersionId` for what the scope runs. It is NOT
   * the same as the vertical's prod channel:
   * an app installed when prod was 0.0.9 stays on 0.0.9 until it is rebound, even after
   * prod moves to 0.0.12. This read is what lets the dashboard show the true running
   * version and offer an update. `null` when the scope has no pinned version (static
   * binding) or can't be read (treated as "unknown, nothing to update"). `strict`
   * propagates read failures when falling back to a different version would be misleading.
   */
  async boundVersionId(scopeId: ScopeId, options: { strict?: boolean } = {}): Promise<string | null> {
    try {
      const record = await this.call<{ verticalVersionId: string | null } | undefined>(
        `/tenants/${this.tenantId}/scopes/${scopeId}`,
      );
      return record?.verticalVersionId ?? null;
    } catch (error) {
      if (options.strict) throw error;
      return null;
    }
  }

  /**
   * Deliver per-instance config to the app's running scope (vertical-auth-detach.md
   * §2.2) — the delivery half of the Env tab, and of an install's settings made from the CLI (#4599). The control plane routes it to the
   * deployment holding the scope's DO. 501 means "this app has no live-config support";
   * the caller treats that as authored-but-not-delivered, not as a failure.
   *
   * Answers what the instance says it enforces (#4395, `ConfigureAnswer`); `[]` from an instance or
   * a control plane that predates the answer. No entries asks without delivering anything. Typed
   * `| void` so a caller's stand-in that answers nothing still fits; a caller reads nothing as `[]`.
   */
  async configureInstance(scopeId: ScopeId, entries: Array<{ key: string; value: string }>, installer?: PrincipalId, predecessor?: PrincipalId): Promise<ConfigureAnswer | void> {
    const answer = await this.post<{ enforces?: unknown } | undefined>(`/tenants/${this.tenantId}/scopes/${scopeId}/configure`, { entries, installer, predecessor });
    return { enforces: enforcesOf(answer?.enforces) };
  }

  /**
   * Remove settings from the app's running scope, so it reads each as unset: the removal half of the
   * Env tab, with the same authority as a save. Answers the keys the app confirms it removed, only of
   * those asked; an app that predates removals, or a control plane that does, confirms none.
   */
  async unconfigureInstance(scopeId: ScopeId, keys: string[]): Promise<{ removed: string[] }> {
    const answer = await this.post<{ removed?: unknown } | undefined>(`/tenants/${this.tenantId}/scopes/${scopeId}/configure`, { entries: [], remove: keys });
    return { removed: removedOf(answer?.removed, keys) };
  }

  /**
   * Every ACTIVE scope of this tenant, whatever its vertical — what the peer panel reads (#2252):
   * a peer name also reaches the tenant's pinned `<tenantSlug>/<slug>` registration, which
   * `listScopes`' exact `vertical` filter does not, and only an active scope is ever a target.
   */
  listActiveScopes(): Promise<Scope[]> {
    const q = new URLSearchParams({ tenantId: this.tenantId, status: 'active' });
    return this.listAll<Scope>(`/scopes?${q}`);
  }

  /**
   * Every LIVE scope of this tenant (provisioning, active or suspended; not archived or reaped),
   * whatever its vertical — what the peer panel resolves a target from (#3625): the app's home
   * scope among several installs is judged with its suspended installs too, as the control plane
   * judges a call, so a suspended home leaves the others ambiguous on the panel as it does there.
   */
  listLiveScopes(): Promise<Scope[]> {
    const q = new URLSearchParams({ tenantId: this.tenantId });
    for (const status of ['provisioning', 'active', 'suspended']) q.append('status', status);
    return this.listAll<Scope>(`/scopes?${q}`);
  }

  /**
   * Bind a dependent install to its master (K-63): the control plane reads the scope's running
   * version's `people.master` and binds the master install the tenant chose (`chosen`), or without
   * a choice the tenant's one install of it, writing nothing when there is none, several, or a
   * binding already held. A choice that is not a live install of the master is refused (409).
   * Tenant-pinned like the binding it writes.
   */
  bindPeopleMaster(scopeId: ScopeId, chosen?: ScopeId): Promise<PeopleMasterBinding> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/people-master`, {
      method: 'POST',
      ...(chosen ? { body: JSON.stringify({ targetScopeId: chosen }) } : {}),
    });
  }

  /**
   * Bind an install's contract uses (app-contracts §6): the control plane plans them from the scope's
   * running version and the tenant's live installs, and writes one peer binding per offering app (a
   * plugin's one, to its host), audited. `choice` names a plugin's host or an install per use, where
   * several fit. A plan refusal, a missing or invalid choice and a held binding to another install
   * are refused (409), writing nothing. Tenant-pinned like the bindings it writes.
   */
  bindContracts(scopeId: ScopeId, choice: ContractBindingChoice = {}): Promise<ContractBindingAnswer> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/contract-bindings`, {
      method: 'POST', body: JSON.stringify(choice),
    });
  }

  /**
   * #3611: the apps the version a new install of `vertical` would bind names (`calls`, `people`),
   * and the tenant's live installs of each. Reads only; 404 for an app this tenant may not read.
   */
  installPreflight(vertical: string): Promise<InstallPreflight> {
    return this.call(`/tenants/${this.tenantId}/install-preflight?${new URLSearchParams({ vertical })}`);
  }
}
