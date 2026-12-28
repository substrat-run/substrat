/**
 * K-74, H (#3473): the fleet census that H's precondition reads. Every active production scope of an
 * app is judged by the same verdict the pass uses to retire its drain (`brokerRetirementVerdict` on
 * the Cloudflare host), so the census and the pass cannot disagree about a scope. H may delete the
 * drain only when the census finds nothing still owed a push: no `withoutBroker`, no
 * `withoutSweepHandOff`, nothing `unreadable`. An issuer is `exempt`, since its mail takes its own path.
 * A preview, a fork or a named environment is not counted: none of them is retired by the switch.
 *
 * Beside the counts it answers one row per tenant and app (`pairs`), the unit `DELIVERY_DRAIN_RETIRED`
 * names: what its scopes run, whether the switches name it, where it stands, what still holds it, and
 * the next step with who takes it. A row reads the switches the way the drain reads them
 * (`deliveryBrokerSwitchesOf`), so `retired` here is what the pass does for that pair.
 *
 * Read-only: it reads the directory's scope list and each running version's stored manifest once per
 * (app, serving reference, bound version), never a scope's own storage. It writes nothing. What it
 * cannot see: which driver ran an intent (the per-app readiness read counts the journal's receipts),
 * and whether a running script was uploaded after `VERTICAL_INTENT_CAPS_BROKER` named its app, since
 * the uploader binds `SUBSTRAT_INTENT_CAPS` at upload and records nothing.
 */
import type { BrokerRetirementVerdict as PassVerdict } from '@substrat-run/adapter-cloudflare';
import { isPrimaryScope } from '@substrat-run/kernel';
import type { Scope, ScopeStatus } from '@substrat-run/contracts';

/**
 * The pass's verdict, and one the census adds (K-74): `noKernelScope`, a version the platform recorded as carrying no kernel scope
 * at push. It has nothing to deliver, so it is not owed a push and not counted as delivered either: its own line.
 */
export type BrokerRetirementVerdict = PassVerdict | 'noKernelScope';

type Owed = 'withoutBroker' | 'withoutSweepHandOff' | 'unreadable';

/**
 * Where one tenant's app stands for leaving the drain.
 * - `exempt`: an issuer, whose mail takes its own path; the switch does not retire it.
 * - `noKernelScope`: every scope runs a version recorded as carrying no kernel scope (an issuer's, beside): nothing to deliver, so neither owed nor delivered.
 * - `owed`: a scope runs a version the pass would not retire, and the switch does not name the pair.
 * - `held`: the switch names the pair, but a scope runs such a version, so its retirement is withheld
 *   and the drain runs that scope's intents unheld (the pass's `heldUnproven`).
 * - `ready`: every scope's version leaves the drain; the switch does not name the pair yet.
 * - `retired`: every scope's version leaves the drain and the switch names the pair.
 */
export type PairStatus = 'exempt' | 'noKernelScope' | 'owed' | 'held' | 'ready' | 'retired';

/**
 * What still holds a pair.
 * - `push-owed`: a scope's version does not carry the platform's broker, or was not recorded as handing a
 *   sweeper's report to it. Its owner pushes a version built on the current adapter-cloudflare.
 * - `unreadable`: the app, its serving reference or the running version's manifest could not be read.
 * - `not-named`: every version leaves, and `DELIVERY_DRAIN_RETIRED` does not name the pair.
 * - `lake-backstop`: the pair's lake is not its broker's (`DELIVERY_BROKER_LAKE`), so the pass still
 *   ships its events after the hold. Only where this deployment ships a lake from the drain object.
 * - `caps-not-selected`: `VERTICAL_INTENT_CAPS_BROKER` does not name the app, so its scopes refuse at the
 *   pending-intent caps and the pass still runs a crowded scope's intents.
 */
export type PairBlocker = 'push-owed' | 'unreadable' | 'not-named' | 'lake-backstop' | 'caps-not-selected';

export interface PairReadiness {
  tenantId: string;
  app: string;
  status: PairStatus;
  /** Active production scopes, by verdict; a verdict with none is left out. */
  scopes: Partial<Record<BrokerRetirementVerdict, number>>;
  /** Each running version (serving reference and bound version) with its verdict and how many scopes run it. */
  versions: { servingRef: string | null; versionId: string | null; verdict: BrokerRetirementVerdict; scopes: number }[];
  /** `DELIVERY_DRAIN_RETIRED` names the pair. */
  drainRetiredNamed: boolean;
  /** `DELIVERY_BROKER_LAKE` names the pair. */
  lakeNamed: boolean;
  /** `VERTICAL_INTENT_CAPS_BROKER` names the app. Lifted only in a script uploaded after it did. */
  capsSelected: boolean;
  blockers: PairBlocker[];
  /** The next step, or null when nothing is left for this pair until the fleet's drain is removed. */
  next: { step: string; by: 'app owner' | 'platform staff' } | null;
}

