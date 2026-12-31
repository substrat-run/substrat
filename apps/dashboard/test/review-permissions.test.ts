/**
 * #3614 (plugin-listing.md §5): the install review's permission half is the table the publisher's
 * reviewer read. The dashboard writes it from a version's stored registry. It is held to
 * `renderPermissionsMd` through this app's own checked-in `PERMISSIONS.md`, which `lint:permissions`
 * keeps equal to that renderer's output; the columns this app does not use are pinned as rows.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildPermissionRegistry, permissionKey, type PermissionRegistry } from '@substrat-run/contracts';
import { permissions } from '../src/provision.js';
import { permissionsMdOfRegistry } from '../src/review-permissions.js';

const tables = (md: string) => md.split('\n\n').map((b) => b.trim()).filter((b) => b.startsWith('|'));

describe('permissionsMdOfRegistry', () => {
  it('writes the Registry, Roles and Coverage tables `lint:permissions` writes for this app', () => {
    const shown = tables(permissionsMdOfRegistry(buildPermissionRegistry(permissions)));
    const committed = readFileSync(new URL('../PERMISSIONS.md', import.meta.url), 'utf8');
    expect(shown).toHaveLength(3);
    // Followed by a blank line, so the committed table has no row beyond these.
    for (const table of shown) expect(committed).toContain(`${table}\n\n`);
  });

  it('writes the system-held and grant-shape columns, and a declared text as one cell', () => {
    const key = (k: string) => permissionKey.parse(k);
    const registry = {
      permissions: [
        { key: key('assistant:run'), description: 'Run the assistant', declaredBy: ['desk'], holder: 'system' },
        { key: key('ticket:read'), description: 'Read | every\nticket\u202e', declaredBy: ['desk'] },
      ],
      roles: [{ key: 'assistant', permissions: [key('assistant:run')], source: 'vertical', holder: 'system' }],
      entityGrants: [{ entityType: 'ticket', permissions: [key('ticket:read')], bootstrap: true, holder: 'self', retired: [key('assistant:run')] }],
    } as unknown as PermissionRegistry;
    const md = permissionsMdOfRegistry(registry);
    for (const row of [
      '| Key | Description | Declared by | Reserved to a system principal |',
      '| `assistant:run` | Run the assistant | `desk` | yes |',
      '| `ticket:read` | Read \\| every ticket<U+202E> | `desk` | — |',
      '### 2a. System-held roles — a platform host\'s standing principal',
      '| Entity type | Permissions granted per entity | Given on arrival, topped up when it grows | Taken back from existing holders (a direct grant on the same entity included) |',
      '| `ticket` | `ticket:read` | yes — the entity id is the principal | `assistant:run` |',
    ]) expect(md).toContain(row);
  });

  it('writes nothing for a registry that declares nothing', () => {
    expect(permissionsMdOfRegistry({ permissions: [], roles: [], entityGrants: [] })).toBe('');
  });
});
