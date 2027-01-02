/**
 * #3474: the broker's exact counts per day (`broker-counts.ts`), the ship to the lake and its bounds,
 * and the trace a message carries from the commit that handed it off. At the store both adapters
 * share; each adapter's wiring is its own test.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { BROKER_COUNT_SHIP_MS, utcDay, type BrokerLakeRow, type BrokerLakeSink } from '../src/broker-counts.js';
import { BrokerTelemetry, type BrokerPoint } from '../src/broker-telemetry.js';
import { BrokerStore, messagesOf, runDeliveryPass, type BrokerMessage, type BrokerSql } from '../src/delivery-broker.js';
import { DeliveryFailure } from '../src/delivery-policy.js';
import { ulid } from '../src/ulid.js';

const T = 'tenant-a';
const S = 'scope-a';
const DAY = 86_400_000;
const NOW = Date.parse('2026-11-28T10:00:00.000Z');

const open = (): { db: DatabaseSync; sql: BrokerSql } => {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  return {
    db,
    sql: {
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
    },
  };
};

const event = (invocation: string | null = null): Record<string, unknown> => ({
  id: ulid(), type: 'thing.happened', payload: '{}', occurred_at: '2026-11-28T09:59:00.000Z', invocation_id: invocation,
});
const messages = (rows: Record<string, unknown>[], commit?: { invocationId: string | null; traceId: string | null }) =>
  messagesOf('event', rows, { tenantId: T, scopeId: S }, commit);

/** A store with one receiver, `hook`, that dead-letters on the second failure and never pauses. */
const store = (sql: BrokerSql, now: () => number) =>
  new BrokerStore(sql, {
    subscriptions: [{ name: 'hook', policy: { attempts: 2 } }],
    timing: { pauseAfterFailures: 1_000, deadLetterRetentionMs: DAY },
    random: () => 0,
    now,
  });

