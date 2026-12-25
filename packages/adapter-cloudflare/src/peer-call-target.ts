import {
  connectionReachIn,
  contractListOf,
  ENVIRONMENT_SCRIPT_JOIN_SQL,
  environmentPeerPairIn,
  environmentPeerRecordingIn,
  environmentPeerResolutionIn,
  environmentPreviewOfScopeIn,
  isPrimaryScopeRow,
  peerBindingFor,
  peerVerticalSpellings,
  peopleMasterAppIn,
  peopleMasterUnbound,
  type HeldPeerBinding,
  resolveNamedPeerScopeFrom,
  resolvePeerInstanceFrom,
  samePeerVertical,
  SCRIPT_SERVING_VERSION_SQL,
  type PeerTenant,
  type SwitchSql,
} from '@substrat-run/kernel';
import { appDependenciesOf, contractBindingFor, contractTargetOf, type ContractBindingPick, type ConnectionReach, type ScopeId, type ScopeStatus, type TenantId } from '@substrat-run/contracts';

/**
 * The directory's answer to "may this caller place a peer call to `vertical`, and to which
 * instance" (#1706), as one function over the directory's tables. `ControlPlaneDO.peerCallTarget`
 * answers the router with it, and the routing read model (#3395, K-72) publishes from it, so the
 * entry the router reads from KV and the answer it would have had from the directory are computed
 * by the same code: there is no second copy of the rule to drift.
 */

/** One candidate instance of a vertical in a tenant (#1706), with what it dispatches as. */
export interface PeerCandidateRow {
  scope_id: string;
  tenant_id: string;
  vertical: string | null;
  status: string;
  kind: string | null;
  forked_from: string | null;
  deployment_ref: string | null;
  outbound_json: string | null;
  calls_json: string | null;
}

/** Where the CALLER stands: usable, or the one reason it is not (#1706). */
export type PeerCallerState = 'ok' | 'unknown' | 'not-primary' | 'inactive';

/** What `peerCallTarget` answers: the caller's standing, and the resolved target (or why not). */
export interface PeerCallTargetRow {
  /**
   * `tenantSlug`: the directory's slug for the caller's tenant (#2252), for the target's door.
   * `environment` (D-83, #3530 step 5): the named environment the caller is the scope of, absent for
   * an install. Present, the target is that environment's pair of the target app, or nothing.
   * `pair`: the environment of the target app a person paired it with (`setEnvironmentPeerPair`), only
   * when there is one; absent, the pair is the environment of its own name.
   * `reach` (#3491, D-83): the caller's `connectionReachIn`, present exactly beside `environment`. A peer
   * call ignores it; a relay is carried only from `own`, the one scope that runs a broker, so an
   * environment given no connections, or taken back to none, sends nothing.
   */
  caller: {
    state: PeerCallerState; status: string | null; tenantSlug: string | null; environment?: string; pair?: string; reach?: ConnectionReach;
    /** D-88: when the caller's tenant's serving hold lapses; absent when it is not held. Caller and target are one tenant. */
    heldUntil?: string;
  };
  /**
   * `master-unbound` (K-63): the target is the caller's people master, and the tenant did not bind it as
   * one (`peer_bindings.people`). Never published. A router from before reads it as no target, a refusal.
   */
  outcome: 'resolved' | 'not-installed' | 'ambiguous' | 'bound-unavailable' | 'master-unbound';
  /** How many live instances, when `ambiguous`. Zero otherwise. */
  count: number;
  target: PeerCandidateRow | null;
  /**
   * D-83 (#3530): the recording a named environment's call to an app with no pair is answered from
   * (`environmentPeerRecordingIn`). Set only for a router that asked (`recorded`), only beside
   * `not-installed` for an environment's caller, and only when the environment was given one. Never
   * published: the read model holds no environment's answer. JSON text, as `outbound_json` is, so the
   * row stays a type Durable Object RPC carries; the resolver parses it (`peerRecording`).
   */
  recorded?: string;
  /**
   * #3707: set by `ControlPlaneDO.peerCallTarget` alone, and only when the router asked (`explain`,
   * which `PEER_READ_MODEL=on` alone sends) and the call is residency-pinned (K-36), so that router can
   * say why the answer is the directory's. `readPeerCallTarget` never sets it: the read model's rows stay as they were.
   */
  pinned?: true;
  /**
   * D-96 (#3436): the target was reached only as the install whose call the caller is serving
   * (`serving`), so the caller may ask it the person contract's questions and nothing more. Never
   * published: the read model holds no serving answer.
   */
  asks?: 'person';
  /**
   * D-96: the registry says one owner holds both the caller's app and the resolved target's
   * (`verticals.owner_tenant`, equal and not null), so a call carrying a person's token may write
   * there directly. Set only for a resolved target. A platform-owned app (no owner) is never one
   * owner with anything: a row from before the column was written has none either, whoever pushed it.
   * An app's owner is set when it is registered and never moves while a scope runs it (a slug is
   * deleted only once nothing runs it), so a published answer cannot outlive it.
   */
  oneOwner?: true;
  /** D-96: the resolved plugin's people binding names the calling install, as read by the publisher. */
  boundHost?: true;
  /**
   * D-89: for a call naming a contract, each member of it the resolved target's running version offers,
   * with the operation it offers it through. Absent for a call naming an app. The router maps the
   * call's member with it, so the caller names neither the app nor its operations.
   */
  operations?: Record<string, string>;
  /** D-89: on an `ambiguous` answer to a call naming a contract, the installs it is bound to, each named. Never published. */
  boundTo?: string[];
}

