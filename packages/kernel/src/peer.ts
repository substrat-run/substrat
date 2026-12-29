/**
 * Peers (#1706) — the kernel's half of one vertical calling another's operations, written once
 * so both adapters (and the platform's resolver) cannot disagree about any of it.
 *
 * What lives here, and why each is one function:
 *
 * - **`collectPeers`** — the union of every registered module's `peers` declaration. A vertical
 *   is several modules on one host; the door reads them as one declaration per peer vertical.
 * - **`peerSeats`** — the `vertical:<slug>` grants provisioning seats on a scope. The ONE place
 *   that decides "a declared peer holds its keys once installed" (decision F2 on #1706): if that
 *   decision flips to "a tenant admin enables each edge", this call moves from provisioning to
 *   the enabling verb and nothing else changes.
 * - **`admitPeer`** — the door's admission, run inside the scope's own serialized task on every
 *   call: the peer is declared, its kill switch is on, and the operation is on its allowlist.
 *   None of those refusals is a K-35 denial (no key was checked), exactly as the capability
 *   door's are. `operation: null` admits a DELIVERY rather than an invocation (#1705's
 *   cross-vertical events) — the same declaration and the same switch, and no allowlist, since
 *   a delivery names no operation.
 * - **`switchPeer`** — the per-(scope, peer) kill switch, which is #1666's switch applied to a
 *   `vertical:` subject (`switchSubjectGrants`): OFF tombstones every grant the peer holds on the
 *   scope and makes an OFF marker live. The checker reads only live `granted:`/`role:` tuples,
 *   so a switched-off peer holds nothing to ANY check — `covers` included — without the checker
 *   knowing the marker exists; and `seatScopeTuple` seats nothing for a subject whose marker is
 *   live, so no re-provision can hand the grants back. `restoreToPeer` is the only way back.
 *   The switch is also recorded in the directory (#2029, `system-switch-record.ts`, kind
 *   `peer`), so a scope whose storage loses the marker — a wipe, a restore, a PITR rewind — gets
 *   it back from every carry's re-assert, exactly as a module's does.
 * - **`peerGrantsStatus`** — the read half of that switch: every peer this scope holds or has
 *   held grants for, and where each stands. The SAME predicate `admitPeer` gates on, so the
 *   status a tenant reads and the answer a call gets cannot disagree.
 * - **`resolveVerticalInstanceFrom`** — "the instance of vertical Y in tenant T": one rule for
 *   every directory that is asked.
 *
 * What is deliberately NOT here: who is calling. The door is handed a `VerticalCaller` by the
 * platform (the router on the hosted path, the local broker on the pure host), and trusts it the
 * way `getConnectorScope` trusts the connection id the control plane hands it. The door's own
 * guarantees are the ones above; the caller's liveness and tenancy are the platform's gate.
 */
import {
  PLATFORM_CALLED_CONTRACTS,
  objectRef,
  substratError,
  type CheckSubject,
  type Node,
  type OfferSpec,
  type PeerSpec,
  type PermissionKey,
  type PlatformActorId,
  type Scope,
  type TenantId,
  type ScopeId,
  type PeerBinding,
  type PeerInstanceResolution,
  type VerticalCaller,
  type VerticalResolution,
} from '@substrat-run/contracts';
import { isPrimaryScope, isPrimaryScopeRow } from './scope-identity.js';
import { seatScopeTuple } from './scope-tuple-seat.js';
import { homeScopeAmong } from './home-scope-candidate.js';
import type { PermissionChecker } from './permission-checker.js';
import type { ScopeDelegation } from './delegation-ceiling.js';
import type { HostAdmin } from './scope-host.js';
import { inheritTupleTrust } from './permission-eval.js';
import {
  PEER_SUBJECT_PREFIX,
  SYSTEM_SWITCH_OFF_RELATION,
  peerSubjectRef,
  subjectGrantState,
  subjectSwitchedOff,
  moveSwitch,
  type SwitchOutcome,
  type SwitchSql,
} from './system-switch.js';

export { PEER_SUBJECT_PREFIX, peerSubjectRef };

/** Directory-owned, on both adapters. The row survives a target's lifecycle changes. */
export const PEER_BINDINGS_DDL = `
  CREATE TABLE IF NOT EXISTS peer_bindings (
    tenant_id TEXT NOT NULL,
    caller_scope_id TEXT NOT NULL,
    vertical TEXT NOT NULL,
    target_scope_id TEXT NOT NULL,
    invalidated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (tenant_id, caller_scope_id, vertical)
  );
  CREATE INDEX IF NOT EXISTS peer_bindings_target ON peer_bindings (target_scope_id);
`;

/** One peer vertical as every registered module declares it, together. */
export interface PeerDeclaration {
  readonly vertical: string;
  /** The door's allowlist. Empty for a receive-only peer. */
  readonly operations: ReadonlySet<string>;
  /** What `vertical:<slug>` is seated with at provisioning. */
  readonly permissions: ReadonlySet<string>;
}
export type PeerDeclarations = ReadonlyMap<string, PeerDeclaration>;

/**
 * The union of every module's `peers` declaration, keyed by peer slug. Two modules naming one
 * peer contribute both of their allowlists and both of their key sets: each module speaks for
 * its own operations, and a reviewer reads each entry in its own module's permission section.
 */
export function collectPeers(manifests: Iterable<{ peers?: readonly PeerSpec[] }>): Map<string, PeerDeclaration> {
  const out = new Map<string, { vertical: string; operations: Set<string>; permissions: Set<string> }>();
  for (const manifest of manifests) {
    for (const peer of manifest.peers ?? []) {
      const entry = out.get(peer.vertical) ?? {
        vertical: peer.vertical,
        operations: new Set<string>(),
        permissions: new Set<string>(),
      };
      for (const op of peer.operations) entry.operations.add(op);
      for (const p of peer.permissions) entry.permissions.add(p);
      out.set(peer.vertical, entry);
    }
  }
  return out;
}

/** One offered contract as every registered module declares it, together (app-contracts step 5). */
export interface OfferDeclaration {
  readonly contract: string;
  /** The door's allowlist for an install bound to the contract. */
  readonly operations: ReadonlySet<string>;
  /** What a bound install is seated with on this scope at binding. */
  readonly permissions: ReadonlySet<string>;
  /** The exported event types that are members of the contract: what a read may release to a bound install. */
  readonly events: ReadonlySet<string>;
  /**
   * D-89 (row 14 step 3-3): by operation, the output fields that are a person's data, which a bound
   * install whose use takes no personal data is answered without (`personalWithheldFrom`). `paged`:
   * the answer is a page, and the fields are each entry's.
   */
  readonly personal?: ReadonlyMap<string, PersonalFields>;
}
export type OfferDeclarations = ReadonlyMap<string, OfferDeclaration>;

/** The fields of one answer that are a person's data, and whether they are each entry's of a page. */
export interface PersonalFields {
  readonly fields: ReadonlySet<string>;
  readonly paged: boolean;
}

/** The union of every module's `offers`, keyed by contract name — `collectPeers`' twin. */
export function collectOffers(manifests: Iterable<{ offers?: readonly OfferSpec[] }>): Map<string, OfferDeclaration> {
  const out = new Map<string, {
    contract: string; operations: Set<string>; permissions: Set<string>; events: Set<string>;
    personal: Map<string, { fields: Set<string>; paged: boolean }>;
  }>();
  for (const manifest of manifests) {
    for (const offer of manifest.offers ?? []) {
      const entry = out.get(offer.contract) ?? {
        contract: offer.contract,
        operations: new Set<string>(),
        permissions: new Set<string>(),
        events: new Set<string>(),
        personal: new Map<string, { fields: Set<string>; paged: boolean }>(),
      };
      for (const op of offer.operations) entry.operations.add(op);
      for (const p of offer.permissions) entry.permissions.add(p);
      for (const e of offer.events ?? []) entry.events.add(e);
      for (const p of offer.personal ?? []) {
        const held = entry.personal.get(p.operation) ?? { fields: new Set<string>(), paged: false };
        for (const f of p.fields) held.fields.add(f);
        if (p.paged) held.paged = true;
        entry.personal.set(p.operation, held);
      }
      out.set(offer.contract, entry);
    }
  }
  return out;
}

/**
 * The keys a module's offers of a contract the platform itself calls (`PLATFORM_CALLED_CONTRACTS`)
 * check, which its system principal holds on every scope of a type that runs the module, seated at
 * provision as its schedules' keys are (D-94). The platform is the caller of such a contract, so
 * there is no install to admit and no binding: the offer is the opt-in, and PERMISSIONS.md renders
 * its keys. An offer of any other contract seats nothing here.
 */
export function platformCalledOfferKeysOf(offers: readonly OfferSpec[] | undefined): string[] {
  const keys = new Set<string>();
  for (const offer of offers ?? []) {
    if (!PLATFORM_CALLED_CONTRACTS.includes(offer.contract)) continue;
    for (const p of offer.permissions) keys.add(p);
  }
  return [...keys].sort();
}

/**
 * D-94: the module whose offer of a contract the platform itself calls serves `operation` — the one
 * whose system principal the platform's ask runs as, holding the keys `platformCalledOfferKeysOf`
 * seated for it — or null. Null for a contract outside `PLATFORM_CALLED_CONTRACTS` whatever is
 * offered: the platform's door reaches only what the platform is the caller of, never another app's
 * contract, which runs only for a bound install through the peer door.
 */
export function platformCalledOffererOf(
  modules: Iterable<{ readonly id: string; readonly offers?: readonly OfferSpec[] | undefined }>,
  contract: string,
  operation: string,
): string | null {
  if (!PLATFORM_CALLED_CONTRACTS.includes(contract)) return null;
  for (const module of modules) {
    for (const offer of module.offers ?? []) {
      if (offer.contract === contract && offer.operations.includes(operation)) return module.id;
    }
  }
  return null;
}

