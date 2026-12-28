/**
 * A permission check pays for the tuples that can decide it, never for how many records have been
 * shared with the person asking. Each record shared with someone is one tuple under their name, so a
 * check that reads a person's tuples by name alone grows with every share. Counted by each
 * statement's cursor (the rows a Durable Object bills), for a person holding 100 and then 2,000
 * grants on single records, half of them of the very key asked: the same count, and the same answers.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { createDoTupleChecker, createLocalControlPlaneReader } from '../src/checker.js';

const READ = permissionKey.parse('thing:read');

async function checksWith(shares: number) {
  const stub = env.SCOPE.get(env.SCOPE.idFromName(`check-rows-${ulid()}`));
  return runInDurableObject(stub, async (_instance, state) => {
    const sql = state.storage.sql;
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const [byGrant, byRole, byRecord] = [ulid(), ulid(), ulid()].map((id) => principalId.parse(id)) as [
      ReturnType<typeof principalId.parse>, ReturnType<typeof principalId.parse>, ReturnType<typeof principalId.parse>,
    ];
    const tuple = (who: string, relation: string, object: string) =>
      sql.exec('INSERT INTO _substrat_tuples (subject, relation, object) VALUES (?, ?, ?)', `principal:${who}`, relation, object);
    for (const who of [byGrant, byRole, byRecord]) {
      sql.exec(
        `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ?)
         INSERT INTO _substrat_tuples (subject, relation, object)
         SELECT ?, CASE i % 2 WHEN 0 THEN 'granted:thing:read' ELSE 'granted:thing:edit' END, 'thing:' || i FROM k`,
        shares, `principal:${who}`,
      );
    }
    tuple(byGrant, 'granted:thing:read', `scope:${s}`);
    tuple(byRole, 'role:reader', `scope:${s}`);
    sql.exec(
      `INSERT INTO _substrat_roles (tenant_id, role_key, permissions, source) VALUES (?, 'reader', '["thing:read"]', 'vertical')`, t,
    );
    const checker = createDoTupleChecker({ scopeSql: sql, controlPlane: createLocalControlPlaneReader(sql) });
    const node = { tenantId: t, scopeId: s };
    const ask = async (who: typeof byGrant, entityId?: string) => {
      const cursors: { rowsRead: number }[] = [];
      const exec = sql.exec.bind(sql);
      sql.exec = ((query: string, ...bindings: unknown[]) => {
        const cursor = exec(query, ...bindings);
        cursors.push(cursor);
        return cursor;
      }) as typeof sql.exec;
      try {
        const { allowed } = await checker.check(
          { kind: 'principal', id: who }, READ, node, ...(entityId === undefined ? [] : [{ entityType: 'thing', entityId }]),
        );
        return { allowed, rows: cursors.reduce((sum, c) => sum + c.rowsRead, 0) };
      } finally {
        sql.exec = exec;
      }
    };
    return {
      grant: await ask(byGrant),
      role: await ask(byRole),
      sharedRecord: await ask(byRecord, '2'),
      otherRecord: await ask(byRecord, '1'),
      wholeScope: await ask(byRecord),
    };
  });
}

it('reads the same few rows whether 100 or 2,000 records are shared with the person', async () => {
  const small = await checksWith(100);
  const large = await checksWith(2_000);
  expect(Object.fromEntries(Object.entries(large).map(([k, v]) => [k, v.allowed]))).toEqual({
    grant: true,
    role: true,
    sharedRecord: true,
    otherRecord: false,
    wholeScope: false,
  });
  expect(large).toEqual(small);
  expect(Math.max(...Object.values(large).map((c) => c.rows))).toBeLessThanOrEqual(10);
});
