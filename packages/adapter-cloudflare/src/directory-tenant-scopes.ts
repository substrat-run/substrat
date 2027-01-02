/**
 * A tenant's scopes (`scopes`), as the units both stores run: the one directory (`ControlPlaneDO`) and,
 * for a tenant whose directory reads are cut over (K-68 step 3e, `directory-cutover.ts`), the tenant's
 * own `TenantDirectoryDO`. Each unit is synchronous, runs in the caller's transaction and names every key
 * it wrote (the object records them owed), so a scope is provisioned, moved through its states, bound and
 * fenced the same way wherever it lands. A refusal is thrown before the unit writes anything, as the
 * directory always threw it; the object answers it as data (`runScopeOp`), so its code survives the hop.
 *
 * **What only the directory holds** is judged there and handed in, in the same exclusive step as the
 * object's write: the tenant's status, the serving script a new scope inherits (`verticals`, the
 * registry's), the copy ledger a move, a keep-alive, a reap claim and an erasure claim are fenced on
 * (`scope_script_copies`, still the directory's: its fleet-wide lease claim has not split, K-69), the
 * serving pointer a rebind and an erasure are judged against, a named environment's checkpoints, and
 * whether a scope owes a switch re-assert. **What only the directory writes** beside a scope's row (its
 * peer bindings, switch records, lifecycle deliveries, storage window, lifecycle revision, hostname
 * bindings, a confirmed copy move) the unit names as a `CarriedWrite` (`store.carry`): the directory
 * applies it in its own transaction when it runs the unit itself, and in the fallback's transaction,
 * with the scope's row, when the object ran it first.
 */
import {
  childAsParentRefusal,
  fromWireFailure,
  isSubstratError,
  substratError,
  toWireFailure,
  type ErrorCode,
  type ListPage,
  type ScopePlugin,
  type ScopeStatus,
  type WireFailure,
} from '@substrat-run/contracts';
import {
  COPY_MOVE_LIVE_PREDICATE,
  copyMoveLiveParams,
  assertRowLimit,
  boundShapesColumn,
  HOME_SCOPE_TYPE,
  provisionedParent,
  secondHomeRefusal,
  storesFencedRefusal,
  type ScopeCopyMoveConfirmation,
  type SubjectErasureFence,
  type SwitchSql,
  environmentPinnedNameIn,
  environmentPreviewOfScopeIn,
  unjudgedBindingCallers,
  unjudgedBindingRefusal,
  type JudgedBinding,
  moveMarkOf,
  pluginMoveRefusal,
  pluginReapRefusal,
  scopePluginsWith,
  type PluginHolderRow,
} from '@substrat-run/kernel';
import type { ControlPlaneDO, ScopeRow } from './control-plane-do.js';
import { confirmCopyMoveIn } from './directory-tenant-copies.js';
import type { CarriedWrite } from './directory-cutover.js';
import { deleteScopeHostnamesIn, releaseKeptOverLimitIn } from './directory-tenant-hostnames.js';
import { forgetSwitchesIn } from './directory-tenant-switches.js';
import { forgetScopeStorageIn, retireScopeStorageIn } from './directory-tenant-storage.js';
import { invalidatePeerBindingsIn } from './directory-tenant-row.js';
import {
  abandonSignInIn,
  detachedInFlightIn,
  detachedSignInOfIn,
  forgetSignInHoldsIn,
  sameSignIn,
  signInElsewhereIn,
  signInHoldOfIn,
  signInRecordOfIn,
  markSettingsIn,
  markMoveIn,
  moveMarkStandsIn,
  releaseMarkIn,
  taintSignInHoldsIn,
  undetached,
  type RecordedSignIn,
  type SignInBegun,
} from './directory-tenant-sign-in.js';
import {
  bumpLifecycleRevisionIn,
  forgetLifecycleDeliveriesIn,
  forgetScopeLifecycleIn,
  scopeLifecycleRevisionsIn,
} from './directory-tenant-lifecycle.js';

export const SCOPES = 'scopes';

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface ScopeAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL, its admin log, the directory's writes beside it, and the keys it wrote. */
export interface ScopeStore {
  sql: SqlStorage;
  admin(entry: ScopeAdminEntry): void;
  /** A write only the directory makes, beside the scope's row (`CarriedWrite`). */
  carry(write: CarriedWrite): void;
  touched?(table: string, key: readonly string[]): void;
  /** The tenant's lifecycle rows are this store's too (the eleventh family): counted and forgotten here, beside the row. */
  lifecycle?: boolean;
  /** Its switch records and owed marks are too (the thirteenth family): forgotten here with a reaped or removed scope. */
  switches?: boolean;
  /** Its storage windows and object ids are too (the seventeenth family): its measuring ended, or all of them forgotten, likewise. */
  storage?: boolean;
  /** The bindings between the tenant's apps are too (the eighteenth family): those to this scope invalidated here. */
  peers?: boolean;
}

/** What `provisionScope` is handed, as the coordinator sends it. */
export type ScopeProvisionRecord = Parameters<ControlPlaneDO['provisionScope']>[2];

/** Whether a provision created the scope's row, and whether its admin row was written with it (`provisionScopeIn`). */
export type ScopeCreated = boolean | 'recorded';

const switchSqlOf = (sql: SqlStorage): SwitchSql => ({
  all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
  run: (q, ...params) => {
    sql.exec(q, ...params);
  },
});

/** The families beside a scope's row that its store moves itself (`ScopeStore`), as a carried write names them. */
export interface OwnedBeside {
  lifecycle?: true;
  switches?: true;
  storage?: true;
  peers?: true;
}

/** Which rows beside a scope's this store moved itself, so the directory leaves them to ride the write. */
const ownOf = (store: ScopeStore): OwnedBeside => ({
  ...(store.lifecycle ? { lifecycle: true as const } : {}),
  ...(store.switches ? { switches: true as const } : {}),
  ...(store.storage ? { storage: true as const } : {}),
  ...(store.peers ? { peers: true as const } : {}),
});

/**
 * `own` as an op carries it, with the flat `lifecycle` and `switches` the previous revision sent and read
 * beside it: during a rolling deploy either peer may be the older one, and each reads the shape it knows.
 */
export interface OwnedOnWire {
  own?: OwnedBeside;
  lifecycle?: boolean;
  switches?: boolean;
}

/** `own`, sent in both shapes (`OwnedOnWire`). */
export const ownedOnWire = (own: OwnedBeside): OwnedOnWire => ({
  own,
  ...(own.lifecycle ? { lifecycle: true } : {}),
  ...(own.switches ? { switches: true } : {}),
});

/** What an op says its store moves itself, in whichever shape its sender wrote. */
const ownedOf = (op: OwnedOnWire): OwnedBeside => ({
  ...(op.lifecycle ? { lifecycle: true as const } : {}),
  ...(op.switches ? { switches: true as const } : {}),
  ...op.own,
});

const touchedScope = (store: Pick<ScopeStore, 'touched'>, scopeId: string): void => store.touched?.(SCOPES, [scopeId]);

// -- reads ------------------------------------------------------------------

/** Cross-checks the pair (K-3): a scope under a different tenant reads as absent. */
export function readScopeRecordIn(sql: SqlStorage, tenantId: string, scopeId: string): ScopeRow | undefined {
  const row = sql.exec('SELECT * FROM scopes WHERE scope_id = ?', scopeId).toArray()[0] as ScopeRow | undefined;
  return row && row.tenant_id === tenantId ? row : undefined;
}

/**
 * The ids of `parentScopeId`'s children in `tenantId` whose status is one of `statuses`, oldest first
 * (#2995): what a coordinator reaps before their parent.
 */