/**
 * The relation of a bound marker: the tuple `vertical:<app>` / `bound:<contract>` /
 * `scope:<caller install>` a target scope holds while a tenant's binding (app-contracts §6) points
 * that install's use of the contract here. The control plane writes it when it binds and tombstones
 * it when it unbinds or retires the caller; the door reads it on every call. Naming the caller's
 * SCOPE, not only its app, is what keeps a second install of the same app — bound elsewhere, or
 * nowhere — out.
 */
export const BOUND_RELATION_PREFIX = 'bound:';
// The same subject and install as the marker, with the directory's exact registered name.
const BOUND_APP_PREFIX = 'bound-app:';
// D-89 (row 14 step 3-3): beside a contract's marker, where the caller's running use takes personal data.
export const BOUND_PERSONAL_PREFIX = 'bound-personal:';
/**
 * D-89 part C: beside a contract's marker, where the caller's running use acts as the person signed in
 * to it (`as: 'person'`). The offer's keys then reach that install only on a person's call through it
 * (`delegationThroughBindings`), never on its own: the door does not admit the app to the contract's
 * operations as itself, and the checker does not count the keys as its own (`boundOfferedKeys`).
 */
export const BOUND_PERSON_PREFIX = 'bound-person:';
export const boundRelation = (contract: string): string => `${BOUND_RELATION_PREFIX}${contract}`;

/** One bound marker, as the control plane seats it on the target scope. */
export function boundMarker(input: { vertical: string; contract: string; callerScopeId: string }): PeerSeat {
  return {
    subject: peerSubjectRef(input.vertical),
    relation: boundRelation(input.contract),
    object: `scope:${input.callerScopeId}`,
  };
}

/**
 * The contracts `caller` is bound to on the scope `db` is: every live marker naming the caller's
 * app AND its install. Exact compares only (`substr`, never `LIKE`, #1655).
 */
export function boundContractsOf(db: SwitchSql, caller: VerticalCaller): string[] {
  return db
    .all(
      `SELECT substr(relation, ${BOUND_RELATION_PREFIX.length + 1}) AS contract FROM _substrat_tuples
        WHERE subject = ? AND object = ? AND substr(relation, 1, ${BOUND_RELATION_PREFIX.length}) = ?
          AND revoked_at IS NULL`,
      peerSubjectRef(caller.vertical),
      `scope:${caller.scope}`,
      BOUND_RELATION_PREFIX,
    )
    .map((r) => String(r.contract));
}

/** The contracts `caller` holds a live marker of `prefix` for here, beside its bound ones. */
function markedContractsOf(db: SwitchSql, caller: VerticalCaller, prefix: string): Set<string> {
  return new Set(
    db
      .all(
        `SELECT substr(relation, ${prefix.length + 1}) AS contract FROM _substrat_tuples
          WHERE subject = ? AND object = ? AND substr(relation, 1, ${prefix.length}) = ?
            AND revoked_at IS NULL`,
        peerSubjectRef(caller.vertical),
        `scope:${caller.scope}`,
        prefix,
      )
      .map((r) => String(r.contract)),
  );
}

/** D-89 (row 14 step 3-3): the contracts `caller` is bound to here with personal data (`bound-personal:`). */
function boundPersonalContractsOf(db: SwitchSql, caller: VerticalCaller): Set<string> {
  return markedContractsOf(db, caller, BOUND_PERSONAL_PREFIX);
}

/**
 * D-89 part C: the contracts `caller` is bound to here for itself: every bound one but those its use
 * takes as the person (`bound-person:`), whose keys and operations reach it only for a person.
 */
export function boundAppContractsOf(db: SwitchSql, caller: VerticalCaller): string[] {
  const asPerson = markedContractsOf(db, caller, BOUND_PERSON_PREFIX);
  return boundContractsOf(db, caller).filter((c) => !asPerson.has(c));
}

/**
 * D-89 (row 14 step 3-3, option A): the personal fields this scope's answer to `operation` is given
 * to `caller` without, or null when it is answered whole. Asked of a call the door admitted
 * (`admitPeer`), on the same name: the caller's own call (`via: false`), or a person's call that
 * arrived through it (`via: true`).
 *
 * A field is withheld when an offer of a contract the caller is bound here for names it personal for
 * `operation`, and the caller's running use of no such contract takes personal data (no
 * `bound-personal:` marker beside its bound one, `applyContractBindings`). A caller this app names
 * in its `peers` for the operation (for a call through it, at all) is answered whole: that grant was
 * reviewed by name, and a binding only adds to it. The platform's person contract names no personal
 * field, so its questions are answered whole.
 */
export function personalWithheldFrom(
  db: SwitchSql,
  peers: PeerDeclarations,
  offers: OfferDeclarations,
  caller: VerticalCaller,
  operation: string,
  opts: { via: boolean },
): PersonalFields | null {
  if (offers.size === 0 || caller.asks === 'person') return null;
  caller = peerCallerOnScope(db, peers, caller);
  const declared = peers.get(caller.vertical);
  if (declared && (opts.via || declared.operations.has(operation))) return null;
  const naming = boundContractsOf(db, caller).flatMap((c) => {
    const personal = offers.get(c)?.personal?.get(operation);
    return personal ? [{ contract: c, personal }] : [];
  });
  if (naming.length === 0) return null;
  const taking = boundPersonalContractsOf(db, caller);
  if (naming.some((n) => taking.has(n.contract))) return null;
  const fields = new Set<string>();
  for (const n of naming) for (const f of n.personal.fields) fields.add(f);
  return { fields, paged: naming.some((n) => n.personal.paged) };
}

/**
 * `value` without `withheld`'s fields: an object's own, each row's of a list, or, for a page, each
 * entry's. A value of no such shape holds no field to withhold, and is returned as it is.
 */
export function withoutPersonal(value: unknown, withheld: PersonalFields): unknown {
  const strip = (row: unknown): unknown => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return row;
    return Object.fromEntries(Object.entries(row).filter(([k]) => !withheld.fields.has(k)));
  };
  if (Array.isArray(value)) return value.map(strip);
  if (!withheld.paged) return strip(value);
  if (value === null || typeof value !== 'object' || !Array.isArray((value as { entries?: unknown }).entries)) return value;
  return { ...value, entries: (value as { entries: unknown[] }).entries.map(strip) };
}

/**
 * D-89 (row 14): a person's call through a peer, with the keys delegated through a binding resolved.
 * Each `bound` entry's keys join the ceiling only when the calling install (`via`) holds a live bound
 * marker here for that entry's contract, read in the caller's task, after the call was admitted, so
 * a binding ended before the call is not honoured. The install is named as this scope names it
 * (`peerCallerOnScope`, #4631), so a pinned caller whose markers were written under its bare name
 * keeps the keys its binding delegates. The entries go once resolved. A delegation with none is
 * returned as it is.
 */
export function delegationThroughBindings<D extends ScopeDelegation>(db: SwitchSql, peers: PeerDeclarations, delegation: D): D;
export function delegationThroughBindings<D extends ScopeDelegation>(db: SwitchSql, peers: PeerDeclarations, delegation: D | undefined): D | undefined;
export function delegationThroughBindings<D extends ScopeDelegation>(db: SwitchSql, peers: PeerDeclarations, delegation: D | undefined): D | undefined {
  if (!delegation?.bound || delegation.via === undefined) return delegation;
  const held = new Set(boundContractsOf(db, peerCallerOnScope(db, peers, delegation.via)));
  const keys = new Set(delegation.scope);
  for (const entry of delegation.bound) if (held.has(entry.contract)) for (const k of entry.keys) keys.add(k);
  const { bound: _resolved, ...rest } = delegation;
  return Object.freeze({ ...rest, scope: Object.freeze([...keys]) }) as unknown as D;
}

/**
 * D-89 (row 14 step 2): the contracts any install of `app` is bound to on this scope, for an export
 * read, which names the consumer by app (an app installed twice is one subscriber, #1705). None while
 * the app is switched off here: a binding releases nothing a kill switch has stopped.
 */
export function boundContractsOfApp(db: SwitchSql, app: string): string[] {
  if (subjectSwitchedOff(db, peerSubjectRef(app))) return [];
  // The declared peer spelling can be shared by two registrations. Require the companion
  // on the same install, and respect the switch on the declared subject as well.
  const rows = db.all(
    `SELECT DISTINCT marker.subject, substr(marker.relation, ${BOUND_RELATION_PREFIX.length + 1}) AS contract
       FROM _substrat_tuples AS identity
       JOIN _substrat_tuples AS marker ON marker.subject = identity.subject AND marker.object = identity.object
      WHERE identity.relation = ? AND identity.revoked_at IS NULL
        AND substr(marker.relation, 1, ${BOUND_RELATION_PREFIX.length}) = ? AND marker.revoked_at IS NULL`,
    BOUND_APP_PREFIX + app, BOUND_RELATION_PREFIX,
  );
  return [...new Set(rows.filter((r) => r.subject === peerSubjectRef(app) || !subjectSwitchedOff(db, String(r.subject)))
    .map((r) => String(r.contract)))].sort();
}

/**
 * The keys an install holds here by its bindings: those of every contract this scope still offers
 * that a live marker binds `caller` for. The checker's bound for a bound install (step 5): a key a
 * binding seated stays as evidence when the binding ends or the offer narrows, and is inert, as a
 * peer key the declaration dropped is (#2263).
 */
export function boundOfferedKeys(db: SwitchSql, offers: OfferDeclarations, caller: VerticalCaller): ReadonlySet<string> {
  if (offers.size === 0) return NO_KEYS;
  const keys = new Set<string>();
  // D-89 part C: a contract the caller uses as the person gives it no key as itself.
  for (const contract of boundAppContractsOf(db, caller)) {
    for (const p of offers.get(contract)?.permissions ?? []) keys.add(p);
  }
  return keys;
}