/**
 * The members of `contract` an offer list (a stored model's `offers`, as JSON text) maps to operations.
 * Read loosely: a push held the model to its schema before it was stored, and a member that is not the
 * shape is left out rather than failing the read.
 */
export function offeredOperationsOf(offersJson: string | null, contract: string): Record<string, string> {
  const operations: Record<string, string> = {};
  if (!offersJson) return operations;
  try {
    const offer = (JSON.parse(offersJson) as Record<string, { operations?: Record<string, { operation?: unknown }> }> | null)?.[contract];
    for (const [member, entry] of Object.entries(offer?.operations ?? {})) {
      if (typeof entry?.operation === 'string') operations[member] = entry.operation;
    }
  } catch {
    // unparseable: no member is offered
  }
  return operations;
}

/**
 * What the read model needs beside the answer, and the router never sees: where the target's
 * dispatch comes from (a serving script takes its vertical's serving policy, which the read model
 * keeps under its own key), and whether either scope is residency-pinned (K-36).
 */
export interface PeerCallTargetSource {
  /** The resolved target's `scopes.serving_ref`, and its bound version's own script. */
  target: { serving_ref: string | null; version_ref: string | null } | null;
  /** The caller or the resolved target is jurisdiction-pinned, or holds a region-pinned hostname. */
  pinned: boolean;
}

/** The kernel's two-method handle over the directory's storage, for its environment rules. This read never writes. */
const readSql = (sql: SqlStorage): SwitchSql => ({
  all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
  run: () => {
    throw new Error('readPeerCallTarget is a read');
  },
});

/**
 * K-63: the app the caller's running version takes its people from, or null. Read from the version its
 * script runs, as its `calls` are (an earlier major's, on one). Read for every caller answered in its own
 * tenant outside a named environment.
 */
function callerPeopleMaster(sql: SqlStorage, callerScopeId: string): string | null {
  const row = sql
    .exec(
      `SELECT CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL THEN json_extract(sv.manifest_json, '$.people')
                   ELSE json_extract(vv.manifest_json, '$.people') END AS people_json,
              CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL THEN json_extract(sv.manifest_json, '$.dependencies')
                   ELSE json_extract(vv.manifest_json, '$.dependencies') END AS dependencies_json
         FROM scopes s
         LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
         LEFT JOIN verticals vr ON vr.slug = s.vertical
         LEFT JOIN vertical_versions sv ON sv.id = ${SCRIPT_SERVING_VERSION_SQL}
         ${ENVIRONMENT_SCRIPT_JOIN_SQL}
        WHERE s.scope_id = ?`,
      callerScopeId,
    )
    .toArray()[0] as { people_json: unknown; dependencies_json: unknown } | undefined;
  const parsed = (v: unknown): unknown => {
    if (typeof v !== 'string') return undefined;
    try {
      return JSON.parse(v);
    } catch {
      return undefined;
    }
  };
  return appDependenciesOf({ people: parsed(row?.people_json), dependencies: parsed(row?.dependencies_json) }).people?.master ?? null;
}

