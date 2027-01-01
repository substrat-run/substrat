import {
  objectRef,
  subjectRef,
  type Coverage,
  type Decision,
  type EntityRef,
  type Node,
  type PermissionKey,
  type CheckSubject,
  type RelationTuple,
  type RoleDefinition,
} from '@substrat-run/contracts';
import type { Holdings, PermissionChecker } from './permission-checker.js';
import { capabilityGrantOf, capabilityLive, type CapabilityRow } from './capability.js';
import { isSwitchableSubjectKind } from './system-switch.js';
import { walkGrantedEntities, type GrantedEntitiesPage, type GrantWalkRow } from './grant-scoped-read.js';
import { outsideCeiling } from './delegation-ceiling.js';
import { entityOfRef, requirementsAbove } from './entity-requirement.js';

// Only createTupleEvaluator can register a checker. A provider cannot claim the
// built-in tuple algebra's node-wide semantics for its own implementation.
const nodeWideTupleCheckers = new WeakSet<PermissionChecker>();
function trustTupleChecker<T extends PermissionChecker>(checker: T): T {
  const check = Object.getOwnPropertyDescriptor(checker, 'check');
  if (!check || !('value' in check) || typeof check.value !== 'function') {
    throw new TypeError('tuple evaluator check must be an own method');
  }
  Object.freeze(checker);
  nodeWideTupleCheckers.add(checker);
  return checker;
}

/**
 * A kernel decorator that only ever NARROWS the built-in evaluator keeps its node-wide semantics
 * (#2263, `boundToPeerDeclarations`): its node-level allow is still the tuple algebra's, so a
 * grant-scoped read still answers `all` for it. Kernel-internal and deliberately not exported from
 * the package — the trust is inherited from `inner`, never claimed, so a provider's checker
 * wrapped this way stays as untrusted as it was.
 */
export function inheritTupleTrust<T extends PermissionChecker>(inner: PermissionChecker, wrapper: T): T {
  if (nodeWideTupleCheckers.has(inner)) {
    Object.freeze(wrapper);
    nodeWideTupleCheckers.add(wrapper);
  }
  return wrapper;
}

/**
 * K-82's read rule, held to the node a check asks at. Inside a scope whose roles are its own, a
 * person's tenant-node role confers nothing (`withoutTenantRoles`); AT the tenant node that role is
 * the node's own, so it answers there as on any host. A checker over filtered tenant tuples cannot
 * tell the two apart, so a host builds one evaluator over each reader and this picks by the node.
 * Node-wide only when both evaluators are: each answer is one of theirs, never a claim of its own.
 */
export function byCheckedNode(inScope: PermissionChecker, atTenant: PermissionChecker): PermissionChecker {
  const at = (node: Node): PermissionChecker => (node.scopeId === null ? atTenant : inScope);
  const routed: PermissionChecker = {
    check: (subject, permission, node, entity) => at(node).check(subject, permission, node, entity),
    covers: (subject, required, node) => at(node).covers(subject, required, node),
    ...(inScope.grantedEntities && atTenant.grantedEntities
      ? { grantedEntities: (subject, permission, node, entityType, checkEntity, options) =>
          at(node).grantedEntities!(subject, permission, node, entityType, checkEntity, options) }
      : {}),
    ...(inScope.holdings && atTenant.holdings ? { holdings: (subject, node) => at(node).holdings!(subject, node) } : {}),
  };
  return nodeWideTupleCheckers.has(inScope) && nodeWideTupleCheckers.has(atTenant) ? inheritTupleTrust(inScope, routed) : routed;
}

/** The one result selector both adapter contexts call, using their own `ctx.check` path. */
export async function grantedEntitiesForContext(
  checker: PermissionChecker,
  subject: CheckSubject,
  permission: PermissionKey,
  node: Node,
  entityType: string,
  options: { limit?: number; cursor?: string } | undefined,
  runCheck: (permission: PermissionKey, entity?: EntityRef) => Promise<Decision>,
  withheld?: ReadonlySet<string>,
  nodeOverride = false,
  /** #3161: a delegated call's ceiling — a key outside it reads as one the caller holds nowhere. */
  ceiling?: ReadonlySet<string>,
  /**
   * K-85 (#4855): the marked entities this caller is fenced from (`fencedRootsOf`). A node-wide
   * key is then not every entity, so `all` becomes `incomplete`. Absent reads as none.
   */
  fencedRoots?: () => Promise<readonly string[]>,
): Promise<GrantedEntitiesPage> {
  // D-96 (#3436): a person question holds its offer's keys node-wide for its one call, and enumerates
  // nothing: it names one login. Judged before the node-wide answer below, which would read as `all`.
  if (withheld?.has(permission) || outsideCeiling(ceiling, permission) || (subject.kind === 'vertical' && subject.asks === 'person')) {
    return { kind: 'ids', ids: [], nextCursor: null };
  }
  if ((await runCheck(permission)).allowed) {
    if (!nodeOverride && fencedRoots && (await fencedRoots()).length > 0) {
      return { kind: 'incomplete', reason: 'requirement' };
    }
    return nodeOverride || nodeWideTupleCheckers.has(checker)
      ? { kind: 'all' }
      : { kind: 'incomplete', reason: 'checker' };
  }
  if (subject.kind === 'capability') return { kind: 'incomplete', reason: 'capability' };
  if (!checker.grantedEntities) return { kind: 'incomplete', reason: 'checker' };
  const page = await checker.grantedEntities(
    subject, permission, node, entityType,
    async (entity) => (await runCheck(permission, entity)).allowed,
    options,
  );
  if (page.kind === 'all') return { kind: 'incomplete', reason: 'checker' };
  if (page.kind === 'incomplete') return page;
  const ids: string[] = [];
  for (const id of page.ids) {
    if ((await runCheck(permission, { entityType, entityId: id })).allowed) ids.push(id);
  }
  return { ...page, ids };
}

