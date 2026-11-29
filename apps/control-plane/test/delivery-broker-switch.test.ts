/**
 * A5 (#3471): the per-tenant delivery-broker switches, read the way `DIRECTORY_MIRROR` is, and the
 * hold a live tenant's drain runs with.
 */
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { BROKER_LIVE_HOLD_MS, brokerHoldFrom, deliveryBrokerSwitchesOf, parseTenantSwitch } from '../src/delivery-broker-switch.js';

describe('delivery broker switches (A5)', () => {
  const [a, b] = [ulid(), ulid()];

  it('is off unless a tenant is named or `all`; live implies shadow; a value it cannot read is off', () => {
    expect(deliveryBrokerSwitchesOf({}).modeFor(a)).toBe('off');
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: 'off' }).modeFor(a)).toBe('off');
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: ` ${a} , ` }).modeFor(a)).toBe('shadow');
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: a }).modeFor(b)).toBe('off');
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: 'all', DELIVERY_BROKER_LIVE: b }).modeFor(b)).toBe('live');
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: 'all', DELIVERY_BROKER_LIVE: b }).modeFor(a)).toBe('shadow');
    expect(() => parseTenantSwitch('DELIVERY_BROKER_LIVE', `${a},acme`)).toThrow(/not a tenant id: acme/);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: `${a},acme` }).modeFor(a)).toBe('off');
  });

  it("holds a live tenant's young intents from every kick but its broker's", () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    expect(brokerHoldFrom('live', false, now)).toBe(new Date(now - BROKER_LIVE_HOLD_MS).toISOString());
    expect(brokerHoldFrom('live', true, now)).toBeUndefined();
    expect(brokerHoldFrom('shadow', false, now)).toBeUndefined();
  });
});
