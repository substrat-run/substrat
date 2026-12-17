import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Direct package tests can run before the elements package has been built.
export default defineConfig({
  resolve: {
    alias: {
      '@substrat-run/elements/entity-table': fileURLToPath(new URL('../elements/src/entity-table.ts', import.meta.url)),
    },
  },
});
