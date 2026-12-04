import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { SEND_EMAIL_KIND } from '@substrat-run/contracts';
import { HANDOFF_RETRY_MS, retryAfter, type BrokerMessage, type HandOffOptions, type HandoffMarks } from '@substrat-run/kernel';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import type { SqlExec } from '../src/introspect.js';
import { IntentEmailTransport } from '../src/email-intent.js';
import { settlePlatformRequest } from '../src/platform-requests.js';
import {
  armedHandoff,
  deliveryModeAfter,
  handOffJournal,
  journalMarks,
  journalWitness,
  type HandoffStorage,
  type IssuerBroker,
  type IssuerDeliveryMode,
  type IssuerHandoffState,
} from '../src/broker-handoff.js';

/**
 * The issuer's journal handed to its app's broker in shadow (#3695): metadata only, from the
 * window's start, idempotent across retries. The real issuer object, broker and comparison are
 * driven in workerd (`test/workerd/broker-shadow.test.ts`).
 */

const IDS = { tenantId: 'tenant-a', scopeId: 'scope-a' };
const SECRET = 'secret-token';

let db: Database.Database;
let sql: SqlExec;
let clock: number;

beforeEach(() => {
  db = new Database(':memory:');
  for (const statement of SCHEMA_STATEMENTS) db.exec(statement);
  sql = {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.prepare(query);
      const rows = stmt.reader ? (stmt.all(...(bindings as [])) as Record<string, unknown>[]) : (stmt.run(...(bindings as [])), []);
      return { columnNames: [], toArray: () => rows, raw: () => [][Symbol.iterator]() };
    },
  };
  clock = Date.parse('2026-12-02T10:00:00.000Z');
});

async function mail(to = 'ada@example.com'): Promise<string> {
  await new IntentEmailTransport({ sql, now: () => new Date(clock) }).send({
    to: { email: to },
    from: { email: 'ignored@example.com', name: 'Acme' },
    subject: 'Reset your password',
    html: `<a href="https://auth.acme.test/reset?token=${SECRET}">Reset</a>`,
    text: `https://auth.acme.test/reset?token=${SECRET}`,
  });
  clock += 1_000;
  return String(sql.exec('SELECT max(id) AS id FROM platform_request').toArray()[0]!.id);
}

/** A broker that stores by id, as the real one does, and can be made to fail its next call. */
function fakeBroker() {
  const held = new Map<string, BrokerMessage>();
  const calls: { messages: BrokerMessage[]; options?: HandOffOptions }[] = [];
  let failNext = false;
  const broker: IssuerBroker = {
    async handOff(messages, options) {
      calls.push({ messages, ...(options ? { options } : {}) });
      if (failNext) {
        failNext = false;
        throw new Error('broker unavailable');
      }
      for (const m of messages) if (!held.has(m.id)) held.set(m.id, m);
      return { acked: messages.map((m) => m.id) };
    },
    async marks(): Promise<HandoffMarks> {
      const ids = [...held.keys()].sort();
      return ids.length ? { intent: ids.at(-1)! } : {};
    },
  };
  return { broker, held, calls, failOnce: () => void (failNext = true) };
}

function memoryStorage(mode: IssuerDeliveryMode | null) {
  const box: { mode: IssuerDeliveryMode | null; state: IssuerHandoffState | null; armed: number[] } = { mode, state: null, armed: [] };
  const storage: HandoffStorage = {
    getMode: async () => box.mode,
    putMode: async (m) => void (box.mode = m),
    getState: async () => box.state,
    putState: async (s) => void (box.state = s),
    armBy: async (at) => void box.armed.push(at),
  };
  return { storage, box };
}

