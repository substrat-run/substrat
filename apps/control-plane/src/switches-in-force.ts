/**
 * What the control plane's own switches say here, readable without reading a secret back: for each kind of due work who owns
 * it and why, and for each setting the target document waits on whether it is on. Never a raw value: only a state from the
 * setting's own reader, and for a list the number of entries, or for the two facet settings which apps they open. Staff read it with the old build paths (`/api/old-build-paths`).
 */
import { reconcileOwnedByTenant, type TenantDueKind } from '@substrat-run/adapter-cloudflare';
import {
  executorFirstDueApps,
  facetApps,
  PLUGINS_INSIDE_SETTING,
  pluginPairs,
  intentDrainNetOf,
  lakePassNetOf,
  scopeFacetMoveApps,
  SUPERVISOR_SIGNED_PATHS,
  supervisorSignedApps,
  supervisorSignedEnvironmentOf,
  supervisorSignedHeld,
  type SupervisorSignedPath,
  sweepNetApps,
  parseDirectoryLakeAdminWindow,
  parseDirectoryLakeReads,
  teamsNamed,
  type AppSelection,
  type TeamSelection,
} from '@substrat-run/control-plane-api';
import { parseDirectoryLakeCapture } from '@substrat-run/kernel';
import { parseAppSwitch } from './delivery-broker-switch.js';
import { directoryLakeAdminArchiveOf } from './directory-lake-archive.js';

/** What the control plane reads to place a kind of due work. A structural subset of `Env`, so this module imports none of it. */
export interface DueWorkEnv {
  TENANT_DUE_WORK?: unknown;
  DISPATCH?: unknown;
  PLATFORM_SECRET?: unknown;
  CF_API_TOKEN?: unknown;
  CF_SAAS_ZONE_ID?: unknown;
  HOSTNAME_OWNER?: string;
  HOSTNAME_HEAL_OWNER?: string;
  RECONCILE_OWNER?: string;
  ORPHAN_ATTACHMENT_OWNER?: string;
  METER_ON_WAKE?: string;
}

type Binding = 'TENANT_DUE_WORK' | 'DISPATCH' | 'PLATFORM_SECRET' | 'CF_API_TOKEN' | 'CF_SAAS_ZONE_ID';
const REACH: readonly Binding[] = ['TENANT_DUE_WORK', 'DISPATCH', 'PLATFORM_SECRET'];
const CLOUDFLARE: readonly Binding[] = ['TENANT_DUE_WORK', 'CF_API_TOKEN', 'CF_SAAS_ZONE_ID'];
const DUE_ONLY: readonly Binding[] = ['TENANT_DUE_WORK'];

interface Rule {
  /** The setting that gives the kind to the tenant's alarm, or null where the bindings alone do. */
  readonly setting: 'HOSTNAME_OWNER' | 'HOSTNAME_HEAL_OWNER' | 'RECONCILE_OWNER' | 'ORPHAN_ATTACHMENT_OWNER' | 'METER_ON_WAKE' | null;
  /** The one value that turns it on. */
  readonly on?: 'tenant' | 'on';
  readonly needs: readonly Binding[];
}

/** Every kind, so a new `TenantDueKind` does not compile until it is placed here. */
const RULES: Record<TenantDueKind, Rule> = {
  meter: { setting: 'METER_ON_WAKE', on: 'on', needs: DUE_ONLY },
  copies: { setting: null, needs: REACH },
  hostname: { setting: 'HOSTNAME_OWNER', on: 'tenant', needs: CLOUDFLARE },
  'hostname-heal': { setting: 'HOSTNAME_HEAL_OWNER', on: 'tenant', needs: CLOUDFLARE },
  lifecycle: { setting: null, needs: REACH },
  reconcile: { setting: 'RECONCILE_OWNER', on: 'tenant', needs: REACH },
  gauge: { setting: null, needs: REACH },
  orphans: { setting: 'ORPHAN_ATTACHMENT_OWNER', on: 'tenant', needs: REACH },
  snapshot: { setting: null, needs: DUE_ONLY },
  erasures: { setting: null, needs: REACH },
  retention: { setting: null, needs: DUE_ONLY },
  tenant: { setting: null, needs: DUE_ONLY },
  studio: { setting: null, needs: DUE_ONLY },
};

