/**
 * What the fixture declares: who may build in the studio, as data, and the one operation the platform asks.
 *
 * The app OFFERS `@substrat/studio.builder@1` (D-94): `studio/may-build` answers whether a login that signed in at
 * this app's issuer may build for a scope it holds. The answer is a row in `builders`, written by an admin; no row, no
 * building. Nothing here is a production rule: this is a test fixture.
 *
 * It also offers `@fixture/shelf@1`, one read of a fixed list. A plugin built for a scope must use a contract the
 * scope's app offers, and the studio leaves out the one the platform itself calls, so without this nothing could be built.
 */
import { appContractsOf, defineEntities, defineOperations, emitModel, STUDIO_BUILDER_CONTRACT, STUDIO_BUILDER_MEMBER, studioBuilderInput, studioBuilderOutput, z } from '@substrat-run/contracts';

export const builderEntities = defineEntities({
  /** A login let build here: the issuer and subject exactly as the issuer the scope signs in at proves them. */
  builder: {
    table: 'builders',
    primaryKey: ['id'],
    fields: z.object({ id: z.string(), issuer: z.string(), sub: z.string(), added_at: z.string() }),
  },
});

export const BUILDER_PERMISSIONS = ['builders:manage', 'builders:read', 'shelf:read', 'studio:answer'] as const;

const login = z.object({ issuer: z.string().min(1), sub: z.string().min(1) });

export const builderOperations = defineOperations(builderEntities, BUILDER_PERMISSIONS)({
  'builders/allow': {
    summary: 'Let a login build in the studio for the scopes of this app',
    permission: 'builders:manage',
    input: login,
    output: builderEntities.builder.fields,
    http: { method: 'POST', path: '/builders' },
    emits: {
      entity: 'builder',
      entityIdFrom: 'id',
      type: 'builders.allowed',
      schemaVersion: 1,
      // The event names the row, never the login: a login is a person's.
      piiClass: 'none',
      payload: ['id'],
    },
  },

  'builders/remove': {
    summary: 'Stop letting a login build; the platform asks again within five minutes',
    permission: 'builders:manage',
    input: login,
    output: z.object({ removed: z.boolean(), id: z.string() }),
    http: { method: 'POST', path: '/builders/remove' },
    emits: {
      entity: 'builder',
      entityIdFrom: 'id',
      type: 'builders.removed',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id'],
    },
  },

  'builders/read': {
    summary: 'The logins let build here',
    permission: 'builders:read',
    input: z.object({}),
    output: z.object({ builders: z.array(builderEntities.builder.fields) }),
    http: { method: 'GET', path: '/builders' },
  },

  /** What a plugin reads (`@fixture/shelf@1`): a fixed list, so it needs no table and holds nothing of anybody's. */
  'shelf/list': {
    summary: 'The things on this place’s shelf: a fixed list, the same everywhere',
    permission: 'shelf:read',
    query: true,
    input: z.object({}),
    output: z.object({ things: z.array(z.object({ id: z.string(), name: z.string(), count: z.number().int() })) }),
    http: { method: 'GET', path: '/shelf' },
  },

  // The offered member. Asked by the platform alone, as this module's system principal: no `http`, no person holds the key.
  'studio/may-build': {
    summary: 'Whether a login may build in the studio for a scope this app holds (@substrat/studio.builder@1)',
    permission: 'studio:answer',
    input: studioBuilderInput,
    output: studioBuilderOutput,
  },
});

/** The contract a plugin built for a scope of this app uses. */
export const SHELF_CONTRACT = '@fixture/shelf@1';

/** What this app offers: the platform's question, and the shelf, one member each. */
export const builderContracts = appContractsOf(builderOperations, {
  offers: {
    [STUDIO_BUILDER_CONTRACT]: { operations: { [STUDIO_BUILDER_MEMBER]: 'studio/may-build' } },
    [SHELF_CONTRACT]: { operations: { list: 'shelf/list' } },
  },
});

/** The emitted model `substrat surface` re-emits model.json from (D-76). */
export const builderModel = emitModel(builderEntities, { operations: builderOperations, appContracts: builderContracts });