type CallerBinding = HeldPeerBinding & { contracts: string | null; people?: number | null };

/**
 * K-63: the app the caller takes its people from, as its master's name reaches it in `tenant`
 * (`peopleMasterAppIn`), or null for none.
 */
function callerMasterApp(sql: SqlStorage, tenant: PeerTenant, callerScopeId: string, bindings: readonly CallerBinding[]) {
  const master = callerPeopleMaster(sql, callerScopeId);
  if (!master) return null;
  const rows = sql
    .exec(
      `SELECT scope_id, tenant_id, vertical, status, kind, forked_from, parent_scope_id, scope_type, created_at
         FROM scopes WHERE tenant_id = ? AND vertical IN (SELECT value FROM json_each(?))`,
      tenant.id,
      JSON.stringify(peerVerticalSpellings(master, tenant.slug)),
    )
    .toArray() as unknown as Array<{
      scope_id: string; tenant_id: string; vertical: string | null; status: string; kind: string | null;
      forked_from: string | null; parent_scope_id: string | null; scope_type: string | null; created_at: string;
    }>;
  const pick = bindings.find((b) => b.people === 1 && samePeerVertical(b.vertical, master, tenant.slug));
  const app = peopleMasterAppIn(
    rows.map((r) => ({
      id: r.scope_id as ScopeId,
      tenantId: r.tenant_id as TenantId,
      vertical: r.vertical,
      status: r.status as ScopeStatus,
      kind: r.kind ?? '',
      forkedFrom: (r.forked_from as ScopeId | null) ?? null,
      parentScopeId: (r.parent_scope_id as ScopeId | null) ?? null,
      ...(r.scope_type ? { scopeType: r.scope_type } : {}),
      createdAt: r.created_at,
    })),
    tenant,
    master,
    pick,
  );
  return { master, app, pick };
}

/** D-96: two apps of one owner, as the registry says it. No owner is the platform's, or a row from before the column: one owner with nothing. */
const oneOwner = (caller: string | null, target: string | null): boolean => caller !== null && caller === target;

/** A jurisdiction that pins storage, which KV cannot honour (K-36). `global` pins nothing. */
const isPinned = (jurisdiction: string | null): boolean => jurisdiction !== null && jurisdiction !== 'global';

/** Any active hostname of the scope is region-pinned. */
const PINNED_HOSTNAME = (scope: string) =>
  `EXISTS (SELECT 1 FROM hostnames WHERE scope_id = ${scope} AND status = 'active' AND region IS NOT NULL)`;

/**
 * Everything the router needs to place ONE peer call (#1706), in two SQL reads, because this sits
 * on a request path, plus K-63's: one for the caller's people master, and one for that master's installs
 * when the caller's version names one (`callerMasterApp`). The caller's bindings and the tenant's slug join the caller read, so even an unbound
 * singleton adds no round trip. The caller's record is what decides whether it may call at all —
 * live, primary, and the vertical it claims — and it is read HERE rather than inferred from
 * routing, so this path does not inherit #1713. The target side applies the kernel's one rule
 * (`resolvePeerInstanceFrom`), the same rule the pure host and the local broker apply.
 */
/**
 * The peer bindings a named environment's app holds through its installs (live, primary): what a
 * contract call from one of its environments goes through (D-89, D-83). The install each names is the
 * install's, never the environment's, so it is left out: the pair rule resolves the target by app.
 */
