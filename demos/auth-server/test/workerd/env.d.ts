// The bindings `cloudflare:test`'s `env` carries in `vitest.workers.config.ts`: the one
// `substrat push` derives from wrangler.jsonc, as the platform uploads it, plus the suite's own vars.
declare namespace Cloudflare {
  interface Env {
    AUTH: DurableObjectNamespace;
    /** K-71: a shared issuer's partitions (`AuthPartitionDO`, `src/auth-do.ts`). */
    AUTH_PARTITION: DurableObjectNamespace<import('../../src/auth-do.js').AuthPartitionDO>;
    /** The delivery broker the uploader supplies (#3695), bound by `tools/workerd-as-uploaded.mjs`. */
    SUBSTRAT_DELIVERY_BROKER: DurableObjectNamespace;
    SUBSTRAT_ISSUER_MAIL_BROKER: {
      configure(scope: string, mode: 'off' | 'live'): Promise<void>;
      status(scope: string): Promise<{ kicks: number; sent: string[] }>;
      drain(tenant: string, scope: string, path: 'drain'): Promise<void>;
    };
    PLATFORM_SECRET: string;
    ROUTER_SECRET: string;
  }
}

// The platform's entry as `tools/workerd-as-uploaded.mjs` writes it: this suite's main module.
declare module '*/substrat-platform-entry.js' {
  const worker: { fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> };
  export default worker;
}
