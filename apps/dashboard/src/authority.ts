import type {
  AdminLogEntry,
  LakeEventsInput,
  LakeEventsPage,
  TraceView,
  ConnectLink,
  ConnectLinkConsume,
  Connection,
  ConnectionActivity,
  ConnectionActivitySource,
  ConnectionCertificate,
  ConnectionCredential,
  ConnectionGrantRecord,
  ConnectionProbe,
  ConnectionSendTest,
  ConnectionSendTestResult,
  ConnectionSenders,
  ConnectionUnbindResult,
  DeployAssets,
  DeployManifest,
  DeclaredOperationOutput,
  DeclaredEventSurface,
  EmittedModel,
  IdentityLink,
  ListPage,
  OpsFailureEntry,
  SweepRunEntry,
  Page,
  HistoryEntry,
  EventFacetResult,
  CauseChain,
  DenialFilter,
  DenialSummary,
  EffectsTree,
  EntitlementGrant,
  InvocationEvents,
  DeadLetter,
  BrokerDeadLetterActionAnswer,
  BrokerQueueMoveAnswer,
  BrokerResumeTarget,
  BrokerSendNowTarget,
  BrokerDeadLetterTarget,
  BrokerDeadLettersPage,
  BrokerDeadLettersQuery,
  BrokerQueuePage,
  BrokerQueueQuery,
  LifecycleFlowInput,
  LifecycleFlowResult,
  OperationSeriesInput,
  OperationSeriesResult,
  PermissionDenial,
  MigrationDiff,
  PermissionRegistry,
  PromotionAcknowledgement,
  PromotionReviewBinding,
  PlatformRequestEntry,
  PreviewAuth,
  PrincipalId,
  PeerGrantsStatusEntry,
  PeerBinding,
  PeopleMasterBinding,
  EdgeHealthReport,
  FindingEntry,
  FindingKind,
  FindingRuleEntry,
  FindingRuleInput,
  FindingStatus,
  FindingStatusInput,
  ImportCursorMove,
  ImportCursorMoved,
  PeerSwitchResult,
  Scope,
  ScopeDump,
  ScopeDumpTable,
  ScopeStoreDump,
  ScopeId,
  ScopeQueryResult,
  ScopeTable,
  ScopeTablePage,
  TenantId,
  VersionOrigin,
  OwnerSeat,
  OwnerClaimLink,
  MemberInviteLink,
  AuditedAnswer,
  MemberRemoval,
  ScopeMembers,
} from '@substrat-run/contracts';
import { logsIncompleteOf, type ContractBindingAnswer, type ContractBindingChoice, type InstallPreflight } from '@substrat-run/control-plane-api';
import type { DeclaredSchedule } from './flow-graph.js';

/** #3221: the tenant connection an install lands through, as the control plane answers it. */
export interface ConnectionChoice {
  provider: string;
  scopeId: string;
  chosen: string | null;
  bound: string[];
}
import type { MeteredUsageOut } from './routes.js';
import { readPromotionReview, type ExportBreaks, type PromotionReview } from './promotion-review.js';
import type { ProjectRepositoryStatus, RepositoryAssociation, RepositoryAssociationResult, VerticalTraceSampling, VerticalTraceSamplingReading, MailInAddress, MailInAddressAct, MailInStanding, ModelBudgetAnswer, StoreReadSettingsResult, StoreSettingsList, StoreSettingsWriteBody, StoreWriteSettingsResult, SubjectAccessBody, SubjectAccessReceipt } from '@substrat-run/contracts';
import { FINDINGS_LIMIT_DEFAULT, LIST_PAGE_MAX, appEnvironmentView, type AppEnvironmentView, denialQuery, manifestDelegation, substratError, type BindAcknowledgement, type ExportBreak, type ManifestDelegation, type VerticalConnectorDeclaration } from '@substrat-run/contracts';
import { z } from 'zod';
import type { InstallReleaseNotice } from '@substrat-run/kernel';
import {
  ControlPlaneError,
  ControlPlaneTransport,
  SERVICE_TOKEN_HEADER,
  TENANT_HEADER,
  type RebindReview as ClientRebindReview,
} from '@substrat-run/control-plane-client';

// One class, owned by the package that throws it from its own client (#971).
export { ControlPlaneError };

/** A plane problem body (text) as an object, or an empty one. */
function problemOf(body: string | undefined): { reason?: unknown; backups?: unknown } {
  try {
    return (JSON.parse(body ?? 'null') as { reason?: unknown; backups?: unknown } | null) ?? {};
  } catch {
    return {};
  }
}

/**
 * What a settings refusal's problem body carries beside its sentence (D-100): the store's own
 * `storeCode`, and, on a conflict, the `revision` stored now (`null` when none is).
 */
export function storeSettingsExtensionsOf(body: string | undefined): { storeCode?: string; revision?: string | null } {
  const { storeCode, revision } = problemOf(body) as { storeCode?: unknown; revision?: unknown };
  return {
    ...(typeof storeCode === 'string' ? { storeCode } : {}),
    ...(typeof revision === 'string' || revision === null ? { revision } : {}),
  };
}

/** The `reason` slug in a plane problem body (text), when it carries one. */
export function problemReasonOf(body: string | undefined): string | undefined {
  const { reason } = problemOf(body);
  return typeof reason === 'string' ? reason : undefined;
}

/** A refused wipe that an earlier try began, whose refusal names the backup that try stored. */
function namesEarlierBackup(e: ControlPlaneError): boolean {
  const { reason, backups } = problemOf(e.body);
  return e.status === 409 && reason === 'reap_started' && Array.isArray(backups) && backups.length > 0;
}

/** Why the plane refused to wipe an app that is already offline, by the `reason` its reap names. */
const WIPE_REFUSALS: ReadonlyMap<string | undefined, string> = new Map([
  ['backup_empty', 'The backup made before the delete came out empty, so the data was kept: it may still be in an earlier version of the app.'],
  ['kept_copy', 'An earlier version of the app holds data that the backup does not include, so the data was kept.'],
  ['backup_failed', 'No backup could be made before the delete, so the data was kept.'],
  ['reap_started', 'An earlier delete stopped partway, and no complete backup of the data is stored, so what is left was kept.'],
]);

/** A refused or failed wipe of an offline app as its team reads it: why the data is kept, and what to do. The plane's own sentence speaks to staff, so it is never passed on. */
export const wipeRefusal = (e: ControlPlaneError, scopeId: string): string => {
  const reason = problemReasonOf(e.body);
  // The one refusal that ends by itself, so waiting comes first.
  if (reason === 'workspace_busy') {
    return (
      'A build or an agent in the builder studio was still working on this app, so its data was kept. ' +
      `Wait until that is done and delete it again. If the app is no longer listed, contact Substrat support and quote this app id: ${scopeId}`
    );
  }
  return (
    `${WIPE_REFUSALS.get(reason) ?? 'Deleting the data did not finish.'} ` +
    `Contact Substrat support to finish it, and quote this app id: ${scopeId}`
  );
};

/**
 * Bytes of `&service=…` params one bucketed-metrics request may carry (#1236). A Workers
 * request URL is capped at 16 KB; a quarter of that leaves ample room for the base URL
 * and every other param, and a vertical's owned service refs grow with every push it has
 * ever made — so the ask batches rather than eventually becoming unsendable.
 */
const SERIES_URL_BUDGET = 4096;

/**
 * How many scopes one tenant-grain series request may name (#1447) — the control
 * plane's `TENANT_SERIES_SCOPE_CAP`, which its route refuses past. Spelled here rather
 * than imported because this worker reaches the plane over HTTP and carries none of its
 * module graph; the plane's own test pins the number, and a mismatch reads as a 400 from
 * the first team with more apps than this, which is the case the batching exists for.
 */
const TENANT_SERIES_SCOPE_CAP = 50;

/**
 * One list read, with the two facts about the READ that its rows cannot state.
 *
 * Every consumer of a bounded list read has to decide what the absence of a row
 * means, and only these flags answer it: rows + `complete: true` is the record;
 * rows + `complete: false` is a window with older rows behind it; `failed: true` is
 * no answer at all. The fleet rollup (#1238) turns each of those into a different
 * verdict, because rendering "I could not see" as "nothing is wrong" is the one
 * mistake the signals views exist to refuse.
 */
export interface ListRead<T> {
  entries: T[];
  complete: boolean;
  failed: boolean;
}

/** Filter for the ops-failure record. `since` is inclusive and `until` exclusive on `at`. */
export interface OpsFailureRead {
  vertical?: string;
  /**
   * One installation. A team may run the same vertical twice, and a read narrowed only
   * by `vertical` pages over BOTH — so a capped read could fill with the other
   * installation's rows and answer "nothing" for the one asked about.
   */
  scopeId?: string;
  /**
   * The operation and the taxonomy code: two of the three parts of a failure's fingerprint, the
   * narrowing a finding's evidence needs (#1749). Without them a capped read of a noisy scope
   * fills with other failures and the finding's own rows fall out of the window.
   */
  operation?: string;
  code?: string;
  since?: string;
  until?: string;
  limit?: number;
}

/** Filter for the sweep record (#1232). `since` is inclusive, `until` exclusive, on `at`. */
export interface SweepRunRead {
  kind?: 'connector' | 'schedule' | 'freshness' | 'vertical-events';
  connectionId?: string;
  scopeId?: string;
  unit?: string;
  outcome?: 'ok' | 'failed' | 'skipped' | 'unsupported';
  since?: string;
  /**
   * The upper bound — what makes "the verdict in force when the window began" one
   * `limit: 1` read (newest-first, `until: <window start>`) rather than a walk back
   * through everything since.
   */
  until?: string;
  limit?: number;
}

/**
 * The tenant-narrowed platform authority — the crux of docs/architecture/dashboard.md §4.
 *
 * A customer's tenant-admin must be able to provision an app on the SHARED control
 * plane (the directory the router reads), but only ever inside THEIR OWN tenant.
 * This client is that seam: it wraps the control-plane API over an injected `fetch`
 * (a Worker service binding to `substrat-control-plane`) and **pins `tenantId`**.
 *
 * The tenant is fixed at construction from the caller's dashboard node — it is NOT
 * a parameter any method takes. So operation code physically cannot name another
 * tenant, the same move the #97 connector-authority seam makes ("authority is
 * inherited, not re-declared").
 *
 * **That pin used to be the whole narrowing, and that was the defect (#977.)** The
 * credential presented here was the platform `SERVICE_TOKEN`, which the control plane
 * resolves to a fleet-wide `{ kind: 'staff' }` principal: every method below could have
 * named any tenant on the platform and the plane would have answered. "Impossible by
 * construction" described this file, not the seam — one wrong tenant id at one of the
 * ~90 call sites reached another customer's data, and nothing server-side refused it.
 *
 * So `credential` is now a TENANT TOKEN (control-plane-api/tenant-token.ts): a
 * credential that CARRIES the tenant it may act for. The plane refuses a request naming
 * another tenant whatever this client asks, which makes the pin below a convenience for
 * callers rather than the security boundary it was being asked to be.
 *
 * The audit subject on the shared plane is still the platform service actor — the token
 * deliberately carries none. Attributing each write to the customer's own principal (the
 * §4 ideal) is the second half of #977 and its own change: it makes `PlatformActorId`
 * stop being the type of an audit actor.
 */
/** K-65 (#3539 part 3): the plane's notice for one install, as `GET …/release-notice` answers it. */
export type AppReleaseNotice = InstallReleaseNotice & { vertical: string | null };

/** K-65 (#3539 part 3): what a move between majors answers. */
export interface AdoptMajorResult {
  moved: string;
  major: number;
  versionId: string;
  from?: { major: number; ref: string; versionId: string };
  alreadyOnMajor?: true;
  snapshot?: string;
}

export interface TenantNarrowedControlPlaneOptions {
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

/** A fork's directory row, as the Snapshots tab needs it (a subset of the CP's Scope). */
export interface SnapshotRecord {
  id: string;
  kind: string;
  forkedFrom: string | null;
  forkedAt: string | null;
  expiresAt: string | null;
  verticalVersionId: string | null;
  createdAt: string;
  /** The copy's preview hostname (`app--s1a2b.…`), when one is bound. Joined by the caller. */
  url?: string | null;
}

/** One per-PR preview row, as the CP's `GET /verticals/:slug/previews` returns it. */
export interface PreviewRecord {
  scopeId: string;
  tag: string | null;
  versionId: string | null;
  forkedFrom: string | null;
  expiresAt: string | null;
  hostname: string | null;
  url: string | null;
  /** The preview's OIDC callback — what an external issuer would need registered (#1704). */
  callbackUrl?: string | null;
}

/**
 * The shared control-plane transport (#971) with its one exchange opened to this module.
 * Held by `TenantNarrowedControlPlane` rather than extended by it, so the seam's public
 * surface stays exactly its own methods — no raw `request()` beside them.
 */
class TenantTransport extends ControlPlaneTransport {
  exchange(path: string, init: RequestInit): Promise<Response> {
    return this.send(path, init);
  }
}

/** #2347: a rebind review as the plane answers it (`GET …/scopes/:id/rebind-review`). */
export type RebindReview = ClientRebindReview<MigrationDiff>;

export class TenantNarrowedControlPlane {
  private readonly transport: TenantTransport;
  private readonly credential: (opts?: { fresh?: boolean }) => Promise<string>;
  /** Read-only: the pinned tenant. Every write below silently injects it. */
  readonly tenantId: TenantId;

  constructor(opts: TenantNarrowedControlPlaneOptions) {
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
  private async call<T>(path: string, init: RequestInit & { idempotent?: boolean } = {}): Promise<T> {
    return (await this.callWithHeaders<T>(path, init)).body;
  }

  /** `call`, plus the headers of the answer — for the one read whose answer says something its body cannot. */
  private async callWithHeaders<T>(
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

  private post<T>(path: string, body?: unknown, idempotent = false): Promise<T> {
    return this.call<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body), idempotent });
  }

  /**
   * GET one page of a CP list route — the platform-wide `{ entries, nextCursor }`
   * envelope (contracts pagination.ts), verbatim. A bare array from a pre-envelope
   * plane (deploy skew: the dashboard and the CP ship separately) is tolerated as
   * a single exhausted page.
   */
  private async page<T>(path: string, page: ListPage = {}): Promise<Page<T>> {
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
  private async listAll<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    let cursor: string | undefined;
    do {
      const { entries, nextCursor } = await this.page<T>(path, { limit: LIST_PAGE_MAX, cursor });
      all.push(...entries);
      cursor = nextCursor ?? undefined;
    } while (cursor !== undefined);
    return all;
  }

