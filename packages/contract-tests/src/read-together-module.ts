/** The fixture behind `readTogetherContractSuite`: one read of each kind a batch treats differently. */
import { z } from 'zod';
import { moduleManifest, pageVisible, permissionKey, type Page } from '@substrat-run/contracts';
import { assertAllowed, type ModuleRegistration, type OperationContext, type OperationHandler } from '@substrat-run/kernel';
import { testOperations } from './test-operations.js';

export const READ_TOGETHER_USE = permissionKey.parse('together:use');
export const READ_TOGETHER_NEVER = permissionKey.parse('together:never');

type Query = { limit?: number; cursor?: string };
type Row = { id: string; hidden: number };

const visible = async (ctx: OperationContext, query: Query): Promise<Page<Row>> => {
  assertAllowed(await ctx.check(READ_TOGETHER_USE));
  return pageVisible<Row>(
    (params) => ctx.page<Row>('togethernote', { ...query, ...params }),
    query,
    (row) => row.hidden === 0,
    { continuation: ctx.pageContinuation('togethernote:visible', {}) },
  );
};

/** Bound without a declaration, as a fixture's operations are, so each states its own types. */
const op = <I, O>(handler: (ctx: OperationContext, input: I) => Promise<O>) => handler as unknown as OperationHandler<never, unknown>;

export const readTogetherMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/read-together',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [
      { key: 'together:use', description: 'read and write the fixture notes' },
      { key: 'together:never', description: 'granted to nobody' },
    ],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'together',
    lists: [{ entityType: 'togethernote', sortable: ['id'], filterable: [], table: 'together_notes', idColumn: 'id' }],
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE together_notes (id TEXT PRIMARY KEY, hidden INTEGER NOT NULL);' }],
  ...testOperations(
    {
      'together/add': op(async (ctx, { first, count, hidden }: { first: number; count: number; hidden?: boolean }) => {
        ctx.sql.exec(
          `WITH RECURSIVE n(x) AS (SELECT ? UNION ALL SELECT x + 1 FROM n WHERE x + 1 < ?)
           INSERT INTO together_notes (id, hidden) SELECT printf('%06d', x), ? FROM n`,
          [first, first + count, hidden ? 1 : 0],
        );
      }),
      'together/list': op(async (ctx, query: Query) => ctx.page<Row>('togethernote', query)),
      'together/list-visible': op(visible),
      // Puts the walk's own cursor in an answer that is no page, where a batch cannot keep it alive.
      'together/first-visible': op(async (ctx, query: Query) => {
        const page = await visible(ctx, query);
        return { first: page.entries[0]?.id ?? null, next: page.nextCursor };
      }),
      'together/count': op(async (ctx, _input: { label: string }) => ({
        n: ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM together_notes')[0]!.n,
      })),
      // Allowed by `together:use` held on this one record, and by nothing narrower: a per-entity grant (#4586).
      'together/entity-note': op(async (ctx) => {
        assertAllowed(await ctx.check(READ_TOGETHER_USE, { entityType: 'togethernote', entityId: '000001' }));
        return { ok: true };
      }),
      'together/clock': op(async (ctx) => ({ at: ctx.now() })),
      // Two runs over the same data may differ (#4361 row 6: a read the live filter must poll).
      'together/shuffled': op(async (ctx) => ({
        first: ctx.sql.query<{ id: string }>('SELECT id FROM together_notes ORDER BY random() LIMIT 1')[0]?.id ?? null,
      })),
      'together/refused': op(async (ctx) => {
        assertAllowed(await ctx.check(READ_TOGETHER_NEVER));
        return {};
      }),
      // A read that records that it was read.
      'together/noted': op(async (ctx) => {
        ctx.sql.exec("INSERT INTO together_notes (id, hidden) VALUES ('noted', 0)");
        return { ok: true };
      }),
    },
    { inputs: { 'together/count': z.object({ label: z.string() }) } as never },
  ),
};
