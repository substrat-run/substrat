/**
 * #3611, read only: before a tenant installs an app, the other apps that the version the install
 * would bind already names, and whether the tenant has a live install of each one.
 *
 * "Already names" means the two declarations that run today and name another app by its slug:
 * `substrat.calls` (#1706, the apps it makes peer calls to) and `substrat.people.master` (K-63, the
 * app it takes its people from). Both are read back from the stored manifest, as the drain reads
 * `calls` and the erasure fan-out reads `people` (`dependent-people.ts`).
 *
 * This read refuses nothing and adds no declaration. It does not say which named app is a plugin's
 * host. That is owner question Q1 of `docs/rfc/plugin-listing.md`, and the refusal an install of a
 * plugin needs (§3) waits on it. Until then, this read is the evidence a dashboard or a person can
 * check before installing.
 *
 * Target architecture: the one dependency of target §3 replaces `calls` and `people`. When it is
 * built, this read takes the names from that dependency instead.
 */
import {
  LIST_PAGE_MAX,
  callsOfManifestJson,
  peopleOfManifestJson,
  type PlatformActorId,
  type Scope,
  type ScopeStatus,
  type TenantId,
} from '@substrat-run/contracts';
import { majorOf, scriptMajorOf, type HostAdmin, type MajorsServed } from '@substrat-run/kernel';
import { runningVersionOf } from './platform-scope-stores.js';

/** The declaration in which a version names another app. */
export type NamedVia = 'calls' | 'people';

/** The scope statuses that count as a live install: neither archived nor on the way there. */
export const LIVE_INSTALL_STATUSES: readonly ScopeStatus[] = ['provisioning', 'active', 'suspended'];

/** One live install of a named app in the tenant: its scope, its status, the major its script serves and the version it runs. */
export interface InstalledAs {
  readonly scopeId: string;
  readonly status: ScopeStatus;
  /** Null when the scope is not on one of the app's serving scripts, or the major cannot be read. */
  readonly major: number | null;
  readonly versionId: string | null;
}

export interface NamedApp {
  readonly app: string;
  /** Which declarations name it, in a fixed order: `calls`, then `people`. */
  readonly via: readonly NamedVia[];
  readonly installs: readonly InstalledAs[];
}

export interface InstallPreflight {
  readonly vertical: string;
  /** The version a new install would bind: what the app's newest major serves, otherwise its `prod` version. Null when there is none. */
  readonly version: { readonly versionId: string; readonly version: string; readonly major: number | null } | null;
  /**
   * False when the version's stored manifest carries no `calls` at all: it was pushed before the
   * declaration existed, or carries no manifest, so it cannot say which apps it calls.
   * `named` may still list a `people` master.
   */
  readonly declared: boolean;
  /** The apps the version names, in slug order. An app naming itself is left out. */
  readonly named: readonly NamedApp[];
  /** The named apps this tenant has no live install of, in slug order. */
  readonly missing: readonly string[];
}

/**
 * The apps a stored manifest names in the declarations that run today, each with the declarations
 * that name it, in slug order. `declared` is false when the manifest has no `calls`.
 */
export function namedAppsOf(
  manifestJson: string | null | undefined,
  self: string,
): { declared: boolean; named: { app: string; via: NamedVia[] }[] } {
  const calls = callsOfManifestJson(manifestJson);
  const master = peopleOfManifestJson(manifestJson)?.master ?? null;
  const via = new Map<string, NamedVia[]>();
  const add = (app: string, how: NamedVia) => {
    if (app === self) return;
    const list = via.get(app) ?? [];
    if (!list.includes(how)) list.push(how);
    via.set(app, list);
  };
  for (const app of calls ?? []) add(app, 'calls');
  if (master) add(master, 'people');
  return {
    declared: calls !== null,
    named: [...via.keys()].sort().map((app) => ({ app, via: via.get(app)! })),
  };
}

export interface InstallPreflightDeps {
  readonly admin: Pick<HostAdmin, 'verticalServing' | 'listChannels' | 'getVersion' | 'versionManifest' | 'listScopes'>;
  readonly actor: PlatformActorId;
  /** The majors an app serves (K-65), as the control plane reads them for the release notice. */
  readonly majorsServed: (app: string) => Promise<MajorsServed>;
}

/** The version a new install of `vertical` would bind: the newest major's serving version, otherwise `prod`'s. */
async function versionToBind(deps: InstallPreflightDeps, vertical: string): Promise<string | null> {
  const serving = await deps.admin.verticalServing(deps.actor, vertical);
  if (serving) return serving.versionId;
  const channels = await deps.admin.listChannels(deps.actor, vertical);
  return channels.find((ch) => ch.channel === 'prod')?.versionId ?? null;
}

/** Every live, primary install of `app` in `tenantId`: no fork, no preview. */
async function liveInstallsOf(deps: InstallPreflightDeps, tenantId: TenantId, app: string): Promise<Scope[]> {
  const found: Scope[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await deps.admin.listScopes(deps.actor, {
      tenantId,
      vertical: app,
      status: [...LIVE_INSTALL_STATUSES],
      limit: LIST_PAGE_MAX,
      ...(cursor ? { cursor } : {}),
    });
    found.push(...page.filter((s) => !s.forkedFrom && s.kind !== 'preview'));
    if (page.length < LIST_PAGE_MAX) return found;
    cursor = page.at(-1)!.id;
  }
}

/** The install preflight for `vertical` in `tenantId`. Reads only. The caller has already judged that it may read `vertical`. */
export async function installPreflightOf(
  deps: InstallPreflightDeps,
  tenantId: TenantId,
  vertical: string,
): Promise<InstallPreflight> {
  const versionId = await versionToBind(deps, vertical);
  const record = versionId ? await deps.admin.getVersion(deps.actor, versionId, vertical) : null;
  if (!versionId || !record) return { vertical, version: null, declared: false, named: [], missing: [] };
  const { declared, named } = namedAppsOf(await deps.admin.versionManifest(deps.actor, vertical, versionId), vertical);

  const resolved: NamedApp[] = [];
  for (const { app, via } of named) {
    const scopes = await liveInstallsOf(deps, tenantId, app);
    const served = scopes.length > 0 ? await deps.majorsServed(app) : null;
    const installs: InstalledAs[] = [];
    for (const scope of scopes) {
      installs.push({
        scopeId: scope.id,
        status: scope.status,
        major: served ? (scriptMajorOf(scope.servingRef, served)?.major ?? null) : null,
        versionId: (await runningVersionOf(deps.admin, deps.actor, scope)).versionId,
      });
    }
    resolved.push({ app, via, installs });
  }
  return {
    vertical,
    version: { versionId, version: record.version, major: majorOf(record.version) },
    declared,
    named: resolved,
    missing: resolved.filter((n) => n.installs.length === 0).map((n) => n.app),
  };
}