export function childScopeIdsIn(sql: SqlStorage, tenantId: string, parentScopeId: string, statuses: readonly string[]): string[] {
  return (sql
    .exec(
      `SELECT scope_id FROM scopes WHERE tenant_id = ? AND parent_scope_id = ? AND status IN (${statuses.map(() => '?').join(', ')})
        ORDER BY scope_id`,
      tenantId,
      parentScopeId,
      ...statuses,
    )
    .toArray() as { scope_id: string }[]).map((r) => r.scope_id);
}

// -- provisioning -----------------------------------------------------------

/**
 * A scope's first write (§3.3: idempotent on the scope id), judged against the rows as they stand: the
 * type and parent fixed at the first provision, the parent of a new child, the tenant's slugs, and its
 * one home scope per app (#3625). The tenant's status was judged by the caller, which also read the
 * serving script a new scope is born on (`servingRef`, #286: null for a preview, #527). Answers whether
 * it created the row: `'recorded'` when it wrote `audit`, the creation's admin row, beside it in the
 * caller's unit. A coordinator answered `true` records the row itself: this object predates `audit`.
 */
export function provisionScopeIn(
  store: ScopeStore,
  tenantId: string,
  scopeId: string,
  record: ScopeProvisionRecord,
  createdAt: string,
  servingRef: string | null,
  audit?: ScopeAdminEntry | null,
): ScopeCreated {
  const { sql } = store;
  const existing = sql.exec('SELECT scope_type, parent_scope_id FROM scopes WHERE scope_id = ?', scopeId).toArray()[0] as
    | { scope_type: string | null; parent_scope_id: string | null }
    | undefined;
  const existed = existing !== undefined;
  // #2995: the link is fixed at the first provision; a re-provision restates it or names none.
  const parentScopeId = provisionedParent(record.parentScopeId, existing ? existing.parent_scope_id : undefined, scopeId);
  // #2993: a scope's type is fixed when it is provisioned. Judged again here, in the write's own unit,
  // so a provision racing another with a different type cannot both succeed.
  if (existing && record.scopeType !== undefined && (existing.scope_type ?? null) !== record.scopeType) {
    throw substratError(
      'conflict',
      `scope ${scopeId} is a '${existing.scope_type ?? 'home'}' scope, and a scope's type is fixed when it is ` +
        `provisioned: it cannot become '${record.scopeType ?? 'home'}'`,
    );
  }
  if (!existed && parentScopeId !== null) {
    const parent = sql
      .exec('SELECT tenant_id, status, parent_scope_id, forked_from FROM scopes WHERE scope_id = ?', parentScopeId)
      .toArray()[0] as { tenant_id: string; status: string; parent_scope_id: string | null; forked_from: string | null } | undefined;
    if (!parent || parent.tenant_id !== tenantId) {
      throw substratError('not_found', `unknown parent scope for tenant: (${tenantId}, ${parentScopeId})`);
    }
    if (parent.status !== 'active') {
      throw substratError('conflict', `scope ${parentScopeId} is ${parent.status}: a child is provisioned under an active scope only`);
    }
    if (parent.forked_from !== null) throw substratError('conflict', `scope ${parentScopeId} is a copy, and a copy holds no children`);
    if (parent.parent_scope_id !== null) {
      throw substratError('validation_failed', childAsParentRefusal(parentScopeId));
    }
  }
  if (existed) return false;
  // An `archived` scope (a deleted app) has released its name, and `reaped` is past archived.
  const slugOwner = sql
    .exec("SELECT scope_id FROM scopes WHERE tenant_id = ? AND slug = ? AND status NOT IN ('archived', 'reaped')", tenantId, record.slug)
    .toArray()[0] as { scope_id: string } | undefined;
  if (slugOwner) {
    throw substratError(
      'conflict',
      `scope slug '${record.slug}' already taken under tenant ${tenantId} ` + `by ${slugOwner.scope_id} (slugs are unique within a tenant)`,
    );
  }
  // #3625 (K-64): one home scope per (tenant, app, environment); (#2993) a sibling of a typed app too.
  if (record.claimsHome) {
    const secondHome = secondHomeRefusal(switchSqlOf(sql), tenantId, scopeId, {
      vertical: record.vertical,
      type: record.scopeType ?? HOME_SCOPE_TYPE,
      parentScopeId,
      forkedFrom: record.forkedFrom,
      kind: record.kind,
      ...(record.claimsHome === 'sibling' ? { sibling: true, typed: true } : { install: true }),
    });
    if (secondHome) throw secondHome;
  }
  sql.exec(
    `INSERT INTO scopes
       (scope_id, tenant_id, parent_scope_id, scope_type, slug, kind, name, vertical,
        storage_shape, jurisdiction, status, forked_from, forked_at, expires_at,
        serving_ref, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'provisioning', ?, ?, ?, ?, ?)`,
    scopeId,
    tenantId,
    parentScopeId,
    // #2993: NULL for 'home', so a host with no declared types writes exactly the row it always did.
    record.scopeType ?? null,
    record.slug,
    record.kind,
    record.name,
    record.vertical,
    record.storageShape,
    record.jurisdiction,
    record.forkedFrom,
    record.forkedAt,
    record.expiresAt,
    servingRef,
    createdAt,
  );
  touchedScope(store, scopeId);
  if (!audit) return true;
  store.admin(audit);
  return 'recorded';
}

/** The scope's migration state (#32): `failure` null clears it, a failure counts one more consecutive attempt. */
export function setMigrationStateIn(
  store: ScopeStore,
  scopeId: string,
  schemaVersion: string,
  failure: { version: string; error: string } | null,
  at: string,
): void {
  const written = failure
    ? store.sql.exec(
        `UPDATE scopes SET schema_version = ?, migration_failed_version = ?,
           migration_error = ?, migration_attempts = migration_attempts + 1,
           migration_last_attempt_at = ?
         WHERE scope_id = ?`,
        schemaVersion, failure.version, failure.error, at, scopeId,
      )
    : store.sql.exec(
        `UPDATE scopes SET schema_version = ?, migration_failed_version = NULL,
           migration_error = NULL, migration_attempts = 0, migration_last_attempt_at = NULL
         WHERE scope_id = ?`,
        schemaVersion, scopeId,
      );
  if (written.rowsWritten > 0) touchedScope(store, scopeId);
}

// -- transitions ------------------------------------------------------------

export type TransitionOutcome = { ok: true; status: string; vertical: string | null } | { ok: false; code: ErrorCode; message: string };

export type FamilyArchiveOutcome =
  | { ok: true; status: string; vertical: string | null; children: { scopeId: string; status: string; vertical: string | null }[];
      /** #5796: the kept addresses the archive released, oldest first; absent when it released none. */
      released?: string[] }
  | { ok: false; code: ErrorCode; message: string };

