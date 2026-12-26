import { controlPlaneTestConfig } from './vitest.config.js';

/** The suite's world under TEST's own vars (`env.test` in `wrangler.jsonc`), for `test-env/`. */
export default controlPlaneTestConfig({ environment: 'test', include: ['test-env/**/*.test.ts'] });
