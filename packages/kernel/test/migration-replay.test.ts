import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATION_REPLAY_API, replayMigrations, type ReplayDatabase, type SqlMigration, type SqlValue } from '../src/index.js';

/**
 * #2321 — the replay `lint:migration-fence` and `substrat push` both run: a vertical's modules,
 * applied in order against an in-memory scope populated before every authored migration, through
 * the fence. Each refusal has its passing twin.
 */
const database = (): ReplayDatabase & { db: DatabaseSync } => {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    exec: (q) => db.exec(q),
    query: <T>(q: string, p: readonly SqlValue[] = []) => db.prepare(q).all(...(p as never[])) as T[],
    run: (q, p = []) => ({ changes: Number(db.prepare(q).run(...(p as never[])).changes) }),
  };
};
const module = (migrations: SqlMigration[], id = 'notes') => ({ manifest: { id }, migrations });
const replay = (migrations: SqlMigration[], opts?: { spineDdl?: string }) => replayMigrations(database(), [module(migrations)], opts);

const INIT: SqlMigration = { version: '0001', sql: 'CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT);' };

describe('replayMigrations', () => {
  it('names its API version, which a caller reaching a kernel it was not built with checks first', () => {
    expect(MIGRATION_REPLAY_API).toBe(1);
  });

  it('refuses an undeclared drop of a table the replay populated, naming the declaration to add', () => {
    const out = replay([INIT, { version: '0002', sql: 'DROP TABLE notes;' }]);
    expect(out.refused).toMatchObject({ key: 'notes@0002', reason: 'data_loss' });
    expect(out.refused!.message).toContain("discards: { 'notes': '<why this data may go>' }");
    expect(out.failed).toBeUndefined();
    expect(out).toMatchObject({ authored: 2, passed: 1 });
  });

  it('passes the same drop when it is declared, and reports the declaration with its reason', () => {
    const out = replay([INIT, { version: '0002', sql: 'DROP TABLE notes;', discards: { notes: 'retired in 0.4' } }]);
    expect(out.refused).toBeUndefined();
    expect(out).toMatchObject({ authored: 2, passed: 2 });
    expect(out.declared).toEqual(['notes@0002 discards notes: retired in 0.4']);
  });

  it('passes an additive migration and a faithful rebuild', () => {
    const out = replay([
      INIT,
      { version: '0002', sql: 'ALTER TABLE notes ADD COLUMN title TEXT;' },
      {
        version: '0003',
        sql: 'CREATE TABLE notes_new (id TEXT PRIMARY KEY, body TEXT NOT NULL, title TEXT); INSERT INTO notes_new SELECT * FROM notes; DROP TABLE notes; ALTER TABLE notes_new RENAME TO notes;',
      },
    ]);
    expect(out).toEqual({ authored: 3, passed: 3, declared: [] });
  });

  it('populates before EVERY authored migration, so a column added later is held too', () => {
    // The column 0002 adds is empty until the replay fills it before 0003; unfilled, dropping it
    // would lose nothing and pass.
    const out = replay([
      INIT,
      { version: '0002', sql: 'ALTER TABLE notes ADD COLUMN title TEXT;' },
      { version: '0003', sql: 'ALTER TABLE notes DROP COLUMN title;' },
    ]);
    expect(out.refused).toMatchObject({ key: 'notes@0003', reason: 'data_loss' });
  });

  const EXTRACT: SqlMigration = { version: '0002', sql: "UPDATE notes SET body = json_extract(body, '$.text');" };

  it('a migration that cannot run on synthetic data is SKIPPED and named, never passed, and the ones after it are judged', () => {
    const out = replay([INIT, EXTRACT, { version: '0003', sql: 'ALTER TABLE notes ADD COLUMN title TEXT;' }]);
    expect(out.refused).toBeUndefined();
    expect(out).toMatchObject({ authored: 3, passed: 2, skipped: [{ key: 'notes@0002', message: expect.stringMatching(/json/i) }] });
    // What a caller from before `skipped` reads: incomplete, not a pass.
    expect(out.failed).toEqual(out.skipped![0]);
    // The scope is populated again after it: a loss in a later migration is refused.
    const lossy = replay([INIT, EXTRACT, { version: '0003', sql: 'DROP TABLE notes;' }]);
    expect(lossy.refused).toMatchObject({ key: 'notes@0003', reason: 'data_loss' });
  });

  it('a skipped migration still makes its schema change, which the next one builds on', () => {
    const out = replay([
      INIT,
      { version: '0002', sql: `ALTER TABLE notes ADD COLUMN title TEXT; ${EXTRACT.sql}` },
      { version: '0003', sql: 'ALTER TABLE notes RENAME COLUMN title TO heading;' },
    ]);
    expect(out).toMatchObject({ authored: 3, passed: 2, skipped: [{ key: 'notes@0002' }] });
  });

  describe('a JSON list column moved into rows', () => {
    const STOPS: SqlMigration = { version: '0001', sql: 'CREATE TABLE stop (id TEXT PRIMARY KEY, items TEXT, extras TEXT);' };
    const TO_ROWS = `
      CREATE TABLE stop_item (id TEXT PRIMARY KEY, stop_id TEXT NOT NULL REFERENCES stop(id), position INTEGER NOT NULL, label TEXT NOT NULL);
      INSERT INTO stop_item (id, stop_id, position, label)
      SELECT lower(hex(randomblob(16))), s.id, je.key, je.value FROM stop s, json_each(s.items) je;
      INSERT INTO stop_item (id, stop_id, position, label)
      SELECT lower(hex(randomblob(16))), s.id, (SELECT COUNT(*) FROM json_each(s.items)) + je.key, je.value
        FROM stop s, json_each(s.extras) je;`;

    it('is replayed on made-up lists, and the replay completes', () => {
      const db = database();
      const out = replayMigrations(db, [
        module([STOPS, { version: '0002', sql: TO_ROWS }, { version: '0003', sql: "ALTER TABLE stop_item ADD COLUMN pace TEXT NOT NULL DEFAULT 'visit';" }]),
      ]);
      expect(out).toEqual({ authored: 3, passed: 3, declared: [] });
      // Each list gave a row, under the stop it belongs to, and the lists are plain text again.
      expect(db.query('SELECT i.position FROM stop_item i JOIN stop s ON s.id = i.stop_id ORDER BY 1')).toEqual([{ position: 0 }, { position: 1 }]);
      expect(db.query('SELECT json_valid(id) AS i, json_valid(items) AS l FROM stop')).toEqual([{ i: 0, l: 0 }]);
    });

    it('is refused when it loses the column it read, and passes with the move declared and verified', () => {
      const sql = `${TO_ROWS} ALTER TABLE stop DROP COLUMN items; ALTER TABLE stop DROP COLUMN extras;`;
      expect(replay([STOPS, { version: '0002', sql }]).refused).toMatchObject({ key: 'notes@0002', reason: 'data_loss' });
      const moves = { 'stop.items': 'stop_item.label', 'stop.extras': 'stop_item.label' };
      expect(replay([STOPS, { version: '0002', sql, moves }])).toMatchObject({ authored: 2, passed: 2 });
    });

    it.each([
      ['a join', 'JOIN people p ON p.id = je.value'],
      ['a WHERE', 'WHERE je.value IN (SELECT id FROM people)'],
    ])('is skipped, not refused, when a declared move keeps only the ids that exist, by %s', (_, only) => {
      const init = { version: '0001', sql: 'CREATE TABLE people (id TEXT PRIMARY KEY); CREATE TABLE stop (id TEXT PRIMARY KEY, people TEXT);' };
      const sql = `CREATE TABLE stop_person (stop_id TEXT, person_id TEXT);
        INSERT INTO stop_person SELECT s.id, je.value FROM stop s, json_each(s.people) je ${only};
        ALTER TABLE stop DROP COLUMN people;`;
      const out = replay([init, { version: '0002', sql, moves: { 'stop.people': 'stop_person.person_id' } }]);
      expect(out.refused).toBeUndefined();
      expect(out).toMatchObject({ authored: 2, passed: 1, skipped: [{ key: 'notes@0002', message: expect.stringMatching(/malformed JSON/i) }] });
      // Undeclared, the drop is a loss whatever the list held.
      expect(replay([init, { version: '0002', sql }]).refused).toMatchObject({ key: 'notes@0002', reason: 'data_loss' });
    });

    it.each([
      ['a DELETE that JSON decides', "DELETE FROM stop WHERE json_extract(items, '$.done') = 1;"],
      ['a DELETE over the elements', 'DELETE FROM stop WHERE id IN (SELECT je.value FROM stop s, json_each(s.items) je);'],
      ['an INSERT OR REPLACE', 'INSERT OR REPLACE INTO stop (id) SELECT je.value FROM stop s, json_each(s.items) je;'],
      ['an upsert', 'INSERT INTO stop (id) SELECT je.value FROM stop s, json_each(s.items) je WHERE true ON CONFLICT (id) DO UPDATE SET items = NULL;'],
      ['a path into the document', "INSERT INTO stop (id) SELECT je.value FROM stop s, json_each(s.items, '$.ids') je;"],
      ['an arrow', "INSERT INTO stop (id) SELECT items ->> 'id' FROM stop;"],
    ])('is not guessed at for %s: skipped, not passed', (_, sql) => {
      expect(replay([STOPS, { version: '0002', sql }])).toMatchObject({ authored: 2, passed: 1, skipped: [{ key: 'notes@0002' }] });
    });
  });

  it('builds the spine first when given one, so an authored read of it replays', () => {
    const reads: SqlMigration = { version: '0002', sql: 'INSERT INTO notes (id, body) SELECT id, kind FROM _substrat_things;' };
    // Not on empty tables either, so the replay stops there: nothing after it is judged.
    const without = replay([INIT, reads, { version: '0003', sql: 'DROP TABLE notes;' }]);
    expect(without).toMatchObject({ authored: 3, passed: 1, failed: { message: expect.stringMatching(/no such table: _substrat_things/) } });
    expect(without.skipped).toBeUndefined();
    expect(replay([INIT, reads], { spineDdl: 'CREATE TABLE _substrat_things (id TEXT, kind TEXT);' })).toMatchObject({ passed: 2 });
  });

  it('turns foreign keys and CHECKs off, since a made-up value satisfies neither', () => {
    const out = replay([
      { version: '0001', sql: 'CREATE TABLE a (id TEXT PRIMARY KEY); CREATE TABLE b (a_id TEXT REFERENCES a(id), n INTEGER CHECK (n < 0));' },
      { version: '0002', sql: 'ALTER TABLE b ADD COLUMN m TEXT;' },
    ]);
    expect(out).toMatchObject({ passed: 2 });
    expect(out.failed).toBeUndefined();
  });

  it('runs the derived index DDL too, unfenced, and counts only authored migrations', () => {
    const TICKET: SqlMigration = { version: '0001', sql: 'CREATE TABLE ticket (id TEXT PRIMARY KEY, title TEXT, status TEXT, created_at TEXT);' };
    const manifest = {
      id: 'helpdesk',
      searchables: [{ entityType: 'ticket', fields: ['title'], table: 'ticket', idColumn: 'id', tokenizer: 'unicode61' }],
      lists: [{ entityType: 'ticket', sortable: ['created_at', 'id'], filterable: ['status'], table: 'ticket', idColumn: 'id' }],
    };
    const db = database();
    const out = replayMigrations(db, [{ manifest, migrations: [TICKET, { version: '0002', sql: 'ALTER TABLE ticket ADD COLUMN body TEXT;' }] }] as never);
    expect(out).toEqual({ authored: 2, passed: 2, declared: [] });
    // The derived DDL ran: the search index exists.
    expect(db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE name LIKE '_substrat_search_%'").length).toBeGreaterThan(0);
  });

  it('gives each column a value its declared type stores, so a STRICT table with a BLOB column replays complete', () => {
    const out = replay([
      { version: '0001', sql: 'CREATE TABLE f (id TEXT PRIMARY KEY, data BLOB, n INTEGER, r REAL, x ANY) STRICT;' },
      { version: '0002', sql: 'ALTER TABLE f ADD COLUMN note TEXT;' },
      { version: '0003', sql: 'ALTER TABLE f DROP COLUMN data;' },
    ]);
    // The blob was held, so dropping it is a loss — refused, not a failure to populate.
    expect(out.failed).toBeUndefined();
    expect(out.refused).toMatchObject({ key: 'notes@0003', reason: 'data_loss' });
    expect(out.refused!.message).toContain('column f.data held 1 value(s) and is gone');
  });

  it('refuses ATTACH, so the replay never creates a file — and an ATTACH smuggling a drop is refused too', () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-replay-attach-'));
    const file = join(dir, 'leak.db');
    const out = replay([
      INIT,
      { version: '0002', sql: `ATTACH DATABASE '${file}' AS x; CREATE TABLE x.leak (a TEXT); INSERT INTO x.leak VALUES ('hi');` },
    ]);
    expect(out.refused).toMatchObject({ key: 'notes@0002', reason: 'migration_attach' });
    expect(existsSync(file)).toBe(false);
    const smuggled = replay([INIT, { version: '0002', sql: `ATTACH DATABASE ':memory:' AS x; DROP TABLE main.notes;` }]);
    expect(smuggled.refused).toMatchObject({ key: 'notes@0002', reason: 'migration_attach' });
  });

  it('tells a caller which migration is about to run, so it can bound each one', () => {
    const seen: [string, boolean][] = [];
    const manifest = { id: 'helpdesk', lists: [{ entityType: 't', sortable: ['id'], filterable: [], table: 't', idColumn: 'id' }] };
    replayMigrations(database(), [{ manifest, migrations: [{ version: '0001', sql: 'CREATE TABLE t (id TEXT);' }] }] as never, {
      onMigration: (key, authored) => seen.push([key, authored]),
    });
    expect(seen[0]).toEqual(['helpdesk@0001', true]);
    expect(seen.slice(1).every(([, authored]) => !authored)).toBe(true);
    expect(seen.length).toBeGreaterThan(1);
  });

  it('replays modules in order, each judged under its own key', () => {
    const out = replayMigrations(database(), [
      module([INIT]),
      module([{ version: '0001', sql: 'CREATE TABLE tags (id TEXT);' }, { version: '0002', sql: 'DELETE FROM tags;' }], 'tags'),
    ]);
    expect(out.refused).toMatchObject({ key: 'tags@0002' });
    expect(out).toMatchObject({ authored: 3, passed: 2 });
  });

  describe('an index or a trigger a migration loses', () => {
    const HELD: SqlMigration = {
      version: '0001',
      sql: `CREATE TABLE notes (id TEXT PRIMARY KEY, body TEXT, slug TEXT UNIQUE);
        CREATE UNIQUE INDEX notes_body ON notes (body);
        CREATE TRIGGER notes_kept BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'kept'); END;`,
    };
    const COPY = 'CREATE TABLE notes_new (id TEXT PRIMARY KEY, body TEXT, slug TEXT UNIQUE); INSERT INTO notes_new SELECT * FROM notes;';
    const SWAP = 'DROP TABLE notes; ALTER TABLE notes_new RENAME TO notes;';
    const TRIGGER = "CREATE TRIGGER notes_kept BEFORE DELETE ON notes BEGIN SELECT RAISE(ABORT, 'kept'); END;";
    const INDEX = 'CREATE UNIQUE INDEX notes_body ON notes (body);';
    const lostIndex = { key: 'notes@0002', type: 'index', unique: true, name: 'notes_body', table: 'notes' };
    const lostTrigger = { key: 'notes@0002', type: 'trigger', unique: false, name: 'notes_kept', table: 'notes' };
    const lostBy = (...sql: string[]) =>
      replay([HELD, ...sql.map((text, i) => ({ version: `000${i + 2}`, sql: text }))]);

    it('is listed when a rebuild keeps every row and does not make it again, and the fence still passes it', () => {
      const out = lostBy(`${COPY} ${SWAP}`);
      expect(out).toMatchObject({ authored: 2, passed: 2 });
      expect(out.lostObjects).toEqual([lostIndex, lostTrigger]);
    });

    it('is listed when IF NOT EXISTS skipped it, the name still being held by the table renamed away', () => {
      const out = lostBy(`ALTER TABLE notes RENAME TO notes_old; ${COPY.replaceAll('notes_new', 'notes').replace('FROM notes', 'FROM notes_old')}
        CREATE UNIQUE INDEX IF NOT EXISTS notes_body ON notes (body); DROP TABLE notes_old; ${TRIGGER}`);
      expect(out.lostObjects).toEqual([lostIndex]);
    });

    it.each([
      ['made again in the rebuild', [`${COPY} ${SWAP} ${INDEX} ${TRIGGER}`]],
      ['made again under another name', [`${COPY} ${SWAP} CREATE UNIQUE INDEX "notes_body_2" ON "notes"(body); ${TRIGGER}`]],
      ['made again by a later migration', [`${COPY} ${SWAP} ${TRIGGER}`, INDEX]],
      ['dropped by name in the rebuild', [`drop index if exists main."notes_body"; -- not used\n DROP TRIGGER [Notes_Kept]; ${COPY} ${SWAP}`]],
      ['dropped by name in a later migration', [`${COPY} ${SWAP} ${TRIGGER}`, 'DROP INDEX IF EXISTS notes_body;']],
      ['on a table that was renamed', ['ALTER TABLE notes RENAME TO memos;']],
    ])('is not listed when %s', (_, sql) => {
      const out = lostBy(...sql);
      expect(out.passed).toBe(sql.length + 1);
      expect(out).not.toHaveProperty('lostObjects');
    });

    it('is still a loss when the name comes back on another table, or another name without its UNIQUE', () => {
      expect(lostBy(`${COPY} ${SWAP} ${TRIGGER} CREATE TABLE other (body TEXT); CREATE UNIQUE INDEX notes_body ON other (body);`).lostObjects).toEqual([lostIndex]);
      expect(lostBy(`${COPY} ${SWAP} ${TRIGGER} CREATE INDEX notes_text ON notes (body);`).lostObjects).toEqual([lostIndex]);
    });

    it.each([
      ['is not UNIQUE any more', 'CREATE INDEX notes_body ON notes (body);'],
      ['is UNIQUE on another column', 'CREATE UNIQUE INDEX notes_body ON notes (slug);'],
    ])('is still a loss when the index made again under its name %s', (_, index) => {
      expect(lostBy(`${COPY} ${SWAP} ${TRIGGER} ${index}`).lostObjects).toEqual([lostIndex]);
      expect(lostBy(`DROP INDEX notes_body; ${COPY} ${SWAP} ${TRIGGER} ${index}`)).not.toHaveProperty('lostObjects');
    });

    it('is listed when dropped by name and made again on the old table, before the rebuild drops it', () => {
      expect(lostBy(`DROP INDEX notes_body; ${INDEX} ${COPY} ${SWAP} ${TRIGGER}`).lostObjects).toEqual([lostIndex]);
    });

    it('is listed when the rebuild is split over two migrations, by the one that dropped the table', () => {
      const split = (second: string) =>
        replay([
          HELD,
          { version: '0002', sql: `${COPY} DROP TABLE notes;`, moves: { notes: 'notes_new' } },
          { version: '0003', sql: `ALTER TABLE notes_new RENAME TO notes; ${TRIGGER} ${second}` },
        ]);
      expect(split('')).toMatchObject({ passed: 3, lostObjects: [lostIndex] });
      expect(split(INDEX)).not.toHaveProperty('lostObjects');
    });

    it('is not owed by a later table of the same name, once its own was discarded', () => {
      const out = replay([
        HELD,
        { version: '0002', sql: 'DROP TABLE notes;', discards: { notes: 'retired' } },
        { version: '0003', sql: 'CREATE TABLE notes (id TEXT PRIMARY KEY);' },
      ]);
      expect(out.passed).toBe(3);
      expect(out).not.toHaveProperty('lostObjects');
    });

    it('is listed for a migration that was skipped, and not at all by a replay that stopped', () => {
      const skipped = lostBy(`${COPY} ${SWAP} ${TRIGGER} UPDATE notes SET body = json_extract(body, '$.text');`);
      expect(skipped).toMatchObject({ skipped: [{ key: 'notes@0002' }], lostObjects: [lostIndex] });
      expect(lostBy(`${COPY} ${SWAP}`, 'DROP TABLE notes;')).not.toHaveProperty('lostObjects');
    });
  });
});
