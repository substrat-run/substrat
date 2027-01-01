import { expect, it } from 'vitest';
import { gatedFenceOptions } from '../src/worker.js';

/** D-91: a team is told its list of outside hosts is in effect only where the whole way through the gate is set. */
it('says the fence is on for the apps behind the gate, only with every setting it stands on', () => {
  const on = { GATED_FENCE: 'on', FACET_EGRESS_APPS: 'acme/crm', EGRESS_GATE_SERVICE: 'substrat-vertical-egress' };
  expect(gatedFenceOptions(on)).toEqual({ gatedFence: { apps: new Set(['acme/crm']) } });
  expect(gatedFenceOptions({ ...on, FACET_EGRESS_APPS: 'all' })).toEqual({ gatedFence: { apps: 'all' } });
  for (const setting of Object.keys(on)) expect(gatedFenceOptions({ ...on, [setting]: undefined }), setting).toEqual({});
  expect(gatedFenceOptions({ ...on, GATED_FENCE: 'true' })).toEqual({});
});
