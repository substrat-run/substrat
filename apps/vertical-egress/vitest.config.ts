import { defineConfig } from 'vitest/config';

export default defineConfig({
  define: {
    // Opt in: a full 2 GiB response through the real worker on workerd, memory sampled (test/public-read-2gib.probe.test.ts).
    __PROBE_PUBLIC_READ_2GIB__: JSON.stringify(process.env.SUBSTRAT_PROBE_PUBLIC_READ_2GIB === '1'),
  },
  test: {
    setupFiles: ['./test/runtime-streams.setup.ts'],
    // The `*.workerd.test.ts` suites boot a real workerd through Miniflare (~4 s alone, the first
    // time a worker is addressed); under CI load that overran the 5 s default (#2584). The same
    // value the other workerd suites carry.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
