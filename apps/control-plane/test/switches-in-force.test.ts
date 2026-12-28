import { afterEach, describe, expect, it, vi } from 'vitest';
import { reconcileOwnedByTenant } from '@substrat-run/adapter-cloudflare';
import { DUE_KINDS, dueWorkOwner, dueWorkOwners, switchesInForce, waitedDeploysOf, type DueWorkEnv } from '../src/switches-in-force.js';

const bound = { TENANT_DUE_WORK: {}, DISPATCH: {}, PLATFORM_SECRET: 's', CF_API_TOKEN: 't', CF_SAAS_ZONE_ID: 'z' };
afterEach(() => void vi.restoreAllMocks());

describe('who owns each kind of due work, and why', () => {
  it('answers every kind, and a binding that is missing is named', () => {
    expect(DUE_KINDS).toHaveLength(13);
    expect(dueWorkOwners({}).map((o) => o.owner)).toEqual(DUE_KINDS.map(() => 'pass'));
    expect(dueWorkOwner({ ...bound, DISPATCH: undefined }, 'copies')).toEqual({ kind: 'copies', owner: 'pass', setting: null, value: null, missing: ['DISPATCH'] });
    expect(dueWorkOwner({ TENANT_DUE_WORK: {} }, 'hostname')).toMatchObject({ owner: 'pass', value: 'unset', missing: ['CF_API_TOKEN', 'CF_SAAS_ZONE_ID'] });
    expect(dueWorkOwner(bound, 'studio')).toMatchObject({ owner: 'tenant', missing: [] });
  });

  it.each([
    ['tenant', 'tenant', 'tenant'],
    [undefined, 'pass', 'unset'],
    ['Tenant', 'pass', 'unrecognised'],
    ['tenant ', 'pass', 'unrecognised'],
  ] as const)('a hostname owner of %j is %s, and reads as %s', (raw, owner, value) => {
    expect(dueWorkOwner({ ...bound, HOSTNAME_OWNER: raw }, 'hostname')).toMatchObject({ owner, value });
  });

  it('answers a kind it has no rule for as main did: the due-work binding decides, and nothing throws', () => {
    const unknown = 'a-later-kind' as never;
    expect(dueWorkOwner({ TENANT_DUE_WORK: {} }, unknown)).toEqual({ kind: unknown, owner: 'tenant', setting: null, value: null, missing: [] });
    expect(dueWorkOwner({}, unknown)).toEqual({ kind: unknown, owner: 'pass', setting: null, value: null, missing: ['TENANT_DUE_WORK'] });
  });

  it('says an unrecognised value in the answer only, without the value, and writes no log line', () => {
    const marker = 'tenant-MARKER-7431';
    const log = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'log')].map((spy) => spy.mockImplementation(() => {}));
    const owners = dueWorkOwners({ ...bound, HOSTNAME_HEAL_OWNER: marker, METER_ON_WAKE: 'yes', ORPHAN_ATTACHMENT_OWNER: 'Tenant', HOSTNAME_OWNER: 'tenant ' });
    expect(owners.filter((o) => o.value === 'unrecognised').map((o) => o.kind)).toEqual(['meter', 'hostname', 'hostname-heal', 'orphans']);
    expect(owners.filter((o) => o.value === 'unrecognised').map((o) => o.owner)).toEqual(['pass', 'pass', 'pass', 'pass']);
    expect(JSON.stringify(owners)).not.toContain(marker);
    for (const spy of log) expect(spy).not.toHaveBeenCalled();
  });

  it('places reconcile as the directory and the due-work object do', () => {
    for (const RECONCILE_OWNER of ['tenant', 'Tenant', undefined]) {
      for (const drop of [undefined, 'TENANT_DUE_WORK', 'DISPATCH', 'PLATFORM_SECRET'] as const) {
        const env = { ...bound, RECONCILE_OWNER, ...(drop ? { [drop]: undefined } : {}) } as DueWorkEnv & { RECONCILE_OWNER?: string };
        expect(dueWorkOwner(env, 'reconcile').owner === 'tenant', `${RECONCILE_OWNER} without ${drop}`).toBe(reconcileOwnedByTenant(env as never));
      }
    }
  });
});

describe('the switches the target document waits on', () => {
  it('reads each by its own reader and never shows which apps or what day', () => {
    expect(switchesInForce({}).map((s) => [s.setting, s.state])).toEqual([
      ['WAITED_DEPLOYS', 'off'], ['INTENT_DRAIN_NET', 'off'], ['VERTICAL_SWEEP_NET', 'off'],
      ['VERTICAL_EXECUTOR_FIRST_DUE', 'off'], ['LAKE_PASS_NET', 'off'], ['SCOPE_FACET_MOVE_APPS', 'off'],
    ]);
    const on = switchesInForce(
      {
        WAITED_DEPLOYS: 'refuse',
        INTENT_DRAIN_NET: 'compare:acme/one,acme/two',
        VERTICAL_SWEEP_NET: 'on:all',
        VERTICAL_EXECUTOR_FIRST_DUE: 'acme/secret-app',
        LAKE_PASS_NET: 'on:acme/secret-app',
        LAKE_PASS_NET_COMPARED_SINCE: '2020-01-01',
        SCOPE_FACET_MOVE_APPS: 'Not An App!',
      },
      Date.parse('2026-12-28T00:00:00Z'),
    );
    expect(on).toEqual([
      { setting: 'WAITED_DEPLOYS', state: 'on' },
      { setting: 'INTENT_DRAIN_NET', state: 'selected', mode: 'compare', apps: 2 },
      { setting: 'VERTICAL_SWEEP_NET', state: 'selected', mode: 'on', apps: 'all' },
      { setting: 'VERTICAL_EXECUTOR_FIRST_DUE', state: 'selected', apps: 1 },
      { setting: 'LAKE_PASS_NET', state: 'selected', mode: 'on', apps: 1 },
      { setting: 'SCOPE_FACET_MOVE_APPS', state: 'unrecognised' },
    ]);
    expect(JSON.stringify(on)).not.toMatch(/secret-app|2020/);
  });

  it('says an `on` held as compare, and a mistyped value as unrecognised', () => {
    expect(switchesInForce({ LAKE_PASS_NET: 'on:acme/x' })[4]).toMatchObject({ state: 'selected', mode: 'compare', held: expect.stringContaining('held as compare') });
    expect(waitedDeploysOf('Refuse')).toEqual({ state: 'unrecognised' });
    expect(waitedDeploysOf('refuse ')).toEqual({ state: 'unrecognised' });
    expect(waitedDeploysOf('off')).toEqual({ state: 'off' });
    expect(waitedDeploysOf('Off')).toEqual({ state: 'unrecognised' });
  });
});
