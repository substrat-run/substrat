---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/kernel": minor
---

Move hosted reaps and scope-copy ledger recovery to tenant alarms behind independent settings, both off by default. The scheduled pass checks and restores missed handoffs for switched phases. Reap deadlines and copy leases are checked again before acting.