/** A transition's refusal, read in the same synchronous turn as the write that follows it. */
export function judgeTransitionIn(sql: SqlStorage, tenantId: string, scopeId: string, from: readonly string[], to: ScopeStatus, action: string): TransitionOutcome {
  const row = sql
    .exec('SELECT tenant_id, status, vertical, stores_fenced_at, parent_scope_id, plugins FROM scopes WHERE scope_id = ?', scopeId)
    .toArray()[0] as
    | { tenant_id: string; status: string; vertical: string | null; stores_fenced_at: string | null; parent_scope_id: string | null; plugins: string | null }
    | undefined;
  if (!row || row.tenant_id !== tenantId) {
    return { ok: false, code: 'not_found', message: `unknown scope for tenant: (${tenantId}, ${scopeId})` };
  }
  if (to === 'active' && row.stores_fenced_at !== null) {
    return { ok: false, code: 'conflict', message: storesFencedRefusal(scopeId) };
  }
  // #2995: a child does not outlive its parent. None comes back while its parent is archived or reaped.
  if (to === 'active' && row.parent_scope_id !== null) {
    const parent = sql.exec('SELECT status FROM scopes WHERE scope_id = ?', row.parent_scope_id).toArray()[0] as { status: string } | undefined;
    if (!parent || parent.status === 'archived' || parent.status === 'reaped') {
      return {
        ok: false,
        code: 'conflict',
        message: `scope ${scopeId} is a child of ${row.parent_scope_id}, which is ${parent?.status ?? 'gone'}: a child does not outlive its parent`,
      };
    }
  }
  // #2995: nor is a parent reaped while a child of it is not.
  if (to === 'reaped') {
    const child = sql
      .exec("SELECT scope_id FROM scopes WHERE tenant_id = ? AND parent_scope_id = ? AND status != 'reaped' LIMIT 1", tenantId, scopeId)
      .toArray()[0] as { scope_id: string } | undefined;
    if (child) {
      return {
        ok: false,
        code: 'conflict',
        message: `scope ${scopeId} holds child ${child.scope_id}, which is not reaped: a child is reaped before its parent`,
      };
    }
    const plugin = pluginReapRefusal(scopeId, row.plugins);
    if (plugin) return { ok: false, code: 'conflict', message: plugin };
  }
  if (!from.includes(row.status)) {
    return {
      ok: false,
      code: 'conflict',
      message: `illegal scope transition for ${action}: ${row.status} → ${to} ` + `(allowed from: ${from.join('|')})`,
    };
  }
  return { ok: true, status: row.status, vertical: row.vertical };
}

/**
 * The writes of one judged transition: the row (archived_at stamped entering `archived`, #1524's
 * `archived_from_status` beside it, both cleared on a return to `active`), and the directory's writes
 * beside it (`scopeTransitioned`: a peer binding to it invalidated, a reap's switch records, deliveries
 * and storage, and the lifecycle revision, #1713).
 */
export function applyTransitionIn(store: ScopeStore, tenantId: string, scopeId: string, previous: string, to: ScopeStatus, at: string): void {
  if (to === 'archived') {
    store.sql.exec('UPDATE scopes SET status = ?, archived_at = ?, archived_from_status = ? WHERE scope_id = ?', to, at, previous, scopeId);
  } else if (to === 'active') {
    store.sql.exec('UPDATE scopes SET status = ?, archived_at = NULL, archived_from_status = NULL WHERE scope_id = ?', to, scopeId);
  } else if (to === 'reaped') {
    // K-67: a reaped scope signs nobody in, and its tombstone keeps no issuer, in whichever object holds it.
    store.sql.exec('UPDATE scopes SET status = ?, sign_in_issuer = NULL, sign_in_client_id = NULL WHERE scope_id = ?', to, scopeId);
  } else {
    store.sql.exec('UPDATE scopes SET status = ? WHERE scope_id = ?', to, scopeId);
  }
  touchedScope(store, scopeId);
  if (store.lifecycle) {
    if (to === 'reaped') forgetLifecycleDeliveriesIn(store, scopeId);
    bumpLifecycleRevisionIn(store, `scope:${scopeId}`);
  }
  if (store.switches && to === 'reaped') forgetSwitchesIn(store, scopeId);
  if (store.storage && to === 'reaped') retireScopeStorageIn(store, scopeId);
  // K-67: a reaped scope's sign-in holds go with its issuer, in whichever store holds them (never mirrored).
  if (to === 'reaped') forgetSignInHoldsIn(store.sql, scopeId);
  if (store.peers && (to === 'archived' || to === 'reaped')) invalidatePeerBindingsIn(store, scopeId);
  store.carry({ kind: 'scopeTransitioned', tenantId, scopeId, to, ...ownOf(store) });
}

/** Judge, then move: one unit. */
export function transitionScopeIn(store: ScopeStore, tenantId: string, scopeId: string, from: readonly string[], to: ScopeStatus, action: string, at: string): TransitionOutcome {
  const judged = judgeTransitionIn(store.sql, tenantId, scopeId, from, to, action);
  if (judged.ok) applyTransitionIn(store, tenantId, scopeId, judged.status, to, at);
  return judged;
}

/**
 * #4401: the refusal of a family archive whose guard did not see every contract binding into the family
 * (`unjudgedBindingCallers`), or null. `sql` is the store holding the bindings; it is judged in the same
 * synchronous turn, or the same exclusive step, as the archive it precedes.
 */
export function unjudgedArchiveIn(
  sql: SqlStorage, tenantId: string, scopeId: string, from: readonly string[], judged: readonly JudgedBinding[],
): { ok: false; code: ErrorCode; message: string } | null {
  const family = [scopeId, ...childScopeIdsIn(sql, tenantId, scopeId, from)];
  const unjudged = unjudgedBindingCallers(kernelSqlOf(sql), tenantId, family, judged);
  return unjudged.length === 0 ? null : { ok: false, code: 'conflict', message: unjudgedBindingRefusal(unjudged) };
}

/**
 * #2995 (K-64): archive a scope and its children in `from` in one unit. The parent is judged as any
 * transition is; a child already archived or reaped is left as it is. A refused parent archives none.
 */
export function archiveScopeFamilyIn(
  store: ScopeStore, tenantId: string, scopeId: string, from: readonly string[], action: string, at: string,
  /** `unjudgedArchiveIn`'s list, given only where `store` holds the bindings. */
  judgedBindings?: readonly JudgedBinding[],
  /** #5796: who archives, for the rows of what the team's limit releases; given only where `store` holds the hostnames. */
  release?: ScopeAdminEntry | null,
): FamilyArchiveOutcome {
  const judged = judgeTransitionIn(store.sql, tenantId, scopeId, from, 'archived', action);
  if (!judged.ok) return judged;
  const unjudged = judgedBindings ? unjudgedArchiveIn(store.sql, tenantId, scopeId, from, judgedBindings) : null;
  if (unjudged) return unjudged;
  const children = (store.sql
    .exec(
      `SELECT scope_id, status, vertical FROM scopes WHERE tenant_id = ? AND parent_scope_id = ? AND status IN (${from.map(() => '?').join(', ')})
        ORDER BY scope_id`,
      tenantId,
      scopeId,
      ...from,
    )
    .toArray() as { scope_id: string; status: string; vertical: string | null }[]).map((c) => ({ scopeId: c.scope_id, status: c.status, vertical: c.vertical }));
  for (const child of children) applyTransitionIn(store, tenantId, child.scopeId, child.status, 'archived', at);
  applyTransitionIn(store, tenantId, scopeId, judged.status, 'archived', at);
  const released = release ? releaseKeptOverLimitIn(store, tenantId, [scopeId, ...children.map((c) => c.scopeId)], release) : [];
  return { ...judged, children, ...(released.length > 0 ? { released } : {}) };
}

// -- a fork's deadline, its binding and route --------------------------------

/** A fork's GC deadline moved or pinned; false once a reap has claimed the row (#3314). */
export function setScopeExpiresAtIn(store: ScopeStore, scopeId: string, expiresAt: string | null, audit: ScopeAdminEntry | null): boolean {
  const written = store.sql.exec('UPDATE scopes SET expires_at = ? WHERE scope_id = ? AND reap_claimed_at IS NULL', expiresAt, scopeId).rowsWritten > 0;
  if (written) {
    touchedScope(store, scopeId);
    if (audit) store.admin(audit);
  }
  return written;
}

/** K-67: what a scope's instance was delivered to sign people in with, as the directory records it. */
export interface ScopeSignIn {
  issuer: string;
  clientId: string;
}

/** K-67: the sign-in recorded in `row`, null when none is. */
export const signInOfRow = (row: Pick<ScopeRow, 'sign_in_issuer' | 'sign_in_client_id'>): ScopeSignIn | null =>
  row.sign_in_issuer && row.sign_in_client_id ? { issuer: row.sign_in_issuer, clientId: row.sign_in_client_id } : null;

