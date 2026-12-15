/**
 * `set-payment-standing` (D-88, #3186): the platform's billing app says whether a team has a card on
 * file, and the control plane grants or revokes that team's `payment-method` entitlement, through the
 * audited `grantEntitlement` / `revokeEntitlement`, so each change is an admin-log row. The change gate
 * (`billingGate` in api.ts) and the serving ceiling read the key, and a card grant ends a serving hold.
 *
 * This is the narrow bridge #3186 asked for. `set-entitlements` reaches only tenants a manager
 * provisioned, and dashboard teams are provisioned by nobody; rather than make every team a managed
 * tenant, one request kind for one key, admitted from one app:
 *
 * - the vertical the plane names as its billing app (`billingApp`, a registry slug), and
 * - only from an install in that vertical's own owner tenant, so a listed copy installed by any other
 *   tenant is refused like every other app.
 *
 * A preview of the billing app raises nothing: the drain settles a non-install's intents inert.
 * Absent `billingApp`, the kind is not registered at all, which is the switch.
 */
import {
  PAYMENT_METHOD_ENTITLEMENT,
  SET_PAYMENT_STANDING_KIND,
  setPaymentStandingPayload,
  tenantId as tenantIdSchema,
  type PlatformActorId,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';
import { deliveryPathOf, type PlatformRequestHandler } from './platform-drain.js';
import { releaseServingHoldOnCard } from './serving-ceiling.js';

export interface PaymentStandingDeps {
  admin: HostAdmin;
  actor: PlatformActorId;
  /** The registry slug of the platform's billing app: the one vertical admitted. */
  billingApp: string;
}

export function setPaymentStandingHandler(deps: PaymentStandingDeps): PlatformRequestHandler {
  return async (ctx, request) => {
    const { admin, actor } = deps;
    const app = (await admin.listVerticals(actor)).find((v) => v.slug === deps.billingApp);
    if (ctx.vertical !== deps.billingApp || !app || app.ownerTenant !== ctx.tenantId) {
      return {
        status: 'failed',
        error: `app '${ctx.vertical}' may not set a team's payment standing: only the platform's billing app, in its own tenant, does`,
        failure: { origin: 'platform', code: 'forbidden', permission: null },
      };
    }
    const parsed = setPaymentStandingPayload.safeParse(request.payload);
    if (!parsed.success) {
      return { status: 'failed', error: `not a payment standing: ${parsed.error.issues[0]?.message ?? 'invalid payload'}` };
    }
    const tenantId = tenantIdSchema.parse(parsed.data.tenantId);
    // The app asks only when its newest read of a team differs from what it last asked, so a later
    // standing replaces an earlier one. Retried after it, the earlier would undo it: while an earlier
    // standing for this team is still open in the scope, this one waits, counting no attempt. The
    // earlier settles (applied, or given up at the ceiling) and the next drain applies this one.
    const earlier = ctx.unsettledBefore?.some(
      (r) => r.kind === SET_PAYMENT_STANDING_KIND && setPaymentStandingPayload.safeParse(r.payload).data?.tenantId === tenantId,
    );
    if (earlier) return { status: 'deferred' };
    if (!(await admin.getTenant(actor, tenantId))) {
      return { status: 'failed', error: `unknown team ${tenantId}` };
    }
    // Both are idempotent: Stripe repeats and reorders its hints, and the app re-reads before asking.
    // A card is standing until the app says otherwise, so the grant clears any expiry an earlier
    // grant carried: `{}` would leave it, and the team would lapse on a date nobody chose.
    if (parsed.data.hasCard) {
      await admin.grantEntitlement(actor, tenantId, PAYMENT_METHOD_ENTITLEMENT, { expiresAt: null });
      // D-88's serving ceiling: a card ends the team's hold at once, as a staff grant does.
      await releaseServingHoldOnCard(admin, actor, tenantId);
    } else {
      await admin.revokeEntitlement(actor, tenantId, PAYMENT_METHOD_ENTITLEMENT);
    }
    return { status: 'done', result: { tenantId, hasCard: parsed.data.hasCard, ...deliveryPathOf(ctx) } };
  };
}