describe('the issuer journal beside the broker, in shadow (#3695)', () => {
  it.each(['live', 'off'] as const)('uses the %s mode negotiated while a handoff acknowledgement is in flight', async (told) => {
    const { broker, calls } = fakeBroker();
    const mode = deliveryModeAfter(null, 'shadow', undefined, () => journalMarks(sql));
    const { storage, box } = memoryStorage(mode);
    const first = await mail();
    let later: string | undefined;
    const switching: IssuerBroker = {
      ...broker,
      async handOff(messages, options) {
        const answer = await broker.handOff(messages, options);
        if (calls.length === 1) {
          await storage.putMode(deliveryModeAfter(box.mode, told, undefined, () => journalMarks(sql), true));
          later = await mail();
        }
        return answer;
      },
    };

    expect(await handOffJournal(sql, IDS, switching, storage, () => clock)).toBe(told === 'live' ? 'drained' : 'off');
    expect(calls.map(({ messages, options }) => [messages.map((message) => message.id), options?.mode]))
      .toEqual(told === 'live' ? [[[first], 'shadow'], [[later], 'live']] : [[[first], 'shadow']]);
    expect(box.state).toEqual({ marks: { intent: told === 'live' ? later : first } });
  });

  it('hands off only what was written after the mode went on, carrying ids, kind and time and nothing of the mail', async () => {
    const before = await mail();
    const mode = deliveryModeAfter(null, 'shadow', undefined, () => journalMarks(sql));
    expect(mode).toEqual({ start: { intent: before }, startPending: true });
    const after = await mail('grace@example.com');
    const { broker, held, calls } = fakeBroker();
    const { storage, box } = memoryStorage(mode);

    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('drained');
    expect([...held.keys()]).toEqual([after]);
    const [sent] = held.values();
    expect(sent).toMatchObject({ id: after, kind: 'intent', type: SEND_EMAIL_KIND, ...IDS });
    expect(JSON.parse(sent!.body)).toEqual({ id: after, kind: SEND_EMAIL_KIND, requestedAt: sent!.committedAt });
    expect(sent!.body).not.toMatch(/grace@|token|Reset/);
    // Shadow, and the window's start told once, until the broker acknowledged it.
    expect(calls.map((c) => c.options)).toEqual([{ mode: 'shadow', start: { ...IDS, after: { intent: before } } }]);
    expect(box.mode).toEqual({ start: { intent: before } });
    expect(box.state).toEqual({ marks: { intent: after } });
  });

  it('a failed handoff is retried on the back-off, and a repeat after a lost acknowledgement stores the row once', async () => {
    const { storage, box } = memoryStorage(deliveryModeAfter(null, 'shadow', undefined, () => journalMarks(sql)));
    const id = await mail();
    const { broker, held, calls, failOnce } = fakeBroker();

    failOnce();
    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('failed');
    const backOff = clock + retryAfter(HANDOFF_RETRY_MS, 1);
    expect(box.state).toEqual({ marks: {}, retries: 1, due: backOff });
    expect(box.armed.at(-1)).toBe(backOff);
    expect(held.size).toBe(0);

    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('drained');
    // The acknowledgement is lost with the object: the next handoff sends the row again.
    box.state = null;
    box.mode = { start: {} };
    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('drained');
    expect(calls.filter((c) => c.messages.some((m) => m.id === id))).toHaveLength(2);
    expect([...held.keys()]).toEqual([id]);
    expect(box.state).toEqual({ marks: { intent: id } });
  });

  it("a request inside a failed handoff's back-off leaves it to the alarm, except the window's start, which keeps the deadline", async () => {
    const step = HANDOFF_RETRY_MS[0]!;
    const backOff = { marks: {}, retries: 2, due: clock + 60_000 };
    expect(armedHandoff(backOff, { start: {} }, clock)).toEqual({ due: backOff.due, runNow: false });
    expect(armedHandoff(backOff, { start: {}, startPending: true }, clock)).toEqual({ due: backOff.due, runNow: true });
    // Its deadline passed, or no failure behind it: the first step, keeping an earlier retry.
    expect(armedHandoff(backOff, { start: {} }, backOff.due)).toEqual({ due: backOff.due, runNow: true });
    expect(armedHandoff(null, { start: {} }, clock)).toEqual({ due: clock + step, runNow: true });

    // The window's start runs inside the back-off and fails again: the stored deadline is not pulled in.
    const { storage, box } = memoryStorage({ start: {}, startPending: true });
    box.state = backOff;
    const { broker, failOnce } = fakeBroker();
    failOnce();
    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('failed');
    expect(box.armed[0]).toBe(backOff.due);
    expect(box.state).toEqual({ marks: {}, retries: 3, due: clock + retryAfter(HANDOFF_RETRY_MS, 3) });
  });

  it('a live tenant is handed off in shadow, and off hands off nothing and drops a waiting retry', async () => {
    const live = deliveryModeAfter(null, 'live', 'staging', () => ({}));
    expect(live).toEqual({ start: {}, startPending: true, environment: 'staging' });
    await mail();
    const { broker, calls } = fakeBroker();
    const { storage, box } = memoryStorage(live);
    await handOffJournal(sql, IDS, broker, storage, () => clock);
    expect(calls[0]!.options?.mode).toBe('shadow');

    box.mode = deliveryModeAfter(box.mode, 'off', undefined, () => ({}));
    box.state = { marks: { intent: 'x' }, retries: 2, due: clock };
    await mail();
    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('off');
    expect(calls).toHaveLength(1);
    expect(box.state).toEqual({ marks: { intent: 'x' } });
  });

  it("the witness is the journal's own outcome: pending until the drain settles, bounded by the window", async () => {
    const first = await mail();
    const second = await mail();
    const third = await mail();
    settlePlatformRequest(sql, second, { status: 'done' }, new Date(clock));
    const committed = (id: string) => String(sql.exec('SELECT requested_at FROM platform_request WHERE id = ?', id).toArray()[0]!.requested_at);

    const seen = journalWitness(sql, { intent: first }, new Date(clock).toISOString(), 10);
    expect(seen).toEqual([
      { id: second, kind: 'intent', committedAt: committed(second), deliveredAt: new Date(clock).toISOString() },
      { id: third, kind: 'intent', committedAt: committed(third), deliveredAt: null },
    ]);
    expect(journalWitness(sql, {}, new Date(clock).toISOString(), 10, committed(third)).map((w) => w.id)).toEqual([third]);
  });
});
