import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { platformActorId, type Vertical } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { CATALOG, builtinRegistration, catalogListing, ensureCatalog, retirementWrites, type CatalogReader } from '../src/catalog.js';

/**
 * #1343 phase 2, the catalog: the local bootstrap (`ensureCatalog`) is the one path that writes,
 * and the read half (`catalogListing` over a `CatalogReader`) lists what its source holds and
 * cannot register, unlist or block anything.
 */
const row = (v: Partial<Vertical> & Pick<Vertical, 'slug' | 'source'>): Vertical =>
  ({ name: v.slug, listed: false, installsBlocked: false, ownerTenant: null, ...v }) as Vertical;

describe('retirementWrites', () => {
  it.each([
    ['a retired builtin still listed and installable', row({ slug: 'gone', source: 'builtin', listed: true }), [
      { slug: 'gone', installsBlocked: true },
      { slug: 'gone', listed: false },
    ]],
    ['a retired builtin already retired', row({ slug: 'gone', source: 'builtin', installsBlocked: true }), []],
    ['a retired builtin blocked but still listed', row({ slug: 'gone', source: 'builtin', listed: true, installsBlocked: true }), [{ slug: 'gone', listed: false }]],
    ['a builtin still in CATALOG', row({ slug: 'protocol', source: 'builtin', listed: true }), []],
    ['a pushed vertical', row({ slug: 'acme/hr', source: 'cli', listed: true }), []],
  ])('%s', (_name, r, writes) => {
    expect(retirementWrites([r])).toEqual(writes);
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
  const writesIn = async () => (await host.admin.auditLog(staff)).filter((e) => /^(registerVertical|setVertical)/.test(e.action));

  it('the bootstrap registers every builtin and retires the rest, once', async () => {
    await ensureCatalog(host, staff);
    const rows = await host.admin.listVerticals(staff);
    for (const [slug, e] of Object.entries(CATALOG)) {
      expect(rows.find((v) => v.slug === slug)).toMatchObject(builtinRegistration(slug, e));
    }
    expect(rows.find((v) => v.slug === 'retired-builtin')).toMatchObject({ installsBlocked: true, listed: false });
    expect(rows.find((v) => v.slug === 'acme/hr')).toMatchObject({ installsBlocked: false, listed: true });
    const offered = (await catalogListing(host.admin, staff, { tenantId: null })).map((v) => v.slug);
    expect(offered).toEqual(expect.arrayContaining([...Object.keys(CATALOG), 'acme/hr']));
    expect(offered).not.toContain('retired-builtin');

    // A second pass re-registers the builtins and retires nothing again.
    const before = (await writesIn()).filter((e) => e.action.startsWith('setVertical')).length;
    await ensureCatalog(host, staff);
    expect((await writesIn()).filter((e) => e.action.startsWith('setVertical'))).toHaveLength(before);
  });

  it('the read lists what the source holds and writes nothing: no builtin seeded, no row retired', async () => {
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
    const [rowsBefore, writesBefore] = await Promise.all([host.admin.listVerticals(staff), writesIn()]);

    const offered = (await catalogListing(reader, staff, { tenantId: null })).map((v) => v.slug);

    expect(calls).toEqual(['listVerticals']);
    expect(await host.admin.listVerticals(staff)).toEqual(rowsBefore);
    expect(await writesIn()).toEqual(writesBefore);
    // Not seeded: a builtin the source never registered is absent.
    for (const slug of Object.keys(CATALOG)) expect(offered).not.toContain(slug);
    // Not retired: the stale row is offered as it is stored. This read makes no claim for it.
    expect(offered).toEqual(expect.arrayContaining(['retired-builtin', 'acme/hr']));
  });
});
