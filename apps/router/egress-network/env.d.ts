// The bindings `cloudflare:test`'s `env` carries — vitest.egress-network.config.ts.
declare namespace Cloudflare {
  interface Env {
    NET_PUBLIC: Fetcher;
    NET_LOOPBACK: Fetcher;
    EGRESS: Fetcher;
    /** The same entrypoint over a network service that wrongly allows loopback. */
    EGRESS_OPEN: Fetcher;
    /** A service allowing 10/8 and 169.254/16 by CIDR; one whose cluster's other node is public and not denied; one denying it. */
    EGRESS_CIDR: Fetcher;
    EGRESS_CLUSTER_OPEN: Fetcher;
    EGRESS_CLUSTER_DENIED: Fetcher;
    LOOPBACK_PORT: number;
  }
}
