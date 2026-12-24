import { z } from 'zod';
import {
  auditOperationId,
  capabilityId,
  instant,
  moduleId,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  verticalSlug,
} from './ids.js';
import { entityRef, type EntityRef } from './events.js';
import { substratError, type ValidationIssue } from './errors.js';
import { OBJECT_ID, OBJECT_NAMESPACE, isKernelNamespace, objectRefString } from './object-ref.js';

// ============================================================================
// Authored surface — what humans and agents write (design doc §4.1).
// ============================================================================

// A node in the assignable tree: tenant root (scopeId null) or a scope.
export const node = z.object({
  tenantId,
  scopeId: scopeId.nullable(),
});
export type Node = z.infer<typeof node>;

export const roleKey = z.string().regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);

export const roleDefinition = z.object({
  key: roleKey,
  permissions: z.array(permissionKey).min(1),
  // Who declared this role. Both members mean "declared in CODE" — an engine's
  // manifest or a vertical's provisioning constants. There is deliberately no
  // value for "an operator created this against a live deployment": nothing can
  // create one yet (role writes are not on the control-plane HTTP surface), and
  // an enum member no code path can produce is the same promise-with-no-mechanism
  // this codebase keeps finding. It lands with whatever writes it.
  source: z.union([moduleId, z.literal('vertical')]),
  // Who may be given this role. Absent means a person, as every role before this field.
  // `system` is a role for a platform host's own principal (the assistant host's), and is the
  // ONLY place a key reserved to a system principal may appear in a role: `lint:permissions` and
  // `substrat push` refuse such a key in a `person` role, and a system role holding anything else.
  // Stored roles keep this field. Legacy rows without it retain the old runtime door behavior.
  // The field is the declaration the permission checkpoint renders, so a standing host
  // principal is a line a reviewer reads, not a grant made outside every artifact (K-55).
  holder: z.enum(['person', 'system']).optional(),
});
export type RoleDefinition = z.infer<typeof roleDefinition>;

/**
 * A role as the directory holds it — the definition plus the tenant it belongs
 * to (control-plane.md §4.5's roles surface). `RoleDefinition` is what a caller
 * AUTHORS, and a tenant is ambient at that point (`defineRole(actor, tenantId,
 * role)`); this is what a caller READS back, where the tenant is the answer to
 * "where does this role apply?" and has to travel with it.
 */
export const tenantRole = roleDefinition.extend({ tenantId });
export type TenantRole = z.infer<typeof tenantRole>;

export const roleAssignment = z.object({
  principalId,
  roleKey,
  node,
});
export type RoleAssignment = z.infer<typeof roleAssignment>;

// Narrow, direct, time-boxable; also the cross-tenant mechanism (§5.4).
// `entity` narrows the grant to one entity and its declared descendants —
// how portal customers see only their own facilities/orders inside a shared
// scope (design doc §4.1, K-12). Always audited.
/**
 * Who is being checked (#97).
 *
 * The model already had more than one kind of subject — a principal, and the
 * orgs it belongs to via membership. This makes the ENTRY subject polymorphic
 * too, so a connection can hold a grant without pretending to be a person.
 *
 * The alternative was to mint a principal per connection and let it flow
 * through unchanged, which is cheaper and wrong: every audit view would then
 * show a `principal:` subject for something that is not one, which is exactly
 * the confusion `PlatformActorId`'s separate brand exists to prevent.
 */
export const checkSubject = z.union([
  z.object({ kind: z.literal('principal'), id: principalId }),
  z.object({ kind: z.literal('connection'), id: z.string().min(1) }),
  // A MODULE acting on a timer (#383) — the scheduler's subject, the third caller
  // #97 named. Like a connection it is not a person and holds no memberships; its
  // authority is exactly the grants written against `system:<moduleId>` (§ the
  // checker skips membership expansion for any non-principal subject). It stamps
  // `{ system: <moduleId> }` on events, so scheduled work reads as the schedule, not
  // as a human who happened to sit down at 03:00.
  z.object({ kind: z.literal('system'), id: moduleId }),
  // WHOEVER HOLDS A CAPABILITY'S SECRET (#1672) — a link share. Resolved against the
  // capability's own directory row rather than against tuples: the row IS the grant
  // (one entity and its declared descendants, specific keys), no `capability:` tuple is
  // ever written, and the minter's own authority is re-checked on every use — so a
  // capability can never hold more than the principal who minted it holds right now.
  z.object({ kind: z.literal('capability'), id: capabilityId }),
  // ANOTHER VERTICAL of the same tenant (#1706), calling through the platform. Resolved by
  // the ordinary tuple path, like a connection or a schedule: its authority is exactly the
  // `vertical:<slug>` grants THIS vertical's manifest declares for it (`peers`), seated at
  // provisioning. `scope` names the calling INSTANCE — it is what the spine records beside
  // the slug — and takes no part in the tuple ref: every live instance of the caller holds
  // the same grants. No memberships (§ the checker expands membership for principals only).
  // `asks` (D-96, #3436): admitted only to ask who a person is, by the install it is serving a call
  // from. It holds the keys of the person contract this app offers for that one call, read from the
  // running offer rather than from tuples, and nothing else.
  z.object({ kind: z.literal('vertical'), id: verticalSlug, scope: scopeId, asks: z.literal('person').optional() }),
]);
export type CheckSubject = z.infer<typeof checkSubject>;

