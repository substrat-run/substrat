---
'@substrat-run/control-plane-api': minor
---

The wire cutover tally splits the requests accepted on the legacy credential by the endpoint class the entry judged each as (`legacyAcceptedByKind`: `route`, `call`, `unknown`), never by path. The cutover counts group by the line's `kind`, which every entry writes, in the same two queries.
