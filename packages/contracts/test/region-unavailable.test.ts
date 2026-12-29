import { describe, expect, it } from 'vitest';
import { REGION_UNAVAILABLE, REGION_UNAVAILABLE_BINDING, regionLacks, regionUnavailableValue } from '../src/index.js';

describe("what a region's app is not given (#4648)", () => {
  it('a region env names every capability it lacks, and nothing else', () => {
    const env = { [REGION_UNAVAILABLE_BINDING]: regionUnavailableValue() };
    expect(REGION_UNAVAILABLE.map((what) => regionLacks(env, what))).toEqual([true, true, true, true]);
    expect(regionLacks(env, 'payments' as never)).toBe(false);
  });

  it.each([[{}], [undefined], [null], [{ AI: {}, EMAIL: {} }], [{ [REGION_UNAVAILABLE_BINDING]: 7 }]])(
    'an env without the value, a script on Cloudflare among them, lacks nothing: %j',
    (env) => {
      expect(REGION_UNAVAILABLE.some((what) => regionLacks(env, what))).toBe(false);
    },
  );
});
