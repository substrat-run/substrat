import { describe, expect, it } from 'vitest';
import type { PlatformRequestEntry } from '@substrat-run/contracts';
import { quotaWaitingOf } from '../src/quota-waiting.js';

const row = (over: Record<string, unknown>) =>
  ({
    id: 'r1', kind: 'send-email', status: 'pending', attempts: 1, payload: {}, requestedBy: null, result: null,
    lastError: null, requestedAt: '2026-12-12T00:00:00.000Z', settledAt: null, ...over,
  }) as unknown as PlatformRequestEntry;

describe('mail waiting for the daily quota (#4374)', () => {
  it('counts only pending send-email rows marked as waiting for the quota', () => {
    expect(
      quotaWaitingOf([
        row({ result: { waitsFor: 'daily-quota' } }),
        row({ id: 'r2', result: { waitsFor: 'daily-quota' } }),
        row({ id: 'r3' }),
        row({ id: 'r4', status: 'failed', result: { waitsFor: 'daily-quota' } }),
        row({ id: 'r5', kind: 'connector:scrive', result: { waitsFor: 'daily-quota' } }),
        { undecodable: true, id: 'r6', kind: 'send-email', status: 'pending', attempts: null, requestedAt: null, decodeError: 'attempts' },
      ]),
    ).toBe(2);
  });
});