/**
 * The tuple-store ref for a subject: `principal:01J…` / `connection:01J…` /
 * `system:@scope/mod` / `capability:01J…` / `vertical:acme/board-room` — for a vertical the
 * SLUG only, never the calling instance (see `checkSubject`).
 */
export const subjectRef = (subject: CheckSubject): string => `${subject.kind}:${subject.id}`;

/**
 * A capability granted to a CONNECTION rather than a principal (#97).
 *
 * Narrow by construction: a connection is keyed (tenant, vertical, provider),
 * so granting it `protocol:record-signature` reaches only that tenant's scopes
 * running that vertical. The blast radius of a leaked provider token is one
 * permission on one vertical's data, and it is readable in a diff.
 */
export const connectionGrant = z
  .object({
    connectionId: z.string().min(1),
    permission: permissionKey,
    node,
    /**
     * #4857: the key on ONE entity of the scope rather than the whole scope — a connector that files
     * into one folder holds its key there and beneath it, by the walk a principal's narrowed grant
     * takes, and nowhere else. Needs a scope node: entity tuples are scope-local. A connection holds a
     * key in a scope on one target at a time, so a re-grant on another entity (or on none) moves it.
     * The entity's existence is NOT checked: the key is held on the reference as given, and reaches
     * whatever the scope's entity graph puts under it, now or later.
     */
    entity: entityRef.optional(),
    expiresAt: instant.optional(),
    grantedBy: platformActorId,
  })
  .refine((g) => !g.entity || g.node.scopeId !== null, {
    message: 'a connection grant on an entity names a scope: entity grants are scope-local',
    path: ['node', 'scopeId'],
  });
export type ConnectionGrant = z.infer<typeof connectionGrant>;

/**
 * Take one key back from a connection on ONE scope (#2732) — `grantToConnection`'s inverse where
 * the connection itself stays live: a scope unbinding its own connection gives up the landing key
 * there and nowhere else. Scope-level only; a tenant-wide grant ends with the connection.
 */
export const connectionRevoke = z.object({
  connectionId: z.string().min(1),
  permission: permissionKey,
  node: z.object({ tenantId, scopeId }),
  /** The tenant principal whose in-scope act asked for it (§3.5.1), recorded on the admin row. */
  revokedBy: z.string().min(1).max(200).optional(),
});
export type ConnectionRevoke = z.infer<typeof connectionRevoke>;

/**
 * A connection grant as the DIRECTORY records it (#592) — the durable, readable half
 * of `grantToConnection`, written alongside the enforcement tuple. The tuple lives
 * where it is checked (the scope's own store); this row is what the platform gathers
 * FROM, so a scope provisioned after the grant receives the same grants as one
 * provisioned before it, and so "what may this connection invoke" is answerable
 * without walking every scope DO (connections.md §6.2.4). Tombstoned (never deleted)
 * by `revokeConnection`'s cascade — a revoked row is evidence, not roster.
 */
export const connectionGrantRecord = z.object({
  connectionId: z.string().min(1),
  tenantId,
  /** The connection's vertical, denormalized at grant time — the gather's filter key. */
  vertical: z.string().min(1),
  permission: permissionKey,
  /** Null = tenant-wide: materialized per scope at provision/reconcile (a CP-less
   *  scope cannot read tenant tuples, so per-scope delivery is the only shape). */
  scopeId: scopeId.nullable(),
  /** #4857: the one entity of `scopeId` the key is held on; absent, the whole scope (or tenant). */
  entity: entityRef.optional(),
  expiresAt: instant.nullable(),
  grantedBy: platformActorId,
  grantedAt: instant,
  revokedAt: instant.nullable(),
});
export type ConnectionGrantRecord = z.infer<typeof connectionGrantRecord>;

