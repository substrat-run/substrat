import { fleetDirectoryHealth } from '@substrat-run/contracts';
import { expect, it } from 'vitest';
import { healthLabels } from '../src/views/Regions';

it('words every state a region can report, the incomplete one in plain words', () => {
  for (const state of fleetDirectoryHealth.options) expect(healthLabels, state).toHaveProperty(state);
  expect(healthLabels.incomplete[1]).toBe('The node does not know the other nodes’ addresses yet');
});