export type DueSettingValue = 'tenant' | 'on' | 'unset' | 'unrecognised';

export interface DueWorkOwner {
  readonly kind: TenantDueKind;
  /** Whose alarm runs it: the tenant's, or the scheduled pass. */
  readonly owner: 'tenant' | 'pass';
  /** The setting that decides, or null where none does. */
  readonly setting: string | null;
  /** What the setting says, never its value: null where no setting decides. Anything but the one exact word, trimmed or cased differently included, is `unrecognised`. */
  readonly value: DueSettingValue | null;
  /** The bindings this kind needs that are not bound here. */
  readonly missing: readonly string[];
}

/**
 * Who runs a kind of due work, and why: the one rule behind `tenantOwnsDueWork`, so the answer a staff read gives and the work
 * that is done cannot part. The tenant's alarm owns a kind when every binding it needs is bound and, where a setting decides,
 * the setting is exactly its one word (`tenant`, or `on` for the meter), with no trimming and no change of case: `Tenant` or
 * `tenant ` is `unrecognised` and the pass keeps the kind, as before. Nothing is logged here: it runs in every pass, and only
 * the read says a value is unrecognised. Reconcile asks the shared predicate the directory also reads, never a copy of it.
 */
export function dueWorkOwner(env: DueWorkEnv, kind: TenantDueKind): DueWorkOwner {
  const rule = RULES[kind];
  // A kind comes from storage too: after a rollback past a release that added one, it has no rule here. Main answered true with the
  // due-work binding bound, so that is the answer, and nothing throws in an alarm.
  if (!rule) {
    const bound = !!env.TENANT_DUE_WORK;
    return { kind, owner: bound ? 'tenant' : 'pass', setting: null, value: null, missing: bound ? [] : ['TENANT_DUE_WORK'] };
  }
  const missing = rule.needs.filter((name) => !env[name]);
  let value: DueSettingValue | null = null;
  if (rule.setting !== null) {
    const raw = env[rule.setting];
    value = raw === undefined || raw === '' ? 'unset' : raw === rule.on ? rule.on! : 'unrecognised';
  }
  const tenant = kind === 'reconcile'
    ? reconcileOwnedByTenant(env as never)
    : missing.length === 0 && (rule.setting === null || value === rule.on);
  return { kind, owner: tenant ? 'tenant' : 'pass', setting: rule.setting, value, missing };
}

/** Every kind of due work, in the order the due-work object runs them. */
export const DUE_KINDS = Object.keys(RULES) as TenantDueKind[];

export function dueWorkOwners(env: DueWorkEnv): DueWorkOwner[] {
  return DUE_KINDS.map((kind) => dueWorkOwner(env, kind));
}

/** `held`: asked for and not doing what it says, whatever else the row shows (see `held`). */
export type SwitchState = 'off' | 'on' | 'selected' | 'unrecognised' | 'held';

export interface SwitchInForce {
  readonly setting: string;
  readonly state: SwitchState;
  /** The mode word where the reader has one: `compare` or `on`. */
  readonly mode?: string;
  /** For a list: `all`, or how many apps it names, never which. */
  readonly apps?: 'all' | number;
  /** For `SCOPE_FACETS`, `BROKER_FACETS` and `PLUGINS_INSIDE` only, where they name apps: which. Opened one app at a time, so staff have to be able to read them. */
  readonly opens?: readonly string[];
  /** For a delivery broker list: `all`, or how many entries it holds, tenant ids and `<tenant>:<app>` pairs together, never which. For a list of teams: how many. */
  readonly entries?: 'all' | number;
  /** For a set of data sets: how many it names, never which. */
  readonly datasets?: number;
  /** Where the setting is asked for and held as something else, in words. */
  readonly held?: string;
}