/**
 * A connection grant as it travels INTO a deployment (#592) — delivered with
 * provision/reconcile exactly as entitlements (#310) and identity links (#406) are,
 * and projected as the scope-local `connection:<id>` tuple the permission checker
 * reads. Already materialized to ONE scope, so it carries no node; the platform is
 * the authoritative source (it gathers from the directory, never the caller's body),
 * and only LIVE grants of LIVE connections are ever delivered — a revoked
 * connection's grants are simply absent from the next delivery.
 */
export const projectedConnectionGrant = z.object({
  connectionId: z.string().min(1),
  permission: permissionKey,
  /**
   * #4857: held on this one entity of the scope, not the scope. A deployment built before it would
   * drop the field and seat the key scope-wide, so the platform never hands it one in the
   * `connectionGrants` a provision carries: narrowed grants travel apart (`connectionEntityGrants`),
   * where such a deployment seats nothing.
   */
  entity: entityRef.optional(),
  expiresAt: instant.optional(),
});
export type ProjectedConnectionGrant = z.infer<typeof projectedConnectionGrant>;

export const capabilityGrant = z.object({
  principalId,
  permission: permissionKey,
  node,
  entity: entityRef.optional(),
  expiresAt: instant.optional(),
  grantedBy: principalId,
});
export type CapabilityGrant = z.infer<typeof capabilityGrant>;

/**
 * One per-entity grant taken back by the platform (#4586): `HostAdmin.revokeEntityGrant`, the
 * inverse of a `capabilityGrant` narrowed to an entity. Always a scope node and always an entity:
 * it is `ctx.revoke`'s write, made by staff from outside the scope, and nothing wider. Strict, so
 * a stray field (an `expiresAt`, a `grantedBy`) is refused rather than read as meaning something.
 */
export const entityGrantRevoke = z.strictObject({
  principalId,
  permission: permissionKey,
  node: z.strictObject({ tenantId, scopeId }),
  entity: entityRef,
});
export type EntityGrantRevoke = z.infer<typeof entityGrantRevoke>;

/**
 * The same revoke as it crosses to the deployment that serves the scope (#4586): on the shared
 * control plane an app's scope is a placeholder, so the tuple is tombstoned where the app runs,
 * over `/internal/entity-grants/revoke`. The control plane made the K-3 check and writes the
 * admin rows; this names the platform actor for the scope's own record of who took it.
 */
export const entityGrantRevokeRequest = z.strictObject({
  tenantId,
  scopeId,
  principalId,
  permission: permissionKey,
  entity: entityRef,
  actor: platformActorId,
});
export type EntityGrantRevokeRequest = z.infer<typeof entityGrantRevokeRequest>;

/**
 * Its answer: whether a live grant was tombstoned. An answer, never a 404, because a 404 is how a
 * deployment built before the route says it does not have it.
 */
export const entityGrantRevokeAnswer = z.strictObject({ changed: z.boolean() });
export type EntityGrantRevokeAnswer = z.infer<typeof entityGrantRevokeAnswer>;

/**
 * A capability granted to a MODULE's system principal rather than a person (#383) —
 * the scheduler analogue of `connectionGrant`.
 *
 * Narrow by construction: it reaches only scopes of the module it names, and only
 * the one permission. It is projected from the module's declared `schedules`
 * (`scheduleSpec.permissions`) at scope provisioning, so what a schedule may do is
 * readable in the permission diff (code). Turning a scope's schedules OFF is not a
 * revoke of one of these but the schedule kill switch, `systemSwitch` below (#1666):
 * a per-permission revoke would leave the gate open and fail the schedule's own
 * `ctx.check` on every pass, and a re-grant must not be able to turn it back on.
 */
export const systemGrant = z.object({
  moduleId,
  permission: permissionKey,
  node,
  expiresAt: instant.optional(),
  grantedBy: platformActorId,
});
export type SystemGrant = z.infer<typeof systemGrant>;