export interface BrokerRetirementCensus {
  /** True when nothing is owed a push: H's precondition, as far as the stored manifests can say. */
  ready: boolean;
  /** Copies (previews, forks, snapshots) left out of the counts: `retired` says nothing of the model-usage and sweep-runs records the drain alone handles for them. */
  copies: number;
  /** Production installs, active or not, by verdict. */
  scopes: Record<BrokerRetirementVerdict, number>;
  /** Distinct apps behind each verdict. An app whose scopes run different versions counts under each. */
  apps: Record<BrokerRetirementVerdict, number>;
  /** The apps still owed a push, by verdict. Staff only: they name tenants' apps. */
  owedApps: Record<Owed, string[]>;
  /** How many verdicts were read (one per app, serving reference and bound version). */
  reads: number;
  /** Tenant and app pairs, by status. Counts only, so the tail line may carry them. */
  pairsByStatus: Record<PairStatus, number>;
  /** One row per tenant and app, by tenant then app. Staff only: they name tenants and their apps. */
  pairs: PairReadiness[];
}

/** What a pair's row reads beside the verdicts: the switches as the drain reads them. */
export interface CensusSwitches {
  drainRetiredFor(tenantId: string, app: string): boolean;
  lakeFor(tenantId: string, app: string): boolean;
  capsSelected(app: string): boolean;
  /** This deployment ships a scope's lake from its drain object, so a lake not the broker's has a backstop. */
  shipsLakeFromDrainObject: boolean;
}

/** Nothing named: the row an older caller, or a test of the counts alone, gets. */
const UNSWITCHED: CensusSwitches = { drainRetiredFor: () => false, lakeFor: () => false, capsSelected: () => false, shipsLakeFromDrainObject: false };

/** The statuses an install is counted in: an inactive one runs its version's path again on resume. A reaped or provisioning scope is outside. */
export const CENSUS_STATUSES: readonly ScopeStatus[] = ['active', 'suspended', 'archiving', 'archived'];

const VERDICTS: readonly BrokerRetirementVerdict[] = ['exempt', 'noKernelScope', 'unreadable', 'withoutBroker', 'withoutSweepHandOff', 'leaves'];
const OWED: readonly Owed[] = ['withoutBroker', 'withoutSweepHandOff', 'unreadable'];
const STATUSES: readonly PairStatus[] = ['exempt', 'noKernelScope', 'owed', 'held', 'ready', 'retired'];

/** The census over `scopes`, each judged by `verdictOf`; a verdict that throws is `unreadable`. */
export async function brokerRetirementCensus(
  scopes: readonly Scope[],
  verdictOf: (scope: Scope) => Promise<BrokerRetirementVerdict>,
  switches: CensusSwitches = UNSWITCHED,
): Promise<BrokerRetirementCensus> {
  const counted = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<BrokerRetirementVerdict, number>;
  const appsBy = new Map<BrokerRetirementVerdict, Set<string>>(VERDICTS.map((v) => [v, new Set<string>()]));
  // The verdict reads only the app, the serving reference and the bound version, so scopes sharing
  // those share it.
  const memo = new Map<string, BrokerRetirementVerdict>();
  let copies = 0;
  const byPair = new Map<string, { tenantId: string; app: string; versions: Map<string, PairReadiness['versions'][number]> }>();
  for (const scope of scopes) {
    // The drain's own test of a copy (`isPrimaryScope`) leaves a preview, a fork or a snapshot out: nothing it queues has an
    // outward effect, but its model-usage and sweep-runs records are handled only by the drain, so `retired` here says
    // nothing of them (`copies` counts them beside it). An inactive install (suspended, archived) is NOT a copy: it is
    // counted by its version, since on resume it runs the path that version has. A scope naming no app is in no pair.
    if (scope.vertical === null || !CENSUS_STATUSES.includes(scope.status)) continue;
    if (!isPrimaryScope(scope)) {
      copies++;
      continue;
    }
    const key = [scope.vertical, scope.servingRef ?? '', scope.verticalVersionId ?? ''].join('\u0000');
    let verdict = memo.get(key);
    if (verdict === undefined) {
      verdict = await verdictOf(scope).catch((): BrokerRetirementVerdict => 'unreadable');
      memo.set(key, verdict);
    }
    counted[verdict]++;
    appsBy.get(verdict)!.add(scope.vertical);
    const pairKey = `${scope.tenantId}:${scope.vertical}`;
    let pair = byPair.get(pairKey);
    if (!pair) byPair.set(pairKey, (pair = { tenantId: scope.tenantId, app: scope.vertical, versions: new Map() }));
    const version = pair.versions.get(key);
    if (version) version.scopes++;
    else pair.versions.set(key, { servingRef: scope.servingRef ?? null, versionId: scope.verticalVersionId ?? null, verdict, scopes: 1 });
  }
  const apps = Object.fromEntries(VERDICTS.map((v) => [v, appsBy.get(v)!.size])) as Record<BrokerRetirementVerdict, number>;
  const owedApps = Object.fromEntries(OWED.map((v) => [v, [...appsBy.get(v)!].sort()])) as Record<Owed, string[]>;
  const pairs = [...byPair.values()]
    .map((p) => pairReadiness(p.tenantId, p.app, [...p.versions.values()], switches))
    .sort((a, b) => (a.tenantId === b.tenantId ? (a.app < b.app ? -1 : a.app > b.app ? 1 : 0) : a.tenantId < b.tenantId ? -1 : 1));
  const pairsByStatus = Object.fromEntries(STATUSES.map((s) => [s, pairs.filter((p) => p.status === s).length])) as Record<PairStatus, number>;
  return { ready: OWED.every((v) => counted[v] === 0), copies, scopes: counted, apps, owedApps, reads: memo.size, pairsByStatus, pairs };
}

