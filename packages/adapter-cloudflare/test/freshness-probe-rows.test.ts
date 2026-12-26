/**
 * The freshness read pays for the types it asks about, never for their history. A scope's freshness
 * check (#1232) asks the newest event of each declared type on every pass and every due alarm, and
 * the outbox keeps every event a type has had. The read is counted by each statement's cursor (the
 * rows a Durable Object bills) on a scope holding 1k and then 8k events of the type: the same count,
 * one seek a type, and nothing written.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';

type Probe = Record<string, { observedAt: string | null; stateAt: string | null; stateOutcome: string | null }>;

/** `n` events of `type`, the newest at `newest`, planted in one statement. */
function plant(sql: SqlStorage, type: string, n: number, newest: string): void {
  sql.exec(
    `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ?)
     INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload)
     SELECT ? || printf('%020d', i), ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', ?, '-' || (? - i) || ' seconds'), 't', 's', 'p', 'thing', 'e', 'none', '{}' FROM k`,
    n,
    `01H${type.length}`,
    type,
    newest,
    n,
  );
}

/** The freshness read on a scope holding `n` events of `fresh.ticked`, with the rows each statement read and wrote. */
async function probeWith(n: number): Promise<{ probe: Probe; read: number; written: number }> {
  const stub = env.SCOPE.get(env.SCOPE.idFromName(`freshness-rows-${ulid()}`));
  return runInDurableObject(stub, async (instance, state) => {
    const sql = state.storage.sql;
    plant(sql, 'fresh.ticked', n, '2026-12-01T10:00:00.000Z');
    plant(sql, 'fresh.other', n, '2026-11-01T10:00:00.000Z');
    const cursors: { rowsRead: number; rowsWritten: number }[] = [];
    const exec = sql.exec.bind(sql);
    sql.exec = ((query: string, ...bindings: unknown[]) => {
      const cursor = exec(query, ...bindings);
      cursors.push(cursor);
      return cursor;
    }) as typeof sql.exec;
    try {
      const probe = await (instance as unknown as { freshnessProbe(types: string[]): Promise<Probe> }).freshnessProbe([
        'fresh.ticked',
        'fresh.never',
      ]);
      return {
        probe,
        read: cursors.reduce((sum, c) => sum + c.rowsRead, 0),
        written: cursors.reduce((sum, c) => sum + c.rowsWritten, 0),
      };
    } finally {
      sql.exec = exec;
    }
  });
}

it('reads one seek a type, the same at 1k and 8k events of it, and writes nothing', async () => {
  const small = await probeWith(1_000);
  const large = await probeWith(8_000);
  expect(large.probe).toEqual({
    'fresh.ticked': { observedAt: '2026-12-01T10:00:00.000Z', stateAt: null, stateOutcome: null },
    'fresh.never': { observedAt: null, stateAt: null, stateOutcome: null },
  });
  expect(small.probe).toEqual(large.probe);
  expect({ read: large.read, written: large.written }).toEqual({ read: small.read, written: 0 });
  // A seek for each of the two types asked, plus the verdicts' lookup: a handful of rows, whatever
  // the history (the walk it replaces read every event of the type, 8k here).
  expect(large.read).toBeLessThanOrEqual(6);
});