/**
 * The schedule kill switch (#1666) — one module's scheduled work on ONE scope, turned
 * off by `HostAdmin.revokeFromSystem` and back on by `restoreToSystem`.
 *
 * **Module-wide, never per permission.** A grant is per permission and schedules share
 * permissions, so "one schedule" is not expressible as a grant revoke without switching
 * off its siblings too. And a per-permission revoke is worse than none: the gate would
 * stay open on the module's other live grant, and the schedule's own `ctx.check` would
 * then fail it on every pass — noise in place of silence.
 *
 * `reason` is required and lands in the admin log beside the actor, because "who turned
 * a tenant's schedules off, and why" is the question the log exists to answer — a
 * switch pulled in an incident has no other record of what the incident was.
 *
 * The scope is required: the switch is per scope. A tenant-wide form would be a
 * different decision about blast radius, and it is not this one.
 */
export const systemSwitch = z.object({
  moduleId,
  node: z.object({ tenantId, scopeId }),
  reason: z.string().trim().min(1).max(500),
});
export type SystemSwitch = z.infer<typeof systemSwitch>;

/**
 * What the far end of the switch did in the scope's own storage (#1666) — the wire
 * shape `/internal/system-switch` answers with, and what a local host computes itself.
 *
 * `held: false` means the scope holds no `system:<module>` grant and no switch marker
 * for that module at all — a typo'd module id, or a module this scope never ran. Nothing
 * was written. It is an answer, not an error, so that a deployment which predates the
 * route (and answers 404) can never be mistaken for one that simply held nothing.
 */
export const systemSwitchOutcome = z.object({
  held: z.boolean(),
  /** False on a repeat — the switch was already in that position (idempotent). */
  changed: z.boolean(),
  /** The grants this call tombstoned (off) or restored (on), by permission key. */
  permissions: z.array(permissionKey),
  /**
   * #1823: the answering code's evaluator denies the module on a switched-off scope whatever
   * grants it holds, tenant-level ones included. A deployment built before #1823 omits it, and
   * the platform refuses an OFF of a module it found tenant-held without it: `held: true`
   * alone says the marker landed, not that anything reads it for a tenant-level grant.
   */
  deniesTenantGrants: z.literal(true).optional(),
  /**
   * #2045: the scope had already applied a NEWER switch call on this subject, so this move wrote
   * nothing (the switch fence). A deployment built before the fence omits it and applies every move.
   */
  superseded: z.literal(true).optional(),
  /**
   * #2045: the answering code honoured the move's fence. A deployment built before the fence omits
   * it, and the platform refuses a fenced move whose answer lacks it.
   */
  fenced: z.literal(true).optional(),
});
export type SystemSwitchOutcome = z.infer<typeof systemSwitchOutcome>;

/**
 * One recorded-off subject a deployment switched off INSIDE the unit that re-created the
 * scope's grants (#1742): the seat of a provision or reconcile, or the replay of a restore.
 * The wire shape those routes answer with when the platform sent `switchedOff` (or, #2029,
 * `switchedOffPeers`), so the platform can audit a move its own re-assert, arriving after it,
 * will find already made. A module's entry names `moduleId`; a peer's names `vertical`.
 */
export const switchedOffInUnit = z.union([
  systemSwitchOutcome.extend({ moduleId }),
  systemSwitchOutcome.omit({ deniesTenantGrants: true }).extend({ vertical: verticalSlug }),
]);
export type SwitchedOffInUnit = z.infer<typeof switchedOffInUnit>;

/**
 * What `revokeFromSystem` / `restoreToSystem` answer (#1666) — the position the switch is now
 * in. `operationId` names this call's rows on the admin log (its intent, then its outcome),
 * so an operator can tie what the route answered to what the log recorded.
 */
export const systemSwitchResult = z.object({
  operationId: auditOperationId,
  moduleId,
  schedules: z.enum(['on', 'off']),
  changed: z.boolean(),
  permissions: z.array(permissionKey),
  /**
   * #2089: present only when the switch moved but its outcome row could not be written to the
   * admin log, as an audited change's `AuditedAnswer.auditWarning`. Still a success: the switch
   * is where this answer says, and the scheduled settle closes the intent as `unknown`.
   */
  auditWarning: z.string().optional(),
});
export type SystemSwitchResult = z.infer<typeof systemSwitchResult>;

/**
 * One module's schedule-switch position on a scope (#1674) — bare, with no audit join.
 * The wire shape of `/internal/system-grants`, the vertical's own honest answer: it holds
 * no admin log, so it cannot say who switched a module off or why, only where it stands —
 * the kernel's `systemScheduleState`, the SAME predicate the runner gates on.
 */
export const systemScheduleEntry = z.object({
  moduleId,
  schedules: z.enum(['on', 'off', 'ungranted']),
});
export type SystemScheduleEntry = z.infer<typeof systemScheduleEntry>;

