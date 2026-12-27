---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

The D-88 check that follows a recorded cost day now visits that day's payers by their cost, largest first, with every fifth visit going to the payer checked longest ago. The walk's bounds no longer leave out the team spending fastest, and every payer is still reached within a bounded number of days. Hosts answer `servingPayersDueOf` (each tenant with its payer), which reads the same rows as `servingPayersDue`.
