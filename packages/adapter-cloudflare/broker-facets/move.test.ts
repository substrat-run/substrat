/**
 * Step B, slice 1 (`broker-move.ts`): one broker's rows copied between its object's storage and its facet's,
 * both ways, and what refuses or gives up a copy. Over the platform's own two classes and the schema they
 * run: `fill` puts a row in every broker table there is, and says so when a later step adds one it misses.
 *
 * Nothing moves a broker yet, so the suite does by hand what a move will: it opens the facet for an attempt,
 * copies, ends the facet and opens it to serve. Each object is fresh: storage carries across `it`s.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { BROKER_DELIVERY_LAKE_BINDING, brokerName, PEER_RECEIVER, ulid, type BrokerMessage } from '@substrat-run/kernel';
import { BROKER_FACET, type BrokerCarried, type BrokerSupervisedReply } from '../src/broker-facet-seam.js';
import { BrokerEnd, copyBroker, type BrokerSource, type BrokerTarget } from '../src/broker-move.js';
import { BROKER_FAILED_PASSES_KEY } from '../src/delivery-broker-do.js';
import { definePlatformDeliveryBrokerDO, type PlatformBrokerEnv } from '../src/delivery-broker-platform.js';
import { openBrokerFacet } from '../src/delivery-broker-supervisor-do.js';
import { FIXTURE_APP, FIXTURE_CONTROL_PLANE_URL } from './fixture/constants.js';
import { fixtureSupervisorOptions, type FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const ObjectForm = definePlatformDeliveryBrokerDO();
type ObjectBroker = InstanceType<typeof ObjectForm>;
interface ServingFacet {
  supervisedCall(method: string, args: unknown[]): Promise<BrokerSupervisedReply>;
}

/** Small, so a table of a few rows takes several pages. */
const PAGE = 200;
/** The app's queued peer calls are not on the broker. */
const ASKED = { peerCalls: false };

/** The facet of an adapter from before the platform's facet had the peer receiver (D-90), which an app may pin. */
const withoutPeer = (facet: BrokerTarget): BrokerTarget => ({
  begin: async (attempt) => {
    const { facts, view } = await facet.begin(attempt);
    return { facts, view: { ...view, receivers: view.receivers.filter((r) => r.name !== PEER_RECEIVER) } };
  },
  take: (attempt, page) => facet.take(attempt, page),
  finish: (attempt, tail) => facet.finish(attempt, tail),
});

/** One object, its two databases, and the hands a move will have. */
function hands(state: DurableObjectState, name: string) {
  const objectEnv = {
    SCOPE: e.FAKE_SCOPE,
    CONTROL_PLANE_URL: FIXTURE_CONTROL_PLANE_URL,
    [BROKER_DELIVERY_LAKE_BINDING]: { send: async () => {} },
  } as unknown as PlatformBrokerEnv;
  const facet = (attempt?: string, carried: BrokerCarried[] = ['delivery-events']) =>
    openBrokerFacet(state, { env: e, options: fixtureSupervisorOptions(), name, carried, imports: null, ...(attempt ? { attempt } : {}) });
  const openObject = () => new ObjectForm(state, objectEnv);
  return {
    sql: (q: string, ...params: unknown[]) => state.storage.sql.exec(q, ...params).toArray(),
    openObject,
    /** The object's own storage as an end. `attempt` only on the way back, where its old rows are cleared. */
    object: (attempt?: string) => new BrokerEnd(state.storage, { open: openObject, ...(attempt ? { attempt: () => attempt, clears: true } : {}) }),
    facetFor: (attempt: string, carried?: BrokerCarried[]) => facet(attempt, carried) as BrokerSource & BrokerTarget,
    serving: () => facet() as ServingFacet,
    end: () => state.facets.abort(BROKER_FACET, new Error('move test: the facet opens in its other mode')),
    drop: () => state.facets.delete(BROKER_FACET),
  };
}
type Hands = ReturnType<typeof hands>;

