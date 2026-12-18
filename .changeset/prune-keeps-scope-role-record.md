---
'@substrat-run/kernel': patch
'@substrat-run/contract-tests': patch
---

The outbox prune keeps each person's latest scope-role record (`membership.roles-changed`), so a removal still refuses a conditional seat after retention.
