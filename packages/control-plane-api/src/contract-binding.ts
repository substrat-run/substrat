/**
 * Which live install each contract an app USES would bind to, and what an install would be refused
 * for (app-contracts.md §4–§6, D-84, D-89; build step 3). Pure. The install preflight carries the
 * plan (`contractInstallsOf` gathers the installs), so a dashboard or a person sees it before an
 * install, and the contract-bindings route records what `contractBindingTargets` makes of it.
 *
 * **The binding is the peer binding** (#1720's row, the one K-63's people step writes): keyed by
 * (tenant, caller install, app), naming one target install, under the one name rule (kernel
 * `peerBindingName`: the name the caller's version declares it calls the app by). A plugin's uses all bind to one install, so they are one row. An app's uses may be
 * offered by several apps, one row each; uses that would need two installs of ONE app cannot be held
 * by one row, so they are refused (`two_installs_of_one_app`) rather than one overwriting the other.
 * A row already held for another install is never replaced. The retire guard reads the same row (`installsBoundTo`).
 *
 * **A child scope of an app (K-64) is a host for a plugin alone** (D-84 as D-94 amends it: a plugin is
 * installed for the app's home scope or one of its children). An app's uses bind to no child, so
 * adding a child, a store say, never leaves an app's use with two installs to choose between.
 *
 * A use names a contract, never an app. Its candidates are every active install in the tenant whose
 * running version OFFERS that contract (guard 1: only a declared offer can match), and a candidate
 * fits when the offer's shape fits the use's, by the one comparison push and install share
 * (`contractOperationFits`, `contractEventFits`).
 *
 * - **An app** binds each use on its own: a use no live install fits is refused, naming the contract.
 *   An app may use a plugin's offer (§4: a host calls its plugin). An OPTIONAL use (D-89, owner
 *   decision 2026-12-17) is never refused: it binds where exactly one live install fits or one is
 *   chosen, and is otherwise left unbound, the app running without it until one is chosen on the
 *   peers panel. A plugin's use is never optional (`pluginWithoutUse`).
 * - **A plugin** (`plugin: true`) has one host: one install, not of a plugin, that fits EVERY use.
 *   With none, the refusal says why: a use nothing fits, a use only a plugin's install fits (D-84: a
 *   plugin does not depend on another plugin), or uses that installs of different apps fit and no
 *   one install fits all.
 *
 * An app recorded as built for one scope (D-94, `Vertical.builtForScope`) binds to that scope alone:
 * only it is a candidate, and where other installs would have fitted the refusal names the scope
 * (`built_for_another_scope`). `auditedPeerBinding` in `api.ts` holds the same at the write.
 *
 * When more than one candidate fits, the tenant's admin picks (guard 2); the plan lists them all.
 *
 * **A use a dependency entry names binds to that app alone** (D-89 Q2, `StoredAppContracts.usedWith`):
 * an install of any other app is listed as a candidate that does not fit, with the reason under the
 * path `dependencies`, so every judgement that reads a plan (the install, the peers panel's pick, the
 * backfill, a host's optional use) holds it. A use no entry names binds as before.
 */
import {
  contractUseMisfits,
  type ContractMisfit,
  type EmittedContractOffer,
  type PeerBinding,
  type PlatformActorId,
  type ScopeId,
  type StoredAppContracts,
  type TenantId,
} from '@substrat-run/contracts';
import { peerVerticalSpellings, type HostAdmin } from '@substrat-run/kernel';
import type { ContractTargetSeat } from './contract-binding-reconcile.js';

/** An active install of the tenant, as far as contracts go: what its running version offers. */
export interface OfferingInstall {
  readonly scopeId: string;
  readonly app: string;
  readonly plugin: boolean;
  /** The install is a child scope of another (K-64): a candidate for a plugin only. */
  readonly child: boolean;
  readonly offers: Readonly<Record<string, EmittedContractOffer>>;
  /**
   * The slug of the install's tenant, so a dependency naming `crm` reaches that tenant's pinned copy
   * `<tenantSlug>/crm` and no other tenant's. Absent or null: only the exact name matches.
   */
  readonly tenantSlug?: string | null;
}

/** An install that offers a used contract, and where its offer does not fit the use (empty: it fits). */
export interface UseCandidate {
  readonly scopeId: string;
  readonly app: string;
  readonly plugin: boolean;
  /** The install is a child scope of another. Absent when it is not. */
  readonly child?: true;
  readonly misfits: readonly ContractMisfit[];
}

