import { defineConfig } from 'vitest/config';

// The outside-app suite (#3525): a scaffold served from outside the workspace by the CLI it pins.
// Its own config, because `vitest.config.ts` here is rewritten by tools/template-sync.mjs for the
// template's own suite, and nothing of that suite's setup applies to a process run from outside.
export default defineConfig({
  test: {
    include: ['outside/**/*.test.ts'],
  },
});
