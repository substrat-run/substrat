/**
 * A5 (#3471): the delivery-broker switches still read, the way `DIRECTORY_MIRROR` is, the live selection
 * pending a version's proof (K-74), and the hold a live scope's drain runs with.
 */
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import {
  BROKER_LIVE_HOLD_MS,
  BROKER_PEER_RETURNED_KICK,
  DRAIN_RETIRED_HOLD_FROM,
  brokerAskedFor,
  brokerHoldFrom,
  brokerPeerHoldOf,
  peerCallsReturnedIn,
  deliveryBrokerSwitchesOf,
  drainRetiredConfigured,
  drainRetiredTally,
  peerRetiredTally,
  lakeHoldOf,
  parseAppSwitch,
  parseTenantSwitch,
} from '../src/delivery-broker-switch.js';

describe('delivery broker switches (A5)', () => {
  const [a, b] = [ulid(), ulid()];

  it('D-90 (§5): holds young peer calls for the broker only where they are its and the drain holds nothing else for it', () => {
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const from = new Date(now - BROKER_LIVE_HOLD_MS).toISOString();
    const peer = { mode: 'live' as const, peer: true as const };
    // A broker's kick or the drain object's return: the broker's peer receiver keeps its young calls.
    expect(brokerPeerHoldOf(peer, undefined, now)).toEqual({ from, returned: new Set() });
    expect(brokerPeerHoldOf(peer, undefined, now, { holdMs: 1_000, returned: ['a'] })).toEqual({ from: new Date(now - 1_000).toISOString(), returned: new Set(['a']) });
    // Off, not live, or a drain already holding for the broker: no peer hold. The going-live kick holds none, and says so.
    expect(brokerPeerHoldOf({ mode: 'live' }, undefined, now)).toBeUndefined();
    expect(brokerPeerHoldOf({ mode: 'off', peer: true }, undefined, now)).toBeUndefined();
    expect(brokerPeerHoldOf(peer, from, now)).toBeUndefined();
    expect(brokerPeerHoldOf(peer, undefined, now, { seed: true })).toMatchObject({ seed: true });
    // The calls a pass's wants hand back.
    expect(peerCallsReturnedIn(new Set(['intents', 'broker', `${BROKER_PEER_RETURNED_KICK}x`, `${BROKER_PEER_RETURNED_KICK}y`]))).toEqual(['x', 'y']);
    expect(peerCallsReturnedIn(null)).toEqual([]);
  });

  it('lifts only the requested phase’s hold when a broker kick coalesces with a regular kick', () => {
    const forIntents = new Set(['intents', 'events', 'broker']);
    const forLake = new Set(['intents', 'events', 'broker-lake']);
    expect([brokerAskedFor(forIntents, 'intents'), brokerAskedFor(forIntents, 'events')]).toEqual([true, false]);
    expect([brokerAskedFor(forLake, 'intents'), brokerAskedFor(forLake, 'events')]).toEqual([false, true]);
    expect(brokerAskedFor(null, 'events')).toBe(false);
  });

  it('selects every scope pending its version, none unproven, and asks a proof of a production install alone', () => {
    const app = 'acme/todo';
    const selected = deliveryBrokerSwitchesOf({});
    const unproven = deliveryBrokerSwitchesOf({}, false);
    expect([selected.modeFor(a, app), selected.modeFor(b), unproven.modeFor(a, app)]).toEqual(['live', 'live', 'off']);
    expect([selected.liveProofFor(a, app, true), selected.liveProofFor(a, app, false)]).toEqual(['leaves', null]);
  });

  it.each(['invalid-tenant:drive', 'extra/path/name', 'drive:extra', ''])(
    'refuses a malformed pair in a list switch (%s), and `off` beside an entry',
    (badApp) => {
      const bad = badApp === 'invalid-tenant:drive' ? badApp : `${a}:${badApp}`;
      expect(() => parseAppSwitch('DELIVERY_BROKER_LAKE', `${b},${a}:t-5ra4yxscep/drive-vertical,${bad}`)).toThrow();
      expect(() => parseAppSwitch('DELIVERY_BROKER_LAKE', `off,${a}:team/app`)).toThrow(/off must stand alone/);
      expect(() => parseTenantSwitch('DELIVERY_BROKER_LAKE', `${a},acme`)).toThrow(/not a tenant id: acme/);
    },
  );

  it('A6: gives the lake to the broker only for a live tenant or app it names, and reads a value it cannot read as off', () => {
    const app = 'acme/shop';
    expect(deliveryBrokerSwitchesOf({}).lakeFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE: 'off' }).lakeFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE: a }).lakeFor(a, app)).toBe(true);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE: `${a}:${app}` }).lakeFor(a, app)).toBe(true);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE: `${a}:${app}` }).lakeFor(a, 'acme/crm')).toBe(false);
    // Lake without live is off: a scope whose version is not proven.
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE: 'all' }, false).lakeFor(a, app)).toBe(false);
    // A malformed lake value turns the lake off and leaves live alone.
    const bad = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE: `${a},acme` });
    expect([bad.modeFor(a, app), bad.lakeFor(a, app)]).toEqual(['live', false]);
  });

  it('K-74: owes the relay only the scopes of a live tenant or app it names, and reads a value it cannot read as off', () => {
    const app = 'acme/shop';
    expect(deliveryBrokerSwitchesOf({}).relayFor(a, app)).toBe(false);
    for (const named of [a, `${a}:${app}`, 'all']) {
      const s = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_RELAY: named });
      expect([s.relayFor(a, app), s.relayFor(a, app, 'prod'), s.relayFor(a, app, 'staging')]).toEqual([true, true, false]);
    }
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_RELAY: `${a}:${app}` }).relayFor(a, 'acme/crm')).toBe(false);
    // D-83: the environments' opt-in widens which scopes of a named app owe it, never which apps.
    const environments = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_RELAY: `${a}:${app}`, ENVIRONMENT_BROKER_RELAY: 'on' });
    expect([environments.relayFor(a, app, 'staging'), environments.relayFor(a, 'acme/crm', 'staging')]).toEqual([true, false]);
    // Relay without live is off, and so is a value it cannot read (live stays).
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_RELAY: 'all' }, false).relayFor(a, app)).toBe(false);
    const bad = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_RELAY: `${a},acme` });
    expect([bad.modeFor(a, app), bad.relayFor(a, app)]).toEqual(['live', false]);
  });

  it('D-90 (§5): gives the broker its scopes\' queued peer calls only for a live production install it names, off by default', () => {
    const app = 'acme/shop';
    expect(deliveryBrokerSwitchesOf({}).peerFor(a, app)).toBe(false);
    for (const named of [a, `${a}:${app}`, 'all']) {
      const s = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_PEER: named });
      // Production's scopes only: a named environment's queued call stays the drain's (through the router).
      expect([s.peerFor(a, app), s.peerFor(a, app, 'prod'), s.peerFor(a, app, 'staging')]).toEqual([true, true, false]);
    }
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_PEER: `${a}:${app}` }).peerFor(a, 'acme/crm')).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_PEER: `${a}:${app}` }).peerFor(b, app)).toBe(false);
    // Peer without live is off, and so is a value it cannot read (live stays).
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_PEER: 'all' }, false).peerFor(a, app)).toBe(false);
    const bad = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_PEER: `${a},acme` });
    expect([bad.modeFor(a, app), bad.peerFor(a, app)]).toEqual(['live', false]);
  });

  it("A6: gives a named environment's lake to its broker only where the environments switch names it too", () => {
    const app = 'acme/shop';
    const on = { DELIVERY_BROKER_LAKE: a };
    // Off by default: the lake switch alone reaches production and no environment.
    expect(deliveryBrokerSwitchesOf(on).lakeEnvironmentsFor(a, app)).toBe(false);
    expect([deliveryBrokerSwitchesOf(on).lakeFor(a, app, 'prod'), deliveryBrokerSwitchesOf(on).lakeFor(a, app, 'staging')]).toEqual([true, false]);
    // A tenant, or its exact pair, opts its environments in, beside live and the lake.
    for (const named of [a, `${a}:${app}`, 'all']) {
      const s = deliveryBrokerSwitchesOf({ ...on, DELIVERY_BROKER_LAKE_ENVIRONMENTS: named });
      expect([s.lakeEnvironmentsFor(a, app), s.lakeFor(a, app, 'staging')]).toEqual([true, true]);
    }
    const pair = deliveryBrokerSwitchesOf({ ...on, DELIVERY_BROKER_LAKE_ENVIRONMENTS: `${a}:${app}` });
    expect([pair.lakeFor(a, 'acme/crm', 'staging'), pair.lakeFor(b, app, 'staging')]).toEqual([false, false]);
    // The reach gate asks per tenant and app, so a tenant or app outside the rollout is ruled out unread.
    expect([pair.lakeEnvironmentsFor(a, 'acme/crm'), pair.lakeEnvironmentsFor(b, app)]).toEqual([false, false]);
    // Never without the lake or live, and a value it cannot read is off (and production keeps its lake).
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE_ENVIRONMENTS: a }).lakeFor(a, app, 'staging')).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LAKE: a, DELIVERY_BROKER_LAKE_ENVIRONMENTS: a }, false).lakeFor(a, app, 'staging')).toBe(false);
    const bad = deliveryBrokerSwitchesOf({ ...on, DELIVERY_BROKER_LAKE_ENVIRONMENTS: `${a},acme` });
    expect([bad.lakeEnvironmentsFor(a, app), bad.lakeFor(a, app, 'staging'), bad.lakeFor(a, app)]).toEqual([false, false, true]);
  });

  it("holds a live tenant's young intents from every kick but its broker's", () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    expect(brokerHoldFrom('live', false, now)).toBe(new Date(now - BROKER_LIVE_HOLD_MS).toISOString());
    expect(brokerHoldFrom('live', true, now)).toBeUndefined();
    expect(brokerHoldFrom('off', false, now)).toBeUndefined();
  });

  it('D-90 (§5): retires the drain for the peer calls it is named for, off by default, and only where they are the broker\'s', () => {
    const app = 'acme/shop';
    const on = deliveryBrokerSwitchesOf({ DELIVERY_DRAIN_PEER_RETIRED: `${a}:${app}` });
    expect([on.peerRetiredFor(a, app), on.peerRetiredFor(a, 'acme/crm'), on.peerRetiredFor(b, app), on.peerFor(a, app)]).toEqual([true, false, false, false]);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_PEER: 'all' }).peerRetiredFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_DRAIN_PEER_RETIRED: 'all' }, false).peerRetiredFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_DRAIN_PEER_RETIRED: `${a},acme` }).peerRetiredFor(a, app)).toBe(false);

    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const young = new Date(now - BROKER_LIVE_HOLD_MS).toISOString();
    const held = { from: DRAIN_RETIRED_HOLD_FROM, returned: new Set(), retired: { overdueBefore: young } };
    const retired = { mode: 'live' as const, peer: true as const, peerRetired: true as const };
    // Every drain holds them, one that already holds young intents for the broker included.
    expect([brokerPeerHoldOf(retired, undefined, now), brokerPeerHoldOf(retired, young, now)]).toEqual([held, held]);
    expect(brokerPeerHoldOf({ mode: 'live', peerRetired: true }, undefined, now)).toBeUndefined();

    const tally = peerRetiredTally();
    for (const r of [{ peerRetired: true as const, peerLeftToBroker: 3, peerOverdue: 2 }, { peerRetired: true as const, peerCrowded: 16 }, { peerLeftToBroker: 9 }, { peerRetirementHeld: true as const }]) tally.add(r);
    expect(tally.log()).toEqual({ scopes: 2, heldCalls: 3, overdueScopes: 1, overdueCalls: 2, crowdedCalls: 16, heldScopes: 1 });
  });

  it('G: retires the drain only where the scope is live, holds a retired scope from the epoch, and tallies what it would have run', () => {
    const app = 'team/app';
    const on = deliveryBrokerSwitchesOf({ DELIVERY_DRAIN_RETIRED: `${a}:${app}` });
    expect([on.drainRetiredFor(a, app), on.drainRetiredFor(a, 'team/other'), on.drainRetiredFor(b, app)]).toEqual([true, false, false]);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_DRAIN_RETIRED: 'all' }, false).drainRetiredFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_DRAIN_RETIRED: `${a},acme` }).drainRetiredFor(a, app)).toBe(false);
    expect([drainRetiredConfigured(undefined), drainRetiredConfigured(' off '), drainRetiredConfigured(a)]).toEqual([false, false, true]);
    const now = Date.parse('2026-11-28T10:00:00Z');
    expect(brokerHoldFrom('live', false, now, BROKER_LIVE_HOLD_MS, true)).toBe(DRAIN_RETIRED_HOLD_FROM);
    expect(brokerHoldFrom('live', true, now, BROKER_LIVE_HOLD_MS, true)).toBeUndefined();
    const tally = drainRetiredTally();
    const reports = [{ drainRetired: true as const, leftToBroker: 3, brokerOverdue: 1 }, { drainRetired: true as const, crowded: 16 }, { leftToBroker: 9 }, { retirementHeld: true as const, leftToBroker: 2 }];
    for (const r of reports) tally.add(r);
    // H (#3473): a scope the guard kept on the hold is counted apart, and none of its intents are the broker's.
    expect(tally.log()).toEqual({ scopes: 2, heldIntents: 3, overdueScopes: 1, overdueIntents: 1, crowdedScopes: 1, crowdedIntents: 16, heldUnproven: 1 });
  });

  it("G: retires the lake's backstop with the drain: a retired scope's kick holds every event and marks the backstop's as overdue", () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    const backstop = new Date(now - BROKER_LIVE_HOLD_MS).toISOString();
    expect(lakeHoldOf(false, false, now)).toEqual({ brokerHoldFrom: backstop });
    expect(lakeHoldOf(true, false, now)).toEqual({ brokerHoldFrom: DRAIN_RETIRED_HOLD_FROM, brokerOverdueBefore: backstop });
    // The broker's own ask ships its events unheld, retired or not.
    expect([lakeHoldOf(false, true, now), lakeHoldOf(true, true, now)]).toEqual([{}, {}]);
  });
});