/**
 * The built-in constrained relationship-tuple evaluator (design doc §4.2, plan D-23),
 * as ONE implementation both adapters call.
 *
 * kernel-design.md §8 says permission evaluation is "the same code (it's pure)". It was
 * the same code *twice* — `adapter-sqlite/src/checker.ts` and
 * `adapter-cloudflare/src/checker.ts` carried the identical four-rule algebra and differed
 * only in how tuples were fetched, so the permission contract suite was testing two
 * evaluators that had to be kept in step by hand (#969).
 *
 * The algebra is fixed — role expansion, tenancy-tree inheritance, declared entity parent
 * edges (depth ≤ 4), membership — with no negation and no configurable rewrites. Every
 * allow carries its tuple proof.
 *
 * What an adapter still owns is the READ: where tuples live and how they are reached. A
 * `PermissionTupleReader` is the whole seam — the pure adapter answers synchronously off
 * better-sqlite3, the Durable-Object adapter answers scope reads synchronously off its own
 * SQL and tenant reads over RPC. Every reader method may return a value or a promise, so
 * neither shape pays for the other.
 */

const ENTITY_WALK_DEPTH = 4;

type MaybePromise<T> = T | Promise<T>;

/**
 * One tuple row as the spine stores it — snake_case, because that is what both adapters
 * `SELECT`. `expires_at`/`revoked_at` are what `live()` judges; a revoked row is still
 * here and still readable as evidence (K-21), it just stops granting.
 */
export interface PermissionTupleRow {
  subject: string;
  relation: string;
  object: string;
  expires_at: string | null;
  revoked_at: string | null;
}

/**
 * The relations starting with `prefix`, as the half-open range `relation >= from AND relation < to`
 * in SQLite's own (binary) text order: U+10FFFF sorts after any character a relation holds.
 * Exact where `LIKE` is not (it ignores ASCII case and reads `_` as a wildcard, #1869).
 */
export const relationPrefixRange = (prefix: string): readonly [from: string, to: string] => [prefix, `${prefix}\u{10FFFF}`];

/**
 * The scope-local half of the read: scope-level assignments/grants, entity-narrowed grants,
 * and the declared `parent` edges the entity walk follows. Entity tuples are scope-local by
 * construction, so all three live together.
 */
export interface ScopeTupleReader {
  /** Keyset grant root and reverse parent edge reads for grant-scoped enumeration. */
  nextGrant?(subject: string, relation: string, after: string): GrantWalkRow | undefined;
  nextChild?(parent: string, after: string): GrantWalkRow | undefined;
  /**
   * Scope-level tuples for `subject` whose relation starts with `relationPrefix`. A
   * pre-filter only: the evaluator re-judges every row's relation exactly (#1869). Read it as
   * the range `relationPrefixRange` gives, which the key (subject, relation, object) seeks;
   * a `LIKE` reads every tuple the subject holds.
   */
  tuples(subject: string, relationPrefix: string): MaybePromise<PermissionTupleRow[]>;
  /** The one grant tuple (subject, relation, object), if it exists. */
  grant(
    subject: string,
    relation: string,
    object: string,
  ): MaybePromise<PermissionTupleRow | undefined>;
  /** The declared `parent` edges out of `object`. */
  parents(object: string): MaybePromise<PermissionTupleRow[]>;
  /**
   * The entity types whose declared shape protects `relation` (`granted:<key>`) in this scope —
   * `shapeProtectedTypesQuery`, the spelling the explicit writer refuses by (#2083, #1686).
   * The entity walk stops climbing at a record of such a type for that key (#2177). Required, so
   * no reader can leave it out and let a grant on a parent reach through the record.
   */
  shapeProtectedTypes(relation: string): MaybePromise<string[]>;
  /**
   * The capability row a `{ kind: 'capability' }` subject names (#1672), read with
   * `capabilityByIdQuery` — capabilities live in the scope's own spine beside the entities
   * they reach. Optional so a reader written before capabilities still compiles; ABSENT
   * means every capability check DENIES, never that one is waved through.
   */
  capability?(id: string): MaybePromise<CapabilityRow | undefined>;
  /**
   * Is a kill switch holding `subject` (`system:<module>`, `vertical:<slug>`) off on this
   * scope (#1666, #1706)? While it answers true the evaluator denies that subject here
   * whatever grants it holds, scope- or tenant-level (#1823). Both adapters answer it today
   * from the scope's own OFF marker, with `SYSTEM_SWITCH_OFF_QUERY` — the spelling the
   * schedule gate and the grant refusal share. Required, so no reader can leave it out and
   * fail open.
   */
  switchedOff(subject: string): MaybePromise<boolean>;
  /**
   * The marks on one entity (K-85, #4855), read by the requirement subject
   * (`requirementSubject`, `REQUIREMENTS_OF_QUERY`). Required, so no reader can leave it out
   * and let a marked entity's second key go unasked.
   */
  requirements(subject: string): MaybePromise<PermissionTupleRow[]>;
  /** Does this scope hold any live mark (`anyRequirementQuery`)? A scope with none walks nothing more. */
  hasRequirements(): MaybePromise<boolean>;
}

