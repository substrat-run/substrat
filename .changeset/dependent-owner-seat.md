---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

An app that takes its people from another app of the team (K-63) no longer shows an unclaimed owner seat and a "Get claim link" button that could only be refused. The owner seat the control plane relays carries `peopleFrom`, the app its people come from, read off the running version's `people` declaration, and the dashboard's Owner seat card says so and offers no claim link.
