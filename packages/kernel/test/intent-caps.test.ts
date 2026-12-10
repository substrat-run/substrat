/**
 * B18 (K-74, owner decision 2026-12-08): the one rule both adapters decide a lifted cap by. The
 * contract suite holds the adapters to it on a live and a shadow scope; this holds every other
 * combination, the switch left off among them.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  assertBrokerLiveRoom,
  assertPlatformRequestRoom,
  brokerLiveRoomRefusal,
  brokerLiveRoutedRoomRefusal,
  BROKER_LIVE_MODULE_RESERVE_BYTES,
  BROKER_LIVE_MODULE_RESERVE_ROWS,
  MAX_PENDING_BROKER_LIVE_BYTES,
  PENDING_INTENT_LOAD_SQL,
  pendingIntentLoadOf,
  intentCapsLifted,
  isPlatformRequestRefusal,
  MAX_PENDING_BROKER_LIVE_REQUESTS,
  type IntentCapsFacts,
} from '../src/platform-request-cap.js';

const live: IntentCapsFacts = { switched: true, broker: true, mode: 'live', environment: null };

describe('intentCapsLifted', () => {
  it.each<[string, Partial<IntentCapsFacts>, boolean]>([
    ['production, live, broker bound, switch on', {}, true],
    ['the switch off (the default)', { switched: false }, false],
    ['no broker bound (a version without the platform broker)', { broker: false }, false],
    ['shadow, whose delivery is still the drain', { mode: 'shadow' }, false],
    ['off', { mode: null }, false],
    ['a named environment, live', { environment: 'staging' }, false],
  ])('%s', (_name, change, lifted) => {
    expect(intentCapsLifted({ ...live, ...change })).toBe(lifted);
  });
});

describe('the broker-live ceiling', () => {
  it('refuses at MAX_PENDING_BROKER_LIVE_REQUESTS, as the same marked refusal the cap throws', () => {
    expect(() => assertPlatformRequestRoom(MAX_PENDING_BROKER_LIVE_REQUESTS - 1, undefined, MAX_PENDING_BROKER_LIVE_REQUESTS)).not.toThrow();
    let refusal: unknown;
    try {
      assertPlatformRequestRoom(MAX_PENDING_BROKER_LIVE_REQUESTS, undefined, MAX_PENDING_BROKER_LIVE_REQUESTS);
    } catch (err) {
      refusal = err;
    }
    expect(isPlatformRequestRefusal(refusal)).toBe(true);
    expect((refusal as Error).message).toBe('too many pending platform requests (256); retry once some have drained');
  });
});

describe('the broker-live byte budget', () => {
  it('counts UTF-8 bytes of every column of pending rows only, on a real SQLite', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
      requested_by TEXT NOT NULL, impersonation TEXT, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, last_failure TEXT, result TEXT, requested_at TEXT NOT NULL, settled_at TEXT)`);
    const insert = db.prepare(
      `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, last_error, result, requested_at) VALUES (?, 'k', ?, ?, ?, ?, ?, 't')`,
    );
    // 'é' is two bytes and one character: the budget is the bytes the read carries.
    insert.run('a', '"éé"', '{}', 'pending', 'err', null);
    insert.run('b', '"x"', '{}', 'pending', null, '{"r":1}');
    insert.run('c', '"a very large settled payload"', '{}', 'done', null, null);
    const read = () => pendingIntentLoadOf(db.prepare(PENDING_INTENT_LOAD_SQL).get() as { c: unknown; b: unknown });
    // Each row: kind, payload, requested_by, then what else it holds, then its scalars (id 1, status 7,
    // attempts 1, requested_at 1): a restored row's are as stored, so they count too.
    const scalars = 1 + 7 + 1 + 1;
    expect(read()).toEqual({ rows: 2, bytes: 1 + 6 + 2 + 3 + scalars + (1 + 3 + 2 + 7 + scalars) });
    // Nothing bounds a kind's length, so a long one counts as surely as a long payload.
    db.prepare(
      `INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, requested_at) VALUES ('d', ?, '1', '{}', 't')`,
    ).run('k'.repeat(4096));
    expect(read()).toEqual({ rows: 3, bytes: 1 + 6 + 2 + 3 + scalars + (1 + 3 + 2 + 7 + scalars) + (4096 + 1 + 2 + scalars) });
    db.prepare(`UPDATE _substrat_platform_requests SET status = 'done'`).run();
    expect(read()).toEqual({ rows: 0, bytes: 0 });
    db.close();
  });

  it('is 4 MiB: at most 24 MiB once JSON escapes it sixfold, twice buffered still under a 128 MB Worker', () => {
    expect(MAX_PENDING_BROKER_LIVE_BYTES).toBe(4 * 1024 * 1024);
    expect(MAX_PENDING_BROKER_LIVE_BYTES * 6 * 2).toBeLessThanOrEqual(48 * 1024 * 1024);
  });

  it('refuses a row that would take the pending bytes past the budget, as the marked refusal', () => {
    const near = { rows: 1, bytes: MAX_PENDING_BROKER_LIVE_BYTES - 4 };
    expect(brokerLiveRoomRefusal(near, '"é"')).toBeNull();
    expect(brokerLiveRoomRefusal(near, '"éé"')).toBe(`pending platform requests too large (${MAX_PENDING_BROKER_LIVE_BYTES + 2} bytes)`);
    expect(brokerLiveRoomRefusal({ rows: MAX_PENDING_BROKER_LIVE_REQUESTS, bytes: 0 }, '1')).toBe('too many pending platform requests (256)');
    let refusal: unknown;
    try {
      assertBrokerLiveRoom(near, '"éé"');
    } catch (err) {
      refusal = err;
    }
    expect(isPlatformRequestRefusal(refusal)).toBe(true);
    expect((refusal as Error).message).toMatch(/too large .*; retry once some have drained$/);
  });

  it('refuses the next row once large stored payloads near the budget, far under the row ceiling', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE _substrat_platform_requests (id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
      requested_by TEXT NOT NULL, impersonation TEXT, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT, last_failure TEXT, result TEXT, requested_at TEXT NOT NULL, settled_at TEXT)`);
    const insert = db.prepare(`INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, requested_at) VALUES (?, 'k', ?, '{}', 't')`);
    // Seven 512 KiB payloads: 3.5 MiB in seven rows, where the old 32-row cap would have admitted 16 MiB.
    const big = JSON.stringify('x'.repeat(512 * 1024 - 2));
    for (let i = 0; i < 7; i++) insert.run(`r${i}`, big);
    const load = () => pendingIntentLoadOf(db.prepare(PENDING_INTENT_LOAD_SQL).get() as { c: unknown; b: unknown });
    expect(load().rows).toBe(7);
    // A small row still fits; one more 512 KiB row would take the read past the budget.
    expect(brokerLiveRoomRefusal(load(), '"small"')).toBeNull();
    expect(brokerLiveRoomRefusal(load(), big)).toMatch(/^pending platform requests too large \(\d+ bytes\)$/);
    // Settling one makes room for it again.
    db.prepare(`UPDATE _substrat_platform_requests SET status = 'done' WHERE id = 'r0'`).run();
    expect(brokerLiveRoomRefusal(load(), big)).toBeNull();
    db.close();
  });
});

describe('the module reserve a routed delivery leaves free (#3365 under B18)', () => {
  it('stops a routed delivery short of the ceiling and budget, where a module intent still fits', () => {
    const rowsLeft = MAX_PENDING_BROKER_LIVE_REQUESTS - BROKER_LIVE_MODULE_RESERVE_ROWS;
    const atRows = { rows: rowsLeft, bytes: 0 };
    expect(brokerLiveRoutedRoomRefusal({ rows: rowsLeft - 1, bytes: 0 }, '1')).toBeNull();
    expect(brokerLiveRoutedRoomRefusal(atRows, '1')).toBe(`too many pending platform requests for a routed delivery (${rowsLeft})`);
    expect(brokerLiveRoomRefusal(atRows, '1')).toBeNull();

    const bytesLeft = MAX_PENDING_BROKER_LIVE_BYTES - BROKER_LIVE_MODULE_RESERVE_BYTES;
    const atBytes = { rows: 1, bytes: bytesLeft - 1 };
    expect(brokerLiveRoutedRoomRefusal(atBytes, '1')).toBeNull();
    expect(brokerLiveRoutedRoomRefusal(atBytes, '12')).toBe(`pending platform requests too large for a routed delivery (${bytesLeft + 1} bytes)`);
    expect(brokerLiveRoomRefusal(atBytes, '12')).toBeNull();
  });
});