/**
 * Everything the evaluator needs to know, and nothing about where it comes from.
 *
 * `scopeFor` takes the whole `Node` rather than a scope id so an adapter decides for itself
 * when a scope store is reachable: the pure adapter resolves `node.scopeId` against its open
 * databases and answers `undefined` when there is none, while a ScopeDO simply *is* one
 * scope and always answers itself.
 */
export interface PermissionTupleReader {
  /** What "now" means when a tuple's `expires_at` is judged (#956). */
  now(): string;
  /** Tenant-level tuples for `subject` whose relation starts with `relationPrefix`. */
  tenantTuples(
    tenantId: string,
    subject: string,
    relationPrefix: string,
  ): MaybePromise<PermissionTupleRow[]>;
  /** A role definition, or `undefined` — which is a deny, so an absent projection fails closed. */
  getRole(tenantId: string, key: string): MaybePromise<RoleDefinition | undefined>;
  /** The scope store this node's check reads, if there is one. */
  scopeFor(node: Node): ScopeTupleReader | undefined;
}

const t = (subject: string, relation: string, object: string): RelationTuple => ({
  subject: objectRef.parse(subject),
  relation,
  object: objectRef.parse(object),
});

/**
 * A tuple grants only while it is unexpired AND unrevoked. Same predicate at every site
 * that consults a row, so there is one definition of "live" rather than two.
 */
const live = (row: PermissionTupleRow, now: string): boolean =>
  (row.expires_at === null || row.expires_at > now) && row.revoked_at === null;

/**
 * `live`, as a SQL predicate — for a query that must agree with the walk about which edges
 * exist (`ctx.relink`, #1864). Binds ONE parameter: the same `now`.
 */
export const liveTupleSql = (alias?: string): string => {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  return `${col('revoked_at')} IS NULL AND (${col('expires_at')} IS NULL OR ${col('expires_at')} > ?)`;
};

/**
 * Inheritance (rule 2): a scope check also consults tenant-level tuples. Scope first, so a
 * scope-level allow proves itself without a tenant read.
 */
const nodeObjectsOf = (node: Node): { obj: string; scoped: boolean }[] =>
  node.scopeId
    ? [
        { obj: `scope:${node.scopeId}`, scoped: true },
        { obj: `tenant:${node.tenantId}`, scoped: false },
      ]
    : [{ obj: `tenant:${node.tenantId}`, scoped: false }];

/**
 * "Is this subject switched off on this scope?" — asked before any tuple is read, by `check`
 * and `covers` alike, so a switched-off subject is denied on the scope whatever it holds
 * (#1823). OFF tombstones the subject's SCOPE-level grants, but a TENANT-level grant lives in
 * the directory (and, on the Durable-Object adapter, in every scope's projection of it), and
 * OFF touches neither: without this, a tenant grant made before the switch was pulled kept the
 * module's authority alive on a scope its operator had switched off. Asking the scope, rather
 * than tombstoning the tenant tuple, is what confines the denial to the ONE scope (the algebra
 * has no per-scope negative tuple), and what makes it survive a re-projection: no projection
 * writes the switch's state.
 *
 * The answer is the reader's `switchedOff` — one seam, so where the switch's state is read
 * from is the adapter's decision and the rule is the evaluator's. Fails CLOSED when a scope
 * node has no reachable store: the switch cannot be read, so no grant can be vouched for.
 */
async function switchedOff(subject: CheckSubject, node: Node, scope: ScopeTupleReader | undefined): Promise<boolean> {
  if (!isSwitchableSubjectKind(subject.kind) || !node.scopeId) return false;
  return scope ? await scope.switchedOff(subjectRef(subject)) : true;
}

/**
 * Rule 3's walk, as ONE function: from `start`, look for a hit at each frontier object, then
 * expand one level of declared `parent` edges, to `ENTITY_WALK_DEPTH`. `probe` decides what a
 * hit is — a live entity-narrowed grant for a principal, the capability's own root for a
 * capability subject — so both subjects travel exactly the same edges, to exactly the same
 * depth, skipping exactly the same revoked edges. A capability that reached further than an
 * entity grant (or less far) would be a second algebra.
 *
 * `stopsAt`, when given, names the refs the walk probes but never climbs past — the records a
 * protected key reaches only through their own grant (`protectedStop`). Asked only of a ref the
 * walk would expand and that has parent edges, so a hit at the start, or a miss at a leaf, costs
 * nothing.
 */
