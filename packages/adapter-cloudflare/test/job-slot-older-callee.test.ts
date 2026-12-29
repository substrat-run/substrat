import { describe, expect, it } from 'vitest';
import { jobSlotCalls } from '../src/host.js';

/**
 * #3823: the slot questions put to a scope object that may predate them, or sit behind a supervisor that
 * does: it reads as no answer, never as a failed pass.
 */
describe('jobSlotCalls', () => {
  const older = (name: string) => async () => {
    throw new TypeError(`The RPC receiver does not implement the method "${name}".`);
  };

  it('an older object has no answer to the slot, and frees nothing', async () => {
    const calls = jobSlotCalls({ jobPassSlot: older('jobPassSlot'), jobSlotsRelease: older('jobSlotsRelease') });
    expect(await calls.passSlot!('m', 'j', 'r', 5)).toBeNull();
    expect(await calls.releaseSlots!('m', 'j', 5)).toBe(0);
  });

  it('an older supervisor in front of the object reads the same way', async () => {
    const supervisor = async () => {
      throw new Error("scope supervisor: no method 'jobPassSlot' to serve");
    };
    const calls = jobSlotCalls({ jobPassSlot: supervisor, jobSlotsRelease: supervisor });
    expect(await calls.passSlot!('m', 'j', 'r', 5)).toBeNull();
  });

  it('its twin: an object that answers is believed, and any other failure is thrown', async () => {
    const answers = jobSlotCalls({ jobPassSlot: async () => ({ admitted: false, live: 5, ahead: 2 }), jobSlotsRelease: async () => 3 });
    expect(await answers.passSlot!('m', 'j', 'r', 5)).toEqual({ admitted: false, live: 5, ahead: 2 });
    expect(await answers.releaseSlots!('m', 'j', 5)).toBe(3);
    const broken = jobSlotCalls({ jobPassSlot: async () => { throw new Error('storage is gone'); }, jobSlotsRelease: async () => 0 });
    await expect(broken.passSlot!('m', 'j', 'r', 5)).rejects.toThrow('storage is gone');
  });
});
