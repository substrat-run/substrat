/**
 * #3614 (plugin-listing.md §5): the install review's permission half is the table the publisher's
 * reviewer read. The dashboard writes it from the version's stored registry, `lint:permissions` from
 * the source; this holds the two to the same rows for one surface.
 */
import { describe, expect, it } from 'vitest';
import { buildPermissionRegistry } from '@substrat-run/contracts';
import { renderPermissionsMd } from '@substrat-run/model-emit';
import { permissionsSections } from '@substrat-run/model-view';
import { permissionsMdOfRegistry } from '../src/review-permissions.js';

const modules = [
  {
    manifest: {
      id: 'desk',
      permissions: [
        { key: 'ticket:write', description: 'Write a ticket' },
        { key: 'ticket:read', description: 'Read a ticket' },
        { key: 'Ticket:admin', description: 'Administer | everything,\nacross queues' },
        { key: 'assistant:run', description: 'Run the assistant', holder: 'system' as const },
      ],
    },
  },
];
const roles = [
  { key: 'member', permissions: ['ticket:write', 'ticket:read'], source: 'vertical' },
  { key: 'Admin', permissions: ['Ticket:admin', 'ticket:read'], source: 'vertical' },
  { key: 'assistant', permissions: ['assistant:run'], source: 'vertical', holder: 'system' as const },
];
const entityGrants = [
  { entityType: 'ticket', permissions: ['ticket:write', 'ticket:read'], bootstrap: true as const, holder: 'self' as const, retired: ['Ticket:admin'] },
  { entityType: 'queue', permissions: ['ticket:read'] },
];

/** Each section's table rows, by the section's title, sub-sections apart. */
const tables = (md: string): Record<string, string[]> =>
  Object.fromEntries(
    permissionsSections(md)
      .flatMap((s) => [s, ...s.subsections])
      .map((s) => [s.title, s.body.split('\n').filter((l) => l.startsWith('|'))]),
  );

describe('permissionsMdOfRegistry', () => {
  it('writes the Registry, Roles, Coverage and grant-shape tables `lint:permissions` writes', () => {
    const surface = { modules, roles, entityGrants } as unknown as Parameters<typeof buildPermissionRegistry>[0];
    const shown = tables(permissionsMdOfRegistry(buildPermissionRegistry(surface)));
    const reviewed = tables(renderPermissionsMd({ pkg: 'acme-desk', entry: 'src/provision.ts', permissions: surface }));

    expect(Object.keys(shown).map((title) => title.split(' — ')[0])).toEqual([
      'Registry', 'Roles', 'System-held roles', 'Coverage', 'Entity-narrowed grant shapes',
    ]);
    for (const [title, rows] of Object.entries(shown)) expect(rows, title).toEqual(reviewed[title]);
  });

  it('writes nothing for a registry that declares nothing', () => {
    expect(permissionsMdOfRegistry({ permissions: [], roles: [], entityGrants: [] })).toBe('');
  });
});