async function walkParents<R>(
  scope: Pick<ScopeTupleReader, 'parents'>,
  start: string,
  now: string,
  probe: (ref: string, chain: RelationTuple[]) => Promise<R | undefined>,
  stopsAt?: (ref: string) => Promise<boolean>,
): Promise<R | undefined> {
  type Frontier = { ref: string; chain: RelationTuple[] };
  let frontier: Frontier[] = [{ ref: start, chain: [] }];
  // Each node is probed and expanded once, at the first (shallowest) depth it is reached,
  // so the walk costs one `parents` read per distinct node — not one per PATH to it. A
  // multi-parent row whose parents share an ancestor (a ticket0 message under N widget
  // sessions, each under one conversation) would otherwise expand that ancestor N times
  // (#1853). Shallowest-first keeps the answer: a later sighting is never closer to a hit
  // and never reaches further within the depth bound.
  const visited = new Set<string>([start]);
  for (let depth = 0; depth <= ENTITY_WALK_DEPTH && frontier.length > 0; depth++) {
    for (const candidate of frontier) {
      const hit = await probe(candidate.ref, candidate.chain);
      if (hit !== undefined) return hit;
    }
    // Nothing consults the frontier past the last depth, so expanding it there is a
    // read per candidate for an answer no one asks for.
    if (depth === ENTITY_WALK_DEPTH) break;
    const next: Frontier[] = [];
    for (const candidate of frontier) {
      const edges = await scope.parents(candidate.ref);
      // Asked only of a ref with edges to climb, so a miss at a leaf reads no shapes.
      if (edges.length === 0 || (stopsAt && (await stopsAt(candidate.ref)))) continue;
      for (const p of edges) {
        // A revoked parent edge stops expanding. Without this the tombstone would work
        // for grants and membership but silently NOT for entity edges — which is the
        // case open question 15 is actually about (a facility moving management
        // company must stop being reachable).
        if (!live(p, now) || visited.has(p.object)) continue;
        visited.add(p.object);
        next.push({
          ref: p.object,
          chain: [...candidate.chain, t(p.subject, 'parent', p.object)],
        });
      }
    }
    frontier = next;
  }
  return undefined;
}

/**
 * Where a walk for `permission` stops climbing (#2177): a record whose type's declared shape
 * protects the key. Such a key is given on such a record only by the shape's own grant — the
 * explicit writer refuses it there — so a grant of it on an ANCESTOR must not reach the record
 * either, or anything beneath it through the record. The record itself is still probed, which is
 * where the shape's grant sits; a grant on an ancestor still reaches the ancestor's other
 * descendants by any path that does not pass through such a record.
 *
 * The protecting types are read once per walk, and only when it first has an edge to climb, so a
 * check that never walks, hits at its start, or misses on an entity with no parents reads nothing
 * more.
 */
function protectedStop(
  scope: Pick<ScopeTupleReader, 'shapeProtectedTypes'>,
  permission: PermissionKey,
): (ref: string) => Promise<boolean> {
  let types: Promise<Set<string>> | undefined;
  return async (ref) => {
    const protecting = await (types ??= Promise.resolve(scope.shapeProtectedTypes(`granted:${permission}`)).then((t) => new Set(t)));
    return protecting.has(ref.slice(0, ref.indexOf(':')));
  };
}

/**
 * Is `entity` the `root`, or does it lie beneath it along live declared `parent` edges?
 *
 * The walk a capability check makes to its own root (`checkCapability` above), with no
 * subject and no grant: a live read narrowed `within` an entity (#1853) asks exactly this
 * of every frame, so it travels the same edges to the same depth, skipping the same
 * revoked ones. A row linked to two parents (`ctx.link` twice) reaches either root; a row
 * `ctx.relink`ed away from one reaches only the other (#1864). Given the `key` a root is checked
 * by, it stops where that key's check stops (`keyedStop`, #2177).
 */
export async function reachesWithin(
  scope: WithinReader,
  entity: EntityRef,
  root: EntityRef,
  now: string,
  key?: PermissionKey,
): Promise<boolean> {
  const target = `${root.entityType}:${root.entityId}`;
  const hit = await walkParents(
    scope,
    `${entity.entityType}:${entity.entityId}`,
    now,
    async (ref) => (ref === target ? true : undefined),
    keyedStop(scope, key),
  );
  return hit === true;
}

/**
 * Every root `reachesWithin` would answer `true` for, as `entityType:entityId` refs — the
 * entity itself included. The same walk, run to its full depth once, for a caller asking
 * about many roots: a live fan-out with one socket per widget session (#1853).
 */
export async function ancestorsWithin(
  scope: WithinReader,
  entity: EntityRef,
  now: string,
  key?: PermissionKey,
): Promise<Set<string>> {
  const seen = new Set<string>();
  await walkParents(
    scope,
    `${entity.entityType}:${entity.entityId}`,
    now,
    async (ref) => {
      seen.add(ref);
      return undefined;
    },
    keyedStop(scope, key),
  );
  return seen;
}

/**
 * The reader `reachesWithin` / `ancestorsWithin` walk: the parent edges, and — for a walk on
 * behalf of a key — the types whose shape protects it.
 */
export type WithinReader = Pick<ScopeTupleReader, 'parents'> & Partial<Pick<ScopeTupleReader, 'shapeProtectedTypes'>>;

/**
 * A `within` walk made on behalf of `key` (#2177) — a live root checked by that key — stops where
 * a check of the key stops, so a row it places beneath the root is one the key reaches through
 * the root. Without a key the walk is the plain edge walk. A keyed walk over a reader that cannot
 * say which types protect the key refuses, rather than climbing past a record it should not.
 */
function keyedStop(scope: WithinReader, key: PermissionKey | undefined): ((ref: string) => Promise<boolean>) | undefined {
  if (key === undefined) return undefined;
  const { shapeProtectedTypes } = scope;
  if (!shapeProtectedTypes) throw new TypeError('a keyed within walk needs shapeProtectedTypes on its reader');
  return protectedStop({ shapeProtectedTypes: (relation) => shapeProtectedTypes.call(scope, relation) }, key);
}

/**
 * Build the evaluator over one adapter's reader. Stateless per call: everything it knows it
 * reads at check time, which is what makes check-after-write consistent (the "no zookies"
 * property) and what lets `reader.now()` decide expiry rather than the wall clock.
 */
