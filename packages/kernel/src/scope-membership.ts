import {
  MEMBERSHIP_ROLES_CHANGED,
  domainEvent,
  eventId,
  membershipRolesChangedPayload,
  principalId,
} from '@substrat-run/contracts';
import type { OutcomeEventStamp } from './email-intent.js';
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
    payload: membershipRolesChangedPayload.parse({ principal, door: write.door, granted, revoked, take: write.take }),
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

