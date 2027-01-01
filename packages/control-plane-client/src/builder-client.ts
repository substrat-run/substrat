import { dumpFromJson, jsonDump } from '@substrat-run/contracts';
import type { AppInstallAnswer, AppInstallRequest, AppUpdateAnswer, AppUpdateRequest, ConnectionShares, EntitlementGrant, EntitlementGrantInput, NotBillableInput, NotBillableReading, OpsFailureEntry, Page, RoleSeatTakeBack, RoleSeatTakeBackInput, RoleSeats, VerticalChanges } from '@substrat-run/contracts';

import type {
  ConnectionScopeBindingInput,
  ConnectionScopeBinding,
  AdoptServingResult,
  AdoptVerticalResult,
  BindHostnameBody,
  BindScopeVersionBody,
  BoundScopeVersion,
  ChannelRow,
  ExportBreakAck,
  ExportBreaks,
  HostnameRow,
  ListingRecord,
  PromoteAcknowledge,
  PromoteResult,
  PromotionImpact,
  ProvisionScopeResult,
  PulledDump,
  RebindScopeBody,
  RebindVerticalResult,
  RebindReview,
  RestoreBody,
  ScopeHealthRecord,
  ScopeMigrationStatus,
  ScopeRecord,
  ScopeRow,
  StoreDriverReleaseView,
  StoreDriverApprovalBody,
  StoreDriverApprovalResultView,
  StoreDriverRevokeResultView,
  StoreDriverRolloutResultView,
  StoreDriverView,
  StoreDriverRebuildPassView,
  StoreDriverRebuildView,
  VersionRow,
  VersionMigrations,
  ModelAccess,
  Whoami,
} from './builder-types.js';
import { TENANT_HEADER } from './headers.js';
import { ControlPlaneTransport } from './transport.js';

/** One page of a list route: how many, and where after. */
export interface PageRequest {
  limit?: number;
  cursor?: string | null;
}

/** The page size a walk to the END asks for — the routes' ceiling, to keep the walk short. */
export const WALK_PAGE_LIMIT = 200;

/**
 * Walk a paged list to the end. Every GET list route answers `{ entries, nextCursor }`, and
 * a builder tool's reads are complete-list semantics (the max semver, installs joined to
 * hostnames), so it follows the cursor at the ceiling page size until it runs out.
 */
export async function walkPages<T>(
  fetchPage: (page: { limit: number; cursor: string | null }) => Promise<Page<T>>,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await fetchPage({ limit: WALK_PAGE_LIMIT, cursor });
    out.push(...page.entries);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return out;
}

const seg = encodeURIComponent;

/** `?a=b&limit=…&cursor=…` — the leading params first, then the page, in the order the CLI always sent them. */
function queryOf(lead: Record<string, string>, page: PageRequest | undefined): string {
  const parts = Object.entries(lead).map(([k, v]) => `${k}=${seg(v)}`);
  if (page?.limit !== undefined) parts.push(`limit=${page.limit}`);
  if (page?.cursor) parts.push(`cursor=${seg(page.cursor)}`);
  return parts.length > 0 ? `?${parts.join('&')}` : '';
}

const JSON_TYPE = { 'content-type': 'application/json' } as const;

/**
 * The control-plane routes a builder's tooling calls — the CLI's whole surface (#971): who
 * am I, a vertical's versions and channels, promote, hostnames, and the scope tools.
 *
 * It extends the transport and adds nothing to how a request is made. A write names its
 * `content-type` itself, so the same method sends the same request whether the client was
 * built to send the JSON type on everything (as the hostname and preview commands always
 * have) or on nothing (as a bare read always has). A refusal is a `ControlPlaneError`
 * carrying the raw body, which is how a caller that renders its own messages — the CLI —
 * keeps them; a 2xx that is not JSON is a `malformed` one.
 *
 * Responses are typed, not parsed (`builder-types.ts`).
 */
export class ControlPlaneBuilderClient extends ControlPlaneTransport {
  private write(method: string, body?: unknown): RequestInit {
    return {
      method,
      headers: { ...JSON_TYPE },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    };
  }

  /** Staff/service-only on the server; no permission is granted by this call. */
  bindConnectionScope(tenantId: string, connectionId: string, scopeId: string, input: ConnectionScopeBindingInput): Promise<ConnectionScopeBinding> {
    return this.read(`/tenants/${seg(tenantId)}/connections/${seg(connectionId)}/bindings/${seg(scopeId)}`, this.write('PUT', input));
  }

