import {
  connectionReachIn,
  ENVIRONMENT_SCRIPT_JOIN_SQL,
  environmentPeerPairIn,
  isPrimaryScopeRow,
  namedEnvironmentScopeIn,
  samePeerVertical,
  scopeContractBindingsIn,
  ENVIRONMENT_CONTRACT_BINDINGS_WAIT,
  SCRIPT_SERVING_VERSION_SQL,
  type PeerTenant,
  type SwitchSql,
} from '@substrat-run/kernel';
import {
  appContractsOfManifestJson,
  importDeliveryOfManifestJson,
  importsOfManifestJson,
  type OfferedMember,
  type RelaySubscriber,
  type TenantId,
} from '@substrat-run/contracts';
import { readPeerCallTarget, type PeerCallerState } from './peer-call-target.js';

/**
 * The directory's answer to a sending broker's `subscribers` (K-74, rfc/broker-and-tenant-isolation.md
 * §4.3: "the sending broker knows the subscribing apps from the installation"): which apps of the
 * caller's tenant run a version that imports `type` from the caller's app, and the receiver policy
 * each of those versions declares for the import.
 *
 * The edge is the running version's `registry.imports` row, the same declaration the cross-vertical
 * sweep narrows on (#1705, `importsOfManifestJson`). The policy is its `importDelivery` row, which
 * the push keeps OUTSIDE the registry so a change of retries moves no permission digest
 * (`importDeliveryOfManifestJson`). A version pushed before that field declares none, and the
 * platform's policy applies, which is what it had.
 *
 * The caller is held to the same rule a peer call's caller is (#1706, gates 3 and 4): its scope
 * record names the app it claims, in this tenant, and it is a live primary install of a live tenant.
 * A named environment's scope is answered only when the router asks (`environments`, D-83, #3530:
 * cross-app events per environment, behind the same switch as the relay between two environments'
 * brokers): then its subscribers are the apps whose PAIR of it (the environment of the caller's name,
 * or the one a person paired it with, `environmentPeerPairIn`) is live and runs a version that imports
 * the type, and never an app's production install. The caller's environment must have connections of
 * its own (`connectionReachIn` `own`, #3491), the rule that gives its scope a broker. Otherwise it is
 * answered `not-primary`, as a preview is. Only a caller in state `ok` is answered with subscribers.
 *
 * Which installs count: every live primary scope of the tenant whose app is not the caller's, on the
 * version its script runs (the serving version where it has one, its bound version otherwise, the
 * peer read's join). An app installed twice is one subscriber: the relay's own forward resolves the
 * instance by the peer rule, and refuses one it cannot pick. A running version whose manifest cannot
 * be read is answered `unreadable`, as a subscriber, never left out (#1705's rule: excluding a
 * subscriber wrongly loses its events with no trace, including one wrongly costs a refused hop).
 *
 * D-89 (row 14 step 2): an app also subscribes through a USE. A production install bound to the caller's
 * install for a contract (`peer_bindings.contracts`) takes every event its running version's model uses
 * as a member of that contract, and the caller's running offer names the type each member is. Such an
 * app is listed whether or not it names the caller's app anywhere, under the platform's receiver policy
 * (a use declares none yet), and `offered` beside the list says which of its types it takes that way:
 * the producer releases those to a bound app without the export's key (`ExportReadInput.offered`).
 * A member the offer maps to a type another member already took is left out: a type is offered as one
 * member. A named environment's caller is bound as its app's install is, to the same-paired environments
 * of the apps bound to that install (`scopeContractBindingsIn`), so a use reaches it from its pair and
 * never from production.
 *
 * The relay forwards by app. Only the install that forward resolves to can subscribe through a use.
 * For production, resolve each bound app once. Two JSON paths of each manifest leave
 * SQLite, plus the model's uses of each bound install and the caller's own offers.
 */
