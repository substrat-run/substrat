// The bindings `cloudflare:test`'s `env` carries — vitest.scope-moved.config.ts.
declare namespace Cloudflare {
  interface Env {
    /** The router, as the edge reaches it. */
    ROUTER: Fetcher;
    /** The stand-in directory: answers how many of its own reads (`publish`) it has served. */
    DIRECTORY_ADMIN: Fetcher;
  }
}
