/** The tables, indexes, triggers and views a scope should have, against the ones it holds (`schema-objects.ts`). */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { DumpObjectRow } from '@substrat-run/contracts';
import { compareAppliedSchema, SCHEMA_OBJECTS_QUERY } from '../src/index.js';

const step = (version: string, sql: string) => ({ moduleId: '@test/m', version, sql });
const open = (sql = '') => {
  const db = new DatabaseSync(':memory:');
  db.exec(sql);
  return { exec: (q: string) => db.exec(q), query: <T>(q: string) => db.prepare(q).all() as T[] };
};
const held = (sql: string) => open(sql).query<DumpObjectRow>(SCHEMA_OBJECTS_QUERY);

const TABLE = 'CREATE TABLE side (id TEXT PRIMARY KEY, owner TEXT, body TEXT UNIQUE);';
const PLAIN = 'CREATE INDEX a_plain ON side (owner);';
const UNIQUE = 'CREATE UNIQUE INDEX z_unique ON side (owner) WHERE body > 1;';
const GUARD = "CREATE TRIGGER z_guard BEFORE UPDATE ON side BEGIN SELECT RAISE(ABORT, 'append-only'); END;";
const WRITES = 'CREATE TRIGGER b_writes AFTER INSERT ON side BEGIN UPDATE side SET body = owner; END;';
const VIEW = 'CREATE VIEW seen AS SELECT id FROM side;';
const STEPS = [step('0001', TABLE + PLAIN + UNIQUE + GUARD), step('0002', WRITES + VIEW)];
const ALL = TABLE + PLAIN + UNIQUE + GUARD + WRITES + VIEW;
const at = (kind: string, name: string) => ({ kind, name, table: 'side' });
const view = { kind: 'view', name: 'seen', table: 'seen' };

describe('a scope’s indexes and triggers against its applied migrations', () => {
  it('names what is missing, the ones that hold a rule first', () => {
    expect(compareAppliedSchema(open(), { steps: STEPS, actual: held(TABLE) })).toEqual({
      checked: true,
      expected: 6,
      missing: [at('unique index', 'z_unique'), at('guard trigger', 'z_guard'), at('trigger', 'b_writes'), view, at('index', 'a_plain')],
      different: [],
      extra: [],
    });
  });

  it.each([
    ['as made', ALL, [], []],
    ['written another way', ALL.replace(PLAIN, 'create index if not exists A_PLAIN\n  on side( owner ) -- by owner\n;'), [], []],
    ['on another column', ALL.replace(PLAIN, 'CREATE INDEX a_plain ON side (body);'), [at('index', 'a_plain')], []],
    ['with another operator', ALL.replace('body > 1', 'body < 1'), [at('unique index', 'z_unique')], []],
    ['with another literal', ALL.replace("'append-only'", "'Append-only'"), [at('guard trigger', 'z_guard')], []],
    ['with another view', ALL.replace('SELECT id', 'SELECT body'), [view], []],
    ['with another column', ALL.replace('owner TEXT,', 'owner TEXT, more TEXT,'), [], []],
    ['beside one of its own', `${ALL}CREATE INDEX own ON side (body);`, [], [at('index', 'own')]],
    ['beside a runtime’s table', `${ALL}CREATE TABLE _cf_KV (k); CREATE TABLE _litestream_seq (id);`, [], []],
    ['beside the kernel’s', `${ALL}CREATE INDEX _substrat_list_x ON side (body);`, [], []],
  ])('compares definitions: a scope that holds them %s', (_, sql, different, extra) => {
    expect(compareAppliedSchema(open(), { steps: STEPS, actual: held(sql) })).toMatchObject({ missing: [], different, extra });
  });

  it('names a table first', () => {
    expect(compareAppliedSchema(open(), { steps: STEPS, actual: [] })).toMatchObject({ missing: { 0: at('table', 'side'), length: 6 } });
  });

  it('expects nothing a later applied migration dropped by name', () => {
    const steps = [...STEPS, step('0003', 'DROP INDEX a_plain;')];
    expect(compareAppliedSchema(open(), { steps, actual: held(ALL.replace(PLAIN, '')) })).toMatchObject({ expected: 5, missing: [] });
  });

  it.each([
    ['fails', 'CREATE INDEX nope ON absent (id);', /absent/],
    ['reaches a file', "/* x */ ATTACH ':memory:' AS other;", /attaches/],
  ])('claims nothing when a migration %s', (_, sql, message) => {
    expect(compareAppliedSchema(open(), { steps: [...STEPS, step('0003', sql)], actual: [] })).toEqual({
      checked: false,
      key: '@test/m@0003',
      message: expect.stringMatching(message),
    });
  });

  it('builds the platform’s tables first, for a migration that reads them', () => {
    const steps = [step('0001', `${TABLE} INSERT INTO side (id) SELECT id FROM _substrat_x; ${PLAIN}`)];
    const input = { steps, actual: held(TABLE + PLAIN) };
    expect(compareAppliedSchema(open(), input)).toMatchObject({ checked: false });
    expect(compareAppliedSchema(open(), { ...input, spineDdl: 'CREATE TABLE _substrat_x (id TEXT);' })).toMatchObject({ checked: true, missing: [] });
  });
});