export function createTupleEvaluator(reader: PermissionTupleReader): PermissionChecker {
  /**
   * `reader.getRole`, memoized for the length of ONE decision. A subject in three orgs that
   * all hold `role:staff` asked for the definition three times, and on the DO adapter every
   * one of those is an RPC to the control plane. The cache is per invocation and never
   * outlives it, so a decision still reads whatever the roles are when it starts — which is
   * also what makes it consistent: one decision cannot see a role change halfway through.
   */
  const roleReaderFor = (tenantId: string) => {
    const seen = new Map<string, Promise<RoleDefinition | undefined>>();
    return (key: string): Promise<RoleDefinition | undefined> => {
      const hit = seen.get(key);
      if (hit) return hit;
      const pending = Promise.resolve(reader.getRole(tenantId, key));
      seen.set(key, pending);
      return pending;
    };
  };

  /**
   * The subject set a check reasons over: the caller, plus every org it is a live member of
   * (rule 4). Shared by `check` and `covers` so the two cannot disagree about who someone
   * is — a divergence here would let the bound be computed over a smaller subject set than
   * the check that later allows the action.
   *
   * A CONNECTION has no memberships and never will (#97): its authority is exactly the
   * grants written against `connection:<id>`.
   */
  const subjectsOf = async (
    subject: CheckSubject,
    node: Node,
    now: string,
  ): Promise<{ ref: string; via?: RelationTuple }[]> => {
    const selfRef = subjectRef(subject);
    const out: { ref: string; via?: RelationTuple }[] = [{ ref: selfRef }];
    if (subject.kind === 'principal') {
      for (const m of await reader.tenantTuples(node.tenantId, selfRef, 'member')) {
        if (m.relation === 'member' && live(m, now)) {
          out.push({ ref: m.object, via: t(m.subject, m.relation, m.object) });
        }
      }
    }
    return out;
  };

  /**
   * A CAPABILITY subject (#1672). Resolved against the capability's own directory row —
   * never against tuples, so no `capability:` tuple anywhere could widen it — in four steps,
   * each of which denies on its own:
   *
   * 1. **Usable.** The row exists, can act (`mode: 'act'`), and is neither revoked nor
   *    expired — `capabilityLive`, the predicate the session door and the exchange share.
   * 2. **The key.** `permission` is one the capability carries.
   * 3. **The subtree.** An entity is named, and it is the capability's root or lies beneath
   *    it along declared parent edges — `walkParents`, the walk entity grants take. A
   *    capability holds NO node-level authority: a check without an entity denies.
   * 4. **The minter, now.** The principal who minted it must hold `permission` on this
   *    entity at this moment, by the ordinary check. This is what makes "a capability never
   *    grants more than its minter holds" true on every use rather than only at mint time:
   *    revoke the minter's access and their links stop granting it.
   *
   * The proof is the minter's own chain, a `minted-by` link, the parent chain, and last the
   * capability's grant on its root — last so K-34's `grantRefFromProof` names the root.
   */
  async function checkCapability(
    id: string,
    permission: PermissionKey,
    node: Node,
    entity: EntityRef | undefined,
  ): Promise<Decision> {
    const deny: Decision = { allowed: false, checked: permission, node };
    if (!entity || !node.scopeId) return deny;
    const scope = reader.scopeFor(node);
    if (!scope?.capability) return deny;
    const now = reader.now();
    const row = await scope.capability(id);
    if (!row || !capabilityLive(row, now)) return deny;
    const grant = capabilityGrantOf(row);
    if (!grant || !grant.mintedBy || !grant.permissions.includes(permission)) return deny;
    const root = `${grant.entity.entityType}:${grant.entity.entityId}`;
    const self = `capability:${id}`;
    const chain = await walkParents(
      scope,
      `${entity.entityType}:${entity.entityId}`,
      now,
      async (ref, walked) =>
        ref === root ? [...walked, t(self, `granted:${permission}`, root)] : undefined,
      protectedStop(scope, permission),
    );
    if (!chain) return deny;
    const minter = await check(
      { kind: 'principal', id: grant.mintedBy },
      permission,
      node,
      entity,
    );
    if (!minter.allowed) return deny;
    return {
      allowed: true,
      proof: [...minter.proof, t(self, 'minted-by', `principal:${grant.mintedBy}`), ...chain],
    };
  }

  /**
   * K-85 (#4855): the check, and then every mark above the entity. A mark ADDS a requirement:
   * an allow by any rule still needs, for each marked entity on or above the checked one, the
   * marked key on the marked entity by the same algebra (`checkBase`). A refusal names the key
   * it was missing, and the marked entity only when that is the checked one. An allow carries the marks' proofs FIRST and its own
   * last, so K-34's `grantRefFromProof` still names the grant the check itself rested on.
   *
   * A check with no entity, a scope with no mark, and an entity with none above it are exactly
   * the check they were. A capability is answered by `checkCapability`, whose minter check is
   * this one, so a link never reaches further than its minter does.
   */
  async function check(
    subject: CheckSubject,
    permission: PermissionKey,
    node: Node,
    entity?: EntityRef,
  ): Promise<Decision> {
    const decision = await checkBase(subject, permission, node, entity);
    if (!decision.allowed || !entity || subject.kind === 'capability') return decision;
    const scope = reader.scopeFor(node);
    if (!scope || !(await scope.hasRequirements())) return decision;
    const deny: Decision = { allowed: false, checked: permission, node };
    const checkedRef = `${entity.entityType}:${entity.entityId}`;
    const marks = await requirementsAbove(scope, checkedRef, reader.now());
    if (!marks) return deny;
    const proofs: RelationTuple[] = [];
    for (const mark of marks) {
      const held = await checkBase(subject, mark.permission, node, entityOfRef(mark.entity));
      if (!held.allowed) {
        // The marked entity is named only when it IS the checked one, an id the caller gave. A mark
        // above it stays unnamed: the caller is fenced from it, and its id would tell them it exists.
        return mark.entity === checkedRef
          ? { ...deny, requires: { permission: mark.permission, entity: entityOfRef(mark.entity) } }
          : { ...deny, requires: { permission: mark.permission } };
      }
      proofs.push(t(mark.entity, `requires:${mark.permission}`, mark.entity), ...held.proof);
    }
    return proofs.length === 0 ? decision : { allowed: true, proof: [...proofs, ...decision.proof] };
  }

  async function checkBase(
    subject: CheckSubject,
    permission: PermissionKey,
    node: Node,
    entity?: EntityRef,
  ): Promise<Decision> {
    if (subject.kind === 'capability') {
      return checkCapability(subject.id, permission, node, entity);
    }
    const now = reader.now();
    const deny: Decision = { allowed: false, checked: permission, node };
    const scope = reader.scopeFor(node);
    if (await switchedOff(subject, node, scope)) return deny;
    const getRole = roleReaderFor(node.tenantId);

    // Rule 4 — membership: the subject set is the caller plus its orgs. Shared with
    // `covers` (§ `subjectsOf`).
    const subjects = await subjectsOf(subject, node, now);

    // The readers' prefix match is a pre-filter, so every row is held to the prefix exactly
    // here: `Role:admin` must not expand as `role:admin` (#1869).
    const tuplesFor = async (
      subjectRefValue: string,
      prefix: string,
      scoped: boolean,
    ): Promise<PermissionTupleRow[]> =>
      (scoped
        ? scope
          ? await scope.tuples(subjectRefValue, prefix)
          : []
        : await reader.tenantTuples(node.tenantId, subjectRefValue, prefix)
      ).filter((row) => row.relation.startsWith(prefix));

    for (const nodeObj of nodeObjectsOf(node)) {
      for (const s of subjects) {
        // Rule 1 — role expansion.
        for (const row of await tuplesFor(s.ref, 'role:', nodeObj.scoped)) {
          if (row.object !== nodeObj.obj || !live(row, now)) continue;
          const roleKey = row.relation.slice('role:'.length);
          const role = await getRole(roleKey);
          if (role?.permissions.includes(permission)) {
            return {
              allowed: true,
              proof: [
                ...(s.via ? [s.via] : []),
                t(row.subject, row.relation, row.object),
                t(`role:${roleKey}`, `granted:${permission}`, nodeObj.obj),
              ],
            };
          }
        }
        // Direct grants at the node. In a scope's store it is the one tuple, looked up by its key:
        // that store also holds the subject's entity-narrowed grants of the same permission, one per
        // record shared with it, and a read by relation would walk them all.
        const direct = nodeObj.scoped
          ? [await scope?.grant(s.ref, `granted:${permission}`, nodeObj.obj)]
          : await tuplesFor(s.ref, `granted:${permission}`, false);
        for (const row of direct) {
          if (
            row !== undefined &&
            row.object === nodeObj.obj &&
            row.relation === `granted:${permission}` &&
            live(row, now)
          ) {
            return {
              allowed: true,
              proof: [...(s.via ? [s.via] : []), t(row.subject, row.relation, row.object)],
            };
          }
        }
      }
    }

    // Rule 3 — entity walk along declared parent edges (entity grants are scope-local by
    // construction, so no scope store means no walk).
    if (entity && scope) {
      const found = await walkParents(
        scope,
        `${entity.entityType}:${entity.entityId}`,
        now,
        async (ref, chain): Promise<Decision | undefined> => {
          for (const s of subjects) {
            const grant = await scope.grant(s.ref, `granted:${permission}`, ref);
            if (grant && live(grant, now)) {
              return {
                allowed: true,
                proof: [
                  ...(s.via ? [s.via] : []),
                  ...chain,
                  t(grant.subject, grant.relation, grant.object),
                ],
              };
            }
          }
          return undefined;
        },
        protectedStop(scope, permission),
      );
      if (found) return found;
    }

    return deny;
  }

  return trustTupleChecker({
    grantedEntities: async (subject, permission, node, entityType, checkEntity, options) => {
      if (subject.kind === 'capability') return { kind: 'incomplete', reason: 'capability' };
      const scope = reader.scopeFor(node);
      if (!scope?.nextGrant || !scope.nextChild) return { kind: 'incomplete', reason: 'checker' };
      // The same subject expansion and liveness predicate `check` uses, including orgs.
      const now = reader.now();
      const subjects = (await subjectsOf(subject, node, now)).map((s) => s.ref);
      return walkGrantedEntities(
        { nextGrant: scope.nextGrant, nextChild: scope.nextChild },
        subjects, permission, entityType, now, checkEntity, options,
      );
    },
    /**
     * The subject's effective permission set at the node, compared against `required`
     * (K-21, membership.md §5.1).
     *
     * Reads every `role:` and `granted:` tuple for each subject at each node object in one
     * pass — two reads per (subject, level) pair — rather than re-walking per permission,
     * which matters most on the DO adapter where each tenant-level read is an RPC.
     *
     * Entity tuples are never consulted, which is what makes this narrowing-aware: an
     * entity-narrowed grant has an `entityType:entityId` object and so matches no node
     * object here, by construction rather than by a filter someone has to remember.
     */
    async covers(
      subject: CheckSubject,
      required: readonly PermissionKey[],
      node: Node,
    ): Promise<Coverage> {
      // Nothing required is trivially covered — and asking the database would be a walk to
      // prove the empty set is a subset of anything.
      if (required.length === 0) return { covered: true, missing: [] };
      // A capability holds no node-level authority by construction (#1672) — everything it
      // carries is narrowed onto one entity — so it covers nothing and can confer nothing.
      if (subject.kind === 'capability') {
        return { covered: false, missing: [...new Set(required)] as [PermissionKey, ...PermissionKey[]] };
      }

      const now = reader.now();
      const scope = reader.scopeFor(node);
      if (await switchedOff(subject, node, scope)) {
        return { covered: false, missing: [...new Set(required)] as [PermissionKey, ...PermissionKey[]] };
      }
      return coverageOf(required, (await holdingsOf(subject, node, now, scope, false)).held);
    },

    /**
     * `covers`'s held set, plus the entity-narrowed grants it deliberately leaves out (#1686).
     * A capability or a switched-off subject holds nothing here, as `covers` says.
     */
    async holdings(subject: CheckSubject, node: Node): Promise<Holdings> {
      const none: Holdings = { permissions: [], roles: [], granted: [], narrowed: [] };
      if (subject.kind === 'capability') return none;
      const now = reader.now();
      const scope = reader.scopeFor(node);
      if (await switchedOff(subject, node, scope)) return none;
      const { held, roles, granted, narrowed } = await holdingsOf(subject, node, now, scope, true);
      return { permissions: [...held] as PermissionKey[], roles: [...roles], granted: [...granted] as PermissionKey[], narrowed };
    },

    check,
  });

  /**
   * One pass over the subject's tuples at each node object — two reads per (subject, level) —
   * collecting the node-level set `covers` compares against. The scope-level rows also carry
   * the subject's entity-narrowed grants (an `entityType:entityId` object, which matches no
   * node object), collected beside it for `holdings`.
   */
  async function holdingsOf(
    subject: CheckSubject,
    node: Node,
    now: string,
    scope: ScopeTupleReader | undefined,
    /** `covers` asks for the node-level set only, and skips parsing the entity grants. */
    withNarrowed: boolean,
  ): Promise<{ held: Set<string>; roles: Set<string>; granted: Set<string>; narrowed: Holdings['narrowed'] }> {
    const subjects = await subjectsOf(subject, node, now);
    const getRole = roleReaderFor(node.tenantId);
    const nodeObjs = nodeObjectsOf(node);
    const held = new Set<string>();
    const roles = new Set<string>();
    const granted = new Set<string>();
    const narrowed = new Map<string, Holdings['narrowed'][number]>();
    for (const nodeObj of nodeObjs) {
      for (const s of subjects) {
        const rows = nodeObj.scoped
          ? scope
            ? await scope.tuples(s.ref, '')
            : []
          : await reader.tenantTuples(node.tenantId, s.ref, '');
        for (const row of rows) {
          const grant = heldBy(row, nodeObj.obj, now);
          if (grant?.role !== undefined) {
            roles.add(grant.role);
            for (const p of (await getRole(grant.role))?.permissions ?? []) held.add(p);
          } else if (grant) {
            granted.add(grant.permission);
            held.add(grant.permission);
          }
          else if (withNarrowed && nodeObj.scoped) {
            const entity = narrowedBy(row, nodeObjs, now);
            if (entity) narrowed.set(`${entity.permission}\n${row.object}`, entity);
          }
        }
      }
    }
    return { held, roles, granted, narrowed: [...narrowed.values()] };
  }

}

