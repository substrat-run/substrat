// The bindings `cloudflare:test`'s `env` carries — vitest.request-body.config.ts.
declare namespace Cloudflare {
  interface Env {
    /** The router, as the edge reaches it. */
    ROUTER: Fetcher;
    /** Every trace the router has ended, as its tail worker kept them. */
    ROUTER_TRACES: Fetcher;
  }
}
