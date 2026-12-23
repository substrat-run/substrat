/**
 * Todo's install, as Notes' directory knows it, running a version whose use of the notepad is Todo's own
 * declaration, and bound to the pair's Notes for `@notes/notepad@1`. Hosted, an install of Todo makes this
 * binding (D-89 part C): it is what admits Todo here, since nothing in Notes names it.
 */
import { heldVersion } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { todoManifest } from '@substrat-run/demo-todo/src/manifest.js';
import { NOTEPAD_CONTRACT } from '../spec/model.js';
import type { Pair } from '../src/seed.js';

export async function bindTodo(pair: Pair): Promise<void> {
  const { staff, tenant, scope } = pair.world;
  const admin = pair.notes.admin;
  const id = ulid();
  await admin.registerVertical(staff, { slug: 'todo', name: 'Todo', source: 'cli' });
  await admin.publishVersion(staff, await heldVersion({
    id, verticalSlug: 'todo', version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
    manifestJson: JSON.stringify({
      version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01', digests: { manifest: 'm', permission: 'p', migration: 'g' },
      registry: { permissions: [], roles: [], entityGrants: [], uses: (todoManifest.uses ?? []).filter((u) => u.as === 'person' || u.personalData) },
    }),
  }));
  await admin.admitVersion(staff, id);
  await pair.notes.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'todo' });
  await admin.activateScope(staff, tenant, scope);
  await admin.bindScopeVersion(staff, tenant, scope, id);
  await admin.setPeerBinding(staff, tenant, scope, 'notes', pair.node.scopeId, [NOTEPAD_CONTRACT]);
}
