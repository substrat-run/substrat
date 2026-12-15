/**
 * The fixture behind `delegationCeilingContractSuite` (#3161): two keys a person holds, and
 * operations that ask for each in the ways a ceiling has to reach — a plain check, a check after a
 * write, the grant-scoped read behind a filtered list, and `ctx.canAssign`'s bound — and one whose
 * every run answers differently, so a replay can be told from a fresh run. It declares one peer,
 * allowlisted for nothing, whose admission a person's call arriving through it must pass.
 *
 * #3176: `ceiling/note` emits about a note twice, once inside `ctx.atomic`, and a consumer of that
 * event emits about the same note in turn: what a delegated call's spine record must reach, and
 * what it must not.
 */
import { z } from 'zod';
import { defineEntities, defineOperations, manifestOperations, moduleManifest, permissionKey, type DomainEvent } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, type ModuleRegistration, type OperationContext } from '@substrat-run/kernel';

export const DELEGATION_CEILING_MODULE_ID = '@test/delegation-ceiling';
export const CEILING_A = permissionKey.parse('ceiling:a');
export const CEILING_B = permissionKey.parse('ceiling:b');
export const CEILING_ENTITY = 'ceiling_thing';
/** The declared peer a person's call may arrive through, and the one key it is seated with. */
export const CEILING_PEER = 'ceiling-peer';
export const CEILING_PEER_KEY = permissionKey.parse('ceiling:peer');
/** #3176: what `ceiling/note` emits (twice), and what the consumer of that emits in turn. */
export const CEILING_NOTED = 'ceiling.noted';
export const CEILING_ECHOED = 'ceiling.echoed';
export const CEILING_NOTE_ENTITY = 'ceiling_note';

const entities = defineEntities({});
const ok = z.object({ ok: z.boolean() });

const ceilingOperations = defineOperations(entities, ['ceiling:a', 'ceiling:b'] as const)({
  'ceiling/a': { summary: 'Asks for A', permission: 'ceiling:a', output: ok },
  'ceiling/b': { summary: 'Asks for B', permission: 'ceiling:b', output: ok },
  'ceiling/a-then-b': { summary: 'Asks for A, writes a row, then asks for B', permission: 'ceiling:a', output: ok },
  'ceiling/mark': { summary: 'Asks for A and writes a row: each run answers a new count', permission: 'ceiling:a', output: z.object({ rows: z.number() }) },
  'ceiling/rows': { summary: 'How many rows `a-then-b` left', permission: 'ceiling:a', output: z.object({ rows: z.number() }) },
  'ceiling/granted-b': {
    summary: 'The grant-scoped read a filtered list makes, over B',
    permission: 'ceiling:a',
    output: z.object({ kind: z.string(), ids: z.array(z.string()).optional() }),
  },
  'ceiling/can-assign': {
    summary: 'Whether the caller may hand on a role holding A and B',
    permission: 'ceiling:a',
    output: z.object({ covered: z.boolean(), missing: z.array(z.string()) }),
  },
  'ceiling/mint': { summary: 'Asks for A and mints a capability carrying A on one entity', permission: 'ceiling:a', output: ok },
  'ceiling/note': {
    summary: 'Asks for A and emits about a note, once directly and once inside ctx.atomic',
    permission: 'ceiling:a',
    input: z.object({ id: z.string() }),
    output: ok,
  },
});

const noteEvent = (type: string, id: string) =>
  ({ type, schemaVersion: 1, entity: { entityType: CEILING_NOTE_ENTITY, entityId: id }, piiClass: 'none', payload: { id } }) as const;

/** The tenant role the suite seats the person in: both keys. */
export const CEILING_ROLE = 'ceiling-both';

export const delegationCeilingMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: DELEGATION_CEILING_MODULE_ID,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    ...manifestOperations(ceilingOperations, {
      permissions: {
        'ceiling:a': 'the delegated key',
        'ceiling:b': 'a key the person holds and did not delegate',
        'ceiling:peer': 'the declared peer\'s seat, which its switch moves; no operation checks it',
      },
      consumes: [{ type: CEILING_NOTED, schemaVersion: 1 }],
    }),
    peers: [{ vertical: CEILING_PEER, operations: [], permissions: [CEILING_PEER_KEY] }],
    attachmentTargets: [],
    entitlementKey: 'delegation-ceiling',
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE ceiling_rows (id INTEGER PRIMARY KEY AUTOINCREMENT);' }],
  ...operationsFor(ceilingOperations)({
    'ceiling/a': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_A));
      return { ok: true };
    },
    'ceiling/b': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_B));
      return { ok: true };
    },
    'ceiling/a-then-b': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_A));
      ctx.sql.exec('INSERT INTO ceiling_rows DEFAULT VALUES', []);
      assertAllowed(await ctx.check(CEILING_B));
      return { ok: true };
    },
    'ceiling/mark': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_A));
      ctx.sql.exec('INSERT INTO ceiling_rows DEFAULT VALUES', []);
      const [row] = ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM ceiling_rows', []);
      return { rows: Number(row?.n ?? 0) };
    },
    'ceiling/rows': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_A));
      const [row] = ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM ceiling_rows', []);
      return { rows: Number(row?.n ?? 0) };
    },
    'ceiling/granted-b': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_A));
      const page = await ctx.grantedEntities(CEILING_B, CEILING_ENTITY);
      return page.kind === 'ids' ? { kind: page.kind, ids: page.ids } : { kind: page.kind };
    },
    'ceiling/can-assign': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_A));
      const { covered, missing } = await ctx.canAssign(CEILING_ROLE);
      return { covered, missing: [...missing] };
    },
    'ceiling/mint': async (ctx) => {
      assertAllowed(await ctx.check(CEILING_A));
      await ctx.capabilities.mint({ entity: { entityType: CEILING_ENTITY, entityId: 'shared' }, permissions: [CEILING_A] });
      return { ok: true };
    },
    'ceiling/note': async (ctx, { id }) => {
      assertAllowed(await ctx.check(CEILING_A));
      ctx.emit(noteEvent(CEILING_NOTED, id));
      await ctx.atomic(async () => ctx.emit(noteEvent(CEILING_NOTED, id)));
      return { ok: true };
    },
  }),
  consumers: {
    [CEILING_NOTED]: (ctx: OperationContext, event: DomainEvent) => {
      ctx.emit(noteEvent(CEILING_ECHOED, event.entity.entityId));
    },
  },
};