/**
 * A directory read that never yields (#1184): what a directory UNIT — one SQLite transaction,
 * one synchronous ControlPlaneDO method — can consult without letting another write in. The
 * tenant-level half of `PermissionTupleReader`, with every answer in hand.
 */
export interface TenantDirectoryReader {
  now(): string;
  tenantTuples(tenantId: string, subject: string, relationPrefix: string): PermissionTupleRow[];
  getRole(tenantId: string, key: string): RoleDefinition | undefined;
}

/**
 * `covers` at the TENANT node, synchronously (#1184): the K-21 set comparison over the
 * principal and every org it is a live member of, each one's live tenant-level `role:` and
 * `granted:` tuples, roles expanded. The membership executor's bound, asked again inside the
 * unit that writes the role, so a grant, role definition or demotion landing between its
 * early check and its write cannot be written past.
 *
 * The same answer as `createTupleEvaluator(reader).covers(principal, required, tenantNode)` —
 * a tenant node has no scope store, no entity walk and no switch — which
 * `permission-eval.test.ts` pins over the cases where the two could part.
 */
export function tenantCoverage(
  reader: TenantDirectoryReader,
  tenantId: string,
  principal: string,
  required: readonly PermissionKey[],
): Coverage {
  if (required.length === 0) return { covered: true, missing: [] };
  const now = reader.now();
  const tenantObj = `tenant:${tenantId}`;
  const roles = new Map<string, readonly string[]>();
  const permissionsOf = (key: string): readonly string[] => {
    let permissions = roles.get(key);
    if (!permissions) roles.set(key, (permissions = reader.getRole(tenantId, key)?.permissions ?? []));
    return permissions;
  };
  const held = new Set<string>();
  const fold = (rows: readonly PermissionTupleRow[]) => {
    for (const row of rows) {
      const grant = heldBy(row, tenantObj, now);
      if (grant?.role !== undefined) for (const p of permissionsOf(grant.role)) held.add(p);
      else if (grant) held.add(grant.permission);
    }
  };
  // Rule 4, as `subjectsOf` has it: the principal's own rows, then each live org's — one read
  // of the principal yields both its memberships and its own grants.
  const own = reader.tenantTuples(tenantId, `principal:${principal}`, '');
  fold(own);
  for (const m of own) {
    if (m.relation === 'member' && live(m, now)) fold(reader.tenantTuples(tenantId, m.object, ''));
  }
  return coverageOf(required, held);
}