/**
 * The per-scope status read (#1674) — `GET /tenants/:t/scopes/:s/system-grants`, one entry
 * per module the scope holds or has ever held system authority for. Adds the one thing a
 * hosted deployment cannot answer for itself: while off, who switched it off, when, and
 * why — the control plane's own admin log, joined by moduleId to the `intent` row of the
 * `revokeFromSystem` that put it there.
 */
export const systemGrantsStatusEntry = systemScheduleEntry.extend({
  switchedOff: z
    .object({
      actor: platformActorId,
      reason: z.string(),
      at: instant,
    })
    .nullable(),
  /**
   * The position the DIRECTORY records for this module on this scope (#1674), or null when
   * it has no record. `schedules` is what the scope itself says, and it is what the runner
   * gates on. When the two disagree, that is drift, and OFF wins from either side: a record
   * of `off` is put back by the next reconcile, and a record never turns a module on.
   */
  recorded: z.enum(['on', 'off']).nullable(),
});
export type SystemGrantsStatusEntry = z.infer<typeof systemGrantsStatusEntry>;

/**
 * One row of the directory's switch record (#1674) — the fleet read's entry
 * (`GET /system-switches`). Written by `revokeFromSystem` / `restoreToSystem` beside the
 * scope's own marker, and kept for the one thing the scope's storage cannot do for itself:
 * survive that storage being wiped. `operationId` is the switch call's (the admin-log pair
 * that moved it), `at` when it moved, and `vertical` the scope's binding as the directory
 * holds it now.
 */
export const systemSwitchRecord = z.object({
  tenantId,
  scopeId,
  moduleId,
  vertical: z.string().nullable(),
  position: z.enum(['on', 'off']),
  actor: platformActorId,
  reason: z.string(),
  operationId: auditOperationId,
  at: instant,
});
export type SystemSwitchRecord = z.infer<typeof systemSwitchRecord>;

// ============================================================================
// Evaluation representation — relationship tuples (design doc §4.2, plan D-23).
// Internal to the checker; verticals never author these. The fixed derivation
// algebra (role expansion, tree inheritance, declared entity parent edges,
// membership) lives in the evaluator, not in configurable rewrites.
// ============================================================================

// 'principal:<ulid>' | 'org:<ulid>' | 'tenant:<ulid>' | 'scope:<ulid>' |
// '<entityType>:<entityId>' — namespace:id
//
// The regex is deliberately loose on the id half: entity ids are vertical-owned and
// need not be ULIDs. The kernel-owned namespaces above ARE all branded ULIDs at their
// own boundary — `org:` became one in K-22, which is when this comment stopped being
// aspirational.
//
// The grammar lives in `object-ref.ts` (#1856), one spelling shared with the event
// envelope's `authorization.grant`. The namespace half admits upper case, for camelCase
// entity types. The walk compares tuple strings exactly, so `Scope:x` is not `scope:x`
// there. An entity ref is still refused at write time when its type IS a kernel namespace
// in any case (`RESERVED_NAMESPACES`, in `object-ref.ts`), and so is a model or manifest
// that declares one as an entity type (#1869): SQLite's LIKE ignores ASCII case, and spine
// SQL used it to find kernel rows until #1869 made those matches exact.
export { RESERVED_NAMESPACES, isKernelNamespace } from './object-ref.js';
export const objectRef = objectRefString.brand<'ObjectRef'>();
export type ObjectRef = z.infer<typeof objectRef>;

/**
 * The tuple object an entity ref is stored as, `<entityType>:<entityId>`, or a
 * `validation_failed` (`Substrat.validation_failed`) refusal when the walk could not read
 * it back (#1856). The write verbs that store an `EntityRef` in the permission graph call
 * it, so a bad ref fails where it is written rather than out of a later `ctx.check`.
 *
 * Each half is judged ON ITS OWN, which is stricter than parsing the joined string: that
 * splits at its FIRST colon, so `{ entityType: 'a:b', entityId: 'c' }` would read back as
 * `{ a, 'b:c' }`, a different entity. A colon in the id is fine; in the type it is refused.
 *
 * A type that is a kernel namespace in any case (`scope`, `Scope`, `SCOPE`, …) is refused
 * as well, for the reason given at `RESERVED_NAMESPACES`.
 *
 * `EntityRef` itself is deliberately NOT tightened: it types event payloads that are
 * already stored, and a consumer's parse of one must not start failing.
 */
