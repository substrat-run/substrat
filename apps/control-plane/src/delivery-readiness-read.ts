/**
 * #3473 (K-74): one tenant's app, read for whether its delivery could leave the drain. Two answers,
 * kept apart because only one of them is evidence:
 *
 * - **configured**: what the switches, the scope's record and reach, and the serving version's
 *   recorded `platformBroker` say each scope's intents and lake are (`configuredPathsOf`, #3817).
 *   It says who is configured to ask first, never who ran anything.
 * - **evidence**: what the scope's own intent journal attributes. Only #3810's receipt does: a
 *   settled `provision-reconcile` intent's `result.deliveryPath`, `broker-kick` or `drain`, written
 *   only while the app was live. Every other kind, and every row from before #3810 or from while the
 *   app was not live, carries none, and is counted as `unattributed`, not guessed at. Only an install
 *   has any: a scope `isPrimaryScope` refuses (an archive, a fork, a preview) runs no reconcile and
 *   carries its source's journal, so its journal is not read and its evidence is not applicable,
 *   which is no gap. Its configured paths are still reported.
 *
 * Bounded and read-only: one tenant and one app, named by the caller; at most `READINESS_SCOPES_MAX`
 * scopes, each verified as the tenant's and the app's; at most `READINESS_EVIDENCE_ROWS` journal rows
 * per scope. Every read goes through a path that exists for another reader (the directory's scope,
 * reach, serving and version-manifest reads, and the scope journal's history read). Nothing is
 * written, no scope is drained, and no other tenant is read.
 *
 * Beside it, `evidenceByKind` accounts for every kind an install's journal settled: the newest
 * `READINESS_KIND_ROWS` settled intents, one more history read per install, grouped by kind. For
 * a team issuer this is its only journal read, restricted to `send-email`. A kind whose receipt writer records the path is counted by it: `provision-reconcile` (#3810),
 * every `connector:` kind, first-party and vertical-defined (#3834), and each kind in
 * `PATH_RECORDING_KINDS`.
 * Every other kind is listed with all its rows `unattributed` and says why; its result is not read, so
 * nothing is inferred from configuration or from a field no writer owns. What the window cannot see
 * is named in `omitted`. This block is additive: `evidence`, `verdict` and `coverage` mean what they
 * meant before it.
 *
 * Coverage is reported, not assumed: a scope limit, an evidence limit and a read that failed each
 * make the answer `incomplete`, and the reason says which. An app that is a team issuer (it provides
 * `oidc-issuer`, or the legacy `auth-server` slug) is `unsupported` unless, for every install read, the
 * control plane routes its mail to its broker (`issuerMailFor`) and the issuer itself says it holds the
 * live fence with both bindings bound (`GET /internal/delivery-mode`, K-74); then it is
 * `broker-configured`. The mail receipt alone reports past delivery and verifies no binding. Scopes on versions
 * that disagree about the platform's broker are `unknown` (`mixed`), as is anything the classifier cannot tell.
 */
