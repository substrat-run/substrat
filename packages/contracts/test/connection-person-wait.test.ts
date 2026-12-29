import { describe, expect, it } from 'vitest';
import { connectionPersonWaitLine, connectionPersonWaitOf, connectorPersonWait } from '../src/index.js';

const SINCE = '2026-12-29T14:00:00.000Z';

describe('the line of a connection that waits for a person', () => {
  it.each(connectorPersonWait.options)('reads back as what it waits for and since when (%s)', (code) => {
    expect(connectionPersonWaitOf({ status: 'error', lastError: connectionPersonWaitLine(code, SINCE) })).toEqual({ code, since: SINCE });
  });

  it.each([
    ['no error', { status: 'active', lastError: null }],
    ['a connection that is no longer in error', { status: 'revoked', lastError: connectionPersonWaitLine('sign-in-ended', SINCE) }],
    ["a provider's own words", { status: 'error', lastError: 'waits for a person to sign in again at the provider, since yesterday' }],
    ['words after the line', { status: 'error', lastError: `${connectionPersonWaitLine('sign-in-ended', SINCE)} and more` }],
  ])('reads nothing off %s', (_name, row) => {
    expect(connectionPersonWaitOf(row)).toBeNull();
  });
});
