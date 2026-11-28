/**
 * K-74 (#3469): the sending broker reads one event through the producer's own export read. The
 * broker-to-broker protocol itself is the shared suite's (contract-tests `broker-relay-suite.ts`).
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { RelayEnvelope, RelayHandoff } from '@substrat-run/contracts';
import { BrokerRelay, exportOneVia, idJustBefore, RELAY_SUBSCRIPTION } from '../src/broker-relay.js';
import { BrokerStore, type BrokerMessage, type BrokerSql } from '../src/delivery-broker.js';
import { REDACTED_FAILURE_NOTE, redactedIntentPayload } from '../src/subject-redaction.js';
import { ulid } from '../src/ulid.js';

const message = (id: string, body: Record<string, unknown> = { schema_version: 2 }): BrokerMessage => ({
  id,
  kind: 'event',
  tenantId: 't',
  scopeId: 's',
  type: 'order.placed',
  body: JSON.stringify(body),
  committedAt: '2026-11-28T10:00:00.000Z',
});

describe('idJustBefore', () => {
  it('is the greatest id below, so an exclusive read from it starts at the id itself', () => {
    expect(idJustBefore('01ARZ3NDEKTSV4RRFFQ69G5FB0')).toBe('01ARZ3NDEKTSV4RRFFQ69G5FAZ');
    expect(idJustBefore('01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe('01ARZ3NDEKTSV4RRFFQ69G5FAT');
    expect(idJustBefore('00000000000000000000000000')).toBeNull();
    const ids = Array.from({ length: 200 }, () => ulid()).sort();
    for (const id of ids) {
      const before = idJustBefore(id)!;
      expect(before < id).toBe(true);
      expect(ids.filter((other) => other > before)[0]).toBe(id);
    }
  });
});

describe('exportOneVia', () => {
  const quiet = { events: [], withheld: [], unexported: [], paused: null };

  it("asks the producer's read for this one row, for this consumer, at the row's version", async () => {
    const id = ulid();
    const asked: unknown[] = [];
    const exportOne = exportOneVia(async (input) => {
      asked.push(input);
      return { ...quiet, events: [{ id, type: 'order.placed', schemaVersion: 2, occurredAt: 'x', entity: { entityType: 'order', entityId: 'o' }, payload: {}, hops: 1 }] } as never;
    });
    expect(await exportOne({ tenantId: 't', scopeId: 's', consumer: 'billing', message: message(id) })).toMatchObject({ outcome: 'released', event: { id } });
    expect(asked).toEqual([{ tenantId: 't', scopeId: 's', consumer: 'billing', after: idJustBefore(id), wants: [{ type: 'order.placed', schemaVersion: 2 }] }]);
  });

  it('passes on a pause, an unexported type and a withheld row; refuses an answer about another row', async () => {
    const id = ulid();
    const answering = (answer: object) => exportOneVia(async () => ({ ...quiet, ...answer }) as never);
    const m = message(id);
    expect(await answering({ paused: { missing: ['order:read'] } })({ tenantId: 't', scopeId: 's', consumer: 'c', message: m })).toEqual({ outcome: 'paused', missing: ['order:read'] });
    expect(await answering({ unexported: [{ type: 'order.placed', schemaVersion: 2 }] })({ tenantId: 't', scopeId: 's', consumer: 'c', message: m })).toEqual({ outcome: 'unexported' });
    const withheld = { id, type: 'order.placed', schemaVersion: 2, occurredAt: 'x', entity: { entityType: 'order', entityId: 'o' }, reason: 'pii' };
    expect(await answering({ withheld: [withheld] })({ tenantId: 't', scopeId: 's', consumer: 'c', message: m })).toEqual({ outcome: 'withheld', withheld });
    await expect(answering({ withheld: [{ ...withheld, id: ulid() }] })({ tenantId: 't', scopeId: 's', consumer: 'c', message: m })).rejects.toThrow(/did not answer/);
  });

  it('withholds a row with no readable version as undecodable, without asking', async () => {
    let asked = false;
    const exportOne = exportOneVia(async () => {
      asked = true;
      return quiet as never;
    });
    expect(await exportOne({ tenantId: 't', scopeId: 's', consumer: 'c', message: message(ulid(), { schema_version: 'x' }) })).toMatchObject({
      outcome: 'withheld',
      withheld: { reason: 'undecodable' },
    });
    expect(asked).toBe(false);
  });
});

describe('subject erasure in the relay’s tables (#3484 for #3469)', () => {
  const T = 'tenant-a';
  const S = ulid();
  const ALICE = ulid();
  const BOB = ulid();
  const NOW = Date.parse('2026-11-28T10:00:00.000Z');
  const AT = new Date(NOW).toISOString();

  /** One broker database: the store and the relay over it, with seams that fail naming whom they were about. */
  const broker = () => {
    const db = new DatabaseSync(':memory:');
    let depth = 0;
    const sql: BrokerSql = {
      run: (q, ...p) => void db.prepare(q).run(...(p as never[])),
      all: <R>(q: string, ...p: unknown[]) => db.prepare(q).all(...(p as never[])) as R[],
      transaction: <R>(fn: () => R): R => {
        const sp = `sp${depth++}`;
        db.exec(`SAVEPOINT ${sp}`);
        try {
          const out = fn();
          db.exec(`RELEASE ${sp}`);
          return out;
        } catch (err) {
          db.exec(`ROLLBACK TO ${sp}`);
          db.exec(`RELEASE ${sp}`);
          throw err;
        } finally {
          depth--;
        }
      },
    };
    const store = new BrokerStore(sql, { subscriptions: [{ name: RELAY_SUBSCRIPTION }], now: () => NOW });
    const forwarded: RelayHandoff[] = [];
    const delivered: RelayEnvelope[] = [];
    let failing = true;
    const failure = (what: unknown) => new Error(`failed for ${JSON.stringify(what)}`);
    const relay = new BrokerRelay(sql, {
      now: () => NOW,
      retryMs: [0],
      log: () => {},
      router: {
        subscribers: async () => [],
        forward: async (_t, h) => {
          if (failing) throw failure(h.message.body);
          forwarded.push(h);
          return { outcome: 'accepted', duplicate: false };
        },
      },
      exports: { exportOne: async () => ({ outcome: 'unexported' }) },
      local: {
        deliver: async (e) => {
          if (failing) throw failure(e.message.body);
          delivered.push(e);
        },
      },
      resume: {
        resume: async (r) => {
          if (failing) throw failure(r.result);
        },
      },
    });
    const all = (q: string) => db.prepare(q).all() as Record<string, string | null>[];
    return { db, store, relay, forwarded, delivered, all, recover: () => void (failing = false) };
  };
  const inbound = (kind: 'request' | 'reply' | 'event', body: unknown, extra: Record<string, unknown> = {}): RelayEnvelope => ({
    tenantId: T as never,
    caller: { app: 'billing', scopeId: ulid() as never, actor: 'app' },
    target: { app: 'shop', scopeId: S as never },
    message: { id: ulid(), kind, scopeId: ulid() as never, type: 't', body, committedAt: AT, ...extra } as RelayEnvelope['message'],
  });
  const redacted = (v: unknown) => expect(v).toEqual(JSON.parse(redactedIntentPayload(ALICE, AT)));

  it('reaches every request, reply and failure text that names the subject, and nothing else', async () => {
    const b = broker();
    b.relay.request({ id: ulid(), tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: { for: ALICE }, deadline: NOW + 60_000, resume: { operation: 'o', attemptId: 'a' } });
    b.relay.request({ id: ulid(), tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: { for: BOB }, deadline: NOW + 60_000, resume: { operation: 'o', attemptId: 'b' } });
    const asked = ulid();
    b.relay.request({ id: asked, tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: {}, deadline: NOW + 60_000, resume: { operation: 'o', attemptId: 'c' } });
    b.relay.accept(inbound('request', { about: ALICE }));
    const event = inbound('event', { event: { id: ALICE } });
    b.relay.accept(event);
    b.relay.accept(inbound('reply', { answer: ALICE }, { requestId: asked }));
    await b.relay.pass();

    expect(JSON.stringify(b.all('SELECT * FROM broker_relay_outgoing'))).toContain(ALICE);
    b.store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT });
    b.store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT });

    const outgoing = b.all('SELECT body, last_error FROM broker_relay_outgoing ORDER BY id');
    const bodies = outgoing.map((r) => JSON.parse(r.body!) as unknown);
    redacted(bodies.find((x) => JSON.stringify(x).includes('_substratRedacted')));
    expect(bodies).toContainEqual({ for: BOB });
    for (const r of outgoing.filter((o) => o.last_error?.includes(ALICE))) expect(r.last_error).toBe(REDACTED_FAILURE_NOTE);
    const inbox = b.all('SELECT kind, envelope_body, last_error FROM broker_relay_inbox');
    redacted((JSON.parse(inbox.find((r) => r.kind === 'request')!.envelope_body!) as RelayEnvelope).message.body);
    expect(inbox.find((r) => r.kind === 'request')!.last_error).toBe(REDACTED_FAILURE_NOTE);
    // A relayed event crosses classified `none`, which the spine never redacts.
    expect((JSON.parse(inbox.find((r) => r.kind === 'event')!.envelope_body!) as RelayEnvelope).message.body).toEqual(event.message.body);
    const [wait] = b.all(`SELECT reply_body, resume_error FROM broker_waits WHERE request_id = '${asked}'`);
    redacted((JSON.parse(wait!.reply_body!) as { body: unknown }).body);
    expect(wait!.resume_error).toBe(REDACTED_FAILURE_NOTE);
  });

  it('screens what is stored after the erasure: a request arriving, and one sent', async () => {
    const b = broker();
    b.store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT });
    b.recover();
    b.relay.accept(inbound('request', { about: ALICE }));
    b.relay.request({ id: ulid(), tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: { for: ALICE }, deadline: NOW + 60_000, resume: { operation: 'o', attemptId: 'a' } });
    await b.relay.pass();
    redacted(b.delivered[0]!.message.body);
    redacted(b.forwarded[0]!.message.body);
  });
});
