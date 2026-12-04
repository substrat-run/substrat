/**
 * K-74 (A4) on the pure host: the shared policy suite over `InProcessDeliveryBroker`, on a clock the
 * fixture moves, plus what only the in-process broker can stage: a handoff committing while a pass
 * awaits a receiver, a store reopened over what it held, and A1's rows carried into the per-receiver
 * deliveries by the schema's second step.
 */
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deliveryPolicyContractSuite, POLICY_SUITE_SUBSCRIPTIONS, POLICY_SUITE_TIMING } from '@substrat-run/contract-tests';
import { ulid, type BrokerMessage } from '@substrat-run/kernel';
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
        deliveryQueue: async (opts) => b.deliveryQueue(opts),
        resumeReceiver: async (receiver) => b.resumeReceiver(receiver),
        sendNow: async (id, receiver) => b.sendNow(id, receiver),
        resend: async (id, receiver) => b.resend(id, receiver),
        discard: async (id, receiver) => b.discard(id, receiver),
      };
    },
    cleanup: async () => {
      for (const b of brokers) b.close();
    },
  };
});

describe('the in-process broker under policy (K-74, A4)', () => {
  const message = (key?: string): BrokerMessage => ({
    id: ulid(),
    kind: 'event',
    tenantId: 't',
    scopeId: 's',
    type: 'x',
    body: '{}',
    committedAt: '2026-11-28T10:00:00.000Z',
    ...(key === undefined ? {} : { key }),
  });

  it('a handoff that commits mid-pass a lower id on a lane is delivered before the later one the pass had picked', async () => {
    const [low, free, high] = [message('17'), message(), message('17')];
    const got: string[] = [];
    let broker!: InProcessDeliveryBroker;
    broker = new InProcessDeliveryBroker({
      subscriptions: [
        {
          name: 'ordered',
          policy: { ordered: true },
          receiver: {
            async deliver(m) {
              // While the first send awaits, the lower id of key 17 commits.
              if (m.id === free.id) await broker.handOff([low]);
              got.push(m.id);
            },
          },
        },
      ],
    });
    await broker.handOff([free, high]);
    await broker.deliverDue();
    expect(got).toEqual([free.id, low.id, high.id]);
    broker.close();
  });

  it('a store reopened with a receiver drops what it held past the bound, and makes the rest due', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-held-bound-'));
    const file = join(dir, 'broker.sqlite');
    let now = Date.parse('2026-11-28T10:00:00Z');
    const timing = { heldRetentionMs: 1_000 };
    const [old, recent] = [message(), message()];
    const holding = new InProcessDeliveryBroker({ file, now: () => now, timing });
    await holding.handOff([old]);
    now += 600;
    await holding.handOff([recent]);
    holding.close();

    now += 400;
    const got: string[] = [];
    const delivering = new InProcessDeliveryBroker({ file, now: () => now, timing, receiver: { deliver: async (m) => void got.push(m.id) } });
    await delivering.deliverDue();
    expect(got).toEqual([recent.id]);
    // Its marks stay, so the scope does not hand the dropped one off again.
    expect(await delivering.marks('t', 's')).toEqual({ event: recent.id });
    delivering.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('recovers an unsafe attempt without calling its receiver again after losing the receipt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-broker-unsafe-attempt-'));
    const file = join(dir, 'broker.sqlite');
    const now = () => Date.parse('2026-11-28T10:00:00Z');
    const unsafe = { ...message(), repeatSafe: false };
    const got: string[] = [];
    let broker = new InProcessDeliveryBroker({
      file,
      now,
      receiver: { async deliver(m) { got.push(m.id); broker.close(); } },
    });
    try {
      await broker.handOff([unsafe]);
      // The receiver applied the effect, then the broker stopped before it could store success.
      await expect(broker.deliverDue()).rejects.toThrow();
      broker = new InProcessDeliveryBroker({ file, now, receiver: { deliver: async (m) => void got.push(m.id) } });
      expect(await broker.deliverDue()).toMatchObject({ delivered: 0, deadLettered: 1 });
      expect(await broker.deliverDue()).toMatchObject({ delivered: 0, deadLettered: 0 });
      expect(got).toEqual([unsafe.id]);
      expect(broker.deadLetters({ content: true })).toMatchObject([
        { messageId: unsafe.id, attempts: 1, lastError: expect.stringContaining('before recording the answer') },
      ]);
    } finally {
      broker.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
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
