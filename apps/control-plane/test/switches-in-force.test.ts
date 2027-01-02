import { afterEach, describe, expect, it, vi } from 'vitest';
import { reconcileOwnedByTenant } from '@substrat-run/adapter-cloudflare';
import { facetUploadOptions, pluginUploadOptions } from '../src/facet-settings.js';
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
    expect(switchesInForce({}).slice(0, 6).map((s) => [s.setting, s.state])).toEqual([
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
    expect(on.slice(0, 6)).toEqual([
      { setting: 'WAITED_DEPLOYS', state: 'on' },
      { setting: 'INTENT_DRAIN_NET', state: 'selected', mode: 'compare', apps: 2 },
      { setting: 'VERTICAL_SWEEP_NET', state: 'selected', mode: 'on', apps: 'all' },
      { setting: 'VERTICAL_EXECUTOR_FIRST_DUE', state: 'selected', apps: 1 },
      { setting: 'LAKE_PASS_NET', state: 'selected', mode: 'on', apps: 1 },
      { setting: 'SCOPE_FACET_MOVE_APPS', state: 'unrecognised' },
    ]);
    expect(JSON.stringify(on)).not.toMatch(/secret-app|2020/);
  });

  it('names the apps the two facet settings open, since they are opened one at a time', () => {
    const facets = (env: Parameters<typeof switchesInForce>[0]) => switchesInForce(env).filter((s) => s.setting === 'SCOPE_FACETS' || s.setting === 'BROKER_FACETS');
    expect(facets({ SCOPE_FACETS: 'acme/todo,acme/desk' })).toEqual([
      { setting: 'SCOPE_FACETS', state: 'selected', apps: 2, opens: ['acme/desk', 'acme/todo'] },
      { setting: 'BROKER_FACETS', state: 'off' },
    ]);
    expect(facets({ SCOPE_FACETS: 'on', BROKER_FACETS: 'on ' })).toEqual([
      { setting: 'SCOPE_FACETS', state: 'selected', apps: 'all' },
      { setting: 'BROKER_FACETS', state: 'unrecognised' },
    ]);
  });

  it('names the pairs PLUGINS_INSIDE holds, and hands the uploader none it cannot read', () => {
    const row = (value?: string) => switchesInForce({ PLUGINS_INSIDE: value }).find((s) => s.setting === 'PLUGINS_INSIDE');
    expect(row('acme/todo=acme/notes@1.2.0')).toEqual({ setting: 'PLUGINS_INSIDE', state: 'selected', apps: 1, opens: ['acme/todo=acme/notes@1.2.0'] });
    expect([row()?.state, row('acme/todo')?.state]).toEqual(['off', 'unrecognised']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(pluginUploadOptions({ PLUGINS_INSIDE: 'acme/todo=acme/notes@1.2.0' })).toEqual({ pluginPairs: new Map([['acme/todo', { app: 'acme/notes', version: '1.2.0' }]]) });
    for (let i = 0; i < 2; i++) expect(pluginUploadOptions({ PLUGINS_INSIDE: 'acme/todo' })).toEqual({});
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('opens each facet from its own setting alone, and logs one it cannot read once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(facetUploadOptions({ SCOPE_FACETS: 'on' })).toEqual({ scopeFacetApps: 'all', brokerFacetApps: undefined });
    expect(facetUploadOptions({ BROKER_FACETS: 'acme/todo' })).toEqual({ scopeFacetApps: undefined, brokerFacetApps: new Set(['acme/todo']) });
    expect(warn).not.toHaveBeenCalled();
    for (let i = 0; i < 2; i++) expect(facetUploadOptions({ SCOPE_FACETS: 'Acme Todo' }).scopeFacetApps).toBeUndefined();
    expect(warn.mock.calls).toEqual([[expect.stringMatching(/^No app is opened by SCOPE_FACETS: expected/)]]);
  });

  it('says an `on` held as compare, and a mistyped value as unrecognised', () => {
    expect(switchesInForce({ LAKE_PASS_NET: 'on:acme/x' })[4]).toMatchObject({ state: 'selected', mode: 'compare', held: expect.stringContaining('held as compare') });
    expect(waitedDeploysOf('Refuse')).toEqual({ state: 'unrecognised' });
    expect(waitedDeploysOf('refuse ')).toEqual({ state: 'unrecognised' });
    expect(waitedDeploysOf('off')).toEqual({ state: 'off' });
    expect(waitedDeploysOf('Off')).toEqual({ state: 'unrecognised' });
  });
});

describe('the signed calls a scope supervisor verifies (#3466)', () => {
  it('counts the apps each setting names, and says one is held where no upload is given it', () => {
    const rows = switchesInForce({ SUPERVISOR_SIGNED_RELAY_APPS: 'acme/secret-app', SUPERVISOR_SIGNED_PEER_APPS: 'all', SUPERVISOR_SIGNED_PLATFORM_APPS: 'on' });
    expect(rows.filter((s) => s.setting.startsWith('SUPERVISOR_SIGNED_'))).toEqual([
      { setting: 'SUPERVISOR_SIGNED_RELAY_APPS', state: 'selected', apps: 1 },
      { setting: 'SUPERVISOR_SIGNED_PEER_APPS', state: 'held', apps: 'all', held: expect.stringMatching(/^for each new upload: WIRE_SIGN is not on/) },
      { setting: 'SUPERVISOR_SIGNED_PLATFORM_APPS', state: 'unrecognised' },
    ]);
    const states = (env: Parameters<typeof switchesInForce>[0]) =>
      switchesInForce({ SUPERVISOR_SIGNED_RELAY_APPS: 'all', SUPERVISOR_SIGNED_PEER_APPS: 'all', SUPERVISOR_SIGNED_PLATFORM_APPS: 'all', ...env })
        .filter((s) => s.setting.startsWith('SUPERVISOR_SIGNED_'))
        .map((s) => s.state);
    expect(states({ WIRE_SIGN: 'on' })).toEqual(['selected', 'selected', 'selected']);
    expect(states({ ENVIRONMENT_BROKER_RELAY: 'on' })).toEqual(['held', 'held', 'held']);
  });
});

