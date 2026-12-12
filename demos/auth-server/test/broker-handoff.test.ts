import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { SEND_EMAIL_KIND } from '@substrat-run/contracts';
import { HANDOFF_RETRY_MS, retryAfter, type BrokerMessage, type HandOffOptions, type HandoffMarks } from '@substrat-run/kernel';
import { SCHEMA_STATEMENTS } from '../db/ddl.generated.js';
import type { SqlExec } from '../src/introspect.js';
import { IntentEmailTransport } from '../src/email-intent.js';
import {
  armedHandoff,
  deliveryModeAfter,
  handOffJournal,
  journalMarks,
  toldDeliveryModeOf,
  type HandoffStorage,
  type IssuerBroker,
  type IssuerDeliveryMode,
  type IssuerHandoffState,
} from '../src/broker-handoff.js';

/**
 * The issuer's journal handed to its app's broker (#3695, K-74): live only, metadata only, past the
 * live fence, idempotent across retries. The real issuer object and broker are driven in workerd
 * (`test/workerd/broker-mode.test.ts`).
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

/** Live for production's broker, with the issuer-mail binding: fenced at the journal's newest row. */
const goLive = () => deliveryModeAfter(null, 'live', undefined, () => journalMarks(sql), true);

describe('the issuer journal handed to the broker, live only (#3695, K-74)', () => {
  it('stops at a mode renegotiated to off while a handoff acknowledgement is in flight', async () => {
    const { broker, calls } = fakeBroker();
    const { storage, box } = memoryStorage(goLive());
    const first = await mail();
    const switching: IssuerBroker = {
      ...broker,
      async handOff(messages, options) {
        const answer = await broker.handOff(messages, options);
        if (calls.length === 1) {
          await storage.putMode(deliveryModeAfter(box.mode, 'off', undefined, () => journalMarks(sql), true));
          await mail();
        }
        return answer;
      },
    };

    expect(await handOffJournal(sql, IDS, switching, storage, () => clock)).toBe('off');
    expect(calls.map(({ messages, options }) => [messages.map((message) => message.id), options?.mode])).toEqual([[[first], 'live']]);
    expect(box.state).toEqual({ marks: { intent: first } });
  });

  it('hands off only what was written after live went on, carrying ids, kind and time and nothing of the mail', async () => {
    const before = await mail();
    const mode = goLive();
    expect(mode).toEqual({ liveAfter: before });
    const after = await mail('grace@example.com');
    const { broker, held, calls } = fakeBroker();
    const { storage, box } = memoryStorage(mode);

    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('drained');
    expect([...held.keys()]).toEqual([after]);
    const [sent] = held.values();
    expect(sent).toMatchObject({ id: after, kind: 'intent', type: SEND_EMAIL_KIND, ...IDS });
    expect(JSON.parse(sent!.body)).toEqual({ id: after, kind: SEND_EMAIL_KIND, requestedAt: sent!.committedAt });
    expect(sent!.body).not.toMatch(/grace@|token|Reset/);
    expect(calls.map((c) => c.options)).toEqual([{ mode: 'live' }]);
    expect(box.mode).toEqual({ liveAfter: before });
    expect(box.state).toEqual({ marks: { intent: after } });
  });

  it('a failed handoff is retried on the back-off, and a repeat after a lost acknowledgement stores the row once', async () => {
    const { storage, box } = memoryStorage(goLive());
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
    box.mode = { liveAfter: '' };
    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('drained');
    expect(calls.filter((c) => c.messages.some((m) => m.id === id))).toHaveLength(2);
    expect([...held.keys()]).toEqual([id]);
    expect(box.state).toEqual({ marks: { intent: id } });
  });

  it("a request inside a failed handoff's back-off leaves it to the alarm, whose run keeps the deadline", async () => {
    const step = HANDOFF_RETRY_MS[0]!;
    const backOff = { marks: {}, retries: 2, due: clock + 60_000 };
    expect(armedHandoff(backOff, clock)).toEqual({ due: backOff.due, runNow: false });
    // Its deadline passed, or no failure behind it: the first step, keeping an earlier retry.
    expect(armedHandoff(backOff, backOff.due)).toEqual({ due: backOff.due, runNow: true });
    expect(armedHandoff(null, clock)).toEqual({ due: clock + step, runNow: true });

    // A run inside the back-off that fails again: the stored deadline is not pulled in.
    const { storage, box } = memoryStorage({ liveAfter: '' });
    box.state = backOff;
    await mail();
    const { broker, failOnce } = fakeBroker();
    failOnce();
    expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('failed');
    expect(box.armed[0]).toBe(backOff.due);
    expect(box.state).toEqual({ marks: {}, retries: 3, due: clock + retryAfter(HANDOFF_RETRY_MS, 3) });
  });

  it('hands off nothing unless live: a named environment, no issuer-mail binding, a mode stored in shadow, and off', async () => {
    await mail();
    const { broker, calls } = fakeBroker();
    // Told live, but for a named environment's broker, or without the binding: on, and not live.
    expect(deliveryModeAfter(null, 'live', 'staging', () => journalMarks(sql), true)).toEqual({ environment: 'staging' });
    expect(deliveryModeAfter(null, 'live', undefined, () => journalMarks(sql), false)).toEqual({});
    // A mode stored before K-74 retired shadow carries a window and no live fence.
    const storedInShadow = { start: {}, startPending: true } as IssuerDeliveryMode;
    for (const mode of [{ environment: 'staging' }, {}, storedInShadow]) {
      const { storage, box } = memoryStorage(mode);
      box.state = { marks: { intent: 'x' }, retries: 2, due: clock };
      expect(await handOffJournal(sql, IDS, broker, storage, () => clock)).toBe('off');
      expect(box.state).toEqual({ marks: { intent: 'x' } });
    }
    expect(calls).toEqual([]);

    // A control plane from before may still tell shadow: it is off, and off clears the mode.
    expect(toldDeliveryModeOf('shadow')).toBe('off');
    expect(toldDeliveryModeOf('live')).toBe('live');
    expect(toldDeliveryModeOf('everything')).toBeUndefined();
    expect(deliveryModeAfter(goLive(), 'off', undefined, () => ({}))).toBeNull();
  });
});
