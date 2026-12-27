import { moduleManifest, permissionKey } from '@substrat-run/contracts';

// ============================================================================
// The app's MANIFEST — the reviewable contract the kernel reads at registration.
//
// One module, one permission, one entity (`note`) to read and replace.
// `.substrat/playbook.md` walks the build. Read AGENTS.md first.
// ============================================================================

/** The app's own permission keys. */
export const APP_PERM = {
  use: permissionKey.parse('app:use'),
};

export const blankAppManifest = moduleManifest.parse({
  id: 'blankapp',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  permissions: [{ key: 'app:use', description: 'Use the app' }],
  events: { emits: [], consumes: [] },
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  attachmentTargets: [],
  // The key a tenant must hold to run this app: the app's own slug, which `create-substrat`
  // writes here. A vertical declares exactly its bare slug (#2388), and the install grants it.
  entitlementKey: 'blankapp',
});
