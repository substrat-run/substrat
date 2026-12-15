/**
 * A5 (#3471): the per-tenant delivery-broker switches, read the way `DIRECTORY_MIRROR` is, and the
 * hold a live tenant's drain runs with.
 */
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import {
  BROKER_LIVE_HOLD_MS,
  DRAIN_RETIRED_HOLD_FROM,
  brokerAskedFor,
  brokerHoldFrom,
  deliveryBrokerSwitchesOf,
  drainRetiredConfigured,
  drainRetiredTally,
  lakeHoldOf,
  parseTenantSwitch,
} from '../src/delivery-broker-switch.js';

describe('delivery broker switches (A5)', () => {
  const [a, b] = [ulid(), ulid()];

  it('lifts only the requested phase’s hold when a broker kick coalesces with a regular kick', () => {
    const forIntents = new Set(['intents', 'events', 'broker']);
    const forLake = new Set(['intents', 'events', 'broker-lake']);
    expect([brokerAskedFor(forIntents, 'intents'), brokerAskedFor(forIntents, 'events')]).toEqual([true, false]);
    expect([brokerAskedFor(forLake, 'intents'), brokerAskedFor(forLake, 'events')]).toEqual([false, true]);
    expect(brokerAskedFor(null, 'events')).toBe(false);
  });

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

  it('can roll back Drive independently without holding the issuer mail drain', () => {
    const drive = 't-5ra4yxscep/drive-vertical';
    const issuer = 'substrat-9yjbbn/auth-server';
    const entry = `${a}:${drive}`;
    const now = Date.parse('2026-11-28T10:00:00Z');
    const active = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: a, DELIVERY_BROKER_LIVE: `${entry},${b}` });
    expect(active.modeFor(a, drive)).toBe('live');
    expect(active.modeFor(a, 'other/drive-vertical')).toBe('shadow');
    expect(active.modeFor(b, issuer)).toBe('live'); // Legacy tenant-only entry.
    expect(brokerHoldFrom(active.modeFor(a, drive), false, now)).toBeDefined();
    expect(brokerHoldFrom(active.modeFor(a, drive), true, now)).toBeUndefined();
    expect(brokerHoldFrom(active.modeFor(a, issuer), false, now)).toBeUndefined();

    const rolledBack = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: a, DELIVERY_BROKER_LIVE: b });
    expect(rolledBack.modeFor(a, drive)).toBe('shadow');
    expect(rolledBack.modeFor(a, issuer)).toBe('shadow');
    expect(rolledBack.modeFor(b, issuer)).toBe('live');
    expect(brokerHoldFrom(rolledBack.modeFor(a, drive), false, now)).toBeUndefined();
  });

  it('takes `all` beside exact pairs, which still name their app, and refuses `off` beside anything', () => {
    const app = 'team/app';
    const both = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: `all,${a}:${app}` });
    expect([both.modeFor(a, app), both.modeFor(b, 'team/other')]).toEqual(['live', 'live']);
    expect([both.hasLiveApp(a, app), both.hasLiveApp(b, 'team/other'), deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: 'all' }).hasLiveApp(a, app)]).toEqual([true, false, false]);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: `off,${a}:${app}` }).modeFor(a, app)).toBe('off');
  });

  it('can add and roll back a tenant independently of the existing live and shadow lists', () => {
    const app = 'acme/todo';
    const untouched = ulid();
    const prior = { DELIVERY_BROKER_LIVE: `${a}:${app}`, DELIVERY_BROKER_SHADOW: b };
    const withExtra = deliveryBrokerSwitchesOf({ ...prior, DELIVERY_BROKER_LIVE_TENANTS: b });
    expect([withExtra.modeFor(a, app), withExtra.modeFor(a, 'acme/notes'), withExtra.modeFor(b, 'acme/notes'), withExtra.modeFor(untouched, app)])
      .toEqual(['live', 'off', 'live', 'off']);
    for (const extra of [undefined, 'off', 'all', `${b},not-a-tenant`, `${b}:${app}`]) {
      const rolledBack = deliveryBrokerSwitchesOf({ ...prior, DELIVERY_BROKER_LIVE_TENANTS: extra });
      expect([rolledBack.modeFor(a, app), rolledBack.modeFor(b, 'acme/notes'), rolledBack.modeFor(untouched, app)])
        .toEqual(['live', 'shadow', 'off']);
    }
  });

  it('says what a version must prove to be live: nothing where named, the broker for an additional tenant, all of it under `all`', () => {
    const app = 'acme/todo';
    const proofs = (live: string, extra?: string) => {
      const s = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: live, DELIVERY_BROKER_LIVE_TENANTS: extra });
      return [s.liveProofFor(a, app, true), s.liveProofFor(b, app, true), s.liveProofFor(b, app, false)];
    };
    expect(proofs('off', b)).toEqual([null, 'broker', 'broker']);
    expect(proofs(a, b)).toEqual([null, 'broker', 'broker']);
    expect(proofs('all')).toEqual(['leaves', 'leaves', null]);
    // `all` asks nothing of a scope that is no production install, whoever else names its tenant.
    expect(proofs(`all,${a}:${app}`, b)).toEqual([null, 'broker', null]);
    // Unproven, `all` and the additional tenants fall away together, and what is named stays.
    const prior = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: `all,${a}:${app}`, DELIVERY_BROKER_LIVE_TENANTS: b, DELIVERY_BROKER_SHADOW: b }, false);
    expect([prior.modeFor(a, app), prior.modeFor(a, 'acme/notes'), prior.modeFor(b, app)]).toEqual(['live', 'off', 'shadow']);
  });

  it.each(['invalid-tenant:drive', 'extra/path/name', 'drive:extra', ''])(
    'reads the entire live switch as off when a pair is malformed (%s)',
    (badApp) => {
      const drive = 't-5ra4yxscep/drive-vertical';
      const bad = badApp === 'invalid-tenant:drive' ? badApp : `${a}:${badApp}`;
      const mode = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: a, DELIVERY_BROKER_LIVE: `${b},${a}:${drive},${bad}` });
      expect(mode.modeFor(a, drive)).toBe('shadow');
      expect(mode.modeFor(b, drive)).toBe('off');
    },
  );

  it('A6: gives the lake to the broker only for a live tenant or app it names, and reads a value it cannot read as off', () => {
    const app = 'acme/shop';
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a }).lakeFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE: 'off' }).lakeFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE: a }).lakeFor(a, app)).toBe(true);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE: `${a}:${app}` }).lakeFor(a, app)).toBe(true);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE: `${a}:${app}` }).lakeFor(a, 'acme/crm')).toBe(false);
    // Lake without live is off: shadow, or a tenant live for another app only.
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: a, DELIVERY_BROKER_LAKE: 'all' }).lakeFor(a, app)).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: `${a}:acme/crm`, DELIVERY_BROKER_LAKE: a }).lakeFor(a, app)).toBe(false);
    // A malformed lake value turns the lake off and leaves live alone.
    const bad = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE: `${a},acme` });
    expect([bad.modeFor(a, app), bad.lakeFor(a, app)]).toEqual(['live', false]);
  });

  it('K-74: owes the relay only the scopes of a live tenant or app it names, and reads a value it cannot read as off', () => {
    const app = 'acme/shop';
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a }).relayFor(a, app)).toBe(false);
    for (const named of [a, `${a}:${app}`, 'all']) {
      const s = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_RELAY: named });
      expect([s.relayFor(a, app), s.relayFor(a, app, 'prod'), s.relayFor(a, app, 'staging')]).toEqual([true, true, false]);
    }
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_RELAY: `${a}:${app}` }).relayFor(a, 'acme/crm')).toBe(false);
    // D-83: the environments' opt-in widens which scopes of a named app owe it, never which apps.
    const environments = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_RELAY: `${a}:${app}`, ENVIRONMENT_BROKER_RELAY: 'on' });
    expect([environments.relayFor(a, app, 'staging'), environments.relayFor(a, 'acme/crm', 'staging')]).toEqual([true, false]);
    // Relay without live is off, and so is a value it cannot read (live stays).
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: a, DELIVERY_BROKER_RELAY: 'all' }).relayFor(a, app)).toBe(false);
    const bad = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_RELAY: `${a},acme` });
    expect([bad.modeFor(a, app), bad.relayFor(a, app)]).toEqual(['live', false]);
  });

  it("A6: gives a named environment's lake to its broker only where the environments switch names it too", () => {
    const app = 'acme/shop';
    const on = { DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE: a };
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
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_BROKER_LAKE_ENVIRONMENTS: a }).lakeFor(a, app, 'staging')).toBe(false);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_SHADOW: a, DELIVERY_BROKER_LAKE: a, DELIVERY_BROKER_LAKE_ENVIRONMENTS: a }).lakeFor(a, app, 'staging')).toBe(false);
    const bad = deliveryBrokerSwitchesOf({ ...on, DELIVERY_BROKER_LAKE_ENVIRONMENTS: `${a},acme` });
    expect([bad.lakeEnvironmentsFor(a, app), bad.lakeFor(a, app, 'staging'), bad.lakeFor(a, app)]).toEqual([false, false, true]);
  });

  it("holds a live tenant's young intents from every kick but its broker's", () => {
    const now = Date.parse('2026-11-28T10:00:00Z');
    expect(brokerHoldFrom('live', false, now)).toBe(new Date(now - BROKER_LIVE_HOLD_MS).toISOString());
    expect(brokerHoldFrom('live', true, now)).toBeUndefined();
    expect(brokerHoldFrom('shadow', false, now)).toBeUndefined();
  });

  it('G: retires the drain only where the scope is live, holds a retired scope from the epoch, and tallies what it would have run', () => {
    const app = 'team/app';
    const on = deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: `${a}:${app}`, DELIVERY_DRAIN_RETIRED: 'all' });
    expect([on.drainRetiredFor(a, app), on.drainRetiredFor(a, 'team/other'), on.drainRetiredFor(b, app)]).toEqual([true, false, false]);
    expect(deliveryBrokerSwitchesOf({ DELIVERY_BROKER_LIVE: a, DELIVERY_DRAIN_RETIRED: `${a},acme` }).drainRetiredFor(a, app)).toBe(false);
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
