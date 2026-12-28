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
/** A production install; `proven`: its version is recorded as handing its sweeper's report to the broker. */
const install = (tenantId: string, vertical: string, platformBroker?: boolean, proven = platformBroker === true): FleetScope => ({
  scope: scope(tenantId, vertical),
  ...(platformBroker === undefined ? {} : { platformBroker }),
  ...(proven ? { handsOffReports: true } : {}),
});
/** The scope of the app's `staging` environment (`previewScopeSlug`). */
const staging = (tenantId: string, vertical: string, reach?: FleetScope['reach']): FleetScope => ({
  scope: scope(tenantId, vertical, { kind: 'preview', slug: `${vertical.split('/').at(-1)}--staging` }),
  platformBroker: true,
  ...(reach ? { reach } : {}),
});

describe('drain retirement readiness (#3473)', () => {
  it('a version recorded as carrying no kernel scope has nothing to deliver: no blocker on either part, never read as a broker', () => {
    const none: FleetScope = { scope: scope(a, CRM), platformBroker: false, noKernelScope: true };
    const r = retirementReadiness({}, [none], { shipsLakeFromDrainObject: true });
    expect(r.entries[0]).toMatchObject({ intents: { path: 'none', why: 'no-kernel-scope' }, lake: { path: 'none', why: 'no-kernel-scope' } });
    expect(r.blockers).toEqual([]);
    // Without the record the same install, a version with no broker, is careful: unknown.
    const careful = retirementReadiness({}, [{ scope: scope(a, CRM), platformBroker: false }], { shipsLakeFromDrainObject: true });
    expect(careful.entries[0]).toMatchObject({ intents: { path: 'unknown', why: 'no-platform-broker' } });
  });

  it('judges an inactive install by its version, never as a copy; a scope naming no app is excluded with a line', () => {
    const suspended = (platformBroker?: boolean): FleetScope => ({ scope: scope(a, CRM, { status: 'suspended' }), ...(platformBroker === undefined ? {} : { platformBroker, handsOffReports: platformBroker }) });
    const env = { DELIVERY_BROKER_LAKE: `${a}:${CRM}` };
    const old = retirementReadiness(env, [suspended()], { shipsLakeFromDrainObject: true });
    expect(old.entries[0]).toMatchObject({ intents: { path: 'drain', why: 'inactive-needs-old-path' } });
    expect(old.blockers.some((x) => x.part === 'intents')).toBe(true);
    // On a new version it is the install it will be on resume: no more a blocker than an active one.
    const fresh = retirementReadiness(env, [suspended(true)], { shipsLakeFromDrainObject: true });
    expect(fresh.entries[0]!.intents).not.toMatchObject({ why: 'copy-record-kinds' });
    expect(fresh.entries[0]!.intents).not.toMatchObject({ why: 'inactive-needs-old-path' });
    const none = retirementReadiness(env, [{ scope: scope(a, CRM, { vertical: null as never }) }], { shipsLakeFromDrainObject: true });
    expect(none.entries).toEqual([]);
    expect(none.excluded).toEqual([expect.stringMatching(/names no app/)]);
  });

  it('names, per app and reach, what still needs the drain or cannot be told, including issuer mail and the older fleet', () => {
    const fleet: FleetEntry[] = [
      install(a, CRM, true), // live, lake: the broker's on both
      install(a, BOOKS, true), // live, not in the lake switch
      install(a, 'acme/unproven', true, false), // the platform's broker, not proven to leave the drain: not live
      install(a, 'acme/older'), // live, pushed before the broker decision
      install(a, 'acme/own-broker', false), // live, recorded without the platform's broker
      staging(a, CRM, 'own'), // live named environment
      staging(a, CRM), // its reach not read
      { scope: scope(a, CRM, { kind: 'preview', slug: 'crm--pr-12' }), reach: 'none', platformBroker: true }, // a preview no environment names
      { scope: scope(a, CRM, { forkedFrom: ulid() as never }), platformBroker: true }, // a fork
      { issuer: { tenantId: a, app: ISSUER } },
    ];
    const env = {
      DELIVERY_BROKER_LAKE: `${a}:${CRM}`,
      DELIVERY_BROKER_LAKE_ENVIRONMENTS: `${a}:${CRM}`,
    };
    const r = retirementReadiness(env, fleet, { shipsLakeFromDrainObject: true });
    expect(r.ready).toBe(false);
    expect(r.entries.map(({ app, environment, intents, lake }) => [app, environment, intents, lake])).toEqual([
      [CRM, 'prod', { path: 'broker' }, { path: 'broker' }],
      [BOOKS, 'prod', { path: 'broker' }, { path: 'drain', why: 'lake-not-switched' }],
      ['acme/unproven', 'prod', { path: 'drain', why: 'not-switched' }, { path: 'drain', why: 'not-switched' }],
      ['acme/older', 'prod', { path: 'drain', why: 'pushed-before-broker' }, { path: 'drain', why: 'pushed-before-broker' }],
      ['acme/own-broker', 'prod', { path: 'unknown', why: 'no-platform-broker' }, { path: 'unknown', why: 'no-platform-broker' }],
      [CRM, 'staging', { path: 'unknown', why: 'environment-adapter-unrecorded' }, { path: 'unknown', why: 'environment-adapter-unrecorded' }],
      [CRM, null, { path: 'unknown', why: 'reach-not-read' }, { path: 'unknown', why: 'reach-not-read' }],
      [CRM, null, { path: 'drain', why: 'copy-record-kinds' }, { path: 'drain', why: 'hands-off-nothing' }],
      [CRM, null, { path: 'drain', why: 'copy-record-kinds' }, { path: 'drain', why: 'hands-off-nothing' }],
      [ISSUER, null, { path: 'unsupported', why: 'issuer-mail-shadow-only' }, { path: 'unknown', why: 'issuer-runs-no-scope' }],
    ]);
    // Every part that is not the broker's is a blocker, and only those: the first entry has none. A copy's intents have no
    // outward effect (#2005) but its record kinds only the drain handles, so they are counted as a requirement of their own.
    expect(r.blockers).toHaveLength(2 * fleet.length - 3);
    expect(r.blockers.filter((x) => x.part === 'intents' && x.path.path === 'drain' && x.path.why === 'copy-record-kinds')).toHaveLength(2);
    expect(r.blockers.some((x) => x.tenantId === a && x.app === CRM && x.environment === 'prod')).toBe(false);
  });

  it('is ready only for a non-empty fleet configured as the broker on every path, and the issuer keeps it from being so', () => {
    const live = { DELIVERY_BROKER_LAKE: 'all' };
    const installs = [install(a, CRM, true), install(b, BOOKS, true)];
    expect(retirementReadiness(live, installs, { shipsLakeFromDrainObject: true })).toMatchObject({ ready: true, blockers: [] });
    // The same installs, their versions not proven to leave the drain, are not live (K-74).
    const unproven = retirementReadiness(live, [install(a, CRM, true, false), install(b, BOOKS, true, false)], { shipsLakeFromDrainObject: true });
    expect(unproven.ready).toBe(false);
    expect(unproven.blockers.map((x) => x.path)).toEqual(Array(4).fill({ path: 'drain', why: 'not-switched' }));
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
    expect(retirementReadiness({ DELIVERY_BROKER_LAKE: `${a},acme` }, [install(a, CRM, true)], { shipsLakeFromDrainObject: true }).entries[0]?.lake).toEqual({
      path: 'drain',
      why: 'lake-not-switched',
    });
  });
});