function installBindingsOfApp(sql: SqlStorage, tenantId: string, vertical: string): { vertical: string; contracts: string[]; invalidated: boolean }[] {
  return (sql
    .exec(
      `SELECT b.vertical, b.invalidated, b.contracts, s.kind, s.forked_from
         FROM peer_bindings b JOIN scopes s ON s.scope_id = b.caller_scope_id AND s.tenant_id = b.tenant_id
        WHERE b.tenant_id = ? AND s.vertical = ? AND s.status = 'active'`,
      tenantId, vertical,
    )
    .toArray() as unknown as { vertical: string; invalidated: number; contracts: string | null; kind: string | null; forked_from: string | null }[])
    .filter(isPrimaryScopeRow)
    .map((r) => ({ vertical: r.vertical, contracts: contractListOf(r.contracts), invalidated: Number(r.invalidated) === 1 }));
}

export function readPeerCallTarget(
  sql: SqlStorage,
  tenantId: string,
  callerScopeId: string,
  callerVertical: string,
  /**
   * The target as the call names it: an app's slug, or a contract (D-89), which stands for the app
   * the caller's install is bound to for it and reaches nothing when it is bound to none.
   */
  targetName: string,
  /**
   * D-83 (#3530 step 5): answer a named environment's caller with its pair. Only a router that
   * dispatches such a pair as a scope that is no install asks for it; without it, an environment's
   * caller is `not-primary`, as every preview's is, so a router from before cannot dispatch a pair as
   * an install whichever is deployed first.
   */
  opts?: {
    environments?: boolean;
    /**
     * D-83 (#3530): hand a named environment with no pair the recording it was given for the target
     * app. Only a router switched to answer from it asks (`ENVIRONMENT_RECORDED_PEER_CALLS`); without
     * it, such a caller is refused as before, so a directory or a router from before answers nothing new.
     */
    recorded?: boolean;
    /**
     * D-96: the scope the call names. The answer is that scope or `not-installed`, never another one:
     * a named environment's caller may name its pair and nothing else, so no environment reaches
     * production by naming it.
     */
    scopeId?: string;
    /**
     * D-96 (#3436): the install whose call the caller is serving, as the router recorded it. A call
     * naming exactly it reaches it as a person question (`asks`) when nothing else lets the caller name it.
     */
    serving?: string;
    /** D-96: extra write facts for the peer read model, computed off the person call's path. */
    publishWriteFacts?: boolean;
    /**
     * D-89 with D-83: a named environment's call naming a contract goes through the binding its app's
     * install holds for it, and then reaches that app's pair. Only while the directory binds environments
     * for contracts (`environmentBindingsHeld`); otherwise such a call reaches nothing.
     */
    environmentBindings?: boolean;
  },
): { row: PeerCallTargetRow; source: PeerCallTargetSource } {
  const caller = sql
    .exec(
      `SELECT s.tenant_id, s.vertical, s.status, s.kind, s.forked_from, s.jurisdiction,
              ${PINNED_HOSTNAME('s.scope_id')} AS has_pinned_hostname,
              t.status AS tenant_status, t.serving_held_until,
              (SELECT json_group_array(json_object('vertical', vertical, 'targetScopeId', target_scope_id, 'invalidated', json(iif(invalidated = 1, 'true', 'false')), 'contracts', contracts, 'people', people))
                 FROM (SELECT * FROM peer_bindings WHERE tenant_id = s.tenant_id AND caller_scope_id = s.scope_id ORDER BY vertical)) AS bindings_json,
              (SELECT slug FROM tenants WHERE tenant_id = ?) AS peer_tenant_slug,
              (SELECT owner_tenant FROM verticals WHERE slug = s.vertical) AS owner_tenant
         FROM scopes s
         LEFT JOIN tenants t ON t.tenant_id = s.tenant_id
        WHERE s.scope_id = ?`,
      tenantId,
      callerScopeId,
    )
    .toArray()[0] as
    | {
        tenant_id: string; vertical: string | null; status: string; tenant_status: string | null; kind: string | null;
        forked_from: string | null; jurisdiction: string | null; has_pinned_hostname: number;
        bindings_json: string; peer_tenant_slug: string | null;
        serving_held_until: string | null;
        owner_tenant: string | null;
      }
    | undefined;
  // No caller row is refused below ('unknown'); its candidates are then read exactly.
  const tenant: PeerTenant = { id: tenantId as TenantId, slug: caller?.peer_tenant_slug ?? null };
  const bindings = JSON.parse(caller?.bindings_json ?? '[]') as CallerBinding[];
  // D-89: a contract stands for the app the caller's install is bound to for it (`contractBindingFor`, the
  // rule every resolver shares), and for nothing else: with no such binding the contract's own spelling is
  // read as the app, which no install has. A named environment's scope holds no rows of its own: its
  // bindings are derived from its app's installs (`scopeContractBindingsIn`), so it reads theirs and the
  // pair rule below then reaches that app's pair, never its install.
  const contract = contractTargetOf(targetName);
  const environmentCaller = contract !== null && opts?.environments === true && caller !== undefined &&
    caller.tenant_id === tenantId && !isPrimaryScopeRow(caller);
  const contractPick: ContractBindingPick | null = contract === null
    ? null
    : contractBindingFor(
        environmentCaller
          ? (opts?.environmentBindings === true && caller?.vertical ? installBindingsOfApp(sql, tenantId, caller.vertical) : [])
          : bindings.map((b) => ({ vertical: b.vertical, targetScopeId: b.targetScopeId, contracts: contractListOf(b.contracts), invalidated: b.invalidated })),
        contract,
      );
  const vertical = contractPick?.outcome === 'bound' || contractPick?.outcome === 'invalidated' ? contractPick.vertical : targetName;
  const candidates = sql
    .exec(
      `SELECT s.scope_id, s.tenant_id, s.vertical, s.status, s.kind, s.forked_from,
              s.parent_scope_id, s.scope_type, s.created_at,
              COALESCE(s.serving_ref, vv.deployment_ref) AS deployment_ref,
              -- #3530 step 4, as READ_ROUTE_SQL: a scope on its environment's own script (\`ae\`) runs
              -- the version it is bound to, so its policy is that version's, never production's.
              CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                   THEN json_extract(sv.manifest_json, '$.outbound')
                   ELSE json_extract(vv.manifest_json, '$.outbound') END AS outbound_json,
              CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                   THEN json_extract(sv.manifest_json, '$.calls')
                   ELSE json_extract(vv.manifest_json, '$.calls') END AS calls_json,
              -- D-89: what a call naming a contract maps its member through, from the same version.
              CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                   THEN json_extract(sv.manifest_json, '$.model.offers')
                   ELSE json_extract(vv.manifest_json, '$.model.offers') END AS offers_json,
              s.serving_ref, vv.deployment_ref AS version_ref, s.jurisdiction,
              ${PINNED_HOSTNAME('s.scope_id')} AS has_pinned_hostname,
              vr.owner_tenant
         FROM scopes s
         LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
         LEFT JOIN verticals vr ON vr.slug = s.vertical
         -- K-65 (#3539 part 2): the version the scope's script runs, an earlier major's included.
         LEFT JOIN vertical_versions sv ON sv.id = ${SCRIPT_SERVING_VERSION_SQL}
         ${ENVIRONMENT_SCRIPT_JOIN_SQL}
        WHERE s.tenant_id = ? AND s.vertical IN (SELECT value FROM json_each(?))`,
      tenantId,
      JSON.stringify(peerVerticalSpellings(vertical, tenant.slug)),
    )
    .toArray() as unknown as Array<
      PeerCandidateRow & { serving_ref: string | null; version_ref: string | null; jurisdiction: string | null; has_pinned_hostname: number } &
      { offers_json: string | null } &
      // D-96: who the registry says owns the candidate's app, beside the caller's.
      { owner_tenant: string | null } &
      // #3625: the parent, type and creation time decide which of several installs is the home scope.
      { parent_scope_id: string | null; scope_type: string | null; created_at: string }
    >;
  // D-83 (#3530 step 5): a caller that is not an install is answered per environment, by the kernel's
  // rule both adapters' `resolvePeerInstance` apply: a named environment's scope reaches the same
  // environment of the target app or nothing, and never production's install.
  const knownCaller = opts?.environments === true && caller !== undefined && caller.tenant_id === tenantId;
  const perEnvironment = knownCaller && !isPrimaryScopeRow(caller)
    ? environmentPeerResolutionIn(readSql(sql), tenant, callerScopeId, vertical)
    : null;
  // The environment the caller is the scope of, whatever its status: a suspended one is refused as
  // inactive below, not as a preview.
  const callerEnvironmentOf = knownCaller && !isPrimaryScopeRow(caller)
    ? environmentPreviewOfScopeIn(readSql(sql), tenantId, callerScopeId)
    : null;
  const callerEnvironment = callerEnvironmentOf?.name ?? null;
  // D-83 (#3530): the environment of the target app it was paired with, when not its own name's.
  const callerPair = callerEnvironmentOf ? environmentPeerPairIn(readSql(sql), tenant, callerEnvironmentOf, vertical) : null;
  const scopes = candidates.map((r) => ({
    id: r.scope_id as ScopeId,
    tenantId: r.tenant_id as TenantId,
    vertical: r.vertical,
    status: r.status as ScopeStatus,
    kind: r.kind ?? '',
    forkedFrom: (r.forked_from as ScopeId | null) ?? null,
    parentScopeId: (r.parent_scope_id as ScopeId | null) ?? null,
    ...(r.scope_type ? { scopeType: r.scope_type } : {}),
    createdAt: r.created_at,
  }));
  // K-63: an install's call to its people master reaches only the install the tenant bound as its master.
  const master = perEnvironment === null && caller?.tenant_id === tenantId
    ? callerMasterApp(sql, tenant, callerScopeId, bindings) : null;
  // Only the declared name and the chosen registration follow the pick. Keep an invalid pick
  // bound but unavailable, even when the other spelling still has a live install.
  const pick = master && (vertical === master.master || vertical === master.app) ? master.pick : undefined;
  const binding = pick ?? peerBindingFor(bindings, scopes, tenant, vertical);
  const invalidated = binding?.invalidated || (pick !== undefined && master?.app === null);
  const named = opts?.scopeId;
  const answered = named === undefined
    ? perEnvironment ?? resolvePeerInstanceFrom(
        scopes,
        tenant,
        vertical,
        (binding?.targetScopeId as ScopeId | undefined) ?? null,
        invalidated,
        contractListOf(binding?.contracts).length > 0,
      )
    : perEnvironment === null
      ? resolveNamedPeerScopeFrom(
          scopes, tenant, vertical, named, binding?.targetScopeId ?? null, invalidated, opts?.serving ?? null,
          pick ? master?.app ?? undefined : undefined,
        )
      : perEnvironment.outcome === 'resolved' && perEnvironment.instance.scopeId === named
        ? perEnvironment
        : { outcome: 'not-installed' as const, tenantId: tenant.id, vertical };
  // K-63: an install's call to its people master is answered only through the install the tenant bound as
  // its master. Every other refusal stands as it is. An environment's caller is answered by its pair, and
  // the install a caller serves (D-96) is asked about a person by the serving rule, so neither is judged here.
  const masterUnbound = answered.outcome === 'resolved' && answered.via !== 'serving' &&
    perEnvironment === null && caller !== undefined && caller.tenant_id === tenantId &&
    // The app the call reached against the app the master's name reaches: two apps a tenant runs as `crm`
    // and `<tenantSlug>/crm` are two apps, and only the master's is judged.
    peopleMasterUnbound(
      master?.app,
      candidates.find((r) => r.scope_id === answered.instance.scopeId)?.vertical ?? null,
      binding,
    );
  const resolution = contractPick?.outcome === 'ambiguous'
    ? { outcome: 'ambiguous' as const, tenantId: tenant.id, vertical: targetName, count: contractPick.bound.length }
    : masterUnbound ? { outcome: 'master-unbound' as const } : answered;
  // D-83 (#3530): only an environment's caller with no pair, and only for a router that asked.
  // Never for a call that names a scope: a recording is the answer of no scope at all.
  const recorded = opts?.recorded === true && named === undefined && callerEnvironment !== null && perEnvironment?.outcome === 'not-installed'
    ? environmentPeerRecordingIn(readSql(sql), tenant, callerScopeId, vertical)
    : null;
  const resolved =
    resolution.outcome === 'resolved'
      ? (candidates.find((r) => r.scope_id === resolution.instance.scopeId) ?? null)
      : null;
  // The caller's own state, decided HERE — this already applies the kernel's one rule for the
  // target, and the router must not carry a second copy of "what is primary".
  const callerState: PeerCallerState = !caller || caller.tenant_id !== tenantId || !samePeerVertical(caller.vertical, callerVertical, tenant.slug)
    ? 'unknown'
    : !isPrimaryScopeRow(caller) && callerEnvironment === null
      ? 'not-primary'
      : caller.status !== 'active' || caller.tenant_status !== 'active'
        ? 'inactive'
        : 'ok';
  const target: PeerCandidateRow | null = resolved
    ? {
        scope_id: resolved.scope_id,
        tenant_id: resolved.tenant_id,
        vertical: resolved.vertical,
        status: resolved.status,
        kind: resolved.kind,
        forked_from: resolved.forked_from,
        deployment_ref: resolved.deployment_ref,
        outbound_json: resolved.outbound_json,
        calls_json: resolved.calls_json,
      }
    : null;
  // The receiving install chose its people master. A binding from the caller to the target, a
  // same-named install, or a stale binding is insufficient. Environment pairs are not installs.
  const boundHost = opts?.publishWriteFacts === true && resolved !== null && callerState === 'ok' &&
    callerEnvironment === null && resolution.outcome === 'resolved' && resolution.via !== 'serving' &&
    sql.exec<{ vertical: string }>(
      `SELECT vertical FROM peer_bindings
        WHERE tenant_id = ? AND caller_scope_id = ? AND target_scope_id = ?
          AND invalidated = 0 AND people = 1`,
      tenantId, resolved.scope_id, callerScopeId,
    ).toArray().some((binding) => samePeerVertical(caller?.vertical, binding.vertical, tenant.slug));
  return {
    row: {
      caller: {
        state: callerState,
        status: caller?.tenant_status !== 'active' ? `tenant ${caller?.tenant_status ?? 'unknown'}` : caller.status,
        // The directory's own, for the tenant this call was authenticated in.
        tenantSlug: tenant.slug,
        ...(caller?.serving_held_until ? { heldUntil: caller.serving_held_until } : {}),
        ...(callerEnvironment !== null ? { environment: callerEnvironment } : {}),
        ...(callerEnvironment !== null && callerPair !== null ? { pair: callerPair } : {}),
        // The one rule every connection door and the broker's handoff ask (#3491): no second rule here.
        ...(callerEnvironment !== null ? { reach: connectionReachIn(readSql(sql), tenantId, callerScopeId) } : {}),
      },
      outcome: resolution.outcome,
      count: resolution.outcome === 'ambiguous' ? resolution.count : 0,
      target,
      ...(resolution.outcome === 'resolved' && resolution.via === 'serving' ? { asks: 'person' as const } : {}),
      ...(resolved !== null && oneOwner(caller?.owner_tenant ?? null, resolved.owner_tenant) ? { oneOwner: true as const } : {}),
      ...(boundHost ? { boundHost: true as const } : {}),
      ...(recorded !== null ? { recorded: JSON.stringify(recorded) } : {}),
      ...(contract !== null && resolved !== null ? { operations: offeredOperationsOf(resolved.offers_json, contract) } : {}),
      // D-89: the installs a contract is bound to more than once, named in the refusal.
      ...(contractPick?.outcome === 'ambiguous' ? { boundTo: contractPick.bound.map((b) => `${b.vertical} (install ${b.targetScopeId})`) } : {}),
    },
    source: {
      target: resolved ? { serving_ref: resolved.serving_ref, version_ref: resolved.version_ref } : null,
      pinned:
        (caller !== undefined && (isPinned(caller.jurisdiction) || Number(caller.has_pinned_hostname) === 1)) ||
        (resolved !== null && (isPinned(resolved.jurisdiction) || Number(resolved.has_pinned_hostname) === 1)),
    },
  };
}