describe('the broker counts exactly, per day (#3474)', () => {
  it('counts each decision once, in its own transaction, and a repeat of one not at all', async () => {
    const { sql } = open();
    let clock = NOW;
    const s = store(sql, () => clock);
    const [a, b, c, d] = messages([event(), event(), event(), event()]);
    s.accept([a!, b!, c!, d!], clock);
    s.accept([a!, b!], clock); // a lost acknowledgement's repeat: stored nothing, counts nothing
    // a and d land; b fails twice and goes dead; c is refused at once (dead)
    const outcomes: Record<string, () => Promise<void>> = {
      [a!.id]: async () => undefined,
      [b!.id]: async () => { throw new Error('boom'); },
      [c!.id]: async () => { throw new DeliveryFailure('no such hook', { status: 404 }); },
      [d!.id]: async () => undefined,
    };
    const receivers = { hook: { deliver: (m: BrokerMessage) => outcomes[m.id]!() } };
    await runDeliveryPass(s, receivers, () => clock);
    clock += 60 * 60_000;
    await runDeliveryPass(s, receivers, () => clock);
    expect(s.resend(b!.id, undefined, clock)).toBe(1);
    expect(s.resend(b!.id, undefined, clock)).toBe(0); // a repeat moves nothing, counts nothing
    expect(s.discard(c!.id, undefined, clock)).toBe(1);
    // b goes dead again and expires a day later
    await runDeliveryPass(s, receivers, () => clock);
    await runDeliveryPass(s, receivers, () => (clock += 60 * 60_000));
    s.prune((clock += DAY + 1));
    const counts = s.counts();
    expect(new Set(counts.map((x) => x.day))).toEqual(new Set([utcDay(NOW), utcDay(clock)]));
    const all: Record<string, number> = {};
    for (const x of counts) all[`${x.outcome}@${x.receiver}`] = (all[`${x.outcome}@${x.receiver}`] ?? 0) + x.n;
    expect(all).toEqual({
      'received@': 4,
      'delivered@hook': 2,
      'retried@hook': 2,
      'dead@hook': 3,
      'resent@hook': 1,
      'discarded@hook': 1,
      'expired@hook': 1,
    });
    expect(counts.every((x) => x.tenantId === T && x.scopeId === S && x.channel === 'event')).toBe(true);
  });

  it('ships what the lake lacks, every five minutes at most, marks only what it shipped, and keeps a failed ship', async () => {
    const { sql } = open();
    const s = store(sql, () => NOW);
    s.accept(messages([event(), event()]), NOW);
    expect(s.nextCountShipAt()).toBe(NOW + BROKER_COUNT_SHIP_MS);
    const shipped: BrokerLakeRow[][] = [];
    let fail = true;
    let during: (() => void) | null = null;
    const sink: BrokerLakeSink = {
      ship: async (rows) => {
        if (fail) throw new Error('stream down');
        shipped.push(rows);
        during?.();
      },
    };
    await expect(s.shipCounts(sink, 'shop', NOW)).rejects.toThrow('stream down');
    expect(s.counts()[0]!.shipped).toBe(0);
    fail = false;
    // A count that moves while the ship is in flight goes again.
    during = () => s.accept(messages([event()]), NOW);
    expect(await s.shipCounts(sink, 'shop', NOW)).toBe(1);
    expect(JSON.parse(shipped[0]![0]!.row)).toEqual({
      day: utcDay(NOW), tenant_id: T, app: 'shop', scope_id: S, channel: 'event', receiver: '', outcome: 'received', n: 2,
    });
    expect(shipped[0]![0]).toMatchObject({ dataset: 'broker_count_days', tenantId: T, scopeId: S, at: utcDay(NOW), kind: 'received' });
    expect(s.counts()[0]).toMatchObject({ n: 3, shipped: 2 });
    during = null;
    await s.shipCounts(sink, 'shop', NOW);
    expect(JSON.parse(shipped[1]![0]!.row).n).toBe(3);
    expect(s.nextCountShipAt()).toBeNull();
    expect(await s.shipCounts(sink, 'shop', NOW)).toBe(0);
  });

  it('goes on above what another copy of the store counted and shipped, however often it is told (#3466)', async () => {
    const s = store(open().sql, () => NOW);
    const key = { day: utcDay(NOW), tenantId: T, scopeId: S, channel: 'event', receiver: '', outcome: 'received' } as const;
    s.accept(messages([event(), event()]), NOW);
    // Two when the copy was made; the copy counted three more and shipped four of the five.
    for (let i = 0; i < 2; i++) s.carryCounts([{ ...key, n: 5, shipped: 4 }, { ...key, receiver: 'b/on-b', outcome: 'dead', n: 1, shipped: 1 }], NOW);
    s.accept(messages([event()]), NOW);
    expect(s.counts()).toEqual([{ ...key, n: 6, shipped: 4 }, { ...key, receiver: 'b/on-b', outcome: 'dead', n: 1, shipped: 1 }].sort((x, y) => (x.receiver < y.receiver ? -1 : 1)));
    // A lower number takes nothing back.
    s.carryCounts([{ ...key, n: 1, shipped: 0 }], NOW);
    expect(s.counts().find((c) => c.outcome === 'received')).toMatchObject({ n: 6, shipped: 4 });
    const sent: BrokerLakeRow[] = [];
    await s.shipCounts({ ship: async (rows) => void sent.push(...rows) }, 'shop', NOW);
    expect(sent.map((r) => (JSON.parse(r.row) as { n: number }).n)).toEqual([6]);
  });

  it('keeps the original deadline while a busy counter keeps increasing', async () => {
    const { sql } = open();
    const s = store(sql, () => NOW);
    const due = NOW + BROKER_COUNT_SHIP_MS;
    for (let at = NOW; at <= due; at += 60_000) s.accept(messages([event()]), at);
    expect(s.nextCountShipAt()).toBe(due);

    let shipped = 0;
    await s.shipCounts({ ship: async ([row]) => { shipped = JSON.parse(row!.row).n; } }, 'shop', due);
    expect(shipped).toBe(6);
    expect(s.nextCountShipAt()).toBeNull();

    s.accept(messages([event()]), due + 60_000);
    expect(s.nextCountShipAt()).toBe(due + 60_000 + BROKER_COUNT_SHIP_MS);
  });

  it('retains the next window for an increase during a ship even when an older acknowledgement arrives late', async () => {
    const { sql } = open();
    const s = store(sql, () => NOW);
    s.accept(messages([event()]), NOW);
    const due = NOW + BROKER_COUNT_SHIP_MS;
    let releaseOlder!: () => void;
    const delayed = new Promise<void>((resolve) => { releaseOlder = resolve; });
    const older = s.shipCounts({ ship: () => delayed }, 'shop', due);

    const newerAt = due + 1_000;
    s.accept(messages([event()]), newerAt);
    await s.shipCounts({ ship: async () => { s.accept(messages([event()]), newerAt + 1_000); } }, 'shop', newerAt);
    expect(s.counts()[0]).toMatchObject({ n: 3, shipped: 2 });
    expect(s.nextCountShipAt()).toBe(newerAt + BROKER_COUNT_SHIP_MS);

    releaseOlder();
    await older;
    expect(s.counts()[0]).toMatchObject({ n: 3, shipped: 2 });
    expect(s.nextCountShipAt()).toBe(newerAt + BROKER_COUNT_SHIP_MS);
  });

  it('drops a day the lake has once it is 62 days old, and any day once 400', () => {
    const { sql } = open();
    const s = store(sql, () => NOW);
    const at = (days: number) => NOW - days * DAY;
    for (const days of [63, 64, 401]) s.accept(messages([event()]), at(days));
    // The 63-day count is in the lake; the 64-day and 401-day ones never shipped (no lake bound).
    sql.run('UPDATE broker_count_days SET shipped_n = n WHERE day = ?', utcDay(at(63)));
    s.accept(messages([event()]), NOW);
    s.prune(NOW);
    expect(s.counts().map((c) => c.day).sort()).toEqual([utcDay(at(64)), utcDay(NOW)].sort());
  });
});

