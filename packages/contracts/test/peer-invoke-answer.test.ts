import { describe, expect, it } from 'vitest';
import { commandAnswer, peerInvokeAnswerOf, PEER_INVOKE_KIND, type PlatformRequest } from '../src/index.js';

/**
 * one-model RFC §5.11: a queued peer call reads as one of three answers, from its own journal row.
 */
describe('peerInvokeAnswerOf', () => {
  const row = (over: Partial<PlatformRequest>): PlatformRequest =>
    ({
      id: '01JZ0000000000000000000000',
      kind: PEER_INVOKE_KIND,
      payload: { vertical: 'acme/crm', operation: 'customer/archive' },
      requestedBy: 'kernel',
      impersonation: null,
      status: 'pending',
      attempts: 0,
      lastError: null,
      failure: null,
      result: null,
      requestedAt: '2026-12-06T10:00:00.000Z',
      settledAt: null,
      ...over,
    }) as PlatformRequest;

  it.each([
    ['queued: accepted, with the id requestPlatform returned', row({}), { outcome: 'accepted', handle: '01JZ0000000000000000000000' }],
    [
      "delivered: done, with the target's result",
      row({ status: 'done', result: { invoked: 'customer/archive', result: { archived: true } } }),
      { outcome: 'done', result: { archived: true } },
    ],
    [
      'refused: the code the drain attributed',
      row({
        status: 'failed',
        lastError: "vertical 'acme/crm' is not installed in this tenant",
        failure: { origin: 'platform', code: 'not_found', permission: null },
      }),
      { outcome: 'refused', code: 'not_found', reason: "vertical 'acme/crm' is not installed in this tenant" },
    ],
    [
      'refused before refusals were attributed: no code',
      row({ status: 'failed', lastError: 'gave up' }),
      { outcome: 'refused', code: null, reason: 'gave up' },
    ],
  ])('%s', (_name, request, answer) => {
    expect(peerInvokeAnswerOf(request)).toEqual(answer);
    expect(commandAnswer.parse(answer)).toEqual(answer);
  });
});
