import { defineConfig } from 'vitest/config';
import { nodeTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

// The node suites. `supervisor-relay/` is a workerd suite with a config of its own
// (`vitest.supervisor-relay.config.ts`), so the default run must not pick it up.
export default defineConfig({
  test: {
    ...nodeTestTimeout,
    include: ['test/**/*.test.ts'],
  },
});