  /** Take one scope off the connection: its landing key there and its binding. The connection and its other bindings stay. */
  removeConnectionBinding(tenantId: string, connectionId: string, scopeId: string): Promise<{ connectionId: string; scopeId: string; unbound: true; auditWarning?: string }> {
    return this.read(`/tenants/${seg(tenantId)}/connections/${seg(connectionId)}/bindings/${seg(scopeId)}`, this.write('DELETE'));
  }

  /** #4823: the scopes one of the tenant's connections is shared with. */
  listConnectionShares(tenantId: string, connectionId: string): Promise<ConnectionShares> {
    return this.read(`/tenants/${seg(tenantId)}/connections/${seg(connectionId)}/shares`);
  }

  /** #4823: let one scope bind the tenant's connection. `sharedBy` must be the person who connected it. */
  shareConnectionScope(tenantId: string, connectionId: string, scopeId: string, sharedBy: string): Promise<ConnectionShares> {
    return this.read(`/tenants/${seg(tenantId)}/connections/${seg(connectionId)}/shares/${seg(scopeId)}`, this.write('PUT', { sharedBy }));
  }

  /** #4823: end one scope's use of the tenant's connection: off the list, its landing key and binding taken back. */
  unshareConnectionScope(tenantId: string, connectionId: string, scopeId: string, unsharedBy?: string): Promise<ConnectionShares & { unbound: boolean }> {
    const query = unsharedBy ? `?unsharedBy=${encodeURIComponent(unsharedBy)}` : '';
    return this.read(`/tenants/${seg(tenantId)}/connections/${seg(connectionId)}/shares/${seg(scopeId)}${query}`, this.write('DELETE'));
  }

  listConnectionBindings(tenantId: string, connectionId: string): Promise<ConnectionScopeBinding[]> {
    return this.read(`/tenants/${seg(tenantId)}/connections/${seg(connectionId)}/bindings`);
  }

  // -- identity ---------------------------------------------------------------

  whoami(): Promise<Whoami> {
    return this.read('/auth/whoami');
  }

  /** The `substrat login` code→token exchange. Unauthenticated: the code is the credential. */
  exchangeLoginCode(code: string, verifier: string): Promise<{ token?: string }> {
    return this.read('/auth/cli/token', this.write('POST', { code, verifier }));
  }

  /**
   * Short-lived model access for the selected workspace (#3420): the plane checks the session's
   * membership before it issues anything. A browser session only; a service token is refused.
   */
  issueModelAccess(): Promise<ModelAccess> {
    return this.read('/model-access', this.write('POST', {}));
  }

  // -- the registry -----------------------------------------------------------

  listVerticals(page?: PageRequest): Promise<Page<{ slug: string }>> {
    return this.read(`/verticals${queryOf({}, page)}`);
  }

  listVersions(slug: string, page?: PageRequest): Promise<Page<VersionRow>> {
    return this.read(`/verticals/${seg(slug)}/versions${queryOf({}, page)}`);
  }

  /**
   * The scope-store registry a push of `vertical` (a bare slug) is judged by (#2813): every
   * registration, its `verticals` reduced to `[vertical]` or `[]`. `tenant` is the workspace the
   * push is pinned to, so the plane forms the registry id as the deploy does. Unparsed: the caller
   * holds the schema (`storeDriverRegistration`).
   */
  storeDriversFor(vertical: string, tenant?: string): Promise<{ drivers: unknown[] }> {
    return this.read(`/store-drivers${queryOf({ vertical }, undefined)}`, tenant ? { headers: { [TENANT_HEADER]: tenant } } : undefined);
  }

  listChannels(slug: string, page?: PageRequest): Promise<Page<ChannelRow>> {
    return this.read(`/verticals/${seg(slug)}/channels${queryOf({}, page)}`);
  }

  /** The permission registry a version carries (`null`: it kept none). */
  getVersionRegistry<R>(slug: string, versionId: string): Promise<{ registry: R | null }> {
    return this.read(`/verticals/${seg(slug)}/versions/${seg(versionId)}/registry`);
  }

  /**
   * The migrations a version adds over `base`, as the control plane diffs them, and the binding a
   * promote's acknowledgement of them carries (#2333; absent from a control plane before it). Over a
   * base it also answers the Durable Object classes that changed and the acknowledgements the
   * promote will ask for.
   */
  getVersionMigrations<M>(
    slug: string,
    versionId: string,
    base: string | null,
  ): Promise<VersionMigrations<M>> {
    return this.read(`/verticals/${seg(slug)}/versions/${seg(versionId)}/migrations${base === null ? '' : `?base=${seg(base)}`}`);
  }