export interface PlannedUse {
  readonly contract: string;
  /** The app runs without it: no fitting install refuses nothing, and several leave it unbound. Absent when required. */
  readonly optional?: true;
  /** Every live install offering the contract, fitting or not, in scope id order. */
  readonly candidates: readonly UseCandidate[];
}

export type ContractBindingRefusal =
  /** No live install offers the contract with a fitting shape. The candidates say how each misfits. */
  | { readonly code: 'contract_not_offered'; readonly contract: string }
  /** A plugin's use that only installs of plugins fit, naming them. */
  | { readonly code: 'plugin_host_is_plugin'; readonly contract: string; readonly scopeIds: readonly string[] }
  /** A plugin whose uses are each fitted, but by no one install: the apps that fit some of them. */
  | { readonly code: 'plugin_host_split'; readonly apps: readonly string[] }
  /** An app built for one scope (D-94) that only other installs could hold: the scope it was built for. */
  | { readonly code: 'built_for_another_scope'; readonly scopeId: string };

export interface ContractBindingPlan {
  readonly plugin: boolean;
  readonly uses: readonly PlannedUse[];
  /** A plugin's possible hosts: the installs, not of plugins, that fit every use. Empty for an app. */
  readonly hosts: readonly string[];
  /** Empty when the install could bind every use. */
  readonly refusals: readonly ContractBindingRefusal[];
}

/** Where an offer does not fit a use: contracts' one judgement, which `substrat serve` binds by too. */
export const useMisfits = contractUseMisfits;

/**
 * The plan for an install of an app declaring `declared`, among the tenant's live `installs`.
 * `builtForScope` is the app's own record (D-94), null for an app built for no one scope. It is
 * required, so a caller cannot plan such an app's install into another scope by leaving it out.
 */
export function contractBindingPlan(
  declared: StoredAppContracts,
  installs: readonly OfferingInstall[],
  builtForScope: string | null,
): ContractBindingPlan {
  if (builtForScope === null) return planAmong(declared, installs);
  const own = planAmong(declared, installs.filter((i) => i.scopeId === builtForScope));
  if (own.refusals.length === 0 || planAmong(declared, installs).refusals.length > 0) return own;
  return { ...own, refusals: [{ code: 'built_for_another_scope', scopeId: builtForScope }] };
}

/**
 * Whether an install registered as `registered`, in the tenant `tenantSlug`, is one of `named`, the app a
 * dependency entry names: the slug itself, or that tenant's own pinned copy of it, by the kernel's
 * `peerVerticalSpellings`, as the push check (`boundUseMovesOf`) and the peer call read it. Another
 * tenant's `<other>/<slug>`, which a listed app may be registered as, is not it.
 */
export function isInstallOf(registered: string, named: string, tenantSlug: string | null): boolean {
  return peerVerticalSpellings(named, tenantSlug).includes(registered);
}

/** Where `install` is not the app `declared` names `contract` under (empty: it is, or no entry names it). */
export function dependencyMisfits(
  declared: StoredAppContracts,
  contract: string,
  install: Pick<OfferingInstall, 'app' | 'tenantSlug'>,
): ContractMisfit[] {
  const named = declared.usedWith?.[contract];
  if (named === undefined || isInstallOf(install.app, named, install.tenantSlug ?? null)) return [];
  return [{ path: 'dependencies', reason: `this app uses ${contract} with '${named}', and this install runs '${install.app}'` }];
}