/** One live contract binding pointing at a scope, as the directory holds it and a provision carries it. */
export interface ContractBindingTo {
  /** The calling install. */
  readonly callerScopeId: string;
  /** The calling install's app, as the directory registers it: the slug the platform asserts on its calls. */
  readonly vertical: string;
  /**
   * The slug of the tenant both installs are in, as the platform asserts it on a call (`VerticalCaller`),
   * so the target reads the caller's name by the door's own rule (`peerCallerAt`).
   */
  readonly tenantSlug?: string;
  /** The contracts its uses were bound here for. */
  readonly contracts: readonly string[];
  /**
   * D-89 (row 14 step 3-3): of `contracts`, those the calling install's RUNNING version uses with
   * personal data (its registry's `uses`). The target writes a `bound-personal:<contract>` marker beside
   * each one's bound marker; a contract it does not name has none. The main directory adds it
   * (`withPersonalUses`), from the version each caller's script serves, so a promote that widens or
   * narrows a use moves the list, and with it the receipt a reconcile compares (`seatedContractsOf`).
   */
  readonly personal?: readonly string[];
  /**
   * D-89 part C: of `contracts`, those the calling install's RUNNING version uses as the person signed
   * in to it (`as: 'person'`). The target writes a `bound-person:<contract>` marker beside each one's
   * bound marker and seats none of its offered keys for the app; added by the main directory as
   * `personal` is (`withPersonalUses`).
   */
  readonly person?: readonly string[];
}

/** Every live contract binding to one install, as the fleet read answers them. */
export interface ContractBindingsOfTarget {
  readonly targetScopeId: ScopeId;
  readonly bindings: readonly ContractBindingTo[];
}

/**
 * The directory's live contract bindings (app-contracts step 5), by the install they point at: every
 * `peer_bindings` row a contract binding wrote (`contracts` set), not invalidated, whose caller is an
 * installed primary one. A row a peer or people binding wrote has no contracts and is not one.
 *
 * A SUSPENDED caller stays listed: its calls are refused as inactive before any marker is read (the
 * router's `callerState`, the local broker, the drain that holds its intents), as a declared peer's
 * are, and a marker taken back here would leave it unbound when it is resumed. An archived one goes.
 */
export function contractBindingTargetsIn(sql: SwitchSql, only?: { tenantId: string; targetScopeId: string }): ContractBindingsOfTarget[] {
  const rows = sql.all(
    `SELECT pb.target_scope_id, pb.caller_scope_id, pb.contracts, s.vertical, s.status, s.kind, s.forked_from, t.slug
       FROM peer_bindings pb
       JOIN scopes s ON s.scope_id = pb.caller_scope_id
       LEFT JOIN tenants t ON t.tenant_id = pb.tenant_id
      WHERE pb.invalidated = 0 AND pb.contracts IS NOT NULL${only ? ' AND pb.tenant_id = ? AND pb.target_scope_id = ?' : ''}
      ORDER BY pb.target_scope_id, pb.caller_scope_id, pb.vertical`,
    ...(only ? [only.tenantId, only.targetScopeId] : []),
  ) as {
    target_scope_id: string; caller_scope_id: string; contracts: string; vertical: string | null; status: string;
    kind: string | null; forked_from: string | null; slug: string | null;
  }[];
  const out = new Map<string, Map<string, { vertical: string; tenantSlug: string | null; contracts: Set<string> }>>();
  for (const row of rows) {
    if ((row.status !== 'active' && row.status !== 'suspended') || !isPrimaryScopeRow(row) || !row.vertical) continue;
    const contracts = contractListOf(row.contracts);
    if (contracts.length === 0) continue;
    const callers = out.get(row.target_scope_id) ?? new Map<string, { vertical: string; tenantSlug: string | null; contracts: Set<string> }>();
    const entry = callers.get(row.caller_scope_id) ?? { vertical: row.vertical, tenantSlug: row.slug, contracts: new Set<string>() };
    for (const c of contracts) entry.contracts.add(c);
    callers.set(row.caller_scope_id, entry);
    out.set(row.target_scope_id, callers);
  }
  return [...out].map(([targetScopeId, callers]) => ({
    targetScopeId: targetScopeId as ScopeId,
    bindings: [...callers].map(([callerScopeId, e]) => ({
      callerScopeId, vertical: e.vertical, ...(e.tenantSlug ? { tenantSlug: e.tenantSlug } : {}), contracts: [...e.contracts].sort(),
    })),
  }));
}

/** The live contract bindings pointing at one install: what its provision and every reconcile deliver. */
export function contractBindingsToIn(sql: SwitchSql, tenantId: string, targetScopeId: string): ContractBindingTo[] {
  return [...(contractBindingTargetsIn(sql, { tenantId, targetScopeId })[0]?.bindings ?? [])];
}

/** One contract of one install's binding into `targetScopeId`, as whoever asked for its archive had read it (#4401). */
export interface JudgedBinding {
  readonly targetScopeId: string;
  readonly callerScopeId: string;
  readonly contract: string;
}

/** `contractBindingsTo`'s answer for one install, as `archiveScope`'s `judgedBindings` takes it. */
export const judgedBindingsOf = (targetScopeId: string, bindings: readonly ContractBindingTo[]): JudgedBinding[] =>
  bindings.flatMap((b) => b.contracts.map((contract) => ({ targetScopeId, callerScopeId: b.callerScopeId, contract })));

/**
 * The retire guard's half that only the archive's own transaction can hold (#4401): the installs outside
 * `family` with a live contract binding into it that `judged` does not have, so one made after the guard
 * read them. `family` is the scope and the children archived with it.
 */
export function unjudgedBindingCallers(sql: SwitchSql, tenantId: string, family: readonly string[], judged: readonly JudgedBinding[]): string[] {
  return unjudgedAmong(family, family.flatMap((target) => judgedBindingsOf(target, contractBindingsToIn(sql, tenantId, target))), judged);
}

/** `unjudgedBindingCallers` over bindings already read: `held`, those into `family` now. */
export function unjudgedAmong(family: readonly string[], held: readonly JudgedBinding[], judged: readonly JudgedBinding[]): string[] {
  const key = (b: JudgedBinding) => `${b.targetScopeId} ${b.callerScopeId} ${b.contract}`;
  const read = new Set(judged.map(key));
  return [...new Set(held.filter((b) => !family.includes(b.callerScopeId) && !read.has(key(b))).map((b) => b.callerScopeId))].sort();
}

/** The `conflict` an archive is refused with for `unjudgedBindingCallers`' answer. */
export function unjudgedBindingRefusal(callers: readonly string[]): string {
  const [were, them] = callers.length === 1 ? ['was', 'it'] : ['were', 'them'];
  return `install_bound: ${callers.join(', ')} ${were} bound to this install while it was being archived; bind ${them} elsewhere, then archive again`;
}

/**
 * A list of contract bindings as the fact a reconcile records beside its receipt (`Scope.boundShapes`)
 * and `provisionReconcileTarget` compares with the directory's list now: one line per (install,
 * contract), sorted. The v2 prefix makes pre-identity receipts due for a normal reconcile.
 */
export function seatedContractsOf(bindings: readonly ContractBindingTo[]): string[] {
  // A line with personal data reads ` personal` after it, and one used as the person ` person`, so
  // only a binding that has either is due again.
  return bindings
    .flatMap((b) =>
      b.contracts.map(
        (c) => `v2 ${b.vertical} ${b.callerScopeId} ${c}${b.personal?.includes(c) ? ' personal' : ''}${b.person?.includes(c) ? ' person' : ''}`,
      ))
    .sort();
}

/**
 * The directory's contract bindings per install, as `provisionReconcileTarget` compares them, from one
 * read. Null from a directory that cannot answer them: they are then not judged.
 */
export async function contractsToInstalls(
  admin: Partial<Pick<HostAdmin, 'contractBindingTargets'>>,
  actor: PlatformActorId,
): Promise<ReadonlyMap<string, readonly string[]> | null> {
  if (typeof admin.contractBindingTargets !== 'function') return null;
  return new Map((await admin.contractBindingTargets(actor)).map((t) => [t.targetScopeId, seatedContractsOf(t.bindings)]));
}

/** A `peer_bindings.contracts` value: a JSON list of contract names. Anything else names none. */
export function contractListOf(text: string | null | undefined): string[] {
  if (!text) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((c): c is string => typeof c === 'string' && c.length > 0) : [];
  } catch {
    return [];
  }
}

/** The contracts a binding write was given, as the directory stores them: the sorted, distinct list. Null: none were given. */
export function contractsColumnOf(contracts: readonly string[] | undefined): string | null {
  return contracts ? JSON.stringify([...new Set(contracts)].sort()) : null;
}

/**
 * The `peer_bindings.contracts` value a write leaves: the list it was given, an empty one as null (the
 * row then admits by `peers` alone); given none (null), the list the row already holds.
 */
export function contractsColumnAfter(given: string | null, held: string | null | undefined): string | null {
  if (given === null) return held ?? null;
  return contractListOf(given).length === 0 ? null : given;
}

/**
 * K-63: the `peer_bindings.people` value a write leaves. `true` records that the tenant bound this
 * install as the caller's people master, `false` takes the record off, and absent keeps what the row
 * already holds, so a binding moved to another install of the master stays the master's. A cleared
 * binding takes it with it. Null where the row holds none, which every row written before it was.
 */
export function peopleColumnAfter(given: boolean | undefined, held: number | null | undefined): 1 | null {
  if (given === undefined) return held === 1 ? 1 : null;
  return given ? 1 : null;
}

