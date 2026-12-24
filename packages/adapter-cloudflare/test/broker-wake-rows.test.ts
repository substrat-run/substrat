/**
 * A broker's wake pays for its pending work, never for its history. A Durable Object bills each row a
 * statement reads, and a broker keeps every settled message for a day (`deliveredRetentionMs`) and
 * every settled relay row as long: a read that walks them on every handoff and every alarm cost
 * production tens of thousands of rows per call. Each case plants a history, then counts the rows
 * every statement of the broker reads (the cursor's `rowsRead`) across what a wake does: the store
 * opening, a handoff, the alarm's pass, and the reads the pass's telemetry and a staff view make. The
 * count must not move when the history grows eightfold.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { tenantId } from '@substrat-run/contracts';
import { BrokerStore, brokerName, ulid, type BrokerMessage } from '@substrat-run/kernel';
import { RELAY_RECEIVER } from '@substrat-run/contract-tests';
import { DELIVERY_BROKER_APP, brokerRelayTest, type RelayReceiverBrokerDO, type TestDeliveryBrokerDO } from './worker.js';

const SMALL = 500;
const LARGE = 4_000;

interface Seen {
  query: string;
  cursor: { readonly rowsRead: number };
}

/** Count the rows each statement on `sql` reads while `fn` runs; the patch stays on the instance, inert once `seen` is dropped. */
async function counting(sql: SqlStorage, fn: () => Promise<void>): Promise<Seen[]> {
  const seen: Seen[] = [];
  const exec = sql.exec.bind(sql);
  sql.exec = ((query: string, ...bindings: unknown[]) => {
    const cursor = exec(query, ...bindings);
    seen.push({ query, cursor });
    return cursor;
  }) as typeof sql.exec;
  try {
    await fn();
  } finally {
    sql.exec = exec;
  }
  return seen;
}

const total = (seen: Seen[]) => seen.reduce((n, s) => n + s.cursor.rowsRead, 0);
/** The statements that read most, for the failure message. */
const worst = (seen: Seen[]) =>
  seen
    .filter((s) => s.cursor.rowsRead > 20)
    .map((s) => `${s.cursor.rowsRead}  ${s.query.replace(/\s+/g, ' ').slice(0, 160)}`)
    .join('\n');

/**
 * `n` messages settled at every receiver within the last hour before `at`, each delivered to two, as
 * the schema step finds them (its own update stamps when each settled). Every other one carried a
 * time to live that has since passed, as a declared type's do.
 */
function plantSettled(sql: SqlStorage, n: number, at: number): void {
  sql.exec(
    `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ?)
     INSERT INTO broker_messages (id, kind, tenant_id, scope_id, type, body, committed_at, received_at, handoff_mode, expires_at)
     SELECT '01H' || printf('%023d', i), 'event', 't', 's' || (i % 40), 'thing.done', '{}', '2026-11-28T09:00:00Z', ? - 3600000 + i, NULL,
            CASE WHEN i % 2 = 0 THEN ? - 3600000 + i + 60000 END FROM k`,
    n,
    at,
    at,
  );
  for (const [receiver, lag] of [['default', 5], ['gone', 9]] as const) {
    sql.exec(
      `INSERT INTO broker_deliveries (message_id, receiver, state, attempts, settled_at)
       SELECT id, ?, 'delivered', 1, received_at + ? FROM broker_messages WHERE id LIKE '01H%'`,
      receiver,
      lag,
    );
  }
  sql.exec(
    `UPDATE broker_messages SET settled_at = (SELECT MAX(d.settled_at) FROM broker_deliveries d WHERE d.message_id = broker_messages.id)
      WHERE id LIKE '01H%'`,
  );
}

const message = (t: string): BrokerMessage => ({
  id: ulid(),
  kind: 'event',
  tenantId: t,
  scopeId: 's1',
  type: 'thing.done',
  body: '{}',
  committedAt: new Date().toISOString(),
});