function planAmong(declared: StoredAppContracts, installs: readonly OfferingInstall[]): ContractBindingPlan {
  const plugin = declared.plugin === true;
  const sorted = installs.filter((i) => plugin || !i.child).sort((a, b) => a.scopeId.localeCompare(b.scopeId));
  const uses: PlannedUse[] = Object.keys(declared.uses ?? {})
    .sort()
    .map((contract) => {
      const use = declared.uses![contract]!;
      const candidates = sorted
        .filter((i) => i.offers[contract])
        .map((i) => ({ scopeId: i.scopeId, app: i.app, plugin: i.plugin, ...(i.child ? { child: true as const } : {}), misfits: [...dependencyMisfits(declared, contract, i), ...useMisfits(use, i.offers[contract]!)] }));
      return { contract, ...(use.optional === true && !plugin ? { optional: true as const } : {}), candidates };
    });
  const fitting = (u: PlannedUse) => u.candidates.filter((c) => c.misfits.length === 0);

  const refusals: ContractBindingRefusal[] = uses
    .filter((u) => !u.optional && fitting(u).length === 0)
    .map((u) => ({ code: 'contract_not_offered', contract: u.contract }));
  if (!plugin) return { plugin, uses, hosts: [], refusals };

  const hostsOf = (u: PlannedUse) => new Set(fitting(u).filter((c) => !c.plugin).map((c) => c.scopeId));
  const hosts = sorted
    .filter((i) => !i.plugin && uses.length > 0 && uses.every((u) => hostsOf(u).has(i.scopeId)))
    .map((i) => i.scopeId);
  if (hosts.length > 0 || refusals.length > 0) return { plugin, uses, hosts, refusals };

  for (const u of uses) {
    if (hostsOf(u).size === 0) {
      refusals.push({ code: 'plugin_host_is_plugin', contract: u.contract, scopeIds: fitting(u).map((c) => c.scopeId) });
    }
  }
  if (refusals.length === 0) {
    const apps = new Set(uses.flatMap((u) => fitting(u).filter((c) => !c.plugin).map((c) => c.app)));
    refusals.push({ code: 'plugin_host_split', apps: [...apps].sort() });
  }
  return { plugin, uses, hosts, refusals };
}

/**
 * The hosts a plugin's installer is asked to choose among: the parentless ones where there are any. An
 * app with child scopes, a store each say, has one home scope, so its plugins bind there unless somebody
 * names a child, and adding a child changes no install.
 */
export function offeredHostsOf(plan: ContractBindingPlan): readonly string[] {
  const children = new Set(plan.uses.flatMap((u) => u.candidates).filter((c) => c.child).map((c) => c.scopeId));
  const parentless = plan.hosts.filter((h) => !children.has(h));
  return parentless.length > 0 ? parentless : plan.hosts;
}

/** The admin's choice (guard 2): a plugin's host, or the install each use of an app binds to. */
export interface ContractBindingChoice {
  readonly host?: string;
  readonly uses?: Readonly<Record<string, string>>;
  /**
   * The other installs' optional uses this install is to be bound for (`hostUsesBoundBy`), as the
   * install's review showed them and the admin installed on it. Each is judged again when written.
   */
  readonly hostUses?: readonly HostUseRef[];
}

/** One install's use of one contract. */
export interface HostUseRef {
  readonly scopeId: string;
  readonly contract: string;
}

/**
 * An optional use of another install that a new install would be bound for (D-89, owner decision
 * 2026-12-17): the row is the using install's, and it is written with the new install, once the admin
 * installed on a review that showed it. `as` and `personalData` are the use's own, so the review says
 * when the use calls as the person or takes personal data.
 */
export interface HostUse extends HostUseRef {
  /** The using install's app. */
  readonly app: string;
  readonly as?: 'person';
  readonly personalData?: true;
}

/** An install whose optional uses a new install may be bound for: its declaration, the scope its app was built for (D-94), and its rows. */
export interface UsingInstall {
  readonly scopeId: string;
  readonly app: string;
  readonly declared: StoredAppContracts;
  readonly builtForScope: string | null;
  readonly rows: readonly HeldBinding[];
}

/**
 * The optional uses of `hosts` that `offering`, a new install, would be bound for: a use it offers
 * with a fitting shape, that no row of the host carries yet, and that it alone of the tenant's live
 * installs fits (`others`, the offering install left out). Never a use another install fits too: with
 * more than one candidate the tenant chooses on the peers panel. Nor one of a host already bound to
 * another install of the offering app, since a host holds one row per app; nor one of an app built for
 * one scope (D-94), which binds to that scope alone; nor any when the new install is a child scope,
 * which an app's uses never bind to. A plugin's use is never optional, so a plugin is never a host here.
 * No binding is ever written backwards from a plugin's own uses: this reads the hosts' declarations.
 */
