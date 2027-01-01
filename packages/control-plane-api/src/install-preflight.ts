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
 * Both are read through the one reader of a version's dependencies (`appDependenciesOf`, D-89), so
 * an app that declares `dependencies` in place of `calls` and `people` is named the same.
 */
import {
  LIST_PAGE_MAX,
  appContractsOfManifestJson,
  callsOfManifestJson,
  type EmittedAppContracts,
  type EmittedContractOffer,
  peopleOfManifestJson,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type ScopeStatus,
  type TenantId,
} from '@substrat-run/contracts';
import { isPrimaryScope, judgedBindingsOf, majorOf, peerVerticalSpellings, scriptMajorOf, type HostAdmin, type JudgedBinding, type MajorsServed } from '@substrat-run/kernel';
import { wholeInstallsOf } from './installs-mark.js';
import { runningVersionOf } from './platform-scope-stores.js';
import {
  contractBindingPlan,
  heldBindingsOf,
  hostUsesBoundBy,
  useMisfits,
  type ContractBindingPlan,
  type HostUse,
  type OfferingInstall,
} from './contract-binding.js';

/** The declaration in which a version names another app. */
export type NamedVia = 'calls' | 'people';

/** The scope statuses that count as a live install: neither archived nor on the way there. */
export const LIVE_INSTALL_STATUSES: readonly ScopeStatus[] = ['provisioning', 'active', 'suspended'];

/** The statuses a contract binding may point at or be written from: what `setPeerBinding` accepts. */
export const BINDABLE_INSTALL_STATUSES: readonly ScopeStatus[] = ['active'];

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
  /**
   * Which live install each contract the version USES would bind to, and what an install would be
   * refused for (app-contracts §6, `contract-binding.ts`). Null when the version declares no use and
   * is not a plugin. Reported, never enforced yet.
   */
  readonly contracts: ContractBindingPlan | null;
  /**
   * The optional uses of the tenant's installs that an install of this version would be bound for
   * (`hostUsesBoundBy`, D-89): the review an admin installs on, so each is shown before it is written.
   * Empty when the version offers nothing. Absent from a control plane that predates it.
   */
  readonly hostUses?: readonly HostUse[];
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
  readonly admin: Pick<HostAdmin, 'verticalServing' | 'listChannels' | 'getVersion' | 'versionManifest' | 'listScopes' | 'getTenant' | 'listVerticals' | 'peerBindings' | 'getScopeRecord' | 'appInstallsMark'>;
  readonly actor: PlatformActorId;
  /** The majors an app serves (K-65), as the control plane reads them for the release notice. */
  readonly majorsServed: (app: string) => Promise<MajorsServed>;
}

/** The version a new install of `vertical` would bind: the newest major's serving version, otherwise `prod`'s. */
export async function versionToBind(
  deps: { admin: Pick<HostAdmin, 'verticalServing' | 'listChannels'>; actor: PlatformActorId },
  vertical: string,
): Promise<string | null> {
  const serving = await deps.admin.verticalServing(deps.actor, vertical);
  if (serving) return serving.versionId;
  const channels = await deps.admin.listChannels(deps.actor, vertical);
  return channels.find((ch) => ch.channel === 'prod')?.versionId ?? null;
}

/**
 * Every live, primary install of `app` in `tenantId`: no fork, no preview. Under every spelling the
 * declared name reaches (`peerVerticalSpellings`), as the peer call resolves it: a push pinned to
 * the tenant registers `<tenantSlug>/<slug>` while the app naming it says `<slug>`.
 */
async function liveInstallsOf(deps: InstallPreflightDeps, tenant: { id: TenantId; slug: string | null }, app: string): Promise<Scope[]> {
  const found: Scope[] = [];
  for (const vertical of peerVerticalSpellings(app, tenant.slug)) {
    let cursor: string | undefined;
    for (;;) {
      const page = await deps.admin.listScopes(deps.actor, {
        tenantId: tenant.id,
        vertical,
        status: [...LIVE_INSTALL_STATUSES],
        limit: LIST_PAGE_MAX,
        ...(cursor ? { cursor } : {}),
      });
      found.push(...page.filter((s) => !s.forkedFrom && s.kind !== 'preview'));
      if (page.length < LIST_PAGE_MAX) break;
      cursor = page.at(-1)!.id;
    }
  }
  return found;
}

