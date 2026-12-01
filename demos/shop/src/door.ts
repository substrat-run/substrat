/**
 * The shop's own door options (#3524): the module `substrat.entry.door` names, which the generated
 * entry spreads into `workerDoor` beneath the options it writes.
 *
 * `me`: what the storefront and the back office read from `/api/me` beside who is signed in. `role`
 * is a navigation hint, read from the keys the person holds here (`heldPermissions`, a read for
 * presentation), never what decides access: every operation still checks. `customerId` is the
 * customer record checkout charges, when the person has one. Somebody not signed in gets the
 * door's 401, which both apps read as the anonymous visitor.
 *
 * Written against the `EntryDoor` the generated entry exports, so this file is compiled with the
 * entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { ScopeStub } from '@substrat-run/kernel';
import type { EntryDoor } from './worker.generated.js';
import { SHOP_PERM } from './module.js';

/** The chrome a person gets, from what they may do: the back office for staff, the portal for a buyer. */
async function roleHint(scope: ScopeStub): Promise<string> {
  const held = new Set<string>(await scope.heldPermissions?.() ?? []);
  if (held.has(SHOP_PERM.catalogManage)) return 'shop-admin';
  if (held.has(SHOP_PERM.stockManage)) return 'warehouse';
  if (held.has(SHOP_PERM.checkout)) return 'customer';
  return 'public';
}

export const DOOR: EntryDoor = {
  me: async (scope) => ({
    authenticated: true,
    via: 'oidc',
    role: await roleHint(scope),
    customerId: (await scope.invoke<{ id: string } | null>('shop/my-customer'))?.id ?? null,
  }),
};
