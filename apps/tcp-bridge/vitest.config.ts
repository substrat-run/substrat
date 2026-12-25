import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Each file boots two real workerd processes in beforeAll (well under a second each).
    hookTimeout: 20_000,
    testTimeout: 10_000,
  },
});
