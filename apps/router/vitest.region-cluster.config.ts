import { defineConfig } from 'vitest/config';

// Opt-in (`pnpm test:region-cluster`), in no CI gate: two workerd nodes of the region bundle over one local MinIO bucket.
export default defineConfig({ test: { include: ['region-workerd/**/*.cluster.ts'], fileParallelism: false, testTimeout: 120_000, hookTimeout: 120_000 } });
