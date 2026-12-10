# The platform billing app — concept for approval (D-88, #3186, slice b3)

The control plane already opens a team's card pages through "the billing app's own Stripe connection" (#4233), and already accepts `set-payment-standing` from "the app named by `BILLING_APP`, in its own tenant" (#4229). This document describes that app before any of its code exists.

## What it is

A small headless vertical, owned by the platform's own team and pushed with `substrat push` like any other app. It has one job: **hold the record of each team's saved card, and tell the control plane when a team's standing changes.** Cards themselves stay at Stripe. The app keeps only what the connector lands: brand, last four digits and expiry.

## Where it lives

`apps/billing`, a private workspace member pushed by `substrat push` (registry slug `<platform-team>/billing`, set as `BILLING_APP`). It is not a demo, so it doesn't go under `demos/`.

## Model

| Entity | Fields | Notes |
|---|---|---|
| `team_card` | `holder` (the team's tenant id, unique), `connection_id`, `customer_id`, `has_card`, `brand`, `last4`, `exp_month`, `exp_year`, `live`, `observed_at`, `reported_at` | One row per team. Written only by `land-card`. |

One migration creates the table.

## Operations and permissions

| Operation | Permission | Who holds it | What it does |
|---|---|---|---|
| `billing/land-card` | `billing:land-card` | The Stripe connection, through the manifest's landing (`connections: [{ provider: 'stripe', operation: 'billing/land-card', permission: 'billing:land-card' }]`) | Parses the connector's `paymentCardChange`. Upserts the holder's row only when `observedAt` is newer than the stored one, so a late webhook cannot undo a newer read. When `has_card` changes, or on the first landing, it calls `ctx.requestPlatform({ kind: 'set-payment-standing', payload: { tenantId: holder, hasCard } })` and emits a fat `billing.card-changed` event. |
| `billing/list-cards` | `billing:read` | Role `owner` (the platform team's staff) | A paged read of every team's card row, for support. |

Roles: `owner` holds `billing:read`. `billing:land-card` is held only by the connection grant. It is not `holder: 'system'`, because a reserved key cannot be granted to a connection.

## What it does not do (in this slice)

- No screens. Teams see their card in the dashboard's Billing (#4233). Staff read rows through the operation or the console's data view.
- No charging. The monthly overage (slice d) is opened by the control plane on the same connection.
- No live mode. It runs on a Stripe **test-mode** key until the owner says otherwise.

## Decided (the owner, 2026-12-10)

1. It lives at `apps/billing`, with the registry slug `<platform-team>/billing`.
2. No staff screen: `billing/list-cards` is enough for now.
3. Stripe test mode only. No live key, no production install and no switch set by this slice.

The PR is titled **[CHECKPOINT]**, since it adds a migration and new permission keys.