export function hostUsesBoundBy(
  offering: OfferingInstall,
  others: readonly OfferingInstall[],
  hosts: readonly UsingInstall[],
): HostUse[] {
  if (offering.child) return [];
  const found: HostUse[] = [];
  for (const host of [...hosts].sort((a, b) => a.scopeId.localeCompare(b.scopeId))) {
    if (host.scopeId === offering.scopeId || host.declared.plugin === true) continue;
    if (host.builtForScope !== null && host.builtForScope !== offering.scopeId) continue;
    // A row for the offering app holds its place even once its install is gone: the write never moves a
    // held row (`keepHeld`), so the peers panel changes it. A row carries a contract only while it works.
    if (host.rows.some((b) => b.app === offering.app)) continue;
    const live = host.rows.filter((b) => !b.invalidated);
    for (const [contract, use] of Object.entries(host.declared.uses ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      const offer = offering.offers[contract];
      if (use.optional !== true || !offer || useMisfits(use, offer).length > 0) continue;
      // A use the host's dependency names under another app is not this install's to be bound for.
      if (dependencyMisfits(host.declared, contract, offering).length > 0) continue;
      if (live.some((b) => b.contracts?.includes(contract))) continue;
      const alsoFits = others.some(
        (i) =>
          i.scopeId !== host.scopeId && i.scopeId !== offering.scopeId && !i.child && i.offers[contract] &&
          dependencyMisfits(host.declared, contract, i).length === 0 && useMisfits(use, i.offers[contract]!).length === 0,
      );
      if (alsoFits) continue;
      found.push({
        scopeId: host.scopeId,
        app: host.app,
        contract,
        ...(use.as === 'person' ? { as: 'person' as const } : {}),
        ...(use.personalData === true ? { personalData: true as const } : {}),
      });
    }
  }
  return found;
}

/**
 * One binding to write: the caller install's peer binding for `app`, the target install's registered
 * name, which the router's peer resolution and the retire guard read under the same key.
 */
export interface ContractBindingTarget {
  readonly app: string;
  readonly targetScopeId: string;
  /** The contracts this binding carries, sorted. */
  readonly contracts: readonly string[];
}

export type ContractBindingDecision =
  | { readonly bind: readonly ContractBindingTarget[] }
  | { readonly refused: { readonly code: string; readonly message: string } };

/**
 * What `POST /tenants/:tenantId/scopes/:scopeId/contract-bindings` answers. `no-uses`: the install's
 * running version uses no contract, or the scope is not a live, primary install, and nothing was
 * written. `bound`: every binding the install carries, each with the audited write that made it, or
 * `null` when the row already held that target.
 */
export interface ContractBindingAnswer {
  readonly outcome: 'no-uses' | 'bound';
  readonly bindings: readonly (ContractBindingTarget & {
    readonly written: { readonly app: string; readonly operationId: string; readonly auditWarning?: string } | null;
    /** Step 5b: where the target's bound markers stand. Absent from a control plane that predates it. */
    readonly seated?: ContractTargetSeat;
  })[];
  /**
   * D-89: each of the other installs' optional uses the request named (`ContractBindingChoice.hostUses`).
   * `bound`: the using install's row now carries it, audited (`operationId`), or did already; `left`:
   * not written, for its peers panel; `failed`: the directory refused the row (`reason`). Absent when the
   * request named none, or from a control plane that predates it.
   */
  readonly hostUses?: readonly (HostUseRef & {
    readonly outcome: 'bound' | 'left' | 'failed';
    readonly operationId?: string;
    readonly reason?: string;
  })[];
  /** Where the install's own markers stand once a host use is bound to it. */
  readonly hostUsesSeated?: ContractTargetSeat;
}

/**
 * The contracts a binding of an install declaring `declared` to `target` carries, sorted: the ones it
 * uses that `target` offers with a fitting shape. For a person's choice on the peers panel, which names
 * an install and no contract. A plugin's bindings are its host's alone, so an install that is not a
 * possible host carries none (§4).
 */
export function boundContractsWith(declared: StoredAppContracts, target: OfferingInstall, builtForScope: string | null): string[] {
  const plan = contractBindingPlan(declared, [target], builtForScope);
  if (plan.plugin && plan.hosts.length === 0) return [];
  return plan.uses.filter((u) => u.candidates.some((c) => c.misfits.length === 0)).map((u) => u.contract);
}

/** One of a caller's peer bindings, with the registered app its install runs and whether a row naming it can be written now. */
export type HeldBinding = PeerBinding & { readonly app: string | null; readonly active: boolean };

/** A caller's peer bindings, each with the app of the install it names. */
export async function heldBindingsOf(
  admin: Pick<HostAdmin, 'peerBindings' | 'getScopeRecord'>,
  actor: PlatformActorId,
  caller: { readonly tenantId: TenantId; readonly scopeId: ScopeId },
): Promise<HeldBinding[]> {
  const rows = await admin.peerBindings(actor, caller.tenantId, caller.scopeId);
  return Promise.all(rows.map(async (b) => {
    const target = await admin.getScopeRecord(actor, caller.tenantId, b.targetScopeId);
    return { ...b, app: target?.vertical ?? null, active: target?.status === 'active' };
  }));
}

/**
 * What a person's pick of an install of `app` does to the caller's rows for OTHER apps, so a use is bound
 * to one install, the last one picked: each gives up the contracts the pick carries (`carried`), and any
 * the caller no longer uses (`used` is every one it does). So a plugin, whose host offers every contract it
 * uses, has one host. The row stays as the caller's pick for calls; one whose install cannot take a write
 * now (suspended) is cleared. The app's own row is the directory's to move (kernel `peerBindingWrite`).
 */
export function usesMovedBy(
  rows: readonly HeldBinding[],
  pick: { /** The name its row was written under: that row is the pick, whatever it named before. */ readonly name: string; readonly app: string; readonly carried: readonly string[]; readonly used: readonly string[] },
): { readonly row: HeldBinding; readonly to: ScopeId | null; readonly contracts: readonly string[] }[] {
  if (pick.carried.length === 0) return [];
  return rows.filter((b) => b.vertical !== pick.name && b.app !== pick.app && !b.invalidated).flatMap((row) => {
    const held = row.contracts ?? [];
    const contracts = held.filter((c) => pick.used.includes(c) && !pick.carried.includes(c));
    return contracts.length === held.length ? [] : [{ row, to: row.active ? row.targetScopeId : null, contracts }];
  });
}

/** The installs whose contracts from one caller differ between two reads of its bindings: the ones to reconcile. */
export function targetsWithOtherContracts(before: readonly PeerBinding[], after: readonly PeerBinding[]): ScopeId[] {
  const of = (rows: readonly PeerBinding[], id: ScopeId) => rows.filter((b) => !b.invalidated && b.targetScopeId === id).flatMap((b) => b.contracts ?? []);
  return [...new Set([...before, ...after].map((b) => b.targetScopeId))].filter((id) => !sameContracts(of(before, id), of(after, id)));
}

/** Whether a held row already records exactly these contracts (both sorted, as the directory keeps them). */
export function sameContracts(held: readonly string[] | undefined, wanted: readonly string[]): boolean {
  const a = [...new Set(held ?? [])].sort();
  const b = [...new Set(wanted)].sort();
  return a.length === b.length && a.every((c, i) => c === b[i]);
}

/**
 * The choice a caller's own rows already make, for the backfill of installs made before an install bound its
 * contracts: the host among a plugin's that one of its live rows names, or that install per use of an app.
 * Nothing where no row says, so the plan then binds only what has one candidate.
 */
export function choiceHeld(plan: ContractBindingPlan, rows: readonly HeldBinding[]): ContractBindingChoice {
  const live = new Set<string>(rows.filter((b) => b.active && !b.invalidated).map((b) => b.targetScopeId));
  const one = (candidates: readonly string[]) => {
    const held = candidates.filter((id) => live.has(id));
    return held.length === 1 ? held[0] : undefined;
  };
  if (plan.plugin) {
    const host = one(plan.hosts);
    return host === undefined ? {} : { host };
  }
  const uses = plan.uses.flatMap((u) => {
    const to = one(u.candidates.filter((c) => c.misfits.length === 0).map((c) => c.scopeId));
    return to === undefined ? [] : [[u.contract, to] as const];
  });
  return uses.length === 0 ? {} : { uses: Object.fromEntries(uses) };
}

/** A row a contract binding writes: its target, the name it stands under, and whether it was held and had stopped working. */
export interface ContractBindingWrite extends ContractBindingTarget {
  readonly name: string;
  readonly stopped: boolean;
}

/**
 * Why the backfill leaves what it would write to the tenant, or null where `rows` or the app's own calls
 * already say it (app-contracts §6, guard 2: a person confirms a match, an update does not):
 *
 * - a row that ended when its install was archived is the tenant's to make work again;
 * - an install that already carries contracts gets no contract a later version added;
 * - an install no row names is one its calls go to today: its app is one the running version calls or
 *   takes its people from (`named`), and no other row of the caller has ended or names an install that
 *   is not active, since that one is the tenant's choice and may come back.
 */
export function backfillUndecided(
  toWrite: readonly ContractBindingWrite[],
  rows: readonly HeldBinding[],
  named: (app: string) => boolean,
): string | null {
  const stopped = toWrite.find((t) => t.stopped);
  if (stopped) return `binding_stopped: this app's binding to ${stopped.targetScopeId} (${stopped.app}) ended when that install was archived`;
  const carried = new Set(rows.filter((b) => b.active && !b.invalidated).flatMap((b) => b.contracts ?? []));
  const added = carried.size === 0 ? undefined : toWrite.flatMap((t) => t.contracts).find((k) => !carried.has(k));
  if (added !== undefined) return `contract_added: a later version of this app uses ${added}; a person picks the install again to admit it`;
  const away = rows.find((b) => b.invalidated || !b.active);
  for (const t of toWrite) {
    if (rows.some((b) => b.targetScopeId === t.targetScopeId)) continue;
    if (away) return `binding_away: this app is bound to ${away.targetScopeId} (${away.app ?? away.vertical}), which is not active; ${t.targetScopeId} (${t.app}) would be another install`;
    if (!named(t.app)) return `app_not_named: ${t.app} fits, but this app's running version neither calls it nor takes its people from it`;
  }
  return null;
}

/** Installs one backfill call reads at most: each may be a write and a reconcile of the install it binds. */
export const CONTRACT_BACKFILL_PAGE_MAX = 50;

/**
 * One install of the app being backfilled. `current`: its rows carry its contracts already. `would-bind`
 * (dry run) and `bound`: the rows written, `seated` saying where each target's markers stand. `undecided`:
 * nothing was written, and `reason` says what the tenant has to choose. `failed`: the directory refused a row.
 */
export interface ContractBackfillEntry {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly outcome: 'current' | 'would-bind' | 'bound' | 'undecided' | 'failed';
  readonly bindings?: readonly ContractBindingTarget[];
  readonly seated?: readonly ContractTargetSeat[];
  readonly reason?: string;
}

/** What `POST /contract-bindings/backfill` answers; `nextCursor` is null on the last page. An install that uses no contract is left out. */
export interface ContractBackfillPage {
  readonly vertical: string;
  readonly dryRun: boolean;
  readonly nextCursor: string | null;
  readonly installs: readonly ContractBackfillEntry[];
}

/** A plan's refusal in words, naming what a person needs to act on. */
export function refusalText(r: ContractBindingRefusal): string {
  switch (r.code) {
    case 'contract_not_offered':
      return `no active install in this tenant offers ${r.contract} with a shape that fits its use`;
    case 'plugin_host_is_plugin':
      return `${r.contract} is offered with a fitting shape only by installs of plugins (${r.scopeIds.join(', ')}), and a plugin's host is not a plugin`;
    case 'plugin_host_split':
      return `no one install offers every contract this plugin uses; installs of ${r.apps.join(', ')} each offer some, and a plugin has one host`;
    case 'built_for_another_scope':
      return `this app was built for scope ${r.scopeId}, which does not offer every contract it uses, and it binds to no other scope`;
  }
}

/**
 * The bindings an install makes, from its plan and the admin's choice. Refused, writing nothing:
 * - anything the plan refuses;
 * - a choice that is not a fitting candidate (a plugin's host, or a use's install), or a use the app
 *   does not declare;
 * - several fitting candidates and no choice: the admin picks, never the platform;
 *   for an optional use, the use is left unbound instead, as one that no install fits is;
 * - an APP whose uses would bind to two installs of one app. Its binding is the peer binding, one row
 *   per (caller install, app), so it can hold one install of each app; the uses must agree on it.
 *
 * An optional use nobody chose an install for is judged last, and its one fitting install is taken only
 * where that contradicts nothing: not another use's install of the same app, nor what `standing` holds (the
 * caller's rows, a gone install's too, the install its people come from). Otherwise it is left unbound, since an install is
 * never refused for an optional use, and the admin, shown no choice for one candidate, could not decline it.
 *
 * A plugin writes one binding, to its host, carrying every contract it uses.
 */
export function contractBindingTargets(
  plan: ContractBindingPlan,
  choice: ContractBindingChoice = {},
  standing: readonly StandingBinding[] = [],
): ContractBindingDecision {
  const first = plan.refusals[0];
  if (first) return { refused: { code: first.code, message: plan.refusals.map(refusalText).join('; ') } };
  const contracts = plan.uses.map((u) => u.contract);
  const install = (scopeId: string) => plan.uses.flatMap((u) => u.candidates).find((c) => c.scopeId === scopeId)!;

  if (plan.plugin) {
    if (choice.uses) return { refused: { code: 'choice_invalid', message: 'a plugin binds to one host: choose it as `host`, not per use' } };
    const offered = offeredHostsOf(plan);
    const host = choice.host ?? (offered.length === 1 ? offered[0] : undefined);
    if (host === undefined) {
      return { refused: { code: 'choice_required', message: `several installs could host this plugin (${offered.join(', ')}): choose one` } };
    }
    if (!plan.hosts.includes(host)) {
      return { refused: { code: 'choice_invalid', message: `${host} is not an install that offers every contract this plugin uses` } };
    }
    return { bind: [{ app: install(host).app, targetScopeId: host, contracts }] };
  }

  if (choice.host !== undefined) return { refused: { code: 'choice_invalid', message: 'only a plugin has a host: choose an install per use' } };
  const unknown = Object.keys(choice.uses ?? {}).filter((c) => !contracts.includes(c));
  if (unknown.length > 0) return { refused: { code: 'choice_invalid', message: `this app does not use ${unknown.sort().join(', ')}` } };
  const byApp = new Map<string, { targetScopeId: string; contracts: string[] }>();
  const unchosenOptional = (u: ContractBindingPlan['uses'][number]) => u.optional === true && choice.uses?.[u.contract] === undefined;
  for (const use of [...plan.uses.filter((u) => !unchosenOptional(u)), ...plan.uses.filter(unchosenOptional)]) {
    const fits = use.candidates.filter((c) => c.misfits.length === 0);
    const chosen = choice.uses?.[use.contract];
    const pick = chosen !== undefined ? fits.find((c) => c.scopeId === chosen) : fits.length === 1 ? fits[0] : undefined;
    if (chosen !== undefined && !pick) {
      return { refused: { code: 'choice_invalid', message: `${chosen} does not offer ${use.contract} with a shape that fits its use` } };
    }
    if (pick && unchosenOptional(use)) {
      const other = byApp.get(pick.app);
      // A row of the same app counts even once its install is gone: the route never moves a held target,
      // so it would refuse the whole call. Another app's row takes the contract only while it works.
      const contradicts =
        (other !== undefined && other.targetScopeId !== pick.scopeId) ||
        standing.some((b) =>
          b.app === pick.app ? b.targetScopeId !== pick.scopeId : !b.invalidated && b.contracts?.includes(use.contract) === true,
        );
      if (contradicts) continue;
    }
    if (!pick && use.optional) continue;
    if (!pick) {
      return {
        refused: {
          code: 'choice_required',
          message: `several installs offer ${use.contract} (${fits.map((c) => c.scopeId).join(', ')}): choose one`,
        },
      };
    }
    const held = byApp.get(pick.app);
    if (held && held.targetScopeId !== pick.scopeId) {
      return {
        refused: {
          code: 'two_installs_of_one_app',
          message:
            `${held.contracts.join(', ')} would bind to ${held.targetScopeId} and ${use.contract} to ${pick.scopeId}, both installs of ` +
            `${pick.app}; an app binds to one install of each app, so choose the same install for every contract it offers`,
        },
      };
    }
    byApp.set(pick.app, { targetScopeId: pick.scopeId, contracts: [...(held?.contracts ?? []), use.contract] });
  }
  const order = (c: string) => contracts.indexOf(c);
  return {
    bind: [...byApp]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([app, t]) => ({ app, targetScopeId: t.targetScopeId, contracts: t.contracts.sort((a, b) => order(a) - order(b)) })),
  };
}

