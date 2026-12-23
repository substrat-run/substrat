import type { VerticalClient } from '../src/index.js';

/** The answers every preview asks of a fake deployment whose app has no service accounts (#4322). */
export const NO_SERVICE_ACCOUNTS: Pick<VerticalClient, 'serviceAccounts' | 'carryServiceAccounts'> = {
  serviceAccounts: async () => ({}),
  carryServiceAccounts: async () => ({ missing: [] }),
};