import {
  ARCHIVE_SCOPE_KIND,
  CONNECTION_BIND_KIND,
  CONNECTION_UNBIND_KIND,
  CONNECTION_REVOKE_KIND,
  CONNECT_LINK_REVOKE_KIND,
  CONNECT_LINK_SEND_KIND,
  CONNECT_PROVIDER_KIND,
  CONNECT_CREDENTIAL_KIND,
  CONNECTOR_DISPATCH_KIND_PREFIX,
  MAIL_IN_ADDRESS_KIND,
  MODEL_USAGE_KIND,
  PEER_INVOKE_KIND,
  PROVISION_CHILD_KIND,
  PROVISION_RECONCILE_KIND,
  PROVISION_SIBLING_KIND,
  PROVISION_TENANT_KIND,
  SEND_EMAIL_KIND,
  SET_ENTITLEMENTS_KIND,
  SET_PAYMENT_STANDING_KIND,
  SWEEP_RUNS_KIND,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  verticalSlug,
  z,
  isUndecodablePlatformRequest,
  provisionReconcileResult,
  storedDeployManifest,
  type PlatformActorId,
  type PlatformRequestEntry,
  type IssuerDeliveryModeState,
  type PlatformRequestFilter,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { isPrimaryScope, runningVersionOf, type HostAdmin } from '@substrat-run/kernel';
import { deliveryBrokerSwitchesOf, type DeliveryBrokerMode } from './delivery-broker-switch.js';
import { configuredPathsOf, type ConfiguredPath, type FleetEntry, type RetirementSwitches } from './delivery-retirement-readiness.js';

/** Scopes read when the caller names none. */
export const READINESS_SCOPES_DEFAULT = 10;
/** The most scopes one read reaches, named or listed. */
export const READINESS_SCOPES_MAX = 25;
/** The overall time a read may spend asking for older journal pages, in milliseconds; the first page of each window is always asked. */
export const READINESS_DEADLINE_MS = 20_000;
/** The most journal rows read per scope: the newest settled `provision-reconcile` intents. */
export const READINESS_EVIDENCE_ROWS = 50;
/**
 * Pages one window may take (K-74). A journal read is newest first and one page is at most the rows above, so a
 * scope busier than a page used to be `limited` for good. Now older pages are asked for with `before` (the oldest id
 * of the page before), up to this many. Cost: at most `READINESS_PAGES` reads per window, two windows per install, so
 * 2 x 4 x 25 = 200 journal reads in the worst read, each bounded by one page; a scope that settles fewer rows than a
 * page costs the one read it cost before. A window that is still full at the last page is `limited`, as before.
 */
export const READINESS_PAGES = 4;
/**
 * The most Worker subrequests (journal and directory reads) one readiness read makes, for the scopes it reads: per scope
 * at most `2 * READINESS_PAGES` journal pages, plus `READINESS_OTHER_READS` (6: reach, serving, version manifest, the
 * deployment lookup for the journal, an issuer's delivery mode and its mail), plus the two listings (scopes,
 * verticals). 25 scopes: 25 x (8 + 6) + 2 = 352, under a paid Worker's 10,000 subrequests per
 * invocation (the free plan's 50 would not hold it).
 */
export const READINESS_OTHER_READS = 6;
export const READINESS_MAX_SUBREQUESTS = READINESS_SCOPES_MAX * (2 * READINESS_PAGES + READINESS_OTHER_READS) + 2;
/** The most journal rows read per scope for `evidenceByKind`: the newest settled intents of any kind. */
export const READINESS_KIND_ROWS = 50;

/**
 * Settled rows newest first, paged by `before` until a page comes back short (the whole journal was read) or
 * `READINESS_PAGES` pages are in. `limited` is true when more may remain. A deployment from before `before` answers
 * the newest page again: a row not older than the bound ends the walk as limited, and says so in `note`.
 */
async function readPaged(
  read: (f: PlatformRequestFilter) => Promise<PlatformRequestEntry[]>,
  filter: PlatformRequestFilter,
  pageRows: number,
  expired: () => boolean,
): Promise<{ rows: PlatformRequestEntry[]; limited: boolean; note: string | null }> {
  const rows: PlatformRequestEntry[] = [];
  let before: string | undefined;
  for (let page = 0; page < READINESS_PAGES; page++) {
    // One overall deadline: past it no page is asked for, the first of a window included, and the window is limited with its reason, so a slow
    // journal ends a read as a gap in the evidence rather than as a request that times out.
    if (expired()) return { rows, limited: true, note: page === 0 ? 'the read deadline passed; journal not read' : `the read deadline passed after ${rows.length} rows` };
    const got = await read({ ...filter, limit: pageRows, ...(before ? { before } : {}) });
    if (before && got.some((r) => r.id === null || r.id >= before!)) {
      return { rows, limited: true, note: 'the journal read does not page (this deployment ignores `before`)' };
    }
    rows.push(...got);
    if (got.length < pageRows) return { rows, limited: false, note: null };
    const oldest = got[got.length - 1]!.id;
    if (oldest === null) return { rows, limited: true, note: 'a row without an id ends the walk' };
    before = oldest;
  }
  return { rows, limited: true, note: null };
}

/**
 * The kinds whose control-plane handler records the drain's own `deliveryPath` in its settled
 * receipt, from the drain it ran in (`drainOneScope`), never from the payload: `provision-reconcile`
 * (#3810), a sent mail (`send-email`), a CP-less pass's landed schedule outcomes (`sweep-runs`), a
 * model host's recorded usage line (`model-usage`), a delivered peer call (`peer-invoke`), and the
 * provisioning family: a provisioned sibling or child, an archived scope, a managed tenant created or
 * its plan reconciled (`provision-sibling`, `provision-child`, `archive-scope`, `provision-tenant`,
 * `set-entitlements`), a team's card on file (`set-payment-standing`), and the relay writes a vertical asks for by writing (`connection-bind`,
 * `connection-unbind`, `connection-revoke`, `connect-link-revoke`, `mail-in-address`), and a mailed connect link
 * (`connect-link-send`, #3374 (b)). Every connector delivery records
 * it too (#3834), matched by prefix.
 */
export const PATH_RECORDING_KINDS = [
  PROVISION_RECONCILE_KIND,
  SEND_EMAIL_KIND,
  SWEEP_RUNS_KIND,
  MODEL_USAGE_KIND,
  PEER_INVOKE_KIND,
  PROVISION_SIBLING_KIND,
  PROVISION_CHILD_KIND,
  ARCHIVE_SCOPE_KIND,
  PROVISION_TENANT_KIND,
  SET_ENTITLEMENTS_KIND,
  SET_PAYMENT_STANDING_KIND,
  CONNECTION_BIND_KIND,
  CONNECTION_UNBIND_KIND,
  CONNECTION_REVOKE_KIND,
  CONNECT_LINK_REVOKE_KIND,
  MAIL_IN_ADDRESS_KIND,
  CONNECT_LINK_SEND_KIND,
] as const;

/**
 * Which receipt writer records a kind's `deliveryPath`: the kind's own, every connector's, or none.
 * `consent-page` is a kind no drain delivers (#3374): a `connect-provider` intent is settled `done` by
 * the platform's consent page when a person's browser redeems it, and a `connect-credential` one by
 * the platform's credential form when a person submits it (#3476); a drain only leaves a fresh one
 * alone or settles an expired one `failed`. No delivery path applies to it, so none is recorded or
 * read, and the reason says so rather than reading as a writer that records none.
 */
export type KindAttribution = (typeof PATH_RECORDING_KINDS)[number] | 'connector' | 'consent-page' | 'none';
const PATH_RECORDING: ReadonlySet<string> = new Set(PATH_RECORDING_KINDS);
export const attributionOfKind = (kind: string): KindAttribution =>
  PATH_RECORDING.has(kind)
    ? (kind as (typeof PATH_RECORDING_KINDS)[number])
    : kind.startsWith(CONNECTOR_DISPATCH_KIND_PREFIX)
      ? 'connector'
      : kind === CONNECT_PROVIDER_KIND || kind === CONNECT_CREDENTIAL_KIND
        ? 'consent-page'
        : 'none';

/** `KindEvidence.why` for a kind whose receipt writer records no delivery path. */
export const KIND_RECORDS_NO_PATH = "this kind's receipt records no delivery path; its rows are unattributed and its result is not read";

/** `KindEvidence.why` for `connect-provider`: settled by a person's visit to the consent page, never by a drain. */
export const KIND_SETTLED_BY_CONSENT_PAGE =
  'settled by the consent page a person visits, never by a drain or a broker kick: no delivery path applies to this kind, so its rows record none and its result is not read';

/** Why every row of a kind is unattributed, or null for a kind whose receipt records the path. */
const whyUnattributed = (attribution: KindAttribution): string | null =>
  attribution === 'none' ? KIND_RECORDS_NO_PATH : attribution === 'consent-page' ? KIND_SETTLED_BY_CONSENT_PAGE : null;

/** One kind's settled rows, as attributed by its own receipt writer. */
export interface KindEvidence {
  kind: string;
  attribution: KindAttribution;
  /** Settled (`done`) rows of this kind read. */
  settled: number;
  brokerKick: number;
  /**
   * D-90 (§5): delivered by the broker itself, not by a drain it asked for: a queued peer call the
   * broker's peer receiver delivered (`deliveryPath: 'broker'`). Absent from a report from before it.
   */
  broker: number;
  drain: number;
  /** No path recorded: a kind whose writer records none, or a row from before its writer did, or from while the app was not live. */
  unattributed: number;
  /** A row whose identity does not decode, or an attributing kind's result that does not parse. */
  unreadable: number;
  /** Null when the kind's writer records the path; otherwise why every row is unattributed. */
  why: string | null;
}

export interface ScopeKindEvidence {
  /** Settled intents read, newest first. For an issuer, only `send-email`. */
  read: number;
  /** `read` reached `READINESS_KIND_ROWS`: older rows were not read. */
  limited: boolean;
  kinds: KindEvidence[];
}

/**
 * A connector delivery's result (`{ eventId, deliveryPath? }`), a sent mail's (`{ sent, sender,
 * messageId, deliveryPath? }`), a sweep-runs landing's (`{ recorded, deliveryPath? }`), a model-usage
 * line's (`{ recorded, model, listUsd, deliveryPath? }`), a delivered peer call's (`{ invoked, result,
 * deliveryPath? }`), the provisioning family's (`{ scopeId, … }`, `{ archived, … }`, `{ tenantId, … }`)
 * and a relay write's (what its relay answered), each with `deliveryPath?`. Only the path is read.
 */
const pathReceipt = z.object({ deliveryPath: z.enum(['broker-kick', 'broker', 'drain']).optional() });

/** The capability a vertical declares to be a team issuer, and the slug rows pushed before it carry (`preview-auth.ts`). */
const OIDC_ISSUER = 'oidc-issuer';
const LEGACY_ISSUER_SLUG = 'auth-server';

/** An inactive install is judged as an install by its version, so it is listed beside the active ones; a reaped or provisioning scope is not. */
const LISTED_STATUSES = ['active', 'suspended', 'archiving', 'archived'] as const;

export class ReadinessNotFound extends Error {}

export interface ReadinessReadDeps {
  admin: Pick<HostAdmin, 'listVerticals' | 'listScopes' | 'getScopeRecord' | 'connectionReach' | 'verticalServing' | 'versionManifest'>;
  actor: PlatformActorId;
  /** The clock the deadline reads; the real one when absent. */
  now?: () => number;
  /** Overrides `READINESS_DEADLINE_MS`. */
  deadlineMs?: number;
  switches: RetirementSwitches;
  shipsLakeFromDrainObject: boolean;
  /** The scope's journal, through the deployment that serves it; undefined when none resolves. */
  journalFor(scope: Scope): Promise<{
    listPlatformRequestHistory(t: TenantId, s: ScopeId, f?: PlatformRequestFilter): Promise<PlatformRequestEntry[]>;
    /** K-74: an issuer's own word on its delivery mode, read without telling it anything; null from an issuer from before. */
    issuerDeliveryMode?(t: TenantId, s: ScopeId): Promise<IssuerDeliveryModeState | null>;
  } | undefined>;
  /**
   * K-74: whether the control plane routes this issuer scope's mail to its broker, as the drain decides
   * it (`issuerMail` on the scope's delivery). Absent: never, and an issuer stays `unsupported`.
   */
  issuerMailFor?(scope: Scope): Promise<boolean>;
}

export interface ReadinessQuery {
  tenantId: TenantId;
  app: string;
  /** Named scopes, each verified as the tenant's and the app's. Absent: the app's active scopes, up to `limit`. */
  scopeIds?: readonly ScopeId[];
  limit?: number;
}

export interface ScopeEvidence {
  /** Settled `provision-reconcile` intents read, newest first. */
  read: number;
  brokerKick: number;
  drain: number;
  /** No `deliveryPath`: settled before #3810, or while the app was not live. */
  unattributed: number;
  /** A row whose result does not parse, or whose identity does not decode. */
  unreadable: number;
  /** `read` reached `READINESS_EVIDENCE_ROWS`: older rows were not read. */
  limited: boolean;
}

export interface ScopeReadiness {
  scopeId: string;
  status: string;
  kind: string;
  primary: boolean;
  /** The mode a scope of this tenant and app is told; `off` for one that hands off nothing. */
  mode: DeliveryBrokerMode;
  /** The serving version's recorded decision: absent is `null`, a failed read is `unread`. */
  platformBroker: boolean | null | 'unread';
  /** Null when a read it needs failed. */
  configured: { environment: string | null; intents: ConfiguredPath; lake: ConfiguredPath } | null;
  /** Null for an issuer, for a scope whose journal is not evidence (`evidenceNotApplicable`), or when the journal could not be read. */
  evidence: ScopeEvidence | null;
  /**
   * Why this scope's journal is not evidence, or null when it is. Set for a scope that is not an
   * install (`isPrimaryScope`): an archive, a fork or a preview. No `provision-reconcile` intent of
   * one runs (the drain settles it inert, #2005, and the handler refuses it `not-an-install`), and
   * a copy carries its source's settled journal (`settleCopiedWork` settles only what was pending),
   * so a read would count the source's receipts a second time. Not a coverage gap: its journal is
   * not read, and its configured paths are reported as for any other scope.
   */
  evidenceNotApplicable: string | null;
  /**
   * The newest `READINESS_KIND_ROWS` settled intents, by kind. An issuer reads `send-email` only.
   * Null for a copy or when the read failed. `DeliveryReadiness.evidenceByKind.omitted` names the
   * reason. A failure of this window is independent of `errors`.
   */
  evidenceByKind: ScopeKindEvidence | null;
  errors: string[];
}

export type ConfiguredVerdict = 'broker-configured' | 'drain-required' | 'unknown' | 'unsupported' | 'incomplete';

export interface DeliveryReadiness {
  tenantId: string;
  app: string;
  issuer: boolean;
  /** What the configuration says, over the scopes read. Never evidence of who ran an intent. */
  verdict: ConfiguredVerdict;
  /** `mixed` when the scopes read run versions that disagree about the platform's broker. */
  adapters: 'uniform' | 'mixed';
  scopes: ScopeReadiness[];
  /** Attributed by #3810's receipt only, summed over the scopes read. */
  evidence: { kind: typeof PROVISION_RECONCILE_KIND; brokerKick: number; drain: number; unattributed: number; unreadable: number };
  /**
   * `configured` names what keeps `verdict` from covering the app (a scope limit, an active scope
   * left unnamed, a failed directory or version read): any makes it `incomplete`. `evidence` names what keeps the evidence from
   * covering the scopes read (an evidence limit, a journal that could not be read).
   */
  coverage: { complete: boolean; scopesRead: number; scopesListed: number; configured: string[]; evidence: string[] };
  /**
   * Each kind's rows summed over the scopes read, from each scope's newest `window` settled intents.
   * `omitted` names what this accounting does not see: rows that are not settled `done`, rows past a
   * full window, and scopes whose journal was not or could not be read. A kind absent here is not
   * evidence that it never ran. Not part of `coverage`, which keeps its meaning.
   */
  evidenceByKind: { window: number; kinds: KindEvidence[]; omitted: string[] };
}

/** `evidenceByKind.omitted`'s fixed lines: what one window of settled rows cannot account for. */
export const KIND_WINDOW_OMISSIONS = [
  'settled rows only: a pending, failed or cancelled intent carries no receipt and is not counted',
  `each install's newest ${READINESS_KIND_ROWS} settled intents of any kind: a kind absent from that window is not listed, which is not evidence that it never ran`,
] as const;

/** One window of settled rows, grouped by kind and attributed by each kind's own receipt writer. */
export function kindEvidenceOf(rows: readonly PlatformRequestEntry[]): KindEvidence[] {
  const byKind = new Map<string, KindEvidence>();
  for (const row of rows) {
    const kind = row.kind ?? '(undecodable)';
    const attribution = attributionOfKind(kind);
    let e = byKind.get(kind);
    if (!e) {
      e = { kind, attribution, settled: 0, brokerKick: 0, broker: 0, drain: 0, unattributed: 0, unreadable: 0, why: whyUnattributed(attribution) };
      byKind.set(kind, e);
    }
    e.settled += 1;
    if (isUndecodablePlatformRequest(row)) {
      e.unreadable += 1;
      continue;
    }
    // A kind no writer stamps, or no drain delivers: its result is never read, so no field in it is
    // taken for a path.
    if (whyUnattributed(attribution) !== null) {
      e.unattributed += 1;
      continue;
    }
    if (row.decodeError) {
      e.unreadable += 1;
      continue;
    }
    let path: 'broker-kick' | 'broker' | 'drain' | undefined;
    if (attribution === 'provision-reconcile') {
      const parsed = provisionReconcileResult.safeParse(row.result);
      if (!parsed.success) {
        e.unreadable += 1;
        continue;
      }
      path = parsed.data.deliveryPath;
    } else {
      // A delivery settled with no result at all records no path either.
      if (row.result === null || row.result === undefined) {
        e.unattributed += 1;
        continue;
      }
      const parsed = pathReceipt.safeParse(row.result);
      if (!parsed.success) {
        e.unreadable += 1;
        continue;
      }
      path = parsed.data.deliveryPath;
    }
    if (path === 'broker-kick') e.brokerKick += 1;
    else if (path === 'broker') e.broker += 1;
    else if (path === 'drain') e.drain += 1;
    else e.unattributed += 1;
  }
  return [...byKind.values()].sort((x, y) => (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0));
}

/** Kinds summed across scopes. */
function sumKinds(lists: readonly KindEvidence[][]): KindEvidence[] {
  const byKind = new Map<string, KindEvidence>();
  for (const e of lists.flat()) {
    const s = byKind.get(e.kind);
    if (!s) byKind.set(e.kind, { ...e });
    else {
      s.settled += e.settled;
      s.brokerKick += e.brokerKick;
      s.broker += e.broker;
      s.drain += e.drain;
      s.unattributed += e.unattributed;
      s.unreadable += e.unreadable;
    }
  }
  return [...byKind.values()].sort((x, y) => (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0));
}

/** The route's query: one tenant, one app, and either named scopes (`scopeId`, repeated) or a `limit`. */
export const readinessQuery = z
  .object({
    tenantId: tenantIdSchema,
    app: verticalSlug,
    scopeIds: z.array(scopeIdSchema).max(READINESS_SCOPES_MAX).optional(),
    limit: z.coerce.number().int().min(1).max(READINESS_SCOPES_MAX).optional(),
  })
  .refine((q) => !(q.scopeIds?.length && q.limit !== undefined), 'name scopes or a limit, not both');

/** Read off the URL: an empty or absent value is absent. */
export function readinessQueryOf(url: URL) {
  const scopeIds = url.searchParams.getAll('scopeId').filter((s) => s !== '');
  return readinessQuery.safeParse({
    tenantId: url.searchParams.get('tenantId') || undefined,
    app: url.searchParams.get('app') || undefined,
    ...(scopeIds.length > 0 ? { scopeIds } : {}),
    limit: url.searchParams.get('limit') || undefined,
  });
}

/**
 * The version's recorded `platformBroker`, read with the contract's own field schema rather than the
 * whole stored manifest: an old manifest that today's schema would refuse still says what it
 * recorded. Absent (no manifest, or no field) is `null`: pushed before the decision existed.
 */
async function platformBrokerOf(
  admin: Pick<HostAdmin, 'versionManifest'>,
  actor: PlatformActorId,
  app: string,
  versionId: string,
): Promise<{ platformBroker: boolean | null; handsOffReports: boolean; noKernelScope: boolean } | { error: string }> {
  try {
    const json = await admin.versionManifest(actor, app, versionId);
    if (json === null) return { platformBroker: null, handsOffReports: false, noKernelScope: false };
    const raw: unknown = JSON.parse(json);
    const field = (name: string) => (raw !== null && typeof raw === 'object' ? Reflect.get(raw, name) : undefined);
    const parsed = storedDeployManifest.shape.platformBroker.safeParse(field('platformBroker'));
    if (!parsed.success) return { error: `version ${versionId}: platformBroker is not a boolean` };
    return { platformBroker: parsed.data ?? null, handsOffReports: field('platformBrokerSweepHandOff') === true, noKernelScope: field('platformKernelScope') === false };
  } catch (e) {
    return { error: `version ${versionId}: ${reason(e)}` };
  }
}

/**
 * A journal read that answers 501 or 404 names the deployment, not the route (K-74). `mountPlatformSurface` serves
 * `/internal/platform-requests/history` (since 12 August 2026, #618), so an app answering 501 either pins a
 * `@substrat-run/vertical-host` from before that, or runs an entry that never mounts the platform surface (its own
 * entry, or a fixture) and ends in the `/internal/*` catch-all. An app made after the route is the second kind, and
 * pushing its version again would not change that. The code cannot tell the two apart from the answer, so the report
 * names both and gives the status; it stays an evidence gap.
 */
const journalReason = (e: unknown) => {
  const status = (e as { status?: unknown } | null)?.status;
  if (/too many subrequests/i.test(e instanceof Error ? e.message : String(e))) return 'the Worker subrequest limit was reached; read fewer scopes at once';
  return status === 501 || status === 404 ? `this deployment does not serve the journal read (answered ${status}): its vertical-host is from before the route, or its entry does not mount the platform surface at all` : reason(e);
};
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/**
 * `ScopeReadiness.evidenceNotApplicable` for an install that is not active: it runs nothing, so its journal says nothing
 * about its path. Its version decides, as on resume, and a version with the hand-off does not hold the pair.
 */
export const INACTIVE_INSTALL_EVIDENCE = 'an inactive install: its journal is not read, and its running version decides its path when it resumes';

/** `ScopeReadiness.evidenceNotApplicable` for an install whose version is recorded as carrying no kernel scope: it has no journal to read. */
export const NO_KERNEL_SCOPE_EVIDENCE = 'no kernel scope (recorded by the platform from the upload): it has nothing to deliver, so no journal is read';

/** `ScopeReadiness.evidenceNotApplicable` for a scope that is not an install. */
export const NOT_AN_INSTALL_EVIDENCE =
  "not an install (an archive, a fork or a preview): no provision reconcile runs in it, and a copy carries its source's journal";

/** The read. Throws `ReadinessNotFound` for an app not in the registry or a named scope not the tenant's app's. */
export async function readDeliveryReadiness(deps: ReadinessReadDeps, q: ReadinessQuery): Promise<DeliveryReadiness> {
  const clock = deps.now ?? Date.now;
  const until = clock() + (deps.deadlineMs ?? READINESS_DEADLINE_MS);
  const expired = () => clock() >= until;
  const { admin, actor } = deps;
  const registered = (await admin.listVerticals(actor)).find((v) => v.slug === q.app);
  if (!registered) throw new ReadinessNotFound(`no app ${q.app}`);
  const issuer = q.app.split('/').at(-1) === LEGACY_ISSUER_SLUG || (registered.provides?.includes(OIDC_ISSUER) ?? false);
  const configuredGaps: string[] = [];
  const evidenceGaps: string[] = [];
  const kindOmissions: string[] = issuer
    ? [KIND_WINDOW_OMISSIONS[0], `each issuer install's newest ${READINESS_KIND_ROWS} settled send-email intents: other kinds are not read`]
    : [...KIND_WINDOW_OMISSIONS];

  // The app's active scopes in the tenant, listed whichever way the scopes are chosen: a verdict
  // over fewer than all of them does not cover the app, whether the rest are past the limit or
  // simply not named.
  const listed = (await admin.listScopes(actor, { tenantId: q.tenantId, vertical: q.app, status: [...LISTED_STATUSES] }))
    .filter((s) => s.tenantId === q.tenantId && s.vertical === q.app)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const scopesListed = listed.length;
  let scopes: Scope[];
  if (q.scopeIds && q.scopeIds.length > 0) {
    const named = [...new Set(q.scopeIds)];
    if (named.length > READINESS_SCOPES_MAX) throw new RangeError(`at most ${READINESS_SCOPES_MAX} scopes`);
    scopes = [];
    for (const id of named) {
      // K-3: another tenant's scope, or another app's, is no record here, the same as one that does not exist.
      const rec = await admin.getScopeRecord(actor, q.tenantId, id);
      if (!rec || rec.tenantId !== q.tenantId || rec.vertical !== q.app) throw new ReadinessNotFound(`scope ${id} is not a scope of ${q.app} in tenant ${q.tenantId}`);
      scopes.push(rec);
    }
    const namedSet = new Set<string>(named);
    const unnamed = listed.filter((s) => !namedSet.has(s.id)).length;
    if (unnamed > 0) configuredGaps.push(`named ${listed.length - unnamed} of ${listed.length} active scopes`);
  } else {
    const limit = Math.min(Math.max(1, q.limit ?? READINESS_SCOPES_DEFAULT), READINESS_SCOPES_MAX);
    scopes = listed.slice(0, limit);
    if (listed.length > limit) configuredGaps.push(`scope limit: read ${limit} of ${listed.length} active scopes`);
    if (listed.length === 0) configuredGaps.push('no active scope of this app in this tenant');
  }

  // One serving read for the app: which version each scope runs (K-65's earlier majors included).
  let serving: Awaited<ReturnType<typeof admin.verticalServing>> = null;
  let servingError: string | undefined;
  try {
    serving = await admin.verticalServing(actor, q.app);
  } catch (e) {
    servingError = `serving pointer: ${reason(e)}`;
  }
  const brokerOf = new Map<string, Awaited<ReturnType<typeof platformBrokerOf>>>();
  const switches = deliveryBrokerSwitchesOf(deps.switches);
  const priorSwitches = deliveryBrokerSwitchesOf(deps.switches, false);

  const rows: ScopeReadiness[] = [];
  for (const scope of scopes) {
    const errors: string[] = [];
    const journalErrors: string[] = [];
    let reach: Awaited<ReturnType<typeof admin.connectionReach>> | undefined;
    if (!isPrimaryScope(scope) && scope.status === 'active') {
      try {
        reach = await admin.connectionReach(actor, q.tenantId, scope.id);
      } catch (e) {
        errors.push(`reach: ${reason(e)}`);
      }
    }
    let platformBroker: boolean | null | 'unread' = 'unread';
    let handsOffReports = false;
    let noKernelScope = false;
    if (servingError) errors.push(servingError);
    else {
      const versionId = runningVersionOf(scope, serving);
      if (versionId === null) platformBroker = null;
      else {
        // One read per version: scopes on the same version share its answer, and its failure.
        let read = brokerOf.get(versionId);
        if (!read) {
          read = await platformBrokerOf(admin, actor, q.app, versionId);
          brokerOf.set(versionId, read);
        }
        if ('error' in read) errors.push(read.error);
        else ({ platformBroker, handsOffReports, noKernelScope } = read);
      }
    }

    // K-74: issuer mail is the broker's only when the control plane routes it there AND the issuer says it
    // holds the live fence. Its word is read only when the first half holds, through its own deployment.
    let mail: { configured: boolean; acknowledged: boolean } | undefined;
    if (issuer && errors.length === 0 && deps.issuerMailFor) {
      try {
        const configuredMail = await deps.issuerMailFor(scope);
        let acknowledged = false;
        if (configuredMail) {
          const issuerJournal = await deps.journalFor(scope);
          const state = issuerJournal?.issuerDeliveryMode ? await issuerJournal.issuerDeliveryMode(q.tenantId, scope.id) : null;
          acknowledged = state?.issuerMailLive === true;
        }
        mail = { configured: configuredMail, acknowledged };
      } catch (e) {
        errors.push(`issuer mail: ${reason(e)}`);
      }
    }

    let configured: ScopeReadiness['configured'] = null;
    let mode: DeliveryBrokerMode = 'off';
    if (errors.length === 0) {
      const entry: FleetEntry = issuer
        ? { issuer: { tenantId: q.tenantId, app: q.app, ...(mail ? { mail } : {}) } }
        : { scope, ...(reach !== undefined ? { reach } : {}), ...(platformBroker !== null && platformBroker !== 'unread' ? { platformBroker } : {}), ...(noKernelScope ? { noKernelScope: true } : {}) };
      const knownServing = !scope.servingRef || serving?.ref === scope.servingRef || serving?.earlier?.some((major) => major.ref === scope.servingRef);
      // The rule `effectiveDeliveryOfScope` applies: live's `all` judges a production install alone, and asks more of it.
      const install = !issuer && isPrimaryScope(scope);
      const needs = switches.liveProofFor(q.tenantId, q.app, install);
      const eligible = install && platformBroker === true && knownServing && (needs !== 'leaves' || handsOffReports);
      const selected = eligible || needs === null ? switches : priorSwitches;
      const paths = configuredPathsOf(selected, entry, deps.shipsLakeFromDrainObject);
      configured = { environment: paths.environment, intents: paths.intents, lake: paths.lake };
      // The issuer is live where its mail is routed to its broker, as `deliveryOfScope` tells it.
      mode = issuer ? (mail?.configured ? 'live' : 'off') : paths.environment !== null ? selected.modeFor(q.tenantId, q.app) : 'off';
    }

    // Eligibility is the directory's rule, the one the reconcile handler and the drain apply, read
    // off the record the scope was verified by. A record that does not say it is a copy is read.
    const primary = isPrimaryScope(scope);
    const exemptInstall = !issuer && primary && scope.status === 'active' && noKernelScope;
    const evidenceNotApplicable = issuer ? null : !primary ? NOT_AN_INSTALL_EVIDENCE : scope.status !== 'active' ? INACTIVE_INSTALL_EVIDENCE : exemptInstall ? NO_KERNEL_SCOPE_EVIDENCE : null;
    let evidence: ScopeEvidence | null = null;
    let evidenceByKind: ScopeKindEvidence | null = null;
    if (exemptInstall) {
      // The platform recorded this version as carrying no kernel scope, read off its upload. A second, independent signal at run
      // time: a scope host that ANSWERS the journal read is a kernel scope the upload read missed. Seen as an error here, never silent.
      // An app with no kernel scope answers it with a refusal (501 or 404), or not at all.
      try {
        const probe = await deps.journalFor(scope);
        if (probe) {
          await probe.listPlatformRequestHistory(q.tenantId, scope.id, { limit: 1 });
          journalErrors.push('recorded as carrying no kernel scope, but its scope host answers the journal read: the upload may have carried one the platform could not see');
        }
      } catch {
        // The expected answer of an app with no kernel scope: nothing to deliver, nothing read.
      }
    } else if (primary && scope.status !== 'active') {
      kindOmissions.push(`scope ${scope.id}: journal not read: an inactive install, judged by its version`);
    } else if (primary) {
      let journal: Awaited<ReturnType<ReadinessReadDeps['journalFor']>> = undefined;
      try {
        journal = await deps.journalFor(scope);
        if (!journal) throw new Error('no deployment resolves for this scope');
        if (!issuer) {
          const paged = await readPaged((f) => journal!.listPlatformRequestHistory(q.tenantId, scope.id, f), { kind: PROVISION_RECONCILE_KIND, status: 'done' }, READINESS_EVIDENCE_ROWS, expired);
          const settled = paged.rows;
          if (paged.note) journalErrors.push(paged.note);
          evidence = { read: settled.length, brokerKick: 0, drain: 0, unattributed: 0, unreadable: 0, limited: paged.limited };
          for (const row of settled) {
            const result = isUndecodablePlatformRequest(row) || row.decodeError ? undefined : provisionReconcileResult.safeParse(row.result);
            if (!result?.success) evidence.unreadable += 1;
            else if (result.data.deliveryPath === 'broker-kick') evidence.brokerKick += 1;
            else if (result.data.deliveryPath === 'drain') evidence.drain += 1;
            else evidence.unattributed += 1;
          }
        }
      } catch (e) {
        if (issuer) kindOmissions.push(`scope ${scope.id}: journal: ${journalReason(e)}`);
        else journalErrors.push(`journal: ${journalReason(e)}`);
      }
      // A separate window with its own failure accounting. The issuer only journals mail here.
      if (journal) {
        try {
          const paged = await readPaged((f) => journal!.listPlatformRequestHistory(q.tenantId, scope.id, f), { ...(issuer ? { kind: SEND_EMAIL_KIND } : {}), status: 'done' }, READINESS_KIND_ROWS, expired);
          const recent = paged.rows;
          evidenceByKind = { read: recent.length, limited: paged.limited, kinds: kindEvidenceOf(recent) };
          if (paged.note) kindOmissions.push(`scope ${scope.id}: ${paged.note}`);
          if (evidenceByKind.limited) kindOmissions.push(`scope ${scope.id}: window full, older settled intents not read`);
        } catch (e) {
          kindOmissions.push(`scope ${scope.id}: journal: ${journalReason(e)}`);
        }
      } else if (!issuer) kindOmissions.push(`scope ${scope.id}: journal not read`);
    } else {
      kindOmissions.push(`scope ${scope.id}: journal not read: not an install`);
    }
    if (errors.length > 0) configuredGaps.push(`scope ${scope.id}: ${errors.join('; ')}`);
    if (journalErrors.length > 0) evidenceGaps.push(`scope ${scope.id}: ${journalErrors.join('; ')}`);
    if (evidence?.limited) evidenceGaps.push(`scope ${scope.id}: evidence limit, read the newest ${evidence.read} settled ${PROVISION_RECONCILE_KIND} intents`);
    rows.push({ scopeId: scope.id, status: scope.status, kind: scope.kind, primary, mode, platformBroker, configured, evidence, evidenceNotApplicable, evidenceByKind, errors: [...errors, ...journalErrors] });
  }

  const decided = rows.filter((r) => r.platformBroker !== 'unread').map((r) => r.platformBroker === true);
  const adapters = new Set(decided).size > 1 ? 'mixed' : 'uniform';
  const paths = rows.flatMap((r) => (r.configured ? [r.configured.intents, r.configured.lake] : []));
  // K-74: an issuer is `broker-configured` only when every install's mail is the broker's (configured and
  // acknowledged) with nothing missing; otherwise `unsupported`, as before.
  const verdict: ConfiguredVerdict = issuer
    ? configuredGaps.length === 0 && rows.length > 0 && rows.every((r) => r.configured?.intents.path === 'broker')
      ? 'broker-configured'
      : 'unsupported'
    : configuredGaps.length > 0 || rows.length === 0
      ? 'incomplete'
      : adapters === 'mixed' || paths.some((p) => p.path === 'unknown' || p.path === 'unsupported')
        ? 'unknown'
        : paths.some((p) => p.path === 'drain')
          ? 'drain-required'
          : 'broker-configured';
  const sum = (k: 'brokerKick' | 'drain' | 'unattributed' | 'unreadable') => rows.reduce((n, r) => n + (r.evidence?.[k] ?? 0), 0);
  return {
    tenantId: q.tenantId,
    app: q.app,
    issuer,
    verdict,
    adapters,
    scopes: rows,
    evidence: { kind: PROVISION_RECONCILE_KIND, brokerKick: sum('brokerKick'), drain: sum('drain'), unattributed: sum('unattributed'), unreadable: sum('unreadable') },
    coverage: {
      complete: configuredGaps.length === 0 && evidenceGaps.length === 0,
      scopesRead: rows.length,
      scopesListed,
      configured: configuredGaps,
      evidence: evidenceGaps,
    },
    evidenceByKind: { window: READINESS_KIND_ROWS, kinds: sumKinds(rows.map((r) => r.evidenceByKind?.kinds ?? [])), omitted: kindOmissions },
  };
}
