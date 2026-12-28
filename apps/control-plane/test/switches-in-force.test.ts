import { afterEach, describe, expect, it, vi } from 'vitest';
import { reconcileOwnedByTenant } from '@substrat-run/adapter-cloudflare';
import { DUE_KINDS, dueWorkOwner, dueWorkOwners, switchesInForce, waitedDeploysOf, type DueWorkEnv } from '../src/switches-in-force.js';

const bound = { TENANT_DUE_WORK: {}, DISPATCH: {}, PLATFORM_SECRET: 's', CF_API_TOKEN: 't', CF_SAAS_ZONE_ID: 'z' };
afterEach(() => void vi.restoreAllMocks());

describe('who owns each kind of due work, and why', () => {
  it('answers every kind, and a binding that is missing is named', () => {
    expect(DUE_KINDS).toHaveLength(13);
    expect(dueWorkOwners({}).map((o) => o.owner)).toEqual(DUE_KINDS.map(() => 'pass'));
    expect(dueWorkOwner({ ...bound, DISPATCH: undefined }, 'copies')).toEqual({ kind: 'copies', owner: 'pass', setting: null, value: 'none', missing: ['DISPATCH'] });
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

  it('says an unrecognised value once, never the value, and the answer holds none', async () => {
    // A fresh module, since "once" is once per isolate and this suite retries.
    vi.resetModules();
    const fresh = await import('../src/switches-in-force.js');
    const marker = 'tenant-MARKER-7431';
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env: DueWorkEnv = { ...bound, HOSTNAME_HEAL_OWNER: marker, METER_ON_WAKE: 'yes' };
    const answer = JSON.stringify(fresh.dueWorkOwners(env));
    fresh.dueWorkOwners(env);
    expect(answer).not.toContain(marker);
    expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
    expect(log.mock.calls.map((c) => String(c[0]).split(':')[0])).toEqual(['METER_ON_WAKE', 'HOSTNAME_HEAL_OWNER']);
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
    expect(waitedDeploysOf('off')).toEqual({ state: 'unrecognised' });
  });
});
