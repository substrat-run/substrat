import { WorkerEntrypoint } from 'cloudflare:workers';
import { wireSignerOf } from '@substrat-run/contracts/wire-signing';
import { createDeploymentHostReader, createScopeLinkReader, RouteMemoryCache } from '@substrat-run/adapter-cloudflare/routing';
import { rememberedScopeLink } from './child-store-scope.js';
import { handleStoreCall, type StoreCallCaller, type StoreCallOutcome } from './store-calls.js';
import { routerCall } from './wire-version.js';
import type { Env } from './worker.js';

/** K-64: one isolate's memory of child links, plain data only, kept across requests as the routes' is. */
const childLinks = new RouteMemoryCache();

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
        STORE_ACTOR_KEY: env.STORE_ACTOR_KEY,
        DISPATCH: dispatch
          ? { get: (scriptName) => ({ fetch: (req) => dispatch.get(scriptName).fetch(req) }) }
          : undefined,
        // B5: the ask whether the call's proof is live, signed as every call the router makes into a
        // deployment for the platform (K-66's platform row), beside the platform credential.
        scopeLink: rememberedScopeLink(createScopeLinkReader(env.CONTROL_PLANE), childLinks),
        PLATFORM_SECRET: env.PLATFORM_SECRET,
        // K-64 (#4187): off unless set; the platform's record of the deployment, read per call.
        STORE_PROOF_ATTESTED: env.STORE_PROOF_ATTESTED,
        deploymentHost: createDeploymentHostReader(env.CONTROL_PLANE),
        signCall: (unsigned, claims) =>
          routerCall({
            signer: wireSignerOf({ sign: env.WIRE_SIGN, key: env.WIRE_ROUTER_KEY }),
            unsigned,
            withhold: env.WIRE_LEGACY_WITHHOLD,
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
