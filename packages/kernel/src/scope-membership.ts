import {
  MEMBERSHIP_ROLES_CHANGED,
  domainEvent,
  eventId,
  membershipRolesChangedPayload,
  principalId,
} from '@substrat-run/contracts';
import type { Coverage, PermissionKey, PrincipalId, RoleDefinition } from '@substrat-run/contracts';
import { reservedKeyOffences } from '@substrat-run/contracts';
import type { OutcomeEventStamp } from './email-intent.js';
import { applyScopeRoleChange, revokeScopeRoles, scopeRoleHolders, type Atomically, type RoleBound } from './scope-role-admin.js';
import { KERNEL_ACTOR, kernelOutboxInsertSql } from './kernel-outbox.js';
import type { SwitchSql } from './system-switch.js';

/**
 * K-82: the storage a scope keeps when it effects membership itself — a scope whose roles are
 * its own. Two tables, each part of the scope's own storage, so a restore, a rewind or a copy
 * carries them with the roles they describe.
 *
 * **The removal fence**, one row per person: the position of the latest removal of a role from
 * them in this scope. A position is the id of the scope event that removal recorded, minted by
 * the scope's own event-id mint, which is floored at its highest id across restarts of the object
 * and steps of its clock. So it only grows, and a comparison of two positions is a comparison of
 * order, never of time (K-82: "Removal wins by position, never by time"). An add is refused when
 * the fence stands at a later position than the add's own request event.
 *
 * Every door that takes a scope role at such a scope raises it, in the same task as the write, a
 * removal that took nothing included. Never lowered: a later removal moves it forward, an earlier
 * one, or a retry of the same, changes nothing.
 *
 * **The scope's admin log** (K-82 Q2): the trail of each membership write, kept beside the role in
 * the same task, with the same `actor`, `onBehalfOf` and `causedBy` a directory row carries, and
 * the position of the membership event the write recorded.
 *
 * Nothing in this module decides who may write; the unit that calls it does, in its own task.
 */