/** A `peer_bindings` row as `HostAdmin.peerBinding` answers it. */
export function peerBindingOf(
  tenantId: TenantId,
  callerScopeId: ScopeId,
  vertical: string,
  row: { target_scope_id: string; invalidated: number; contracts?: string | null; people?: number | null },
): PeerBinding {
  const contracts = contractListOf(row.contracts);
  return {
    tenantId,
    callerScopeId,
    vertical,
    targetScopeId: row.target_scope_id as ScopeId,
    invalidated: row.invalidated === 1,
    ...(contracts.length > 0 ? { contracts } : {}),
    ...(row.people === 1 ? { people: true as const } : {}),
  };
}

/**
 * K-63: the app a people master's name reaches in `tenant`, as a call by that name reaches it: the app
 * registered as exactly that name where one is live, else the tenant's pinned `<tenantSlug>/<name>`
 * where that is live, else the name itself. `scopes` are the tenant's scopes registered under a spelling
 * of `master`. Two apps a tenant runs as `crm` and `<tenantSlug>/crm` are two apps, and only one of them
 * is the master. A tenant's marked pick takes precedence. A stale or foreign pick has no answer.
 */
export function peopleMasterAppIn(
  scopes: Iterable<VerticalInstanceCandidate>, tenant: PeerTenant, master: string, pick?: HeldPeerBinding,
): string | null {
  const live = [...scopes].filter((s) => isPeerInstanceOf(s, tenant, master));
  if (pick) {
    if (pick.invalidated || !samePeerVertical(pick.vertical, master, tenant.slug)) return null;
    return live.find((s) => s.id === pick.targetScopeId && samePeerVertical(s.vertical, pick.vertical, tenant.slug))?.vertical ?? null;
  }
  if (live.some((s) => s.vertical === master)) return master;
  return live.find((s) => s.vertical !== null)?.vertical ?? master;
}

/**
 * K-63: whether a call that reached the app `targetApp` (its registered name) is the caller's people
 * master asked through a binding the tenant did not make as one. `masterApp` is the app the caller's
 * running version takes its people from, as its name reaches it (`peopleMasterAppIn`; null: none);
 * `binding` is the caller's row the call's name reaches (`peerBindingFor`), with its `people` record.
 * True only for a call to that very app whose row is absent or does not record the tenant's choice: a
 * master the platform resolved by name, or a row an older write left, which the backfill records.
 */
export function peopleMasterUnbound(
  masterApp: string | null | undefined,
  targetApp: string | null | undefined,
  binding: { readonly people?: boolean | number | null } | undefined,
): boolean {
  if (!masterApp || masterApp !== targetApp) return false;
  return binding?.people !== true && binding?.people !== 1;
}

/** What `applyContractBindings` did to one scope. */
export interface ContractBindingsApplied {
  /** Markers written or brought back. */
  readonly bound: number;
  /** Live markers no binding names any more, tombstoned. */
  readonly unbound: number;
}

/**
 * Make the scope's live bound markers exactly `bindings` (app-contracts step 5), in the caller's
 * transaction. Each listed (install, contract) gets its marker, written or brought back from a
 * tombstone: a marker is the tenant's binding, never an operator's revoke, so a binding made again
 * is live again. Each live marker no binding names is tombstoned, never deleted (K-21). For each
 * listed contract this scope offers, the offer's keys are SEATED (`seatScopeTuple`): a key an
 * operator or the peer switch tombstoned stays so. A key a binding seated is never taken back here:
 * once its marker goes, the checker no longer counts it (`boundOfferedKeys`). A contract the binding
 * names as `personal` gets a `bound-personal:` marker beside its own, converged the same way: written
 * or brought back while the caller's running use takes personal data, tombstoned once it does not.
 * D-89 part C: a contract the binding names as `person` gets a `bound-person:` marker the same way, and
 * its offered keys are not seated: the install's use acts as the person, so it holds them only on a
 * person's call through it. A key an earlier use as the app seated stays as evidence, inert while the
 * marker stands (`boundOfferedKeys`).
 *
 * Only ever called with the directory's whole list for the scope. A provision that carries no list
 * (an older platform) does not call it, so markers are left exactly as they are.
 */
export function applyContractBindings(
  db: SwitchSql,
  input: { scopeId: string; bindings: readonly ContractBindingTo[]; peers: PeerDeclarations; offers: OfferDeclarations; at: string },
): ContractBindingsApplied {
  const wanted = new Map<string, PeerSeat>();
  for (const b of input.bindings) {
    // The name the door and the checker will read this caller under: the declared spelling, when a
    // `peers` entry names it by the bare slug, else the one its live markers were written under
    // (#4631), so a version that drops that entry keeps the install's markers, keys and switch.
    const { vertical } = peerCallerOnScope(db, input.peers, { vertical: b.vertical, scope: b.callerScopeId as ScopeId, tenantSlug: b.tenantSlug });
    for (const contract of b.contracts) {
      const m = boundMarker({ vertical, contract, callerScopeId: b.callerScopeId });
      const identity = { ...m, relation: BOUND_APP_PREFIX + b.vertical };
      wanted.set(`${identity.subject}\u0000${identity.relation}\u0000${identity.object}`, identity);
      wanted.set(`${m.subject}\u0000${m.relation}\u0000${m.object}`, m);
      if (b.personal?.includes(contract)) {
        const personal = { ...m, relation: BOUND_PERSONAL_PREFIX + contract };
        wanted.set(`${personal.subject}\u0000${personal.relation}\u0000${personal.object}`, personal);
      }
      if (b.person?.includes(contract)) {
        const person = { ...m, relation: BOUND_PERSON_PREFIX + contract };
        wanted.set(`${person.subject}\u0000${person.relation}\u0000${person.object}`, person);
      }
    }
  }
  // The (install, contract) pairs whose use acts as the person: their markers seat no key.
  const asPerson = new Set(
    [...wanted.values()]
      .filter((m) => m.relation.startsWith(BOUND_PERSON_PREFIX))
      .map((m) => `${m.subject}\u0000${BOUND_RELATION_PREFIX}${m.relation.slice(BOUND_PERSON_PREFIX.length)}\u0000${m.object}`),
  );
  const live = db.all(
    `SELECT subject, relation, object FROM _substrat_tuples
      WHERE (substr(relation, 1, ${BOUND_RELATION_PREFIX.length}) = ? OR substr(relation, 1, ${BOUND_APP_PREFIX.length}) = ?
             OR substr(relation, 1, ${BOUND_PERSONAL_PREFIX.length}) = ? OR substr(relation, 1, ${BOUND_PERSON_PREFIX.length}) = ?)
        AND revoked_at IS NULL`,
    BOUND_RELATION_PREFIX, BOUND_APP_PREFIX, BOUND_PERSONAL_PREFIX, BOUND_PERSON_PREFIX,
  ) as { subject: string; relation: string; object: string }[];
  let unbound = 0;
  for (const row of live) {
    if (wanted.has(`${row.subject}\u0000${row.relation}\u0000${row.object}`)) continue;
    db.run(
      'UPDATE _substrat_tuples SET revoked_at = ? WHERE subject = ? AND relation = ? AND object = ? AND revoked_at IS NULL',
      input.at, row.subject, row.relation, row.object,
    );
    if (row.relation.startsWith(BOUND_RELATION_PREFIX)) unbound += 1;
  }
  const liveKeys = new Set(live.map((r) => `${r.subject}\u0000${r.relation}\u0000${r.object}`));
  let bound = 0;
  for (const [key, m] of wanted) {
    db.run(
      `INSERT INTO _substrat_tuples (subject, relation, object, expires_at, revoked_at) VALUES (?, ?, ?, NULL, NULL)
       ON CONFLICT (subject, relation, object) DO UPDATE SET revoked_at = NULL, expires_at = NULL`,
      m.subject, m.relation, m.object,
    );
    if (m.relation.startsWith(BOUND_APP_PREFIX) || m.relation.startsWith(BOUND_PERSONAL_PREFIX) || m.relation.startsWith(BOUND_PERSON_PREFIX)) continue;
    if (!liveKeys.has(key)) bound += 1;
    if (asPerson.has(key)) continue;
    const offer = input.offers.get(m.relation.slice(BOUND_RELATION_PREFIX.length));
    for (const permission of [...(offer?.permissions ?? [])].sort()) {
      const seat = seatScopeTuple(m.subject, `granted:${permission}`, `scope:${input.scopeId}`, null);
      db.run(seat.sql, ...seat.params);
    }
  }
  return { bound, unbound };
}

/** One grant provisioning seats — handed to `seatScopeTuple` by each adapter. */
export interface PeerSeat {
  readonly subject: string;
  readonly relation: string;
  readonly object: string;
}

/**
 * D-83: what a named environment's scope may be seated with for its peers, by peer app: at most the
 * keys the app's install holds live for that peer (its `peerGrantsStatus`), so an environment never
 * holds more than production does. A peer the install holds nothing for, or holds switched off, is
 * absent, and an absent peer seats nothing.
 */
/**
 * D-83: the `_substrat_meta` key a hosted scope stores a named environment's `PeerSeatCap` under (JSON).
 * Store-local (`STORE_LOCAL_META_KEYS`): no dump carries it and a load keeps the destination's own, so
 * an install restored from an environment's data takes no cap, and an environment restored into keeps its.
 */
export const ENVIRONMENT_PEER_CAP_META_KEY = 'environment_peer_cap';

export type PeerSeatCap = Readonly<Record<string, readonly string[]>>;

/**
 * The keys a cap lists for one peer: its OWN entry, and only an array. A slug is a name a manifest
 * picks (`constructor` is a valid one), and a stored cap is parsed JSON, so an inherited property must
 * never read as a peer's entry. Undefined: the cap names no such peer.
 */
function capKeysOf(cap: PeerSeatCap, vertical: string): readonly string[] | undefined {
  if (!Object.prototype.hasOwnProperty.call(cap, vertical)) return undefined;
  const keys = cap[vertical];
  return Array.isArray(keys) ? keys : undefined;
}

