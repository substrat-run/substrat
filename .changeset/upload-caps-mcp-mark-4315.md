---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Uploads to a customer's own storage (#4315): caps on starts per person (10 a minute, 120 an hour, in a scope) and per install (1 200 an hour, with one person's share across the install at 120), answered `rate_limited`, and the MCP mount withholds an answer carrying an upload proof as it does a read proof. The switch `SOURCE_ITEM_UPLOAD` stays off.
