/**
 * K-74 (#3469): the sending broker reads one event through the producer's own export read. The
 * broker-to-broker protocol itself is the shared suite's (contract-tests `broker-relay-suite.ts`).
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { RelayAnswer, RelayEnvelope, RelayHandoff } from '@substrat-run/contracts';
import { BrokerRelay, exportOneVia, idJustBefore, importSubscriptionsOf, RELAY_SUBSCRIPTION } from '../src/broker-relay.js';
import { relayScopeEnds, type RelayScopeDoors } from '../src/broker-relay-scope.js';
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

/** D-89: a type the consumer takes as a member of a contract it is bound for. */
const OFFERED = { type: 'order.placed', contract: '@acme/shop.orders@1', event: 'placed' };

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
    await exportOne({ tenantId: 't', scopeId: 's', consumer: 'billing', message: message(id), offered: [OFFERED] });
    const read = { tenantId: 't', scopeId: 's', consumer: 'billing', after: idJustBefore(id), wants: [{ type: 'order.placed', schemaVersion: 2 }], due: null };
    expect(asked).toEqual([read, { ...read, offered: [OFFERED] }]);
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

describe('relayScopeEnds (#3492)', () => {
  const envelope = (kind: 'event' | 'request', body: unknown, id = ulid()): RelayEnvelope => ({
    tenantId: ulid() as never,
    caller: { app: 'billing', scopeId: ulid() as never, actor: 'app' },
    target: { app: 'shop', scopeId: ulid() as never },
    message: { id, kind, scopeId: ulid() as never, type: 'order.placed', body, committedAt: 'x', ...(kind === 'request' ? { deadline: 1 } : {}) } as RelayEnvelope['message'],
  });
  const doors = (paused: string | null): RelayScopeDoors => ({
    readExports: async () => ({ events: [], withheld: [], unexported: [], paused: null, next: null, more: false }),
    importPushed: async () => ({ delivered: 0, deadLettered: 0, duplicates: 0, withheld: 0, cursor: null, stale: false, paused: paused ? { reason: paused } : null }),
    invokeAsSystem: async () => undefined,
  });

  it('retries what can change and refuses what is not its to deliver, rather than settling it', async () => {
    const id = ulid();
    const event = { id, type: 'order.placed', schemaVersion: 1, occurredAt: '2026-11-28T10:00:00.000Z', entity: { entityType: 'order', entityId: 'o' }, payload: {}, hops: 1 };
    // A producer the receiving scope does not admit yet: nothing ran, so the delivery is retried.
    await expect(relayScopeEnds(doors('not a declared peer')).local.deliver(envelope('event', { event }, id))).rejects.toThrow(/paused: not a declared peer/);
    await expect(relayScopeEnds(doors(null)).local.deliver(envelope('event', { event }, id))).resolves.toBeUndefined();
    // A body naming another event than the message, and a request in an app that takes none.
    await expect(relayScopeEnds(doors(null)).local.deliver(envelope('event', { event }))).rejects.toThrow(/carries event/);
    await expect(relayScopeEnds(doors(null)).local.deliver(envelope('request', {}))).rejects.toThrow(/takes no requests/);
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
    const store = new BrokerStore(sql, { subscriptions: [{ name: RELAY_SUBSCRIPTION }, ...importSubscriptionsOf([])], now: () => NOW });
    const forwarded: RelayHandoff[] = [];
    const delivered: RelayEnvelope[] = [];
    let failing = true;
    const failure = (what: unknown) => new Error(`failed for ${JSON.stringify(what)}`);
    const relay = new BrokerRelay(sql, {
      store: () => store,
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
    b.relay.request({ id: ulid(), tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: { for: ALICE }, deadline: NOW + 60_000, resume: { module: 'm', operation: 'o', attemptId: 'a' } });
    b.relay.request({ id: ulid(), tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: { for: BOB }, deadline: NOW + 60_000, resume: { module: 'm', operation: 'o', attemptId: 'b' } });
    const asked = ulid();
    b.relay.request({ id: asked, tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: {}, deadline: NOW + 60_000, resume: { module: 'm', operation: 'o', attemptId: 'c' } });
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
    b.relay.request({ id: ulid(), tenantId: T, scopeId: S, to: 'billing', type: 'quote', body: { for: ALICE }, deadline: NOW + 60_000, resume: { module: 'm', operation: 'o', attemptId: 'a' } });
    await b.relay.pass();
    redacted(b.delivered[0]!.message.body);
    redacted(b.forwarded[0]!.message.body);
  });
});

describe('the relay under a moving clock and an erasure that lands mid-pass (#3469 review)', () => {
  const T = 'tenant-a';
  const S = ulid();
  const ALICE = ulid();
  const START = Date.parse('2026-11-28T10:00:00.000Z');
  const AT = new Date(START).toISOString();

  type Seams = Partial<{
    forward: (h: RelayHandoff) => Promise<RelayAnswer>;
    deliver: (e: RelayEnvelope) => Promise<void>;
    resume: (r: { requestId: string; result: unknown }) => Promise<void>;
  }>;
  const relayOver = (seams: Seams, opts: { retentionMs?: number } = {}) => {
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
    const clock = { now: START };
    const exported: unknown[] = [];
    const store = new BrokerStore(sql, { subscriptions: [{ name: RELAY_SUBSCRIPTION }, ...importSubscriptionsOf([])], now: () => clock.now });
    const relay = new BrokerRelay(sql, {
      store: () => store,
      now: () => clock.now,
      retryMs: [0],
      log: () => {},
      ...(opts.retentionMs === undefined ? {} : { retentionMs: opts.retentionMs }),
      router: { subscribers: async () => [{ app: 'billing', types: ['order.placed', 'order.paid'], offered: [OFFERED] }], forward: (_t, h) => (seams.forward ? seams.forward(h) : Promise.resolve({ outcome: 'accepted', duplicate: false })) },
      exports: { exportOne: async ({ message, due, offered }) => (exported.push({ due, offered }), { outcome: 'released', event: { id: message.id } as never }) },
      local: { deliver: seams.deliver ?? (async () => {}) },
      resume: { resume: seams.resume ?? (async () => {}) },
    });
    const erase = () => store.eraseSubject({ tenantId: T, scopeId: S, subjectId: ALICE, at: AT });
    return { db, sql, store, relay, clock, erase, exported };
  };
  const asking = (body: unknown, deadline: number, id = ulid()) => ({
    id,
    tenantId: T,
    scopeId: S,
    to: 'billing',
    type: 'quote',
    body,
    deadline,
    resume: { module: 'm', operation: 'o', attemptId: id },
  });
  const inbound = (body: unknown): RelayEnvelope => ({
    tenantId: T as never,
    caller: { app: 'billing', scopeId: ulid() as never, actor: 'app' },
    target: { app: 'shop', scopeId: S as never },
    message: { id: ulid(), kind: 'request', scopeId: ulid() as never, type: 't', body, committedAt: AT, deadline: START + 60_000 } as RelayEnvelope['message'],
  });
  const isRedacted = (v: unknown) => JSON.stringify(v) === redactedIntentPayload(ALICE, AT);

  it('says what each app imports, and what it takes as a contract member, on a retry too (K-75, D-89)', async () => {
    let lost = true;
    const b = relayOver({
      forward: async () => {
        if (!lost) return { outcome: 'accepted', duplicate: false };
        lost = false;
        throw new Error('the answer was lost');
      },
    });
    const event = message(ulid());
    await expect(b.relay.receiver().deliver(event)).rejects.toThrow(/was lost/);
    await b.relay.receiver().deliver(event);
    const asked = { due: ['order.placed', 'order.paid'], offered: [OFFERED] };
    expect(b.exported).toEqual([asked, asked]);
  });

  it('does not take an app’s own marker key for an erasure', async () => {
    const sent: RelayHandoff[] = [];
    const b = relayOver({ forward: async (h) => (sent.push(h), { outcome: 'accepted', duplicate: false }) });
    const forged = { _substratRedacted: { note: `still about ${ALICE}` } };
    b.relay.request(asking(forged, START + 60_000));
    b.erase();
    await b.relay.pass();
    expect(isRedacted(sent[0]!.message.body)).toBe(true);
  });

  it('sends, delivers and resumes what an erasure left, when it lands during an earlier call of the pass', async () => {
    const sent: unknown[] = [];
    const delivered: unknown[] = [];
    const resumed: unknown[] = [];
    let erased = false;
    const eraseOnce = () => {
      if (!erased) {
        erased = true;
        b.erase();
      }
    };
    const b = relayOver({
      forward: async (h) => {
        eraseOnce();
        sent.push(h.message.body);
        return { outcome: 'accepted', duplicate: false };
      },
      deliver: async (e) => {
        eraseOnce();
        delivered.push(e.message.body);
      },
      resume: async (r) => {
        eraseOnce();
        resumed.push(r.result);
      },
    });
    b.relay.request(asking({ for: 'nobody' }, START + 60_000));
    b.relay.request(asking({ for: ALICE }, START + 60_000));
    await b.relay.pass();
    expect(isRedacted(sent[1])).toBe(true);

    erased = false;
    b.relay.accept(inbound({ first: true }));
    b.relay.accept(inbound({ about: ALICE }));
    await b.relay.pass();
    expect(isRedacted(delivered[1])).toBe(true);

    erased = false;
    const [one, two] = [ulid(), ulid()];
    for (const id of [one, two]) {
      b.relay.request(asking({}, START + 60_000, id));
      b.relay.accept({ ...inbound({ answer: ALICE }), message: { id: ulid(), kind: 'reply', requestId: id, scopeId: ulid(), type: 'r', body: { answer: ALICE }, committedAt: AT } as RelayEnvelope['message'] });
    }
    await b.relay.pass();
    const replies = resumed.map((r) => (r as { reply?: { body: unknown } }).reply?.body);
    expect(replies.filter((r) => r !== undefined).every(isRedacted)).toBe(true);
  });

  it('keeps erased content out of a failure that comes back after the erasure', async () => {
    const b = relayOver({
      forward: async (h) => {
        b.erase();
        throw new Error(`receiver said no to ${JSON.stringify(h.message.body)}`);
      },
    });
    b.relay.request(asking({ for: ALICE }, START + 60_000));
    await b.relay.pass();
    const [row] = b.db.prepare('SELECT last_error FROM broker_relay_outgoing').all() as { last_error: string }[];
    expect(row!.last_error).toBe(REDACTED_FAILURE_NOTE);
  });

  it('answers a repeated request with its wait even at its deadline, and sends none past it', async () => {
    const sent: string[] = [];
    const b = relayOver({
      forward: async (h) => {
        // The first send takes the pass past the second request's deadline.
        b.clock.now = START + 2_000;
        sent.push(h.message.id);
        return { outcome: 'accepted', duplicate: false };
      },
    });
    const first = asking({}, START + 60_000);
    const second = asking({}, START + 1_000);
    b.relay.request(first);
    b.relay.request(second);
    await b.relay.pass();
    expect(sent).toEqual([first.id]);
    expect(b.relay.waitOf(second.id)).toMatchObject({ state: 'expired', reason: 'deadline' });
    expect(b.relay.outgoingState(second.id)).toBe('abandoned');
    // A repeat after the deadline is the same wait, not a refusal.
    expect(b.relay.request(second)).toMatchObject({ requestId: second.id, state: 'expired' });
  });

  it("keeps an event's hops for the retention after its last hop settles, not after it was resolved", async () => {
    let refuse = true;
    const b = relayOver({ forward: async () => (refuse ? Promise.reject(new Error('down')) : { outcome: 'accepted', duplicate: false }) }, { retentionMs: 1_000 });
    const receiver = b.relay.receiver();
    const id = ulid();
    const message = { id, kind: 'event' as const, tenantId: T, scopeId: S, type: 't', body: JSON.stringify({ id, schema_version: 1 }), committedAt: AT };
    await expect(receiver.deliver(message)).rejects.toThrow();
    // Owed well past the retention, then accepted.
    b.clock.now = START + 5_000;
    refuse = false;
    await receiver.deliver(message);
    b.relay.prune(b.clock.now + 500);
    expect(b.relay.hops(id).map((h) => h.state)).toEqual(['accepted']);
    b.relay.prune(b.clock.now + 1_000);
    expect(b.relay.hops(id)).toEqual([]);
  });
});
