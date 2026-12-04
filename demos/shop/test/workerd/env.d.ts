// The bindings `cloudflare:test`'s `env` carries in `vitest.workers.config.ts`: the ones
// `substrat push` derives from substrat.runtimeNeeds, plus the suite's own vars.
declare namespace Cloudflare {
  interface Env {
    SCOPE: DurableObjectNamespace;
    AUTH: DurableObjectNamespace<import('@substrat-run/vertical-host/worker-door').IdentityDO>;
    SWEEPER: DurableObjectNamespace;
    PLATFORM_SECRET: string;
    ROUTER_SECRET: string;
    SUBSTRAT_VERSION_ID: string;
  }
}
