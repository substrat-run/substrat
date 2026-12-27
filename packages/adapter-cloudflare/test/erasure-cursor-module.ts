import { moduleManifest } from '@substrat-run/contracts';
import type { ModuleRegistration } from '@substrat-run/kernel';

/**
 * A module whose erasure hook runs a read through `ctx.sql.exec` and never reads it to its end, so
 * its statement is still open when the erasure goes on (capture-catchup.test.ts).
 */
export const erasureCursorMod: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: '@test/erasure-cursor',
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    entitlementKey: 'erasure-cursor',
    // What `manifestEntities` writes for a model of one table (written out: this package has no zod).
    attachmentTargets: [],
    liveTargets: [],
    searchables: [],
    entityRelations: [],
    erasure: {
      tables: ['ec_notes'],
      entities: [{ entityType: 'ecnote', table: 'ec_notes', mode: 'custom', fields: [{ name: 'body', blank: null }] }],
    },
  }),
  migrations: [{ version: '0001', sql: 'CREATE TABLE ec_notes (id TEXT PRIMARY KEY, body TEXT);' }],
  onSubjectErased: (ctx) => {
    ctx.sql.exec('SELECT id FROM ec_notes');
  },
};