export interface RelaySubscribersRow {
  caller: { state: PeerCallerState; status: string | null };
  subscribers: RelaySubscriber[];
  /**
   * Every type each subscriber imports from the caller's app, by app (K-75: `sequence.previous` is
   * judged over them). Beside the list, not in it: a broker built before this refuses a subscriber
   * with a field it does not know, and ignores this.
   */
  types?: Record<string, string[]>;
  /**
   * D-89: the types each subscriber takes as a member of a contract it is bound to the caller for, by
   * app. Beside the list for `types`' reason; absent when no listed app takes one that way.
   */
  offered?: Record<string, OfferedMember[]>;
  /**
   * D-83 with D-89: why a named environment's caller was bound for no contract, said for a person
   * (`ENVIRONMENT_CONTRACT_BINDINGS_WAIT`). Absent unless a binding was withheld.
   */
  note?: string;
}

/** The method the router reads it through: `ControlPlaneDO.relaySubscribers`. */
export interface RelaySubscribersReader {
  relaySubscribers(
    tenantId: string,
    callerScopeId: string,
    callerVertical: string,
    type: string,
    opts?: { environments?: boolean },
  ): RelaySubscribersRow | Promise<RelaySubscribersRow>;
}

/** The kernel's two-method handle over the directory's storage, for its environment rules. This read never writes. */
const readSql = (sql: SqlStorage): SwitchSql => ({
  all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
  run: () => {
    throw new Error('readRelaySubscribers is a read');
  },
});

