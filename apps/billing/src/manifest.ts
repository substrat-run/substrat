/**
 * The billing app's declarative surface — assembled, not written.
 *
 * `manifestOperations` reads the permission keys and emitted events off the operations,
 * `manifestEntities` the entities, `listsDeclaredBy` the paged read. What is left is what is a fact
 * about this deployment rather than about the model: its id, its version, its journal, the
 * permission descriptions, and the one connection landing.
 */
import { listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, permissionKey } from '@substrat-run/contracts';
import { billingEntities, billingOperations } from '../spec/model.js';

export const BILLING_PERM = {
  landCard: permissionKey.parse('billing:land-card'),
  read: permissionKey.parse('billing:read'),
} as const;

const surface = manifestOperations(billingOperations, {
  permissions: {
    // The connection's, and no person's: no role carries it. Not `holder: 'system'`, since a key
    // reserved to a system principal cannot be granted to a connection.
    'billing:land-card': "Land a team's card standing, as the payment connection that read it",
    'billing:read': "See every team's card on file: whether it has one, its brand, last four digits and expiry",
  },
});

export const billingManifest = moduleManifest.parse({
  id: '@substrat-run/billing',
  version: '0.1.0',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.1.0' },
  ...surface,
  ...manifestEntities(billingEntities, {}),
  lists: listsDeclaredBy(billingOperations, billingEntities),
  // #2316: each live Stripe connection of a tenant this app is installed in is granted
  // `billing:land-card` on the install and bound to `billing/land-card`. The Stripe connector lands
  // a team's card standing (`paymentCardChange`) through it, and only card standings: this app opens
  // no checkouts, so no payment record is ever landed here.
  connections: [{ provider: 'stripe', operation: 'billing/land-card', permission: BILLING_PERM.landCard }],
  entitlementKey: 'billing',
});
