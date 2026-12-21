import { z } from 'zod';
import { tenantId as tenantIdSchema, type Page, type PlatformActorId, type TenantId } from '@substrat-run/contracts';
import type { ScopeHost } from '@substrat-run/kernel';
import { servingNoticeEmail, type senderFor, type transportFor } from './email.js';
import { VERTICAL } from './provision.js';
import type { DashboardMemberRow } from './module.js';

/**
 * D-88's serving notice (#3186), as the control plane hands it to the dashboard's `BillingNotices`
 * entrypoint. Parsed here, at the boundary: the binding is a service call, and its caller's types
 * are not this worker's.
 */
export const servingNotice = z.object({
  payer: tenantIdSchema,
  kind: z.enum(['warn', 'stop', 'pause']),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  usedUsd: z.string().regex(/^\d+(\.\d+)?$/),
  ceilingUsd: z.string().regex(/^\d+(\.\d+)?$/),
  /** D-88's free allowance, on a pause only. */
  allowanceUsd: z.string().regex(/^\d+(\.\d+)?$/).optional(),
  heldUntil: z.string().datetime().nullable(),
})
  .refine((n) => (n.kind !== 'warn') === (n.heldUntil !== null), { message: 'a stop or a pause carries heldUntil, a warning does not' })
  .refine((n) => (n.kind === 'pause') === (n.allowanceUsd !== undefined), { message: 'a pause carries allowanceUsd, a warning or a stop does not' });
export type ServingNoticeInput = z.infer<typeof servingNotice>;

/** How many of a team's linked people are tried before its roster is given up on. */
const ROSTER_READERS_MAX = 20;
/** Roster pages read; at 100 a page, more owners than any team has. */
const ROSTER_PAGES_MAX = 10;

/**
 * The addresses of a team's active owners, off its own roster (`dashboard_members`). The roster is
 * the team's scope data and is read as one of its members, through the same operation the Team page
 * calls, so nothing here reads past the dashboard's own checks: the first linked person whose role
 * the roster knows is the reader. No address leaves the dashboard; the control plane names the team.
 */
export async function ownerAddresses(host: ScopeHost, staff: PlatformActorId, tenantId: TenantId): Promise<string[]> {
  const scopeId = (await host.admin.listScopes(staff, { tenantId, vertical: VERTICAL }))[0]?.id;
  if (!scopeId) return [];
  const principals = [...new Set((await host.admin.listIdentityLinks(staff, tenantId)).map((l) => l.principal))];
  for (const principal of principals.slice(0, ROSTER_READERS_MAX)) {
    const scope = await host.getScope(principal, tenantId, scopeId);
    const role = await scope.invoke<string | null>('dashboard/my-role', undefined).catch(() => null);
    if (!role) continue;
    const owners = new Set<string>();
    let cursor: string | undefined;
    for (let i = 0; i < ROSTER_PAGES_MAX; i++) {
      const page = await scope.invoke<Page<DashboardMemberRow>>('dashboard/list-members', { limit: 100, ...(cursor ? { cursor } : {}) });
      for (const m of page.entries) if (m.role_key === 'owner' && m.status === 'active' && m.email.includes('@')) owners.add(m.email);
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return [...owners].sort();
  }
  return [];
}

/**
 * Mail a serving notice to the payer's owners. A send that fails for one owner is logged and the
 * rest are still tried; the answer says how many were handed to the transport.
 */
export async function sendServingNotice(
  deps: { host: ScopeHost; staff: PlatformActorId; transport: ReturnType<typeof transportFor>; from: ReturnType<typeof senderFor> },
  raw: unknown,
): Promise<{ sent: number; owners: number }> {
  const notice = servingNotice.parse(raw);
  const team = await deps.host.admin.getTenant(deps.staff, notice.payer);
  const owners = await ownerAddresses(deps.host, deps.staff, notice.payer);
  let sent = 0;
  for (const to of owners) {
    try {
      const result = await deps.transport.send(servingNoticeEmail({ ...notice, to, from: deps.from, teamName: team?.name ?? 'Your team' }));
      if (result.delivered.length + result.queued.length > 0) sent += 1;
    } catch (err) {
      console.error(JSON.stringify({ event: 'serving-notice.send-failed', payer: notice.payer, kind: notice.kind, error: err instanceof Error ? err.message : String(err) }));
    }
  }
  console.log(JSON.stringify({ event: 'serving-notice.sent', payer: notice.payer, kind: notice.kind, owners: owners.length, sent }));
  return { sent, owners: owners.length };
}
