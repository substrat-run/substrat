/**
 * K-74, H (#3473): the fleet census that H's precondition reads. Every active production scope of an
 * app is judged by the same verdict the pass uses to retire its drain (`brokerRetirementVerdict` on
 * the Cloudflare host), so the census and the pass cannot disagree about a scope. H may delete the
 * drain only when the census finds nothing still owed a push: no `withoutBroker`, no
 * `withoutSweepHandOff`, nothing `unreadable`. An issuer is `exempt`, since its mail takes its own path.
 * A preview, a fork or a named environment is not counted: none of them is retired by the switch.
 *
 * Read-only: it reads the directory's scope list and each running version's stored manifest once per
 * (app, serving reference, bound version), never a scope's own storage. It writes nothing.
 */
import type { BrokerRetirementVerdict } from '@substrat-run/adapter-cloudflare';
import { isPrimaryScope } from '@substrat-run/kernel';
import type { Scope } from '@substrat-run/contracts';

type Owed = 'withoutBroker' | 'withoutSweepHandOff' | 'unreadable';

export interface BrokerRetirementCensus {
  /** True when nothing is owed a push: H's precondition, as far as the stored manifests can say. */
  ready: boolean;
  /** Active production scopes, by verdict. */
  scopes: Record<BrokerRetirementVerdict, number>;
  /** Distinct apps behind each verdict. An app whose scopes run different versions counts under each. */
  apps: Record<BrokerRetirementVerdict, number>;
  /** The apps still owed a push, by verdict. Staff only: they name tenants' apps. */
  owedApps: Record<Owed, string[]>;
  /** How many verdicts were read (one per app, serving reference and bound version). */
  reads: number;
}

const VERDICTS: readonly BrokerRetirementVerdict[] = ['exempt', 'unreadable', 'withoutBroker', 'withoutSweepHandOff', 'leaves'];
const OWED: readonly Owed[] = ['withoutBroker', 'withoutSweepHandOff', 'unreadable'];

/** The census over `scopes`, each judged by `verdictOf`; a verdict that throws is `unreadable`. */
export async function brokerRetirementCensus(
  scopes: readonly Scope[],
  verdictOf: (scope: Scope) => Promise<BrokerRetirementVerdict>,
): Promise<BrokerRetirementCensus> {
  const counted = Object.fromEntries(VERDICTS.map((v) => [v, 0])) as Record<BrokerRetirementVerdict, number>;
  const appsBy = new Map<BrokerRetirementVerdict, Set<string>>(VERDICTS.map((v) => [v, new Set<string>()]));
  // The verdict reads only the app, the serving reference and the bound version, so scopes sharing
  // those share it.
  const memo = new Map<string, BrokerRetirementVerdict>();
  for (const scope of scopes) {
    if (scope.status !== 'active' || scope.vertical === null || !isPrimaryScope(scope)) continue;
    const key = [scope.vertical, scope.servingRef ?? '', scope.verticalVersionId ?? ''].join('\u0000');
    let verdict = memo.get(key);
    if (verdict === undefined) {
      verdict = await verdictOf(scope).catch((): BrokerRetirementVerdict => 'unreadable');
      memo.set(key, verdict);
    }
    counted[verdict]++;
    appsBy.get(verdict)!.add(scope.vertical);
  }
  const apps = Object.fromEntries(VERDICTS.map((v) => [v, appsBy.get(v)!.size])) as Record<BrokerRetirementVerdict, number>;
  const owedApps = Object.fromEntries(OWED.map((v) => [v, [...appsBy.get(v)!].sort()])) as Record<Owed, string[]>;
  return { ready: OWED.every((v) => counted[v] === 0), scopes: counted, apps, owedApps, reads: memo.size };
}
