// The bindings `cloudflare:test`'s `env` carries — vitest.egress-network.config.ts.
declare namespace Cloudflare {
  interface Env {
    NET_PUBLIC: Fetcher;
    NET_LOOPBACK: Fetcher;
    EGRESS: Fetcher;
    LOOPBACK_PORT: number;
  }
}