async function on<T>(run: (h: Hands, state: DurableObjectState, tenant: string) => Promise<T>): Promise<T> {
  const tenant = ulid();
  const name = brokerName(tenant, FIXTURE_APP);
  return runInDurableObject(e.SCRATCH.get(e.SCRATCH.idFromName(name)), async (_i, state) => run(hands(state, name), state, tenant));
}

const AN_HOUR = 3_600_000;

/** A row in every table: through the broker's own calls where it has one, by hand where only a pass or a relay writes it. */
async function fill(h: Hands, state: DurableObjectState, tenantId: string): Promise<{ broker: ObjectBroker; scopeId: string; deadId: string }> {
  const broker = h.openObject();
  const scopeId = ulid();
  const now = Date.now();
  const message = (kind: 'event' | 'intent', body: string): BrokerMessage => ({
    id: ulid(), kind, tenantId, scopeId, type: 'null', body, committedAt: new Date(now).toISOString(), key: '17', expiresAt: now + AN_HOUR, repeatSafe: false,
  });
  const [waiting, dead, settled, held] = [message('event', `{"a":"it's 🧾","b":null}`), message('intent', '{}'), message('intent', '007'), message('event', '{"held":1}')];
  await broker.handOff([waiting]);
  await broker.handOff([dead, settled], { mode: 'live' });
  // From a scope of before K-74: owed no receiver, so held.
  await broker.handOff([held], { mode: 'shadow' } as never);
  await broker.eraseSubject({ tenantId, scopeId, subjectId: ulid(), at: new Date(now).toISOString() } as never);
  h.sql(`UPDATE broker_deliveries SET state = 'dead', attempts = 8, next_at = NULL, dead_at = ?, last_error = ?, last_status = 503 WHERE message_id = ?`, now, 'cut\u0000here', dead.id);
  h.sql(`UPDATE broker_deliveries SET state = 'delivered', next_at = NULL, settled_at = ? WHERE message_id = ?`, now, settled.id);
  h.sql(`INSERT INTO broker_receivers VALUES ('live', 5, 1, 30000, ?)`, now + 30_000);
  h.sql(`INSERT INTO broker_relay_hops VALUES (?, 'billing', 'owed', 1, NULL, ?)`, waiting.id, now);
  h.sql(`INSERT INTO broker_relay_outgoing (id, kind, tenant_id, scope_id, to_app, type, body, committed_at, state, created_at) VALUES (?, 'request', ?, ?, 'billing', 't', '{}', 'x', 'accepted', ?)`, ulid(), tenantId, scopeId, now);
  h.sql(`INSERT INTO broker_relay_inbox (caller_app, id, kind, envelope_body, received_at) VALUES ('billing', ?, 'event', '{}', ?)`, ulid(), now);
  h.sql(`INSERT INTO broker_waits (request_id, tenant_id, scope_id, to_app, resume, deadline, state) VALUES (?, ?, ?, 'billing', 'r', ?, 'expired')`, ulid(), tenantId, scopeId, now);
  h.sql(`INSERT INTO broker_shadow_records VALUES (?, 'event', ?, ?, 't', 'x', ?, ?)`, ulid(), tenantId, scopeId, now, now);
  h.sql(`INSERT INTO broker_shadow_starts VALUES (?, ?, 'event', '', ?)`, tenantId, scopeId, now);
  // Three numbered, the last two shipped: the numbering stands at 3, above the one row left.
  for (let i = 0; i < 3; i++) {
    h.sql(`INSERT INTO broker_delivery_events (at, tenant_id, scope_id, channel, receiver, message_id, step, outcome, attempts) VALUES ('x', ?, ?, 'intent', 'live', ?, 'retry', 'scheduled', 1)`, tenantId, scopeId, dead.id);
  }
  h.sql('DELETE FROM broker_delivery_events WHERE seq > 1');
  await state.storage.put(BROKER_FAILED_PASSES_KEY, { n: 2, at: now });
  // The fixture's plain object has no alarm handler.
  await state.storage.deleteAlarm();
  return { broker, scopeId, deadId: dead.id };
}