export function readRelaySubscribers(
  sql: SqlStorage,
  tenantId: string,
  callerScopeId: string,
  callerVertical: string,
  type: string,
  opts?: {
    environments?: boolean;
    /**
     * D-83 with D-89: a named environment's caller is bound for its derived contracts only where the
     * tenant's reconciles run from its alarm (K-69), the one thing that takes a binding production let go
     * back from it at once. Absent ⇒ none: it fails closed, and the answer says why.
     */
    environmentBindings?: boolean;
  },
): RelaySubscribersRow {
  const caller = sql
    .exec(
      `SELECT s.tenant_id, s.vertical, s.status, s.kind, s.forked_from, t.status AS tenant_status, t.slug AS tenant_slug
         FROM scopes s LEFT JOIN tenants t ON t.tenant_id = s.tenant_id
        WHERE s.scope_id = ?`,
      callerScopeId,
    )
    .toArray()[0] as
    | { tenant_id: string; vertical: string | null; status: string; kind: string | null; forked_from: string | null; tenant_status: string | null; tenant_slug: string | null }
    | undefined;
  const slug = caller?.tenant_id === tenantId ? caller.tenant_slug : null;
  const known = !!caller && caller.tenant_id === tenantId && samePeerVertical(caller.vertical, callerVertical, slug);
  // D-83 (#3530): the named environment the caller is the live scope of, for a router that asked, and
  // only one given connections of its own (`connectionReachIn` `own`, #3491): the one rule that tells a
  // scope to hand off to a broker at all, so an environment given none, or taken back to none, is
  // answered as a preview is.
  const environment = known && opts?.environments === true && !isPrimaryScopeRow(caller) &&
      connectionReachIn(readSql(sql), tenantId, callerScopeId) === 'own'
    ? namedEnvironmentScopeIn(readSql(sql), tenantId, callerScopeId)
    : null;
  const state: PeerCallerState =
    !known
      ? 'unknown'
      : !isPrimaryScopeRow(caller) && environment === null
        ? 'not-primary'
        : caller.status !== 'active' || caller.tenant_status !== 'active'
          ? 'inactive'
          : 'ok';
  const status = caller?.tenant_status !== 'active' ? `tenant ${caller?.tenant_status ?? 'unknown'}` : caller.status;
  if (state !== 'ok' || !caller?.vertical) return { caller: { state, status }, subscribers: [], types: {} };
  const producer = caller.vertical;
  // D-89: the scopes bound to the caller's for a contract: an install's by the tenant's rows, a named
  // environment's as its app's install is, from its pair (D-83, `scopeContractBindingsIn`), so an
  // environment's use takes its events from its pair alone.
  const derived = scopeContractBindingsIn(readSql(sql), tenantId, callerScopeId);
  const withheld = environment !== null && opts?.environmentBindings !== true && derived.length > 0;
  const bound = withheld ? [] : derived;

  const installs = sql
    .exec(
      `SELECT r.scope_id, r.vertical, r.kind, r.forked_from,
              r.manifest IS NOT NULL AS has_manifest,
              json_valid(r.manifest) AS manifest_valid,
              -- \`->\` answers JSON text for any value, and is asked only of a manifest that parses, so
              -- one malformed stored manifest is that install's unreadable answer, not a failed read.
              CASE WHEN json_valid(r.manifest) THEN r.manifest -> '$.registry.imports' END AS imports_json,
              CASE WHEN json_valid(r.manifest) THEN r.manifest -> '$.importDelivery' END AS delivery_json,
              -- D-89: a bound install's uses, and the caller's own offers, only when anything is bound.
              CASE WHEN json_valid(r.manifest) AND r.scope_id IN (SELECT value FROM json_each(?)) THEN r.manifest -> '$.model.uses' END AS uses_json,
              CASE WHEN json_valid(r.manifest) AND r.scope_id = ? THEN r.manifest -> '$.model.offers' END AS offers_json
         FROM (SELECT s.scope_id, s.vertical, s.kind, s.forked_from,
                      -- The version the scope's script runs, as the peer read decides it.
                      CASE WHEN s.serving_ref IS NOT NULL AND ae.serving_ref IS NULL
                           THEN sv.manifest_json ELSE vv.manifest_json END AS manifest
                 FROM scopes s
                 LEFT JOIN vertical_versions vv ON vv.id = s.vertical_version_id
                 LEFT JOIN verticals vr ON vr.slug = s.vertical
                 LEFT JOIN vertical_versions sv ON sv.id = ${SCRIPT_SERVING_VERSION_SQL}
                 ${ENVIRONMENT_SCRIPT_JOIN_SQL}
                WHERE s.tenant_id = ? AND s.status = 'active' AND s.vertical IS NOT NULL AND (s.vertical <> ? OR s.scope_id = ?)) r
        ORDER BY r.vertical, r.scope_id`,
      JSON.stringify(bound.map((b) => b.callerScopeId)),
      bound.length > 0 ? callerScopeId : null,
      tenantId,
      producer,
      callerScopeId,
    )
    .toArray() as unknown as Array<{
      scope_id: string; vertical: string; kind: string | null; forked_from: string | null;
      imports_json: string | null; delivery_json: string | null; manifest_valid: number | null; has_manifest: number;
      uses_json: string | null; offers_json: string | null;
    }>;

  const byApp = new Map<string, RelaySubscriber>();
  const types: Record<string, string[]> = {};
  const imported = new Map<string, string[]>();
  const tenant: PeerTenant = { id: tenantId as TenantId, slug };
  // Production's install for production's caller; for a named environment's, the scope of its pair.
  const answers = (s: { scope_id: string; vertical: string; kind: string | null; forked_from: string | null }): boolean => {
    if (environment === null) return isPrimaryScopeRow(s);
    if (isPrimaryScopeRow(s)) return false;
    const pair = environmentPeerPairIn(readSql(sql), tenant, environment, s.vertical) ?? environment.name;
    return namedEnvironmentScopeIn(readSql(sql), tenantId, s.scope_id)?.name === pair;
  };
  for (const s of installs) {
    if (s.scope_id === callerScopeId || byApp.has(s.vertical) || !answers(s)) continue;
    // Rebuilt from the two extracted paths, so the readers' three answers apply unchanged. A stored
    // manifest that is not JSON extracts nothing, so it is read as unreadable here, not as "none".
    const stored =
      Number(s.has_manifest) === 1 && Number(s.manifest_valid) !== 1
        ? '{'
        : JSON.stringify({
            ...(s.imports_json === null ? {} : { registry: { imports: JSON.parse(s.imports_json) as unknown } }),
            ...(s.delivery_json === null ? {} : { importDelivery: JSON.parse(s.delivery_json) as unknown }),
          });
    const imports = importsOfManifestJson(stored);
    if (imports.kind === 'unreadable') {
      byApp.set(s.vertical, { app: s.vertical, unreadable: true });
      continue;
    }
    if (imports.kind === 'none') continue;
    // The consumer names the producer as its manifest declares it; the producer is the caller's
    // registered app, in either spelling a pinned install allows (#2252).
    const names = (from: string) => samePeerVertical(producer, from, slug);
    const taken = imports.rows.filter((r) => names(r.from)).map((r) => r.type);
    imported.set(s.scope_id, taken);
    if (!taken.includes(type)) continue;
    types[s.vertical] = taken;
    const delivery = importDeliveryOfManifestJson(stored);
    if (delivery.kind === 'unreadable') {
      byApp.set(s.vertical, { app: s.vertical, unreadable: true });
      continue;
    }
    const declared = delivery.kind === 'declared' ? delivery.rows.find((r) => r.type === type && names(r.from)) : undefined;
    byApp.set(s.vertical, { app: s.vertical, ...(declared ? { delivery: declared.delivery } : {}) });
  }
  const targets = new Map<string, string | null>();
  const receives = (app: string, scope: string) => {
    if (!targets.has(app)) {
      // A named environment's caller is resolved to its pair (D-83), the rule its bindings were derived
      // by; without it the read answers as for an install, never the pair, and every use is dropped.
      const { row } = readPeerCallTarget(sql, tenantId, callerScopeId, producer, app, { environments: environment !== null });
      targets.set(app, row.outcome === 'resolved' ? row.target?.scope_id ?? null : null);
    }
    return targets.get(app) === scope;
  };
  const offered = bound.length > 0 ? usesTaking(installs, bound, callerScopeId, producer, type, byApp, types, imported, receives) : {};
  return {
    caller: { state, status },
    subscribers: [...byApp.values()],
    types,
    ...(Object.keys(offered).length > 0 ? { offered } : {}),
    ...(withheld ? { note: ENVIRONMENT_CONTRACT_BINDINGS_WAIT } : {}),
  };
}

