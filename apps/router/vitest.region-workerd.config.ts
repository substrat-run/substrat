import { defineConfig } from 'vitest/config';
import { nodeTestTimeout } from '../../tools/vitest/timeout-policy.mjs';

// The region bundle on a real workerd instance (`region-workerd/`): a node suite that starts workerd itself.
export default defineConfig({ test: { ...nodeTestTimeout, include: ['region-workerd/**/*.test.ts'], fileParallelism: false } });
