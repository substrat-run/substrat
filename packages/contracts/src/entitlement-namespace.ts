/**
 * Whose entitlement key is whose (#2388). A key is one flat word, so its meaning must not depend
 * on which vertical declared it first: a vertical with bare slug `S` (a workspace prefix,
 * `<tenant>/S`, is not part of the key) declares exactly `S`, plus the keys the platform
 * publishes for engines. A tenant-provisioner manager sells plan features of the products it
 * creates, so it may also declare any other SKU that is not the bare slug of a different
 * registered vertical. A platform-granted key is never declarable, even by a vertical whose
 * slug happens to spell it.
 *
 * `otherVerticalSlugs` is the bare slug of every registered vertical; passing it marks the
 * declarer as a manager, leaving it out is a plain vertical.
 */

/**
 * The `entitlementKey` of each engine — the keys a vertical composing the engine may declare
 * beside its own. A list here because contracts cannot import the engines;
 * `test/entitlement-namespace.test.ts` reads every `engines/*` manifest, so a tenth engine reds
 * it until it is listed.
 */
export const ENGINE_ENTITLEMENT_KEYS: readonly string[] = [
  'workorder',
  'invoicing',
  'protocol',
  'booking',
  'absence',
  'invites',
  'metering',
  'notifications',
  'assistant',
];

/**
 * A team's card on file (D-88, #3186): the one fact the platform's billing app tells the control plane,
 * whose change gate is its only reader. Platform-granted, so no app can declare it.
 */
export const PAYMENT_METHOD_ENTITLEMENT = 'payment-method';

/**
 * Staff's mark that the platform does not bill a team (D-88 amendment, proposed; `payer-standing.ts`).
 * Platform-granted: no app declares it, no install grants it, a tenant credential neither grants nor
 * revokes it, and the billing app's `set-payment-standing` writes only `payment-method`. Its grant's
 * `plan` carries the reason, `grantedBy` who set it and `expiresAt` its end; staff set and end it at one
 * route, `PUT|DELETE /tenants/:tenantId/billing/not-billable`, and the generic entitlement routes refuse it.
 */
export const NOT_BILLABLE_ENTITLEMENT = 'not-billable';

/**
 * How many platform addresses a team's archived apps may keep, above the platform's own number
 * (`KEPT_ADDRESS_LIMIT` in the kernel, #5796): the grant's `quota`. Platform-granted, so a team cannot
 * raise its own. A grant that has expired, has no quota or names fewer than the platform's number changes nothing.
 */
export const KEPT_ADDRESSES_ENTITLEMENT = 'kept-addresses';

/**
 * Keys only staff or the platform grant: the dashboard's own SKU, the builder studio's, the hosted
 * review runner's, a team's card on file, staff's mark that a team is not billed, and how many addresses it keeps.
 */
export const PLATFORM_ENTITLEMENT_KEYS: readonly string[] = ['dashboard', 'builder', 'review', PAYMENT_METHOD_ENTITLEMENT, NOT_BILLABLE_ENTITLEMENT, KEPT_ADDRESSES_ENTITLEMENT];

/** The key-legal tail of a possibly workspace-prefixed registry slug (`<tenant>/name` → `name`). */
export const bareSlug = (slug: string): string => slug.split('/').pop() || slug;

/** Whether the vertical `slug` may declare `key`, and so whether an install may grant it from that declaration. */
export function declarableEntitlementKey(slug: string, key: string, otherVerticalSlugs?: readonly string[]): boolean {
  if (PLATFORM_ENTITLEMENT_KEYS.includes(key)) return false;
  if (key === bareSlug(slug) || ENGINE_ENTITLEMENT_KEYS.includes(key)) return true;
  return otherVerticalSlugs !== undefined && !otherVerticalSlugs.includes(key);
}

/** The keys of a registry row's declaration that an install or a grant may act on. */
export function grantableEntitlements(slug: string, declared: readonly string[], otherVerticalSlugs?: readonly string[]): string[] {
  return declared.filter((key) => declarableEntitlementKey(slug, key, otherVerticalSlugs));
}

/**
 * The key spelled by `slug`'s own name while it means that app alone, else `undefined` (D-94). An app
 * is named by whoever makes it, so a name an engine or another app already goes by is theirs, and so
 * is their key. `others` is the slug of every app to tell it from; `slug` itself may be among them.
 */
export function ownNameEntitlement(slug: string, others: readonly string[]): string | undefined {
  const name = bareSlug(slug);
  if (!declarableEntitlementKey(slug, name) || ENGINE_ENTITLEMENT_KEYS.includes(name)) return undefined;
  return others.some((other) => other !== slug && bareSlug(other) === name) ? undefined : name;
}

/**
 * The refusal for a push declaring a key its vertical may not, or `undefined`. A fixed sentence:
 * it echoes the key the pusher wrote and names the pusher's own vertical, nothing else.
 */
export function entitlementNamespaceRefusal(
  slug: string,
  keys: readonly string[],
  otherVerticalSlugs?: readonly string[],
): string | undefined {
  const key = keys.find((k) => !declarableEntitlementKey(slug, k, otherVerticalSlugs));
  if (key === undefined) return undefined;
  return (
    `entitlement '${key}' is not declarable by '${bareSlug(slug)}': an app declares its own key ` +
    `'${bareSlug(slug)}' and the published modules' keys, a tenant-provisioner also any SKU that is not another app's slug, ` +
    `and a platform-granted key is never declared`
  );
}
