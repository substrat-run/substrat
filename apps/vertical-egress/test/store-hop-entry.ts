import { WorkerEntrypoint } from 'cloudflare:workers';
import { handleStoreCall, type StoreCallCaller } from '../../router/src/store-calls.js';

/**
 * The router's scope-store entrypoint, with the dispatch namespace stood in
 * for by one service binding.
 *
 * `handleStoreCall` is the production function: it refuses another scope,
 * signs the envelope, and chooses the script. Miniflare's local dispatch
 * namespace does not host a user worker, so `get` here checks that script
 * name and fetches the store the suite bound.
 */
export class ScopeStoreCalls extends WorkerEntrypoint<{
  STORE_CALLER_KEY: string;
  STORE_CALLER_ENVELOPE_V2_SCRIPT?: string;
  STORE_ACTOR_KEY?: string;
  STORE_PERSON_ISSUERS?: string;
  STORE: Fetcher;
  /** K-67: the stand-in issuer the person's token is verified against, in place of the network. */
  ISSUER?: Fetcher;
}> {
  invoke(caller: StoreCallCaller, request: unknown) {
    const issuer = this.env.ISSUER;
    return handleStoreCall(
      {
        STORE_CALLER_KEY: this.env.STORE_CALLER_KEY,
        STORE_CALLER_ENVELOPE_V2_SCRIPT: this.env.STORE_CALLER_ENVELOPE_V2_SCRIPT,
        STORE_ACTOR_KEY: this.env.STORE_ACTOR_KEY,
        STORE_PERSON_ISSUERS: this.env.STORE_PERSON_ISSUERS,
        DISPATCH: {
          get: (scriptName) => ({
            fetch: (req) => {
              if (scriptName !== 'substrat-store-graph-docs') {
                return Promise.resolve(new Response('wrong script', { status: 500 }));
              }
              return this.env.STORE.fetch(req);
            },
          }),
        },
      },
      caller,
      request,
      undefined,
      issuer ? { fetch: (input, init) => issuer.fetch(new Request(input, init)) } : {},
    );
  }
}