  /**
   * Which installed apps promoting `versionId` would break (#1705 PR 3), read BEFORE promoting:
   * the caller's own tenant's apps by name, any other tenant's only as a count. The same listing
   * a refused promote carries, so `substrat promote --review-only` can show the whole review. Also
   * names the workspaces a renamed entitlement would strand. `roles` also asks which scopes refuse the
   * version's roles (#3721), which can read every scope the promote would move.
   */
  promotionImpact(slug: string, channel: string, versionId: string, ask: { roles?: boolean } = {}): Promise<PromotionImpact> {
    return this.read(`/verticals/${seg(slug)}/channels/${seg(channel)}/promote-impact?versionId=${seg(versionId)}${ask.roles ? '&roles=1' : ''}`);
  }

  /**
   * The caller's own ops failures for one vertical (#559 step 5), newest first: why a deploy,
   * preview or provision of it failed. The control plane forces the tenant filter.
   */
  listOpsFailures(vertical: string, page?: PageRequest): Promise<Page<OpsFailureEntry>> {
    return this.read(`/ops-failures${queryOf({ vertical }, page)}`);
  }

  /**
   * The vertical's open changes, whichever provider holds them: its GitHub pull requests or its
   * hosted `builder/<id>` chat branches, each with its checks and its preview. `provider: null`
   * with a `reason` when no repository can be read.
   */
  listChanges(slug: string): Promise<VerticalChanges> {
    return this.read(`/verticals/${seg(slug)}/changes`);
  }

  /**
   * `earlierMajorEndsAt` (K-65): on the promote that releases a listed app's new major, the date
   * the major it supersedes stops being served, at least 90 days on. The control plane refuses it
   * on any other promote.
   *
   * `earlierMajor` (K-65, #3539): release the version into that earlier major of a listed app, on
   * the script it is served from, instead of moving prod. The version's label must be in it.
   */
  promoteChannel(
    slug: string,
    channel: string,
    versionId: string,
    acknowledge?: PromoteAcknowledge,
    opts?: { earlierMajorEndsAt?: string; earlierMajor?: number },
  ): Promise<PromoteResult> {
    const path = `/verticals/${seg(slug)}/channels/${seg(channel)}/promote`;
    return this.read(path, this.write('POST', {
      versionId,
      ...(acknowledge ? { acknowledge } : {}),
      ...(opts?.earlierMajorEndsAt ? { earlierMajorEndsAt: opts.earlierMajorEndsAt } : {}),
      ...(opts?.earlierMajor !== undefined ? { earlierMajor: opts.earlierMajor } : {}),
    }));
  }

  setListing(slug: string, listed: boolean): Promise<ListingRecord> {
    const path = `/verticals/${seg(slug)}/listing`;
    return this.read(path, this.write('POST', { listed }));
  }

  /** A builder asks for listing; a staff operator reviews it. */
  requestPublish(slug: string): Promise<void> {
    const path = `/verticals/${seg(slug)}/publish-request`;
    return this.send(path, { method: 'POST', headers: { ...JSON_TYPE }, body: '{}' }).then(() => undefined);
  }

  adoptVerticalServing(slug: string, body: ExportBreakAck): Promise<AdoptVerticalResult | null> {
    const path = `/verticals/${seg(slug)}/adopt-serving`;
    // Lenient on purpose: a 2xx whose body is not JSON reads as "nothing reported", which is
    // what the command prints for it.
    return this.send(path, this.write('POST', body)).then((res) => res.json().catch(() => null));
  }

  // -- the directory ----------------------------------------------------------

  listScopes(tenantId: string, page?: PageRequest): Promise<Page<ScopeRow>> {
    return this.read(`/scopes${queryOf({ tenantId }, page)}`);
  }

  listHostnames(tenantId: string, page?: PageRequest): Promise<Page<HostnameRow>> {
    return this.read(`/hostnames${queryOf({ tenantId }, page)}`);
  }

  bindHostname(body: BindHostnameBody): Promise<HostnameRow> {
    return this.read('/hostnames', this.write('POST', body));
  }

  verifyHostname(hostname: string): Promise<HostnameRow> {
    const path = `/hostnames/${seg(hostname)}/verify`;
    return this.read(path, this.write('POST'));
  }

