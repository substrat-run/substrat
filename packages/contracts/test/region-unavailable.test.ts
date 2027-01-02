import { describe, expect, it } from 'vitest';
import {
  REGION_CAPABILITIES,
  REGION_UNAVAILABLE,
  REGION_UNAVAILABLE_BINDING,
  regionGuard,
  regionLacks,
  regionRefusal,
  regionUnavailableValue,
} from '../src/index.js';

describe("what a region's app is not given (#4648)", () => {
  it('a region env names every capability it lacks, and nothing else', () => {
    const env = { [REGION_UNAVAILABLE_BINDING]: regionUnavailableValue() };
    expect(REGION_CAPABILITIES.map((what) => regionLacks(env, what))).toEqual(
      REGION_CAPABILITIES.map((what) => REGION_UNAVAILABLE.includes(what)),
    );
    expect(regionLacks(env, 'payments' as never)).toBe(false);
  });

  it('names are whole: a list holding only "mail" does not make "ai" lacking, and spaces do not matter', () => {
    const env = { [REGION_UNAVAILABLE_BINDING]: ' mail , telemetry' };
    expect(regionLacks(env, 'mail')).toBe(true);
    expect(regionLacks(env, 'telemetry')).toBe(true);
    expect(regionLacks(env, 'ai')).toBe(false);
    expect(regionLacks(env, 'files')).toBe(false);
  });

  it.each([[{}], [undefined], [null], [{ AI: {}, EMAIL: {} }], [{ [REGION_UNAVAILABLE_BINDING]: 7 }]])(
    'an env without the value, a script on Cloudflare among them, lacks nothing and is never refused: %j',
    (env) => {
      expect(REGION_CAPABILITIES.some((what) => regionLacks(env, what))).toBe(false);
      expect(() => REGION_CAPABILITIES.forEach((what) => regionGuard(env, what))).not.toThrow();
    },
  );

  it('the lacking list can shrink: every entry is in the fixed vocabulary, and a name off the list is not refused', () => {
    expect(REGION_UNAVAILABLE.every((what) => REGION_CAPABILITIES.includes(what))).toBe(true);
    expect(() => regionGuard({ [REGION_UNAVAILABLE_BINDING]: 'mail' }, 'ai')).not.toThrow();
  });

  it.each([
    ['ai', 'This region does not offer an AI model.'],
    ['files', 'This region does not offer file storage.'],
    ['mail', 'This region does not offer outgoing mail.'],
  ] as const)('a refused %s call is one 503 problem with a stable reason', (what, message) => {
    const env = { [REGION_UNAVAILABLE_BINDING]: regionUnavailableValue() };
    const caught = (() => {
      try {
        regionGuard(env, what);
      } catch (e) {
        return e;
      }
    })();
    expect(caught).toMatchObject({
      code: 'unavailable',
      message,
      extensions: { reason: `region_does_not_offer_${what}` },
    });
    expect(regionRefusal(what).code).toBe('unavailable');
  });
});
