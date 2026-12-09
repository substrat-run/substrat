---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-egress': patch
'@substrat-run/control-plane': patch
---

A container pass's public reads are counted against the daily budget per (tenant, app) the app's worker reads share (D-86, owner decision 2026-12-09): contracts adds the `PassPublicReads` binding's names and schemas, the egress worker exports the entrypoint, the uploader binds it to a pass-box script with the app in its props where the control plane names the egress worker's service, and the pass box admits and settles each hop through it, refusing a read past the budget with a 429.
