import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';

/** A signing key for the router these suites run: it makes no call without one. Drawn per run. */
export const TEST_ROUTER_KEY = (await generateScopeStoreKeyPair()).privateKey;
