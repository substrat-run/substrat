/**
 * `facet-move-fixture/`, and nothing else: `examples/facet-move`, the fixture a facet move is tried with in
 * TEST, walked through its runbook in workerd. A node suite that starts workerd itself, since it replaces the
 * script under the same storage, which the workers pool cannot. So it is apart from the pool's configs.
 */
import { defineConfig } from 'vitest/config';
import { nodeTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

export default defineConfig({
  test: { ...nodeTestTimeout, include: ['facet-move-fixture/**/*.test.ts'] },
});
