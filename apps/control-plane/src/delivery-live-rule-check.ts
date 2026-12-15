/**
 * K-74: what deleting `DELIVERY_BROKER_LIVE` changes, for a value of it. Before the deletion a
 * production scope was live where that setting named it; after, where its running version is recorded as
 * handing everything to the broker (the verdict `leaves`), or, for the issuer whose mail the broker
 * carries, where the control plane routes that mail to its broker. Staff run this with the deployed value
 * before the setting is deleted: a pair that stops being live and is not a drain-only straggler is kept
 * live another way first.
 *
 * The old rule, as the control plane applied it with the additional-tenant setting unset (it was never
 * set in production): a tenant or exact `<tenant>:<app>` pair named in the value was live unjudged; under
 * `all`, any other install was live only on `leaves`; the issuer only by its exact pair, and only with
 * its mail routed to its broker.
 *
 * Read-only: the directory's scope list and one stored manifest per (app, serving reference, bound
 * version), the reads the census makes. Never a scope's own storage, and it writes nothing.
 */
import type { BrokerRetirementVerdict } from '@substrat-run/adapter-cloudflare';
import { isPrimaryScope } from '@substrat-run/kernel';
import type { Scope } from '@substrat-run/contracts';
import { parseAppSwitch } from './delivery-broker-switch.js';

/** One (tenant, app, verdict) whose live answer the rule changes. Staff only: it names a tenant and its app. */
export interface LiveRuleChange {
  tenantId: string;
  app: string;
  /** The verdict its running version earns, or `issuer` for the issuer whose mail the broker may carry. */
  verdict: BrokerRetirementVerdict | 'issuer';
  scopes: number;
}

export interface LiveRuleCheck {
  /** Active production scopes judged. */
  scopes: number;
  /** Of those, live under the value given, and live under the rule that replaces it. */
  wasLive: number;
  isLive: number;
  /** Live under the value, not under the rule: each a pair to keep live another way, or a drain-only straggler. */
  stops: LiveRuleChange[];
  /** Live under the rule, not under the value. */
  starts: LiveRuleChange[];
  /** How many verdicts were read (one per app, serving reference and bound version). */
  reads: number;
}

export interface LiveRuleJudge {
  verdictOf(scope: Scope): Promise<BrokerRetirementVerdict>;
  /** Whether `app` is the issuer whose mail the broker may carry. */
  isIssuer(app: string): boolean;
  /** The issuer app whose mail the control plane routes to its broker, if any. */
  routedIssuer: string | undefined;
}

/**
 * The check for `live`, the value `DELIVERY_BROKER_LIVE` holds. Throws, naming the setting, on a value
 * the control plane would have refused (and so read as off).
 */
export async function liveRuleCheck(live: string, scopes: readonly Scope[], judge: LiveRuleJudge): Promise<LiveRuleCheck> {
  const named = parseAppSwitch('DELIVERY_BROKER_LIVE', live);
  const everyTenant = named.tenants.all;
  const pairNamed = (tenantId: string, app: string) => named.apps.has(`${tenantId}:${app}`);
  const tenantNamed = (tenantId: string) => !named.tenants.all && named.tenants.tenants.has(tenantId);

  const memo = new Map<string, BrokerRetirementVerdict>();
  const stops = new Map<string, LiveRuleChange>();
  const starts = new Map<string, LiveRuleChange>();
  let judged = 0;
  let wasLive = 0;
  let isLive = 0;
  for (const scope of scopes) {
    if (scope.status !== 'active' || scope.vertical === null || !isPrimaryScope(scope)) continue;
    const app = scope.vertical;
    judged++;
    let verdict: LiveRuleChange['verdict'];
    let before: boolean;
    let after: boolean;
    if (judge.isIssuer(app)) {
      verdict = 'issuer';
      const routed = judge.routedIssuer === app;
      before = routed && pairNamed(scope.tenantId, app);
      after = routed;
    } else {
      const key = [app, scope.servingRef ?? '', scope.verticalVersionId ?? ''].join('\u0000');
      let read = memo.get(key);
      if (read === undefined) {
        read = await judge.verdictOf(scope).catch((): BrokerRetirementVerdict => 'unreadable');
        memo.set(key, read);
      }
      verdict = read;
      const unjudged = pairNamed(scope.tenantId, app) || tenantNamed(scope.tenantId);
      before = unjudged || (everyTenant && read === 'leaves');
      after = read === 'leaves';
    }
    if (before) wasLive++;
    if (after) isLive++;
    if (before === after) continue;
    const into = before ? stops : starts;
    const k = [scope.tenantId, app, verdict].join('\u0000');
    const change = into.get(k);
    if (change) change.scopes++;
    else into.set(k, { tenantId: scope.tenantId, app, verdict, scopes: 1 });
  }
  const sorted = (m: Map<string, LiveRuleChange>) =>
    [...m.values()].sort((x, y) => x.app.localeCompare(y.app) || x.tenantId.localeCompare(y.tenantId) || x.verdict.localeCompare(y.verdict));
  return { scopes: judged, wasLive, isLive, stops: sorted(stops), starts: sorted(starts), reads: memo.size };
}