/** `WAITED_DEPLOYS`'s own reader: `refuse` and nothing else retires the waited-for deploy (D-66). */
export function waitedDeploysOf(setting: string | undefined): { state: 'off' | 'on' | 'unrecognised'; refuse?: 'refuse' } {
  if (setting === undefined || setting === '' || setting === 'off') return { state: 'off' };
  return setting === 'refuse' ? { state: 'on', refuse: 'refuse' } : { state: 'unrecognised' };
}

const appsOf = (apps: ReadonlySet<string> | 'all'): 'all' | number => (apps === 'all' ? 'all' : apps.size);

function ofSelection(setting: string, selection: AppSelection): SwitchInForce {
  if (selection.state === 'none') return { setting, state: 'off' };
  if (selection.state === 'refused') return { setting, state: 'unrecognised' };
  return { setting, state: 'selected', apps: appsOf(selection.apps) };
}

/** The apps a facet setting opens, by name. An app that already runs a facet keeps pushing it whatever this says. */
function ofFacets(setting: string, value: string | undefined): SwitchInForce {
  const selection = facetApps(value);
  const row = ofSelection(setting, selection);
  return selection.state === 'selected' && selection.apps !== 'all' ? { ...row, opens: [...selection.apps].sort() } : row;
}

/** The pairs, by name, as staff wrote them: which app holds which plugin. */
function ofPlugins(value: string | undefined): SwitchInForce {
  const [setting, selection] = [PLUGINS_INSIDE_SETTING, pluginPairs(value)];
  if (selection.state !== 'selected') return { setting, state: selection.state === 'none' ? 'off' : 'unrecognised' };
  return { setting, state: 'selected', apps: selection.pairs.size, opens: [...selection.pairs].map(([app, p]) => `${app}=${p.app}@${p.version}`).sort() };
}

function ofTeams(setting: string, selection: TeamSelection): SwitchInForce {
  if (selection.state === 'none') return { setting, state: 'off' };
  return selection.state === 'refused' ? { setting, state: 'unrecognised' } : { setting, state: 'selected', entries: selection.teams.size };
}

function ofModed(
  setting: string,
  net: { state: 'none' } | { state: 'refused' } | { state: 'selected'; mode: string; apps: ReadonlySet<string> | 'all' },
): SwitchInForce {
  if (net.state === 'none') return { setting, state: 'off' };
  if (net.state === 'refused') return { setting, state: 'unrecognised' };
  return { setting, state: 'selected', mode: net.mode, apps: appsOf(net.apps) };
}

export interface SwitchesEnv {
  WAITED_DEPLOYS?: string;
  INTENT_DRAIN_NET?: string;
  VERTICAL_SWEEP_NET?: string;
  VERTICAL_EXECUTOR_FIRST_DUE?: string;
  LAKE_PASS_NET?: string;
  LAKE_PASS_NET_COMPARED_SINCE?: string;
  SCOPE_FACET_MOVE_APPS?: string;
  SCOPE_FACETS?: string;
  BROKER_FACETS?: string;
  PLUGINS_INSIDE?: string;
  SUPERVISOR_SIGNED_RELAY_APPS?: string;
  SUPERVISOR_SIGNED_PEER_APPS?: string;
  SUPERVISOR_SIGNED_PLATFORM_APPS?: string;
  WIRE_SIGN?: string;
  DELIVERY_BROKER_LAKE?: string;
  DELIVERY_BROKER_LAKE_ENVIRONMENTS?: string;
  DELIVERY_DRAIN_RETIRED?: string;
  DELIVERY_BROKER_RELAY?: string;
  ENVIRONMENT_BROKER_RELAY?: string;
  DELIVERY_BROKER_PEER?: string;
  DIRECTORY_LAKE_READS?: string;
  DIRECTORY_LAKE_PRUNE?: string;
  DIRECTORY_LAKE_ADMIN_ARCHIVE?: string;
  DIRECTORY_LAKE_ADMIN_WINDOW_DAYS?: string;
  CREDENTIAL_RESOLVER?: string;
  PUBLISH_APPROVAL_TEAMS?: string;
}

