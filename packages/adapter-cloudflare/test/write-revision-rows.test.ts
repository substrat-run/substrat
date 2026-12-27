/**
 * The write revision (#1722) is what a copy-then-wipe and a facet move compare to know a scope did not change.
 * A plain INSERT, UPDATE or DELETE that wrote no row changed nothing and leaves it where it was; every
 * other write moves it, whatever it turns out to write.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { scopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

interface Handle {
  sql: SqlStorage;
  revision: { transactionSync<T>(run: () => T): T };
}

/** The revision's move (the number of bumps) over each run, through the object's own write handle. */
async function moves(cases: Record<string, (h: Handle) => void>): Promise<Record<string, number>> {
  const stub = env.SCOPE.get(env.SCOPE.idFromName(scopeId.parse(ulid())));
  return runInDurableObject(stub, async (instance, state) => {
    const h = instance as unknown as Handle;
    const rev = () => Number((state.storage.sql.exec(`SELECT value FROM _substrat_meta WHERE key = 'write_revision'`).toArray()[0] as { value: string } | undefined)?.value ?? 0);
    h.sql.exec('CREATE TABLE IF NOT EXISTS t_rev (id INTEGER PRIMARY KEY, n INTEGER)');
    h.sql.exec('INSERT OR IGNORE INTO t_rev VALUES (1, 0)');
    const out: Record<string, number> = {};
    await Promise.resolve(); // the setup's own bump covers its turn; each case is a turn of its own
    for (const [name, run] of Object.entries(cases)) {
      const before = rev();
      run(h);
      out[name] = rev() - before;
      await Promise.resolve();
    }
    return out;
  });
}

it('inside a transaction, moves for a write that wrote a row and not for a plain write that wrote none; outside one, moves for both', async () => {
  const inTx = (run: (h: Handle) => void) => (h: Handle) => h.revision.transactionSync(() => run(h));
  expect(
    await moves({
      'update of a row': inTx((h) => h.sql.exec('UPDATE t_rev SET n = n + 1 WHERE id = 1')),
      'update of no row': inTx((h) => h.sql.exec('UPDATE t_rev SET n = 1 WHERE id = 99')),
      'delete of no row': inTx((h) => h.sql.exec('DELETE FROM t_rev WHERE id = 99')),
      'insert that is ignored': inTx((h) => h.sql.exec('INSERT OR IGNORE INTO t_rev VALUES (1, 5)')),
      insert: inTx((h) => h.sql.exec('INSERT INTO t_rev VALUES (2, 0)')),
      // Nothing outside a transaction could take the write back if its bump failed, so the revision moves first.
      'update of no row, outside': (h) => h.sql.exec('UPDATE t_rev SET n = 1 WHERE id = 99'),
    }),
  ).toEqual({ 'update of a row': 1, 'update of no row': 0, 'delete of no row': 0, 'insert that is ignored': 0, insert: 1, 'update of no row, outside': 1 });
});

it('a write that fails and is caught does not abort a cursor still being read, in a transaction or outside one', async () => {
  const stub = env.SCOPE.get(env.SCOPE.idFromName(scopeId.parse(ulid())));
  const read = await runInDurableObject(stub, async (instance) => {
    const h = instance as unknown as Handle;
    h.sql.exec('CREATE TABLE t_cur (id INTEGER PRIMARY KEY)');
    for (let i = 1; i <= 5; i++) h.sql.exec('INSERT INTO t_cur VALUES (?)', i);
    await Promise.resolve();
    const walk = () => {
      const seen: number[] = [];
      for (const row of h.sql.exec('SELECT id FROM t_cur ORDER BY id')) {
        seen.push((row as { id: number }).id);
        if (seen.length === 1) {
          try {
            h.sql.exec('INSERT INTO t_cur VALUES (1)'); // a duplicate key: fails, and is caught
          } catch {
            /* caught */
          }
        }
      }
      return seen.length;
    };
    return { outside: walk(), inside: h.revision.transactionSync(walk) };
  });
  expect(read).toEqual({ outside: 5, inside: 5 });
});

it('moves before a write whose rows are not known when it is run: RETURNING never read, DDL, several statements, a WITH', async () => {
  expect(
    await moves({
      // Each would write no row, and each moves it: the cursor is read later or never, or the statement is not one write.
      'returning, not read': (h) => void h.sql.exec('UPDATE t_rev SET n = 1 WHERE id = 99 RETURNING id'),
      'ddl that changes nothing': (h) => h.sql.exec('CREATE TABLE IF NOT EXISTS t_rev (id INTEGER PRIMARY KEY, n INTEGER)'),
      'two statements': (h) => h.sql.exec('UPDATE t_rev SET n = 1 WHERE id = 99; DELETE FROM t_rev WHERE id = 98'),
      'with': (h) => h.sql.exec('WITH x AS (SELECT 1) UPDATE t_rev SET n = 1 WHERE id = 99'),
    }),
  ).toEqual({ 'returning, not read': 1, 'ddl that changes nothing': 1, 'two statements': 1, with: 1 });
});

it('moves once for a transaction whose first write wrote nothing and whose second did, and not at all when it rolls back', async () => {
  expect(
    await moves({
      'no row, then a row': (h) =>
        h.revision.transactionSync(() => {
          h.sql.exec('UPDATE t_rev SET n = 1 WHERE id = 99');
          h.sql.exec('UPDATE t_rev SET n = 2 WHERE id = 1');
          h.sql.exec('UPDATE t_rev SET n = 3 WHERE id = 1');
        }),
      'rolled back': (h) => {
        try {
          h.revision.transactionSync(() => {
            h.sql.exec('UPDATE t_rev SET n = 4 WHERE id = 1');
            throw new Error('no');
          });
        } catch {
          /* the transaction is rolled back */
        }
      },
    }),
  ).toEqual({ 'no row, then a row': 1, 'rolled back': 0 });
});

it('a DELETE without WHERE and an INSERT ... SELECT into an empty table, which SQLite may shortcut, report their rows and move the revision', async () => {
  const inTx = (run: (h: Handle) => void) => (h: Handle) => h.revision.transactionSync(() => run(h));
  expect(
    await moves({
      setup: (h) => {
        h.sql.exec('CREATE TABLE t_src (id INTEGER PRIMARY KEY, n INTEGER)');
        h.sql.exec('CREATE TABLE t_dst (id INTEGER PRIMARY KEY, n INTEGER)');
        h.sql.exec('CREATE TABLE t_all (id INTEGER PRIMARY KEY, n INTEGER)');
        h.sql.exec('INSERT INTO t_src VALUES (1, 1), (2, 2), (3, 3)');
        h.sql.exec('INSERT INTO t_all VALUES (1, 1), (2, 2), (3, 3)');
      },
      'delete with no where': inTx((h) => h.sql.exec('DELETE FROM t_all')),
      'insert select into an empty table': inTx((h) => h.sql.exec('INSERT INTO t_dst SELECT * FROM t_src')),
      'delete with no where from an empty table': inTx((h) => h.sql.exec('DELETE FROM t_all')),
    }),
  ).toEqual({ setup: 1, 'delete with no where': 1, 'insert select into an empty table': 1, 'delete with no where from an empty table': 0 });
});
