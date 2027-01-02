import type { StoreCallEnv } from '../src/store-calls.js';

/** The deployment the dispatch named, which the router asks whether a call's proof is live (B5). */
export const DEPLOYMENT = 'docs-serving';

type Dispatch = NonNullable<StoreCallEnv['DISPATCH']>;

/** What a router needs to reach `store`: a signer, and an app whose deployments (`docs-…`) confirm every proof. */
export const confirming = (store: Dispatch): Pick<StoreCallEnv, 'signCall' | 'DISPATCH'> => ({
  signCall: async (unsigned) => unsigned(),
  DISPATCH: { get: (name) => (name.startsWith('docs-') ? { fetch: async () => Response.json({ confirmed: true }) } : store.get(name)) },
});
