/**
 * The billing app's operations — the business logic, and nothing else.
 *
 * Everything structural is derived from `spec/model.ts`: the migrations, the manifest, the route
 * table and the paged read `billing/list-cards`, whose handler the kernel writes. What is left is
 * the one decision only this app makes: which card landing is the team's standing, and when the
 * control plane has to hear about it.
 */
import { SET_PAYMENT_STANDING_KIND, setPaymentStandingPayload, substratError, type EntityRow } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type OperationContext } from '@substrat-run/kernel';
import { billingEntities, billingOperations } from '../spec/model.js';
import { BILLING_PERM, billingManifest } from './manifest.js';
import { billingMigrations } from './migrations.generated.js';

type TeamCardRow = EntityRow<typeof billingEntities, 'team_card'>;

const COLUMNS =
  'id, holder, connection_id, customer_id, has_card, brand, last4, exp_month, exp_year, live, observed_at, reported_at';

function cardOf(ctx: OperationContext, holder: string): TeamCardRow | undefined {
  return ctx.sql.query<TeamCardRow>(`SELECT ${COLUMNS} FROM billing_team_cards WHERE holder = ?`, [holder])[0];
}

const bound = operationsFor(billingOperations)({
  /**
   * The connector lands the whole standing, read from the provider when it lands, and may deliver
   * it more than once and out of order. So a landing read no later than the stored one is a repeat
   * or a late arrival, and changes nothing: the newer read stands.
   *
   * The control plane hears only of a change: the team's first landing, or `has_card` moving. A new
   * card replacing an old one moves the brand and the digits and leaves the standing as it was. The
   * request rides this transaction, so a row is never written without the report it owes, and the
   * plane's grant and revoke are idempotent, so a report that settles twice does no harm.
   */
  'billing/land-card': async (ctx, input) => {
    assertAllowed(await ctx.check(BILLING_PERM.landCard));
    const stored = cardOf(ctx, input.holder);
    if (stored && input.observedAt <= stored.observed_at) return { ...stored, landed: false, reported: false };

    const hasCard = input.hasCard ? 1 : 0;
    const report = !stored || stored.has_card !== hasCard;
    const reportedAt = report || !stored ? ctx.now() : stored.reported_at;
    const card = input.card;
    const values = [
      input.connectionId,
      input.customerId,
      hasCard,
      card?.brand ?? null,
      card?.last4 ?? null,
      card?.expMonth ?? null,
      card?.expYear ?? null,
      input.live ? 1 : 0,
      input.observedAt,
      reportedAt,
    ];
    if (stored) {
      ctx.sql.exec(
        `UPDATE billing_team_cards SET connection_id = ?, customer_id = ?, has_card = ?, brand = ?, last4 = ?,
           exp_month = ?, exp_year = ?, live = ?, observed_at = ?, reported_at = ? WHERE id = ?`,
        [...values, stored.id],
      );
    } else {
      ctx.sql.exec(
        `INSERT INTO billing_team_cards (id, holder, connection_id, customer_id, has_card, brand, last4, exp_month,
           exp_year, live, observed_at, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ulid(), input.holder, ...values],
      );
    }
    if (report) {
      // The holder is the team's tenant id, as the platform named it when it opened the card setup.
      // The plane parses it again and refuses an unknown team; that settles the intent failed, where
      // staff see it, rather than failing the landing, which the provider would deliver again for days.
      // Standings are raised in the order they were observed, and the plane applies them in that
      // order: a newer one waits while an older one for the same team is still being retried.
      ctx.requestPlatform({
        kind: SET_PAYMENT_STANDING_KIND,
        payload: setPaymentStandingPayload.parse({ tenantId: input.holder, hasCard: input.hasCard }),
      });
    }

    const row = cardOf(ctx, input.holder);
    if (!row) throw substratError('internal', `the card row for ${input.holder} was written and cannot be read back`);
    ctx.emit({
      type: 'billing.card-changed',
      schemaVersion: 1,
      entity: { entityType: 'team_card', entityId: row.id },
      piiClass: 'none',
      payload: {
        id: row.id,
        holder: row.holder,
        connection_id: row.connection_id,
        has_card: row.has_card,
        live: row.live,
        observed_at: row.observed_at,
        reported_at: row.reported_at,
      },
    });
    return { ...row, landed: true, reported: report };
  },
});

export const billingModule: ModuleRegistration = {
  manifest: billingManifest,
  migrations: billingMigrations,
  // The handler above is bound to the declaration, and the host parses every invocation against it
  // (#953, #1835).
  ...bound,
};
