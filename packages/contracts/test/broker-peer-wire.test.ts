/**
 * D-90 (§5): the broker reads the control plane's answer to a peer ask strictly. Anything but a
 * well-formed answer under `peer` is the drain's, so a broker never settles a call from a reply it does
 * not understand (a control plane from before this wire answers a drain report).
 */
import { describe, expect, it } from 'vitest';
import { brokerPeerAnswerOf } from '../src/index.js';

describe('brokerPeerAnswerOf', () => {
  it('takes each of the four answers and reads every other reply as the drain\'s', () => {
    const settle = { status: 'done' as const, result: { invoked: 'x' } };
    expect(brokerPeerAnswerOf({ peer: { settle } })).toEqual({ settle });
    expect(brokerPeerAnswerOf({ peer: { settle: { status: 'pending', lastError: 'later' }, follow: true } })).toEqual({
      settle: { status: 'pending', lastError: 'later' },
      follow: true,
    });
    expect(brokerPeerAnswerOf({ peer: { running: true } })).toEqual({ running: true });
    expect(brokerPeerAnswerOf({ peer: { deferred: true, reason: 'held' } })).toEqual({ deferred: true, reason: 'held' });
    const until = '2026-12-28T12:00:00.000Z';
    expect(brokerPeerAnswerOf({ peer: { deferred: true, reason: 'paused', until } })).toEqual({ deferred: true, reason: 'paused', until });
    expect(brokerPeerAnswerOf({ peer: { owned: false } })).toEqual({ owned: false });
    for (const reply of [
      // A control plane from before: a drain report, or a declined broker ask.
      { drained: 0, done: 0, failed: 0, pending: 0, wake: { broker: 'live' } },
      { broker: 'declined' },
      { peer: { settle: { status: 'settled' } } },
      { peer: { settle, extra: 1 } },
      { peer: { deferred: 'yes', reason: 'held' } },
      { peer: { owned: true } },
      { peer: { running: false } },
      { peer: { deferred: true, reason: 'paused', until: 'next month' } },
      { peer: { running: true, settle } },
      null,
      'done',
    ]) {
      expect(brokerPeerAnswerOf(reply)).toEqual({ owned: false });
    }
  });
});
