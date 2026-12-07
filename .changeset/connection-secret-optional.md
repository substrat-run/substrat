---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

A vertical-defined connector can hold no credential on its scoped calls (Track D): `injectedConnector` in `@substrat-run/vertical-host/connectors` declares `credential: 'injected'`, and `bind`, `sweep` and `dispatch` get a context without `secret`. The declaration refuses one whose secret field lacks `injectAs`, and the platform sends those calls no secret (`callConnectionFor`). The probe and a whole-connection sweep keep the credential, since they serve no scope. Connectors defined as before are unchanged.
