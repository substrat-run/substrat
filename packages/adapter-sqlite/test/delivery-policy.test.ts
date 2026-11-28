/**
 * K-74 (A4) on the pure host: the shared policy suite over `InProcessDeliveryBroker`, on a clock the
 * fixture moves, plus what only a store opened over an older database shows: A1's rows carried into
 * the per-receiver deliveries by the schema's second step.
 */
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deliveryPolicyContractSuite, POLICY_SUITE_SUBSCRIPTIONS, POLICY_SUITE_TIMING } from '@substrat-run/contract-tests';
import { InProcessDeliveryBroker } from '../src/index.js';

deliveryPolicyContractSuite('adapter-sqlite', async (deliver) => {
  let now = Date.parse('2026-11-28T10:00:00Z');
  const brokers: InProcessDeliveryBroker[] = [];
  return {
    now: () => now,
    advance: (ms) => void (now += ms),
    broker: async () => {
      const b = new InProcessDeliveryBroker({
        now: () => now,
        timing: POLICY_SUITE_TIMING,
        subscriptions: POLICY_SUITE_SUBSCRIPTIONS.map((s) => ({ ...s, receiver: { deliver: (m) => deliver(s.name, m) } })),
      });
      brokers.push(b);
      return {
        handOff: (messages) => b.handOff(messages),
        deliverDue: () => b.deliverDue(),
        deadLetters: async (opts) => b.deadLetters(opts),
        resend: async (id, receiver) => b.resend(id, receiver),
        discard: async (id, receiver) => b.discard(id, receiver),
      };
    },
    cleanup: async () => {
      for (const b of brokers) b.close();
    },
  };
});

describe('a broker store opened over A1 tables (broker-schema.ts step 2)', () => {
  it("keeps A1's delivered, due and held rows as the 'default' receiver's", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-a1-'));
    const file = join(dir, 'broker.sqlite');
    const a1 = new Database(file);
    // The A1 table as #3483 shipped it, with no broker_schema: one row delivered, one due, one held.
    a1.exec(`CREATE TABLE broker_messages (id TEXT PRIMARY KEY, kind TEXT NOT NULL, tenant_id TEXT NOT NULL,
      scope_id TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL, committed_at TEXT NOT NULL,
      received_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER, last_error TEXT,
      delivered_at INTEGER)`);
    a1.exec('CREATE INDEX broker_messages_due ON broker_messages (next_at) WHERE next_at IS NOT NULL');
    a1.exec('CREATE TABLE broker_marks (tenant_id TEXT NOT NULL, scope_id TEXT NOT NULL, kind TEXT NOT NULL, mark TEXT NOT NULL, PRIMARY KEY (tenant_id, scope_id, kind))');
    const row = a1.prepare(`INSERT INTO broker_messages VALUES (?, 'event', 't', 's', 'x', '{}', '2026-11-28T10:00:00.000Z', 1, ?, ?, NULL, ?)`);
    row.run('A-delivered', 0, null, 5);
    row.run('B-due', 2, 10, null);
    row.run('C-held', 0, null, null);
    a1.close();

    const got: string[] = [];
    const broker = new InProcessDeliveryBroker({ file, now: () => 100, receiver: { deliver: async (m) => void got.push(m.id) } });
    expect(await broker.deliverDue()).toMatchObject({ delivered: 2, failed: 0 });
    expect(got.sort()).toEqual(['B-due', 'C-held']);
    // A repeated handoff of the delivered row is still a duplicate: it is not delivered again.
    await broker.handOff([{ id: 'A-delivered', kind: 'event', tenantId: 't', scopeId: 's', type: 'x', body: '{}', committedAt: 'x' }]);
    expect(await broker.deliverDue()).toMatchObject({ delivered: 0 });
    broker.close();

    // Opened again, it runs no step twice (step 2 run again would throw on its ADD COLUMN).
    new InProcessDeliveryBroker({ file }).close();
    rmSync(dir, { recursive: true, force: true });
  });
});