  /** Unbind one hostname. Reads the answer like every other call here: an empty body is not JSON. */
  unbindHostname(hostname: string): Promise<unknown> {
    return this.read(`/hostnames/${seg(hostname)}`, this.write('DELETE'));
  }

  // -- a tenant's entitlements (§4.3) -----------------------------------------
  // Each write answers the tenant's resulting list. The key is one path segment, so a legacy
  // `t-…/name` key travels as `t-…%2Fname` (#691).

  listEntitlements(tenantId: string): Promise<EntitlementGrant[]> {
    return this.read(`/tenants/${seg(tenantId)}/entitlements`);
  }

  grantEntitlement(tenantId: string, key: string, plan?: EntitlementGrantInput): Promise<EntitlementGrant[]> {
    return this.read(`/tenants/${seg(tenantId)}/entitlements/${seg(key)}`, this.write('PUT', plan));
  }

  /** Staff-only on the server: a tenant credential is refused (`TENANT_ROUTES` carries GET and PUT). */
  revokeEntitlement(tenantId: string, key: string): Promise<EntitlementGrant[]> {
    return this.read(`/tenants/${seg(tenantId)}/entitlements/${seg(key)}`, this.write('DELETE'));
  }

  // -- staff's mark that a team is not billed (D-88 amendment, proposed) ------
  // Staff-only on the server, on neither allowlist. A reason is required; ending a mark keeps the
  // month it ended in unbilled.

  readNotBillable(tenantId: string): Promise<NotBillableReading> {
    return this.read(`/tenants/${seg(tenantId)}/billing/not-billable`);
  }

  markNotBillable(tenantId: string, input: NotBillableInput): Promise<NotBillableReading> {
    return this.read(`/tenants/${seg(tenantId)}/billing/not-billable`, this.write('PUT', input));
  }

  endNotBillable(tenantId: string): Promise<NotBillableReading> {
    return this.read(`/tenants/${seg(tenantId)}/billing/not-billable`, this.write('DELETE'));
  }

  // -- one scope --------------------------------------------------------------

  private scopePath(tenantId: string, scopeId: string): string {
    return `/tenants/${seg(tenantId)}/scopes/${seg(scopeId)}`;
  }

  getScope(tenantId: string, scopeId: string): Promise<ScopeRecord> {
    return this.read(this.scopePath(tenantId, scopeId));
  }

  /** Reaches into the vertical's own deployment, so it can fail while the record answers. */
  getScopeHealth(tenantId: string, scopeId: string): Promise<ScopeHealthRecord> {
    return this.read(`${this.scopePath(tenantId, scopeId)}/health`);
  }

  /** Asks the app too, within a short deadline; an app that cannot say is `known: false`. */
  getScopeMigrationStatus(tenantId: string, scopeId: string): Promise<ScopeMigrationStatus> {
    return this.read(`${this.scopePath(tenantId, scopeId)}/migration-status`);
  }

  /** #3721: who holds which scope role, with each role's stored holder. Staff only; asks the app. */
  listRoleSeats(tenantId: string, scopeId: string): Promise<RoleSeats> {
    return this.read(`${this.scopePath(tenantId, scopeId)}/role-seats`);
  }

  /**
   * #3721: take back ONE named scope seat, audited. Staff only. The answer carries the roles the
   * principal still holds there and the `operationId` its admin rows are paired by.
   */
  takeBackRoleSeat(tenantId: string, scopeId: string, seat: RoleSeatTakeBackInput): Promise<RoleSeatTakeBack & { operationId: string; auditWarning?: string }> {
    return this.read(`${this.scopePath(tenantId, scopeId)}/role-seats/take-back`, this.write('POST', seat));
  }

  async exportScope(tenantId: string, scopeId: string, full: boolean): Promise<PulledDump> {
    return dumpFromJson(await this.read<PulledDump>(`${this.scopePath(tenantId, scopeId)}/export${full ? '?full=true' : ''}`));
  }

  /** The restore's answer carries nothing the caller reads — only that it landed. */
  restoreScope(tenantId: string, scopeId: string, body: RestoreBody): Promise<void> {
    const path = `${this.scopePath(tenantId, scopeId)}/restore`;
    return this.send(path, this.write('POST', jsonDump(body))).then(() => undefined);
  }

  adoptServing(tenantId: string, scopeId: string, body: ExportBreakAck): Promise<AdoptServingResult> {
    const path = `${this.scopePath(tenantId, scopeId)}/adopt-serving`;
    return this.read(path, this.write('POST', body));
  }