/**
 * K-67: record the sign-in a scope's instance was delivered, or clear it (`null`); false for a scope the
 * tenant does not hold, or one reaped. This is only the row's write, with its admin row: the delivery's hold
 * (`scope_sign_in_holds`) is judged and settled beside it by `beginSignInIn` / `recordSignInIn`, or by the
 * directory for a tenant whose scopes are written there.
 */
export function setScopeSignInIn(store: ScopeStore, tenantId: string, scopeId: string, signIn: ScopeSignIn | null, audit: ScopeAdminEntry | null): boolean {
  const written = store.sql.exec(
    "UPDATE scopes SET sign_in_issuer = ?, sign_in_client_id = ? WHERE scope_id = ? AND tenant_id = ? AND status <> 'reaped'",
    signIn?.issuer ?? null, signIn?.clientId ?? null, scopeId, tenantId,
  ).rowsWritten > 0;
  if (written) {
    touchedScope(store, scopeId);
    if (audit) store.admin(audit);
  }
  return written;
}

/** #4134: a move's clear of the recorded sign-in, unconditional or (`ifDetached`) judged on this store's holds. */
export interface SignInClear {
  audit: ScopeAdminEntry | null;
  ifDetached?: { flipUntil: string | null };
}

/** K-67: the sign-in recorded for a scope the tenant holds and has not reaped, with its version (#4134); undefined for none. */
export function recordedSignInIn(sql: SqlStorage, tenantId: string, scopeId: string): RecordedSignIn | undefined {
  const row = sql.exec(
    "SELECT sign_in_issuer, sign_in_client_id, vertical_version_id FROM scopes WHERE scope_id = ? AND tenant_id = ? AND status <> 'reaped'",
    scopeId, tenantId,
  ).toArray()[0] as Pick<ScopeRow, 'sign_in_issuer' | 'sign_in_client_id' | 'vertical_version_id'> | undefined;
  return row ? { signIn: signInOfRow(row), versionId: row.vertical_version_id } : undefined;
}

/** The admin row of a sign-in written from `before` to `after`, from the entry the caller handed in. */
const signInEntry = (audit: ScopeAdminEntry | null, before: ScopeSignIn | null, after: ScopeSignIn | null): ScopeAdminEntry | null =>
  audit ? { ...audit, before: { signIn: before }, after: { signIn: after } } : null;

/**
 * K-67, for a cut-over tenant (#4133): `ControlPlaneDO.beginScopeSignIn`'s judgement, its clear of the
 * record and its hold, in one unit beside the scope's row. A clear and its hold commit together or not at
 * all, so a refused or failed unit takes no hold and clears nothing.
 */
export function beginSignInIn(
  store: ScopeStore,
  tenantId: string,
  scopeId: string,
  signIn: ScopeSignIn | null,
  versionId: string | null,
  unrecorded: boolean,
  audit: ScopeAdminEntry | null,
  flipUntil: string | null,
): SignInBegun {
  const now = Date.now();
  const served = recordedSignInIn(store.sql, tenantId, scopeId);
  if (served === undefined) return { refused: 'not_found' };
  if (unrecorded && served.signIn !== null) return { refused: 'recorded' };
  if (versionId !== null && served.versionId !== versionId) return { hold: detachedSignInOfIn(store.sql, tenantId, scopeId, versionId, now) };
  const taken = signInHoldOfIn(store.sql, tenantId, scopeId, served.versionId, now, flipUntil);
  if ('refused' in taken) return taken;
  const before = served.signIn;
  if (before !== null && !sameSignIn(before, signIn)) setScopeSignInIn(store, tenantId, scopeId, null, signInEntry(audit, before, null));
  taken.take();
  return { hold: taken.hold };
}

/**
 * K-67, for a cut-over tenant (#4133): `ControlPlaneDO.recordScopeSignIn`'s judgement, the hold's
 * settlement and the row's write, in one unit. A delivery made without a hold has its holds tainted by a
 * unit of its own first (`signInTaint`), so a record that then fails still leaves them tainted.
 */
export function recordSignInIn(
  store: ScopeStore,
  tenantId: string,
  scopeId: string,
  signIn: ScopeSignIn | null,
  heldAs: string | null,
  versionId: string | null,
  audit: ScopeAdminEntry | null,
  flipUntil: string | null,
): boolean {
  const now = Date.now();
  const served = recordedSignInIn(store.sql, tenantId, scopeId);
  const elsewhere = signInElsewhereIn(store.sql, served, heldAs ?? undefined, versionId ?? undefined, now);
  if (elsewhere !== undefined) return elsewhere;
  const { hold, signIn: recorded } = undetached(heldAs ?? undefined, signIn);
  const { next, settle } = signInRecordOfIn(store.sql, tenantId, scopeId, recorded, hold, served?.versionId ?? null, now, flipUntil);
  settle();
  const before = served?.signIn;
  if (before === undefined) return false;
  // Recording what is recorded writes nothing, and leaves no admin row.
  if (sameSignIn(before, next)) return true;
  return setScopeSignInIn(store, tenantId, scopeId, next, signInEntry(audit, before, next));
}

/**
 * A preview poll's deadline compare-and-set, on the scope's own columns (`PENDING_COPY_KEEP_ALIVE_SQL`
 * less its copy predicate): the caller judged the copy move live, in the same exclusive step.
 */
export function keepAliveScopeIn(
  store: ScopeStore,
  tenantId: string,
  scopeId: string,
  status: string,
  expectedExpiresAt: string | null,
  expiresAt: string | null,
  audit: ScopeAdminEntry | null,
): boolean {
  const written =
    store.sql.exec(
      `UPDATE scopes SET expires_at = ?
       WHERE tenant_id = ? AND scope_id = ? AND status = ? AND expires_at IS ? AND reap_claimed_at IS NULL`,
      expiresAt, tenantId, scopeId, status, expectedExpiresAt,
    ).rowsWritten > 0;
  if (written) {
    touchedScope(store, scopeId);
    if (audit) store.admin(audit);
  }
  return written;
}

/**
 * D-84: one plugin's entry on its app's home scope row, changed from `before` to `after` (`HostAdmin.recordScopePlugin`),
 * judged and written in the caller's transaction. False for a scope the tenant does not hold, or one reaped.
 */
export function recordScopePluginIn(
  store: ScopeStore, tenantId: string, scopeId: string, plugin: string, before: ScopePlugin | null, after: ScopePlugin | null, audit: ScopeAdminEntry | null,
): boolean {
  const row = store.sql.exec("SELECT plugins, parent_scope_id, forked_from, reap_claimed_at FROM scopes WHERE scope_id = ? AND tenant_id = ? AND status <> 'reaped'", scopeId, tenantId)
    .toArray()[0] as PluginHolderRow | undefined;
  if (!row) return false;
  store.sql.exec('UPDATE scopes SET plugins = ? WHERE scope_id = ?', scopePluginsWith(scopeId, row, plugin, before, after), scopeId);
  touchedScope(store, scopeId);
  if (audit) store.admin(audit);
  return true;
}

/** D-84: a scope that holds a plugin is not moved to another script, judged in the move's own transaction. Throws. */
export function refusePluginMoveIn(sql: SqlStorage, scopeId: string, set: ScopeMoveSet, copied: boolean): void {
  const row = sql.exec('SELECT plugins, vertical_version_id, serving_ref FROM scopes WHERE scope_id = ?', scopeId)
    .toArray()[0] as { plugins: string | null; vertical_version_id: string | null; serving_ref: string | null } | undefined;
  const why = row && pluginMoveRefusal(scopeId, row.plugins, { versionId: row.vertical_version_id, servingRef: row.serving_ref }, set, copied);
  if (why) throw substratError('conflict', why);
}

