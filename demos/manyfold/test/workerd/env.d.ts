// The bindings `cloudflare:test`'s `env` carries in `vitest.workers.config.ts`: the ones
// `substrat push` derives from `substrat.runtimeNeeds`, plus the suite's own vars.
declare namespace Cloudflare {
  interface Env {
    SCOPE: DurableObjectNamespace;
    /** The supervised scope class, bound because the entry exports both. */
    SCOPE_SUPERVISED: DurableObjectNamespace;
    AUTH: DurableObjectNamespace<import('@substrat-run/vertical-auth').IdentityDO>;
    PLATFORM_SECRET: string;
    ROUTER_SECRET: string;
    SUBSTRAT_VERSION_ID: string;
    /** JSON: the entitlements a dashboard install projects into a scope. */
    TEST_INSTALL_ENTITLEMENTS: string;
  }
}