  provisionScope(tenantId: string, scopeId: string): Promise<ProvisionScopeResult> {
    const path = `${this.scopePath(tenantId, scopeId)}/provision`;
    return this.read(path, this.write('POST'));
  }

  bindScopeVersion(tenantId: string, scopeId: string, body: BindScopeVersionBody): Promise<BoundScopeVersion> {
    const path = `${this.scopePath(tenantId, scopeId)}/version`;
    return this.read(path, this.write('POST', body));
  }

  /** #4599: install an app the workspace owns, as the signed-in person. Refused, before anything is made, for a choice it was not given. */
  installApp(tenantId: string, body: AppInstallRequest): Promise<AppInstallAnswer> {
    return this.read(`/tenants/${encodeURIComponent(tenantId)}/installs`, this.write('POST', body));
  }

  /** #4599: move an install to its app's current prod version. Refused with the export-break listing when it needs an acknowledgement. */
  updateInstall(tenantId: string, scopeId: string, body: AppUpdateRequest): Promise<AppUpdateAnswer> {
    return this.read(`/tenants/${encodeURIComponent(tenantId)}/installs/${encodeURIComponent(scopeId)}/update`, this.write('POST', body));
  }

  rebindScopeVertical(tenantId: string, scopeId: string, body: RebindScopeBody): Promise<RebindVerticalResult> {
    const path = `${this.scopePath(tenantId, scopeId)}/rebind-vertical`;
    return this.read(path, this.write('POST', body));
  }

  /** #2347: the review a rebind onto `vertical` would ask to be acknowledged, with its binding. */
  getRebindReview<M>(tenantId: string, scopeId: string, vertical: string): Promise<RebindReview<M>> {
    return this.read(`${this.scopePath(tenantId, scopeId)}/rebind-review?vertical=${seg(vertical)}`);
  }

  // -- store driver releases (D-63, #2300). Staff only, and every write by a person's sign-in: the
  // service token is refused. On this client beside `setListing`, the other staff-only write.

  /** A driver's pins, its current good release and every rollout. */
  getStoreDriver(driver: string): Promise<StoreDriverView> {
    return this.read(`/store-drivers/${seg(driver)}`);
  }

  /** Store a release bundle (`storeDriverReleaseUpload`); the control plane names it by its sha256. */
  uploadStoreDriverRelease(driver: string, body: unknown): Promise<{ release: StoreDriverReleaseView; pinned: boolean; approved?: boolean }> {
    return this.read(`/store-drivers/${seg(driver)}/releases`, this.write('PUT', body));
  }

  /** Approve already uploaded bytes in a separate, person-only write. */
  approveStoreDriverRelease(driver: string, sha256: string, body: StoreDriverApprovalBody): Promise<StoreDriverApprovalResultView> {
    return this.read(`/store-drivers/${seg(driver)}/releases/${seg(sha256)}/approvals`, this.write('POST', body));
  }

  /** Revoke a live approval; post again when a guarded walk returns incomplete. */
  revokeStoreDriverRelease(driver: string, sha256: string, body: { reason: string; emergency?: boolean }): Promise<StoreDriverRevokeResultView> {
    return this.read(`/store-drivers/${seg(driver)}/releases/${seg(sha256)}/revoke`, this.write('POST', body));
  }

  /** Roll a stored, approved release out: canary first, then every vertical. Post again to resume. */
  rollOutStoreDriver(driver: string, sha256: string): Promise<StoreDriverRolloutResultView> {
    return this.read(`/store-drivers/${seg(driver)}/rollouts`, this.write('POST', { sha256 }));
  }

  /** Return the driver to the immediately previous good release. */
  rollBackStoreDriver(driver: string): Promise<StoreDriverRolloutResultView> {
    return this.read(`/store-drivers/${seg(driver)}/rollback`, this.write('POST'));
  }

  /**
   * Run one pass of the platform's rebuild of every script of the driver now (#2309), rather than
   * waiting for the scheduled pass: after a key is revoked. Post again while it answers `paused`.
   * `deployFinished`: the caller attests that no control-plane deploy is rolling out.
   */
  rebuildStoreDriver(
    driver: string,
    options: { deployFinished?: boolean } = {},
  ): Promise<{ pass: StoreDriverRebuildPassView; rebuild: StoreDriverRebuildView }> {
    return this.read(`/store-drivers/${seg(driver)}/rebuild`, this.write('POST', options.deployFinished ? { deployFinished: true } : undefined));
  }
}
