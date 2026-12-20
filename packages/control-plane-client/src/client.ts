import {
  denialQuery,
  modelBudgetAnswer,
  type ModelBudgetAnswer,
  type ModelBudgetWriteBody,
  storeReadSettingsResult,
  storeSettingsList,
  storeWriteSettingsResult,
  type StoreReadSettingsResult,
  type StoreSettingsList,
  type StoreSettingsWriteBody,
  type StoreWriteSettingsResult,
  type StudioInstallReview,
} from '@substrat-run/contracts';
import type {
  EntitlementGrant,
  EntitlementGrantInput,
  QueryScopeInput,
  ReadScopeTableInput,
  Scope,
  ScopeId,
  ScopeQueryResult,
  DenialFilter,
  DenialSummary,
  PermissionDenial,
  ScopeTable,
  ScopeTablePage,
  Tenant,
  TenantId,
} from '@substrat-run/contracts';

import { ControlPlaneError, ControlPlaneTransport } from './transport.js';
import {
  identityTenantsResponse,
  studioBuilderResponse,
  studioInstallResponse,
  studioSignInResponse,
  type IdentityTenant,
  type StudioBuilderResponse,
  type StudioInstallResponse,
  type StudioSignInResponse,
} from './identity-tenants.js';

/**
 * A typed HTTP client for the control-plane API — the vertical side of the
 * connect seam (first-flow.md slice 4).
 *
 * A vertical that runs against a *separately deployed* shared control plane uses
 * this to (a) register its tenant, entitlements, and scope on boot, and (b) gate
 * each request on the directory's authoritative lifecycle — `assertScopeActive`
 * fails closed exactly as the kernel's own `getScope` does, so a suspend in the
 * console bites the vertical's next operation even across process and deployment
 * boundaries.
 *
 * What it deliberately does NOT do: write roles or grants. Those are not on the
 * control-plane HTTP surface (api.ts §4.5 — permission writes are the human
 * checkpoint, D-22/D-29), so a connected vertical keeps its permission model
 * local and treats the shared plane as the authority for tenant/scope lifecycle
 * and entitlements only.
 *
 * `fetch` is injectable: pass a Worker service-binding's fetch, or the router's
 * own `app.fetch` for an in-process test, instead of the global.
 */
export interface ControlPlaneClientOptions {
  /** Base URL of the control-plane API, e.g. `https://cp.example.com` or `http://127.0.0.1:8788`. */
  baseUrl: string;
  /**
   * The platform actor id stamped as the audit subject on every write — sent as the
   * dev-only `x-platform-actor` header, and ONLY when no `serviceToken` is set. With a
   * token the control plane resolves the subject from the token (its fixed service
   * actor), so the header is never consulted there and is not sent (#980).
   */
  actor: string;
  /**
   * A service credential (`x-service-token`) proving the caller is an authorized
   * vertical, not just anyone with an actor id. Required when the control plane
   * has real auth — the dev-actor header alone does not authenticate there. When
   * set, it is the request's only credential: `actor` is not sent.
   */
  serviceToken?: string;
  /** Defaults to the global `fetch`. */
  fetch?: typeof globalThis.fetch;
}

// The error is raised by the transport; this is the path callers (and `errors.ts`)
// have always imported it from.
export { ControlPlaneError };

export interface ClientProvisionScopeInput {
  tenantId: TenantId;
  scopeId: ScopeId;
  slug?: string;
  kind?: string;
  name?: string;
  vertical?: string | null;
  // The full storable vocabulary; the server gates which are accepted (K-32).
  jurisdiction?: 'eu' | 'us' | 'global';
  /**
   * #3625 (K-64): this provision installs the app for the tenant. Refused (409, `conflict`) while the
   * app already has a home scope in the tenant. Absent: provisioned as before.
   */
  install?: boolean;
}

export class ControlPlaneClient extends ControlPlaneTransport {
  constructor(options: ControlPlaneClientOptions) {
    super(options);
  }

  // -- registration (idempotent, mirrors HostAdmin) --------------------------

  createTenant(input: { id: TenantId; slug: string; name: string }): Promise<Tenant> {
    return this.call('/tenants', { method: 'POST', body: JSON.stringify(input) });
  }