describe('the delivery broker, the lake seal and the directory lake, as their own readers say', () => {
  const T1 = '01JABCDEFGHJKMNPQRSTVWXYZ0';
  const T2 = '01JABCDEFGHJKMNPQRSTVWXYZ1';
  const row = (env: Parameters<typeof switchesInForce>[0], setting: string) => switchesInForce(env).find((s) => s.setting === setting);

  it('counts the teams whose publishes need an approval, and a list with anything else in it is unrecognised', () => {
    expect(row({ PUBLISH_APPROVAL_TEAMS: `${T1},${T2}` }, 'PUBLISH_APPROVAL_TEAMS')).toEqual({ setting: 'PUBLISH_APPROVAL_TEAMS', state: 'selected', entries: 2 });
    expect(row({ PUBLISH_APPROVAL_TEAMS: `${T1},acme` }, 'PUBLISH_APPROVAL_TEAMS')).toEqual({ setting: 'PUBLISH_APPROVAL_TEAMS', state: 'unrecognised' });
    expect(row({}, 'PUBLISH_APPROVAL_TEAMS')).toEqual({ setting: 'PUBLISH_APPROVAL_TEAMS', state: 'off' });
  });

  it('counts a broker list and never names a tenant or an app, and a refused list is unrecognised without a log line', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(row({}, 'DELIVERY_BROKER_LAKE')).toEqual({ setting: 'DELIVERY_BROKER_LAKE', state: 'off' });
    expect(row({ DELIVERY_BROKER_LAKE: 'off' }, 'DELIVERY_BROKER_LAKE')).toEqual({ setting: 'DELIVERY_BROKER_LAKE', state: 'off' });
    expect(row({ DELIVERY_BROKER_LAKE: 'all' }, 'DELIVERY_BROKER_LAKE')).toEqual({ setting: 'DELIVERY_BROKER_LAKE', state: 'selected', entries: 'all' });
    expect(row({ DELIVERY_BROKER_PEER: `${T1}, ${T2}:todo` }, 'DELIVERY_BROKER_PEER')).toEqual({ setting: 'DELIVERY_BROKER_PEER', state: 'selected', entries: 2 });
    expect(row({ DELIVERY_DRAIN_RETIRED: 'Not A Tenant' }, 'DELIVERY_DRAIN_RETIRED')).toEqual({ setting: 'DELIVERY_DRAIN_RETIRED', state: 'unrecognised' });
    expect(JSON.stringify(switchesInForce({ DELIVERY_BROKER_RELAY: `${T1}:todo` }))).not.toMatch(new RegExp(`${T1}|todo`));
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['ENVIRONMENT_BROKER_RELAY', 'CREDENTIAL_RESOLVER'] as const)('reads %s as the exact word the worker reads', (setting) => {
    expect(row({ [setting]: 'on' }, setting)?.state).toBe('on');
    expect(row({ [setting]: ' on' }, setting)?.state).toBe('unrecognised');
    expect(row({}, setting)?.state).toBe('off');
  });

  it('reads the directory lake settings through their parsers, as a state and a count only', () => {
    expect(row({ DIRECTORY_LAKE_READS: 'on' }, 'DIRECTORY_LAKE_READS')).toEqual({ setting: 'DIRECTORY_LAKE_READS', state: 'on', mode: 'on' });
    expect(row({ DIRECTORY_LAKE_READS: 'ops_failures:on,model_usage:compare' }, 'DIRECTORY_LAKE_READS')).toEqual({ setting: 'DIRECTORY_LAKE_READS', state: 'selected', mode: 'per data set', datasets: 2 });
    expect(row({ DIRECTORY_LAKE_READS: 'nonsense' }, 'DIRECTORY_LAKE_READS')?.state).toBe('unrecognised');
    expect(row({ DIRECTORY_LAKE_PRUNE: 'ops_failures,sweep_runs' }, 'DIRECTORY_LAKE_PRUNE')).toEqual({ setting: 'DIRECTORY_LAKE_PRUNE', state: 'selected', datasets: 2 });
    expect(row({ DIRECTORY_LAKE_PRUNE: 'nonsense' }, 'DIRECTORY_LAKE_PRUNE')?.state).toBe('unrecognised');
    expect(row({ DIRECTORY_LAKE_ADMIN_ARCHIVE: 'on' }, 'DIRECTORY_LAKE_ADMIN_ARCHIVE')?.state).toBe('on');
    expect(row({ DIRECTORY_LAKE_ADMIN_ARCHIVE: 'yes' }, 'DIRECTORY_LAKE_ADMIN_ARCHIVE')?.state).toBe('unrecognised');
    expect(row({ DIRECTORY_LAKE_ADMIN_WINDOW_DAYS: '397' }, 'DIRECTORY_LAKE_ADMIN_WINDOW_DAYS')).toEqual({ setting: 'DIRECTORY_LAKE_ADMIN_WINDOW_DAYS', state: 'on' });
    expect(row({ DIRECTORY_LAKE_ADMIN_WINDOW_DAYS: '3' }, 'DIRECTORY_LAKE_ADMIN_WINDOW_DAYS')?.state).toBe('unrecognised');
    expect(row({}, 'DIRECTORY_LAKE_ADMIN_WINDOW_DAYS')?.state).toBe('off');
  });
});

