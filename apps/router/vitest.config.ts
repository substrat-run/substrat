import { defineConfig } from 'vitest/config';
import { nodeTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

// The node suites. `supervisor-relay/` and `request-body/` are workerd suites, each with a config of
// its own (`vitest.supervisor-relay.config.ts`, `vitest.request-body.config.ts`), so the default run
// must not pick them up.
export default defineConfig({
  test: {
    ...nodeTestTimeout,
    include: ['test/**/*.test.{ts,mjs}'],
  },
});
