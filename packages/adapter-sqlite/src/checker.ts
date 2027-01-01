import type Database from 'better-sqlite3';
import type { Node, RoleDefinition } from '@substrat-run/contracts';
import {
  byCheckedNode,
  capabilityByIdQuery,
  createTupleEvaluator,
  relationPrefixRange,
  shapeProtectedTypesQuery,
  REQUIREMENTS_OF_QUERY,
  anyRequirementQuery,
  SYSTEM_SWITCH_OFF_QUERY,
  type CapabilityRow,
  type Clock,
  type PermissionChecker,
  type PermissionTupleReader,
  type PermissionTupleRow,
  type ScopeTupleReader,
  type TenantDirectoryReader,
  type DeclaredRoleSource,
  withoutTenantRoles,
} from '@substrat-run/kernel';

/**
 * The pure adapter's half of the built-in constrained relationship-tuple evaluator
 * (design doc §4.2, plan D-23): where the tuples live and how they are read. The
 * four-rule algebra itself — role expansion, tenancy-tree inheritance, declared entity
 * parent edges (depth ≤ 4), membership, and the proof each allow carries — is
 * `createTupleEvaluator` in the kernel, shared with the Durable-Object adapter so the
 * permission contract suite tests one evaluator rather than two copies (#969).
 *
 * Tuple placement: scope-level and entity tuples live in the scope database
 * (`_substrat_tuples`); tenant-level assignments/grants and org membership live in the
 * directory (`_substrat_tenant_tuples`). Everything is evaluated inside the caller's
 * serialization domain, so check-after-write consistency is free — the "no zookies"
 * property.
 */

export interface CheckerDeps {
  directory: Database.Database;
  /** Resolve an OPEN scope db; checks only run inside operations, so it is open. */
  scopeDb(scopeId: string): Database.Database | undefined;
  getRole(tenantId: string, key: string): RoleDefinition | undefined;
  /**
   * What "now" means when a tuple's `expires_at` is judged (#956). The host's own
   * `clock`, so a frozen or manual clock can actually expire a grant — before this
   * the evaluator read the wall clock and a scripted clock could not reach it.
   *
   * Optional and defaulting to the wall clock: a checker built without one behaves
   * exactly as it did.
   */
  clock?: Clock;
  /**
   * K-82: whether this host's scopes declare their roles their own. When it answers true, a
   * person's tenant-node role tuples confer nothing in a check inside a scope
   * (`withoutTenantRoles`); a check at the tenant node, and the directory's own units, read them
   * unfiltered. Asked per read.
   */
  ownRoles?: () => boolean;
  /**
   * K-82, #1343 phase 2b: role definitions declared in the host's code, read in place of the stored
   * ones by a check inside a scope while `active()` answers true (`declaredRoleSource`). A check at
   * the tenant node reads the stored definitions.
   */
  declaredRoles?: DeclaredRoleSource;
}

const TUPLE_COLUMNS = 'subject, relation, object, expires_at, revoked_at';

/**
 * The scope-local reads. Each statement is compiled at most once per decision and only if
 * that decision reaches it — the evaluator calls `tuples` once per (node object, subject)
 * pair and `grant` once per frontier candidate, so re-preparing per read recompiled the
 * same SQL several times over, while a node-level check with no entity never needs the walk
 * statements at all.
 */
