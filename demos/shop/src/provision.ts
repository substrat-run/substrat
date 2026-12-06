/**
 * The shop's permission surface, as a build-time fact: the modules it registers, its roles and
 * the portal shape.
 *
 * Read by the permission checkpoint (`pnpm lint:permissions`), by `substrat push`, and by the
 * generated worker entry (`src/worker.generated.ts`), all through `package.json`
 * `substrat.permissions`. Kept out of `seed.ts` on purpose: that file imports `node:*` and the
 * SQLite adapter, which the entry runs nowhere near. The seed imports these from here.
 */
import { definePermissions, type EntityGrantShape, type EnvVarSpec, type PermissionKey, type RoleDefinition } from '@substrat-run/contracts';
import { invoicingModule, INVOICING_PERM as INV } from '@substrat-run/engine-invoicing';
import { shopModule, SHOP_PERM } from './module.js';
import { SHOP_PERMISSIONS } from './operations.js';

/**
 * The modules this vertical composes, in registration order. Exported because
 * `tools/permission-diff.mts` renders the permission checkpoint from this same
 * array — the emitter and the running host read the one object, so the artifact
 * cannot drift from what is actually registered.
 */
export const MODULES = [invoicingModule, shopModule];

const adminPerms = [
  SHOP_PERM.catalogManage, SHOP_PERM.stockManage, SHOP_PERM.discountManage,
  SHOP_PERM.customerManage, SHOP_PERM.orderRead, SHOP_PERM.orderFulfil,
  SHOP_PERM.browse, SHOP_PERM.checkout,
  INV.read, INV.export,
];

/**
 * This vertical's role table — identical in every tenant, which is why it is a
 * plain constant and why the permission snapshot can render it without naming a
 * tenant. Per-tenant customisation is a console concern (runtime), not a
 * build-time one. Exported for the same reason as MODULES.
 */
export const ROLES: RoleDefinition[] = [
  { key: 'shop-admin', permissions: adminPerms, source: 'vertical' },
  {
    key: 'warehouse',
    permissions: [SHOP_PERM.stockManage, SHOP_PERM.orderFulfil, SHOP_PERM.orderRead, SHOP_PERM.browse],
    source: 'vertical',
  },
  { key: 'shopper', permissions: [SHOP_PERM.browse, SHOP_PERM.checkout], source: 'vertical' },
  // Anonymous visitors: read the catalogue only. Not an auth bypass — a
  // principal holding a thin role, checked on the same code path as every other.
  { key: 'public', permissions: [SHOP_PERM.browse], source: 'vertical' },
];

/** What a portal customer receives, narrowed to their own customer record. */
export const portalPerms: PermissionKey[] = [SHOP_PERM.orderRead];

/**
 * Entity-narrowed grant SHAPES. The grants themselves are per-principal and
 * minted at runtime, so they can never be a build artifact; their shape can, and
 * it is what tells a reviewer which keys are reachable outside the role table.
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
 * key the array does not name, or the other way round. `invoicing:*` is in it because a
 * Shop scope declares it — `MODULES` registers the invoicing engine.
 */
export const permissions = definePermissions({
  modules: MODULES,
  roles: ROLES,
  entityGrants: ENTITY_GRANTS,
  keys: SHOP_PERMISSIONS,
});

/**
 * The shop's service accounts (#3524): `public`, the anonymous visitor. The door mints one at
 * provision and it holds the `public` role and no other, so someone who has not signed in browses
 * the catalogue and can do nothing else (`src/entry-routes.ts` acts as it). Not a credential: the
 * storefront's answer to "what may someone who has not signed in see", checked on the same path
 * as every other principal.
 */
export const SERVICE_ROLES = ['public'] as const;

/**
 * The shop's declared settings (#1206): what an install sets for itself under Settings → Environment.
 *
 * `SIGN_UP` is the switch on its open sign-up (`substrat.entry.signUp.setting`, #3378): `open` lets
 * anyone whose sign-in verified their address in as a shopper, `closed` stops new sign-ups (shoppers
 * who already signed up, the owner and people invited still sign in). Open by default, as every shop was before the switch existed.
 */
export const envSpec: EnvVarSpec[] = [
  {
    key: 'SIGN_UP',
    label: 'Open sign-up',
    description:
      "'open' lets anyone whose sign-in verified their email address in as a shopper, with a customer record of their own; 'closed' stops new sign-ups, and shoppers who already signed up, the owner and people invited still sign in.",
    placeholder: 'open',
    default: 'open',
    required: false,
    secret: false,
    group: 'Sign-up',
  },
];