  grantEntitlement(
    tenantId: TenantId,
    key: string,
    plan?: EntitlementGrantInput,
  ): Promise<EntitlementGrant[]> {
    return this.call(`/tenants/${tenantId}/entitlements/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: plan === undefined ? undefined : JSON.stringify(plan),
    });
  }

  revokeEntitlement(tenantId: TenantId, key: string): Promise<EntitlementGrant[]> {
    return this.call(`/tenants/${tenantId}/entitlements/${encodeURIComponent(key)}`, { method: 'DELETE' });
  }

  provisionScope(input: ClientProvisionScopeInput): Promise<Scope> {
    return this.call('/scopes', { method: 'POST', body: JSON.stringify(input) });
  }

  /**
   * Confirm the scope exists here, moving the directory row provisioning → active.
   *
   * In this (push) direction the vertical has already built the scope locally, so
   * registering and confirming are the same moment — but they stay two calls so
   * `provisionScope` means one thing everywhere, and so the directory is never the
   * one deciding a scope is ready (K-31).
   */
  activateScope(tenantId: TenantId, scopeId: ScopeId): Promise<Scope> {
    return this.call(`/tenants/${tenantId}/scopes/${scopeId}/activate`, { method: 'POST' });
  }

  // -- reads used for gating -------------------------------------------------

  getTenant(tenantId: TenantId): Promise<Tenant | undefined> {
    return this.call(`/tenants/${tenantId}`, undefined, true);
  }

  getScopeRecord(tenantId: TenantId, scopeId: ScopeId): Promise<Scope | undefined> {
    return this.call(`/tenants/${tenantId}/scopes/${scopeId}`, undefined, true);
  }

  listEntitlements(tenantId: TenantId): Promise<EntitlementGrant[]> {
    return this.call(`/tenants/${tenantId}/entitlements`);
  }

  /**
   * The tenants a login builds for, each flagged with whether it holds the `builder`
   * entitlement — the builder studio's membership read (builder-plane.md §4). `externalId`
   * is the login's OIDC subject. Service-token gated: an unset token is refused by the
   * plane, never bypassed.
   *
   * The answer is PARSED, not asserted: a plane that renamed `entitled`, or answered an
   * `{ error }` body with a 200, would hand a cast `entitled: undefined` — falsy, so the
   * studio would lock the tenant out with the ordinary "not enabled" page and nothing
   * anywhere would say the directory had changed shape. A refused parse throws instead.
   * The message names the shape that was wrong, never the body — the body is directory
   * facts about a person's tenants.
   */
  async identityTenants(externalId: string): Promise<IdentityTenant[]> {
    const res = await this.send('/internal/builder/identity-tenants', {
      method: 'POST',
      body: JSON.stringify({ externalId }),
    });
    const parsed = identityTenantsResponse.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ControlPlaneError(
        res.status,
        `identity-tenants returned an unexpected shape: ${parsed.error.message}`,
      );
    }
    return parsed.data.tenants;
  }

  /**
   * The studio's sign-in for one scope at the issuer that scope signs in at (D-94): the issuer, the
   * client the platform registered there for the studio (one per tenant), and a NEW secret for it,
   * which ends the one before it. Service-token gated, and answered only where the plane's setting
   * names the studio. Parsed for the same reason `identityTenants` is; a refusal is a
   * `ControlPlaneError`.
   */
  async studioSignIn(tenantId: TenantId, scopeId: ScopeId): Promise<StudioSignInResponse> {
    const res = await this.send('/internal/builder/studio-sign-in', {
      method: 'POST',
      body: JSON.stringify({ tenantId, scopeId }),
    });
    const parsed = studioSignInResponse.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ControlPlaneError(res.status, `studio-sign-in returned an unexpected shape: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  /**
   * Whether a login may build in the studio for one scope (D-94): the answer of the app holding the
   * scope to `@substrat/studio.builder@1`. The login is the one the issuer the scope signs in at
   * proved; the plane refuses any other issuer. Service-token gated, and answered only where the
   * plane's setting names the studio. Not kept here: the studio keeps it at most 300 seconds.
   */
  async studioBuilder(
    tenantId: TenantId,
    login: { scopeId: ScopeId; issuer: string; sub: string; verifiedEmail: string | null },
  ): Promise<StudioBuilderResponse> {
    const res = await this.send('/internal/builder/studio-builder', {
      method: 'POST',
      body: JSON.stringify({ tenantId, ...login }),
    });
    const parsed = studioBuilderResponse.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ControlPlaneError(res.status, `studio-builder returned an unexpected shape: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  /**
   * Install a plugin a login built for a scope, confirmed by that login (D-94). Without `review`, or
   * with one that no longer holds, the answer is the review to confirm and
   * nothing was made. The plane asks the app again on every call, so an answer the studio kept lets
   * nobody install. Service-token gated, and answered only where the plane's setting names the studio.
   */
  async studioInstall(
    tenantId: TenantId,
    request: { scopeId: ScopeId; issuer: string; sub: string; verifiedEmail: string | null; vertical: string; versionId: string; review?: StudioInstallReview },
  ): Promise<StudioInstallResponse> {
    const res = await this.send('/internal/builder/studio-install', {
      method: 'POST',
      body: JSON.stringify({ tenantId, ...request }),
    });
    const parsed = studioInstallResponse.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ControlPlaneError(res.status, `studio-install returned an unexpected shape: ${parsed.error.message}`);
    }
    return parsed.data;
  }

  // -- read-only scope-DB introspection (§5.4 admin-query RPC) ----------------

  /** Every table in the scope's own database, with row counts (Data view). */
  listScopeTables(tenantId: TenantId, scopeId: ScopeId): Promise<ScopeTable[]> {
    return this.call(`/tenants/${tenantId}/scopes/${scopeId}/tables`);
  }

  /** A bounded page of one table of the scope's database. */
  readScopeTable(
    tenantId: TenantId,
    scopeId: ScopeId,
    input: ReadScopeTableInput,
  ): Promise<ScopeTablePage> {
    const q = new URLSearchParams({ limit: String(input.limit), offset: String(input.offset) });
    return this.call(
      `/tenants/${tenantId}/scopes/${scopeId}/tables/${encodeURIComponent(input.table)}?${q}`,
    );
  }

  /** One read-only SQL statement against the scope's database — the console (#219). */
  queryScope(
    tenantId: TenantId,
    scopeId: ScopeId,
    input: QueryScopeInput,
  ): Promise<ScopeQueryResult> {
    return this.call(`/tenants/${tenantId}/scopes/${scopeId}/query`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  // -- a scope store's settings (D-100) ----------------------------------------

  /**
   * Every settings namespace one store of a scope takes (those the release its driver runs takes),
   * each with its document, revision and the driver's `status`, in one call: what a settings page
   * shows of a store. `[]` when the release takes none. The binding is one the version the scope
   * runs declares, or the plane refuses (404).
   */
  async listStoreSettings(tenantId: TenantId, scopeId: ScopeId, binding: string): Promise<StoreSettingsList> {
    return this.parsed(storeSettingsList, this.storeSettingsPath(tenantId, scopeId, binding));
  }

  /**
   * One namespace's document, its revision (both `null` when the store holds none) and the driver's
   * `status`. A namespace the store's release does not take is refused (404, `storeCode`
   * `settings_unknown`) before the plane sends anything.
   */
  async readStoreSettings(tenantId: TenantId, scopeId: ScopeId, binding: string, namespace: string): Promise<StoreReadSettingsResult> {
    return this.parsed(storeReadSettingsResult, this.storeSettingsPath(tenantId, scopeId, binding, namespace));
  }

  /**
   * Write one namespace's document, `null` to remove it, as a compare-and-set on `ifRevision`, the
   * revision read (`null` for a first write). A write of the stored bytes answers `changed: false`,
   * so a write whose answer was lost can be sent again. A refusal is a `ControlPlaneError` whose
   * problem document carries the store's `storeCode`: 409 `settings_conflict` with the
   * `revision` stored now (read again), 422 `settings_refused` with the driver's sentence, 410
   * `store_fenced`, and 422 for any other refusal of the driver's. A document the platform's own
   * rules refuse is 422 before anything is sent.
   */
  async writeStoreSettings(
    tenantId: TenantId,
    scopeId: ScopeId,
    binding: string,
    namespace: string,
    write: StoreSettingsWriteBody,
  ): Promise<StoreWriteSettingsResult> {
    return this.parsed(storeWriteSettingsResult, this.storeSettingsPath(tenantId, scopeId, binding, namespace), {
      method: 'PUT',
      body: JSON.stringify(write),
    });
  }

  private storeSettingsPath(tenantId: TenantId, scopeId: ScopeId, binding: string, namespace?: string): string {
    const base = `/tenants/${tenantId}/scopes/${scopeId}/stores/${encodeURIComponent(binding)}/settings`;
    return namespace === undefined ? base : `${base}/${encodeURIComponent(namespace)}`;
  }

  // -- an app's daily model budget (D-101) --------------------------------------

  /**
   * An app's daily budget for embeddings through the platform's model gate, in UTF-8 bytes: the
   * figure in force (`null` while the default holds), the standing figure, a raise with its end, and
   * `default`, the deployment's default figure. An app the tenant does not run is refused (404).
   */
  async modelBudget(tenantId: TenantId, app: string): Promise<ModelBudgetAnswer> {
    return this.parsed(modelBudgetAnswer, this.modelBudgetPath(tenantId, app));
  }

  /**
   * Change an app's daily budget; answers the budget after. `{ bytesPerDay, until }` raises it until
   * `until`, at most 7 days ahead, replacing any raise before it (a past or too distant `until` is 422
   * with the reason as its sentence); `{ bytesPerDay: null }` ends the raise now. `until: null` sets the
   * standing figure and `{ bytesPerDay: null, until: null }` clears it, which only staff may (403 for a
   * tenant credential).
   */
  async setModelBudget(tenantId: TenantId, app: string, write: ModelBudgetWriteBody): Promise<ModelBudgetAnswer> {
    return this.parsed(modelBudgetAnswer, this.modelBudgetPath(tenantId, app), { method: 'PUT', body: JSON.stringify(write) });
  }

  private modelBudgetPath(tenantId: TenantId, app: string): string {
    return `/tenants/${tenantId}/apps/${encodeURIComponent(app)}/model-budget`;
  }

  /** A JSON answer held to `schema`: one of another shape is a `ControlPlaneError` flagged `malformed`, naming the path, never the body. */
  private async parsed<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false; error: { message: string } } }, path: string, init?: RequestInit): Promise<T> {
    const res = await this.send(path, init);
    const answer = schema.safeParse(await res.json().catch(() => null));
    if (!answer.success) {
      throw new ControlPlaneError(res.status, `${path} returned an unexpected shape: ${answer.error.message}`, undefined, { url: this.urlFor(path), malformed: true });
    }
    return answer.data;
  }

  // -- the denial log (K-35, #867) --------------------------------------------

  /**
   * The scope's recorded permission refusals, bucketed per (actor, permission) with the
   * window's own facts beside them — the view to open first, because the raw log's
   * volume is attacker-influenceable and a prober can flood a newest-first page.
   */
  summarizeDenials(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: DenialFilter,
  ): Promise<DenialSummary> {
    return this.call(`/tenants/${tenantId}/scopes/${scopeId}/denials/summary${denialQuery(filter)}`);
  }

  /** The raw rows behind a bucket, newest first. */
  listDenials(
    tenantId: TenantId,
    scopeId: ScopeId,
    filter?: DenialFilter,
  ): Promise<PermissionDenial[]> {
    return this.call(`/tenants/${tenantId}/scopes/${scopeId}/denials${denialQuery(filter)}`);
  }

  /**
   * The gate. Throws unless the tenant is active AND the scope exists and is
   * active — the same fail-closed logic the kernel's `validateScopeAccess`
   * applies locally, so a tenant-level cascade suspend bites too, not just a
   * per-scope one. Call it before handing a request to the local scope host.
   */
  async assertScopeActive(tenantId: TenantId, scopeId: ScopeId): Promise<void> {
    const [tenant, scope] = await Promise.all([
      this.getTenant(tenantId),
      this.getScopeRecord(tenantId, scopeId),
    ]);
    if (!tenant) throw new ControlPlaneError(403, `unknown tenant: ${tenantId}`);
    if (tenant.status !== 'active') {
      throw new ControlPlaneError(403, `tenant not active (status: ${tenant.status}): ${tenantId}`);
    }
    // `not_found` (#113): what a vertical answers for it, which until now its sentence decided.
    if (!scope) {
      throw new ControlPlaneError(403, `unknown scope for tenant: (${tenantId}, ${scopeId})`, undefined, {
        code: 'not_found',
      });
    }
    if (scope.status !== 'active') {
      throw new ControlPlaneError(403, `scope not active (status: ${scope.status}): ${scopeId}`);
    }
  }
}