/**
 * A delivery-broker list through the broker's own parser (`parseAppSwitch`: `off`, `all`, tenant ids, or `<tenant>:<app>` pairs;
 * a refused value is the whole switch off in the worker, and `unrecognised` here). Called without `deliveryBrokerSwitchesOf`,
 * which logs a refusal on every call. This is the setting, not whether a version is proven for a scope: `modeFor` and the proof
 * decide that, per scope, and this read has no scope.
 */
function ofBrokerList(setting: string, value: string | undefined): SwitchInForce {
  try {
    const parsed = parseAppSwitch(setting, value);
    if (parsed.tenants.all) return { setting, state: 'selected', entries: 'all' };
    const n = parsed.tenants.tenants.size + parsed.apps.size;
    return n === 0 ? { setting, state: 'off' } : { setting, state: 'selected', entries: n };
  } catch {
    return { setting, state: 'unrecognised' };
  }
}

/** A setting that is exactly `on`, or unset, empty or `off`: anything else is `unrecognised`. `trimmed` says whether its reader trims first. */
function ofOnOff(setting: string, value: string | undefined, trimmed: boolean): SwitchInForce {
  const v = trimmed ? value?.trim() : value;
  if (v === undefined || v === '' || v === 'off') return { setting, state: 'off' };
  return { setting, state: v === 'on' ? 'on' : 'unrecognised' };
}

function ofDirectoryReads(value: string | undefined): SwitchInForce {
  const setting = 'DIRECTORY_LAKE_READS';
  try {
    const read = parseDirectoryLakeReads(value);
    if (typeof read === 'string') return read === 'off' ? { setting, state: 'off' } : { setting, state: 'on', mode: read };
    const named = Object.values(read).filter((m) => m !== 'off').length;
    return named === 0 ? { setting, state: 'off' } : { setting, state: 'selected', mode: 'per data set', datasets: named };
  } catch {
    return { setting, state: 'unrecognised' };
  }
}

/** The setting alone. Whether a data set is actually pruned also needs its reads on, the archive and the window; the pass decides that. */
function ofDirectoryPrune(value: string | undefined): SwitchInForce {
  const setting = 'DIRECTORY_LAKE_PRUNE';
  try {
    const sets = parseDirectoryLakeCapture(value);
    return sets.length === 0 ? { setting, state: 'off' } : { setting, state: 'selected', datasets: sets.length };
  } catch {
    return { setting, state: 'unrecognised' };
  }
}

/** The pass's own reader, with no log: `on` is what it says; anything it reads as off but is not empty or `off` is `unrecognised`. */
function ofAdminArchive(value: string | undefined): SwitchInForce {
  const setting = 'DIRECTORY_LAKE_ADMIN_ARCHIVE';
  if (directoryLakeAdminArchiveOf({ DIRECTORY_LAKE_ADMIN_ARCHIVE: value }, false)) return { setting, state: 'on' };
  const v = value?.trim();
  return v === undefined || v === '' || v === 'off' ? { setting, state: 'off' } : { setting, state: 'unrecognised' };
}

function ofAdminWindow(value: string | undefined): SwitchInForce {
  const setting = 'DIRECTORY_LAKE_ADMIN_WINDOW_DAYS';
  try {
    return { setting, state: parseDirectoryLakeAdminWindow(value) === null ? 'off' : 'on' };
  } catch {
    return { setting, state: 'unrecognised' };
  }
}

