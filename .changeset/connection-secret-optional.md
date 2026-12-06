---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

A vertical-defined connector can hold no credential (Track D): `injectedConnector` in `@substrat-run/vertical-host/connectors` declares `credential: 'injected'`, and its hooks get a context without `secret`. The declaration refuses one whose secret field lacks `injectAs`, and the platform sends its calls no secret (`callConnectionFor`). Connectors defined as before are unchanged.
