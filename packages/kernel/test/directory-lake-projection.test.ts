// `node:sqlite`, as directory-lake.test.ts: the kernel declares no better-sqlite3.
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ACCESS_LOG_METHODS, adminAction } from '@substrat-run/contracts';
import { ACCESS_LOG_LAKE_KEEP, ADMIN_LOG_LAKE_KEEP } from '../src/directory-lake-keep.js';
import { projectDirectoryLakeRow } from '../src/directory-lake-projection.js';
import { DIRECTORY_LAKE_DDL, readDirectoryLakeBackfill, readDirectoryOutbox, setDirectoryLakeCapture } from '../src/directory-lake.js';
import type { RedactionSql } from '../src/subject-redaction.js';

const NOW = '2026-11-29T10:00:00.000Z';

/**
 * Last path segments no projection may keep: typed text, names a person chose, and identifiers of a
 * person or an account outside the platform (#3481). A projection that needs one of these is a
 * decision for a reviewer, not an edit to the table.
 */
const NEVER = [
  'reason', 'note', 'label', 'name', 'title', 'description', 'sql', 'query', 'error', 'message', 'detail', 'text',
  'externalId', 'externalAccountRef', 'accountRef', 'accountLabel', 'reference', 'folder', 'hostname', 'email', 'address',
  'gitRepo', 'gitRef', 'keys', 'entrySkipped', 'skipped', 'evidence', 'revokedReason', 'plan', 'organizationId',
  'issuer', 'sub', 'environment',
];
/** `slug` is a vertical's slug in these and a person's choice (a tenant's, an org's, a scope's) anywhere else. */
const VERTICAL_SLUG = ['registerVertical', 'deleteVertical', 'requestPublish', 'listVerticalOwners'];

const kept = (): [string, string][] => [
  ...Object.entries(ADMIN_LOG_LAKE_KEEP).flatMap(([a, k]) => [...k.before, ...k.after].map((p): [string, string] => [a, p])),
  ...Object.entries(ACCESS_LOG_LAKE_KEEP).flatMap(([m, k]) => k.map((p): [string, string] => [m, p])),
];
const leaf = (path: string) => path.split('.').pop()!;

const admin = (action: string, before: unknown, after: unknown) =>
  JSON.stringify({
    id: 'A1', actor: 'staff', action, tenant_id: 'T1', scope_id: 'S1', vertical: 'todo',
    before: before === null ? null : JSON.stringify(before), after: after === null ? null : JSON.stringify(after),
    caused_by: null, on_behalf_of: '{"principal":"P1","tenantId":"T1"}', at: NOW,
  });
const access = (method: string, params: string | null) =>
  JSON.stringify({ id: 'R1', actor: 'staff', method, tenant_id: 'T1', scope_id: null, params, result_count: 1, on_behalf_of: null, at: NOW });
const parsed = (dataset: string, row: string) => {
  const r = JSON.parse(projectDirectoryLakeRow(dataset, row)) as Record<string, unknown>;
  const json = (k: string) => (typeof r[k] === 'string' ? JSON.parse(r[k] as string) : r[k]);
  return { r, before: json('before'), after: json('after'), params: json('params'), lake: r['_lake'] };
};