describe('a message carries the trace it was committed under (#3474)', () => {
  const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

  it("stamps the commit's own rows only, keeps the invocation of every row, and carries both through the store", async () => {
    const { sql } = open();
    const s = store(sql, () => NOW);
    const mine = event('inv-now');
    const earlier = event('inv-earlier'); // a backlog from an earlier commit's failed handoff
    const unnamed = event(null);
    const sent = messages([mine, earlier, unnamed], { invocationId: 'inv-now', traceId: TRACE });
    expect(sent.map((m) => [m.invocationId ?? null, m.traceId ?? null])).toEqual([
      ['inv-now', TRACE],
      ['inv-earlier', null],
      [null, null],
    ]);
    const points: BrokerPoint[] = [];
    const telemetry = new BrokerTelemetry(s, { point: (p) => points.push(p), state: () => undefined }, { tenantId: T, app: 'shop' });
    telemetry.received(sent, new Set(), NOW);
    s.accept(sent, NOW);
    expect(s.current(mine.id as string)).toMatchObject({ traceId: TRACE, invocationId: 'inv-now' });
    await runDeliveryPass(s, { hook: { deliver: async () => { throw new DeliveryFailure('gone', { status: 410 }); } } }, () => NOW, undefined, telemetry.passObserver());
    // Receipts group by trace; each attempt's point names its message's trace.
    expect(points.filter((p) => p.step === 'receipt').map((p) => [p.traceId, p.messages]).sort()).toEqual([[null, 2], [TRACE, 1]].sort());
    expect(points.filter((p) => p.step === 'dead-letter').map((p) => [p.messageId, p.traceId])).toEqual(
      expect.arrayContaining([[mine.id, TRACE], [earlier.id, null]]),
    );
    expect(s.deadLetters({}, NOW).find((d) => d.messageId === mine.id)).toMatchObject({ traceId: TRACE, invocationId: 'inv-now' });
  });
});
