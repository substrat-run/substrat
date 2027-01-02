import { configDefaults, defineConfig } from 'vitest/config';
// The app workspace (`app/`) owns its DOM suite and jsdom environment separately (#119).
// `test/workerd/` runs the generated entry, its scopes supervised, in workerd: `vitest.supervised.config.ts`.
// `test/workerd-broker/` runs the packaged broker facet in workerd: `vitest.broker-facet.config.ts`.
// `test/workerd-supervised-broker/` runs both supervised opt-ins in workerd: `vitest.supervised-broker.config.ts`.
// `test/workerd-plugin-releases/` runs Notes as a plugin's facet from two releases in workerd: `vitest.plugin-releases.config.ts`.
// `test/workerd-notes-both-forms/` runs Notes' entry with both scope classes in workerd: `vitest.notes-both-forms.config.ts`.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], exclude: [...configDefaults.exclude, 'test/workerd/**', 'test/workerd-broker/**', 'test/workerd-supervised-broker/**', 'test/workerd-plugin-releases/**', 'test/workerd-notes-both-forms/**'] } });