/**
 * The entity a grant's object names, or `undefined` for a node object (`scope:<id>`, `tenant:<id>`)
 * — `entityObjectRef`'s inverse, split at the first colon, which that function guarantees is the one
 * between type and id. A connection grant narrowed to one entity (#4857) is stored as that text, in
 * its tuple and in its directory record, and read back with this.
 */
export function entityOfGrantObject(object: string | null | undefined): EntityRef | undefined {
  if (!object) return undefined;
  const at = object.indexOf(':');
  if (at <= 0) return undefined;
  const entityType = object.slice(0, at);
  if (isKernelNamespace(entityType)) return undefined;
  return { entityType, entityId: object.slice(at + 1) };
}

export function entityObjectRef(entity: EntityRef, verb: string): ObjectRef {
  const errors: ValidationIssue[] = [];
  if (typeof entity?.entityType !== 'string' || !OBJECT_NAMESPACE.test(entity.entityType)) {
    errors.push({
      path: 'entityType',
      message: 'letters, digits, _ and - only (no colon, no whitespace), at least one',
    });
  } else if (isKernelNamespace(entity.entityType)) {
    errors.push({
      path: 'entityType',
      message: `'${entity.entityType}' is a kernel namespace (in any case), not an entity type`,
    });
  }
  if (typeof entity?.entityId !== 'string' || !OBJECT_ID.test(entity.entityId)) {
    errors.push({ path: 'entityId', message: 'no whitespace, at least one character' });
  }
  if (errors.length > 0) {
    throw substratError(
      'validation_failed',
      `${verb}: malformed entity ref ${JSON.stringify(entity)} — the permission graph ` +
        'stores it as <entityType>:<entityId>, and cannot hold this one',
      { errors },
    );
  }
  // Both halves passed, so the joined string matches `objectRef` by construction.
  return `${entity.entityType}:${entity.entityId}` as ObjectRef;
}

/**
 * The spine event `ctx.relink` emits (#1864) — kernel-authored, like `capability.minted`,
 * so a move is ONE fact on the entity's timeline rather than an unlink and a link a reader
 * has to correlate. Entity: the child; actor, K-34 authorization and operation: the
 * operation that moved it. Fat: a consumer needs no tuple read to know where it went.
 */
export const ENTITY_RELINKED = 'entity.relinked';

export const entityRelinkedPayload = z.object({
  child: entityRef,
  from: entityRef,
  to: entityRef,
});
export type EntityRelinkedPayload = z.infer<typeof entityRelinkedPayload>;

/**
 * `ctx.link` brought back an edge a relink had tombstoned (#1864) — access that had stopped
 * resumes, so it is recorded like the move that stopped it. A first-time link emits nothing,
 * as it never has. Entity: the child.
 */
export const ENTITY_LINKED = 'entity.linked';

export const entityLinkedPayload = z.object({
  child: entityRef,
  parent: entityRef,
});
export type EntityLinkedPayload = z.infer<typeof entityLinkedPayload>;

/**
 * A declared entity-grant SHAPE (`ENTITY_GRANTS`) grew, and a person who already held it on an
 * entity was given the keys it gained (#2071). The kernel writes it at reconcile, one per
 * (person, entity) topped up, so the entity's own history says which keys arrived, for whom,
 * and when. The deploy whose declared shape did it is the outbox row's `version`. Entity: the
 * entity the shape is held on.
 *
 * A top-up never brings back a key that was revoked from the person on that entity: the
 * tombstone (K-21) is the record that someone took it back, and it is left as it is.
 */
export const ENTITY_GRANTS_TOPPED_UP = 'entity.grants-topped-up';

export const entityGrantsToppedUpPayload = z.object({
  entity: entityRef,
  principal: principalId,
  /** The keys the shape gained that this person now holds on the entity, sorted. */
  added: z.array(permissionKey).min(1),
});
export type EntityGrantsToppedUpPayload = z.infer<typeof entityGrantsToppedUpPayload>;

/**
 * A key a declared entity-grant SHAPE retired (#2082) was taken back from a person who held the
 * shape on an entity. The kernel writes it at reconcile, one per (person, entity), when the
 * reviewed registry of the version reached declares the key under the shape's `retired`. The
 * key's row is TOMBSTONED (K-21), never deleted, and the deploy that did it is the outbox
 * row's `version`. Entity: the entity the shape is held on.
 *
 * One tuple is one authority: a direct `ctx.grant` of the same key to the same person on the
 * same entity is the same row, so it goes too.
 */
export const ENTITY_GRANTS_RETIRED = 'entity.grants-retired';

