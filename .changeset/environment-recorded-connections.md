---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

A named environment's connector calls can be answered from its recordings instead of the provider (D-93): `substrat environment effects <name> recorded-connections`. Nothing is sent, and a request with no recorded answer is refused. Off until the control plane switches it on.
