/**
 * `substrat entitlements list | grant | revoke` — a tenant's entitlement keys from the command
 * line (control-plane.md §4.3, #2778). The console is the interactive path; this is the one a
 * script or an agent session can run.
 *
 * Every rule stays the plane's: a tenant credential grants only keys a vertical it can install
 * declares, without plan fields (#977), and revoking is staff-only. A refusal is printed as the
 * plane worded it, not anticipated here.
 */
import type { EntitlementGrant, EntitlementGrantInput } from '@substrat-run/contracts';
import type { ControlPlaneError } from '@substrat-run/control-plane-client';
import { bodyOrStatus, planeFor, viaPlane } from './plane.js';
import { failureMessage } from './problem.js';

export interface EntitlementTarget {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
}

const refusing = (verb: string) => (e: ControlPlaneError) =>
  new Error(failureMessage(`entitlements ${verb} refused`, e.status, bodyOrStatus(e)));

export const listEntitlements = (t: EntitlementTarget): Promise<EntitlementGrant[]> =>
  viaPlane(() => planeFor(t.controlPlaneUrl, t.header).listEntitlements(t.tenantId), refusing('list'), t);

export const grantEntitlement = (t: EntitlementTarget, key: string, plan?: EntitlementGrantInput): Promise<EntitlementGrant[]> =>
  viaPlane(() => planeFor(t.controlPlaneUrl, t.header).grantEntitlement(t.tenantId, key, plan), refusing('grant'));

export const revokeEntitlement = (t: EntitlementTarget, key: string): Promise<EntitlementGrant[]> =>
  viaPlane(() => planeFor(t.controlPlaneUrl, t.header).revokeEntitlement(t.tenantId, key), refusing('revoke'));

/**
 * `--plan` / `--expires` / `--quota` as the grant body, or `undefined` when none is given (the
 * bare flag grant). A quota is checked here because `Number('x')` would reach the wire as
 * `null`; the plan name and the instant are the plane's to judge.
 */
export function planOf(flags: { plan?: string; expires?: string; quota?: string }): EntitlementGrantInput | undefined {
  const plan: EntitlementGrantInput = {};
  if (flags.plan !== undefined) plan.plan = flags.plan;
  if (flags.expires !== undefined) plan.expiresAt = flags.expires;
  if (flags.quota !== undefined) {
    const quota = Number(flags.quota);
    if (!flags.quota.trim() || !Number.isSafeInteger(quota) || quota <= 0) throw new Error('--quota must be a positive integer');
    plan.quota = quota;
  }
  return Object.keys(plan).length > 0 ? plan : undefined;
}

/**
 * What a grant or revoke changes, and what takes a moment longer (#3721, #4795). The tenant's list
 * moves at once, but a running install reads the keys projected into its own scope: the platform
 * reconciles each install to deliver them, and retries one it could not reach. Printed after every
 * grant and revoke, so the author is not left reading "tenant does not hold" from a scope whose
 * delivery is still on its way.
 */
export const ENTITLEMENT_CHANGE_REACH =
  "The workspace's list is changed. A running install reads the keys projected into its own scope,\n" +
  'and the platform is delivering them. Check with `substrat scope status <scopeId>`; if a key there\n' +
  'still differs after a while, run `substrat scope provision <scopeId>`.';

/**
 * The `entitlements` lines of `substrat scope status` (#3721): the keys the scope's gate reads next
 * to the workspace's, with what is granted and not yet projected (or projected and since revoked)
 * named, and the command that converges them. `projected` is the scope's own answer; `held` the
 * workspace's live keys, or `undefined` when the list could not be read.
 */
export function formatScopeEntitlements(
  projection: { enforced: boolean; projected: readonly string[] },
  held: readonly string[] | undefined,
): string[] {
  const list = (keys: readonly string[]) => (keys.length ? keys.join(', ') : '(none)');
  if (!projection.enforced) {
    return ['entitlements  not enforced in this scope (it trusts the workspace\'s list)'];
  }
  const lines = [`entitlements  ${list(projection.projected)} (projected)`];
  if (held === undefined) return lines;
  lines.push(`              ${list(held)} (workspace)`);
  const missing = held.filter((k) => !projection.projected.includes(k));
  const stale = projection.projected.filter((k) => !held.includes(k));
  if (missing.length || stale.length) {
    const parts = [
      ...(missing.length ? [`granted but not projected: ${missing.join(', ')}`] : []),
      ...(stale.length ? [`projected but no longer granted: ${stale.join(', ')}`] : []),
    ];
    lines.push(`              ⚠ ${parts.join('; ')} — run \`substrat scope provision\` to apply`);
  }
  return lines;
}

/** The aligned table the three subcommands print: key, plan, quota, expiry. */
export function formatEntitlements(rows: readonly EntitlementGrant[]): string {
  if (rows.length === 0) return '(no entitlements)';
  const width = Math.max(...rows.map((r) => r.entitlementKey.length));
  return rows
    .map((r) =>
      [
        r.entitlementKey.padEnd(width),
        (r.plan ?? '-').padEnd(10),
        String(r.quota ?? '-').padEnd(6),
        r.expiresAt ? `expires ${r.expiresAt}` : 'perpetual',
      ].join('  '),
    )
    .join('\n');
}