/** What a scope move sets: its route (#286), its binding (with the vertical), or both (#2347). */
export interface ScopeMoveSet {
  versionId?: string;
  vertical?: string;
  servingRef?: string | null;
}

/**
 * The SET clause and its arguments, in the order the directory has always written them.
 *
 * A move onto another script takes the scope's reconcile receipt with it, in the same write: the receipt says
 * what was seated in the copy the scope leaves, so the copy it now runs in is owed a reconcile of its own, at
 * the same version too. `moved` is a move that confirms a copy; without one, a changed pin says it.
 */
export function scopeMoveSetSql(set: ScopeMoveSet, moved: boolean): { sql: string; args: (string | null)[] } {
  const parts: string[] = [];
  const args: (string | null)[] = [];
  if (set.versionId !== undefined) {
    parts.push('vertical_version_id = ?', 'vertical = ?');
    args.push(set.versionId, set.vertical ?? null);
  }
  if (set.servingRef !== undefined) {
    parts.push('serving_ref = ?');
    args.push(set.servingRef);
  }
  if (parts.length === 0) throw new Error('a scope move sets nothing');
  for (const receipt of ['provisioned_version_id', 'retirements_finished_version_id', 'bound_shapes']) {
    if (moved) parts.push(`${receipt} = NULL`);
    else if (set.servingRef !== undefined) {
      parts.push(`${receipt} = CASE WHEN serving_ref IS ? THEN ${receipt} END`);
      args.push(set.servingRef);
    }
  }
  return { sql: parts.join(', '), args };
}

/**
 * The scope-local conditions of a move (#1722): the binding the caller read, and its erasure epoch with no reap claimed.
 * An activation's (`activateScopeOnIn`): the script and the app the scope has to be on still.
 */
export interface ScopeMoveCondition {
  expectedVersionId?: string | null;
  onScript?: string | null;
  onApp?: string;
  expectedErasureEpoch?: number;
}

/** The copy move a scope's move confirms. `copies`: the ledger is the object's too (the fourteenth family), so the unit settles it. */
export interface CopyConfirm {
  move: ScopeCopyMoveConfirmation;
  at: string;
  copies?: true;
}

/**
 * A move on the scope's own columns, conditional on what the caller read. The caller judged whatever the
 * directory holds (the copy move's lease, the serving script, a named environment's checkpoints) in the
 * same exclusive step; a move that confirms a copy names the confirmation (`confirm`), written beside the
 * row, here or by the directory. The confirmation's own time limit is judged here again, and so is the copy
 * move's lease where this store holds the ledger (`copies`): a move settled meanwhile, or one that arrives late,
 * changes no route. False when a condition failed and nothing was written.
 */
export function moveScopeIn(
  store: ScopeStore,
  tenantId: string,
  scopeId: string,
  set: ScopeMoveSet,
  cond: ScopeMoveCondition,
  confirm: CopyConfirm | null,
  audit: ScopeAdminEntry | null,
  /**
   * #4134: clear the recorded sign-in with the move, only if it moves, audited from the record to none
   * (`before`/`after` filled here): the version it now serves may still take a detached delivery's late write.
   * With `ifDetached`, only when this store's own record of detached deliveries (or the window after a flip)
   * says one may: the cut-over tenant's holds are its object's (K-68 step 3e).
   */
  clearSignIn?: SignInClear,
): boolean {
  refusePluginMoveIn(store.sql, scopeId, set, confirm !== null);
  // Judged here, since time passes between the caller's own reading and this write.
  if (confirm?.move.marked && !moveMarkStandsIn(store.sql, tenantId, scopeId, confirm.move.moveId, Date.now())) return false;
  const { sql: setSql, args } = scopeMoveSetSql(set, confirm !== null);
  // Judged by this object's clock as it writes, since the directory's own reading of both came before the call here.
  const at = new Date().toISOString();
  if (confirm?.move.notAfter !== undefined && at >= confirm.move.notAfter) return false;
  const moved = store.sql.exec(
    `UPDATE scopes SET ${setSql} WHERE scope_id = ? AND tenant_id = ?
     ${cond.expectedVersionId === undefined ? '' : 'AND vertical_version_id IS ?'}
     ${cond.onScript === undefined ? '' : 'AND serving_ref IS ?'}
     ${cond.onApp === undefined ? '' : 'AND vertical IS ?'}
     ${cond.expectedErasureEpoch === undefined ? '' : 'AND COALESCE(erasure_epoch, 0) = ? AND reap_claimed_at IS NULL'}
     ${confirm?.copies ? COPY_MOVE_LIVE_PREDICATE : ''}`,
    ...args,
    scopeId,
    tenantId,
    ...(cond.expectedVersionId === undefined ? [] : [cond.expectedVersionId]),
    ...(cond.onScript === undefined ? [] : [cond.onScript]),
    ...(cond.onApp === undefined ? [] : [cond.onApp]),
    ...(cond.expectedErasureEpoch === undefined ? [] : [cond.expectedErasureEpoch]),
    ...(confirm?.copies ? copyMoveLiveParams(confirm.move, at) : []),
  );
  if (moved.rowsWritten === 0) return false;
  touchedScope(store, scopeId);
  if (confirm?.move.marked) releaseMarkIn(store.sql, tenantId, scopeId, moveMarkOf(confirm.move.moveId));
  if (confirm?.copies) confirmCopyMoveIn(store, tenantId, scopeId, confirm.move, at);
  else if (confirm) store.carry({ kind: 'copyMoveConfirmed', tenantId, scopeId, confirm: confirm.move, at: confirm.at });
  if (audit) store.admin(audit);
  const clears = clearSignIn !== undefined
    && (clearSignIn.ifDetached === undefined
      || detachedInFlightIn(store.sql, scopeId, set.versionId ?? null, Date.now(), clearSignIn.ifDetached.flipUntil));
  if (clearSignIn && clears) {
    const row = store.sql.exec('SELECT sign_in_issuer, sign_in_client_id FROM scopes WHERE scope_id = ? AND tenant_id = ?', scopeId, tenantId)
      .toArray()[0] as Pick<ScopeRow, 'sign_in_issuer' | 'sign_in_client_id'> | undefined;
    const before = row ? signInOfRow(row) : null;
    if (before !== null) {
      store.sql.exec('UPDATE scopes SET sign_in_issuer = NULL, sign_in_client_id = NULL WHERE scope_id = ? AND tenant_id = ?', scopeId, tenantId);
      if (clearSignIn.audit) store.admin({ ...clearSignIn.audit, before: { signIn: before }, after: { signIn: null } });
    }
  }
  return true;
}

/** An activation that records the scope's version with it: the move of its version, and its admin row. */
export interface ScopeActivation {
  set: Required<Pick<ScopeMoveSet, 'versionId' | 'vertical'>>;
  cond: ScopeMoveCondition;
  audit: ScopeAdminEntry;
  clearSignIn?: SignInClear;
}

/** `null`: the scope is not what the caller read any more, and nothing was written. */
export type ActivationOutcome = TransitionOutcome | null;

/**
 * provisioning → active with the scope's version, in one unit: the transition judged, the version written where
 * `moveScopeIn`'s conditions hold, then the transition's writes. What only the directory holds (what the app
 * serves, the version's bundle) is judged by the caller in the same exclusive step.
 */
export function activateScopeOnIn(store: ScopeStore, tenantId: string, scopeId: string, on: ScopeActivation, at: string): ActivationOutcome {
  const judged = judgeTransitionIn(store.sql, tenantId, scopeId, ['provisioning'], 'active', 'activateScope');
  if (!judged.ok) return judged;
  if (!moveScopeIn(store, tenantId, scopeId, on.set, on.cond, null, on.audit, on.clearSignIn)) return null;
  applyTransitionIn(store, tenantId, scopeId, judged.status, 'active', at);
  return judged;
}