/** One pair's row, from the versions its scopes run and the switches. */
export function pairReadiness(
  tenantId: string,
  app: string,
  versions: PairReadiness['versions'],
  switches: CensusSwitches,
): PairReadiness {
  const scopes: PairReadiness['scopes'] = {};
  for (const v of versions) scopes[v.verdict] = (scopes[v.verdict] ?? 0) + v.scopes;
  const drainRetiredNamed = switches.drainRetiredFor(tenantId, app);
  const lakeNamed = switches.lakeFor(tenantId, app);
  const capsSelected = switches.capsSelected(app);
  const row = { tenantId, app, scopes, versions, drainRetiredNamed, lakeNamed, capsSelected };
  // An issuer's verdict is its app's, so every scope of the pair is exempt or none is.
  if (versions.every((v) => v.verdict === 'exempt')) return { ...row, status: 'exempt', blockers: [], next: null };
  // Versions with no kernel scope (and an issuer's) have nothing to deliver: not owed, not delivered, a line of their own.
  // The pass is unchanged: it still reads such a version as `withoutBroker`, so it holds the pair (`heldUnproven`) for as long as the
  // pass exists. Safe, but the census says "not owed" and the pass says "held", so the row says both.
  // Whether the exemption is WRONG (an upload that did carry a scope the platform could not see) is not read here: a kernel scope
  // leaves a plane-side trace (its wake's kick, the tenant due index), but none that is both always written and readable without a
  // call per tenant or install (the due index is noted only for apps `INTENT_DRAIN_NET` names), and the census makes no such calls.
  // The per-app readiness read answers it from the install's own journal, and the evidence tool blocks on that answer.
  if (versions.every((v) => v.verdict === 'exempt' || v.verdict === 'noKernelScope')) {
    const next: PairReadiness['next'] = versions.some((v) => v.verdict === 'noKernelScope') ? PASS_HOLDS_NOTE(app) : null;
    return { ...row, status: 'noKernelScope', blockers: [], next };
  }

  const blockers: PairBlocker[] = [];
  const pushOwed = versions.some((v) => v.verdict === 'withoutBroker' || v.verdict === 'withoutSweepHandOff');
  const unreadable = versions.some((v) => v.verdict === 'unreadable');
  if (pushOwed) blockers.push('push-owed');
  if (unreadable) blockers.push('unreadable');
  const leaves = !pushOwed && !unreadable;
  if (leaves && !drainRetiredNamed) blockers.push('not-named');
  if (switches.shipsLakeFromDrainObject && !lakeNamed) blockers.push('lake-backstop');
  if (!capsSelected) blockers.push('caps-not-selected');

  const status: PairStatus = !leaves ? (drainRetiredNamed ? 'held' : 'owed') : drainRetiredNamed ? 'retired' : 'ready';
  const pair = `${tenantId}:${app}`;
  // One step at a time, in the order the retirement needs them: the version first, then the switches.
  const next: PairReadiness['next'] = pushOwed
    ? { step: `push a version of ${app} built on the current @substrat-run/adapter-cloudflare, and promote it to every install`, by: 'app owner' }
    : unreadable
      ? { step: `read why ${app}'s serving reference or running version cannot be placed (the registry row, its serving pointer, the version's stored manifest)`, by: 'platform staff' }
      : !drainRetiredNamed
        ? { step: `read GET /api/delivery-broker/retirement-readiness for ${pair}, then add ${pair} to DELIVERY_DRAIN_RETIRED`, by: 'platform staff' }
        : blockers.includes('lake-backstop')
          ? { step: `add ${pair} to DELIVERY_BROKER_LAKE, so the lake's backstop retires with the drain`, by: 'platform staff' }
          : blockers.includes('caps-not-selected')
            ? { step: `add ${app} to VERTICAL_INTENT_CAPS_BROKER, and upload its running version again`, by: 'platform staff' }
            : null;
  // A pair beside a version with no kernel scope is held by the pass too, whatever its other versions say.
  return { ...row, status, blockers, next: next ?? (versions.some((v) => v.verdict === 'noKernelScope') ? PASS_HOLDS_NOTE(app) : null) };
}

const PASS_HOLDS_NOTE = (app: string): { step: string; by: 'platform staff' } => ({
  step: `nothing to push for ${app}'s version with no kernel scope. The scheduled pass still reads it as without a broker and holds the pair until the pass is removed`,
  by: 'platform staff',
});