export const entityGrantsRetiredPayload = z.object({
  entity: entityRef,
  principal: principalId,
  /** The retired keys this person no longer holds on the entity, sorted. */
  removed: z.array(permissionKey).min(1),
});
export type EntityGrantsRetiredPayload = z.infer<typeof entityGrantsRetiredPayload>;

/**
 * A person was BOUND to their own record (#1686): a `become` link carrying a bind action was
 * exchanged, the record's declared principal column now names them, and they were given the
 * record's declared shape on it — all in the exchange's one transaction. Entity: the record.
 * Actor: the capability, as on the exchange's `capability.exercised`.
 */
export const ENTITY_HOLDER_BOUND = 'entity.holder-bound';

export const entityHolderBoundPayload = z.object({
  entity: entityRef,
  principal: principalId,
  /** The link whose exchange bound them. */
  capabilityId,
  /** Who minted that link — whose bind permission on the record was checked at mint and here. */
  mintedBy: principalId,
  /** The shape's keys they now hold on the record, sorted. */
  granted: z.array(permissionKey),
});
export type EntityHolderBoundPayload = z.infer<typeof entityHolderBoundPayload>;

/**
 * A record's bound person was UNBOUND (#1686): its declared principal column was cleared and the
 * shape they held there through it — the marker and every key of the shape, current and retired —
 * was tombstoned (K-21). Entity: the record. Actor: whoever unbound it. An erasure that unbinds
 * writes no event: an event naming the erased subject would be a new copy of what is erased.
 */
export const ENTITY_HOLDER_UNBOUND = 'entity.holder-unbound';

export const entityHolderUnboundPayload = z.object({
  entity: entityRef,
  principal: principalId,
  /** The keys this person no longer holds on the record through the shape, sorted. */
  removed: z.array(permissionKey),
});
export type EntityHolderUnboundPayload = z.infer<typeof entityHolderUnboundPayload>;

/**
 * A person's scope roles were given or taken at a scope whose roles are its own (K-82). Recorded
 * by the kernel, in the same task as the write, by every door that gives or takes a scope role
 * there: the membership executor's add and removal, the bounded doors, and the platform's. Entity:
 * the person's `membership`, where `member.add-requested` and `member.remove-requested` are
 * emitted too. Actor: the kernel; who made the write is on the scope's admin row beside it.
 *
 * Its id is the person's POSITION in the scope's own event order: a take raises their removal
 * fence to it, and a copy of their roles into an old store carries it. A take that took nothing
 * is recorded too, with both lists empty, because it raises the fence all the same.
 */
export const MEMBERSHIP_ROLES_CHANGED = 'membership.roles-changed';

export const membershipRolesChangedPayload = z.object({
  principal: principalId,
  /** The door the write came through, as the host names it (`assignScopeRoleBounded`, …). */
  door: z.string().min(1),
  /** The role keys given, sorted. Empty for a take. */
  granted: z.array(z.string().min(1)),
  /** The role keys taken, sorted. Empty for a give, and for a take that found nothing held. */
  revoked: z.array(z.string().min(1)),
  /** Whether the write was a take, which raises the person's removal fence to this event's id. */
  take: z.boolean(),
  /**
   * The event that caused the write, when one did: a membership executor's request. A retry of
   * that delivery finds this record and changes nothing, so its fence stays the first one.
   */
  causedBy: z.string().min(1).optional(),
});
export type MembershipRolesChangedPayload = z.infer<typeof membershipRolesChangedPayload>;

/**
 * K-82's rollback copy, as `HostAdmin.copyScopeMembership` takes it: every scope role `principal`
 * holds in `scopeId` now, and the position of the scope event that last recorded them. The directory
 * sets the person's tenant-node roles to exactly these when the position is later than its own.
 */
export const membershipCopyInput = z.object({
  tenantId,
  scopeId,
  principal: principalId,
  /** Every scope role held there now. Empty when the scope took them all. */
  roles: z.array(z.string().min(1)),
  /** The id of the latest `membership.roles-changed` on the person, from the scope's floored mint. */
  position: z.string().min(1),
});
export type MembershipCopyInput = z.infer<typeof membershipCopyInput>;

/**
 * The marker a declared shape's grant leaves beside its keys (#2071):
 * `(principal:<id>, bootstrap, <entityType>:<id>)`. It says "this person was given the
 * declared shape on this entity", which no set of keys can say — someone ctx.granted one of
 * those keys holds a subset of the shape and is not a holder of it. The checker walks only
 * `granted:` and `role:` relations, so the marker grants nothing by itself. Tombstoning it
 * stops the top-ups for that person on that entity.
 */
