// The bindings `cloudflare:test`'s `env` carries in `vitest.workers.config.ts`: the one
// `substrat push` derives from wrangler.jsonc, as the platform uploads it, plus the suite's own vars.
declare namespace Cloudflare {
  interface Env {
    AUTH: DurableObjectNamespace;
    /** The delivery broker the uploader supplies (#3695), bound by `tools/workerd-as-uploaded.mjs`. */
    SUBSTRAT_DELIVERY_BROKER: DurableObjectNamespace;
    PLATFORM_SECRET: string;
    ROUTER_SECRET: string;
  }
}
