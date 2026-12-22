import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { platformActorId, type Vertical } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { CATALOG, availableCatalog, builtinRegistration, catalogRows, readCatalog, type CatalogReader } from '../src/catalog.js';

/**
 * #1343 phase 2, the catalog that writes nothing: `CATALOG` is a constant of the deployed code,
 * merged into the stored registry rows at read (`catalogRows`), so no catalog read registers,
 * unlists or blocks anything in a directory.
 */
const row = (v: Partial<Vertical> & Pick<Vertical, 'slug' | 'source'>): Vertical =>
  ({ name: v.slug, listed: false, installsBlocked: false, ownerTenant: null, createdAt: '2026-01-01T00:00:00.000Z', ...v }) as Vertical;

const [builtin, entry] = Object.entries(CATALOG)[0]!;

describe('catalogRows', () => {
  it.each([
    ['a builtin CATALOG names and no row stores reads as its registration', [], builtinRegistration(builtin, entry), []],
    [
      'a stored builtin reads its spec from CATALOG and keeps a staff block',
      [row({ slug: builtin, source: 'builtin', name: entry.name, installsBlocked: true, entitlements: ['stale'], surfaces: [] })],
      { ...builtinRegistration(builtin, entry), installsBlocked: true },
      ['surfaces'],
    ],
    ['a builtin CATALOG no longer names is retired', [row({ slug: 'gone', source: 'builtin', listed: true })], { slug: 'gone', installsBlocked: true, listed: false }, []],
    ['a pushed vertical is as stored', [row({ slug: 'acme/hr', source: 'cli', listed: true })], { slug: 'acme/hr', installsBlocked: false, listed: true }, []],
  ])('%s', (_name, stored, expected, absent: string[]) => {
    const read = catalogRows(stored).find((v) => v.slug === expected.slug);
    expect(read).toMatchObject(expected);
    for (const field of absent) expect(read).not.toHaveProperty(field);
  });
});

describe('the catalog on a directory', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'catalog-read-'));
    host = new SqliteScopeHost({ dir });
    // A builtin an older CATALOG seeded and this one no longer names, and a pushed vertical.
    await host.admin.registerVertical(staff, { slug: 'retired-builtin', name: 'Retired', source: 'builtin', listed: true });
    await host.admin.registerVertical(staff, { slug: 'acme/hr', name: 'Acme HR', source: 'cli', listed: true });
  });
  afterEach(() => {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('the read offers every builtin, retires the rest, and writes nothing', async () => {
    const calls: string[] = [];
    const reader = new Proxy(host.admin, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          calls.push(String(key));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as CatalogReader;
    const [rowsBefore, logBefore] = await Promise.all([host.admin.listVerticals(staff), host.admin.auditLog(staff)]);

    const offered = availableCatalog(await readCatalog(reader, staff), { tenantId: null }).map((v) => v.slug);

    expect(calls).toEqual(['listVerticals']);
    expect(await host.admin.listVerticals(staff)).toEqual(rowsBefore);
    expect(await host.admin.auditLog(staff)).toEqual(logBefore);
    const deployed = Object.entries(CATALOG).filter(([, e]) => e.connected !== false).map(([slug]) => slug);
    expect(offered.sort()).toEqual([...deployed, 'acme/hr'].sort());
  });
});
