import { describe, expect, it } from 'vitest';
import { connectorStateFullLine, connectorStateNoticeOf, connectorStateOverOf, connectorStateUsageOf } from '../src/connector-state-limit.js';

describe('connector state limits in the tenant\'s words', () => {
  it('judges one long name first, then the count, then the size, and carries the number that breaks it', () => {
    const many = Array.from({ length: 2001 }, (_, i) => ({ key: `seen:${i}`, value: 1 }));
    expect(connectorStateOverOf([...many, { key: 'x'.repeat(1025), value: 1 }])).toEqual({ limit: 'key-length', longest: 1025 });
    // Counted in UTF-8 bytes, not characters: 342 three-byte letters are 1,026 bytes; 341 and 1,024 one-byte ones fit.
    expect(connectorStateOverOf([{ key: '\u8a9e'.repeat(342), value: 1 }])).toEqual({ limit: 'key-length', longest: 1026 });
    expect(connectorStateOverOf([{ key: '\u8a9e'.repeat(341), value: 1 }, { key: 'x'.repeat(1024), value: 1 }])).toBeNull();
    expect(connectorStateOverOf(many)).toEqual({ limit: 'keys', keys: 2001 });
    expect(connectorStateOverOf([{ key: 'token', value: 't' }, { key: 'blob:1', value: 'x'.repeat(520 * 1024) }])).toMatchObject({ limit: 'bytes', bytes: expect.any(Number) });
    expect(connectorStateOverOf(many.slice(0, 2000))).toBeNull();
  });

  it('says the limit, whose state and the numbers, and nothing taken from a key', () => {
    const keys = Array.from({ length: 2345 }, (_, i) => ({ key: `anna.svensson:/clients/acme/${i}.pdf`, value: 1 }));
    const kept = connectorStateFullLine(connectorStateOverOf(keys)!, 'app');
    expect(kept).toBe(`the app's connector stopped: it would keep 2,345 state entries for one app it is bound to, over the 2,000 it may keep. What it keeps was not changed; the app's maker has to make the connector keep less.`);
    for (const from of ['anna', 'acme', 'clients', '.pdf']) expect(kept).not.toContain(from);
    // One answer's own changes are told as sent: an answer of deletes only would keep fewer, not more.
    expect(connectorStateFullLine({ limit: 'keys', keys: 2100 }, 'connection', 'sent')).toBe(
      `the app's connector stopped: it sent 2,100 state changes for this connection in one answer, over the 2,000 one answer may carry. Nothing it sent was kept; the app's maker has to make the connector send fewer at once.`,
    );
    expect(connectorStateFullLine({ limit: 'bytes', bytes: 600 * 1024 }, 'connection')).toContain('it would keep 600 KiB of state for this connection, over the 512 KiB it may keep.');
    expect(connectorStateFullLine({ limit: 'key-length', longest: 1100 }, 'app')).toContain('a state name of 1,100 bytes for one app it is bound to, over the 1,024 a name may have.');
  });

  it('says how full a state is by the fuller of its two limits, and which state of a connection is fullest', () => {
    expect(connectorStateUsageOf(Array.from({ length: 1700 }, (_, i) => ({ key: `seen:${i}`, value: 1 })))).toEqual({ limit: 'keys', percent: 85 });
    expect(connectorStateUsageOf([{ key: 'blob', value: 'x'.repeat(450 * 1024) }])).toEqual({ limit: 'bytes', percent: 87 });
    expect(connectorStateNoticeOf({ '-': { limit: 'keys', percent: 81 }, s1: { limit: 'bytes', percent: 93 } })).toEqual({ limit: 'bytes', percent: 93, owner: 'app' });
    expect([undefined, null, {}, { '-': { percent: 90 } }].map(connectorStateNoticeOf)).toEqual([null, null, null, null]);
  });
});
