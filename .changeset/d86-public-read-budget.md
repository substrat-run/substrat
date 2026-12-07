---
"@substrat-run/contracts": minor
"@substrat-run/vertical-egress": patch
---

D-86: a worker's public reads are counted against a daily budget per (tenant, app), reads and bytes (`PUBLIC_READ_DAILY_REQUESTS_DEFAULT`, `PUBLIC_READ_DAILY_BYTES_DEFAULT`), held by a `PublicReadBudget` Durable Object in the egress worker; past it a public read is refused with a 429 and `retry-after`. Only behind `PUBLIC_READ=on`, off in every environment.
