---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': patch
'@substrat-run/cli': patch
---

An app whose sign-in is not configured no longer tells a visitor which setting is missing or which issuer was refused (#3462): it answers one neutral sentence (`SIGN_IN_UNAVAILABLE_DETAIL`, new in contracts) and logs the reason. `substrat serve` recognises the new answer.