/** The install preflight for `vertical` in `tenantId`. Reads only. The caller has already judged that it may read `vertical`. */
export async function installPreflightOf(
  deps: InstallPreflightDeps,
  tenantId: TenantId,
  vertical: string,
): Promise<InstallPreflight> {
  const versionId = await versionToBind(deps, vertical);
  const record = versionId ? await deps.admin.getVersion(deps.actor, versionId, vertical) : null;
  if (!versionId || !record) return { vertical, version: null, declared: false, named: [], missing: [], contracts: null, hostUses: [] };
  const manifestJson = await deps.admin.versionManifest(deps.actor, vertical, versionId);
  const { declared, named } = namedAppsOf(manifestJson, vertical);
  const contracts = appContractsOfManifestJson(manifestJson);
  const uses = usesContracts(contracts);
  const offers = contracts?.offers ?? {};
  const installs = uses || Object.keys(offers).length > 0 ? await contractInstallsOf(deps, tenantId, BINDABLE_INSTALL_STATUSES) : [];

  const tenant = { id: tenantId, slug: (await deps.admin.getTenant(deps.actor, tenantId))?.slug ?? null };
  const resolved: NamedApp[] = [];
  for (const { app, via } of named) {
    const scopes = await liveInstallsOf(deps, tenant, app);
    // The majors of the app each install is registered as, which for a pinned one is not `app`.
    const servedBy = new Map<string, Promise<MajorsServed>>();
    const servedOf = (registered: string) => {
      if (!servedBy.has(registered)) servedBy.set(registered, deps.majorsServed(registered));
      return servedBy.get(registered)!;
    };
    const installs: InstalledAs[] = [];
    for (const scope of scopes) {
      const served = await servedOf(scope.vertical ?? app);
      installs.push({
        scopeId: scope.id,
        status: scope.status,
        major: scriptMajorOf(scope.servingRef, served)?.major ?? null,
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
    contracts: uses ? contractBindingPlan(contracts, offeringInstallsIn(installs), await builtForScopeOf(deps.admin, deps.actor, vertical)) : null,
    // A new install has no scope yet, and is never a child scope: an install of an app makes a home scope.
    hostUses: await hostUsesOf(deps, tenantId, { scopeId: '', app: vertical, plugin: contracts?.plugin === true, child: false, offers, tenantSlug: tenant.slug }, installs),
  };
}

/**
 * The optional uses among `installs` (the tenant's active installs with their declarations) that
 * `offering` would be bound for (`hostUsesBoundBy`). Reads the rows of an install only where it has an
 * optional use of a contract `offering` offers, so most reads are none.
 */
export async function hostUsesOf(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'>,
  tenantId: TenantId,
  offering: OfferingInstall,
  installs: readonly ContractInstall[],
): Promise<HostUse[]> {
  const using = installs.filter(
    (i) => i.scope.id !== offering.scopeId && Object.entries(i.declared.uses ?? {}).some(([contract, use]) => use.optional === true && offering.offers[contract]),
  );
  if (using.length === 0) return [];
  const verticals = await deps.admin.listVerticals(deps.actor);
  const hosts = await Promise.all(
    using.map(async (i) => ({
      scopeId: i.scope.id,
      app: i.app,
      declared: i.declared,
      builtForScope: verticals.find((v) => v.slug === i.app)?.builtForScope ?? null,
      rows: await heldBindingsOf(deps.admin, deps.actor, { tenantId, scopeId: i.scope.id }),
    })),
  );
  return hostUsesBoundBy(offering, offeringInstallsIn(installs.filter((i) => i.scope.id !== offering.scopeId)), hosts);
}

/** The one scope `app` was built for (D-94, `Vertical.builtForScope`), or null: built for no one scope. */
export async function builtForScopeOf(admin: Pick<HostAdmin, 'listVerticals'>, actor: PlatformActorId, app: string): Promise<ScopeId | null> {
  return (await admin.listVerticals(actor)).find((v) => v.slug === app)?.builtForScope ?? null;
}

/** Whether a declaration binds anything at install: a plugin (to its host), or an app with a use. */
export function usesContracts(declared: EmittedAppContracts | null): declared is EmittedAppContracts {
  return declared !== null && (declared.plugin === true || Object.keys(declared.uses ?? {}).length > 0);
}

/** The contracts `scope`'s running version declares; null when it runs no version or declares none. */
export async function runningContractsOf(deps: Pick<InstallPreflightDeps, 'admin' | 'actor'>, scope: Scope): Promise<EmittedAppContracts | null> {
  if (!scope.vertical) return null;
  const { versionId } = await runningVersionOf(deps.admin, deps.actor, scope);
  if (!versionId) return null;
  return appContractsOfManifestJson(await deps.admin.versionManifest(deps.actor, scope.vertical, versionId));
}

/** A live, primary install of the tenant with the contracts its running version declares. */
export interface ContractInstall {
  readonly scope: Scope;
  readonly app: string;
  readonly declared: EmittedAppContracts;
  /** The slug of the install's tenant (`OfferingInstall.tenantSlug`). Absent or null: unknown. */
  readonly tenantSlug?: string | null;
}

/** Every scope of the tenant in `statuses`. */
async function tenantScopesOf(deps: Pick<InstallPreflightDeps, 'admin' | 'actor'>, tenantId: TenantId, statuses: readonly ScopeStatus[]): Promise<Scope[]> {
  const scopes: Scope[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await deps.admin.listScopes(deps.actor, {
      tenantId,
      status: [...statuses],
      limit: LIST_PAGE_MAX,
      ...(cursor ? { cursor } : {}),
    });
    scopes.push(...page);
    if (page.length < LIST_PAGE_MAX) return scopes;
    cursor = page.at(-1)!.id;
  }
}

/**
 * Every primary install of the tenant in one of `statuses` whose running version declares a contract,
 * with the declaration. No fork and no preview, as `liveInstallsOf` reads them. Each version's
 * manifest is read once. The binding plan asks for `BINDABLE_INSTALL_STATUSES`; the retire guard for
 * `LIVE_INSTALL_STATUSES`, since a suspended install still holds its binding.
 */
export async function contractInstallsOf(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'>,
  tenantId: TenantId,
  statuses: readonly ScopeStatus[],
): Promise<ContractInstall[]> {
  const scopes = (await tenantScopesOf(deps, tenantId, statuses)).filter((s) => !s.forkedFrom && s.kind !== 'preview' && s.vertical);
  const declaredBy = new Map<string, Promise<EmittedAppContracts | null>>();
  const out: ContractInstall[] = [];
  const tenantSlug = scopes.length > 0 ? ((await deps.admin.getTenant(deps.actor, tenantId))?.slug ?? null) : null;
  for (const scope of scopes) {
    const app = scope.vertical!;
    const { versionId } = await runningVersionOf(deps.admin, deps.actor, scope);
    if (!versionId) continue;
    const key = `${app}\u0000${versionId}`;
    if (!declaredBy.has(key)) {
      declaredBy.set(key, deps.admin.versionManifest(deps.actor, app, versionId).then(appContractsOfManifestJson));
    }
    const declared = await declaredBy.get(key)!;
    if (declared && Object.keys(declared).length > 0) out.push({ scope, app, declared, tenantSlug });
  }
  return out;
}

/** The installs among `installs` that offer a contract, as the binding plan reads them. A child scope (K-64) is marked as one: the plan gives it to a plugin alone. */
export function offeringInstallsIn(installs: readonly ContractInstall[]): OfferingInstall[] {
  return installs
    .filter((i) => Object.keys(i.declared.offers ?? {}).length > 0)
    .map((i) => ({
      scopeId: i.scope.id,
      app: i.app,
      plugin: i.declared.plugin === true,
      child: i.scope.parentScopeId != null,
      offers: i.declared.offers!,
      tenantSlug: i.tenantSlug ?? null,
    }));
}

/**
 * The retire guard's read (app-contracts §6): the live installs whose contract binding points at
 * `target`. That is an install whose running version uses a contract `target`'s running version
 * offers, and one of whose peer bindings names `target`, carries that contract and is not invalidated,
 * whichever spelling of `target`'s app its row is under (#2252). Retiring `target` while one exists would leave that install bound to nothing.
 * An install bound to a child scope of `target` counts too: archiving a parent archives its children.
 */
export async function installsBoundTo(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'> & { readonly admin: Pick<HostAdmin, 'peerBindings'> },
  target: Scope,
): Promise<string[]> {
  if (!target.vertical) return [];
  // The target's own offers first: an install that offers nothing is bound by nobody, and the walk
  // over the tenant's installs is then never made.
  const offered = Object.keys((await runningContractsOf(deps, target))?.offers ?? {});
  if (offered.length === 0) return [];
  const installs = await contractInstallsOf(deps, target.tenantId, LIVE_INSTALL_STATUSES);
  const retiring = new Set([target.id, ...installs.filter((i) => i.scope.parentScopeId === target.id).map((i) => i.scope.id)]);
  const bound: string[] = [];
  for (const { scope, declared } of installs) {
    const used = Object.keys(declared.uses ?? {}).filter((c) => offered.includes(c));
    if (retiring.has(scope.id) || used.length === 0) continue;
    const held = await contractsBoundTo(deps, scope, retiring);
    if (used.some((c) => held.includes(c))) bound.push(scope.id);
  }
  return bound.sort();
}

/**
 * The contracts `caller`'s live bindings to `targets` carry, the list each target's markers converge on. Read
 * by the install a row names, never by the row's own name: an app registered as `<tenant>/<name>` is bound
 * under that name or the bare one. A row with no contracts is a pick for calls, and binds none.
 */
async function contractsBoundTo(
  deps: { readonly admin: Pick<HostAdmin, 'peerBindings'>; readonly actor: PlatformActorId },
  caller: Scope,
  targets: ReadonlySet<string>,
): Promise<string[]> {
  const rows = await deps.admin.peerBindings(deps.actor, caller.tenantId, caller.id);
  return rows.filter((b) => !b.invalidated && targets.has(b.targetScopeId)).flatMap((b) => b.contracts ?? []);
}

/** A plugin's install and the install it is bound to, its host. */
export interface PluginHost {
  readonly scopeId: string;
  readonly hostScopeId: string;
}

/**
 * The tenant's plugin installs with the host each is bound to (D-84: an installed plugin is shown under
 * its host). A plugin has one host, the install its live binding carries a contract for; one bound to
 * nothing is left out, as is every app that is not a plugin, whatever it uses.
 */
export async function pluginHostsOf(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'> & { readonly admin: Pick<HostAdmin, 'peerBindings'> },
  tenantId: TenantId,
): Promise<PluginHost[]> {
  const plugins = (await contractInstallsOf(deps, tenantId, LIVE_INSTALL_STATUSES)).filter((i) => i.declared.plugin === true);
  const held = await Promise.all(plugins.map(async ({ scope }) => {
    const rows = await deps.admin.peerBindings(deps.actor, tenantId, scope.id);
    const host = rows.find((b) => !b.invalidated && (b.contracts?.length ?? 0) > 0);
    return host ? [{ scopeId: scope.id, hostScopeId: host.targetScopeId }] : [];
  }));
  return held.flat();
}

/**
 * Every install of the tenant whose running version declares it a plugin, in any state short of
 * reaped: an archived one, and one whose binding to a host is gone or invalidated, are plugins all the
 * same, and their data goes with them (D-84). `pluginHostsOf` is the narrower list the app list reads.
 */
export async function pluginInstallsOf(deps: Pick<InstallPreflightDeps, 'admin' | 'actor'>, tenantId: TenantId): Promise<ScopeId[]> {
  const installs = await contractInstallsOf(deps, tenantId, ['provisioning', 'active', 'suspended', 'archiving', 'archived']);
  return installs.filter((i) => i.declared.plugin === true).map((i) => i.scope.id);
}

/**
 * The contract bindings into `target` and the children an archive takes with it: `archiveScope`'s
 * `judgedBindings` (#4401). Read BEFORE `retireBlockersOf` judges, so a binding made after this read is
 * one the archive's own transaction refuses.
 */
export async function bindingsIntoFamily(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'> & { readonly admin: Pick<HostAdmin, 'contractBindingsTo'> },
  target: Scope,
): Promise<JudgedBinding[]> {
  const scopes = await tenantScopesOf(deps, target.tenantId, ['provisioning', 'active', 'suspended']);
  const family = [target.id, ...scopes.filter((s) => s.parentScopeId === target.id).map((s) => s.id)];
  const held = await Promise.all(family.map(async (id) => judgedBindingsOf(id, await deps.admin.contractBindingsTo(deps.actor, target.tenantId, id))));
  return held.flat();
}

/** `installsBoundTo`, for a scope that may be a copy or already taken down: neither has an install bound to it. */
export const retireBlockersOf = async (deps: Parameters<typeof installsBoundTo>[0], scope: Scope): Promise<string[]> =>
  isPrimaryScope(scope) && scope.status !== 'archived' && scope.status !== 'reaped' ? await installsBoundTo(deps, scope) : [];

/** The retire guard's sentence for `installsBoundTo`'s answer; null when nothing is bound to the install. */
export function installBoundRefusal(bound: readonly string[]): string | null {
  if (bound.length === 0) return null;
  const [are, them] = bound.length === 1 ? ['is', 'it'] : ['are', 'them'];
  return `install_bound: ${bound.join(', ')} ${are} bound to this install by a contract it uses; bind ${them} elsewhere first`;
}

/** One bound use a new version of the offering app would break: where, and how it no longer fits. */
export interface BoundUseBreak {
  readonly tenantId: string;
  /** The install whose use is bound. */
  readonly scopeId: string;
  /** The install of the pushed app it is bound to. */
  readonly targetScopeId: string;
  readonly contract: string;
  /** Each field that no longer fits, `path: reason`, or that the contract is no longer offered. */
  readonly misfits: readonly string[];
}

/**
 * Every live install of `slug`, in every tenant, for a refusal that must not miss one: the pages are read
 * whole first, settled and bracketed by the install index's mark (`wholeInstallsOf`), and then visited.
 */
async function walkLiveInstalls(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'>,
  slug: string,
  visit: (page: Scope[]) => Promise<void>,
): Promise<void> {
  const installs = await wholeInstallsOf(deps.admin, deps.actor, slug, async () => {
    const all: Scope[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await deps.admin.listScopes(deps.actor, {
        vertical: slug,
        status: [...LIVE_INSTALL_STATUSES],
        limit: LIST_PAGE_MAX,
        ...(cursor ? { cursor } : {}),
      });
      all.push(...page);
      if (page.length < LIST_PAGE_MAX) return all;
      cursor = page.at(-1)!.id;
    }
  });
  await visit(installs);
}

/**
 * App-contracts §6, the push check: the bound uses a new version of `slug` would break, offering
 * `offers`. A use is bound when an install's running version uses a contract an install of `slug`
 * offers today and one of its peer bindings names that install and carries it, not invalidated, as the
 * retire guard reads it. It breaks when the new version no longer offers the contract,
 * or offers it with a shape the use does not fit, and the version running now did fit it: a use that
 * already misfits is not this push's doing, and its own app's publisher is the one who can mend it, so
 * it never holds up the offering app. Every live, primary install of `slug` is judged, in
 * every tenant: a contract's name carries its own major, so an offer under it is the same promise in
 * whichever version of the app carries it. Each install's own offers are read first, and a tenant's
 * other installs only where an install of `slug` offers something.
 */
export async function boundUseBreaksOf(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'> & { readonly admin: Pick<HostAdmin, 'peerBindings'> },
  slug: string,
  offers: Readonly<Record<string, EmittedContractOffer>> | undefined,
): Promise<BoundUseBreak[]> {
  type Offers = Readonly<Record<string, EmittedContractOffer>>;
  const offering = new Map<TenantId, { scope: Scope; running: Offers }[]>();
  // Installs of one version share its manifest, read once.
  const offeredBy = new Map<string, Promise<Offers>>();
  await walkLiveInstalls(deps, slug, async (page) => {
    for (const scope of page.filter((s) => !s.forkedFrom && s.kind !== 'preview')) {
      const { versionId } = await runningVersionOf(deps.admin, deps.actor, scope);
      if (!versionId) continue;
      if (!offeredBy.has(versionId)) {
        offeredBy.set(
          versionId,
          deps.admin.versionManifest(deps.actor, slug, versionId).then((m) => appContractsOfManifestJson(m)?.offers ?? {}),
        );
      }
      const running = await offeredBy.get(versionId)!;
      if (Object.keys(running).length > 0) offering.set(scope.tenantId, [...(offering.get(scope.tenantId) ?? []), { scope, running }]);
    }
  });
  const breaks: BoundUseBreak[] = [];
  for (const [tenantId, targets] of offering) {
    const installs = await contractInstallsOf(deps, tenantId, LIVE_INSTALL_STATUSES);
    for (const { scope: target, running } of targets) {
      for (const { scope, declared } of installs) {
        const used = Object.keys(declared.uses ?? {}).filter((c) => running[c] && useMisfits(declared.uses![c]!, running[c]).length === 0);
        if (scope.id === target.id || used.length === 0) continue;
        const held = await contractsBoundTo(deps, scope, new Set([target.id]));
        for (const contract of used.filter((x) => held.includes(x)).sort()) {
          const offer = offers?.[contract];
          const misfits = offer
            ? useMisfits(declared.uses![contract]!, offer).map((m) => `${m.path}: ${m.reason}`)
            : ['the new version no longer offers it'];
          if (misfits.length > 0) breaks.push({ tenantId, scopeId: scope.id, targetScopeId: target.id, contract, misfits });
        }
      }
    }
  }
  return breaks.sort((a, b) => a.tenantId.localeCompare(b.tenantId) || a.scopeId.localeCompare(b.scopeId) || a.contract.localeCompare(b.contract));
}

/**
 * D-89 Q2, the push check from the using side: the bound uses a new version of `slug` would name under
 * another app than the one they are bound to. `usedWith` is the version's `dependencies` read by contract
 * (`StoredAppContracts.usedWith`). A use is bound when a live, primary install of `slug` holds a peer binding
 * that carries the contract, not invalidated; it breaks when the install that row names is not an install
 * of the app the new version's entry names it under, in any of the spellings that name reaches in its
 * tenant (`peerVerticalSpellings`). Every tenant is judged, as `boundUseBreaksOf` judges the offering side.
 * A use no entry names says nothing, so a version that drops a contract from its entries is never refused here.
 *
 * Only a naming this push changes counts, as `boundUseBreaksOf` counts only a misfit the push causes: a row
 * whose install's running version already names the contract under the same app is skipped. That mismatch
 * came from somewhere else (a pick on the peers panel under an older version, then an update to one that
 * names the use), and refusing it would hold up every later push of the app for one tenant's binding.
 */
export async function boundUseMovesOf(
  deps: Pick<InstallPreflightDeps, 'admin' | 'actor'> & { readonly admin: Pick<HostAdmin, 'peerBindings'> },
  slug: string,
  usedWith: Readonly<Record<string, string>> | undefined,
): Promise<BoundUseBreak[]> {
  if (!usedWith || Object.keys(usedWith).length === 0) return [];
  const tenantSlugs = new Map<TenantId, Promise<string | null>>();
  const tenantSlugOf = (t: TenantId) => {
    if (!tenantSlugs.has(t)) tenantSlugs.set(t, deps.admin.getTenant(deps.actor, t).then((r) => r?.slug ?? null));
    return tenantSlugs.get(t)!;
  };
  // Installs of one version share its manifest, read once.
  const runningUsedWith = new Map<string, Promise<Readonly<Record<string, string>>>>();
  const runningUsedWithOf = async (scope: Scope) => {
    const { versionId } = await runningVersionOf(deps.admin, deps.actor, scope);
    if (!versionId) return {};
    if (!runningUsedWith.has(versionId)) {
      runningUsedWith.set(versionId, deps.admin.versionManifest(deps.actor, slug, versionId).then((m) => appContractsOfManifestJson(m)?.usedWith ?? {}));
    }
    return runningUsedWith.get(versionId)!;
  };
  const breaks: BoundUseBreak[] = [];
  await walkLiveInstalls(deps, slug, async (page) => {
    for (const scope of page.filter((s) => !s.forkedFrom && s.kind !== 'preview')) {
      const rows = (await heldBindingsOf(deps.admin, deps.actor, { tenantId: scope.tenantId, scopeId: scope.id })).filter(
        (b) => !b.invalidated && b.app !== null && (b.contracts ?? []).some((c) => Object.hasOwn(usedWith, c)),
      );
      if (rows.length === 0) continue;
      const tenantSlug = await tenantSlugOf(scope.tenantId);
      const running = await runningUsedWithOf(scope);
      for (const row of rows) {
        for (const contract of (row.contracts ?? []).filter((c) => Object.hasOwn(usedWith, c)).sort()) {
          const named = usedWith[contract]!;
          if (peerVerticalSpellings(named, tenantSlug).includes(row.app!)) continue;
          // Named so already by the version the install runs: not this push's doing.
          if (running[contract] === named) continue;
          breaks.push({
            tenantId: scope.tenantId,
            scopeId: scope.id,
            targetScopeId: row.targetScopeId,
            contract,
            misfits: [`the new version names it under '${named}', and it is bound to an install of '${row.app}'`],
          });
        }
      }
    }
  });
  return breaks.sort((a, b) => a.tenantId.localeCompare(b.tenantId) || a.scopeId.localeCompare(b.scopeId) || a.contract.localeCompare(b.contract));
}

/** {@link boundUseMovesOf}'s refusal in words, narrowed to the caller as {@link boundUseBreakRefusal} is. */
export function boundUseMoveRefusal(slug: string, visible: readonly BoundUseBreak[], otherTenants: number): string {
  const listed = visible.map((b) => `${b.scopeId} uses ${b.contract}, bound to ${b.targetScopeId} (${b.misfits.join('; ')})`);
  if (otherTenants > 0) listed.push(`bound uses in ${otherTenants} other workspace${otherTenants === 1 ? '' : 's'}`);
  return (
    `this version of '${slug}' names contract uses under another app than the install each is bound to: ${listed.join('; ')}. ` +
    'Name each under the app it is bound to. To move a use to another app: push a version whose dependencies do not name it, ' +
    'have each install above run that version, bind the use on its peers panel, then push a version that names it'
  );
}

/**
 * The push check's refusal in words: each bound use the caller may see, by install, contract and
 * field, and the rest as a count of other workspaces, as the export-break listing narrows its rows.
 */
export function boundUseBreakRefusal(slug: string, visible: readonly BoundUseBreak[], otherTenants: number): string {
  const listed = visible.map((b) => `${b.scopeId} uses ${b.contract}, bound to ${b.targetScopeId} (${b.misfits.join('; ')})`);
  if (otherTenants > 0) listed.push(`bound uses in ${otherTenants} other workspace${otherTenants === 1 ? '' : 's'}`);
  return (
    `this version of '${slug}' breaks contract uses bound to its installs: ${listed.join('; ')}. ` +
    'Offer each contract with a shape every bound use fits, or offer the change under the next major of the contract'
  );
}