  /**
   * One FILTERED CP list read, walked as capped pages — and honest about what it saw.
   *
   * The route caps a page at `LIST_PAGE_MAX`, and a limit past the cap is a 400 the
   * skew guard below would swallow into `[]` — a panel silently blank, the exact
   * failure class these records exist to surface. So a larger ask is a CURSOR WALK of
   * capped pages, never one oversized request.
   *
   * The two facts beside the rows are what a plain array cannot carry, and what a
   * derivation that RANKS apps by these rows needs (#1238): `complete` is false when
   * the walk stopped at `limit` with a cursor still pending — there are older rows it
   * did not fetch, so its silence about an app means nothing. `failed` is the read
   * itself not happening, which is distinct from an empty window and the only case in
   * which zero rows may not be read as "nothing recorded".
   */
  private async walkList<T>(
    path: string,
    params: Record<string, string | undefined>,
    limit?: number,
  ): Promise<ListRead<T>> {
    const wanted = limit ?? LIST_PAGE_MAX;
    const entries: T[] = [];
    let cursor: string | undefined;
    try {
      while (entries.length < wanted) {
        const q = new URLSearchParams({ tenantId: this.tenantId });
        for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, v);
        q.set('limit', String(Math.min(wanted - entries.length, LIST_PAGE_MAX)));
        if (cursor !== undefined) q.set('cursor', cursor);
        const page = await this.call<Page<T> | T[] | undefined>(`${path}?${q.toString()}`);
        // A bare array is a pre-envelope plane (deploy skew): one exhausted page.
        if (Array.isArray(page)) return { entries: [...entries, ...page], complete: true, failed: false };
        entries.push(...(page?.entries ?? []));
        if (!page?.nextCursor) return { entries, complete: true, failed: false };
        cursor = page.nextCursor;
      }
      // `limit` reached with a cursor still pending: this read is a window, not the record.
      return { entries, complete: false, failed: false };
    } catch {
      // Deploy skew (a plane predating the route): no panel, never an error — and
      // never a clean bill of health either, which is what `failed` is for.
      return { entries, complete: false, failed: true };
    }
  }

  /** Ensure the caller's tenant exists in the shared directory (idempotent). */
  ensureTenant(slug: string, name: string): Promise<void> {
    return this.post('/tenants', { id: this.tenantId, slug, name }, true);
  }

  /** Grant a SKU flag on the pinned tenant (idempotent). */
  grantEntitlement(key: string): Promise<void> {
    return this.call(`/tenants/${this.tenantId}/entitlements/${encodeURIComponent(key)}`, { method: 'PUT', idempotent: true });
  }

  /** Read the directory's grants for the pinned tenant. */
  listEntitlements(): Promise<EntitlementGrant[]> {
    return this.call(`/tenants/${this.tenantId}/entitlements`);
  }

  /** Persisted tenant usage only; the plane projects no prices or caller identities. */
  readMeteredUsage(): Promise<MeteredUsageOut> {
    return this.call(`/tenants/${this.tenantId}/metered-usage`);
  }

  /** The tenant's platform usage at the platform's price (#3316): prices only, never cost or markup. */
  readPlatformUsage(days?: number): Promise<unknown> {
    return this.call(`/tenants/${this.tenantId}/platform-usage${days === undefined ? '' : `?days=${days}`}`);
  }

  /** D-88: the tenant's month against its free allowance, at the platform's price: prices only. */
  readBillingAllowance(month?: string): Promise<unknown> {
    return this.call(`/tenants/${this.tenantId}/billing/allowance${month === undefined ? '' : `?month=${encodeURIComponent(month)}`}`);
  }

  /** D-88: whether the team has a card on file (the `payment-method` entitlement the billing app reports). */
  readBillingCard(): Promise<unknown> {
    return this.call(`/tenants/${this.tenantId}/billing/card`);
  }

  /** D-88: open Stripe's page that saves a card for the team; the answer carries where to send the person. */
  openBillingCardSetup(input: { successUrl: string; cancelUrl: string; email?: string }): Promise<unknown> {
    return this.post(`/tenants/${this.tenantId}/billing/card`, input);
  }

  /** D-88: open the portal where the team replaces or removes its card. */
  openBillingCardPortal(input: { returnUrl: string }): Promise<unknown> {
    return this.post(`/tenants/${this.tenantId}/billing/card/portal`, input);
  }

  /** D-88: read the team's card from Stripe now, for a return from the card page that no webhook has reported yet. */
  refreshBillingCard(): Promise<unknown> {
    return this.post(`/tenants/${this.tenantId}/billing/card/refresh`, {});
  }

  /**
   * Write the directory row for a new scope (`provisioning`) in the pinned tenant. `install` (#3625):
   * the scope installs the app, refused while the tenant already has the app's home scope.
   */
  provisionScope(input: { scopeId: ScopeId; slug: string; name: string; vertical: string; jurisdiction: 'global'; install?: boolean }): Promise<void> {
    return this.post('/scopes', { tenantId: this.tenantId, ...input });
  }

  /**
   * Add a SIBLING scope — a new "site" — to an app the pinned tenant already runs
   * (multi-scope self-serve, M1 of multi-scope-manyfold.md). The control plane authorizes it
   * by `parentScopeId` (which must be one of this tenant's scopes), inherits that app's
   * vertical + jurisdiction, and runs the full provision → materialize-instance → activate
   * sequence server-side — so the caller supplies only the new scope's identity and owner.
   */
  addSiblingScope(input: { scopeId: ScopeId; parentScopeId: ScopeId; owner: PrincipalId; slug: string; name: string }): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes`, input);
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
  ): Promise<{ result?: Record<string, string>; ownerAddressReserved?: true } | undefined> {
    return this.post(`/verticals/${encodeURIComponent(verticalSlug)}/instances`, { tenantId: this.tenantId, ...input });
  }

  /**
   * Deliver per-instance config to the app's running scope (vertical-auth-detach.md
   * §2.2) — the delivery half of the Env tab. The control plane routes it to the
   * deployment holding the scope's DO. 501 means "this app has no live-config support";
   * the caller treats that as authored-but-not-delivered, not as a failure.
   */
  configureInstance(scopeId: ScopeId, entries: Array<{ key: string; value: string }>): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/configure`, { entries });
  }

  /**
   * The app's OWNER SEAT (#925) — claimed, or still empty (and whether a plain first sign-in
   * can still take it). Read from the vertical through the platform; 501 means the app's
   * deployment keeps no seat the platform can ask about.
   */
  ownerSeat(scopeId: ScopeId): Promise<OwnerSeat> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/owner-seat`);
  }

  /**
   * Mint a short-lived claim link for an unclaimed owner seat (#925). The answer is shown to
   * the installer ONCE and stored nowhere — the platform composed the URL on the app's own
   * hostname and the vertical holds only the token's hash.
   */
  mintOwnerClaim(scopeId: ScopeId): Promise<OwnerClaimLink> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/owner-claim`);
  }

  /**
   * The app's MEMBERS (#1150) — who holds which of its roles, the logins bound to each, the
   * open invites, and the roles a person may be given. Read from the vertical through the
   * platform; 501 means the app declares no member roles the platform can manage.
   */
  listMembers(scopeId: ScopeId): Promise<ScopeMembers> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/members`);
  }

  /**
   * Invite a member (#1150), as the signed-in person this client was minted for — the
   * vertical bounds it by what THEY hold in the app. The accept link is shown once, like a
   * claim link, and stored nowhere.
   */
  inviteMember(scopeId: ScopeId, input: { roleKey: string; email?: string }): Promise<MemberInviteLink & AuditedAnswer> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/members`, input);
  }

  /**
   * Move a member from one role to another, in one write, as the signed-in person (#1150). Every
   * member change answers `AuditedAnswer` beside its result (#2064): an `auditWarning` is a change
   * that WENT THROUGH, relayed as the success it is.
   */
  changeMemberRole(
    scopeId: ScopeId,
    principal: PrincipalId,
    input: { from: string; to: string },
  ): Promise<{ principal: PrincipalId; from: string; to: string } & AuditedAnswer> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/members/${principal}/role`, input);
  }

  /** Remove a member — their roles, their logins, an open invite — as the signed-in person (#1150). */
  removeMember(scopeId: ScopeId, principal: PrincipalId): Promise<MemberRemoval & AuditedAnswer> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/members/${principal}/remove`);
  }

  /**
   * The pinned tenant's provider connections in the SHARED plane's store — the one the
   * platform-run connectors (`connector:scrive` dispatch) actually open. Metadata only:
   * the `Connection` row cannot carry a secret. Distinct from the dashboard's own
   * directory, where its GitHub App connections live.
   */
  listConnections(filter: { vertical?: string; provider?: string; includeRevoked?: boolean } = {}): Promise<Connection[]> {
    const q = new URLSearchParams();
    if (filter.vertical) q.set('vertical', filter.vertical);
    if (filter.provider) q.set('provider', filter.provider);
    if (filter.includeRevoked) q.set('includeRevoked', '1');
    const qs = q.toString();
    return this.call<Connection[]>(`/tenants/${this.tenantId}/connections${qs ? `?${qs}` : ''}`);
  }

  /**
   * Upsert a provider credential (connections.md §3.5): no live connection for
   * (tenant, scope's vertical, provider, externalAccountRef) → create; one live → rotate
   * the secret in place, preserving the connection id and every grant tuple on it. The
   * vertical is re-derived control-plane-side from the scope record — never sent. The
   * plaintext lives for the length of this call; the plane seals it via SecretBox.
   */
  upsertConnection(input: {
    scopeId: ScopeId;
    provider: string;
    label?: string;
    externalAccountRef?: string;
    secret: Record<string, string>;
    grants?: string[];
    createdBy: string;
  }): Promise<{ connectionId: string; created: boolean; granted: string[]; probe?: ConnectionProbe }> {
    // #605: the plane checks the candidate against the provider BEFORE writing. A refused
    // credential comes back 422 (as a ControlPlaneError) and nothing is stored — which is
    // what keeps a bad rotation from replacing a working credential.
    return this.post(`/tenants/${this.tenantId}/connections`, input);
  }

  /**
   * #3410: store the credential a consent round asked for as a scope's OWN connection, and bind it
   * to that scope alone. `state` is the round's signed state, relayed as it arrived: the control
   * plane verifies it again and takes the scope, provider and principal from it, never from here.
   * `bound` is null, with the reason, when the connection was stored but its scope's landing
   * refused the binding.
   */
  upsertConsentedConnection(input: {
    state: string;
    label?: string;
    externalAccountRef?: string;
    secret: Record<string, string>;
  }): Promise<{
    connectionId: string;
    created: boolean;
    scopeId: string;
    bound: { scopeId: string; options: Record<string, unknown> } | null;
    bindRefusal?: string;
    probe?: ConnectionProbe;
  }> {
    return this.post(`/tenants/${this.tenantId}/connections/consented`, input);
  }

  /**
   * Verify a stored credential against the provider (#605) — the plane opens the sealed
   * secret, spends one cheap authenticated read, and answers what the provider said.
   * A rejected credential is a 200 with `ok: false`; only an unwired provider (501) or
   * a platform fault is an error. Also refreshes the connection's health, because
   * verifying IS a use.
   */
  verifyConnection(connectionId: string): Promise<ConnectionProbe> {
    return this.post<ConnectionProbe>(
      `/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}/verify`,
    );
  }

  /**
   * #3221: which of the tenant's connections an install of a payment provider lands through. `chosen`
   * is null when none is bound, or several are (bound before the choice existed): a choice is owed.
   */
  connectionChoice(scopeId: string, provider: string): Promise<ConnectionChoice> {
    return this.call<ConnectionChoice>(
      `/tenants/${this.tenantId}/scopes/${encodeURIComponent(scopeId)}/connections/${encodeURIComponent(provider)}/choice`,
    );
  }

  /** #3221: land the install through `connectionId` alone, attributed to `chosenBy`. */
  chooseConnection(scopeId: string, provider: string, connectionId: string, chosenBy: string): Promise<ConnectionChoice> {
    return this.call<ConnectionChoice>(
      `/tenants/${this.tenantId}/scopes/${encodeURIComponent(scopeId)}/connections/${encodeURIComponent(provider)}/choice`,
      { method: 'PUT', body: JSON.stringify({ connectionId, chosenBy }) },
    );
  }

  /** The addresses a mail connection may send as (#2343), whole — what a send test's `from` may be. */
  async connectionSenders(connectionId: string): Promise<string[]> {
    return (await this.call<ConnectionSenders>(
      `/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}/senders`,
    )).senders;
  }

  /**
   * Send a test message through a mail connection (#2343), the probe mail has. A refusal is a
   * 200 with `ok: false` in the connector's words; a provider with no sender is a 501.
   */
  sendConnectionTest(connectionId: string, input: ConnectionSendTest): Promise<ConnectionSendTestResult> {
    return this.post<ConnectionSendTestResult>(
      `/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}/send-test`,
      input,
    );
  }

  /**
   * One app's mail-in standing (#2611): its live address with its counts, the landing its running
   * version declares (null ⇒ it cannot receive mail), and whether the platform receives at all.
   */
  mailInStanding(scopeId: ScopeId): Promise<MailInStanding> {
    return this.call<MailInStanding>(`/tenants/${this.tenantId}/scopes/${scopeId}/mail-in`);
  }

  /** Request, rotate or revoke one app's mail-in address (#2611); the answer is the address after it, null once revoked. */
  async actOnMailIn(scopeId: ScopeId, act: MailInAddressAct): Promise<MailInAddress | null> {
    return (await this.post<{ address: MailInAddress | null }>(`/tenants/${this.tenantId}/scopes/${scopeId}/mail-in`, act)).address;
  }

  /**
   * What the connection has done (#605) — the connector's dispatch ledger, projected by
   * the connector itself (a raw ledger row can carry connector secrets). `live` asks the
   * provider for current state too, and the answer reports whether it got it.
   */
  connectionActivity(
    connectionId: string,
    opts: { live?: boolean; source?: ConnectionActivitySource } = {},
  ): Promise<ConnectionActivity> {
    const q = new URLSearchParams();
    if (opts.live) q.set('live', '1');
    if (opts.source) q.set('source', opts.source);
    const qs = q.toString();
    return this.call<ConnectionActivity>(
      `/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}/activity${qs ? `?${qs}` : ''}`,
    );
  }

  /**
   * The scope's platform-intent journal for ONE provider (#618) — the dispatches the platform
   * ran on this app's behalf, and what came back.
   *
   * A hosted vertical cannot run a connector itself: each delivery is routed as a
   * `connector:<provider>` intent and settled by the platform's drain, which journals the
   * provider's full answer in `lastError`. That journal is the only place the whole sentence
   * exists — the connection row keeps a one-line summary — so a card that reads "HTTP 409 from
   * scrive" has the rest of it right here.
   */
  scopeIntents(
    scopeId: string,
    filter: { kind?: string; status?: 'pending' | 'done' | 'failed'; limit?: number } = {},
  ): Promise<PlatformRequestEntry[]> {
    const q = new URLSearchParams();
    if (filter.kind) q.set('kind', filter.kind);
    if (filter.status) q.set('status', filter.status);
    if (filter.limit) q.set('limit', String(filter.limit));
    const qs = q.toString();
    return this.call<PlatformRequestEntry[]>(
      `/tenants/${this.tenantId}/scopes/${encodeURIComponent(scopeId)}/intents${qs ? `?${qs}` : ''}`,
    );
  }

  /**
   * The stored credential as a console may see it — identifiers whole, secrets masked by
   * the connector's own rule. Never usable as a credential; it exists so "connected" and
   * "connected with the wrong keys" stop looking identical.
   */
  connectionCredential(connectionId: string): Promise<ConnectionCredential> {
    return this.call<ConnectionCredential>(
      `/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}/credential`,
    );
  }

  /**
   * The public certificate the connection signs in with (#2100), or `null` when it has none
   * (the plane answers 404 for a connection that uses a client secret, or a provider without).
   */
  async connectionCertificate(connectionId: string): Promise<ConnectionCertificate | null> {
    try {
      return await this.call<ConnectionCertificate>(
        `/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}/certificate`,
      );
    } catch {
      return null;
    }
  }

  /** The tenant's live connection grants — what each connection is allowed to invoke (#592). */
  listConnectionGrants(): Promise<ConnectionGrantRecord[]> {
    return this.call<ConnectionGrantRecord[]>(`/tenants/${this.tenantId}/connection-grants`);
  }

  /** Revoke a connection (terminal — the sealed secret is deleted, grants tombstone). */
  revokeConnection(connectionId: string): Promise<void> {
    return this.call(`/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}`, { method: 'DELETE' });
  }

  /**
   * Take one app off a connection, attributed to `removedBy`: its landing key and binding there. The
   * connection, its credential and its other apps stay, and so does what the app was delivered.
   */
  removeConnectionBinding(connectionId: string, scopeId: ScopeId, removedBy: string): Promise<ConnectionUnbindResult> {
    return this.call(
      `/tenants/${this.tenantId}/connections/${encodeURIComponent(connectionId)}/bindings/${encodeURIComponent(scopeId)}?${new URLSearchParams({ removedBy })}`,
      { method: 'DELETE' },
    );
  }

  /**
   * A vertical's mailed connect links (connections.md §3.5.4) — the platform-held row a
   * link round's signed state names. Every call names the vertical's SCOPE as well as this
   * tenant: it is half the store's key, so another scope's link reads as absent.
   */
  listConnectLinks(scopeId: ScopeId, filter: { provider?: string; outstanding?: boolean } = {}): Promise<ConnectLink[]> {
    const q = new URLSearchParams({ scopeId });
    if (filter.provider) q.set('provider', filter.provider);
    if (filter.outstanding) q.set('outstanding', '1');
    return this.call<ConnectLink[]>(`/tenants/${this.tenantId}/connect-links?${q.toString()}`);
  }

  /** One link, or `undefined` when this scope holds no such link. */
  async getConnectLink(scopeId: ScopeId, linkId: string): Promise<ConnectLink | undefined> {
    try {
      return await this.call<ConnectLink>(
        `/tenants/${this.tenantId}/connect-links/${encodeURIComponent(linkId)}?scopeId=${encodeURIComponent(scopeId)}`,
      );
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 404) return undefined;
      throw e;
    }
  }

  /** The callback's spend — before the credential is stored, so exactly one round wins. */
  consumeConnectLink(
    scopeId: ScopeId,
    linkId: string,
    input: { provider: string; accountRef?: string; accountLabel?: string },
  ): Promise<ConnectLinkConsume> {
    return this.post<ConnectLinkConsume>(
      `/tenants/${this.tenantId}/connect-links/${encodeURIComponent(linkId)}/consume`,
      { scopeId, ...input },
    );
  }

  /** Un-spend after a failed store. `false` when the link was not used, or has since lapsed. */
  async restoreConnectLink(scopeId: ScopeId, linkId: string): Promise<boolean> {
    const answer = await this.post<{ restored: boolean }>(
      `/tenants/${this.tenantId}/connect-links/${encodeURIComponent(linkId)}/restore`,
      { scopeId },
    );
    return answer?.restored === true;
  }

  /** Revoke (idempotent). `false` when this scope never held the link. */
  async revokeConnectLink(scopeId: ScopeId, linkId: string): Promise<boolean> {
    try {
      await this.call(
        `/tenants/${this.tenantId}/connect-links/${encodeURIComponent(linkId)}?scopeId=${encodeURIComponent(scopeId)}`,
        { method: 'DELETE' },
      );
      return true;
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 404) return false;
      throw e;
    }
  }

  /** provisioning → active, once the vertical has confirmed the scope exists. */
  activateScope(scopeId: ScopeId): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/activate`);
  }

  /**
   * Take a scope offline — suspend fails its `getScope` closed for every request (the
   * control plane's live weapon, control-plane.md §7). Reversible and audit-preserving.
   */
  suspendScope(scopeId: ScopeId): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/suspend`);
  }

  /**
   * Archive a scope — the terminal state for a DELETED app: offline (getScope fails
   * closed) and, unlike suspend, it releases the scope's slug so the name can be reused.
   * The record is retained (audit history), archived not erased.
   */
  archiveScope(scopeId: ScopeId): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/archive`);
  }

  /**
   * Refuse a removal `archiveScope` would refuse, before its first write (app-contracts §6): a live
   * install bound to this one by a contract would be left bound to nothing. Throws the archive's own
   * 409. A plane without the read (404) has no such guard either, so there is nothing to refuse.
   */
  async assertNothingBoundTo(scopeId: ScopeId): Promise<void> {
    const answer = await this.call<{ refusal: string | null }>(
      `/tenants/${this.tenantId}/scopes/${scopeId}/bound-installs`,
    ).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 404) return undefined;
      throw e;
    });
    if (answer?.refusal) throw new ControlPlaneError(409, answer.refusal);
  }

  /**
   * The host each of the tenant's plugin installs is bound to, by the plugin's scope (D-84). A plane
   * without the read (404) binds no plugin this way, so the map is empty.
   */
  async pluginHosts(): Promise<Map<string, string>> {
    const { plugins } = await this.call<{ plugins: { scopeId: string; hostScopeId: string }[] }>(`/tenants/${this.tenantId}/plugin-hosts`).catch((e: unknown) => {
      if (e instanceof ControlPlaneError && e.status === 404) return { plugins: [] };
      throw e;
    });
    return new Map(plugins.map((p) => [p.scopeId, p.hostScopeId]));
  }

  /**
   * Clear the contract bindings other installs hold on this one, so it can be archived. Only for a
   * caller taking all of them down: a live app loses what it is bound to. One that cannot be cleared
   * (the plane writes a binding for an active caller only) does not stop the rest.
   */
  async releaseBoundTo(scopeId: ScopeId): Promise<void> {
    const { vertical } = (await this.scopeStatus(scopeId)) ?? {};
    if (!vertical) return;
    const { installs } = await this.call<{ installs: ScopeId[] }>(`/tenants/${this.tenantId}/scopes/${scopeId}/bound-installs`);
    const cleared = await Promise.allSettled(installs.map((caller) => this.setPeerBinding(caller, vertical, null)));
    const failed = cleared.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /**
   * Wipe an ARCHIVED scope's storage — the terminal, irreversible half of retiring an
   * install. The plane refuses anything not archived and anything still resolving a
   * hostname (release the names first, `unbindScopeHostnames`), so the order that keeps a
   * serving app from being wiped by accident is the plane's own, not this caller's.
   *
   * `backup: true` is the console's stance: a plane deployed with no backup store answers
   * 501 and the scope stays intact, rather than the wipe quietly going ahead without the
   * recoverable copy (#493). Tenant-pinned by the path, like every scope route here — a
   * scope of another tenant reads as 404 below the seam (K-3).
   *
   * One an earlier try left half done takes no second backup, and the plane refuses to take one
   * (D-71). Where that refusal names the copy the earlier try stored, the same wipe is finished
   * without one. Where it names none, the refusal stands.
   */
  async reapScope(scopeId: ScopeId): Promise<void> {
    const reap = (backup: boolean) => this.post<void>(`/tenants/${this.tenantId}/scopes/${scopeId}/reap`, { backup });
    try {
      await reap(true);
    } catch (e) {
      if (!(e instanceof ControlPlaneError) || !namesEarlierBackup(e)) throw e;
      await reap(false);
    }
  }

  /**
   * Rebind ONE of this tenant's scopes onto a different vertical lineage — the #389
   * update-rebind, data first: the target's serving script receives the data and the
   * source script keeps its copy, which is the backout.
   *
   * This seam sends the tenant credential it holds, pinned to the tenant in the path; the plane
   * judges the crossing by the one rule it shares with the review read (both verticals readable
   * by the tenant: its own, or listed), and answers anything else with the same 404. The
   * dashboard narrows further in `bound-scopes.ts`: the scope must be one this tenant has bound
   * to the vertical being left, and the target must be a vertical this tenant owns.
   *
   * `ackMigrations` is the operator's statement that they have read what the crossing applies;
   * without it the plane refuses a crossing whose digests differ. #2347: `review` names the
   * rebind review it answers (`rebindReview`), which the plane requires beside it and refuses
   * once a promote on either lineage has moved what was shown.
   * `abandonData` is deliberately not exposed: it rebinds the directory and leaves the
   * data behind, which is a staff repair, not something to offer from a button.
   */
  rebindScopeVertical(
    scopeId: ScopeId,
    vertical: string,
    opts: { ackMigrations?: boolean; review?: PromotionReviewBinding } = {},
  ): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/rebind-vertical`, {
      vertical,
      ...(opts.ackMigrations ? { ackMigrations: true } : {}),
      ...(opts.review ? { acknowledge: { review: opts.review } } : {}),
    });
  }

  /**
   * #2347: what rebinding one of this tenant's scopes onto `vertical` would apply — the target's
   * serving version over the version the scope is bound to — and the binding an acknowledgement
   * of it carries, read in one answer. Pinned to the tenant by the path; the plane answers it only
   * where the rebind itself would be allowed (both verticals this tenant's own, or listed).
   */
  async rebindReview(scopeId: ScopeId, vertical: string): Promise<RebindReview> {
    const res = await this.call<RebindReview | undefined>(
      `/tenants/${this.tenantId}/scopes/${scopeId}/rebind-review?vertical=${encodeURIComponent(vertical)}`,
    );
    if (!res || typeof res !== 'object' || !('review' in res)) {
      throw new ControlPlaneError(502, `the rebind review of scope ${scopeId} could not be read`);
    }
    return res;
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

  /**
   * Re-poll a custom domain's Cloudflare-for-SaaS issuance ("check again"). Tenant-pinned
   * like the rest of this class: the hostname must belong to one of the tenant's scopes,
   * which the control plane enforces (a foreign hostname reads as 404).
   */
  verifyHostname(hostname: string): Promise<HostnameBindingRow> {
    return this.call<HostnameBindingRow>(`/hostnames/${encodeURIComponent(hostname)}/verify`, {
      method: 'POST',
    });
  }

  /** Every hostname across all of this tenant's scopes — the account-level Domains list. */
  listTenantHostnames(): Promise<HostnameBindingRow[]> {
    const q = new URLSearchParams({ tenantId: this.tenantId });
    return this.listAll<HostnameBindingRow>(`/hostnames?${q}`);
  }

  /** One page of the tenant's hostnames (keyset on the hostname) — the paged Domains read. */
  listTenantHostnamesPage(page: ListPage): Promise<Page<HostnameBindingRow>> {
    const q = new URLSearchParams({ tenantId: this.tenantId });
    return this.page<HostnameBindingRow>(`/hostnames?${q}`, page);
  }

  /**
   * One page of the tenant's control-plane audit log (the append-only admin log,
   * control-plane.md §4.4), newest first (#479). `tenantId` is always pinned by this
   * seam, so the read can only ever see the caller's own tenant; `scope` narrows it
   * further to a single app's scope. `order: 'desc'` matches the console's read and the
   * dashboard's "newest first" framing — `nextCursor` (the last entry's id, ULID order)
   * then walks older entries.
   */
  auditLogPage(page: ListPage, scope?: ScopeId): Promise<Page<AdminLogEntry>> {
    const q = new URLSearchParams({ tenantId: this.tenantId, order: 'desc' });
    if (scope) q.set('scopeId', scope);
    return this.page<AdminLogEntry>(`/admin-log?${q}`, page);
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
  async listVerticals(): Promise<
    Array<{ slug: string; name: string; source: string; ownerTenant: TenantId | null; listed?: boolean; builtForScope?: ScopeId | null; entitlements?: string[] }>
  > {
    // `ownerTenant` asks the plane for this tenant's slice instead of the registry. The
    // filter below STAYS: it is the narrowing this seam answers for, and a plane that
    // predates the param (the two ship separately) ignores it and returns everything.
    const all = await this.listAll<{ slug: string; name: string; source: string; ownerTenant: TenantId | null; listed?: boolean; builtForScope?: ScopeId | null; entitlements?: string[] }>(
      `/verticals?ownerTenant=${encodeURIComponent(this.tenantId)}`,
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
    Array<{ slug: string; name: string; source: string; owned: boolean; listed: boolean; builtForScope?: ScopeId | null; entitlements?: string[]; ownerGrants?: string[]; envSpec?: unknown[]; surfaces?: Array<{ name: string; label: string }>; provides?: string[]; requires?: string[]; connectors?: VerticalConnectorDeclaration[] }>
  > {
    const all = await this.listAll<{ slug: string; name: string; source: string; ownerTenant: TenantId | null; listed?: boolean; builtForScope?: ScopeId | null; entitlements?: string[]; ownerGrants?: string[]; envSpec?: unknown[]; surfaces?: Array<{ name: string; label: string }>; provides?: string[]; requires?: string[]; connectors?: VerticalConnectorDeclaration[] }>(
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
      }));
  }

  emailSender(slug: string): Promise<{ slug: string; emailSender: boolean }> {
    return this.call(`/verticals/${encodeURIComponent(slug)}/email-sender`);
  }

  setEmailSender(slug: string, granted: boolean): Promise<{ slug: string; emailSender: boolean }> {
    return this.post(`/verticals/${encodeURIComponent(slug)}/email-sender`, { granted });
  }

  /** #3358: the app's Workers trace rates — asked, the environment's defaults, and effective. */
  traceSampling(slug: string): Promise<VerticalTraceSamplingReading> {
    return this.call(`/verticals/${encodeURIComponent(slug)}/trace-sampling`);
  }

  setTraceSampling(slug: string, rates: VerticalTraceSampling): Promise<VerticalTraceSamplingReading> {
    return this.post(`/verticals/${encodeURIComponent(slug)}/trace-sampling`, rates);
  }

  /** A vertical's versions (admission state + deploymentRef). `[]` if it has none/unknown. */
  async listVersions(
    verticalSlug: string,
  ): Promise<
    Array<{ id: string; version: string; admission: string; admissionNote: string | null; deploymentRef: string | null; origin?: VersionOrigin | null; retiresAt?: string | null; createdAt: string }>
  > {
    try {
      return await this.listAll(`/verticals/${encodeURIComponent(verticalSlug)}/versions`);
    } catch {
      return [];
    }
  }

  /**
   * ONE page of a vertical's versions — the `{ entries, nextCursor }` envelope
   * verbatim, keyset on the version's ULID id (order flippable; the per-app
   * Deployments tab walks `desc` = newest first). An unknown/unowned slug reads
   * as an exhausted empty page, mirroring `listVersions`' `[]`.
   */
  async listVersionsPage(
    verticalSlug: string,
    page: ListPage,
  ): Promise<
    Page<{ id: string; version: string; admission: string; admissionNote: string | null; deploymentRef: string | null; origin?: VersionOrigin | null; retiresAt?: string | null; createdAt: string }>
  > {
    try {
      return await this.page(`/verticals/${encodeURIComponent(verticalSlug)}/versions`, page);
    } catch {
      return { entries: [], nextCursor: null };
    }
  }

  /**
   * The declared permission registry (D-39, #336) of ONE version — keys+descriptions,
   * role templates, entity-grant shapes: the machine-readable PERMISSIONS.md that ships
   * inside the version's manifest. `null` for a version that retained no manifest (pushed
   * pre-#286) or declared no surface. Read by the app's Permissions tab; `null` on any
   * non-200 so the caller treats "unknown" and "no surface" the same.
   */
  async versionRegistry(verticalSlug: string, versionId: string): Promise<PermissionRegistry | null> {
    try {
      const res = await this.call<{ registry: PermissionRegistry | null }>(
        `/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/registry`,
      );
      return res?.registry ?? null;
    } catch {
      return null;
    }
  }

  /**
   * What a promote to `prod` would change in the permission surface (#1677): the version
   * `prod` serves now, the version being promoted, and each one's declared registry.
   *
   * STRICT, where `versionRegistry` and `listChannels` above are lenient — and the two
   * are not interchangeable. Both of those read a failed call as "nothing there", which is
   * right for a tab that would rather render empty than not render. Here the same reading
   * would be a person deciding "no permission change" off a plane that never answered. A
   * failure of any read throws (a `ControlPlaneError`, so the worker answers with the
   * plane's own status), and `null` means only what the plane said it means: the version
   * declared no registry (pushed pre-D-39, or no surface).
   */
  async promotionReview(verticalSlug: string, versionId: string): Promise<PromotionReview> {
    return readPromotionReview(
      {
        prodVersionId: async () => {
          const channels = await this.listAll<{ channel: string; versionId: string }>(
            `/verticals/${encodeURIComponent(verticalSlug)}/channels`,
          );
          // The channel's `versionId`, not its `servingVersionId`: the gate compares against
          // the version the pointer names (`promoteVersion` reads the channel), so the review
          // must too. The two differ only after an in-place serve failed; #1661 is where
          // reconcile follows the running one instead, and that is not the checkpoint.
          return channels.find((c) => c.channel === 'prod')?.versionId ?? null;
        },
        registry: async (id) => {
          const res = await this.call<{ registry?: PermissionRegistry | null } | undefined>(
            `/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(id)}/registry`,
          );
          // An OK answer with no readable body is not "no registry" — it is no answer.
          if (!res || typeof res !== 'object' || !('registry' in res)) {
            throw new ControlPlaneError(502, `the registry of version ${id} could not be read`);
          }
          return res.registry ?? null;
        },
        migrations: async (id, baseId) => {
          const res = await this.call<{ migrations?: MigrationDiff | null; review?: PromotionReviewBinding } | undefined>(
            `/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(id)}/migrations?base=${encodeURIComponent(baseId)}`,
          );
          // The same rule as the registry: an OK answer with no readable body is no answer.
          if (!res || typeof res !== 'object' || !('migrations' in res)) {
            throw new ControlPlaneError(502, `the migrations of version ${id} could not be read`);
          }
          // #2333: the binding comes from this same answer, so it names exactly the diff above.
          return { migrations: res.migrations ?? null, review: res.review ?? null };
        },
        exportBreaks: async (id) => {
          const res = await this.call<ExportBreaks | undefined>(
            `/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote-impact?versionId=${encodeURIComponent(id)}`,
          );
          // An OK answer with no listing is not "breaks nothing" — it is no answer.
          if (!res || typeof res !== 'object' || !Array.isArray(res.affected)) {
            throw new ControlPlaneError(502, `whom promoting ${id} would break could not be read`);
          }
          return res;
        },
      },
      versionId,
    );
  }

  /**
   * The emitted entity model (#1214) one version ships — entities, field schemas, parent
   * edges, declared lifecycles — out of the same retained manifest as the registry above.
   * `null` for a version pushed by a pre-#1214 CLI or a vertical with no model.json;
   * `null` on any non-200, so the caller treats "unknown" and "none" the same.
   */
  /**
   * The declared schedules of one version (#1232) — null on skew or a pre-field push.
   *
   * `failed` marks the read that did not happen (a non-200, the plane away) apart
   * from the read that answered "declares neither": both hand back two nulls, and
   * a caller concluding "nothing will ever sweep this app" from the first would be
   * turning a transient fault into a verdict.
   */
  async versionSchedules(
    verticalSlug: string,
    versionId: string,
  ): Promise<{
    schedules: DeployManifest['schedules'] | null;
    freshness: DeployManifest['freshness'] | null;
    failed?: true;
  }> {
    try {
      const res = await this.call<{
        schedules: DeployManifest['schedules'] | null;
        freshness?: DeployManifest['freshness'] | null;
      }>(`/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/schedules`);
      return { schedules: res?.schedules ?? null, freshness: res?.freshness ?? null };
    } catch {
      return { schedules: null, freshness: null, failed: true };
    }
  }

  async versionModel(verticalSlug: string, versionId: string): Promise<EmittedModel | null> {
    return (await this.versionModelSurface(verticalSlug, versionId)).model;
  }

  /** A published snapshot. Transport failures propagate: they do not mean no documentation. */
  async versionConcept(verticalSlug: string, versionId: string): Promise<string | null> {
    const res = await this.call<{ concept: string | null }>(
      `/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/concept`,
    );
    return res?.concept ?? null;
  }

  /**
   * What one version DECLARES it emits, consumes and requires (#1234) — the declared
   * half of a flow finding, off the retained manifest.
   *
   * `declaredEvents: null` survives the whole way to the view on purpose: it means
   * the version predates the field, which is not the same as declaring no events.
   * Folding the two would report a pre-#1234 app as emitting nothing at all.
   */
  async versionFlow(
    verticalSlug: string,
    versionId: string,
  ): Promise<{
    declaredEvents: DeclaredEventSurface[] | null;
    declaredEventsTruncated: boolean;
    requires: string[];
    schedules: DeclaredSchedule[];
    outbound: string[];
  }> {
    try {
      const res = await this.call<{
        declaredEvents?: DeclaredEventSurface[] | null;
        declaredEventsTruncated?: boolean;
        requires?: string[];
        schedules?: DeclaredSchedule[];
        outbound?: string[];
      }>(`/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/flow`);
      return {
        declaredEvents: res?.declaredEvents ?? null,
        declaredEventsTruncated: res?.declaredEventsTruncated ?? false,
        requires: res?.requires ?? [],
        schedules: res?.schedules ?? [],
        outbound: res?.outbound ?? [],
      };
    } catch {
      // Every field degrades to "nothing declared" EXCEPT declaredEvents, whose null
      // is what stops the caller drawing a graph it cannot stand behind.
      return { declaredEvents: null, declaredEventsTruncated: false, requires: [], schedules: [], outbound: [] };
    }
  }

  /**
   * The emitted model AND what each operation declares it returns (#1321), from
   * one read — they are stored side by side on the retained manifest, and the
   * field-coverage view needs both to say which declared fields nothing returns.
   * Null on any non-200, so "unknown" and "none" stay the same answer here, as
   * everywhere else that reads a retained manifest.
   */
  async versionModelSurface(
    verticalSlug: string,
    versionId: string,
  ): Promise<{ model: EmittedModel | null; outputSurface: DeclaredOperationOutput[] | null }> {
    try {
      const res = await this.call<{
        model: EmittedModel | null;
        outputSurface?: DeclaredOperationOutput[] | null;
      }>(`/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/model`);
      return { model: res?.model ?? null, outputSurface: res?.outputSurface ?? null };
    } catch {
      return { model: null, outputSurface: null };
    }
  }

  /**
   * The static files (#340) one version ships — path, size, content type, content address —
   * out of the same retained manifest the registry read above uses. `null` for a version that
   * retained no manifest or shipped no static files; `null` on any non-200, so the caller
   * treats "unknown" and "none" the same, exactly like `versionRegistry`.
   */
  async versionAssets(verticalSlug: string, versionId: string): Promise<DeployAssets | null> {
    try {
      const res = await this.call<{ assets: DeployAssets | null }>(
        `/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/assets`,
      );
      return res?.assets ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The vertical's release channels. Empty when it has no registered/promoted
   * versions — a static-binding vertical (a platform-owned builtin), in
   * which case there is nothing to pin. `[]` on any non-200 so callers can treat
   * "no version" and "not registered" the same.
   */
  async listChannels(verticalSlug: string): Promise<Array<{ channel: string; versionId: string }>> {
    try {
      return await this.listAll(`/verticals/${encodeURIComponent(verticalSlug)}/channels`);
    } catch {
      return [];
    }
  }

  /**
   * Every service ref that can carry THIS tenant's traffic, mapped back to
   * (vertical, version). The ownership universe for the observability reads below:
   * a ref outside this map does not exist as far as this tenant is concerned.
   *
   * TWO ref schemes live here (both since #286):
   * - Per-version archive scripts (`<slug>-<ulid>`, `version.deploymentRef`): the push
   *   archive — readiness probes address them, but they do NOT serve production traffic.
   * - The stable serving script (`<slug>`, `scope.servingRef`): where real traffic and
   *   the scope's Durable Objects live. The router dispatches on `scope.servingRef`, so
   *   Cloudflare records invocations under THIS name. Omitting it is why the per-version
   *   view read empty — every real-traffic row was filtered out (the archive refs it
   *   knew about serve ~zero requests). The serving ref's version now comes from the
   *   registry's own `servingVersionId` via `/service-refs`, not from a scope-derived
   *   guess — the stable script runs one code version, and the registry names it.
   */
  private async ownedServiceRefs(): Promise<{
    owned: Map<string, { vertical: string; version: string; versionId: string | null }>;
    /** The resolver capped its vertical fan-out — the map below is INCOMPLETE. */
    truncated: boolean;
  }> {
    // The JOIN moved behind the plane (#1231's last item): GET /service-refs is the
    // one implementation of "what a service ref means", forced-filtered to this
    // tenant, answering the registry's own servingVersionId for the serving script —
    // authoritative where the scope-derived guess this method used to make was an
    // approximation. What STAYS here is ownership narrowing: the map is still the
    // universe, and the pre-flight gates below still keep unowned refs from ever
    // reaching the plane's staff-wide observability routes.
    const owned = new Map<string, { vertical: string; version: string; versionId: string | null }>();
    const res = await this.call<{
      entries: Array<{
        service: string;
        role: 'archive' | 'serving';
        stamp: { vertical?: string; version?: string };
        versionLabel: string | null;
      }>;
      verticalsTruncated?: boolean;
    }>(`/service-refs?tenantId=${encodeURIComponent(this.tenantId)}`);
    for (const e of res?.entries ?? []) {
      if (!e.stamp.vertical) continue;
      // The serving script wins over an archive ref of the same name (they never
      // collide by construction, but the map must not depend on entry order).
      if (owned.has(e.service) && e.role !== 'serving') continue;
      owned.set(e.service, {
        vertical: e.stamp.vertical,
        // '—' keeps the UI's placeholder contract for an unlabellable version.
        version: e.versionLabel ?? '—',
        versionId: e.stamp.version ?? null,
      });
    }
    return { owned, truncated: res?.verticalsTruncated === true };
  }

  /**
   * The same invocations bucketed over time (#1236) — the series a chart plots.
   * Owner-narrowed the same way `observabilityMetrics` is, with one difference
   * that matters: the owned service names are pushed DOWN to the plane as the
   * `service` filter, because a bucketed fleet read is scripts × buckets and a
   * tenant has no business paying for (or seeing) the rest of the fleet's rows.
   * Throws `ControlPlaneError(501)` when the plane cannot bucket — the caller
   * renders "not available", never an empty chart that reads as silence.
   */
  async observabilityMetricsSeries(
    hours: number,
    vertical?: string,
  ): Promise<Array<{ versionId: string | null; version: string; start: string; bucketMinutes: number; requests: number; errors: number }>> {
    const refs = await this.ownedServiceRefs();
    if (refs.truncated) {
      throw new ControlPlaneError(503, 'service map truncated: too many verticals to resolve in one answer');
    }
    let owned = refs.owned;
    if (vertical !== undefined) {
      owned = new Map([...owned].filter(([, v]) => v.vertical === vertical));
    }
    if (owned.size === 0) return [];
    // One request per URL-sized batch of service names, merged. A vertical's owned refs
    // grow with every push it has ever made and nothing caps them, while a Workers
    // request URL is capped at 16 KB — so a long-lived vertical would eventually send an
    // unsendable URL and its chart would read as "not available". Batching by BYTES
    // rather than a count is what keeps that true whatever the names are.
    const batches: string[][] = [[]];
    let budget = SERIES_URL_BUDGET;
    for (const service of owned.keys()) {
      const cost = `&service=${encodeURIComponent(service)}`.length;
      if (budget - cost < 0 && batches[batches.length - 1]!.length > 0) {
        batches.push([]);
        budget = SERIES_URL_BUDGET;
      }
      batches[batches.length - 1]!.push(service);
      budget -= cost;
    }
    const pages = await Promise.all(
      batches.map((services) => {
        const q = new URLSearchParams({ hours: String(hours) });
        for (const service of services) q.append('service', service);
        return this.call<Array<{ service: string; start: string; bucketMinutes: number; requests: number; errors: number }>>(
          `/observability/metrics-series?${q.toString()}`,
        );
      }),
    );
    const rows = pages.flatMap((page) => page ?? []);
    // The narrowing is re-applied on the way back, not trusted from the request:
    // the plane is staff-wide over the service token, so an unowned row that
    // slipped into the answer must not reach a tenant's chart.
    return rows
      .filter((r) => owned.has(r.service))
      .map((r) => ({
        versionId: owned.get(r.service)!.versionId,
        version: owned.get(r.service)!.version,
        start: r.start,
        bucketMinutes: r.bucketMinutes,
        requests: r.requests,
        errors: r.errors,
      }));
  }

  /**
   * Invocation metrics for this tenant's pushed verticals (design/observability.md §5,
   * view 2). The plane's `/observability/metrics` is staff-wide over the service token,
   * so the owner-narrowing is here — same posture as `listVerticals`: rows are kept only
   * for services that are a version of a vertical this tenant owns, and each is mapped
   * back to (vertical, version) so the UI never shows a bare deployment ref.
   * Throws `ControlPlaneError(501)` when the plane has no observability backend —
   * callers surface "not available", never an empty chart pretending to be zero traffic.
   */
  async observabilityMetrics(hours: number, vertical?: string): Promise<
    Array<{
      vertical: string;
      version: string;
      /** The registry ULID — the signals `version` dimension; label above is display. */
      versionId: string | null;
      service: string;
      requests: number;
      errors: number;
      subrequests: number;
      cpuTimeP50: number;
      cpuTimeP99: number;
    }>
  > {
    const refs = await this.ownedServiceRefs();
    // The resolver said its answer is incomplete (a >cap vertical fan-out). A chart
    // over a partial ownership map reads as "the missing verticals had no traffic" —
    // the silent-drop the resolver reports truncation to prevent — so refuse loudly
    // instead; the UI surfaces the message rather than a wrong zero.
    if (refs.truncated) {
      throw new ControlPlaneError(503, 'service map truncated: too many verticals to resolve in one answer');
    }
    let owned = refs.owned;
    // The per-app tab's filter: not a query param the plane ever sees — the ownership
    // map itself is narrowed to the one vertical, so a slug this tenant doesn't own
    // short-circuits to [] exactly like owning nothing at all.
    if (vertical !== undefined) {
      owned = new Map([...owned].filter(([, v]) => v.vertical === vertical));
    }
    if (owned.size === 0) return [];
    const all =
      (await this.call<
        Array<{ service: string; requests: number; errors: number; subrequests: number; cpuTimeP50: number; cpuTimeP99: number }>
      >(`/observability/metrics?hours=${hours}`)) ?? [];
    // Field-by-field, not a spread: the seam's row also carries `namespace` (the
    // Cloudflare dispatch namespace), which the declared type omitted while the
    // spread leaked it to the tenant UI at runtime. Explicit is the fix.
    return all
      .filter((r) => owned.has(r.service))
      .map((r) => ({
        ...owned.get(r.service)!,
        service: r.service,
        requests: r.requests,
        errors: r.errors,
        subrequests: r.subrequests,
        cpuTimeP50: r.cpuTimeP50,
        cpuTimeP99: r.cpuTimeP99,
      }));
  }

  /**
   * Recent log events for owned services — one, or a vertical's whole set (the tab's
   * "all versions", which the plane answers as one merged newest-first stream).
   * Ownership is checked BEFORE the plane is asked: unowned refs are dropped here, so
   * they never reach the staff-wide log query, and a request for nothing but unowned
   * refs answers no events and a complete page, indistinguishable from services with no logs
   * (existence hiding, the same property `listVerticals` narrowing gives the registry).
   *
   * `incomplete` is the plane's own `x-substrat-logs-incomplete` header (#2520), set when the
   * page may be incomplete or missing newer lines; it never reaches the events.
   */
  async observabilityLogs(input: {
    services: string[];
    level?: string;
    search?: string;
    hours?: number;
    limit?: number;
  }): Promise<{
    events: Array<{
      timestamp: number | null;
      level: string | null;
      message: string | null;
      service: string | null;
      outcome: string | null;
      trigger: string | null;
      invocation: string | null;
      entrypoint: string | null;
      requestId: string | null;
      invocationId?: string | null;
      cpuTimeMs: number | null;
      wallTimeMs: number | null;
      raw: unknown;
    }>;
    /** The plane said the page may be incomplete or missing newer lines (#2520). */
    incomplete: boolean;
  }> {
    const refs = await this.ownedServiceRefs();
    // Same refusal as observabilityMetrics: a partial ownership map here would
    // silently drop a legitimately owned service from the ask.
    if (refs.truncated) {
      throw new ControlPlaneError(503, 'service map truncated: too many verticals to resolve in one answer');
    }
    const services = input.services.filter((s) => refs.owned.has(s));
    if (services.length === 0) return { events: [], incomplete: false };
    const q = new URLSearchParams();
    for (const s of services) q.append('service', s);
    if (input.level) q.set('level', input.level);
    if (input.search) q.set('search', input.search);
    if (input.hours) q.set('hours', String(input.hours));
    if (input.limit) q.set('limit', String(input.limit));
    const { body, headers } = await this.callWithHeaders<
      Array<{
        timestamp?: unknown;
        level?: unknown;
        message?: unknown;
        service?: unknown;
        outcome?: unknown;
        trigger?: unknown;
        invocation?: unknown;
        entrypoint?: unknown;
        requestId?: unknown;
        invocationId?: unknown;
        cpuTimeMs?: unknown;
        wallTimeMs?: unknown;
        raw?: unknown;
      }>
    >(`/observability/logs?${q.toString()}`);
    const events = body ?? [];
    // A builder only ever reaches an OWNED service here (checked above), so the event —
    // `raw` included — is already this tenant's own telemetry: passing the whole thing
    // through is a deliberate widening (the drill-down the per-app tab renders), not a
    // leak. The one narrowing that remains is the ownership gate, not the field set.
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    return {
      events: events.map((e) => ({
        timestamp: num(e.timestamp),
        level: str(e.level),
        message: str(e.message),
        service: str(e.service),
        outcome: str(e.outcome),
        trigger: str(e.trigger),
        invocation: str(e.invocation),
        entrypoint: str(e.entrypoint),
        requestId: str(e.requestId),
        ...(e.invocationId === undefined ? {} : { invocationId: str(e.invocationId) }),
        cpuTimeMs: num(e.cpuTimeMs),
        wallTimeMs: num(e.wallTimeMs),
        raw: e.raw,
      })),
      incomplete: logsIncompleteOf(headers),
    };
  }

  /** One installed app's sampled field counts. The tenant is fixed by this credential. */
  async tenantFieldCoverage(scopeId: string, versionId: string, hours: number): Promise<unknown> {
    const q = new URLSearchParams({ scopeId, versionId, hours: String(hours), tenantId: this.tenantId });
    return this.call<unknown>(`/observability/tenant-field-coverage?${q.toString()}`);
  }

  /**
   * MY traffic through ONE of my installed apps — the tenant grain (observability.md §3
   * view 4), and the answer for an app whose vertical somebody else publishes.
   *
   * Everything above this is owner-narrowed: `ownedServiceRefs` maps the scripts this
   * tenant PUBLISHED, so an installed vertical resolves to nothing and the tab reads
   * empty. That is right for the script grain — one script serves every installer, and
   * showing it to one of them leaks the rest — but it is not an answer to "how is my app
   * doing", which is a question about the installation rather than about the code.
   *
   * So this shares none of that machinery. There is no service-ref resolution and no
   * ownership gate, because the narrowing IS the tenant id: the control plane reads a
   * dataset keyed on tenant, and `this.tenantId` was fixed at construction from the
   * session. A caller here cannot widen it — there is no parameter for that — which is
   * the same posture as the rest of this class, one layer further down.
   */
  async tenantMetrics(input: { scopeId?: string; vertical?: string; grain?: 'surface' | 'scope'; hours: number; since?: string; until?: string }): Promise<
    Array<{
      scopeId: string;
      vertical: string | null;
      surface: string | null;
      requests: number;
      errors: number;
      class2xx?: number;
      class3xx?: number;
      class4xx?: number;
      responseBytes?: number;
      sizedRequests?: number;
      unsizedRequests?: number;
      durationP50: number;
      durationP95: number;
    }>
  > {
    const q = new URLSearchParams({ tenantId: this.tenantId, hours: String(input.hours) });
    if (input.since !== undefined) q.set('since', input.since);
    if (input.until !== undefined) q.set('until', input.until);
    if (input.scopeId) q.set('scopeId', input.scopeId);
    if (input.vertical) q.set('vertical', input.vertical);
    if (input.grain) q.set('grain', input.grain);
    const num = (v: unknown) => (typeof v === 'number' ? v : 0);
    const optNum = (v: unknown) => (typeof v === 'number' ? v : undefined);
    const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
    const rows =
      (await this.call<Array<Record<string, unknown>>>(`/observability/tenant-metrics?${q.toString()}`)) ?? [];
    return rows.map((r) => ({
      scopeId: String(r['scopeId'] ?? ''),
      vertical: str(r['vertical']),
      surface: str(r['surface']),
      requests: num(r['requests']),
      errors: num(r['errors']),
      class2xx: optNum(r['class2xx']),
      class3xx: optNum(r['class3xx']),
      class4xx: optNum(r['class4xx']),
      responseBytes: optNum(r['responseBytes']),
      sizedRequests: optNum(r['sizedRequests']),
      unsizedRequests: optNum(r['unsizedRequests']),
      durationP50: num(r['durationP50']),
      durationP95: num(r['durationP95']),
    }));
  }

  /**
   * MY traffic, bucketed over time (#1447) — `tenantMetrics` with a time axis, one series
   * per named app. Same grain, same narrowing, same reasoning: the tenant is fixed from the
   * session and the scope list only narrows within it. The worker resolves that list through
   * this tenant's own apps first, so what reaches the plane is already owned.
   *
   * The plane caps one ask at `TENANT_SERIES_SCOPE_CAP` scopes, and nothing caps how many
   * apps a team installs — so "all my apps" batches by count and merges the pages, the way
   * the script-grain series batches by bytes above. Each page is a whole answer for the
   * scopes it named (the plane refuses a saturated page rather than trimming it), so the
   * merge loses nothing.
   */
  async tenantMetricsSeries(input: { scopeIds: string[]; hours: number; since?: string; until?: string }): Promise<
    Array<{
      scopeId: string;
      start: string;
      bucketMinutes: number;
      requests: number;
      errors: number;
      class2xx?: number;
      class3xx?: number;
      class4xx?: number;
      durationP50: number;
      durationP95?: number;
    }>
  > {
    const scopeIds = [...new Set(input.scopeIds)];
    if (scopeIds.length === 0) return [];
    const batches: string[][] = [];
    for (let i = 0; i < scopeIds.length; i += TENANT_SERIES_SCOPE_CAP) {
      batches.push(scopeIds.slice(i, i + TENANT_SERIES_SCOPE_CAP));
    }
    const num = (v: unknown) => (typeof v === 'number' ? v : 0);
    const optNum = (v: unknown) => (typeof v === 'number' ? v : undefined);
    const latency = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
    const pages = await Promise.all(
      batches.map((ids) => {
        const q = new URLSearchParams({ tenantId: this.tenantId, hours: String(input.hours) });
    if (input.since !== undefined) q.set('since', input.since);
    if (input.until !== undefined) q.set('until', input.until);
        for (const s of ids) q.append('scopeId', s);
        return this.call<Array<Record<string, unknown>>>(`/observability/tenant-metrics-series?${q.toString()}`);
      }),
    );
    return pages
      .flatMap((page) => page ?? [])
      .map((r) => ({
        scopeId: String(r['scopeId'] ?? ''),
        start: String(r['start'] ?? ''),
        bucketMinutes: num(r['bucketMinutes']),
        requests: num(r['requests']),
        errors: num(r['errors']),
        class2xx: optNum(r['class2xx']),
        class3xx: optNum(r['class3xx']),
        class4xx: optNum(r['class4xx']),
        durationP50: num(r['durationP50']),
        durationP95: latency(r['durationP95']),
      }));
  }

  /** Connector calls for the pinned tenant. The plane applies the index1 predicate. */
  async connectorCallsSeries(input: { hours: number; since?: string; until?: string }): Promise<Array<{
    provider: string; start: string; bucketMinutes: number; calls: number; errors: number;
    ok: number; class4xx: number; class5xx: number; timeouts: number; failed: number;
    durationP50: number; durationP95: number;
  }>> {
    const q = new URLSearchParams({ hours: String(input.hours) });
    if (input.since !== undefined) q.set('since', input.since);
    if (input.until !== undefined) q.set('until', input.until);
    const response = await this.call<{ buckets: Array<Record<string, unknown>> }>(
      `/tenants/${this.tenantId}/connections/calls?${q}`,
    );
    const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0;
    return response.buckets.map((r) => ({
      provider: String(r['provider'] ?? ''),
      start: String(r['start'] ?? ''),
      bucketMinutes: num(r['bucketMinutes']),
      calls: num(r['calls']),
      errors: num(r['errors']),
      ok: num(r['ok']),
      class4xx: num(r['class4xx']),
      class5xx: num(r['class5xx']),
      timeouts: num(r['timeouts']),
      failed: num(r['failed']),
      durationP50: num(r['durationP50']),
      durationP95: num(r['durationP95']),
    }));
  }

  /** D-86: public reads per app and host for the pinned tenant. The plane applies the tenant predicate. */
  async publicReads(input: { hours: number; since?: string; until?: string }): Promise<Array<{
    app: string; host: string; reads: number; bytes: number; capped: number; overBudget: number;
  }>> {
    const q = new URLSearchParams({ hours: String(input.hours) });
    if (input.since !== undefined) q.set('since', input.since);
    if (input.until !== undefined) q.set('until', input.until);
    const response = await this.call<{ rows: Array<Record<string, unknown>> }>(`/tenants/${this.tenantId}/public-reads?${q}`);
    const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0;
    return response.rows.map((r) => ({
      app: String(r['app'] ?? ''),
      host: String(r['host'] ?? ''),
      reads: num(r['reads']),
      bytes: num(r['bytes']),
      capped: num(r['capped']),
      overBudget: num(r['overBudget']),
    }));
  }

  /**
   * MY requests (#1746) — the request record's histogram, facet counts and list, same grain
   * and narrowing as `tenantLogs`. `params` are passed on as they arrived: the plane parses
   * the window, the facet filters and each read's own knob, and a second reading of them
   * here could only disagree with it. The tenant is set here and nowhere else, after them,
   * so no param can name another.
   */
  async tenantRequests(
    kind: 'volume' | 'facets' | 'list',
    scopeId: string,
    params: ReadonlyArray<readonly [string, string]>,
  ): Promise<unknown> {
    const q = new URLSearchParams();
    for (const [k, v] of params) q.append(k, v);
    q.set('scopeId', scopeId);
    q.set('tenantId', this.tenantId);
    // Each route spelled out, not templated: `credential-reach.test.ts` reads the call
    // sites out of this file and checks each against the credential's allowlist.
    if (kind === 'volume') return this.call<unknown>(`/observability/tenant-request-volume?${q.toString()}`);
    if (kind === 'facets') return this.call<unknown>(`/observability/tenant-request-facets?${q.toString()}`);
    return this.call<unknown>(`/observability/tenant-requests?${q.toString()}`);
  }

  /**
   * MY log patterns (#1747) — this tenant's `ctx.log` lines grouped by template. `params`
   * pass through as they arrived, the plane parses them; the tenant is set here, after them.
   */
  async tenantLogPatterns(scopeId: string, params: ReadonlyArray<readonly [string, string]>): Promise<unknown> {
    const q = new URLSearchParams();
    for (const [k, v] of params) q.append(k, v);
    q.set('scopeId', scopeId);
    q.set('tenantId', this.tenantId);
    return this.call<unknown>(`/observability/tenant-log-patterns?${q.toString()}`);
  }

  /**
   * MY lines, counted (#2762) — the Lines histogram and facets. `params` pass through as they
   * arrived, the plane parses them; the tenant is set here, after them.
   */
  async tenantLogCounts(kind: 'volume' | 'facets', scopeId: string, params: ReadonlyArray<readonly [string, string]>): Promise<unknown> {
    const q = new URLSearchParams();
    for (const [k, v] of params) q.append(k, v);
    q.set('scopeId', scopeId);
    q.set('tenantId', this.tenantId);
    // Each route spelled out, for `credential-reach.test.ts` (see `tenantRequests`).
    if (kind === 'volume') return this.call<unknown>(`/observability/tenant-log-volume?${q.toString()}`);
    return this.call<unknown>(`/observability/tenant-log-facets?${q.toString()}`);
  }

  /**
   * MY logs — same grain, same narrowing, same reasoning as `tenantMetrics` above.
   *
   * `incomplete` is the plane's own `x-substrat-logs-incomplete` header (#2521), as for
   * `observabilityLogs`: the page may be missing lines behind a cut; it never reaches the events.
   */
  async tenantLogs(input: {
    scopeId?: string;
    vertical?: string;
    level?: string;
    search?: string;
    /** One call's lines (#1525). Narrows within this tenant and app; the plane judges its shape. */
    invocationId?: string;
    /** #1747: one pattern's lines — a `ctx.log` template, verbatim. */
    template?: string;
    /** #2762: the Lines facets — alternatives within each, as the plane reads them. */
    operation?: readonly string[];
    principalKind?: readonly string[];
    hours: number;
    /** The chart's time cursor (#1447) — a window that ENDS in the past, which `hours`
     *  cannot name. Sent only when the caller has one; the plane defaults the rest. */
    since?: string;
    until?: string;
    limit: number;
  }): Promise<{
    events: Array<{
      timestamp: number | null;
      level: string | null;
      message: string | null;
      service: string | null;
      outcome: string | null;
      trigger: string | null;
      invocation: string | null;
      entrypoint: string | null;
      requestId: string | null;
      invocationId?: string | null;
      cpuTimeMs: number | null;
      wallTimeMs: number | null;
      raw: unknown;
    }>;
    /** The plane said the page may be missing lines behind a cut (#2521). */
    incomplete: boolean;
  }> {
    const q = new URLSearchParams({
      tenantId: this.tenantId,
      hours: String(input.hours),
      limit: String(input.limit),
    });
    if (input.scopeId) q.set('scopeId', input.scopeId);
    if (input.vertical) q.set('vertical', input.vertical);
    if (input.level) q.set('level', input.level);
    if (input.search) q.set('search', input.search);
    // `!== undefined`, not truthiness like its neighbours: an EMPTY id is a caller bug the
    // plane answers with a 400, and dropping it here would answer it with the whole log.
    if (input.invocationId !== undefined) q.set('invocationId', input.invocationId);
    if (input.template !== undefined) q.set('template', input.template);
    for (const v of input.operation ?? []) q.append('operation', v);
    for (const v of input.principalKind ?? []) q.append('principalKind', v);
    if (input.since) q.set('since', input.since);
    if (input.until) q.set('until', input.until);
    const { body, headers } = await this.callWithHeaders<Array<Record<string, unknown>>>(
      `/observability/tenant-logs?${q.toString()}`,
    );
    const events = body ?? [];
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    const num = (v: unknown) => (typeof v === 'number' ? v : null);
    // Passed through whole, `raw` included, for the reason the owned-service read above
    // gives: every event here was produced by a request to THIS tenant's own
    // installation, so no field of it belongs to somebody else.
    return {
      events: events.map((e) => ({
        timestamp: num(e['timestamp']),
        level: str(e['level']),
        message: str(e['message']),
        service: str(e['service']),
        outcome: str(e['outcome']),
        trigger: str(e['trigger']),
        invocation: str(e['invocation']),
        entrypoint: str(e['entrypoint']),
        requestId: str(e['requestId']),
        ...(e['invocationId'] === undefined ? {} : { invocationId: str(e['invocationId']) }),
        cpuTimeMs: num(e['cpuTimeMs']),
        wallTimeMs: num(e['wallTimeMs']),
        raw: e['raw'],
      })),
      incomplete: logsIncompleteOf(headers),
    };
  }

  /**
   * Point a channel at a version (builder-plane.md Phase 4). dev/staging always; `prod`
   * only for a PRIVATE vertical — the worker endpoint enforces that split (a listed
   * vertical's prod is staff again). Over the service token the shared plane treats this
   * as a staff promotion, so the caller's ownership of the slug must be checked FIRST
   * (`assertOwnedFromCp`). `acknowledge` carries the digest-change confirmations the registry
   * demands when the permission/migration surface differs from what the channel serves.
   */
  promote(
    verticalSlug: string,
    channel: string,
    versionId: string,
    acknowledge?: PromotionAcknowledgement,
  ): Promise<void> {
    return this.post(
      `/verticals/${encodeURIComponent(verticalSlug)}/channels/${encodeURIComponent(channel)}/promote`,
      { versionId, ...(acknowledge ? { acknowledge } : {}) },
    );
  }

  /**
   * Delete a vertical + its versions and channels from the shared registry. Over the
   * service token this is a staff-level act, so the caller's ownership of the slug must
   * be checked FIRST (`assertOwnedFromCp`), same as `promote`. The plane refuses while any
   * scope still runs it — that refusal (naming the count) surfaces verbatim.
   */
  deleteVertical(verticalSlug: string): Promise<void> {
    return this.call<void>(`/verticals/${encodeURIComponent(verticalSlug)}`, { method: 'DELETE' });
  }

  /**
   * This tenant's operational-failure rows (#559 step 5) — why a deploy, preview, or
   * provision failed, newest first, each carrying the platform's own reference (#2540:
   * an upstream `reference = <id>` stays on a staff row the tenant pin never returns),
   * except a failed upload of the tenant's own bundle, which keeps the handle it was shown.
   * Tenant-pinned HERE: the service token has staff reach, so the
   * forced `tenantId` is this seam's narrowing, not the CP's builder rule. Tolerated
   * to empty against a plane predating the route (deploy skew).
   */
  async listOpsFailures(filter: OpsFailureRead = {}): Promise<OpsFailureEntry[]> {
    return (await this.readOpsFailures(filter)).entries;
  }

  /**
   * The same read, carrying whether it saw everything (`walkList`). A caller that
   * RANKS apps by what these rows say — the fleet rollup (#1238) — must be able to
   * tell "nothing is recorded" from "I did not reach the end of the record".
   */
  readOpsFailures(filter: OpsFailureRead = {}): Promise<ListRead<OpsFailureEntry>> {
    return this.walkList<OpsFailureEntry>(
      '/ops-failures',
      {
        vertical: filter.vertical,
        scopeId: filter.scopeId,
        operation: filter.operation,
        code: filter.code,
        since: filter.since,
        until: filter.until,
      },
      filter.limit,
    );
  }

  /**
   * The sweep record for this tenant (#1232), newest first — when each connection was
   * last swept and how it went, the recent-runs strip's data. Tenant-pinned and
   * deploy-skew-tolerant exactly as `listOpsFailures` above.
   */
  async listSweepRuns(filter: SweepRunRead = {}): Promise<SweepRunEntry[]> {
    return (await this.readSweepRuns(filter)).entries;
  }

  /** The same read, carrying whether it saw everything — `readOpsFailures`'s reason. */
  readSweepRuns(filter: SweepRunRead = {}): Promise<ListRead<SweepRunEntry>> {
    return this.walkList<SweepRunEntry>(
      '/sweep-runs',
      {
        kind: filter.kind,
        connectionId: filter.connectionId,
        scopeId: filter.scopeId,
        unit: filter.unit,
        outcome: filter.outcome,
        since: filter.since,
        until: filter.until,
      },
      filter.limit,
    );
  }

  /** One channel's promotion timeline, newest first — the rollback picker's data. */
  async channelHistory(
    verticalSlug: string,
    channel: string,
  ): Promise<Array<{ id: string; versionId: string; fromVersionId: string | null; actor: string; at: string }>> {
    try {
      return await this.listAll(
        `/verticals/${encodeURIComponent(verticalSlug)}/channels/${encodeURIComponent(channel)}/history`,
      );
    } catch {
      return [];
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
   * K-65 (#3539 part 3): what this install is told about its app's releases — what it runs, an
   * update applied within its major with K-33's badge, and a newer major it may move to. Null on a
   * plane that predates the read (deploy skew), which the app page shows as no notice.
   */
  async releaseNotice(scopeId: ScopeId): Promise<AppReleaseNotice | null> {
    try {
      return await this.call<AppReleaseNotice>(`/tenants/${this.tenantId}/scopes/${scopeId}/release-notice`);
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 404 && e.problemCode === undefined) return null;
      throw e;
    }
  }

  /**
   * K-65 (#3539 part 3): move this install from an earlier major onto the newest one, by the team's
   * choice. `major` is the one the team was shown; the plane refuses a newer one since.
   */
  adoptMajor(scopeId: ScopeId, major: number, opts?: { acknowledge?: BindAcknowledgement }): Promise<AdoptMajorResult> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/adopt-major`, {
      major,
      ...(opts?.acknowledge?.exportBreak ? { acknowledge: { exportBreak: true } } : {}),
    });
  }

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

  /**
   * Mint a tenant-scoped CI push token (control-plane-api push-token.ts) — the
   * credential the git-import setup writes into a customer repo's Actions secrets.
   * Pinned to this tenant like everything here: the minted token authenticates as a
   * BUILDER for this tenant only, so the repo's CI can push `<tenantSlug>/…` versions
   * (landing pending) and nothing else — never the platform service token. 501 from
   * the CP when push tokens are not configured there.
   */
  mintPushToken(): Promise<{ token: string; tenantSlug: string }> {
    return this.post('/push-tokens', { tenantId: this.tenantId });
  }

  /**
   * #2953: name the GitHub repository one-click setup wired as the vertical's project repository,
   * so the first push builds from it rather than creating a hosted one. The plane holds `slug` to
   * this tenant, the builder checks the repository is readable through the team's own connection,
   * and a project that already exists is kept as it is: the answer says which repository it holds.
   */
  associateRepository(slug: string, association: RepositoryAssociation): Promise<RepositoryAssociationResult> {
    return this.call(`/tenants/${this.tenantId}/verticals/${encodeURIComponent(slug)}/repository`, {
      method: 'PUT',
      body: JSON.stringify(association),
    });
  }

  /** Which repository the vertical's project builds from (#2953), read only: what a push is judged against. */
  async projectRepository(slug: string): Promise<ProjectRepositoryStatus> {
    const answer = await this.call<RepositoryAssociationResult>(`/tenants/${this.tenantId}/verticals/${encodeURIComponent(slug)}/repository`);
    return answer.status;
  }

  /**
   * Mirror a member's identity link into the shared directory (tenant-pinned).
   * The builder plane — `substrat login`'s whoami and the CLI push's session
   * auth — resolves `userId → tenants` against the SHARED plane's directory,
   * not this deployment's, so without this mirror an interactive push never
   * finds a workspace. Idempotent: re-linking the same member is a no-op.
   */
  linkIdentity(input: { provider: string; externalId: string; principal: PrincipalId; scopeId?: ScopeId }): Promise<void> {
    return this.call(`/tenants/${this.tenantId}/identities`, {
      method: 'PUT',
      body: JSON.stringify(input),
      idempotent: true,
    });
  }

  /**
   * Assign an already-DEFINED role to a principal in the shared directory (#1343),
   * at the TENANT node — which is what a team membership is, and all the route
   * offers. There is no `scopeId`: the whole node comes from the path, because a
   * node carrying a scope is written to that scope's DO with no tenant
   * cross-check below it, so accepting one here would be a cross-tenant write.
   *
   * Defining what a role MEANS stays off this seam deliberately — that is a
   * permission change, and the permission diff is a human checkpoint (D-22/D-29).
   */
  assignRole(input: { principalId: PrincipalId; roleKey: string }): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/role-assignments`, input);
  }

  /** Revoke an assignment — tombstoned (K-21), idempotent, so a retry is safe. */
  unassignRole(input: { principalId: PrincipalId; roleKey: string }): Promise<void> {
    return this.call(`/tenants/${this.tenantId}/role-assignments`, {
      method: 'DELETE',
      body: JSON.stringify(input),
      idempotent: true,
    });
  }

  /** Create an org under this tenant — the portal-customer grouping (§4.1). */
  createOrg(input: { id: string; slug: string; name: string }): Promise<void> {
    return this.post(`/tenants/${this.tenantId}/orgs`, input);
  }

  /** The tenant's orgs, as the shared directory holds them. */
  listOrgs(): Promise<Array<{ id: string; slug: string; name: string }>> {
    return this.call(`/tenants/${this.tenantId}/orgs`);
  }

  /**
   * What the SHARED directory currently links for this tenant (#1343) — the read
   * half of a seam that only ever had a write half. Without it the mirror's
   * completeness was unknowable from the dashboard: it wrote and never looked,
   * and its `catch` swallowed the failures. Retiring the local directory is a
   * live-data move, and a move cannot be planned against a belief.
   */
  listIdentityLinks(): Promise<IdentityLink[]> {
    return this.call(`/tenants/${this.tenantId}/identities`);
  }

  /** Sever the mirrored link (leave/remove/delete-team) — the inverse of `linkIdentity`. */
  unlinkIdentity(principal: PrincipalId): Promise<void> {
    return this.call(`/tenants/${this.tenantId}/identities/${principal}`, { method: 'DELETE', idempotent: true });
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

  /**
   * Keep the shared directory's DISPLAY name in step with the team's — what the CLI
   * shows in its workspace picker. Never the slug: registry ids key on it.
   */
  setTenantName(name: string): Promise<void> {
    return this.call(`/tenants/${this.tenantId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
  }

  // -- snapshots (preview-and-snapshots.md §3/§9) -----------------------------
  // Thin wrappers over the CP's orchestrated snapshot surface, tenant-pinned by
  // construction like everything else here. The CP does the data hop into the
  // app's own vertical deployment; the dashboard only ever sees directory rows.

  /** Fork an app's data into an archive scope; `expiresAt` opts into the GC sweep. */
  snapshotScope(scopeId: ScopeId, opts?: { expiresAt?: string }): Promise<{ id: string }> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/snapshots`, {
      ...(opts?.expiresAt ? { expiresAt: opts.expiresAt } : {}),
    });
  }

  /** The forks OF one scope — what the Snapshots tab lists. Newest first. */
  listSnapshots(scopeId: ScopeId): Promise<SnapshotRecord[]> {
    return this.call<SnapshotRecord[]>(`/tenants/${this.tenantId}/scopes/${scopeId}/snapshots`);
  }

  /** Reap one snapshot. The CP refuses anything that is not a fork (409). */
  deleteSnapshot(snapshotScopeId: ScopeId): Promise<void> {
    return this.call(`/tenants/${this.tenantId}/scopes/${snapshotScopeId}`, { method: 'DELETE' });
  }

  // -- per-PR previews (preview-and-snapshots.md §2/§9) -----------------------
  // The CP's builder-facing preview routes, reached over the service token: the
  // `x-substrat-tenant` header this class always sends resolves the bare vertical
  // slug to this tenant's `<tenantSlug>/<slug>` registry id (#417), so the webhook
  // DO speaks the same route CI's `substrat preview` does — no parallel surface.

  /** The live previews of a vertical (fork + PR version + `--<tag>` URL each). */
  listPreviews(verticalSlug: string): Promise<PreviewRecord[]> {
    return this.call<PreviewRecord[]>(`/verticals/${encodeURIComponent(verticalSlug)}/previews`);
  }

  /**
   * The app's environments in this tenant (D-83, #3648), production first, as the plane's
   * `GET /verticals/:slug/environments` answers them. The plane answers it to the vertical's
   * owner alone, as the preview routes; parsed, so a field that moved is a throw here rather
   * than a wrong switcher.
   */
  async listEnvironments(verticalSlug: string): Promise<AppEnvironmentView[]> {
    return z.array(appEnvironmentView).parse(await this.call<unknown>(`/verticals/${encodeURIComponent(verticalSlug)}/environments`));
  }

  /**
   * Give a named environment its own value for a declared setting, or stop delivering it with `null`
   * (D-83, #3530): the plane's `PUT`/`DELETE /verticals/:slug/environments/:name/settings/:key`. The plane
   * judges the key against the version the environment serves and answers the vertical's owner alone. A key
   * that version declares secret is sealed there, and the answer says `secret`, never the value.
   */
  setEnvironmentSetting(
    verticalSlug: string,
    name: string,
    key: string,
    value: string | null,
  ): Promise<{ name: string; key: string; set: boolean; changed: boolean; secret?: boolean; delivered?: boolean; note?: string }> {
    const path = `/verticals/${encodeURIComponent(verticalSlug)}/environments/${encodeURIComponent(name)}/settings/${encodeURIComponent(key)}`;
    return value === null
      ? this.call(path, { method: 'DELETE' })
      : this.call(path, { method: 'PUT', body: JSON.stringify({ value }), headers: { 'content-type': 'application/json' } });
  }

  /**
   * Create (or reuse, per `tag`) a preview of an already-pushed version — the builder
   * surface behind the dashboard's Previews/Environments panel. The browser doesn't build,
   * so it names an existing `versionId` rather than pushing a tree the way `substrat preview
   * create` does; everything else is the same route. `ttlHours: null` PINS it (a long-lived
   * test environment); `empty` provisions a clean-room scope when there is no prod to fork.
   */
  createPreview(
    verticalSlug: string,
    input: {
      tag: string;
      versionId: string;
      ttlHours?: number | null;
      empty?: boolean;
      sourceScopeId?: ScopeId;
      surface?: string;
      refresh?: boolean;
    },
  ): Promise<{
    scopeId: string;
    hostname: string;
    url: string;
    versionId: string;
    reused: boolean;
    /** What happened to the preview's login (#1704); absent from a plane that predates it. */
    auth?: PreviewAuth;
    notes?: string[];
  }> {
    return this.post(`/verticals/${encodeURIComponent(verticalSlug)}/previews`, input);
  }

  /** Reap one preview by tag. Idempotent on the CP: already-gone ⇒ `deleted: null`. */
  deletePreview(verticalSlug: string, tag: string): Promise<{ deleted: string | null }> {
    return this.call(`/verticals/${encodeURIComponent(verticalSlug)}/previews/${encodeURIComponent(tag)}`, {
      method: 'DELETE',
    });
  }

  /** When this app's migrations actually ran (#1236) — its schema history,
   *  newest first. Tolerated to empty against a plane predating the route. */
  /**
   * Null when the read FAILED, `[]` when the app genuinely has no migrations —
   * a distinction this swallowed until a review caught it. Both are real states:
   * a module may register `migrations: []`, and a deployment predating
   * `/internal/migrations` (or any transient plane fault) answers neither. Reading
   * empty as "unreadable" invented a cause; reading unreadable as empty hid one.
   */
  async appliedMigrations(
    scopeId: ScopeId,
  ): Promise<Array<{ moduleId: string; version: string; appliedAt: string | null; durationMs: number | null; rowsChanged: number | null }> | null> {
    try {
      return (await this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/migrations`)) ?? null;
    } catch {
      return null;
    }
  }

  /** The PITR bookmarks a scope recorded before its migration passes (#286) —
   *  the rewind points the deployments tab offers for a backout. */
  migrationBookmarks(
    scopeId: ScopeId,
  ): Promise<Array<{ bookmark: string; takenAt: string; pending: string[] }>> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/bookmarks`);
  }

  /** #286's backout: rewind a scope to a pre-migration bookmark — schema AND data,
   *  discarding every write since. The scope DO enforces the 24h freshness window. */
  rewindScope(scopeId: ScopeId, bookmark: string): Promise<{ rewindingTo: string }> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/rewind`, { bookmark });
  }

  // -- export / restore (preview-and-snapshots.md §8 — the dashboard half) ----
  // The CLI's `scope pull`/`scope restore` seam, reached tenant-pinned. The CP is
  // the gate on both: the export lands MASKED (this client never sends `?full=true` —
  // the break-glass stays a staff/CLI affordance) and jurisdiction-gated; the
  // restore is audited on the shared plane and delegated into the deployment that
  // actually serves the scope.

  /**
   * Everything one app holds about one person (D-74), unmasked for that person, with other people
   * in it masked by the plane. The plane records the request under the signed-in member's name.
   */
  subjectAccess(
    scopeId: ScopeId,
    subjectId: string,
    body: SubjectAccessBody,
  ): Promise<{ package: { kind: string } & Record<string, unknown>; receipt: SubjectAccessReceipt; html: string }> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/subjects/${encodeURIComponent(subjectId)}/access`, body);
  }

  /**
   * Every settings namespace one store of an app takes, each with its document, revision and the
   * driver's `status`, in one call (D-100). The plane refuses a binding the version the app runs does
   * not declare.
   */
  listStoreSettings(scopeId: ScopeId, binding: string): Promise<StoreSettingsList> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/stores/${encodeURIComponent(binding)}/settings`);
  }

  /** One namespace's document, its revision (both `null` when none is stored) and the driver's `status`. */
  readStoreSettings(scopeId: ScopeId, binding: string, namespace: string): Promise<StoreReadSettingsResult> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/stores/${encodeURIComponent(binding)}/settings/${encodeURIComponent(namespace)}`);
  }

  /**
   * Write one namespace's document as a compare-and-set on `ifRevision`. The plane records the write
   * on the admin log under the signed-in member's name, which is why this seam's token carries them.
   */
  writeStoreSettings(scopeId: ScopeId, binding: string, namespace: string, write: StoreSettingsWriteBody): Promise<StoreWriteSettingsResult> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/stores/${encodeURIComponent(binding)}/settings/${encodeURIComponent(namespace)}`, { method: 'PUT', body: JSON.stringify(write) });
  }

  /**
   * An app's daily model budget (D-97): the figure in force, the standing figure staff set, the raise
   * with its end, and `default`, the platform's figure while `bytesPerDay` is null.
   */
  modelBudget(app: string): Promise<ModelBudgetAnswer> {
    return this.call(`/tenants/${this.tenantId}/apps/${encodeURIComponent(app)}/model-budget`);
  }

  /**
   * Raise an app's daily model budget until a time at most seven days ahead (D-97), replacing any
   * raise in force, or end the raise now (`{ bytesPerDay: null }`). The plane records each change on
   * the admin log under the signed-in member's name, which is why this seam's token carries them.
   */
  raiseModelBudget(app: string, raise: { bytesPerDay: number; until: string } | { bytesPerDay: null }): Promise<ModelBudgetAnswer> {
    return this.call(`/tenants/${this.tenantId}/apps/${encodeURIComponent(app)}/model-budget`, { method: 'PUT', body: JSON.stringify(raise) });
  }

  /** The scope's data as a dump — always the masked form from this seam. */
  exportScope(scopeId: ScopeId): Promise<ScopeDump & { masked: boolean }> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/export`);
  }

  /**
   * Load a dump into the app's EXISTING scope, replacing its data wholesale.
   * tenantId/scopeId in the body are provenance; the URL says where it lands.
   * `opts.sourceScopeId` (#1869) is the uploaded file's own scope, sent as a separate hint for
   * the grant re-point only; the body's `tenantId`/`scopeId`, which pick the keys that open
   * sealed payloads, are unchanged by it.
   */
  restoreScope(
    scopeId: ScopeId,
    tables: ScopeDumpTable[],
    stores: ScopeStoreDump[],
    opts?: { sourceScopeId?: ScopeId },
  ): Promise<{ restored: string; tables: number; settingsDropped?: string[] }> {
    return this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/restore`, {
      tenantId: this.tenantId,
      scopeId,
      ...(opts?.sourceScopeId ? { sourceScopeId: opts.sourceScopeId } : {}),
      // boundary-lint-allow R6
      // Host-driving code, not module code: this is the app calling INTO a scope
      // from outside, so there is no operation whose instant to borrow. The value
      // is provenance on a dump ("when was this captured"), which is a real
      // wall-clock fact about the export, not a stamp on a row inside a transaction.
      capturedAt: new Date().toISOString(),
      // boundary-lint-end R6
      tables,
      stores,
    });
  }

  /** The hostnames bound to one scope (tenant-pinned) — the Domains list and
   *  the copy's preview URL. Full binding rows: the surface/canonical/status columns
   *  are exactly what the settings section renders. */
  listHostnames(scopeId: ScopeId): Promise<HostnameBindingRow[]> {
    const q = new URLSearchParams({ tenantId: this.tenantId, scopeId });
    return this.listAll<HostnameBindingRow>(`/hostnames?${q}`);
  }

  /**
   * Unbind one hostname FROM ONE OF THIS TENANT'S SCOPES. The CP's DELETE is
   * staff-wide over the service token, so the narrowing is here, like everything
   * else in this class: the hostname must appear in the pinned tenant's own scope's
   * bindings before the delete is sent — a foreign hostname reads as not bound,
   * never as deletable.
   */
  async unbindHostname(scopeId: ScopeId, hostname: string): Promise<void> {
    const own = await this.listHostnames(scopeId);
    if (!own.some((h) => h.hostname === hostname.toLowerCase())) {
      throw substratError('not_found', `hostname '${hostname}' is not bound to this app`);
    }
    return this.call(`/hostnames/${encodeURIComponent(hostname)}`, { method: 'DELETE' });
  }

  /**
   * Release EVERY hostname bound to one of this tenant's scopes — the delete-app
   * cleanup. The rows come from the tenant-pinned list, so the narrowing above holds
   * without a per-name re-check; the CP's DELETE releases a custom domain's Cloudflare
   * object too, so a name freed here can re-bind cleanly elsewhere.
   */
  async unbindScopeHostnames(scopeId: ScopeId): Promise<void> {
    for (const h of await this.listHostnames(scopeId)) {
      await this.call(`/hostnames/${encodeURIComponent(h.hostname)}`, { method: 'DELETE' });
    }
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
   * The version a scope RUNS, which is not always the one it is bound to. A scope on a serving
   * script (#286, one per major since K-65) runs what that script runs, and its bound version is only
   * a pointer the router does not dispatch on. The two part when `prod` moves back to an older
   * version and the pointer stays where it was, and then the pointer is the wrong thing to show as
   * running or to offer an update against. The release notice resolves the serving script. Without
   * one (a plane that predates it, a read that failed, or a version it could not name), this falls
   * back to the bound version, which is what the scope runs when it has no serving script.
   */
  async runningVersionId(scopeId: ScopeId): Promise<string | null> {
    const notice = await this.releaseNotice(scopeId).catch(() => null);
    return notice?.running?.versionId ?? this.boundVersionId(scopeId);
  }

  /**
   * The DIRECTORY's status for a scope — the platform's authoritative record, read
   * for reconciling the dashboard's own install row against it (#424 case 4: a
   * retried install can leave the dashboard row at 'provisioning' forever while the
   * directory has been 'active' all along). Carries the scope's `vertical` too — a
   * rebind-vertical moves a scope onto a different lineage and only the
   * directory knows (#389); the read-path reconcile heals the row's slug from it.
   * `null` when the scope can't be read — callers treat that as "unknown, change nothing". `strict`
   * throws a failed read instead, so `null` is then only a scope the directory does not hold (404).
   */
  async scopeStatus(
    scopeId: ScopeId,
    options: { strict?: boolean } = {},
  ): Promise<{ status: string; servingRef: string | null; vertical: string | null } | null> {
    try {
      const record = await this.call<
        { status: string; servingRef: string | null; vertical: string | null } | undefined
      >(`/tenants/${this.tenantId}/scopes/${scopeId}`);
      return record
        ? { status: record.status, servingRef: record.servingRef ?? null, vertical: record.vertical ?? null }
        : null;
    } catch (e) {
      if (options.strict && !(e instanceof ControlPlaneError && e.status === 404)) throw e;
      return null;
    }
  }

  /**
   * The tenant's scopes for one vertical — the Data tab's scope switcher (M4 of
   * multi-scope-manyfold.md). Tenant-pinned: the CP filters by (tenant, vertical) so this only
   * ever returns THIS tenant's scopes. A multi-scope vertical (e.g. Manyfold: one site per
   * scope) returns several; a single-scope app, just the one.
   */
  listScopes(vertical: string): Promise<Scope[]> {
    const q = new URLSearchParams({ tenantId: this.tenantId, vertical });
    return this.listAll<Scope>(`/scopes?${q}`);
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

  /** One scope of this tenant, whatever its status: an archived or reaped one keeps its row. Null where there is none. */
  async scopeRecord(scopeId: ScopeId): Promise<Scope | null> {
    try {
      return await this.call<Scope>(`/tenants/${this.tenantId}/scopes/${scopeId}`);
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Which of the tenant's OTHER apps may call into this scope, and where each stands
   * (#1706). Tenant-pinned like every call here, so a scope of another tenant fails closed
   * below the seam (K-3).
   *
   * A deployment that predates the route answers **501** and a hosted scope with no
   * delegation **503** — both surface as the `ApiError` they are rather than an empty list,
   * because "no app may call in here" and "this could not be read" are different answers and
   * only one of them is safe to show a tenant.
   */
  peerGrants(scopeId: ScopeId): Promise<PeerGrantsStatusEntry[]> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/peer-grants`);
  }

  /** All retained choices, including targets no longer declared by the current version. */
  peerBindings(scopeId: ScopeId): Promise<PeerBinding[]> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/peer-bindings`);
  }

  /** Set or clear the choice. A null target explicitly returns to slug resolution. */
  setPeerBinding(scopeId: ScopeId, vertical: string, targetScopeId: ScopeId | null): Promise<AuditedAnswer & { changed: boolean; previous: ScopeId | null }> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/peer-bindings`, {
      method: 'PUT', body: JSON.stringify({ vertical, targetScopeId }),
    });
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

  /** Move one peer's switch on a scope of this tenant (#1706). `reason` is required. */
  switchPeer(scopeId: ScopeId, vertical: string, to: 'on' | 'off', reason: string): Promise<PeerSwitchResult> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/peer-grants`, {
      method: to === 'off' ? 'DELETE' : 'POST',
      body: JSON.stringify({ vertical, reason }),
    });
  }

  /**
   * Where each cross-vertical edge of this tenant stands (#1705 PR 3), read live by the control
   * plane through the sweep's own reach. A failure surfaces as the `ApiError` it is: "no edge"
   * and "could not be read" are different answers.
   */
  crossVerticalEdges(focus?: ScopeId): Promise<EdgeHealthReport> {
    const q = focus ? `?scopeId=${focus}` : '';
    return this.call(`/tenants/${this.tenantId}/cross-vertical/edges${q}`);
  }

  /**
   * One page of this tenant's findings (#1748), most recently seen first; `cursor` is the previous
   * page's `nextCursor`. `null` on a plane predating the route (deploy skew), never an empty page:
   * an empty inbox says nothing is wrong, which a plane that cannot answer has not said. A plane
   * that predates PAGING answers `entries` alone (no `nextCursor` key at all, which is not the
   * `null` of a finished walk): there is no cursor to follow, since that plane would ignore it and
   * replay its first page forever. When such a plane returned a full page the list may be cut, and
   * `cut` says so, so a caller does not read it as a finished walk.
   */
  async listFindings(
    filter: { status?: FindingStatus; kind?: FindingKind; limit?: number; cursor?: string } = {},
  ): Promise<{ entries: FindingEntry[]; nextCursor: string | null; cut: boolean } | null> {
    const q = new URLSearchParams({ tenantId: this.tenantId });
    if (filter.status) q.set('status', filter.status);
    if (filter.kind) q.set('kind', filter.kind);
    if (filter.limit !== undefined) q.set('limit', String(filter.limit));
    if (filter.cursor !== undefined) q.set('cursor', filter.cursor);
    try {
      const page = await this.call<{ entries: FindingEntry[]; nextCursor?: string | null }>(`/findings?${q}`);
      const unpaged = page.nextCursor === undefined;
      return {
        entries: page.entries,
        nextCursor: page.nextCursor ?? null,
        cut: unpaged && page.entries.length >= (filter.limit ?? FINDINGS_LIMIT_DEFAULT),
      };
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * One page of this tenant's events from the Tier-2 lake (#1334), newest first. `null` while
   * the plane has no lake engine (its 501): "the lake is off" is not an empty history.
   */
  async lakeEvents(input: LakeEventsInput): Promise<LakeEventsPage | null> {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) if (value !== undefined) q.set(key, String(value));
    try {
      return await this.call<LakeEventsPage>(`/tenants/${this.tenantId}/lake/events?${q}`);
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 501) return null;
      throw e;
    }
  }

  /**
   * #3628: one trace through every hop it has in this tenant, read around `at` (the request's
   * time). `lake` asks for the events its calls emitted too, which the caller decides from the
   * reader's own permission. The plane says which source it did not read, so there is no 501 here.
   */
  trace(input: { traceId: string; at: string; lake: boolean }): Promise<TraceView> {
    const q = new URLSearchParams({ tenantId: this.tenantId, traceId: input.traceId, at: input.at });
    if (input.lake) q.set('events', 'lake');
    return this.call<TraceView>(`/observability/trace?${q.toString()}`);
  }

  /** A verdict on one of this tenant's findings: acknowledge, resolve, or reopen (#1748). */
  setFindingStatus(id: string, status: FindingStatusInput): Promise<FindingEntry> {
    return this.call(`/tenants/${this.tenantId}/findings/${encodeURIComponent(id)}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    });
  }

  /** This tenant's suppress rules (#1748), newest first; `active` keeps the unexpired ones. */
  async listFindingRules(active = false): Promise<FindingRuleEntry[]> {
    const q = active ? '?active=true' : '';
    return (await this.call<{ entries: FindingRuleEntry[] }>(`/tenants/${this.tenantId}/finding-rules${q}`)).entries;
  }

  /** Suppress with a rule: a scope plus an expiry (#1748). `kind` and `code` are the plane's to validate (#2401). */
  createFindingRule(
    input: Omit<FindingRuleInput, 'kind' | 'code'> & { kind?: string; code?: string },
  ): Promise<{ rule: FindingRuleEntry; suppressed: number }> {
    return this.post(`/tenants/${this.tenantId}/finding-rules`, input);
  }

  /** End a suppress rule now (#1748). */
  revokeFindingRule(ruleId: string): Promise<FindingRuleEntry> {
    return this.call(`/tenants/${this.tenantId}/finding-rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' });
  }

  /**
   * The replay lever on a consumer scope of this tenant (#1705 PR 3). The move carries its
   * acknowledgement literal, and the control plane refuses one without it in the words it stands for.
   */
  moveImportCursor(scopeId: ScopeId, move: ImportCursorMove): Promise<ImportCursorMoved> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/import-cursor`, {
      method: 'POST',
      body: JSON.stringify(move),
    });
  }

  /**
   * What one VERSION declares it calls (`substrat.calls`, #1706) — the caller's half of the
   * disclosure. `null` is a fact, not an absence of data: a version pushed before the
   * declaration existed is unenforced, and the UI must say that rather than "calls nothing".
   */
  async versionCalls(verticalSlug: string, versionId: string): Promise<string[] | null> {
    // Read off `/flow`, where `calls` rides beside `outbound` — the manifest is already
    // parsed there, and a sibling route would cost a second full parse for a field sitting
    // next to one this seam already fetches.
    const res = await this.call<{ calls?: string[] | null }>(
      `/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/flow`,
    );
    return res?.calls ?? null;
  }

  /**
   * Which apps of the tenant one VERSION lets act for a person in it (#3161, the module
   * manifests' `delegations`), read off `/flow` beside `calls`. `null` is "not known": a
   * version stored without the field, or a plane that does not serve it, which a caller must
   * keep apart from `[]`, a version that delegates to nobody. A failed read throws.
   */
  async versionDelegations(verticalSlug: string, versionId: string): Promise<ManifestDelegation[] | null> {
    const res = await this.call<{ delegations?: unknown }>(
      `/verticals/${encodeURIComponent(verticalSlug)}/versions/${encodeURIComponent(versionId)}/flow`,
    );
    return res?.delegations == null ? null : z.array(manifestDelegation).parse(res.delegations);
  }

  // -- read-only scope-DB introspection (§5.4 admin-query RPC; the Data tab) ---
  // Pinned to this tenant like every other call, so a scope id from another tenant
  // cannot be addressed — it fails closed below the seam (K-3) exactly as provisioning does.

  /** Every table in the scope's own database, with row counts. */
  listScopeTables(scopeId: ScopeId): Promise<ScopeTable[]> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/tables`);
  }

  /**
   * Facets over one app's outbox (#1239) — narrow, group, count. The erased-payload
   * rule lives in the kernel helper below the seam: a shredded event is counted
   * apart rather than folded into a "no value" bucket.
   */
  facetEvents(
    scopeId: ScopeId,
    input: { groupBy: string; field?: string; type?: string; since?: string; until?: string; limit?: number },
  ): Promise<EventFacetResult> {
    const q = new URLSearchParams();
    if (input.field !== undefined) q.set('field', input.field);
    else q.set('groupBy', input.groupBy);
    if (input.type !== undefined) q.set('type', input.type);
    // BOTH bounds, or the window is only half a window. `until` is the one parameter
    // whose loss is invisible: the query still succeeds and simply answers about a
    // wider slice than the caller asked about, which reads as a real distribution.
    if (input.since !== undefined) q.set('since', input.since);
    if (input.until !== undefined) q.set('until', input.until);
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/facets?${q}`);
  }

  /**
   * A bounded page of this scope's permission refusals (K-35).
   *
   * Exposed at the control plane since K-35 and read by nothing on this side until
   * now. It is the one failure signal the spine keeps for a vertical's OWN operations:
   * `_substrat_ops_failures` records control-plane routes (`deploy.upload`), a
   * different namespace entirely, and joining the two by operation name would be a
   * false join between two things that merely share a column name.
   */
  listDenials(scopeId: ScopeId, filter?: DenialFilter): Promise<PermissionDenial[]> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/denials${denialQuery(filter)}`);
  }

  /**
   * The same log, bucketed — read here for the two facts a page of rows cannot give:
   * `total` (how many the log holds, so a capped page knows it is capped) and
   * `windowOldestAt` (the log's own floor, filter ignored). The buckets are per
   * (actor, permission), which is the operator's question and not this one; a
   * per-operation aggregate is the follow-up, not a thing to fake from a page.
   */
  summarizeDenials(scopeId: ScopeId, filter?: DenialFilter): Promise<DenialSummary> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/denials/summary${denialQuery(filter)}`);
  }

  /**
   * What one event set off (#1237) — the forward twin of `eventCause`.
   *
   * `terminal` rides back untouched, as it does there: a tree that was walked whole
   * and one cut at the cap are the same shape, and only the flag separates them.
   */
  eventEffects(scopeId: ScopeId, input: { eventId: string; maxNodes?: number }): Promise<EffectsTree> {
    const q = new URLSearchParams({ eventId: input.eventId });
    if (input.maxNodes !== undefined) q.set('maxNodes', String(input.maxNodes));
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/effects?${q}`);
  }

  /**
   * Everything one call emitted (#1237) — the siblings neither walk reaches.
   *
   * `truncated` rides back untouched: "the call did this much" and "the call did more
   * than is shown" are the same list, and only the flag separates them.
   */
  invocationEvents(scopeId: ScopeId, input: { invocationId: string; limit?: number }): Promise<InvocationEvents> {
    const q = new URLSearchParams({ invocationId: input.invocationId });
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/invocation?${q}`);
  }

  /**
   * Every delivery in the scope that gave up (#1525), newest event first — the list the
   * walks can only reach one event at a time.
   */
  deadLetters(scopeId: ScopeId, input: { limit?: number; cursor?: string } = {}): Promise<Page<DeadLetter>> {
    const q = new URLSearchParams();
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    if (input.cursor !== undefined) q.set('cursor', input.cursor);
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/dead-letters?${q}`);
  }

  /**
   * The app's delivery-broker dead letter (#3474), with content: this credential is the tenant's own.
   * Null when the app runs no broker (the plane's 404). The caller checks `dashboard:manage-dead-letters` first.
   */
  async brokerDeadLetters(scopeId: ScopeId, query: BrokerDeadLettersQuery = {}): Promise<BrokerDeadLettersPage | null> {
    const q = new URLSearchParams();
    if (query.receiver !== undefined) q.set('receiver', query.receiver);
    if (query.limit !== undefined) q.set('limit', String(query.limit));
    try {
      return await this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/broker/dead-letters?${q}`);
    } catch (err) {
      if (err instanceof ControlPlaneError && err.status === 404) return null;
      throw err;
    }
  }

  /**
   * The app's delivery-broker queue (#3877), with each waiting message's content: this credential is
   * the tenant's own. Null when the app runs no broker. The caller checks the dead-letter permission first.
   */
  async brokerQueue(scopeId: ScopeId, query: BrokerQueueQuery = {}): Promise<BrokerQueuePage | null> {
    const q = new URLSearchParams();
    if (query.receiver !== undefined) q.set('receiver', query.receiver);
    if (query.limit !== undefined) q.set('limit', String(query.limit));
    try {
      return await this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/broker/queue?${q}`);
    } catch (err) {
      if (err instanceof ControlPlaneError && err.status === 404) return null;
      throw err;
    }
  }

  /** #3474: resend or discard one broker dead letter. The plane writes the admin-log row. */
  moveBrokerDeadLetter(scopeId: ScopeId, verb: 'resend' | 'discard', target: BrokerDeadLetterTarget): Promise<BrokerDeadLetterActionAnswer> {
    // Each path spelled out, so the credential's path pin can be read off this file (credential-reach.test.ts).
    return verb === 'resend'
      ? this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/broker/dead-letters/resend`, target)
      : this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/broker/dead-letters/discard`, target);
  }

  /** #3877: end a receiver's pause now, or make a waiting message due now. The plane writes the admin-log row. */
  moveBrokerQueue(
    scopeId: ScopeId,
    move: { verb: 'resume'; target: BrokerResumeTarget } | { verb: 'send-now'; target: BrokerSendNowTarget },
  ): Promise<BrokerQueueMoveAnswer> {
    // Each path spelled out, so the credential's path pin can be read off this file (credential-reach.test.ts).
    return move.verb === 'resume'
      ? this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/broker/queue/resume`, move.target)
      : this.post(`/tenants/${this.tenantId}/scopes/${scopeId}/broker/queue/send-now`, move.target);
  }

  /**
   * One event's causal chain (#1237) — "this record exists; what started that?"
   *
   * `terminal` rides back untouched: it is the difference between a chain that
   * reached its beginning and one that ran out of recorded trail, and a caller that
   * flattened it would present a fragment as the whole story.
   */
  eventCause(scopeId: ScopeId, input: { eventId: string; maxDepth?: number }): Promise<CauseChain> {
    const q = new URLSearchParams({ eventId: input.eventId });
    if (input.maxDepth !== undefined) q.set('maxDepth', String(input.maxDepth));
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/cause?${q}`);
  }

  /**
   * One record's event history (#1235) — `readHistory`'s answer, through the
   * platform. Cursor-paged rather than offset-paged, unlike the table read below:
   * the outbox pages by id, so an event arriving mid-walk cannot shift a page
   * boundary and duplicate or skip an entry.
   */
  entityHistory(
    scopeId: ScopeId,
    input: { entityType: string; entityId: string; limit?: number; cursor?: string },
  ): Promise<Page<HistoryEntry>> {
    const q = new URLSearchParams({ entityType: input.entityType, entityId: input.entityId });
    if (input.limit !== undefined) q.set('limit', String(input.limit));
    if (input.cursor !== undefined) q.set('cursor', input.cursor);
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/history?${q}`);
  }

  /** A bounded page of one table of the scope's database. */
  readScopeTable(
    scopeId: ScopeId,
    input: { table: string; limit: number; offset: number },
  ): Promise<ScopeTablePage> {
    const q = new URLSearchParams({ limit: String(input.limit), offset: String(input.offset) });
    return this.call(
      `/tenants/${this.tenantId}/scopes/${scopeId}/tables/${encodeURIComponent(input.table)}?${q}`,
    );
  }

  /** One read-only SQL statement against the scope's database — the console (#219). */
  queryScope(scopeId: ScopeId, sql: string): Promise<ScopeQueryResult> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/query`, {
      method: 'POST',
      body: JSON.stringify({ sql }),
    });
  }

  /** One entity's declared lifecycle replayed over the scope's outbox (#1744) — the process map. */
  lifecycleFlow(scopeId: ScopeId, input: LifecycleFlowInput): Promise<LifecycleFlowResult> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/lifecycle-flow`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  /** Calls per declared move per bucket over the scope's outbox (#1750) — Pulse's business rows. */
  operationSeries(scopeId: ScopeId, input: OperationSeriesInput): Promise<OperationSeriesResult> {
    return this.call(`/tenants/${this.tenantId}/scopes/${scopeId}/operation-series`, {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }
}