/** What already binds the caller, as `contractBindingTargets` weighs an optional use's one candidate against it. */
export interface StandingBinding {
  /** The app of the install the row names, or of the install the people come from. */
  readonly app: string | null;
  readonly targetScopeId: string;
  readonly contracts?: readonly string[];
  /** A row whose install is gone: it holds its app's place still, but no contract. */
  readonly invalidated?: boolean;
}

/** The app a new install takes its people from (K-63), as much of it as its contract choice has to agree with. */
export interface PeopleChoice {
  /** The name the version declares as its `people.master`. */
  readonly master: string;
  /** The tenant's live installs that name reaches, each with the app it is registered as. */
  readonly installs: readonly { readonly scopeId: string; readonly app: string }[];
  /** The install the person chose to take the people from. */
  readonly chosen?: string;
}

/** An install's two choices as one: where its contracts bind, and where its people come from. */
export type InstallChoice = { readonly contracts: ContractBindingChoice; readonly peopleMaster?: string } & (
  | { readonly refused?: undefined }
  /**
   * `people_elsewhere`: the two choices name two installs of one app. `people_at_home_scope`: the contracts
   * would bind to a child scope of the app the people come from. Any other code is the plan's own.
   */
  | { readonly refused: { readonly code: string; readonly message: string } }
);

