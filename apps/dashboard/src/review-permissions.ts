/**
 * The permission half of an install review (#3614, plugin-listing.md §5), written from the version's
 * stored registry in the sections, columns and words `lint:permissions` writes into
 * `PERMISSIONS.md`, so a tenant's admin reads the table the publisher's reviewer read. The dashboard
 * splits it with `permissionsSections`, the split every other reader of that file uses.
 *
 * The registry is what the platform holds for a version; the publisher's `PERMISSIONS.md` is not
 * uploaded. `test/review-permissions.test.ts` holds the two renderings together.
 */
import { reviewLine, type EntityGrantShape, type PermissionRegistry } from '@substrat-run/contracts';

const code = (s: string) => `\`${s}\``;
/** A declared text as one table cell: one line, nothing in it invisible, its pipes escaped. */
const prose = (s: string) => reviewLine(s.replace(/\s+/g, ' ').trim()).replaceAll('|', '\\|');
const sorted = (keys: readonly string[]) => [...keys].sort((a, b) => a.localeCompare(b, 'en'));
const codes = (keys: readonly string[]) => sorted(keys).map(code).join(', ');

/** A table from `[header, cell]` columns, so a column can be added only when a row needs it. */
const table = <T,>(columns: [string, (row: T) => string][], rows: readonly T[]): string[] => [
  `| ${columns.map(([h]) => h).join(' | ')} |`,
  `| ${columns.map(() => '---').join(' | ')} |`,
  ...rows.map((row) => `| ${columns.map(([, cell]) => cell(row)).join(' | ')} |`),
  '',
];

const onArrival = (g: EntityGrantShape): string => {
  if (!g.bootstrap) return 'no — shared';
  if (!g.holder) return 'yes — holders given it from now on';
  if (g.holder === 'grantee') return 'yes — live holders of current or retired keys here; direct grants cannot give these keys';
  const whose = g.holder === 'self' ? 'the entity id is the principal' : `\`${g.holder.table}.${g.holder.principalColumn}\` names the principal`;
  return g.bind ? `yes — ${whose}; direct grants cannot give these keys` : `yes — ${whose}`;
};

/** The registry, roles, coverage and entity-grant sections, or `''` when the registry declares nothing. */
export function permissionsMdOfRegistry(registry: PermissionRegistry): string {
  const keys = [...registry.permissions].sort((a, b) => a.key.localeCompare(b.key, 'en'));
  const out: string[] = [];
  if (keys.length > 0) {
    const columns: [string, (r: (typeof keys)[number]) => string][] = [
      ['Key', (r) => code(r.key)],
      ['Description', (r) => prose(r.description)],
      ['Declared by', (r) => r.declaredBy.map(code).join(', ')],
    ];
    if (keys.some((k) => k.holder === 'system')) {
      columns.push(['Reserved to a system principal', (r) => (r.holder === 'system' ? 'yes' : '—')]);
    }
    out.push('## 1. Registry — every key a registered manifest declares', '', ...table(columns, keys));
  }
  if (registry.roles.length > 0) {
    const roleColumns: [string, (r: (typeof registry.roles)[number]) => string][] = [
      ['Role', (r) => code(r.key)],
      ['Permissions', (r) => codes(r.permissions)],
    ];
    const system = registry.roles.filter((r) => r.holder === 'system');
    out.push('## 2. Roles — as defined by this app\'s provisioning code', '', ...table(roleColumns, registry.roles.filter((r) => r.holder !== 'system')));
    if (system.length > 0) out.push('### 2a. System-held roles — a platform host\'s standing principal', '', ...table(roleColumns, system));
    const holders = (key: string) => registry.roles.filter((r) => r.permissions.some((p) => p === key)).map((r) => r.key);
    if (keys.length > 0) {
      out.push(
        '## 3. Coverage — which roles hold each key',
        '',
        ...table<(typeof keys)[number]>(
          [
            ['Key', (r) => code(r.key)],
            ['Held by', (r) => (holders(r.key).length > 0 ? codes(holders(r.key)) : '— no role —')],
          ],
          keys,
        ),
      );
    }
  }
  const grants = registry.entityGrants;
  if (grants.length > 0) {
    const columns: [string, (g: EntityGrantShape) => string][] = [
      ['Entity type', (g) => code(g.entityType)],
      ['Permissions granted per entity', (g) => codes(g.permissions)],
    ];
    if (grants.some((g) => g.bootstrap)) columns.push(['Given on arrival, topped up when it grows', onArrival]);
    if (grants.some((g) => g.retired?.length)) {
      columns.push(['Taken back from existing holders (a direct grant on the same entity included)', (g) => (g.retired?.length ? codes(g.retired) : '—')]);
    }
    if (grants.some((g) => g.bind)) {
      columns.push(['Bound by a link: whoever holds this key on the record may invite its person, or unbind them', (g) => (g.bind ? code(g.bind.permission) : '—')]);
    }
    out.push('## 4. Entity-narrowed grant shapes', '', ...table(columns, grants));
  }
  return out.join('\n');
}
