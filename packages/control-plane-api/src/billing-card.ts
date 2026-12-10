import type { Connection, PlatformActorId, ScopeId, TenantId } from '@substrat-run/contracts';
import { binderOf, type ConnectionLandingOptionsInput, type ScopeHost } from '@substrat-run/kernel';
import { ConnectionRelayError } from './connection-relay.js';

/**
 * A team's card on file (D-88, #3186), as the control plane opens it. The owner's decision of
 * 2026-12-09: Billing's "Add a card" asks the control plane, which opens Stripe's setup Checkout and
 * the customer portal through the Stripe connector on the BILLING APP's own connection. The card is
 * saved on the platform's Stripe account, never the team's, and the app keeps the webhooks, the
 * record of each team's card and the card fact it reports through `set-payment-standing`.
 *
 * The connection is the one the platform's landing pass bound to a live install of the billing app
 * in the team that owns it: the app declares a Stripe landing, the pass binds the connection to each
 * primary active install, and Stripe's binder keeps one connection per install (#3221). So the card
 * goes where the app hears it, and which account takes it is never guessed.
 */

/** What the platform's Stripe connector is asked, over one connection, for one team. */
export interface BillingCardDoors {
  /** A hosted page that saves a card for `holder`. */
  setup(
    host: ScopeHost,
    connection: Connection,
    scopeId: ScopeId,
    request: { holder: string; successUrl: string; cancelUrl: string; email?: string | null },
  ): Promise<{ url: string; live: boolean }>;
  /** The portal where `holder` replaces or removes the card. */
  portal(host: ScopeHost, connection: Connection, scopeId: ScopeId, request: { holder: string; returnUrl: string }): Promise<{ url: string }>;
  /** `holder`'s standing, read from Stripe now and landed in the app; null before any card was set up. */
  refresh(host: ScopeHost, connection: Connection, scopeId: ScopeId, holder: string): Promise<{ hasCard: boolean } | null>;
  /**
   * Charge `holder` one month's overage to its saved card, once: asked again for the same month it
   * answers `already` and opens nothing. `lines`, summing to `amountUsd` in cents, itemise it (D-80:
   * each managed tenant's share); absent, the invoice carries one line.
   */
  charge(
    host: ScopeHost,
    connection: Connection,
    scopeId: ScopeId,
    request: {
      holder: string;
      period: string;
      amountUsd: string;
      description: string;
      lines?: readonly { key: string; description: string; amountMinor: number }[];
    },
  ): Promise<{ invoiceId: string; already: boolean; live: boolean }>;
  /**
   * Every charge of `holder`'s `period` that `connection` recorded, read without calling Stripe. The
   * overage run asks each of the billing app's other Stripe connections before it charges through the
   * current one, so a month charged through a connection staff have since moved off is not charged
   * again (D-88). A plane whose doors cannot answer refuses to charge while another connection exists.
   */
  chargeRecords?(
    host: ScopeHost,
    connection: Connection,
    holder: string,
    period: string,
  ): Promise<{ scopeId: string; invoiceId: string; amountMinor: number; finalized: boolean; live: boolean }[]>;
}

/** A decimal dollar amount cut down to whole cents: what is charged never exceeds what was used. */
export function centsDown(amount: string): string {
  const m = /^(\d+)(?:\.(\d*))?$/.exec(amount);
  if (!m) throw new Error(`'${amount}' is not a non-negative decimal amount`);
  return `${BigInt(m[1]!)}.${(m[2] ?? '').padEnd(2, '0').slice(0, 2)}`;
}

export interface BillingCardOptions {
  /** The billing app's registry slug: the control plane's `BILLING_APP`. */
  app: string;
  doors: BillingCardDoors;
}

/** The billing app's live install and the one Stripe connection bound to it. */
export interface BillingCardTarget {
  connection: Connection;
  scopeId: ScopeId;
  ownerTenant: TenantId;
}

/**
 * Where a card is saved: the billing app's install that a live Stripe connection is bound to. A 503
 * when there is none or more than one, since a team cannot fix either: the platform's setup is
 * incomplete.
 */
export async function billingCardTarget(
  host: ScopeHost,
  actor: PlatformActorId,
  app: string,
  landings: Pick<ConnectionLandingOptionsInput, 'binders' | 'binderFor'>,
): Promise<BillingCardTarget> {
  const registered = (await host.admin.listVerticals(actor)).find((v) => v.slug === app);
  if (!registered?.ownerTenant) throw new ConnectionRelayError(`the billing app '${app}' is not registered to a team, so no card can be saved yet`, 503);
  const ownerTenant = registered.ownerTenant;
  const live = (await host.admin.listScopes(actor, { tenantId: ownerTenant, vertical: app })).filter((s) => s.status === 'active');
  const targets: BillingCardTarget[] = [];
  for (const connection of await host.admin.listConnections(actor, { tenantId: ownerTenant, vertical: app, provider: 'stripe' })) {
    if (connection.status !== 'active') continue;
    const binder = binderOf(landings, connection);
    if (!binder) continue;
    for (const binding of await binder.list(host, connection)) {
      const scope = live.find((s) => s.id === binding.scopeId);
      if (scope) targets.push({ connection, scopeId: scope.id, ownerTenant });
    }
  }
  if (targets.length === 0) throw new ConnectionRelayError(`the billing app '${app}' has no live Stripe connection bound to a running install, so no card can be saved yet`, 503);
  if (targets.length > 1) throw new ConnectionRelayError(`the billing app '${app}' has ${targets.length} Stripe connections bound to running installs; cards are saved through one`, 503);
  return targets[0]!;
}
