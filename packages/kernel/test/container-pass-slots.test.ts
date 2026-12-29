import { describe, expect, it } from 'vitest';
import { containerPassRegistration, type ContainerPassLauncher } from '../src/container-pass.js';

// #3823: what a container job's registration does with a store that does, or does not, answer the slot.
const launcher = {
  placementOf: () => ({ runtime: 'node24', instance: 'lite', passDeadlineMs: 1000, maxConcurrent: 2 }),
  launch: async () => {},
} as unknown as ContainerPassLauncher;
const run = { id: 'r1', module_id: 'm', job: 'j' };
const context = { tenantId: 't' as never, scopeId: 's' as never };

describe('containerPassRegistration slots', () => {
  it('parks a refused pass when the store answers the slot', async () => {
    const reg = containerPassRegistration(launcher, run, {
      ...context,
      slots: { livePasses: async () => 9, passSlot: async () => ({ admitted: false, live: 2, ahead: 1 }) },
    })!;
    expect(await reg.admit!()).toMatch(/container_pass_at_capacity.*2 of 2.*1 waiting before/);
    expect(reg.parks!()).toBe(true);
    expect(reg.slots).toBe(2);
  });

  it('counts the passes running and parks nothing when the store (an older one) has no answer', async () => {
    let asked = 0;
    const reg = containerPassRegistration(launcher, run, {
      ...context,
      slots: { livePasses: async () => (asked += 1, 2), passSlot: async () => null },
    })!;
    expect(await reg.admit!()).toMatch(/container_pass_at_capacity: 2 of 2/);
    expect(reg.parks!()).toBe(false);
    expect(asked).toBe(1);
  });
});