describe("a broker's wake reads rows for its pending work, not its history", () => {
  /** The store's wake on a broker holding `n` settled messages: open, a handoff, the alarm, and the reads beside it. */
  async function storeWake(n: number): Promise<Seen[]> {
    const t = tenantId.parse(ulid());
    const stub = env.TEST_DELIVERY_BROKER.get(env.TEST_DELIVERY_BROKER.idFromName(brokerName(t, DELIVERY_BROKER_APP)));
    // Open it once, so its tables exist, then plant the history beneath it.
    await runInDurableObject(stub, (_i, state) => plantSettled(state.storage.sql, n, Date.now()));
    return runInDurableObject(stub, async (instance, state) => {
      const broker = instance as unknown as TestDeliveryBrokerDO;
      const sql = state.storage.sql;
      return counting(sql, async () => {
        const store = new BrokerStore(
          { run: (q, ...p) => void sql.exec(q, ...p), all: (q, ...p) => sql.exec(q, ...p).toArray() as never, transaction: (fn) => state.storage.transactionSync(fn) },
          { subscriptions: [{ name: 'default' }] },
        );
        await broker.lateHandOff([message(t)]);
        await broker.drive();
        store.stats();
        store.pending();
        store.deadLetters({}, Date.now());
        store.queue({}, Date.now());
      });
    });
  }

  it('the store: open, handoff, pass and its reads cost the same over 500 settled messages as over 4000', async () => {
    const small = await storeWake(SMALL);
    const large = await storeWake(LARGE);
    expect(total(large), `rows read over ${LARGE} settled vs ${SMALL}:\n${worst(large)}`).toBe(total(small));
  });

  /** The relay's pass on a broker holding `n` settled relayed events, their hops, requests, inbox rows and waits. */
  async function relayWake(n: number): Promise<Seen[]> {
    const net = brokerRelayTest();
    // A broker of its own: the relay suite's tenant is the network's, so this one is named apart.
    const stub = env.RELAY_RECEIVER_BROKER.get(env.RELAY_RECEIVER_BROKER.idFromName(`${brokerName(net.tenantId, RELAY_RECEIVER)}#wake-${n}`));
    const at = net.now;
    await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      plantSettled(sql, n, at);
      const rows = `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})`;
      sql.exec(`${rows} INSERT INTO broker_relay_hops (message_id, app, state, attempts, updated_at)
                SELECT '01H' || printf('%023d', i), a.app, a.state, 1, ? - 3600000 + i
                  FROM k, (SELECT '' AS app, 'accepted' AS state UNION ALL SELECT 'other', 'accepted') a`, at);
      sql.exec(`${rows} INSERT INTO broker_relay_outgoing (id, kind, tenant_id, scope_id, to_app, type, body, committed_at, state, attempts, created_at, settled_at)
                SELECT '01J' || printf('%023d', i), 'request', 't', 's1', 'other', 'q', '{}', '2026', 'accepted', 1, ? - 3600000, ? - 3600000 + i FROM k`, at, at);
      sql.exec(`${rows} INSERT INTO broker_relay_inbox (caller_app, id, kind, envelope_body, received_at, attempts, settled_at)
                SELECT 'other', '01K' || printf('%023d', i), 'event', '{}', ? - 3600000, 1, ? - 3600000 + i FROM k`, at, at);
      sql.exec(`${rows} INSERT INTO broker_waits (request_id, tenant_id, scope_id, to_app, resume, deadline, state, settled_at, resumed_at)
                SELECT '01M' || printf('%023d', i), 't', 's1', 'other', '{}', ?, 'answered', ? - 3600000 + i, ? - 3600000 + i FROM k`, at, at, at);
    });
    return runInDurableObject(stub, async (instance, state) =>
      counting(state.storage.sql, async () => {
        await (instance as unknown as RelayReceiverBrokerDO).drive();
      }),
    );
  }

  it("the relay: a pass costs the same over 500 settled relayed events as over 4000", async () => {
    const small = await relayWake(SMALL);
    const large = await relayWake(LARGE);
    expect(total(large), `rows read over ${LARGE} settled vs ${SMALL}:\n${worst(large)}`).toBe(total(small));
  });
});
