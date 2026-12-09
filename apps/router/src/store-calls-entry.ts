import { WorkerEntrypoint } from 'cloudflare:workers';
import { wireSignerOf } from '@substrat-run/contracts/wire-signing';
import { handleStoreCall, type StoreCallCaller, type StoreCallOutcome } from './store-calls.js';
import { routerCall, routerWireVersionOf } from './wire-version.js';
import type { Env } from './worker.js';

/**
 * The scope-store transport's entrypoint (#2207). Only the egress worker binds
 * it. The caller is the dispatch parameters, which a vertical cannot change.
 */
export class ScopeStoreCalls extends WorkerEntrypoint<Env> {
  /** #3368: `context` carries the call's `traceparent`; an egress that predates it sends none. */
  invoke(caller: StoreCallCaller, request: unknown, context?: unknown): Promise<StoreCallOutcome> {
    const dispatch = this.env.DISPATCH;
    const env = this.env;
    return handleStoreCall(
      {
        STORE_CALLER_KEY: env.STORE_CALLER_KEY,
        STORE_CALLER_ENVELOPE_V2_SCRIPT: env.STORE_CALLER_ENVELOPE_V2_SCRIPT,
        STORE_ACTOR_KEY: env.STORE_ACTOR_KEY,
        DISPATCH: dispatch
          ? { get: (scriptName) => ({ fetch: (req) => dispatch.get(scriptName).fetch(req) }) }
          : undefined,
        // B5: the ask whether the call's proof is live, signed as every call the router makes into a
        // deployment for the platform (K-66's platform row), beside the platform credential.
        STORE_PROOF_CONFIRM: env.STORE_PROOF_CONFIRM,
        PLATFORM_SECRET: env.PLATFORM_SECRET,
        signCall: (unsigned, claims) =>
          routerCall({
            signer: wireSignerOf({ sign: env.WIRE_SIGN, key: env.WIRE_ROUTER_KEY }),
            version: routerWireVersionOf(env.WIRE_SIGN_VERSION),
            unsigned,
            claims: { iss: 'router', kind: 'call', ...claims },
            identity: { row: 'platform' },
          }),
      },
      caller,
      request,
      context,
    );
  }
}
