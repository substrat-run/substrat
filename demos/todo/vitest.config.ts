import { configDefaults, defineConfig } from 'vitest/config';
// The app workspace (`app/`) owns its DOM suite and jsdom environment separately (#119).
// `test/workerd/` runs the generated entry, its scopes supervised, in workerd: `vitest.supervised.config.ts`.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], exclude: [...configDefaults.exclude, 'test/workerd/**'] } });