describe('the directory lake projection of the admin and access logs (#3481)', () => {
  it('has one entry for every admin action and every access-log method, and none for anything else', () => {
    expect(Object.keys(ADMIN_LOG_LAKE_KEEP).sort()).toEqual([...adminAction.options].sort());
    expect(Object.keys(ACCESS_LOG_LAKE_KEEP).sort()).toEqual([...ACCESS_LOG_METHODS].sort());
  });

  it('keeps no path ending in typed text, a name or an outside identifier, and a slug only where it is a vertical', () => {
    expect(kept().filter(([, p]) => NEVER.includes(leaf(p))).map(([n, p]) => `${n}: ${p}`)).toEqual([]);
    expect(kept().filter(([n, p]) => leaf(p) === 'slug' && !VERTICAL_SLUG.includes(n)).map(([n, p]) => `${n}: ${p}`)).toEqual([]);
  });

  it.each([
    {
      what: 'keeps the named paths of an object, drops the rest, and says which column lost something',
      row: admin('grant', null, { phase: 'intent', principalId: 'P2', node: { tenantId: 'T1', scopeId: 'S1', extra: 'x' }, note: 'typed' }),
      before: null,
      after: { phase: 'intent', principalId: 'P2', node: { tenantId: 'T1', scopeId: 'S1' } },
      dropped: ['after'],
    },
    {
      what: "keeps a scope alarm's prune row with its running total, so a repeated count is recognisable in the lake's copy",
      row: admin('pruneEvents', null, { pruned: 3, drainedBefore: '2026-09-01T00:00:00.000Z', by: 'scope-alarm', at: '2026-09-17T03:00:00.000Z', upTo: 15 }),
      before: null,
      after: { pruned: 3, drainedBefore: '2026-09-01T00:00:00.000Z', by: 'scope-alarm', at: '2026-09-17T03:00:00.000Z', upTo: 15 },
      dropped: [],
    },
    {
      what: 'applies a path through an array to each element, and keeps a value a path ends at whole',
      row: admin('shredSubject', { erasureEpoch: 2, path: 'orchestrated' }, {
        subjectId: 'D1', storeErasures: [{ binding: 'DB', erased: 3, why: 'x' }], verticalRows: [{ entity: 'card', rows: 2 }],
      }),
      before: { erasureEpoch: 2, path: 'orchestrated' },
      after: { subjectId: 'D1', storeErasures: [{ binding: 'DB', erased: 3 }], verticalRows: [{ entity: 'card', rows: 2 }] },
      dropped: ['after'],
    },
    {
      what: 'drops a value that is not the shape its path expects',
      row: admin('grant', null, { phase: 'applied', node: 'not an object' }),
      before: null,
      after: { phase: 'applied', node: null },
      dropped: ['after'],
    },
    {
      what: 'keeps nothing of a column whose action keeps nothing',
      row: admin('setTenantName', null, { name: 'A person' }),
      before: null,
      after: null,
      dropped: ['after'],
    },
    {
      what: 'keeps nothing of an action it has no entry for, a row written by code since removed',
      row: admin('retiredAction', { status: 'a' }, { status: 'b' }),
      before: null,
      after: null,
      dropped: ['before', 'after'],
    },
    {
      what: 'drops nothing when the column holds only what it keeps',
      row: admin('setTenantStatus', { status: 'active' }, { status: 'suspended' }),
      before: { status: 'active' },
      after: { status: 'suspended' },
      dropped: [],
    },
  ])('admin log: $what', ({ row, before, after, dropped }) => {
    const p = parsed('admin_log', row);
    expect({ before: p.before, after: p.after, lake: p.lake }).toEqual({ before, after, lake: { projection: 1, dropped } });
    // The envelope ships as it is.
    expect(p.r).toMatchObject({ id: 'A1', actor: 'staff', tenant_id: 'T1', scope_id: 'S1', vertical: 'todo', on_behalf_of: '{"principal":"P1","tenantId":"T1"}', at: NOW });
  });

  it.each([
    { what: 'a filter keeps its keys', method: 'listScopes', params: '{"tenantId":"T1","status":"active","limit":5}', want: { tenantId: 'T1', status: 'active', limit: 5 }, dropped: [] },
    { what: 'a staff query keeps none of its SQL', method: 'queryScope', params: '{"sql":"SELECT 1"}', want: null, dropped: ['params'] },
    { what: 'a filter drops a key outside the list', method: 'listConnections', params: '{"tenantId":"T1","externalAccountRef":"acct"}', want: { tenantId: 'T1' }, dropped: ['params'] },
    // A cursor is the last row's sort key, and `listHostnames` pages by hostname.
    { what: 'a filter drops its cursor', method: 'listHostnames', params: '{"limit":50,"cursor":"a-hostname.example"}', want: { limit: 50 }, dropped: ['params'] },
    { what: 'params cut mid-JSON at the 500-character cap are dropped', method: 'listScopes', params: '{"tenantId":"T1","sta', want: null, dropped: ['params'] },
    { what: 'a method with no entry keeps nothing', method: 'retiredRead', params: '{"tenantId":"T1"}', want: null, dropped: ['params'] },
    { what: 'no params drops nothing', method: 'listTenants', params: null, want: null, dropped: [] },
  ])('access log: $what', ({ method, params, want, dropped }) => {
    const p = parsed('access_log', access(method, params));
    expect({ params: p.params, lake: p.lake }).toEqual({ params: want, lake: { projection: 1, dropped } });
  });

  it('reads an own __proto__ or constructor key as unnamed, never through the prototype', () => {
    // JSON.parse makes both own keys; built by hand, since an object literal's __proto__ is not one.
    const after = '{"phase":"applied","node":{"tenantId":"T1","__proto__":{"x":{"y":1}},"constructor":"x"},"__proto__":{"a":1}}';
    const row = admin('grant', null, null).replace('"after":null', `"after":${JSON.stringify(after)}`);
    const p = parsed('admin_log', row);
    expect({ after: p.after, lake: p.lake }).toEqual({ after: { phase: 'applied', node: { tenantId: 'T1' } }, lake: { projection: 1, dropped: ['after'] } });
  });

  it('passes every other data set through unchanged', () => {
    const row = '{"day":"2026-11-29","tenant_id":"T1","status":"active","scopes":"[]"}';
    expect(projectDirectoryLakeRow('meter_days', row)).toBe(row);
  });

  it('projects what both lake reads hand a shipper: the outbox and a backfill page', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE _substrat_admin_log (id TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, tenant_id TEXT,
        scope_id TEXT, vertical TEXT, before TEXT, after TEXT, caused_by TEXT, on_behalf_of TEXT, at TEXT NOT NULL);
      ${DIRECTORY_LAKE_DDL}
    `);
    const sql: RedactionSql = (q, params) => {
      const stmt = db.prepare(q);
      return stmt.columns().length > 0 ? stmt.all(...(params as (string | number | null)[])) : (stmt.run(...(params as (string | number | null)[])), []);
    };
    const link = (id: string) =>
      sql(`INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, after, at) VALUES (?, 'staff', 'linkIdentity', 'T1', ?, ?)`, [
        id, JSON.stringify({ provider: 'issuer', externalId: 'sub-at-the-issuer', principal: 'P1' }), NOW,
      ]);
    link('A1'); // before capture: the backfill's
    setDirectoryLakeCapture(sql, ['admin_log'], NOW);
    link('A2'); // after: the trigger's
    const shipped = [...readDirectoryLakeBackfill(sql, 'admin_log', 0, 10).rows, ...readDirectoryOutbox(sql, 10)];
    expect(shipped.map((r) => [r.rowKey, JSON.parse(JSON.parse(r.row).after)])).toEqual([
      ['A1', { provider: 'issuer', principal: 'P1' }],
      ['A2', { provider: 'issuer', principal: 'P1' }],
    ]);
    // The directory keeps the whole row.
    expect(sql(`SELECT after FROM _substrat_admin_log WHERE id = 'A2'`, [])).toEqual([{ after: expect.stringContaining('sub-at-the-issuer') }]);
  });
});
