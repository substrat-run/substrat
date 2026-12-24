---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
'@substrat-run/console': patch
'@substrat-run/dashboard': patch
'@substrat-run/control-plane': patch
---

Staff can mark a team not billable (D-88, amended 2026-12-24). The platform-granted `not-billable` entitlement carries no plan and an optional end; the reason is kept only on the admin-log row, through the new audit-only `note` on `grantEntitlement`, which no grant stores and `GET /admin-log` shows only to staff. Ending a mark is a row of its own, so who ended it is recorded beside who set it. The staff routes `/tenants/:tenantId/billing/not-billable` set and end it, and so does `substrat billing not-billable`. Every place that judges a payer asks `readPayerStanding`; a mark is not a card for the second-team limit. The console shows the mark on the tenant page, the tenant list and Meters, and the dashboard's Billing tab says the team is not billed. The mark counts in no licensing meter (`foldMeterReading`). A card granted or a mark set releases the hold and pause of every tenant the payer pays for, even when the payer's own row already reads clear.
