/**
 * #3473 (K-74, H): the census's row per tenant and app — where each stands for leaving the drain, what
 * holds it, and who takes the next step — judged over a fleet of stubbed verdicts and switches.
 */
import { describe, expect, it } from 'vitest';
import type { Scope } from '@substrat-run/contracts';
import type { BrokerRetirementVerdict } from '@substrat-run/adapter-cloudflare';
import { brokerRetirementCensus, type CensusSwitches } from '../src/delivery-broker-census.js';

const [A, B] = ['01J00000000000000000000AAA', '01J00000000000000000000BBB'];
const install = (tenantId: string, vertical: string, verticalVersionId: string, extra: Partial<Scope> = {}) =>
  ({ tenantId, vertical, verticalVersionId, servingRef: null, status: 'active', kind: 'install', forkedFrom: null, slug: vertical, ...extra }) as unknown as Scope;
/** A version's verdict is named in its id, so the stub reads it back. */
const verdictOf = async (scope: Scope) => scope.verticalVersionId!.split('-')[0] as BrokerRetirementVerdict;
const switches = (over: Partial<CensusSwitches> = {}): CensusSwitches => ({
  drainRetiredFor: (t, app) => [`${A}:acme/crm`, `${A}:acme/books`, `${B}:acme/crm`].includes(`${t}:${app}`),
  lakeFor: (t, app) => `${t}:${app}` === `${A}:acme/crm`,
  capsSelected: () => true,
  shipsLakeFromDrainObject: true,
  ...over,
});

describe('the retirement census, per tenant and app (#3473)', () => {
  it('gives a version with no kernel scope its own line: neither owed a push nor counted as delivered', async () => {
    const census = await brokerRetirementCensus(
      [
        install(A, 'acme/trial', 'noKernelScope-1'), // the whole pair has nothing to deliver
        install(A, 'acme/crm', 'leaves-2'),
        install(A, 'acme/crm', 'noKernelScope-3'), // beside a kernel version: it neither blocks nor counts as one that leaves
      ],
      verdictOf,
      switches(),
    );
    expect(census).toMatchObject({ ready: true, scopes: { noKernelScope: 2, leaves: 1, withoutBroker: 0 }, apps: { noKernelScope: 2 }, owedApps: { withoutBroker: [], withoutSweepHandOff: [], unreadable: [] } });
    const rows = Object.fromEntries(census.pairs.map((p) => [p.app, p]));
    expect(rows['acme/trial']).toMatchObject({ status: 'noKernelScope', blockers: [], next: { step: expect.stringMatching(/still reads it as without a broker and holds the pair/) } });
    expect(rows['acme/crm']).toMatchObject({ status: 'retired', scopes: { leaves: 1, noKernelScope: 1 }, next: { step: expect.stringMatching(/holds the pair/) } });
    expect(census.pairsByStatus.noKernelScope).toBe(1);
  });

  it('counts a suspended install by its version, leaves a copy out and says how many, and skips a scope naming no app', async () => {
    const census = await brokerRetirementCensus(
      [
        install(A, 'acme/crm', 'leaves-1'),
        install(A, 'acme/crm', 'withoutBroker-2', { status: 'suspended' } as Partial<Scope>), // not a copy: runs its version's path on resume
        install(A, 'acme/crm', 'withoutBroker-3', { kind: 'preview', slug: 'crm--pr-1' } as Partial<Scope>), // a copy
        install(A, 'acme/crm', 'leaves-4', { status: 'reaped' } as Partial<Scope>), // outside
        install(A, 'acme/crm', 'withoutBroker-5', { vertical: null } as unknown as Partial<Scope>), // no app
      ],
      verdictOf,
      switches(),
    );
    expect(census).toMatchObject({ copies: 1, scopes: { leaves: 1, withoutBroker: 1 }, ready: false });
    expect(census.pairs).toHaveLength(1);
    expect(census.pairs[0]).toMatchObject({ status: 'held', blockers: expect.arrayContaining(['push-owed']) });
  });

  it('says per pair where it stands, what holds it and who takes the next step', async () => {
    const census = await brokerRetirementCensus(
      [
        install(A, 'acme/crm', 'leaves-1'),
        install(A, 'acme/crm', 'leaves-1', { slug: 'crm-2' }),
        install(A, 'acme/books', 'leaves-2'), // retired, its lake still the pass's
        install(A, 'acme/notes', 'leaves-3'), // ready, not named
        install(B, 'acme/crm', 'leaves-1'),
        install(B, 'acme/crm', 'withoutSweepHandOff-4'), // named, but one install runs an older version
        install(B, 'acme/shop', 'withoutBroker-5'),
        install(B, 'acme/odd', 'unreadable-6'),
        install(B, 'acme/auth-server', 'exempt-7'),
        install(B, 'acme/crm', 'withoutBroker-8', { kind: 'preview', slug: 'crm--staging' } as Partial<Scope>), // not counted
      ],
      verdictOf,
      switches(),
    );
    const rows = Object.fromEntries(census.pairs.map((p) => [`${p.tenantId === A ? 'A' : 'B'} ${p.app}`, p]));
    expect(Object.keys(rows)).toEqual(['A acme/books', 'A acme/crm', 'A acme/notes', 'B acme/auth-server', 'B acme/crm', 'B acme/odd', 'B acme/shop']);
    expect(census.pairsByStatus).toEqual({ exempt: 1, noKernelScope: 0, owed: 2, held: 1, ready: 1, retired: 2 });

    expect(rows['A acme/crm']).toMatchObject({
      status: 'retired', scopes: { leaves: 2 }, blockers: [], next: null,
      versions: [{ servingRef: null, versionId: 'leaves-1', verdict: 'leaves', scopes: 2 }],
    });
    expect(rows['A acme/books']).toMatchObject({
      status: 'retired', blockers: ['lake-backstop'], next: { step: expect.stringContaining('DELIVERY_BROKER_LAKE'), by: 'platform staff' },
    });
    expect(rows['A acme/notes']).toMatchObject({
      status: 'ready', blockers: ['not-named', 'lake-backstop'],
      next: { step: expect.stringContaining(`add ${A}:acme/notes to DELIVERY_DRAIN_RETIRED`), by: 'platform staff' },
    });
    // The switch names it, but the pass withholds the retirement from the install on the older version.
    expect(rows['B acme/crm']).toMatchObject({
      status: 'held', scopes: { leaves: 1, withoutSweepHandOff: 1 }, drainRetiredNamed: true,
      next: { step: expect.stringContaining('push a version of acme/crm'), by: 'app owner' },
    });
    expect(rows['B acme/shop']).toMatchObject({ status: 'owed', blockers: ['push-owed', 'lake-backstop'], next: { by: 'app owner' } });
    expect(rows['B acme/odd']).toMatchObject({ status: 'owed', blockers: ['unreadable', 'lake-backstop'], next: { by: 'platform staff' } });
    expect(rows['B acme/auth-server']).toMatchObject({ status: 'exempt', blockers: [], next: null });
  });

  it('names the caps and the lake only where they hold something back', async () => {
    const census = await brokerRetirementCensus([install(A, 'acme/crm', 'leaves-1')], verdictOf, switches({
      lakeFor: () => false, capsSelected: () => false, shipsLakeFromDrainObject: false,
    }));
    expect(census.pairs[0]).toMatchObject({
      status: 'retired', lakeNamed: false, capsSelected: false, blockers: ['caps-not-selected'],
      next: { step: expect.stringContaining('VERTICAL_INTENT_CAPS_BROKER'), by: 'platform staff' },
    });
  });
});
