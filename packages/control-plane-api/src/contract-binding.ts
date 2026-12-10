/**
 * Which live install each contract an app USES would bind to, and what an install would be refused
 * for (app-contracts.md §4–§6, D-84, D-89; build step 3). Read only: this refuses nothing and records
 * nothing yet. The install preflight carries the plan (`offeringInstallsOf` gathers its installs), so a dashboard or a person sees it before an
 * install, and the binding that records it builds on the same plan.
 *
 * A use names a contract, never an app. Its candidates are every live install in the tenant whose
 * running version OFFERS that contract (guard 1: only a declared offer can match), and a candidate
 * fits when the offer's shape fits the use's, by the one comparison push and install share
 * (`contractOperationFits`, `contractEventFits`).
 *
 * - **An app** binds each use on its own: a use no live install fits is refused, naming the contract.
 *   An app may use a plugin's offer (§4: a host calls its plugin).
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
 */
import {
  contractEventFits,
  contractOperationFits,
  type ContractMisfit,
  type EmittedAppContracts,
  type EmittedContractMembers,
  type EmittedContractOffer,
} from '@substrat-run/contracts';

/** A live install of the tenant, as far as contracts go: what its running version offers. */
export interface OfferingInstall {
  readonly scopeId: string;
  readonly app: string;
  readonly plugin: boolean;
  readonly offers: Readonly<Record<string, EmittedContractOffer>>;
}

/** An install that offers a used contract, and where its offer does not fit the use (empty: it fits). */
export interface UseCandidate {
  readonly scopeId: string;
  readonly app: string;
  readonly plugin: boolean;
  readonly misfits: readonly ContractMisfit[];
}

export interface PlannedUse {
  readonly contract: string;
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

/**
 * Where `offer` does not fit `use`, member by member: a member the use names and the offer lacks,
 * then each misfit of the shapes, with the member's name in front of its path.
 */
export function useMisfits(use: EmittedContractMembers, offer: EmittedContractOffer): ContractMisfit[] {
  const out: ContractMisfit[] = [];
  const under = (member: string, misfits: readonly ContractMisfit[]) =>
    misfits.map((m) => ({ path: `${member}.${m.path}`, reason: m.reason }));
  for (const [member, shape] of Object.entries(use.operations ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const offered = offer.operations?.[member];
    if (!offered) out.push({ path: member, reason: `the offer serves no operation '${member}'` });
    else out.push(...under(member, judged(() => contractOperationFits(shape, offered))));
  }
  for (const [member, shape] of Object.entries(use.events ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const offered = offer.events?.[member];
    if (!offered) out.push({ path: member, reason: `the offer emits no event '${member}'` });
    else out.push(...under(member, judged(() => contractEventFits(shape, offered))));
  }
  return out;
}

/** A schema outside the subset is a misfit, not a crash: a push refuses one, so only an old row has it. */
function judged(compare: () => ContractMisfit[]): ContractMisfit[] {
  try {
    return compare();
  } catch (e) {
    return [{ path: '', reason: e instanceof Error ? e.message : String(e) }];
  }
}

/**
 * The plan for an install of an app declaring `declared`, among the tenant's live `installs`.
 * `builtForScope` is the app's own record (D-94), null for an app built for no one scope. It is
 * required, so a caller cannot plan such an app's install into another scope by leaving it out.
 */
export function contractBindingPlan(
  declared: EmittedAppContracts,
  installs: readonly OfferingInstall[],
  builtForScope: string | null,
): ContractBindingPlan {
  if (builtForScope === null) return planAmong(declared, installs);
  const own = planAmong(declared, installs.filter((i) => i.scopeId === builtForScope));
  if (own.refusals.length === 0 || planAmong(declared, installs).refusals.length > 0) return own;
  return { ...own, refusals: [{ code: 'built_for_another_scope', scopeId: builtForScope }] };
}

function planAmong(declared: EmittedAppContracts, installs: readonly OfferingInstall[]): ContractBindingPlan {
  const plugin = declared.plugin === true;
  const sorted = [...installs].sort((a, b) => a.scopeId.localeCompare(b.scopeId));
  const uses: PlannedUse[] = Object.keys(declared.uses ?? {})
    .sort()
    .map((contract) => {
      const use = declared.uses![contract]!;
      const candidates = sorted
        .filter((i) => i.offers[contract])
        .map((i) => ({ scopeId: i.scopeId, app: i.app, plugin: i.plugin, misfits: useMisfits(use, i.offers[contract]!) }));
      return { contract, candidates };
    });
  const fitting = (u: PlannedUse) => u.candidates.filter((c) => c.misfits.length === 0);

  const refusals: ContractBindingRefusal[] = uses
    .filter((u) => fitting(u).length === 0)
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
