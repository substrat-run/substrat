/**
 * Two reads ask when the next tuple of a scope expires: `expiresAfter`, for a watched read whose check can
 * change with time alone, and `authorityLapsesAfter`, for how long a socket's authority holds. Both read
 * `_substrat_tuples_expires`, never the tuples that do not expire, by each statement's own cursor (the rows
 * a Durable Object bills). An object built before the index gets it on its next wake.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';

const INDEX = '_substrat_tuples_expires';
const NOW = '2026-06-01T00:00:00.000Z';
const NEXT = '2026-07-01T00:00:00.000Z';
const TUPLES = new Set(['_substrat_tuples']);

interface Inside {
  revision: { expiresAfter(tables: ReadonlySet<string>, at: string): boolean };
  authorityLapsesAfter(now: string): string | null;
}
// A fresh stub each time: `state.abort()` poisons the one it was called through.
const inside = <T>(name: string, fn: (scope: Inside, sql: SqlStorage, state: DurableObjectState) => T): Promise<T> =>
  runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(name)), (i, state) => fn(i as unknown as Inside, state.storage.sql, state));

/** `n` parent links, which never expire, and one grant that has expired. */
function plant(sql: SqlStorage, n: number): void {
  sql.exec(
    `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ?)
     INSERT INTO _substrat_tuples (subject, relation, object) SELECT 'thing:' || i, 'parent', 'box:' || (i % 9) FROM k`, n);
  grant(sql, 'principal:past', '2026-05-01T00:00:00.000Z');
}
const grant = (sql: SqlStorage, subject: string, expiresAt: string) =>
  sql.exec(`INSERT INTO _substrat_tuples (subject, relation, object, expires_at) VALUES (?, 'granted:thing:read', 'thing:1', ?)`, subject, expiresAt);

/** Both answers, each with the rows its statements read. */
function asked(scope: Inside, sql: SqlStorage) {
  const count = <T>(fn: () => T): { answer: T; rows: number } => {
    const cursors: { rowsRead: number }[] = [];
    const exec = sql.exec.bind(sql);
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      const cursor = exec(query, ...bindings);
      cursors.push(cursor);
      return cursor;
    }) as typeof sql.exec;
    try {
      const answer = fn();
      expect(cursors.length).toBeGreaterThan(0);
      return { answer, rows: cursors.reduce((sum, c) => sum + c.rowsRead, 0) };
    } finally {
      sql.exec = exec;
    }
  };
  // The first ask reads the schema into memory, whatever the tuples are.
  scope.revision.expiresAfter(TUPLES, NOW);
  return { changes: count(() => scope.revision.expiresAfter(TUPLES, NOW)), until: count(() => scope.authorityLapsesAfter(NOW)) };
}

it('the next expiry costs the same rows with 100 and with 5 000 tuples that never expire', async () => {
  const at = (n: number) =>
    inside(`expiring-${ulid()}`, (scope, sql) => {
      plant(sql, n);
      const none = asked(scope, sql);
      grant(sql, 'principal:later', '2026-08-01T00:00:00.000Z');
      grant(sql, 'principal:next', NEXT);
      return { none, some: asked(scope, sql) };
    });
  const [small, large] = [await at(100), await at(5_000)];
  expect([large.none.changes.answer, large.none.until.answer]).toEqual([false, null]);
  expect([large.some.changes.answer, large.some.until.answer]).toEqual([true, NEXT]);
  expect(large).toEqual(small);
  expect(Math.max(...[large.none, large.some].flatMap((a) => [a.changes.rows, a.until.rows]))).toBeLessThanOrEqual(5);
});

it('an object built before the index gets it on its next wake, and answers as before', async () => {
  const name = `expiring-legacy-${ulid()}`;
  const before = await inside(name, (scope, sql) => {
    plant(sql, 500);
    grant(sql, 'principal:next', NEXT);
    sql.exec(`DROP INDEX ${INDEX}`);
    return asked(scope, sql);
  });
  expect(before.until.rows).toBeGreaterThan(500);
  await inside(name, (_scope, _sql, state) => state.abort('evicted by the test')).catch(() => undefined);
  const after = await inside(name, asked);
  expect([after.changes.answer, after.until.answer]).toEqual([before.changes.answer, before.until.answer]);
  expect([after.changes.rows, after.until.rows].every((rows) => rows <= 5)).toBe(true);
});
