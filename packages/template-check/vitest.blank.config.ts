import { defineConfig } from 'vitest/config';

// The blank template's suite (`--template blank`, #4590): `tools/template-sync.mjs` materializes it
// into `blank/` beside the sample, and `vitest.config.ts` here is the sample's. The same pattern-limit
// wiring, so the scenario sees what a Durable Object enforces.
export default defineConfig({
  test: {
    include: ['blank/test/**/*.test.ts'],
    setupFiles: ['./blank/test/setup.ts'],
  },
});
