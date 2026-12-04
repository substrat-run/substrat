// The bindings `cloudflare:test`'s `env` carries — `supervisor-relay/wrangler.jsonc` and the config.
declare namespace Cloudflare {
  interface Env {
    BROKER: DurableObjectNamespace<import('./fixture.js').RelayingBroker>;
    EGRESS_SEEN: Fetcher;
  }
}
