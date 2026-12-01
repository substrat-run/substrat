/**
 * Handlebar's permission surface, as a build-time fact: the modules it registers, its roles and
 * the portal shape.
 *
 * Read by the permission checkpoint (`pnpm lint:permissions`), by `substrat push`, and by the
 * generated worker entry (`src/worker.generated.ts`), all through `package.json`
 * `substrat.permissions`. Kept out of `seed.ts` on purpose: that file imports `node:*` and the
 * SQLite adapter, which the entry runs nowhere near. The seed imports these from here.
 */
import { definePermissions, type EntityGrantShape, type RoleDefinition } from '@substrat-run/contracts';
import { workorderModule, PERM as WO } from '@substrat-run/engine-workorder';
import { invoicingModule, INVOICING_PERM as INV } from '@substrat-run/engine-invoicing';
import { protocolModule, PROTOCOL_PERM as PROTO } from '@substrat-run/engine-protocol';
import { notificationsModule, NOTIFICATIONS_PERM as NOTIFY } from '@substrat-run/engine-notifications';
import { bikeShopModule, CS_PERM } from './module.js';
import { HANDLEBAR_PERMISSIONS } from './operations.js';

/**
 * The modules this vertical composes, in registration order. Exported because
 * `tools/permission-diff.mts` renders the permission checkpoint from this same
 * array — the emitter and the running host read the one object, so the artifact
 * cannot drift from what is actually registered.
 */
export const MODULES = [workorderModule, invoicingModule, protocolModule, notificationsModule, bikeShopModule];

// protocol:countersign is deliberately in NO role: the counter-signature is the
// CUSTOMER's act at pickup, granted entity-narrowed per customer via
// ENTITY_GRANTS — not even the verkstadschef can counter-sign on the customer's
// behalf. The permission snapshot renders it as held by no role, which is the
// design working, not a gap.
const adminPerms = [
  CS_PERM.customerManage, CS_PERM.bikeManage,
  WO.create, WO.read, WO.assign, WO.report, WO.complete, WO.close,
  INV.read, INV.export,
  PROTO.create, PROTO.fill, PROTO.sign, PROTO.read, PROTO.void,
  // The workshop lead manages their own notifications and reads what became of everyone's.
  NOTIFY.self, NOTIFY.read,
];

/**
 * This vertical's role table — identical in every tenant, which is why it is a
 * plain constant and why the permission snapshot can render it without naming a
 * tenant. Per-tenant customisation is a console concern (runtime), not a
 * build-time one. Exported for the same reason as MODULES.
 */
export const ROLES: RoleDefinition[] = [
  { key: 'workshop-admin', permissions: adminPerms, source: 'vertical' },
  // The mechanic fills the condition report; SIGNING stays with the workshop
  // lead — the fill/sign permission split (engine-protocol.md §4.6).
  { key: 'mechanic', permissions: [WO.read, WO.report, PROTO.read, PROTO.fill, NOTIFY.self], source: 'vertical' },
];

/**
 * What a portal customer receives, narrowed to their own customer record.
 * workorder:read lets them see their repairs; protocol:read + protocol:countersign
 * let them review and counter-sign the condition report at pickup — the grants
 * resolve along protocol → workorder → bike → customer.
 */
export const portalPerms = [WO.read, PROTO.read, PROTO.countersign];

/**
 * Entity-narrowed grant SHAPES. The grants themselves are per-principal and
 * minted at runtime, so they can never be a build artifact; their shape can, and
 * it is what tells a reviewer which keys are reachable outside the role table —
 * protocol:countersign above all.
 *
 * `customer` is a bootstrap shape (#2083): given whole with `grantEntityShape` to each person
 * linked to a customer record, and topped up for all of them when it grows. A customer record
 * names no principal and may have several people, so its holder is `'grantee'`: whoever holds a
 * key of it there. That stays true because `ctx.grant` cannot give these keys on a customer.
 */
export const ENTITY_GRANTS: EntityGrantShape[] = [
  { entityType: 'customer', permissions: portalPerms, bootstrap: true, holder: 'grantee' },
];

/**
 * The single typed source for this vertical's permission surface — what the permission
 * checkpoint and `substrat push` read (discovered via `package.json` `substrat.permissions`).
 * Derived from the same `MODULES`/`ROLES` the host registers, so it cannot drift from what runs.
 *
 * `keys` is the SAME array `operations.ts` hands `defineOperations` (#1208).
 *
 * It has to be written somewhere as literals — a manifest's keys are branded by the time
 * anything can read them back, so the union that turns a mistyped `permission:` into a
 * compile error cannot be derived from `MODULES`. Passing it here is what makes the
 * restatement checked: `definePermissions` throws at load if this vertical ever declares a
 * key the array does not name, or the other way round. Engine keys are in it because they
 * are keys a Handlebar scope declares — `MODULES` registers all three engines.
 */
export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: ENTITY_GRANTS,
  keys: HANDLEBAR_PERMISSIONS,
});
