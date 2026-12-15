/**
 * The billing app's model — what exists, declared once (D-88, #3186).
 *
 * The concept is approved (`spec/concept.md`). This app keeps one record per team: whether the
 * team has a card saved at the payment provider, and the brand, last four digits and expiry a
 * person recognises it by. The card itself never leaves the provider's pages.
 *
 * It composes **no engine**. Its one rule, that a late delivery cannot undo a newer read, is the
 * handler's, and the standing it reports is the control plane's to act on.
 */
import { defineEntities, defineOperations, emitModel, paymentCardChange, z } from '@substrat-run/contracts';

export const billingEntities = defineEntities({
  /**
   * One team's card on file, as the payment connector last read it.
   *
   * `holder` is the team's tenant id, the name the platform gave the card setup it opened, and
   * there is one row per team. `has_card`, `live` are numbers because SQLite has no boolean. The
   * card fields are null when the team has no card. `observed_at` is when the connector read the
   * standing from the provider, and orders deliveries; `reported_at` is when the app last told the
   * control plane the team's standing changed.
   */
  team_card: {
    table: 'billing_team_cards',
    fields: z.object({
      id: z.string(),
      holder: z.string(),
      connection_id: z.string(),
      customer_id: z.string(),
      has_card: z.number(),
      brand: z.string().nullable(),
      last4: z.string().nullable(),
      exp_month: z.number().nullable(),
      exp_year: z.number().nullable(),
      live: z.number(),
      observed_at: z.string(),
      reported_at: z.string(),
    }),
    key: ['holder'],
  },
});

/**
 * Two keys.
 *
 * - `billing:land-card` is held by the payment connection alone, granted through the manifest's
 *   landing. No role carries it. It is not reserved to a system principal, because a reserved key
 *   cannot be granted to a connection.
 * - `billing:read` is the platform team's staff, through the `owner` role: a support read of
 *   every team's row.
 */
export const BILLING_PERMISSIONS = ['billing:land-card', 'billing:read'] as const;

/**
 * What a landing answers: the team's row as it stands after it, whether this delivery was written,
 * and whether the team's standing was reported to the control plane.
 */
export const landCardOutput = billingEntities.team_card.fields.extend({
  landed: z.boolean(),
  reported: z.boolean(),
});

export const billingOperations = defineOperations(billingEntities, BILLING_PERMISSIONS)({
  /**
   * A team's card standing, landed by the payment connection.
   *
   * Written only when the delivery was read later than the stored one, so a late webhook cannot
   * undo a newer read. On the team's first landing, and whenever `has_card` changes, the team's
   * standing is reported to the control plane (`set-payment-standing`), in this transaction.
   *
   * No `http`: the connection reaches it through its binding, and no route here answers it.
   */
  'billing/land-card': {
    summary: "Land a team's card standing from the payment connection",
    permission: 'billing:land-card',
    input: paymentCardChange,
    output: landCardOutput,
    emits: {
      entity: 'team_card',
      entityIdFrom: 'id',
      type: 'billing.card-changed',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'holder', 'connection_id', 'has_card', 'live', 'observed_at', 'reported_at'],
    },
  },

  /** Every team's card row, for support. Kernel-composed: the check, the keyset walk and its index. */
  'billing/list-cards': {
    summary: "Every team's card on file",
    derive: 'list',
    permission: 'billing:read',
    input: z.object({ has_card: z.number().int().min(0).max(1).optional() }),
    output: billingEntities.team_card.fields,
    paged: { over: { entity: 'team_card', sortable: ['id', 'observed_at'], filterable: ['has_card'] } },
    http: { method: 'GET', path: '/cards' },
  },
});

export const billingModel = emitModel(billingEntities, { operations: billingOperations });
