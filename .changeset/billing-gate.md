---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/builder": patch
"@substrat-run/docs": patch
---

Changes past the free allowance (D-88): a team past this month's 5 USD with no card on file is refused pushes, deploys, promotes, previews, environments, new apps and studio changes, with a message telling the owner to add a card in Billing. Running apps keep serving. Behind `BILLING_GATE=on`, off by default.
