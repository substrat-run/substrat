import { describe, expect, it } from 'vitest';
import { dashboardRoutes } from '../src/routes.js';

/**
 * #3472: the trace route's published output keeps the plane's optional `deliveries` source, which
 * the mount's output parse would otherwise strip, and still takes an answer from before it.
 */
const answer = {
  traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
  since: '2026-11-30T08:55:00.000Z',
  until: '2026-11-30T10:00:00.000Z',
  hops: [],
  awaiting: [],
  sources: { logs: { state: 'read', detail: null }, lake: { state: 'read', detail: null }, broker: { state: 'read', detail: null } },
  incomplete: false,
};

describe('dashboard/get-trace output', () => {
  const output = dashboardRoutes['dashboard/get-trace'].output;

  it('keeps the deliveries source when the plane sends it, and adds none when it does not', () => {
    const withDeliveries = output.parse({ ...answer, sources: { ...answer.sources, deliveries: { state: 'failed', detail: 'the lake timed out' } } });
    expect(withDeliveries.sources.deliveries).toEqual({ state: 'failed', detail: 'the lake timed out' });
    expect('deliveries' in output.parse(answer).sources).toBe(false);
  });
});