/**
 * `principal`'s live membership of `orgId` — its tuple, or `undefined` (#2047). Synchronous, for
 * the org bound a directory unit asks: joining someone to an org, or taking them out of it,
 * needs the inviter or remover to be a live member themselves.
 *
 * That is the exact K-21 bound for an org. Membership confers the same thing on every member,
 * at every node — the org's tenant grants, its grants in each scope's own store, its
 * entity-narrowed grants, and whatever it is granted later — so a member holds everything a
 * join would confer, and a non-member does not. No scope store is read, because none needs to
 * be: equality of membership is the comparison.
 */
export function liveOrgMembership(
  reader: TenantDirectoryReader,
  tenantId: string,
  principal: string,
  orgId: string,
): PermissionTupleRow | undefined {
  const now = reader.now();
  const org = `org:${orgId}`;
  return reader
    .tenantTuples(tenantId, `principal:${principal}`, 'member')
    .find((row) => row.relation === 'member' && row.object === org && live(row, now));
}

/**
 * The org half of a membership change's unit (#2047), decided once for both adapters: whether
 * `boundedBy` may join `principal` to the org or take them out of it, and — for a join — when
 * the membership it writes expires. Reads only; the adapter writes.
 */
export function orgChangeBound(
  reader: TenantDirectoryReader,
  tenantId: string,
  change: { op: 'add' | 'remove'; principal: string; boundedBy: string; orgId: string },
): { bounded: false } | { bounded: true; expiresAt: string | null } {
  const bound = liveOrgMembership(reader, tenantId, change.boundedBy, change.orgId);
  if (!bound) return { bounded: false };
  if (change.op === 'remove') return { bounded: true, expiresAt: null };
  return {
    bounded: true,
    expiresAt: joinedMembershipExpiry(bound, liveOrgMembership(reader, tenantId, change.principal, change.orgId)),
  };
}

