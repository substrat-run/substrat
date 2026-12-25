---
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Uploads carry the delegation mark on both hosts, as reads do (#4315). Uploads to a customer's own storage (#4315): caps on starts per person (60 a minute, 1 000 an hour, in a scope) and per install (5 000 an hour, with one person's share across the install at 1 000), answered `rate_limited`, and the MCP mount withholds an answer carrying an upload proof as it does a read proof. The per-session ceiling is reserved when the proof is written, and complete has one, and it holds for the whole session. The typed-host sender for uploads is built whenever `SOURCE_ITEM_UPLOAD` is on. The switch `SOURCE_ITEM_UPLOAD` stays off.