/**
 * D-83: the declarations a named environment's scope runs under, bounded by its stored cap: a peer the
 * cap does not name is no peer here, and one it names keeps only the keys it lists. What the checker
 * (`boundToPeerDeclarations`) and the door (`admitPeer`) read, so a key the install no longer holds
 * stops counting as soon as a seat stores the new cap, without a tuple being touched, and counts again
 * when the install holds it again. `undefined` (an install, or a scope never seated as an environment)
 * leaves the declarations as they are.
 */
export function capPeerDeclarations(peers: PeerDeclarations, cap: PeerSeatCap | undefined): PeerDeclarations {
  if (cap === undefined) return peers;
  const out = new Map<string, PeerDeclaration>();
  for (const [key, peer] of peers) {
    const allowed = capKeysOf(cap, peer.vertical);
    if (!allowed) continue;
    out.set(key, { ...peer, permissions: new Set([...peer.permissions].filter((p) => allowed.includes(p))) });
  }
  return out;
}

/** The cap an install's peer status sets on an environment of the same app: its live keys, peer by peer. */
export function peerSeatCapOf(install: readonly { vertical: string; calls: string; held?: readonly string[] }[]): PeerSeatCap {
  const cap: Record<string, readonly string[]> = {};
  for (const row of install) if (row.calls === 'on' && row.held?.length) cap[row.vertical] = [...row.held];
  return cap;
}

/**
 * The grants a scope holds for its declared peers: `vertical:<slug>` / `granted:<perm>` /
 * `scope:<id>`, one per declared key, in a stable order. Seated with `seatScopeTuple` — so a
 * grant an operator's switch tombstoned stays tombstoned (#1659), and a peer whose switch is off
 * gets nothing seated at all.
 *
 * D-83: `cap` bounds the seat for a named environment's scope (`peerSeatCapOf` over its install):
 * only a key both declared here and in the cap is seated. Absent for an install, which seats all it declares.
 */
export function peerSeats(peers: PeerDeclarations, scopeId: string, cap?: PeerSeatCap): PeerSeat[] {
  const out: PeerSeat[] = [];
  for (const peer of [...peers.values()].sort((a, b) => a.vertical.localeCompare(b.vertical))) {
    const allowed = cap === undefined ? undefined : (capKeysOf(cap, peer.vertical) ?? []);
    for (const permission of [...peer.permissions].sort()) {
      if (allowed !== undefined && !allowed.includes(permission)) continue;
      out.push({ subject: peerSubjectRef(peer.vertical), relation: `granted:${permission}`, object: `scope:${scopeId}` });
    }
  }
  return out;
}

/**
 * The checker a host evaluates every check through, bounded by the RUNNING peer declaration
 * (#2263): a `vertical:<slug>` subject holds a key only when the code serving the scope declares
 * that key for that peer, AND the inner checker finds it held. Every other subject is the inner
 * checker's, untouched — the same object methods, called with the same arguments.
 *
 * Why it is needed: a peer's keys are materialised as scope tuples by `peerSeats`, and a seat
 * only ever adds (`seatScopeTuple`). A version that narrows a peer (drops a key) or drops the peer
 * altogether left every scope holding the old keys live, so the narrowing a reviewer approved in
 * the permission diff never took effect, and `peerCovers` (#1705's exported-event gate) answered
 * `held` for a peer the running code no longer declares. Retiring the tuples at reconcile is not
 * the answer: a tombstone would block the seat the day the key is declared again (#1659 leaves
 * tombstones alone, by design), a DELETE would erase K-21 evidence, and either would only land
 * on the next reconcile. Bounding the evaluation lands with the version, on its first call.
 *
 * So the stale tuple stays as evidence and is inert. A key declared again is held again through
 * the tuple still there; an operator's tombstone stays a tombstone; the kill switch's OFF/ON moves
 * the tuples as before and can never give back more than the declaration names.
 *
 * Fail closed: when `declarations` throws or answers nothing, a peer subject holds nothing — the
 * raw tuples are never consulted on their own. `declarations` is read on every call and must be
 * O(1) (a cached map, rebuilt only when the registered module set changes); the lookup in it is
 * a `Map.get`.
 */
export function boundToPeerDeclarations(
  inner: PermissionChecker,
  declarations: () => PeerDeclarations | undefined,
  /**
   * App-contracts step 5: the keys `subject` holds on `node`'s scope by its bindings
   * (`boundOfferedKeys` over that scope's tuples). A vertical subject's `scope` is its calling
   * install, which is what a marker names. Read per check of a vertical subject only.
   */
  bound?: (subject: VerticalCaller, node: Node) => ReadonlySet<string>,
  /**
   * D-96 (#3436): the keys of the person contract this scope's running code offers
   * ({@link PERSON_CONTRACT_OFFER}). A subject admitted with `asks: 'person'` holds exactly these, for
   * its one call, from the offer rather than from tuples: nothing was seated for it. Without this, such
   * a subject holds nothing.
   */
  personKeys?: (node: Node) => ReadonlySet<string>,
): PermissionChecker {
  const asksPerson = (subject: CheckSubject): boolean => subject.kind === 'vertical' && subject.asks === 'person';
  const askedKeys = (node: Node): ReadonlySet<string> => {
    try {
      return personKeys?.(node) ?? NO_KEYS;
    } catch {
      return NO_KEYS;
    }
  };
  /** The keys a vertical subject may hold on `node` under the running code; empty when unknown or unreadable. */
  const declaredKeys = (subject: { id: string; scope: ScopeId }, node: Node): ReadonlySet<string> => {
    let peer: ReadonlySet<string>;
    try {
      peer = declarations()?.get(subject.id)?.permissions ?? NO_KEYS;
    } catch {
      peer = NO_KEYS;
    }
    if (!bound) return peer;
    let byBinding: ReadonlySet<string>;
    try {
      byBinding = bound({ vertical: subject.id, scope: subject.scope }, node);
    } catch {
      byBinding = NO_KEYS;
    }
    if (byBinding.size === 0) return peer;
    return new Set([...peer, ...byBinding]);
  };
  const bounded: PermissionChecker = {
    check: (subject, permission, node, entity) => {
      if (asksPerson(subject)) {
        if (!askedKeys(node).has(permission)) return Promise.resolve({ allowed: false, checked: permission, node });
        // The proof says what admitted it: the person question this call was vouched for, on this node.
        const object = objectRef.parse(node.scopeId ? `scope:${node.scopeId}` : `tenant:${node.tenantId}`);
        return Promise.resolve({ allowed: true, proof: [{ subject: objectRef.parse(`vertical:${subject.id}`), relation: 'asks-person', object }] });
      }
      if (subject.kind === 'vertical' && !declaredKeys(subject, node).has(permission)) {
        return Promise.resolve({ allowed: false, checked: permission, node });
      }
      return inner.check(subject, permission, node, entity);
    },
    covers: async (subject, required, node) => {
      if (asksPerson(subject)) {
        const keys = askedKeys(node);
        const missing = required.filter((p) => !keys.has(p));
        return missing.length === 0 ? { covered: true, missing: [] } : { covered: false, missing };
      }
      if (subject.kind !== 'vertical') return inner.covers(subject, required, node);
      const keys = declaredKeys(subject, node);
      const asked = required.filter((p) => keys.has(p));
      const answer = await inner.covers(subject, asked, node);
      const innerMissing = new Set<string>(answer.covered ? [] : answer.missing);
      const missing = required.filter((p) => !keys.has(p) || innerMissing.has(p));
      return missing.length === 0 ? { covered: true, missing: [] } : { covered: false, missing };
    },
  };
  if (inner.holdings) {
    const holdings = inner.holdings.bind(inner);
    bounded.holdings = async (subject, node) => {
      if (asksPerson(subject)) return { permissions: [...askedKeys(node)] as PermissionKey[], roles: [], granted: [], narrowed: [] };
      const held = await holdings(subject, node);
      if (subject.kind !== 'vertical') return held;
      const keys = declaredKeys(subject, node);
      return {
        permissions: held.permissions.filter((p) => keys.has(p)),
        // A role is authority by expansion; a peer is declared keys, never a role.
        roles: [],
        granted: held.granted.filter((p) => keys.has(p)),
        narrowed: held.narrowed.filter((n) => keys.has(n.permission)),
      };
    };
  }
  if (inner.grantedEntities) {
    const grantedEntities = inner.grantedEntities.bind(inner);
    bounded.grantedEntities = (subject, permission, node, entityType, checkEntity, options) => {
      // A person question names one login; it is granted no entity to enumerate.
      if (asksPerson(subject) || (subject.kind === 'vertical' && !declaredKeys(subject, node).has(permission))) {
        return Promise.resolve({ kind: 'ids', ids: [], nextCursor: null });
      }
      return grantedEntities(subject, permission, node, entityType, checkEntity, options);
    };
  }
  // Only narrows, so the built-in evaluator's node-wide `all` still holds for it. A person question
  // is the one widening, and it enumerates nothing: here, and in `grantedEntitiesForContext`, which
  // answers it before its node-wide `all`.
  return inheritTupleTrust(inner, bounded);
}

const NO_KEYS: ReadonlySet<string> = new Set<string>();

/**
 * What a delivered batch runs as (#1705, and D-89 row 14 step 2), or why nothing of it runs.
 *
 * `peer` is `admitPeer`'s subject for a delivery: the producer is a declared peer here, or bound for a
 * contract this app offers, with its switch on. Its `from` imports run as it, as they always have.
 *
 * `peer: null` admits a batch whose only handlers here are a USE's (`events.uses`): the producer is no
 * peer of this app, and needs to be none. The tenant bound this install to it for the contract, the
 * platform's directory chose this scope as the receiver from that binding, and the router vouched for
 * the producer, as D-96's person question is admitted by no declaration and no marker. The kill switch
 * still holds. Those handlers run as this app, so the producer is granted nothing here.
 *
 * Anything else pauses the whole batch, as before: a batch that also carries an event or a withheld
 * row a `from` import would handle must not run half, since the pull path then moves the watermark past
 * the half that did not.
 */
