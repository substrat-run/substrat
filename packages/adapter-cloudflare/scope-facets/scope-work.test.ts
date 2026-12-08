/**
 * #3316, #3466, owner decision 2026-12-08: scope work runs in a supervised scope's facet. The facet's
 * meter counts each invocation's rows exactly as the object's does, and hands each count to its
 * supervisor, which holds the dataset and writes the point, stamping who ran it from its own pins and
 * env. In local workerd, through the platform's own `CloudflareScopeHost` (`ScopeWorkScopeDO`,
 * fixture/worker.ts), with a dataset that records what it is given.
 *
 * What it holds:
 *   - an invocation in the facet leaves its point, under its origin and entry, with rows counted;
 *   - the facet's own wake, counted before any call was inside, leaves its point with the first call;
 *   - who ran it is the supervisor's word: the pinned tenant, the app, the scope, the supervisor's
 *     own object id, the release and the deployment kind, whatever a facet names;
 *   - the pinned tenant is read from storage at most once, so a point costs no billed row read;
 *   - a count no meter writes is refused, and nothing reaches the dataset for it.
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SCOPE_WORK_DATA_POINT_LAYOUT } from '../src/scope-work.js';
import { OWNER_ROLE_KEY } from './fixture/module.js';
import { PLATFORM_ROLES } from './fixture/platform-module.js';
import {
  platformHost,
  SCOPE_WORK_APP,
  SCOPE_WORK_SCRIPT_KIND,
  scopeWorkPoints,
  tenantMarkerReads,
  type FixtureEnv,
} from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const host = platformHost(e.SCOPE_WORK_SCOPE);
const owner = principalId.parse(ulid());

interface ScopeWorkStub {
  scopeWorkAsk(count: unknown): Promise<string | null>;
}
const stub = (s: ScopeId) => e.SCOPE_WORK_SCOPE.get(e.SCOPE_WORK_SCOPE.idFromName(s)) as DurableObjectStub & ScopeWorkStub;

/** A point, read by its field names (`SCOPE_WORK_DATA_POINT_LAYOUT`). */
type Point = Record<string, string | number>;
const named = (p: (typeof scopeWorkPoints)[number]): Point => {
  const L = SCOPE_WORK_DATA_POINT_LAYOUT;
  return Object.fromEntries([
    ...L.indexes.map((f, i) => [f.name, p.indexes?.[i] ?? f.absent]),
    ...L.blobs.map((f, i) => [f.name, p.blobs?.[i] ?? f.absent]),
    ...L.doubles.map((f, i) => [f.name, p.doubles?.[i] ?? f.absent]),
  ]);
};
/** This scope's points so far. */
const pointsOf = (s: ScopeId): Point[] => scopeWorkPoints.map(named).filter((p) => p['substrat.scope.id'] === s);

async function until<T>(read: () => T, done: (v: T) => boolean, ms = 3_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = read();
    if (done(v) || Date.now() > deadline) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A provisioned scope whose tenant the platform's own call has pinned: its first invoke. */
async function pinnedScope(): Promise<{ t: TenantId; s: ScopeId }> {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'pin' });
  return { t, s };
}

describe("a supervised scope's work is counted in its facet and written by its supervisor (#3316, #3466)", () => {
  it('counts an invocation and the wake, stamped with who the supervisor says ran them', async () => {
    const { t, s } = await pinnedScope();
    const before = pointsOf(s).length;
    await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'counted' });

    const points = await until(
      () => pointsOf(s),
      (ps) => ps.length > before && ps.slice(before).some((p) => p['substrat.scope_work.origin'] === 'operation'),
    );
    const operation = points.slice(before).find((p) => p['substrat.scope_work.origin'] === 'operation');
    expect(operation).toMatchObject({
      'substrat.tenant.id': t,
      'substrat.vertical': SCOPE_WORK_APP,
      'substrat.scope.id': s,
      'durable_object.id': e.SCOPE_WORK_SCOPE.idFromName(s).toString(),
      'substrat.version.id': '01JTESTFACETRE1EASE0000000A',
      'substrat.deployment.kind': SCOPE_WORK_SCRIPT_KIND,
      'substrat.scope_work.entry': 'invoke',
    });
    expect(operation!['db.rows_written']).toBeGreaterThan(0);
    expect(operation!['db.statements']).toBeGreaterThan(0);
    // The facet's constructor ran before any call was inside; its rows went with the first call.
    expect(points.some((p) => p['substrat.scope_work.origin'] === 'wake')).toBe(true);
  });

  it('reads the pinned tenant from its storage at most once, however many points it writes', async () => {
    const { t, s } = await pinnedScope();
    // Unpinned, the marker was read (the counter sees the reads); pinned, it is kept.
    const reads = tenantMarkerReads.get(s) ?? 0;
    expect(reads).toBeGreaterThan(0);
    const before = scopeWorkPoints.length;
    const count = { origin: 'operation', entry: 'invoke', trigger: null, rowsWritten: 70_002, rowsRead: 1, statements: 1 };
    for (let i = 0; i < 5; i++) expect(await stub(s).scopeWorkAsk(count)).toBeNull();
    await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'again' });
    const written = scopeWorkPoints.slice(before).map(named).filter((p) => p['db.rows_written'] === 70_002);
    expect(written.map((p) => p['substrat.tenant.id'])).toEqual([t, t, t, t, t]);
    expect((tenantMarkerReads.get(s) ?? 0) - reads).toBeLessThanOrEqual(1);
  });

  it('takes only the counts from a facet, and refuses a count no meter writes', async () => {
    const { t, s } = await pinnedScope();
    const other = tenantId.parse(ulid());
    const count = { origin: 'operation', entry: 'invoke', trigger: null, rowsWritten: 70_001, rowsRead: 3, statements: 2 };

    // Who ran it, named by the facet, is not read: the supervisor stamps its own.
    const before = scopeWorkPoints.length;
    const forged = { ...count, 'substrat.tenant.id': other, tenant: other, vertical: 'another-app', objectId: 'elsewhere' };
    expect(await stub(s).scopeWorkAsk(forged)).toBeNull();
    const written = scopeWorkPoints.slice(before).map(named).filter((p) => p['db.rows_written'] === 70_001);
    expect(written).toEqual([
      expect.objectContaining({
        'substrat.tenant.id': t,
        'substrat.vertical': SCOPE_WORK_APP,
        'substrat.scope.id': s,
        'durable_object.id': e.SCOPE_WORK_SCOPE.idFromName(s).toString(),
        'db.rows_read': 3,
        'db.statements': 2,
      }),
    ]);

    const refusals = await Promise.all(
      [
        { ...count, origin: 'billing' },
        { ...count, entry: 'anything-at-all' },
        { ...count, trigger: 'whenever' },
        { ...count, rowsWritten: -1 },
        { ...count, rowsRead: 1.5 },
        { ...count, statements: '2' },
        null,
      ].map((c) => stub(s).scopeWorkAsk(c)),
    );
    for (const refused of refusals) expect(refused).toMatch(/not a count the meter writes/);
    expect(scopeWorkPoints.slice(before).map(named).filter((p) => p['db.rows_written'] === 70_001)).toHaveLength(1);
  });
});
