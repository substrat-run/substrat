---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

A connector field can be sent as `<login>:<secret>` in one header without the app reading the secret: `injectAs: { as: 'pair', name, login, encoding }`, plain or as HTTP Basic.