export type ImportAdmission = { peer: CheckSubject | null } | { paused: string };

export function admitImport(
  db: SwitchSql,
  peers: PeerDeclarations,
  caller: VerticalCaller,
  offers: OfferDeclarations | undefined,
  wants: { peerHandled: boolean; useHandled: boolean; bareImport?: boolean },
  pushed = false,
): ImportAdmission {
  // A push has no watermark. Journal unhandled events (including withheld uses) without
  // granting a peer subject or retrying a delivery that can never run a handler.
  if (pushed && !wants.peerHandled && !wants.useHandled) {
    if (wants.bareImport) return { paused: `an import may name '${caller.vertical}' by its bare name` };
    return { peer: null };
  }
  caller = peerCallerOnScope(db, peers, caller);
  try {
    return { peer: admitPeer(db, peers, caller, null, offers) };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (wants.peerHandled || !wants.useHandled) return { paused: reason };
    if (subjectSwitchedOff(db, peerSubjectRef(caller.vertical))) {
      return { paused: `app '${caller.vertical}' is switched off on this scope — restoreToPeer turns it back on` };
    }
    return { peer: null };
  }
}

/**
 * The door's admission (#1706), run inside the scope's own serialized task on every call, so a
 * switch pulled between two calls refuses the second. Throws `forbidden` — a door refusal, never
 * a K-35 denial: no permission was checked, exactly as for a capability's allowlist. Returns the
 * check subject the operation then runs as, with every ordinary `ctx.check` inside it.
 *
 * `operation: null` is a delivery (#1705), which names no operation and so meets no allowlist, or
 * a call made for a person through this peer (#3161, `ScopeDelegation.via`), which the person's
 * own holdings and the delegation's ceiling govern instead.
 */
export function admitPeer(
  db: SwitchSql,
  peers: PeerDeclarations,
  caller: VerticalCaller,
  operation: string | null,
  offers?: OfferDeclarations,
  /**
   * D-89 part C: the call is a person's through `caller` (`ScopeDelegation.via`, or a run a person
   * started through it), not the app's own. Only then does a contract its use takes as the person
   * (`bound-person:`) admit it; on its own call, or a delivery, such a binding admits nothing.
   */
  opts: { forPerson?: boolean } = {},
): CheckSubject {
  // #4631: an install no `peers` entry names is read under the name its binding recorded. A person
  // question too, so a switch pulled under that name holds for it.
  caller = peerCallerOnScope(db, peers, caller);
  // D-96 (#3436): a dependent asking the install whose call it serves who a person is. Admitted to
  // the person contract's operations this app offers and nothing else, by no declaration and no
  // marker: the platform vouched for the pairing on this one call. The kill switch still holds.
  if (caller.asks === 'person') return admitPersonQuestion(db, caller, operation, offers);
  const declared = peers.get(caller.vertical);
  // App-contracts step 5: an install a tenant bound here for a contract this app still offers is
  // admitted too, to that contract's operations. A marker for a contract no longer offered admits
  // nothing — the offer is the running code's, the marker only the tenant's choice.
  const bound =
    offers && offers.size > 0
      ? (opts.forPerson ? boundContractsOf(db, caller) : boundAppContractsOf(db, caller)).flatMap((c) => {
          const offer = offers.get(c);
          return offer ? [offer] : [];
        })
      : [];
  if (!declared && bound.length === 0) {
    throw substratError(
      'forbidden',
      `app '${caller.vertical}' is not a declared peer of this app — a peer is declared in ` +
        `the target's module manifest (\`peers\`), and reviewed in its PERMISSIONS.md` +
        (offers && offers.size > 0
          ? `; nor is this install of it bound here for a contract this app offers (\`offers\`)`
          : ''),
    );
  }
  if (subjectSwitchedOff(db, peerSubjectRef(caller.vertical))) {
    throw substratError(
      'forbidden',
      `app '${caller.vertical}' is switched off on this scope — restoreToPeer turns it back on`,
    );
  }
  if (
    operation !== null &&
    !declared?.operations.has(operation) &&
    !bound.some((offer) => offer.operations.has(operation))
  ) {
    throw substratError(
      'forbidden',
      `app '${caller.vertical}' may not invoke '${operation}' — it is not among the operations ` +
        (bound.length > 0
          ? `this app's \`peers\` declaration or the contracts it is bound to here (${bound.map((o) => o.contract).join(', ')}) allow it`
          : `this app's \`peers\` declaration allows it`),
    );
  }
  return { kind: 'vertical', id: caller.vertical, scope: caller.scope };
}

/** The platform's person contract as an offer names it (app contracts §3). */
export const PERSON_CONTRACT_OFFER = '@substrat/identity.person@1';

function admitPersonQuestion(
  db: SwitchSql,
  caller: VerticalCaller,
  operation: string | null,
  offers: OfferDeclarations | undefined,
): CheckSubject {
  const offer = offers?.get(PERSON_CONTRACT_OFFER);
  if (operation === null || !offer?.operations.has(operation)) {
    throw substratError(
      'forbidden',
      `app '${caller.vertical}' may ask this install only the person contract's questions while it serves ` +
        `a call from it, and '${operation ?? 'a delivery'}' is not one this app offers (${PERSON_CONTRACT_OFFER})`,
    );
  }
  if (subjectSwitchedOff(db, peerSubjectRef(caller.vertical))) {
    throw substratError('forbidden', `app '${caller.vertical}' is switched off on this scope — restoreToPeer turns it back on`);
  }
  return { kind: 'vertical', id: caller.vertical, scope: caller.scope, asks: 'person' };
}

/**
 * Move one peer's kill switch on one scope. Idempotent, and `held: false` with nothing written
 * when the peer has no authority reaching the scope: no grant and no marker here, and no live
 * TENANT-level `vertical:<slug>` grant (`tenantHeld`, which the caller reads from the directory).
 * A typo'd slug, or a peer this scope was never provisioned with, must not write a marker that
 * silently blocks it the day a version declaring it lands. A peer whose only authority here is a
 * tenant-level grant IS held (#2030): OFF writes the marker, which the door and the evaluator
 * both refuse it on, and tombstones nothing. Run inside one transaction.
 */
export function switchPeer(
  db: SwitchSql,
  input: { vertical: string; scopeId: string; to: 'on' | 'off'; at: string; tenantHeld?: boolean; fence?: string },
): SwitchOutcome {
  const { vertical, ...rest } = input;
  return moveSwitch(db, 'peer', { key: vertical, ...rest });
}

/** One peer's position on one scope, as `peerGrantsStatus` enumerates them. */
export interface PeerGrantsRow {
  vertical: string;
  calls: 'on' | 'off' | 'ungranted';
  /**
   * D-83: the keys the peer holds live on this scope, bounded as `calls` is (a key the running code
   * declares for it, or one a live marker binds). Empty unless `calls` is `on`. What a named
   * environment of the app may be seated with at most (`peerSeatCapOf`).
   */
  held: string[];
}

/**
 * Every peer this scope holds or has held grants for, and where each stands (#1706) — the
 * read half of the kill switch, and `systemGrantsStatus`'s shape with the subject swapped.
 *
 * One SELECT enumerating the `vertical:<slug>` subjects this scope's storage has a `granted:`
 * tuple or an OFF marker for — revoked rows included, deliberately: a peer whose grants were
 * tombstoned must keep appearing, as `ungranted`, rather than vanishing from the view that
 * exists to say where it stands. A peer the scope never had any row for is absent, which is
 * the honest answer to "what does this scope know about peers" — "not installed here" is a
 * fact the DIRECTORY holds, not this storage, and the surfaces above join the two.
 *
 * Then `subjectGrantState` per subject: the SAME predicate `admitPeer` refuses on, so the
 * status a tenant reads and the answer the next call gets cannot disagree. And (#2263) the same
 * bound the checker applies (`boundToPeerDeclarations`): `on` needs a live grant of a key the
 * RUNNING declaration names, so a peer the code no longer declares, or whose only live grants
 * are keys it dropped, reads `ungranted` — what its next call meets. A key counts too when it is one
 * of a contract the running code offers that a live marker binds an install of the app for
 * (app-contracts step 5). An OFF position stays `off`:
 * it was put there on purpose and is still recorded, whatever the declaration says.
 *
 * `substr` rather than `LIKE`, as everywhere on this table: `LIKE` is case-insensitive in
 * SQLite and a Durable Object caps its patterns (#1655).
 */
export function peerGrantsStatus(db: SwitchSql, now: string, declarations: PeerDeclarations, offers: OfferDeclarations): PeerGrantsRow[] {
  const rows = db.all(
    `SELECT DISTINCT subject FROM _substrat_tuples
      WHERE substr(subject, 1, ${PEER_SUBJECT_PREFIX.length}) = '${PEER_SUBJECT_PREFIX}'
        AND (substr(relation, 1, 8) = 'granted:' OR relation = '${SYSTEM_SWITCH_OFF_RELATION}')
      ORDER BY subject`,
  ) as { subject: string }[];
  return rows.map((row) => {
    const vertical = row.subject.slice(PEER_SUBJECT_PREFIX.length);
    const calls = subjectGrantState(db, row.subject, now);
    const keys = new Set([...(declarations.get(vertical)?.permissions ?? []), ...boundKeysOfApp(db, offers, row.subject)]);
    const held = calls === 'on' ? heldOf(db, row.subject, now, keys) : [];
    return { vertical, calls: calls === 'on' && held.length === 0 ? 'ungranted' : calls, held };
  });
}