const scopeReader = (db: Database.Database): ScopeTupleReader => {
  let tuplesStmt: Database.Statement | undefined;
  let grantStmt: Database.Statement | undefined;
  let parentsStmt: Database.Statement | undefined;
  let protectedStmt: Database.Statement | undefined;
  let capabilityStmt: Database.Statement | undefined;
  let switchedOffStmt: Database.Statement | undefined;
  let requirementsStmt: Database.Statement | undefined;
  let anyRequirementStmt: Database.Statement | undefined;
  let nextGrantStmt: Database.Statement | undefined;
  let nextChildStmt: Database.Statement | undefined;
  return {
    nextGrant: (subject, relation, after) =>
      (nextGrantStmt ??= db.prepare(
        `SELECT subject, object, expires_at, revoked_at FROM _substrat_tuples
         WHERE subject = ? AND relation = ? AND object > ? ORDER BY object LIMIT 1`,
      )).get(subject, relation, after) as PermissionTupleRow | undefined,
    nextChild: (parent, after) =>
      (nextChildStmt ??= db.prepare(
        `SELECT subject, object, expires_at, revoked_at FROM _substrat_tuples
         WHERE object = ? AND relation = 'parent' AND subject > ? ORDER BY subject LIMIT 1`,
      )).get(parent, after) as PermissionTupleRow | undefined,
    tuples: (subject, relationPrefix) =>
      (tuplesStmt ??= db.prepare(
        `SELECT ${TUPLE_COLUMNS} FROM _substrat_tuples
         WHERE subject = ? AND relation >= ? AND relation < ?`,
      )).all(subject, ...relationPrefixRange(relationPrefix)) as PermissionTupleRow[],
    grant: (subject, relation, object) =>
      (grantStmt ??= db.prepare(
        `SELECT ${TUPLE_COLUMNS} FROM _substrat_tuples
         WHERE subject = ? AND relation = ? AND object = ?`,
      )).get(subject, relation, object) as PermissionTupleRow | undefined,
    parents: (object) =>
      (parentsStmt ??= db.prepare(
        `SELECT ${TUPLE_COLUMNS} FROM _substrat_tuples
         WHERE subject = ? AND relation = 'parent'`,
      )).all(object) as PermissionTupleRow[],
    // #2177: the types whose shape protects a key — where the entity walk stops climbing for it.
    shapeProtectedTypes: (relation) => {
      const q = shapeProtectedTypesQuery(relation);
      return ((protectedStmt ??= db.prepare(q.sql)).all(...q.params) as { entity_type: string }[]).map((r) => r.entity_type);
    },
    // #1672: a capability subject is resolved against its own directory row, which lives
    // in this scope's spine beside the entities it reaches.
    capability: (id) =>
      (capabilityStmt ??= db.prepare(capabilityByIdQuery(id).sql)).get(
        ...capabilityByIdQuery(id).params,
      ) as CapabilityRow | undefined,
    // #1823: the kill switch's OFF marker, in this scope's own spine — the gate's predicate.
    switchedOff: (subject) =>
      Number(((switchedOffStmt ??= db.prepare(SYSTEM_SWITCH_OFF_QUERY)).get(subject) as { off: number } | undefined)?.off) ===
      1,
    // K-85 (#4855): the marks on one entity, and whether the scope holds any.
    requirements: (subject) =>
      (requirementsStmt ??= db.prepare(REQUIREMENTS_OF_QUERY)).all(subject) as PermissionTupleRow[],
    hasRequirements: () => {
      const q = anyRequirementQuery();
      return (anyRequirementStmt ??= db.prepare(q.sql)).get(...q.params) !== undefined;
    },
  };
};

/**
 * The directory's tenant-level reads, synchronous (#1184): what the evaluator reads tenant
 * tuples and roles through, and what a directory transaction hands `tenantCoverage` — one
 * reader, so the bound inside a unit reads exactly the rows a check does.
 */
export function directoryTenantReader(
  deps: Pick<CheckerDeps, 'directory' | 'getRole' | 'clock'>,
): TenantDirectoryReader {
  let tuplesStmt: Database.Statement | undefined;
  return {
    now: deps.clock ?? (() => new Date().toISOString()),
    tenantTuples: (tenantId, subject, relationPrefix) =>
      (tuplesStmt ??= deps.directory.prepare(
        `SELECT ${TUPLE_COLUMNS} FROM _substrat_tenant_tuples
         WHERE tenant_id = ? AND subject = ? AND relation >= ? AND relation < ?`,
      )).all(tenantId, subject, ...relationPrefixRange(relationPrefix)) as PermissionTupleRow[],
    getRole: (tenantId, key) => deps.getRole(tenantId, key),
  };
}

/**
 * Build the evaluator described above over one host's directory, scope databases
 * and role table. Stateless per call: everything it knows it reads at check time,
 * which is what makes check-after-write consistent and what lets `deps.clock`
 * decide expiry rather than the wall clock.
 */
export function createTupleChecker(deps: CheckerDeps): PermissionChecker {
  const tenant = directoryTenantReader(deps);
  // No scope on the node, or no open database for it, means no scope-level tuples and
  // no entity walk — the entity tuples are in that database and nowhere else.
  const scopeFor = (node: Node) => {
    const db = node.scopeId ? deps.scopeDb(node.scopeId) : undefined;
    return db ? scopeReader(db) : undefined;
  };
  const atTenant = createTupleEvaluator({ ...tenant, scopeFor });
  if (!deps.ownRoles && !deps.declaredRoles) return atTenant;
  const ownRoles = deps.ownRoles ?? (() => false);
  const declared = deps.declaredRoles;
  const reader: PermissionTupleReader = {
    ...tenant,
    tenantTuples: (tenantId, subject, relationPrefix) => {
      const rows = tenant.tenantTuples(tenantId, subject, relationPrefix);
      return ownRoles() ? withoutTenantRoles(rows) : rows;
    },
    // #1343 2b: inside a scope, the host's declared definition, whatever the stored row says.
    getRole: (tenantId, key) => (declared?.active() ? declared.role(key) : tenant.getRole(tenantId, key)),
    scopeFor,
  };
  // K-82: the filter is for a check inside a scope; at the tenant node its roles are its own.
  return byCheckedNode(createTupleEvaluator(reader), atTenant);
}
