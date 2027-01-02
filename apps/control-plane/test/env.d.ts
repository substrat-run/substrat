/** What only the suite's environment binds (`vitest.config.ts`). */
declare namespace Cloudflare {
  interface Env {
    /** A wire key for a test that reaches an app: it binds this as `WIRE_PLATFORM_KEY`. Without it the control plane reaches none. */
    TEST_PLATFORM_KEY: string;
  }
}