/**
 * The keys of every contract `offers` still names that a live marker binds any install of the app
 * `subject` is for, as itself: a marker with a live `bound-person:` beside it, on the same install, gives
 * the app none (D-89 part C).
 */
function boundKeysOfApp(db: SwitchSql, offers: OfferDeclarations, subject: string): string[] {
  if (offers.size === 0) return [];
  const rows = db.all(
    `SELECT DISTINCT b.relation FROM _substrat_tuples AS b
      WHERE b.subject = ? AND substr(b.relation, 1, ${BOUND_RELATION_PREFIX.length}) = ? AND b.revoked_at IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM _substrat_tuples AS p
           WHERE p.subject = b.subject AND p.object = b.object AND p.revoked_at IS NULL
             AND p.relation = ? || substr(b.relation, ${BOUND_RELATION_PREFIX.length + 1}))`,
    subject,
    BOUND_RELATION_PREFIX,
    BOUND_PERSON_PREFIX,
  ) as { relation: string }[];
  return rows.flatMap((r) => [...(offers.get(r.relation.slice(BOUND_RELATION_PREFIX.length))?.permissions ?? [])]);
}

/** Which of `keys` `subject` holds a live, unexpired grant of, sorted. The status read's bound. */
function heldOf(db: SwitchSql, subject: string, now: string, keys: ReadonlySet<string>): string[] {
  if (keys.size === 0) return [];
  const live = db.all(
    `SELECT relation FROM _substrat_tuples
      WHERE subject = ? AND substr(relation, 1, 8) = 'granted:'
        AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
    subject,
    now,
  ) as { relation: string }[];
  return [...new Set(live.map((row) => row.relation.slice('granted:'.length)).filter((k) => keys.has(k)))].sort();
}

/**
 * The tenant a peer name is read in: its id, and its directory slug (`tenants.slug`), which is
 * the one prefix a push pinned to that tenant registers under. Both come from the directory
 * row of the tenant the platform authenticated the caller in, never from the name being
 * matched. `slug: null` reads names exactly.
 */
export interface PeerTenant {
  readonly id: TenantId;
  readonly slug: string | null;
}

/**
 * The registered names a declared peer name reaches in one tenant (#2252) — the one rule, as
 * the list a directory query binds (`vertical IN (…)`).
 *
 * A push pinned to a tenant registers `<tenantSlug>/<slug>`, while `substrat.calls` and
 * `peers` name the bare `<slug>`. So a bare declared name reaches its exact spelling and THIS
 * tenant's pinned one, and nothing else: never another tenant's `<other>/<slug>` (a listed
 * vertical somebody else owns), and never the reverse — a declared `acme/crm` does not reach a
 * bare `crm`. An empty name reaches nothing.
 */
export function peerVerticalSpellings(declared: string, tenantSlug: string | null): string[] {
  if (declared === '') return [];
  return tenantSlug && !declared.includes('/') ? [declared, `${tenantSlug}/${declared}`] : [declared];
}

/** `registered` is one of `peerVerticalSpellings(declared, tenantSlug)`. */
export function samePeerVertical(registered: string | null | undefined, declared: string, tenantSlug: string | null): boolean {
  return registered != null && peerVerticalSpellings(declared, tenantSlug).includes(registered);
}

/**
 * The caller as THIS vertical's `peers` names it (#2252), run at the door before anything else
 * reads the caller: a declaration naming the caller's registered spelling wins; otherwise a
 * pinned `<tenantSlug>/<slug>` caller is the bare `<slug>` declared, when that is declared.
 * `tenantSlug` is the platform's (`verticalCaller`), so another tenant's `<other>/<slug>` stays
 * itself and is refused as undeclared. The result carries no slug: `admitPeer`, the door's pin
 * and the recorded subject all read the declared name.
 */
export function peerCallerAt(peers: PeerDeclarations, caller: VerticalCaller): VerticalCaller {
  const slug = caller.tenantSlug ?? null;
  const vertical = peers.has(caller.vertical)
    ? caller.vertical
    : ([...peers.keys()].find((declared) => samePeerVertical(caller.vertical, declared, slug)) ?? caller.vertical);
  // D-96: a person question stays one through the renaming; only the router ever sets it.
  return { vertical, scope: caller.scope, ...(caller.asks === 'person' ? { asks: 'person' as const } : {}) };
}

/**
 * The caller as THIS scope names it (D-89, #4631): `peerCallerAt`'s name while `peers` names the
 * caller; otherwise the name the live bound marker for the caller's install was written under,
 * when one is. A binding records its caller under the name the door read it by when it was made, so
 * a version that drops the `peers` entry folding a pinned `<tenantSlug>/<slug>` to `<slug>` leaves
 * that install's markers, seated keys and switch under `<slug>`. Reading the name from the marker
 * keeps all three in reach with no reconcile in between, and `applyContractBindings` keeps writing
 * under it.
 *
 * The caller's own spelling is asked first, then the bare one after its first `/`. A marker names
 * the install (`scope:<id>`), which is one install of one tenant, so another tenant's
 * `<other>/<slug>` finds no marker under `<slug>` for its own install; when the caller carries the
 * platform's `tenantSlug`, the prefix must be it as well. A person question (D-96) is renamed the
 * same way and stays one, so the switch recorded under the marker's name refuses it as well.
 */
export function peerCallerOnScope(db: SwitchSql, peers: PeerDeclarations, caller: VerticalCaller): VerticalCaller {
  const named = peerCallerAt(peers, caller);
  if (peers.has(named.vertical)) return named;
  const slash = caller.vertical.indexOf('/');
  if (slash < 0 || (caller.tenantSlug != null && caller.vertical.slice(0, slash) !== caller.tenantSlug)) return named;
  const bare = caller.vertical.slice(slash + 1);
  if (bare === '' || hasLiveBoundMarker(db, caller.vertical, caller.scope)) return named;
  return hasLiveBoundMarker(db, bare, caller.scope) ? { ...named, vertical: bare } : named;
}

function hasLiveBoundMarker(db: SwitchSql, vertical: string, install: string): boolean {
  return db.all(
    `SELECT 1 FROM _substrat_tuples
      WHERE subject = ? AND object = ? AND substr(relation, 1, ${BOUND_RELATION_PREFIX.length}) = ? AND revoked_at IS NULL
      LIMIT 1`,
    peerSubjectRef(vertical), `scope:${install}`, BOUND_RELATION_PREFIX,
  ).length > 0;
}

/**
 * A directory row, as much of it as the resolution reads. The parent, the type and the creation
 * time decide which of several installs is the home scope (#3625), so every directory hands them in.
 */
export type VerticalInstanceCandidate =
  Pick<Scope, 'id' | 'tenantId' | 'vertical' | 'status' | 'kind' | 'forkedFrom' | 'parentScopeId' | 'scopeType'> & {
    /** ISO 8601, as the directory stores it: compared as text, as `homeScopeIn` orders the rows. */
    readonly createdAt: string;
  };

/**
 * A live instance of the peer name `vertical` in `tenant`: of THAT tenant, registered under a
 * spelling of THAT vertical, primary (`isPrimaryScope`: not a fork, not a preview — a preview
 * must never receive another app's production calls), `active` (a suspended or archived
 * instance answers nothing), and parentless: a child scope (K-64) is never the app another app
 * calls by name. A contract binding alone may name a child (`isBoundPeerTarget`). What a call by
 * name and a binding made for no contract count.
 */
export function isPeerInstanceOf(scope: VerticalInstanceCandidate, tenant: PeerTenant, vertical: string): boolean {
  return scope.tenantId === tenant.id && samePeerVertical(scope.vertical, vertical, tenant.slug) &&
    scope.status === 'active' && isPrimaryScope(scope) && scope.parentScopeId == null;
}

/**
 * Whether an explicit binding may name `scope` as its target (D-84 as D-94 amends it). Every live
 * instance (`isPeerInstanceOf`), and for a binding made for a contract (`contractBound`) also a child
 * scope of one: a plugin is bound to the scope it is for, the app's home scope or a child of it. The
 * caller reaches in the child what that scope itself grants it: the offers of the contracts bound
 * there, by its own markers, and whatever the app's `peers` names the caller for.
 * The child's parent must be a live instance itself, as it must for the child door: suspending the
 * app stops its plugins' calls into every child. `scopes` is the tenant's, as resolution is handed
 * them, so a parent that is missing from them refuses.
 */
export function isBoundPeerTarget(
  scope: VerticalInstanceCandidate,
  scopes: Iterable<VerticalInstanceCandidate>,
  tenant: PeerTenant,
  vertical: string,
  contractBound: boolean,
): boolean {
  if (isPeerInstanceOf(scope, tenant, vertical)) return true;
  if (!contractBound || scope.parentScopeId == null || !isPeerInstanceOf({ ...scope, parentScopeId: null }, tenant, vertical)) return false;
  for (const parent of scopes) if (parent.id === scope.parentScopeId) return isPeerInstanceOf(parent, tenant, vertical);
  return false;
}

/**
 * "The instance of vertical Y in tenant T" (#1706) — the one rule every directory applies.
 *
 * A candidate is a live instance of that vertical in that tenant (`isPeerInstanceOf`). An exact
 * spelling wins over the
 * tenant-pinned one, so a tenant running both `crm` and `<tenant>/crm` still resolves.
 * Exactly one → `resolved`; none → `not-installed`. More than one → the app's home scope in the
 * tenant (K-64, D-75, #3625: the earliest live install, `homeScopeAmong`, the rule `homeScopeIn`
 * applies to the directory) when it is one of them; otherwise `ambiguous`, refused rather than
 * guessed. A home scope that is not active (suspended) is not substituted by another install.
 *
 * The tenant is a parameter, and it is the ONLY tenant searched: nothing in a caller's request
 * names a tenant, so a cross-tenant answer is not reachable from here.
 */
export function resolveVerticalInstanceFrom(
  scopes: Iterable<VerticalInstanceCandidate>,
  tenant: PeerTenant,
  vertical: string,
): VerticalResolution {
  const tenantId = tenant.id;
  const all = [...scopes];
  const matches = all.filter((scope) => isPeerInstanceOf(scope, tenant, vertical));
  const exact = matches.filter((scope) => scope.vertical === vertical);
  const chosen = exact.length > 0 ? exact : matches;
  const [only] = chosen;
  if (only && chosen.length === 1) {
    return { outcome: 'resolved', instance: { tenantId: only.tenantId, scopeId: only.id, vertical } };
  }
  if (chosen.length === 0) return { outcome: 'not-installed', tenantId, vertical };
  // The home scope is judged among every scope of the chosen spelling, suspended ones included, so a
  // suspended home keeps the role and a later install never stands in for it.
  const spelling = only!.vertical;
  const home = homeScopeAmong(all.filter((s) => s.tenantId === tenantId && s.vertical === spelling));
  if (home && chosen.some((s) => s.id === home.id)) {
    return { outcome: 'resolved', instance: { tenantId: home.tenantId, scopeId: home.id, vertical }, among: chosen.length };
  }
  return { outcome: 'ambiguous', tenantId, vertical, count: chosen.length };
}

/** One `peer_bindings` row of a caller, as much of it as the name rule reads. */
export interface HeldPeerBinding {
  readonly vertical: string;
  readonly targetScopeId: string;
  readonly invalidated: boolean;
}

/**
 * The caller's binding a name reaches: the one read rule for `peer_bindings.vertical` (#2252). A pinned
 * app has two names, `<tenantSlug>/<slug>` and the bare one, and its row may stand under either, so:
 *
 * - the row of exactly that name;
 * - else the row naming an install of an app the name reaches, whichever name the row carries. Where an
 *   app registered under exactly that name is live, the name means that app, as it does unbound
 *   (`resolveVerticalInstanceFrom`), and another app's row is not its.
 *
 * `scopes` are the tenant's scopes registered under a spelling of `name`, whatever their status.
 */
export function peerBindingFor<B extends HeldPeerBinding>(
  bindings: readonly B[],
  scopes: Iterable<VerticalInstanceCandidate>,
  tenant: PeerTenant,
  name: string,
): B | undefined {
  const named = bindings.find((b) => b.vertical === name);
  if (named || bindings.length === 0) return named;
  const all = [...scopes];
  const exact = all.some((s) => s.vertical === name && isPeerInstanceOf(s, tenant, name));
  return bindings.find((b) => {
    const app = all.find((s) => s.id === b.targetScopeId)?.vertical;
    return samePeerVertical(app, name, tenant.slug) && (!exact || app === name);
  });
}

/**
 * The name a caller's binding to an install of `app` (a registered name) is written under: the one name
 * rule for every writer. It is the name the caller's running version declares in `calls`, so a call finds
 * the row by its own name, the registered one first where it declares both; a name that already means
 * another app to this caller (`elsewhere`) is not this app's. `asked` is the name a person or a
 * declaration picked by, which stands when the version declares it, or declares none for this app.
 */
export function peerBindingName(input: {
  readonly app: string;
  readonly tenantSlug: string | null;
  readonly declared: readonly string[];
  readonly asked?: string;
  readonly elsewhere?: readonly string[];
}): string {
  const { app, asked } = input;
  const names = input.declared.filter((d) => samePeerVertical(app, d, input.tenantSlug) && !input.elsewhere?.includes(d));
  if (asked !== undefined && (names.length === 0 || names.includes(asked))) return asked;
  return names.includes(app) ? app : (names[0] ?? app);
}

/**
 * Whether a caller in `status` may write its peer binding (`setPeerBinding`). An active caller may make,
 * move, change or clear one. A suspended caller may only clear (#4401): a team delete takes down apps
 * that may be suspended and bound to each other, and what it releases must not stay bound. Nothing else
 * may write one, so a suspended app never gains a binding it did not hold.
 */
export const peerBindingCallerMay = (status: string, targetScopeId: string | null): boolean =>
  status === 'active' || (status === 'suspended' && targetScopeId === null);

/** What a write that only changes a row it read (`setPeerBinding`'s `expectHeld`) is refused with when the row went. */
export const peerBindingGoneMessage = 'this app holds no live binding to that install any more';

/** What a write that may not move a binding (`setPeerBinding`'s `keepHeld`) is refused with. */
export const peerBindingHeldMessage = (heldScopeId: string): string => `this app is already bound to ${heldScopeId}`;

/**
 * What writing a binding under `name` does to the caller's rows, judged where the directory writes it: a
 * caller holds one row per app, so the row it already has for the app `target` runs (for a clear, the app
 * of the row `name` reaches) goes with the write, whichever name it carries. `held` is the row replaced.
 */
export function peerBindingWrite<B extends HeldPeerBinding>(
  bindings: readonly B[],
  scopes: Iterable<VerticalInstanceCandidate>,
  tenant: PeerTenant,
  name: string,
  target: ScopeId | null,
): { readonly changed: boolean; readonly held: B | undefined; readonly drop: readonly string[] } {
  const all = [...scopes];
  const appOf = (id: string | null | undefined) => all.find((s) => s.id === id)?.vertical ?? null;
  const reached = peerBindingFor(bindings, all, tenant, name);
  const app = appOf(target ?? reached?.targetScopeId);
  const replaced = bindings.filter((b) => b === reached || (app !== null && appOf(b.targetScopeId) === app));
  const held = reached ?? replaced[0];
  // On a pick the row of the name written is updated in place, never dropped.
  const drop = replaced.map((b) => b.vertical).filter((v) => target === null || v !== name);
  const own = bindings.find((b) => b.vertical === name);
  return { changed: drop.length > 0 || (target !== null && (own?.targetScopeId !== target || own.invalidated)), held, drop };
}

/**
 * Resolve a peer call using the tenant's explicit choice, if any. Every caller of this rule
 * supplies only scopes read from its own tenant; the predicate checks tenant and vertical again
 * so a corrupt or forged binding cannot turn a foreign scope into a destination. `contractBound`
 * says the row was made for a contract, the one binding that may name a child scope.
 */
export function resolvePeerInstanceFrom(
  scopes: Iterable<VerticalInstanceCandidate>,
  tenant: PeerTenant,
  vertical: string,
  boundScopeId: ScopeId | null,
  invalidated = false,
  contractBound = false,
): PeerInstanceResolution {
  const tenantId = tenant.id;
  const candidates = [...scopes];
  if (boundScopeId === null) return resolveVerticalInstanceFrom(candidates, tenant, vertical);
  if (invalidated) return { outcome: 'bound-unavailable', tenantId, vertical, targetScopeId: boundScopeId };
  const target = candidates.find((scope) => scope.id === boundScopeId && isBoundPeerTarget(scope, candidates, tenant, vertical, contractBound));
  return target
    ? { outcome: 'resolved', instance: { tenantId, scopeId: target.id, vertical } }
    : { outcome: 'bound-unavailable', tenantId, vertical, targetScopeId: boundScopeId };
}

/**
 * Resolve a peer call that names the scope it means (D-96): that scope, or nothing. It must be a live
 * instance of `vertical` in the tenant, or a live child of one (`isBoundPeerTarget`), and of the app
 * the name means: where an app registered under exactly that name is live, the pinned spelling's is
 * another app's, as for a call by name. A bound caller may name the install it is bound to and the
 * scopes under it. Every other case is the one `not-installed`, so the answer does not say which rule
 * refused, and no caller of this falls back to another scope.
 */
export function resolveNamedPeerScopeFrom(
  scopes: Iterable<VerticalInstanceCandidate>,
  tenant: PeerTenant,
  vertical: string,
  named: string,
  boundScopeId: string | null,
  invalidated = false,
  /**
   * D-96 (#3436): the install whose call the caller is serving, as the platform recorded it. Named
   * exactly, and a live install (never a child) of `vertical` that the caller's binding does not point
   * at, it is reached as `via: 'serving'`: the one install a dependent may ask who a person is besides
   * its own. A caller bound to it is judged by its binding instead.
   */
  serving: string | null = null,
  /** The explicit master choice governs the binding only. Serving still uses the requested app. */
  selectedApp?: string,
): VerticalResolution {
  const all = [...scopes];
  const target = all.find((s) => s.id === named);
  const exact = all.some((s) => s.vertical === vertical && isPeerInstanceOf(s, tenant, vertical));
  const mayName = target !== undefined &&
    isBoundPeerTarget(target, all, tenant, vertical, true) &&
    (selectedApp !== undefined ? target.vertical === selectedApp : !exact || target.vertical === vertical) &&
    (boundScopeId === null || (!invalidated && (target.id === boundScopeId || target.parentScopeId === boundScopeId)));
  // A dependent bound to this very install keeps every contract it bound: its binding judges the call.
  // An unbound one naming the install it serves asks the person question, whether or not it could
  // name that install anyway, so what it may ask there does not hang on which install is the home scope.
  if (mayName && boundScopeId !== null) return { outcome: 'resolved', instance: { tenantId: tenant.id, scopeId: target.id, vertical } };
  if (serving !== null && named === serving && target !== undefined && target.parentScopeId == null) {
    const install = resolvePeerInstanceFrom(all, tenant, vertical, target.id);
    if (install.outcome === 'resolved' && install.instance.scopeId === target.id) {
      return { outcome: 'resolved', instance: install.instance, via: 'serving' };
    }
  }
  return mayName
    ? { outcome: 'resolved', instance: { tenantId: tenant.id, scopeId: target.id, vertical } }
    : { outcome: 'not-installed', tenantId: tenant.id, vertical };
}
