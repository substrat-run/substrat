import type { SqlMigration } from '@substrat-run/kernel';

// ============================================================================
// The app's OWN tables, prefixed `app_` so they can never collide with another module's. Ids are
// TEXT (ULIDs), timestamps ISO-8601 TEXT, money and decimals TEXT — never a float, never a native
// DATE. Migrations are append-only and ordered: once a version has shipped, you add a new one,
// you never edit it.
// ============================================================================
export const blankAppMigrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `
      CREATE TABLE app_notes (
        id          TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        created_at  TEXT NOT NULL
      );
    `,
  },
];