export const ENTITY_SHAPE_MARKER_RELATION = 'bootstrap';

// 'member' | 'parent' | 'role:staff' | 'granted:workorder:read' …
export const relationName = z.string().regex(/^[a-z0-9_:-]+$/);

export const relationTuple = z.object({
  subject: objectRef,
  relation: relationName,
  object: objectRef,
});
export type RelationTuple = z.infer<typeof relationTuple>;

// ============================================================================
// Decisions — an allow ALWAYS carries its proof: the tuple chain that granted
// access. Powers explain(), "view as user" (§7.8), and the human-readable
// permission diff. An unexplained allow is unrepresentable.
// ============================================================================

export const decision = z.discriminatedUnion('allowed', [
  z.object({
    allowed: z.literal(true),
    proof: z.array(relationTuple).min(1),
  }),
  z.object({
    allowed: z.literal(false),
    checked: permissionKey,
    node,
    /**
     * K-85 (#4855): the check itself would have allowed, but a marked entity on or above the one
     * checked needs a second key the subject does not hold there. Names that key, so a refusal
     * says what is missing, and names the marked entity only when it is the checked one: a mark
     * above is on an entity the subject is fenced from, whose id would tell them it exists.
     * Absent on every other refusal.
     */
    requires: z.object({ permission: permissionKey, entity: entityRef.optional() }).optional(),
  }),
]);
export type Decision = z.infer<typeof decision>;

// ============================================================================
// Coverage — "does this subject already hold everything that role carries?"
// K-21 / membership.md §5.1: the bound that makes role assignment safe.
// ============================================================================

/**
 * The answer to §5.1's bound: may this subject confer this set of permissions?
 *
 * **Not a `Decision`, deliberately.** A `Decision` answers about ONE permission and
 * carries a proof, and this asks about a set — so an allow would need N proofs and a
 * refusal would have to pick one permission to name. What a caller actually needs on a
 * refusal is *which* permissions are missing, because that is the sentence a person can
 * act on: "you cannot assign `owner` — you do not hold `billing:manage`".
 *
 * `missing` is empty if and only if `covered`, and is ordered as the request was so an
 * error message reads predictably. That is a **discriminated union rather than a
 * sentence**, for the same reason `Decision` above is one: written as
 * `{ covered: boolean; missing: PermissionKey[] }`, a `covered: true` carrying names in
 * `missing` type-checks and parses, and the caller that reads `covered` and the caller
 * that reads `missing` get opposite answers about the same bound — a refusal that reads
 * as an allow. A producer must now commit to one side, and an empty `missing` beside a
 * `covered: false` is unrepresentable too.
 */
export const coverage = z.discriminatedUnion('covered', [
  z.object({ covered: z.literal(true), missing: z.tuple([]) }),
  z.object({ covered: z.literal(false), missing: z.array(permissionKey).min(1) }),
]);
export type Coverage = z.infer<typeof coverage>;

/**
 * The sentence a refused assignment bound answers with (#1931, #1150) — one wording for every
 * door that confers or takes a role: a vertical's own invite routes and the platform's member
 * routes.
 */
export const coverageRefusal = (missing: readonly string[], roleKey: string, act: string): string =>
  `you cannot ${act} '${roleKey}': you do not hold ${missing.join(', ')}`;

/**
 * The grant an allow resolved through (K-34), for stamping onto an emitted event's
 * `authorization`. Every allow proof ends with a `granted:<permission>` tuple, but a ROLE
 * expansion's has subject `role:<key>` while a capability grant's has a principal / org /
 * connection subject — only the latter names a grant. Returns that granting tuple's
 * `object` (the entity or node it targets), or `undefined` when the allow came via a role
 * (or, defensively, when no matching tuple is present).
 */
export function grantRefFromProof(
  permission: string,
  proof: readonly RelationTuple[],
): string | undefined {
  const rel = `granted:${permission}`;
  for (let i = proof.length - 1; i >= 0; i--) {
    const t = proof[i];
    if (t && t.relation === rel) return t.subject.startsWith('role:') ? undefined : t.object;
  }
  return undefined;
}

export const effectivePermissions = z.object({
  principalId,
  node,
  permissions: z.array(
    z.object({
      permission: permissionKey,
      proof: z.array(relationTuple).min(1),
    }),
  ),
});
export type EffectivePermissions = z.infer<typeof effectivePermissions>;