// -- fencing, reaping, erasure ----------------------------------------------

/**
 * `HostAdmin.markScopeStoresFenced`: an archived scope's stores fenced, once (#2490). `tenantRefusal`
 * is the tenant's own judgement (still deleting, past its grace), the directory's to make, raised after
 * the scope's own. Answers whether it fenced the scope now.
 */
export function fenceScopeStoresIn(
  store: ScopeStore,
  tenantId: string,
  scopeId: string,
  archivedBy: string | undefined,
  tenantRefusal: Error | null,
  audit: ScopeAdminEntry | null,
): boolean {
  const scope = store.sql.exec('SELECT status, archived_at, stores_fenced_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId)
    .toArray()[0] as { status: string; archived_at: string | null; stores_fenced_at: string | null } | undefined;
  if (!scope) throw substratError('not_found', `unknown scope for tenant: (${tenantId}, ${scopeId})`);
  if (scope.stores_fenced_at !== null) return false;
  if (scope.status !== 'archived') {
    throw substratError('conflict', `scope ${scopeId} is ${scope.status}, not archived, so its stores are not fenced`);
  }
  if (archivedBy !== undefined && (scope.archived_at === null || scope.archived_at > archivedBy)) {
    throw substratError('conflict', `scope ${scopeId} has not passed its archive retention`);
  }
  if (tenantRefusal) throw tenantRefusal;
  const written = store.sql.exec(
    `UPDATE scopes SET stores_fenced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE tenant_id = ? AND scope_id = ?`,
    tenantId, scopeId,
  ).rowsWritten > 0;
  if (written) {
    touchedScope(store, scopeId);
    if (audit) store.admin({ ...audit, before: { storesFencedAt: null } });
  }
  return written;
}

export type ReapClaim = 'claimed' | 'pending' | 'missing' | 'not-due' | `environment:${string}` | `plugin:${string}`;

/** The kernel's rules over this store's SQL, for the environments that live beside its scopes once cut over. */
const kernelSqlOf = (sql: SqlStorage): SwitchSql => ({
  all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
  run: (q, ...params) => {
    sql.exec(q, ...params);
  },
});

/** D-84: a scope that holds a plugin's data is not claimed: whoever claims wipes next. Read in the claim's own turn. */
export function pluginClaimRefusalIn(sql: SqlStorage, tenantId: string, scopeId: string): `plugin:${string}` | undefined {
  const row = sql.exec('SELECT plugins FROM scopes WHERE tenant_id = ? AND scope_id = ? AND reap_claimed_at IS NULL', tenantId, scopeId).toArray()[0] as { plugins: string | null } | undefined;
  const why = pluginReapRefusal(scopeId, row?.plugins);
  return why === undefined ? undefined : `plugin:${why}`;
}

/**
 * A reaper's claim on a scope (#3314): only with no copy move pending (`copiesPending`, the directory's
 * ledger, read in the same step), and with `expiredBy` only while the expiry is set and due.
 */
export function claimScopeReapIn(store: ScopeStore, tenantId: string, scopeId: string, expiredBy: string | undefined, copiesPending: boolean): ReapClaim {
  const plugin = pluginClaimRefusalIn(store.sql, tenantId, scopeId);
  if (plugin) return plugin;
  if (!copiesPending) {
    const written = store.sql.exec(
      `UPDATE scopes SET reap_claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE tenant_id = ? AND scope_id = ? AND reap_claimed_at IS NULL
         ${expiredBy === undefined ? '' : 'AND expires_at IS NOT NULL AND expires_at <= ?'}`,
      tenantId, scopeId, ...(expiredBy === undefined ? [] : [expiredBy]),
    );
    if (written.rowsWritten > 0) {
      touchedScope(store, scopeId);
      return 'claimed';
    }
  }
  const scope = store.sql.exec('SELECT reap_claimed_at, expires_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId)
    .toArray()[0] as { reap_claimed_at: string | null; expires_at: string | null } | undefined;
  if (!scope) return 'missing';
  if (scope.reap_claimed_at !== null) return 'claimed'; // a reaper resumes its earlier claim
  if (expiredBy !== undefined && (scope.expires_at === null || scope.expires_at > expiredBy)) return 'not-due';
  return 'pending';
}

/**
 * The erasure claim (`SUBJECT_ERASURE_CLAIM_SQL`) on the scope's own columns: the caller judged the copy
 * ledger and the serving pointer against the scope as it read it, the vertical among it (`vertical`),
 * which the claim holds the row to.
 */
export function claimSubjectErasureIn(store: ScopeStore, tenantId: string, scopeId: string, fence: SubjectErasureFence, vertical: string | null): boolean {
  const written = store.sql.exec(
    `UPDATE scopes SET erasure_epoch = COALESCE(erasure_epoch, 0) + 1
     WHERE tenant_id = ? AND scope_id = ? AND vertical_version_id IS ? AND serving_ref IS ?
       AND COALESCE(erasure_epoch, 0) = ? AND vertical IS ?`,
    tenantId, scopeId, fence.versionId, fence.servingRef, fence.epoch, vertical,
  ).rowsWritten > 0;
  if (written) touchedScope(store, scopeId);
  return written;
}

/** The erasure epoch moved by one, whatever the fence (`HostAdmin.bumpScopeErasureEpoch`): the epoch now, or null for no such scope. */
export function bumpErasureEpochIn(store: ScopeStore, tenantId: string, scopeId: string): number | null {
  const written = store.sql.exec('UPDATE scopes SET erasure_epoch = COALESCE(erasure_epoch, 0) + 1 WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId).rowsWritten > 0;
  if (!written) return null;
  touchedScope(store, scopeId);
  return Number((store.sql.exec('SELECT erasure_epoch FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, scopeId).toArray()[0] as { erasure_epoch: number }).erasure_epoch);
}

// -- receipts and removal ---------------------------------------------------

/**
 * The version a scope's provision last ran against (#1172), with the version whose retirements finished
 * (#2185), the shapes it bound (#2184) and the contract bindings it delivered (app contracts step 5b). The caller has already withheld the receipt of a scope that
 * owes a switch re-assert (#2045).
 *
 * `routedBy`: the pin the scope had when the reconcile was read. A scope moved since keeps no receipt of it:
 * what the reconcile seated is in the copy the scope left.
 */
export function markScopeProvisionedIn(
  store: ScopeStore,
  scopeId: string,
  versionId: string | null,
  retirementsFinished: boolean | undefined,
  boundShapes: string[] | undefined,
  audit: ScopeAdminEntry | null,
  contracts?: readonly string[] | null,
  entitlements?: readonly string[] | null,
  routedBy?: { ref: string | null } | null,
): boolean {
  const written = store.sql.exec(
    `UPDATE scopes SET provisioned_version_id = ?, retirements_finished_version_id = ?, bound_shapes = ?
     WHERE scope_id = ?${routedBy ? ' AND serving_ref IS ?' : ''}`,
    versionId, versionId !== null && retirementsFinished === true ? versionId : null, boundShapesColumn(versionId, boundShapes, contracts, entitlements), scopeId,
    ...(routedBy ? [routedBy.ref] : []),
  ).rowsWritten > 0;
  if (written) {
    touchedScope(store, scopeId);
    if (audit) store.admin(audit);
  }
  return written;
}

/** A switch call's intent (#2045) clears the scope's reconcile receipt, so the sweep reconciles it again. */
export function clearScopeReceiptIn(store: Pick<ScopeStore, 'sql' | 'touched'>, scopeId: string): void {
  const written = store.sql.exec(
    'UPDATE scopes SET provisioned_version_id = NULL, retirements_finished_version_id = NULL, bound_shapes = NULL WHERE scope_id = ?',
    scopeId,
  ).rowsWritten;
  if (written > 0) touchedScope(store, scopeId);
}

/**
 * A reaped fork's row removed (preview-and-snapshots.md §9), with what the directory holds of it
 * (`scopeDeleted`). #2555: with `onlyWhile`, only a scope still in that status. Answers whether it removed it.
 */
export function deleteScopeIn(store: ScopeStore, scopeId: string, onlyWhile: 'provisioning' | undefined, hostnames = false): boolean {
  if (onlyWhile) {
    const row = store.sql.exec('SELECT status FROM scopes WHERE scope_id = ?', scopeId).toArray()[0] as { status: string } | undefined;
    if (row?.status !== onlyWhile) return false;
  }
  // The tenth family: a tenant whose bindings are its object's releases them here, each with its claim.
  if (hostnames) deleteScopeHostnamesIn(store, scopeId);
  // The eleventh: its lifecycle rows, named before the scope's, through which each is routed to the tenant.
  if (store.lifecycle) forgetScopeLifecycleIn(store, scopeId);
  if (store.switches) forgetSwitchesIn(store, scopeId);
  if (store.storage) forgetScopeStorageIn(store, scopeId);
  if (store.peers) invalidatePeerBindingsIn(store, scopeId);
  forgetSignInHoldsIn(store.sql, scopeId);
  store.carry({ kind: 'scopeDeleted', scopeId, ...ownOf(store) });
  store.sql.exec('DELETE FROM scopes WHERE scope_id = ?', scopeId);
  // Named whether or not a row went: the directory's removal of what it holds of the scope rides it.
  touchedScope(store, scopeId);
  return true;
}

// -- step 3e: the units a cut-over tenant's object runs first -----------------

/**
 * One unit of the ninth family, as the directory hands it to a cut-over tenant's object. Whatever only
 * the directory holds was judged there first, in the same exclusive step, and is handed in.
 */
export type ScopeOp =
  // `audit` is ignored by an object that predates it, which answers `true` (`provisionScopeIn`).
  | { kind: 'provision'; scopeId: string; record: ScopeProvisionRecord; createdAt: string; servingRef: string | null; audit?: ScopeAdminEntry | null }
  | { kind: 'migrationState'; scopeId: string; schemaVersion: string; failure: { version: string; error: string } | null; at: string }
  | ({ kind: 'transition'; scopeId: string; from: string[]; to: ScopeStatus; action: string; at: string } & OwnedOnWire)
  // New, so an object from before refuses it rather than activate the scope without its version.
  | ({ kind: 'activateOn'; scopeId: string; on: ScopeActivation; at: string } & OwnedOnWire)
  // `judged` (#4401): sent where the object holds the bindings; one that predates it archives as before. `release`
  // (#5796) likewise where it holds the hostnames.
  | ({ kind: 'archiveFamily'; scopeId: string; from: string[]; action: string; at: string; judged?: JudgedBinding[]; release?: ScopeAdminEntry } & OwnedOnWire)
  // `judgeEnvironment` (D-83): this object holds the tenant's environments, so an expiry on a named
  // environment's preview is refused in this unit, answered as `environment:<name>`.
  | { kind: 'expiresAt'; scopeId: string; expiresAt: string | null; audit: ScopeAdminEntry | null; judgeEnvironment?: boolean }
  | { kind: 'signIn'; scopeId: string; signIn: ScopeSignIn | null; audit: ScopeAdminEntry | null }
  | { kind: 'plugin'; scopeId: string; plugin: string; before: ScopePlugin | null; after: ScopePlugin | null; audit: ScopeAdminEntry | null }
  | { kind: 'keepAlive'; scopeId: string; status: string; expectedExpiresAt: string | null; expiresAt: string | null; audit: ScopeAdminEntry | null }
  | {
      kind: 'move';
      scopeId: string;
      set: ScopeMoveSet;
      cond: ScopeMoveCondition;
      confirm: CopyConfirm | null;
      audit: ScopeAdminEntry | null;
      /** #4134: the recorded sign-in cleared with the move, only if it moves (`moveScopeIn`). */
      clearSignIn?: SignInClear;
    }
  // K-67 (#4133): a sign-in delivery's hold, judged beside the row it records on (`beginSignInIn` and the rest).
  // `flipUntil`: the end of the window after the tenant's last flip (`directory-tenant-sign-in.ts`), or null.
  | { kind: 'signInBegin'; scopeId: string; signIn: ScopeSignIn | null; versionId: string | null; unrecorded: boolean; audit: ScopeAdminEntry | null; flipUntil: string | null }
  | { kind: 'signInRecord'; scopeId: string; signIn: ScopeSignIn | null; heldAs: string | null; versionId: string | null; audit: ScopeAdminEntry | null; flipUntil: string | null }
  | { kind: 'signInTaint'; scopeId: string }
  | { kind: 'signInAbandon'; scopeId: string; hold: string }
  // The scope's delivery lock (`markSettingsIn`, `markMoveIn`), beside the holds and judged at this object's time.
  | { kind: 'settingsMark'; scopeId: string }
  | { kind: 'moveMark'; scopeId: string; moveId: string; flippedAt: string | null }
  | { kind: 'markRelease'; scopeId: string; mark: string }
  | { kind: 'fenceStores'; scopeId: string; archivedBy: string | null; tenantRefusal: WireFailure | null; audit: ScopeAdminEntry | null }
  // `unlessEnvironment` (D-83): a push's claim, refused in this unit for a named environment's preview.
  | { kind: 'claimReap'; scopeId: string; expiredBy: string | null; copiesPending: boolean; unlessEnvironment?: boolean }
  | { kind: 'claimErasure'; scopeId: string; fence: SubjectErasureFence; vertical: string | null }
  | { kind: 'bumpErasure'; scopeId: string }
  | { kind: 'provisioned'; scopeId: string; versionId: string | null; retirementsFinished: boolean | null; boundShapes: string[] | null; contracts?: string[] | null; entitlements?: string[] | null; routedBy?: { ref: string | null } | null; audit: ScopeAdminEntry | null }
  | { kind: 'clearReceipt'; scopeId: string }
  // `hostnames`: the tenant's bindings are its object's too (the tenth family), so the unit removes them.
  // `own`, here and on a transition: so are the other rows beside the scope's that it names (`ScopeStore`).
  | ({ kind: 'delete'; scopeId: string; onlyWhile: 'provisioning' | null; hostnames?: boolean } & OwnedOnWire);

/** What a scope unit answers across the hop: its value, or the refusal it threw before writing (#113's wire form). */
export type ScopeOpResult = { scope: { value: unknown } | { refused: WireFailure } };

/** Rebuild a refusal the object answered, with its code. */
export const scopeRefusalError = (refused: WireFailure): Error => fromWireFailure(refused);

/** Run one op in the caller's transaction. Every unit refuses before it writes, so a refusal commits nothing. */
export function runScopeOp(store: ScopeStore, tenantId: string, op: ScopeOp): ScopeOpResult {
  try {
    return { scope: { value: scopeOpValue(store, tenantId, op) } };
  } catch (err) {
    if (isSubstratError(err)) return { scope: { refused: toWireFailure(err) } };
    throw err;
  }
}

function scopeOpValue(store: ScopeStore, tenantId: string, op: ScopeOp): unknown {
  switch (op.kind) {
    case 'provision':
      return provisionScopeIn(store, tenantId, op.scopeId, op.record, op.createdAt, op.servingRef, op.audit);
    case 'migrationState':
      setMigrationStateIn(store, op.scopeId, op.schemaVersion, op.failure, op.at);
      return null;
    case 'transition':
      return transitionScopeIn({ ...store, ...ownedOf(op) }, tenantId, op.scopeId, op.from, op.to, op.action, op.at);
    case 'activateOn':
      return activateScopeOnIn({ ...store, ...ownedOf(op) }, tenantId, op.scopeId, op.on, op.at);
    case 'archiveFamily':
      return archiveScopeFamilyIn({ ...store, ...ownedOf(op) }, tenantId, op.scopeId, op.from, op.action, op.at, op.judged, op.release);
    case 'expiresAt': {
      const pinned = op.judgeEnvironment ? environmentPinnedNameIn(kernelSqlOf(store.sql), tenantId, op.scopeId, op.expiresAt) : null;
      if (pinned !== null) return `environment:${pinned}`;
      return setScopeExpiresAtIn(store, op.scopeId, op.expiresAt, op.audit);
    }
    case 'signIn':
      return setScopeSignInIn(store, tenantId, op.scopeId, op.signIn, op.audit);
    case 'plugin':
      return recordScopePluginIn(store, tenantId, op.scopeId, op.plugin, op.before, op.after, op.audit);
    case 'keepAlive':
      return keepAliveScopeIn(store, tenantId, op.scopeId, op.status, op.expectedExpiresAt, op.expiresAt, op.audit);
    case 'move':
      return moveScopeIn(store, tenantId, op.scopeId, op.set, op.cond, op.confirm, op.audit, op.clearSignIn);
    case 'signInBegin':
      return beginSignInIn(store, tenantId, op.scopeId, op.signIn, op.versionId, op.unrecorded, op.audit, op.flipUntil);
    case 'signInRecord':
      return recordSignInIn(store, tenantId, op.scopeId, op.signIn, op.heldAs, op.versionId, op.audit, op.flipUntil);
    case 'signInTaint':
      taintSignInHoldsIn(store.sql, tenantId, op.scopeId);
      return null;
    case 'signInAbandon':
      abandonSignInIn(store.sql, tenantId, op.scopeId, op.hold, Date.now());
      return null;
    case 'settingsMark':
      return markSettingsIn(store.sql, tenantId, op.scopeId, Date.now());
    case 'moveMark':
      return markMoveIn(store.sql, tenantId, op.scopeId, op.moveId, Date.now(), op.flippedAt);
    case 'markRelease':
      releaseMarkIn(store.sql, tenantId, op.scopeId, op.mark);
      return null;
    case 'fenceStores':
      return fenceScopeStoresIn(
        store, tenantId, op.scopeId, op.archivedBy ?? undefined, op.tenantRefusal ? fromWireFailure(op.tenantRefusal) : null, op.audit,
      );
    case 'claimReap': {
      if (op.unlessEnvironment) {
        const claimed = store.sql.exec('SELECT reap_claimed_at FROM scopes WHERE tenant_id = ? AND scope_id = ?', tenantId, op.scopeId)
          .toArray()[0] as { reap_claimed_at: string | null } | undefined;
        const env = claimed?.reap_claimed_at ? null : environmentPreviewOfScopeIn(kernelSqlOf(store.sql), tenantId, op.scopeId);
        if (env) return `environment:${env.name}`;
      }
      return claimScopeReapIn(store, tenantId, op.scopeId, op.expiredBy ?? undefined, op.copiesPending);
    }
    case 'claimErasure':
      return claimSubjectErasureIn(store, tenantId, op.scopeId, op.fence, op.vertical);
    case 'bumpErasure':
      return bumpErasureEpochIn(store, tenantId, op.scopeId);
    case 'provisioned':
      return markScopeProvisionedIn(store, op.scopeId, op.versionId, op.retirementsFinished ?? undefined, op.boundShapes ?? undefined, op.audit, op.contracts, op.entitlements, op.routedBy);
    case 'clearReceipt':
      clearScopeReceiptIn(store, op.scopeId);
      return null;
    case 'delete':
      return deleteScopeIn({ ...store, ...ownedOf(op) }, op.scopeId, op.onlyWhile ?? undefined, op.hostnames ?? false);
    default:
      throw new Error(`unknown scope op ${(op as { kind: string }).kind}`);
  }
}

/** The family's reads, as the directory asks a cut-over tenant's object. */
export type ScopeRead =
  | { kind: 'scope'; scopeId: string }
  | { kind: 'scopes'; filter: ScopeListFilter }
  | { kind: 'children'; parentScopeId: string; statuses: string[] }
  /** Asked only of a tenant whose lifecycle rows are cut over, and so its scopes too (#5537). */
  | { kind: 'revisions'; scopeIds: string[] };

/** `listScopes`'s filter, as the directory takes it. */
export type ScopeListFilter = Parameters<ControlPlaneDO['listScopes']>[0];

/** One page of scopes by the filter (the directory's `listScopes`), keyset-paged on the scope id. */
export function listScopesIn(sql: SqlStorage, filter: ScopeListFilter): ScopeRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.tenantId) {
    where.push('tenant_id = ?');
    params.push(filter.tenantId);
  }
  if (filter.status) {
    // An empty array means "no status is acceptable": match nothing, never the whole fleet.
    if (filter.status.length === 0) return [];
    // ONE bound JSON array, not a `?` per entry (#1776): a DO binds at most 100 parameters.
    where.push('status IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(filter.status));
  }
  if (filter.vertical) {
    where.push('vertical = ?');
    params.push(filter.vertical);
  }
  if (filter.parentScopeId) {
    where.push('parent_scope_id = ?');
    params.push(filter.parentScopeId);
  }
  const keyset = keysetTail(where, params, 'scope_id', filter);
  return sql.exec('SELECT * FROM scopes' + (where.length ? ` WHERE ${where.join(' AND ')}` : '') + keyset, ...params).toArray() as unknown as ScopeRow[];
}

/**
 * Fold keyset page params (contracts pagination.ts) into an in-progress WHERE build and return the
 * `ORDER BY … [LIMIT ?]` tail. The cursor is EXCLUSIVE (strictly after it ascending, strictly before it
 * descending), and an unset limit stays unbounded: internal callers mean "everything", and a silent cap
 * would let them mistake a page for the whole set. The directory's pager, here since both stores page
 * a tenant's scopes with it.
 */
export function keysetTail(
  where: string[],
  params: (string | number)[],
  key: string,
  page: ListPage | undefined,
  defaultOrder: 'asc' | 'desc' = 'asc',
): string {
  const order = (page?.order ?? defaultOrder) === 'desc' ? 'DESC' : 'ASC';
  if (page?.cursor) {
    where.push(order === 'DESC' ? `${key} < ?` : `${key} > ?`);
    params.push(page.cursor);
  }
  let tail = ` ORDER BY ${key} ${order}`;
  if (page?.limit !== undefined) {
    tail += ' LIMIT ?';
    params.push(assertRowLimit('limit', page.limit));
  }
  return tail;
}

/** The family's reads, answered from `sql`'s rows. */
export function runScopeRead(
  sql: SqlStorage,
  tenantId: string,
  q: ScopeRead,
): ScopeRow | ScopeRow[] | string[] | Record<string, string> | null {
  switch (q.kind) {
    case 'scope':
      // An absent scope is answered null: `undefined` is not a value every hop keeps.
      return readScopeRecordIn(sql, tenantId, q.scopeId) ?? null;
    case 'scopes':
      if (q.filter.tenantId !== tenantId) throw new Error(`a scope list of ${String(q.filter.tenantId)} is not ${tenantId}'s`);
      return listScopesIn(sql, q.filter);
    case 'children':
      return childScopeIdsIn(sql, tenantId, q.parentScopeId, q.statuses);
    case 'revisions':
      return scopeLifecycleRevisionsIn(sql, tenantId, q.scopeIds);
  }
}
