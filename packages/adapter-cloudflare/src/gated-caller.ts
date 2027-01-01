import type { EgressPolicyAnswer } from '@substrat-run/contracts';
import { egressPolicyIn, isPrimaryScopeRow, samePeerVertical } from '@substrat-run/kernel';

/**
 * The directory's answer to "is this the caller a platform exit named on a call through the egress gate,
 * and what kind of scope is it" (D-91, broker RFC §6.4 and §8.1). The fence asks it for a release whose
 * upload marked it as running the platform's host (`isolated`, with a trusted host digest), where the
 * caller on the call (`x-substrat-egress-caller`) was written by platform code alone. Even then the
 * fence takes only WHICH scope from the call: whether it belongs to that tenant and app, whether it is
 * active, and whether it is the install are this answer's, read from the directory, never from the call.
 *
 * The kind follows dispatch exactly: `primary` is the kernel's one rule over the scope's row
 * (`isPrimaryScopeRow`), the same the router's hostname dispatch sets on `OUTBOUND_POLICY`. So a preview,
 * a fork, a snapshot and a named environment's scope are `primary: false`, and the fence answers their
 * third-party calls as a copy's (#2005). An environment given connections of its own reaches them through
 * credential injection, whose resolver applies `connectionReachIn` to the scope it is asked for, as it
 * does for a dispatch.
 *
 * It carries the tenant's own egress policy for the app too (D-91's answer 4), off the tenant's row this
 * read joins anyway, so the gate's `tenantPolicy` port costs no request and no row of its own. Under the
 * app's registered name, the scope's `vertical`, which is the name the policy is written under.
 *
 * A read, and never published: the routing read model holds no such answer.
 */

/** `unknown`: no such scope, or not that tenant's, or not that app's. `inactive`: the scope or its tenant is not active. */
export type GatedCallerState = 'ok' | 'unknown' | 'inactive';

export interface GatedCallerAnswer {
  readonly state: GatedCallerState;
  /** The scope is the install. False whenever `state` is not `ok`. */
  readonly primary: boolean;
  /** The tenant's own policy for the app, null for none; `'unreadable'` for what is no policy. Only on `ok`. */
  readonly egressPolicy?: EgressPolicyAnswer;
}

/** Who the exit named, and the app the gate binding's props name. */
export interface GatedCallerAsk {
  readonly tenantId: string;
  readonly scopeId: string;
  readonly app: string;
}

/** The scope's row as the directory holds it, with its tenant's status and slug. */
export interface GatedCallerRow {
  tenant_id: string;
  vertical: string | null;
  status: string;
  kind: string | null;
  forked_from: string | null;
  tenant_status: string | null;
  tenant_slug: string | null;
  egress_policies: string | null;
}

/** The rule over one row: the whole answer, so a test can hold it without a directory. */
export function gatedCallerAnswer(row: GatedCallerRow | undefined, ask: GatedCallerAsk): GatedCallerAnswer {
  if (!row || row.tenant_id !== ask.tenantId || !samePeerVertical(row.vertical, ask.app, row.tenant_slug)) {
    return { state: 'unknown', primary: false };
  }
  if (row.status !== 'active' || row.tenant_status !== 'active') return { state: 'inactive', primary: false };
  return { state: 'ok', primary: isPrimaryScopeRow(row), egressPolicy: egressPolicyIn(row.egress_policies, row.vertical!) };
}

/** Read the scope's row from the directory's storage and answer. */
export function readGatedCaller(sql: SqlStorage, ask: GatedCallerAsk): GatedCallerAnswer {
  const row = sql
    .exec(
      `SELECT s.tenant_id, s.vertical, s.status, s.kind, s.forked_from, t.status AS tenant_status, t.slug AS tenant_slug,
              t.egress_policies
         FROM scopes s
         LEFT JOIN tenants t ON t.tenant_id = s.tenant_id
        WHERE s.scope_id = ?`,
      ask.scopeId,
    )
    .toArray()[0] as GatedCallerRow | undefined;
  return gatedCallerAnswer(row, ask);
}
