import Database from 'better-sqlite3';
import { ulid } from '@substrat-run/kernel';
import { scopeId } from '@substrat-run/contracts';
import { expect, it } from 'vitest';
import { holdsToHandOut } from '../src/left-copy.js';
import { otherScriptHoldingRows } from '../src/scope-scripts.js';
import type { VerticalClient } from '../src/index.js';

/** A script's store as the client reaches it, over a database of its own, and the schema reads made of it. */
const storeOf = (ddl: string) => {
  const db = new Database(':memory:');
  db.exec(ddl);
  const schemaReads: string[] = [];
  const names = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
  const client = {
    listScopeTables: async () => names().map((name) => ({ name, rowCount: db.prepare(`SELECT count(*) FROM "${name}"`).pluck().get() as number, system: false })),
    queryScope: async (_: string, { sql }: { sql: string }) => {
      schemaReads.push(sql);
      const read = db.prepare(sql);
      return { columns: read.columns().map((c) => c.name), rows: read.raw().all() };
    },
  } as unknown as VerticalClient;
  return { client, schemaReads };
};
const INDEX = 'CREATE VIRTUAL TABLE catalog USING fts5(title);';
const NAMED_ALIKE = ['', '_data', '_idx', '_content', '_docsize', '_config'].map((of) => `CREATE TABLE catalog${of} (v TEXT);`).join('');
const sid = scopeId.parse(ulid());
const once = <T>(fn: () => Promise<T>) => fn();

it.each<[string, string, boolean, number]>([
  ['an empty text index alone', INDEX, false, 1],
  ['an empty text index named in capitals', INDEX.replace('catalog', 'Catalog'), false, 1],
  ['rows in an ordinary table named as one behind an index', `${NAMED_ALIKE} INSERT INTO catalog_content VALUES ('x');`, true, 1],
  ['rows in a table of its own', `${INDEX} CREATE TABLE books (v TEXT); INSERT INTO books VALUES ('x');`, true, 0],
  ['tables with no row', NAMED_ALIKE, false, 0],
  ["the platform's own rows alone", "CREATE TABLE _substrat_migrations (v TEXT); INSERT INTO _substrat_migrations VALUES ('x');", false, 0],
])('a store holds something a copy of another script lacks: %s', async (_, ddl, holds, reads) => {
  const { client, schemaReads } = storeOf(ddl);
  expect(await holdsToHandOut(client, sid, once)).toBe(holds);
  expect(schemaReads).toHaveLength(reads);
  expect(await otherScriptHoldingRows([['other', client]], sid, async () => false)).toBe(holds ? 'other' : undefined);
});

it('tries the schema again, as it does the tables', async () => {
  const { client } = storeOf(INDEX);
  const schema = client.queryScope.bind(client);
  let failed = false;
  client.queryScope = async (...args) => {
    if (failed) return schema(...args);
    failed = true;
    throw new Error('not now');
  };
  expect(await holdsToHandOut(client, sid, (fn) => fn().catch(fn))).toBe(false);
  expect(failed).toBe(true);
});