/** A signed path asked for that no upload is given now, whatever the setting names, is `held`. A script uploaded before keeps what it was given. */
function ofSignedPath(env: SwitchesEnv, path: SupervisorSignedPath): SwitchInForce {
  const { setting } = SUPERVISOR_SIGNED_PATHS[path];
  const row = ofSelection(setting, supervisorSignedApps(env[setting]));
  const held = supervisorSignedHeld(path, supervisorSignedEnvironmentOf(env));
  return row.state === 'selected' && held !== null ? { ...row, state: 'held', held: `for each new upload: ${held}` } : row;
}

/**
 * The settings the target document waits on that this worker reads, each as its own reader says. Left out, for want of a reader
 * of their own, are the ones parsed inline where they are used.
 */
export function switchesInForce(env: SwitchesEnv, now: number = Date.now()): SwitchInForce[] {
  const waited = waitedDeploysOf(env.WAITED_DEPLOYS);
  const lake = lakePassNetOf(env.LAKE_PASS_NET, env.LAKE_PASS_NET_COMPARED_SINCE, now);
  const lakeRow: SwitchInForce =
    lake.state === 'selected'
      ? { setting: 'LAKE_PASS_NET', state: 'selected', mode: lake.mode, apps: appsOf(lake.apps), ...(lake.onRefused ? { held: '`on` was asked for and is held as compare' } : {}) }
      : ofModed('LAKE_PASS_NET', lake);
  return [
    { setting: 'WAITED_DEPLOYS', state: waited.state },
    ofModed('INTENT_DRAIN_NET', intentDrainNetOf(env.INTENT_DRAIN_NET)),
    ofModed('VERTICAL_SWEEP_NET', sweepNetApps(env.VERTICAL_SWEEP_NET)),
    ofSelection('VERTICAL_EXECUTOR_FIRST_DUE', executorFirstDueApps(env.VERTICAL_EXECUTOR_FIRST_DUE)),
    lakeRow,
    ofSelection('SCOPE_FACET_MOVE_APPS', scopeFacetMoveApps(env.SCOPE_FACET_MOVE_APPS)),
    ofFacets('SCOPE_FACETS', env.SCOPE_FACETS),
    ofFacets('BROKER_FACETS', env.BROKER_FACETS),
    ofPlugins(env.PLUGINS_INSIDE),
    ofBrokerList('DELIVERY_BROKER_LAKE', env.DELIVERY_BROKER_LAKE),
    ofBrokerList('DELIVERY_BROKER_LAKE_ENVIRONMENTS', env.DELIVERY_BROKER_LAKE_ENVIRONMENTS),
    ofBrokerList('DELIVERY_DRAIN_RETIRED', env.DELIVERY_DRAIN_RETIRED),
    ofBrokerList('DELIVERY_BROKER_RELAY', env.DELIVERY_BROKER_RELAY),
    ofOnOff('ENVIRONMENT_BROKER_RELAY', env.ENVIRONMENT_BROKER_RELAY, false),
    ofBrokerList('DELIVERY_BROKER_PEER', env.DELIVERY_BROKER_PEER),
    ofDirectoryReads(env.DIRECTORY_LAKE_READS),
    ofDirectoryPrune(env.DIRECTORY_LAKE_PRUNE),
    ofAdminArchive(env.DIRECTORY_LAKE_ADMIN_ARCHIVE),
    ofAdminWindow(env.DIRECTORY_LAKE_ADMIN_WINDOW_DAYS),
    ofOnOff('CREDENTIAL_RESOLVER', env.CREDENTIAL_RESOLVER, false),
    ofTeams('PUBLISH_APPROVAL_TEAMS', teamsNamed(env.PUBLISH_APPROVAL_TEAMS)),
    ofSignedPath(env, 'relay'),
    ofSignedPath(env, 'peer'),
    ofSignedPath(env, 'platform'),
  ];
}