const numbered = (h: Hands) => h.sql(`SELECT seq FROM sqlite_sequence WHERE name = 'broker_delivery_events'`)[0]?.seq;
/** What staff would read of the broker, from either form. */
const reads = async (call: (method: 'deadLetters' | 'deliveryQueue' | 'marks' | 'counts', ...args: unknown[]) => Promise<unknown>, tenantId: string, scopeId: string) => ({
  dead: await call('deadLetters', { content: true }),
  marks: await call('marks', tenantId, scopeId),
  counts: await call('counts'),
  queue: await call('deliveryQueue', { content: true }),
});
const readsOfObject = (broker: ObjectBroker, t: string, s: string) =>
  reads((m, ...args) => (broker as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[m]!(...args), t, s);
const readsOfFacet = (facet: ServingFacet, t: string, s: string) => reads(async (m, ...args) => (await facet.supervisedCall(m, args)).value, t, s);
/** Without a queue's ages, which count from the moment it is read. */
const comparable = (v: unknown) =>
  JSON.parse(JSON.stringify(v, (k, x: unknown) => (/age|asOf|now/i.test(k) ? undefined : x))) as unknown;

describe('a broker copied between its object and its facet (step B, slice 1)', () => {
  it('goes there with every table, its numbering and its failed passes, serves there, and comes back with what happened meanwhile', async () => {
    await on(async (h, state, t) => {
      const { broker, scopeId, deadId } = await fill(h, state, t);
      const source = await h.object().facts();
      expect(source.tables.filter((x) => x.rows === 0).map((x) => x.name)).toEqual([]);
      expect(source.tables[0]!.name).toBe('broker_messages');
      expect(h.sql('SELECT held, COUNT(*) AS n FROM broker_messages GROUP BY held ORDER BY held')).toEqual([{ held: 0, n: 3 }, { held: 1, n: 1 }]);
      expect(source.counters).toEqual([{ name: 'broker_delivery_events', seq: 3 }]);
      const before = comparable(await readsOfObject(broker, t, scopeId));

      const report = await copyBroker(h.object(), h.facetFor('there'), 'there', { ...ASKED, pageBytes: PAGE });
      expect(report.rows).toBe(source.tables.reduce((n, x) => n + x.rows, 0));
      expect(report.pages).toBeGreaterThan(source.tables.length);
      expect(report.missingReceivers).toEqual([]);
      expect(await h.object().facts()).toEqual(source);

      // The same database, opened as the broker.
      h.end();
      expect(comparable(await readsOfFacet(h.serving(), t, scopeId))).toEqual(before);
      // A resend there is the lake's next number, 4, and not 1 or 2.
      expect((await h.serving().supervisedCall('resend', [deadId])).value).toBe(1);

      // Back, over the old rows and with the supervisor's marker standing, which only slice 2 takes away.
      state.storage.sql.exec('CREATE TABLE _substrat_supervisor (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      h.end();
      const facet = h.facetFor('back');
      const there = await facet.facts();
      expect(there.counters).toEqual([{ name: 'broker_delivery_events', seq: 4 }]);
      expect(there.tables).not.toEqual(source.tables);
      await copyBroker(facet, h.object('back'), 'back', { ...ASKED, pageBytes: PAGE });
      expect((await h.object().facts()).tables).toEqual(there.tables);
      expect(numbered(h)).toBe(4);
      expect(h.sql(`SELECT 1 FROM sqlite_master WHERE name = '_substrat_supervisor'`)).toHaveLength(1);
      state.storage.sql.exec('DROP TABLE _substrat_supervisor');
      const again = h.openObject();
      expect(await again.deadLetters()).toEqual([]);
      expect(await again.marks(t, scopeId)).toEqual(await broker.marks(t, scopeId));
    });
  });

  it('carries the numbering of a broker whose tables are all empty, both ways', async () => {
    await on(async (h, _state) => {
      h.openObject();
      h.sql(`INSERT INTO sqlite_sequence (name, seq) VALUES ('broker_delivery_events', 41)`);
      expect(await copyBroker(h.object(), h.facetFor('there'), 'there', ASKED)).toMatchObject({ rows: 0, pages: 0 });
      h.sql(`UPDATE sqlite_sequence SET seq = 40`);
      await copyBroker(h.facetFor('there'), h.object('back'), 'back', ASKED);
      expect(numbered(h)).toBe(41);
      // An object numbered past its facet never goes back to a number it gave out.
      h.sql(`UPDATE sqlite_sequence SET seq = 50`);
      await expect(copyBroker(h.facetFor('there'), h.object('back'), 'back', ASKED)).rejects.toThrow('numbered to 50 here, and would go back to 41');
    });
  });

  it('refuses before a row is copied, and says why', async () => {
    await on(async (h, state, t) => {
      await fill(h, state, t);
      const step = Number(h.sql('SELECT version FROM broker_schema')[0]!.version);
      const cases: { why: RegExp; make: () => unknown; undo: () => unknown; carried?: BrokerCarried[]; peerCalls?: true; older?: true; unsaid?: true }[] = [
        { why: /did not say whether the broker delivers/, make: () => {}, undo: () => {}, unsaid: true },
        { why: /has no receiver 'peer' for them/, make: () => {}, undo: () => {}, older: true, peerCalls: true },
        {
          why: /1 open deliveries are for the receiver 'peer', which the target does not have/,
          make: () => h.sql(`INSERT INTO broker_deliveries (message_id, receiver, state, next_at) SELECT id, 'peer', 'pending', 1 FROM broker_messages WHERE held = 0 LIMIT 1`),
          undo: () => h.sql(`DELETE FROM broker_deliveries WHERE receiver = 'peer'`),
          older: true,
        },
        {
          why: /does not carry: table notes/,
          make: () => h.sql('CREATE TABLE notes (a)'),
          undo: () => h.sql('DROP TABLE notes'),
        },
        {
          // It reads as the even number below it at both ends, so the compare calls them equal.
          why: /broker_deliveries holds a whole number beyond 2\^53/,
          make: () => h.sql(`UPDATE broker_deliveries SET attempts = 9007199254740993 WHERE state = 'dead'`),
          undo: () => h.sql(`UPDATE broker_deliveries SET attempts = 8 WHERE state = 'dead'`),
        },
        {
          why: /numbering of broker_delivery_events is beyond 2\^53/,
          make: () => h.sql(`UPDATE sqlite_sequence SET seq = 9007199254740993 WHERE name = 'broker_delivery_events'`),
          undo: () => h.sql(`UPDATE sqlite_sequence SET seq = 3 WHERE name = 'broker_delivery_events'`),
        },
        { why: /does not carry: key other/, make: () => state.storage.put('other', 1), undo: () => state.storage.delete('other') },
        {
          why: new RegExp(`schema is at step ${step + 1} and the target's at ${step}`),
          make: () => h.sql('UPDATE broker_schema SET version = version + 1'),
          undo: () => h.sql('UPDATE broker_schema SET version = version - 1'),
        },
        { why: /deliveryEvents is carried for the source and not for the target/, make: () => {}, undo: () => {}, carried: [] },
      ];
      for (const [i, c] of cases.entries()) {
        await c.make();
        const target = h.facetFor(`a${i}`, c.carried);
        await expect(copyBroker(h.object(), c.older ? withoutPeer(target) : target, `a${i}`, c.unsaid ? ({} as typeof ASKED) : { peerCalls: c.peerCalls === true })).rejects.toThrow(c.why);
        expect((await target.facts()).tables.every((x) => x.rows === 0)).toBe(true);
        h.drop();
        await c.undo();
      }
      // With each undone, the same broker goes.
      await copyBroker(h.object(), h.facetFor('last'), 'last', { peerCalls: true });
      // The attempt before it, still running, writes nothing into it; nor does a second copy of its own.
      const page = await h.object().page(null, PAGE);
      const held = await h.facetFor('last').facts();
      await expect(() => h.facetFor('last').take('a0', page)).rejects.toThrow("attempt 'a0' is not the one");
      await expect(() => h.facetFor('last').finish('a0', { counters: [], failedPasses: null })).rejects.toThrow("attempt 'a0' is not the one");
      await expect(copyBroker(h.object(), h.facetFor('last'), 'last', ASKED)).rejects.toThrow('the target already holds rows');
      expect(await h.facetFor('last').facts()).toEqual(held);
      // And a facet opened to serve is no end of a move.
      h.end();
      await expect(() => (h.serving() as unknown as BrokerTarget).take('last', page)).rejects.toThrow();
    });
  });

  it('answers a finished copy only once its own writes are confirmed', async () => {
    await on(async (h, state) => {
      const storage = new Proxy(state.storage, {
        get: (t, k) => {
          if (k === 'sync') return async () => { throw new Error('not confirmed'); };
          const v = Reflect.get(t, k, t) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
      const end = new BrokerEnd(storage, { open: h.openObject, attempt: () => 'a', clears: true });
      await end.begin('a');
      await expect(end.finish('a', { counters: [], failedPasses: null })).rejects.toThrow('not confirmed');
    });
  });

  it('gives up a copy that is not its source', async () => {
    await on(async (h, state, t) => {
      await fill(h, state, t);
      const cases: { what: string; says: RegExp; to: (real: BrokerTarget) => Partial<BrokerTarget> }[] = [
        {
          what: 'a page that never arrived',
          says: /rows in broker_marks: \d at the source, 0 at the target/,
          to: (real) => ({ take: async (a, p) => (p.table === 'broker_marks' ? undefined : real.take(a, p)) }),
        },
        {
          // What a compare through SQL's quote() calls equal.
          what: 'a text cut at its NUL',
          says: /broker_deliveries: the same number of rows, and not the same rows/,
          to: (real) => ({ take: async (a, p) => real.take(a, { ...p, rows: p.rows.map((r) => r.map((v) => (v === 'cut\u0000here' ? 'cut' : v))) }) }),
        },
        {
          what: 'a stamp left to the schema',
          says: /broker_messages: the same number of rows, and not the same rows/,
          to: (real) => ({ take: async (a, p) => real.take(a, { ...p, rows: p.rows.map((r) => r.map((v, i) => (p.columns[i] === 'settled_at' && p.table === 'broker_messages' ? null : v))) }) }),
        },
        {
          what: 'the numbering left to the rows',
          says: /numbering: .*"seq":3.* at the source, .*"seq":1.* at the target/,
          to: (real) => ({ finish: (a, tail) => real.finish(a, { ...tail, counters: [] }) }),
        },
        { what: 'the failed passes', says: /failed passes: /, to: (real) => ({ finish: (a, tail) => real.finish(a, { ...tail, failedPasses: null }) }) },
        {
          what: 'a source that went on taking rows',
          says: /rows in broker_marks: 3 at the source, 2 at the target/,
          to: (real) => ({
            finish: (a, tail) => {
              h.sql(`INSERT INTO broker_marks VALUES (?, 'late', 'event', 'x')`, t);
              return real.finish(a, tail);
            },
          }),
        },
      ];
      for (const [i, c] of cases.entries()) {
        const attempt = `g${i}`;
        const facet = h.facetFor(attempt);
        const real: BrokerTarget = {
          begin: (a) => facet.begin(a),
          take: (a, p) => facet.take(a, p),
          finish: (a, tail) => facet.finish(a, tail),
        };
        await expect(copyBroker(h.object(), { ...real, ...c.to(real) }, attempt, ASKED), c.what).rejects.toThrow(c.says);
        h.drop();
      }
    });
  });
});