/** The `after` of an `addMember` audit row: the expiry only when there is one, as before #2047. */
export const memberAddedAudit = (principal: string, orgId: string, expiresAt: string | null) => ({
  principal,
  orgId,
  ...(expiresAt ? { expiresAt } : {}),
});

/**
 * When a membership written by a join expires (#2047): never later than the membership of the
 * principal whose authority bounded it, so a temporary member cannot confer a permanent one,
 * and never earlier than a live membership the joiner already holds, which a re-invitation must
 * not cut short. `null` is "never".
 */
export function joinedMembershipExpiry(
  bound: Pick<PermissionTupleRow, 'expires_at'>,
  existing: Pick<PermissionTupleRow, 'expires_at'> | undefined,
): string | null {
  if (!existing) return bound.expires_at;
  if (existing.expires_at === null || bound.expires_at === null) return null;
  return existing.expires_at > bound.expires_at ? existing.expires_at : bound.expires_at;
}

/**
 * What one tuple row contributes at `nodeObj` — a role to expand, a permission held directly, or
 * nothing — for `covers` and `tenantCoverage` alike, so the two read a row the same way.
 */
function heldBy(
  row: PermissionTupleRow,
  nodeObj: string,
  now: string,
): { role: string; permission?: undefined } | { role?: undefined; permission: string } | undefined {
  if (row.object !== nodeObj || !live(row, now)) return undefined;
  if (row.relation.startsWith('role:')) return { role: row.relation.slice('role:'.length) };
  if (row.relation.startsWith('granted:')) return { permission: row.relation.slice('granted:'.length) };
  return undefined;
}

/**
 * The entity-narrowed grant a scope-level row is, if it is one: a live `granted:` tuple whose
 * object is an entity rather than one of the node's objects (§4.2 rule 3).
 */
function narrowedBy(
  row: PermissionTupleRow,
  nodeObjs: readonly { obj: string }[],
  now: string,
): { permission: PermissionKey; entity: EntityRef } | undefined {
  if (!row.relation.startsWith('granted:') || !live(row, now)) return undefined;
  if (nodeObjs.some((n) => n.obj === row.object)) return undefined;
  const sep = row.object.indexOf(':');
  if (sep <= 0 || sep === row.object.length - 1) return undefined;
  return {
    permission: row.relation.slice('granted:'.length) as PermissionKey,
    entity: { entityType: row.object.slice(0, sep), entityId: row.object.slice(sep + 1) },
  };
}

/**
 * `required` against `held`. Order follows the request so a refusal reads predictably;
 * deduplicated so a caller passing the same key twice does not see it twice.
 */
function coverageOf(required: readonly PermissionKey[], held: ReadonlySet<string>): Coverage {
  const missing: PermissionKey[] = [];
  for (const p of required) {
    if (!held.has(p) && !missing.includes(p)) missing.push(p);
  }
  return missing.length === 0 ? { covered: true, missing: [] } : { covered: false, missing };
}
