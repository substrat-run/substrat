/**
 * #3473 (K-74): which configured delivery paths still need the drain and the pass, judged over a
 * fleet fixture with the switches, the scope rule and the version's recorded broker decision.
 */
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { retirementReadiness, type FleetEntry, type FleetScope } from '../src/delivery-retirement-readiness.js';

const [a, b, c] = [ulid(), ulid(), ulid()];
const CRM = 'acme/crm';
const BOOKS = 'acme/books';
const ISSUER = 'substrat/auth-server';

const scope = (tenantId: string, vertical: string, extra: Partial<FleetScope['scope']> = {}): FleetScope['scope'] =>
  ({ tenantId, vertical, status: 'active', kind: 'install', forkedFrom: null, slug: vertical.split('/').at(-1), ...extra }) as FleetScope['scope'];
const install = (tenantId: string, vertical: string, platformBroker?: boolean): FleetScope => ({
  scope: scope(tenantId, vertical),
  ...(platformBroker === undefined ? {} : { platformBroker }),
});
/** The scope of the app's `staging` environment (`previewScopeSlug`). */
const staging = (tenantId: string, vertical: string, reach?: FleetScope['reach']): FleetScope => ({
  scope: scope(tenantId, vertical, { kind: 'preview', slug: `${vertical.split('/').at(-1)}--staging` }),
  platformBroker: true,
  ...(reach ? { reach } : {}),
});

describe('drain retirement readiness (#3473)', () => {
  it('names, per app and reach, what still needs the drain or cannot be told, including issuer mail and the older fleet', () => {
    const fleet: FleetEntry[] = [
      install(a, CRM, true), // live, lake: the broker's on both
      install(a, BOOKS, true), // live, not in the lake switch
      install(b, CRM, true), // shadow only
      install(c, CRM, true), // in no switch
      install(a, 'acme/older'), // live, pushed before the broker decision
      install(a, 'acme/own-broker', false), // live, recorded without the platform's broker
      staging(a, CRM, 'own'), // live named environment
      staging(a, CRM), // its reach not read
      { scope: scope(a, CRM, { kind: 'preview', slug: 'crm--pr-12' }), reach: 'none', platformBroker: true }, // a preview no environment names
      { scope: scope(a, CRM, { forkedFrom: ulid() as never }), platformBroker: true }, // a fork
      { issuer: { tenantId: a, app: ISSUER } },
    ];
    const env = {
      DELIVERY_BROKER_SHADOW: `${a},${b}`,
      DELIVERY_BROKER_LIVE: a,
      DELIVERY_BROKER_LAKE: `${a}:${CRM}`,
      DELIVERY_BROKER_LAKE_ENVIRONMENTS: `${a}:${CRM}`,
    };
    const r = retirementReadiness(env, fleet, { shipsLakeFromDrainObject: true });
    expect(r.ready).toBe(false);
    expect(r.entries.map(({ app, environment, intents, lake }) => [app, environment, intents, lake])).toEqual([
      [CRM, 'prod', { path: 'broker' }, { path: 'broker' }],
      [BOOKS, 'prod', { path: 'broker' }, { path: 'drain', why: 'lake-not-switched' }],
      [CRM, 'prod', { path: 'drain', why: 'shadow-only' }, { path: 'drain', why: 'shadow-only' }],
      [CRM, 'prod', { path: 'drain', why: 'not-switched' }, { path: 'drain', why: 'not-switched' }],
      ['acme/older', 'prod', { path: 'drain', why: 'pushed-before-broker' }, { path: 'drain', why: 'pushed-before-broker' }],
      ['acme/own-broker', 'prod', { path: 'unknown', why: 'no-platform-broker' }, { path: 'unknown', why: 'no-platform-broker' }],
      [CRM, 'staging', { path: 'unknown', why: 'environment-adapter-unrecorded' }, { path: 'unknown', why: 'environment-adapter-unrecorded' }],
      [CRM, null, { path: 'unknown', why: 'reach-not-read' }, { path: 'unknown', why: 'reach-not-read' }],
      [CRM, null, { path: 'drain', why: 'hands-off-nothing' }, { path: 'drain', why: 'hands-off-nothing' }],
      [CRM, null, { path: 'drain', why: 'hands-off-nothing' }, { path: 'drain', why: 'hands-off-nothing' }],
      [ISSUER, null, { path: 'unsupported', why: 'issuer-mail-shadow-only' }, { path: 'unknown', why: 'issuer-runs-no-scope' }],
    ]);
    // Every part that is not the broker's is a blocker, and only those: the first entry has none.
    expect(r.blockers).toHaveLength(2 * fleet.length - 3);
    expect(r.blockers.some((x) => x.tenantId === a && x.app === CRM && x.environment === 'prod')).toBe(false);
  });

  it('is ready only for a non-empty fleet configured as the broker on every path, and the issuer keeps it from being so', () => {
    const live = { DELIVERY_BROKER_LIVE: 'all', DELIVERY_BROKER_LAKE: 'all' };
    const installs = [install(a, CRM, true), install(b, BOOKS, true)];
    expect(retirementReadiness(live, installs, { shipsLakeFromDrainObject: true })).toMatchObject({ ready: true, blockers: [] });
    // A deployment that cannot ship a scope's lake from its drain object keeps the lake the drain's.
    expect(retirementReadiness(live, installs, { shipsLakeFromDrainObject: false }).blockers.map((x) => [x.part, x.path])).toEqual([
      ['lake', { path: 'drain', why: 'lake-not-shipped-from-drain-object' }],
      ['lake', { path: 'drain', why: 'lake-not-shipped-from-drain-object' }],
    ]);
    const withIssuer = retirementReadiness(live, [...installs, { issuer: { tenantId: a, app: ISSUER } }], { shipsLakeFromDrainObject: true });
    expect(withIssuer.ready).toBe(false);
    expect(withIssuer.blockers.map((x) => x.path.path)).toEqual(['unsupported', 'unknown']);
    // A check over nothing proves nothing, and a value the switch parser refuses is off, as the control plane reads it.
    expect(retirementReadiness(live, [], { shipsLakeFromDrainObject: true }).ready).toBe(false);
    expect(retirementReadiness({ DELIVERY_BROKER_LIVE: `${a},acme` }, [install(a, CRM, true)], { shipsLakeFromDrainObject: true }).entries[0]?.intents).toEqual({
      path: 'drain',
      why: 'not-switched',
    });
  });
});