export const SCOPE_MEMBERSHIP_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_scope_membership_fences (
    principal TEXT PRIMARY KEY,
    -- The id of the scope event the latest removal recorded: a position, never a time (K-82).
    position  TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS _substrat_scope_admin_log (
    id           TEXT PRIMARY KEY,
    actor        TEXT NOT NULL,
    action       TEXT NOT NULL,
    principal    TEXT NOT NULL,
    role_key     TEXT,
    before       TEXT,
    after        TEXT,
    -- The event that caused the write, when one did (K-22 section 4.2).
    caused_by    TEXT,
    -- The person the write was made for (JSON OnBehalfOf), as on a directory row (#977).
    on_behalf_of TEXT,
    -- The id of the membership event this write recorded in the scope's outbox.
    position     TEXT NOT NULL,
    at           TEXT NOT NULL
  );
`;

/** The two tables' names, as the DDL above spells them. */
export const SCOPE_MEMBERSHIP_FENCES_TABLE = '_substrat_scope_membership_fences';
export const SCOPE_ADMIN_LOG_TABLE = '_substrat_scope_admin_log';

/** Raise `principal`'s fence to `position`, never lower it. Run inside the unit that removes. */
export function raiseScopeMembershipFence(sql: SwitchSql, principal: string, position: string): void {
  sql.run(
    `INSERT INTO _substrat_scope_membership_fences (principal, position) VALUES (?, ?)
     ON CONFLICT (principal) DO UPDATE SET position = MAX(position, excluded.position)`,
    principal,
    position,
  );
}

/** `principal`'s fence: the position of their latest removal here, or null if never removed. */
export function scopeMembershipFence(sql: SwitchSql, principal: string): string | null {
  const row = sql.all(`SELECT position FROM _substrat_scope_membership_fences WHERE principal = ?`, principal)[0];
  return row ? String(row.position) : null;
}

/**
 * Does the fence refuse an add requested at `requested`? Only when a removal stands at a LATER
 * position. Two event ids are never equal, so there is no tie to break, and an add requested
 * after the latest removal lands at once (K-82 Q1: no skew at scope level).
 */
export function fencedOut(fence: string | null, requested: string): boolean {
  return fence !== null && fence > requested;
}

/** One row of the scope's admin log, as the unit that wrote the role records it. */
export interface ScopeAdminRow {
  id: string;
  actor: string;
  action: string;
  principal: string;
  roleKey?: string | null;
  before?: unknown;
  after?: unknown;
  causedBy?: string | null;
  onBehalfOf?: unknown;
  /** The id of the membership event the write recorded. */
  position: string;
  at: string;
}

/** Record one membership write in the scope's admin log, inside the unit that made it. */
export function recordScopeAdmin(sql: SwitchSql, row: ScopeAdminRow): void {
  const json = (v: unknown): string | null => (v === undefined || v === null ? null : JSON.stringify(v));
  sql.run(
    `INSERT INTO _substrat_scope_admin_log
       (id, actor, action, principal, role_key, before, after, caused_by, on_behalf_of, position, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.id,
    row.actor,
    row.action,
    row.principal,
    row.roleKey ?? null,
    json(row.before),
    json(row.after),
    row.causedBy ?? null,
    json(row.onBehalfOf),
    row.position,
    row.at,
  );
}

/** Who wrote a person's scope roles, and through which door (K-82 Q2: the trail a directory row carries). */
export interface ScopeRoleWriter {
  /** The door, by the host's name for it: `assignScopeRoleBounded`, `unassignRole`, … */
  door: string;
  /** Who made the write: a platform actor id, or the person whose door it was. */
  actor: string;
  /** The person whose authority bounded it, when that is not `actor` (#977). */
  onBehalfOf?: unknown;
  /** The event that caused it, when one did. */
  causedBy?: string | null;
}

/**
 * One write of a person's scope roles at a scope whose roles are its own (K-82), as the door that
 * made it describes it to `recordScopeMembership`.
 */
export interface ScopeMembershipWrite extends ScopeRoleWriter {
  principal: string;
  /** The role keys the write gave. */
  granted: readonly string[];
  /** The role keys the write took: only those the person held, so a no-op take names none. */
  revoked: readonly string[];
  /** A take raises the person's fence, whether or not it took anything. */
  take: boolean;
}

/**
 * A scope-level role tuple, `(principal:<id>, role:<key>, scope:<id>)`, read apart, or null for any
 * other tuple: a grant, a system principal's role, a role at another node.
 */
export function scopeRoleTupleOf(
  subject: string,
  relation: string,
  object: string,
): { principal: string; roleKey: string; scopeId: string } | null {
  if (!subject.startsWith('principal:') || !relation.startsWith('role:') || !object.startsWith('scope:')) return null;
  return { principal: subject.slice('principal:'.length), roleKey: relation.slice('role:'.length), scopeId: object.slice('scope:'.length) };
}

/**
 * K-82: the record a door writes, in its own task, beside a write of a person's scope roles at a
 * scope whose roles are its own. Three things, and the caller's unit is what makes them one:
 *
 * - a `membership.roles-changed` event on the person's `membership` entity, its id minted by the
 *   scope's own floored mint (`stamp.mintEventId`), which is the person's new POSITION;
 * - on a take, the person's removal fence raised to that position, a take that took nothing
 *   included, so an add requested before it is refused wherever it is still on its way;
 * - one admin row per role given or taken (K-82 Q2), carrying the door's actor, `onBehalfOf` and
 *   `causedBy`. A write that moved nothing writes no row (K-21), but still writes its event.
 *
 * Returns the position. The caller has already written the roles, or writes them in the same
 * unit; nothing here decides whether the write was allowed.
 */
export function recordScopeMembership(sql: SwitchSql, stamp: OutcomeEventStamp, write: ScopeMembershipWrite): string {
  const principal = principalId.parse(write.principal);
  const granted = [...new Set(write.granted)].sort();
  const revoked = [...new Set(write.revoked)].sort();
  const event = domainEvent.parse({
    id: eventId.parse(stamp.mintEventId(Date.parse(stamp.now))),
    type: MEMBERSHIP_ROLES_CHANGED,
    schemaVersion: 1,
    occurredAt: stamp.now,
    tenantId: stamp.tenantId,
    scopeId: stamp.scopeId,
    actor: KERNEL_ACTOR,
    entity: { entityType: 'membership', entityId: principal },
    piiClass: 'none',
    payload: membershipRolesChangedPayload.parse({
      principal,
      door: write.door,
      granted,
      revoked,
      take: write.take,
      ...(write.causedBy ? { causedBy: write.causedBy } : {}),
    }),
  });
  const insert = kernelOutboxInsertSql(event, stamp.version);
  sql.run(insert.sql, ...insert.params);
  const position = event.id;
  if (write.take) raiseScopeMembershipFence(sql, principal, position);
  const rows: [action: string, roleKey: string][] = [
    ...granted.map((k): [string, string] => ['role.granted', k]),
    ...revoked.map((k): [string, string] => ['role.revoked', k]),
  ];
  for (const [action, roleKey] of rows) {
    recordScopeAdmin(sql, {
      id: `${position}:${action}:${roleKey}`,
      actor: write.actor,
      action,
      principal,
      roleKey,
      before: action === 'role.revoked' ? { roleKey } : null,
      after: action === 'role.granted' ? { roleKey } : null,
      causedBy: write.causedBy ?? null,
      onBehalfOf: write.onBehalfOf,
      position,
      at: stamp.now,
    });
  }
  return position;
}

/**
 * K-82: what a scope-level membership executor asks a scope whose roles are its own to effect, in
 * one task of that scope.
 */
export interface ScopeMembershipChange {
  op: 'add' | 'remove';
  principal: PrincipalId;
  /** An add's role. A removal names the role it was asked for, and takes every scope role held. */
  roleKey: string;
  /** Whose authority bounds it: the inviter, or the remover (K-21, at the scope node). */
  boundedBy: PrincipalId;
  /**
   * The request event's id. An add is refused when the person's fence stands later than it, and a
   * request already recorded is not effected again.
   */
  request: string;
  /** The executor's journal id, which the record names as the door. */
  door: string;
  /** The platform identity that executed it, for the admin row. */
  actor: string;
  /** The person whose authority bounded it (#977). */
  onBehalfOf?: unknown;
}

/** What one scope-level membership unit did. Every refusal wrote nothing. */
export type ScopeMembershipResult =
  | { applied: true; position: string }
  | { applied: false; fencedAt: string }
  | { applied: false; missing: PermissionKey[] }
  | { applied: false; unknownRole: string }
  | { applied: false; reserved: string }
  | { applied: false; notOwn: true };

/** The adapter's half of one unit: its handle, its mint, its bound and its transaction. */
export interface ScopeMembershipIo {
  sql: SwitchSql;
  stamp: OutcomeEventStamp;
  /** The bound of `change.boundedBy` at this scope, per role; null for a role the tenant does not define. */
  bound: RoleBound;
  /** Why a person's door may not confer `roleKey` here (#2430, #2993), or null. */
  refusal: (roleKey: string) => Promise<string | null>;
  atomically: Atomically;
}

/**
 * K-82: one scope-level add or removal, for an adapter to run as ONE task of the scope, so nothing
 * lands between its reads and its writes.
 *
 * - A request already recorded here (a retry whose first attempt committed and whose journal row
 *   did not) answers the position it recorded and writes nothing, so a retried removal raises the
 *   same fence it raised the first time.
 * - An add is refused when the role is not a person's to confer, when the person's fence stands
 *   at a later position than the request, or when the inviter's bound does not cover the role.
 *   A person already holding the role live is left as they are. Otherwise the role is given and
 *   recorded in one transaction.
 * - A removal is refused when the remover's bound does not cover the role it names, or any role it
 *   would take (`revokeScopeRoles`'s rule). Otherwise every scope role held is taken and the take
 *   recorded, raising the fence, in one transaction; a removal that found nothing held still does.
 */
export async function applyScopeMembershipIn(io: ScopeMembershipIo, change: ScopeMembershipChange): Promise<ScopeMembershipResult> {
  const { sql, stamp } = io;
  const recorded = recordedFor(sql, change.principal, change.request);
  if (recorded) return { applied: true, position: recorded };
  const write = { door: change.door, actor: change.actor, onBehalfOf: change.onBehalfOf, causedBy: change.request, principal: change.principal };
  if (change.op === 'add') {
    const reserved = await io.refusal(change.roleKey);
    if (reserved) return { applied: false, reserved };
    const fence = scopeMembershipFence(sql, change.principal);
    if (fencedOut(fence, change.request)) return { applied: false, fencedAt: fence! };
    const bound = await io.bound(change.roleKey);
    if (!bound) return { applied: false, unknownRole: change.roleKey };
    if (!bound.covered) return { applied: false, missing: [...bound.missing] };
    const held = scopeRoleHolders(sql, stamp.scopeId, stamp.now, change.principal).some((h) => h.roleKey === change.roleKey);
    const position = io.atomically(() => {
      if (!held) applyScopeRoleChange(sql, stamp.scopeId, change.principal, { revoke: [], grant: change.roleKey }, stamp.now);
      return recordScopeMembership(sql, stamp, { ...write, granted: held ? [] : [change.roleKey], revoked: [], take: false });
    });
    return { applied: true, position };
  }
  const named = await io.bound(change.roleKey);
  if (named && !named.covered) return { applied: false, missing: [...named.missing] };
  let position = '';
  const taken: { coverage: Coverage } = await revokeScopeRoles(sql, stamp.scopeId, change.principal, stamp.now, io.bound, io.atomically, (moved) => {
    position = recordScopeMembership(sql, stamp, { ...write, granted: [], revoked: moved.revoked, take: true });
  });
  if (!taken.coverage.covered) return { applied: false, missing: [...taken.coverage.missing] };
  return { applied: true, position };
}

/** The position this scope recorded for `request` on `principal`'s membership, or null. */
function recordedFor(sql: SwitchSql, principal: string, request: string): string | null {
  const row = sql.all(
    `SELECT id FROM _substrat_outbox
      WHERE entity_type = 'membership' AND entity_id = ? AND type = ? AND json_extract(payload, '$.causedBy') = ?
      ORDER BY id LIMIT 1`,
    principal,
    MEMBERSHIP_ROLES_CHANGED,
    request,
  )[0];
  return row ? String(row.id) : null;
}

/**
 * A person's membership at a scope whose roles are its own, as K-82's rollback copy carries it:
 * every scope role they hold there now, and their position, the id of the latest
 * `membership.roles-changed` recorded on them (`null` when none has been).
 */
export interface ScopeMembershipState {
  readonly roles: readonly string[];
  readonly position: string | null;
}

/**
 * `principal`'s roles at this scope's node and their position, read together, so the copy a delivery
 * sends is the state as of the position it names. Sorted role keys.
 */
export function scopeMembershipStateIn(sql: SwitchSql, scopeId: string, now: string, principal: PrincipalId): ScopeMembershipState {
  const roles = [...new Set(scopeRoleHolders(sql, scopeId, now, principal).map((h) => h.roleKey))].sort();
  const row = sql.all(
    `SELECT id FROM _substrat_outbox
      WHERE entity_type = 'membership' AND entity_id = ? AND type = ?
      ORDER BY id DESC LIMIT 1`,
    principal,
    MEMBERSHIP_ROLES_CHANGED,
  )[0];
  return { roles, position: row ? String(row.id) : null };
}

/**
 * K-82: the id of `principal`'s latest membership record at this scope when that record took their
 * roles (a removal here), or null: no record, or the latest one granted. Read in the unit that would
 * seat them (`HostAdmin.seatScopeRoleUnlessRemoved`), so a removal that committed first is seen and
 * one that commits after it comes after the seat. A record it cannot read counts as a take: the
 * caller then seats nothing, which a later run can still do once the record is understood.
 */
export function scopeMembershipTakenIn(sql: SwitchSql, principal: PrincipalId): string | null {
  const row = sql.all(
    `SELECT id, payload FROM _substrat_outbox
      WHERE entity_type = 'membership' AND entity_id = ? AND type = ?
      ORDER BY id DESC LIMIT 1`,
    principal,
    MEMBERSHIP_ROLES_CHANGED,
  )[0];
  if (!row) return null;
  let take = true;
  try {
    const parsed = membershipRolesChangedPayload.safeParse(JSON.parse(String(row.payload)));
    if (parsed.success) take = parsed.data.take;
  } catch {
    // An unreadable record stays a take.
  }
  return take ? String(row.id) : null;
}

/**
 * K-82: at a scope whose roles are its own, a person's roles there are the scope's alone, so a role
 * they hold at the TENANT node confers nothing in it: "a person with a link and no role in the scope
 * holds nothing in it". Without this, a tenant-level role projected into the scope would resolve
 * against the scope's own role of the same key and confer it. Every other tenant tuple (a grant, an
 * org membership, a system or connection grant) is kept. A reader's tenant-tuple answer, filtered.
 */
export function withoutTenantRoles<T extends readonly { subject: string; relation: string; object: string }[]>(rows: T): T {
  return rows.filter((t) => !isTenantRoleTuple(t)) as unknown as T;
}

/**
 * K-82, #1343 phase 2b: a host's role definitions, declared in its code, read in place of the stored
 * ones by a check inside a scope while `active()` answers true. A check at the tenant node, and every
 * directory unit, keeps reading the stored definitions. Only definitions move: which person holds a
 * role is still read where it was (the scope's own tuples at a scope whose roles are its own), so a
 * removal takes effect exactly as before, and no stored definition, however it was written or
 * changed, widens or narrows a role at such a scope.
 */
export interface DeclaredRoleSource {
  /** Read on every check, as `ownRoles` is: a switch can turn it off without a redeploy of the scope. */
  active(): boolean;
  role(key: string): RoleDefinition | undefined;
}

/**
 * Why a declared role set breaks the rule `defineRole` applies (#2430), or null: a person's role holds
 * no key `reserved` names, a system-held role holds only such keys, and no key is declared twice. These
 * definitions never pass a role door, so a host judges them against every module it reserves keys for.
 */
export function declaredRolesRefusal(roles: readonly RoleDefinition[], reserved: { has(key: string): boolean }): string | null {
  const offences = reservedKeyOffences({ roles, grants: [] }, reserved);
  if (offences.length > 0) return `declared roles: ${offences.map((o) => `${o.where} → ${o.key}`).join('; ')} (reserved keys, #2430)`;
  const keys = new Set<string>();
  for (const r of roles) {
    if (keys.has(r.key)) return `declared roles: '${r.key}' is declared twice`;
    keys.add(r.key);
  }
  return null;
}

/** A declared role set as a check reads it, refused at construction when `declaredRolesRefusal` says so. */
export function declaredRoleSource(
  roles: readonly RoleDefinition[],
  reserved: { has(key: string): boolean },
  active: () => boolean,
): DeclaredRoleSource {
  const refusal = declaredRolesRefusal(roles, reserved);
  if (refusal) throw new Error(refusal);
  const byKey = new Map(roles.map((r) => [r.key, r]));
  return { active, role: (key) => byKey.get(key) };
}

/** K-82: a person's role held at the tenant node, the tuple `withoutTenantRoles` leaves out. */
export function isTenantRoleTuple(t: { subject: string; relation: string; object: string }): boolean {
  return t.subject.startsWith('principal:') && t.relation.startsWith('role:') && t.object.startsWith('tenant:');
}