/**
 * An install holds one binding per app, and its people and its contracts may both come from the same app:
 * there the two choices are one, whichever of them the person made.
 *
 * - The install the people come from answers the contract choice left open: it is the plugin's host where it
 *   can be, and of an app's uses the one install of its app that counts.
 * - The install the contracts bind to is where the people come from, where no other was chosen. A plugin runs
 *   against its host alone, so its people come from the host whichever of the master's names that app has.
 * - Two different installs of that one app are refused, since the second write would meet the first's row.
 * - So is a plugin's host that is a child scope of that app: the app answers for its people in its home
 *   scope only (K-63, `planPeopleBinding`), and the one row would send the person question to the child.
 */
export function oneInstallChoice(
  plan: ContractBindingPlan,
  choice: ContractBindingChoice = {},
  people: PeopleChoice | null = null,
): InstallChoice {
  const { chosen } = people ?? {};
  const peopleApp = people?.installs.find((i) => i.scopeId === chosen)?.app;
  const contracts = peopleApp === undefined ? choice : withPeopleInstall(plan, choice, chosen!, peopleApp);
  // The people's row stands under the app's name and the master's, so an optional use's lone candidate
  // must not name another install of either.
  const peopleRows = peopleApp === undefined ? [] : [peopleApp, people!.master].map((app) => ({ app, targetScopeId: chosen! }));
  const decision = contractBindingTargets(plan, contracts, peopleRows);
  const answer = { contracts, ...(chosen !== undefined ? { peopleMaster: chosen } : {}) };
  if ('refused' in decision) return { ...answer, refused: decision.refused };
  if (!people) return answer;
  const peopleApps = peopleApp === undefined ? people.installs.map((i) => i.app) : [peopleApp];
  const child = decision.bind.find(
    (t) =>
      (t.app === people.master || peopleApps.includes(t.app)) &&
      plan.uses.some((u) => u.candidates.some((c) => c.child && c.scopeId === t.targetScopeId)),
  );
  if (child) return { ...answer, refused: { code: 'people_at_home_scope', message: peopleAtHomeScopeText(people.master, child.targetScopeId) } };
  if (peopleApp !== undefined) {
    // The people's binding stands under the master's name, which is also the name an app registered as
    // exactly that is bound under: those two meet in one row, as two installs of one app do.
    const other = decision.bind.find((t) => t.targetScopeId !== chosen && (t.app === peopleApp || t.app === people.master));
    if (!other) return answer;
    return {
      ...answer,
      refused: {
        code: 'people_elsewhere',
        message:
          `this app would take its people from ${chosen} and bind ${other.contracts.join(', ')} to ${other.targetScopeId}, both installs ` +
          `of ${people.master}; an app binds to one install of each app, so choose the same install for both`,
      },
    };
  }
  if (chosen !== undefined) return answer;
  // As the people step resolves the master's name: the app registered as exactly that, where one is live.
  const app = people.installs.some((i) => i.app === people.master) ? people.master : people.installs[0]?.app;
  const shared = decision.bind.find((t) => (plan.plugin || t.app === app) && people.installs.some((i) => i.scopeId === t.targetScopeId));
  return shared ? { ...answer, peopleMaster: shared.targetScopeId } : answer;
}

/** Why an app that takes its people from `master` is not bound to `childScopeId`, a child scope of it. */
export function peopleAtHomeScopeText(master: string, childScopeId: string): string {
  return (
    `this app takes its people from ${master}, which answers for them in its home scope only, and an app holds one binding to ${master}. ` +
    `Bound to ${childScopeId}, a child scope, it would let nobody in: choose the home scope`
  );
}

/** `choice`, with what it leaves open answered by `install`, the install of `app` the people come from. */
function withPeopleInstall(plan: ContractBindingPlan, choice: ContractBindingChoice, install: string, app: string): ContractBindingChoice {
  if (plan.plugin) return choice.host === undefined && plan.hosts.includes(install) ? { ...choice, host: install } : choice;
  const uses: Record<string, string> = { ...choice.uses };
  for (const use of plan.uses) {
    const fits = use.candidates.filter((c) => c.misfits.length === 0);
    // Between two apps that both offer it, the people's install says nothing: the person still chooses.
    if (uses[use.contract] === undefined && fits.some((c) => c.scopeId === install) && fits.every((c) => c.app === app)) {
      uses[use.contract] = install;
    }
  }
  return Object.keys(uses).length > 0 ? { ...choice, uses } : choice;
}
