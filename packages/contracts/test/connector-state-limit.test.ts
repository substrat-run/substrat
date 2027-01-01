import { describe, expect, it } from 'vitest';
import { connectorStateFullLine, connectorStateKeyClass, connectorStateNoticeOf, connectorStateOverOf, connectorStateUsageOf } from '../src/connector-state-limit.js';

describe('connector state limits in the tenant\'s words', () => {
  it('names a key class only where the name in front of the first colon reads as one', () => {
    expect(['seen:a/b.pdf', 'cursor.v2:x', '/clients/a:b', 'a path with spaces:x', `${'x'.repeat(33)}:y`, 'plain'].map(connectorStateKeyClass)).toEqual(['seen', 'cursor.v2', null, null, null, null]);
  });

  it('judges one long key first, then the count, then the size, and says where most of it is', () => {
    const many = Array.from({ length: 2001 }, (_, i) => ({ key: i < 1500 ? `seen:${i}` : `page:${i}`, value: 1 }));
    expect(connectorStateOverOf([...many, { key: `seen:${'d/'.repeat(120)}`, value: 1 }])).toEqual({ limit: 'key-length', keyClass: 'seen' });
    expect(connectorStateOverOf(many)).toEqual({ limit: 'keys', keyClass: 'seen' });
    expect(connectorStateOverOf([{ key: 'token', value: 't' }, { key: 'blob:1', value: 'x'.repeat(520 * 1024) }])).toEqual({ limit: 'bytes', keyClass: 'blob' });
    expect(connectorStateOverOf(many.slice(0, 2000))).toBeNull();
  });

  it('never repeats a key in the line', () => {
    const path = 'seen:/clients/acme/contract.pdf';
    const line = connectorStateFullLine(connectorStateOverOf([{ key: `${path}${'/x'.repeat(100)}`, value: 1 }])!, 'app');
    expect(line).toBe(`the app's connector stopped: it would keep a state name longer than 200 characters for one app it is bound to, most of it under its "seen" keys. What it keeps was not changed; the app's maker has to make the connector keep less.`);
    expect(line).not.toContain('clients');
  });

  it('says how full a state is by the fuller of its two limits, and which state of a connection is fullest', () => {
    expect(connectorStateUsageOf(Array.from({ length: 1700 }, (_, i) => ({ key: `seen:${i}`, value: 1 })))).toEqual({ limit: 'keys', percent: 85 });
    expect(connectorStateUsageOf([{ key: 'blob', value: 'x'.repeat(450 * 1024) }])).toEqual({ limit: 'bytes', percent: 87 });
    expect(connectorStateNoticeOf({ '-': { limit: 'keys', percent: 81 }, s1: { limit: 'bytes', percent: 93 } })).toEqual({ limit: 'bytes', percent: 93, owner: 'app' });
    expect([undefined, null, {}, { '-': { percent: 90 } }].map(connectorStateNoticeOf)).toEqual([null, null, null, null]);
  });
});