/**
 * D-89: the installs in `bound` that take `type` through a use, added to `byApp` and `types`, with
 * every type each takes that way. A bound install whose model cannot be read is listed `unreadable`
 * when the offer has a member of `type` in a contract it is bound for (#1705's rule, as above).
 */
function usesTaking(
  installs: ReadonlyArray<{ scope_id: string; vertical: string; has_manifest: number; manifest_valid: number | null; uses_json: string | null; offers_json: string | null }>,
  bound: ReadonlyArray<{ callerScopeId: string; vertical: string; contracts: readonly string[] }>,
  callerScopeId: string,
  producer: string,
  type: string,
  byApp: Map<string, RelaySubscriber>,
  types: Record<string, string[]>,
  imported: ReadonlyMap<string, string[]>,
  receives: (app: string, scope: string) => boolean,
): Record<string, OfferedMember[]> {
  const own = installs.find((s) => s.scope_id === callerScopeId);
  const offers = own?.offers_json ? appContractsOfManifestJson(JSON.stringify({ model: { offers: JSON.parse(own.offers_json) as unknown } }))?.offers : undefined;
  if (!offers) return {};
  const out: Record<string, OfferedMember[]> = {};
  for (const b of bound) {
    const consumer = installs.find((s) => s.scope_id === b.callerScopeId);
    // An install not live, the caller's own app, or an app already answered for (one subscriber per app).
    if (!consumer || consumer.vertical === producer || out[consumer.vertical]) continue;
    const app = consumer.vertical;
    if (!receives(app, consumer.scope_id)) continue;
    const read =
      Number(consumer.has_manifest) === 1 && Number(consumer.manifest_valid) !== 1
        ? null
        : appContractsOfManifestJson(JSON.stringify({ model: consumer.uses_json === null ? {} : { uses: JSON.parse(consumer.uses_json) as unknown } }));
    if (read === null) {
      const offersType = b.contracts.some((c) => Object.values(offers[c]?.events ?? {}).some((e) => e.type === type));
      if (offersType && !byApp.has(app)) byApp.set(app, { app, unreadable: true });
      continue;
    }
    const taken: OfferedMember[] = [];
    for (const contract of [...b.contracts].sort()) {
      for (const event of Object.keys(read.uses?.[contract]?.events ?? {}).sort()) {
        const t = offers[contract]?.events?.[event]?.type;
        if (t && !taken.some((r) => r.type === t)) taken.push({ type: t, contract, event });
      }
    }
    // sequence.previous spans the whole subscription, including the other delivery path.
    const usesType = taken.some((r) => r.type === type);
    if (taken.length && (usesType || types[app])) {
      types[app] = [...new Set([...(types[app] ?? imported.get(consumer.scope_id) ?? []), ...taken.map((r) => r.type)])];
    }
    if (!usesType) continue;
    out[app] = taken;
    if (!byApp.has(app)) byApp.set(app, { app });
  }
  return out;
}
