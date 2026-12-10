import type { SqlMigration } from '@substrat-run/kernel';

// ============================================================================
// Start's own tables, prefixed `start_`. Ids are ULIDs as TEXT, timestamps ISO-8601
// TEXT, money decimal TEXT. Append-only and ordered: once a version has shipped,
// add a new one, never edit it.
//
// Four of these tables are not entities: they are keyed by an hour, a day or a
// visitor's daily hash, nothing points at a row of them, and no event is about one.
// ============================================================================

export const startMigrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `
      CREATE TABLE start_dialoger (
        id           TEXT PRIMARY KEY,
        startad      TEXT NOT NULL,
        lage         TEXT NOT NULL CHECK (lage IN ('ai','guidad')),
        status       TEXT NOT NULL CHECK (status IN ('oppen','utkast-klart','overtagen','utgangen')),
        sprak        TEXT NOT NULL CHECK (sprak IN ('sv','en')),
        turer        INTEGER NOT NULL DEFAULT 0,
        guidat_skal  TEXT CHECK (guidat_skal IN ('besokargrans','timkvot','dygnstak','turer','modellfel')),
        nyckel_hash  TEXT NOT NULL
      );
      CREATE TABLE start_utkast (
        id            TEXT PRIMARY KEY,
        dialog_id     TEXT NOT NULL UNIQUE REFERENCES start_dialoger(id),
        titel         TEXT,
        arbetssatt    TEXT NOT NULL DEFAULT '',
        roller        TEXT NOT NULL DEFAULT '',
        regler        TEXT NOT NULL DEFAULT '',
        kopplingar    TEXT NOT NULL DEFAULT '',
        nasta_ar      TEXT NOT NULL DEFAULT '',
        skiss         TEXT NOT NULL DEFAULT '{"steg":[],"roller":[]}',
        version       INTEGER NOT NULL DEFAULT 1,
        dela_hash     TEXT,
        overtagen_av  TEXT,
        overtagen_at  TEXT,
        gar_ut        TEXT NOT NULL,
        uppdaterad    TEXT NOT NULL
      );
      CREATE UNIQUE INDEX start_utkast_dela ON start_utkast (dela_hash) WHERE dela_hash IS NOT NULL;
      CREATE INDEX start_utkast_ogripna ON start_utkast (gar_ut) WHERE overtagen_av IS NULL;
      CREATE INDEX start_utkast_agare ON start_utkast (overtagen_av, id) WHERE overtagen_av IS NOT NULL;
      CREATE TABLE start_turer (
        dialog_id  TEXT NOT NULL REFERENCES start_dialoger(id),
        seq        INTEGER NOT NULL,
        sida       TEXT NOT NULL CHECK (sida IN ('besokare','assistent','guide')),
        text       TEXT NOT NULL,
        skapad     TEXT NOT NULL,
        PRIMARY KEY (dialog_id, seq)
      );
      CREATE TABLE start_timkvot (
        timme    TEXT PRIMARY KEY,
        ai       INTEGER NOT NULL DEFAULT 0,
        guidade  INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE start_dygnskostnad (
        dag          TEXT PRIMARY KEY,
        kostnad_usd  TEXT NOT NULL DEFAULT '0',
        kostnad_sek  TEXT NOT NULL DEFAULT '0',
        anrop        INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE start_besokarkvot (
        besokare_hash  TEXT NOT NULL,
        dag            TEXT NOT NULL,
        antal          INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (besokare_hash, dag)
      );
      CREATE TABLE start_dygnssalt (
        dag   TEXT PRIMARY KEY,
        salt  TEXT NOT NULL
      );
    `,
  },
];
